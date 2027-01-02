/* =============================================================================
 * Temporary unit-test harness for Enemy Awareness.
 * Run:  node tests/unit.mjs
 * Not part of the shipped artefact – the deliverable is enemy-awareness.html.
 * ========================================================================== */
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
// KML parsing needs a DOMParser. Node has none, so an XML implementation is
// used when one happens to be installed; otherwise the KML suites are skipped
// here and covered by the browser runner, which has the real DOMParser.
let DOMParserImpl = null;
try {
  DOMParserImpl = createRequire(import.meta.url)('@xmldom/xmldom').DOMParser;
} catch {
  try { DOMParserImpl = createRequire(process.cwd() + '/package.json')('@xmldom/xmldom').DOMParser; }
  catch { /* not installed: KML suites report themselves as skipped */ }
}
if (DOMParserImpl) globalThis.DOMParser = DOMParserImpl;
const HAS_DOM = !!DOMParserImpl;

// Load the production modules exactly as the browser will.
const reqLocal = createRequire(import.meta.url);
reqLocal(join(ROOT, 'src/const.js'));
reqLocal(join(ROOT, 'src/geo.js'));
reqLocal(join(ROOT, 'src/zip.js'));
reqLocal(join(ROOT, 'src/delta.js'));
reqLocal(join(ROOT, 'src/parsers.js'));
reqLocal(join(ROOT, 'src/analysis.js'));
reqLocal(join(ROOT, 'src/report.js'));
reqLocal(join(ROOT, 'src/gazetteer.js'));
/* Файл даних вантажиться тут не для повноти: збирачі JS не розбирають,
   і назва з неекранованим апострофом склалася б у деліверабл, який
   просто не стартує. Тести - єдине місце, де це видно до здачі. */
reqLocal(join(ROOT, 'src/integrity.js'));
reqLocal(join(ROOT, 'src/changelog.js'));
reqLocal(join(ROOT, 'src/vault.js'));
reqLocal(join(ROOT, 'src/icons-vendor.js'));
reqLocal(join(ROOT, 'src/bundle.js'));
reqLocal(join(ROOT, 'src/store.js'));
reqLocal(join(ROOT, 'src/roads-data.js'));
reqLocal(join(ROOT, 'src/roads.js'));
reqLocal(join(ROOT, 'src/routes.js'));
const { geo, zip, parsers, matcher, differ, report, gazetteer, integrity, delta } = globalThis.EA;
const routes = globalThis.EA.routes;
const roads = globalThis.EA.roads;

/* ------------------------------ tiny runner ------------------------------ */
let passed = 0, failed = 0, group = '';
const fails = [];
// Tests run in declaration order; `it` accepts sync or async bodies.
let chain = Promise.resolve();
function describe(name, fn) {
  const label = name;
  chain = chain.then(() => { group = label; console.log('\n\u2022 ' + label); });
  group = label;
  fn();
}
function it(name, fn) {
  const label = name, owner = group;
  chain = chain.then(async () => {
    try { await fn(); passed++; console.log('    \u2713 ' + label); }
    catch (e) {
      failed++;
      fails.push(owner + ' / ' + label + ': ' + e.message);
      console.log('    \u2717 ' + label + '\n        ' + e.message);
    }
  });
}
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg ? msg + ': ' : '') + 'очікувалось ' + JSON.stringify(b) + ', отримано ' + JSON.stringify(a));
}
function near2(a, b, tol, msg) { return near(a, b, tol, msg); }
function near(a, b, tol, msg) {
  if (!(Math.abs(a - b) <= tol)) throw new Error((msg ? msg + ': ' : '') + a + ' != ' + b + ' (допуск ' + tol + ')');
}
function ok(v, msg) { if (!v) throw new Error(msg || 'очікувалось істинне значення'); }

/** SHA-256 of raw bytes, hex - the reference the suite checks against. */
async function sha256OfBytes(bytes) {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ================================ haversine ============================== */
describe('geo.haversine', () => {
  it('нульова відстань для тієї самої точки', () => {
    eq(geo.haversine(49, 37, 49, 37), 0);
  });
  it('1 градус широти ≈ 111.19 км', () => {
    near(geo.haversine(49, 37, 50, 37), 111194.9, 60);
  });
  it('симетрична', () => {
    const a = geo.haversine(48.9, 37.8, 49.1, 38.2);
    const b = geo.haversine(49.1, 38.2, 48.9, 37.8);
    near(a, b, 1e-9);
  });
  it('малі відстані збігаються з плоскою апроксимацією (<0.5%)', () => {
    const lat = 48.99, lon = 37.80;
    const dLat = 100 / 111194.9;                         // ~100 м на північ
    const d = geo.haversine(lat, lon, lat + dLat, lon);
    near(d, 100, 0.5);
  });
  it('100 м на схід на широті 49', () => {
    const lat = 49, lon = 37.8;
    const dLon = 100 / (111320 * Math.cos(lat * Math.PI / 180));
    near(geo.haversine(lat, lon, lat, lon + dLon), 100, 0.6);
  });
  it('антиподи ≈ половина кола', () => {
    near(geo.haversine(0, 0, 0, 180), Math.PI * geo.EARTH_R, 1);
  });
  it('перетин 180-го меридіана рахується коротким шляхом', () => {
    near(geo.haversine(0, 179.999, 0, -179.999), 222.4, 5);
  });
});

/* ================================ bearing ================================ */
describe('geo.bearing', () => {
  it('на північ = 0°', () => near(geo.bearing(49, 37, 50, 37), 0, 1e-6));
  it('на південь = 180°', () => near(geo.bearing(49, 37, 48, 37), 180, 1e-6));
  it('на схід ≈ 90°', () => near(geo.bearing(0, 37, 0, 38), 90, 1e-6));
  it('на захід ≈ 270°', () => near(geo.bearing(0, 37, 0, 36), 270, 1e-6));
  it('завжди в межах [0,360)', () => {
    for (let i = 0; i < 360; i += 7) {
      const r = i * Math.PI / 180;
      const b = geo.bearing(49, 37, 49 + 0.01 * Math.cos(r), 37 + 0.01 * Math.sin(r));
      ok(b >= 0 && b < 360, 'азимут ' + b);
    }
  });
  it('зворотний азимут відрізняється на ~180° (мала відстань)', () => {
    const f = geo.bearing(49.00, 37.00, 49.01, 37.01);
    const b = geo.bearing(49.01, 37.01, 49.00, 37.00);
    near(Math.abs(f - b), 180, 0.1);
  });
});

/* =========================== coordinate systems ========================== */
describe('geo – УСК-2000, контрольні значення', () => {
  // Synthetic round anchors, no operational meaning. They pin the projection
  // and the datum parameters: change USK2000_TO_WGS84 and these fail.
  const control = [
    [49.0, 38.0, 5430209, 7426938],
    [50.5, 30.5, 5599559, 6322751],
    [48.0, 24.0, 5322902, 5276252]
  ];
  control.forEach(([lat, lon, X, Y], i) => {
    it('контрольна точка ' + (i + 1) + ' – розбіжність < 1 м', () => {
      const u = geo.wgs84ToUsk2000(lat, lon, 6);
      near(Math.round(u.x), X, 1, 'X');
      near(Math.round(u.yPrefixed), Y, 1, 'Y');
    });
  });
  it('зворотне перетворення повертає вихідні градуси', () => {
    const r = geo.usk2000ToWgs84(5430209, 7426938, null, 6);
    near(r.lat, 49.0, 2e-5);
    near(r.lon, 38.0, 2e-5);
  });
});

describe('geo – round-trip по сітці України', () => {
  const grid = [];
  for (let lat = 44.5; lat <= 52.0; lat += 0.5) {
    for (let lon = 22.5; lon <= 40.0; lon += 0.5) grid.push([lat, lon]);
  }
  it('УСК-2000 round-trip < 1 см (' + grid.length + ' точок, 6° зони)', () => {
    let worst = 0, at = null;
    for (const [lat, lon] of grid) {
      const u = geo.wgs84ToUsk2000(lat, lon, 6);
      const b = geo.usk2000ToWgs84(u.x, u.yPrefixed, null, 6);
      const d = geo.haversine(lat, lon, b.lat, b.lon);
      if (d > worst) { worst = d; at = [lat, lon]; }
    }
    ok(worst < 0.01, 'найгірше ' + worst.toFixed(5) + ' м у ' + JSON.stringify(at));
  });
  it('УСК-2000 round-trip < 1 см (3° зони)', () => {
    let worst = 0;
    for (const [lat, lon] of grid) {
      const u = geo.wgs84ToUsk2000(lat, lon, 3);
      const b = geo.usk2000ToWgs84(u.x, u.yPrefixed, null, 3);
      worst = Math.max(worst, geo.haversine(lat, lon, b.lat, b.lon));
    }
    ok(worst < 0.01, 'найгірше ' + worst.toFixed(5) + ' м');
  });
  it('UTM round-trip < 1 мм', () => {
    let worst = 0;
    for (const [lat, lon] of grid) {
      const u = geo.wgs84ToUtm(lat, lon);
      const b = geo.utmToWgs84(u.zone, u.easting, u.northing, u.southern);
      worst = Math.max(worst, geo.haversine(lat, lon, b.lat, b.lon));
    }
    ok(worst < 0.001, 'найгірше ' + worst.toFixed(6) + ' м');
  });
  it('MGRS round-trip (1 м) < 1.5 м – межа дискретизації формату', () => {
    let worst = 0, at = null;
    for (const [lat, lon] of grid) {
      const s = geo.wgs84ToMgrs(lat, lon, 5);
      ok(s, 'MGRS не сформовано для ' + lat + ',' + lon);
      const b = geo.mgrsToWgs84(s);
      ok(b, 'MGRS не розібрано: ' + s);
      const d = geo.haversine(lat, lon, b.lat, b.lon);
      if (d > worst) { worst = d; at = s; }
    }
    ok(worst < 1.5, 'найгірше ' + worst.toFixed(3) + ' м у ' + at);
  });
  it('зони UTM для України – 34..37', () => {
    const zones = new Set(grid.map(([lat, lon]) => geo.wgs84ToUtm(lat, lon).zone));
    for (const z of zones) ok(z >= 34 && z <= 37, 'несподівана зона ' + z);
  });
  it('смуги UTM для України – T, U, V', () => {
    const bands = new Set(grid.map(([lat, lon]) => geo.utmBand(lat)));
    for (const b of bands) ok('TUV'.includes(b), 'несподівана смуга ' + b);
  });
});

describe('geo.MGRS', () => {
  it('точність зберігається', () => {
    for (let p = 1; p <= 5; p++) {
      const s = geo.wgs84ToMgrs(49.1234567, 38.1234567, p);
      eq(geo.parseMgrs(s).precision, p, 'точність ' + p);
    }
  });
  it('розбирає варіант без пробілів', () => {
    const a = geo.parseMgrs('37U DQ 36046 41549');
    const b = geo.parseMgrs('37UDQ3604641549');
    near(a.lat, b.lat, 1e-9);
    near(a.lon, b.lon, 1e-9);
  });
  it('приклад із ТЗ «37U CS 12345 67890»', () => {
    const r = geo.parseMgrs('37U CS 12345 67890');
    ok(r, 'не розібрано');
    ok(r.lat > 44 && r.lat < 53, 'широта поза Україною: ' + r.lat);
  });
  it('точність 1 знак = комірка 10 км', () => {
    const r = geo.parseMgrs('37U DQ 2 2');
    eq(r.precision, 1);
  });
  it('відхиляє літери I та O', () => {
    eq(geo.parseMgrs('37U IQ 12345 67890'), null);
    eq(geo.parseMgrs('37U DO 12345 67890'), null);
  });
  it('відхиляє непарну кількість цифр', () => {
    eq(geo.parseMgrs('37U DQ 12345 6789'), null);
  });
  it('відхиляє звичайні координати', () => {
    eq(geo.parseMgrs('49.123456, 37.654321'), null);
  });
  it('коректний біля межі зон 36/37 (36°E)', () => {
    for (const lon of [35.98, 35.999, 36.0, 36.001, 36.02]) {
      const s = geo.wgs84ToMgrs(49.0, lon, 5);
      const b = geo.mgrsToWgs84(s);
      near(geo.haversine(49.0, lon, b.lat, b.lon), 0, 1.5, 'lon=' + lon);
    }
  });
  it('коректний біля межі смуг T/U (48°N)', () => {
    for (const lat of [47.98, 47.999, 48.0, 48.001, 48.02]) {
      const s = geo.wgs84ToMgrs(lat, 37.5, 5);
      const b = geo.mgrsToWgs84(s);
      near(geo.haversine(lat, 37.5, b.lat, b.lon), 0, 1.5, 'lat=' + lat);
    }
  });
});

describe('geo.parseCoordString – автовизначення формату', () => {
  const c = (s, o) => geo.parseCoordString(s, o);
  it('WGS84 DD', () => {
    const r = c('49.123456, 37.654321');
    eq(r.format, 'WGS84'); near(r.lat, 49.123456, 1e-9); near(r.lon, 37.654321, 1e-9);
  });
  it('WGS84 DD з комою як десятковим роздільником', () => {
    const r = c('49,123456 37,654321');
    near(r.lat, 49.123456, 1e-9); near(r.lon, 37.654321, 1e-9);
  });
  it('DMS із символами градусів', () => {
    const r = c('49°07\'24.4"N 37°39\'15.6"E');
    near(r.lat, 49 + 7 / 60 + 24.4 / 3600, 1e-6);
    near(r.lon, 37 + 39 / 60 + 15.6 / 3600, 1e-6);
  });
  it('DM з префіксом півкулі', () => {
    const r = c('N49 07.407 E037 39.259');
    near(r.lat, 49 + 7.407 / 60, 1e-6);
    near(r.lon, 37 + 39.259 / 60, 1e-6);
  });
  it('південна/західна півкулі', () => {
    const r = c('S49 07.407 W037 39.259');
    ok(r.lat < 0 && r.lon < 0, 'знаки півкуль: ' + JSON.stringify(r));
  });
  it('MGRS', () => eq(c('37U DQ 36046 41549').format, 'MGRS'));
  it('УСК-2000 із префіксом зони', () => {
    const r = c('5443827, 7436130');
    eq(r.format, 'USK2000');
    near(r.lat, 49.1234567, 2e-5); near(r.lon, 38.1234567, 2e-5);
  });
  it('УСК-2000 без префікса – зона з налаштувань', () => {
    const r = c('5443827, 436130', { defaultUskZone: 7 });
    eq(r.format, 'USK2000');
    near(r.lat, 49.1234567, 2e-5);
  });
  it('WKT POINT (lon lat)', () => {
    const r = c('POINT (38.1234567 49.1234567)');
    near(r.lat, 49.1234567, 1e-9); near(r.lon, 38.1234567, 1e-9);
  });
  it('міняє місцями пару, якщо перше число не може бути широтою', () => {
    const r = c('137.5, 45.2');
    near(r.lat, 45.2, 1e-9); near(r.lon, 137.5, 1e-9);
  });
  it('відхиляє порожні та сміттєві рядки', () => {
    eq(c(''), null); eq(c('   '), null); eq(c(null), null);
    eq(c('немає координат'), null); eq(c('abc, def'), null);
  });
  it('відхиляє координати поза межами WGS84', () => {
    eq(c('95.0, 200.0'), null);
    eq(c('49.0, 200.0'), null);
    // 95 не може бути широтою, але може бути довготою – пара міняється місцями
    near(c('95.0, 37.0').lon, 95.0, 1e-9);
    // …якщо перестановку не заборонено явним мапінгом колонок
    eq(c('95.0, 37.0', { noSwap: true }), null);
  });
  it('WKT LINESTRING – береться перша вершина', () => {
    const r = c('LINESTRING (38.1 49.1, 38.1 49.2)');
    near(r.lat, 49.1, 1e-9); near(r.lon, 38.1, 1e-9);
  });
  it('відхиляє «нульовий острів»', () => eq(c('0, 0'), null));
});

describe('geo.formatAll', () => {
  it('віддає всі три системи', () => {
    const f = geo.formatAll(49.1234567, 38.1234567, { mgrsPrecision: 5 });
    eq(f.dd, '49.123457, 38.123457');
    ok(/^\d+°\d+'[\d.]+"N \d+°\d+'[\d.]+"E$/.test(f.dms), 'DMS: ' + f.dms);
    ok(/^37U DQ \d{5} \d{5}$/.test(f.mgrs), 'MGRS: ' + f.mgrs);
    ok(/^5443\d{3}, 7436\d{3}$/.test(f.usk), 'УСК: ' + f.usk);
  });
  it('DMS не дає 60 секунд при округленні', () => {
    const s = geo.formatDMS(49.0 - 1e-9, 37.0 - 1e-9);
    ok(!/60\.00"/.test(s), s);
  });
});

/* ============================== spatial hash ============================= */
describe('geo.SpatialHash', () => {
  const mk = (lat, lon, id) => ({ lat, lon, id });
  it('порожня сітка не знаходить нічого', () => {
    eq(new geo.SpatialHash(200).query(49, 37, 200).length, 0);
  });
  it('знаходить точку в радіусі та відкидає поза ним', () => {
    const h = new geo.SpatialHash(200);
    const dLat = 1 / 111194.9;
    h.insert(mk(49 + 150 * dLat, 37, 'in'));
    h.insert(mk(49 + 400 * dLat, 37, 'out'));
    const r = h.query(49, 37, 200);
    eq(r.length, 1); eq(r[0].item.id, 'in');
  });
  it('результати відсортовані за відстанню', () => {
    const h = new geo.SpatialHash(500);
    const dLat = 1 / 111194.9;
    [420, 80, 310, 15].forEach((d, i) => h.insert(mk(49 + d * dLat, 37, 'p' + i)));
    const r = h.query(49, 37, 500);
    eq(r.length, 4);
    for (let i = 1; i < r.length; i++) ok(r[i].dist >= r[i - 1].dist, 'не відсортовано');
  });
  it('знаходить точки за межею комірки (сусідні комірки)', () => {
    // A point just across a cell boundary must still be found.
    const h = new geo.SpatialHash(100);
    const dLat = 1 / 111194.9;
    for (let d = 0; d <= 100; d += 3) h.insert(mk(49 + d * dLat, 37, 'd' + d));
    const r = h.query(49, 37, 100);
    eq(r.length, 34);
  });
  it('збігається з наївним O(n·m) перебором на випадкових даних', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pts = [];
    for (let i = 0; i < 3000; i++) pts.push(mk(48.8 + rnd() * 0.4, 37.5 + rnd() * 0.6, i));
    const R = 250;
    const h = new geo.SpatialHash(R).insertAll(pts);
    for (let q = 0; q < 40; q++) {
      const qlat = 48.8 + rnd() * 0.4, qlon = 37.5 + rnd() * 0.6;
      const naive = pts.filter(p => geo.haversine(qlat, qlon, p.lat, p.lon) <= R)
                       .map(p => p.id).sort((a, b) => a - b);
      const fast = h.query(qlat, qlon, R).map(x => x.item.id).sort((a, b) => a - b);
      eq(JSON.stringify(fast), JSON.stringify(naive), 'запит ' + q);
    }
  });
  it('перевіряє суттєво менше кандидатів, ніж повний перебір', () => {
    let seed = 777;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pts = [];
    for (let i = 0; i < 20000; i++) pts.push(mk(48.5 + rnd(), 37.0 + rnd(), i));
    const h = new geo.SpatialHash(200).insertAll(pts);
    const cand = h.candidates(49.0, 37.5).length;
    ok(cand < 20000 * 0.02, 'кандидатів ' + cand + ' із 20000');
  });
});

/* ================================== CSV ================================= */
describe('parsers.parseCSV', () => {
  const P = parsers.parseCSV;
  it('кома як роздільник', () => {
    const r = P('a,b\n1,2\n');
    eq(r.delimiter, ','); eq(r.headers.join('|'), 'a|b'); eq(r.rows.length, 1);
  });
  it('крапка з комою', () => eq(P('a;b;c\n1;2;3\n').delimiter, ';'));
  it('табуляція', () => eq(P('a\tb\tc\n1\t2\t3\n').delimiter, '\t'));
  it('BOM прибирається з першого заголовка', () => {
    eq(P('\uFEFFlat,lon\n49,37\n').headers[0], 'lat');
  });
  it('CRLF', () => {
    const r = P('a,b\r\n1,2\r\n3,4\r\n');
    eq(r.rows.length, 2); eq(r.rows[1][1], '4');
  });
  it('лапки з роздільником усередині', () => {
    const r = P('a,b\n"1,5",2\n');
    eq(r.rows[0][0], '1,5'); eq(r.rows[0][1], '2');
  });
  it('екрановані лапки ""', () => {
    eq(P('a\n"він сказав ""так"""\n').rows[0][0], 'він сказав "так"');
  });
  it('перенос рядка всередині лапок', () => {
    const r = P('a,b\n"рядок1\nрядок2",x\n');
    eq(r.rows.length, 1); eq(r.rows[0][0], 'рядок1\nрядок2');
  });
  it('порожні рядки ігноруються', () => {
    eq(P('a,b\n1,2\n\n\n3,4\n').rows.length, 2);
  });
  it('порожні поля зберігаються', () => {
    const r = P('a,b,c\n1,,3\n');
    eq(r.rows[0][1], ''); eq(r.rows[0].length, 3);
  });
  it('рваний рядок доповнюється і потрапляє у звіт, а не валить імпорт', () => {
    const r = P('a,b,c\n1,2\n4,5,6\n');
    eq(r.rows.length, 2);
    eq(r.rows[0].length, 3);
    eq(r.errors.length, 1);
  });
  it('останній рядок без переносу', () => eq(P('a,b\n1,2').rows.length, 1));
  it('порожній файл не падає', () => {
    const r = P('');
    eq(r.rows.length, 0); ok(r.errors.length > 0);
  });
  it('лише заголовок', () => eq(P('lat,lon\n').rows.length, 0));
  it('одна колонка не ламає автодетект', () => {
    const r = P('coordinates\n"49.1, 37.2"\n');
    eq(r.rows.length, 1);
  });
  it('лапки посеред поля трактуються як дані', () => {
    eq(P('a,b\n5" труба,2\n').rows[0][0], '5" труба');
  });
  it('порожні заголовки отримують назву-замінник', () => {
    eq(P('lat,,lon\n1,2,3\n').headers[1], 'col2');
  });
});

describe('parsers.guessMapping + rowsToPoints', () => {
  it('вгадує lat/lon англійською', () => {
    const r = parsers.parseCSV('name,lat,lon\nA,48.99,37.80\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(m.coordMode, 'latlon'); eq(m.lat, 1); eq(m.lon, 2); eq(m.name, 0);
  });
  it('вгадує широта/довгота українською', () => {
    const r = parsers.parseCSV('Назва;Широта;Довгота\nЦіль;48,99;37,80\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(m.coordMode, 'latlon');
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points.length, 1); near(p.points[0].lat, 48.99, 1e-9);
    eq(p.points[0].name, 'Ціль');
  });
  it('вгадує об’єднану колонку "lat, lon"', () => {
    const r = parsers.parseCSV('id,coordinates\n1,"49.10, 37.10"\n2,"49.01, 37.85"\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(m.coordMode, 'combined');
    eq(parsers.rowsToPoints(r.headers, r.rows, m).points.length, 2);
  });
  it('розпізнає колонку УСК-2000', () => {
    const r = parsers.parseCSV('name,"coordinates(usk-2000)"\nA,"5443827, 7436130"\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    ok(m.coordMode === 'usk' || m.coordMode === 'combined', 'режим ' + m.coordMode);
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points.length, 1);
    near(p.points[0].lat, 49.1234567, 2e-5);
    eq(p.points[0].srcFormat, 'USK2000');
  });
  it('розпізнає колонку MGRS', () => {
    const r = parsers.parseCSV('name,mgrs\nA,37U DQ 36046 41549\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points.length, 1); eq(p.points[0].srcFormat, 'MGRS');
    eq(p.points[0].srcPrecision, 5);
  });
  it('ігнорує y/x, якщо там не градуси', () => {
    const r = parsers.parseCSV('y,x,coordinates\n5443827,7436130,"49.10, 37.10"\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(m.coordMode, 'combined');
  });
  it('биті рядки не валять імпорт і потрапляють у звіт', () => {
    const r = parsers.parseCSV('name,lat,lon\nA,48.99,37.80\nB,,\nC,абв,37.8\nD,95,37.8\nE,49.01,37.85\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points.length, 2);
    eq(p.skipped.length, 3);
    ok(p.skipped.every(s => s.reason));
  });
  it('дублікати відкидаються', () => {
    const r = parsers.parseCSV('name,lat,lon\nA,48.99,37.80\nA,48.99,37.80\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points.length, 1); eq(p.duplicates, 1);
  });
  it('решта колонок зберігається в extra', () => {
    const r = parsers.parseCSV('name,lat,lon,тип,примітка\nA,48.99,37.80,САУ,сліди\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points[0].extra['тип'], 'САУ');
  });
  it('номер рядка у звіті вказує на рядок файлу', () => {
    const r = parsers.parseCSV('name,lat,lon\nA,48.99,37.80\nB,,\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(parsers.rowsToPoints(r.headers, r.rows, m).skipped[0].line, 3);
  });
});

/* ================================== KML ================================= */
describe('parsers.parseKML', () => {
  if (!HAS_DOM) {
    it('пропущено: у цьому середовищі немає DOMParser (див. браузерний прогон)', () => {});
    return;
  }
  const wrap = (body) =>
    '<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    '<name>Тестовий документ</name>' + body + '</Document></kml>';
  const pm = (name, lon, lat, extra) =>
    '<Placemark><name>' + name + '</name>' + (extra || '') +
    '<Point><coordinates>' + lon + ',' + lat + ',0</coordinates></Point></Placemark>';

  it('розбирає базовий Placemark', () => {
    const r = parsers.parseKML(wrap(pm('Ціль 1', 37.80, 48.99)));
    eq(r.points.length, 1);
    eq(r.points[0].name, 'Ціль 1');
    near(r.points[0].lat, 48.99, 1e-9);
    near(r.points[0].lon, 37.80, 1e-9);
    eq(r.docName, 'Тестовий документ');
  });
  it('координати lon,lat[,alt] – порядок правильний', () => {
    const r = parsers.parseKML(wrap(pm('A', 37.5, 49.5)));
    ok(r.points[0].lat > r.points[0].lon, 'широта і довгота переплутані');
  });
  it('висота потрапляє в extra', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark><name>H</name><Point><coordinates>37.8,48.9,157</coordinates></Point></Placemark>'));
    eq(r.points[0].extra['Висота'], '157');
  });
  it('пробіли та переноси всередині <coordinates>', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark><name>A</name><Point><coordinates>\n        37.1234567,48.1234567,0\n      </coordinates></Point></Placemark>'));
    near(r.points[0].lon, 37.1234567, 1e-9);
  });
  it('вкладені <Folder> обходяться, шлях зберігається', () => {
    const r = parsers.parseKML(wrap(
      '<Folder><name>Зовнішня</name><Folder><name>Внутрішня</name>' +
      pm('A', 37.8, 48.9) + '</Folder>' + pm('B', 37.9, 48.95) + '</Folder>'));
    eq(r.points.length, 2);
    eq(r.points[0].extra['Тека'], 'Зовнішня / Внутрішня');
    eq(r.points[1].extra['Тека'], 'Зовнішня');
  });
  it('<ExtendedData> зберігає всі пари ключ/значення', () => {
    const r = parsers.parseKML(wrap(pm('A', 37.8, 48.9,
      '<ExtendedData><Data name="Дата"><value>18.09.2026</value></Data>' +
      '<Data name="Тип"><value>САУ</value></Data></ExtendedData>')));
    eq(r.points[0].extra['Дата'], '18.09.2026');
    eq(r.points[0].extra['Тип'], 'САУ');
  });
  it('<SimpleData> також зберігається', () => {
    const r = parsers.parseKML(wrap(pm('A', 37.8, 48.9,
      '<ExtendedData><SchemaData><SimpleData name="unit">БТГр</SimpleData></SchemaData></ExtendedData>')));
    eq(r.points[0].extra['unit'], 'БТГр');
  });
  it('<TimeStamp><when> читається', () => {
    const r = parsers.parseKML(wrap(pm('A', 37.8, 48.9,
      '<TimeStamp><when>2026-09-18T13:06:21Z</when></TimeStamp>')));
    eq(r.points[0].time, '2026-09-18T13:06:21Z');
  });
  it('<TimeSpan><begin> як запасний варіант', () => {
    const r = parsers.parseKML(wrap(pm('A', 37.8, 48.9,
      '<TimeSpan><begin>2026-09-18T10:00:00Z</begin><end>2026-09-18T12:00:00Z</end></TimeSpan>')));
    eq(r.points[0].time, '2026-09-18T10:00:00Z');
  });
  it('HTML із <description> очищається', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark><name>A</name><description><![CDATA[Широта: 48.79<br>Довгота: 37.79]]></description>' +
      '<Point><coordinates>37.79,48.79</coordinates></Point></Placemark>'));
    eq(r.points[0].desc, 'Широта: 48.79\nДовгота: 37.79');
  });
  it('<LineString> читається цілою лінією, а не пропускається', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark><name>Лінія</name><LineString><coordinates>37.8,48.9 37.9,49.0</coordinates></LineString></Placemark>' +
      pm('Точка', 37.8, 48.9)));
    eq(r.points.length, 2);
    eq(r.skipped.length, 0);
    const line = r.points.filter((x) => x.name === 'Лінія')[0];
    eq(line.geom.kind, 'line');
    eq(line.geom.path.length, 2);
  });
  it('<Polygon> стає ділянкою, позначеною в її центрі', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark><name>Ділянка</name><Polygon><outerBoundaryIs><LinearRing><coordinates>' +
      '37.60,49.00 37.70,49.00 37.70,49.05 37.60,49.05 37.60,49.00' +
      '</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>'));
    eq(r.points.length, 1);
    eq(r.points[0].geom.kind, 'area');
    near(r.points[0].lat, 49.025, 1e-3);
    near(r.points[0].lon, 37.65, 1e-3);
  });
  it('Placemark зовсім без геометрії пропускається зі звітом', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark><name>Нічого</name></Placemark>' + pm('Точка', 37.8, 48.9)));
    eq(r.points.length, 1);
    eq(r.skipped.length, 1);
  });
  it('некоректні координати пропускаються', () => {
    const r = parsers.parseKML(wrap(pm('Погана', 999, 999) + pm('Добра', 37.8, 48.9)));
    eq(r.points.length, 1); eq(r.skipped.length, 1);
  });
  it('дублікати відкидаються', () => {
    const r = parsers.parseKML(wrap(pm('A', 37.8, 48.9) + pm('A', 37.8, 48.9)));
    eq(r.points.length, 1); eq(r.duplicates, 1);
  });
  it('id Placemark стає стабільним ID', () => {
    const r = parsers.parseKML(wrap(
      '<Placemark id="tgt-42"><name>A</name><Point><coordinates>37.8,48.9</coordinates></Point></Placemark>'));
    eq(r.points[0].id, 'tgt-42');
  });
  it('невалідний XML дає зрозумілу помилку', () => {
    let msg = null;
    try { parsers.parseKML('<kml><Document>'); } catch (e) { msg = e.message; }
    ok(msg, 'помилку не піднято');
  });
  it('KML без Placemark дає зрозумілу помилку', () => {
    let msg = null;
    try { parsers.parseKML('<?xml version="1.0"?><root><a/></root>'); } catch (e) { msg = e.message; }
    ok(msg && /Placemark/.test(msg), 'повідомлення: ' + msg);
  });
});

