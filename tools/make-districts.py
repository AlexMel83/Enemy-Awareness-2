# -*- coding: utf-8 -*-
"""Збирає спрощені межі всіх районів України -> src/roads-data.js

Межі потрібні, щоб застосунок САМ визначив, дороги якого району завантажити:
питати про це сервер означало б надіслати йому координату маршруту.

Межу між двома районами записано один раз, для обох заразом: так усі 138
займають удвічі менше, ніж окремими контурами.

Джерело - OpenStreetMap через Overpass API, дані під ODbL. Запускати руками:

    python tools/make-districts.py [збережена-відповідь.json]
"""
import base64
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
UA = 'offline-map-data-build/1.0'

# Київ і Севастополь до жодного району не входять: це окремі межі.
QUERY = ('[out:json][timeout:200][maxsize:800000000];area(3600060199)->.k;'
         '(rel(area.k)["boundary"="administrative"]["admin_level"="6"];'
         'rel(id:421866,1574364););out geom;')
TOL_M = 800     # застосунок однаково бере запас у 2 км
STEP = 200      # частки градуса: 1/200 - до 560 м

# Перші дві цифри КАТОТТГ - область.
REGIONS = {
    '01': 'Автономна Республіка Крим', '05': 'Вінницька', '07': 'Волинська',
    '12': 'Дніпропетровська', '14': 'Донецька', '18': 'Житомирська',
    '21': 'Закарпатська', '23': 'Запорізька', '26': 'Івано-Франківська',
    '32': 'Київська', '35': 'Кіровоградська', '44': 'Луганська', '46': 'Львівська',
    '48': 'Миколаївська', '51': 'Одеська', '53': 'Полтавська', '56': 'Рівненська',
    '59': 'Сумська', '61': 'Тернопільська', '63': 'Харківська', '65': 'Херсонська',
    '68': 'Хмельницька', '71': 'Черкаська', '73': 'Чернівецька',
    '74': 'Чернігівська', '80': '', '85': ''}


def load():
    if len(sys.argv) > 1:
        with io.open(sys.argv[1], encoding='utf-8') as fh:
            return json.load(fh)
    data = urllib.parse.urlencode({'data': QUERY}).encode('utf-8')
    req = urllib.request.Request(URL, data=data, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode('utf-8'))


def simplify(pts):
    k = math.cos(math.radians(pts[0][0]))
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a][1] * k, pts[a][0]
        dx, dy = pts[b][1] * k - ax, pts[b][0] - ay
        ll, best, at = dx * dx + dy * dy, 0, None
        for i in range(a + 1, b):
            px, py = pts[i][1] * k - ax, pts[i][0] - ay
            t = max(0, min(1, (px * dx + py * dy) / ll)) if ll else 0
            d = math.hypot(px - t * dx, py - t * dy) * 111195
            if d > best:
                best, at = d, i
        if best > TOL_M:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [pts[i] for i in sorted(keep)]


def chains(ways):
    """Зшити шматки однієї спільної межі в найдовші лінії."""
    ends, out = {}, []
    for w in ways:
        for p in (w[0], w[-1]):
            ends[p] = ends.get(p, 0) + 1
    parts = [list(w) for w in ways]
    while parts:
        cur, grew = parts.pop(0), True
        while grew and cur[0] != cur[-1]:
            grew = False
            for i, p in enumerate(parts):
                if p[0] == cur[-1] or p[-1] == cur[-1]:
                    add = p if p[0] == cur[-1] else p[::-1]
                    cur = cur + add[1:]
                elif p[0] == cur[0] or p[-1] == cur[0]:
                    add = p if p[-1] == cur[0] else p[::-1]
                    cur = add[:-1] + cur
                else:
                    continue
                parts.pop(i)
                grew = True
                break
        out.append(cur)
    return out


# Скасовані 2020 року райони Криму лишилися в OSM поруч із чинними: без коду
# КАТОТТГ або з кодом чинного, але старішим номером.
newest = {}
for e in load()['elements']:
    code = e['tags'].get('katotth')
    if code and e['id'] > newest.get(code, {'id': 0})['id']:
        newest[code] = e
rels = [e for e in newest.values() if e['tags']['katotth'][2:4] != '01' or e['id'] > 19000000]
rows = []
for e in rels:
    # Апостроф у проєкті один - U+02BC.
    name = (e['tags'].get('name:uk') or e['tags']['name']).replace('\u2019', '\u02bc').replace("'", '\u02bc')
    region = REGIONS[e['tags']['katotth'][2:4]]
    if region and region[-1] == 'а' and ' ' not in region:
        region += ' область'
    # «район» дописує roads.js: сто тридцять шість однакових слів файлу ні до чого.
    rows.append((region, name.replace(' район', ''), e))
rows.sort(key=lambda r: (r[0], r[1]))

owners, shape = {}, {}
for n, (_, _, e) in enumerate(rows):
    for m in e['members']:
        if m['type'] != 'way' or not m.get('geometry') or m.get('role') not in ('outer', 'inner', ''):
            continue
        owners.setdefault(m['ref'], set()).add(n)
        shape[m['ref']] = tuple((p['lat'], p['lon']) for p in m['geometry'])

shared = {}
for ref, who in owners.items():
    if len(who) > 2:
        raise SystemExit('межа трьох районів: %s' % ref)
    shared.setdefault(tuple(sorted(who)), []).append(shape[ref])

buf = bytearray()


def put(v):
    """Те саме число, яке читає reader() у roads.js: zigzag + varint."""
    v = v * 2 if v >= 0 else -v * 2 - 1
    while v > 127:
        buf.append((v & 127) | 128)
        v >>= 7
    buf.append(v)


lines = []
for who in sorted(shared):
    for line in chains(shared[who]):
        pts = []
        for lat, lon in simplify(line):
            q = (int(round(lat * STEP)), int(round(lon * STEP)))
            if not pts or pts[-1] != q:
                pts.append(q)
        if len(pts) > 1:
            lines.append((who, pts))

# Усі межі мають змикатися: інакше «всередині» рахується навпаки.
for n, row in enumerate(rows):
    odd = {}
    for who, pts in lines:
        if n in who:
            for p in (pts[0], pts[-1]):
                odd[p] = odd.get(p, 0) + 1
    if any(c % 2 for c in odd.values()):
        raise SystemExit('межа не замикається: %s' % row[1])

put(len(lines))
py = px = 0
for who, pts in lines:
    put(who[0])
    put(who[1] + 1 if len(who) > 1 else 0)
    put(len(pts))
    for y, x in pts:
        for d in (y - py, x - px):
            put(d)
        py, px = y, x

names, last = [], None
for region, name, e in rows:
    if region != last:
        names.append('%s:' % region)
        last = region
    names[-1] += '%s%d,%s' % ('' if names[-1].endswith(':') else ';', e['id'], name)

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
    step: %d,
    names: [
%s
    ],
    lines: '%s'
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
''' % (STEP, ',\n'.join("      '%s'" % n for n in names), base64.b64encode(bytes(buf)).decode('ascii')))
print(len(rows), 'районів,', len(lines), 'ліній,', sum(len(p) for _, p in lines), 'точок,', os.path.getsize(OUT), 'байт')
