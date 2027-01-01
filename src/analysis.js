/* =============================================================================
 * EA.matcher – POI <-> marker proximity matching (spatial hash + haversine)
 * EA.differ  – two-file comparison
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var geo = EA.geo;

  /* ================================================================== *
   * Matcher
   * ================================================================== */

  /**
   * Find every marker within `radius` metres of every POI.
   *
   * pois      [{lat, lon, name, id, ...}]
   * layers    { awareness: [points], planned: [points] }  (either may be empty)
   * radius    metres
   *
   * Returns {
   *   byPoi: [{ poi, matches: [{point, dist, bearing, type}], counts }],
   *   total, threatened, buckets
   * }
   *
   * Complexity is O(n + m) buckets rather than O(n*m): each layer is indexed in
   * a uniform grid whose cell equals the search radius, so one POI touches at
   * most nine cells.
   */
  /* Geometry in the grid.
   *
   * The hash indexes points, so a line is put into it as samples no further
   * apart than the radius, each carrying the object it belongs to. A sample
   * is only a way of being found: once an object is a candidate, the distance
   * is measured against its real geometry.
   *
   * The cell is twice the radius because a sample can sit up to half a step
   * away from the nearest metre of the line; a cell equal to the radius would
   * miss it in the corner of the neighbourhood.
   *
   * Areas are also held in a plain list. A point in the middle of a large
   * mined field is nowhere near its boundary samples, and it is not "near"
   * the field at all - it is in it, at zero.
   */
  function indexLayer(arr, radius) {
    var h = new geo.SpatialHash(radius * 2), areas = [];
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      if (!geo.isValidLatLon(it.lat, it.lon)) continue;
      var path = it.geom && it.geom.path && it.geom.path.length > 1 ? it.geom.path : null;
      if (!path) { h.insert({ lat: it.lat, lon: it.lon, host: it }); continue; }
      if (it.geom.kind === 'area') areas.push({ item: it, box: bbox(path) });
      var samples = geo.samplePath(path, radius);
      for (var k = 0; k < samples.length; k++) {
        h.insert({ lat: samples[k].lat, lon: samples[k].lon, host: it });
      }
    }
    return { hash: h, areas: areas };
  }

  function bbox(path) {
    var b = { minLat: Infinity, maxLat: -Infinity, minLon: Infinity, maxLon: -Infinity };
    for (var i = 0; i < path.length; i++) {
      if (path[i].lat < b.minLat) b.minLat = path[i].lat;
      if (path[i].lat > b.maxLat) b.maxLat = path[i].lat;
      if (path[i].lon < b.minLon) b.minLon = path[i].lon;
      if (path[i].lon > b.maxLon) b.maxLon = path[i].lon;
    }
    return b;
  }

  /** The path of an object, or null when it is a plain point. */
  function pathOf(obj) {
    return obj && obj.geom && obj.geom.path && obj.geom.path.length > 1 ? obj.geom.path : null;
  }

  /**
   * Where a point of interest is, for the purpose of being found.
   *
   * Our own objects are not always points either: a route the unit moves
   * along is a line, and the question "is anything of the enemy near it" is
   * about the whole line. It goes into the same grid as everything else -
   * sampled, so that every part of it can be found - and the exact distance
   * is measured afterwards against the real geometry of both sides.
   */
  function poiProbes(poi, radius) {
    var path = pathOf(poi);
    if (!path) return [{ lat: poi.lat, lon: poi.lon }];
    return geo.samplePath(path, radius);
  }

  /**
   * Distance between a point of interest and one enemy object, and the two
   * places - ours and theirs - that are nearest to each other.
   */
  function reach(poi, item, fallbackDist) {
    var ours = pathOf(poi), theirs = pathOf(item);

    /* Наша точка всередині замкненої ділянки - нуль; так само нуль, коли
       всередині лежить бодай шматок нашого маршруту. */
    if (item.geom && item.geom.kind === 'area') {
      var pts = ours || [{ lat: poi.lat, lon: poi.lon }];
      for (var i = 0; i < pts.length; i++) {
        if (geo.pointInRing(pts[i].lat, pts[i].lon, item.geom.path)) {
          return { dist: 0, lat: pts[i].lat, lon: pts[i].lon,
                   fromLat: pts[i].lat, fromLon: pts[i].lon, inside: true };
        }
      }
    }

    if (ours) {
      var pair = geo.nearestBetweenPaths(ours, theirs || [{ lat: item.lat, lon: item.lon }]);
      if (!pair) return null;
      return { dist: pair.dist, lat: pair.lat, lon: pair.lon,
               fromLat: pair.fromLat, fromLon: pair.fromLon, inside: false };
    }

    if (theirs) {
      var near = geo.nearestOnGeom(poi.lat, poi.lon, item.geom);
      return near ? { dist: near.dist, lat: near.lat, lon: near.lon,
                      fromLat: poi.lat, fromLon: poi.lon, inside: !!near.inside }
                  : null;
    }
    return { dist: fallbackDist == null ? geo.haversine(poi.lat, poi.lon, item.lat, item.lon)
                                        : fallbackDist,
             lat: item.lat, lon: item.lon,
             fromLat: poi.lat, fromLon: poi.lon, inside: false };
  }

  function match(pois, layers, radius) {
    var hashes = {};
    Object.keys(layers).forEach(function (type) {
      hashes[type] = indexLayer(layers[type] || [], radius);
    });

    var byPoi = [], total = 0, threatened = 0;
    var buckets = { d50: 0, d100: 0, d200: 0, dFar: 0 };
    // Per layer as well as overall: "3 matches" says nothing about whether the
    // enemy has merely seen the point or has planned a strike on it.
    var byType = {};
    Object.keys(layers).forEach(function (t) {
      byType[t] = { total: 0, threatened: 0, nearest: null, markers: 0 };
    });

    for (var p = 0; p < pois.length; p++) {
      var poi = pois[p];
      var matches = [], counts = {};
      Object.keys(hashes).forEach(function (type) {
        var idx = hashes[type];
        /* A sample can lie half a step beyond the nearest metre of the line,
           so the grid is asked wider than the radius and the real distance
           decides. One object may answer with many samples; the nearest one
           is the match, and the object is reported once. */
        var probes = poiProbes(poi, radius);
        var seen = new Map(), found = [];
        for (var pr = 0; pr < probes.length; pr++) {
          var hits = idx.hash.query(probes[pr].lat, probes[pr].lon, radius * 1.5);
          for (var i = 0; i < hits.length; i++) {
            var host = hits[i].item.host;
            if (seen.has(host)) continue;
            seen.set(host, true);
            var near = reach(poi, host, hits[i].dist);
            if (!near || near.dist > radius) continue;
            found.push({ host: host, near: near });
          }
        }
        for (var a = 0; a < idx.areas.length; a++) {
          var ar = idx.areas[a];
          if (seen.has(ar.item)) continue;
          var hit = false;
          for (var q = 0; q < probes.length && !hit; q++) {
            var pp = probes[q];
            if (pp.lat < ar.box.minLat || pp.lat > ar.box.maxLat ||
                pp.lon < ar.box.minLon || pp.lon > ar.box.maxLon) continue;
            hit = geo.pointInRing(pp.lat, pp.lon, ar.item.geom.path);
            if (hit) {
              seen.set(ar.item, true);
              found.push({ host: ar.item,
                           near: { dist: 0, lat: pp.lat, lon: pp.lon,
                                   fromLat: pp.lat, fromLon: pp.lon, inside: true } });
            }
          }
        }
        found.sort(function (x, y) { return x.near.dist - y.near.dist; });
        counts[type] = found.length;
        for (var f = 0; f < found.length; f++) {
          var n = found[f].near;
          var fromLat = n.fromLat == null ? poi.lat : n.fromLat;
          var fromLon = n.fromLon == null ? poi.lon : n.fromLon;
          matches.push({
            point: found[f].host,
            dist: n.dist,
            bearing: geo.bearing(fromLat, fromLon, n.lat, n.lon),
            /* Два кінці того, що виміряли: `from` - наш, `at` - їхній. Лінія
               збігу на мапі з'єднує саме їх, а не дві позначки посеред
               двох ліній. */
            from: { lat: fromLat, lon: fromLon },
            at: { lat: n.lat, lon: n.lon },
            inside: !!n.inside,
            type: type
          });
        }
      });
      matches.sort(function (a, b) { return a.dist - b.dist; });
      Object.keys(byType).forEach(function (t) {
        if (!counts[t]) return;
        byType[t].total += counts[t];
        byType[t].threatened++;
      });
      for (var q = 0; q < matches.length; q++) {
        var bt = byType[matches[q].type];
        if (bt && (bt.nearest == null || matches[q].dist < bt.nearest)) bt.nearest = matches[q].dist;
      }
      total += matches.length;
      if (matches.length) {
        threatened++;
        for (var m = 0; m < matches.length; m++) {
          var d = matches[m].dist;
          if (d <= 50) buckets.d50++;
          else if (d <= 100) buckets.d100++;
          else if (d <= 200) buckets.d200++;
          else buckets.dFar++;
        }
      }
      byPoi.push({ poi: poi, matches: matches, counts: counts, nearest: matches.length ? matches[0] : null });
    }
    /* Пара «наш обʼєкт - їхній» і ворожий маркер - різні числа: один маркер
       поруч із трьома точками дає три пари, а на мапі він один. */
    var marks = markersOf(byPoi);
    Object.keys(byType).forEach(function (t) { byType[t].markers = marks.byType[t] || 0; });
    return {
      byPoi: byPoi,
      total: total,
      markers: marks.total,
      threatened: threatened,
      poiCount: pois.length,
      radius: radius,
      buckets: buckets,
      byType: byType
    };
  }

  /** Скільки РІЗНИХ ворожих маркерів у цих рядках: разом і за категорією. */
  function markersOf(byPoi) {
    var seen = new Set(), by = {};
    (byPoi || []).forEach(function (e) {
      e.matches.forEach(function (m) {
        if (seen.has(m.point)) return;
        seen.add(m.point);
        by[m.type] = (by[m.type] || 0) + 1;
      });
    });
    return { total: seen.size, byType: by };
  }

  /** Не боєздатну точку на загрози не перевіряють. Стан ставить оператор. */
  function isUnfit(p) { return !!p && p.combat === 'unfit'; }

  /**
   * Перенести стан боєздатності на щойно прочитані точки. Та сама точка - це
   * та сама назва на тому самому місці: стан вимикає перевірку, тож за самою
   * лише назвою його не переносять.
   */
  function carryCombat(old, fresh) {
    var was = new Map(), n = 0;
    function key(p) { return Number(p.lat).toFixed(5) + '|' + Number(p.lon).toFixed(5) + '|' + (p.name || ''); }
    (old || []).forEach(function (p) {
      if (p.combat === 'ready' || p.combat === 'unfit') was.set(key(p), p.combat);
    });
    (fresh || []).forEach(function (p) {
      var s = was.get(key(p));
      if (s) { p.combat = s; n++; }
    });
    return n;
  }

  EA.matcher = {
    isUnfit: isUnfit, carryCombat: carryCombat, markersOf: markersOf, match: match };

  /* ================================================================== *
   * Differ
   * ================================================================== */

  var ATTR_IGNORE = { 'Тека': true };

  function attrSnapshot(p) {
    var out = {};
    var e = p.extra || {};
    Object.keys(e).forEach(function (k) {
      if (ATTR_IGNORE[k]) return;
      out[k] = String(e[k]);
    });
    return out;
  }

  function attrDiff(a, b) {
    var sa = attrSnapshot(a), sb = attrSnapshot(b), changes = [];
    var keys = {};
    Object.keys(sa).forEach(function (k) { keys[k] = 1; });
    Object.keys(sb).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).sort().forEach(function (k) {
      var va = sa[k] == null ? null : sa[k];
      var vb = sb[k] == null ? null : sb[k];
      if (va !== vb) changes.push({ key: k, from: va, to: vb });
    });
    return changes;
  }

  function normName(s) {
    return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /**
   * Compare two point sets.
   *
   * A        older set
   * B        newer set
   * tolerance metres – coordinate movement at or below this counts as "the same
   *           position"; movement beyond it is reported as a coordinate change.
   *
   * Pairing strategy, in order:
   *   1. stable id present on both sides
   *   2. nearest counterpart within `tolerance` carrying the same name
   *   3. nearest counterpart within `tolerance` regardless of name (a rename)
   *
   * Returns { added, removed, changed, unchanged, counts }
   */
  function diff(A, B, tolerance) {
    var tol = tolerance == null ? 10 : tolerance;
    var usedB = new Set(), pairs = [];

    // --- pass 1: stable ids -------------------------------------------------
    var byId = new Map();
    for (var i = 0; i < B.length; i++) {
      var bid = B[i].id;
      if (bid && !byId.has(bid)) byId.set(bid, i);
    }
    var matchedA = new Set();
    for (var a = 0; a < A.length; a++) {
      var aid = A[a].id;
      if (!aid) continue;
      var bi = byId.get(aid);
      if (bi == null || usedB.has(bi)) continue;
      usedB.add(bi); matchedA.add(a);
      pairs.push({ a: a, b: bi, by: 'id' });
    }

    // --- pass 2 & 3: geometry ----------------------------------------------
    // Pairing has to look FURTHER than the tolerance, otherwise a point that
    // moved beyond the tolerance could never be reported as "changed" – it
    // would silently become a removed/added pair. The tolerance then decides
    // whether the pair counts as moved, not whether it is a pair at all.
    var searchR = Math.max(tol * 10, 50);
    var hash = new geo.SpatialHash(searchR);
    for (var j = 0; j < B.length; j++) {
      if (usedB.has(j)) continue;
      if (!geo.isValidLatLon(B[j].lat, B[j].lon)) continue;
      hash.insert({ lat: B[j].lat, lon: B[j].lon, idx: j });
    }
    function claimNearest(ap, requireName) {
      // A rename is only accepted at the tolerance distance: a point that both
      // moved and was renamed is too ambiguous to pair automatically.
      var cands = hash.query(ap.lat, ap.lon, requireName ? searchR : tol);
      for (var c = 0; c < cands.length; c++) {
        var idx = cands[c].item.idx;
        if (usedB.has(idx)) continue;
        if (requireName && normName(B[idx].name) !== normName(ap.name)) continue;
        return { idx: idx, dist: cands[c].dist };
      }
      return null;
    }
    for (var pass = 0; pass < 2; pass++) {
      for (var a2 = 0; a2 < A.length; a2++) {
        if (matchedA.has(a2)) continue;
        if (!geo.isValidLatLon(A[a2].lat, A[a2].lon)) continue;
        var hit = claimNearest(A[a2], pass === 0);
        if (!hit) continue;
        usedB.add(hit.idx); matchedA.add(a2);
        pairs.push({ a: a2, b: hit.idx, by: pass === 0 ? 'coord+name' : 'coord' });
      }
    }

    // --- classify -----------------------------------------------------------
    var changed = [], unchanged = [];
    for (var p = 0; p < pairs.length; p++) {
      var pa = A[pairs[p].a], pb = B[pairs[p].b];
      var dist = geo.haversine(pa.lat, pa.lon, pb.lat, pb.lon);
      var moved = dist > tol;
      var renamed = normName(pa.name) !== normName(pb.name);
      var attrs = attrDiff(pa, pb);
      var timeChanged = (pa.time || null) !== (pb.time || null);
      var entry = {
        from: pa, to: pb, by: pairs[p].by, dist: dist,
        moved: moved, renamed: renamed, timeChanged: timeChanged, attrs: attrs
      };
      if (moved || renamed || attrs.length || timeChanged) changed.push(entry);
      else unchanged.push(entry);
    }
    var added = [], removed = [];
    for (var b2 = 0; b2 < B.length; b2++) if (!usedB.has(b2)) added.push(B[b2]);
    for (var a3 = 0; a3 < A.length; a3++) if (!matchedA.has(a3)) removed.push(A[a3]);

    changed.sort(function (x, y) { return y.dist - x.dist; });
    return {
      added: added, removed: removed, changed: changed, unchanged: unchanged,
      tolerance: tol,
      counts: {
        added: added.length, removed: removed.length,
        changed: changed.length, unchanged: unchanged.length,
        a: A.length, b: B.length
      }
    };
  }

  EA.differ = { diff: diff, attrDiff: attrDiff };
})(typeof globalThis !== 'undefined' ? globalThis : this);
