/* =============================================================================
 * Режим «Маршрути»: списки, три етапи маршруту, переправи.
 *
 * Панель, правка на мапі, облік переправ і запит на логістику. Модель і
 * рахунок - у `routes.js`; тут лише те, що видно й на що натискають.
 *
 * Маршрути живуть у налаштуваннях, а не в сховищі джерел: це не вивантаження,
 * яке приходить ззовні, старіє й витісняється межею наборів, а власна робота
 * оператора. Зіставляються вони як точки інтересу - лінійні, - тож нічого
 * свого в матчері не мають.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var ui = EA.ui, store = EA.store, R = EA.routes, C = EA.CONST;
  var el = ui.el, $ = ui.$;

  var S = store.state;
  var editing = null;       // id маршруту, який зараз правлять на мапі
  var booted = false;

  /* Історія правок, по стосу на маршрут.
   *
   * Правлять маршрут мишкою, а мишка промахується: вузол, поставлений не
   * туди, і позначка, зсунута на кілометр, - це дві найчастіші дії в цьому
   * розділі, і обидві непомітні, доки не відпустиш кнопку. Тому кожна зміна
   * геометрії спершу знімає знімок, а «Відмінити» його повертає.
   *
   * Зберігаються точки й стан ділянок, а не маршрут цілком: назва й поля запиту
   * правляться в інших місцях і своєї відміни не потребують - повертати їх
   * разом із геометрією означало б стирати набране в запиті через промах
   * мишкою на мапі. */
  var history = Object.create(null);
  var HISTORY_MAX = 40;
  var future = Object.create(null);   // скасоване, яке ще можна повторити

  function snapshot(rt) {
    if (!rt) return;
    var stack = history[rt.id] || (history[rt.id] = []);
    stack.push(shape(rt));
    if (stack.length > HISTORY_MAX) stack.shift();
    delete future[rt.id];        // нова правка - повторювати вже нічого
  }
  function canUndo(rt) {
    return !!(rt && history[rt.id] && history[rt.id].length);
  }
  function undo(rt) {
    if (!canUndo(rt)) return false;
    /* Разом зі станом ділянок: інакше повернута пряма лишалася б
       підписаною як дорога. */
    (future[rt.id] || (future[rt.id] = [])).push(shape(rt));
    reshape(rt, history[rt.id].pop());
    return true;
  }
  function canRedo(rt) {
    return !!(rt && future[rt.id] && future[rt.id].length);
  }
  function redo(rt) {
    if (!canRedo(rt)) return false;
    (history[rt.id] || (history[rt.id] = [])).push(shape(rt));
    reshape(rt, future[rt.id].pop());
    return true;
  }

  /** Лінія маршруту цілком: точки, стани ділянок, обходи. */
  function shape(rt) {
    return JSON.stringify({ points: rt.points, legs: rt.legs || [], avoids: rt.avoids || [],
                            detoured: !!rt.detoured });
  }
  function reshape(rt, text) {
    var was = JSON.parse(text);
    rt.points = was.points;
    rt.legs = was.legs;
    rt.avoids = was.avoids || [];
    if (was.detoured) rt.detoured = true; else delete rt.detoured;
  }

  function settings() { return S.settings || {}; }
  function list() { return settings().routes || []; }
  function crossings() { return settings().crossings || []; }

  function save(key, value) {
    S.settings[key] = value;
    return store.saveSetting(key, value).catch(function (err) {
      ui.toast.simple('err', 'Не вдалося зберегти', err && err.message);
    });
  }

  /** Записати зміни й перемалювати все, що з них читає. */
  function commit(opts) {
    var o = opts || {};
    links = null;
    save('routes', list());
    if (o.crossings) save('crossings', crossings());
    render();
    draw();
    /* Зіставлення переробляється лише тоді, коли змінилася сама геометрія
       або ознака перевірки: перейменування маршруту доповіді не міняє, а
       перескладена стопка забрала б рядок, який зараз читають. */
    if (o.match !== false) EA.bus.emit('routes-changed', {});
  }

  /* ================================================================== *
   * Дороги
   *
   * Маршрут рахується ТУТ, на пристрої, по дорогах району з бази браузера.
   * Єдиний запит цього розділу - по сам район, якого в базі ще немає: він
   * складається з константи й номера району (`EA.roads.query`), тож жодної
   * координати маршруту в ньому бути не може.
   * ================================================================== */

  var RD = EA.roads;
  var packs = Object.create(null);      // номер району -> запис бази
  var fetching = Object.create(null);   // номер району -> обіцянка
  var packsRead = null;                 // база читається раз
  var graph = null;                     // { key, g } - останній складений граф
  var epoch = 0;                        // міняється із замком сесії

  /** Чи можна зараз питати мережу самим, без натиску оператора. */
  function netAllowed() {
    return (settings().mapMode || C.DEFAULTS.mapMode) === 'online';
  }

  /** Прочитати збережені дороги. Повторно база не читається. */
  function readPacks() {
    if (!packsRead) {
      var at = epoch;
      packsRead = store.getFiles('roads').then(function (rows) {
        if (at !== epoch) return;
        rows.forEach(function (r) {
          if (r.district && !packs[r.district]) packs[r.district] = r;
        });
        packsChanged();
      }).catch(function (err) { packsRead = null; throw err; });
    }
    return packsRead;
  }

  /** Замок сесії: дороги кажуть, у якому районі працюють. */
  function forgetRoads() {
    epoch++;
    oldRoads = Object.create(null);
    links = null;
    crossChange = null;
    packs = Object.create(null);
    packsChanged();
    layState = Object.create(null);
    history = Object.create(null);
    packsRead = null;
    graph = null;
    openId = null;
    stage = 'build';
    crossQuery = '';
    crossState = '';
  }

  /* ---- Мости й броди з карти ------------------------------------------- */

  var knownAll = null;                  // з усіх збережених районів

  /**
   * Мости й броди, про які оператор ще нічого не сказав. Біля власної
   * переправи карта мовчить: ближче за `NEAR_M` це вже той самий переїзд.
   */
  function knownList() {
    if (!knownAll) {
      knownAll = RD.known(Object.keys(packs).map(function (id) { return packs[id]; }));
    }
    var own = crossings();
    return knownAll.filter(function (c) {
      return !own.some(function (cr) {
        return Math.abs(cr.lat - c.lat) < 0.002 &&
               EA.geo.haversine(cr.lat, cr.lon, c.lat, c.lon) <= R.NEAR_M;
      });
    });
  }

  /** Те саме, але лише на цьому маршруті й у порядку від старту. */
  function knownOf(rt) {
    var l = linksOf(rt);
    if (!l.known) {
      l.known = RD.knownOn(knownList(), R.path(rt)).map(function (c) {
        return { c: c, along: R.alongAt(rt, c.lat, c.lon) };
      }).sort(function (a, b) { return a.along - b.along; });
    }
    return l.known;
  }

  /** Райони маршруту, у яких мостів з карти немає: їх не завантажено або
      завантажено версією, яка мостів ще не зберігала. */
  function blindDistricts(rt) {
    var l = linksOf(rt);
    if (!l.areas) l.areas = RD.districtsFor(R.anchors(rt));
    return l.areas.filter(function (d) { return !packs[d.id] || !Array.isArray(packs[d.id].cross); });
  }

  /** Збережені райони змінилися. */
  function packsChanged() { knownAll = null; links = null; }

  function assertOpen(at) {
    /* Замкнене сховище записало б район відкритим текстом. */
    if (at !== epoch || (settings().vault && !EA.vault.isUnlocked())) {
      throw new Error('сесію замкнено');
    }
  }

  /**
   * Запит до сервера OpenStreetMap - один на дороги й на довідник, бо адреса
   * одна. Текст складають лише `roads.query(номер)` і `gazetteer.query()`, і
   * координати не може бути в жодному.
   */
  function askOsm(text, limit, plain) {
    var stop = new AbortController();
    var timer = setTimeout(function () { stop.abort(); }, limit);
    function end() { clearTimeout(timer); }
    var job = fetch(C.ROADS_ORIGIN + '/api/interpreter', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: stop.signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(text)
    }).then(function (resp) {
      if (resp.status === 429 || resp.status === 504) {
        throw new Error('сервер OpenStreetMap зайнятий, спробуйте за хвилину');
      }
      if (!resp.ok) throw new Error('сервер OpenStreetMap відповів ' + resp.status);
      return resp.text();
    }, function () {
      var err = new Error(stop.signal.aborted ? 'сервер OpenStreetMap не відповів вчасно'
                                              : 'немає звʼязку із сервером OpenStreetMap');
      err.offline = !stop.signal.aborted;
      throw err;
    }).then(function (text) {
      if (text.length > C.FILE_SIZE.max) throw new Error('відповідь завелика');
      if (plain) return text;
      try { return JSON.parse(text); }
      catch (e) { throw new Error('сервер OpenStreetMap відповів не даними'); }
    });
    job.then(end, end);
    return job;
  }

  /** Завантажити дороги одного району й покласти їх у базу. */
  function fetchDistrict(id) {
    if (fetching[id]) return fetching[id];
    var at = epoch;
    var job = askOsm(RD.query(id), 240000).then(function (json) {
      var p = RD.pack(json);
      assertOpen(at);
      var rec = { category: 'roads', district: id, fileName: RD.byId(id).name,
                  pack: p.pack, cross: p.cross, pointCount: p.ways, osmDate: p.date,
                  importedAt: Date.now() };
      if (packs[id] && packs[id].id != null) rec.id = packs[id].id;
      packs[id] = rec;
      packsChanged();
      graph = null;
      return store.putFile(rec, 0).catch(function (err) {
        /* Дороги вже в памʼяті: маршрут рахується, але завтра їх доведеться
           завантажити знову, і про це треба сказати. */
        ui.toast.simple('warn', 'Дороги не збережено в базу', err && err.message);
      });
    });
    function done() {
      delete fetching[id];
      render();
      draw();
    }
    fetching[id] = job;
    job.then(done, done);
    render();
    return job;
  }

  /**
   * Граф для цих точок. Чого немає в базі - завантажується.
   *
   * Режим мапи без мережі лишається режимом без мережі: тоді віддається
   * помилка з переліком `need`, а картка дає кнопку, і запит іде лише з неї.
   */
  function graphFor(points, force) {
    var ids = RD.districtsFor(points).map(function (d) { return d.id; });
    if (!ids.length) {
      var none = new Error('для цієї місцевості доріг немає');
      none.outside = true;
      return Promise.reject(none);
    }
    return readPacks().then(function () {
      var miss = ids.filter(function (id) { return !packs[id]; });
      if (!miss.length) return null;
      if (!force && !netAllowed()) {
        var err = new Error('дороги не завантажено');
        err.need = miss;
        throw err;
      }
      /* По одному: сервіс безкоштовний, і два райони заразом він відхиляє. */
      return miss.reduce(function (chain, id) {
        return chain.then(function () { return fetchDistrict(id); });
      }, Promise.resolve());
    }).then(function () {
      var key = ids.slice().sort().join();
      if (!graph || graph.key !== key) {
        graph = { key: key, g: RD.build(ids.map(function (id) { return packs[id].pack; })) };
      }
      return { ids: ids, g: graph.g };
    });
  }

  /** Непрохідні переправи. */
  function closedList() {
    return crossings().filter(function (cr) { return R.stateOf(cr).key === 'closed'; });
  }

  /** Маршрут, який оператор веде сам: дороги його не перекладають. */
  function isManual(rt) { return !!(rt && (rt.manual || rt.net === 'manual')); }

  /* ------------------------------------------------------------------ *
   * Ділянки
   * ------------------------------------------------------------------ */

  /** Межі ділянки `i`: індекси її початку й кінця в `rt.points`. */
  function legBounds(rt, i) {
    var pts = rt.points || [];
    var from = -1, to = -1, n = -1;
    for (var k = 0; k < pts.length; k++) {
      if (pts[k].kind !== 'node') {
        n++;
        if (n === i) from = k;
        else if (n === i + 1) { to = k; break; }
      }
    }
    return from < 0 || to < 0 ? null : { from: from, to: to };
  }

  /**
   * Ділянка змінилася: дорога, прокладена між старими кінцями, цим
   * кінцям більше не відповідає.
   *
   * Вершини дороги йдуть геть одразу, а не чекають на нове прокладання:
   * лінія, що веде до пункту, якого там уже немає, бреше голосніше за
   * пряму. Ручні вузли лишаються - це знання оператора про дорогу.
   */
  function invalidateLeg(rt, i) {
    var at = legBounds(rt, i);
    if (!at) return;
    var pts = rt.points, manual = false;
    for (var k = at.to - 1; k > at.from; k--) {
      if (pts[k].road || pts[k].viaCrossing) pts.splice(k, 1);
      else manual = true;
    }
    R.setLegState(rt, i, manual ? 'manual' : 'straight');
  }

  /** Ділянки, що торкаються пункту з номером `no` (від нуля). */
  function invalidateAround(rt, no) {
    if (no > 0) invalidateLeg(rt, no - 1);
    invalidateLeg(rt, no);
  }

  /** Номер опорної точки за її місцем у переліку, або -1. */
  function anchorNo(rt, idx) {
    var pts = rt.points || [], n = -1;
    for (var k = 0; k <= idx && k < pts.length; k++) {
      if (pts[k].kind !== 'node') n++;
    }
    return pts[idx] && pts[idx].kind !== 'node' ? n : -1;
  }

  function isFileLeg(rt, i) { return R.legState(rt, i) === 'file'; }

  /** Усі ділянки наново, крім лінії з файла: її ніхто не чіпав. */
  function invalidateAll(rt) {
    for (var i = R.legCount(rt) - 1; i >= 0; i--) {
      if (!isFileLeg(rt, i)) invalidateLeg(rt, i);
    }
  }

  /** Точки ділянок, які мають лягти на дорогу. Лінія з файла доріг не
      потребує, тож і районів заради неї не вантажимо. */
  function roadPoints(rt) {
    var out = [];
    for (var i = 0; i < R.legCount(rt); i++) {
      if (isFileLeg(rt, i)) continue;
      var at = legBounds(rt, i);
      rt.points.slice(at.from, at.to + 1).forEach(function (p) {
        if (!p.road && !p.viaCrossing && out.indexOf(p) < 0) out.push(p);
      });
    }
    return out;
  }

  /* Дороги, замість яких пішов обхід: пара точок -> лінія. Лише на час показу:
     ні в маршрут, ні в набір даних, ні в збіги вони не йдуть. */
  var oldRoads = Object.create(null);

  /** Чи маршрут досі той самий обʼєкт: доки вантажився район, його могли
      видалити, а сесію - замкнути. */
  function alive(rt) { return byId(rt.id) === rt; }

  /**
   * Прокласти по дорогах ділянки, які ще не дорога.
   *
   * `opts.again` - перекласти всі. Старі дороги йдуть геть лише тоді, коли
   * граф уже є: інакше невдале завантаження стерло б прокладене раніше.
   */
  function layRoute(rt, opts) {
    var o = opts || {};
    var pts = roadPoints(rt);
    if (!pts.length) {
      /* Перший пункт уже каже, де працюватимуть: доки ставлять другий,
         дороги встигають завантажитися. */
      var one = R.anchors(rt);
      if (one.length === 1 && netAllowed()) graphFor(one).catch(function () {});
      return Promise.resolve({ legs: 0, failed: 0, stuck: [] });
    }
    return graphFor(pts, o.force).then(function (got) {
      /* Поки район вантажився, маршрут могли видалити або перевести на
         ведення вручну: дорога поверх ручної лінії скасувала б рішення,
         яке щойно ухвалили. */
      if (!alive(rt) || isManual(rt)) return { gone: true };
      /* Поки район вантажився, пункти могли додати чи пересунути. */
      var more = RD.districtsFor(roadPoints(rt)).some(function (d) {
        return got.ids.indexOf(d.id) < 0;
      });
      if (more) return layRoute(rt, o);
      if (o.again) { invalidateAll(rt); rt.avoids = []; }

      var res = { legs: 0, laid: 0, failed: 0, detours: 0, stuck: [], reasons: [] };
      for (var i = 0; i < R.legCount(rt); i++) {
        if (R.legState(rt, i) === 'road' || isFileLeg(rt, i)) continue;
        res.legs++;
        var leg = layOneLeg(got.g, rt, i);
        if (leg.fail) {
          res.failed++;
          var why = failWords(rt, i, leg.fail);
          if (res.reasons.indexOf(why) < 0) res.reasons.push(why);
          continue;
        }
        res.laid++;
        if (leg.detour) res.detours++;
        leg.around.forEach(function (d) {
          rt.avoids = (rt.avoids || []).filter(function (x) { return x.key !== d.key; })
            .concat([{ key: d.key, ids: d.ids }]);
          oldRoads[d.key] = d.was;
        });
        leg.blocked.forEach(function (cr) {
          if (res.stuck.indexOf(cr) < 0) res.stuck.push(cr);
        });
      }
      /* Щоб відкрита переправа повернула маршрут на пряму дорогу: повз неї
         він тепер не проходить, і за відстанню його не впізнати. */
      if (res.detours) rt.detoured = true;
      else if (o.again) delete rt.detoured;
      rt.avoids = R.detours(rt).map(function (d) { return { key: d.key, ids: d.ids }; });
      return res;
    });
  }

  /**
   * Одна ділянка. Усередині неї можуть стояти ручні вузли, і тоді дорога
   * шукається між кожною парою сусідніх точок: вузол - це вимога пройти
   * саме там, а не підказка.
   */
  function layOneLeg(g, rt, i) {
    var at = legBounds(rt, i);
    if (!at) return { fail: true };
    var pts = rt.points, src = [pts[at.from]];
    for (var k = at.from + 1; k < at.to; k++) {
      if (!pts[k].road && !pts[k].viaCrossing) src.push(pts[k]);
    }
    src.push(pts[at.to]);

    var out = [], detour = false, blocked = [], around = [], closed = closedList();
    for (var n = 1; n < src.length; n++) {
      var leg = RD.leg(g, src[n - 1], src[n], closed, R.NEAR_M);
      if (!leg) {
        var far = [src[n - 1], src[n]].filter(function (p) { return !RD.snap(g, p.lat, p.lon); })[0];
        return { fail: far || true };
      }
      if (leg.detour) {
        detour = true;
        around.push({ key: R.pairKey(src[n - 1], src[n]), was: leg.was,
                      ids: leg.avoided.map(function (cr) { return cr.id; }) });
      }
      blocked = blocked.concat(leg.blocked || []);
      out = out.concat(RD.nodesOf(leg.path, src[n - 1], src[n]));
      if (n < src.length - 1) out.push(src[n]);
    }
    rt.points = pts.slice(0, at.from + 1).concat(out, pts.slice(at.to));
    R.setLegState(rt, i, 'road');
    return { detour: detour, blocked: blocked, around: around };
  }

  /** Чому ділянка `i` лишилася прямою. `at` - точка, далека від доріг. */
  function failWords(rt, i, at) {
    var no = at === true ? -1 : anchorNo(rt, rt.points.indexOf(at));
    var pair = 'між пунктами ' + (i + 1) + ' і ' + (i + 2);
    if (at === true) return 'Дороги ' + pair + ' не звʼязані.';
    return (no >= 0 ? 'Від пункту ' + (no + 1) : 'Від вузла ' + pair) +
           ' до найближчої дороги понад 3 км.';
  }

  /** Записати зміни й прокласти по дорогах те, що змінилося. */
  function relay(rt, opts) {
    var o = opts || {};
    if (isManual(rt)) {
      for (var i = 0; i < R.legCount(rt); i++) {
        if (!isFileLeg(rt, i)) R.setLegState(rt, i, 'manual');
      }
      commit({ match: o.match });
      return Promise.resolve();
    }
    layState[rt.id] = { busy: true };
    commit({ match: false });
    return layRoute(rt, o).then(function (res) {
      if (res.gone || !alive(rt)) return;
      layState[rt.id] = { result: res };
      commit({ match: o.match });
      if (res.stuck.length) announceStuck(rt, res.stuck);
    }, function (err) {
      if (!alive(rt)) return;
      layState[rt.id] = { error: (err && err.message) || 'невідома помилка',
                          need: err && err.need, offline: err && err.offline,
                          outside: err && err.outside };
      commit({ match: o.match });
    });
  }

  /* Що вийшло з останнього прокладання - по маршруту. Стоїть у картці, а
     не тостом: тост зникає, а стан ділянок лишається станом. */
  var layState = Object.create(null);

  /* ------------------------------------------------------------------ *
   * Мапа
   * ------------------------------------------------------------------ */

  function draw() {
    if (!ui.map || !ui.map.setRoutes) return;
    /* Гаки мапа отримує тут, а не лише при вмиканні режиму: переправу
       тягають і поза режимом постановки, а маршрут відкривають карткою.
       Доти `routeHooks` лишалися порожніми до першого входу в режим, і
       перетягнута переправа мовчки верталася назад при перемальовуванні. */
    ui.map.setDrawMode(crossMode ? 'crossing' : tapMoves() ? 'move' : (editing ? 'route' : null), HOOKS);
    /* В «Обстановці» видно лише те, що перевіряється: решта маршрутів і
       переправи - робота режиму «Маршрути». */
    var all = inMode();
    var only = soloRoute();
    ui.map.setRoutes(only ? [only] : list().filter(function (rt) {
      return all || (rt.check !== false && settings().routeCheck !== false);
    }), settings().routeStyle, { editing: editing, chosen: shownPoint || movingPoint,
                                 named: only && only.id, open: all ? openId : null });
    ui.map.setCrossings(only && !crossMode ? crossingsOf(only) : all ? crossings() : [], settings().routeStyle, crossView());
    dimMap();
    filterThreats();
    EA.bus.emit('routes-drawn', {});
  }

  /** Що мапа має знати про переправи, крім них самих. */
  function crossView() {
    var rt = opened(), loud = {}, old = [], only = soloRoute();
    (only ? [only] : list()).forEach(function (r) {
      R.detours(r).forEach(function (d) {
        if (!d.ids.some(function (id) { return crossById(id); })) return;
        if (oldRoads[d.key]) old.push(oldRoads[d.key]);
        if (r === rt) d.ids.forEach(function (id) { loud[id] = true; });
      });
    });
    if (rt) {
      linksOf(rt).through.forEach(function (cr) {
        if (R.stateOf(cr).key === 'closed') loud[cr.id] = true;
      });
    }
    /* На етапі «Перевірити» телефон лишає самий маршрут із тим, що на ньому. */
    var on = {}, mine = rt ? knownOf(rt).map(function (k) { return k.c; }) : [];
    mine.forEach(function (c) { on[c.id] = true; });
    return { moving: movingCross, selected: shownCross || shownKnown, loud: loud, old: old, onRoute: on,
             known: !inMode() ? [] : (only && !crossMode) || (rt && stage === 'check' && app().narrow())
               ? mine.concat(knownList().filter(function (c) { return c.id === shownKnown && !on[c.id]; }))
               : knownList() };
  }

  /** Переправи маршруту: на ньому, обійдені ним і та, з якою зараз працюють. */
  function crossingsOf(rt) {
    var l = linksOf(rt), near = l.through.concat(l.past);
    return crossings().filter(function (cr) {
      return near.indexOf(cr) >= 0 || cr.id === shownCross || cr.id === movingCross;
    });
  }

  /* Котрі переправи маршрут проходить і котрі обходить. Рахується по всій
     лінії, а питають про це і перелік, і картка, і мапа, тож відповідь
     тримається до наступної зміни. */
  var links = null;
  function linksOf(rt) {
    links = links || Object.create(null);
    if (links[rt.id]) return links[rt.id];
    var through = R.crossingsOn(rt, crossings()).map(function (c) { return c.crossing; });
    var past = [];
    R.detours(rt).forEach(function (d) {
      d.ids.forEach(function (id) {
        var cr = crossById(id);
        if (cr && past.indexOf(cr) < 0 && through.indexOf(cr) < 0) past.push(cr);
      });
    });
    return (links[rt.id] = { through: through, past: past });
  }

  function byId(id) {
    return list().filter(function (r) { return r.id === id; })[0] || null;
  }
  function crossById(id) {
    return crossings().filter(function (c) { return c.id === id; })[0] || null;
  }

  /** Пересунути точку: мишкою чи новою координатою - те саме. */
  function movePoint(rt, idx, lat, lon) {
    rt.points[idx].lat = lat;
    rt.points[idx].lon = lon;
    /* Пересунута позначка - знання оператора про дорогу, і прокладання її
       більше не викидає: обидві ознаки «поставлено автоматично» знімаються,
       а сама точка стає такою, через яку дорога ОБОВʼЯЗКОВО має пройти. */
    rt.points[idx].viaCrossing = null;
    rt.points[idx].road = false;
    /* Дорога, прокладена до старого місця, новому не відповідає -
       обидві сусідні ділянки стають прямими, доки їх не перекладуть. */
    var no = anchorNo(rt, idx);
    if (no >= 0) invalidateAround(rt, no);
    else invalidateLeg(rt, legOf(rt, idx));
  }

  var HOOKS = {
    onAdd: function (mode, lat, lon) {
      if (mode === 'crossing') {
        placeCrossing(lat, lon);
        return;
      }
      var rt = byId(editing);
      if (!rt) return;
      addPoint(rt, lat, lon, '');
    },
    onMove: function (id, idx, lat, lon) {
      var rt = byId(id);
      if (!rt || !rt.points[idx]) return;
      snapshot(rt);
      movePoint(rt, idx, lat, lon);
      relay(rt);
    },
    onPick: function (id, idx) { editPoint(id, idx); },
    /** Наступний дотик після «Пересунути». */
    onPlace: function (lat, lon) {
      if (movingPoint) {
        var p = movingPoint, rt = opened(), at = rt ? rt.points.indexOf(p) : -1;
        movingPoint = null;
        if (at < 0) { render(); draw(); return; }
        snapshot(rt);
        movePoint(rt, at, lat, lon);
        relay(rt);
        editPoint(rt.id, rt.points.indexOf(p));
        return;
      }
      var cr = crossById(movingCross);
      movingCross = null;
      if (!cr) { render(); draw(); return; }
      beginChange(cr);
      var gone = EA.geo.haversine(cr.lat, cr.lon, lat, lon);
      cr.lat = lat;
      cr.lon = lon;
      links = null;
      editCrossing(cr.id);
      if (!crossChange) beginChange(cr);
      crossChange.moved = gone;
      changeAround(cr);
    },
    onPoi: function (poi) {
      var rt = byId(editing);
      if (!rt || !poi) return;
      /* Лінійна точка інтересу пунктом маршруту бути не може: у лінії
         немає одного «тут», а опорна точка - саме воно. */
      if (poi.geom && poi.geom.path && poi.geom.path.length > 1) {
        ui.toast.simple('warn', 'Це лінія, а не точка',
          EA.report.quoted(poi.name || 'обʼєкт') + ' - лінійний обʼєкт: ' +
          'одного місця, яким його поставити пунктом маршруту, у нього ' +
          'немає. Клацніть по мапі там, де маршрут має пройти.',
          { log: false });
        return;
      }
      addPoint(rt, poi.lat, poi.lon, poi.name);
    },
    onLine: function (id, latlng) {
      /* Клік по лінії в режимі правки ставить вузол саме туди, де клацнули:
         це найкоротший шлях від «лінія йде не тудою» до «вона йде тудою». */
      if (editing !== id) return;
      var rt = byId(id);
      if (!rt) return;
      snapshot(rt);
      var at = insertAt(rt, latlng.lat, latlng.lng);
      rt.points.splice(at, 0, { kind: 'node', lat: latlng.lat, lon: latlng.lng });
      /* Вузол - це вимога пройти саме тут, тож дорога, прокладена повз
         нього, більше не відповідь на поставлене питання. */
      var legNo = anchorNo(rt, at) - 1;
      if (legNo < 0) legNo = legOf(rt, at);
      if (legNo >= 0) invalidateLeg(rt, legNo);
      else invalidateAll(rt);
      relay(rt);
    },
    onCrossing: function (id) { editCrossing(id); },
    onKnown: function (c) { openKnown(c); },
    onCrossingMove: function (id, lat, lon) {
      var cr = crossById(id);
      if (!cr) return;
      cr.lat = lat;
      cr.lon = lon;
      /* Дозвіл одноразовий: пересунули - і позначка знову на замку. */
      movingCross = null;
      links = null;
      /* Переправа переїхала - дороги, які її оминали чи через неї йшли,
         більше не відповідають дійсності. */
      rerouteAll();
    }
  };

  /** Номер ділянки, усередині якої лежить точка з індексом `idx`. */
  function legOf(rt, idx) {
    var pts = rt.points || [], n = -1;
    for (var k = 0; k < idx && k < pts.length; k++) {
      if (pts[k].kind !== 'node') n++;
    }
    return n;
  }

  /** Куди в переліку лягає вузол, поставлений кліком по лінії. */
  function insertAt(rt, lat, lon) {
    var best = 1, bestD = Infinity;
    for (var i = 1; i < rt.points.length; i++) {
      var seg = [{ lat: rt.points[i - 1].lat, lon: rt.points[i - 1].lon },
                 { lat: rt.points[i].lat, lon: rt.points[i].lon }];
      var n = EA.geo.nearestOnPath(lat, lon, seg);
      if (n && n.dist < bestD) { bestD = n.dist; best = i; }
    }
    return best;
  }

  /** Додати пункт у кінець маршруту. */
  function addPoint(rt, lat, lon, name) {
    snapshot(rt);
    rt.points.push({ kind: 'anchor', lat: lat, lon: lon, name: name || '' });
    /* Нова опорна точка додає нову ділянку, і вона починається прямою. */
    R.setLegState(rt, R.legCount(rt) - 1, 'straight');
    if (app().narrow()) ui.map.closePopup();
    relay(rt);
    if (app().narrow()) ui.map.keepInView(lat, lon, 0);
  }

  /** Чи координата над мапою зараз ставить пункт, а не перевіряє місце. */
  function takesCoord() {
    if (!inMode()) return false;
    return (stage === 'build' && !!opened()) || (app().narrow() && (crossMode || tapMoves()));
  }

  function addByCoord(lat, lon) {
    if (app().narrow() && (crossMode || tapMoves())) {
      if (crossMode) placeCrossing(lat, lon); else HOOKS.onPlace(lat, lon);
      ui.map.focus(lat, lon);
      return;
    }
    var rt = opened();
    if (!rt) return;
    addPoint(rt, lat, lon, '');
    ui.map.focus(lat, lon);
    announce('Додано пункт ' + R.anchors(rt).length + '.');
  }

  function startEdit(id) {
    modesOff();
    if (openId !== id) showRest = !ready(byId(id));
    editing = openId = id;
    stage = 'build';
    ui.map.closePopup();
    app().toMap();
    render();
    draw();
    var rt = byId(id);
    if (rt && R.path(rt).length) ui.map.fitPoints(R.path(rt));
  }

  function stopEdit() {
    editing = null;
    ui.map.closePopup();
    render();
    draw();
  }

  /*
   * Режим постановки живе рівно до першої переправи: клік по мапі ставить
   * ОДНУ й режим гасне сам. Доки він увімкнений, над мапою стоїть смуга, яка
   * це каже й дає вийти.
   */
  var crossMode = false;
  var newState = 'ok';           // стан, з яким стане нова переправа

  /** Нова переправа: режим гасне, картка каже наслідок. */
  function placeCrossing(lat, lon) {
    var cr = R.newCrossing(lat, lon, '', newState);
    crossMode = false;
    beginChange(null);
    settings().crossings = crossings().concat([cr]);
    commit({ crossings: true, match: false });
    editCrossing(cr.id);
    if (newState !== 'ok') changeAround(cr);
  }

  /* Переправа, яку зараз дозволено тягати. Дозвіл дає кнопка в картці й
     знімає перший же рух: випадковий промах по мапі не має переносити
     переїзд на кілометр і перекладати цим маршрути. */
  var movingCross = null;

  function startCrossingMode() {
    if (crossMode) { stopCrossingMode(); return; }
    modesOff();
    crossMode = true;
    newState = 'ok';
    ui.map.closePopup();
    app().toMap();
    render();
    draw();
  }

  function stopCrossingMode() {
    crossMode = false;
    autoEdit();
    render();
    draw();
  }

  /* До 860 px «Пересунути» - це наступний дотик, а не перетягування. */
  var movingPoint = null;       // точка маршруту, яку переносять
  var shownPoint = null;        // точка, чию картку відкрито
  function tapMoves() { return app().narrow() && !!(movingPoint || movingCross); }

  function stopMoving() {
    var p = movingPoint, id = movingCross;
    movingCross = movingPoint = null;
    autoEdit();
    render();
    draw();
    if (!app().narrow()) return;
    if (p && opened()) editPoint(openId, opened().points.indexOf(p));
    else if (id) editCrossing(id);
  }

  /** Крок назад або вперед у побудові - наявним стосом. */
  function historyStep(rt, step) {
    if (!step(rt)) return;
    delete layState[rt.id];
    ui.map.closePopup();
    relay(rt);
  }

  /** Кнопки побудови: відміна й повтор. */
  function buildTools(rt) {
    return [['undo', 'Скасувати дію', canUndo(rt), undo],
            ['redo', 'Повторити дію', canRedo(rt), redo]].map(function (d) {
      var b = el('button', { class: 'btn btn--icon', type: 'button', 'data-key': d[0],
                             title: d[1], 'aria-label': d[1], html: ui.icon(d[0]) });
      /* `aria-disabled`: вимкнена кнопка губила б фокус на останньому кроці. */
      if (!d[2]) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', function () { historyStep(rt, d[3]); });
      return b;
    });
  }

  /* Відкритий маршрут стоїть на мапі сам: зі своїми пунктами, вузлами,
     переправами й загрозами. Решту - інші загрози, точки інтересу й маршрути -
     вмикає кнопка «Загрози». Сховане й далі перевіряється. Це погляд, а не
     налаштування: у базу він не пишеться, і кожен відкритий маршрут починає
     з нього. Новий маршрут починає з повної мапи: його ще нема з чого вести. */
  var showRest = false;

  /** Маршрут, який зараз стоїть на мапі сам, або null. */
  function soloRoute() { return inMode() && !showRest ? opened() : null; }

  /** Джерела ворога є, а котрі загрози його - невідомо. Ховати їх тоді не
      можна: порожня мапа читалася б як безпечна. */
  function threatsUnsure(rt) { return !!app().loadedCats().length && !hitsOf(rt); }

  function restBtn(iconOnly) {
    var b = el('button', { class: 'btn ' + (iconOnly ? 'btn--icon btn--bare' : 'btn--sm') + ' rt-solo',
      type: 'button', 'data-key': 'solo', 'aria-pressed': String(showRest),
      title: showRest ? 'Лишити на мапі тільки цей маршрут і його загрози'
                      : 'Показати решту загроз, точки інтересу й інші маршрути' }, [
      el('span', { html: ui.icon(showRest ? 'eye' : 'eye-off') }),
      iconOnly ? null : el('span', { text: 'Загрози' })]);
    if (iconOnly) b.setAttribute('aria-label', 'Загрози');
    b.addEventListener('click', function () {
      showRest = !showRest;
      render();
      draw();
    });
    return b;
  }
  /** Що саме зараз сховано. Мовчазний фільтр загроз забувають вимкнути. */
  function restNote(rt) {
    if (showRest) return null;
    return threatsUnsure(rt)
      ? warnLine('Загрози не сховано: цей маршрут зараз не перевіряється, тож невідомо, які з них його.')
      : el('p', { class: 'rt-solo-note', text: 'На мапі лише цей маршрут і його загрози. Решту сховано, але вона перевіряється.' });
  }
  function filterThreats() {
    var rt = soloRoute();
    ui.map.setOnlyRoute(rt && rt.id, rt && threatsUnsure(rt));
  }

  /** «Готово»: побудову закінчено. */
  function doneBtn(rt) {
    var b = btn('Готово', 'btn--primary', function () {
      editing = null;
      if (ready(rt)) stage = 'check';
      ui.map.closePopup();
      render();
      draw();
      focusKey('stage:' + stage);
    });
    b.dataset.key = 'done';
    return b;
  }

  /** Ліва панель згорнулася: її кнопки побудови переходять у смугу. */
  function foldChanged() { if (booted) renderStrip(); }

  /** До 860 px режим каже шторка, а на самій мапі - кілька слів. */
  function renderHint() {
    var n = $('#mapHint');
    if (!n) return;
    var rt = opened(), text = '';
    if (inMode() && app().narrow()) {
      if (crossMode) text = 'Торкніться мапи, де вона стоїть';
      else if (tapMoves()) text = 'Торкніться нового місця';
      else if (rt && stage === 'build' && !R.anchors(rt).length) text = 'Торкніться мапи, щоб поставити пункт 1';
    }
    if (n.textContent !== text) n.textContent = text;
    n.hidden = !text;
  }

  /** Смуга над мапою: що зараз означає клік і як із цього вийти. */
  function renderStrip() {
    var box = $('#mapStrip');
    if (!box) return;
    var go = $('#coordGoBtn');
    if (go) {
      var adds = takesCoord();
      go.innerHTML = ui.icon(adds ? 'plus' : 'search');
      go.title = !adds ? 'Перевірити' : crossMode ? 'Поставити переправу'
        : tapMoves() ? 'Перенести сюди' : 'Додати пункт';
      go.setAttribute('aria-label', go.title);
    }
    renderHint();
    if (app().narrow()) {
      if (!box.hidden) { box.hidden = true; ui.clear(box); ui.map.invalidate(); }
      return;
    }
    var had = box.contains(document.activeElement);
    var hadKey = had && document.activeElement.dataset.key;
    ui.clear(box);
    var rt = editing ? byId(editing) : null, title = '', text = '', acts = [];
    if (rt) {
      title = 'Побудова.';
      text = 'Клік по мапі ставить пункт, клік по лінії вигинає її, перетягування пересуває.';
      /* Кнопки стоять у панелі, поруч із пунктами. Згорнута панель їх не
         показує, і тоді вони тут: режим без виходу лишати не можна. */
      if (app().leftFolded()) acts = buildTools(rt).concat(restBtn(true), doneBtn(rt));
    } else if (crossMode) {
      title = 'Нова переправа.';
      text = 'Виберіть стан і клікніть по мапі, де вона стоїть.';
      acts = [statePicker(newState, 24, function (key) { newState = key; }), btn('Скасувати', '', function () { stopCrossingMode(); focusKey('new-cross'); })];
    } else if (movingCross && crossById(movingCross)) {
      title = 'Перенесення.';
      text = 'Перетягніть ' + R.crossingName(crossById(movingCross)) +
             ' на нове місце. Після цього позначка знову закріпиться.';
      acts = [btn('Скасувати перенесення', '', stopMoving)];
    }
    var was = box.hidden;
    box.hidden = !title;
    if (title) {
      box.appendChild(el('p', { class: 'map-strip__text' }, [
        el('strong', { text: title }), document.createTextNode(' ' + text)]));
      acts.forEach(function (b) { box.appendChild(b); });
      ui.hydrateIcons(box);
      if (had) { var n = (hadKey && box.querySelector('[data-key="' + hadKey + '"]')) ||
                      box.querySelector('button:not([disabled])'); if (n) n.focus(); }
    }
    if (was !== box.hidden) ui.map.invalidate();
  }

  /* ------------------------------------------------------------------ *
   * Картки пункту й переправи
   * ------------------------------------------------------------------ */

  /**
   * Прибрати точку разом із дорогою, яку клали через неї.
   *
   * Самого пункту мало: вершини дороги вели до місця, якого в маршруті вже
   * немає, і лінія й далі заїжджала б туди. Дві ділянки стають однією.
   */
  function dropPoint(rt, idx) {
    var p = rt.points[idx];
    if (!p) return;
    var no = anchorNo(rt, idx);
    if (no < 0) {
      invalidateLeg(rt, legOf(rt, idx));
      /* Вершину дороги вже прибрала сама `invalidateLeg`. */
      var left = rt.points.indexOf(p);
      if (left >= 0) rt.points.splice(left, 1);
      return;
    }
    invalidateAround(rt, no);
    rt.points.splice(rt.points.indexOf(p), 1);
    trimEnds(rt);
    joinLegs(rt, no);
  }

  /** Вузли перед першим і після останнього пункту нікуди не ведуть. */
  function trimEnds(rt) {
    while (rt.points.length && rt.points[0].kind === 'node') rt.points.shift();
    while (rt.points.length && rt.points[rt.points.length - 1].kind === 'node') {
      rt.points.pop();
    }
  }

  /** Пункт `no` більше не ділить маршрут: ділянки обабіч нього - одна. */
  function joinLegs(rt, no) {
    if (rt.legs && rt.legs.length) rt.legs.splice(Math.min(no, rt.legs.length - 1), 1);
    if (no > 0 && no - 1 < R.legCount(rt)) invalidateLeg(rt, no - 1);
    else R.setLegState(rt, -1, '');
  }

  /** Змінити рід точки. Кінці маршруту вузлами не бувають. */
  function setKind(rt, p, kind) {
    var idx = rt.points.indexOf(p);
    if (kind === 'node') {
      var no = anchorNo(rt, idx);
      /* Рід точки лінії з файла не міняє: форма та сама. */
      var asIs = isFileLeg(rt, no - 1) && isFileLeg(rt, no);
      invalidateAround(rt, no);
      p.kind = 'node';
      joinLegs(rt, no);
      if (asIs) R.setLegState(rt, no - 1, 'file');
    } else {
      var leg = legOf(rt, idx), whole = isFileLeg(rt, leg);
      invalidateLeg(rt, leg);
      p.kind = 'anchor';
      if (rt.legs) rt.legs.splice(leg, 0, 'straight');
      invalidateLeg(rt, leg);
      invalidateLeg(rt, leg + 1);
      if (whole) {
        R.setLegState(rt, leg, 'file');
        R.setLegState(rt, leg + 1, 'file');
      }
    }
  }

  /** Шапка картки на мапі: назва, координата, хрестик. */
  function cardHead(title, lat, lon, opts) {
    var o = opts || {};
    var name = el(o.onTitle ? 'button' : 'div', { class: 'cross-card__title', text: title,
      type: o.onTitle ? 'button' : null, title: o.onTitle ? 'Змінити назву' : null });
    if (o.onTitle) name.addEventListener('click', o.onTitle);
    var x = el('button', { class: 'btn btn--icon btn--bare', type: 'button', title: 'Закрити',
                           'aria-label': 'Закрити', html: ui.icon('close') });
    x.addEventListener('click', function () { ui.map.closePopup(); });
    return el('div', { class: 'cross-card__head' }, [
      el('div', { class: 'cross-card__name' }, [name,
        el('div', { class: 'cross-card__coord', text: fmt(lat, lon) })]), o.extra || null, x]);
  }

  function segmented(label, items, value) {
    var box = el('div', { class: 'segmented', role: 'group', 'aria-label': label });
    box.value = value;
    items.forEach(function (it) {
      var b = el('button', { type: 'button', text: it.label, 'aria-pressed': String(it.key === value) });
      b.disabled = !!it.disabled;
      b.addEventListener('click', function () {
        box.value = it.key;
        [].forEach.call(box.children, function (n) { n.setAttribute('aria-pressed', String(n === b)); });
      });
      box.appendChild(b);
    });
    return box;
  }

  function trashBtn(label, run) {
    var b = el('button', { class: 'btn btn--icon', type: 'button', title: label,
                           'aria-label': label, html: ui.icon('trash') });
    b.addEventListener('click', run);
    return b;
  }

  function editPoint(id, idx) {
    var rt = byId(id);
    if (!rt || !rt.points[idx]) return;
    if (app().narrow()) { phonePoint(rt, rt.points[idx]); return; }
    var p = rt.points[idx];
    var no = anchorNo(rt, idx), isAnchor = no >= 0;
    var name = el('input', { class: 'input', type: 'text', value: p.name || '' });
    /* Кінець маршруту вузлом не буває: вузол веде лінію між пунктами. */
    var kind = segmented('Рід', [
      { key: 'anchor', label: 'Пункт' },
      { key: 'node', label: 'Вузол', disabled: isAnchor && (no === 0 || no === R.legCount(rt)) }
    ], isAnchor ? 'anchor' : 'node');

    var box = el('div', { class: 'cross-card' }, [
      cardHead(isAnchor ? 'Пункт ' + (no + 1) : 'Вузол', p.lat, p.lon),
      ui.field('Назва', name),
      el('div', { class: 'field' }, [el('span', { class: 'field__label', text: 'Рід' }), kind]),
      el('p', { class: 'hint', text: 'Назви пунктів ідуть у запит, вузол лише вигинає лінію.' })
    ]);
    box.appendChild(el('div', { class: 'cross-card__foot' }, [
      btn('Зберегти', 'btn--primary', function () {
        ui.map.closePopup();
        if (rt.points.indexOf(p) < 0) return;
        snapshot(rt);
        p.name = name.value.trim();
        if ((kind.value === 'node') === (p.kind === 'node')) { commit(); return; }
        p.road = false;
        p.viaCrossing = null;
        setKind(rt, p, kind.value);
        relay(rt);
      }),
      trashBtn(isAnchor ? 'Прибрати пункт ' + (no + 1) : 'Прибрати вузол',
               function () { removePoint(rt, p); })
    ]));
    ui.map.openCard(p.lat, p.lon, box);
  }

  /** Картка пункту до 860 px: зміни одразу, «Пересунути» - наступним дотиком. */
  function phonePoint(rt, p) {
    var no = anchorNo(rt, rt.points.indexOf(p)), isAnchor = no >= 0, count = R.anchors(rt).length;
    var again = function () {
      var at = rt.points.indexOf(p);
      if (at >= 0) phonePoint(rt, p);
    };
    var name = el('input', { class: 'input', type: 'text', value: p.name || '',
                             placeholder: 'Назву не вказано' });
    function take() {
      if (rt.points.indexOf(p) < 0 || name.value.trim() === (p.name || '')) return;
      snapshot(rt);
      p.name = name.value.trim();
      setTimeout(function () { commit(); }, 250);
    }
    name.addEventListener('blur', take);
    var kind = segmented('Рід', [
      { key: 'anchor', label: 'Пункт' },
      { key: 'node', label: 'Вузол', disabled: isAnchor && (no === 0 || no === count - 1) }
    ], isAnchor ? 'anchor' : 'node');
    kind.addEventListener('click', function () {
      if ((kind.value === 'node') === (p.kind === 'node')) return;
      take();
      snapshot(rt);
      p.road = false;
      p.viaCrossing = null;
      setKind(rt, p, kind.value);
      relay(rt);
      again();
    });
    function shift(by, icon, label) {
      var b = iconBtn(icon, label, '', function () {
        take();
        shiftStop(rt, no, by);
        again();
      });
      b.disabled = no + by < 0 || no + by >= count;
      return b;
    }
    var move = iconBtn('move', 'Пересунути', 'btn--primary', function () {
      take();
      ui.map.closePopup();
      modesOff();
      movingPoint = p;
      app().toMap();
      render();
      draw();
    });
    var box = el('div', { class: 'cross-card' }, [
      cardHead(isAnchor ? 'Пункт ' + (no + 1) + ' із ' + count : 'Вузол', p.lat, p.lon, {
        extra: trashBtn(isAnchor ? 'Прибрати пункт ' + (no + 1) : 'Прибрати вузол',
                        function () { removePoint(rt, p); }) }),
      isAnchor ? ui.field('Назва для запиту', name) : null, kind,
      el('p', { class: 'hint', text: 'Назви пунктів ідуть у запит, вузол лише вигинає лінію.' }),
      el('div', { class: 'cross-card__foot' }, isAnchor
        ? [shift(-1, 'chevron-up', 'Раніше'), shift(1, 'chevron-down', 'Пізніше'), move] : [move])
    ]);
    ui.hydrateIcons(box);
    ui.map.openCard(p.lat, p.lon, box, function () {
      take();
      if (shownPoint === p) { shownPoint = null; draw(); }
    });
    shownPoint = p;
    draw();
  }

  /** Пункт `no` раніше чи пізніше на одну позицію. */
  function shiftStop(rt, no, by) {
    var idxs = [];
    rt.points.forEach(function (q, i) { if (q.kind !== 'node') idxs.push(i); });
    if (idxs[no] == null || idxs[no + by] == null) return;
    moveStop(rt, idxs[no], idxs[no + by]);
    announce('Пункт переставлено: тепер він ' + (no + by + 1) + ' із ' + idxs.length + '.');
  }

  /**
   * Три знаки, з яких вибирають стан. Натиск вибирає одразу; стрілки лише
   * переносять фокус - стан, що міняється на кожен натиск стрілки, перекладав
   * би маршрути дорогою до потрібного знака.
   */
  function statePicker(value, size, pick) {
    var box = el('div', { class: 'cross-states', role: 'radiogroup', 'aria-label': 'Стан переправи' });
    var all = R.STATES.map(function (s) {
      var b = el('button', { class: 'cross-states__item', type: 'button', role: 'radio',
                             'data-key': 'state:' + s.key }, [
        ui.map.crossGlyph(s.key, size), el('span', { text: s.label })]);
      b.addEventListener('click', function () { box.show(s.key); pick(s.key); });
      box.appendChild(b);
      return b;
    });
    box.show = function (key) {
      R.STATES.forEach(function (s, i) {
        all[i].setAttribute('aria-checked', String(s.key === key));
        all[i].tabIndex = s.key === key || (!key && !i) ? 0 : -1;
      });
    };
    box.addEventListener('keydown', function (ev) {
      var d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
      var i = all.indexOf(document.activeElement);
      if (!d || i < 0) return;
      ev.preventDefault();
      all[(i + d + all.length) % all.length].focus();
    });
    box.show(value);
    return box;
  }

  /*
   * Картка переправи - на мапі, а не в діалозі.
   *
   * Переправу правлять, дивлячись на знімок: чи справді міст тут, чи з'їзд на
   * тому боці. «Зберегти» немає: стан міняється натиском на знак, назва й
   * примітка записуються, коли поле втрачає фокус.
   */
  function crossingCard(id) {
    var cr = crossById(id);
    if (!cr) return null;
    var narrow = app().narrow();
    var name = el('input', { class: 'input', type: 'text', value: cr.name || '',
                             placeholder: 'Назву не вказано' });
    var note = el('input', { class: 'input', type: 'text', value: cr.note || '',
                             placeholder: 'Вантажність, час, хто перевіряв' });
    var nameBox = ui.field('Назва', name);
    var effect = el('div', { class: 'cross-card__effect', role: 'status' });
    var trash = trashBtn('Видалити переправу', function () { dropCrossing(id); });
    var head = cardHead(R.crossingName(cr), cr.lat, cr.lon, narrow ? {
      extra: trash,
      onTitle: function () {
        nameBox.hidden = !nameBox.hidden;
        if (!nameBox.hidden) name.focus();
      }
    } : null);
    var states = statePicker(R.stateOf(cr).key, 44, function (key) {
      if (!crossById(id) || R.stateOf(cr).key === key) return;
      beginChange(cr);
      cr.state = key;
      changeAround(cr);
    });
    nameBox.hidden = narrow;

    /* Панель перемальовується з запізненням: поле втрачає фокус від натиску
       на іншу кнопку, і панель, перебудована на півдорозі, з'їла б цей натиск. */
    function take() {
      if (crossById(id) !== cr) return;
      var n = name.value.trim(), t = note.value.trim();
      if (n === (cr.name || '') && t === (cr.note || '')) return;
      cr.name = n;
      cr.note = t;
      head.querySelector('.cross-card__title').textContent = R.crossingName(cr);
      save('crossings', crossings());
      setTimeout(function () { render(); draw(); }, 250);
    }
    name.addEventListener('blur', take);
    note.addEventListener('blur', take);

    var move = iconBtn('move', 'Пересунути', '', function () {
      take();
      ui.map.closePopup();
      modesOff();
      movingCross = id;
      app().toMap();
      render();
      draw();
    });
    var done = iconBtn('check', 'Готово', 'btn--primary', function () { ui.map.closePopup(); });
    var box = el('div', { class: 'cross-card' }, [
      head, nameBox,
      el('div', { class: 'field' }, [narrow ? null : el('span', { class: 'field__label', text: 'Стан' }), states]),
      narrow ? effect : null, ui.field('Примітка', note), narrow ? null : effect,
      el('div', { class: 'cross-card__foot' }, narrow ? [move, done] : [done, move, trash])
    ]);
    box.take = take;
    box.sync = function () {
      if (crossById(id) !== cr) return;
      states.show(R.stateOf(cr).key);
      ui.clear(effect);
      var e = crossEffect(cr);
      var text = el('div', { class: 'cross-card__lines' });
      if (e.busy) {
        text.appendChild(el('p', {}, [el('span', { class: 'spinner', 'aria-hidden': 'true' }),
                                      document.createTextNode(' Шукаю іншу дорогу')]));
      }
      e.lines.forEach(function (t) { text.appendChild(el('p', { text: t })); });
      effect.appendChild(text);
      if (e.undo) {
        var back = el('button', { class: 'link-btn', type: 'button', text: 'Скасувати' });
        back.addEventListener('click', function () {
          undoChange();
          var on = states.querySelector('[aria-checked="true"]');
          if (on) on.focus();
        });
        effect.appendChild(back);
      }
    };
    box.sync();
    ui.hydrateIcons(box);
    return box;
  }

  /*
   * Картка моста чи броду з карти. Стану в нього немає, і доки оператор його не
   * вибере, переправою він не стає: ні в перелік, ні в обхід, ні в набір даних.
   */
  var shownKnown = null;
  function openKnown(c) {
    var narrow = app().narrow(), ford = c.kind === 'ford';
    var place = EA.gazetteer.resolve(c.lat, c.lon);
    var states = statePicker(null, 44, function (key) { adoptKnown(c, key, place); });
    var box = el('div', { class: 'cross-card' }, [
      cardHead(R.knownName(c), c.lat, c.lon),
      el('p', { class: 'rt-note', text: 'Стан невідомий' +
        (c.len ? ', довжина ' + fmtKm(c.len) : '') + '. ' +
        (ford ? 'Брід' : 'Міст') + ' узято з карти OpenStreetMap: чи можна ним проїхати зараз, вона не знає.' }),
      el('div', { class: 'field' }, [
        el('span', { class: 'field__label', text: 'Вкажіть стан, щоб він став вашою переправою' }), states])
    ]);
    ui.map.openCard(c.lat, c.lon, box, function () {
      if (shownKnown !== c.id) return;
      shownKnown = null;
      autoEdit();
      render();
      draw();
    });
    shownKnown = c.id;
    if (narrow) render();
    draw();
  }

  function adoptKnown(c, key, place) {
    var cr = R.newCrossing(c.lat, c.lon, R.knownName(c) + (!c.name && place ? ', ' + place.label : ''), key);
    crossMode = false;
    shownKnown = null;
    beginChange(null);
    settings().crossings = crossings().concat([cr]);
    commit({ crossings: true, match: false });
    editCrossing(cr.id);
    var on = shownCard && shownCard.querySelector('.cross-states [aria-checked="true"]');
    if (on) on.focus();
    if (key !== 'ok') changeAround(cr);
  }

  /** Що карта знає про мости на маршруті, і де вона мовчить. */
  function knownBlock(box, rt) {
    var on = knownOf(rt), blind = blindDistricts(rt);
    if (on.length) {
      var ul = el('ul', { class: 'rt-hits' });
      on.forEach(function (k, n) {
        var place = EA.gazetteer.resolve(k.c.lat, k.c.lon);
        var b = el('button', { class: 'rt-hit', type: 'button', 'data-key': 'known:' + n }, [
          ui.map.crossGlyph(k.c.kind, 24),
          el('span', { class: 'rt-hit__body' }, [
            el('span', { class: 'rt-hit__name', text: R.knownName(k.c) }),
            el('span', { class: 'rt-hit__where', text: fmtKm(k.along) + ' від старту' +
              (place ? ', ' + place.label : '') })])]);
        b.addEventListener('click', function () {
          app().toMap();
          ui.map.focus(k.c.lat, k.c.lon, 16);
          openKnown(k.c);
        });
        ul.appendChild(el('li', {}, [b]));
      });
      var more = el('details', { class: 'rt-known' }, [
        el('summary', { 'data-key': 'known', text: 'Стан невідомий: ' + R.knownCount(on.map(function (k) { return k.c; })) }),
        el('p', { class: 'rt-note', text: 'Взято з карти OpenStreetMap. Відкрийте й вкажіть стан тих, про які знаєте.' }),
        ul]);
      more.open = knownOpen;
      more.addEventListener('toggle', function () { knownOpen = more.open; });
      box.appendChild(more);
    }
    if (!blind.length) return;
    var busy = blind.some(function (d) { return fetching[d.id]; });
    var line = warnLine(busy ? 'Завантажую мости й дороги району.'
      : 'Мости з карти не завантажено: ' + blind.map(function (d) { return d.name; }).join(', ') + '.');
    box.appendChild(line);
    if (busy) return;
    var get = btn('Завантажити мости й дороги', '', function () {
      blind.reduce(function (chain, d) {
        return chain.then(function () { return fetchDistrict(d.id); });
      }, Promise.resolve()).catch(function (err) {
        ui.toast.simple('err', 'Мости не завантажено', err.message + '.');
      });
    });
    get.dataset.key = 'get-bridges';
    box.appendChild(get);
  }
  var knownOpen = false;

  var shownCard = null;         // вузол відкритої картки переправи

  /** Відкрити картку переправи на мапі. */
  function editCrossing(id) {
    var cr = crossById(id);
    if (!cr) return;
    if (crossChange && crossChange.id !== id) crossChange = null;
    var card = crossingCard(id);
    ui.map.openCard(cr.lat, cr.lon, card, function () {
      card.take();
      if (shownCard !== card) return;
      shownCard = null;
      shownCross = null;
      if (crossChange && !crossChange.busy) crossChange = null;
      autoEdit();
      render();
      draw();
    });
    shownCard = card;
    shownCross = id;
    render();
    draw();
  }

  /* ---- Зміна переправи, яку можна скасувати ---------------------------
   *
   * Одна, остання: `was` - якою переправа була, `routes` - якими були лінії
   * маршрутів, які зміна переклала. Поки дорога шукається, стан можна
   * змінити ще раз, і «як було» лишається першим.
   * -------------------------------------------------------------------- */
  var crossChange = null;

  function beginChange(cr) {
    if (cr && crossChange && crossChange.id === cr.id && crossChange.busy) return;
    crossChange = cr ? { id: cr.id, was: { state: cr.state, lat: cr.lat, lon: cr.lon },
                         routes: {}, done: [], busy: false } : null;
  }

  function changeAround(cr) {
    if (!crossChange) crossChange = { id: cr.id, was: null, routes: {}, done: [], busy: false };
    var ch = crossChange;
    ch.busy = true;
    links = null;
    return rerouteAll(ch);
  }

  function undoChange() {
    var ch = crossChange, cr = ch && crossById(ch.id);
    if (!cr || !ch.was) return;
    cr.state = ch.was.state;
    cr.lat = ch.was.lat;
    cr.lon = ch.was.lon;
    Object.keys(ch.routes).forEach(function (id) {
      var rt = byId(id);
      if (!rt) return;
      reshape(rt, ch.routes[id].shape);
      if (history[id]) history[id].length = Math.min(history[id].length, ch.routes[id].undo);
      delete layState[id];
    });
    crossChange = null;
    rerouteRun++;
    commit({ crossings: true });
    syncCard();
  }

  function syncCard() { if (shownCard) { shownCard.sync(); ui.map.updateCard(); } }

  /** Чи маршрут біля цієї переправи йде дорогою, яку поклав застосунок. */
  function onRoad(rt, cr) {
    return !isManual(rt) && R.legState(rt, R.legAt(rt, cr.lat, cr.lon)) === 'road';
  }

  /** Що ця переправа значить для маршрутів: рядки під знаками. */
  function crossEffect(cr) {
    var ch = crossChange && crossChange.id === cr.id ? crossChange : null;
    var out = { lines: [], busy: !!(ch && ch.busy), undo: false };
    if (ch && ch.was && (Object.keys(ch.routes).length || ch.moved)) out.undo = true;
    if (ch && ch.moved) out.lines.push(fmtKm(ch.moved) + ' від попереднього місця.');
    if (out.busy) return out;
    list().forEach(function (rt) {
      var l = linksOf(rt), name = R.routeName(rt);
      if (l.past.indexOf(cr) >= 0) {
        var d = ch && ch.done.filter(function (x) { return x.rt === rt; })[0];
        if (!d) { out.lines.push(name + ' її обходить.'); return; }
        var now = R.length(rt), more = now - d.was;
        out.lines.push(name + ' іде іншою дорогою: ' + fmtKm(now) +
                       (more >= 1 ? ', на ' + fmtKm(more) + ' довше' : '') + '.');
      } else if (l.through.indexOf(cr) >= 0) {
        var st = layState[rt.id] || {};
        var closed = R.stateOf(cr).key === 'closed';
        out.lines.push(closed && onRoad(rt, cr) && !st.error
          ? 'Іншої дороги немає, ' + name + ' іде через неї.'
          : name + ' іде через неї' + (closed && st.error ? ', дороги не завантажено' : '') + '.');
      }
    });
    if (!out.lines.length) out.lines.push('Жоден маршрут через неї не йде.');
    return out;
  }

  /** Стан переправ змінився - перекласти ті маршрути, які його слухають.
      `ch` - зміна, яку веде відкрита картка: наслідок каже вона, а не тост. */
  var rerouteRun = 0;
  function rerouteAll(ch) {
    var run = ++rerouteRun;
    commit({ crossings: true, match: false });
    syncCard();
    var chain = Promise.resolve(), laid = [], at = epoch;
    list().forEach(function (rt) {
      /* Лише те, чого зміна справді торкнулася: маршрут, повз який лежить
         переправа, або той, що колись обходив закриту. */
      if (isManual(rt) || !roadPoints(rt).length) return;
      if (!rt.detoured && !R.crossingsOn(rt, crossings()).length) return;
      chain = chain.then(function () {
        if (!alive(rt) || run !== rerouteRun) return null;
        var before = shape(rt), undoAt = (history[rt.id] || []).length;
        var was = R.length(rt);
        return layRoute(rt, { again: true }).then(function (res) {
          if (res.gone) return;
          layState[rt.id] = { result: res };
          if (shape(rt) !== before) {
            (history[rt.id] || (history[rt.id] = [])).push(before);
            delete future[rt.id];
            if (ch && !ch.routes[rt.id]) ch.routes[rt.id] = { shape: before, undo: undoAt };
          }
          laid.push({ rt: rt, res: res, was: was });
        }, function (err) {
          if (alive(rt)) {
            layState[rt.id] = { error: err.message, need: err.need,
                                offline: err.offline, outside: err.outside };
          }
        });
      });
    });
    function done() {
      if (at !== epoch || run !== rerouteRun) return;
      if (ch) { ch.busy = false; ch.done = laid; }
      commit({ crossings: true });
      syncCard();
      if (ch && shownCross === ch.id) return;
      if (crossChange === ch) crossChange = null;
      /* Обхід - це зміна маршруту, за якою оператор і ставив переправу.
         Сказати треба і те, що він знайшовся, і наскільки довшим став
         шлях: рішення їхати чи не їхати ухвалюють по кілометрах. */
      var done = laid.filter(function (it) { return it.res.laid; });
      if (done.length) {
        ui.toast.simple('ok', 'Дорогу оновлено: ' + done.map(function (it) {
          return R.routeName(it.rt);
        }).join(', '), done.filter(function (it) { return it.res.detours; }).map(function (it) {
          var now = R.length(it.rt), more = now - it.was;
          return R.routeName(it.rt) + ' обходить непрохідну: ' + fmtKm(now) +
                 (more > 0 ? ', на ' + fmtKm(more) + ' довше' : '') + '.';
        }).join(' ') || null);
      }
      laid.forEach(function (it) {
        if (it.res.stuck && it.res.stuck.length) announceStuck(it.rt, it.res.stuck);
      });
    }
    return chain.then(done, done);
  }

  /*
   * Непрохідна переправа, повз яку не веде жодна знайдена дорога.
   *
   * Дороги біля закритого випадають із графа, тож «іншої дороги немає» тут -
   * відповідь по всіх дорогах району, а не по кількох спробах. Проїзд, якого
   * OSM не знає, показує людина: вузлом або ручним веденням.
   */
  function stuckText(stuck) {
    return 'Усі дороги району ведуть через ' +
      (stuck.length > 1 ? 'непрохідні ' : 'непрохідну ') +
      stuck.map(function (cr) { return R.crossingName(cr); }).join(', ') +
      '. На мапі маршрут іде через ' + (stuck.length > 1 ? 'них.' : 'неї.');
  }

  function announceStuck(rt, stuck) {
    /* У відкритому маршруті це саме каже блок доріг. */
    if (inMode() && openId === rt.id && stage === 'build') return;
    ui.toast.simple('warn', 'Іншої дороги немає: ' + R.routeName(rt), stuckText(stuck));
  }

  /* ------------------------------------------------------------------ *
   * Етап 3: запит на переміщення
   *
   * Поля й перегляд стоять на місці мапи: на цьому етапі її не читають.
   * Збігів і загроз тут немає навмисно - запит читає той, хто дає дозвіл,
   * і форма його стала.
   * ------------------------------------------------------------------ */

  var askFor = null;            // маршрут, чий запит зараз на екрані
  var askPreview = null;

  /**
   * Назви пунктів, з яких складається рядок «Маршрут руху»: ліворуч у панелі,
   * а на вузькому - над полями запиту. Віддає функцію, що звіряє поля з
   * маршрутом: ту саму назву могли змінити в іншому з двох місць.
   */
  function namesList(box, rt) {
    var rows = [];
    box.appendChild(el('h3', { class: 'rt-names__title', text: 'Назви пунктів у запиті' }));
    var ol = el('ol', { class: 'rt-names' }), known = false;
    R.anchors(rt).forEach(function (p, i) {
      var g = p.name ? null : EA.gazetteer.resolve(p.lat, p.lon);
      if (g) known = true;
      var inp = el('input', { class: 'input', type: 'text', value: p.name || (g ? g.name : ''),
        placeholder: 'Назву не вказано', 'aria-label': 'Назва пункту ' + (i + 1),
        'data-key': 'name:' + i });
      inp.addEventListener('input', function () {
        p.name = inp.value.trim();
        if (askPreview) askPreview();
      });
      inp.addEventListener('change', function () { save('routes', list()); draw(); });
      rows.push({ p: p, inp: inp, auto: g ? g.name : '' });
      ol.appendChild(el('li', {}, [el('span', { class: 'rt-stop__no', text: String(i + 1) }), inp]));
    });
    box.appendChild(ol);
    if (known) {
      box.appendChild(el('p', { class: 'rt-note',
        text: 'Назви підставив довідник населених пунктів. Їх можна змінити.' }));
    } else if (!R.places(rt, EA.gazetteer).length) {
      box.appendChild(el('p', { class: 'rt-note',
        text: 'Довідник не знає населених пунктів поруч. Впишіть назви самі.' }));
    }
    return function () {
      rows.forEach(function (r) {
        if (r.inp !== document.activeElement) r.inp.value = r.p.name || r.auto;
      });
    };
  }

  function namesStage(box, rt) {
    namesList(box, rt);
  }

  function renderAsk() {
    var box = $('#routeAsk');
    if (!box) return;
    var rt = inMode() && stage === 'ask' ? opened() : null;
    if (askFor === (rt && rt.id)) {
      if (rt && askPreview) askPreview();
      return;
    }
    askFor = rt ? rt.id : null;
    askPreview = null;
    ui.clear(box);
    box.hidden = !rt;
    if (rt) {
      $('#workspace').dataset.ask = 'on';
      buildAsk(box, rt);
      ui.hydrateIcons(box);
    } else {
      delete $('#workspace').dataset.ask;
      ui.map.invalidate();
    }
  }

  function buildAsk(box, rt) {
    rt.fields = rt.fields || {};
    var gap = el('div', { class: 'ask__gap', role: 'status' });
    var grid = el('div', { class: 'ask__grid' });
    var out = el('div', { class: 'ask__text', tabindex: '0', role: 'group',
                          'aria-label': 'Перегляд запиту' });

    /* На вузькому лівої панелі поруч немає, тож етапи й назви пунктів стоять
       тут, над полями: увесь запит - один екран, як і на широкому. */
    var title = el('h2', { class: 'rt-head__title' });
    var toRoutes = el('button', { class: 'btn btn--icon btn--bare', type: 'button',
      title: 'Назад до списку', 'aria-label': 'Назад до списку', html: ui.icon('chevron-left') });
    toRoutes.addEventListener('click', toList);
    var sub = el('p', { class: 'sheet__sub' });
    var route = el('div', { class: 'ask__route' }, [
      el('div', { class: 'rt-head rt-head--one' }, [toRoutes,
        el('div', { class: 'sheet__name' }, [title, sub]),
        dotsBtn('Дії з маршрутом', 'ask-menu', function () { return routeMenu(rt); }), closeAskBtn()]),
      stepsBar(rt, true)]);
    var syncNames = namesList(route, rt);

    /* До 860 px запит - два екрани: поля, а за «Переглянути» - текст. */
    var count = el('div', { class: 'ask__count', role: 'status' });
    var look = btn('Переглянути', 'btn--primary btn--lg', function () { askScreen('text'); });
    look.dataset.key = 'ask-look';
    var bar = el('div', { class: 'ask__bar' }, [count, look]);
    var toFields = el('button', { class: 'btn btn--icon btn--bare', type: 'button',
      title: 'Назад до полів', 'aria-label': 'Назад до полів', html: ui.icon('chevron-left') });
    toFields.addEventListener('click', function () { askScreen('fields'); });
    var viewHead = el('div', { class: 'ask__viewhead' }, [toFields,
      el('h2', { class: 'sheet__title', tabindex: '-1', text: 'Текст запиту' })]);

    function text() { return R.logiText(rt, { places: R.places(rt, EA.gazetteer) }); }

    askPreview = function () {
      var left = R.missing(rt);
      title.textContent = R.routeName(rt);
      sub.textContent = phoneLength(rt);
      syncNames();
      ui.clear(count);
      count.appendChild(el('strong', { text: left.length
        ? 'Не заповнено полів: ' + left.length + ' із ' + R.FIELDS.length : 'Усі поля заповнено' }));
      if (left.length) count.appendChild(el('span', { text: 'Підуть як «не вказано»' }));
      ui.clear(gap);
      gap.hidden = !left.length;
      if (left.length) {
        gap.appendChild(el('h3', { class: 'rt-net__title' }, [
          el('span', { html: ui.icon('alert') }),
          el('span', { text: 'Не заповнено полів: ' + left.length + ' із ' + R.FIELDS.length })
        ]));
        gap.appendChild(el('p', { class: 'rt-net__lead', text: 'У запиті ці рядки лишаться зі ' +
          'словами «не вказано». Скопіювати його все одно можна.' }));
      }
      ui.clear(out);
      text().split(/(не вказано)/).forEach(function (part) {
        if (part) out.appendChild(el('span', { class: part === 'не вказано' ? 'ask__blank' : '', text: part }));
      });
    };

    /* Кінець руху рахується сам, доки його не вписали руками: порожнє поле
       або те саме, що порахували минулого разу, заміняється, інше - ні. */
    var inputs = {}, counted = R.endText(rt);
    if (!R.fieldValue(rt, 'back') && counted) rt.fields.back = counted;
    function countEnd() {
      var was = counted, now = R.fieldValue(rt, 'back');
      counted = R.endText(rt);
      if (now && now !== was) return;
      rt.fields.back = inputs.back.value = counted;
    }

    R.FIELDS.forEach(function (f) {
      var inp = inputs[f.key] = el('input', { class: 'input', type: 'text', value: rt.fields[f.key] || '',
                              placeholder: f.placeholder || '', autocomplete: 'off' });
      inp.addEventListener('input', function () {
        rt.fields[f.key] = inp.value.trim();
        if (f.pick) countEnd();
        askPreview();
      });
      inp.addEventListener('change', function () { save('routes', list()); });
      grid.appendChild(ui.field(f.label, f.memo ? memoBox(f.key, f.label, inp)
        : f.pick === 'date' ? dateBox(inp) : f.pick === 'time' ? timeBox(f.label, inp) : inp));
    });

    var copy = iconBtn('copy', 'Скопіювати запит', 'btn--primary btn--lg btn--block', function () {
      ui.copyText(text()).then(function (ok) {
        if (!ok) { ui.toast.simple('err', 'Не скопійовано', ui.copyRefused); return; }
        /* Запам'ятовується те, що повторюється: підрозділ, засіб, екіпаж.
           Дата й час - ніколи: учорашня дата в переліку лише заважає. */
        save('logiOptions', R.rememberAll(settings().logiOptions, rt));
        save('routes', list());
        ui.toast.simple('ok', 'Запит скопійовано', null, { log: false });
      });
    });

    box.appendChild(route);
    var shut = closeAskBtn();
    shut.classList.add('ask__close');
    box.appendChild(shut);
    box.appendChild(el('div', { class: 'ask__form' }, [
      el('h2', { class: 'ask__title', text: 'Запит на переміщення' }),
      gap, grid,
      el('p', { class: 'rt-note', text: 'Кінець руху рахується з дати, часу початку й тривалості. ' +
        'Його можна виправити.' }),
      el('p', { class: 'rt-note', text: 'Підрозділ, тип рейсу, ціль, кінець руху, засіб і екіпаж ' +
        'запамʼятаються для наступного запиту, кожне значення через кому – окремо. Дата й час – ні.' })
    ]));
    box.appendChild(bar);
    box.appendChild(el('div', { class: 'ask__view' }, [viewHead,
      el('h3', { class: 'ask__sub', text: app().narrow() ? 'Саме це буде скопійовано'
        : 'Перегляд: саме це буде скопійовано' }), out, copy
    ]));
    box.dataset.view = 'fields';
    askPreview();
  }

  /** Закрити запит: назад на етап «Перевірити». Набране вже в маршруті. */
  function closeAsk() {
    save('routes', list());
    setStage('check');
    focusKey('stage:check');
  }
  function closeAskBtn() {
    var b = el('button', { class: 'btn btn--icon btn--bare', type: 'button',
      title: 'Закрити запит', 'aria-label': 'Закрити запит', html: ui.icon('close') });
    b.addEventListener('click', closeAsk);
    return b;
  }
  /** Запит на екрані, а не під таблицею маркерів. */
  function askShown() {
    return inMode() && !!opened() && stage === 'ask' && !$('#workspace').dataset.table;
  }

  function askScreen(view) {
    var box = $('#routeAsk');
    box.dataset.view = view;
    box.scrollTop = 0;
    var to = box.querySelector(view === 'text' ? '.ask__viewhead .sheet__title' : '[data-key="ask-look"]');
    if (to) to.focus({ preventScroll: true });
  }

  function fire(inp) {
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Дата: пишеться руками або береться з календаря браузера. */
  function dateBox(inp) {
    var cal = el('input', { class: 'pick__native', type: 'date', tabindex: '-1', 'aria-hidden': 'true' });
    if (!cal.showPicker) return inp;
    var open = el('button', { class: 'memo__open pick__open', type: 'button',
      'aria-label': 'Вибрати дату в календарі', html: ui.icon('calendar') });
    open.addEventListener('click', function () {
      var m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(inp.value.trim());
      var two = function (s) { return ('0' + s).slice(-2); };
      cal.value = m ? (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + two(m[2]) + '-' + two(m[1]) : '';
      cal.showPicker();
    });
    cal.addEventListener('change', function (ev) {
      ev.stopPropagation();
      var d = cal.value.split('-');
      inp.value = d.length === 3 ? d[2] + '.' + d[1] + '.' + d[0].slice(2) : '';
      fire(inp);
      inp.focus();
    });
    return el('div', { class: 'memo' }, [inp, cal, open]);
  }

  /**
   * Час: години 00-23 і хвилини кроком 5. Власні списки, а не `type="time"`:
   * той показує 12 чи 24 години за мовою браузера.
   */
  function timeBox(label, inp) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(inp.value.trim()), raw = inp.value.trim();
    function list(what, n, step, now) {
      var s = el('select', { class: 'select', 'aria-label': label + ', ' + what });
      s.appendChild(el('option', { value: '', text: '– –' }));
      var vals = [];
      for (var i = 0; i < n; i += step) vals.push(('0' + i).slice(-2));
      if (now && vals.indexOf(now) < 0) vals.push(now);
      vals.sort().forEach(function (v) { s.appendChild(el('option', { value: v, text: v })); });
      s.value = now || '';
      return s;
    }
    var h = list('години', 24, 1, m ? ('0' + m[1]).slice(-2) : raw), min = list('хвилини', 60, 5, m ? m[2] : '');
    function put(from) {
      if (from === h) min.value = h.value ? min.value || '00' : '';
      else if (!min.value) h.value = '';
      else if (!h.value) return;
      inp.value = h.value && min.value ? h.value + ':' + min.value : '';
      fire(inp);
    }
    h.addEventListener('change', function () { put(h); });
    min.addEventListener('change', function () { put(min); });
    return el('div', { class: 'pick__time' }, [h, el('span', { 'aria-hidden': 'true', text: ':' }), min]);
  }

  /**
   * Поле зі збереженими значеннями: набране лишається набраним, а раніше
   * введене пропонує список - кнопкою в полі або стрілкою вниз. Значень у
   * полі може бути кілька, через кому: вибране додається, а не заміняє, і
   * того, що вже є в полі, список не пропонує.
   */
  function memoBox(key, label, inp) {
    var id = 'memo-' + key, at = -1;
    var pop = el('ul', { class: 'memo__list', id: id, role: 'listbox',
                         'aria-label': 'Збережені значення: ' + label, hidden: true });
    var arrow = el('button', { class: 'memo__open', type: 'button', tabindex: '-1',
      title: 'Збережені значення', 'aria-label': 'Збережені значення: ' + label,
      html: ui.icon('chevron') });
    var box = el('div', { class: 'memo' }, [inp, arrow, pop]);
    inp.setAttribute('role', 'combobox');
    inp.setAttribute('aria-controls', id);
    inp.setAttribute('aria-expanded', 'false');

    function stored() { return (settings().logiOptions || {})[key] || []; }
    function values() {
      var has = R.splitValues(inp.value).map(function (x) { return x.toLowerCase(); });
      return stored().filter(function (v) { return has.indexOf(v.toLowerCase()) < 0; });
    }
    function close() {
      pop.hidden = true;
      at = -1;
      inp.setAttribute('aria-expanded', 'false');
      inp.removeAttribute('aria-activedescendant');
    }
    function pick(v) {
      inp.value = R.addValue(inp.value, v);
      fire(inp);
      at = -1;
      if (values().length) paint(); else close();
      inp.focus();
    }
    function drop(v) {
      save('logiOptions', R.forget(settings().logiOptions, key, v));
      at = Math.min(at, values().length - 1);
      if (values().length) paint(); else close();
      arrow.hidden = !stored().length;
      inp.focus();
    }
    function paint() {
      ui.clear(pop);
      values().forEach(function (v, i) {
        var li = el('li', { class: 'memo__item', role: 'option', id: id + '-' + i,
                            'aria-selected': String(i === at) }, [el('span', { text: v })]);
        var del = el('button', { class: 'btn btn--icon btn--bare', type: 'button', tabindex: '-1',
          title: 'Прибрати', 'aria-label': 'Прибрати ' + v, html: ui.icon('close') });
        del.addEventListener('click', function (ev) { ev.stopPropagation(); drop(v); });
        li.addEventListener('click', function () { pick(v); });
        li.appendChild(del);
        pop.appendChild(li);
      });
      if (!values().length) {
        pop.appendChild(el('li', { class: 'memo__none', text: 'Усі збережені значення вже в полі' }));
      }
      pop.hidden = false;
      inp.setAttribute('aria-expanded', 'true');
      if (at >= 0) inp.setAttribute('aria-activedescendant', id + '-' + at);
      else inp.removeAttribute('aria-activedescendant');
    }

    arrow.hidden = !stored().length;
    /* Поле не має губити фокус від натиску на список. */
    [arrow, pop].forEach(function (n) {
      n.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    });
    arrow.addEventListener('click', function () {
      if (pop.hidden) { inp.focus(); paint(); } else close();
    });
    inp.addEventListener('blur', close);
    inp.addEventListener('keydown', function (ev) {
      var list = values(), open = !pop.hidden;
      if (ev.key === 'ArrowDown' || (ev.key === 'ArrowUp' && open)) {
        if (!list.length) return;
        ev.preventDefault();
        at = !open ? 0 : (at + (ev.key === 'ArrowDown' ? 1 : list.length - 1) + (at < 0 && ev.key === 'ArrowUp' ? 1 : 0)) % list.length;
        paint();
      } else if (open && ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close();
      } else if (open && at >= 0 && ev.key === 'Enter') {
        ev.preventDefault();
        pick(list[at]);
      } else if (open && at >= 0 && ev.key === 'Delete') {
        ev.preventDefault();
        drop(list[at]);
      }
    });
    return box;
  }

  /* ------------------------------------------------------------------ *
   * Обмін файлами
   * ------------------------------------------------------------------ */

  /*
   * Вивантаження питає формат.
   *
   * Їх три, і вони відповідають на різні питання. Свій JSON повертається
   * імпортом цілим - із полями запиту, вузлами й станами переправ; це
   * перенесення роботи. GeoJSON відкриє ГІС, CSV - таблиця, але назад
   * вони нічого з цього не несуть. Обрати за оператора не можна: він
   * однаково натискає «Експорт», маючи на думці різне.
   */
  var FORMATS = [
    { key: 'json', label: 'Свій формат, повертається імпортом', ext: 'json',
      mime: 'application/json', hint: 'Пункти, вузли, стани переправ і поля запиту.' },
    { key: 'geojson', label: 'GeoJSON для ГІС', ext: 'geojson',
      mime: 'application/geo+json', hint: 'Маршрути – лінії, переправи – точки, без полів запиту.' },
    { key: 'csv', label: 'CSV для таблиці', ext: 'csv', mime: 'text/csv',
      hint: 'Рядок на точку. Назад не читається.' }
  ];

  function askFormat(title) {
    return new Promise(function (resolve) {
      var body = el('div', { class: 'stack' });
      var picked = null, m = null;
      FORMATS.forEach(function (f) {
        var b = el('button', { class: 'btn fmt-pick', type: 'button' });
        b.appendChild(el('span', { class: 'fmt-pick__name', text: f.label }));
        b.appendChild(el('span', { class: 'fmt-pick__hint', text: f.hint }));
        b.addEventListener('click', function () {
          picked = f;
          m.close();
        });
        body.appendChild(b);
      });
      m = ui.modal({ eyebrow: 'Вивантаження', title: title, body: body,
                     onClose: function () { resolve(picked); } });
    });
  }

  /** Вивантажити в обраному форматі. */
  function dump(title, baseName, routes, cross) {
    return askFormat(title).then(function (f) {
      if (!f) return;
      var text = f.key === 'geojson' ? R.toGeoJson(routes, cross)
               : f.key === 'csv' ? R.toCsv(routes, cross)
               : R.exportJson(routes, cross);
      ui.download(baseName + '.' + f.ext, text, f.mime);
    });
  }

  function exportAll() {
    if (!list().length && !crossings().length) {
      ui.toast.simple('warn', 'Нема чого вивантажувати',
                      'Ні маршрутів, ні переправ поки немає.');
      return;
    }
    dump('Маршрути й переправи', 'маршрути', list(), crossings());
  }

  function exportCrossings() {
    if (!crossings().length) {
      ui.toast.simple('warn', 'Нема чого вивантажувати', 'Переправ поки немає.');
      return;
    }
    /* Переправи вивантажуються з порожнім переліком маршрутів: один файл
       читається одним розбирачем, і перелік переправ від сусіда лягає до
       своїх, нічого не стираючи. */
    dump('Переправи', 'переправи', [], crossings());
  }

  function exportOne(id) {
    var rt = byId(id);
    if (!rt) return;
    dump(R.routeName(rt), safeName(R.routeName(rt)), [rt], crossings());
  }

  function safeName(s) {
    return String(s).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) || 'маршрут';
  }

  function importFile(file) {
    var fr = new FileReader();
    fr.onload = function () {
      var res = R.importJson(String(fr.result));
      if (res.error) {
        ui.toast.simple('err', 'Файл не прочитано', res.error);
        return;
      }
      /* Імпорт ДОДАЄ, а не замінює: маршрути ведуть по одному, і файл від
         сусіда не має стирати свою роботу. Збіг за ідентифікатором -
         оновлення того самого маршруту, а не другий його примірник. */
      var byKey = Object.create(null);
      list().forEach(function (r) { byKey[r.id] = r; });
      var added = 0, upd = 0;
      res.routes.forEach(function (r) {
        if (byKey[r.id]) {
          var at = list().indexOf(byKey[r.id]);
          settings().routes[at] = r;
          delete layState[r.id];
          delete history[r.id];
          delete future[r.id];
          upd++;
        } else { settings().routes = list().concat([r]); added++; }
      });
      var cxKey = Object.create(null);
      crossings().forEach(function (c) { cxKey[c.id] = c; });
      var cxAdded = 0;
      res.crossings.forEach(function (c) {
        if (cxKey[c.id]) return;
        settings().crossings = crossings().concat([c]);
        cxAdded++;
      });
      commit({ crossings: true });
      layAll();
      ui.map.showAdded(res.routes.reduce(function (all, r) { return all.concat(R.path(r)); }, [])
        .concat(res.crossings));
      var bits = [];
      if (added) bits.push('додано ' + plural(added, 'маршрут', 'маршрути', 'маршрутів'));
      if (upd) bits.push('оновлено ' + plural(upd, 'маршрут', 'маршрути', 'маршрутів'));
      if (cxAdded) bits.push('додано ' + plural(cxAdded, 'переправу', 'переправи', 'переправ'));
      ui.toast.simple('ok', 'Файл прочитано', cap(bits.join(', ') || 'нового у файлі немає') + '.');
    };
    fr.onerror = function () {
      ui.toast.simple('err', 'Файл не прочитано', 'Не вдалося відкрити файл.');
    };
    fr.readAsText(file);
  }

  /* ------------------------------------------------------------------ *
   * Панель
   *
   * Або два списки - маршрути й переправи, - або один маршрут на одному з
   * трьох етапів. Який маршрут відкрито й на якому етапі - погляд, а не
   * налаштування: живе в памʼяті сторінки.
   * ------------------------------------------------------------------ */
  var openId = null;
  var stage = 'build';          // 'build' | 'check' | 'ask'
  var renaming = false;
  var STAGES = [
    { key: 'build', label: '1 Побудувати' },
    { key: 'check', label: '2 Перевірити' },
    { key: 'ask', label: '3 Запит' }
  ];

  /** Застосунок: режим, форма доповіді, час джерел. Ставить `ui-app.js`. */
  function app() { return ui.facts; }
  function inMode() { return !!(ui.facts && ui.facts.mode() === 'routes'); }
  function opened() { return openId ? byId(openId) : null; }
  function ready(rt) { return R.anchors(rt).length > 1; }

  function fmt(lat, lon) {
    var sys = settings().displaySystem || C.DEFAULTS.displaySystem;
    return EA.geo.formatAll(lat, lon, settings())[sys] || EA.geo.formatDD(lat, lon);
  }

  /** На телефоні етап «Побудувати» править одразу. */
  function autoEdit() {
    var rt = opened();
    if (!rt || !inMode() || !app().narrow() || stage !== 'build') return;
    if (!crossMode && !movingCross && !movingPoint) editing = rt.id;
  }

  /** Прибрати режими постановки. Перемальовує той, хто кличе. */
  function modesOff() { editing = null; crossMode = false; movingCross = movingPoint = null; }

  function openRoute(id, at) {
    var rt = byId(id);
    if (!rt) return;
    R.upgradeFileLine(rt);
    modesOff();
    openId = id;
    showRest = !ready(rt);
    curHit = null;
    renaming = false;
    ui.map.closePopup();
    setStage(at || (ready(rt) ? 'check' : 'build'));
    if (R.path(rt).length && stage !== 'ask') ui.map.fitPoints(R.path(rt));
  }

  function toList() {
    modesOff();
    app().setFull(false);
    openId = null;
    renaming = false;
    stage = 'build';
    render();
    draw();
    focusKey('new-route');
  }

  function setStage(key) {
    var rt = opened();
    if (!rt || (key !== 'build' && !ready(rt))) return;
    if (app().narrow()) ui.map.closePopup();
    modesOff();
    stage = key;
    app().setFull(false);
    autoEdit();
    if (key === 'check') curHit = null;
    render();
    draw();
    if (key === 'ask' && app().narrow()) {
      var now = $('#routeAsk [aria-current]');
      if (now) now.focus({ preventScroll: true });
    }
    if (key === 'check' && app().narrow()) ui.map.fitPoints(R.path(rt));
  }

  /** Режим лівої панелі змінився: в «Обстановці» клік по мапі нічого не ставить. */
  function modeChanged() {
    modesOff();
    autoEdit();
    renaming = false;
    ui.map.closePopup();
    render();
    draw();
    if (inMode()) readPacks().then(function () { if (inMode()) { render(); draw(); } }, function () {});
  }

  /** Мапу просять показати щось, а на її місці стоїть запит. */
  function leaveAsk() {
    if (stage === 'ask' && opened() && inMode()) setStage('check');
  }

  function focusKey(key) {
    var n = document.querySelector('#sidebar [data-key="' + CSS.escape(key) + '"]');
    if (n) n.focus();
    return n;
  }

  /**
   * Перемалювати панель.
   *
   * Вона перебудовується й сама - довантажився район, змінився радіус, - тож
   * фокус і каретка мають пережити перебудову: інакше набір у полі
   * обривається на пів слові.
   */
  function render() {
    var box = $('#routesPanel');
    if (!box) return;
    if (openId && !opened()) { openId = null; stage = 'build'; }
    var rt = opened();
    if (rt && stage !== 'build' && !ready(rt)) stage = 'build';

    var at = document.activeElement, key = null, sel = null;
    if (at && $('#sidebar').contains(at)) {
      key = at.dataset.key || null;
      if (/^(text|search)$/.test(at.type || '')) sel = [at.selectionStart, at.selectionEnd];
    }
    ui.clear(box);
    if (inMode() && app().narrow()) phoneView(box, rt);
    else if (rt) routeView(box, rt);
    else {
      box.appendChild(routesList());
      box.appendChild(crossList());
    }
    ui.hydrateIcons($('#sidebar'));
    if (key) {
      var same = focusKey(key);
      if (same && sel) same.setSelectionRange(sel[0], sel[1]);
    }
    renderStrip();
    renderAsk();
  }

  function btn(label, cls, onClick, title) {
    var b = el('button', { class: 'btn' + (cls ? ' ' + cls : ''),
                           type: 'button', text: label });
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  /** Кнопка зі словами й іконкою. */
  function iconBtn(icon, label, cls, onClick) {
    var b = btn('', cls, onClick);
    b.appendChild(el('span', { 'data-icon': icon }));
    b.appendChild(el('span', { text: label }));
    return b;
  }

  function dotsBtn(label, key, items) {
    var b = el('button', { class: 'btn btn--icon btn--bare', type: 'button',
      'data-key': key, title: label, 'aria-label': label, 'aria-haspopup': 'menu',
      html: ui.icon('dots') });
    b.addEventListener('click', function () { ui.menu(b, items()); });
    return b;
  }

  function listHead(title, menu) {
    var imp = el('button', { class: 'link-btn', type: 'button', text: 'Імпортувати',
                             'aria-label': 'Імпортувати маршрути й переправи' });
    imp.addEventListener('click', pickImport);
    return el('div', { class: 'rt-head' }, [
      el('h2', { class: 'rt-head__title', text: title }), imp, menu
    ]);
  }

  /** Збіги маршруту або null, коли їх не рахували. */
  function hitsOf(rt) {
    if (rt.check === false || settings().routeCheck === false) return null;
    var b = (S.matchResult && S.matchResult.byPoi) || [];
    if (!app().loadedCats().length) return null;
    for (var i = 0; i < b.length; i++) if (b[i].poi.__route === rt.id) return b[i].matches;
    return null;
  }

  function touching(m) { return m.inside || m.dist < 1; }
  function touchWord(m) { return m.inside ? 'У межах' : 'Перетин'; }

  function dangerTag(text) {
    return el('span', { class: 'rt-danger' }, [
      el('span', { html: ui.icon('alert', 13) }), el('span', { text: text })
    ]);
  }

  /* ---- Списки ------------------------------------------------------- */

  function routesList() {
    var box = el('section', { class: 'rt-sec' });
    box.appendChild(listHead('Маршрути', dotsBtn('Дії зі списком маршрутів', 'routes-menu', function () {
      var on = settings().routeCheck !== false;
      return [
        { label: 'Враховувати маршрути', checked: on, run: function () {
          save('routeCheck', !on);
          commit();
        } },
        { label: 'Експортувати всі маршрути й переправи', run: exportAll,
          disabled: !list().length && !crossings().length }
      ];
    })));
    if (settings().routeCheck === false && list().length) {
      box.appendChild(el('p', { class: 'rt-note', text: 'Маршрути не враховуються у загрозах.' }));
    }
    if (!list().length) {
      box.appendChild(el('p', { class: 'rt-note',
        text: 'Маршрутів ще немає. Створіть новий або імпортуйте файл.' }));
    } else {
      var ul = el('ul', { class: 'rt-list' });
      list().forEach(function (rt) { ul.appendChild(routeRow(rt)); });
      box.appendChild(ul);
    }
    if (!app().narrow()) box.appendChild(newRouteBtn('btn--block'));
    return box;
  }

  function newRouteBtn(cls) {
    var add = iconBtn('plus', 'Новий маршрут', cls, function () {
      var rt = R.newRoute(freeName());
      settings().routes = list().concat([rt]);
      save('routes', list());
      openId = rt.id;
      showRest = true;
      stage = 'build';
      startEdit(rt.id);
    });
    add.dataset.key = 'new-route';
    return add;
  }

  function freeName() {
    var taken = list().map(function (r) { return r.name; }), n = list().length + 1;
    while (taken.indexOf('Маршрут ' + n) >= 0) n++;
    return 'Маршрут ' + n;
  }

  function routeRow(rt) {
    var hits = hitsOf(rt);
    var b = el('button', { class: 'rt-row', type: 'button', 'data-key': 'route:' + rt.id });
    b.appendChild(el('span', { class: 'rt-row__body' }, [
      el('span', { class: 'rt-row__name', text: R.routeName(rt) }),
      el('span', { class: 'rt-row__meta', text:
        lengthWords(rt) +
        (rt.check === false ? ', не враховується' : hits ? ', маркерів поруч: ' + hits.length : '') })
    ]));
    linksOf(rt).through.forEach(function (cr) {
      var st = R.stateOf(cr), g = ui.map.crossGlyph(st.key, 24);
      g.removeAttribute('aria-hidden');
      g.setAttribute('role', 'img');
      g.setAttribute('aria-label', R.crossingName(cr) + ', ' + st.short);
      g.title = R.crossingName(cr) + ', ' + st.short;
      b.appendChild(g);
    });
    if (hits && hits.length && touching(hits[0]) && !app().anonOn()) {
      b.appendChild(dangerTag(touchWord(hits[0])));
    }
    b.appendChild(el('span', { class: 'rt-row__go', html: ui.icon('chevron') }));
    b.addEventListener('click', function () { openRoute(rt.id); focusKey('stage:' + stage); });
    return el('li', {}, [b]);
  }

  /* Пошук і стан - це погляд, а не налаштування. */
  var crossQuery = '', crossState = '';
  var shownCross = null;        // переправа, чию картку відкрито

  /**
   * Переправи, що проходять фільтр. Порядок один: непрохідні, обмежені,
   * прохідні - перші дві міняють рішення, - а далі за назвою.
   */
  function crossShown() {
    var q = crossQuery.trim().toLowerCase();
    return crossings().filter(function (cr) {
      if (crossState && R.stateOf(cr).key !== crossState) return false;
      return !q || (R.crossingName(cr) + ' ' + (cr.note || '')).toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) {
      return R.stateOf(b).rank - R.stateOf(a).rank ||
        /* Числове порівняння: «Переправа-2» перед «Переправа-10». */
        String(R.crossingName(a)).localeCompare(String(R.crossingName(b)), 'uk',
                                                { numeric: true, sensitivity: 'base' });
    });
  }

  function crossList() {
    var box = el('section', { class: 'rt-sec' });
    box.appendChild(listHead('Стан переправ', dotsBtn('Дії зі списком переправ', 'cross-menu', function () {
      return [{ label: 'Експортувати переправи', run: exportCrossings,
                disabled: !crossings().length }];
    })));
    if (!crossings().length) {
      box.appendChild(el('p', { class: 'rt-note', text: 'Переправ ще немає. Поставте першу на мапі.' }));
    } else {
      box.appendChild(crossFilter());
      var shown = crossShown();
      if (!shown.length) box.appendChild(el('p', { class: 'rt-note', text: 'Нічого не знайдено.' }));
      var ul = el('ul', { class: 'rt-cross' });
      shown.forEach(function (cr) { ul.appendChild(crossRow(cr)); });
      box.appendChild(ul);
    }
    if (!app().narrow()) box.appendChild(newCrossBtn('Поставити на мапі', 'btn--block'));
    return box;
  }

  function newCrossBtn(label, cls) {
    var put = iconBtn('plus', label, cls, startCrossingMode);
    put.dataset.key = 'new-cross';
    if (!app().narrow()) put.setAttribute('aria-pressed', String(crossMode));
    return put;
  }

  /** Пошук і стани: знак зі своїм числом. */
  function crossFilter() {
    var q = el('input', { class: 'input', type: 'search', value: crossQuery,
      placeholder: 'Знайти', 'aria-label': 'Знайти переправу', 'data-key': 'cross-find' });
    q.addEventListener('input', function () { crossQuery = q.value; render(); });

    var row = el('div', { class: 'cross-filter', role: 'group', 'aria-label': 'Стан переправи' });
    [{ key: '', label: 'Усі стани' }].concat(R.STATES.slice().reverse()).forEach(function (s) {
      var n = crossings().filter(function (cr) { return !s.key || R.stateOf(cr).key === s.key; }).length;
      var b = el('button', { type: 'button', 'data-key': 'cross-state:' + s.key,
        'aria-pressed': String(crossState === s.key), title: s.label,
        'aria-label': s.label + ': ' + n }, [
        s.key ? ui.map.crossGlyph(s.key, 20) : el('span', { text: 'Усі' }),
        el('span', { text: String(n) })]);
      b.addEventListener('click', function () { crossState = s.key; render(); });
      row.appendChild(b);
    });
    return el('div', { class: 'rt-cross__filter' }, [q, row]);
  }

  /** Котрі маршрути повʼязані з переправою: «Маршрут-1 іде через неї». */
  function crossLink(cr) {
    var out = [];
    list().forEach(function (rt) {
      var l = linksOf(rt);
      if (l.past.indexOf(cr) >= 0) out.push(R.routeName(rt) + ' її обходить');
      else if (l.through.indexOf(cr) >= 0) out.push(R.routeName(rt) + ' іде через неї');
    });
    return out.length > 2 ? out.slice(0, 2).join(', ') + ' і ще ' + (out.length - 2) : out.join(', ');
  }

  /** Рядок: знак, назва, стан словом, примітка, звʼязок із маршрутом. */
  function crossRow(cr) {
    var st = R.stateOf(cr), link = crossLink(cr);
    var row = el('li', { class: 'rt-cross__row' });
    if (shownCross === cr.id) row.dataset.on = 'true';
    var go = el('button', { class: 'rt-cross__go', type: 'button', 'data-key': 'cross:' + cr.id }, [
      ui.map.crossGlyph(st.key, 36),
      el('span', { class: 'rt-cross__body' }, [
        el('span', { class: 'rt-cross__name', text: R.crossingName(cr) }),
        el('span', { class: 'rt-cross__note' }, [
          el('span', { class: 'rt-cross__state', 'data-state': st.key, text: st.label }),
          document.createTextNode(cr.note ? ', ' + cr.note : '')]),
        link ? el('span', { class: 'rt-cross__note', text: link }) : null
      ])
    ]);
    go.addEventListener('click', function () {
      app().toMap();
      ui.map.focus(cr.lat, cr.lon);
      editCrossing(cr.id);
    });
    row.appendChild(go);
    if (app().narrow()) {
      go.appendChild(el('span', { class: 'rt-row__go', html: ui.icon('chevron') }));
      return row;
    }
    var label = 'Видалити ' + R.crossingName(cr);
    var del = el('button', { class: 'btn btn--icon btn--bare', type: 'button', title: label,
                             'aria-label': label, html: ui.icon('trash') });
    del.addEventListener('click', function () { dropCrossing(cr.id); focusKey('new-cross'); });
    row.appendChild(del);
    return row;
  }

  function dropCrossing(id) {
    settings().crossings = crossings().filter(function (c) { return c.id !== id; });
    if (movingCross === id) movingCross = null;
    crossChange = null;
    links = null;
    ui.map.closePopup();
    rerouteAll();
  }

  function pickImport() {
    var picker = $('#routeFile');
    if (picker) picker.click();
  }

  /* ------------------------------------------------------------------ *
   * Телефон
   *
   * Та сама панель шторкою над мапою: у шапці маршрут і довжина, унизу дії
   * етапу. Згорнута - одна картка, розгорнута - список.
   * ------------------------------------------------------------------ */
  var listTab = 'routes';       // 'routes' | 'cross' - що в переліку

  function phoneView(box, rt) {
    var bar = $('#sheetBar'), foot = $('#sheetFoot'), ws = $('#workspace');
    ui.clear(bar);
    ui.clear(foot);
    var mode = crossMode || tapMoves();
    if (mode) phoneMode(bar, box, foot);
    else if (rt) phoneRoute(bar, box, foot, rt);
    else phoneLists(bar, box, foot);
    /* Перелік мапи не потребує: він стоїть на весь екран. */
    if (!mode && !rt && listTab === 'routes') ws.dataset.list = ''; else delete ws.dataset.list;
    app().frame();
  }

  function barTitle(title, sub) {
    return el('div', { class: 'sheet__name' }, [
      el('h2', { class: 'sheet__title', tabindex: '-1', text: title }),
      sub ? el('p', { class: 'sheet__sub', text: sub }) : null]);
  }
  function fullBtn(openLabel) {
    var full = app().isFull(), label = full ? 'Згорнути' : openLabel || 'Розгорнути';
    var b = el('button', { class: 'btn btn--icon btn--bare', type: 'button', 'data-key': 'full',
      title: label, 'aria-label': label, 'aria-expanded': String(full),
      html: ui.icon(full ? 'chevron-down' : 'chevron-up') });
    b.addEventListener('click', function () { app().setFull(!full); });
    return b;
  }

  /** Режим, у якому дотик означає одне: стати сюди. */
  function phoneMode(bar, box, foot) {
    var cr = movingCross && crossById(movingCross), rt = opened();
    if (crossMode) {
      bar.appendChild(barTitle('Нова переправа', 'Виберіть стан і торкніться місця'));
      box.appendChild(statePicker(newState, 36, function (key) { newState = key; }));
      foot.appendChild(btn('Скасувати', '', stopCrossingMode));
      return;
    }
    var what = cr ? R.crossingName(cr) : 'Пункт ' + (anchorNo(rt, rt.points.indexOf(movingPoint)) + 1);
    if (!cr && movingPoint.kind === 'node') what = 'Вузол';
    bar.appendChild(barTitle(what + ': нове місце', 'Торкніться мапи або введіть координату'));
    foot.appendChild(btn('Скасувати пересування', '', stopMoving));
  }

  function phoneBuild(box, foot, rt) {
    var full = app().isFull();
    if (full) box.appendChild(phoneStops(rt));
    var roads = roadBlock(rt);
    if (roads) box.appendChild(roads);
    if (full) {
      var exp = el('button', { class: 'link-btn', type: 'button', text: 'Експортувати маршрут', 'data-key': 'export' });
      exp.addEventListener('click', function () { exportOne(rt.id); });
      box.appendChild(exp);
    }
    buildTools(rt).forEach(function (b) { foot.appendChild(b); });
    if (!full) {
      var put = el('button', { class: 'btn btn--icon', type: 'button', 'data-key': 'new-cross',
        title: 'Поставити переправу', 'aria-label': 'Поставити переправу', html: ui.icon('bridge') });
      put.addEventListener('click', startCrossingMode);
      foot.appendChild(put);
    }
    var go = btn('Перевірити', 'btn--primary', function () { setStage('check'); });
    go.dataset.key = 'go-check';
    go.disabled = !ready(rt);
    foot.appendChild(go);
  }

  /** Пункти й ділянки між ними: чим іде і скільки кілометрів. */
  function phoneStops(rt) {
    var box = el('ol', { class: 'rt-stops rt-stops--legs' }), stops = [];
    rt.points.forEach(function (p) { if (p.kind !== 'node') stops.push(p); });
    stops.forEach(function (p, n) {
      var act = function (icon, label, off, run) {
        var b = el('button', { class: 'btn btn--icon btn--bare', type: 'button', title: label,
          'aria-label': label, 'data-key': icon + ':' + n, html: ui.icon(icon) });
        b.disabled = off;
        b.addEventListener('click', run);
        return b;
      };
      var move = function (by) {
        return function () {
          shiftStop(rt, n, by);
          focusKey((by < 0 ? 'chevron-up:' : 'chevron-down:') + (n + by)) || focusKey('stop:' + (n + by));
        };
      };
      var label = el('button', { class: 'rt-stop__name', type: 'button', 'data-key': 'stop:' + n }, [
        el('span', { class: 'rt-stop__title', text: p.name || 'Пункт ' + (n + 1) }),
        el('span', { class: 'rt-stop__coord', text: fmt(p.lat, p.lon) })]);
      label.addEventListener('click', function () {
        app().setFull(false);
        ui.map.focus(p.lat, p.lon, 15);
        phonePoint(rt, p);
      });
      var row = el('li', { class: 'rt-stop', draggable: 'true' }, [
        el('span', { class: 'rt-stop__no', text: String(n + 1) }), label,
        act('chevron-up', 'Пункт ' + (n + 1) + ' раніше', n === 0, move(-1)),
        act('chevron-down', 'Пункт ' + (n + 1) + ' пізніше', n === stops.length - 1, move(1)),
        act('trash', 'Прибрати пункт ' + (n + 1), false, function () {
          removePoint(rt, p);
          focusKey('stop:' + Math.max(0, n - 1)) || focusKey('stage:build');
        })]);
      row.dataset.at = String(rt.points.indexOf(p));
      box.appendChild(row);
      if (n < stops.length - 1) {
        box.appendChild(el('li', { class: 'rt-leg', 'data-state': R.legState(rt, n) }, [
          el('span', { class: 'rt-leg__text', text: legWords(rt, n) }),
          el('span', { class: 'rt-leg__km', text: fmtKm(R.legLength(rt, n)) })]));
      }
    });
    wireDrag(box, rt);
    return box;
  }

  function legWords(rt, i) {
    var s = R.legState(rt, i);
    if (s === 'manual') return 'Проведено вручну';
    if (s === 'file') return 'Лінія з файла';
    if (s !== 'road') return 'Пряма, не дорога';
    var out = [], past = [];
    R.detours(rt).forEach(function (d) {
      if (d.leg === i) d.ids.forEach(function (id) { if (crossById(id)) past.push(R.crossingName(crossById(id))); });
    });
    if (past.length) out.push('обходить ' + past.join(', '));
    linksOf(rt).through.forEach(function (cr) {
      var st = R.stateOf(cr);
      if (st.key !== 'ok' && R.legAt(rt, cr.lat, cr.lon) === i) {
        out.push('через ' + R.crossingName(cr) + ' (' + st.label.toLowerCase() + ')');
      }
    });
    return ['Дорогою'].concat(out).join(', ');
  }

  /**
   * Стрічка маршруту: лінія від старту до фінішу в масштабі кілометрів.
   * Для читача екрана це малюнок із підписом: та сама дія є в стрілках і
   * списку.
   */
  function routeTape(rt, list, cur) {
    var total = R.length(rt) || 1, edge = 14;
    var wide = ($('#routesPanel').clientWidth || innerWidth) - 24;
    var x = function (m) { return edge + Math.min(1, m / total) * (wide - 2 * edge); };
    var box = el('div', { class: 'rt-tape', role: 'img' });
    var put = function (cls, at, kids) {
      var n = el('span', { class: cls }, kids);
      n.style.left = 'calc(' + edge + 'px + (100% - ' + 2 * edge + 'px) * ' +
        ((at - edge) / (wide - 2 * edge)).toFixed(4) + ')';
      box.appendChild(n);
      return n;
    };
    box.appendChild(el('span', { class: 'rt-tape__line' }));
    var marks = [], words = [];

    var lastX = -Infinity, stops = R.stopsAlong(rt);
    stops.forEach(function (m, i) {
      var end = i === stops.length - 1, at = x(m);
      /* Номери, що налягають один на одного, не читаються: лишається останній
         і той, для якого є місце. */
      if (!end && (at - lastX < 20 || x(total) - at < 20 && i)) return;
      lastX = at;
      put('rt-tape__stop', at, [document.createTextNode(String(i + 1))]);
      marks.push({ x: at, go: function () {
        var p = R.anchors(rt)[i];
        ui.map.focus(p.lat, p.lon);
      } });
    });
    linksOf(rt).through.forEach(function (cr) {
      var m = R.alongAt(rt, cr.lat, cr.lon), at = x(m), st = R.stateOf(cr);
      put('rt-tape__cross', at, [ui.map.crossGlyph(st.key, 18)]);
      marks.push({ x: at, go: function () { editCrossing(cr.id); ui.map.focus(cr.lat, cr.lon); } });
      words.push(R.crossingName(cr) + ', ' + st.label.toLowerCase() + ', ' + fmtKm(m));
    });
    R.tapeGroups(list.map(function (h) { return { x: x(h.along), h: h }; }), 26).forEach(function (g) {
      var on = g.items.filter(function (it) { return cur && it.h.m.point === cur; })[0];
      var show = (on || g.items[0]).h.m;
      put('rt-tape__hit' + (on ? ' rt-tape__hit--on' : ''), g.x, [app().catGlyph(show.type),
        g.items.length > 1 ? el('span', { class: 'rt-tape__no', text: String(g.items.length) }) : null]);
      marks.push({ x: g.x, go: function () {
        /* Гурт гортається тим самим дотиком: наступний у ньому. */
        var i = on ? (g.items.indexOf(on) + 1) % g.items.length : 0;
        showHit(rt, g.items[i].h.m);
      } });
    });
    box.appendChild(el('span', { class: 'rt-tape__km', text: '0' }));
    box.appendChild(el('span', { class: 'rt-tape__km rt-tape__km--end', text: fmtKm(total) }));
    box.setAttribute('aria-label', 'Маршрут завдовжки ' + fmtKm(total) +
      (list.length ? '. Маркери від старту: ' + list.map(function (h) { return h.along; })
        .sort(function (a, b) { return a - b; }).map(fmtKm).join(', ') : '') +
      (words.length ? '. Переправи: ' + words.join('; ') : '') + '.');
    box.addEventListener('click', function (ev) {
      var at = ev.clientX - box.getBoundingClientRect().left, best = null;
      marks.forEach(function (k) {
        if (!best || Math.abs(k.x - at) <= Math.abs(best.x - at)) best = k;
      });
      if (best && Math.abs(best.x - at) <= 40) best.go();
    });
    return box;
  }

  /** Збіг на телефоні: одна картка, решта - стрілками або пальцем. */
  function hitCard(rt, list, i, anon) {
    var h = list[i], m = h.m, from = m.from || m.at || m.point;
    var leg = R.legAt(rt, from.lat, from.lon), steps = stepBtns(rt, list, 'hit');
    var card = el('div', { class: 'rt-hitcard', role: 'group', 'aria-label': 'Маркер поруч' }, [
      steps[0],
      el('div', { class: 'rt-hitcard__body' }, [
        el('div', { class: 'rt-hitcard__top' }, [
          el('span', { text: 'Маркер ' + (i + 1) + ' із ' + list.length }),
          anon ? null : touching(m) ? dangerTag(touchWord(m))
            : el('span', { class: 'rt-hitcard__dist', text: Math.round(m.dist) + ' м' })]),
        el('div', { class: 'rt-hitcard__name' }, [app().catGlyph(m.type),
          el('span', { text: C.CATEGORIES[m.type].label })]),
        el('div', { class: 'rt-hit__where', text: (innerHeight <= 500 ? (leg + 1) + '–' + (leg + 2)
          : 'Між пунктами ' + (leg + 1) + ' і ' + (leg + 2)) + ', ' + fmtKm(h.along) + ' від старту' })]),
      steps[1]]);
    var down = null;
    card.addEventListener('pointerdown', function (ev) { down = { x: ev.clientX, y: ev.clientY }; });
    card.addEventListener('pointercancel', function () { down = null; });
    card.addEventListener('pointerup', function (ev) {
      if (!down) return;
      var dx = ev.clientX - down.x, dy = ev.clientY - down.y;
      down = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > 2 * Math.abs(dy)) stepHit(rt, dx < 0 ? 1 : -1);
    });
    return card;
  }

  function phoneCheck(box, foot, rt) {
    var hits = hitsOf(rt), anon = app().anonOn(), full = app().isFull();
    var off = rt.check === false || settings().routeCheck === false;
    var list = off || !hits ? [] : sortedHits(rt), i = hitIndex(list);
    if (off) box.appendChild(verdict('mute', rt.check === false
      ? 'Цей маршрут не враховується у загрозах.' : 'Маршрути не враховуються у загрозах.'));
    else if (!hits) box.appendChild(verdict('mute', 'Загрози не оцінено',
      app().hiddenEnemy() ? 'Перевірку даних ворога вимкнено.' : 'Немає даних ворога.'));
    else if (!hits.length) box.appendChild(verdict('ok', 'Маркерів поруч немає',
      'У радіусі ' + S.matchResult.radius + ' м, перевірено все надане'));
    else if (i < 0 || full) box.appendChild(verdict('err', 'Маркерів поруч: ' + hits.length,
      anon ? '' : 'Найближчий – ' + nearWords(hits[0])));
    box.appendChild(routeTape(rt, list, i < 0 ? null : curHit));
    if (full && list.length) {
      hitsView(box, rt, anon);
      box.appendChild(checkedInfo());
    } else if (i >= 0) box.appendChild(hitCard(rt, list, i, anon));
    legNotes(rt).forEach(function (t) { box.appendChild(warnLine(t)); });
    knownBlock(box, rt);
    if (hits && !hits.length) box.appendChild(checkedInfo());

    var ask = btn(list.length && i < 0 && !full ? 'До запиту' : 'Перейти до запиту',
      list.length && i < 0 && !full ? '' : 'btn--primary', function () { setStage('ask'); });
    ask.dataset.key = 'go-ask';
    if (list.length && !full) {
      if (i < 0) {
        foot.appendChild(ask);
        var see = btn('Переглянути маркери', 'btn--primary', function () {
          showHit(rt, sortedHits(rt)[0].m);
          focusKey('hit1');
        });
        see.dataset.key = 'see-hits';
        foot.appendChild(see);
        return;
      }
      var all = el('button', { class: 'btn btn--icon', type: 'button', title: 'Усі маркери списком',
        'aria-label': 'Усі маркери списком', 'data-key': 'all-hits', html: ui.icon('list') });
      all.addEventListener('click', function () { app().setFull(true); });
      foot.appendChild(all);
    }
    foot.appendChild(ask);
  }

  /** Що на мапі лишити яскравим: маршрут, який перевіряють, і його збіги. */
  function dimMap() {
    var rt = opened(), on = inMode() && app().narrow() && rt && stage === 'check';
    ui.map.setDim(on ? { route: rt.id, points: (hitsOf(rt) || []).map(function (m) { return m.point; }) } : null);
  }

  /** «11,2 км дорогами, 3 пункти»; змішаний маршрут - просто кілометри. */
  function phoneLength(rt) {
    var n = R.legCount(rt), stops = plural(R.anchors(rt).length, 'пункт', 'пункти', 'пунктів');
    if (!R.anchors(rt).length) return 'Пунктів ще немає';
    if (!ready(rt)) return stops;
    var how = countLegs(rt, 'road') === n ? ' дорогами' : countLegs(rt, 'straight') === n ? ' прямими' : '';
    return fmtKm(R.length(rt)) + how + ', ' + stops;
  }

  function phoneLists(bar, box, foot) {
    if (listTab === 'cross' && !app().isFull()) {
      var by = R.STATES.slice().reverse().map(function (s) {
        var n = crossings().filter(function (cr) { return R.stateOf(cr).key === s.key; }).length;
        return n ? plural(n, s.label.toLowerCase(), CROSS_MANY[s.key][0], CROSS_MANY[s.key][1]) : null;
      }).filter(Boolean).join(', ');
      bar.appendChild(barTitle('Переправи: ' + crossings().length, by || 'Поставте першу на мапі'));
      bar.appendChild(fullBtn('Показати списком'));
      list().forEach(function (rt) {
        if (linksOf(rt).past.length) box.appendChild(crossNote(rt));
      });
      foot.appendChild(newCrossBtn('Поставити переправу', 'btn--primary btn--lg'));
      return;
    }
    var tabs = el('div', { class: 'segmented rt-tabs', role: 'group', 'aria-label': 'Перелік' });
    [['routes', 'Маршрути: ' + list().length], ['cross', 'Переправи: ' + crossings().length]].forEach(function (t) {
      var b = el('button', { type: 'button', text: t[1], 'data-key': 'list:' + t[0],
                             'aria-pressed': String(listTab === t[0]) });
      b.addEventListener('click', function () {
        listTab = t[0];
        if (t[0] === 'cross' && !app().isFull()) app().setFull(true);
        else render();
      });
      tabs.appendChild(b);
    });
    bar.appendChild(tabs);
    if (listTab === 'cross') {
      bar.appendChild(fullBtn());
      box.appendChild(crossList());
      foot.appendChild(newCrossBtn('Поставити переправу', 'btn--primary btn--lg'));
      return;
    }
    box.appendChild(routesList());
    list().forEach(function (rt) {
      var l = linksOf(rt);
      if (l.past.length || l.through.some(function (cr) { return R.stateOf(cr).key !== 'ok'; })) {
        box.appendChild(crossNote(rt));
      }
    });
    foot.appendChild(newRouteBtn('btn--primary btn--lg'));
  }
  var CROSS_MANY = { ok: ['прохідні', 'прохідних'], limited: ['обмежені', 'обмежених'],
                     closed: ['непрохідні', 'непрохідних'] };

  /** «Маршрут-Т1 обходить Переправа-3. Іде через обмежену Переправа-2.» */
  function crossNote(rt) {
    var l = linksOf(rt), name = R.routeName(rt), parts = [];
    var names = function (a) { return a.map(R.crossingName).join(', '); };
    if (l.past.length) parts.push('обходить ' + names(l.past) + '.');
    [['closed', 'непрохідну '], ['limited', 'обмежену ']].forEach(function (s) {
      var a = l.through.filter(function (cr) { return R.stateOf(cr).key === s[0]; });
      if (a.length) parts.push((parts.length ? 'Іде' : 'іде') + ' через ' + s[1] + names(a) + '.');
    });
    var worst = l.past[0] || l.through.slice().sort(function (a, b) {
      return R.stateOf(b).rank - R.stateOf(a).rank;
    })[0];
    return el('p', { class: 'rt-crossnote' }, [
      ui.map.crossGlyph(R.stateOf(worst).key, 32),
      el('span', {}, [el('strong', { text: name }), document.createTextNode(' ' + parts.join(' '))])]);
  }

  function phoneRoute(bar, box, foot, rt) {
    var back = el('button', { class: 'btn btn--icon btn--bare', type: 'button', 'data-key': 'back',
      title: 'Назад до списку', 'aria-label': 'Назад до списку', html: ui.icon('chevron-left') });
    back.addEventListener('click', toList);
    bar.appendChild(back);
    bar.appendChild(renaming ? renameField(rt)
      : barTitle(R.routeName(rt), phoneLength(rt)));
    if (R.anchors(rt).length) bar.appendChild(restBtn(true));
    bar.appendChild(dotsBtn('Дії з маршрутом', 'route-menu', function () { return routeMenu(rt); }));
    if (canFull()) bar.appendChild(fullBtn());
    box.appendChild(stepsBar(rt));
    var note = R.anchors(rt).length && restNote(rt);
    if (note) box.appendChild(el('div', { class: 'rt-solo-row' }, [note]));
    if (stage === 'check') phoneCheck(box, foot, rt);
    else if (stage === 'build') phoneBuild(box, foot, rt);
  }

  /** Чи є що показати на весь екран. */
  function canFull() {
    var rt = opened();
    if (crossMode || tapMoves()) return false;
    if (!rt) return listTab === 'cross';
    return stage === 'build' ? R.anchors(rt).length > 0 : stage === 'check' && !!(hitsOf(rt) || []).length;
  }

  /* ---- Один маршрут --------------------------------------------------- */

  function routeView(box, rt) {
    var back = el('button', { class: 'btn btn--icon btn--bare', type: 'button', 'data-key': 'back',
      title: 'Назад до списку', 'aria-label': 'Назад до списку', html: ui.icon('chevron-left') });
    back.addEventListener('click', toList);
    box.appendChild(el('div', { class: 'rt-head rt-head--one' }, [
      back,
      renaming ? renameField(rt)
               : el('h2', { class: 'rt-head__title', text: R.routeName(rt) }),
      dotsBtn('Дії з маршрутом', 'route-menu', function () { return routeMenu(rt); })
    ]));
    if (ready(rt)) box.appendChild(el('p', { class: 'rt-length', text: 'Довжина: ' + lengthWords(rt) }));
    if (R.anchors(rt).length) {
      box.appendChild(el('div', { class: 'rt-solo-row' }, [restBtn(false), restNote(rt)]));
    }

    box.appendChild(stepsBar(rt));

    if (stage === 'check') checkStage(box, rt);
    else if (stage === 'ask') namesStage(box, rt);
    else buildStage(box, rt);
  }

  /** Три етапи. `inAsk` - ті, що стоять над запитом на вузькому: решта
      етапів живе в панелі, тож її треба відкрити. */
  function stepsBar(rt, inAsk) {
    var steps = el('div', { class: 'rt-steps', role: 'group', 'aria-label': 'Етапи маршруту' });
    STAGES.forEach(function (s) {
      var b = el('button', { class: 'rt-steps__item', type: 'button', text: s.label,
                             'data-key': 'stage:' + s.key });
      if (s.key === (inAsk ? 'ask' : stage)) b.setAttribute('aria-current', 'step');
      if (s.key !== 'build' && !ready(rt)) {
        b.disabled = true;
        b.title = 'Поставте щонайменше два пункти';
      }
      b.addEventListener('click', function () {
        if (inAsk && s.key === 'ask') return;
        setStage(s.key);
        if (inAsk) focusKey('stage:' + s.key);
      });
      steps.appendChild(b);
    });
    return steps;
  }

  function renameField(rt) {
    var inp = el('input', { class: 'input rt-head__title', type: 'text', value: rt.name || '',
                            'aria-label': 'Назва маршруту', 'data-key': 'rename' });
    var done = false;
    function finish(keep) {
      if (done) return;
      done = true;
      renaming = false;
      if (keep && inp.value.trim()) rt.name = inp.value.trim();
      commit();
      focusKey('route-menu');
    }
    inp.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(ev.key === 'Enter');
    });
    inp.addEventListener('blur', function () {
      /* Перебудова панелі теж забирає фокус, але поле при цьому вже не в
         документі: назву ще набирають. */
      setTimeout(function () { if (inp.isConnected) finish(true); }, 0);
    });
    return inp;
  }

  function routeMenu(rt) {
    var on = rt.check !== false;
    return [
      { label: 'Перейменувати', run: function () {
        /* Поле назви стоїть у шторці, а на запиті її немає. */
        if (app().narrow() && stage === 'ask') setStage('check');
        renaming = true;
        render();
        var n = focusKey('rename');
        if (n) n.select();
      } },
      { label: 'Враховувати у загрозах', checked: on, run: function () {
        rt.check = !on;
        commit();
      } },
      { label: 'Підписувати пункти на мапі', checked: !!rt.labels, run: function () {
        rt.labels = !rt.labels;
        commit({ match: false });
      } },
      { sep: true },
      { label: 'Видалити', danger: true, run: function () { removeRoute(rt); } }
    ];
  }

  function removeRoute(rt) {
    ui.confirmDialog({
      title: 'Видалити «' + R.routeName(rt) + '»?',
      message: 'Маршрут зникне разом із полями запиту. Повернути його неможливо.' +
        (rt.fromPoi ? ' Лінія з файла точок знову рахуватиметься такою, якою вона у файлі.' : ''),
      confirmLabel: 'Видалити маршрут', danger: true
    }).then(function (yes) {
      if (!yes) return;
      modesOff();
      delete history[rt.id];
      delete future[rt.id];
      delete layState[rt.id];
      settings().routes = list().filter(function (r) { return r.id !== rt.id; });
      openId = null;
      stage = 'build';
      commit();
      focusKey('new-route');
    });
  }

  /* ---- Етап 1: побудувати --------------------------------------------- */

  function buildStage(box, rt) {
    if (editing === rt.id) {
      box.appendChild(el('div', { class: 'rt-tools', role: 'group', 'aria-label': 'Побудова маршруту' },
        buildTools(rt).concat(doneBtn(rt))));
    }
    box.appendChild(stopList(rt));
    if (editing !== rt.id) {
      box.appendChild(btn('Змінити маршрут', 'btn--block', function () { startEdit(rt.id); }));
    }
    if (R.anchors(rt).length) {
      var exp = el('button', { class: 'link-btn', type: 'button', text: 'Експортувати маршрут',
                               'data-key': 'export' });
      exp.addEventListener('click', function () { exportOne(rt.id); });
      box.appendChild(exp);
    }
    var pass = R.passability(rt, crossings());
    if (pass && pass.level !== 'ok') {
      box.appendChild(el('p', { class: 'rt-warn' }, [
        el('span', { html: ui.icon('alert') }), el('span', { text: pass.text })
      ]));
    }
    var roads = roadBlock(rt);
    if (roads) box.appendChild(roads);
    if (!isManual(rt)) {
      box.appendChild(el('p', { class: 'rt-local' }, [
        el('span', { html: ui.icon('check') }),
        el('span', { text: 'Маршрут рахується на цьому пристрої. Ваші координати нікуди не надсилаються.' })
      ]));
    }
  }

  /**
   * Що зараз із дорогами цього маршруту. Коли все гаразд, мовчить: дорогу
   * видно на мапі.
   */
  function roadBlock(rt) {
    var st = layState[rt.id] || {}, res = st.result || {};
    var o = null, loading = Object.keys(fetching).length > 0;
    if (!ready(rt) && (!loading || !R.anchors(rt).length)) return null;
    var manual = function (label) {
      return btn(label || 'Вести вручну', 'btn--block', function () { setManual(rt, true); });
    };
    var again = function (label) {
      return btn(label, 'btn--block', function () { relay(rt, { force: true }); });
    };
    if (!ready(rt)) {
      o = { busy: true, title: 'Завантажую дороги району',
            text: 'Ставте наступний пункт, не чекаючи: лінія ляже на дороги сама.', acts: [] };
    } else if (isManual(rt)) {
      o = { text: 'Маршрут ведеться вручну, дороги його не перекладають.',
            acts: [btn('Прокласти по дорогах', 'btn--block', function () { setManual(rt, false); })] };
    } else if (st.busy && loading) {
      o = { busy: true, title: 'Завантажую дороги району',
            text: 'Це один раз на район, до кількох хвилин. Коли дороги будуть, лінія ляже ' +
                  'на них сама. Ваших координат у запиті немає.', acts: [manual()] };
    } else if (st.need) {
      o = { warn: true, title: 'Немає доріг цього району',
            text: 'Мапа працює без мережі, тож самі вони не завантажаться. Ваших координат ' +
                  'у запиті немає, лише номер району.', acts: [again('Завантажити дороги'), manual()] };
    } else if (st.outside) {
      o = { warn: true, title: 'Для цієї місцевості доріг немає',
            text: 'Дороги є лише в межах України. Маршрут можна вести вручну.', acts: [manual()] };
    } else if (st.error) {
      o = { warn: true,
            title: st.offline ? 'Дороги не завантажено: немає звʼязку' : 'Дороги не завантажено',
            text: (st.offline ? '' : cap(st.error) + '. ') +
                  'Між пунктами лишилися прямі лінії. Їх можна вигнути вручну: клацніть ' +
                  'по лінії й перетягніть.',
            acts: [manual(), again('Спробувати ще раз')],
            foot: 'Перевірка на загрози працює і без мережі.' };
    } else if (res.failed) {
      o = { warn: true, title: 'Дорогу прокладено частково',
            text: countLegs(rt, 'road') + ' із ' + R.legCount(rt) + ' ' +
                  EA.report.plural(R.legCount(rt), 'ділянки', 'ділянок', 'ділянок') + ' іде дорогою. ' +
                  res.reasons.join(' '),
            legs: true, acts: [manual('Вести маршрут вручну')] };
      if (!countLegs(rt, 'road')) {
        o.title = 'Дорогу не прокладено';
        o.text = res.reasons.join(' ');
      }
    } else if (res.stuck && res.stuck.length) {
      o = { warn: true, title: 'Іншої дороги немає', text: stuckText(res.stuck), acts: [manual()] };
    } else if (countLegs(rt, 'file')) {
      o = { text: 'Лінію з файла лишено такою, якою вона є. Точки, поставлені на мапі, ' +
                  'лягають на дорогу самі.',
            acts: [btn('Прокласти всю по дорогах', 'btn--block', function () { fileToRoads(rt); })] };
    }
    if (!o) return null;
    if (app().narrow()) return roadShort(rt, st, res, o);

    var box = el('div', { class: 'rt-net', 'data-level': o.warn ? 'warn' : 'info' });
    if (o.title) {
      box.appendChild(el('h3', { class: 'rt-net__title' }, [
        el('span', o.busy ? { class: 'spinner', 'aria-hidden': 'true' } : { html: ui.icon('alert') }),
        el('span', { text: o.title })
      ]));
    }
    box.appendChild(el('p', { class: 'rt-net__lead', text: o.text }));
    if (o.legs) box.appendChild(legList(rt));
    o.acts.forEach(function (b) { box.appendChild(b); });
    if (o.foot) box.appendChild(el('p', { class: 'rt-net__lead', text: o.foot }));
    return box;
  }

  /** Той самий стан коротше: кнопки в рядок, ділянки - у розгорнутій шторці. */
  function roadShort(rt, st, res, o) {
    var text = o.text, acts = o.acts.slice();
    if (o.busy || st.need) text = 'Ваших координат у запиті немає, лише номер району.';
    else if (st.error && !st.outside) text = 'Між пунктами лишилися прямі лінії.';
    else if (res.failed && !o.busy) text = countLegs(rt, 'road') + ' із ' + R.legCount(rt) + ' ' +
      EA.report.plural(R.legCount(rt), 'ділянки', 'ділянок', 'ділянок') + ' іде дорогою.';
    if (st.need) acts.reverse();
    if (res.stuck && res.stuck.length && !st.error) {
      text = R.routeName(rt) + ' іде через непрохідну ' + res.stuck.map(R.crossingName).join(', ') + '.';
      acts.unshift(btn('Відкрити переправу', '', function () { editCrossing(res.stuck[0].id); }));
    }
    var row = el('div', { class: 'rt-net__acts' });
    acts.forEach(function (b) { b.classList.remove('btn--block'); row.appendChild(b); });
    return el('div', { class: 'rt-net', 'data-level': o.warn ? 'warn' : 'info', role: 'status' }, [
      o.title ? el('h3', { class: 'rt-net__title' }, [
        el('span', o.busy ? { class: 'spinner', 'aria-hidden': 'true' } : { html: ui.icon('alert') }),
        el('span', { text: o.title })]) : null,
      el('p', { class: 'rt-net__lead', text: text }), row]);
  }

  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  /** Ділянки поіменно: котра йде дорогою, а котра прямою. */
  function legList(rt) {
    var ul = el('ul', { class: 'rt-legs' });
    for (var i = 0; i < R.legCount(rt); i++) {
      var road = R.legState(rt, i) === 'road';
      ul.appendChild(el('li', {}, [
        el('span', { class: 'rt-legs__line', 'data-road': String(road) }),
        el('span', { class: 'rt-legs__body' }, [
          el('strong', { text: 'Від ' + (i + 1) + ' до ' + (i + 2) }),
          el('span', { text: road ? 'Дорога' : isFileLeg(rt, i) ? 'Лінія з файла'
            : R.legState(rt, i) === 'manual' ? 'Проведено вручну' : 'Пряма, не дорога' })
        ]),
        el('span', { text: fmtKm(R.legLength(rt, i)) })
      ]));
    }
    return ul;
  }

  function countLegs(rt, state) {
    var n = 0;
    for (var i = 0; i < R.legCount(rt); i++) if (R.legState(rt, i) === state) n++;
    return n;
  }

  function hasStraight(rt) {
    for (var i = 0; i < R.legCount(rt); i++) {
      if (R.legState(rt, i) !== 'road' && !isFileLeg(rt, i)) return true;
    }
    return false;
  }

  /**
   * Прокласти те, що лежить прямими, без питання.
   *
   * Зміни маршруту прокладаються самі, але маршрут буває й готовий: зі
   * старішої версії, з файла, або збережений, доки доріг ще не було. Невдалу
   * спробу (`layState`) сама собою не повторюємо: для неї є кнопка.
   */
  function layPending(rt) {
    if (!rt || isManual(rt) || layState[rt.id] || !hasStraight(rt)) {
      return Promise.resolve();
    }
    return relay(rt);
  }

  /** Усі готові маршрути, по черзі: збіги мають рахуватися по дорозі, а не
      по прямій. До згоди на першому запуску мережі немає й тут. */
  function layAll() {
    list().forEach(R.upgradeFileLine);
    if (!settings().privacyAccepted) return Promise.resolve();
    return list().slice().reduce(function (chain, rt) {
      return chain.then(function () { return alive(rt) ? layPending(rt) : null; });
    }, Promise.resolve());
  }

  /** Лінію з файла на дороги кладе лише оператор, і це можна відмінити. */
  function fileToRoads(rt) {
    snapshot(rt);
    for (var i = 0; i < R.legCount(rt); i++) {
      if (isFileLeg(rt, i)) R.setLegState(rt, i, 'straight');
    }
    relay(rt);
  }

  function setManual(rt, on) {
    delete rt.net;
    if (!on) {
      delete rt.manual;
      relay(rt);
      return;
    }
    rt.manual = true;
    /* Вручну - значить вручну: вершини прокладеної дороги йдуть геть, щоб
       лінія не обіцяла дороги, якої вже ніхто не перевіряє. */
    snapshot(rt);
    for (var i = R.legCount(rt) - 1; i >= 0; i--) {
      if (isFileLeg(rt, i)) continue;
      invalidateLeg(rt, i);
      R.setLegState(rt, i, 'manual');
    }
    delete layState[rt.id];
    commit();
  }

  /*
   * Перелік пунктів маршруту.
   *
   * Опорні точки - це рішення оператора: звідки, через що й куди. Вузли
   * до переліку не йдуть: їх десятки, вони нічого не позначають, і місця
   * в них немає - вони лише ведуть лінію дорогою.
   *
   * Порядок міняють перетягуванням рядка або Alt зі стрілками: маршрут - це
   * ПОСЛІДОВНІСТЬ, і «спершу через Клен-7, тоді через Вузол-3» - інший
   * маршрут, ніж навпаки.
   */
  function stopList(rt) {
    var box = el('ol', { class: 'rt-stops' });
    var pts = rt.points || [], idxs = [];
    pts.forEach(function (p, i) { if (p.kind !== 'node') idxs.push(i); });
    if (!idxs.length) {
      return el('p', { class: 'rt-note',
        text: 'Пунктів ще немає. Клікніть по мапі або введіть координату в поле над нею.' });
    }

    idxs.forEach(function (at, n) {
      var p = pts[at];
      var row = el('li', { class: 'rt-stop', draggable: 'true' });
      row.dataset.at = String(at);
      var grip = el('button', { class: 'rt-stop__grip', type: 'button', 'data-key': 'grip:' + n,
        title: 'Перетягніть або Alt і стрілка вгору чи вниз',
        'aria-label': 'Перемістити пункт ' + (n + 1), 'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
        html: ui.icon('grip') });
      row.appendChild(grip);
      row.appendChild(el('span', { class: 'rt-stop__no', text: String(n + 1) }));
      var label = el('button', { class: 'rt-stop__name', type: 'button', 'data-key': 'stop:' + n,
                                 title: 'Показати на мапі' }, [
        el('span', { class: 'rt-stop__title', text: p.name || 'Пункт ' + (n + 1) }),
        el('span', { class: 'rt-stop__coord', text: fmt(p.lat, p.lon) })
      ]);
      label.addEventListener('click', function () {
        app().toMap();
        ui.map.focus(p.lat, p.lon);
        editPoint(rt.id, at);
      });
      row.appendChild(label);
      var del = el('button', { class: 'btn btn--icon btn--bare', type: 'button',
        title: 'Прибрати пункт ' + (n + 1), 'aria-label': 'Прибрати пункт ' + (n + 1),
        html: ui.icon('close') });
      del.addEventListener('click', function () {
        removePoint(rt, p);
        focusKey('stop:' + Math.max(0, Math.min(n, idxs.length - 2))) || focusKey('stage:build');
      });
      row.appendChild(del);
      row.addEventListener('keydown', function (ev) {
        if (!ev.altKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return;
        ev.preventDefault();
        var to = n + (ev.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= idxs.length) return;
        moveStop(rt, at, idxs[to]);
        focusKey('grip:' + to);
        announce('Пункт переставлено: тепер він ' + (to + 1) + ' із ' + idxs.length + '.');
      });
      box.appendChild(row);
    });

    wireDrag(box, rt);
    return box;
  }

  function announce(text) {
    var n = $('#routesLive');
    if (n) n.textContent = text;
  }

  function removePoint(rt, p) {
    snapshot(rt);
    dropPoint(rt, rt.points.indexOf(p));
    ui.map.closePopup();
    relay(rt);
  }

  /* ---- Етап 2: перевірити --------------------------------------------- */

  /**
   * Що з ворожого поруч із цим маршрутом - стан на зараз.
   *
   * «Збігів немає» й «не оцінено» - різні відповіді, і жодна з них не каже
   * «безпечно»: застосунок знає лише те, що йому дали.
   */
  function checkStage(box, rt) {
    var hits = hitsOf(rt), anon = app().anonOn();
    if (rt.check === false || settings().routeCheck === false) {
      box.appendChild(verdict('mute', rt.check === false
        ? 'Цей маршрут не враховується у загрозах.' : 'Маршрути не враховуються у загрозах.'));
    } else if (!hits) {
      box.appendChild(verdict('mute', 'Загрози не оцінено: ' +
        (app().hiddenEnemy() ? 'перевірку даних ворога вимкнено.' : 'немає даних ворога.')));
    } else if (!hits.length) {
      box.appendChild(verdict('ok', 'Маркерів немає у радіусі ' + S.matchResult.radius +
                                    ' м, перевірено все надане.'));
    } else {
      box.appendChild(verdict('err', 'Маркерів поруч: ' + hits.length,
        anon ? '' : 'Найближчий – ' + nearWords(hits[0])));
      hitsView(box, rt, anon);
    }

    if (hits) box.appendChild(checkedInfo());

    legNotes(rt).forEach(function (t) { box.appendChild(warnLine(t)); });
    knownBlock(box, rt);

    var next = btn('Перейти до запиту', 'btn--primary btn--lg btn--block', function () { setStage('ask'); });
    var edit = btn('Змінити маршрут', 'btn--block', function () { startEdit(rt.id); });
    box.appendChild(el('div', { class: 'rt-foot' }, [next, edit]));
  }

  function warnLine(t) {
    return el('p', { class: 'rt-warn' }, [
      el('span', { html: ui.icon('alert') }), el('span', { text: t })]);
  }

  /** Коли, з яким радіусом і за якими даними перевірено. */
  function checkedInfo() {
      var info = el('div', { class: 'rt-checked' });
      info.appendChild(el('h3', { class: 'rt-checked__title', text:
        'Перевірено о ' + ui.fmtClock(S.matchedAt || Date.now()) + ', радіус ' +
        S.matchResult.radius + ' м' }));
      var src = el('ul', { class: 'rt-checked__src' });
      app().loadedCats().forEach(function (cat) {
        src.appendChild(el('li', {}, [app().catGlyph(cat),
          el('span', { text: C.CATEGORIES[cat].short }),
          el('span', { class: 'rt-checked__age', text: app().ageOf(cat) })]));
      });
      info.appendChild(src);
      info.appendChild(el('p', { class: 'rt-note', text:
        'Це стан на зараз за завантаженими даними, а не дозвіл чи заборона рухатися.' +
        (settings().matchAreas ? '' : ' Полігони не перевіряються.') }));
      return info;
  }

  function verdict(level, title, sub) {
    var box = el('div', { class: 'rt-verdict', 'data-level': level });
    if (level === 'err' || level === 'ok') {
      box.appendChild(el('span', { html: ui.icon(level === 'err' ? 'alert' : 'check', 22) }));
    }
    box.appendChild(el('div', {}, [
      el('p', { class: 'rt-verdict__title', text: title }),
      sub ? el('p', { class: 'rt-verdict__sub', text: sub }) : null
    ].filter(Boolean)));
    return box;
  }

  function nearWords(m) {
    var cat = C.CATEGORIES[m.type];
    return m.inside ? 'у межах ділянки, ' + cat.label.toLowerCase()
      : m.dist < 1 ? 'перетин ' + cat.withLabel
      : Math.round(m.dist) + ' м, ' + cat.label.toLowerCase();
  }

  /* Порядок збігів і той, що на екрані, - погляд, а не налаштування. */
  var hitSort = 'dist', curHit = null;

  /** Збіги у вибраному порядку. Анонімна форма за відстанню не сортує:
      порядок сам казав би, що ближче. */
  function sortedHits(rt) {
    return R.sortHits(rt, hitsOf(rt) || [],
                      hitSort === 'dist' && app().anonOn() ? 'start' : hitSort);
  }
  function hitIndex(list) {
    for (var i = 0; i < list.length; i++) if (list[i].m.point === curHit) return i;
    return -1;
  }

  function showHit(rt, m) {
    var at = m.at || m.point;
    curHit = m.point;
    app().toMap();
    render();
    ui.map.focusMatch(at.lat, at.lon, m.dist);
    if (app().narrow()) {
      var all = sortedHits(rt);
      announce('Маркер ' + (hitIndex(all) + 1) + ' із ' + all.length + ', ' +
        (app().anonOn() ? C.CATEGORIES[m.type].label.toLowerCase() : nearWords(m)) + '.');
    }
    var row = document.querySelector('#routesPanel .rt-hit[aria-current]');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
  function stepHit(rt, by) {
    var list = sortedHits(rt), i = hitIndex(list);
    if (!list.length) return;
    var to = i < 0 ? (by > 0 ? 0 : list.length - 1) : i + by;
    if (to >= 0 && to < list.length) showHit(rt, list[to].m);
  }

  /** Попередній і наступний збіг. `where` розрізняє панель і смугу на мапі. */
  function stepBtns(rt, list, where) {
    var i = hitIndex(list);
    return [['chevron-left', 'Попередній маркер', -1], ['chevron', 'Наступний маркер', 1]].map(function (d) {
      var b = el('button', { class: 'btn btn--icon', type: 'button', title: d[1], 'aria-label': d[1],
                             'data-key': where + d[2], html: ui.icon(d[0]) });
      /* `aria-disabled`, а не `disabled`: вимкнена кнопка губить фокус, і
         стрілки з клавіатури обривалися б на останньому збігу. */
      if (d[2] < 0 ? i === 0 : i === list.length - 1) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', function () { stepHit(rt, d[2]); });
      return b;
    });
  }

  function hitsView(box, rt, anon) {
    var list = sortedHits(rt), i = hitIndex(list);
    var by = anon && hitSort === 'dist' ? 'start' : hitSort;
    var sorts = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Порядок маркерів' });
    [['dist', 'Найближчі'], ['start', 'Від старту'], ['cat', 'Категорії']].forEach(function (s) {
      if (anon && s[0] === 'dist') return;
      var b = el('button', { type: 'button', text: s[1], 'data-key': 'sort:' + s[0],
                             'aria-pressed': String(by === s[0]) });
      b.addEventListener('click', function () { hitSort = s[0]; render(); });
      sorts.appendChild(b);
    });
    var steps = stepBtns(rt, list, 'hit');
    var nav = el('div', { class: 'rt-hitnav' }, [
      sorts,
      el('div', { class: 'rt-hitnav__step' }, [steps[0],
        el('span', { class: 'rt-hitnav__no', role: 'status',
          text: i < 0 ? 'Маркерів: ' + list.length : (i + 1) + ' із ' + list.length }), steps[1]])
    ]);
    var ul = el('ul', { class: 'rt-hits' });
    list.forEach(function (h, n) { ul.appendChild(hitRow(rt, h, anon, n, n === i)); });
    var wrap = el('div', { class: 'rt-hitbox' }, [nav, ul]);
    wrap.addEventListener('keydown', function (ev) {
      var d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ev.key];
      if (!d || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      ev.preventDefault();
      var inList = ul.contains(document.activeElement);
      stepHit(rt, d);
      if (inList) {
        var row = document.querySelector('#routesPanel .rt-hit[aria-current]');
        if (row) row.focus({ preventScroll: true });
      }
    });
    box.appendChild(wrap);
  }

  function hitRow(rt, h, anon, n, current) {
    var m = h.m, cat = C.CATEGORIES[m.type], from = m.from || m.at || m.point;
    var leg = R.legAt(rt, from.lat, from.lon);
    var near = EA.gazetteer.resolve(from.lat, from.lon);
    var b = el('button', { class: 'rt-hit', type: 'button', 'data-key': 'hitrow:' + n,
                           'aria-current': current ? 'true' : null }, [
      app().catGlyph(m.type),
      el('span', { class: 'rt-hit__body' }, [
        el('span', { class: 'rt-hit__name', text: cat.label }),
        el('span', { class: 'rt-hit__where', text: 'Між пунктами ' + (leg + 1) + ' і ' + (leg + 2) +
          (anon && !app().narrow() ? '' : ', ' + fmtKm(h.along) + ' від старту') + (near ? ', ' + near.label : '') })
      ])
    ]);
    if (!anon) {
      b.appendChild(touching(m) ? dangerTag(touchWord(m))
        : el('span', { class: 'rt-hit__dist', text: Math.round(m.dist) + ' м' }));
    }
    b.addEventListener('click', function () { showHit(rt, m); });
    return el('li', {}, [b]);
  }

  /** Ділянки, про які маршрут обіцяє менше, ніж здається. */
  function legNotes(rt) {
    var out = [], st = layState[rt.id] || {};
    var pass = R.passability(rt, crossings());
    if (pass && pass.level !== 'ok') out.push(pass.text);
    if (isManual(rt)) return out;
    if (st.busy && Object.keys(fetching).length) {
      return out.concat(['Завантажую дороги району: поки що лінії прямі.']);
    }
    var bare = [];
    for (var i = 0; i < R.legCount(rt); i++) if (R.legState(rt, i) === 'straight') bare.push(i + 1);
    if (app().narrow() && bare.length) {
      out.push('Прямі, не дорога: ' + bare.map(function (n) { return n + '–' + (n + 1); }).join(', '));
    } else {
      bare.forEach(function (n) {
        out.push('Між пунктами ' + n + ' і ' + (n + 1) +
                 ' дорогу не знайдено: на мапі пунктир, пряма лінія.');
      });
    }
    return out;
  }

  /** Після перерахунку збігів. Набирання назви це не обриває: `render()`
      повертає фокус і каретку. */
  function refreshHits() {
    if (inMode() && (!openId || stage === 'check' || soloRoute())) render();
    dimMap();
    filterThreats();
  }

  /**
   * Дороги в налаштуваннях: які райони в базі, якої давності, і змога
   * завантажити район наперед - до того, як звʼязку не стане.
   */
  function roadsSection() {
    var box = el('div', { class: 'stack' });
    function load(d) {
      var job = fetchDistrict(d.id);
      paint();
      job.then(paint, function (err) {
        paint();
        ui.toast.simple('err', 'Дороги не завантажено', d.name + ': ' + err.message + '.');
      });
    }
    function paint() {
      ui.clear(box);
      var held = [], rest = [];
      RD.districts().forEach(function (d) {
        (packs[d.id] || fetching[d.id] ? held : rest).push(d);
      });
      if (!held.length) box.appendChild(el('p', { class: 'hint', text: 'Ще нічого не завантажено.' }));
      held.forEach(function (d) {
        var rec = packs[d.id], busy = !!fetching[d.id];
        var row = el('div', { class: 'road-row' }, [
          el('span', { class: 'road-row__name', text: RD.fullName(d) }),
          el('span', { class: 'road-row__state', text: busy ? 'завантажую…'
            : rec ? (rec.osmDate ? 'дані на ' + rec.osmDate : 'дату не вказано') + ', ' +
                    ui.fmtBytes(rec.pack.length) + ', ' + (!Array.isArray(rec.cross) ? 'без мостів: оновіть'
                      : R.knownCount(RD.known([rec])) || 'мостів немає')
            : 'не завантажено' })
        ]);
        var get = btn(rec ? 'Оновити' : 'Завантажити', '', function () {
          load(d);
        });
        get.disabled = busy;
        get.classList.add('btn--sm');
        row.appendChild(get);
        if (rec) {
          var del = btn('Видалити', '', function () {
            store.deleteFile(rec.id).then(function () {
              delete packs[d.id];
              packsChanged();
              graph = null;
              draw();
              paint();
            }, function (err) {
              ui.toast.simple('err', 'Не вдалося видалити', err && err.message);
            });
          });
          del.disabled = busy;
          del.classList.add('btn--sm');
          row.appendChild(del);
        }
        box.appendChild(row);
      });
      /* Районів 138: перелік усіх сховав би ті, що вже є. */
      var sel = el('select', { class: 'select', 'aria-label': 'Район для завантаження' },
        [el('option', { value: '', text: 'Виберіть район' })]), group = null;
      rest.forEach(function (d) {
        var name = d.region || 'Міста';
        if (!group || group.label !== name) sel.appendChild(group = el('optgroup', { label: name }));
        group.appendChild(el('option', { value: d.id, text: d.name }));
      });
      var add = btn('Завантажити', '', function () {
        if (sel.value) load(RD.byId(+sel.value)); else sel.focus();
      });
      box.appendChild(el('div', { class: 'road-add' }, [sel, add]));
    }
    paint();
    readPacks().then(paint, function () {});
    return box;
  }

  /*
   * Перетягування рядків.
   *
   * HTML5 drag-and-drop, а не миша руками: він дає курсор перенесення,
   * клавіатурний шлях і не бореться з прокруткою панелі. Переставляється
   * ЛИШЕ опорна точка; вузли, що стояли між пунктами, переносяться разом
   * із тим пунктом, за яким ішли, - вони його під'їзд, а не самостійна
   * ділянка.
   */
  function wireDrag(box, rt) {
    var from = null;

    box.addEventListener('dragstart', function (ev) {
      var row = ev.target.closest ? ev.target.closest('.rt-stop') : null;
      if (!row) return;
      from = +row.dataset.at;
      row.setAttribute('data-dragging', 'true');
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        /* Firefox не почне перенесення без даних у буфері. */
        ev.dataTransfer.setData('text/plain', String(from));
      }
    });

    box.addEventListener('dragover', function (ev) {
      if (from === null) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      var row = ev.target.closest ? ev.target.closest('.rt-stop') : null;
      [].forEach.call(box.querySelectorAll('.rt-stop'), function (r) {
        r.removeAttribute('data-over');
      });
      if (row && +row.dataset.at !== from) row.setAttribute('data-over', 'true');
    });

    box.addEventListener('dragleave', function (ev) {
      var row = ev.target.closest ? ev.target.closest('.rt-stop') : null;
      if (row) row.removeAttribute('data-over');
    });

    box.addEventListener('dragend', function () {
      from = null;
      [].forEach.call(box.querySelectorAll('.rt-stop'), function (r) {
        r.removeAttribute('data-dragging');
        r.removeAttribute('data-over');
      });
    });

    box.addEventListener('drop', function (ev) {
      ev.preventDefault();
      var row = ev.target.closest ? ev.target.closest('.rt-stop') : null;
      if (!row || from === null) return;
      var to = +row.dataset.at;
      if (to === from) return;
      moveStop(rt, from, to);
      from = null;
    });
  }

  /** Перенести опорну точку з позиції `from` на місце тієї, що в `to`. */
  function moveStop(rt, from, to) {
    var pts = rt.points || [];
    if (!pts[from] || !pts[to] || from === to) return;
    snapshot(rt);
    /* Дорога була прокладена між старими сусідами: спершу вона йде геть,
       тоді переставляється пункт, і всі ділянки прокладаються наново. */
    var a = pts[from], b = pts[to];
    /* Ділянки лінії з файла, чиї кінці лишилися сусідами, не міняються. */
    var kept = [];
    for (var i = 0; i < R.legCount(rt); i++) {
      if (!isFileLeg(rt, i)) continue;
      var at = legBounds(rt, i);
      kept.push([pts[at.from], pts[at.to]]);
    }
    invalidateAll(rt);
    rt.points = R.reorder(rt.points, rt.points.indexOf(a), rt.points.indexOf(b));
    trimEnds(rt);
    for (var k = 0; k < R.legCount(rt); k++) {
      var now = legBounds(rt, k), p = rt.points[now.from], q = rt.points[now.to];
      if (kept.some(function (e) { return e[0] === p && e[1] === q; })) R.setLegState(rt, k, 'file');
      else invalidateLeg(rt, k);
    }
    relay(rt);
  }

  function fmtKm(m) {
    return m >= 1000 ? (m / 1000).toFixed(1).replace('.', ',') + ' км'
                     : Math.round(m) + ' м';
  }
  /** «12,4 км, 3 пункти»; доки пункт один, довжини ще немає. */
  function lengthWords(rt) {
    return (ready(rt) ? fmtKm(R.length(rt)) + ', ' : '') +
           plural(R.anchors(rt).length, 'пункт', 'пункти', 'пунктів');
  }
  function plural(n, one, few, many) {
    return n + ' ' + EA.report.plural(n, one, few, many);
  }

  /* ------------------------------------------------------------------ *
   * Що віддається решті застосунку
   * ------------------------------------------------------------------ */

  /**
   * Маршрути як точки інтересу.
   *
   * Беруться лише ті, у яких стоїть ознака перевірки й увімкнений спільний
   * вимикач. Форма - звичайна точка з геометрією лінії, тож далі вони йдуть
   * тим самим шляхом, що й CSV точок інтересу.
   */
  function matchPoints() {
    if (settings().routeCheck === false) return [];
    var out = [];
    list().forEach(function (rt) {
      if (rt.check === false) return;
      var p = R.asPoint(rt);
      if (p) out.push(p);
    });
    return out;
  }

  function init() {
    if (booted) return;
    booted = true;
    var picker = $('#routeFile');
    if (picker) {
      picker.addEventListener('change', function () {
        var f = picker.files && picker.files[0];
        picker.value = '';
        if (f) importFile(f);
      });
    }
    render();
    draw();
  }

  /*
   * Вийти з режиму на мапі. Кличе центральний Esc в `ui-app.js`.
   *
   * Слухач тут був свій, і це було помилкою: дві реакції на одну клавішу
   * розходяться - ui-app закривав діалог, а тутешня в тій самій події вже
   * гасила режим, і Esc робив два кроки за один натиск. Черговість Esc
   * живе в одному місці, а розділ лише каже, чи було що гасити.
   */
  function exitModes() {
    if (crossMode) { stopCrossingMode(); return true; }
    if (movingCross || movingPoint) { stopMoving(); return true; }
    /* До 860 px режим побудови - це сам етап: виходять не з нього, а з
       картки, з розгорнутої шторки й аж тоді з маршруту. */
    if (app().narrow()) {
      if (ui.map.closePopup()) return true;
      if (app().isFull()) { app().setFull(false); return true; }
      if (inMode() && opened() && stage === 'ask' && $('#routeAsk').dataset.view === 'text') {
        askScreen('fields');
        return true;
      }
      if (askShown()) { closeAsk(); return true; }
      if (inMode() && opened() && stage === 'check' && curHit) {
        curHit = null;
        render();
        ui.map.fitPoints(R.path(opened()));
        focusKey('see-hits');
        return true;
      }
      if (inMode() && opened()) {
        var id = openId;
        toList();
        focusKey('route:' + id);
        return true;
      }
      return false;
    }
    if (editing) { stopEdit(); focusKey('stage:build'); return true; }
    if (askShown()) { closeAsk(); return true; }
    return false;
  }

  function canExit() {
    return !!(crossMode || movingCross || movingPoint || app().isFull() || (inMode() && opened()));
  }

  /** Замок сесії: нічого відкритого не лишається. */
  function dropView() {
    modesOff();
    history = Object.create(null);
    layState = Object.create(null);
    openId = null;
    curHit = null;
    askFor = null;
    renaming = false;
    crossQuery = crossState = '';
    listTab = 'routes';
    stage = 'build';
  }

  /**
   * Відкрити лінію з файла точок маршрутом.
   *
   * Маршрут памʼятає, з якої лінії він вийшов, і доки він є, лінія з файла в
   * рахунок не йде: обʼєкт лишається один.
   */
  function openLine(point, sha) {
    var rt = point.__route ? byId(point.__route) : null;
    if (!rt && R.isLine(point)) {
      rt = R.fromLine(point, sha);
      settings().routes = list().concat([rt]);
      openId = rt.id;
      commit();
    }
    if (rt) { openRoute(rt.id); focusKey('stage:' + stage); }
  }

  /** Відновлення з набору даних. `null` - у файлі їх немає, поточні лишаються. */
  function replaceAll(routes, cross) {
    var jobs = [];
    modesOff();
    if (routes) {
      history = Object.create(null);
      layState = Object.create(null);
      openId = null;
      stage = 'build';
      jobs.push(save('routes', settings().routes = routes));
    }
    if (cross) jobs.push(save('crossings', settings().crossings = cross));
    render();
    draw();
    return Promise.all(jobs);
  }

  EA.ui.routes = {
    init: init, render: render, draw: draw,
    matchPoints: matchPoints, exitModes: exitModes, canExit: canExit,
    canFull: canFull, dropView: dropView, foldChanged: foldChanged, modeChanged: modeChanged,
    leaveAsk: leaveAsk, takesCoord: takesCoord, addByCoord: addByCoord,
    openLine: openLine, replaceAll: replaceAll,
    refreshHits: refreshHits,
    layAll: layAll, forgetRoads: forgetRoads, askOsm: askOsm, roadsSection: roadsSection
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
