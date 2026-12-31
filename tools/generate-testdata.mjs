/* =============================================================================
 * Generates the test fixtures in testdata/ – invented objects on a round grid.
 *
 *   node tools/generate-testdata.mjs
 *
 * Deliberate structure:
 *  - 50 points of interest on two lattices, 25 in each of two neighbouring
 *    oblasts, so the set is spread over a hundred kilometres rather than
 *    sitting in one square
 *  - 500 points in every source file, of which a handful are planted matches
 *    inside the default 100 m radius - two or three per oblast - and the rest
 *    is background kept further than 400 m from any point of interest, so a
 *    match can only come from what was planted
 *  - points added and removed between consecutive files, so diff is checkable
 *  - one target whose distance to a POI shrinks file after file, so the
 *    "відстань скорочується" trend is exercised
 *  - a moved point, a renamed point and a changed attribute
 *  - part of the data in УСК-2000 and MGRS rather than WGS84, so the
 *    round-trip is exercised by a real import
 *
 * The points of interest sit on exact 0.10 x 0.20 degree lattices and carry
 * invented call signs and invented settlement names. That is deliberate and
 * has to stay so: a fixture that reads like a position report is one copy away
 * from being taken for one, and a coordinate that lands on a round node cannot
 * be anyone's actual position.
 * ========================================================================== */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
require(join(ROOT, 'src/geo.js'));
require(join(ROOT, 'src/analysis.js'));
const geo = globalThis.EA.geo;
const matcher = globalThis.EA.matcher;

for (const f of ['const', 'gazetteer', 'routes', 'bundle']) require(join(ROOT, 'src/' + f + '.js'));

const OUT = join(ROOT, 'testdata');
mkdirSync(OUT, { recursive: true });

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */
const R = 6371008.8;
/** Point at `dist` metres and `brg` degrees from (lat, lon). */
function dest(lat, lon, dist, brg) {
  const d = dist / R, b = brg * Math.PI / 180;
  const p1 = lat * Math.PI / 180, l1 = lon * Math.PI / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1),
                             Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: p2 * 180 / Math.PI, lon: ((l2 * 180 / Math.PI) + 540) % 360 - 180 };
}
const r6 = (n) => Number(n.toFixed(6));
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const q = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';

/* ------------------------------------------------------------------ *
 * Points of interest - invented call signs on round coordinates.
 *
 * Дві ділянки роботи, по 25 вузлів у кожній: вони лежать у двох сусідніх
 * областях, щоб було видно, як застосунок поводиться з набором, розтягнутим
 * на сотню кілометрів, а не з купкою точок в одному квадраті. Крок ґратки
 * круглий (0.10 x 0.20 градуса), позивні й назви населених пунктів вигадані:
 * фікстура не має читатися як донесення.
 * ------------------------------------------------------------------ */
const AREAS = [
  { tag: 'KH', region: 'Харківська область', lat0: 49.30, lon0: 36.20 },
  { tag: 'DN', region: 'Донецька область',   lat0: 48.00, lon0: 37.40 }
];
const GRID = { rows: 5, cols: 5, dLat: 0.10, dLon: 0.20 };

const CALL_STEMS = ['Клен', 'Верба', 'Явір', 'Тополя', 'Граб',
                    'Ясен', 'Липа', 'Дуб', 'Вільха', 'Берест'];
/* Назви вигадані: корінь плюс закінчення, щоб їх вистачило на всі вузли
   й жодна не була скопійована з робочої карти. */
const PLACE_STEMS = ['Верб', 'Клен', 'Явор', 'Топол', 'Граб',
                     'Ясен', 'Лип', 'Дуб', 'Вільх', 'Берест',
                     'Калин', 'Вишн', 'Терн', 'Глод', 'Бузк',
                     'Осок', 'Сосн', 'Ялин', 'Горіх', 'Абрикос',
                     'Шовков', 'Акац', 'Черешн', 'Сливов', 'Грушев'];
const PLACE_TAILS = ['ове', 'івка'];

const POI = [];
AREAS.forEach((area, a) => {
  for (let r = 0; r < GRID.rows; r++) {
    for (let c = 0; c < GRID.cols; c++) {
      const n = POI.length;
      POI.push({
        id: 'TI-' + String(n + 1).padStart(3, '0'),
        name: CALL_STEMS[n % CALL_STEMS.length] + '-' + (n + 1),
        settlement: PLACE_STEMS[n % PLACE_STEMS.length] + PLACE_TAILS[a],
        region: area.region,
        lat: r6(area.lat0 + r * GRID.dLat),
        lon: r6(area.lon0 + c * GRID.dLon)
      });
    }
  }
});

function poi(id) { return POI.find((p) => p.id === id); }
function near(id, dist, brg, extra) {
  const p = poi(id);
  const d = dest(p.lat, p.lon, dist, brg);
  return Object.assign({ lat: r6(d.lat), lon: r6(d.lon) }, extra);
}

