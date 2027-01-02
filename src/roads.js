/* =============================================================================
 * EA.roads - дороги району й прокладання маршруту НА ЦЬОМУ ПРИСТРОЇ.
 *
 * Дороги завантажуються цілим районом і лежать у базі браузера. Назовні йде
 * лише номер району (`query`): жодної координати - ні пункту, ні переправи, ні
 * точки обʼїзду - запит не містить і містити не може, бо `query` приймає сам
 * лише номер зі сталого переліку. Далі все рахується тут.
 *
 * Мережі в цьому файлі немає: виклик стоїть у `ui-routes.js`, а тут - чисті
 * функції під тестами. Відповідь сервера - чужі дані, тож `pack` бере з неї
 * лише числа й перевіряє кожне.
 *
 * OSM знає дороги, а не проїзд по них: руйнувань, мін і перекриттів тут немає.
 * Для цього є переправи й ручні вузли.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};
  var geo = EA.geo;

  var M_DEG = 111195;            // метрів у градусі широти
  var BORDER_M = 2000;           // запас навколо спрощеної межі
  var SNAP_M = 3000;             // далі від дороги - це вже не «поруч»
  var SIMPLIFY_M = 5;

  /* Швидкості, км/год. Важить лише їхнє співвідношення: воно каже, що
     об'їзд трасою кращий за коротший шлях полем. */
  var SPEED = {
    motorway: 90, trunk: 80, primary: 70, secondary: 60, tertiary: 50,
    unclassified: 40, residential: 30, road: 30, living_street: 15,
    service: 15, track: 15
  };
  var ROUGH = /^(unpaved|dirt|ground|earth|sand|mud|grass|gravel|fine_gravel|pebblestone)$/;

  /* ------------------------------------------------------------------ *
   * Райони
   * ------------------------------------------------------------------ */
  var districts = null;

  function all() {
    if (districts) return districts;
    var data = EA.ROADS_DATA, list = [];
    data.names.forEach(function (row) {
      var at = row.indexOf(':'), region = row.slice(0, at);
      row.slice(at + 1).split(';').forEach(function (s) {
        var p = s.split(',');
        /* Київ і Севастополь стоять без області, і вони не райони. */
        list.push({ id: +p[0], name: p[1] + (region ? ' район' : ''), region: region,
                    lines: [], n: -90, s: 90, e: -180, w: 180 });
      });
    });
    /* Межа двох сусідів лежить один раз і дістається обом. */
    var get = reader(fromBase64(data.lines)), y = 0, x = 0;
    for (var left = get(); left > 0; left--) {
      var who = [list[get()], list[get() - 1]], line = [];
      for (var k = get(); k > 0; k--) {
        y += get(); x += get();
        line.push({ lat: y / data.step, lon: x / data.step });
      }
      who.forEach(function (d) {
        if (!d) return;
        d.lines.push(line);
        line.forEach(function (v) {
          d.n = Math.max(d.n, v.lat); d.s = Math.min(d.s, v.lat);
          d.e = Math.max(d.e, v.lon); d.w = Math.min(d.w, v.lon);
        });
      });
    }
    return (districts = list.sort(function (a, b) {
      return a.region.localeCompare(b.region, 'uk') || a.name.localeCompare(b.name, 'uk');
    }));
  }

  function byId(id) {
    return all().filter(function (d) { return d.id === id; })[0] || null;
  }

  /** Чи точка в районі. Порядок ліній не важить: рахуються лише перетини. */
  function inside(d, lat, lon) {
    if (lat > d.n || lat < d.s || lon > d.e || lon < d.w) return false;
    var hit = false;
    d.lines.forEach(function (line) {
      for (var i = 1; i < line.length; i++) {
        var a = line[i], b = line[i - 1];
        if ((a.lat > lat) !== (b.lat > lat) &&
            lon < (b.lon - a.lon) * (lat - a.lat) / (b.lat - a.lat) + a.lon) hit = !hit;
      }
    });
    return hit;
  }

  /** Те саме із запасом `BORDER_M`: межі спрощені. */
  function covers(d, lat, lon) {
    var gapY = BORDER_M / 111000, gapX = gapY * 2;
    if (lat > d.n + gapY || lat < d.s - gapY || lon > d.e + gapX || lon < d.w - gapX) return false;
    return inside(d, lat, lon) || d.lines.some(function (line) {
      return geo.nearestOnPath(lat, lon, line).dist <= BORDER_M;
    });
  }

  /** Район, у якому лежить точка; null - за межами України. */
  function districtAt(lat, lon) {
    return all().filter(function (d) { return inside(d, lat, lon); })[0] || null;
  }
  function fullName(d) { return d.name + (d.region ? ', ' + d.region : ''); }

  /**
   * Які райони потрібні для шляху через ці точки.
   *
   * Беруться й ті, крізь які проходить пряма між сусідніми точками: інакше
   * дорога між двома районами через третій обірвалася б на його межі.
   */
  function districtsFor(points) {
    var probes = [];
    (points || []).forEach(function (p, i) {
      probes.push(p);
      var q = points[i + 1];
      if (!q) return;
      var n = Math.min(500, Math.floor(geo.haversine(p.lat, p.lon, q.lat, q.lon) / BORDER_M));
      for (var k = 1; k <= n; k++) {
        var t = k / (n + 1);
        probes.push({ lat: p.lat + (q.lat - p.lat) * t, lon: p.lon + (q.lon - p.lon) * t });
      }
    });
    return all().filter(function (d) {
      return probes.some(function (p) { return covers(d, p.lat, p.lon); });
    });
  }

  /** Текст запиту. Приймає номер району з переліку, і більше нічого. */
  function query(id) {
    var d = byId(id);
    if (!d) throw new Error('невідомий район');
    return '[out:json][timeout:180][maxsize:1073741824];' +
      'area(' + (3600000000 + d.id) + ')->.a;' +
      'way(area.a)["highway"~"^((motorway|trunk|primary|secondary|tertiary)(_link)?|' +
      'unclassified|residential|living_street|road|service|track)$"]' +
      '["access"!="no"]["motor_vehicle"!="no"]->.w;' +
      '.w out body qt;' +
      /* Брід буває позначено точкою на дорозі: її теги йдуть окремо. */
      'node(w.w)["ford"]["ford"!="no"];out body qt;' +
      '.w >;out skel qt;';
  }

  /* ------------------------------------------------------------------ *
   * Пакет: байти, які лежать у базі
   * ------------------------------------------------------------------ */
  function writer() {
    var buf = new Uint8Array(1 << 16), n = 0;
    return {
      put: function (v) {              // zigzag + varint
        var u = v < 0 ? -v * 2 - 1 : v * 2;
        if (n + 10 > buf.length) {
          var big = new Uint8Array(buf.length * 2);
          big.set(buf); buf = big;
        }
        while (u > 127) { buf[n++] = (u % 128) | 128; u = Math.floor(u / 128); }
        buf[n++] = u;
      },
      bytes: function () { return buf.subarray(0, n); }
    };
  }

  function reader(buf) {
    var n = 0;
    return function () {
      var u = 0, mul = 1, b;
      do {
        if (n >= buf.length) throw new Error('пакет доріг обірваний');
        b = buf[n++];
        u += (b & 127) * mul;
        mul *= 128;
      } while (b & 128);
      return u % 2 ? -(u + 1) / 2 : u / 2;
    };
  }

  function toBase64(bytes) {
    var parts = [];
    for (var i = 0; i < bytes.length; i += 32766) {
      parts.push(root.btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 32766))));
    }
    return parts.join('');
  }

  function fromBase64(text) {
    var s = root.atob(text), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function speedOf(tags) {
    var cls = String(tags.highway || '').replace(/_link$/, '');
    if (!Object.prototype.hasOwnProperty.call(SPEED, cls)) return 0;
    var v = SPEED[cls];
    if (cls !== 'track' && ROUGH.test(tags.surface || '')) v *= 0.6;
    if (tags.ford && tags.ford !== 'no') v *= 0.3;
    return Math.max(3, Math.round(v));
  }

  function onewayOf(tags) {
    var o = String(tags.oneway || '');
    if (o === '-1' || o === 'reverse') return -1;
    if (o === 'yes' || o === 'true' || o === '1') return 1;
    if (o === 'no') return 0;
    return tags.junction === 'roundabout' || tags.highway === 'motorway' ? 1 : 0;
  }

  /* ------------------------------------------------------------------ *
   * Мости й броди з карти
   *
   * OSM каже, що переїзд ІСНУЄ, а не що він цілий, тож переправою оператора
   * він сам не стає: це «стан невідомий», доки стан не поставить людина.
   * ------------------------------------------------------------------ */
  var SAME_M = 30;               // ближче - це той самий міст кількома відрізками

  function isOn(v) { return !!v && v !== 'no'; }

  /** Мости й броди з відповіді: `[[шир, дов, рід, довжина, назва], ...]`, у
      мільйонних градуса. Рід: 0 - міст, 1 - брід. */
  function crossingsOf(ways, at, fords) {
    var found = [];
    function add(kind, path, tags) {
      if (!path.length) return;
      var mid = path.length > 1 ? geo.pathMidpoint(path) : path[0];
      var name = tags['bridge:name'];
      found.push({ kind: kind, path: path, lat: mid.lat, lon: mid.lon,
                   len: path.length > 1 ? Math.round(geo.pathLength(path)) : 0,
                   name: typeof name === 'string' ? name.trim().slice(0, 80) : '' });
    }
    ways.forEach(function (w) {
      var t = w.tags || {};
      if (!speedOf(t) || (!isOn(t.bridge) && !isOn(t.ford))) return;
      add(isOn(t.bridge) ? 0 : 1, w.nodes.map(function (id) { return at.get(id); })
        .filter(Boolean).map(function (n) { return { lat: n.lat, lon: n.lon }; }), t);
    });
    fords.forEach(function (n) { add(1, [{ lat: n.lat, lon: n.lon }], n.tags); });
    /* Довший відрізок перший: він і лишається, а сусідні входять у нього. */
    found.sort(function (a, b) { return b.len - a.len; });
    var kept = [];
    found.forEach(function (f) {
      var same = kept.filter(function (k) {
        if (k.kind !== f.kind || Math.abs(k.lat - f.lat) > 0.02) return false;
        return f.path.some(function (p) {
          var n = k.path.length > 1 ? geo.nearestOnPath(p.lat, p.lon, k.path).dist
                                    : geo.haversine(p.lat, p.lon, k.lat, k.lon);
          return n <= SAME_M;
        });
      })[0];
      if (!same) kept.push(f);
      else if (!same.name) same.name = f.name;
    });
    return kept.map(function (f) {
      return [Math.round(f.lat * 1e6), Math.round(f.lon * 1e6), f.kind, f.len, f.name];
    });
  }

  /** Мости й броди кількох районів разом. Міст на межі приходить двічі. */
  function known(records) {
    var out = [], seen = Object.create(null);
    (records || []).forEach(function (rec) {
      (Array.isArray(rec.cross) ? rec.cross : []).forEach(function (c) {
        var lat = c[0] / 1e6, lon = c[1] / 1e6, id = 'osm:' + c[0] + ':' + c[1];
        if (!geo.isValidLatLon(lat, lon) || seen[id]) return;
        seen[id] = true;
        out.push({ id: id, lat: lat, lon: lon, kind: c[2] === 1 ? 'ford' : 'bridge',
                   len: +c[3] || 0, name: String(c[4] || '') });
      });
    });
    return out;
  }

  /** Котрі з них лежать на цій лінії, у порядку руху. */
  function knownOn(list, path) {
    if (!path || path.length < 2) return [];
    var box = [90, 180, -90, -180], pad = 0.001;
    path.forEach(function (p) {
      box = [Math.min(box[0], p.lat), Math.min(box[1], p.lon),
             Math.max(box[2], p.lat), Math.max(box[3], p.lon)];
    });
    return list.filter(function (c) {
      if (c.lat < box[0] - pad || c.lat > box[2] + pad ||
          c.lon < box[1] - pad || c.lon > box[3] + pad) return false;
      var n = geo.nearestOnPath(c.lat, c.lon, path);
      return !!n && n.dist <= SAME_M;
    });
  }

  /**
   * Відповідь сервера -> `{ pack, ways, date, cross }`.
   *
   * Обірвана відповідь приходить із кодом 200 і полем `remark`. Прийняти її
   * означало б мати пів району доріг і впевнене «дороги немає» в другій
   * половині, тож це помилка, а не дані.
   */
  function pack(json) {
    if (!json || !Array.isArray(json.elements)) throw new Error('це не дані доріг');
    if (json.remark) throw new Error('сервер не встиг зібрати весь район');
    var at = new Map(), ways = [], fords = new Map();
    json.elements.forEach(function (e) {
      if (!e) return;
      if (e.type === 'node' && geo.isValidLatLon(e.lat, e.lon)) {
        at.set(e.id, e);
        if (e.tags && isOn(e.tags.ford)) fords.set(e.id, e);
      } else if (e.type === 'way' && Array.isArray(e.nodes)) {
        ways.push(e);
      }
    });
    var index = new Map(), order = [], rows = [];
    ways.forEach(function (w) {
      var speed = speedOf(w.tags || {});
      if (!speed) return;
      var refs = [];
      w.nodes.forEach(function (id) {
        var nd = at.get(id);
        if (!nd) return;
        var i = index.get(id);
        if (i === undefined) { i = order.length; index.set(id, i); order.push(nd); }
        if (refs[refs.length - 1] !== i) refs.push(i);
      });
      if (refs.length < 2) return;
      var one = onewayOf(w.tags || {});
      if (one < 0) refs.reverse();
      rows.push({ speed: speed, one: one ? 1 : 0, refs: refs });
    });
    if (!rows.length) throw new Error('у відповіді немає доріг');

    var out = writer(), y = 0, x = 0, prev = 0;
    out.put(1);
    out.put(order.length);
    out.put(rows.length);
    order.forEach(function (nd) {
      var la = Math.round(nd.lat * 1e6), lo = Math.round(nd.lon * 1e6);
      out.put(la - y); out.put(lo - x);
      y = la; x = lo;
    });
    rows.forEach(function (r) {
      out.put(r.speed); out.put(r.one); out.put(r.refs.length);
      r.refs.forEach(function (i) { out.put(i - prev); prev = i; });
    });
    return {
      pack: toBase64(out.bytes()), ways: rows.length,
      cross: crossingsOf(ways, at, fords),
      date: String((json.osm3s && json.osm3s.timestamp_osm_base) || '').slice(0, 10)
    };
  }

  function unpack(text) {
    var get = reader(fromBase64(text));
    if (get() !== 1) throw new Error('невідомий формат пакета доріг');
    var n = get(), m = get(), y = 0, x = 0, prev = 0, i, k;
    var lat = new Int32Array(n), lon = new Int32Array(n), ways = [];
    for (i = 0; i < n; i++) { lat[i] = y += get(); lon[i] = x += get(); }
    for (i = 0; i < m; i++) {
      var w = { speed: get(), one: get(), refs: new Int32Array(get()) };
      for (k = 0; k < w.refs.length; k++) w.refs[k] = prev += get();
      ways.push(w);
    }
    return { lat: lat, lon: lon, ways: ways };
  }

  /* ------------------------------------------------------------------ *
   * Граф
   * ------------------------------------------------------------------ */
  var CELL_Y = 5000, CELL_X = 8000;     // мільйонні градуса, близько 550 м

  function cellKey(ix, iy) { return ix * 100000 + iy; }

  /**
   * Граф з одного або кількох пакетів.
   *
   * Дорога через межу приходить в обох районах. Вузли зводяться за
   * координатою, а повтор самої дороги відкидається: саме так два райони
   * стають однією мережею, а не двома, що торкаються на мапі.
   */
  function build(packs) {
    var lat = [], lon = [], ways = [], seen = new Map(), dup = new Set();
    packs.forEach(function (text) {
      var p = unpack(text), map = new Int32Array(p.lat.length);
      for (var i = 0; i < p.lat.length; i++) {
        /* Широта Землі не вміщається в точне ціле разом із довготою, а
           сусідні райони - вміщаються з великим запасом. */
        var key = (p.lat[i] - 44000000) * 360000000 + p.lon[i];
        var id = seen.get(key);
        if (id === undefined) {
          id = lat.length;
          lat.push(p.lat[i]); lon.push(p.lon[i]);
          seen.set(key, id);
        }
        map[i] = id;
      }
      p.ways.forEach(function (w) {
        for (var k = 0; k < w.refs.length; k++) w.refs[k] = map[w.refs[k]];
        var r = w.refs, sig = r[0] + ':' + r[1] + ':' + r[r.length - 1] + ':' + r.length;
        if (dup.has(sig)) return;
        dup.add(sig);
        ways.push(w);
      });
    });

    var used = new Uint8Array(lat.length);
    ways.forEach(function (w) {
      var r = w.refs, last = r.length - 1;
      for (var k = 0; k <= last; k++) {
        if (used[r[k]] < 2) used[r[k]] += (k === 0 || k === last) ? 2 : 1;
      }
    });

    var g = { lat: lat, lon: lon, edges: [], arcs: new Map(), grid: new Map(),
              comp: new Int32Array(lat.length), main: -1 };
    for (var c = 0; c < g.comp.length; c++) g.comp[c] = c;
    function find(v) {
      while (g.comp[v] !== v) v = g.comp[v] = g.comp[g.comp[v]];
      return v;
    }
    function arc(from, e, back) {
      var list = g.arcs.get(from);
      if (!list) g.arcs.set(from, list = []);
      list.push({ e: e, back: back });
    }
    ways.forEach(function (w) {
      var from = 0;
      for (var k = 1; k < w.refs.length; k++) {
        if (used[w.refs[k]] < 2) continue;
        var refs = w.refs.subarray(from, k + 1), len = 0;
        from = k;
        for (var i = 1; i < refs.length; i++) len += gap(g, refs[i - 1], refs[i]);
        var e = { refs: refs, speed: w.speed, one: w.one, len: len };
        var no = g.edges.push(e) - 1;
        arc(refs[0], no, false);
        if (!w.one) arc(refs[refs.length - 1], no, true);
        g.comp[find(refs[0])] = find(refs[refs.length - 1]);
        for (i = 1; i < refs.length; i++) file(g, no, i - 1, refs[i - 1], refs[i]);
      }
    });

    /* Найбільша звʼязна мережа. Решта - подвірʼя й польові відрізки, з яких
       за даними OSM нікуди не виїхати. */
    var size = new Map(), best = 0;
    g.edges.forEach(function (e) {
      e.comp = find(e.refs[0]);
      var n = (size.get(e.comp) || 0) + 1;
      size.set(e.comp, n);
      if (n > best) { best = n; g.main = e.comp; }
    });
    g.comp = null;
    return g;
  }

  function gap(g, a, b) {
    return geo.haversine(g.lat[a] / 1e6, g.lon[a] / 1e6, g.lat[b] / 1e6, g.lon[b] / 1e6);
  }

  /** Покласти відрізок у всі клітинки, яких торкається його прямокутник. */
  function file(g, edge, pos, a, b) {
    var x0 = Math.floor(Math.min(g.lon[a], g.lon[b]) / CELL_X);
    var x1 = Math.floor(Math.max(g.lon[a], g.lon[b]) / CELL_X);
    var y0 = Math.floor(Math.min(g.lat[a], g.lat[b]) / CELL_Y);
    var y1 = Math.floor(Math.max(g.lat[a], g.lat[b]) / CELL_Y);
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        var key = cellKey(x, y), list = g.grid.get(key);
        if (!list) g.grid.set(key, list = []);
        list.push(edge, pos);
      }
    }
  }

  /** Відстань від точки до відрізка й місце на ньому, у площині. */
  function onSegment(g, lat, lon, a, b) {
    var k = Math.cos(lat * Math.PI / 180) * M_DEG;
    var ax = (g.lon[a] / 1e6 - lon) * k, ay = (g.lat[a] / 1e6 - lat) * M_DEG;
    var dx = (g.lon[b] - g.lon[a]) / 1e6 * k, dy = (g.lat[b] - g.lat[a]) / 1e6 * M_DEG;
    var ll = dx * dx + dy * dy;
    var t = ll ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / ll)) : 0;
    var x = ax + t * dx, y = ay + t * dy;
    return { t: t, d: Math.sqrt(x * x + y * y) };
  }

  /** Найближче місце на дорозі; `comp` звужує пошук до однієї мережі. */
  function snap(g, lat, lon, comp) {
    var cx = Math.floor(lon * 1e6 / CELL_X), cy = Math.floor(lat * 1e6 / CELL_Y);
    var best = null;
    for (var r = 0; r <= 7; r++) {
      /* Кільце за кільцем: знайдене ближче за вже пройдене не покращити. */
      if (best && best.d <= (r - 1) * 500) break;
      for (var x = cx - r; x <= cx + r; x++) {
        for (var y = cy - r; y <= cy + r; y++) {
          if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== r) continue;
          var list = g.grid.get(cellKey(x, y));
          if (!list) continue;
          for (var i = 0; i < list.length; i += 2) {
            var e = g.edges[list[i]];
            if (comp != null && e.comp !== comp) continue;
            var a = e.refs[list[i + 1]], b = e.refs[list[i + 1] + 1];
            var s = onSegment(g, lat, lon, a, b);
            if (s.d > SNAP_M || (best && s.d >= best.d)) continue;
            best = { edge: list[i], pos: list[i + 1], t: s.t, d: s.d,
                     lat: (g.lat[a] + (g.lat[b] - g.lat[a]) * s.t) / 1e6,
                     lon: (g.lon[a] + (g.lon[b] - g.lon[a]) * s.t) / 1e6 };
          }
        }
      }
    }
    return best;
  }

  function vertex(g, i) { return { lat: g.lat[i] / 1e6, lon: g.lon[i] / 1e6 }; }

  /** Шматок дороги від місця `s` до її кінця (`back` - до початку). */
  function tail(g, s, back) {
    var refs = g.edges[s.edge].refs, out = [{ lat: s.lat, lon: s.lon }], i;
    if (back) for (i = s.pos; i >= 0; i--) out.push(vertex(g, refs[i]));
    else for (i = s.pos + 1; i < refs.length; i++) out.push(vertex(g, refs[i]));
    return out;
  }

  /** Шматок однієї дороги між двома місцями на ній. */
  function between(g, a, b) {
    var refs = g.edges[a.edge].refs, out = [{ lat: a.lat, lon: a.lon }], i;
    if (a.pos <= b.pos) for (i = a.pos + 1; i <= b.pos; i++) out.push(vertex(g, refs[i]));
    else for (i = a.pos; i > b.pos; i--) out.push(vertex(g, refs[i]));
    out.push({ lat: b.lat, lon: b.lon });
    return out;
  }

  function touches(path, closed, nearM) {
    return closed.some(function (c) {
      var n = geo.nearestOnPath(c.lat, c.lon, path);
      return !!n && n.dist <= nearM;
    });
  }

  /**
   * Найшвидша дорога між двома точками, або null.
   *
   * `opts.closed` - місця, ближче за `opts.nearM` до яких їхати не можна:
   * дороги біля них просто випадають із графа. Тому обхід тут - справжня
   * найкоротша інша дорога, а не спроба вгадати, де вона може бути.
   */
  function route(g, a, b, opts) {
    var o = opts || {}, closed = o.closed || [], nearM = o.nearM || 0;
    var s = snap(g, a.lat, a.lon), t = snap(g, b.lat, b.lon);
    if (!s || !t) return null;
    if (g.edges[s.edge].comp !== g.edges[t.edge].comp) {
      s = snap(g, a.lat, a.lon, g.main);
      t = snap(g, b.lat, b.lon, g.main);
      if (!s || !t) return null;
    }

    var shut = new Set();
    closed.forEach(function (c) {
      var cx = Math.floor(c.lon * 1e6 / CELL_X), cy = Math.floor(c.lat * 1e6 / CELL_Y);
      for (var x = cx - 1; x <= cx + 1; x++) {
        for (var y = cy - 1; y <= cy + 1; y++) {
          var list = g.grid.get(cellKey(x, y)) || [];
          for (var i = 0; i < list.length; i += 2) {
            var r = g.edges[list[i]].refs, p = list[i + 1];
            if (onSegment(g, c.lat, c.lon, r[p], r[p + 1]).d <= nearM) shut.add(list[i]);
          }
        }
      }
    });
    function open(path) { return !closed.length || !touches(path, closed, nearM); }
    function cost(path, e) { return geo.pathLength(path) / e.speed; }

    var se = g.edges[s.edge], te = g.edges[t.edge];
    var best = Infinity, end = null, direct = null, piece;

    if (s.edge === t.edge &&
        (!se.one || s.pos < t.pos || (s.pos === t.pos && s.t <= t.t))) {
      piece = between(g, s, t);
      if (open(piece)) { direct = piece; best = cost(piece, se); }
    }

    /* Кінцеві шматки: з якого боку можна доїхати до місця `t`. */
    var goals = new Map();
    function goal(node, path) {
      if (!open(path)) return;
      var v = cost(path, te), was = goals.get(node);
      if (!was || v < was.cost) goals.set(node, { cost: v, path: path });
    }
    goal(te.refs[0], tail(g, t, true).reverse());
    if (!te.one) goal(te.refs[te.refs.length - 1], tail(g, t, false).reverse());

    var dist = new Map(), prev = new Map(), heap = [];
    function push(v, node) {
      var i = heap.length;
      heap.push(null);
      while (i) {
        var up = (i - 1) >> 1;
        if (heap[up][0] <= v) break;
        heap[i] = heap[up];
        i = up;
      }
      heap[i] = [v, node];
    }
    function pop() {
      var top = heap[0], last = heap.pop();
      if (!heap.length) return top;
      var i = 0;
      for (;;) {
        var ch = 2 * i + 1;
        if (ch >= heap.length) break;
        if (ch + 1 < heap.length && heap[ch + 1][0] < heap[ch][0]) ch++;
        if (heap[ch][0] >= last[0]) break;
        heap[i] = heap[ch];
        i = ch;
      }
      heap[i] = last;
      return top;
    }
    function relax(node, v, from) {
      var was = dist.get(node);
      if (was !== undefined && was <= v) return;
      dist.set(node, v);
      prev.set(node, from);
      push(v, node);
    }
    piece = tail(g, s, false);
    if (open(piece)) relax(se.refs[se.refs.length - 1], cost(piece, se), { path: piece });
    if (!se.one) {
      piece = tail(g, s, true);
      if (open(piece)) relax(se.refs[0], cost(piece, se), { path: piece });
    }

    while (heap.length) {
      var cur = pop(), node = cur[1];
      if (cur[0] >= best) break;
      if (cur[0] > dist.get(node)) continue;
      var fin = goals.get(node);
      if (fin && cur[0] + fin.cost < best) { best = cur[0] + fin.cost; end = node; }
      var arcs = g.arcs.get(node) || [];
      for (var k = 0; k < arcs.length; k++) {
        if (shut.has(arcs[k].e)) continue;
        var e = g.edges[arcs[k].e];
        relax(arcs[k].back ? e.refs[0] : e.refs[e.refs.length - 1],
              cur[0] + e.len / e.speed, { node: node, arc: arcs[k] });
      }
    }

    if (end == null) return direct ? { path: simplify(direct) } : null;
    var parts = [goals.get(end).path];
    for (var step = prev.get(end); step; step = step.node == null ? null : prev.get(step.node)) {
      if (step.path) { parts.unshift(step.path); break; }
      var refs = Array.from(g.edges[step.arc.e].refs);
      if (step.arc.back) refs.reverse();
      parts.unshift(refs.map(function (i) { return vertex(g, i); }));
    }
    var path = [];
    parts.forEach(function (p) {
      p.forEach(function (v) {
        var l = path[path.length - 1];
        if (!l || l.lat !== v.lat || l.lon !== v.lon) path.push(v);
      });
    });
    return { path: simplify(path) };
  }

  /**
   * Прибрати вершини, які не міняють лінії більш як на пʼять метрів.
   *
   * Рахується відхилення, а не крок: від цієї лінії міряють відстань до
   * міни, і зрізаний поворот був би помилкою в метрах, а не у вигляді.
   */
  function simplify(path) {
    if (path.length < 3) return path;
    var keep = new Uint8Array(path.length), stack = [[0, path.length - 1]];
    keep[0] = keep[path.length - 1] = 1;
    while (stack.length) {
      var r = stack.pop(), worst = 0, at = -1;
      var seg = [path[r[0]], path[r[1]]];
      for (var i = r[0] + 1; i < r[1]; i++) {
        var d = geo.nearestOnPath(path[i].lat, path[i].lon, seg).dist;
        if (d > worst) { worst = d; at = i; }
      }
      if (worst > SIMPLIFY_M) {
        keep[at] = 1;
        stack.push([r[0], at], [at, r[1]]);
      }
    }
    return path.filter(function (_, i) { return keep[i]; });
  }

  /**
   * Дорога між двома точками з урахуванням непрохідних переправ.
   *
   * `detour` - дорога обходить закрите; `blocked` - обійти не вийшло, і
   * перелік каже, через що саме вона йде.
   */
  function leg(g, a, b, closed, nearM) {
    var r = route(g, a, b);
    if (!r) return null;
    var hit = (closed || []).filter(function (c) { return touches(r.path, [c], nearM); });
    if (!hit.length) return r;
    var other = route(g, a, b, { closed: closed, nearM: nearM });
    if (other) {
      other.detour = true;
      other.avoided = hit;
      other.was = r.path;           // дорога, якою їхали б, якби було відкрито
      return other;
    }
    r.blocked = hit;
    return r;
  }

  /**
   * Вершини дороги для маршруту, без самих пунктів.
   *
   * Місце, де дорога починається, лишається вершиною, коли пункт стоїть
   * осторонь від неї: інакше лінія зрізала б кут навпростець.
   */
  function nodesOf(path, a, b) {
    return path.filter(function (p, i) {
      if (i === 0) return geo.haversine(p.lat, p.lon, a.lat, a.lon) > 15;
      if (i === path.length - 1) return geo.haversine(p.lat, p.lon, b.lat, b.lon) > 15;
      return true;
    }).map(function (p) {
      return { kind: 'node', lat: p.lat, lon: p.lon, road: true };
    });
  }

  EA.roads = {
    known: known, knownOn: knownOn,
    districts: all, byId: byId, districtsFor: districtsFor, districtAt: districtAt, fullName: fullName, query: query,
    pack: pack, unpack: unpack, build: build, snap: snap,
    route: route, leg: leg, nodesOf: nodesOf
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
