# -*- coding: utf-8 -*-
"""Збирає вбудований довідник населених пунктів -> src/gazetteer-data.js

Джерело – OpenStreetMap через Overpass API, дані під ODbL. Скрипт ходить у
мережу; САМ ЗАСТОСУНОК – ні, він отримує вже зібраний перелік усередині файла.

Запускати руками, коли треба оновити перелік:

    python tools/make-gazetteer.py

Райони задані ідентифікаторами відношень OSM, а не назвами: назва «Покровський
район» є і в Дніпропетровській області, і пошук за нею притяг би чужі села.
"""
import io
import json
import os
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'src', 'gazetteer-data.js')
URL = 'https://overpass-api.de/api/interpreter'
UA = 'EnemyAwareness-gazetteer-build/1.0'

# OSM area = 3600000000 + id відношення.
AREAS = [
    (3600071254, 'Харківська область'),
    (3611978037, 'Краматорський район, Донецька область'),
    (3611984324, 'Покровський район, Донецька область'),
]

KIND = {'city': 'c', 'town': 't', 'village': 'v', 'hamlet': 'h'}


def ask(query):
    data = urllib.parse.urlencode({'data': query}).encode('utf-8')
    req = urllib.request.Request(URL, data=data, headers={'User-Agent': UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                return json.loads(resp.read().decode('utf-8'))
        except Exception:
            if attempt == 2:
                raise
            time.sleep(15)


def collect():
    rows, seen = [], set()
    for area_id, label in AREAS:
        q = ('[out:json][timeout:240];area(%d)->.a;'
             'node(area.a)["place"~"^(city|town|village|hamlet)$"]["name"];'
             'out body;' % area_id)
        got = ask(q)['elements']
        print('%-45s %5d' % (label, len(got)))
        for e in got:
            tags = e.get('tags', {})
            name = (tags.get('name:uk') or tags.get('name') or '').strip()
            # Кома й крапка з комою - роздільники упакованого рядка.
            if not name or ',' in name or ';' in name:
                continue
            lat, lon = round(e['lat'], 4), round(e['lon'], 4)
            key = (name, lat, lon)
            if key in seen:
                continue
            seen.add(key)
            rows.append('%s,%s,%.4f,%.4f' % (name, KIND.get(tags.get('place'), 'v'), lat, lon))
        time.sleep(3)
    rows.sort()
    return rows


def js_string(value):
    """Рядок у лапках для JS.

    Назви з апострофом тут звичайні - «Марʼїне», «Гуляйполе» поруч із
    «Марʼянівка», - і неекранований апостроф просто закриває рядок
    посеред переліку. Збирачі JS не розбирають і такого не ловлять: файл
    складається, а застосунок не стартує.
    """
    out = value.replace('\\', '\\\\')
    out = out.replace("'", "\\'")
    return out.replace('\r', '').replace('\n', '')


def write(rows):
    packed = js_string(';'.join(rows))
    regions = ', '.join(label for _, label in AREAS)
    body = u"""/* =============================================================================
 * EA.GAZETTEER_DATA – вбудований довідник населених пунктів.
 *
 * ФАЙЛ ГЕНЕРУЄТЬСЯ: python tools/make-gazetteer.py. Руками не правити.
 *
 * Дані – OpenStreetMap, ліцензія ODbL. Перелік лежить одним рядком, бо це
 * найдешевше представлення: %d записів у вигляді масиву обʼєктів коштували б
 * у кілька разів більше, а файл застосунку - один і його носять із собою.
 * Поля: назва, рід (c|t|v|h), широта, довгота; записи через «;», поля через
 * кому. Саме тому назва з комою чи крапкою з комою до переліку не потрапляє.
 *
 * Координати з чотирма знаками - це близько 11 м. Довідник відповідає на
 * питання «який населений пункт найближчий», а не «де саме стоїть сільрада»:
 * метри тут нічого не додають, а вага файла росте.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});

  EA.GAZETTEER_DATA = {
    regions: '%s',
    credit: 'OpenStreetMap, ODbL',
    count: %d,
    packed: '%s'
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
""" % (len(rows), regions, len(rows), packed)
    io.open(OUT, 'w', encoding='utf-8', newline='').write(body)
    print('%s  %d записів, %.1f КБ' % (OUT, len(rows), len(packed.encode('utf-8')) / 1024.0))


if __name__ == '__main__':
    write(collect())