describe('delta - вивантаження Дельти', () => {
  const OID = '11111111-2222-4333-a444-555555555555';
  const LID = '66666666-7777-4888-a999-000000000000';
  const row = {
    'app6d type': 'САУ', 'overlay name': 'Умовний шар', 'object id': OID,
    'name': 'Вузол-3.0', 'coordinates(mgrs)': '37U CQ 82786 17610',
    'Час виявлення': '01 січня 2026 16:00', 'updating datetime': '01 січня 2026 21:40',
    'Надійність / достовірність': 'B2', 'Тип джерела': 'аеророзвідка',
    'comments': 'без змін', 'Своє поле': 'своє значення'
  };

  it('розпізнає запис за uuid обʼєкта', () => {
    const m = delta.fromRecord(row);
    eq(m.objectId, OID); eq(m.layer, 'Умовний шар'); eq(m.type, 'САУ');
    eq(m.observed, '01 січня 2026 16:00'); eq(m.updated, '01 січня 2026 21:40');
    eq(m.reliability, 'B2'); eq(m.source, 'аеророзвідка'); eq(m.comment, 'без змін');
  });
  it('невідомі колонки лишаються в переліку, координата - ні', () => {
    const m = delta.fromRecord(row);
    eq(m.rest.length, 1); eq(m.rest[0].label, 'Своє поле');
  });
  it('запис без uuid не є обʼєктом Дельти', () => {
    eq(delta.fromRecord({ 'name': 'A', 'object id': 'AW-1001' }), null);
    eq(delta.fromRecord(null), null);
  });
  it('адреса будується лише коли відомі обидва номери', () => {
    eq(delta.url(LID, OID).indexOf('layerId=' + LID) > 0, true);
    eq(delta.url(LID, OID).indexOf('objectId=' + OID) > 0, true);
    eq(delta.url(null, OID), null);
    eq(delta.url('не-номер', OID), null);
  });
  it('номер шару беруть із адреси, а не перший-ліпший uuid', () => {
    eq(delta.layerIdFrom(LID), LID);
    eq(delta.layerIdFrom('  ' + LID.toUpperCase() + ' '), LID);
    eq(delta.layerIdFrom('https://x/monitor/map?objectId=' + OID + '&layerId=' + LID), LID);
    eq(delta.layerIdFrom('https://x/monitor/map?objectId=' + OID), null);
    eq(delta.layerIdFrom('шар без номера'), null);
  });
  it('той самий шар іншим написанням не стає другим записом', () => {
    eq(delta.layerKey(' Умовний  Шар '), delta.layerKey('умовний шар'));
  });
  it('CSV Дельти стає точками з розібраними полями', () => {
    const text = 'app6d type,overlay name,object id,name,coordinates(mgrs),Тип джерела\r\n' +
      'САУ,Умовний шар,' + OID + ',,37U CQ 82786 17610,аеророзвідка\r\n';
    const r = parsers.parseCSV(text);
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m).points;
    eq(p.length, 1);
    eq(p[0].delta.objectId, OID);
    eq(p[0].delta.source, 'аеророзвідка');
    // Обʼєкт без назви зветься своїм типом, а не "Точка 1".
    eq(p[0].name, 'САУ');
  });
});

/* =============================== ZIP / KMZ ============================== */
describe('zip.inflateRaw – власний декодер DEFLATE', () => {
  const zlib = reqLocal('node:zlib');
  const mk = (s) => Buffer.from(s, 'utf8');

  const roundTrip = (buf, level) => {
    const packed = zlib.deflateRawSync(buf, level == null ? {} : { level });
    const out = zip.inflateRaw(new Uint8Array(packed), buf.length);
    return Buffer.from(out);
  };

  it('порожній вхід', () => eq(roundTrip(Buffer.alloc(0)).length, 0));
  it('короткий текст', () => {
    const b = mk('Обізнаність ворога');
    eq(roundTrip(b).toString('utf8'), b.toString('utf8'));
  });
  it('stored-блоки (рівень 0)', () => {
    const b = mk('x'.repeat(5000));
    eq(roundTrip(b, 0).equals(b), true);
  });
  it('фіксовані коди Хаффмана (короткі дані)', () => {
    const b = mk('abcabcabcabc');
    eq(roundTrip(b, 9).equals(b), true);
  });
  it('динамічні коди Хаффмана (великий різноманітний текст)', () => {
    let s = '';
    for (let i = 0; i < 20000; i++) s += 'Точка ' + i + ' широта 48.9' + (i % 1000) + '\n';
    const b = mk(s);
    eq(roundTrip(b, 9).equals(b), true);
  });
  it('високоповторювані дані (довгі збіги)', () => {
    const b = mk('ПЛАНОВІ ЦІЛІ '.repeat(20000));
    eq(roundTrip(b, 9).equals(b), true);
  });
  it('двійкові дані всіх значень байта', () => {
    const b = Buffer.alloc(65536);
    for (let i = 0; i < b.length; i++) b[i] = (i * 7 + (i >> 8)) & 0xFF;
    eq(roundTrip(b, 6).equals(b), true);
  });
  it('пошкоджений потік дає зрозумілу помилку, а не тихий збій', () => {
    let msg = null;
    try { zip.inflateRaw(new Uint8Array([0xFF, 0xFF, 0xFF, 0xFF]), 10); }
    catch (e) { msg = e.message; }
    ok(msg && /DEFLATE/.test(msg), 'повідомлення: ' + msg);
  });
});

/* ===================== the artefact signs itself ======================== */
describe('enemy-awareness.html (зібраний файл)', () => {
  const OUT = join(ROOT, 'enemy-awareness.html');
  const SUMS = join(ROOT, 'SHA256SUMS');
  const hasBuild = existsSync(OUT);

  it('деліверабл відповідає власному підпису', async () => {
    if (!hasBuild) { ok(true, 'файл ще не зібрано'); return; }
    const bytes = new Uint8Array(readFileSync(OUT));
    const meta = integrity.parseMeta(
      /name="ea-build" content="([^"]+)"/.exec(readFileSync(OUT, 'utf8'))[1]);
    const r = await integrity.checkBytes(bytes, meta);
    eq(r.signed, true);
    eq(r.selfHash, r.signature, 'хеш із зануленим полем має збігатися з підписом');
    eq(r.size, meta.size, 'розмір у підписі має дорівнювати справжньому');
    eq(r.ok, true);
  });

  it('SHA256SUMS містить звичайний хеш того самого файла', async () => {
    if (!hasBuild || !existsSync(SUMS)) { ok(true, 'файл ще не зібрано'); return; }
    const published = readFileSync(SUMS, 'utf8').trim().split(/\s+/)[0];
    const r = await integrity.checkBytes(new Uint8Array(readFileSync(OUT)));
    eq(r.fileHash, published);
  });

  it('маркер підпису трапляється в файлі рівно один раз', () => {
    if (!hasBuild) { ok(true, 'файл ще не зібрано'); return; }
    const text = readFileSync(OUT, 'utf8');
    eq(text.split('sha256' + '=').length - 1, 1);
  });
});

/* =============== README повторює той самий перелік змін ================= */
describe('README та changelog', () => {
  it('розділ між маркерами містить кожну версію з src/changelog.js', () => {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    const from = readme.indexOf('<!-- CHANGELOG:START -->');
    const to = readme.indexOf('<!-- CHANGELOG:END -->');
    ok(from > 0 && to > from, 'маркери CHANGELOG у README не знайдено');
    const section = readme.slice(from, to);
    EA.CHANGELOG.forEach((e) => {
      ok(section.indexOf('### ' + e.version + ' – ' + e.date) >= 0,
         'у README немає запису ' + e.version + '; запустіть tools/make-changelog.py');
      e.changes.forEach((line) => {
        ok(section.indexOf(line) >= 0,
           'рядок версії ' + e.version + ' відсутній у README; запустіть tools/make-changelog.py');
      });
    });
  });
});

/* ================================= differ =============================== */
describe('differ.diff', () => {
  const P = (name, lat, lon, opts) => Object.assign({ name, lat, lon, id: null, extra: {}, time: null }, opts || {});
  const dLat = 1 / 111194.9;

  it('порожні набори', () => {
    const d = differ.diff([], [], 10);
    eq(d.counts.added, 0); eq(d.counts.removed, 0); eq(d.counts.changed, 0);
  });
  it('усе додано', () => {
    const d = differ.diff([], [P('A', 49, 37), P('B', 49.1, 37.1)], 10);
    eq(d.counts.added, 2); eq(d.counts.removed, 0);
  });
  it('усе прибрано', () => {
    const d = differ.diff([P('A', 49, 37)], [], 10);
    eq(d.counts.removed, 1); eq(d.counts.added, 0);
  });
  it('ідентичні набори – усе без змін', () => {
    const A = [P('A', 49, 37), P('B', 49.1, 37.1)];
    const d = differ.diff(A, A.map(p => Object.assign({}, p)), 10);
    eq(d.counts.unchanged, 2);
    eq(d.counts.added + d.counts.removed + d.counts.changed, 0);
  });
  it('зсув у межах допуску – без змін', () => {
    const d = differ.diff([P('A', 49, 37)], [P('A', 49 + 5 * dLat, 37)], 10);
    eq(d.counts.unchanged, 1); eq(d.counts.changed, 0);
  });
  it('зсув поза допуском – «змінено» з відстанню', () => {
    const d = differ.diff([P('A', 49, 37)], [P('A', 49 + 40 * dLat, 37)], 10);
    eq(d.counts.changed, 1);
    ok(d.changed[0].moved);
    near(d.changed[0].dist, 40, 0.5);
  });
  it('великий зсув стає парою «прибрано + додано»', () => {
    const d = differ.diff([P('A', 49, 37)], [P('A', 49.5, 37.5)], 10);
    eq(d.counts.added, 1); eq(d.counts.removed, 1); eq(d.counts.changed, 0);
  });
  it('зіставлення за стабільним ID попри великий зсув', () => {
    const d = differ.diff([P('A', 49, 37, { id: 'x1' })], [P('A', 49.5, 37.5, { id: 'x1' })], 10);
    eq(d.counts.changed, 1); eq(d.changed[0].by, 'id');
    ok(d.changed[0].moved);
  });
  it('ID має пріоритет над координатами', () => {
    const A = [P('Стара назва', 49, 37, { id: 'x1' })];
    const B = [P('Нова назва', 49, 37, { id: 'x1' })];
    const d = differ.diff(A, B, 10);
    eq(d.counts.changed, 1);
    ok(d.changed[0].renamed);
  });
  it('перейменування на тому самому місці – «змінено»', () => {
    const d = differ.diff([P('Старе', 49, 37)], [P('Нове', 49, 37)], 10);
    eq(d.counts.changed, 1);
    eq(d.changed[0].by, 'coord');
    ok(d.changed[0].renamed);
  });
  it('зміна атрибута – «змінено» зі старим і новим значенням', () => {
    const A = [P('A', 49, 37, { extra: { Тип: 'САУ' } })];
    const B = [P('A', 49, 37, { extra: { Тип: 'РСЗВ' } })];
    const d = differ.diff(A, B, 10);
    eq(d.counts.changed, 1);
    eq(d.changed[0].attrs.length, 1);
    eq(d.changed[0].attrs[0].key, 'Тип');
    eq(d.changed[0].attrs[0].from, 'САУ');
    eq(d.changed[0].attrs[0].to, 'РСЗВ');
  });
  it('доданий атрибут має from = null', () => {
    const d = differ.diff([P('A', 49, 37)], [P('A', 49, 37, { extra: { Нове: 'так' } })], 10);
    eq(d.changed[0].attrs[0].from, null);
    eq(d.changed[0].attrs[0].to, 'так');
  });
  it('зміна часу – «змінено»', () => {
    const d = differ.diff([P('A', 49, 37, { time: 't1' })], [P('A', 49, 37, { time: 't2' })], 10);
    eq(d.counts.changed, 1); ok(d.changed[0].timeChanged);
  });
  it('однакова назва у двох точок не плутає пари', () => {
    const A = [P('Ціль', 49, 37), P('Ціль', 49.2, 37.2)];
    const B = [P('Ціль', 49, 37), P('Ціль', 49.2, 37.2)];
    const d = differ.diff(A, B, 10);
    eq(d.counts.unchanged, 2);
  });
  it('одна точка B не може бути зіставлена двічі', () => {
    const A = [P('A', 49, 37), P('A', 49 + 3 * dLat, 37)];
    const B = [P('A', 49, 37)];
    const d = differ.diff(A, B, 10);
    eq(d.counts.removed, 1);
    eq(d.counts.added, 0);
    eq(d.counts.unchanged + d.counts.changed, 1);
  });
  it('лічильники узгоджені з розмірами наборів', () => {
    const A = [P('A', 49, 37), P('B', 49.1, 37.1), P('C', 49.2, 37.2)];
    const B = [P('A', 49, 37), P('B', 49.1 + 50 * dLat, 37.1), P('D', 49.3, 37.3)];
    const d = differ.diff(A, B, 10);
    eq(d.counts.unchanged + d.counts.changed + d.counts.removed, A.length);
    eq(d.counts.unchanged + d.counts.changed + d.counts.added, B.length);
  });
  it('допуск налаштовується', () => {
    const A = [P('A', 49, 37)], B = [P('A', 49 + 40 * dLat, 37)];
    eq(differ.diff(A, B, 10).counts.changed, 1);
    eq(differ.diff(A, B, 100).counts.unchanged, 1);
  });
});

