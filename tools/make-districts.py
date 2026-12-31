# -*- coding: utf-8 -*-
"""Збирає спрощені межі районів -> src/roads-data.js

Межі потрібні, щоб застосунок САМ визначив, дороги якого району завантажити:
питати про це сервер означало б надіслати йому координату маршруту.

Джерело - OpenStreetMap через Overpass API, дані під ODbL. Запускати руками:

    python tools/make-districts.py [збережена-відповідь.json]
"""
import io
import json
import math
import os
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'src', 'roads-data.js')
URL = 'https://overpass-api.de/api/interpreter'
UA = 'EnemyAwareness-gazetteer-build/1.0'

# Ті самі райони, що й у довіднику населених пунктів.
QUERY = ('[out:json][timeout:80];area(3600071254)->.k;('
         'rel(area.k)["boundary"="administrative"]["admin_level"="6"];'
         'rel(id:11978037,11984324););out geom;')
TOL_M = 300     # застосунок однаково бере запас у 2 км
K = math.cos(math.radians(49))


def load():
    if len(sys.argv) > 1:
        with io.open(sys.argv[1], encoding='utf-8') as fh:
            return json.load(fh)
    data = urllib.parse.urlencode({'data': QUERY}).encode('utf-8')
    req = urllib.request.Request(URL, data=data, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.loads(resp.read().decode('utf-8'))


def rings(rel):
    """Зшити шматки зовнішньої межі в замкнені кільця."""
    parts = [[(p['lat'], p['lon']) for p in m['geometry']]
             for m in rel['members']
             if m['type'] == 'way' and m.get('role') in ('outer', '') and m.get('geometry')]
    out = []
    while parts:
        cur = parts.pop(0)
        while cur[0] != cur[-1]:
            for i, p in enumerate(parts):
                if p[0] == cur[-1] or p[-1] == cur[-1]:
                    parts.pop(i)
                    cur += (p if p[0] == cur[-1] else p[::-1])[1:]
                    break
            else:
                raise SystemExit('межа не замикається: %s' % rel['id'])
        out.append(cur)
    return out


def simplify(pts):
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a][1] * K, pts[a][0]
        dx, dy = pts[b][1] * K - ax, pts[b][0] - ay
        ll, best, at = dx * dx + dy * dy, 0, None
        for i in range(a + 1, b):
            px, py = pts[i][1] * K - ax, pts[i][0] - ay
            t = max(0, min(1, (px * dx + py * dy) / ll)) if ll else 0
            d = math.hypot(px - t * dx, py - t * dy) * 111195
            if d > best:
                best, at = d, i
        if best > TOL_M:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)]


def packed(ring):
    """Тисячні частки градуса, різницями: «шир,дов дшир,ддов …»."""
    out, py, px = [], 0, 0
    for lat, lon in simplify(ring):
        y, x = round(lat * 1000), round(lon * 1000)
        if (y, x) == (py, px):
            continue
        out.append('%d,%d' % (y - py, x - px))
        py, px = y, x
    return ' '.join(out)


rows = []
for e in load()['elements']:
    # Апостроф у проєкті один - U+02BC.
    name = (e['tags'].get('name:uk') or e['tags']['name']).replace(u'\u2019', u'\u02bc').replace("'", u'\u02bc')
    rows.append((name, e['id'], '|'.join(packed(r) for r in rings(e))))
rows.sort()
body = ',\n'.join("    { id: %d, name: %s,\n      ring: '%s' }"
                  % (i, "'" + n + "'", r)
                  for n, i, r in rows)
with io.open(OUT, 'w', encoding='utf-8', newline='\n') as fh:
    fh.write('''/* =============================================================================
 * Межі районів для завантаження доріг. ЗГЕНЕРОВАНО tools/make-districts.py,
 * руками не правити.
 *
 * Самих доріг тут немає: вони завантажуються в базу браузера. Межі вбудовано,
 * щоб район визначався на пристрої, а не запитом із координатою.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};
  EA.ROADS_DATA = {
    credit: 'OpenStreetMap, ODbL',
    districts: [
%s
    ]
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
''' % body)
print(len(rows), os.path.getsize(OUT))
