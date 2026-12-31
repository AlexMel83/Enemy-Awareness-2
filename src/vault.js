/* =============================================================================
 * EA.vault – passphrase encryption of what the application stores.
 *
 * What it protects: the data at rest. Points of interest, imported sources and
 * the tile index lie in IndexedDB inside the browser profile; anyone with the
 * disk or the profile has them. With a passphrase set, those records are
 * AES-GCM ciphertext and the key exists only in memory, only while unlocked.
 *
 * What it does not protect: a session already unlocked on a machine someone
 * else controls. That is what the lock timeout is for - and why the interface
 * says so instead of promising more.
 *
 * Scheme, chosen to be boring:
 *   key        PBKDF2-HMAC-SHA-256, 600 000 iterations, 16-byte random salt
 *   records    AES-GCM-256, a fresh 12-byte IV per record
 *   verifier   a known string sealed the same way; the GCM tag tells a wrong
 *              passphrase from a right one without touching the data
 *
 * There is no recovery. No hint, no backup key, no question. A passphrase lost
 * is data lost, and the interface says that in as many words before anything
 * is encrypted: a tool that promises recovery is a tool with a second key.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};

  var ITERATIONS = 600000;
  var SALT_BYTES = 16;
  var IV_BYTES = 12;
  var VERIFIER_TEXT = 'enemy-awareness/vault/v1';

  var key = null;        // CryptoKey, in memory only, only while unlocked
  var config = null;     // { salt, iterations, verifier } as stored in settings

  function subtle() {
    var c = root.crypto && (root.crypto.subtle || root.crypto.webkitSubtle);
    if (!c) throw new Error('WebCrypto недоступний: шифрування неможливе');
    return c;
  }

  function available() {
    return !!(root.crypto && (root.crypto.subtle || root.crypto.webkitSubtle) &&
              root.crypto.getRandomValues && root.TextEncoder);
  }

  function randomBytes(n) {
    var b = new Uint8Array(n);
    root.crypto.getRandomValues(b);
    return b;
  }

  function deriveKey(passphrase, salt, iterations) {
    var enc = new TextEncoder();
    return Promise.resolve(subtle().importKey(
      'raw', enc.encode(String(passphrase)), { name: 'PBKDF2' }, false, ['deriveKey']
    )).then(function (material) {
      return subtle().deriveKey(
        { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    });
  }

  /** Seal any JSON-serialisable value with the in-memory key. */
  function seal(value) {
    if (!key) return Promise.reject(new Error('Сховище замкнене: ключа в памʼяті немає'));
    var iv = randomBytes(IV_BYTES);
    var bytes = new TextEncoder().encode(JSON.stringify(value));
    return Promise.resolve(subtle().encrypt({ name: 'AES-GCM', iv: iv }, key, bytes))
      .then(function (buf) { return { iv: iv, data: new Uint8Array(buf) }; });
  }

  /**
   * Open a sealed value. A wrong key fails here, in the GCM tag check, and the
   * error says what happened rather than handing back rubbish.
   */
  function open(blob, k) {
    var useKey = k || key;
    if (!useKey) return Promise.reject(new Error('Сховище замкнене: ключа в памʼяті немає'));
    if (!blob || !blob.iv || !blob.data) return Promise.reject(new Error('Запис не зашифрований'));
    return Promise.resolve(subtle().decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(blob.iv) }, useKey, new Uint8Array(blob.data)
    )).then(function (buf) {
      return JSON.parse(new TextDecoder().decode(buf));
    }).catch(function () {
      throw new Error('Не вдалося розшифрувати запис: не та парольна фраза або пошкоджені дані');
    });
  }

  /**
   * Build a fresh configuration for a passphrase. The caller stores what comes
   * back in settings; the key stays here, and the vault is left unlocked.
   */
  function create(passphrase) {
    var salt = randomBytes(SALT_BYTES);
    return deriveKey(passphrase, salt, ITERATIONS).then(function (k) {
      key = k;
      var iv = randomBytes(IV_BYTES);
      /* Sealed as JSON like every other value, so that open() has one code
         path: a verifier that needed its own decoding would be a second one,
         and second paths are where mistakes live. */
      return Promise.resolve(subtle().encrypt(
        { name: 'AES-GCM', iv: iv }, k, new TextEncoder().encode(JSON.stringify(VERIFIER_TEXT))
      )).then(function (buf) {
        config = {
          v: 1,
          salt: Array.from(salt),
          iterations: ITERATIONS,
          verifier: { iv: Array.from(iv), data: Array.from(new Uint8Array(buf)) }
        };
        return config;
      });
    });
  }

  /** Try a passphrase against a stored configuration. */
  function unlock(passphrase, cfg) {
    var c = cfg || config;
    if (!c) return Promise.reject(new Error('Шифрування не налаштоване'));
    return deriveKey(passphrase, new Uint8Array(c.salt), c.iterations || ITERATIONS)
      .then(function (k) {
        return open(c.verifier, k).then(function (text) {
          if (text !== VERIFIER_TEXT) throw new Error('bad');
          key = k;
          config = c;
          return true;
        });
      })
      .catch(function () { return false; });
  }

  /** Forget the key. The data stays where it is; it simply cannot be read. */
  function lock() {
    key = null;
  }

  function adopt(cfg) { config = cfg || null; }

  EA.vault = {
    available: available,
    create: create,
    unlock: unlock,
    lock: lock,
    adopt: adopt,
    seal: seal,
    open: open,
    isUnlocked: function () { return !!key; },
    config: function () { return config; },
    ITERATIONS: ITERATIONS,
    /* Exposed for the tests: the whole scheme in one call, so a change to the
       parameters cannot pass unnoticed. */
    _deriveKey: deriveKey
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
