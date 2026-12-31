/* =============================================================================
 * Integrity: the build signature carried by the deliverable, and the check of
 * a file against it.
 *
 * What this is and is not:
 *
 *   A file cannot contain its own SHA-256 - writing the hash changes the file.
 *   The builder therefore leaves a field of 64 zeros, hashes the document with
 *   the zeros in place and only then writes the digest into that field. The
 *   check repeats the zeroing, so the value is self-consistent.
 *
 *   This catches a truncated download, a corrupted copy, an edited file passed
 *   on by someone who did not bother to recompute the field. It does NOT stop
 *   an attacker: whoever rewrites the application also rewrites the expected
 *   value and this very code. The check that survives tampering is external -
 *   the digest published next to the sources, verified by a tool that is not
 *   this file. The interface says so in as many words.
 *
 * The signature lives in a <meta> tag rather than in the script, so that the
 * hashes of the inline scripts in the Content-Security-Policy stay independent
 * of it: the value would otherwise depend on a CSP that depends on the value.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};

  var META_NAME = 'ea-build';
  var HEX_LEN = 64;
  /* Assembled from pieces on purpose: the literal must occur exactly once in
     the built file - in the signature itself - so that the check knows where
     to look. The build refuses to produce a file where it occurs twice. */
  var NEEDLE = 'sha256' + '=';
  var ZERO = '0'.charCodeAt(0);

  function isHexByte(c) {
    return (c >= 48 && c <= 57) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70);
  }

  /** Index of an ASCII substring inside raw bytes, or -1. */
  function indexOfAscii(bytes, str, from) {
    var first = str.charCodeAt(0), n = str.length, limit = bytes.length - n;
    for (var i = from || 0; i <= limit; i++) {
      if (bytes[i] !== first) continue;
      var ok = true;
      for (var j = 1; j < n; j++) {
        if (bytes[i + j] !== str.charCodeAt(j)) { ok = false; break; }
      }
      if (ok) return i;
    }
    return -1;
  }

  /**
   * A copy of the bytes with the 64 hex digits of the signature replaced by
   * zeros - exactly what the builder hashed. Returns null when the file
   * carries no signature at all (an old build, or something else entirely).
   */
  function zeroSignature(bytes) {
    var at = indexOfAscii(bytes, NEEDLE);
    if (at < 0) return null;
    var start = at + NEEDLE.length;
    if (start + HEX_LEN > bytes.length) return null;
    for (var i = 0; i < HEX_LEN; i++) {
      if (!isHexByte(bytes[start + i])) return null;
    }
    var copy = new Uint8Array(bytes);
    for (var k = 0; k < HEX_LEN; k++) copy[start + k] = ZERO;
    return copy;
  }

  /** The signature written into the file itself, or null outside a build. */
  function signatureOf(bytes) {
    var at = indexOfAscii(bytes, NEEDLE);
    if (at < 0) return null;
    var out = '';
    for (var i = 0; i < HEX_LEN; i++) {
      var c = bytes[at + NEEDLE.length + i];
      if (!isHexByte(c)) return null;
      out += String.fromCharCode(c);
    }
    return out;
  }

  /** Four fields separated by semicolons: v, date, size and the digest. */
  function parseMeta(content) {
    if (!content) return null;
    var out = {};
    String(content).split(';').forEach(function (pair) {
      var eq = pair.indexOf('=');
      if (eq > 0) out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    });
    if (!out.sha256 || out.sha256.length !== HEX_LEN) return null;
    return {
      version: out.v || '',
      date: out.date || '',
      size: parseInt(out.size, 10) || 0,
      sha256: out.sha256
    };
  }

  /**
   * What this copy of the application says about itself. null when the code
   * runs from sources (tests, the development server): there is no build to
   * sign, and the interface says exactly that instead of inventing a value.
   */
  function self(doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.querySelector) return null;
    var tag = d.querySelector('meta[name="' + META_NAME + '"]');
    return tag ? parseMeta(tag.getAttribute('content')) : null;
  }

  /* Its own digest rather than EA.store's: that one falls back to a non-
     cryptographic hash when WebCrypto is missing, which is right for spotting
     duplicate imports and wrong for a signature. Here, no WebCrypto means no
     answer at all. */
  function sha256(bytes) {
    var subtle = root.crypto && (root.crypto.subtle || root.crypto.webkitSubtle);
    if (!subtle) return Promise.reject(new Error('WebCrypto недоступний: SHA-256 порахувати нічим'));
    return Promise.resolve(subtle.digest('SHA-256', bytes)).then(function (buf) {
      var v = new Uint8Array(buf), out = '';
      for (var i = 0; i < v.length; i++) out += v[i].toString(16).padStart(2, '0');
      return out;
    });
  }

  /**
   * The signature block declared by the bytes themselves. The head of the
   * document is enough: the tag sits among the first meta tags, and decoding
   * a megabyte to read one line would be work for nothing.
   */
  function metaOf(bytes) {
    var head = bytes.subarray(0, Math.min(bytes.length, 8192));
    var text;
    try { text = new TextDecoder('utf-8').decode(head); } catch (err) { return null; }
    var m = /name="ea-build"[^>]*content="([^"]+)"/.exec(text);
    return m ? parseMeta(m[1]) : null;
  }

  /**
   * Check raw bytes against a signature. Split out from check() so it can be
   * exercised without a File object.
   *
   * Returns { size, sizeExpected, sizeOk, fileHash, selfHash, signature,
   *           signed, ok }.
   *   fileHash  - the plain SHA-256 of the file, what sha256sum prints;
   *               this is the value to compare with the published one.
   *   selfHash  - the SHA-256 with the signature field zeroed, which is what
   *               the embedded value can be compared against.
   */
  function checkBytes(bytes, expected) {
    /* A file is judged by its own declaration, not by the copy doing the
       checking: an operator usually checks a download other than the one they
       have open, and the two are allowed to be different builds. */
    var exp = expected || metaOf(bytes);
    var signature = signatureOf(bytes);
    var zeroed = zeroSignature(bytes);
    return Promise.all([
      sha256(bytes),
      zeroed ? sha256(zeroed) : Promise.resolve(null)
    ]).then(function (hashes) {
      var sizeExpected = exp ? exp.size : null;
      var res = {
        size: bytes.length,
        sizeExpected: sizeExpected,
        sizeOk: sizeExpected ? bytes.length === sizeExpected : null,
        fileHash: hashes[0],
        selfHash: hashes[1],
        signature: signature,
        signed: !!signature
      };
      res.ok = !!(signature && res.selfHash === signature &&
                  (res.sizeOk === null || res.sizeOk));
      return res;
    });
  }

  function check(file, expected) {
    var reader = file.arrayBuffer
      ? file.arrayBuffer()
      : new Promise(function (resolve, reject) {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { reject(fr.error); };
          fr.readAsArrayBuffer(file);
        });
    return reader.then(function (buf) {
      return checkBytes(new Uint8Array(buf), expected);
    });
  }

  EA.integrity = {
    self: self,
    parseMeta: parseMeta,
    signatureOf: signatureOf,
    zeroSignature: zeroSignature,
    checkBytes: checkBytes,
    check: check,
    metaOf: metaOf,
    NEEDLE: NEEDLE,
    HEX_LEN: HEX_LEN,
    META_NAME: META_NAME
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