/* ================================= matcher ============================== */
describe('matcher.match', () => {
  const dLat = 1 / 111194.9;
  const poi = [{ name: 'ТІ-1', lat: 49, lon: 37 }, { name: 'ТІ-2', lat: 50, lon: 38 }];
  const aware = [
    { name: 'A1', lat: 49 + 40 * dLat, lon: 37 },
    { name: 'A2', lat: 49 + 150 * dLat, lon: 37 },
    { name: 'A3', lat: 49 + 900 * dLat, lon: 37 }
  ];
  const planned = [{ name: 'P1', lat: 49 + 80 * dLat, lon: 37 }];

  it('знаходить збіги в радіусі, ігнорує поза ним', () => {
    const r = matcher.match(poi, { awareness: aware, planned }, 200);
    eq(r.byPoi[0].matches.length, 3);
    eq(r.byPoi[1].matches.length, 0);
    eq(r.threatened, 1);
    eq(r.total, 3);
  });
  it('збіги відсортовані за відстанню', () => {
    const r = matcher.match(poi, { awareness: aware, planned }, 200);
    const ds = r.byPoi[0].matches.map(m => m.dist);
    for (let i = 1; i < ds.length; i++) ok(ds[i] >= ds[i - 1]);
  });
  it('маркер поруч із двома точками рахується один раз', () => {
    const at = (name, lat) => ({ name, lat, lon: 37 });
    const r = matcher.match([at('A', 49), at('B', 49.0002)], { mining: [at('m', 49.0001)], planned: [] }, 100);
    eq(r.total, 2);
    eq(r.markers, 1);
    eq(r.byType.mining.markers, 1);
    eq(r.byType.planned.markers, 0);
  });
  it('тип збігу зберігається', () => {
    const r = matcher.match(poi, { awareness: aware, planned }, 200);
    eq(r.byPoi[0].counts.awareness, 2);
    eq(r.byPoi[0].counts.planned, 1);
  });
  it('азимут обчислюється', () => {
    const r = matcher.match(poi, { awareness: aware, planned }, 200);
    near(r.byPoi[0].matches[0].bearing, 0, 1);
  });
  it('розподіл за відстанню', () => {
    const r = matcher.match(poi, { awareness: aware, planned }, 5000);
    eq(r.buckets.d50, 1);
    eq(r.buckets.d100, 1);
    eq(r.buckets.d200, 1);
    eq(r.buckets.dFar, 1);
  });
  it('радіус 10 м не дає збігів', () => {
    eq(matcher.match(poi, { awareness: aware, planned }, 10).total, 0);
  });
  it('порожні шари не падають', () => {
    const r = matcher.match(poi, { awareness: [], planned: [] }, 200);
    eq(r.total, 0); eq(r.threatened, 0);
  });
});

describe('matcher.match - розклад за категоріями', () => {
  const dLat = 1 / 111194.9;
  const poi = [{ name: 'A', lat: 49, lon: 37 }, { name: 'B', lat: 50, lon: 37 }];
  const at = (name, d, lat) => ({ name, lat: (lat == null ? 49 : lat) + d * dLat, lon: 37 });

  it('окремо рахує обізнаність і планові цілі', () => {
    const r = matcher.match(poi, {
      awareness: [at('a1', 60), at('a2', 120)],
      planned: [at('p1', 90)]
    }, 200);
    eq(r.total, 3);
    eq(r.byType.awareness.total, 2);
    eq(r.byType.planned.total, 1);
  });
  it('точка під загрозою рахується в кожній категорії, де є збіг', () => {
    const r = matcher.match(poi, {
      awareness: [at('a1', 60), at('a2', 60, 50)],
      planned: [at('p1', 90)]
    }, 200);
    eq(r.threatened, 2);
    eq(r.byType.awareness.threatened, 2);
    eq(r.byType.planned.threatened, 1);
  });
  it('найближча відстань окремо за категоріями', () => {
    const r = matcher.match(poi, { awareness: [at('a1', 150)], planned: [at('p1', 40)] }, 200);
    near(r.byType.awareness.nearest, 150, 1);
    near(r.byType.planned.nearest, 40, 1);
  });
  it('порожня категорія дає нулі, а не відсутній ключ', () => {
    const r = matcher.match(poi, { awareness: [], planned: [at('p1', 40)] }, 200);
    eq(r.byType.awareness.total, 0);
    eq(r.byType.awareness.threatened, 0);
    eq(r.byType.awareness.nearest, null);
  });
});

/* ====================== лінії, ділянки й набори ========================= */
describe('geo: геометрія', () => {
  const line = [{ lat: 49, lon: 37.60 }, { lat: 49, lon: 37.70 }];
  const ring = [
    { lat: 49.00, lon: 37.60 }, { lat: 49.00, lon: 37.70 },
    { lat: 49.05, lon: 37.70 }, { lat: 49.05, lon: 37.60 }, { lat: 49.00, lon: 37.60 }
  ];

  it('WKT: усі вершини, а не перша', () => {
    const path = geo.parsePath('LINESTRING (37.60 49.00, 37.65 49.00, 37.70 49.00)');
    eq(path.length, 3);
    near(path[2].lon, 37.70, 1e-9);
  });
  it('список MGRS через крапку з комою', () => {
    const path = geo.parsePath('37UDQ1000020000; 37UDQ1000020002; 37UDQ1000320001');
    eq(path.length, 3);
  });
  it('одна координата - шлях з однієї точки, а не порожнеча', () => {
    eq(geo.parsePath('49.0 37.6').length, 1);
  });
  it('сміття між вершинами не валить розбір', () => {
    eq(geo.parsePath('37UDQ1000020000; ; не координата; 37UDQ1000320001').length, 2);
  });

  it('відстань міряється до найближчого метра лінії', () => {
    const n = geo.nearestOnPath(49.001, 37.65, line);
    near(n.dist, 111, 3);
    near(n.lat, 49, 1e-6);
    near(n.lon, 37.65, 1e-6);
  });
  it('за кінцем лінії міряється до кінця, а не до прямої', () => {
    const n = geo.nearestOnPath(49, 37.80, line);
    /* Локальна площина й haversine розходяться на тисячні частки на семи
       кілометрах - і це та точність, якої вистачає: радіус зіставлення
       кінчається на 500 м. */
    near(n.dist, geo.haversine(49, 37.80, 49, 37.70), 15);
  });
  it('точка в ділянці - усередині, а не поруч', () => {
    ok(geo.pointInRing(49.02, 37.65, ring));
    ok(!geo.pointInRing(48.90, 37.65, ring));
    const n = geo.nearestOnGeom(49.02, 37.65, { kind: 'area', path: ring });
    eq(n.dist, 0);
    eq(n.inside, true);
  });
  it('позначка лінії стоїть посередині ЇЇ, а не рамки', () => {
    const mid = geo.pathMidpoint([
      { lat: 49, lon: 37.60 }, { lat: 49, lon: 37.70 }, { lat: 49, lon: 37.60 }
    ]);
    near(mid.lon, 37.70, 1e-6);
  });
  it('семплювання кладе точки не рідше ніж через крок', () => {
    const pts = geo.samplePath(line, 500);
    ok(pts.length > 14);
    for (let i = 1; i < pts.length; i++) {
      ok(geo.haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) <= 501);
    }
  });
});

describe('matcher: лінії та ділянки', () => {
  /* Ламана завдовжки 7 км: її позначка стоїть за кілометри від точки
     інтересу, а найближчий метр - за 111 м. Доки застосунок знав лише точки,
     саме така лінія й зникала з доповіді. */
  const longLine = { name: 'Маршрут', lat: 49, lon: 37.65,
                     geom: { kind: 'line', path: [{ lat: 49, lon: 37.60 }, { lat: 49, lon: 37.70 }] } };
  const ring = [
    { lat: 49.00, lon: 37.60 }, { lat: 49.00, lon: 37.70 },
    { lat: 49.05, lon: 37.70 }, { lat: 49.05, lon: 37.60 }, { lat: 49.00, lon: 37.60 }
  ];
  const area = { name: 'Ділянка', lat: 49.025, lon: 37.65,
                 geom: { kind: 'area', path: ring } };

  it('лінія знаходиться за найближчим метром, а не за позначкою', () => {
    const r = matcher.match([{ name: 'Вузол-3.0', lat: 49.001, lon: 37.601 }],
                            { awareness: [longLine] }, 200);
    eq(r.byPoi[0].matches.length, 1);
    near(r.byPoi[0].matches[0].dist, 111, 5);
    near(r.byPoi[0].matches[0].at.lon, 37.601, 1e-4);
  });
  it('один обʼєкт - один збіг, хоч би скільки вершин було поруч', () => {
    const r = matcher.match([{ name: 'Вузол-3.0', lat: 49.0005, lon: 37.65 }],
                            { awareness: [longLine] }, 200);
    eq(r.byPoi[0].matches.length, 1);
    eq(r.total, 1);
  });
  it('точка посеред ділянки - збіг на нулі, хоч би де був її край', () => {
    const r = matcher.match([{ name: 'Клен-7', lat: 49.025, lon: 37.65 }],
                            { mining: [area] }, 100);
    eq(r.byPoi[0].matches.length, 1);
    eq(r.byPoi[0].matches[0].dist, 0);
    eq(r.byPoi[0].matches[0].inside, true);
  });
  it('далека точка не стає збігом через довжину лінії', () => {
    const r = matcher.match([{ name: 'Клен-7', lat: 49.02, lon: 37.90 }],
                            { awareness: [longLine] }, 200);
    eq(r.total, 0);
  });
});

describe('наш маршрут проти їхньої геометрії', () => {
  const ourRoute = {
    name: 'Маршрут-1', lat: 49, lon: 37.65,
    geom: { kind: 'line', path: [{ lat: 49, lon: 37.60 }, { lat: 49, lon: 37.70 }] }
  };
  const ring = [
    { lat: 48.999, lon: 37.68 }, { lat: 48.999, lon: 37.72 },
    { lat: 49.001, lon: 37.72 }, { lat: 49.001, lon: 37.68 }, { lat: 48.999, lon: 37.68 }
  ];

  it('відстань між двома лініями - між найближчими їхніми метрами', () => {
    const near = geo.nearestBetweenPaths(
      [{ lat: 49, lon: 37.60 }, { lat: 49, lon: 37.70 }],
      [{ lat: 49.001, lon: 37.64 }, { lat: 49.001, lon: 37.66 }]);
    near2(near.dist, 111, 3);
  });
  it('лінії, що перетинаються, дають нуль', () => {
    const near = geo.nearestBetweenPaths(
      [{ lat: 49, lon: 37.60 }, { lat: 49, lon: 37.70 }],
      [{ lat: 48.99, lon: 37.65 }, { lat: 49.01, lon: 37.65 }]);
    eq(Math.round(near.dist), 0);
  });
  it('рубіж поперек маршруту - збіг, а не «нічого поряд»', () => {
    const cross = { name: 'Рубіж', lat: 49, lon: 37.65,
                    geom: { kind: 'line', path: [{ lat: 48.99, lon: 37.65 }, { lat: 49.01, lon: 37.65 }] } };
    const r = matcher.match([ourRoute], { mining: [cross] }, 100);
    eq(r.byPoi[0].matches.length, 1);
    eq(Math.round(r.byPoi[0].matches[0].dist), 0);
  });
  it('маршрут, що заходить у ділянку, - усередині', () => {
    const area = { name: 'Ділянка', lat: 49, lon: 37.70,
                   geom: { kind: 'area', path: ring } };
    const r = matcher.match([ourRoute], { mining: [area] }, 100);
    eq(r.byPoi[0].matches.length, 1);
    eq(r.byPoi[0].matches[0].inside, true);
  });
  it('далекий рубіж не стає збігом через довжину маршруту', () => {
    const far = { name: 'Далеко', lat: 49.05, lon: 37.65,
                  geom: { kind: 'line', path: [{ lat: 49.05, lon: 37.60 }, { lat: 49.05, lon: 37.70 }] } };
    eq(matcher.match([ourRoute], { mining: [far] }, 100).total, 0);
  });
  it('збіг називає обидва кінці: наш і їхній', () => {
    const point = { name: 'Маркер', lat: 49.0005, lon: 37.62 };
    const r = matcher.match([ourRoute], { awareness: [point] }, 100);
    const m = r.byPoi[0].matches[0];
    near2(m.at.lat, 49.0005, 1e-6);
    near2(m.from.lat, 49, 1e-6);
    near2(m.from.lon, 37.62, 1e-4);
  });
});

describe('parsers: геометрія з рядка', () => {
  it('POLYGON стає ділянкою, а позначка - центром', () => {
    const text = 'id,name,coordinates\n1,Ділянка,"POLYGON ((37.60 49.00, 37.70 49.00, 37.70 49.05, 37.60 49.05, 37.60 49.00))"\n';
    const csv = parsers.parseCSV(text);
    const m = parsers.guessMapping(csv.headers, csv.rows, {});
    const out = parsers.rowsToPoints(csv.headers, csv.rows, m, {});
    eq(out.points.length, 1);
    eq(out.points[0].geom.kind, 'area');
    eq(out.points[0].geom.path.length, 5);
    near(out.points[0].lat, 49.025, 1e-3);
    near(out.points[0].lon, 37.65, 1e-3);
  });
  it('LINESTRING стає лінією', () => {
    const text = 'id,name,coordinates\n1,Маршрут,"LINESTRING (37.60 49.00, 37.70 49.00)"\n';
    const csv = parsers.parseCSV(text);
    const m = parsers.guessMapping(csv.headers, csv.rows, {});
    const out = parsers.rowsToPoints(csv.headers, csv.rows, m, {});
    eq(out.points[0].geom.kind, 'line');
    near(out.points[0].lon, 37.65, 1e-3);
  });
  it('звичайна точка лишається точкою, без геометрії', () => {
    const text = 'id,name,coordinates\n1,Вузол,"49.00, 37.60"\n';
    const csv = parsers.parseCSV(text);
    const m = parsers.guessMapping(csv.headers, csv.rows, {});
    const out = parsers.rowsToPoints(csv.headers, csv.rows, m, {});
    eq(out.points[0].geom, null);
  });
});

describe('доповідь про геометрію', () => {
  const ring = [
    { lat: 49.00, lon: 37.60 }, { lat: 49.00, lon: 37.70 },
    { lat: 49.05, lon: 37.70 }, { lat: 49.05, lon: 37.60 }, { lat: 49.00, lon: 37.60 }
  ];
  it('точка в ділянці не «за 0 м», а в межах', () => {
    const r = matcher.match([{ name: 'Клен-7', lat: 49.025, lon: 37.65 }], {
      mining: [{ name: 'Ділянка', lat: 49.025, lon: 37.65,
                 geom: { kind: 'area', path: ring } }]
    }, 100);
    const text = report.brief(r, { type: 'mining' });
    ok(text.indexOf('у межах ділянки') >= 0, text);
    /* «На відстані 0 м» читається як похибка округлення, а це не похибка.
       Шукаємо саме відстань, а не будь-який нуль: радіус у шапці абзацу
       («В радіусі 100 м») теж кінчається на «0 м». */
    ok(!/відстані\s*0\s*м/.test(text), text);
  });
  it('тип обʼєкта названо словом, а не вигаданим', () => {
    eq(report.geomLabel({ geom: { kind: 'area', path: [1, 2, 3] } }), 'ділянка');
    eq(report.geomLabel({ geom: { kind: 'line', path: [1, 2] } }), 'лінія');
    eq(report.geomLabel({ lat: 49, lon: 37 }), null);
  });
});