/** Відстань до найближчої точки інтересу - щоб фон не створював збігів. */
function distToPoi(lat, lon) {
  let best = Infinity;
  for (const p of POI) {
    const d = geo.haversine(lat, lon, p.lat, p.lon);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Фонові точки: розсіяні по обох ділянках і свідомо відведені далі ніж на
 * 400 м від будь-якої точки інтересу. Інакше випадковий фон сам створював би
 * збіги, і перевірити, що порахувалося саме те, що закладено, стало б нічим.
 */
function filler(n, seedStart, tag) {
  let seed = seedStart;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 200) {
    const area = AREAS[out.length % AREAS.length];
    const lat = r6(area.lat0 - 0.12 + rnd() * (GRID.dLat * (GRID.rows - 1) + 0.24));
    const lon = r6(area.lon0 - 0.22 + rnd() * (GRID.dLon * (GRID.cols - 1) + 0.44));
    if (distToPoi(lat, lon) < 400) continue;
    const i = out.length + 1;
    out.push({ id: tag + '-' + String(i).padStart(3, '0'), name: tag + ' фон ' + i, lat, lon });
  }
  if (out.length < n) throw new Error('фон не набрався: ' + tag);
  return out;
}

/* Фон СПІЛЬНИЙ для всіх файлів однієї категорії: інакше в порівнянні кожна
   фонова точка була б водночас «додано» й «зникло», а «без змін» - порожнім,
   і кілька змістовних змін потонули б у шумі. */
const AW_BG = filler(480, 991, 'AW-BG');
const PL_BG = filler(480, 313, 'PL-BG');

/* ------------------------------------------------------------------ *
 * Awareness – three files, 01.01.2026 at 16:26 / 18:27 / 21:46
 *
 * Збіги закладені в обох областях, у межах типового радіуса (100 м).
 * Distance plan (metres from the named POI):
 *   TI-003  A1 70  -> A2 55  -> A3 40    closing trend, Харківщина
 *   TI-012  A1 95  -> A2 95  -> A3 95    stable, Харківщина
 *   TI-019  A1 –   -> A2 45  -> A3 45    first seen in file 2, Харківщина
 *   TI-028  A1 80  -> A2 80  -> A3 80    stable, Донеччина
 *   TI-035  A1 60  -> A2 –   -> A3 –     disappears after file 1, Донеччина
 *   TI-044  A1 –   -> A2 –   -> A3 90    first seen in file 3, Донеччина
 * ------------------------------------------------------------------ */
const AW1 = [
  near('TI-003', 70, 45,  { id: 'AW-1001', name: '2С3 «Акація» (розрахунок)', type: 'САУ',     qty: '2', time: '2026-01-01T16:10:00Z' }),
  near('TI-012', 95, 300, { id: 'AW-1002', name: 'Спостережний пункт',        type: 'СП',      qty: '1', time: '2026-01-01T15:52:00Z' }),
  near('TI-028', 80, 130, { id: 'AW-1003', name: 'Мінометний розрахунок 82мм', type: 'Міномет', qty: '1', time: '2026-01-01T16:04:00Z' }),
  near('TI-035', 60, 210, { id: 'AW-1004', name: 'Пункт запуску Mavic',       type: 'БпЛА',    qty: '1', time: '2026-01-01T16:18:00Z' }),
  ...AW_BG, ...filler(16, 1201, 'AW1')
];

const AW2 = [
  near('TI-003', 55, 48,  { id: 'AW-1001', name: '2С3 «Акація» (розрахунок)', type: 'САУ',  qty: '3', time: '2026-01-01T18:05:00Z' }),
  near('TI-012', 95, 300, { id: 'AW-1002', name: 'Спостережний пункт',        type: 'СП',   qty: '1', time: '2026-01-01T17:40:00Z' }),
  near('TI-019', 45, 20,  { id: 'AW-1005', name: 'БМП-2 в укритті',           type: 'БМП',  qty: '2', time: '2026-01-01T18:11:00Z' }),
  near('TI-028', 80, 130, { id: 'AW-1003', name: 'Мінометний розрахунок 82мм', type: 'Міномет', qty: '1', time: '2026-01-01T18:20:00Z' }),
  ...AW_BG, ...filler(16, 4242, 'AW2')
];

const AW3 = [
  near('TI-003', 40, 50,  { id: 'AW-1001', name: '2С3 «Акація» (розрахунок)', type: 'САУ',  qty: '3', time: '2026-01-01T21:30:00Z' }),
  near('TI-012', 95, 300, { id: 'AW-1002', name: 'Спостережний пункт',        type: 'СП',   qty: '1', time: '2026-01-01T21:02:00Z' }),
  near('TI-019', 45, 20,  { id: 'AW-1005', name: 'БМП-2 в укритті',           type: 'БМП',  qty: '2', time: '2026-01-01T21:15:00Z' }),
  near('TI-028', 80, 130, { id: 'AW-1003', name: 'Мінометний розрахунок 82мм', type: 'Міномет', qty: '1', time: '2026-01-01T21:22:00Z' }),
  near('TI-044', 90, 170, { id: 'AW-1006', name: 'Станція РЕР «Торн»',        type: 'РЕР',  qty: '1', time: '2026-01-01T21:41:00Z' }),
  ...AW_BG, ...filler(15, 7777, 'AW3')
];

/* ------------------------------------------------------------------ *
 * Planned targets – three files
 *   TI-006  P1 55  -> P2 55  -> P3 55    constant, close, Харківщина
 *   TI-015  P1 85  -> P2 70  -> P3 50    closing, Харківщина
 *   TI-031  P1 –   -> P2 40  -> P3 40    appears in file 2, Донеччина
 *   TI-040  P1 75  -> P2 75  -> P3 –     drops out in file 3, Донеччина
 *   TI-048  P1 95  -> P2 95  -> P3 95    constant, Донеччина
 * Plus, between P1 and P2: one point moved (beyond the 10 m tolerance),
 * one renamed in place, one attribute changed.
 * ------------------------------------------------------------------ */
const PL1 = [
  near('TI-006', 55, 240, { id: 'PT-2001', name: 'Ціль 101 – вузол доріг',   type: 'Інфраструктура', prio: '2', time: '2026-01-01T16:00:00Z' }),
  near('TI-015', 85, 95,  { id: 'PT-2002', name: 'Ціль 102 – переправа',     type: 'Переправа',      prio: '1', time: '2026-01-01T16:00:00Z' }),
  near('TI-040', 75, 15,  { id: 'PT-2003', name: 'Ціль 103 – ПУ',            type: 'ПУ',             prio: '1', time: '2026-01-01T16:00:00Z' }),
  near('TI-048', 95, 80,  { id: 'PT-2004', name: 'Ціль 104 – склад',         type: 'Склад',          prio: '3', time: '2026-01-01T16:00:00Z' }),
  near('TI-022', 700, 140, { id: 'PT-2005', name: 'Ціль 105 – опорний пункт', type: 'ОП',            prio: '2', time: '2026-01-01T16:00:00Z' }),
  ...PL_BG, ...filler(15, 1313, 'PL1')
];

const PL2 = [
  near('TI-006', 55, 240, { id: 'PT-2001', name: 'Ціль 101 – вузол доріг',       type: 'Інфраструктура', prio: '2', time: '2026-01-01T18:00:00Z' }),
  near('TI-015', 70, 95,  { id: 'PT-2002', name: 'Ціль 102 – переправа (уточн.)', type: 'Переправа',     prio: '1', time: '2026-01-01T18:00:00Z' }),
  near('TI-040', 75, 15,  { id: 'PT-2003', name: 'Ціль 103 – ПУ',                type: 'ПУ',            prio: '2', time: '2026-01-01T18:00:00Z' }),
  near('TI-048', 95, 80,  { id: 'PT-2004', name: 'Ціль 104 – склад',             type: 'Склад',         prio: '3', time: '2026-01-01T18:00:00Z' }),
  near('TI-031', 40, 310, { id: 'PT-2006', name: 'Ціль 106 – ремонтна ділянка',  type: 'Ремонт',        prio: '2', time: '2026-01-01T18:00:00Z' }),
  near('TI-022', 745, 140, { id: 'PT-2005', name: 'Ціль 105 – опорний пункт',    type: 'ОП',            prio: '2', time: '2026-01-01T18:00:00Z' }),
  ...PL_BG, ...filler(14, 5150, 'PL2')
];

const PL3 = [
  near('TI-006', 55, 240, { id: 'PT-2001', name: 'Ціль 101 – вузол доріг',      type: 'Інфраструктура', prio: '1', time: '2026-01-01T21:00:00Z' }),
  near('TI-015', 50, 95,  { id: 'PT-2002', name: 'Ціль 102 – переправа (уточн.)', type: 'Переправа',    prio: '1', time: '2026-01-01T21:00:00Z' }),
  near('TI-048', 95, 80,  { id: 'PT-2004', name: 'Ціль 104 – склад',            type: 'Склад',          prio: '3', time: '2026-01-01T21:00:00Z' }),
  near('TI-031', 40, 310, { id: 'PT-2006', name: 'Ціль 106 – ремонтна ділянка', type: 'Ремонт',         prio: '1', time: '2026-01-01T21:00:00Z' }),
  near('TI-022', 745, 140, { id: 'PT-2005', name: 'Ціль 105 – опорний пункт',   type: 'ОП',             prio: '2', time: '2026-01-01T21:00:00Z' }),
  near('TI-044', 280, 60, { id: 'PT-2007', name: 'Ціль 107 – позиція РЕБ',      type: 'РЕБ',            prio: '1', time: '2026-01-01T21:00:00Z' }),
  ...PL_BG, ...filler(14, 8080, 'PL3')
];

/* ------------------------------------------------------------------ *
 * Writers
 * ------------------------------------------------------------------ */
function writeKML(file, docName, folderName, points) {
  /* A point with nothing to say carries no ExtendedData at all. Writing empty
     fields instead would make every background point differ from its twin in
     a CSV, where an empty cell is simply absent - and the diff would report a
     changed attribute on points nobody touched. */
  const body = points.map((p) => {
    const attrs = p.type || p.qty || p.prio ? `
        <description><![CDATA[Тип: ${p.type || 'не вказано'}<br>Кількість: ${p.qty || p.prio || 'не вказано'}]]></description>
        <ExtendedData>
          <Data name="Тип"><value>${xml(p.type || '')}</value></Data>
          <Data name="${p.prio ? 'Пріоритет' : 'Кількість'}"><value>${xml(p.prio || p.qty || '')}</value></Data>
        </ExtendedData>` : '';
    return `      <Placemark id="${xml(p.id)}">
        <name>${xml(p.name)}</name>${attrs}
        ${p.time ? `<TimeStamp><when>${p.time}</when></TimeStamp>` : ''}
        <Point><coordinates>${p.lon},${p.lat},0</coordinates></Point>
      </Placemark>`;
  }).join('\n');

  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${xml(docName)}</name>
    <description>Тестові дані – вигадані обʼєкти на круглих координатах.</description>
    <Folder>
      <name>${xml(folderName)}</name>
${body}
    </Folder>
  </Document>
</kml>
`;
  writeFileSync(join(OUT, file), kml, 'utf8');
  return kml.length;
}

/** CSV with a single УСК-2000 column, "X, Y" with the zone prefixed in Y. */
function writeCsvUsk(file, points) {
  const head = ['id', 'name', 'coordinates(usk-2000)', 'type', 'qty', 'observation_datetime'];
  const rows = points.map((p) => {
    const u = geo.wgs84ToUsk2000(p.lat, p.lon, 6);
    return [p.id, p.name, Math.round(u.x) + ', ' + Math.round(u.yPrefixed),
            p.type || '', p.qty || '', p.time || ''].map(q).join(',');
  });
  const text = '﻿' + [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/** CSV with a single MGRS column at 1 m precision. */
function writeCsvMgrs(file, points) {
  const head = ['id', 'name', 'mgrs', 'type', 'qty', 'datetime'];
  const rows = points.map((p) =>
    [p.id, p.name, geo.wgs84ToMgrs(p.lat, p.lon, 5), p.type || '', p.qty || '', p.time || '']
      .map(q).join(';'));
  const text = [head.map(q).join(';'), ...rows].join('\n') + '\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/** CSV with Ukrainian lat/lon headers, semicolon delimiter, comma decimals. */
function writeCsvUaLatLon(file, points) {
  const head = ['ID', 'Назва', 'Широта', 'Довгота', 'Тип', 'Пріоритет', 'Дата та час'];
  const rows = points.map((p) =>
    [p.id, p.name, String(p.lat).replace('.', ','), String(p.lon).replace('.', ','),
     p.type || '', p.prio || '', p.time || ''].map(q).join(';'));
  const text = '﻿' + [head.map(q).join(';'), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/** CSV with one combined "lat, lon" column. */
function writeCsvCombined(file, points) {
  const head = ['id', 'name', 'coordinates', 'type', 'priority', 'time'];
  const rows = points.map((p) =>
    [p.id, p.name, p.lat + ', ' + p.lon, p.type || '', p.prio || '', p.time || '']
      .map(q).join(','));
  const text = [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/* POI CSV: WKT point plus a parallel УСК-2000 column, mirroring the shape of a
   a typical C2 export. A few deliberately broken rows exercise the skip report. */
/* APP-6D: 20 цифр. Розклад для своєї наземної позиції -
   10 (версія) 03 (реальність + свій) 10 (набір «наземні підрозділи»)
   0 (наявний) 0 (не штаб, не умовний) 00 (без підсилювача)
   121100 (піхота) 00 00 (без модифікаторів).
   Дельта вимагає `sidc` і `type` у кожному рядку: без них імпорт на шар не
   починається взагалі, і фікстура, яку не можна завантажити назад у Дельту,
   перевіряє лише половину дороги. */
const POI_SIDC = '10031000001211000000';
const POI_TYPE = 'Піхота';

function writePoi(file) {
  /* Населений пункт стоїть окремою колонкою: без нього доповідь каже «за 70 м
     від Клен-3», а з ним - де саме ця точка стоїть. Назви вигадані. */
  const head = ['id', 'name', 'sidc', 'type', 'населений пункт', 'область',
                'coordinates', 'coordinates(usk-2000)', 'mgrs', 'comment'];
  const rows = POI.map((p) => {
    const u = geo.wgs84ToUsk2000(p.lat, p.lon, 6);
    return [p.id, p.name, POI_SIDC, POI_TYPE, p.settlement, p.region,
            'POINT (' + p.lon + ' ' + p.lat + ')',
            Math.round(u.x) + ', ' + Math.round(u.yPrefixed),
            geo.wgs84ToMgrs(p.lat, p.lon, 5), 'тестовий об\'єкт'].map(q).join(',');
  });
  /* Маршрут руху - такий самий рядок, лише з лінією в колонці координат:
     застосунок читає геометрію й по наших об'єктах теж. */
  rows.push([POI_ROUTE.id, POI_ROUTE.name, POI_SIDC, 'Маршрут руху',
             POI_ROUTE.settlement, POI_ROUTE.region,
             'LINESTRING (' + POI_ROUTE.path.map((v) => v.lon + ' ' + v.lat).join(', ') + ')',
             '', '', 'маршрут руху о/с'].map(q).join(','));
  const text = '﻿' + [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/* Зіпсовані рядки живуть ОКРЕМИМ файлом.
 *
 * Імпорт має їх пережити й сказати, чому саме пропустив. У наборі точок
 * інтересу їм не місце: Дельта відхиляє через них файл цілком, а перевіряти
 * пропуск зручніше там, де крім пропусків нічого немає. Обовʼязкові для
 * Дельти поля заповнені: ламається саме координата, а не все підряд. */
function writeBadRows(file) {
  const head = ['id', 'name', 'sidc', 'type', 'населений пункт', 'область',
                'coordinates', 'coordinates(usk-2000)', 'mgrs', 'comment'];
  const rows = [
    ['TI-BAD1', 'Без координат', POI_SIDC, POI_TYPE, '', '', '', '', '', 'порожні координати'],
    ['TI-BAD2', 'Сміття в координатах', POI_SIDC, POI_TYPE, '', '', 'абвгд', '', '', 'нерозбірливо'],
    ['TI-BAD3', 'Поза межами WGS84', POI_SIDC, POI_TYPE, '', '', 'POINT (400 100)', '', '', 'поза діапазоном'],
    ['TI-OK', 'Клен-1', POI_SIDC, POI_TYPE, 'Вербове', 'Харківська область',
     'POINT (' + POI[0].lon + ' ' + POI[0].lat + ')', '', '', 'єдиний придатний рядок']
  ].map((r) => r.map(q).join(','));
  const text = '﻿' + [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}


/* A Delta-shaped export of the same awareness set.
 *
 * The columns are the ones the application reads back: the object uuid, the
 * overlay it lies on, what the object is, when it was seen and when it was last
 * edited, how trustworthy the report is. The uuids are derived from the point
 * id, so the fixture is reproducible and no real object number ever reaches the
 * repository; the overlay is invented for the same reason, and its own number
 * stays unknown on purpose - that is exactly the case the popup asks about.
 */
function fakeUuid(seedText) {
  let h = 2166136261;
  const hex = [];
  for (let i = 0; i < 32; i++) {
    h ^= seedText.charCodeAt(i % seedText.length) + i;
    h = Math.imul(h, 16777619) >>> 0;
    hex.push((h % 16).toString(16));
  }
  const s = hex.join('');
  return [s.slice(0, 8), s.slice(8, 12), '4' + s.slice(13, 16),
          'a' + s.slice(17, 20), s.slice(20, 32)].join('-');
}

const DELTA_SOURCES = ['аеророзвідка (БпЛА)', 'радіоперехоплення', 'доповідь спостерігача'];
const DELTA_RELIABILITY = ['A1', 'B2', 'C3'];

function writeCsvDelta(file, points, overlay) {
  const head = ['app6d type', 'overlay name', 'object id', 'app6d sidc', 'objects count',
                'name', 'status of presence', 'coordinates(mgrs)', 'observation date/time',
                'updating datetime', 'closest settlement', 'comments', 'object creator',
                'object last editor', 'object creation date/time', 'Категорія',
                'Ідентифікація', 'Час виявлення', 'Надійність / достовірність',
                'Тип джерела'];
  const rows = points.map((p, i) => [
    p.type || 'Невизначений обʼєкт',
    overlay,
    fakeUuid(p.id + '|' + overlay),
    'SFGPUCA---'.padEnd(20, '-'),
    '',
    p.name || '',
    'підтверджений',
    geo.wgs84ToMgrs(p.lat, p.lon, 5),
    '01 січня 2026 16:00',
    '01 січня 2026 21:40',
    'умовний населений пункт',
    p.qty ? 'кількість: ' + p.qty : '',
    'оператор-1',
    'оператор-2',
    '01 січня 2026 15:30',
    p.type || '',
    'ворожий',
    '01 січня 2026 ' + String(16 + (i % 6)).padStart(2, '0') + ':' + String((i * 7) % 60).padStart(2, '0'),
    DELTA_RELIABILITY[i % DELTA_RELIABILITY.length],
    DELTA_SOURCES[i % DELTA_SOURCES.length]
  ].map(q).join(','));
  const text = '﻿' + [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/* ------------------------------------------------------------------ *
 * Geometry: lines and areas.
 *
 * A route is not a point, and a mined field is not a dot: the distance that
 * decides is the distance to the nearest metre of them. The fixtures below
 * are built from the points of interest outwards, so the expected answer is
 * known by construction - a line laid 40 m off a node has to be found at
 * 40 m, and a node inside an area has to come back at zero.
 * ------------------------------------------------------------------ */

/** A line whose nearest point stands `offset` metres from a point of interest. */
function lineNear(id, name, poiId, offset, brg, length) {
  const mid = near(poiId, offset, brg);
  const a = dest(mid.lat, mid.lon, length / 2, (brg + 90) % 360);
  const b = dest(mid.lat, mid.lon, length / 2, (brg + 270) % 360);
  return { id, name, kind: 'line',
           path: [a, mid, b].map((v) => ({ lat: r6(v.lat), lon: r6(v.lon) })),
           lat: r6(mid.lat), lon: r6(mid.lon) };
}

/** A square area of `half` metres around a centre offset from a POI. */
function areaNear(id, name, poiId, offset, brg, half) {
  const c = offset ? near(poiId, offset, brg) : poi(poiId);
  const corners = [45, 135, 225, 315].map((b) => dest(c.lat, c.lon, half * Math.SQRT2, b));
  const path = corners.map((v) => ({ lat: r6(v.lat), lon: r6(v.lon) }));
  path.push({ lat: path[0].lat, lon: path[0].lon });   // замкнене кільце
  return { id, name, kind: 'area', path, lat: r6(c.lat), lon: r6(c.lon) };
}

const wkt = (g) => (g.kind === 'area' ? 'POLYGON ((' : 'LINESTRING (') +
  g.path.map((v) => v.lon + ' ' + v.lat).join(', ') + (g.kind === 'area' ? '))' : ')');
const mgrsList = (g) => g.path.map((v) => geo.wgs84ToMgrs(v.lat, v.lon, 5)).join('; ');

/* ------------------------------------------------------------------ *
 * НАШ маршрут - точка інтересу, яка є лінією.
 *
 * Підрозділ ходить не між двома крапками: маршрут руху - це лінія, і
 * питання «що з ворожого до неї близько» стосується всієї лінії. Набір
 * точок інтересу містить один такий маршрут, а мінування - рубіж, що
 * його перетинає, і ділянку, у яку маршрут заходить.
 * ------------------------------------------------------------------ */
const POI_ROUTE = (() => {
  const a = poi('TI-012'), b = poi('TI-013');     // два сусідні вузли ґратки
  const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
  return {
    id: 'TI-R01', name: 'Маршрут-1', settlement: a.settlement, region: a.region,
    path: [{ lat: a.lat, lon: a.lon }, { lat: r6(mid.lat), lon: r6(mid.lon) },
           { lat: b.lat, lon: b.lon }],
    lat: r6(mid.lat), lon: r6(mid.lon)
  };
})();

/**
 * Об'єкт на заданій відстані ВІД НАШОГО МАРШРУТУ.
 *
 * Маршрут іде зі сходу на захід, тож точка за `dist` метрів на північ від
 * його середини лежить рівно за `dist` метрів від самої лінії - і це видно
 * без обчислень, коли фікстуру читають очима.
 */
function nearRoute(id, name, dist, extra) {
  const mid = POI_ROUTE.path[1];
  const d = dest(mid.lat, mid.lon, dist, 0);
  return Object.assign({ id, name, lat: r6(d.lat), lon: r6(d.lon) }, extra);
}

/** Рубіж поперек нашого маршруту: відстань нуль, бо вони перетинаються. */
function crossRoute(id, name) {
  const mid = POI_ROUTE.path[1];
  const a = dest(mid.lat, mid.lon, 600, 0);
  const b = dest(mid.lat, mid.lon, 600, 180);
  return { id, name, kind: 'line',
           path: [{ lat: r6(a.lat), lon: r6(a.lon) }, { lat: r6(b.lat), lon: r6(b.lon) }],
           lat: r6(mid.lat), lon: r6(mid.lon) };
}

/* Два набори мінування: свіжий і той, що був учора. Вони навмисно різні -
   у старішому немає лінії та є ділянка в іншому місці, - щоб перемикач
   «рахувати по всіх наборах» давав видимо інше число. */
const MINE1 = [
  areaNear('MIN-A1', 'Умовна ділянка А', 'TI-001', 0, 0, 300),
  areaNear('MIN-A2', 'Умовна ділянка Б', 'TI-030', 260, 90, 150),
  lineNear('MIN-L1', 'Умовний рубіж', 'TI-007', 40, 270, 2400),
  /* Рубіж, що перетинає НАШ маршрут. Без нього в наборі не було збігу
     «мінування проти маршруту руху» - того самого, заради якого лінії
     взагалі читаються. */
  crossRoute('MIN-L2', 'Умовний рубіж 2')
];
const MINE2 = [
  areaNear('MIN-A1', 'Умовна ділянка А', 'TI-001', 0, 0, 300),
  areaNear('MIN-A3', 'Умовна ділянка В', 'TI-028', 70, 180, 120)
];

/* Маршрути в обізнаності: те саме, але координати списком MGRS через крапку
   з комою - саме так їх пише вивантаження. */
/* Маркер за 60 м від нашого маршруту: саме той випадок, заради якого
   маршрут і читається лінією. До найближчої точки інтересу він далеко, тож
   без геометрії маршруту збігу не було б узагалі. */
const AW_NEAR_ROUTE = nearRoute('AW-R60', 'Спостерігач', 60, { type: 'Спостереження' });

/* Ворожа лінія, що йде за 80 м паралельно НАШОМУ маршруту. Без неї файл
   ворожих ліній показував лише збіги з точками, і загрозу маршруту в ньому
   не було видно - саме про це й питають, коли вантажать цей файл. */
const AWR_ALONG_ROUTE = (() => {
  const a = dest(POI_ROUTE.path[0].lat, POI_ROUTE.path[0].lon, 80, 180);
  const b = dest(POI_ROUTE.path[2].lat, POI_ROUTE.path[2].lon, 80, 180);
  return { id: 'AWR-3', name: 'Умовна лінія вздовж маршруту', kind: 'line',
           path: [{ lat: r6(a.lat), lon: r6(a.lon) },
                  { lat: r6(b.lat), lon: r6(b.lon) }],
           lat: r6((a.lat + b.lat) / 2), lon: r6((a.lon + b.lon) / 2) };
})();

const AW_ROUTES = [
  lineNear('AWR-1', 'Умовний маршрут', 'TI-003', 65, 0, 3000),
  lineNear('AWR-2', 'Умовний маршрут 2', 'TI-029', 85, 180, 1800),
  AWR_ALONG_ROUTE
];

/** CSV with a WKT geometry column - lines and areas as whole objects. */
function writeCsvWkt(file, items) {
  const head = ['id', 'name', 'coordinates', 'type', 'observation_datetime'];
  const rows = items.map((g) =>
    [g.id, g.name, wkt(g), g.kind === 'area' ? 'ділянка' : 'лінія', ''].map(q).join(','));
  const text = '﻿' + [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/** CSV with geometry as a semicolon-separated list of MGRS squares. */
function writeCsvMgrsPath(file, items) {
  const head = ['id', 'name', 'coordinates(mgrs)', 'type', 'observation_datetime'];
  const rows = items.map((g) =>
    [g.id, g.name, mgrsList(g), g.kind === 'area' ? 'ділянка' : 'лінія', ''].map(q).join(','));
  const text = '﻿' + [head.map(q).join(','), ...rows].join('\r\n') + '\r\n';
  writeFileSync(join(OUT, file), text, 'utf8');
  return text.length;
}

/* ------------------------------------------------------------------ *
 * Emit
 * ------------------------------------------------------------------ */
const written = [];
written.push(['тест-обізнаність 16.26 01.01.26.kml',
  writeKML('тест-обізнаність 16.26 01.01.26.kml', 'тест-обізнаність 16.26 01.01.26', 'Умовний район', AW1), AW1.length, 'KML / WGS84']);
written.push(['тест-обізнаність 18.27 01.01.26.csv',
  writeCsvUsk('тест-обізнаність 18.27 01.01.26.csv', AW2), AW2.length, 'CSV / УСК-2000']);
written.push(['тест-обізнаність 21.46 01.01.26.csv',
  writeCsvMgrs('тест-обізнаність 21.46 01.01.26.csv', AW3), AW3.length, 'CSV / MGRS']);

written.push(['тест-обізнаність Дельта 01.01.26.csv',
  writeCsvDelta('тест-обізнаність Дельта 01.01.26.csv', AW3, 'Умовний шар розвідки'), AW3.length, 'CSV / вивантаження Дельти']);

written.push(['тест-планові 16.00 01.01.26.kml',
  writeKML('тест-планові 16.00 01.01.26.kml', 'тест-планові 16.00 01.01.26', 'Умовний район', PL1), PL1.length, 'KML / WGS84']);
written.push(['тест-планові 18.00 01.01.26.csv',
  writeCsvUaLatLon('тест-планові 18.00 01.01.26.csv', PL2), PL2.length, 'CSV / широта;довгота (кома)']);
written.push(['тест-планові 21.00 01.01.26.csv',
  writeCsvCombined('тест-планові 21.00 01.01.26.csv', PL3), PL3.length, 'CSV / "lat, lon"']);

written.push(['тест-мінування 09.00 01.01.26.csv',
  writeCsvWkt('тест-мінування 09.00 01.01.26.csv', MINE1), MINE1.length, 'CSV / WKT, ділянки й лінія']);
written.push(['тест-мінування 08.00 31.12.25.csv',
  writeCsvMgrsPath('тест-мінування 08.00 31.12.25.csv', MINE2), MINE2.length, 'CSV / MGRS списком']);
written.push(['тест-обізнаність лінії ворога 01.01.26.csv',
  writeCsvMgrsPath('тест-обізнаність лінії ворога 01.01.26.csv', AW_ROUTES), AW_ROUTES.length, 'CSV / MGRS списком, лінії']);
written.push(['тест-обізнаність біля маршруту 01.01.26.csv',
  writeCsvCombined('тест-обізнаність біля маршруту 01.01.26.csv', [AW_NEAR_ROUTE]), 1,
  'CSV / один маркер за 60 м від нашого маршруту']);

written.push(['тест-точки інтересу 01.01.26.csv', writePoi('тест-точки інтересу 01.01.26.csv'), POI.length + 1, 'CSV / WKT + УСК-2000 + MGRS, з маршрутом']);
written.push(['тест-зіпсовані рядки 01.01.26.csv',
  writeBadRows('тест-зіпсовані рядки 01.01.26.csv'), 4, 'CSV / 3 рядки мають пропаснути']);

console.log('testdata/');
for (const [f, bytes, n, kind] of written) {
  console.log('  ' + f.padEnd(44) + String(n).padStart(4) + ' точок  ' + kind);
}

/* ------------------------------------------------------------------ *
 * Expected results, printed so the manual check has a reference.
 * ------------------------------------------------------------------ */
console.log('\nОчікувані збіги (радіус 100 м, обізнаність):');
for (const set of [['16.26', AW1], ['18.27', AW2], ['21.46', AW3]]) {
  const hits = [];
  for (const p of POI) {
    for (const a of set[1]) {
      const d = geo.haversine(p.lat, p.lon, a.lat, a.lon);
      if (d <= 100) hits.push(p.id + '←' + a.id + ' ' + Math.round(d) + 'м');
    }
  }
  console.log('  ' + set[0] + ': ' + (hits.join(', ') || 'немає'));
}
console.log('\nОчікувані збіги (радіус 100 м, геометрія):');
const OURS = POI.map((p) => ({ id: p.id, lat: p.lat, lon: p.lon }))
  .concat([{ id: POI_ROUTE.id, lat: POI_ROUTE.lat, lon: POI_ROUTE.lon,
             geom: { kind: 'line', path: POI_ROUTE.path } }]);
for (const set of [['мінування 09.00', MINE1], ['мінування 08.00', MINE2],
                   ['лінії ворога', AW_ROUTES],
                   ['біля маршруту', [AW_NEAR_ROUTE]]]) {
  const hits = [];
  const layer = {};
  layer.x = set[1].map((g) => ({ id: g.id, lat: g.lat, lon: g.lon,
                                 geom: { kind: g.kind, path: g.path } }));
  const res = matcher.match(OURS, layer, 100);
  for (const e of res.byPoi) {
    for (const m of e.matches) {
      hits.push(e.poi.id + '←' + m.point.id + ' ' +
                (m.inside ? 'усередині' : Math.round(m.dist) + 'м'));
    }
  }
  console.log('  ' + set[0] + ': ' + (hits.join(', ') || 'немає'));
}

/* ------------------------------------------------------------------ *
 * Маршрути й переправи у власному форматі, і набір даних без них.
 *
 * Час і номери сталі: фікстура, що міняється від самого запуску генератора,
 * засмічує історію змін. Другий файл - набір, який писала 1.14.1, коли
 * маршрути до набору ще не входили: нова збірка має його відкрити й не
 * стерти поточних маршрутів.
 * ------------------------------------------------------------------ */
const AT = Date.UTC(2026, 0, 1, 9, 0, 0);
const testRoute = (id, name, pts) => ({
  id, name, check: true, createdAt: AT, fields: {},
  points: pts.map(([lat, lon]) => ({ kind: 'anchor', lat, lon, name: '' }))
});
const testCrossing = (id, name, state, lat, lon) => ({ id, name, lat, lon, state, note: '' });
writeFileSync(join(OUT, 'test-marshruty.json'), globalThis.EA.routes.exportJson([
  testRoute('rt-test-1', 'Маршрут-Т1', [[49.49, 36.46], [49.49, 36.53], [49.47, 36.58]]),
  testRoute('rt-test-2', 'Маршрут-Т2',
            [[49.35, 36.25], [49.30036, 36.2], [49.35, 36.15], [49.40067, 36.2]])
], [
  testCrossing('cx-test-1', 'Переправа-1', 'ok', 49.48, 36.45),
  testCrossing('cx-test-2', 'Переправа-2', 'limited', 49.485, 36.55),
  testCrossing('cx-test-3', 'Переправа-3', 'closed', 49.49, 36.49)
]) + '\n', 'utf8');

{
  const points = POI.slice(0, 2).map((p) => ({
    id: p.id, name: p.name, lat: p.lat, lon: p.lon,
    settlement: p.settlement, desc: '', time: null, extra: {}
  }));
  const rec = {
    category: 'poi', fileName: 'дві точки.csv', sourceUrl: null, fileSize: 200,
    fileType: 'CSV', sourceTime: null, importedAt: AT, pointCount: points.length,
    hash: '0'.repeat(64), skippedCount: 0, duplicateCount: 0, meta: {}, points
  };
  globalThis.EA.gazetteer.clear();
  const env = JSON.parse(await globalThis.EA.bundle.toText({ poi: rec, files: { poi: [rec] } }));
  env.createdAt = new Date(AT).toISOString();
  env.app = '1.14.1';
  if (env.data.routes || env.data.crossings) {
    delete env.data.routes; delete env.data.crossings;
    delete env.counts.routes; delete env.counts.crossings;
  }
  writeFileSync(join(OUT, 'test-nabir-bez-marshrutiv.json'),
                JSON.stringify(env, null, 2) + '\n', 'utf8');
}
console.log('\nМаршрути: test-marshruty.json; старий набір даних: test-nabir-bez-marshrutiv.json');

/* Наш маршрут - окремим рядком, бо саме його шукають у фікстурі. */
console.log('\nНаш маршрут ' + POI_ROUTE.id + ' «' + POI_ROUTE.name + '» (у наборі точок інтересу):');
console.log('  ' + POI_ROUTE.path.map((v) => v.lat + ', ' + v.lon).join('  ->  '));
console.log('  поруч із ним: ' + AW_NEAR_ROUTE.id + ' за 60 м («біля маршруту»), ' +
            AWR_ALONG_ROUTE.id + ' за 80 м вздовж («лінії ворога»), ' +
            'MIN-L2 перетинає його («мінування 09.00»)');

console.log('\nОчікувані збіги (радіус 100 м, планові цілі):');
for (const set of [['16.00', PL1], ['18.00', PL2], ['21.00', PL3]]) {
  const hits = [];
  for (const p of POI) {
    for (const a of set[1]) {
      const d = geo.haversine(p.lat, p.lon, a.lat, a.lon);
      if (d <= 100) hits.push(p.id + '←' + a.id + ' ' + Math.round(d) + 'м');
    }
  }
  console.log('  ' + set[0] + ': ' + (hits.join(', ') || 'немає'));
}
