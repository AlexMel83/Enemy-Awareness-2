/* =============================================================================
 * EA.parsers – hand-written CSV and KML readers.
 * No libraries. Every parser is non-fatal: bad rows are collected into a
 * `skipped` report instead of aborting the import.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var geo = EA.geo;

  /* ================================================================== *
   * CSV
   * ================================================================== */

  var DELIMITERS = [',', ';', '\t', '|'];

  /** Strip a UTF-8 BOM and normalise line endings. */
  function normaliseText(text) {
    var t = String(text);
    if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
    return t.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  /**
   * Guess the field delimiter by tokenising the first few lines with each
   * candidate and picking the one that yields the most consistent, widest rows.
   */
  function detectDelimiter(text) {
    var sample = normaliseText(text).split('\n').slice(0, 20).join('\n');
    var best = ',', bestScore = -1;
    for (var i = 0; i < DELIMITERS.length; i++) {
      var d = DELIMITERS[i];
      var rows = tokenise(sample, d, 20).rows;
      if (!rows.length) continue;
      var width = rows[0].length;
      if (width < 2) continue;
      var consistent = 0;
      for (var r = 0; r < rows.length; r++) if (rows[r].length === width) consistent++;
      var score = width * (consistent / rows.length);
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }

  /**
   * RFC 4180 style tokeniser with tolerant handling of stray quotes.
   * Returns { rows, truncated }.
   */
  function tokenise(text, delim, maxRows) {
    var rows = [], field = '', row = [], inQuotes = false;
    var t = normaliseText(text);
    var i = 0, n = t.length;
    while (i < n) {
      var c = t.charAt(i);
      if (inQuotes) {
        if (c === '"') {
          if (t.charAt(i + 1) === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') {
        // A quote only opens a quoted field at the start of a field; elsewhere
        // it is data (common in hand-edited exports).
        if (field === '') { inQuotes = true; i++; continue; }
        field += c; i++; continue;
      }
      if (c === delim) { row.push(field); field = ''; i++; continue; }
      if (c === '\n') {
        row.push(field); field = '';
        rows.push(row); row = [];
        i++;
        if (maxRows && rows.length >= maxRows) return { rows: rows, truncated: true };
        continue;
      }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return { rows: rows, truncated: false };
  }

  /**
   * Parse CSV text into { headers, rows, delimiter, errors }.
   * `rows` are arrays of strings; ragged rows are padded / reported, not dropped.
   */
  function parseCSV(text, opts) {
    var o = opts || {};
    var delim = o.delimiter || detectDelimiter(text);
    var res = tokenise(text, delim);
    var raw = res.rows.filter(function (r) {
      return !(r.length === 1 && r[0].trim() === '');
    });
    var errors = [];
    if (!raw.length) return { headers: [], rows: [], delimiter: delim, errors: ['Файл порожній'] };
    var headers = raw[0].map(function (h, idx) {
      var v = String(h).trim();
      return v || ('col' + (idx + 1));
    });
    var rows = [];
    for (var i = 1; i < raw.length; i++) {
      var r = raw[i];
      if (r.length !== headers.length) {
        errors.push({ line: i + 1, reason: 'Кількість колонок ' + r.length + ' замість ' + headers.length });
        // Keep the row anyway, padded or trimmed – partial data is still useful.
        var fixed = r.slice(0, headers.length);
        while (fixed.length < headers.length) fixed.push('');
        r = fixed;
      }
      rows.push(r);
    }
    return { headers: headers, rows: rows, delimiter: delim, errors: errors };
  }

  /* ---------------------------------------------------------------- *
   * Column guessing
   * ---------------------------------------------------------------- */
  var GUESSES = {
    lat:      ['lat', 'latitude', 'широта', 'шир', 'широта_wgs', 'y'],
    lon:      ['lon', 'lng', 'long', 'longitude', 'довгота', 'дов', 'довгота_wgs', 'x'],
    combined: ['coordinates', 'coordinate', 'coord', 'coords', 'координати', 'координаты',
               'wkt', 'geometry', 'position', 'pos', 'точка', 'місце'],
    usk:      ['usk', 'уск', 'usk-2000', 'уск-2000', 'уск2000', 'usk2000', 'coordinates(usk-2000)',
               'координати (уск-2000)', 'gk', 'гк'],
    mgrs:     ['mgrs', 'usng', 'мгрс'],
    name:     ['name', 'назва', 'название', 'title', 'label', 'імя', "ім'я", 'найменування', 'ціль', 'об\'єкт'],
    desc:     ['description', 'desc', 'опис', 'описание', 'comment', 'коментар', 'примітка',
               'staff_comments', 'нотатки', 'note', 'notes'],
    time:     ['observation_datetime', 'datetime', 'timestamp', 'time', 'date', 'дата', 'час',
               'дата_час', 'дата та час', 'when'],
    id:       ['id', 'uuid', 'guid', 'код', 'номер', 'object_id', 'sidc'],
    settlement: ['населений пункт', 'нас пункт', 'нп', 'н.п.', 'населенный пункт',
                 'closest settlement', 'nearest settlement', 'найближчий населений пункт',
                 'settlement', 'locality', 'place', 'city', 'town', 'village',
                 'місто', 'село', 'селище', 'адреса', 'address', 'район']
  };

  function normHeader(h) {
    return String(h).toLowerCase().trim().replace(/[\s_\-.]+/g, '').replace(/["']/g, '');
  }

  /* A settlement that names itself.
   *
   * Delta writes the nearest settlement into whichever free comment column is
   * left over ("comment 5" today, something else tomorrow), and the value
   * carries its own label: "населений пункт: Кленове". The header therefore
   * says nothing, but the value says everything - so the column is recognised
   * by what is in it, and the label is stripped before the name is stored.
   * Keeping it would put the label in the report twice over: "в н.п.
   * населений пункт: Вишнове". */
  var PLACE_LABEL = /^\s*(населени[йя]\s+пункт|нас\.?\s*пункт|н\.\s?п\.|settlement|locality)\s*[:\-–]\s*(\S.*)$/i;

  /** The settlement name without the label the exporter put in front of it. */
  function cleanSettlement(value) {
    var s = String(value == null ? '' : value).trim();
    if (!s) return '';
    var m = PLACE_LABEL.exec(s);
    return m ? m[2].trim() : s;
  }

  /** How much of a column looks like a labelled settlement value. */
  function placeLabelShare(rows, idx) {
    var ok = 0, seen = 0;
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i][idx];
      if (v == null || String(v).trim() === '') continue;
      seen++;
      if (PLACE_LABEL.test(String(v))) ok++;
    }
    return seen ? ok / seen : 0;
  }

  /** Score a header against a list of candidate names: exact > prefix > contains. */
  /**
   * How well a header answers to a list of names.
   *
   * Exact beats a prefix, a prefix beats a word somewhere inside - but a
   * contained word must still CLEAR the acceptance threshold, whatever its
   * place in the list. It did not: "closest settlement" holds the word
   * "settlement" sixth in its list, scored 40-6, and the column was dropped
   * for being one point short. The order of the list is a tie-breaker, not a
   * reason to refuse an answer.
   */
  function scoreHeader(header, candidates) {
    var h = normHeader(header), best = 0;
    for (var i = 0; i < candidates.length; i++) {
      var c = normHeader(candidates[i]);
      if (!c) continue;
      var rank = Math.min(i, 40) * 0.1;
      if (h === c) best = Math.max(best, 100);
      else if (h.indexOf(c) === 0) best = Math.max(best, 70 - rank);
      else if (h.indexOf(c) >= 0) best = Math.max(best, 45 - rank);
    }
    return best;
  }

  /**
   * Suggest a column mapping from headers plus a sample of data rows.
   * Returns { lat, lon, combined, usk, mgrs, name, desc, time, id, coordMode }
   * where values are column indices or null.
   */
  function guessMapping(headers, rows, opts) {
    var sample = rows.slice(0, 30);
    var pick = function (key, exclude) {
      var bestIdx = null, bestScore = 0;
      for (var i = 0; i < headers.length; i++) {
        if (exclude && exclude.indexOf(i) >= 0) continue;
        var s = scoreHeader(headers[i], GUESSES[key]);
        if (s > bestScore) { bestScore = s; bestIdx = i; }
      }
      return bestScore >= 40 ? bestIdx : null;
    };
    var m = {
      lat: pick('lat'), lon: pick('lon'), combined: pick('combined'),
      usk: pick('usk'), mgrs: pick('mgrs'),
      name: pick('name'), desc: pick('desc'), time: pick('time'), id: pick('id'),
      settlement: pick('settlement')
    };
    /* A column whose values name themselves wins over one whose header merely
       sounds right: "адреса" is a guess, "населений пункт: Кленове" is not. */
    for (var pi = 0; pi < headers.length; pi++) {
      if (placeLabelShare(sample, pi) >= 0.6) { m.settlement = pi; break; }
    }
    // 'y'/'x' are weak signals: accept them only if the values really look
    // like degrees, otherwise they are projected metres or row numbers.
    ['lat', 'lon'].forEach(function (k) {
      if (m[k] == null) return;
      var h = normHeader(headers[m[k]]);
      if (h !== 'y' && h !== 'x') return;
      var ok = 0, seen = 0;
      for (var i = 0; i < sample.length; i++) {
        var v = parseFloat(String(sample[i][m[k]]).replace(',', '.'));
        if (!isFinite(v)) continue;
        seen++;
        if (Math.abs(v) <= 180) ok++;
      }
      if (!seen || ok / seen < 0.8) m[k] = null;
    });
    // If a dedicated lat/lon pair is absent, fall back to a combined column –
    // but only if its sample values actually parse as coordinates.
    var colParses = function (idx) {
      if (idx == null) return 0;
      var ok = 0, seen = 0;
      for (var i = 0; i < sample.length; i++) {
        var v = sample[i][idx];
        if (v == null || String(v).trim() === '') continue;
        seen++;
        if (geo.parseCoordString(v, opts)) ok++;
      }
      return seen ? ok / seen : 0;
    };
    m.coordMode = null;
    if (m.lat != null && m.lon != null) m.coordMode = 'latlon';
    else if (colParses(m.combined) >= 0.6) m.coordMode = 'combined';
    else if (colParses(m.usk) >= 0.6) m.coordMode = 'usk';
    else if (colParses(m.mgrs) >= 0.6) m.coordMode = 'mgrs';
    else {
      // Last resort: scan every column for one that parses as coordinates.
      for (var i = 0; i < headers.length; i++) {
        if (colParses(i) >= 0.8) { m.combined = i; m.coordMode = 'combined'; break; }
      }
    }
    // Detected source format of the chosen coordinate column, for the preview.
    m.detected = null;
    var src = m.coordMode === 'latlon' ? null :
      (m.coordMode === 'combined' ? m.combined : m.coordMode === 'usk' ? m.usk : m.mgrs);
    if (src != null) {
      m.detected = geo.detectFormat(sample.map(function (r) { return r[src]; }).filter(Boolean), opts);
    } else if (m.coordMode === 'latlon') {
      m.detected = { format: 'WGS84', confidence: 1 };
    }
    return m;
  }

  /**
   * Turn tokenised CSV rows into points using a mapping.
   * Returns { points, skipped, duplicates }.
   */
  /* ---------------------------------------------------------------- *
   * Geometry.
   *
   * A C2 export writes a route or an area into the same coordinate column as
   * a point: WKT with several vertices, or a list of squares separated by
   * semicolons. Taking the first vertex and calling it the object - which is
   * what the app did while it knew only points - puts a kilometre of road on
   * the map as one dot, and the operator standing in the middle of that road
   * is told there is nothing near.
   *
   * So the whole path is kept, and `lat`/`lon` become its representative
   * place: the middle of a line ALONG the line, the centroid of an area. Every
   * part of the application that knows only points keeps working, and the
   * parts that know geometry use `geom`.
   * ---------------------------------------------------------------- */
  function closedRing(path) {
    if (path.length < 4) return false;
    var a = path[0], b = path[path.length - 1];
    return Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
  }

  /** A path plus the raw text it came from, as { kind, path } - or null. */
  function geomFrom(path, raw) {
    if (!path || path.length < 2) return null;
    var isArea = /^\s*(MULTI)?POLYGON/i.test(String(raw || '')) || closedRing(path);
    return { kind: isArea ? 'area' : 'line', path: path };
  }

  /** Where a geometry is marked on the map and reported from. */
  /**
   * A name for an object whose source gave it none.
   *
   * «Точка 3» over a LINESTRING is a lie the operator then reads aloud: the
   * row IS a route, the file says so, and the report built on that name
   * talks about a dot where a road runs. The kind is already known by the
   * time the name is needed, so it is used.
   */
  function autoName(geom, n) {
    var kind = geom && geom.path && geom.path.length > 1 ? geom.kind : null;
    return (kind === 'area' ? 'Ділянка ' : kind === 'line' ? 'Маршрут ' : 'Точка ') + n;
  }

  function geomAnchor(geom) {
    if (!geom) return null;
    return geom.kind === 'area' ? geo.ringCentroid(geom.path) : geo.pathMidpoint(geom.path);
  }

  function rowsToPoints(headers, rows, mapping, opts) {
    var o = opts || {};
    var points = [], skipped = [], seen = new Set(), duplicates = 0;
    var mode = mapping.coordMode;
    var get = function (row, idx) {
      return idx == null ? '' : (row[idx] == null ? '' : String(row[idx]).trim());
    };
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var ll = null, srcFormat = null, geom = null;
      try {
        if (mode === 'latlon') {
          var sLat = get(row, mapping.lat), sLon = get(row, mapping.lon);
          if (!sLat && !sLon) { skipped.push({ line: i + 2, reason: 'Порожні координати' }); continue; }
          var a = parseFloat(sLat.replace(',', '.')), b = parseFloat(sLon.replace(',', '.'));
          if (geo.isValidLatLon(a, b)) { ll = { lat: a, lon: b }; srcFormat = 'WGS84'; }
          else {
            // Possibly DMS halves, or projected metres in an x/y pair. The
            // columns are explicit, so the lat/lon swap heuristic is disabled.
            var swapOpts = Object.assign({}, o, { noSwap: true });
            var combo = geo.parseCoordString(sLat + ' ' + sLon, swapOpts);
            if (combo) { ll = combo; srcFormat = combo.format; }
          }
        } else {
          var idx = mode === 'combined' ? mapping.combined : mode === 'usk' ? mapping.usk : mapping.mgrs;
          var raw = get(row, idx);
          if (!raw) { skipped.push({ line: i + 2, reason: 'Порожні координати' }); continue; }
          var path = geo.parsePath(raw, o);
          if (path.length > 1) {
            geom = geomFrom(path, raw);
            var anchor = geomAnchor(geom);
            if (anchor) { ll = anchor; srcFormat = 'GEOM'; }
          }
          if (!ll) {
            var parsed = geo.parseCoordString(raw, o);
            if (parsed) { ll = parsed; srcFormat = parsed.format; }
          }
        }
      } catch (err) {
        skipped.push({ line: i + 2, reason: 'Помилка розбору: ' + err.message });
        continue;
      }
      if (!ll || !geo.isValidLatLon(ll.lat, ll.lon)) {
        skipped.push({ line: i + 2, reason: 'Координати не розпізнано або поза межами WGS84' });
        continue;
      }
      var key = ll.lat.toFixed(7) + '|' + ll.lon.toFixed(7) + '|' + get(row, mapping.name);
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);

      // Columns that were mapped to a first-class field are not repeated in
      // `extra`; otherwise every diff would report them as attribute changes
      // on top of the real name/time/coordinate changes.
      var mapped = [mapping.lat, mapping.lon, mapping.combined, mapping.usk, mapping.mgrs,
                    mapping.name, mapping.desc, mapping.time, mapping.id, mapping.settlement];
      var extra = {};
      /* Delta is recognised from the WHOLE row, not from `extra`: the columns
         it needs (object id, name, time) are exactly the ones a mapping takes
         out of `extra`, so a popup built from the leftovers would be missing
         the fields the operator asked for. */
      var record = Object.create(null);
      for (var c = 0; c < headers.length; c++) {
        var v = get(row, c);
        if (!v) continue;
        if (record[headers[c]] == null) record[headers[c]] = v;
        if (mapped.indexOf(c) >= 0) continue;
        extra[headers[c]] = v;
      }
      var dmeta = EA.delta ? EA.delta.fromRecord(record) : null;
      points.push({
        id: get(row, mapping.id) || (dmeta ? dmeta.objectId : null),
        /* An unnamed Delta object is not nameless: its type says what it is,
           and "Точка 412" on the map says nothing at all. */
        name: get(row, mapping.name) || (dmeta && dmeta.type) || autoName(geom, i + 1),
        desc: get(row, mapping.desc) || '',
        time: get(row, mapping.time) || null,
        settlement: cleanSettlement(get(row, mapping.settlement)) || null,
        lat: ll.lat, lon: ll.lon,
        geom: geom,
        srcFormat: srcFormat,
        srcPrecision: ll.precision || null,
        extra: extra,
        delta: dmeta
      });
    }
    return { points: points, skipped: skipped, duplicates: duplicates };
  }

  /* ================================================================== *
   * KML
   * ================================================================== */

  function textOf(node) {
    return node && node.textContent != null ? String(node.textContent).trim() : '';
  }
  function firstChildTag(parent, tag) {
    if (!parent) return null;
    var kids = parent.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.nodeType === 1 && localName(k) === tag) return k;
    }
    return null;
  }
  function localName(node) {
    var n = node.localName || node.nodeName || '';
    var idx = n.indexOf(':');
    return (idx >= 0 ? n.slice(idx + 1) : n).toLowerCase();
  }
  function descendants(node, tag) {
    var out = [];
    (function walk(n) {
      var kids = n.childNodes || [];
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (k.nodeType !== 1) continue;
        if (localName(k) === tag) out.push(k);
        walk(k);
      }
    })(node);
    return out;
  }

  /** Strip HTML tags from a KML <description> CDATA block. */
  function stripHtml(s) {
    return String(s)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .trim();
  }

  /**
   * Parse KML text. Handles nested <Folder>s, <Point><coordinates>,
   * <name>, <description>, <TimeStamp>/<TimeSpan>, and all <ExtendedData> pairs.
   * opts.DOMParser lets the tests inject a parser; the browser uses the global.
   * Returns { points, skipped, docName, folders }.
   */
  /**
   * The geometry of one placemark: { kind, path, alt }.
   *
   * <MultiGeometry> is flattened to its first shape rather than reported as
   * several objects: the attributes, the name and the time belong to the
   * placemark, and splitting it would report one object as two.
   */
  function kmlShape(pm) {
    var KINDS = [['polygon', 'area'], ['linestring', 'line'],
                 ['linearring', 'area'], ['point', 'point'], ['track', 'line']];
    for (var k = 0; k < KINDS.length; k++) {
      var nodes = descendants(pm, KINDS[k][0]);
      if (!nodes.length) continue;
      /* A polygon's outer boundary is the first <coordinates> under it; an
         inner hole would come second, and a hole is not where the object is. */
      var cNode = firstChildTag(nodes[0], 'coordinates') || descendants(nodes[0], 'coordinates')[0];
      var text = textOf(cNode);
      if (!text) continue;
      var tuples = text.split(/\s+/).filter(Boolean);
      var path = [], alt = null;
      for (var t = 0; t < tuples.length; t++) {
        var parts = tuples[t].split(',');
        var lon = parseFloat(parts[0]), lat = parseFloat(parts[1]);
        if (!geo.isValidLatLon(lat, lon)) continue;
        if (alt === null && parts.length > 2) {
          var a = parseFloat(parts[2]);
          if (isFinite(a) && a !== 0) alt = a;
        }
        path.push({ lat: lat, lon: lon });
      }
      if (!path.length) continue;
      return { kind: KINDS[k][1], path: path, alt: alt };
    }
    return null;
  }

  function parseKML(text, opts) {
    var o = opts || {};
    var DP = o.DOMParser || root.DOMParser;
    if (!DP) throw new Error('DOMParser недоступний у цьому середовищі');
    /* An XML document may declare its own entities, and nested declarations
       expand exponentially - the "billion laughs" that hangs the tab. Real KML
       from any producer has none, so a declaration is reason enough to stop. */
    if (/<!ENTITY/i.test(text)) {
      throw new Error('У KML оголошено XML-сутності (<!ENTITY>). Такий файл не ' +
                      'розбирається: розкриття сутностей може підвісити браузер.');
    }
    var doc = new DP().parseFromString(normaliseText(text), 'application/xml');
    var perr = doc.getElementsByTagName && doc.getElementsByTagName('parsererror');
    if (perr && perr.length) throw new Error('KML не є коректним XML: ' + textOf(perr[0]).slice(0, 200));

    var docEl = doc.documentElement;
    if (!docEl) throw new Error('KML порожній');
    if (localName(docEl) !== 'kml' && localName(docEl) !== 'document') {
      // Some producers emit a bare <Document> or even a bare <Folder>.
      if (!descendants(docEl, 'placemark').length) {
        throw new Error('У файлі не знайдено елементів <Placemark>');
      }
    }

    var docNameNode = null;
    var dnodes = descendants(docEl, 'document');
    if (dnodes.length) docNameNode = firstChildTag(dnodes[0], 'name');
    if (!docNameNode) docNameNode = firstChildTag(docEl, 'name');

    var points = [], skipped = [], seen = new Set(), duplicates = 0;
    var folders = [];

    function folderPath(node) {
      var parts = [], n = node.parentNode;
      while (n && n.nodeType === 1) {
        if (localName(n) === 'folder') {
          var nm = firstChildTag(n, 'name');
          if (nm) parts.unshift(textOf(nm));
        }
        n = n.parentNode;
      }
      return parts.join(' / ');
    }

    var placemarks = descendants(docEl, 'placemark');
    for (var i = 0; i < placemarks.length; i++) {
      var pm = placemarks[i];
      /* A placemark is whatever geometry it carries. A line and an area were
         skipped while the app knew only points; they are the routes people
         move along and the fields that are mined, so they are read with the
         same reader and kept whole. */
      var shape = kmlShape(pm);
      if (!shape) {
        skipped.push({ line: i + 1, reason: 'Placemark без геометрії – пропущено' });
        continue;
      }
      var geom = geomFrom(shape.path, shape.kind === 'area' ? 'POLYGON' : '');
      if (geom) geom.kind = shape.kind === 'area' ? 'area' : geom.kind;
      var anchorPt = geom ? geomAnchor(geom) : shape.path[0];
      var lat = anchorPt ? anchorPt.lat : NaN, lon = anchorPt ? anchorPt.lon : NaN;
      var alt = shape.alt;
      if (!geo.isValidLatLon(lat, lon)) {
        skipped.push({ line: i + 1, reason: 'Некоректні координати геометрії' });
        continue;
      }

      var nameNode = firstChildTag(pm, 'name');
      var descNode = firstChildTag(pm, 'description');
      var time = null;
      var ts = firstChildTag(pm, 'timestamp');
      if (ts) time = textOf(firstChildTag(ts, 'when')) || null;
      if (!time) {
        var span = firstChildTag(pm, 'timespan');
        if (span) time = textOf(firstChildTag(span, 'begin')) || textOf(firstChildTag(span, 'end')) || null;
      }

      /* Keys here come from someone else's file: "__proto__" as a field name
         must land in the bag, not on the prototype chain. */
      var extra = Object.create(null);
      var ed = firstChildTag(pm, 'extendeddata');
      if (ed) {
        var datas = descendants(ed, 'data');
        for (var d = 0; d < datas.length; d++) {
          var key = datas[d].getAttribute ? datas[d].getAttribute('name') : null;
          var valNode = firstChildTag(datas[d], 'value');
          var dn = firstChildTag(datas[d], 'displayname');
          if (!key && dn) key = textOf(dn);
          if (key) extra[key] = textOf(valNode);
        }
        var simples = descendants(ed, 'simpledata');
        for (var s = 0; s < simples.length; s++) {
          var sk = simples[s].getAttribute ? simples[s].getAttribute('name') : null;
          if (sk) extra[sk] = textOf(simples[s]);
        }
      }
      if (alt != null && isFinite(alt) && alt !== 0) extra['Висота'] = String(alt);

      var fpath = folderPath(pm);
      if (fpath && folders.indexOf(fpath) < 0) folders.push(fpath);
      if (fpath) extra['Тека'] = fpath;

      var pname = textOf(nameNode) || autoName(geom, i + 1);
      var key2 = lat.toFixed(7) + '|' + lon.toFixed(7) + '|' + pname;
      if (seen.has(key2)) { duplicates++; continue; }
      seen.add(key2);

      // A stable id, when the producer supplies one.
      var sid = (pm.getAttribute && pm.getAttribute('id')) || extra.id || extra.ID ||
                extra.uuid || extra.guid || null;

      /* A Delta overlay exported as KML carries the same attribute names, so
         the popup is built from the same reader. */
      var kmeta = EA.delta ? EA.delta.fromRecord(extra) : null;

      points.push({
        id: sid || (kmeta ? kmeta.objectId : null),
        name: pname,
        desc: descNode ? stripHtml(textOf(descNode)) : '',
        time: time,
        lat: lat, lon: lon,
        geom: geom,
        srcFormat: geom ? 'GEOM' : 'WGS84',
        srcPrecision: null,
        extra: extra,
        delta: kmeta
      });
    }

    return {
      points: points,
      skipped: skipped,
      duplicates: duplicates,
      docName: textOf(docNameNode) || null,
      folders: folders
    };
  }

  /* ================================================================== *
   * Chunked driver – keeps the UI responsive on very large files.
   * ================================================================== */
  var idle = (typeof root.requestIdleCallback === 'function')
    ? function (fn) { root.requestIdleCallback(fn, { timeout: 120 }); }
    : function (fn) { setTimeout(function () { fn({ timeRemaining: function () { return 8; } }); }, 0); };

  /**
   * Map CSV rows to points in chunks, reporting progress.
   * onProgress(done, total); resolves with the same shape as rowsToPoints.
   */
  function rowsToPointsAsync(headers, rows, mapping, opts, onProgress) {
    return new Promise(function (resolve, reject) {
      var CHUNK = 2000;
      var acc = { points: [], skipped: [], duplicates: 0 };
      var seen = new Set();
      var i = 0;
      function step() {
        try {
          var end = Math.min(rows.length, i + CHUNK);
          var part = rowsToPoints(headers, rows.slice(i, end), mapping, opts);
          for (var k = 0; k < part.points.length; k++) {
            var p = part.points[k];
            var key = p.lat.toFixed(7) + '|' + p.lon.toFixed(7) + '|' + p.name;
            if (seen.has(key)) { acc.duplicates++; continue; }
            seen.add(key);
            acc.points.push(p);
          }
          for (var s = 0; s < part.skipped.length; s++) {
            var sk = part.skipped[s];
            acc.skipped.push({ line: sk.line + i, reason: sk.reason });
          }
          acc.duplicates += part.duplicates;
          i = end;
          if (onProgress) onProgress(i, rows.length);
          if (i < rows.length) idle(step);
          else resolve(acc);
        } catch (err) {
          reject(err);
        }
      }
      if (!rows.length) { resolve(acc); return; }
      step();
    });
  }


  /* ================================================================== *
   * Plain text: a list of coordinates pasted from a message
   *
   * Reports arrive as text far more often than as files - a chat message with
   * a numbered list of MGRS squares and, sometimes, a word about each. Making
   * the operator save that into a file first is busywork, so the same pipeline
   * accepts the text itself.
   *
   * Only coordinates are parsed. Anything else on the line becomes the point's
   * name, because that is what the line usually holds: "37U DQ 10000 20000 -
   * планова ціль". A line without a coordinate is reported as skipped rather
   * than guessed at.
   * ================================================================== */
  var LIST_MARKER = /^\s*(?:\d+\s*[.)\]]|[-–•*])\s*/;
  /* A dash separates only with spaces around it, or "Вузол-3.0" would split;
     a colon may sit tight against the label, as in "Склад: 49.10, 37.20". */
  /* The em dash is written as an escape on purpose: the project does not use
     it in its own text (the build refuses the character), but pasted messages
     are data and often carry one as a separator. */
  /* Табуляція й кілька пробілів поспіль - теж розділювач, і найчастіший:
     так виглядає таблиця, скопійована з документа чи з повідомлення
     («Вузол Клен<TAB>37UDQ10000 20000»). Доти тут були лише тире
     й двокрапка, тож уся таблиця йшла в розбирач координат цілим рядком
     і не впізнавалася жодним рядком. */
  var NAME_SEPARATOR = /\s+[-–\u2014]\s+|\s*:\s+|\t+|[ ]{2,}/;

  /* MGRS будь-де в рядку.
   *
   * Остання спроба, коли розділювача немає зовсім або він якийсь свій.
   * Форма MGRS досить своєрідна, щоб шукати її всередині тексту: зона,
   * літера смуги, дві літери квадрата й парна низка цифр. Межі зліва й
   * справа - щоб не вихопити шматок довшого слова чи числа.
   *
   * Загальний пошук «будь-яких двох чисел» тут робити не можна: у реченні
   * з двома числами вийшла б координата, якої ніхто не позначав. */
  var MGRS_IN_LINE =
    /(^|[^0-9A-Za-z\u0400-\u04FF])(\d{1,2}\s*[C-HJ-NP-X]\s*[A-HJ-NP-Z]\s*[A-HJ-NP-V]\s*(?:\d[ ]*){2,10})(?![0-9A-Za-z])/i;

  /* Градуси будь-де в рядку - і лише з десятковою частиною.
   *
   * Саме десяткова крапка відрізняє координату від двох чисел у реченні:
   * «вийшли о 7 ранку, пройшли 12 кілометрів» давало точку 7°, 12° - у
   * Камеруні, - бо розбирач брав перші два числа рядка. Координату пишуть
   * із дробовою частиною завжди; число в реченні - майже ніколи. */
  var DD_IN_LINE =
    /(^|[^0-9.,\-])(-?\d{1,3}\.\d{2,}\s*[,;]?\s+-?\d{1,3}\.\d{2,})(?![0-9.])/;

  /* Чи схожий рядок на фразу, а не на координату: будь-яке слово з трьох
     і більше літер. Підписи сторін світу ("48.9 N, 37.8 E") коротші, а
     MGRS і WKT розбираються раніше й сюди не доходять. */
  var WORDY = /[A-Za-z\u0400-\u04FF]{3,}/;

  /* Рядок, що є адресою, а не координатою.
   *
   * У посиланні на карту повно цифр і скісних рисок, і розбирач координат
   * радо робив із «d/u/0/viewer?...mid=…» точку 0°, 1°. Посилання має
   * свій шлях - його читають як карту; тут воно лише помилка, і сказати про
   * неї треба словами, а не поставити маркер у Гвінейській затоці. */
  var URL_LINE = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)/i;

  /**
   * The time a source names itself by.
   *
   * Every export in this workflow is called after the moment it was taken -
   * "… 01.47 19.10.26.xlsx" - and that is the only timestamp it carries: the
   * file's own mtime is the moment it was downloaded. Lives here rather than
   * in the interface because the layers of a map are dated the same way, and
   * the order they are stored in depends on reading it.
   */
  function timeFromName(name) {
    var m = /(\d{1,2})[.:](\d{2})\s+(\d{1,2})[.](\d{1,2})[.](\d{2,4})/.exec(name || '');
    if (m) {
      var yr = m[5].length === 2 ? '20' + m[5] : m[5];
      return yr + '-' + pad2(m[4]) + '-' + pad2(m[3]) + ' ' + pad2(m[1]) + ':' + m[2];
    }
    var d = /(\d{1,2})[.](\d{1,2})[.](\d{2,4})/.exec(name || '');
    if (d) {
      var y2 = d[3].length === 2 ? '20' + d[3] : d[3];
      return y2 + '-' + pad2(d[2]) + '-' + pad2(d[1]);
    }
    return null;
  }
  function pad2(v) { return String(v).length < 2 ? '0' + v : String(v); }

  /**
   * One map, several uploads.
   *
   * A map built by a unit carries a folder per export - five dated layers of
   * mined ground, say - and reading it as one set throws away the only thing
   * that tells them apart. Each top-level folder becomes a group of its own,
   * newest first when every folder names its time; a nested folder belongs to
   * the one above it, because "Шар / Підшар" is one layer, not two.
   *
   * Points outside any folder come back separately: they are not a layer, and
   * guessing which one they belong to would invent a fact.
   */
  function splitByFolder(points) {
    var byFolder = new Map(), loose = [];
    (points || []).forEach(function (pt) {
      var folder = pt.extra && pt.extra['Тека'];
      if (!folder) { loose.push(pt); return; }
      var top = String(folder).split(' / ')[0];
      if (!byFolder.has(top)) byFolder.set(top, []);
      byFolder.get(top).push(pt);
    });
    var out = [];
    byFolder.forEach(function (pts, name) {
      out.push({ name: name, points: pts, time: timeFromName(name) });
    });
    if (out.length && out.every(function (f) { return !!f.time; })) {
      out.sort(function (a, b) { return a.time < b.time ? 1 : a.time > b.time ? -1 : 0; });
    }
    return { folders: out, loose: loose };
  }

  function parseTextList(text, opts) {
    var o = opts || {};
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    var points = [], skipped = [], seen = {}, duplicates = 0;

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var line = raw.replace(LIST_MARKER, '').trim();
      if (!line) continue;
      if (URL_LINE.test(line)) {
        skipped.push({ line: i + 1, raw: raw.trim(),
                       reason: 'Це посилання, а не координати' });
        continue;
      }

      var found = splitCoordAndName(line, o);
      if (!found) {
        skipped.push({ line: i + 1, reason: whyNotCoord(line), raw: raw.trim() });
        continue;
      }
      if (!EA.geo.isValidLatLon(found.lat, found.lon)) {
        skipped.push({ line: i + 1, reason: 'Координати поза межами WGS84', raw: raw.trim() });
        continue;
      }
      var key = found.lat.toFixed(6) + '|' + found.lon.toFixed(6);
      if (seen[key]) { duplicates++; continue; }
      seen[key] = 1;
      points.push({
        id: null,
        name: found.name || ('Точка ' + (points.length + 1)),
        desc: '', time: null, settlement: null,
        lat: found.lat, lon: found.lon,
        srcFormat: found.format, srcPrecision: found.precision || null,
        extra: {}
      });
    }
    return { points: points, skipped: skipped, duplicates: duplicates };
  }

  /**
   * A line is a coordinate plus, optionally, a label. The label may sit on
   * either side of it, so both splits are tried before the line is given up:
   * "1. 37U DQ 10000 20000 - ціль" and "Склад: 49.10, 37.20" are both common.
   */
  function splitCoordAndName(line, o) {
    // The split is tried first: on a line that carries both, parsing the whole
    // string would swallow the label and leave the point unnamed.
    var parts = line.split(NAME_SEPARATOR);
    if (parts.length >= 2) {
      var head = parts[0].trim(), tail = parts.slice(1).join(' - ').trim();
      var c1 = head ? EA.geo.parseCoordString(head, o) : null;
      if (c1) return withName(c1, tail);
      var c2 = tail ? EA.geo.parseCoordString(tail, o) : null;
      if (c2) return withName(c2, head);
    }
    /* Рядок зі словами цілим у розбирач координат не йде: він узяв би
       перші два числа речення. Для такого рядка нижче є точковий пошук -
       MGRS або градуси з дробовою частиною. */
    var whole = WORDY.test(line) ? null : EA.geo.parseCoordString(line, o);
    if (whole) return withName(whole, '');

    /* Розділювача не знайшлося - шукаємо координату всередині рядка, а
       решту беремо за назву. Так читається будь-який свій роздільник:
       табуляція, кома, крапка з комою, двокрапка без пробілу. */
    var found = scanIn(line, MGRS_IN_LINE, o) || scanIn(line, DD_IN_LINE, o);
    return found || null;
  }

  /** Вихопити координату за взірцем, а решту рядка взяти за назву. */
  function scanIn(line, re, o) {
    var m = re.exec(line);
    if (!m) return null;
    var c = EA.geo.parseCoordString(m[2], o);
    if (!c) return null;
    var at = m.index + m[1].length;
    var rest = line.slice(0, at) + ' ' + line.slice(at + m[2].length);
    return withName(c, rest.replace(/[\s,;:\-\u2013]+$/, '')
                           .replace(/^[\s,;:\-\u2013]+/, '').trim());
  }

  /**
   * Чому рядок не став координатою.
   *
   * «Координати не розпізнано» над рядком, у якому MGRS явно є, нічого не
   * каже: оператор бачить свій квадрат і не розуміє, що з ним не так. Тут
   * названо єдину поширену причину, яку видно напевно, - непарна низка
   * цифр («37UDQ123451234»: девʼять цифр, а треба порівну на кожну вісь).
   * Домислювати, якої саме цифри бракує, не можна: здогад ставить позначку
   * за кілометр від справжнього місця.
   */
  function whyNotCoord(line) {
    var m = /(^|[^0-9A-Za-z])(\d{1,2}\s*[C-HJ-NP-X]\s*[A-HJ-NP-Z]\s*[A-HJ-NP-V]\s*)((?:\d[ ]*){1,11})/i.exec(line);
    if (m) {
      var n = m[3].replace(/\s/g, '').length;
      if (n % 2) {
        return 'MGRS із непарною кількістю цифр (' + n + '): ' +
               'на кожну вісь має бути порівну, від 1 до 5';
      }
    }
    return 'Координати не розпізнано';
  }

  function withName(coord, name) {
    return {
      lat: coord.lat, lon: coord.lon, format: coord.format,
      precision: coord.precision, name: String(name || '').trim()
    };
  }

  EA.parsers = {
    geomFrom: geomFrom, geomAnchor: geomAnchor, autoName: autoName,
    timeFromName: timeFromName, splitByFolder: splitByFolder,
    normaliseText: normaliseText,
    detectDelimiter: detectDelimiter,
    tokenise: tokenise,
    parseCSV: parseCSV,
    guessMapping: guessMapping,
    rowsToPoints: rowsToPoints,
    rowsToPointsAsync: rowsToPointsAsync,
    parseKML: parseKML,
    parseTextList: parseTextList,
    stripHtml: stripHtml,
    cleanSettlement: cleanSettlement,
    GUESSES: GUESSES
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
