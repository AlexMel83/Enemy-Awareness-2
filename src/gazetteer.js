/* =============================================================================
 * EA.gazetteer – settlement names for points of interest.
 *
 * A name reaches a point of interest from one of four places:
 *
 *   1. a column in the imported file       (automatic, nothing to do)
 *   2. the BUNDLED directory                (automatic, src/gazetteer-data.js)
 *   3. typed in by hand                    (on request)
 *   4. a settlement file the operator imports – a CSV/KML of names and
 *      coordinates, which REPLACES the bundled one and can be put back.
 *
 * The bundled directory covers the districts the application was asked to
 * cover and nothing more; it is public geography, it ships inside the file,
 * and matching runs entirely on this device. Up to 1.12.0 nothing was bundled
 * and every operator had to find a list themselves - which meant that in
 * practice reports said "не вказано" where they could have named the place.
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
  var meta = null;    // { fileName, importedAt, count, bundled }

  /* Рід у вбудованому переліку стоїть однією літерою: 2 000 разів написане
     'village' важить більше за самі назви. */
  var PACKED_KIND = { c: 'city', t: 'town', v: 'village', h: 'hamlet' };

  /**
   * Вбудований перелік, розпакований з одного рядка.
   *
   * Розпаковується ЛІНИВО й лише раз: на старті застосунку його ще ніхто не
   * питав, а дві тисячі обʼєктів, зібраних даремно, - це затримка на тому
   * самому кадрі, де оператор чекає на мапу.
   */
  function unpackBundled() {
    var d = EA.GAZETTEER_DATA;
    if (!d || !d.packed) return [];
    var rows = d.packed.split(';'), out = [];
    for (var i = 0; i < rows.length; i++) {
      var f = rows[i].split(',');
      if (f.length !== 4) continue;
      var lat = +f[2], lon = +f[3];
      if (!geo.isValidLatLon(lat, lon)) continue;
      out.push({ name: f[0], kind: PACKED_KIND[f[1]] || 'other', lat: lat, lon: lon });
    }
    return out;
  }

  /** Вбудований перелік у роботу. Повертає кількість записів. */
  function loadBundled() {
    var d = EA.GAZETTEER_DATA;
    if (!d || !d.packed) return 0;
    return load(unpackBundled(), {
      fileName: 'вбудований довідник',
      regions: d.regions || '',
      credit: d.credit || '',
      importedAt: null,
      bundled: true
    });
  }

  /** Чи зараз у роботі вбудований перелік, а не чужий файл. */
  function isBundled() { return !!(meta && meta.bundled); }

  /** Що саме вбудовано - для інтерфейсу, без розпакування переліку. */
  function bundledInfo() {
    var d = EA.GAZETTEER_DATA;
    return d && d.packed
      ? { regions: d.regions || '', credit: d.credit || '', count: d.count || 0 }
      : null;
  }

  function load(list, info) {
    entries = (list || []).filter(function (e) {
      return e && e.name && geo.isValidLatLon(e.lat, e.lon);
    });
    meta = info || null;
    index = null;
    return entries.length;
  }
  function clear() { entries = []; index = null; meta = null; }
  /* A copy, not the array itself: the bundle writes this out, and a caller
     that could edit it in place would edit the live index behind our back. */
  function snapshot() {
    return entries.length ? { entries: entries.slice(), meta: meta } : null;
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
   * ті, що так починаються, далі ті, де так починається одне зі слів.
   */
  function search(text, limit) {
    var q = fold(text), out = [];
    if (q.length < 3) return out;
    for (var i = 0; i < entries.length; i++) {
      var n = fold(entries[i].name), at = n.indexOf(q);
      while (at > 0 && !/[\s-]/.test(n.charAt(at - 1))) at = n.indexOf(q, at + 1);
      if (at < 0) continue;
      out.push({ e: entries[i], n: n, r: n === q ? 0 : at === 0 ? 1 : 2 });
    }
    out.sort(function (a, b) {
      return a.r - b.r || (KIND_RANK[a.e.kind] - KIND_RANK[b.e.kind]) || a.n.localeCompare(b.n, 'uk');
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
    loadBundled: loadBundled, isBundled: isBundled, bundledInfo: bundledInfo,
    resolve: resolve, label: label, labelOf: labelOf,
    placeOnly: placeOnly, search: search, fold: fold,
    fromPoints: fromPoints, coverage: coverage,
    KIND_PREFIX: KIND_PREFIX
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
