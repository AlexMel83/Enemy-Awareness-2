/* =============================================================================
 * EA.zip – a minimal ZIP reader, needed because KMZ is a ZIP holding doc.kml.
 *
 * No libraries. Decompression uses the browser's DecompressionStream when it is
 * available, and falls back to a hand-written DEFLATE decoder otherwise, so the
 * file keeps working on older engines.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});

  /* ================================================================== *
   * DEFLATE (RFC 1951) – "puff"-style decoder, used as the fallback.
   * ================================================================== */
  var MAXBITS = 15;

  var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
                  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
                   3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
                   257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
                   8193, 12289, 16385, 24577];
  var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
                    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  var CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function BitReader(bytes) {
    this.b = bytes;
    this.pos = 0;
    this.buf = 0;
    this.cnt = 0;
  }
  BitReader.prototype.bits = function (need) {
    var val = this.buf;
    while (this.cnt < need) {
      if (this.pos >= this.b.length) throw new Error('DEFLATE: потік обірвано');
      val |= this.b[this.pos++] << this.cnt;
      this.cnt += 8;
    }
    this.buf = val >>> need;
    this.cnt -= need;
    return val & ((1 << need) - 1);
  };
  BitReader.prototype.align = function () { this.buf = 0; this.cnt = 0; };

  /** Build a canonical Huffman table from a list of code lengths. */
  function huffman(lengths, n) {
    var count = new Int32Array(MAXBITS + 1), i;
    for (i = 0; i < n; i++) count[lengths[i]]++;
    count[0] = 0;
    var offs = new Int32Array(MAXBITS + 2);
    for (i = 1; i <= MAXBITS; i++) offs[i + 1] = offs[i] + count[i];
    var symbol = new Int32Array(n);
    for (i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
    return { count: count, symbol: symbol };
  }

  function decodeSymbol(br, h) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len <= MAXBITS; len++) {
      code |= br.bits(1);
      var c = h.count[len];
      if (code - first < c) return h.symbol[index + (code - first)];
      index += c;
      first = (first + c) << 1;
      code <<= 1;
    }
    throw new Error('DEFLATE: некоректний код Хаффмана');
  }

  var FIXED_LIT = null, FIXED_DIST = null;
  function fixedTables() {
    if (FIXED_LIT) return;
    var l = new Uint8Array(288), i;
    for (i = 0; i < 144; i++) l[i] = 8;
    for (; i < 256; i++) l[i] = 9;
    for (; i < 280; i++) l[i] = 7;
    for (; i < 288; i++) l[i] = 8;
    FIXED_LIT = huffman(l, 288);
    var d = new Uint8Array(30);
    for (i = 0; i < 30; i++) d[i] = 5;
    FIXED_DIST = huffman(d, 30);
  }

  /* An archive declares how much it unpacks to, and the declaration is the
     archive's word, not a fact. A few kilobytes of zeros compress to almost
     nothing and expand to gigabytes - a zip bomb kills the tab long before
     anyone sees a message. The decoder therefore stops at a ceiling generous
     for real data (a KML of a hundred thousand points is tens of megabytes)
     and says what happened. */
  var MAX_OUTPUT = 256 * 1024 * 1024;

  function Out(hint) {
    this.buf = new Uint8Array(Math.max(1024, Math.min(hint | 0, MAX_OUTPUT)));
    this.len = 0;
  }
  Out.prototype.need = function (extra) {
    if (this.len + extra <= this.buf.length) return;
    if (this.len + extra > MAX_OUTPUT) {
      throw new Error('Розпакований вміст перевищує ' + (MAX_OUTPUT / 1048576) +
                      ' МБ – файл схожий на архівну бомбу, розбір припинено');
    }
    var size = this.buf.length;
    while (size < this.len + extra) size *= 2;
    if (size > MAX_OUTPUT) size = MAX_OUTPUT;
    var next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  };
  Out.prototype.push = function (byte) { this.need(1); this.buf[this.len++] = byte; };
  Out.prototype.done = function () { return this.buf.subarray(0, this.len); };

  /** Decode a raw DEFLATE stream (no zlib/gzip wrapper). */
  function inflateRaw(bytes, expectedSize) {
    var br = new BitReader(bytes);
    var out = new Out(expectedSize || bytes.length * 4);
    var last = 0;
    do {
      last = br.bits(1);
      var type = br.bits(2);
      if (type === 0) {
        // Stored block: byte-aligned, with LEN and its one's complement.
        br.align();
        if (br.pos + 4 > br.b.length) throw new Error('DEFLATE: обірваний stored-блок');
        var len = br.b[br.pos] | (br.b[br.pos + 1] << 8);
        var nlen = br.b[br.pos + 2] | (br.b[br.pos + 3] << 8);
        br.pos += 4;
        if ((len ^ 0xFFFF) !== nlen) throw new Error('DEFLATE: пошкоджений stored-блок');
        if (br.pos + len > br.b.length) throw new Error('DEFLATE: stored-блок виходить за межі');
        out.need(len);
        out.buf.set(br.b.subarray(br.pos, br.pos + len), out.len);
        out.len += len;
        br.pos += len;
      } else if (type === 1 || type === 2) {
        var lit, dist;
        if (type === 1) {
          fixedTables();
          lit = FIXED_LIT; dist = FIXED_DIST;
        } else {
          var hlit = br.bits(5) + 257;
          var hdist = br.bits(5) + 1;
          var hclen = br.bits(4) + 4;
          var clen = new Uint8Array(19), i;
          for (i = 0; i < hclen; i++) clen[CLEN_ORDER[i]] = br.bits(3);
          var clh = huffman(clen, 19);
          var lengths = new Uint8Array(hlit + hdist);
          i = 0;
          while (i < hlit + hdist) {
            var sym = decodeSymbol(br, clh);
            if (sym < 16) { lengths[i++] = sym; continue; }
            var rep, val = 0;
            if (sym === 16) {
              if (i === 0) throw new Error('DEFLATE: повтор без попередньої довжини');
              val = lengths[i - 1];
              rep = 3 + br.bits(2);
            } else if (sym === 17) {
              rep = 3 + br.bits(3);
            } else {
              rep = 11 + br.bits(7);
            }
            if (i + rep > hlit + hdist) throw new Error('DEFLATE: забагато довжин кодів');
            while (rep--) lengths[i++] = val;
          }
          lit = huffman(lengths.subarray(0, hlit), hlit);
          dist = huffman(lengths.subarray(hlit), hdist);
        }
        for (;;) {
          var s = decodeSymbol(br, lit);
          if (s < 256) { out.push(s); continue; }
          if (s === 256) break;
          s -= 257;
          if (s >= LEN_BASE.length) throw new Error('DEFLATE: некоректний код довжини');
          var length = LEN_BASE[s] + br.bits(LEN_EXTRA[s]);
          var ds = decodeSymbol(br, dist);
          if (ds >= DIST_BASE.length) throw new Error('DEFLATE: некоректний код відстані');
          var distance = DIST_BASE[ds] + br.bits(DIST_EXTRA[ds]);
          if (distance > out.len) throw new Error('DEFLATE: відстань більша за вихідні дані');
          out.need(length);
          var from = out.len - distance;
          for (var k = 0; k < length; k++) out.buf[out.len++] = out.buf[from + k];
        }
      } else {
        throw new Error('DEFLATE: зарезервований тип блоку');
      }
    } while (!last);
    return out.done();
  }

  /** Prefer the platform decoder; fall back to the one above. */
  function inflate(bytes, expectedSize) {
    if (typeof root.DecompressionStream === 'function' && typeof Response === 'function') {
      try {
        var ds = new root.DecompressionStream('deflate-raw');
        var stream = new Response(bytes).body.pipeThrough(ds);
        return new Response(stream).arrayBuffer().then(function (ab) {
          /* The platform decoder knows no ceiling of ours, so the result is
             measured after the fact: the same limit, the same message. */
          if (ab.byteLength > MAX_OUTPUT) {
            throw new Error('Розпакований вміст перевищує ' + (MAX_OUTPUT / 1048576) +
                            ' МБ – файл схожий на архівну бомбу, розбір припинено');
          }
          return new Uint8Array(ab);
        }).catch(function (err) {
          if (/архівна бомба/.test(err.message)) throw err;
          // A platform failure is not fatal: retry with the built-in decoder,
          // but say so rather than swallowing the reason.
          console.warn('[EA] DecompressionStream не впорався (' + err.message +
            '), використовую власний декодер DEFLATE');
          return inflateRaw(bytes, expectedSize);
        });
      } catch (err) {
        console.warn('[EA] DecompressionStream недоступний (' + err.message +
          '), використовую власний декодер DEFLATE');
      }
    }
    return Promise.resolve(inflateRaw(bytes, expectedSize));
  }

  /* ================================================================== *
   * ZIP container
   * ================================================================== */
  var SIG_EOCD = 0x06054b50;
  var SIG_CDIR = 0x02014b50;
  var SIG_LOCAL = 0x04034b50;

  function u16(v, o) { return v.getUint16(o, true); }
  function u32(v, o) { return v.getUint32(o, true); }

  function decodeName(bytes, utf8Flag) {
    var enc = utf8Flag ? 'utf-8' : 'utf-8';
    try {
      return new TextDecoder(enc).decode(bytes);
    } catch (err) {
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return s;
    }
  }

  /**
   * List the entries of a ZIP archive.
   * Returns [{ name, method, compressedSize, size, offset, utf8 }].
   */
  function listEntries(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 22) throw new Error('Файл закороткий для ZIP/KMZ');

    // The end-of-central-directory record sits at the tail, after a comment of
    // up to 65535 bytes, so it has to be searched for backwards.
    var eocd = -1;
    var minPos = Math.max(0, bytes.length - 22 - 65535);
    for (var p = bytes.length - 22; p >= minPos; p--) {
      if (u32(view, p) === SIG_EOCD) { eocd = p; break; }
    }
    if (eocd < 0) throw new Error('Це не ZIP/KMZ: не знайдено кінцевий запис каталогу');

    var count = u16(view, eocd + 10);
    var cdOffset = u32(view, eocd + 16);
    if (cdOffset >= bytes.length) {
      throw new Error('Пошкоджений ZIP/KMZ: зміщення каталогу за межами файла');
    }

    var entries = [], off = cdOffset;
    for (var i = 0; i < count; i++) {
      if (off + 46 > bytes.length || u32(view, off) !== SIG_CDIR) {
        throw new Error('Пошкоджений ZIP/KMZ: запис каталогу №' + (i + 1) + ' некоректний');
      }
      var flags = u16(view, off + 8);
      var nameLen = u16(view, off + 28);
      var extraLen = u16(view, off + 30);
      var commentLen = u16(view, off + 32);
      entries.push({
        name: decodeName(bytes.subarray(off + 46, off + 46 + nameLen), !!(flags & 0x800)),
        method: u16(view, off + 10),
        compressedSize: u32(view, off + 20),
        size: u32(view, off + 24),
        offset: u32(view, off + 42),
        utf8: !!(flags & 0x800)
      });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return { bytes: bytes, view: view, entries: entries };
  }

  /** Extract one entry's bytes. Resolves with a Uint8Array. */
  function readEntry(zip, entry) {
    var view = zip.view, bytes = zip.bytes;
    var lo = entry.offset;
    if (lo + 30 > bytes.length || u32(view, lo) !== SIG_LOCAL) {
      return Promise.reject(new Error('Пошкоджений ZIP/KMZ: локальний заголовок «' +
        entry.name + '» некоректний'));
    }
    var nameLen = u16(view, lo + 26);
    var extraLen = u16(view, lo + 28);
    var start = lo + 30 + nameLen + extraLen;
    var size = entry.compressedSize;
    // Some writers leave the sizes in the local header zeroed (streamed
    // entries); the central directory is authoritative, so it is used above.
    if (start + size > bytes.length) {
      return Promise.reject(new Error('Пошкоджений ZIP/KMZ: дані «' + entry.name +
        '» виходять за межі файла'));
    }
    var raw = bytes.subarray(start, start + size);
    if (entry.method === 0) return Promise.resolve(raw);
    if (entry.method === 8) return inflate(raw, entry.size);
    return Promise.reject(new Error('Непідтримуваний метод стиснення ZIP (' +
      entry.method + ') для «' + entry.name + '». Підтримуються "stored" і "deflate".'));
  }

  /**
   * Pull the KML document out of a KMZ archive.
   * Resolves { name, bytes }. Prefers a root-level doc.kml, as the spec requires,
   * then any other .kml in the archive.
   */
  function extractKml(buffer) {
    var zip;
    try {
      zip = listEntries(buffer);
    } catch (err) {
      return Promise.reject(err);
    }
    var kmls = zip.entries.filter(function (e) {
      return /\.kml$/i.test(e.name) && !/\/$/.test(e.name);
    });
    if (!kmls.length) {
      var names = zip.entries.map(function (e) { return e.name; }).slice(0, 12);
      return Promise.reject(new Error('У KMZ немає жодного .kml. Вміст архіву: ' +
        (names.join(', ') || 'порожньо')));
    }
    kmls.sort(function (a, b) {
      var ra = /^doc\.kml$/i.test(a.name) ? 0 : (a.name.indexOf('/') < 0 ? 1 : 2);
      var rb = /^doc\.kml$/i.test(b.name) ? 0 : (b.name.indexOf('/') < 0 ? 1 : 2);
      return ra - rb;
    });
    var pick = kmls[0];
    return readEntry(zip, pick).then(function (data) {
      return { name: pick.name, bytes: data, archiveEntries: zip.entries.length };
    });
  }

  /** True when the buffer starts with a local-file-header / ZIP signature. */
  function isZip(buffer) {
    var b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    return b.length > 3 && b[0] === 0x50 && b[1] === 0x4B &&
           (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07);
  }

  EA.zip = {
    isZip: isZip,
    listEntries: listEntries,
    readEntry: readEntry,
    extractKml: extractKml,
    inflate: inflate,
    inflateRaw: inflateRaw
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