/* ===================== гами кольорів маршрутів =========================== */
describe('гами кольорів маршрутів', () => {
  const PAL = EA.CONST.ROUTE_PALETTES;

  it('три гами по десять кольорів', () => {
    eq(PAL.length, 3);
    PAL.forEach((p) => eq(p.colors.length, 10, 'гама ' + p.key));
  });
  it('усередині гами кольори не повторюються: вони для того, щоб різнити', () => {
    PAL.forEach((p) => {
      const low = p.colors.map((c) => c.toLowerCase());
      eq(new Set(low).size, 10, 'гама ' + p.key + ': ' + low.join(' '));
    });
  });
  it('кожен колір - повний шестизначний hex, який приймає input type=color', () => {
    PAL.forEach((p) => p.colors.forEach((c) => {
      ok(/^#[0-9a-f]{6}$/i.test(c), p.key + ': ' + c);
    }));
  });
  it('ключі гам різні, і в кожної є назва для списку', () => {
    eq(new Set(PAL.map((p) => p.key)).size, PAL.length);
    PAL.forEach((p) => ok(p.label && p.label.length > 2, p.key));
  });
  it('типова гама існує серед наявних', () => {
    ok(PAL.some((p) => p.key === EA.CONST.DEFAULTS.routePalette),
       EA.CONST.DEFAULTS.routePalette);
  });
  it('перевизначень за умовчанням немає', () => {
    eq(Object.keys(EA.CONST.DEFAULTS.routeColors).length, 0);
  });
});

describe('зіставлення з полігонами', () => {
  it('типово вимкнене: ділянка накриває район, а працюють з точками й лініями', () => {
    eq(EA.CONST.DEFAULTS.matchAreas, false);
  });
  it('сам матчер ділянки рахує – відбір робить застосунок, не він', () => {
    /* Правило «не рахувати полігони» - налаштування інтерфейсу, а не
       властивість геометрії: матчер мусить лишатися здатним на це, інакше
       увімкнений прапорець не мав би що вмикати. */
    const ring = [{ lat: 49.49, lon: 36.49 }, { lat: 49.49, lon: 36.51 },
                  { lat: 49.51, lon: 36.51 }, { lat: 49.51, lon: 36.49 },
                  { lat: 49.49, lon: 36.49 }];
    const poi = [{ name: 'Клен-1', lat: 49.5, lon: 36.5 }];
    const area = { name: 'Ділянка', lat: 49.5, lon: 36.5,
                   geom: { kind: 'area', path: ring } };
    const pt = { name: 'Ціль', lat: 49.5004, lon: 36.5 };
    eq(matcher.match(poi, { mining: [area, pt] }, 100).total, 2);
    eq(matcher.match(poi, { mining: [pt] }, 100).total, 1);
  });
});

describe('робота з наборами', () => {
  it('типово вимкнена: щоденне питання - «що зараз поруч», а не «що змінилося»', () => {
    eq(EA.CONST.DEFAULTS.useSets, false);
  });
  it('межа наборів лишається в налаштуваннях - вимикач її не стирає', () => {
    ok(EA.CONST.DEFAULTS.keepSets >= 1, String(EA.CONST.DEFAULTS.keepSets));
  });
});

describe('межі наборів', () => {
  it('у категорії можна тримати до 20 наборів', () => {
    eq(EA.CONST.LIMITS.keepSets[1], 20);
  });
  it('типове значення лежить у межах', () => {
    const [lo, hi] = EA.CONST.LIMITS.keepSets;
    ok(EA.CONST.DEFAULTS.keepSets >= lo && EA.CONST.DEFAULTS.keepSets <= hi,
       String(EA.CONST.DEFAULTS.keepSets));
  });
});

/* ============ обʼєкт без назви зветься за своїм родом ==================== */
describe('назва за замовчуванням', () => {
  const rows = (geomText) => {
    const NL = String.fromCharCode(10);
    const csv = '"id","name","coordinates"' + NL + '"X-1","","' + geomText + '"';
    const p = parsers.parseCSV(csv);
    return parsers.rowsToPoints(p.headers, p.rows, parsers.guessMapping(p.headers, p.rows)).points;
  };

  it('безіменний LINESTRING - це маршрут, а не точка', () => {
    const pts = rows('LINESTRING (36.4 49.5, 36.6 49.5)');
    eq(pts.length, 1);
    eq(pts[0].geom.kind, 'line');
    eq(pts[0].name, 'Маршрут 1');
  });
  it('безіменний POLYGON - це ділянка', () => {
    const pts = rows('POLYGON ((36.4 49.5, 36.6 49.5, 36.6 49.6, 36.4 49.5))');
    eq(pts[0].geom.kind, 'area');
    eq(pts[0].name, 'Ділянка 1');
  });
  it('безіменна точка лишається точкою', () => {
    const pts = rows('49.5, 36.4');
    eq(pts[0].name, 'Точка 1');
  });
  it('хелпер доступний окремо й не плутає рід', () => {
    eq(parsers.autoName({ kind: 'line', path: [1, 2] }, 7), 'Маршрут 7');
    eq(parsers.autoName({ kind: 'area', path: [1, 2, 3] }, 2), 'Ділянка 2');
    eq(parsers.autoName(null, 3), 'Точка 3');
    /* Один вузол - це не лінія: рід дає геометрія, а не поле kind. */
    eq(parsers.autoName({ kind: 'line', path: [1] }, 4), 'Точка 4');
  });
});

/* ==================== вік даних ==================== */
describe('report.ageWords / dataAt - вік даних', () => {
  // Опівдні 01.01.26: усі «сьогодні» рахуються від цієї позначки.
  const noon = new Date(2026, 0, 1, 12, 0).getTime();

  it('сьогодні, менше години - хвилини', () => {
    eq(report.ageWords('2026-01-01 11:36', noon), '24 хв тому');
    eq(report.dataAt('2026-01-01 11:36', noon), 'дані на 11:36');
  });
  it('сьогодні, більше години - години', () => {
    eq(report.ageWords('2026-01-01 09:00', noon), '3 год тому');
    eq(report.dataAt('2026-01-01 09:00', noon), 'дані на 09:00');
  });
  it('не сьогодні - дату не опускаємо', () => {
    /* «Дані на 09:00» про вчорашній файл прочитають як сьогоднішні, і це
       найгірша помилка з можливих: доповідь буде про позавчора. */
    eq(report.ageWords('2025-12-31 09:00', noon), 'від 31.12.25, 09:00');
    eq(report.dataAt('2025-12-31 09:00', noon), 'дані на 31.12.25, 09:00');
  });
  it('лише дата - без часу', () => {
    eq(report.ageWords('2026-01-01', noon), 'від 01.01.26');
    eq(report.dataAt('2026-01-01', noon), 'дані на 01.01.26');
  });
  it('часу немає - кажемо це словами', () => {
    eq(report.ageWords(null, noon), '');
    eq(report.dataAt('', noon), '');
    eq(report.dataAt('без дати', noon), '');
  });
});

/* ============ доповідь на кілька джерел ============ */
describe('report.brief - абзац на кожне джерело', () => {
  const noon = new Date(2026, 0, 1, 12, 0).getTime();
  const SRC = {
    mining: { time: '2026-01-01 09:00' },
    awareness: { time: '2026-01-01 21:46' },
    planned: { time: '2026-01-01 21:00' }
  };
  const lipa = { name: 'Липа-7', lat: 49.5, lon: 36.5, settlement: 'Липове' };
  const dLat = 1 / 111320;
  // 40 м до міни, 95 м до спостерігача.
  const res = () => matcher.match([lipa], {
    mining: [{ name: 'міна-1', lat: 49.5 + 40 * dLat, lon: 36.5 }],
    awareness: [{ name: 'спостерігач', lat: 49.5 + 95 * dLat, lon: 36.5 }],
    planned: []
  }, 100);

  const TYPES = ['awareness', 'planned', 'mining'];

  it('кожне джерело - свій абзац, і починається він категорією й часом', () => {
    const t = report.brief(res(), { types: TYPES, sources: SRC, now: noon });
    const paras = t.split('\n\n');
    eq(paras.length, 4);
    ok(paras[0].indexOf('Обізнаність ворога, дані на 21:46. ') === 0, paras[0]);
    ok(paras[2].indexOf('Мінування, дані на 09:00. ') === 0, paras[2]);
  });

  it('порядок сталий: обізнаність, планові, мінування', () => {
    /* Мінування ближче, але місце джерела в доповіді знають наперед; і від
       того, в якому порядку поставили прапорці, він теж не залежить. */
    const paras = report.brief(res(), { types: ['mining', 'planned', 'awareness'],
                                        sources: SRC, now: noon }).split('\n\n');
    ok(/^Обізнаність/.test(paras[0]), paras[0]);
    ok(/^Планові/.test(paras[1]), paras[1]);
    ok(paras[1].indexOf('немає точок інтересу під загрозою') > 0, paras[1]);
    ok(/^Мінування/.test(paras[2]), paras[2]);
  });

  it('завершальна фраза одна й наприкінці', () => {
    const t = report.brief(res(), { types: TYPES, sources: SRC, now: noon });
    eq(t.split(report.BRIEF_TAIL).length - 1, 1);
    eq(t.slice(-report.BRIEF_TAIL.length), report.BRIEF_TAIL);
  });

  it('жодного збігу - хвоста немає', () => {
    /* Хвіст - це рішення у відповідь на загрозу; без загрози він
       повідомляв би про дію, якої ніхто не вчиняв. */
    const clean = matcher.match([lipa], { mining: [], awareness: [] }, 100);
    const t = report.brief(clean, { types: ['mining', 'awareness'], sources: SRC, now: noon });
    eq(t.indexOf(report.BRIEF_TAIL), -1);
    eq(t.split('\n\n').length, 2);
  });

  it('числа різних джерел не додаються', () => {
    /* Той самий обʼєкт під загрозою з двох боків - один обʼєкт. */
    const paras = report.brief(res(), { types: TYPES, sources: SRC, now: noon }).split('\n\n');
    ok(paras[0].indexOf('1 точка інтересу під загрозою') > 0, paras[0]);
    ok(paras[2].indexOf('1 точка інтересу під загрозою') > 0, paras[2]);
    eq(paras[0].indexOf('2 точки'), -1);
  });

  it('анонімна форма не називає жодного числа в метрах', () => {
    const t = report.brief(res(), { types: TYPES, sources: SRC, now: noon, anon: true });
    ok(!/\d+\s?м\b/.test(t), t);
    ok(t.indexOf('Мінування, дані на 09:00. Є маркери поблизу') > 0, t);
    eq(t.indexOf('перетин'), -1);
  });

  it('час даних не сьогоднішній - дата на місці', () => {
    const t = report.brief(res(), { types: ['mining'], now: noon,
                                    sources: { mining: { time: '2025-12-31 09:00' } } });
    ok(t.indexOf('Мінування, дані на 31.12.25, 09:00. ') === 0, t);
  });

  it('повідомлення підрозділу називає категорію', () => {
    const it = report.briefItems(res(), { type: 'mining' })[0];
    eq(it.message({ radius: 100 }),
       'Мінування: «Липа-7», 1 маркер на відстані 40 м в н.п. Липове.');
    eq(it.message({ radius: 100, anon: true }),
       'Мінування: є маркер до 100 м від «Липа-7» в н.п. Липове.');
  });

  it('рядок із двома категоріями дає два рядки у сталому порядку', () => {
    const row = report.threatRows(res(), { sources: SRC, now: noon })[0];
    const lines = row.message({ radius: 100 }).split('\n');
    eq(lines.length, 2);
    ok(/^Обізнаність: /.test(lines[0]), lines[0]);
    ok(/^Мінування: /.test(lines[1]), lines[1]);
  });
});

/* ==================== модель переліку загроз ==================== */
describe('report.threatRows - один обʼєкт, один рядок', () => {
  const noon = new Date(2026, 0, 1, 12, 0).getTime();
  const SRC = {
    mining: { name: 'тест-мінування.csv', time: '2026-01-01 09:00' },
    awareness: { name: 'тест-обізнаність.csv', time: '2026-01-01 11:46' }
  };
  // Кругла синтетична сітка, вигадані позивні.
  const lipa = { name: 'Липа-7', lat: 49.5, lon: 36.5, settlement: 'Липове' };
  const yavir = { name: 'Явір-3', lat: 49.6, lon: 36.5 };
  const route = {
    name: 'Маршрут-1', lat: 49.4, lon: 36.5,
    geom: { kind: 'line', path: [{ lat: 49.4, lon: 36.4 }, { lat: 49.4, lon: 36.6 }] }
  };
  // 40 м на північ від Липи-7; 90 м на північ від Явора-3; просто на лінії.
  const mine = { name: 'міна-1', lat: 49.50036, lon: 36.5 };
  const eye = { name: 'спостерігач', lat: 49.60081, lon: 36.5 };
  const onRoute = { name: 'міна-2', lat: 49.4, lon: 36.45 };
  const eyeOnRoute = { name: 'спостерігач-2', lat: 49.40045, lon: 36.55 };

  const res = () => matcher.match([lipa, yavir, route],
    { mining: [mine, onRoute], awareness: [eye, eyeOnRoute] }, 100);

  it('порядок: перетин перший, далі за відстанню', () => {
    const rows = report.threatRows(res(), { sources: SRC, now: noon });
    eq(rows.map(r => r.name).join(', '), 'Маршрут-1, Липа-7, Явір-3');
    eq(rows[0].crossing, true);
    eq(rows[0].dist, 0);
  });

  it('обʼєкт із двома категоріями - один рядок із двома підрядками', () => {
    const rows = report.threatRows(res(), { sources: SRC, now: noon });
    const r = rows[0];
    eq(r.count, 2);
    eq(r.cats.length, 2);
    /* Порядок категорій - сталий, із констант: інакше підрядки міняються
       місцями від радіуса, і рядок читають щоразу наново. */
    eq(r.cats.map(c => c.type).join(','), 'awareness,mining');
    eq(r.cats.find(c => c.type === 'mining').dataAt, 'дані на 09:00');
    eq(r.cats.find(c => c.type === 'awareness').dataAt, 'дані на 11:46');
  });

  it('населений пункт береться з колонки, якщо вона є', () => {
    const rows = report.threatRows(res(), { sources: SRC, now: noon });
    eq(rows.find(r => r.name === 'Липа-7').settlement, 'н.п. Липове');
    eq(rows.find(r => r.name === 'Явір-3').settlement, null);
  });

  it('фільтр за категорією лишає лише її', () => {
    const rows = report.threatRows(res(), { sources: SRC, now: noon, type: 'mining' });
    eq(rows.map(r => r.name).join(', '), 'Маршрут-1, Липа-7');
    eq(rows.every(r => r.cats.length === 1 && r.cats[0].type === 'mining'), true);
  });

  it('анонімна форма не сортує за відстанню', () => {
    /* Порядок сам по собі казав би, що ближче, - а саме відстані анонімна
       форма й ховає. */
    const rows = report.threatRows(res(), { sources: SRC, now: noon, anon: true });
    eq(rows.map(r => r.name).join(', '), 'Липа-7, Маршрут-1, Явір-3');
  });

  it('назви порівнюються числово', () => {
    eq(report.cmpName('Липа-7', 'Липа-10') < 0, true);
  });

  it('час даних невідомий - рядок про нього мовчить', () => {
    const rows = report.threatRows(res(), { sources: {}, now: noon });
    eq(rows[0].cats[0].dataAt, '');
  });

  it('вимкнений обʼєкт зникає з доповіді, а не стає чистим', () => {
    const rows = report.threatRows(res(), {});
    const t = rows[0].cats[0].type;
    const skip = { [t]: { [rows[0].key]: true } };
    const cut = report.withoutObjects(res(), skip);
    eq(report.threatRows(cut, { type: t }).some((r) => r.key === rows[0].key), false);
    const all = {};
    rows[0].cats.forEach((c) => { all[c.type] = { [rows[0].key]: true }; });
    const none = report.withoutObjects(res(), all);
    eq(none.byPoi.some((e) => e.poi.name === rows[0].name), false);
    eq(none.total, res().byPoi.reduce((n, e) => n + e.matches.length, 0) - rows[0].count);
    eq(Object.values(none.buckets).reduce((a, b) => a + b, 0), none.total);
  });

  it('за типом загрози: групи від найближчого, обʼєкт - в обох групах', () => {
    const g = report.threatGroups(res(), { sources: SRC, now: noon });
    eq(g.map(x => x.type + ':' + x.count).join(' '), 'mining:2 awareness:2');
    eq(g[0].rows.map(r => r.name).join(), 'Маршрут-1,Липа-7');
    eq(g[1].rows.map(r => r.name + ' ' + r.dist).join(), 'Маршрут-1 50,Явір-3 90');
    eq(g[0].dataAt, 'дані на 09:00');
    eq(g[0].nearest.crossing, true);
  });

  it('порядок груп живий, а в анонімній формі - сталий', () => {
    const near = matcher.match([lipa, yavir],
      { mining: [mine], awareness: [{ name: 'с', lat: 49.60018, lon: 36.5 }] }, 100);
    eq(report.threatGroups(near, {}).map(x => x.type).join(), 'awareness,mining');
    eq(report.threatGroups(res(), { anon: true }).map(x => x.type).join(), 'awareness,mining');
    eq(report.threatGroups(res(), { type: 'mining' }).length, 1);
  });

  it('порожній результат - порожній перелік', () => {
    eq(report.threatRows(null, {}).length, 0);
    eq(report.threatRows(matcher.match([lipa], { mining: [] }, 100), {}).length, 0);
  });
});

/* ============ доповідь називає маршрут маршрутом, а не точкою ============ */
describe('доповідь про маршрут під загрозою', () => {
  const route = {
    name: 'Маршрут-1', lat: 49.5, lon: 36.5, settlement: 'Липове',
    geom: { kind: 'line', path: [{ lat: 49.5, lon: 36.4 },
                                 { lat: 49.5, lon: 36.5 },
                                 { lat: 49.5, lon: 36.6 }] }
  };
  const near = { name: 'Спостерігач', lat: 49.50054, lon: 36.5 };
  const result = () => matcher.match([route], { awareness: [near] }, 100);

  it('під загрозою маршрут, а не точка інтересу', () => {
    const text = report.brief(result(), { type: 'awareness' });
    ok(text.indexOf('1 маршрут під загрозою') >= 0, text);
    ok(text.indexOf('точка інтересу під загрозою') < 0, text);
  });
  it('маршрут названо й у переліку, у родовому відмінку', () => {
    const text = report.brief(result(), { type: 'awareness' });
    ok(text.indexOf('поблизу маршруту «Маршрут-1»') >= 0, text);
  });
  it('повідомлення підрозділу теж каже «маршрут»', () => {
    const items = report.briefItems(result(), { type: 'awareness' });
    const msg = items[0].message({ radius: 100 });
    /* Категорія попереду: той, хто отримає рядок у чаті, не бачить екрана,
       з якого його скопіювали. */
    ok(msg.indexOf('Обізнаність: маршрут «Маршрут-1»') === 0, msg);
    ok(msg.indexOf('60 м') >= 0, msg);
  });
  it('анонімна форма ховає відстань, але не рід обʼєкта', () => {
    const items = report.briefItems(result(), { type: 'awareness' });
    ok(items[0].anon.indexOf('маршруту «Маршрут-1»') === 0, items[0].anon);
    ok(items[0].anon.indexOf('60') < 0, items[0].anon);
  });
  it('точки й маршрути рахуються окремо в одному реченні', () => {
    const pt = { name: 'Клен-7', lat: 49.4, lon: 36.4, settlement: 'Липове' };
    const r = matcher.match([route, pt], {
      awareness: [near, { name: 'Маркер', lat: 49.40045, lon: 36.4 }]
    }, 100);
    const text = report.brief(r, { type: 'awareness' });
    ok(text.indexOf('1 точка інтересу та 1 маршрут під загрозою') >= 0, text);
  });
  it('рядок доповіді веде до виміряного метра, а не до середини маршруту', () => {
    const items = report.briefItems(result(), { type: 'awareness' });
    ok(items[0].at, 'немає точки виміру');
    ok(Math.abs(items[0].at.lat - 49.5) < 1e-6, JSON.stringify(items[0].at));
  });
  it('перетин називається перетином і в повідомленні підрозділу', () => {
    const cross = { name: 'Рубіж', lat: 49.5, lon: 36.5,
                    geom: { kind: 'line', path: [{ lat: 49.49, lon: 36.5 },
                                                 { lat: 49.51, lon: 36.5 }] } };
    const items = report.briefItems(matcher.match([route], { mining: [cross] }, 100),
                                    { type: 'mining' });
    const msg = items[0].message({ radius: 100 });
    ok(msg.indexOf('перетин') >= 0, msg);
    ok(msg.indexOf('0 м') < 0, msg);
  });
  it('координата міряється до найближчого метра маршруту', () => {
    const items = report.probeItems({ lat: 49.50054, lon: 36.5 }, [route], 100);
    eq(items.length, 1);
    eq(items[0].dist, 60);
    eq(items[0].kind, 'route');
    const text = report.probeBrief('49.50054, 36.5', items, 100);
    ok(text.indexOf('1 маршрут під загрозою') >= 0, text);
  });
});

describe('набори в категорії', () => {
  const rec = (name, n, at) => ({ fileName: name, pointCount: n, importedAt: at,
                                  points: Array.from({ length: n }, (_, i) => ({ lat: 49, lon: 37 + i / 1000 })) });
  it('у наборі даних лежать усі набори, а у files - найсвіжіший', () => {
    const state = { files: { awareness: [rec('нове', 2, 20), rec('старе', 1, 10)],
                             planned: [], mining: [] }, poi: null };
    const data = EA.bundle.collect(state);
    eq(data.sets.awareness.length, 2);
    eq(data.files.awareness.fileName, 'нове');
  });
  it('набір старого зразка читається як один набір', () => {
    const old = { files: { awareness: rec('одне', 3, 5) } };
    eq(EA.bundle.sets(old, 'awareness').length, 1);
    eq(EA.bundle.sets(old, 'planned').length, 0);
  });
  it('точки інтересу теж ідуть наборами, а зведення лишається для старих збірок', () => {
    const state = { files: { poi: [rec('друге', 2, 20), rec('перше', 3, 10)],
                             awareness: [], planned: [], mining: [] },
                    poi: { fileName: 'друге', pointCount: 5, points: [] } };
    const data = EA.bundle.collect(state);
    eq(data.sets.poi.length, 2);
    eq(EA.bundle.counts(data).poi, 5);
    eq(data.poi.pointCount, 5);
  });
  it('лічильник категорії додає всі набори', () => {
    const data = { sets: { awareness: [rec('a', 2, 2), rec('b', 3, 1)] } };
    eq(EA.bundle.counts(data).awareness, 5);
  });
});

/* ================== посилання, яке прийняли за координати ================ */
describe('текстовий список і посилання', () => {
  it('посилання на карту не стає точкою 0°, 1°', () => {
    const r = parsers.parseTextList(
      'google.com/maps/d/u/0/viewer?usp=sharing&mid=0A1b2C3d4E5f6G7h8I9j', {});
    eq(r.points.length, 0);
    eq(r.skipped.length, 1);
    ok(/посилання/i.test(r.skipped[0].reason), r.skipped[0].reason);
  });
  it('повна адреса зі схемою теж не координата', () => {
    eq(parsers.parseTextList('https://www.google.com/maps/d/viewer?mid=abc', {}).points.length, 0);
  });
  it('звичайний список координат не постраждав', () => {
    const r = parsers.parseTextList('1. 37U CQ 53719 29382\n2. 49.10, 37.20 - пункт-3', {});
    eq(r.points.length, 2);
    eq(r.skipped.length, 0);
  });
  it('назва з крапкою в середині не вважається адресою', () => {
    const r = parsers.parseTextList('49.10, 37.20 - вузол 3.0', {});
    eq(r.points.length, 1);
    eq(r.points[0].name, 'вузол 3.0');
  });
});

/* ===================== шари карти як окремі набори ======================= */
describe('parsers.timeFromName', () => {
  it('час і дата з назви вивантаження', () => {
    eq(parsers.timeFromName('умовний шар 01.47 19.10.26.xlsx'), '2026-10-19 01:47');
  });
  it('сама дата, без часу', () => {
    eq(parsers.timeFromName('тест-планові 21.00 01.01.26.csv'), '2026-01-01 21:00');
  });
  it('назва без дати нічого не вигадує', () => {
    eq(parsers.timeFromName('умовний шар.kml'), null);
  });
});

/* ============================ коротка доповідь =========================== */
describe('report.brief - формат короткої доповіді', () => {
  const dLat = 1 / 111194.9;
  const mk = (name, settlement, lat) => ({ name, settlement, lat: lat == null ? 49 : lat, lon: 37 });
  const build = (pois, marks, radius) =>
    matcher.match(pois, { awareness: marks, planned: [] }, radius == null ? 200 : radius);

  it('без збігів - лише заголовок, без хвоста про попередження', () => {
    eq(report.brief(build([mk('Вузол-3.0')], [])),
       'В радіусі 200 м немає точок інтересу під загрозою.');
  });
  /* Коли точки інтересу вимкнені й перевіряються самі маршрути, чиста
     картина мусить назвати маршрути: інакше речення звітує про те, чого
     в рахунку не було. */
  it('чиста картина називає рід того, що перевіряли', () => {
    const route = { name: 'Маршрут-1', lat: 49.5, lon: 36.5,
                    geom: { kind: 'line', path: [{ lat: 49.5, lon: 36.4 },
                                                 { lat: 49.5, lon: 36.6 }] } };
    eq(report.brief(build([route], [])),
       'В радіусі 200 м немає маршрутів під загрозою.');
    eq(report.brief(build([route, mk('Вузол-3.0')], [])),
       'В радіусі 200 м немає точок інтересу та маршрутів під загрозою.');
  });
  it('probeBrief без збігів теж називає рід', () => {
    eq(report.probeBrief('37U DQ 10000 20000', [], 100, { kinds: ['route'] }),
       'За координатою 37U DQ 10000 20000 в радіусі 100 м немає маршрутів під загрозою.');
    eq(report.probeBrief('37U DQ 10000 20000', [], 100, {}),
       'За координатою 37U DQ 10000 20000 в радіусі 100 м немає точок інтересу під загрозою.');
  });
  it('один збіг з населеним пунктом', () => {
    const r = build([mk('Вузол-3.0', 'Слов’янськ')], [{ name: 'A', lat: 49 + 135 * dLat, lon: 37 }]);
    eq(report.brief(r),
       'В радіусі 200 м 1 точка інтересу під загрозою. Є маркери поблизу ' +
       '«Вузол-3.0» – 1 маркер на відстані 135 м в н.п. Слов’янськ. ' +
       'Особовий склад попереджено. Переміщення не планується.');
  });
  it('населений пункт із власним префіксом не дублюється', () => {
    const r = build([mk('Вузол-3.0', 'м.Слов’янськ')], [{ name: 'A', lat: 49 + 135 * dLat, lon: 37 }]);
    ok(report.brief(r).indexOf('в м.Слов’янськ.') > 0, report.brief(r));
  });
  it('без населеного пункту суфікс опускається', () => {
    const r = build([mk('Сокіл-4', null)], [{ name: 'A', lat: 49 + 60 * dLat, lon: 37 }]);
    ok(report.brief(r).indexOf('«Сокіл-4» – 1 маркер на відстані 60 м. Особовий') > 0, report.brief(r));
  });
  it('кілька точок перелічуються через кому', () => {
    const r = build([mk('Клен-7', 'Донецьке'), mk('РЛС-2', 'Райгородок', 49.5)], [
      { name: 'a1', lat: 49 + 60 * dLat, lon: 37 },
      { name: 'a2', lat: 49.5 + 41 * dLat, lon: 37 }
    ]);
    const t = report.brief(r);
    /* Найближчі вгорі: слухач має почути найближчу загрозу першою, а не
       в тому порядку, у якому точки лежать у файлі оператора. */
    ok(t.indexOf('«РЛС-2» – 1 маркер на відстані 41 м в н.п. Райгородок, ' +
                 '«Клен-7» – 1 маркер на відстані 60 м в н.п. Донецьке.') > 0, t);
  });
  it('радіус береться з результату', () => {
    ok(report.brief(build([mk('X')], [], 350)).indexOf('В радіусі 350 м') === 0);
  });
  it('лічильник рахує лише точки зі збігами', () => {
    const r = build([mk('A'), mk('B', null, 49.9), mk('C', null, 50.2)],
                    [{ name: 'm', lat: 49, lon: 37 }]);
    // Скільки точок у наборі - не сказано: це говорить про підрозділ, а не
    // про загрозу. Лічильник рахує лише ті, що під загрозою.
    ok(report.brief(r).indexOf('1 точка інтересу під загрозою') > 0, report.brief(r));
    eq(report.brief(r).indexOf('із 3'), -1, report.brief(r));
  });
  it('у тексті немає довгого тире', () => {
    const r = build([mk('A', 'Маяки')], [{ name: 'm', lat: 49 + 50 * dLat, lon: 37 }]);
    eq(report.brief(r).indexOf('—'), -1);
  });
  it('«на відстані» при одному збігу, «найближчий» при кількох', () => {
    const one = build([mk('A')], [{ name: 'm', lat: 49 + 50 * dLat, lon: 37 }]);
    ok(report.brief(one).indexOf('1 маркер на відстані 50 м') > 0, report.brief(one));
    const many = build([mk('A')], [{ name: 'm1', lat: 49 + 50 * dLat, lon: 37 },
                                   { name: 'm2', lat: 49 + 70 * dLat, lon: 37 }]);
    ok(report.brief(many).indexOf('2 маркери, найближчий 50 м') > 0, report.brief(many));
  });
  it('точки інтересу в заголовку узгоджуються з числом', () => {
    const mkAt = (lat) => ({ name: 'P' + lat, lat, lon: 37 });
    const near = (lat) => ({ name: 'm', lat: lat + 50 * dLat, lon: 37 });
    const single = report.brief(build([mkAt(49)], [near(49)]));
    ok(single.indexOf('1 точка інтересу під загрозою') > 0, single);
    const three = build([mkAt(49), mkAt(50), mkAt(51)], [near(49), near(50), near(51)]);
    ok(three && report.brief(three).indexOf('3 точки інтересу під загрозою') > 0,
       report.brief(three));
  });
  it('множина узгоджується: 1 маркер, 2 маркери, 5 маркерів', () => {
    const mkAt = (d) => ({ name: 'm' + d, lat: 49 + d * dLat, lon: 37 });
    const one = build([mk('A')], [mkAt(50)]);
    ok(report.brief(one).indexOf('«A» – 1 маркер на') > 0, report.brief(one));
    const two = build([mk('A')], [mkAt(50), mkAt(60)]);
    ok(report.brief(two).indexOf('«A» – 2 маркери, найближчий') > 0, report.brief(two));
    const five = build([mk('A')], [mkAt(50), mkAt(60), mkAt(70), mkAt(80), mkAt(90)]);
    ok(report.brief(five).indexOf('«A» – 5 маркерів,') > 0, report.brief(five));
  });
  it('доповідь обмежується одним джерелом', () => {
    const r = matcher.match([mk('A')], {
      awareness: [{ name: 'aw', lat: 49 + 50 * dLat, lon: 37 }],
      planned: [{ name: 'pl', lat: 49 + 90 * dLat, lon: 37 }]
    }, 200);
    const onlyPlanned = report.brief(r, { type: 'planned' });
    ok(onlyPlanned.indexOf('«A» – 1 маркер на відстані 90 м') > 0, onlyPlanned);
    const onlyAwareness = report.brief(r, { type: 'awareness' });
    ok(onlyAwareness.indexOf('«A» – 1 маркер на відстані 50 м') > 0, onlyAwareness);
  });
  it('хвіст можна замінити', () => {
    const r = build([mk('A')], [{ name: 'M', lat: 49 + 50 * dLat, lon: 37 }]);
    eq(report.brief(r, { tail: 'Рішення приймає старший.' }),
       'В радіусі 200 м 1 точка інтересу під загрозою. Є маркери поблизу ' +
       '«A» – 1 маркер на відстані 50 м. Рішення приймає старший.');
  });
});

/* ========================== населені пункти ============================== */
const PLACE_ROWS = [
  'Кленовськ|Кленовськ|city|49.0000100|37.0000000|',
  'Мар’янове|Мар\'янове|village|49.1000000|37.1000000|',
  '|Липове, Верхнє|hamlet|49.2000000|37.2000000|',
  'Ніде|Ніде|village|999|37.2000000|',
  'без|полів',
  '|Мар’янове|village|49.1000000|37.1000000|'
];
const PLACES = () => PLACE_ROWS.concat('|||||' + PLACE_ROWS.length, '').join('\n');

describe('довідник з OpenStreetMap', () => {
  it('запит завжди той самий, про всю Україну й без координат', () => {
    eq(gazetteer.query.length, 0);
    eq(gazetteer.query(), gazetteer.query({ lat: 49.5, lon: 37.5 }));
    ok(!/\d+\.\d+/.test(gazetteer.query()), gazetteer.query());
    eq(gazetteer.query().match(/area\(\d+\)/g).join(), 'area(3600060199)');
  });
  it('з відповіді беруться лише придатні записи, без повторів', () => {
    const p = gazetteer.pack(PLACES());
    eq(p.packed, 'Кленовськ,c,49.0000,37.0000;Мар’янове,v,49.1000,37.1000');
    eq(p.count, 2);
  });
  it('неповна й порожня відповіді - помилка, а не довідник', () => {
    ['', null, '|||||0', '<html>busy</html>', PLACE_ROWS.join('\n'),
     PLACE_ROWS.slice(1).concat('|||||' + PLACE_ROWS.length).join('\n')].forEach((bad) => {
      let threw = false;
      try { gazetteer.pack(bad); } catch (e) { threw = true; }
      ok(threw, String(bad).slice(0, 60));
    });
  });
  it('збережене стає довідником, а свій файл його заміняє', () => {
    const rec = { packed: gazetteer.pack(PLACES()).packed, osmDate: '2026-01-01' };
    eq(gazetteer.loadOsm(rec), 2);
    ok(gazetteer.isOsm());
    eq(gazetteer.resolve(49.001, 37, 15000).label, 'м.Кленовськ');
    eq(gazetteer.resolve(50.45, 30.52, 15000), null);
    gazetteer.load([{ name: 'Вузол', kind: 'village', lat: 49, lon: 37 }], { fileName: 'свій.csv' });
    eq(gazetteer.isOsm(), false);
    eq(gazetteer.count(), 1);
    gazetteer.clear();
  });
  it('у набір даних іде одним рядком, а свій файл - записами', () => {
    const packed = gazetteer.pack(PLACES()).packed;
    gazetteer.loadOsm({ packed, full: true });
    const g = gazetteer.forBundle();
    eq(g.packed, packed);
    ok(g.meta.full && !g.entries);
    eq(globalThis.EA.bundle.places({ gazetteer: g }).length, 2);
    gazetteer.load([{ name: 'Вузол', kind: 'village', lat: 49, lon: 37 }], { fileName: 'свій.csv' });
    eq(globalThis.EA.bundle.places({ gazetteer: gazetteer.forBundle() }).length, 1);
    eq(globalThis.EA.bundle.places({}).length, 0);
    gazetteer.clear();
  });
  it('серед однакових назв першою йде найближча', () => {
    gazetteer.load([{ name: 'Кленове', kind: 'village', lat: 51, lon: 34 },
                    { name: 'Кленове', kind: 'village', lat: 47, lon: 35 }]);
    eq(gazetteer.search('кленове', 1, { lat: 47.5, lon: 35 })[0].lat, 47);
    eq(gazetteer.search('кленове', 1, { lat: 50.5, lon: 34 })[0].lat, 51);
    gazetteer.clear();
  });
  it('джерело названо', () => {
    ok(/ODbL/.test(gazetteer.CREDIT));
  });
});

describe('gazetteer - пошук за назвою', () => {
  const load = () => gazetteer.load([
    { name: 'Нова Вербівка', kind: 'village', lat: 49, lon: 37 },
    { name: 'Вербівка', kind: 'village', lat: 49.1, lon: 37 },
    { name: 'Вербівськ', kind: 'town', lat: 49.2, lon: 37 },
    { name: "Мар'янове", kind: 'village', lat: 49.3, lon: 37 },
    { name: 'Суверба', kind: 'village', lat: 49.4, lon: 37 }
  ], { bundled: false });
  const names = q => gazetteer.search(q).map(e => e.name).join('|');

  it('менше трьох символів - мовчить', () => {
    load();
    eq(names('ве'), '');
    eq(names('м. ве'), '');
  });
  it('точна назва перша, далі початок назви, далі початок слова', () => {
    load();
    eq(names('вербівка'), 'Вербівка|Нова Вербівка');
    eq(names('Верб'), 'Вербівськ|Вербівка|Нова Вербівка');
  });
  it('приставка й різновид апострофа не заважають', () => {
    load();
    eq(names('с. Марʼян'), "Мар'янове");
    eq(names('н.п. мар’янове'), "Мар'янове");
  });
  it('координата назвою не стає', () => {
    gazetteer.loadOsm(gazetteer.pack(PLACES()));
    eq(gazetteer.search('37U CQ 26250 85845').length, 0);
    ok(gazetteer.search('кле').length > 0);
    gazetteer.clear();
  });
});

describe('gazetteer - назви населених пунктів', () => {
  const pts = [
    { name: 'Слов’янськ', lat: 48.8570, lon: 37.6060, extra: { type: 'city' } },
    { name: 'Маяки', lat: 48.9600, lon: 37.7000, extra: { type: 'village' } },
    { name: 'Райгородок', lat: 48.8900, lon: 37.5000, extra: {} }
  ];
  it('нічого не вбудовано: порожній довідник за замовчуванням', () => {
    gazetteer.clear();
    eq(gazetteer.count(), 0);
    eq(gazetteer.resolve(48.86, 37.61, 15000), null);
  });
  it('завантаження та пошук найближчого', () => {
    eq(gazetteer.load(gazetteer.fromPoints(pts, 'type'), { fileName: 'test' }), 3);
    const r = gazetteer.resolve(48.8580, 37.6070, 15000);
    eq(r.name, 'Слов’янськ');
    ok(r.dist < 200, 'відстань ' + r.dist);
  });
  it('місто отримує префікс «м.», решта «н.п. »', () => {
    eq(gazetteer.resolve(48.8580, 37.6070, 15000).label, 'м.Слов’янськ');
    eq(gazetteer.resolve(48.9601, 37.7001, 15000).label, 'н.п. Маяки');
  });
  it('поза радіусом повертає null', () => {
    eq(gazetteer.resolve(50.5, 30.5, 15000), null);
  });
  it('охоплення рахується правильно', () => {
    const c = gazetteer.coverage([{ settlement: 'Маяки' }, { settlement: null }, { settlement: '  ' }]);
    eq(c.withName, 1); eq(c.missing, 2); eq(c.total, 3);
  });
  it('записи без координат відкидаються', () => {
    eq(gazetteer.load([{ name: 'X', lat: 999, lon: 0 }, { name: 'Y', lat: 49, lon: 37 }]), 1);
    gazetteer.clear();
  });
});

describe('gazetteer.placeOnly - лише населений пункт', () => {
  const p = gazetteer.placeOnly;
  it('район, область і громада відкидаються', () => {
    eq(p('Вишнове, Умовний район, Умовна область'), 'Вишнове');
    eq(p('Умовна область, Умовний р-н, Вишнове'), 'Вишнове');
    eq(p('Вишнове (Умовна громада)'), 'Вишнове');
    eq(p('м. Вишневе (Умовна обл.)'), 'м. Вишневе');
  });
  it('без населеного пункту місця немає', () => {
    eq(p('Умовний район'), '');
    eq(p('Умовна обл., Умовний район'), '');
    eq(p(null), ''); eq(p('  '), '');
  });
  it('назва, схожа на район чи громаду, лишається назвою', () => {
    eq(p('Районне'), 'Районне');
    eq(p('Громадське, Умовна область'), 'Громадське');
    eq(p('Обласне'), 'Обласне');
  });
  it('доповідь і відповідь за координатою називають лише його', () => {
    const at = (settlement) => ({ name: 'Липа-7', lat: 49.4, lon: 36.4, settlement });
    const full = at('Вишнове, Умовний район, Умовна область');
    const r = matcher.match([full], { mining: [{ name: 'М', lat: 49.40036, lon: 36.4 }] }, 100);
    ok(report.brief(r, { type: 'mining' }).indexOf('м в н.п. Вишнове.') > 0,
       report.brief(r, { type: 'mining' }));
    const probe = (s) => report.probeItems({ lat: 49.40036, lon: 36.4 }, [at(s)], 100)[0];
    eq(probe('м. Вишневе (Умовна обл.)').settlement, 'м. Вишневе');
    eq(probe('Умовний район').settlement, null);
    eq(full.settlement, 'Вишнове, Умовний район, Умовна область');
  });
});

describe('категорія в доповіді й повідомленні', () => {
  const lipa = { name: 'Липа-7', lat: 49.4, lon: 36.4, settlement: 'Липове' };
  const r = matcher.match([lipa], { mining: [{ name: 'М', lat: 49.40036, lon: 36.4 }],
                                    planned: [] }, 100);
  it('повідомлення підрозділу', () => {
    const it0 = report.briefItems(r, { type: 'mining' })[0];
    eq(it0.message({ radius: 100 }),
       'Мінування: «Липа-7», 1 маркер на відстані 40 м в н.п. Липове.');
    eq(it0.message({ radius: 100, anon: true }),
       'Мінування: є маркер до 100 м від «Липа-7» в н.п. Липове.');
  });
  it('доповідь починається з категорії в усіх формах', () => {
    const o = (type, anon) => ({ type, anon, sources: { [type]: { time: '2025-12-31 09:00' } },
                                 now: new Date(2026, 0, 1, 12).getTime() });
    ok(report.brief(r, o('mining')).indexOf('Мінування, дані на 31.12.25, 09:00. В радіусі 100 м') === 0);
    ok(report.brief(r, o('mining', true)).indexOf('Мінування, дані на 31.12.25, 09:00. Є маркери') === 0);
    eq(report.brief(r, { type: 'planned' }),
       'Планові цілі. В радіусі 100 м немає точок інтересу під загрозою.');
  });
});

describe('routes.runs і збіги маршруту', () => {
  const A = (lat, lon) => ({ kind: 'anchor', lat, lon, name: '' });
  const N = (lat, lon, road) => ({ kind: 'node', lat, lon, road: !!road });
  const states = (rt) => routes.runs(rt).map((x) => x.state + ':' + x.path.length).join(' ');
  it('дорога, пряма й ручна ділянка - окремі шматки зі спільними кінцями', () => {
    const rt = { points: [A(49, 37), N(49.05, 37, true), A(49.1, 37), A(49.2, 37),
                          N(49.25, 37), A(49.3, 37)],
                 legs: ['road', 'straight', 'manual'] };
    eq(states(rt), 'road:3 straight:2 manual:3');
    const runs = routes.runs(rt);
    eq(runs[0].path[2].lat, runs[1].path[0].lat);
  });
  it('сусідні ділянки одного роду - один шматок', () => {
    eq(states({ points: [A(49, 37), A(49.1, 37), A(49.2, 37)] }), 'straight:3');
  });
  it('у маршруті вручну пряма - теж проведене вручну', () => {
    eq(states({ manual: true, points: [A(49, 37), A(49.1, 37)], legs: ['straight'] }), 'manual:2');
  });
  it('порожній і з одного пункту - без ліній', () => {
    eq(routes.runs({ points: [] }).length, 0);
    eq(routes.runs({ points: [A(49, 37)] }).length, 0);
  });
});

/* ======================== журнал повідомлень ============================= */
describe('CSV: колонка населеного пункту', () => {
  it('розпізнається за українською назвою', () => {
    const r = parsers.parseCSV('name,lat,lon,населений пункт\nA,48.99,37.80,Маяки\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m);
    eq(p.points[0].settlement, 'Маяки');
  });
  it('розпізнається за англійською назвою', () => {
    const r = parsers.parseCSV('name,lat,lon,settlement\nA,48.99,37.80,Sloviansk\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(parsers.rowsToPoints(r.headers, r.rows, m).points[0].settlement, 'Sloviansk');
  });
  it('відсутня колонка дає null, а не порожній рядок', () => {
    const r = parsers.parseCSV('name,lat,lon\nA,48.99,37.80\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(parsers.rowsToPoints(r.headers, r.rows, m).points[0].settlement, null);
  });
  it('колонка населеного пункту не дублюється в extra', () => {
    const r = parsers.parseCSV('name,lat,lon,населений пункт\nA,48.99,37.80,Маяки\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    const p = parsers.rowsToPoints(r.headers, r.rows, m).points[0];
    eq(p.extra['населений пункт'], undefined);
  });

  /* Вивантаження Дельти кладе населений пункт у вільну колонку коментаря:
     заголовок («comment 5») не каже нічого, а значення каже все. Порядок і
     назви колонок у Дельті можуть змінитися, підпис усередині значення - ні. */
  it('розпізнається за підписом усередині значення, а не за заголовком', () => {
    const r = parsers.parseCSV(
      'name,lat,lon,comment 4,comment 5\n' +
      'A,48.99,37.80,mgrs: 37U CQ 1 2,населений пункт: Кленове\n' +
      'B,49.10,37.90,mgrs: 37U CQ 3 4,населений пункт: Вишнове\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(m.settlement, 4);
    const p = parsers.rowsToPoints(r.headers, r.rows, m).points;
    eq(p[0].settlement, 'Кленове');
    eq(p[1].settlement, 'Вишнове');
  });

  it('підпис знімається зі значення, щоб не повторитись у доповіді', () => {
    // Інакше доповідь каже «в н.п. населений пункт: Вишнове» - підпис двічі.
    eq(parsers.cleanSettlement('населений пункт: Кленове'), 'Кленове');
    eq(parsers.cleanSettlement('Населений пункт - Кленове'), 'Кленове');
    eq(parsers.cleanSettlement('Кленове'), 'Кленове');
    eq(parsers.cleanSettlement(''), '');
    eq(parsers.cleanSettlement(null), '');
  });

  it('колонка з підписом виграє в колонки з назвою-здогадкою', () => {
    const r = parsers.parseCSV(
      'name,lat,lon,адреса,comment 5\n' +
      'A,48.99,37.80,вул. Польова 1,населений пункт: Кленове\n' +
      'B,49.10,37.90,вул. Садова 2,населений пункт: Вишнове\n');
    const m = parsers.guessMapping(r.headers, r.rows);
    eq(parsers.rowsToPoints(r.headers, r.rows, m).points[0].settlement, 'Кленове');
  });
});

/* ======================= список координат текстом ======================== */
describe('parsers.parseTextList - координати зі списку', () => {
  it('нумерований список MGRS', () => {
    const r = parsers.parseTextList('1. 37U CQ 53719 29382\n2. 37U CQ 54479 30475\n');
    eq(r.points.length, 2);
    eq(r.skipped.length, 0);
    eq(r.points[0].srcFormat, 'MGRS');
  });
  it('підпис після тире стає назвою', () => {
    const r = parsers.parseTextList('3. 37U CQ 52958 28290 - пункт-3');
    eq(r.points[0].name, 'пункт-3');
  });
  it('підпис перед двокрапкою теж стає назвою', () => {
    const r = parsers.parseTextList('Склад: 49.00000, 37.00000');
    eq(r.points[0].name, 'Склад');
  });
  it('дефіс у назві не ріже рядок', () => {
    const r = parsers.parseTextList('Вузол-3.0 - 37U CQ 53719 29382');
    eq(r.points[0].name, 'Вузол-3.0');
  });
  it('рядок без координат потрапляє у пропущені, а не вгадується', () => {
    const r = parsers.parseTextList('Перелік координат на звірку\n37U CQ 53719 29382');
    eq(r.points.length, 1);
    eq(r.skipped.length, 1);
    eq(r.skipped[0].line, 1);
  });
  it('повтори координат відкидаються', () => {
    const r = parsers.parseTextList('37U CQ 53719 29382\n37U CQ 53719 29382');
    eq(r.points.length, 1);
    eq(r.duplicates, 1);
  });
  it('безіменні точки отримують порядковий номер', () => {
    const r = parsers.parseTextList('37U CQ 53719 29382\n37U CQ 54479 30475');
    eq(r.points[0].name, 'Точка 1');
    eq(r.points[1].name, 'Точка 2');
  });
  it('порожній текст не падає', () => {
    const r = parsers.parseTextList('');
    eq(r.points.length, 0); eq(r.skipped.length, 0);
  });
  it('таблиця через табуляцію: назва ліворуч, MGRS без пробілів праворуч', () => {
    const r = parsers.parseTextList(
      'Вузол «Клен»\t37UCQ5371929382\n' +
      'місце зберігання\t37UCQ5447930475');
    eq(r.points.length, 2);
    eq(r.skipped.length, 0);
    eq(r.points[0].name, 'Вузол «Клен»');
    eq(r.points[1].name, 'місце зберігання');
    eq(r.points[0].srcFormat, 'MGRS');
  });
  it('кілька пробілів поспіль - теж розділювач', () => {
    const r = parsers.parseTextList('об’єкт на звірку   37U CQ 53719 29382');
    eq(r.points.length, 1);
    eq(r.points[0].name, 'об’єкт на звірку');
  });
  it('назва праворуч від координати, без тире', () => {
    const r = parsers.parseTextList('37UCQ5371929382\tВузол «Клен»');
    eq(r.points.length, 1);
    eq(r.points[0].name, 'Вузол «Клен»');
  });
  it('MGRS із непарною кількістю цифр: пропущено з поясненням', () => {
    const r = parsers.parseTextList('місце зберігання\t37UCQ537192938');
    eq(r.points.length, 0);
    eq(r.skipped.length, 1);
    ok(/непарн/.test(r.skipped[0].reason), r.skipped[0].reason);
  });
  it('речення з двома числами координатою не стає', () => {
    const r = parsers.parseTextList('Вийшли о 7 ранку, пройшли 12 кілометрів');
    eq(r.points.length, 0);
    eq(r.skipped.length, 1);
  });
  it('заголовок над таблицею не ламає розбір решти', () => {
    const r = parsers.parseTextList(
      'Планові цілі противника\n\n\nПункт-1\t37UCQ5371929382\nПункт-2\t37UCQ5447930475');
    eq(r.points.length, 2);
    eq(r.skipped.length, 1);
    eq(r.skipped[0].line, 1);
  });
});

/* ===================== Маршрути руху й переправи ========================= */
describe('routes - маршрут як обʼєкт зіставлення', () => {
  const mk = (pts) => {
    const r = routes.newRoute('Маршрут-1');
    r.points = pts.map(([lat, lon, kind]) => ({ kind: kind || 'anchor', lat, lon, name: '' }));
    return r;
  };
  it('лінія з двох опорних точок віддається точкою з геометрією', () => {
    const p = routes.asPoint(mk([[49.5, 36.5], [49.5, 36.6]]));
    eq(p.geom.kind, 'line');
    eq(p.geom.path.length, 2);
    eq(p.name, 'Маршрут-1');
  });
  it('позначка стоїть на середині лінії, а не на першій вершині', () => {
    const p = routes.asPoint(mk([[49.5, 36.5], [49.5, 36.6]]));
    ok(Math.abs(p.lon - 36.55) < 1e-6, String(p.lon));
  });
  it('маршрут з однієї точки лишається точкою без геометрії', () => {
    const p = routes.asPoint(mk([[49.5, 36.5]]));
    eq(p.geom, undefined);
  });
  it('порожній маршрут у зіставлення не йде', () => {
    eq(routes.asPoint(mk([])), null);
  });
  it('вузли входять у лінію нарівні з опорними точками', () => {
    const r = mk([[49.5, 36.5], [49.4, 36.55, 'node'], [49.5, 36.6]]);
    eq(routes.path(r).length, 3);
    eq(routes.anchors(r).length, 2);
  });
});

describe('routes - переправи', () => {
  const leg = () => {
    const r = routes.newRoute('Маршрут-1');
    r.points = [{ kind: 'anchor', lat: 49.5, lon: 36.5, name: 'Вишневе' },
                { kind: 'anchor', lat: 49.5, lon: 36.6, name: 'Липове' }];
    return r;
  };
  const closed = { id: 'c1', name: 'Міст', lat: 49.5, lon: 36.55, state: 'closed' };
  const okCross = { id: 'c2', name: 'Брід', lat: 49.47, lon: 36.55, state: 'ok' };

  it('непрохідна на лінії знаходиться й називається', () => {
    const p = routes.passability(leg(), [closed]);
    eq(p.level, 'err');
    ok(/Міст/.test(p.text), p.text);
  });
  it('переправа осторонь маршруту його не стосується', () => {
    eq(routes.passability(leg(), [okCross]), null);
  });
});

/* Синтетична сітка доріг: кроки по 0.01°, координати круглі.
     1 --- 2 --- 3      верхня, пряма дорога
     |           |
     4 --- 5 --- 6      нижня, об'їзд
   7 - 8 осторонь, ні з чим не звʼязані. */
const ROADNET = () => ({
  osm3s: { timestamp_osm_base: '2026-01-01T00:00:00Z' },
  elements: [
    [1, 49.02, 37.00], [2, 49.02, 37.02], [3, 49.02, 37.04],
    [4, 49.00, 37.00], [5, 49.00, 37.02], [6, 49.00, 37.04],
    [7, 49.05, 37.00], [8, 49.05, 37.01]
  ].map(([id, lat, lon]) => ({ type: 'node', id, lat, lon })).concat([
    { type: 'way', id: 1, nodes: [1, 2, 3], tags: { highway: 'secondary' } },
    { type: 'way', id: 2, nodes: [1, 4, 5, 6, 3], tags: { highway: 'track' } },
    { type: 'way', id: 3, nodes: [7, 8], tags: { highway: 'residential' } }
  ])
});
const roadGraph = (json) => roads.build([roads.pack(json || ROADNET()).pack]);
const at = (lat, lon) => ({ lat, lon });

describe('roads - що йде назовні', () => {
  it('запит містить номер району й жодної координати', () => {
    const q = roads.query(11978037);
    ok(q.includes('area(3611978037)'), q);
    ok(!/\d+\.\d+/.test(q), 'у запиті є дробове число: ' + q);
  });
  it('чогось, крім номера з переліку, запит не приймає', () => {
    ['49.1,37.2', 1, null, '11978037);node(1'].forEach((bad) => {
      let threw = false;
      try { roads.query(bad); } catch (e) { threw = true; }
      ok(threw, String(bad));
    });
  });
});

describe('roads - район за координатою', () => {
  it('визначається на пристрої, за вбудованими межами', () => {
    eq(roads.districtsFor([at(48.7, 37.5)]).map((d) => d.name).join(), 'Краматорський район');
  });
  it('знає всю Україну, і райони з однаковою назвою різняться областю', () => {
    [[50.91, 34.80, 'Сумський район, Сумська область'],
     [47.84, 35.14, 'Запорізький район, Запорізька область'],
     [51.50, 31.29, 'Чернігівський район, Чернігівська область'],
     [46.63, 32.61, 'Херсонський район, Херсонська область'],
     [50.45, 30.52, 'Київ']].forEach(([lat, lon, name]) => {
      eq(roads.fullName(roads.districtAt(lat, lon)), name);
      ok(roads.query(roads.districtAt(lat, lon).id).length > 50);
    });
    eq(roads.districts().length, 138);
    eq(new Set(roads.districts().map((d) => d.id)).size, 138);
  });
  it('потрібний район не губиться ніде', () => {
    let n = 0;
    for (let lat = 46.5; lat < 52; lat += 0.25) {
      for (let lon = 23; lon < 40; lon += 0.25) {
        const d = roads.districtAt(lat, lon);
        if (!d) continue;
        n++;
        ok(roads.districtsFor([at(lat, lon)]).includes(d), lat + ' ' + lon);
      }
    }
    ok(n > 600, 'точок у районах: ' + n);
  });
  it('за межами України районів немає', () => {
    eq(roads.districtsFor([at(52.23, 21.01)]).length, 0);
    eq(roads.districtAt(45, 31), null);
  });
  it('шлях між районами бере й ті, крізь які проходить', () => {
    const n = roads.districtsFor([at(50, 36.2), at(48.7, 37.5)]).map((d) => d.name);
    ok(n.length > 2 && n.includes('Ізюмський район'), n.join());
  });
});

describe('roads - пакет доріг', () => {
  it('туди й назад без втрат', () => {
    const p = roads.pack(ROADNET());
    eq(p.ways, 3);
    eq(p.date, '2026-01-01');
    const u = roads.unpack(p.pack);
    eq(u.lat.length, 8);
    eq(u.lat[0], 49020000);
    eq(u.ways[1].refs.length, 5);
  });
  it('обірвана відповідь - помилка, а не пів району', () => {
    const bad = ROADNET();
    bad.remark = 'runtime error: Query timed out';
    let msg = '';
    try { roads.pack(bad); } catch (e) { msg = e.message; }
    ok(msg, 'обірвану відповідь прийнято');
  });
  it('сміття у відповіді відкидається', () => {
    const j = ROADNET();
    j.elements.push(null, { type: 'node', id: 9, lat: 'x', lon: 999 },
      { type: 'way', id: 9, nodes: [1, 9], tags: { highway: 'track' } },
      { type: 'way', id: 10, nodes: [1, 5], tags: { highway: 'constructor' } });
    eq(roads.pack(j).ways, 3);
  });
});

describe('боєздатність точок', () => {
  const pt = (name, lat, combat) => ({ name, lat, lon: 36.5, combat });
  it('стан переходить на ту саму назву на тому самому місці', () => {
    const fresh = [pt('Клен-7', 49.5), pt('Липа-7', 49.6), pt('Клен-7', 49.7)];
    eq(globalThis.EA.matcher.carryCombat([pt('Клен-7', 49.5, 'unfit'), pt('Липа-7', 49.6)], fresh), 1);
    eq(fresh.map((p) => globalThis.EA.matcher.isUnfit(p)).join(), 'true,false,false');
  });
  it('невідоме значення стану перевірки не вимикає', () => {
    const fresh = [pt('Клен-7', 49.5)];
    eq(globalThis.EA.matcher.carryCombat([pt('Клен-7', 49.5, 'x')], fresh), 0);
    ok(!globalThis.EA.matcher.isUnfit(pt('Клен-7', 49.5, 'x')));
    ok(!globalThis.EA.matcher.isUnfit(pt('Клен-7', 49.5, 'ready')));
  });
});

describe('roads - мости й броди з карти', () => {
  /* Міст двома відрізками поспіль, другий міст за кілометр, брід точкою. */
  const withBridges = () => {
    const j = ROADNET();
    [[20, 49.02, 37.0200], [21, 49.02, 37.0205], [22, 49.02, 37.0210],
     [23, 49.00, 37.0200], [24, 49.00, 37.0204]]
      .forEach(([id, lat, lon]) => j.elements.push({ type: 'node', id, lat, lon }));
    j.elements.push(
      { type: 'node', id: 4, lat: 49.00, lon: 37.00, tags: { ford: 'yes' } },
      { type: 'way', id: 20, nodes: [20, 21], tags: { highway: 'secondary', bridge: 'yes' } },
      { type: 'way', id: 21, nodes: [21, 22], tags: { highway: 'secondary', bridge: 'yes', 'bridge:name': 'Міст-А' } },
      { type: 'way', id: 22, nodes: [23, 24], tags: { highway: 'track', bridge: 'yes' } },
      { type: 'way', id: 23, nodes: [7, 8], tags: { highway: 'track', bridge: 'no' } },
      { type: 'way', id: 24, nodes: [7, 8], tags: { railway: 'rail', bridge: 'yes' } });
    return j;
  };
  const list = () => roads.known([roads.pack(withBridges())]);

  it('міст кількома відрізками - один міст, залізничний і bridge=no - не беруться', () => {
    eq(list().map((c) => c.kind).sort().join(), 'bridge,bridge,ford');
    eq(list().filter((c) => c.name === 'Міст-А').length, 1);
  });
  it('дороги від мостів не змінюються, а старий запис мостів просто не має', () => {
    eq(roads.unpack(roads.pack(ROADNET()).pack).ways.length, 3);
    eq(roads.pack(ROADNET()).cross.length, 0);
    eq(roads.known([{ pack: 'x' }]).length, 0);
  });
  it('той самий міст із двох районів приходить один раз', () => {
    const p = roads.pack(withBridges());
    eq(roads.known([p, p]).length, 3);
  });
  it('на маршруті лише те, що на лінії', () => {
    const on = roads.knownOn(list(), [at(49.02, 37), at(49.02, 37.04)]);
    eq(on.length, 1);
    eq(on[0].name, 'Міст-А');
    eq(roads.knownOn(list(), []).length, 0);
  });
  it('лічба словами', () => {
    eq(routes.knownCount(list()), '2 мости, 1 брід');
    eq(routes.knownCount([]), '');
  });
});

describe('roads - прокладання', () => {
  const A = at(49.0201, 37.001), B = at(49.0201, 37.039);
  it('іде швидшою дорогою', () => {
    const r = roads.route(roadGraph(), A, B);
    ok(r.path.every((p) => Math.abs(p.lat - 49.02) < 1e-6), JSON.stringify(r.path));
    ok(Math.abs(geo.pathLength(r.path) - geo.haversine(49.02, 37.001, 49.02, 37.039)) < 2);
  });
  it('закрите місце обходить іншою дорогою', () => {
    const r = roads.leg(roadGraph(), A, B, [at(49.02, 37.02)], 100);
    eq(r.detour, true);
    ok(r.path.some((p) => p.lat === 49), 'обʼїзду немає');
    ok(geo.nearestOnPath(49.02, 37.02, r.path).dist > 100);
  });
  it('обійти нічим - дорога лишається й називає перешкоду', () => {
    const shut = [at(49.02, 37.02), at(49.00, 37.02)];
    const r = roads.leg(roadGraph(), A, B, shut, 100);
    eq(r.blocked.length, 1);
    ok(!r.detour);
  });
  it('односторонню проти руху не бере', () => {
    const j = ROADNET();
    j.elements.find((e) => e.type === 'way' && e.id === 1).tags.oneway = 'yes';
    const g = roadGraph(j);
    ok(roads.route(g, A, B).path.every((p) => p.lat > 49.01), 'за рухом');
    ok(roads.route(g, B, A).path.some((p) => p.lat === 49), 'проти руху');
  });
  it('обидва пункти на одній дорозі', () => {
    const r = roads.route(roadGraph(), at(49.02, 37.005), at(49.02, 37.015));
    ok(Math.abs(geo.pathLength(r.path) - geo.haversine(49.02, 37.005, 49.02, 37.015)) < 2);
  });
  it('далеко від доріг - null, а не вигадана лінія', () => {
    eq(roads.route(roadGraph(), A, at(49.3, 37.5)), null);
  });
  it('відрізаний шматок не ловить пункт: береться головна мережа', () => {
    const r = roads.route(roadGraph(), at(49.045, 37.005), B);
    ok(r && r.path[0].lat === 49.02, JSON.stringify(r));
  });
  it('два райони зшиваються, дорога через межу не двоїться', () => {
    const west = ROADNET(), east = ROADNET();
    west.elements = west.elements.filter((e) => e.type === 'node' || e.id === 1);
    east.elements = east.elements.filter((e) => e.type === 'node' || e.id !== 3);
    const g = roads.build([roads.pack(west).pack, roads.pack(east).pack]);
    eq(g.edges.length, 2);
    ok(roads.leg(g, A, B, [at(49.02, 37.02)], 100).detour);
  });
  it('пункт осторонь дороги зберігає місце виїзду', () => {
    const path = [at(49.02, 37.0), at(49.02, 37.02), at(49.02, 37.04)];
    eq(roads.nodesOf(path, at(49.02, 37.0), at(49.03, 37.04)).length, 2);
    ok(roads.nodesOf(path, path[0], path[2]).every((n) => n.road && n.kind === 'node'));
  });
});

describe('routes.legState - чим є ділянка', () => {
  const A = (lat, lon) => ({ kind: 'anchor', lat, lon, name: '' });
  const N = (lat, lon) => ({ kind: 'node', lat, lon });
  const RD = (lat, lon) => ({ kind: 'node', lat, lon, road: true });

  it('коротка пряма дорога без вузлів лишається дорогою', () => {
    const kept = { points: [A(49, 37), A(49.1, 37.1)], legs: ['road'] };
    eq(routes.legState(kept, 0), 'road');
    const guess = { points: [A(49, 37), A(49.1, 37.1)] };
    eq(routes.legState(guess, 0), 'straight');
  });

  it('у старої бази ознакою лишаються вершини дороги', () => {
    const rt = { points: [A(49, 37), RD(49.05, 37.05), A(49.1, 37.1),
                          N(49.15, 37.15), A(49.2, 37.2)] };
    eq(routes.legState(rt, 0), 'road');
    eq(routes.legState(rt, 1), 'manual');
  });

  it('setLegState пише одну ділянку й підганяє довжину', () => {
    const rt = { points: [A(49, 37), A(49.1, 37.1), A(49.2, 37.2)] };
    routes.setLegState(rt, 1, 'road');
    eq(rt.legs.join(','), 'straight,road');
    eq(routes.legCount(rt), 2);
  });
});

describe('routes - ведення вручну й старі записи', () => {
  const A = (lat, lon) => ({ kind: 'anchor', lat, lon, name: '' });
  const pts = [A(49, 37), A(49.1, 37.1)];

  it('імпорт зберігає стан ділянок і ручне ведення', () => {
    const rt = routes.cleanRoute({ id: 'r', manual: true, legs: ['road'], points: pts });
    eq(rt.manual, true);
    eq(rt.legs.join(','), 'road');
  });
  it('колишнє «вручну» лишається ручним, решта старих полів зникає', () => {
    const got = JSON.parse(routes.exportJson(
      [{ id: 'r', net: 'manual', keep: { 'point:1@49.000000,37.000000': true }, points: pts }], []));
    eq(got.routes[0].manual, true);
    ok(!('net' in got.routes[0]) && !('keep' in got.routes[0]));
  });
});

describe('routes - стрічка маршруту', () => {
  it('пункти стоять на своїх метрах, вузли не рахуються', () => {
    const rt = EA.routes.newRoute('Маршрут');
    rt.points = [{ kind: 'anchor', lat: 49, lon: 37 }, { kind: 'node', lat: 49, lon: 37.05 },
                 { kind: 'anchor', lat: 49, lon: 37.1 }];
    const at = EA.routes.stopsAlong(rt);
    eq(at.length, 2);
    eq(at[0], 0);
    ok(Math.abs(at[1] - EA.routes.length(rt)) < 0.01, 'останній пункт - увесь маршрут');
  });
  it('ближчі за межу зводяться в одну позначку, дальші - ні', () => {
    const g = EA.routes.tapeGroups([{ x: 100 }, { x: 10 }, { x: 30 }, { x: 126 }], 26);
    eq(g.map(q => q.items.length).join(), '2,1,1');
    eq(g[0].x, 20);
  });
});

describe('routes - обходи й переправи на лінії', () => {
  const A = { kind: 'anchor', lat: 49, lon: 37 }, B = { kind: 'anchor', lat: 49, lon: 37.1 };
  const made = () => {
    const rt = EA.routes.newRoute('Маршрут');
    rt.points = [Object.assign({}, A), Object.assign({}, B)];
    rt.legs = ['road'];
    rt.avoids = [{ key: EA.routes.pairKey(A, B), ids: ['x1'] }];
    return rt;
  };

  it('обхід чинний, доки пункти стоять на місці', () => {
    const rt = made();
    ok(EA.routes.legState(rt, 0) === 'road', 'ділянка лежить на дорозі');
    ok(EA.routes.avoids(rt, 'x1'));
    ok(!EA.routes.avoids(rt, 'x2'));
    rt.points[1].lon = 37.2;
    ok(!EA.routes.avoids(rt, 'x1'), 'пункт пересунули - обхід нічого не каже');
  });

  it('запис про обхід переживає збереження, а стара дорога в нього не йде', () => {
    const rt = made();
    rt.avoids[0].was = [{ lat: 49, lon: 37 }];
    const back = EA.routes.cleanRoute(JSON.parse(JSON.stringify(rt)));
    ok(EA.routes.avoids(back, 'x1'));
    eq(back.avoids[0].was, undefined);
  });

  it('відрізок біля переправи має задану довжину й не виходить за лінію', () => {
    const p = [A, B], half = 200;
    const bit = EA.routes.around(p, 49, 37.05, half);
    const len = EA.geo.haversine(bit[0].lat, bit[0].lon, bit[1].lat, bit[1].lon);
    ok(Math.abs(len - 2 * half) < 2, 'довжина ' + len);
    eq(EA.routes.around(p, 49, 37, half)[0].lon, 37);
  });

  it('нова переправа дістає вибраний стан, а невідомий стає прохідним', () => {
    eq(EA.routes.newCrossing(49, 37, '', 'closed').state, 'closed');
    eq(EA.routes.newCrossing(49, 37, '', 'щось').state, 'ok');
  });
});

describe('routes.reorder - порядок пунктів', () => {
  const A = (name) => ({ kind: 'anchor', lat: 49, lon: 37, name });
  const N = (name) => ({ kind: 'node', lat: 49, lon: 37, name });
  const RD = () => ({ kind: 'node', lat: 49, lon: 37, road: true });
  const names = (pts) => pts.map(p => p.name || (p.road ? 'rd' : '?')).join(',');

  it('пункт іде назад і стає перед ціллю', () => {
    const pts = [A('а'), A('б'), A('в')];
    eq(names(routes.reorder(pts, 2, 0)), 'в,а,б');
  });
  it('пункт іде вперед і стає після цілі', () => {
    const pts = [A('а'), A('б'), A('в')];
    eq(names(routes.reorder(pts, 0, 2)), 'б,в,а');
  });
  it('ручні вузли їдуть за своїм пунктом', () => {
    const pts = [A('а'), N('а1'), N('а2'), A('б'), A('в')];
    eq(names(routes.reorder(pts, 0, 4)), 'б,в,а,а1,а2');
  });
  it('вершини дороги не переносяться', () => {
    const pts = [A('а'), RD(), A('б')];
    eq(names(routes.reorder(pts, 0, 2)), 'rd,б,а');
  });
  it('той самий номер і чужий номер нічого не ламають', () => {
    const pts = [A('а'), A('б')];
    eq(names(routes.reorder(pts, 1, 1)), 'а,б');
    eq(names(routes.reorder(pts, 0, 9)), 'а,б');
    eq(names(routes.reorder(null, 0, 1)), '');
  });
  it('вхідний перелік не чіпається', () => {
    const pts = [A('а'), A('б')];
    routes.reorder(pts, 0, 1);
    eq(names(pts), 'а,б');
  });
  it('позначка `road` переживає cleanRoute', () => {
    const rt = routes.cleanRoute({ id: 'r', points: [
      { kind: 'anchor', lat: 49, lon: 37 },
      { kind: 'node', lat: 49.1, lon: 37.1, road: true }] });
    eq(rt.points[1].road, true);
    eq(rt.points[0].road, false);
  });
});

describe('routes - чужі формати вивантаження', () => {
  const rt = routes.cleanRoute({ id: 'r1', name: 'Маршрут-1', points: [
    { kind: 'anchor', lat: 49, lon: 37, name: 'Вузол-3.0' },
    { kind: 'node', lat: 49.1, lon: 37.1 },
    { kind: 'anchor', lat: 49.2, lon: 37.2 }] });
  const cx = routes.cleanCrossing({ id: 'c1', name: 'Міст-1', lat: 49.05, lon: 37.05,
                                    state: 'closed', note: 'до 10 т' });

  it('GeoJSON: маршрут - лінія, переправа - точка, lon перед lat', () => {
    const g = JSON.parse(routes.toGeoJson([rt], [cx]));
    eq(g.type, 'FeatureCollection');
    eq(g.features.length, 2);
    eq(g.features[0].geometry.type, 'LineString');
    eq(g.features[0].geometry.coordinates[0].join(','), '37,49');
    eq(g.features[0].properties.kind, 'route');
    eq(g.features[1].geometry.type, 'Point');
    eq(g.features[1].properties.state, 'closed');
  });
  it('GeoJSON: маршрут з однієї точки лінією не стає', () => {
    const one = routes.cleanRoute({ id: 'r2', points: [{ kind: 'anchor', lat: 49, lon: 37 }] });
    eq(JSON.parse(routes.toGeoJson([one], [])).features.length, 0);
  });
  it('CSV: рядок на точку, заголовок першим', () => {
    const rows = routes.toCsv([rt], [cx]).split('\r\n');
    eq(rows.length, 5);
    ok(rows[0].indexOf('широта') > 0, rows[0]);
    ok(rows[1].indexOf('опорна') > 0, rows[1]);
    ok(rows[2].indexOf('вузол') > 0, rows[2]);
    ok(rows[4].indexOf('переправа') === 0, rows[4]);
  });
  it('CSV: клітинка-формула знешкоджується', () => {
    const bad = routes.cleanCrossing({ id: 'c2', name: '=HYPERLINK("x")',
                                       lat: 49, lon: 37, state: 'ok' });
    const rows = routes.toCsv([], [bad]).split('\r\n');
    ok(rows[1].indexOf("'=") > 0, rows[1]);
  });
  it('CSV: кома й лапки в назві не ламають рядок', () => {
    const q = routes.cleanCrossing({ id: 'c3', name: 'Міст, "старий"',
                                     lat: 49, lon: 37, state: 'ok' });
    const row = routes.toCsv([], [q]).split('\r\n')[1];
    ok(row.indexOf('""старий""') > 0, row);
    ok(row.charAt(row.indexOf('Міст') - 1) === '"', row);
  });
});

describe('routes - запит на логістику', () => {
  const full = () => {
    const r = routes.newRoute('Маршрут-1');
    r.points = [{ kind: 'anchor', lat: 49.5, lon: 36.5, name: 'Вишневе' },
                { kind: 'node', lat: 49.5, lon: 36.55 },
                { kind: 'anchor', lat: 49.5, lon: 36.6, name: 'Липове' }];
    r.fields = { unit: 'Підрозділ-7', kind: 'логістика', goal: 'майно',
                 date: '01.01.26', from: '08:00', to: '12:00',
                 back: 'світловий день', vehicle: 'Форд-200', crew: 'Json, Клен' };
    return r;
  };
  it('форма запиту стала: рядки й порядок не плавають', () => {
    const t = routes.logiText(full());
    ok(t.startsWith('Запит на логістику.'), t.slice(0, 40));
    ok(t.endsWith('Прошу дозвіл на переміщення.'), t.slice(-40));
    ok(t.includes('Початок руху : 01.01.26. Час виїзду орієнтовано 08:00 тривалість 12:00.'), t);
  });
  it('кінець руху - початок плюс тривалість, з переходом через добу, місяць і рік', () => {
    const end = (date, from, to) => routes.endText({ fields: { date, from, to } });
    eq(end('02.01.27', '23:45', '18:45'), 'дата 03.01.27 час 18:30');
    eq(end('01.01.26', '08:00', '04:00'), 'дата 01.01.26 час 12:00');
    eq(end('31.12.2026', '20:00', '05:30'), 'дата 01.01.27 час 01:30');
    eq(end('28.02.28', '23:00', '01:00'), 'дата 29.02.28 час 00:00');
  });
  it('без дати, початку чи тривалості кінець не вигадується', () => {
    [['', '08:00', '04:00'], ['01.01.26', '', '04:00'], ['01.01.26', '08:00', ''], ['31.02.26', '08:00', '04:00']]
      .forEach(([date, from, to]) => eq(routes.endText({ fields: { date, from, to } }), ''));
  });
  it('кінець руху з датою не запамʼятовується, словами - так', () => {
    eq(routes.rememberAll({}, { fields: { back: 'дата 03.01.27 час 18:30' } }).back, undefined);
    eq(routes.rememberAll({}, { fields: { back: 'світловий день' } }).back.join(), 'світловий день');
  });
  it('перелік місць - опорні точки, без вузлів', () => {
    eq(routes.places(full()).join(' - '), 'Вишневе - Липове');
  });
  it('незаповнене поле лишається рядком, а не зникає', () => {
    const r = full();
    r.fields.vehicle = '';
    const t = routes.logiText(r);
    ok(t.includes('Засіб: не вказано.'), t);
    eq(routes.missing(r).join(''), 'Засіб');
  });
  it('повний запит не має незаповнених полів', () => {
    eq(routes.missing(full()).length, 0);
  });
});

describe('routes - памʼять полів', () => {
  it('нове значення стає першим і не дублюється', () => {
    let m = routes.remember({}, 'unit', 'Підрозділ-7');
    m = routes.remember(m, 'unit', 'Підрозділ-9');
    m = routes.remember(m, 'unit', 'Підрозділ-7');
    eq(m.unit.join(','), 'Підрозділ-7,Підрозділ-9');
  });
  it('порожнє не запамʼятовується', () => {
    eq((routes.remember({}, 'unit', '   ').unit || []).length, 0);
  });
  it('перелік не росте без межі', () => {
    let m = {};
    for (let i = 0; i < routes.MEMO_MAX + 10; i++) m = routes.remember(m, 'crew', 'екіпаж-' + i);
    eq(m.crew.length, routes.MEMO_MAX);
  });
  it('запамʼятовується лише те, що повторюється з рейсу в рейс', () => {
    const r = routes.newRoute('Маршрут-1');
    r.fields = { unit: 'Підрозділ-7', date: '01.01.26' };
    const m = routes.rememberAll({}, r);
    eq((m.unit || []).length, 1);
    eq(m.date, undefined);
  });
  it('кілька через кому - кілька значень, без повторів', () => {
    let m = routes.remember({}, 'crew', 'Клен-7');
    m = routes.remember(m, 'crew', 'Липа-2, Клен-7,  Вузол-3; липа-2');
    eq(m.crew.join('|'), 'Липа-2|Клен-7|Вузол-3');
  });
  it('вибране додається до поля, а не заміняє, і не повторюється', () => {
    eq(routes.addValue('', 'Клен-7'), 'Клен-7');
    eq(routes.addValue('Клен-7', 'Липа-2'), 'Клен-7, Липа-2');
    eq(routes.addValue('Клен-7, Липа-2', 'клен-7'), 'Клен-7, Липа-2');
    eq(routes.addValue('Клен-7, Ли', 'Липа-2'), 'Клен-7, Липа-2');
    eq(routes.addValue('Клен, ', 'Клен-7'), 'Клен, Клен-7');
  });
  it('збережене рядком із комами розкладається', () => {
    const m = routes.splitStored({ crew: ['Клен-7, Липа-2', 'Липа-2'], unit: 'зіпсовано' });
    eq(m.crew.join('|'), 'Клен-7|Липа-2');
    eq(m.unit, undefined);
  });
  it('прибране значення зникає з переліку', () => {
    const m = routes.forget(routes.remember({}, 'unit', 'Підрозділ-7'), 'unit', 'Підрозділ-7');
    eq(m.unit.length, 0);
  });
});

describe('routes - обмін файлами', () => {
  it('свій файл читається назад без втрат', () => {
    const r = routes.newRoute('Маршрут-1');
    r.points = [{ kind: 'anchor', lat: 49.5, lon: 36.5, name: 'Вишневе' },
                { kind: 'node', lat: 49.5, lon: 36.55 }];
    r.fields = { unit: 'Підрозділ-7' };
    r.check = false;
    const back = routes.importJson(routes.exportJson([r], [
      { id: 'c1', name: 'Міст', lat: 49.5, lon: 36.55, state: 'closed' }
    ]));
    eq(back.routes.length, 1);
    eq(back.routes[0].points.length, 2);
    eq(back.routes[0].points[1].kind, 'node');
    eq(back.routes[0].check, false);
    eq(back.routes[0].fields.unit, 'Підрозділ-7');
    eq(back.crossings[0].state, 'closed');
  });
  it('чужий файл не валить розбір, а каже словами', () => {
    ok(routes.importJson('{"format":"щось"}').error, 'мовчить про чужий формат');
    ok(routes.importJson('не json').error, 'мовчить про сміття');
  });
  it('точка поза межами координат відкидається', () => {
    const bad = routes.cleanRoute({ name: 'X', points: [{ lat: 500, lon: 36.5 }] });
    eq(bad, null);
  });
  it('невідомий стан переправи стає прохідною, а не undefined', () => {
    eq(routes.cleanCrossing({ lat: 49.5, lon: 36.5, state: 'щось' }).state, 'ok');
  });
});

/* ===================== MGRS: стабільність запису ========================= */
describe('geo.MGRS - parse -> format не зсуває цифри', () => {
  it('точність 3..5: повторний запис збігається з вихідним', () => {
    let bad = 0, sample = null;
    for (let p = 3; p <= 5; p++) {
      for (let lat = 44.5; lat <= 52; lat += 0.37) {
        for (let lon = 22.5; lon <= 40; lon += 0.53) {
          const s = geo.wgs84ToMgrs(lat, lon, p);
          const back = geo.mgrsToWgs84(s);
          const again = geo.wgs84ToMgrs(back.lat, back.lon, p);
          if (s !== again) { bad++; if (!sample) sample = s + ' -> ' + again; }
        }
      }
    }
    eq(bad, 0, 'розбіжностей ' + bad + (sample ? ', напр. ' + sample : ''));
  });
  it('розібрана точка лишається у своїй комірці на всіх точностях', () => {
    for (let p = 1; p <= 5; p++) {
      const cell = Math.pow(10, 5 - p);
      let worst = 0;
      for (let lat = 44.5; lat <= 52; lat += 0.7) {
        for (let lon = 22.5; lon <= 40; lon += 0.9) {
          const b = geo.mgrsToWgs84(geo.wgs84ToMgrs(lat, lon, p));
          worst = Math.max(worst, geo.haversine(lat, lon, b.lat, b.lon));
        }
      }
      ok(worst <= cell * 1.5, 'точність ' + p + ': ' + worst.toFixed(1) + ' м при комірці ' + cell);
    }
  });
});

/* ============================== integrity =============================== */
describe('integrity', () => {
  const MARKER = 'sha256' + '=';
  const enc = (s) => new TextEncoder().encode(s);
  const HEX = 'abcdef0123456789'.repeat(4);   // 64 characters
  const doc = (hash) => '<meta name="ea-build" content="v=1.0.0;date=2026-09-21;' +
                        'size=000000123;' + MARKER + hash + '">tail';

  it('підпис знаходиться в байтах файла', () => {
    eq(integrity.signatureOf(enc(doc(HEX))), HEX);
  });
  it('файл без підпису не видає нічого', () => {
    eq(integrity.signatureOf(enc('<html>звичайна сторінка</html>')), null);
  });
  it('поле підпису зануляється, решта файла недоторкана', () => {
    const src = doc(HEX);
    const zeroed = new TextDecoder().decode(integrity.zeroSignature(enc(src)));
    eq(zeroed, src.replace(HEX, '0'.repeat(64)));
    eq(zeroed.length, src.length);
  });
  it('метадані читаються як числа й рядки', () => {
    const m = integrity.parseMeta('v=1.0.0;date=2026-09-21;size=000000123;' + MARKER + HEX);
    eq(m.version, '1.0.0');
    eq(m.date, '2026-09-21');
    eq(m.size, 123);
    eq(m.sha256, HEX);
  });
  it('підроблене поле підпису (не hex) не приймається', () => {
    eq(integrity.parseMeta('size=1;' + MARKER + 'коротко'), null);
    eq(integrity.signatureOf(enc(doc('zz' + HEX.slice(2)))), null);
  });

  it('файл, підписаний за правилами, проходить перевірку', async () => {
    /* The builder's procedure in miniature: zero the field, hash, write the
       digest back. If check() agreed with anything less, it would not be a
       check at all. */
    const blank = doc('0'.repeat(64));
    const hash = await sha256OfBytes(enc(blank));
    const r = await integrity.checkBytes(enc(doc(hash)), { size: enc(doc(hash)).length });
    eq(r.ok, true);
    eq(r.signed, true);
    eq(r.sizeOk, true);
    eq(r.selfHash, hash);
  });
  it('змінений байт ламає перевірку', async () => {
    const blank = doc('0'.repeat(64));
    const hash = await sha256OfBytes(enc(blank));
    const tampered = doc(hash).replace('tail', 'taiL');
    const r = await integrity.checkBytes(enc(tampered));
    eq(r.ok, false);
    eq(r.signed, true);
  });
  it('невідповідний розмір валить перевірку навіть при збігу хеша', async () => {
    const blank = doc('0'.repeat(64));
    const hash = await sha256OfBytes(enc(blank));
    const r = await integrity.checkBytes(enc(doc(hash)), { size: 999999 });
    eq(r.sizeOk, false);
    eq(r.ok, false);
  });
  it('SHA-256 файла - звичайний, той самий, що дає sha256sum', async () => {
    const bytes = enc('abc');
    const r = await integrity.checkBytes(bytes);
    eq(r.fileHash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    eq(r.signed, false);
    eq(r.ok, false);
  });
});

/* ============================== changelog =============================== */
describe('changelog', () => {
  const log = EA.CHANGELOG;
  /* «1.12.0.b» - бета майбутньої 1.12.0: числова частина та сама, а мітка
     опускає її нижче за випуск без мітки. */
  const num = (v) => v.split('.').filter((x) => /^\d+$/.test(x)).map(Number);
  const tag = (v) => (/^\d+\.\d+\.\d+\.(.+)$/.exec(v) || [])[1] || '';

  it('кожен запис має версію, дату й хоча б один рядок', () => {
    ok(log.length > 0, 'записів немає');
    log.forEach((e) => {
      ok(/^\d+\.\d+\.\d+(\.[a-z][a-z0-9]*)?$/.test(e.version), 'версія: ' + e.version);
      ok(/^\d{4}-\d{2}-\d{2}$/.test(e.date), 'дата у ' + e.version + ': ' + e.date);
      ok(Array.isArray(e.changes) && e.changes.length > 0, 'порожній запис ' + e.version);
      e.changes.forEach((line) => {
        ok(typeof line === 'string' && line.length > 10, 'надто короткий рядок у ' + e.version);
      });
    });
  });

  it('версії йдуть від новішої до старішої, без повторів', () => {
    for (let i = 1; i < log.length; i++) {
      const a = num(log[i - 1].version), b = num(log[i].version);
      const same = a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
      const newer = a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] ||
                    (a[1] === b[1] && a[2] > b[2]))) ||
                    /* той самий номер: бета стоїть під своїм випуском */
                    (same && !!tag(log[i].version) && !tag(log[i - 1].version));
      ok(newer, log[i - 1].version + ' має стояти вище за ' + log[i].version);
    }
  });

  it('версія застосунку дорівнює верхньому запису', () => {
    eq(EA.CONST.APP_VERSION, log[0].version);
    eq(EA.CONST.BUILD_DATE, log[0].date);
  });

  it('рядки змін не містять довгого тире', () => {
    log.forEach((e) => e.changes.forEach((line) => {
      eq(line.indexOf('\u2014'), -1, 'довге тире у ' + e.version);
    }));
  });
});

/* ====================== стійкість до чужих файлів ======================= */
describe('стійкість до ворожого вмісту', () => {
  it('KML з оголошеними сутностями відхиляється, а не розбирається', () => {
    if (!HAS_DOM) { ok(true, 'DOMParser недоступний'); return; }
    const bomb = '<?xml version="1.0"?><!DOCTYPE kml [' +
      '<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">' +
      ']><kml><Document><Placemark><name>&b;</name>' +
      '<Point><coordinates>37,49,0</coordinates></Point></Placemark></Document></kml>';
    let msg = null;
    try { parsers.parseKML(bomb); } catch (e) { msg = e.message; }
    ok(msg && /сутност/i.test(msg), 'повідомлення: ' + msg);
  });

  it('звичайний KML без сутностей розбирається як і раніше', () => {
    if (!HAS_DOM) { ok(true, 'DOMParser недоступний'); return; }
    const good = '<?xml version="1.0"?><kml><Document><Placemark><name>Схил-7</name>' +
      '<Point><coordinates>37.5,49.1,0</coordinates></Point></Placemark></Document></kml>';
    const out = parsers.parseKML(good);
    eq(out.points.length, 1);
    eq(out.points[0].name, 'Схил-7');
  });

  it('розпакування зупиняється на стелі, а не з\'їдає память', () => {
    /* A stored DEFLATE block declares its own length, so a short input can
       claim far more than the ceiling: exactly the shape of a zip bomb. */
    const huge = new Uint8Array(8);
    huge[0] = 0x00;            // stored block, not final
    huge[1] = 0xFF; huge[2] = 0xFF;   // LEN = 65535
    huge[3] = 0x00; huge[4] = 0x00;   // ~LEN (wrong, but length is read first)
    let msg = null;
    try { zip.inflateRaw(huge, 512 * 1024 * 1024); }
    catch (e) { msg = e.message; }
    ok(msg, 'декодер мав зупинитися з повідомленням');
  });

  it('оголошений розмір не виділяє памʼяті понад стелю', () => {
    /* The hint comes from the archive and is not to be trusted: asking for a
       terabyte must not allocate a terabyte. */
    let threw = null;
    try { zip.inflateRaw(new Uint8Array([0x01, 0x00, 0x00, 0xFF, 0xFF]), 1024 ** 4); }
    catch (e) { threw = e.message; }
    ok(threw === null || typeof threw === 'string', 'без падіння середовища');
  });
});

/* ================================ vault ================================= */
describe('store - запечатані налаштування', () => {
  it('шифротекст маршрутів не стає порожнім переліком, а відкривається', async () => {
    await EA.vault.create('фраза налаштувань достатньої довжини');
    const src = { routes: [{ id: 'r1', points: [] }], crossings: [{ id: 'c1' }],
                  logiOptions: { unit: ['Підрозділ-1'] }, tileIndex: ['1/1/1'],
                  deltaLayers: { 7: { name: 'Шар-7' } } };
    const stored = { radius: 200 };
    for (const k of EA.store.SEALED_SETTINGS) stored[k] = { sealed: await EA.vault.seal(src[k]) };
    const got = EA.store.fromStored(stored);
    eq(got.routes.length, 0, 'до відмикання перелік порожній');
    eq(got.radius, 200);
    await EA.store.openSettings(got);
    EA.vault.lock();
    EA.store.SEALED_SETTINGS.forEach((k) => {
      eq(JSON.stringify(got[k]), JSON.stringify(src[k]), k);
    });
  });
  it('дороги районів шифруються нарівні з джерелами', () => {
    ok(EA.store.SEALED_CATS.includes('roads') && EA.store.SEALED_CATS.includes('poi'));
  });
});

describe('vault (шифрування сховища)', () => {
  const vault = EA.vault;
  const PASS = 'парольна фраза достатньої довжини';

  it('доступний там, де є WebCrypto', () => {
    eq(vault.available(), true);
  });

  it('фраза відмикає, будь-яка інша - ні', async () => {
    const cfg = await vault.create(PASS);
    vault.lock();
    eq(vault.isUnlocked(), false);
    eq(await vault.unlock('щось інше', cfg), false);
    eq(vault.isUnlocked(), false, 'невдала спроба не має лишати ключ');
    eq(await vault.unlock(PASS, cfg), true);
    eq(vault.isUnlocked(), true);
  });

  it('значення повертається таким, яким його запечатали', async () => {
    await vault.create(PASS);
    const point = { name: 'ПУАР', lat: 49.1, lon: 37.2, extra: { нота: 'текст' } };
    const sealed = await vault.seal(point);
    ok(sealed.iv.length === 12, 'IV має бути 12 байтів');
    ok(sealed.data.length > 0, 'шифротексту немає');
    const back = await vault.open(sealed);
    eq(JSON.stringify(back), JSON.stringify(point));
  });

  it('шифротекст не містить вихідного тексту', async () => {
    await vault.create(PASS);
    const sealed = await vault.seal({ name: 'Вузол-3.0' });
    const asText = new TextDecoder('latin1').decode(sealed.data);
    eq(asText.indexOf('Вузол'), -1);
  });

  it('однакове значення двічі дає різний шифротекст (свій IV на запис)', async () => {
    await vault.create(PASS);
    const a = await vault.seal({ x: 1 });
    const b = await vault.seal({ x: 1 });
    ok(String(a.iv) !== String(b.iv), 'IV повторився');
    ok(String(a.data) !== String(b.data), 'шифротекст повторився');
  });

  it('підмінений байт не розшифровується (GCM ловить)', async () => {
    await vault.create(PASS);
    const sealed = await vault.seal({ x: 'значення' });
    sealed.data[0] ^= 0xFF;
    let msg = null;
    try { await vault.open(sealed); } catch (e) { msg = e.message; }
    ok(msg && /розшифрувати/.test(msg), 'повідомлення: ' + msg);
  });

  it('замкнений сейф не читає й не пише', async () => {
    await vault.create(PASS);
    const sealed = await vault.seal({ x: 1 });
    vault.lock();
    let a = null, b = null;
    try { await vault.seal({ y: 2 }); } catch (e) { a = e.message; }
    try { await vault.open(sealed); } catch (e) { b = e.message; }
    ok(a && /замкнене/.test(a), 'seal: ' + a);
    ok(b && /замкнене/.test(b), 'open: ' + b);
  });

  it('кожна фраза отримує свою сіль', async () => {
    const c1 = await vault.create(PASS);
    const c2 = await vault.create(PASS);
    ok(String(c1.salt) !== String(c2.salt), 'сіль повторилася');
    eq(c1.iterations, vault.ITERATIONS);
    ok(vault.ITERATIONS >= 300000, 'замало ітерацій PBKDF2: ' + vault.ITERATIONS);
  });
});

/* ============================ vendored icons ============================ */
describe('вендоровані іконки', () => {
  it('усі три гліфи на місці й малюються', () => {
    ['tdesign:add', 'tdesign:ai-article-filled', 'ea:chevron'].forEach((name) => {
      const svg = EA.vendorIcon(name, 24, 'red', 'black', 1.5);
      ok(/^<svg /.test(svg), name + ': не SVG');
      ok(svg.indexOf('<path') > 0, name + ': немає контуру');
      ok(svg.indexOf('style=') === -1, name + ': інлайновий стиль заборонений політикою');
    });
  });

  it('розмір рахується за пропорцією гліфа', () => {
    eq(EA.vendorIconSize('tdesign:add', 24)[1], 24);
    eq(EA.vendorIconSize('ea:chevron', 100)[1], 160);
    eq(EA.vendorIconSize('tdesign:ai-article-filled', 16)[1], 16);
  });

  it('невідома іконка - це помилка, а не порожнеча', () => {
    let msg = null;
    try { EA.vendorIcon('tdesign:немає', 24, 'red', 'black', 1); } catch (e) { msg = e.message; }
    ok(msg && /Невідома іконка/.test(msg), 'повідомлення: ' + msg);
  });
});

/* ===================== анонімна форма доповіді ========================== */
describe('report.brief (анонімна форма)', () => {
  const mk = (name, settlement, lat) => ({
    name, settlement: settlement || null, lat: lat == null ? 49 : lat, lon: 37, extra: {}
  });
  const res = {
    radius: 200,
    poiCount: 25,
    byPoi: [
      { poi: mk('БУАР-4', 'Словʼянськ'), matches: [{ dist: 169, type: 'awareness' }] },
      { poi: mk('БАР-8', 'Торець', 49.1), matches: [
        { dist: 116, type: 'awareness' }, { dist: 140, type: 'awareness' }] }
    ]
  };

  it('анонімна форма не називає ні відстаней, ні радіуса', () => {
    const t = report.brief(res, { anon: true });
    eq(t.indexOf('169'), -1, t);
    eq(t.indexOf('116'), -1, t);
    ok(t.indexOf('Є маркери поблизу') === 0, t);
  });

  it('анонімна форма лишає позивні, населені пункти й кількість збігів', () => {
    const t = report.brief(res, { anon: true });
    ok(t.indexOf('«БУАР-4» в н.п. Словʼянськ') > 0, t);
    ok(t.indexOf('«БАР-8» – 2 маркери в н.п. Торець') > 0, t);
  });

  it('доповідь починається із загрози, а не з назви файла', () => {
    // Назву джерела питають у відповідь на доповідь, а не читають уголос
    // разом із нею: вона лишилась у повідомленні підрозділу й у повній
    // доповіді, а коротка починається з радіуса.
    const f = 'Обізнаність ворога 18.09.26.kmz';
    const full = report.brief(res, { fileName: f });
    const anon = report.brief(res, { fileName: f, anon: true });
    ok(full.indexOf('В радіусі 200 м') === 0, full);
    ok(anon.indexOf('Є маркери поблизу') === 0, anon);
    eq(full.indexOf('В файлі'), -1, full);
    eq(full.indexOf(f), -1, full);
  });

  it('жодна форма не каже, скільки точок у наборі', () => {
    // Розмір переліку нічого не додає до загрози, зате говорить про підрозділ.
    eq(report.brief(res).indexOf('із 25'), -1);
    eq(report.brief(res, { fileName: 'ф.kmz' }).indexOf('із 25'), -1);
  });

  it('повідомлення підрозділу називає точку й відстань, без назви файла', () => {
    const it = report.briefItems(res).find(x => x.name === 'БУАР-4');
    eq(it.message({ radius: 200 }),
       '«БУАР-4», 1 маркер на відстані 169 м в н.п. Словʼянськ.');
    // Назва вивантаження нічого не каже тому, хто стоїть на цій точці.
    eq(it.message({ fileName: 'ф.kmz', radius: 200 }).indexOf('ф.kmz'), -1);
  });

  it('анонімне повідомлення підрозділу дає радіус замість відстані', () => {
    const it = report.briefItems(res).find(x => x.name === 'БУАР-4');
    const m = it.message({ radius: 200, anon: true });
    eq(m, 'Є маркер до 200 м від «БУАР-4» в н.п. Словʼянськ.');
    eq(m.indexOf('169'), -1);
  });

  it('без джерела доповідь лишається граматичною', () => {
    ok(report.brief(res).indexOf('В радіусі 200 м 2 точки інтересу під загрозою.') === 0,
       report.brief(res));
    ok(report.brief(res, { anon: true }).indexOf('Є маркери поблизу') === 0);
  });

  it('один збіг в анонімній формі не згадується числом', () => {
    // "1 маркер" нічого не додає, а разом із населеним пунктом звужує картину.
    eq(report.brief(res, { anon: true }).indexOf('1 маркер'), -1);
  });

  it('порожня доповідь каже це реченням, без назви файла', () => {
    const empty = { radius: 200, poiCount: 12, byPoi: [] };
    eq(report.brief(empty, { fileName: 'ф.kmz' }),
       'В радіусі 200 м немає точок інтересу під загрозою.');
    eq(report.brief(empty), 'В радіусі 200 м немає точок інтересу під загрозою.');
  });

  it('хвіст рішення лишається в обох формах', () => {
    ok(report.brief(res).indexOf(report.BRIEF_TAIL) > 0);
    ok(report.brief(res, { anon: true }).indexOf(report.BRIEF_TAIL) > 0);
  });

  it('повна форма лишає відстані', () => {
    const t = report.brief(res);
    ok(t.indexOf('«БУАР-4» – 1 маркер на відстані 169 м в н.п. Словʼянськ') > 0, t);
  });

  it('позивні в лапках в обох формах: інакше не видно, де кінчається назва', () => {
    const t = report.brief(res), a = report.brief(res, { anon: true });
    ok(t.indexOf('«БУАР-4» – 1 маркер') > 0, t);
    ok(a.indexOf('«БУАР-4» в н.п.') > 0, a);
  });

  it('лапки всередині назви стають внутрішніми, а не дублюються', () => {
    const inner = {
      radius: 870, poiCount: 4,
      byPoi: [{ poi: mk('Вузол-3.0 «Клен»', 'Ізюм'),
                matches: [{ dist: 227, type: 'awareness' }] }]
    };
    const t = report.brief(inner);
    ok(t.indexOf('«Вузол-3.0 „Клен“»') > 0, t);
    eq(t.indexOf('»»'), -1, 'дві закривні лапки підряд: ' + t);
    const m = report.briefItems(inner)[0].message({ radius: 870 });
    // Повідомлення тепер починається з позивного: назви файла перед ним немає.
    ok(m.indexOf('«Вузол-3.0 „Клен“»') === 0, m);
    eq(m.indexOf('»»'), -1, m);
  });

  it('доповідь закінчується крапкою', () => {
    eq(report.brief(res).slice(-1), '.');
    eq(report.brief(res, { anon: true }).slice(-1), '.');
    eq(report.brief({ radius: 200, poiCount: 3, byPoi: [] }).slice(-1), '.');
    eq(report.briefItems(res)[0].message({ radius: 200 }).slice(-1), '.');
  });

  it('рядки доповіді несуть координати своєї точки', () => {
    /* Порядок - за відстанню, тож БАР-8 (116 м) стоїть перед БУАР-4 (169 м). */
    const items = report.briefItems(res);
    eq(items.length, 2);
    eq(items[0].lat, 49.1);
    eq(items[1].lat, 49);
    eq(items[0].count, 2);
    eq(items[1].count, 1);
    eq(items[0].dist, 116);
  });

  it('порожній результат дає порожній перелік рядків', () => {
    eq(report.briefItems({ radius: 200, poiCount: 3, byPoi: [] }).length, 0);
  });
});

/* ============ позначка, задана координатою (перехід на мапі) ============ */
describe('report.probeItems / probeBrief - координата як позначка', () => {
  const dLat = 1 / 111194.9;
  const at = (m) => ({ name: 'Клен-' + m, lat: 49 + m * dLat, lon: 37, settlement: null });
  const coord = { lat: 49, lon: 37 };

  it('бере лише те, що в межах радіуса зіставлення, і сортує від ближчого', () => {
    const items = report.probeItems(coord, [at(300), at(120), at(60)], 200);
    eq(items.length, 2);
    eq(items[0].name, 'Клен-60');
    eq(items[1].name, 'Клен-120');
  });

  it('точка в радіусі - під загрозою, і про «збіги» не питають', () => {
    const items = report.probeItems(coord, [at(39)], 200);
    const t = report.probeBrief('37U CQ 82739 17573', items, 200);
    eq(t, 'За координатою 37U CQ 82739 17573 в радіусі 200 м 1 точка інтересу під ' +
          'загрозою: «Клен-39» – 39 м, азимут 0°. ' + report.BRIEF_TAIL);
    eq(t.indexOf('збіг'), -1, t);
  });

  it('порожньо - те саме речення, що й у доповіді після імпорту', () => {
    eq(report.probeBrief('37U CQ 82739 17573', [], 200),
       'За координатою 37U CQ 82739 17573 в радіусі 200 м немає точок інтересу під загрозою.');
  });

  it('без загрози немає й хвоста про попереджений склад', () => {
    eq(report.probeBrief('37U DQ', [], 200).indexOf(report.BRIEF_TAIL), -1);
  });

  it('азимут у градусах, а не румбами', () => {
    const items = report.probeItems(coord, [{ name: 'Схід', lat: 49, lon: 37.002 }], 200);
    eq(items[0].bearing, 90);
    eq(/[А-Яа-яІіЇїЄє]{4,}/.test(items[0].text.split('азимут')[1] || ''), false);
  });

  it('населений пункт додається так само, як у решті доповідей', () => {
    const items = report.probeItems(coord, [{ name: 'Клен-1', lat: 49, lon: 37, settlement: 'Ізюм' }], 200);
    ok(items[0].text.indexOf('в н.п. Ізюм') > 0, items[0].text);
  });

  it('повідомлення підрозділу називає загрозу й закінчується крапкою', () => {
    const items = report.probeItems(coord, [at(39)], 200);
    const m = items[0].message({ where: '37U CQ 82739 17573' });
    eq(m, 'Загроза за координатою 37U CQ 82739 17573: «Клен-39» – 39 м, азимут 0°.');
  });

  it('позивний у лапках, як і в решті доповідей', () => {
    const items = report.probeItems(coord, [{ name: 'Вузол «Клен»', lat: 49, lon: 37 }], 200);
    ok(items[0].text.indexOf('«Вузол „Клен“»') === 0, items[0].text);
  });

  it('анонімна форма прибирає відстань і азимут, координату лишає', () => {
    const items = report.probeItems(coord, [at(39)], 200);
    const t = report.probeBrief('37U CQ 82739 17573', items, 200, { anon: true });
    eq(t, 'За координатою 37U CQ 82739 17573 в радіусі 200 м 1 точка інтересу під ' +
          'загрозою: «Клен-39». ' + report.BRIEF_TAIL);
    eq(t.indexOf('39 м'), -1, t);
    eq(t.indexOf('азимут'), -1, t);
  });

  it('анонімна форма лишає населений пункт: без відстані він не видає позицію', () => {
    const items = report.probeItems(coord, [{ name: 'Клен-1', lat: 49, lon: 37, settlement: 'Ізюм' }], 200);
    ok(report.probeBrief('37U CQ', items, 200, { anon: true }).indexOf('«Клен-1» в н.п. Ізюм') > 0);
  });

  it('повідомлення підрозділу має обидві форми', () => {
    const items = report.probeItems(coord, [at(39)], 200);
    eq(items[0].message({ where: '37U CQ', anon: true }),
       'Загроза за координатою 37U CQ: «Клен-39».');
  });
});

/* =============================== bundle ================================= */
describe('bundle (набір даних)', () => {
  it('вбудований приклад у набір даних не потрапляє', () => {
    const demo = { __demo: true, points: [{ id: 1, name: 'Клен-1', lat: 49.5, lon: 36.5 }] };
    const data = EA.bundle.collect({ poi: demo, files: { poi: [demo], mining: [demo] }, settings: {} });
    eq(data.poi, null);
    eq(EA.bundle.counts(data).poi, 0);
    eq(EA.bundle.counts(data).mining, 0);
  });
  const state = () => ({
    poi: { fileName: 'точки.csv', importedAt: 1, pointCount: 2, points: [
      { name: 'Вузол-3.0', lat: 49, lon: 37, settlement: 'Кленове', extra: {} },
      { name: 'Клен-7', lat: 49.01, lon: 37.01, settlement: null, extra: {} }] },
    files: {
      awareness: { category: 'awareness', fileName: 'о.kml', importedAt: 2, pointCount: 1,
                   points: [{ name: 'm', lat: 49, lon: 37, extra: {} }] },
      planned: null
    }
  });

  it('відкритий набір читається назад із тими самими даними', async () => {
    const text = await EA.bundle.toText(state(), {});
    const parsed = EA.bundle.parse(text);
    eq(parsed.ok, true);
    eq(parsed.encrypted, false);
    eq(parsed.data.poi.points[0].settlement, 'Кленове', 'населений пункт має вціліти');
    eq(parsed.data.files.awareness.pointCount, 1);
    eq(parsed.envelope.counts.poi, 2);
  });

  it('чужий файл розпізнається, а не валить розбір', () => {
    eq(EA.bundle.parse('не json').ok, false);
    ok(/^Це не набір даних Enemy Awareness/.test(EA.bundle.parse('{"format":"інше"}').reason));
    ok(/новішою версією/.test(EA.bundle.parse(JSON.stringify(
      { format: EA.bundle.FORMAT, version: 99 })).reason));
  });

  it('зашифрований набір відкривається своєю фразою й не відкривається чужою', async () => {
    const cfg = await EA.vault.create('фраза набору достатньої довжини');
    const text = await EA.bundle.toText(state(), { seal: true });
    EA.vault.lock();

    const parsed = EA.bundle.parse(text);
    eq(parsed.ok, true);
    eq(parsed.encrypted, true);
    eq(text.indexOf('Вузол-3.0'), -1, 'назви не мають бути видні у файлі');
    eq(parsed.envelope.counts, undefined, 'лічильники теж мовчать');
    eq(parsed.envelope.kdf.iterations, cfg.iterations);

    const data = await EA.bundle.unseal(parsed.envelope, 'фраза набору достатньої довжини');
    eq(data.poi.points[0].name, 'Вузол-3.0');
    eq(data.poi.points[0].settlement, 'Кленове');

    let failed = false;
    try { await EA.bundle.unseal(parsed.envelope, 'інша фраза'); } catch (e) { failed = true; }
    eq(failed, true, 'чужа фраза не має відкривати набір');
  });

  it('замкнене сховище не дає зашифрувати вивантаження', async () => {
    await EA.vault.create('ще одна фраза достатньої довжини');
    EA.vault.lock();
    let msg = null;
    try { await EA.bundle.toText(state(), { seal: true }); } catch (e) { msg = e.message; }
    ok(msg && /замкнене/.test(msg), 'повідомлення: ' + msg);
  });
});

describe('bundle - маршрути й переправи', () => {
  const rt = () => ({ id: 'rt1', name: 'Маршрут-Т1', check: true, createdAt: 5, manual: true,
    legs: ['manual'], fields: { unit: 'Підрозділ-1' },
    points: [{ kind: 'anchor', lat: 49, lon: 37, name: 'Клен-7' },
             { kind: 'anchor', lat: 49.1, lon: 37.1, name: '' }] });
  const cx = () => ({ id: 'cx1', name: 'Переправа-1', lat: 49, lon: 37, state: 'closed', note: 'н' });
  const state = () => ({ files: {}, settings: { routes: [rt()], crossings: [cx()] } });

  it('ідуть у набір і вертаються цілими', async () => {
    const parsed = EA.bundle.parse(await EA.bundle.toText(state(), {}));
    eq(parsed.envelope.version, 1, 'стара збірка має відкрити такий файл');
    eq(parsed.envelope.counts.routes, 1);
    eq(parsed.envelope.counts.crossings, 1);
    const back = EA.bundle.routes(parsed.data)[0];
    eq(back.fields.unit, 'Підрозділ-1');
    eq(back.manual, true);
    eq(back.points[0].name, 'Клен-7');
    eq(EA.bundle.crossings(parsed.data)[0].state, 'closed');
  });

  it('старий набір каже «немає», а не «порожньо»', () => {
    eq(EA.bundle.routes({ poi: null }), null);
    eq(EA.bundle.crossings({ poi: null }), null);
    eq(EA.bundle.routes({ routes: [] }).length, 0);
  });

  it('чуже в переліку відкидається', () => {
    eq(EA.bundle.routes({ routes: [null, 7, { points: 'ні' }, rt()] }).length, 1);
    eq(EA.bundle.crossings({ crossings: [{ lat: 999, lon: 1 }, cx()] }).length, 1);
  });

  it('у зашифрованому не видно ні назв, ні кількості', async () => {
    await EA.vault.create('фраза набору достатньої довжини');
    const text = await EA.bundle.toText(state(), { seal: true });
    EA.vault.lock();
    ok(!/Маршрут-Т1|Переправа-1|counts|"routes"|"crossings"/.test(text));
  });
});

describe('routes - лінія з файла точок', () => {
  const line = (name, lat) => ({ name, lat, lon: 37.05,
    geom: { kind: 'line', path: [{ lat, lon: 37 }, { lat, lon: 37.1 }, { lat: lat + 0.1, lon: 37.1 }] } });

  it('вершини стають пунктами, а геометрія лишається тією самою', () => {
    const src = line('Маршрут-1', 49);
    const r = routes.fromLine(src, 'abc');
    eq(routes.anchors(r).length, 3);
    ok(!r.manual, 'нові точки мають лягати на дорогу');
    eq(r.legs.join(), 'file,file', 'дороги не перекладають чужої лінії самі');
    eq(routes.cleanRoute(JSON.parse(JSON.stringify(r))).legs.join(), 'file,file');
    eq(routes.runs(r).map((x) => x.state).join(), 'file');
    eq(JSON.stringify(routes.path(r)), JSON.stringify(src.geom.path));
    eq(routes.cleanRoute(JSON.parse(JSON.stringify(r))).fromPoi.sha, 'abc');
    const near = routes.fromLine({ name: 'Л', settlement: 'Кленове',
      geom: { kind: 'line', path: [{ lat: 49, lon: 36 }, { lat: 49, lon: 36.1 }] } }, 'abc');
    eq(routes.asPoint(routes.cleanRoute(JSON.parse(JSON.stringify(near)))).settlement, 'Кленове');
  });

  it('лінія, відкрита старішою версією, лишається як є, але вже не вся вручну', () => {
    const r = routes.fromLine(line('Маршрут-1', 49), 'abc');
    delete r.fromPoi.byLeg;
    r.manual = true;
    r.legs = ['manual', 'manual'];
    routes.upgradeFileLine(r);
    ok(!r.manual);
    eq(r.legs.join(), 'file,file');
    r.manual = true;
    routes.upgradeFileLine(r);
    eq(r.manual, true, 'свідомого вибору оператора вдруге не чіпаємо');
  });

  it('відкрита лінія впізнається і після правки, і в новому файлі', () => {
    const r = routes.fromLine(line('Маршрут-1', 49), 'abc');
    r.points[1].lat = 48.5;
    eq(routes.openedLines([line('Маршрут-1', 49), line('Маршрут-2', 50)], [r]).size, 1);
    eq(routes.openedLines([line('Маршрут-1', 49.3)], [r]).size, 1, 'назва та сама');
    eq(routes.openedLines([line('Інший', 49)], [r]).size, 0);
  });

  it('непевна назва чужої лінії не ховає', () => {
    const auto = routes.fromLine(line('Маршрут 2', 49), 'abc');
    eq(routes.openedLines([line('Маршрут 2', 50)], [auto]).size, 0, 'назву дав застосунок');
    eq(routes.openedLines([line('Маршрут 2', 49)], [auto]).size, 1, 'та сама лінія');
    const r = routes.fromLine(line('Маршрут-1', 49), 'abc');
    eq(routes.openedLines([line('Маршрут-1', 50), line('Маршрут-1', 51)], [r]).size, 0, 'назва у двох');
  });

  it('місце на лінії знає свою ділянку', () => {
    const r = routes.fromLine(line('Маршрут-1', 49), '');
    eq(routes.legAt(r, 49.0001, 37.05), 0);
    eq(routes.legAt(r, 49.05, 37.1), 1);
    r.points.splice(1, 0, { kind: 'node', lat: 49, lon: 37.05 });
    eq(routes.legAt(r, 49.0001, 37.08), 0, 'вузол ділянки не ділить');
    ok(Math.abs(routes.legLength(r, 1) - 11119) < 30, String(routes.legLength(r, 1)));
  });

  it('збіги маршруту: від найближчого, від старту, за категорією', () => {
    const r = { points: [{ kind: 'anchor', lat: 49, lon: 37 }, { kind: 'node', lat: 49, lon: 37.1 },
                         { kind: 'anchor', lat: 49, lon: 37.2 }] };
    const m = (type, lon, dist) => ({ type, dist, from: { lat: 49, lon } });
    const hits = [m('mining', 37.15, 5), m('awareness', 37.18, 9), m('mining', 37.02, 40), m('awareness', 37.05, 60)];
    const lons = (by) => routes.sortHits(r, hits, by).map((h) => h.m.from.lon).join(' ');
    eq(lons('dist'), '37.15 37.18 37.02 37.05');
    eq(lons('start'), '37.02 37.05 37.15 37.18');
    eq(lons('cat'), '37.05 37.18 37.02 37.15');
    ok(Math.abs(routes.alongAt(r, 49, 37.15) - routes.length(r) * 0.75) < 5);
    eq(routes.alongAt(r, 49, 36.9), 0);
  });
});

describe('routes.places', () => {
  it('точку без назви називає справжній довідник', () => {
    gazetteer.load([{ name: 'Кленове', kind: 'village', lat: 49, lon: 37 }]);
    eq(routes.places({ points: [{ kind: 'anchor', lat: 49.001, lon: 37 }] }, gazetteer).join('|'),
       'Кленове');
    gazetteer.clear();
  });
});

/* ------------------------------ node only: читає файли з диска ---------- */

/* Дві кнопки з одним id: код навішує подію на першу, а друга стоїть на
   екрані мертвою. Саме так ліву панель не можна було розгорнути. */
describe('розмітка', () => {
  it('кожен id у shell.html трапляється один раз', () => {
    const html = readFileSync(join(ROOT, 'src', 'shell.html'), 'utf8');
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    ok(!twice.length, 'повторено: ' + twice.join(', '));
  });
});

/* ------------------------------- summary -------------------------------- */
await chain;
console.log('\n' + '='.repeat(64));
console.log('Пройдено: ' + passed + '   Провалено: ' + failed);
if (failed) {
  console.log('\nПровалені тести:');
  fails.forEach(f => console.log('  - ' + f));
}
console.log('='.repeat(64));
process.exit(failed ? 1 : 0);
