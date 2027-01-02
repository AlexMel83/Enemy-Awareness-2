/* =============================================================================
 * Маршрути руху й переправи.
 *
 * Тут лежить усе, що не малює й не кликає: модель маршруту, прокладання між
 * опорними точками, облік переправ, перевірка маршруту по них, запит на
 * логістику й обмін файлами. Малювання - в `ui-map.js`, панель - в
 * `ui-routes.js`.
 *
 * ПРО ДОРОГИ. Прокладання по дорогах живе в `roads.js` і рахується на цьому
 * пристрої. Переправи працюють як обмеження: дорога біля непрохідної
 * випадає з рахунку, і маршрут іде іншою.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};
  var geo = EA.geo;

  /* Стани переправи. Порядок - від прохідної до непрохідної: він же задає,
     котра з двох гірша, тож порівнюють індексом, а не назвою. */
  var STATES = [
    { key: 'ok',      label: 'Прохідна',   short: 'прохідна',   rank: 0 },
    { key: 'limited', label: 'Обмежена',   short: 'обмежена',   rank: 1 },
    { key: 'closed',  label: 'Непрохідна', short: 'непрохідна', rank: 2 }
  ];
  var STATE_BY_KEY = {};
  STATES.forEach(function (s) { STATE_BY_KEY[s.key] = s; });

  function stateOf(cr) {
    return STATE_BY_KEY[cr && cr.state] || STATE_BY_KEY.ok;
  }

  /* Наскільки близько переправа має лежати до лінії, щоб вважатися «на
     маршруті». Переправу позначають однією точкою, а проїзд по ній - десятки
     метрів завдовжки; до того ж опорні точки ставлять на око. Сто метрів -
     та сама межа, що й типовий радіус зіставлення, і з тієї ж причини: далі
     йдеться вже про район, а не про цей проїзд. */
  var NEAR_M = 100;

  /* ------------------------------------------------------------------ *
   * Модель
   * ------------------------------------------------------------------ */

  function newId(prefix) {
    return (prefix || 'r') + Date.now().toString(36) +
           Math.random().toString(36).slice(2, 7);
  }

  /**
   * Маршрут - один упорядкований перелік точок, у якому точка буває двох
   * родів: опорна (`anchor`) і вузол (`node`).
   *
   * Два окремі переліки - опорні точки й вузли «між» ними - розходяться на
   * першому ж видаленні: вузли треба перенумеровувати, і номер сегмента
   * щоразу означає інше. Один перелік із родом у точці не має цієї вади:
   * видалили опорну - сусідні ділянки просто зійшлися.
   */
  function newRoute(name) {
    return {
      id: newId('rt'),
      name: name || '',
      check: true,
      createdAt: Date.now(),
      points: [],
      fields: {}
    };
  }

  function newCrossing(lat, lon, name, state) {
    return {
      id: newId('cx'),
      name: name || '',
      lat: lat, lon: lon,
      state: STATE_BY_KEY[state] ? state : 'ok',
      note: ''
    };
  }

  /** Самі координати маршруту, у порядку руху - у форматі `geo`. */
  function path(route) {
    var out = [];
    ((route && route.points) || []).forEach(function (p) {
      if (p && isFinite(p.lat) && isFinite(p.lon)) out.push({ lat: p.lat, lon: p.lon });
    });
    return out;
  }

  function anchors(route) {
    return ((route && route.points) || []).filter(function (p) {
      return p.kind !== 'node';
    });
  }

  /** Довжина маршруту в метрах. */
  function length(route) {
    return geo.pathLength(path(route));
  }

  /**
   * Маршрут як об'єкт зіставлення.
   *
   * Віддається рівно в тій формі, яку вже знає матчер: точка з геометрією
   * лінії. Через це маршрут проходить усім наявним шляхом - просторовий хеш,
   * відстань до найближчого метра, смуга радіуса, доповідь, яка називає його
   * маршрутом, - і жодного окремого коду зіставлення тут не треба.
   */
  function asPoint(route) {
    var p = path(route);
    if (p.length < 2) {
      return p.length === 1
        ? { id: route.id, name: routeName(route), lat: p[0].lat, lon: p[0].lon,
            desc: '', settlement: null, extra: {}, __route: route.id }
        : null;
    }
    var mid = geo.pathMidpoint(p);
    return {
      id: route.id,
      name: routeName(route),
      lat: mid.lat, lon: mid.lon,
      desc: '', settlement: (route.fromPoi && route.fromPoi.settlement) || null, extra: {},
      geom: { kind: 'line', path: p },
      __route: route.id
    };
  }

  /** Лінія з файла точок - єдине з наших точок, що може стати маршрутом. */
  function isLine(p) {
    return !!(p && p.geom && p.geom.kind === 'line' && p.geom.path && p.geom.path.length > 1);
  }

  function geomKey(p) {
    return p.geom.path.map(function (v) {
      return (+v.lat).toFixed(6) + ',' + (+v.lon).toFixed(6);
    }).join(' ');
  }

  /**
   * Маршрут із лінії, що прийшла у файлі точок інтересу.
   *
   * Вершини стають пунктами, а кожна ділянка дістає стан `file`: лінію вже
   * хтось провів, і вона лишається такою, якою прийшла. Ділянка, на якій
   * точку поставили на мапі, цей стан губить і лягає на дорогу, як усі.
   */
  function fromLine(p, sha) {
    var rt = newRoute(p.name);
    rt.points = p.geom.path.map(function (v) {
      return { kind: 'anchor', lat: v.lat, lon: v.lon, name: '' };
    });
    keepAsFile(rt);
    rt.fromPoi = { byLeg: true, sha: sha || '', name: p.name || '', geom: geomKey(p),
                   settlement: p.settlement || '' };
    return rt;
  }

  function keepAsFile(rt) {
    for (var i = legCount(rt) - 1; i >= 0; i--) setLegState(rt, i, 'file');
  }

  /**
   * Лінії, відкриті до 1.18.3, велися вручну цілком, хоча цього ніхто не
   * просив: так їх відкривав застосунок. Геометрія лишається як є, а нові
   * точки відтепер лягають на дорогу.
   */
  function upgradeFileLine(rt) {
    if (!rt || !rt.fromPoi || rt.fromPoi.byLeg) return;
    rt.fromPoi.byLeg = true;
    if (!rt.manual) return;
    delete rt.manual;
    keepAsFile(rt);
  }

  /**
   * Лінії з файла, які вже відкрито маршрутами: лінія -> маршрут.
   *
   * Одна лінія на один маршрут. Спершу шукається та сама геометрія, тоді -
   * та сама назва: так правки переживають новий файл. Назва, яку дав сам
   * застосунок («Маршрут 2»), нічого не доводить, як і назва, що є у двох
   * ліній: сховати чужу лінію гірше, ніж порахувати свою двічі.
   */
  function openedLines(points, routes) {
    var out = new Map();
    var lines = (points || []).filter(isLine);
    (routes || []).forEach(function (rt) {
      var src = rt.fromPoi;
      if (!src) return;
      var free = lines.filter(function (p) { return !out.has(p); });
      var same = free.filter(function (p) { return p.name === src.name; });
      var hit = same.filter(function (p) { return geomKey(p) === src.geom; })[0];
      if (!hit && same.length === 1 && src.name && !/^Маршрут \d+$/.test(src.name)) hit = same[0];
      if (hit) out.set(hit, rt);
    });
    return out;
  }

  /** Номер ділянки, до якої місце найближче: 0 - між пунктами 1 і 2. */
  function legAt(route, lat, lon) {
    var pts = (route && route.points) || [], leg = -1, best = -1, bestD = Infinity;
    for (var i = 1; i < pts.length; i++) {
      if (pts[i - 1].kind !== 'node') leg++;
      var n = geo.nearestOnPath(lat, lon, [pts[i - 1], pts[i]]);
      if (n && n.dist < bestD - 0.01) { bestD = n.dist; best = Math.max(0, leg); }
    }
    return best;
  }

  /**
   * Скільки метрів маршрутом від старту до найближчого до (lat, lon) місця
   * лінії. Маршрут, що двічі проходить тим самим місцем, дає перший прохід.
   */
  function alongAt(route, lat, lon) {
    var p = path(route), run = 0, best = 0, bestD = Infinity;
    for (var i = 1; i < p.length; i++) {
      var n = geo.nearestOnPath(lat, lon, [p[i - 1], p[i]]);
      if (n && n.dist < bestD - 0.01) {
        bestD = n.dist;
        best = run + geo.haversine(p[i - 1].lat, p[i - 1].lon, n.lat, n.lon);
      }
      run += geo.haversine(p[i - 1].lat, p[i - 1].lon, p[i].lat, p[i].lon);
    }
    return best;
  }

  /**
   * Збіги маршруту в обраному порядку: `dist` - від найближчого, `start` - від
   * старту, `cat` - за категорією, а в ній від старту.
   * Рядок - `{ m, along }`; вхідний перелік не змінюється.
   */
  function sortHits(route, matches, by) {
    var order = Object.keys(EA.CONST.CATEGORIES);
    return matches.map(function (m, i) {
      var from = m.from || m.at || m.point;
      return { m: m, i: i, along: alongAt(route, from.lat, from.lon) };
    }).sort(function (a, b) {
      return (by === 'cat' ? order.indexOf(a.m.type) - order.indexOf(b.m.type) : 0) ||
             (by === 'dist' ? (b.m.inside ? 1 : 0) - (a.m.inside ? 1 : 0) || a.m.dist - b.m.dist : 0) ||
             a.along - b.along || a.i - b.i;
    });
  }

  /** Скільки метрів від старту до кожного пункту. */
  function stopsAlong(route) {
    var pts = (route && route.points) || [], run = 0, out = [];
    pts.forEach(function (p, i) {
      if (i) run += geo.haversine(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon);
      if (p.kind !== 'node') out.push(run);
    });
    return out;
  }

  /**
   * Позначки стрічки, ближчі за `gap`, - одна позначка. Вхід - `[{ x, ... }]`,
   * вихід - `[{ x, items }]` за зростанням `x`; `x` гурту - його середина.
   */
  function tapeGroups(marks, gap) {
    var out = [];
    marks.slice().sort(function (a, b) { return a.x - b.x; }).forEach(function (m) {
      var g = out[out.length - 1];
      if (g && m.x - g.x < gap) {
        g.items.push(m);
        g.x = (g.items[0].x + m.x) / 2;
      } else out.push({ x: m.x, items: [m] });
    });
    return out;
  }

  /** Шматок лінії завдовжки по `half` метрів обабіч місця, найближчого до
      (lat, lon). */
  function around(p, lat, lon, half) {
    var mid = alongAt({ points: p }, lat, lon), out = [], run = 0;
    var from = mid - half, to = mid + half;
    for (var i = 1; i < p.length; i++) {
      var a = p[i - 1], b = p[i], len = geo.haversine(a.lat, a.lon, b.lat, b.lon);
      if (len > 0 && run + len >= from && run <= to) {
        [Math.max(0, (from - run) / len), Math.min(1, (to - run) / len)].forEach(function (t, end) {
          var v = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
          var last = out[out.length - 1];
          if (end || !last || last.lat !== v.lat || last.lon !== v.lon) out.push(v);
        });
      }
      run += len;
    }
    return out;
  }

  /* ---- Обходи ------------------------------------------------------- *
   * Маршрут памʼятає, котрі переправи обходить, - по парі точок, між якими
   * дорогу шукали. Точку пересунули чи ділянку провели вручну - пари вже
   * немає, і запис нічого не каже.
   * -------------------------------------------------------------------- */

  function pairKey(a, b) {
    return [a.lat, a.lon, b.lat, b.lon].map(function (v) { return (+v).toFixed(6); }).join(' ');
  }

  /** Пари точок, між якими зараз лежить дорога: ключ -> номер ділянки. */
  function roadPairs(route) {
    var out = Object.create(null), prev = null, leg = -1;
    ((route && route.points) || []).forEach(function (p) {
      if (p.road || p.viaCrossing) return;
      if (prev && legState(route, leg) === 'road') out[pairKey(prev, p)] = leg;
      if (p.kind !== 'node') leg++;
      prev = p;
    });
    return out;
  }

  /** Обходи, які досі чинні: `[{ key, ids, leg }]`. */
  function detours(route) {
    if (!route || !route.avoids || !route.avoids.length) return [];
    var now = roadPairs(route);
    return route.avoids.filter(function (d) { return now[d.key] != null; })
      .map(function (d) { return { key: d.key, ids: d.ids, leg: now[d.key] }; });
  }

  function avoids(route, id) {
    return detours(route).some(function (d) { return d.ids.indexOf(id) >= 0; });
  }

  /** Довжина ділянки в метрах. */
  function legLength(route, no) {
    var n = -1, part = [];
    ((route && route.points) || []).forEach(function (p) {
      if (p.kind !== 'node') { n++; if (n === no + 1) part.push(p); }
      if (n === no) part.push(p);
    });
    return geo.pathLength(part);
  }

  function routeName(route) {
    return (route && route.name) ? route.name : 'Маршрут без назви';
  }

  /* Шість знаків - приблизно 10 см: точніше за саму позначку на знімку. */
  function num6(v) {
    return String(Math.round(Number(v) * 1e6) / 1e6);
  }

  /* ------------------------------------------------------------------ *
   * Перевірка маршруту по переправах
   * ------------------------------------------------------------------ */

  /**
   * Переправи на маршруті, від найгіршої.
   *
   * Міряється до найближчого метра лінії, а не до опорних точок: переправа
   * лежить посеред ділянки, і відстань до її кінців нічого про неї не каже.
   */
  function crossingsOn(route, crossings, opts) {
    var o = opts || {};
    var near = o.nearM == null ? NEAR_M : o.nearM;
    var p = path(route);
    if (p.length < 2) return [];
    var out = [];
    (crossings || []).forEach(function (cr) {
      var n = geo.nearestOnPath(cr.lat, cr.lon, p);
      if (!n || n.dist > near) return;
      out.push({ crossing: cr, dist: Math.round(n.dist), at: { lat: n.lat, lon: n.lon } });
    });
    out.sort(function (x, y) {
      var r = stateOf(y.crossing).rank - stateOf(x.crossing).rank;
      return r || (x.dist - y.dist);
    });
    return out;
  }

  /** Коротке речення про прохідність маршруту. Порожньо - сказати нема чого. */
  function passability(route, crossings, opts) {
    var on = crossingsOn(route, crossings, opts);
    if (!on.length) return null;
    var closed = on.filter(function (c) { return stateOf(c.crossing).key === 'closed'; });
    var limited = on.filter(function (c) { return stateOf(c.crossing).key === 'limited'; });
    if (closed.length) {
      return { level: 'err', on: on,
        text: 'Непрохідна переправа на маршруті: ' +
          closed.map(function (c) { return crossingName(c.crossing); }).join(', ') + '.' };
    }
    if (limited.length) {
      return { level: 'warn', on: on,
        text: 'Обмежена переправа на маршруті: ' +
          limited.map(function (c) { return crossingName(c.crossing); }).join(', ') + '.' };
    }
    return { level: 'ok', on: on,
      text: 'Переправ на маршруті: ' + on.length + ', усі прохідні.' };
  }

  /** Міст чи брід з карти: власна назва або рід словом. */
  function knownName(c) {
    return c.name || (c.kind === 'ford' ? 'Брід' : 'Міст');
  }

  /** «3 мости, 1 брід» - без родів, яких немає. */
  function knownCount(list) {
    var P = EA.report.plural, n = (list || []).filter(function (c) { return c.kind === 'bridge'; }).length;
    var f = (list || []).length - n;
    return [n ? n + ' ' + P(n, 'міст', 'мости', 'мостів') : '', f ? f + ' ' + P(f, 'брід', 'броди', 'бродів') : '']
      .filter(Boolean).join(', ');
  }

  function crossingName(cr) {
    return (cr && cr.name) ? cr.name : 'переправа без назви';
  }

  /* ------------------------------------------------------------------ *
   * Запит на логістику
   * ------------------------------------------------------------------ */

  /* Поля запиту. Порядок тут - порядок у формі й у тексті; `key` живе і в
     збережених значеннях (`logiOptions`), тож перейменовувати його не можна
     без міграції. `memo` - чи запам'ятовувати введене для наступного разу:
     підрозділ і засіб повторюються з рейсу в рейс, дата - ніколи. */
  var FIELDS = [
    { key: 'unit',    label: 'Підрозділ',        memo: true,  placeholder: 'Назва підрозділу' },
    { key: 'kind',    label: 'Тип рейсу',        memo: true,  placeholder: 'Логістика, евакуація майна' },
    { key: 'goal',    label: 'Ціль',             memo: true,  placeholder: 'Майно' },
    { key: 'date',    label: 'Дата виїзду',      memo: false, pick: 'date', placeholder: '01.01.26' },
    { key: 'from',    label: 'Час початку',      memo: false, pick: 'time', placeholder: '08:00' },
    { key: 'to',      label: 'Орієнтовна тривалість переміщення', memo: false, pick: 'time', placeholder: '04:00' },
    { key: 'back',    label: 'Кінець руху',      memo: true,  placeholder: 'Світловий день' },
    { key: 'vehicle', label: 'Засіб',            memo: true,  placeholder: 'Назва транспортного засобу' },
    { key: 'crew',    label: 'Екіпаж',           memo: true,  placeholder: 'Перелік позивних' }
  ];

  function fieldValue(route, key) {
    var v = route && route.fields ? route.fields[key] : '';
    return String(v == null ? '' : v).trim();
  }

  /**
   * Кінець руху: дата й час початку плюс тривалість (`to`). Порожньо, коли
   * чогось із трьох бракує. Рахується в UTC: мова про годинник на стіні, і
   * пояс пристрою тут ні до чого.
   */
  function endText(route) {
    var d = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(fieldValue(route, 'date'));
    var from = /^(\d{1,2}):(\d{2})$/.exec(fieldValue(route, 'from'));
    var long = /^(\d{1,2}):(\d{2})$/.exec(fieldValue(route, 'to'));
    if (!d || !from || !long) return '';
    var year = d[3].length === 2 ? 2000 + +d[3] : +d[3];
    var start = new Date(Date.UTC(year, d[2] - 1, +d[1]));
    if (start.getUTCDate() !== +d[1] || start.getUTCMonth() !== d[2] - 1) return '';
    var end = new Date(+start + ((+from[1] + +long[1]) * 60 + +from[2] + +long[2]) * 60000);
    var two = function (n) { return ('0' + n).slice(-2); };
    return 'дата ' + two(end.getUTCDate()) + '.' + two(end.getUTCMonth() + 1) + '.' +
           two(end.getUTCFullYear() % 100) +
           ' час ' + two(end.getUTCHours()) + ':' + two(end.getUTCMinutes());
  }

  /**
   * Перелік місць по маршруту.
   *
   * Береться з назв опорних точок, а чого не назвали - з довідника населених
   * пунктів. Вузли не називаються: вони правлять лінію, а не позначають
   * місце, і «Вузол 4» у запиті нічого не каже тому, хто його читає.
   */
  function places(route, gaz) {
    var out = [];
    anchors(route).forEach(function (p) {
      var name = (p.name || '').trim();
      if (!name && gaz && gaz.resolve) {
        var g = gaz.resolve(p.lat, p.lon);
        if (g) name = g.name;
      }
      if (!name) return;
      if (out.length && out[out.length - 1] === name) return;
      out.push(name);
    });
    return out;
  }

  /* Рядок, яким позначають незаповнене поле. Порожній рядок у запиті
     читається як «тут нічого не треба», а це не те саме, що «не вказано», і
     саме на цьому місці запит доводиться повертати на уточнення. */
  var BLANK = 'не вказано';

  function or(v) { return v || BLANK; }

  /**
   * Текст запиту на логістику.
   *
   * Форма задана тим, хто її читає, тож рядки й порядок тут сталі. Пусте
   * поле лишається рядком із «не вказано»: запит із пропущеним рядком
   * читається як інший запит, а не як неповний.
   */
  function logiText(route, opts) {
    var o = opts || {};
    var ps = o.places || places(route, o.gazetteer);

    var lines = [
      'Запит на логістику.',
      '',
      'Підрозділ: ' + or(fieldValue(route, 'unit')),
      '',
      'Тип рейсу: ' + or(fieldValue(route, 'kind')) + '.',
      '',
      'Ціль: ' + or(fieldValue(route, 'goal')),
      '',
      'Початок руху : ' + or(fieldValue(route, 'date')) +
        '. Час виїзду орієнтовано ' + or(fieldValue(route, 'from')) +
        ' тривалість ' + or(fieldValue(route, 'to')) + '.',
      'Кінець руху : ' + or(fieldValue(route, 'back')) + '.',
      'Засіб: ' + or(fieldValue(route, 'vehicle')) + '.',
      'Екіпаж : ' + or(fieldValue(route, 'crew')) + '.',
      'Маршрут руху: ' + (ps.length ? ps.join(' - ') : BLANK),
      '',
      '',
      'Прошу дозвіл на переміщення.'
    ];
    return lines.join('\n');
  }

  /** Поля, які лишилися незаповненими: їх називають перед копіюванням. */
  function missing(route) {
    return FIELDS.filter(function (f) { return !fieldValue(route, f.key); })
                 .map(function (f) { return f.label; });
  }

  /* ------------------------------------------------------------------ *
   * Збережені значення полів
   * ------------------------------------------------------------------ */

  /* Скільки значень пам'ятати на поле. Перелік, у якому сорок позивних,
     гортають довше, ніж набирають потрібний. */
  var MEMO_MAX = 20;

  /** «Клен-7, Липа-2» - це два значення, а не одне. Повтори зникають. */
  function splitValues(text) {
    var seen = Object.create(null);
    return String(text == null ? '' : text).split(/[,;\n]/).map(function (x) {
      return x.trim();
    }).filter(function (x) {
      var k = x.toLowerCase();
      if (!x || seen[k]) return false;
      seen[k] = true;
      return true;
    });
  }

  /** Додати значення до вже набраного. Недописаний початок воно заступає. */
  function addValue(text, value) {
    var list = splitValues(text), v = String(value).trim(), low = v.toLowerCase();
    var last = (list[list.length - 1] || '').toLowerCase();
    if (list.some(function (x) { return x.toLowerCase() === low; })) return list.join(', ');
    if (last && low.indexOf(last) === 0 && !/[,;]\s*$/.test(text)) list.pop();
    return list.concat(v).join(', ');
  }

  /** Додати значення в пам'ять поля, найсвіжіше першим. */
  function remember(store, key, value) {
    var fresh = splitValues(value), out = Object.assign({}, store || {});
    if (!fresh.length) return out;
    out[key] = splitValues(fresh.concat(out[key] || []).join(',')).slice(0, MEMO_MAX);
    return out;
  }

  /** Збережене до 2.1: рядок із комами лежав там одним значенням. */
  function splitStored(store) {
    var out = {};
    Object.keys(store || {}).forEach(function (k) {
      if (Array.isArray(store[k])) out[k] = splitValues(store[k].join(',')).slice(0, MEMO_MAX);
    });
    return out;
  }

  function forget(store, key, value) {
    var out = Object.assign({}, store || {});
    out[key] = (out[key] || []).filter(function (x) { return x !== value; });
    return out;
  }

  /** Зберегти все, що варто пам'ятати, з одного маршруту. */
  function rememberAll(store, route) {
    var out = store || {};
    FIELDS.forEach(function (f) {
      if (!f.memo) return;
      var v = fieldValue(route, f.key);
      /* Кінець руху з датою - це один рейс, а не звичка. */
      if (f.key === 'back' && /\d\.\d{1,2}\.\d/.test(v)) return;
      if (v) out = remember(out, f.key, v);
    });
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Обмін файлами
   * ------------------------------------------------------------------ */

  /* Свій формат - щоб маршрут повернувся таким, яким його зберегли: з
     родом кожної точки, полями запиту й ознакою перевірки. KML і CSV
     лишаються для тих, хто читатиме це іншим застосунком, але вони
     втрачають частину - про це каже сам діалог вивантаження. */
  var FORMAT = 'ea-routes';
  var FORMAT_VERSION = 1;

  /** Маршрут без полів, які лишилися від збірок із зовнішнім прокладанням. */
  function bare(route) {
    var out = {}, k;
    for (k in route) {
      if (Object.prototype.hasOwnProperty.call(route, k) &&
          k !== 'net' && k !== 'keep') out[k] = route[k];
    }
    if (route.net === 'manual') out.manual = true;
    return out;
  }

  function exportJson(routes, crossings) {
    return JSON.stringify({
      format: FORMAT,
      version: FORMAT_VERSION,
      routes: (routes || []).map(bare),
      crossings: crossings || []
    }, null, 2);
  }

  /*
   * Два чужі формати на вивантаження.
   *
   * Свій JSON повертається імпортом цілим - із полями запиту, вузлами й
   * станами; він для себе. GeoJSON і CSV - для чужих рук: їх відкриє і
   * ГІС, і таблиця, але назад вони не несуть ні полів запиту, ні поділу
   * точок на опорні й вузли. Тому формат ПИТАЮТЬ, а не обирають за
   * оператора: вивантаження «щоб відкрити в таблиці» й вивантаження «щоб
   * перенести на іншу машину» - різні дії з однаковою назвою.
   */
  function toGeoJson(routes, crossings) {
    var feats = [];
    (routes || []).forEach(function (rt) {
      var p = path(rt);
      if (p.length < 2) return;
      feats.push({
        type: 'Feature',
        properties: { kind: 'route', name: routeName(rt),
                      check: rt.check !== false,
                      length_m: Math.round(length(rt)) },
        geometry: { type: 'LineString',
                    coordinates: p.map(function (q) { return [+q.lon, +q.lat]; }) }
      });
    });
    (crossings || []).forEach(function (cr) {
      feats.push({
        type: 'Feature',
        properties: { kind: 'crossing', name: crossingName(cr),
                      state: stateOf(cr).key, state_label: stateOf(cr).label,
                      note: cr.note || '' },
        geometry: { type: 'Point', coordinates: [+cr.lon, +cr.lat] }
      });
    });
    return JSON.stringify({ type: 'FeatureCollection', features: feats }, null, 2);
  }

  /* Клітинка, що починається з `=`, `+`, `-` чи `@`, - формула для Excel,
     тож їй дописують апостроф. Те саме правило, що й в інших вивантаженнях
     застосунку; воно повторене тут, щоб розбирач не залежав від доповіді. */
  function csvCell(v) {
    var t = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(t)) t = "'" + t;
    return /[",;\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }

  function toCsv(routes, crossings) {
    var rows = [['тип', 'назва', 'рід точки', 'номер', 'широта', 'довгота', 'стан', 'примітка']];
    (routes || []).forEach(function (rt) {
      var pts = rt.points || [];
      for (var i = 0; i < pts.length; i++) {
        rows.push(['маршрут', routeName(rt),
                   pts[i].kind === 'anchor' ? 'опорна' : 'вузол',
                   i + 1, num6(pts[i].lat), num6(pts[i].lon), '', pts[i].name || '']);
      }
    });
    (crossings || []).forEach(function (cr) {
      rows.push(['переправа', crossingName(cr), '', '',
                 num6(cr.lat), num6(cr.lon), stateOf(cr).label, cr.note || '']);
    });
    return rows.map(function (r) {
      return r.map(csvCell).join(',');
    }).join('\r\n');
  }

  /**
   * Чим є ділянка `i` між пунктами `i` та `i + 1`: `road`, `straight`,
   * `manual` або `file` - лінія з файла, якої ще не чіпали.
   *
   * Ознака дороги зберігається на самій ділянці (`route.legs`), а не
   * вгадується за вузлами: коротка пряма дорога після проріджування
   * вузлів не має зовсім, і догадка назвала б її прямою.
   *
   * У маршрутів зі старої бази `legs` немає, тож для них ознакою
   * лишається наявність вершин із `road`.
   */
  function legState(route, i) {
    var legs = (route && route.legs) || [];
    if (legs[i] === 'road' || legs[i] === 'straight' || legs[i] === 'manual' ||
        legs[i] === 'file') {
      return legs[i];
    }
    var pts = (route && route.points) || [];
    var at = -1, n = -1;
    for (var k = 0; k < pts.length; k++) {
      if (pts[k].kind !== 'node') {
        n++;
        if (n === i) { at = k; break; }
      }
    }
    if (at < 0) return 'straight';
    var road = false, manual = false;
    for (var j = at + 1; j < pts.length && pts[j].kind === 'node'; j++) {
      if (pts[j].road) road = true;
      else manual = true;
    }
    return road ? 'road' : (manual ? 'manual' : 'straight');
  }

  /**
   * Маршрут шматками одного роду: `[{ state, path }]`.
   *
   * Мапа малює ними, бо пряма не має виглядати дорогою. Сусідні ділянки
   * одного роду йдуть одним шматком: п'ять прямих поспіль - це одна новина й
   * один підпис. У маршруті, який ведуть вручну, все, що не дорога, -
   * проведене вручну: пряму там обрала людина.
   */
  function runs(route) {
    var pts = (route && route.points) || [], out = [], cur = null, n = -1;
    var byHand = !!(route && (route.manual || route.net === 'manual'));
    var last = legCount(route) - 1;
    var state = 'straight', prev = null;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (!p || !isFinite(p.lat) || !isFinite(p.lon)) continue;
      var v = { lat: p.lat, lon: p.lon };
      if (prev) {
        if (!cur || cur.state !== state) {
          cur = { state: state, path: [prev] };
          out.push(cur);
        }
        cur.path.push(v);
      }
      if (p.kind !== 'node') {
        n++;
        if (n <= last) state = legState(route, n);
      }
      if (byHand && state !== 'road' && state !== 'file') state = 'manual';
      prev = v;
    }
    return out;
  }

  /** Скільки в маршруті ділянок. */
  function legCount(route) {
    var n = anchors(route).length;
    return n > 1 ? n - 1 : 0;
  }

  /** Записати стан ділянки, не чіпаючи решти. */
  function setLegState(route, i, state) {
    if (!route) return;
    var legs = route.legs = (route.legs || []).slice();
    while (legs.length < legCount(route)) legs.push('straight');
    if (i >= 0 && i < legs.length) legs[i] = state;
    legs.length = legCount(route);
  }

  /**
   * Переставити опорну точку з позиції `from` на місце тієї, що в `to`.
   *
   * Маршрут - це ПОСЛІДОВНІСТЬ, і «спершу через одне, тоді через
   * друге» - інший маршрут, ніж навпаки. Пункт переноситься зі своїм
   * хвостом ручних вузлів: вони вели дорогу саме до нього. Вершини,
   * покладені прокладанням (`road`), не беруться - їх перекладуть
   * наново.
   *
   * Віддає НОВИЙ перелік; вхідний не чіпається.
   */
  function reorder(points, from, to) {
    var pts = Array.isArray(points) ? points : [];
    if (!pts[from] || !pts[to] || from === to) return pts.slice();
    var chunk = [pts[from]];
    var k = from + 1;
    while (k < pts.length && pts[k].kind === 'node' && !pts[k].road) {
      chunk.push(pts[k]);
      k++;
    }
    var rest = pts.slice(0, from).concat(pts.slice(k));
    /* Мітка цілі переїхала разом із вирізаним шматком, тож її шукають
       у тому, що лишилося, за самим об'єктом, а не за старим номером. */
    var at = rest.indexOf(pts[to]);
    if (at < 0) at = rest.length;
    if (to > from) at += 1;
    return rest.slice(0, at).concat(chunk, rest.slice(at));
  }

  /**
   * Прочитати свій файл.
   *
   * Чужий файл не має валити розбір: про нього кажуть словами. Те саме, що
   * й у наборі даних, і з тієї самої причини - оператор має зрозуміти, що
   * саме він відкрив.
   */
  function importJson(text) {
    var data;
    try { data = JSON.parse(String(text)); }
    catch (err) { return { error: 'Це не файл маршрутів: не читається як JSON.' }; }
    if (!data || data.format !== FORMAT) {
      return { error: 'Це не файл маршрутів застосунку.' };
    }
    var routes = (Array.isArray(data.routes) ? data.routes : []).map(cleanRoute)
                                                               .filter(Boolean);
    var crossings = (Array.isArray(data.crossings) ? data.crossings : [])
                      .map(cleanCrossing).filter(Boolean);
    return { routes: routes, crossings: crossings };
  }

  function cleanRoute(r) {
    if (!r || typeof r !== 'object') return null;
    var pts = (Array.isArray(r.points) ? r.points : []).map(function (p) {
      if (!p || !isFinite(p.lat) || !isFinite(p.lon)) return null;
      if (!geo.isValidLatLon(+p.lat, +p.lon)) return null;
      return {
        kind: p.kind === 'node' ? 'node' : 'anchor',
        lat: +p.lat, lon: +p.lon,
        name: String(p.name || ''),
        viaCrossing: p.viaCrossing || null,
        /* Ознака вершини, покладеної дорогою, мусить пережити імпорт:
           без неї сотня вершин дороги читається як сотня ручних вузлів, і
           перекладання мусило б пройти через кожну. */
        road: !!p.road
      };
    }).filter(Boolean);
    if (!pts.length) return null;
    var fields = Object.create(null);
    if (r.fields && typeof r.fields === 'object') {
      FIELDS.forEach(function (f) {
        if (r.fields[f.key] != null) fields[f.key] = String(r.fields[f.key]);
      });
    }
    return {
      id: r.id ? String(r.id) : newId('rt'),
      name: String(r.name || ''),
      check: r.check !== false,
      labels: !!r.labels,
      createdAt: +r.createdAt || Date.now(),
      points: pts,
      /* Стан ділянок переживає імпорт: інакше прокладена дорога
         прийшла б як пряма, і маршрут обіцяв би менше, ніж про нього
         відомо. */
      legs: cleanLegs(r.legs, pts),
      manual: !!r.manual,
      detoured: !!r.detoured,
      avoids: (Array.isArray(r.avoids) ? r.avoids : []).filter(function (d) {
        return d && d.key && Array.isArray(d.ids);
      }).map(function (d) { return { key: String(d.key), ids: d.ids.map(String) }; }),
      fromPoi: r.fromPoi && typeof r.fromPoi === 'object'
        ? { byLeg: !!r.fromPoi.byLeg, sha: String(r.fromPoi.sha || ''), name: String(r.fromPoi.name || ''),
            geom: String(r.fromPoi.geom || ''),
            settlement: String(r.fromPoi.settlement || '') }
        : null,
      fields: fields
    };
  }

  /** Стани ділянок, підігнані під кількість пунктів. */
  function cleanLegs(legs, pts) {
    var want = 0;
    for (var i = 0; i < pts.length; i++) if (pts[i].kind !== 'node') want++;
    want = want > 1 ? want - 1 : 0;
    var out = [];
    for (var k = 0; k < want; k++) {
      var v = Array.isArray(legs) ? legs[k] : null;
      out.push(v === 'road' || v === 'manual' || v === 'file' ? v : 'straight');
    }
    return out;
  }

  function cleanCrossing(c) {
    if (!c || !isFinite(c.lat) || !isFinite(c.lon)) return null;
    if (!geo.isValidLatLon(+c.lat, +c.lon)) return null;
    return {
      id: c.id ? String(c.id) : newId('cx'),
      name: String(c.name || ''),
      lat: +c.lat, lon: +c.lon,
      state: STATE_BY_KEY[c.state] ? c.state : 'ok',
      note: String(c.note || '')
    };
  }

  /* ------------------------------------------------------------------ *
   * Export
   * ------------------------------------------------------------------ */
  EA.routes = {
    knownName: knownName, knownCount: knownCount,
    STATES: STATES, FIELDS: FIELDS, NEAR_M: NEAR_M, MEMO_MAX: MEMO_MAX,
    FORMAT: FORMAT,
    newId: newId, newRoute: newRoute, newCrossing: newCrossing,
    stateOf: stateOf, crossingName: crossingName, routeName: routeName,
    path: path, anchors: anchors, length: length, asPoint: asPoint,
    isLine: isLine, fromLine: fromLine, upgradeFileLine: upgradeFileLine, openedLines: openedLines,
    stopsAlong: stopsAlong, tapeGroups: tapeGroups,
    legAt: legAt, alongAt: alongAt, sortHits: sortHits, legLength: legLength,
    toGeoJson: toGeoJson, toCsv: toCsv, reorder: reorder,
    legState: legState, runs: runs,
    legCount: legCount, setLegState: setLegState, bare: bare,
    around: around, pairKey: pairKey, detours: detours, avoids: avoids,
    crossingsOn: crossingsOn, passability: passability,
    places: places, endText: endText, logiText: logiText, missing: missing, fieldValue: fieldValue,
    splitValues: splitValues, addValue: addValue, splitStored: splitStored,
    remember: remember, forget: forget, rememberAll: rememberAll,
    exportJson: exportJson, importJson: importJson,
    cleanRoute: cleanRoute, cleanCrossing: cleanCrossing
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
