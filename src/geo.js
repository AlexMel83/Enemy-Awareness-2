/* =============================================================================
 * EA.geo – geodesy, coordinate systems and spatial indexing.
 * Pure math, no DOM, no dependencies. Shared by the app and the unit tests.
 * Internal representation everywhere in the app is WGS84 decimal degrees.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});

  /* ---------------------------------------------------------------------- *
   * Datum transformation parameters.
   *
   * USK2000_TO_WGS84 – seven-parameter Helmert transformation taking geocentric
   * cartesian coordinates referenced to the Ukraine 2000 datum (Krassovsky 1940
   * ellipsoid) to WGS 84.
   *
   * SOURCE: Постанова КМУ № 1259 від 22.09.2004 «Про деякі питання застосування
   * геодезичної системи координат» (УСК-2000), три параметри зсуву центру,
   * нульові кути повороту та нульовий масштаб.
   *
   * WHY THIS SET: it was checked against an independent reference set holding
   * both systems for the same points, and matched to within a metre. The
   * alternative EPSG:5044 set {25, -141, -78.5, 0, 0.35, 0.736, 0} showed a
   * systematic easting bias of about +6 m on the same points and is not used.
   * The regression anchors in the test suite are synthetic round coordinates,
   * so changing these parameters fails the tests immediately.
   *
   * VERIFY BEFORE OPERATIONAL USE against the current normative document. The
   * values live in this one named constant precisely so they can be replaced
   * without touching the projection maths.
   * Units: dx/dy/dz metres, rx/ry/rz arc-seconds, ds parts-per-million.
   * Convention: 'position-vector' (rotations applied to the position vector;
   * negate the rotations to switch to the 'coordinate-frame' convention).
   * ---------------------------------------------------------------------- */
  var USK2000_TO_WGS84 = {
    dx: 24.0, dy: -121.0, dz: -76.0,
    rx: 0.0, ry: 0.0, rz: 0.0,
    ds: 0.0,
    convention: 'position-vector',
    source: 'ПКМУ № 1259 (2004)'
  };

  var ELLIPSOIDS = {
    WGS84:      { a: 6378137.0,  f: 1 / 298.257223563 },
    KRASSOVSKY: { a: 6378245.0,  f: 1 / 298.3 }
  };

  var D2R = Math.PI / 180, R2D = 180 / Math.PI;
  var EARTH_R = 6371008.8; // IUGG mean radius, metres

  function rad(d) { return d * D2R; }
  function deg(r) { return r * R2D; }
  function normLon(l) { return ((l + 540) % 360) - 180; }

  /* ---------------------------------------------------------------- *
   * Distance and azimuth
   * ---------------------------------------------------------------- */

  /** Great-circle distance in metres (haversine formula). */
  function haversine(lat1, lon1, lat2, lon2) {
    var p1 = rad(lat1), p2 = rad(lat2);
    var dp = rad(lat2 - lat1), dl = rad(lon2 - lon1);
    var sdp = Math.sin(dp / 2), sdl = Math.sin(dl / 2);
    var a = sdp * sdp + Math.cos(p1) * Math.cos(p2) * sdl * sdl;
    if (a > 1) a = 1;
    return 2 * EARTH_R * Math.asin(Math.sqrt(a));
  }

  /** Initial true bearing from point 1 to point 2, degrees in [0,360). */
  function bearing(lat1, lon1, lat2, lon2) {
    var p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }

  /* Azimuth is reported in degrees only. Sixteen-point compass abbreviations
     ("ПдПдЗх") were dropped from the whole project: they are ambiguous to read
     at a glance and add nothing to a number that is already exact. */

  /* ---------------------------------------------------------------- *
   * Validation
   * ---------------------------------------------------------------- */
  function isValidLatLon(lat, lon) {
    return typeof lat === 'number' && typeof lon === 'number' &&
      isFinite(lat) && isFinite(lon) &&
      lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 &&
      !(lat === 0 && lon === 0); // null island is always a parsing artefact here
  }

  /* ---------------------------------------------------------------- *
   * Spatial hash – uniform grid bucketing for radius queries.
   * Cell size equals the search radius, so a query touches at most 9 cells.
   * ---------------------------------------------------------------- */
  function SpatialHash(cellMeters) {
    this.cell = Math.max(1, cellMeters);
    this.buckets = new Map();
    this.items = [];
    // Latitude degrees are near-constant in length; longitude degrees shrink
    // with latitude, so the longitude cell is fixed from the first insert. The
    // grid only has to be conservative, not exact.
    this.latDeg = this.cell / 110574;
    this.refLat = null;
    this.lonDeg = null;
  }
  SpatialHash.prototype._lonDegAt = function (lat) {
    if (this.refLat === null) {
      this.refLat = lat;
      var m = 111320 * Math.cos(rad(lat));
      this.lonDeg = this.cell / Math.max(1, Math.abs(m));
    }
    return this.lonDeg;
  };
  SpatialHash.prototype._key = function (ix, iy) { return ix + ':' + iy; };
  SpatialHash.prototype._idx = function (lat, lon) {
    var ld = this._lonDegAt(lat);
    return [Math.floor(lon / ld), Math.floor(lat / this.latDeg)];
  };
  /** Insert an object exposing numeric .lat / .lon. */
  SpatialHash.prototype.insert = function (obj) {
    var i = this._idx(obj.lat, obj.lon), k = this._key(i[0], i[1]);
    var b = this.buckets.get(k);
    if (!b) { b = []; this.buckets.set(k, b); }
    b.push(obj);
    this.items.push(obj);
    return this;
  };
  SpatialHash.prototype.insertAll = function (arr) {
    for (var i = 0; i < arr.length; i++) this.insert(arr[i]);
    return this;
  };
  /** Candidate objects from the 3x3 cell neighbourhood around (lat,lon). */
  SpatialHash.prototype.candidates = function (lat, lon) {
    var i = this._idx(lat, lon), out = [];
    for (var dx = -1; dx <= 1; dx++) {
      for (var dy = -1; dy <= 1; dy++) {
        var b = this.buckets.get(this._key(i[0] + dx, i[1] + dy));
        if (b) for (var j = 0; j < b.length; j++) out.push(b[j]);
      }
    }
    return out;
  };
  /** Exact radius query: [{item, dist}] ascending by distance. */
  SpatialHash.prototype.query = function (lat, lon, radiusM) {
    var cand = this.candidates(lat, lon), out = [];
    for (var i = 0; i < cand.length; i++) {
      var d = haversine(lat, lon, cand[i].lat, cand[i].lon);
      if (d <= radiusM) out.push({ item: cand[i], dist: d });
    }
    out.sort(function (a, b) { return a.dist - b.dist; });
    return out;
  };

  /* ---------------------------------------------------------------- *
   * Geodetic <-> geocentric cartesian, and the Helmert transformation
   * ---------------------------------------------------------------- */
  function geodeticToEcef(lat, lon, h, ell) {
    var a = ell.a, f = ell.f, e2 = f * (2 - f);
    var p = rad(lat), l = rad(lon);
    var sp = Math.sin(p), cp = Math.cos(p);
    var N = a / Math.sqrt(1 - e2 * sp * sp);
    return {
      x: (N + h) * cp * Math.cos(l),
      y: (N + h) * cp * Math.sin(l),
      z: (N * (1 - e2) + h) * sp
    };
  }
  function ecefToGeodetic(x, y, z, ell) {
    var a = ell.a, f = ell.f, e2 = f * (2 - f), b = a * (1 - f);
    var lon = Math.atan2(y, x);
    var p = Math.sqrt(x * x + y * y);
    if (p < 1e-9) return { lat: z > 0 ? 90 : -90, lon: deg(lon), h: Math.abs(z) - b };
    var lat = Math.atan2(z, p * (1 - e2)), N = a, h = 0;
    for (var i = 0; i < 12; i++) { // converges far below 1 mm in a few passes
      var sp = Math.sin(lat);
      N = a / Math.sqrt(1 - e2 * sp * sp);
      h = p / Math.cos(lat) - N;
      var next = Math.atan2(z, p * (1 - e2 * N / (N + h)));
      if (Math.abs(next - lat) < 1e-14) { lat = next; break; }
      lat = next;
    }
    return { lat: deg(lat), lon: deg(lon), h: h };
  }
  /** Apply a 7-parameter Helmert transformation to ECEF coordinates. */
  function helmert(p, prm, inverse) {
    var s = prm.ds * 1e-6;
    var ARCSEC = Math.PI / 648000;
    var rx = prm.rx * ARCSEC, ry = prm.ry * ARCSEC, rz = prm.rz * ARCSEC;
    if (prm.convention === 'coordinate-frame') { rx = -rx; ry = -ry; rz = -rz; }
    if (!inverse) {
      return {
        x: prm.dx + (1 + s) * (p.x - rz * p.y + ry * p.z),
        y: prm.dy + (1 + s) * (rz * p.x + p.y - rx * p.z),
        z: prm.dz + (1 + s) * (-ry * p.x + rx * p.y + p.z)
      };
    }
    // Inverse: undo translation and scale, then the (small-angle) rotation.
    var qx = (p.x - prm.dx) / (1 + s), qy = (p.y - prm.dy) / (1 + s), qz = (p.z - prm.dz) / (1 + s);
    return {
      x: qx + rz * qy - ry * qz,
      y: -rz * qx + qy + rx * qz,
      z: ry * qx - rx * qy + qz
    };
  }
  /** Krassovsky / USK-2000 geodetic -> WGS84 geodetic. */
  function krassovskyToWgs84(lat, lon, h) {
    var e = geodeticToEcef(lat, lon, h || 0, ELLIPSOIDS.KRASSOVSKY);
    var w = helmert(e, USK2000_TO_WGS84, false);
    return ecefToGeodetic(w.x, w.y, w.z, ELLIPSOIDS.WGS84);
  }
  /** WGS84 geodetic -> Krassovsky / USK-2000 geodetic. */
  function wgs84ToKrassovsky(lat, lon, h) {
    var e = geodeticToEcef(lat, lon, h || 0, ELLIPSOIDS.WGS84);
    var k = helmert(e, USK2000_TO_WGS84, true);
    return ecefToGeodetic(k.x, k.y, k.z, ELLIPSOIDS.KRASSOVSKY);
  }

  /* ---------------------------------------------------------------- *
   * Transverse Mercator (Gauss-Krüger). Generic over ellipsoid, scale
   * factor, central meridian and false origin. The series is accurate to
   * well under a millimetre within 3 degrees of the central meridian.
   * ---------------------------------------------------------------- */
  function meridianArc(phi, a, e2) {
    return a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * Math.pow(e2, 3) / 256) * phi -
      (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * Math.pow(e2, 3) / 1024) * Math.sin(2 * phi) +
      (15 * e2 * e2 / 256 + 45 * Math.pow(e2, 3) / 1024) * Math.sin(4 * phi) -
      (35 * Math.pow(e2, 3) / 3072) * Math.sin(6 * phi));
  }
  function tmForward(lat, lon, p) {
    var a = p.ell.a, f = p.ell.f, k0 = p.k0;
    var e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    var phi = rad(lat);
    var dl = rad(normLon(lon - p.lon0));
    var sp = Math.sin(phi), cp = Math.cos(phi), tp = Math.tan(phi);
    var N = a / Math.sqrt(1 - e2 * sp * sp);
    var T = tp * tp, C = ep2 * cp * cp, A = cp * dl;
    var M = meridianArc(phi, a, e2);
    var A2 = A * A, A3 = A2 * A, A4 = A3 * A, A5 = A4 * A, A6 = A5 * A;
    return {
      e: k0 * N * (A + (1 - T + C) * A3 / 6 +
          (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A5 / 120) + p.fe,
      n: k0 * (M + N * tp * (A2 / 2 + (5 - T + 9 * C + 4 * C * C) * A4 / 24 +
          (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A6 / 720)) + p.fn
    };
  }
  function tmInverse(easting, northing, p) {
    var a = p.ell.a, f = p.ell.f, k0 = p.k0;
    var e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    var e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    var M = (northing - p.fn) / k0;
    var mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * Math.pow(e2, 3) / 256));
    var phi1 = mu +
      (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu) +
      (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu) +
      (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu) +
      (1097 * Math.pow(e1, 4) / 512) * Math.sin(8 * mu);
    var s1 = Math.sin(phi1), c1 = Math.cos(phi1), t1 = Math.tan(phi1);
    var C1 = ep2 * c1 * c1, T1 = t1 * t1;
    var N1 = a / Math.sqrt(1 - e2 * s1 * s1);
    var R1 = a * (1 - e2) / Math.pow(1 - e2 * s1 * s1, 1.5);
    var D = (easting - p.fe) / (N1 * k0);
    var D2 = D * D, D3 = D2 * D, D4 = D3 * D, D5 = D4 * D, D6 = D5 * D;
    var lat = phi1 - (N1 * t1 / R1) * (D2 / 2 -
      (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D4 / 24 +
      (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D6 / 720);
    var lon = (D - (1 + 2 * T1 + C1) * D3 / 6 +
      (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D5 / 120) / c1;
    return { lat: deg(lat), lon: normLon(p.lon0 + deg(lon)) };
  }

  /* ---------------------------------------------------------------- *
   * UTM
   * ---------------------------------------------------------------- */
  var UTM_BANDS = 'CDEFGHJKLMNPQRSTUVWX';
  function utmBand(lat) {
    if (lat < -80 || lat > 84) return null;
    if (lat >= 72) return 'X';
    return UTM_BANDS.charAt(Math.floor((lat + 80) / 8));
  }
  function utmZone(lat, lon) {
    var z = Math.floor((normLon(lon) + 180) / 6) + 1;
    // Norway / Svalbard exceptions. Irrelevant for Ukraine but cheap to keep.
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) z = 32;
    if (lat >= 72 && lat < 84) {
      if (lon >= 0 && lon < 9) z = 31;
      else if (lon >= 9 && lon < 21) z = 33;
      else if (lon >= 21 && lon < 33) z = 35;
      else if (lon >= 33 && lon < 42) z = 37;
    }
    return z;
  }
  function utmParams(zone, southern) {
    return { ell: ELLIPSOIDS.WGS84, k0: 0.9996, lon0: (zone - 1) * 6 - 180 + 3,
             fe: 500000, fn: southern ? 10000000 : 0 };
  }
  function wgs84ToUtm(lat, lon) {
    var z = utmZone(lat, lon);
    var r = tmForward(lat, lon, utmParams(z, lat < 0));
    return { zone: z, band: utmBand(lat), easting: r.e, northing: r.n, southern: lat < 0 };
  }
  function utmToWgs84(zone, easting, northing, southern) {
    return tmInverse(easting, northing, utmParams(zone, !!southern));
  }

  /* ---------------------------------------------------------------- *
   * MGRS / USNG
   * ---------------------------------------------------------------- */
  var MGRS_COL_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
  var MGRS_ROW_ALPHA = 'ABCDEFGHJKLMNPQRSTUV'; // 20 letters, 'I' and 'O' omitted

  function mgrsSquare(zone, easting, northing) {
    var colSet = MGRS_COL_SETS[(zone - 1) % 3];
    var colIdx = Math.floor(easting / 100000) - 1; // eastings run 100000..900000
    if (colIdx < 0 || colIdx > 7) return null;
    var rowIdx = Math.floor(northing / 100000) % 20;
    if ((zone % 2) === 0) rowIdx = (rowIdx + 5) % 20; // even zones start at 'F'
    return colSet.charAt(colIdx) + MGRS_ROW_ALPHA.charAt(rowIdx);
  }
  /**
   * WGS84 -> MGRS. `precision` is digits per axis, 1..5 (1 = 10 km, 5 = 1 m).
   * Returns null outside the UTM latitude range.
   */
  function wgs84ToMgrs(lat, lon, precision) {
    var p = Math.min(5, Math.max(1, precision == null ? 5 : precision | 0));
    var u = wgs84ToUtm(lat, lon);
    if (!u.band) return null;
    var sq = mgrsSquare(u.zone, u.easting, u.northing);
    if (!sq) return null;
    var div = Math.pow(10, 5 - p);
    /* MGRS digits are truncated, not rounded. A bare floor() turns a
       parse->format round trip of "…12345" into "…12344": the inverse
       projection lands a fraction of a millimetre below the cell boundary and
       the truncation drops a whole unit. The tolerance is therefore tied to the
       projection's own accuracy (~1 mm) expressed in units of the current
       digit, which is far below the format's resolution and cannot move a
       genuine coordinate into the next cell. */
    var EPS = 1e-3 / div;
    var e = Math.floor((u.easting % 100000) / div + EPS);
    var n = Math.floor((((u.northing % 100000) + 100000) % 100000) / div + EPS);
    var pad = function (v) { var s = String(v); while (s.length < p) s = '0' + s; return s; };
    return String(u.zone) + u.band + ' ' + sq + ' ' + pad(e) + ' ' + pad(n);
  }
  var MGRS_RE = /^\s*(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z])\s*([A-HJ-NP-V])\s*((?:\d[\s]*){0,10})$/i;
  /** Parse an MGRS/USNG string, with or without spaces. Null if not MGRS. */
  function parseMgrs(str) {
    if (typeof str !== 'string') return null;
    var m = MGRS_RE.exec(str.replace(/[, ]/g, ' ').trim());
    if (!m) return null;
    var zone = parseInt(m[1], 10);
    if (zone < 1 || zone > 60) return null;
    var band = m[2].toUpperCase(), col = m[3].toUpperCase(), row = m[4].toUpperCase();
    var digits = m[5].replace(/\s/g, '');
    if (digits.length % 2 !== 0) return null;
    var p = digits.length / 2;
    var colIdx = MGRS_COL_SETS[(zone - 1) % 3].indexOf(col);
    if (colIdx < 0) return null;
    var rowIdx = MGRS_ROW_ALPHA.indexOf(row);
    if (rowIdx < 0) return null;
    if ((zone % 2) === 0) rowIdx = (rowIdx + 15) % 20; // undo the even-zone offset
    var mul = p ? Math.pow(10, 5 - p) : 100000;
    var easting = (colIdx + 1) * 100000 + (p ? parseInt(digits.slice(0, p), 10) * mul : 0);
    var northing = rowIdx * 100000 + (p ? parseInt(digits.slice(p), 10) * mul : 0);
    // 100 km row letters repeat every 2 000 km: pick the cycle whose latitude
    // lands inside the declared band.
    var bandIdx = UTM_BANDS.indexOf(band);
    if (bandIdx < 0) return null;
    var bandMin = -80 + 8 * bandIdx;
    var bandMax = bandIdx === UTM_BANDS.length - 1 ? 84 : bandMin + 8;
    var southern = bandMin < 0;
    var anchor = tmForward(bandMin, (zone - 1) * 6 - 180 + 3, utmParams(zone, southern)).n;
    var base = Math.floor(anchor / 2000000) * 2000000;
    for (var k = -1; k <= 2; k++) {
      var n = northing + base + k * 2000000;
      if (n < -1000000 || n > 10100000) continue;
      var ll = utmToWgs84(zone, easting, n, southern);
      if (ll.lat >= bandMin - 0.2 && ll.lat <= bandMax + 0.2) {
        return { lat: ll.lat, lon: ll.lon, precision: p, zone: zone, band: band };
      }
    }
    return null;
  }
  function mgrsToWgs84(str) { return parseMgrs(str); }

  /* ---------------------------------------------------------------- *
   * USK-2000 (Gauss-Krüger on Krassovsky 1940)
   * 6-degree zones: CM = 6*z - 3 (Ukraine uses zones 4..7).
   * 3-degree zones: CM = 3*z.
   * Eastings have a 500 000 m false easting and are normally written with the
   * zone number prefixed, e.g. 7 427 268 = zone 7, easting 427 268.
   * ---------------------------------------------------------------- */
  function uskZoneFor(lon, width) {
    return width === 3 ? Math.round(normLon(lon) / 3) : Math.floor(normLon(lon) / 6) + 1;
  }
  function uskCentralMeridian(zone, width) {
    return width === 3 ? 3 * zone : 6 * zone - 3;
  }
  function uskParams(zone, width) {
    return { ell: ELLIPSOIDS.KRASSOVSKY, k0: 1.0,
             lon0: uskCentralMeridian(zone, width), fe: 500000, fn: 0 };
  }
  /**
   * WGS84 -> USK-2000. Returns {x, y, zone, width, yPrefixed}:
   *   x         northing, metres
   *   y         easting within the zone, metres
   *   yPrefixed easting with the zone number prefixed (the written form)
   */
  function wgs84ToUsk2000(lat, lon, width, forceZone) {
    var w = width === 3 ? 3 : 6;
    var k = wgs84ToKrassovsky(lat, lon, 0);
    var zone = forceZone != null ? forceZone : uskZoneFor(k.lon, w);
    var r = tmForward(k.lat, k.lon, uskParams(zone, w));
    return { x: r.n, y: r.e, zone: zone, width: w, yPrefixed: zone * 1000000 + r.e };
  }
  /**
   * USK-2000 -> WGS84. `y` may already carry the zone prefix, in which case
   * `zone` is ignored.
   */
  function usk2000ToWgs84(x, y, zone, width) {
    var w = width === 3 ? 3 : 6;
    var e = y, z = zone;
    if (y >= 1000000) { z = Math.floor(y / 1000000); e = y % 1000000; }
    if (z == null) throw new Error('УСК-2000: не визначено номер зони');
    var g = tmInverse(e, x, uskParams(z, w));
    var out = krassovskyToWgs84(g.lat, g.lon, 0);
    return { lat: out.lat, lon: out.lon, zone: z, width: w };
  }

  /* ---------------------------------------------------------------- *
   * Formatting
   * ---------------------------------------------------------------- */
  function pad(s, n) { s = String(s); while (s.length < n) s = '0' + s; return s; }

  function formatDD(lat, lon, dp) {
    var d = dp == null ? 6 : dp;
    return lat.toFixed(d) + ', ' + lon.toFixed(d);
  }
  function dmsParts(v) {
    var a = Math.abs(v);
    var d = Math.floor(a);
    var mf = (a - d) * 60;
    var m = Math.floor(mf);
    var s = (mf - m) * 60;
    if (s >= 59.9995) { s = 0; m += 1; }
    if (m >= 60) { m = 0; d += 1; }
    return { d: d, m: m, s: s };
  }
  function formatDMS(lat, lon) {
    function one(v, pos, neg) {
      var p = dmsParts(v);
      return p.d + '°' + pad(p.m, 2) + "'" + pad(p.s.toFixed(2), 5) + '"' + (v < 0 ? neg : pos);
    }
    return one(lat, 'N', 'S') + ' ' + one(lon, 'E', 'W');
  }
  function formatUsk(lat, lon, width) {
    try {
      var u = wgs84ToUsk2000(lat, lon, width || 6);
      return Math.round(u.x) + ', ' + Math.round(u.yPrefixed);
    } catch (err) {
      return 'не визначено';
    }
  }
  function formatMgrs(lat, lon, precision) {
    return wgs84ToMgrs(lat, lon, precision == null ? 5 : precision) || 'поза зоною MGRS';
  }
  /** All output systems at once, as used by toasts, tables and reports. */
  function formatAll(lat, lon, opts) {
    var o = opts || {};
    return {
      dd: formatDD(lat, lon),
      dms: formatDMS(lat, lon),
      mgrs: formatMgrs(lat, lon, o.mgrsPrecision),
      usk: formatUsk(lat, lon, o.uskZoneWidth)
    };
  }

  /* ---------------------------------------------------------------- *
   * Free-text coordinate parsing with format auto-detection.
   * ---------------------------------------------------------------- */
  function num(s) { return parseFloat(String(s).replace(',', '.')); }

  /** Parse a DM/DMS pair such as 49°07'24.4"N 37°39'15.6"E or N49 07.407 E037 39.259. */
  function parseDmsPair(str) {
    var s = String(str).trim().replace(/ /g, ' ');
    // A hemisphere letter binds as a SUFFIX only when it is directly adjacent
    // to the number (49°07'24.4"N); a letter separated by whitespace is the
    // PREFIX of the next half (S49 07.407 W037 39.259).
    var tokens = s.match(/[NSEWnsew]?\s*-?\d+(?:[.,]\d+)?(?:\s*[°d]?\s*\d+(?:[.,]\d+)?(?:\s*['′]?\s*\d+(?:[.,]\d+)?\s*["″]?)?)?[NSEWnsew]?/g);
    if (!tokens) return null;
    var vals = [];
    for (var i = 0; i < tokens.length && vals.length < 2; i++) {
      var t = tokens[i].trim();
      if (!t) continue;
      var hemiMatch = t.match(/[NSEWnsew]/);
      var hemi = hemiMatch ? hemiMatch[0].toUpperCase() : '';
      var nums = t.match(/\d+(?:[.,]\d+)?/g);
      if (!nums) continue;
      var v = num(nums[0]);
      if (nums[1] != null) v += num(nums[1]) / 60;
      if (nums[2] != null) v += num(nums[2]) / 3600;
      if (/^-/.test(t)) v = -v;
      if (hemi === 'S' || hemi === 'W') v = -v;
      vals.push({ v: v, hemi: hemi });
    }
    if (vals.length < 2) return null;
    var a = vals[0], b = vals[1], lat, lon;
    if (a.hemi === 'E' || a.hemi === 'W' || b.hemi === 'N' || b.hemi === 'S') { lon = a.v; lat = b.v; }
    else { lat = a.v; lon = b.v; }
    if (!isValidLatLon(lat, lon)) return null;
    return { lat: lat, lon: lon };
  }

  /**
   * Detect and parse any supported coordinate string.
   * opts: { uskZoneWidth, defaultUskZone }
   * Returns { lat, lon, format, precision?, zone? } or null.
   */
  function parseCoordString(str, opts) {
    var o = opts || {};
    if (str == null) return null;
    var s = String(str).trim();
    if (!s) return null;

    // WKT geometry – emitted by several C2 exports. Coordinates are lon lat.
    // For a LINESTRING/POLYGON the first vertex is taken; the app is point-based.
    if (/^(POINT|LINESTRING|MULTIPOINT|POLYGON|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(?:ZM?|M)?\s*\(/i.test(s)) {
      var body = s.slice(s.indexOf('('));
      var pair = /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/.exec(body);
      if (!pair) return null;
      var wlat = num(pair[2]), wlon = num(pair[1]);
      return isValidLatLon(wlat, wlon) ? { lat: wlat, lon: wlon, format: 'WGS84' } : null;
    }

    // MGRS has the most distinctive shape, so it is tested first.
    var mg = parseMgrs(s);
    if (mg) return { lat: mg.lat, lon: mg.lon, format: 'MGRS', precision: mg.precision };

    var hasDmsMarks = /[°'"′″]|[NSEWnsew]\s*\d|\d\s*[NSEWnsew]/.test(s);
    var plain = s.match(/-?\d+(?:[.,]\d+)?/g);
    if (plain && plain.length >= 2 && !hasDmsMarks) {
      var p1 = num(plain[0]), p2 = num(plain[1]);
      // Large magnitudes mean projected metres -> USK-2000 (x = northing, y = easting).
      if (Math.abs(p1) > 100000 && Math.abs(p2) > 100000) {
        try {
          var zone = Math.abs(p2) >= 1000000 ? null : (o.defaultUskZone == null ? null : o.defaultUskZone);
          var r = usk2000ToWgs84(p1, p2, zone, o.uskZoneWidth);
          if (isValidLatLon(r.lat, r.lon)) {
            return { lat: r.lat, lon: r.lon, format: 'USK2000', zone: r.zone };
          }
        } catch (err) { /* fall through: reported as unparseable */ }
        return null;
      }
      if (isValidLatLon(p1, p2)) return { lat: p1, lon: p2, format: 'WGS84' };
      // Swapping is only a guess, so it is suppressed when the caller mapped
      // explicit latitude and longitude columns (o.noSwap).
      if (!o.noSwap && isValidLatLon(p2, p1)) return { lat: p2, lon: p1, format: 'WGS84' };
      return null;
    }

    var dms = parseDmsPair(s);
    return dms ? { lat: dms.lat, lon: dms.lon, format: 'WGS84-DMS' } : null;
  }

  /* ---------------------------------------------------------------- *
   * Geometry: lines and areas.
   *
   * A route, a trench line or a mined field is not a point, and the distance
   * that matters is the distance to the nearest METRE of it, not to a vertex
   * someone happened to click first. Everything here works on a path -
   * [{lat, lon}, ...] - and on the local plane: over the few kilometres a
   * matching radius ever spans, a metre of latitude and a metre of longitude
   * are constants, and the error of treating them so is far below the
   * precision of the source.
   * ---------------------------------------------------------------- */

  /** Metres per degree of latitude and of longitude at a given latitude. */
  function metresPerDeg(lat) {
    return [110574, Math.max(1, 111320 * Math.cos(rad(lat)))];
  }

  /**
   * Every coordinate in a string, in order.
   *
   * Three shapes arrive in practice: WKT with several vertices, a list of
   * MGRS squares separated by semicolons, and a list of projected pairs
   * separated the same way. One vertex is a point and comes back as a path of
   * one - the caller decides what that means.
   */
  function parsePath(str, opts) {
    var o = opts || {};
    if (str == null) return [];
    var s = String(str).trim();
    if (!s) return [];
    var out = [], i;

    if (/^(POINT|LINESTRING|MULTIPOINT|POLYGON|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(?:ZM?|M)?\s*\(/i.test(s)) {
      var body = s.slice(s.indexOf('('));
      var re = /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g, m;
      while ((m = re.exec(body))) {
        var wlat = num(m[2]), wlon = num(m[1]);
        if (isValidLatLon(wlat, wlon)) out.push({ lat: wlat, lon: wlon });
      }
      return out;
    }

    /* A semicolon separates vertices in every export seen so far, and a
       vertex itself never holds one. A piece that is not a coordinate is left
       out rather than guessed at. */
    var parts = s.split(';');
    if (parts.length < 2) {
      var one = parseCoordString(s, o);
      return one ? [{ lat: one.lat, lon: one.lon }] : [];
    }
    for (i = 0; i < parts.length; i++) {
      var piece = parts[i].trim();
      if (!piece) continue;
      var pt = parseCoordString(piece, o);
      if (pt) out.push({ lat: pt.lat, lon: pt.lon });
    }
    return out;
  }

  /** Length of a path in metres. */
  function pathLength(path) {
    var total = 0;
    for (var i = 1; i < path.length; i++) {
      total += haversine(path[i - 1].lat, path[i - 1].lon, path[i].lat, path[i].lon);
    }
    return total;
  }

  /**
   * The point halfway ALONG a path, not the middle of its bounding box: on a
   * route that doubles back the latter lands far from the route itself, and
   * the marker would stand where nothing is.
   */
  function pathMidpoint(path) {
    if (!path.length) return null;
    if (path.length === 1) return { lat: path[0].lat, lon: path[0].lon };
    var half = pathLength(path) / 2, run = 0;
    for (var i = 1; i < path.length; i++) {
      var seg = haversine(path[i - 1].lat, path[i - 1].lon, path[i].lat, path[i].lon);
      if (run + seg >= half && seg > 0) {
        var t = (half - run) / seg;
        return {
          lat: path[i - 1].lat + (path[i].lat - path[i - 1].lat) * t,
          lon: path[i - 1].lon + (path[i].lon - path[i - 1].lon) * t
        };
      }
      run += seg;
    }
    var last = path[path.length - 1];
    return { lat: last.lat, lon: last.lon };
  }

  /** Centroid of a closed ring, falling back to the average of its vertices. */
  function ringCentroid(path) {
    if (!path.length) return null;
    var mp = metresPerDeg(path[0].lat);
    var a = 0, cx = 0, cy = 0, n = path.length;
    for (var i = 0; i < n; i++) {
      var p0 = path[i], p1 = path[(i + 1) % n];
      var x0 = p0.lon * mp[1], y0 = p0.lat * mp[0];
      var x1 = p1.lon * mp[1], y1 = p1.lat * mp[0];
      var cross = x0 * y1 - x1 * y0;
      a += cross; cx += (x0 + x1) * cross; cy += (y0 + y1) * cross;
    }
    if (Math.abs(a) < 1e-9) {
      var sx = 0, sy = 0;
      for (var j = 0; j < n; j++) { sx += path[j].lon; sy += path[j].lat; }
      return { lat: sy / n, lon: sx / n };
    }
    a *= 0.5;
    return { lat: (cy / (6 * a)) / mp[0], lon: (cx / (6 * a)) / mp[1] };
  }

  /** Is the point inside the ring? Ray casting on the local plane. */
  function pointInRing(lat, lon, path) {
    var inside = false, n = path.length;
    if (n < 3) return false;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var yi = path[i].lat, xi = path[i].lon;
      var yj = path[j].lat, xj = path[j].lon;
      if ((yi > lat) !== (yj > lat) &&
          lon < (xj - xi) * (lat - yi) / (yj - yi || 1e-12) + xi) inside = !inside;
    }
    return inside;
  }

  /**
   * Nearest point of a path to (lat, lon).
   *
   * Returns { dist, lat, lon }: the metres to it and where it is, so the map
   * draws the line of the match to the place that is actually close and the
   * report names a bearing to it.
   */
  function nearestOnPath(lat, lon, path) {
    if (!path || !path.length) return null;
    if (path.length === 1) {
      return { dist: haversine(lat, lon, path[0].lat, path[0].lon),
               lat: path[0].lat, lon: path[0].lon };
    }
    var mp = metresPerDeg(lat), mLat = mp[0], mLon = mp[1];
    var px = lon * mLon, py = lat * mLat;
    var best = null;
    for (var i = 1; i < path.length; i++) {
      var ax = path[i - 1].lon * mLon, ay = path[i - 1].lat * mLat;
      var bx = path[i].lon * mLon, by = path[i].lat * mLat;
      var dx = bx - ax, dy = by - ay;
      var len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      var qx = ax + dx * t, qy = ay + dy * t;
      var ddx = px - qx, ddy = py - qy;
      var d2 = ddx * ddx + ddy * ddy;
      if (!best || d2 < best.d2) best = { d2: d2, lat: qy / mLat, lon: qx / mLon };
    }
    return { dist: Math.sqrt(best.d2), lat: best.lat, lon: best.lon };
  }

  /**
   * Nearest points of two segments, on the local plane.
   *
   * Everything is in metres here, so the usual 2D case applies: two segments
   * either cross - and then the distance is zero - or the nearest pair
   * involves an endpoint. Returns the squared distance and both points, so
   * the caller can draw the line that was measured.
   */
  function segSeg(ax, ay, bx, by, cx, cy, dx, dy) {
    var ux = bx - ax, uy = by - ay;
    var vx = dx - cx, vy = dy - cy;
    var wx = ax - cx, wy = ay - cy;
    var a = ux * ux + uy * uy, b = ux * vx + uy * vy, c = vx * vx + vy * vy;
    var d = ux * wx + uy * wy, e = vx * wx + vy * wy;
    var den = a * c - b * b;
    var sN, sD = den, tN, tD = den;
    if (den < 1e-12) { sN = 0; sD = 1; tN = e; tD = c; }
    else {
      sN = b * e - c * d;
      tN = a * e - b * d;
      if (sN < 0) { sN = 0; tN = e; tD = c; }
      else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
    }
    if (tN < 0) {
      tN = 0;
      if (-d < 0) sN = 0; else if (-d > a) sN = sD; else { sN = -d; sD = a; }
    } else if (tN > tD) {
      tN = tD;
      if (-d + b < 0) sN = 0; else if (-d + b > a) sN = sD; else { sN = -d + b; sD = a; }
    }
    var sc = Math.abs(sD) < 1e-12 ? 0 : sN / sD;
    var tc = Math.abs(tD) < 1e-12 ? 0 : tN / tD;
    var px = ax + ux * sc, py = ay + uy * sc;
    var qx = cx + vx * tc, qy = cy + vy * tc;
    var ddx = px - qx, ddy = py - qy;
    return { d2: ddx * ddx + ddy * ddy, px: px, py: py, qx: qx, qy: qy };
  }

  /**
   * Nearest places of two paths: ours and theirs.
   *
   * A point of interest is not always a point. A route the unit moves along
   * is a line, and what matters is the nearest metre between that line and
   * the enemy object - not the distance between two marks someone put in the
   * middle of each. The answer names both ends, so the map can draw exactly
   * what was measured.
   */
  function nearestBetweenPaths(pathA, pathB) {
    if (!pathA || !pathA.length || !pathB || !pathB.length) return null;
    if (pathA.length === 1) {
      var one = nearestOnPath(pathA[0].lat, pathA[0].lon, pathB);
      if (!one) return null;
      return { dist: one.dist, lat: one.lat, lon: one.lon,
               fromLat: pathA[0].lat, fromLon: pathA[0].lon };
    }
    if (pathB.length === 1) {
      var two = nearestOnPath(pathB[0].lat, pathB[0].lon, pathA);
      if (!two) return null;
      return { dist: two.dist, lat: pathB[0].lat, lon: pathB[0].lon,
               fromLat: two.lat, fromLon: two.lon };
    }
    var mp = metresPerDeg(pathA[0].lat), mLat = mp[0], mLon = mp[1];
    var best = null;
    for (var i = 1; i < pathA.length; i++) {
      var ax = pathA[i - 1].lon * mLon, ay = pathA[i - 1].lat * mLat;
      var bx = pathA[i].lon * mLon, by = pathA[i].lat * mLat;
      for (var j = 1; j < pathB.length; j++) {
        var cx = pathB[j - 1].lon * mLon, cy = pathB[j - 1].lat * mLat;
        var dx = pathB[j].lon * mLon, dy = pathB[j].lat * mLat;
        var r = segSeg(ax, ay, bx, by, cx, cy, dx, dy);
        if (!best || r.d2 < best.d2) best = r;
        if (best.d2 === 0) break;
      }
      if (best && best.d2 === 0) break;
    }
    if (!best) return null;
    return {
      dist: Math.sqrt(best.d2),
      lat: best.qy / mLat, lon: best.qx / mLon,
      fromLat: best.py / mLat, fromLon: best.px / mLon
    };
  }

  /**
   * Distance from a point to a whole geometry, and the place on it that is
   * nearest. A point inside a closed area is at zero: it is not near the
   * mined field, it is in it.
   */
  function nearestOnGeom(lat, lon, geom) {
    if (!geom || !geom.path || !geom.path.length) return null;
    if (geom.kind === 'area' && pointInRing(lat, lon, geom.path)) {
      return { dist: 0, lat: lat, lon: lon, inside: true };
    }
    var ring = geom.path;
    if (geom.kind === 'area' && ring.length > 2) {
      var first = ring[0], last = ring[ring.length - 1];
      if (first.lat !== last.lat || first.lon !== last.lon) ring = ring.concat([first]);
    }
    var near = nearestOnPath(lat, lon, ring);
    if (near) near.inside = false;
    return near;
  }

  /**
   * A path as points no further apart than `step` metres.
   *
   * The spatial hash indexes points, and a line between two vertices ten
   * kilometres apart is invisible to it everywhere between them. Sampling the
   * line puts it into the same grid as everything else; the exact distance is
   * computed afterwards against the real geometry, so the samples only have
   * to be dense enough to be found, not accurate.
   */
  function samplePath(path, step) {
    var out = [], st = Math.max(1, step);
    if (!path || !path.length) return out;
    out.push({ lat: path[0].lat, lon: path[0].lon });
    for (var i = 1; i < path.length; i++) {
      var a = path[i - 1], b = path[i];
      var d = haversine(a.lat, a.lon, b.lat, b.lon);
      var n = Math.floor(d / st);
      for (var k = 1; k <= n; k++) {
        var t = k / (n + 1);
        out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
      }
      out.push({ lat: b.lat, lon: b.lon });
    }
    return out;
  }

  /** Format guess over a sample of values; used to pre-fill the mapping dialog. */
  function detectFormat(samples, opts) {
    var counts = {}, total = 0;
    for (var i = 0; i < samples.length; i++) {
      var r = parseCoordString(samples[i], opts);
      if (!r) continue;
      counts[r.format] = (counts[r.format] || 0) + 1;
      total++;
    }
    var best = null;
    for (var k in counts) if (!best || counts[k] > counts[best]) best = k;
    return { format: best, confidence: total ? (counts[best] || 0) / total : 0,
             counts: counts, parsed: total, sampled: samples.length };
  }

  EA.geo = {
    USK2000_TO_WGS84: USK2000_TO_WGS84,
    ELLIPSOIDS: ELLIPSOIDS,
    EARTH_R: EARTH_R,
    rad: rad, deg: deg, normLon: normLon,
    haversine: haversine, bearing: bearing,
    isValidLatLon: isValidLatLon,
    SpatialHash: SpatialHash,
    metresPerDeg: metresPerDeg,
    parsePath: parsePath, pathLength: pathLength, pathMidpoint: pathMidpoint,
    ringCentroid: ringCentroid, pointInRing: pointInRing,
    nearestOnPath: nearestOnPath, nearestOnGeom: nearestOnGeom,
    nearestBetweenPaths: nearestBetweenPaths,
    samplePath: samplePath,
    geodeticToEcef: geodeticToEcef, ecefToGeodetic: ecefToGeodetic, helmert: helmert,
    krassovskyToWgs84: krassovskyToWgs84, wgs84ToKrassovsky: wgs84ToKrassovsky,
    tmForward: tmForward, tmInverse: tmInverse, meridianArc: meridianArc,
    utmZone: utmZone, utmBand: utmBand, wgs84ToUtm: wgs84ToUtm, utmToWgs84: utmToWgs84,
    wgs84ToMgrs: wgs84ToMgrs, mgrsToWgs84: mgrsToWgs84, parseMgrs: parseMgrs,
    uskZoneFor: uskZoneFor, uskCentralMeridian: uskCentralMeridian,
    wgs84ToUsk2000: wgs84ToUsk2000, usk2000ToWgs84: usk2000ToWgs84,
    formatDD: formatDD, formatDMS: formatDMS,
    formatMgrs: formatMgrs, formatUsk: formatUsk, formatAll: formatAll,
    parseCoordString: parseCoordString, parseDmsPair: parseDmsPair, detectFormat: detectFormat
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
