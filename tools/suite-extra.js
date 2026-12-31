/* =============================== ZIP / KMZ ==============================
 * Browser-specific blocks spliced into tests/suite.js by tools/make-suite.py.
 * Compression comes from the platform (CompressionStream), decompression from
 * our own decoder: if the two ever disagree, these fail.
 * ======================================================================== */
describe('zip.inflateRaw - власний декодер DEFLATE', () => {
  const enc = (s) => new TextEncoder().encode(s);
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const roundTrip = async (bytes) => {
    const packed = await ctx.deflate(bytes);
    return zip.inflateRaw(packed, bytes.length);
  };

  it('порожній вхід', async () => {
    eq((await roundTrip(new Uint8Array(0))).length, 0);
  });
  it('короткий текст', async () => {
    const b = enc('Обізнаність ворога');
    ok(same(await roundTrip(b), b));
  });
  it('великий різноманітний текст (динамічні коди Хаффмана)', async () => {
    let s = '';
    for (let i = 0; i < 20000; i++) s += 'Точка ' + i + ' широта 48.9' + (i % 1000) + '\n';
    const b = enc(s);
    ok(same(await roundTrip(b), b));
  });
  it('високоповторювані дані (довгі збіги)', async () => {
    const b = enc('ПЛАНОВІ ЦІЛІ '.repeat(20000));
    ok(same(await roundTrip(b), b));
  });
  it('двійкові дані всіх значень байта', async () => {
    const b = new Uint8Array(65536);
    for (let i = 0; i < b.length; i++) b[i] = (i * 7 + (i >> 8)) & 0xFF;
    ok(same(await roundTrip(b), b));
  });
  it('пошкоджений потік дає зрозумілу помилку, а не тихий збій', () => {
    let msg = null;
    try { zip.inflateRaw(new Uint8Array([0xFF, 0xFF, 0xFF, 0xFF]), 10); }
    catch (e) { msg = e.message; }
    ok(msg && /DEFLATE/.test(msg), 'повідомлення: ' + msg);
  });
  it('isZip відрізняє архів від тексту', () => {
    eq(zip.isZip(enc('lat,lon\n49,37')), false);
    eq(zip.isZip(new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0])), true);
  });
  it('не-ZIP відхиляється зі зрозумілою помилкою', async () => {
    let msg = null;
    try { await zip.extractKml(enc('це звичайний текст, не архів')); }
    catch (e) { msg = e.message; }
    ok(msg && /ZIP|KMZ/.test(msg), 'повідомлення: ' + msg);
  });
  it('власний декодер збігається з платформеним на реальному KMZ', async () => {
    const buf = ctx.bytes('testdata/sample.kmz');
    if (!buf) { console.log('        (немає фікстури, пропущено)'); return; }
    ok(zip.isZip(buf), 'не розпізнано як ZIP');
    const listing = zip.listEntries(buf);
    const found = await zip.extractKml(buf);
    const e = listing.entries.find((x) => x.name === found.name);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const raw = buf.subarray(start, start + e.compressedSize);
    const own = e.method === 8 ? zip.inflateRaw(raw, e.size) : raw;
    ok(same(own, found.bytes), 'декодери розійшлися');
    const res = parsers.parseKML(new TextDecoder('utf-8').decode(found.bytes));
    ok(res.points.length > 0, 'жодної точки');
    eq(res.skipped.length, 0, 'є пропущені');
  });
});

