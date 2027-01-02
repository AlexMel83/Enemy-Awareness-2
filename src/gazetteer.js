/* =============================================================================
 * EA.gazetteer – settlement names for points of interest.
 *
 * A name reaches a point of interest from one of four places:
 *
 *   1. a column in the imported file       (automatic, nothing to do)
 *   2. the OpenStreetMap directory          (downloaded once, kept in IndexedDB)
 *   3. typed in by hand                    (on request)
 *   4. a settlement file the operator imports – a CSV/KML of names and
 *      coordinates, which REPLACES the downloaded one and can be put back.
 *
 * Up to 2.1.1 the directory shipped inside the file. It is public geography,
 * the same for everyone, so now the browser fetches it once. The request is a
 * constant (`query`): it asks for all of Ukraine every time and carries nothing
 * about the operator. Matching runs entirely on this device. The network call
 * itself stands in `ui-routes.js`, next to the roads; this file is pure.
 *
 * Online geocoding is deliberately NOT implemented: it would mean sending the
 * coordinates of own objects to a third party, which is the one thing the
 * application promises never to do, and `connect-src` in the CSP names no such
 * host, so the browser would refuse the request. See README for the trade-off.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var geo = EA.geo;

  /* Settlement kinds and how they are written in a report. Ukrainian practice:
     місто gets "м." with no space, everything else "н.п. " with a space. */
  var KIND_PREFIX = {
    city: 'м.',
    town: 'м.',
    village: 'н.п. ',
    hamlet: 'н.п. ',
    other: 'н.п. '
  };

  var CITY_WORDS = /^(м\.|м\s|місто|city|town|смт)/i;

  var entries = [];   // [{name, kind, lat, lon}]
  var index = null;   // SpatialHash over `entries`
  var folded = null;  // names folded for search, same order as `entries`
  var meta = null;    // { fileName, importedAt, count, bundled }

  /* ---- Перелік з OpenStreetMap ----------------------------------------- */

  var CREDIT = 'OpenStreetMap, ODbL';

  /**
   * Текст запиту. Аргументів немає навмисно: запит завжди той самий, слово в
   * слово, і завжди про всю Україну, тож про те, де працює підрозділ, він не
   * каже нічого, а змінений район роботи нового запиту не потребує.
   *
   * Таблиця замість JSON: з усіма тегами відповідь важила б у десять разів
   * більше. Останнім рядком іде кількість записів. 60199 - Україна в OSM.
   */
  function query() {
    return '[out:csv("name:uk",name,place,::lat,::lon,::count;false;"|")][timeout:120];' +
      'area(3600060199)->.a;node(area.a)["place"~"^(city|town|village|hamlet)$"]["name"];' +
      'out body qt;out count;';
  }

  /* Рід стоїть однією літерою: 2 000 разів написане 'village' важить більше
     за самі назви. */
  var PACKED_KIND = { c: 'city', t: 'town', v: 'village', h: 'hamlet' };
  var KIND_LETTER = { city: 'c', town: 't', village: 'v', hamlet: 'h' };

  /** Записи одним рядком: «назва,рід,шир,дов;…». У базі це найдешевше. */
  function packEntries(list) {
    var seen = Object.create(null), out = [];
    (list || []).forEach(function (e) {
      var name = String((e && e.name) || '').trim();
      /* Кома й крапка з комою - роздільники самого рядка. */
      if (!name || name.length > 80 || /[,;]/.test(name) || !geo.isValidLatLon(e.lat, e.lon)) return;
      /* Чотири знаки - близько 11 м: питають, яке село найближче, а не де
         стоїть сільрада. */
      var row = name + ',' + (KIND_LETTER[e.kind] || 'o') + ',' + e.lat.toFixed(4) + ',' + e.lon.toFixed(4);
      if (!seen[row]) { seen[row] = true; out.push(row); }
    });
    return out.sort().join(';');
  }

  function unpack(packed) {
    var rows = String(packed || '').split(';'), out = [];
    for (var i = 0; i < rows.length; i++) {
      var f = rows[i].split(',');
      if (f.length !== 4) continue;
      var lat = parseFloat(f[2]), lon = parseFloat(f[3]);
      if (!f[0] || !geo.isValidLatLon(lat, lon)) continue;
      out.push({ name: f[0], kind: PACKED_KIND[f[1]] || 'other', lat: lat, lon: lon });
    }
    return out;
  }

  /** Відповідь сервера -> { packed, count }. Це чужі дані: з них беруться
      лише назва, рід і дві координати. */
  function pack(text) {
    var rows = String(text || '').trim().split(/\r?\n/);
    var total = /^\|{5}(\d+)$/.exec(rows.pop());
    /* Обірвана відповідь теж приходить із кодом 200: пів переліку мовчки
       казали б «такого села немає». */
    if (!total || +total[1] !== rows.length) throw new Error('сервер віддав неповну відповідь');
    var packed = packEntries(rows.map(function (row) {
      var f = row.split('|');
      return f.length === 6 ? { name: f[0] || f[1], kind: f[2], lat: parseFloat(f[3]), lon: parseFloat(f[4]) } : null;
    }));
    if (!packed) throw new Error('у відповіді немає жодного населеного пункту');
    return { packed: packed, count: packed.split(';').length };
  }

  /** Збережений перелік у роботу. Повертає кількість записів.
      Ключ `bundled` читають і старіші версії, тож у наборі даних він той самий. */
  function loadOsm(rec) {
    return load(unpack(rec && rec.packed), {
      fileName: 'довідник з OpenStreetMap', credit: CREDIT, full: !!(rec && rec.full),
      date: (rec && rec.osmDate) || '', importedAt: (rec && rec.importedAt) || null, bundled: true
    });
  }

  /** Чи зараз у роботі перелік з OpenStreetMap, а не файл оператора. */
  function isOsm() { return !!(meta && meta.bundled); }

  function load(list, info) {
    entries = (list || []).filter(function (e) {
      return e && e.name && geo.isValidLatLon(e.lat, e.lon);
    });
    meta = info || null;
    index = folded = null;
    return entries.length;
  }
  function clear() { entries = []; index = folded = null; meta = null; }
  /* A copy, not the array itself: the bundle writes this out, and a caller
     that could edit it in place would edit the live index behind our back. */
  function snapshot() {
    return entries.length ? { entries: entries.slice(), meta: meta } : null;
  }
  /** Те, що йде в набір даних. Перелік з OpenStreetMap - стисло: тридцять
      тисяч окремих записів важили б більше за всі точки. */
  function forBundle() {
    return isOsm() && entries.length ? { packed: packEntries(entries), meta: meta } : snapshot();
  }
  function count() { return entries.length; }
  function info() { return meta; }

  function ensureIndex() {
    if (index) return index;
    // 25 km cells: far larger than any sensible "nearest settlement" radius,
    // so one query still touches only the 3x3 neighbourhood.
    index = new geo.SpatialHash(25000);
    for (var i = 0; i < entries.length; i++) index.insert(entries[i]);
    return index;
  }

  /**
   * Nearest settlement to a coordinate.
   * Returns { name, kind, dist, label } or null when nothing is within maxDist.
   */
  function resolve(lat, lon, maxDist) {
    if (!entries.length) return null;
    var limit = maxDist == null ? 15000 : maxDist;
    var hits = ensureIndex().query(lat, lon, limit);
    if (!hits.length) return null;
    var e = hits[0].item;
    return { name: e.name, kind: e.kind || 'other', dist: hits[0].dist, label: label(e) };
  }

  /** Назва для порівняння: без регістру, приставки й різниці апострофів. */
  function fold(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[’ʼ`´‘]/g, "'").trim()
      .replace(/^(?:м\.|с\.|смт\.?\s|н\.?\s?п\.?\s)\s*/, '').replace(/\s+/g, ' ');
  }

  var KIND_RANK = { city: 0, town: 1, village: 2, hamlet: 3, other: 4 };

  /**
   * Пошук за назвою, щонайменше за трьома символами. Спершу точний збіг, далі
   * ті, що так починаються, далі ті, де так починається одне зі слів. Іванівок
   * в Україні десятки, тож серед рівних першою йде найближча до `near`.
   */
  function search(text, limit, near) {
    var q = fold(text), out = [];
    if (q.length < 3) return out;
    folded = folded || entries.map(function (e) { return fold(e.name); });
    for (var i = 0; i < entries.length; i++) {
      var n = folded[i], at = n.indexOf(q);
      while (at > 0 && !/[\s-]/.test(n.charAt(at - 1))) at = n.indexOf(q, at + 1);
      if (at < 0) continue;
      out.push({ e: entries[i], n: n, r: n === q ? 0 : at === 0 ? 1 : 2,
                 d: near ? geo.haversine(near.lat, near.lon, entries[i].lat, entries[i].lon) : 0 });
    }
    out.sort(function (a, b) {
      /* Місто - перед рештою, а далеке селище не важливіше за сусіднє село. */
      return a.r - b.r || ((b.e.kind === 'city') - (a.e.kind === 'city')) || a.d - b.d ||
             (KIND_RANK[a.e.kind] - KIND_RANK[b.e.kind]) || a.n.localeCompare(b.n, 'uk');
    });
    return out.slice(0, limit || 20).map(function (x) { return x.e; });
  }

  /** "м.Слов'янськ" / "н.п. Маяки". A value that already carries its own
      prefix (typed by hand, or copied from a column) is left untouched. */
  function label(e) {
    if (!e) return '';
    var name = String(e.name || '').trim();
    if (!name) return '';
    if (CITY_WORDS.test(name) || /^н\.?\s?п\.?\s/i.test(name)) return name;
    return (KIND_PREFIX[e.kind] || KIND_PREFIX.other) + name;
  }

  /** Label for a free-text settlement value stored on a point. */
  function labelOf(value) {
    return label({ name: value, kind: 'other' });
  }

  /* Слово цілком: «Районне» й «Громадське» - це назви сіл, а не район. */
  var ADMIN_PART = new RegExp('(^|[^\\p{L}])' +
    '(область|області|обл|район|району|р-н|громада|громади|тг|отг)' +
    '(?![\\p{L}])', 'iu');

  /**
   * Лише населений пункт зі значення, яке дав файл.
   *
   * «Вишнове, Умовний район, Умовна область» у доповіді, яку читають уголос,
   * - це три назви замість однієї. Область і район відкидаються, а коли,
   * крім них, у значенні нічого немає, місце не називається зовсім. Саме
   * збережене значення не змінюється: у таблиці лишається те, що було.
   */
  function placeOnly(value) {
    var parts = String(value == null ? '' : value).split(/[,()]/);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (part && !ADMIN_PART.test(part)) return part;
    }
    return '';
  }

  /**
   * Turn parsed points (from any CSV/KML the operator imported) into gazetteer
   * entries. `kindColumn` is optional; without it everything is "other" unless
   * the name itself says otherwise.
   */
  function fromPoints(points, kindKey) {
    var out = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (!p.name || !geo.isValidLatLon(p.lat, p.lon)) continue;
      var kind = 'other';
      var raw = kindKey && p.extra ? p.extra[kindKey] : null;
      if (raw) {
        var k = String(raw).toLowerCase();
        if (/city|місто|^м\.?$/.test(k)) kind = 'city';
        else if (/town|смт|селище місько/.test(k)) kind = 'town';
        else if (/village|село/.test(k)) kind = 'village';
        else if (/hamlet|хутір/.test(k)) kind = 'hamlet';
      } else if (CITY_WORDS.test(p.name)) {
        kind = 'city';
      }
      out.push({ name: String(p.name).trim(), kind: kind, lat: p.lat, lon: p.lon });
    }
    return out;
  }

  /** How many of these points already carry a settlement value. */
  function coverage(points) {
    var withName = 0;
    for (var i = 0; i < points.length; i++) {
      if (points[i].settlement && String(points[i].settlement).trim()) withName++;
    }
    return { withName: withName, missing: points.length - withName, total: points.length };
  }

  EA.gazetteer = {
    load: load, clear: clear, count: count, info: info, snapshot: snapshot,
    query: query, pack: pack, packEntries: packEntries, unpack: unpack,
    loadOsm: loadOsm, isOsm: isOsm, forBundle: forBundle, CREDIT: CREDIT,
    resolve: resolve, label: label, labelOf: labelOf,
    placeOnly: placeOnly, search: search, fold: fold,
    fromPoints: fromPoints, coverage: coverage,
    KIND_PREFIX: KIND_PREFIX
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
