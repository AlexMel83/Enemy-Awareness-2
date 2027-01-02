/* =============================================================================
 * EA.store – application state plus IndexedDB persistence.
 *
 * Nothing here ever leaves the device. Points are stored in IndexedDB (not
 * localStorage, whose ~5 MB quota cannot hold tens of thousands of points).
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var C = EA.CONST;

  var STORE_FILES = 'files';
  var STORE_POI = 'poi';
  var STORE_SETTINGS = 'settings';

  var db = null;
  // The in-flight open request is memoised. Without this, two callers racing
  // before `db` is assigned each get their own connection, and the one that
  // loses the race is never closed – which later blocks deleteDatabase().
  var opening = null;

  /* ---------------------------------------------------------------- *
   * Low-level IndexedDB helpers
   * ---------------------------------------------------------------- */
  function open() {
    if (db) return Promise.resolve(db);
    if (opening) return opening;
    opening = new Promise(function (resolve, reject) {
      if (!root.indexedDB) {
        reject(new Error('Дані не зберігатимуться: браузер не дає доступу до сховища. ' +
          'Ймовірно, це приватне вікно. Відкрийте файл у звичайному вікні.'));
        return;
      }
      var req = root.indexedDB.open(C.DB_NAME, C.DB_VERSION);
      req.onupgradeneeded = function (ev) {
        var d = ev.target.result;
        if (!d.objectStoreNames.contains(STORE_FILES)) {
          var os = d.createObjectStore(STORE_FILES, { keyPath: 'id', autoIncrement: true });
          os.createIndex('category', 'category', { unique: false });
          os.createIndex('hash', 'hash', { unique: false });
          os.createIndex('importedAt', 'importedAt', { unique: false });
        }
        if (!d.objectStoreNames.contains(STORE_POI)) {
          d.createObjectStore(STORE_POI, { keyPath: 'id' });
        }
        if (!d.objectStoreNames.contains(STORE_SETTINGS)) {
          d.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
        }
      };
      req.onsuccess = function () {
        // The handlers below must close over THIS connection, not the module
        // variable: a stale connection can fire onversionchange long after `db`
        // has been reassigned or cleared.
        var conn = req.result;
        db = conn;
        // Another tab (or our own clearAll) asking for a version change must
        // not be left blocked by this connection.
        conn.onversionchange = function () {
          conn.close();
          if (db === conn) { db = null; opening = null; }
        };
        conn.onclose = function () {
          if (db === conn) { db = null; opening = null; }
        };
        resolve(conn);
      };
      req.onerror = function () {
        reject(new Error('Не вдалося відкрити базу даних: ' +
          (req.error && req.error.message ? req.error.message : 'невідома помилка')));
      };
      req.onblocked = function () {
        reject(new Error('Застосунок відкрито ще в одній вкладці. ' +
          'Закрийте її й перезавантажте цю сторінку.'));
      };
    });
    opening.catch(function () { opening = null; }); // let a failed open be retried
    return opening;
  }

  function tx(storeNames, mode, fn) {
    return open().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction(storeNames, mode);
        var result;
        t.oncomplete = function () { resolve(result); };
        t.onerror = function () {
          reject(new Error('Помилка транзакції сховища: ' +
            (t.error && t.error.message ? t.error.message : 'невідома')));
        };
        t.onabort = function () {
          reject(new Error('Транзакцію сховища перервано' +
            (t.error && t.error.message ? ': ' + t.error.message : '')));
        };
        try {
          fn(t, function (v) { result = v; });
        } catch (err) {
          try { t.abort(); } catch (e) { /* already aborting */ }
          reject(err);
        }
      });
    });
  }

  function reqPromise(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () {
        reject(new Error(request.error && request.error.message ? request.error.message : 'помилка запиту'));
      };
    });
  }

  /* ---------------------------------------------------------------- *
   * Content hashing – SHA-256 via WebCrypto, with a documented fallback.
   * ---------------------------------------------------------------- */
  var hashWarningIssued = false;

  /** SHA-256 of a string or of raw bytes (Uint8Array / ArrayBuffer). */
  function sha256Hex(input) {
    var isBytes = (input instanceof Uint8Array) ||
                  (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer);
    var text = isBytes ? null : String(input);
    var subtle = root.crypto && (root.crypto.subtle || root.crypto.webkitSubtle);
    if (!subtle || (!isBytes && !root.TextEncoder)) {
      if (!hashWarningIssued) {
        hashWarningIssued = true;
        EA.bus && EA.bus.emit('warning',
          'WebCrypto недоступний у цьому середовищі – для виявлення дублікатів ' +
          'використовується спрощений хеш (FNV-1a). Це впливає лише на розпізнавання ' +
          'однакових файлів, не на самі дані.');
      }
      return Promise.resolve('fnv1a:' + fnv1a(text == null ? bytesToLatin1(input) : text));
    }
    var bytes = isBytes ? input : new TextEncoder().encode(text);
    return subtle.digest('SHA-256', bytes).then(function (buf) {
      var v = new Uint8Array(buf), out = '';
      for (var i = 0; i < v.length; i++) out += v[i].toString(16).padStart(2, '0');
      return out;
    });
  }

  function bytesToLatin1(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input);
    var s = '';
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return s;
  }

  /** Deterministic 64-bit-ish fallback hash. Not cryptographic. */
  function fnv1a(str) {
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 = (h2 + c) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  /* ---------------------------------------------------------------- *
   * Source files: one current record per category.
   *
   * There is no history. A stored series of imports promised a trend but
   * answered no question the operator actually asked: what matters is the
   * present picture, and an explicit comparison of two sources when you want
   * to see what changed. So a category holds exactly one record, and the old
   * one is dropped when a new file arrives.
   * ---------------------------------------------------------------- */

  /* ---------------------------------------------------------------- *
   * Encryption at rest (EA.vault)
   *
   * A sealed record keeps only what the base itself needs in the clear: the
   * key and the category to find it by, and the import time to pick the
   * newest. Everything else - file name, points, hash, source link - goes
   * into one ciphertext. With no passphrase set, records are written exactly
   * as before, so a base from an earlier version keeps working.
   * ---------------------------------------------------------------- */
  var PLAIN_KEYS = ['id', 'category', 'importedAt'];

  function vaultOn() {
    return !!(EA.vault && EA.vault.isUnlocked());
  }

  function sealRecord(record) {
    if (!vaultOn()) return Promise.resolve(record);
    var head = {}, body = {};
    Object.keys(record).forEach(function (k) {
      if (PLAIN_KEYS.indexOf(k) >= 0) head[k] = record[k];
      else body[k] = record[k];
    });
    return EA.vault.seal(body).then(function (blob) {
      head.sealed = blob;
      return head;
    });
  }

  function openRecord(record) {
    if (!record || !record.sealed) return Promise.resolve(record);
    if (!vaultOn()) {
      return Promise.reject(new Error('Сховище зашифроване й замкнене: спершу розблокуйте'));
    }
    return EA.vault.open(record.sealed).then(function (body) {
      var out = {};
      Object.keys(record).forEach(function (k) { if (k !== 'sealed') out[k] = record[k]; });
      Object.keys(body).forEach(function (k) { out[k] = body[k]; });
      return out;
    });
  }

  /**
   * Every set of one category, newest first.
   *
   * A category used to hold one current source. It now holds a few, because
   * what the enemy saw yesterday is still where our people walk today, and a
   * fresh export that lost half its objects should not quietly erase them.
   * The newest is the one reports speak of by default; the rest stand behind
   * it, in order, and the oldest leaves when the limit is reached.
   */
  function getFiles(category) {
    return tx([STORE_FILES], 'readonly', function (t, done) {
      var idx = t.objectStore(STORE_FILES).index('category');
      var all = [];
      idx.openCursor(IDBKeyRange.only(category)).onsuccess = function (ev) {
        var cur = ev.target.result;
        if (cur) { all.push(cur.value); cur.continue(); }
        else done(all);
      };
    }).then(function (all) {
      all.sort(function (a, b) { return (b.importedAt || 0) - (a.importedAt || 0); });
      return Promise.all(all.map(openRecord));
    });
  }

  /**
   * Add a set to its category and drop whatever falls past the limit.
   *
   * `keep` is the number of sets the operator chose to hold; one means the
   * old behaviour, where the category has a single current source. Pruning
   * happens here rather than at import time so that lowering the limit in the
   * settings takes effect the moment the next source arrives, and so that no
   * path into the base can leave more sets behind than were asked for.
   */
  function putFile(record, keep) {
    if (lockedNow()) return Promise.reject(new Error('Сесію замкнено, запис не збережено.'));
    /* `keep` 0 means "no limit": the points of interest are our own objects,
       not a feed, and a sixth set of them must not push the first one out.
       Omitted, it falls back to the setting's default. */
    var limit = keep === 0 ? 0
              : Math.max(1, keep == null ? (C.DEFAULTS.keepSets || 1) : keep);
    if (!record.importedAt) record.importedAt = Date.now();
    return sealRecord(record).then(function (stored) {
      return tx([STORE_FILES], 'readwrite', function (t, done) {
        var os = t.objectStore(STORE_FILES);
        /* A record that already has a key is being rewritten - the editor
           saving the same set, or the vault resealing it. `add` would make a
           second copy of it, which is how a set of points of interest could
           quietly double after every edit. */
        var req = record.id == null ? os.add(stored) : os.put(stored);
        reqPromise(req).then(function (id) {
          if (record.id == null) record.id = id;
          done(record);
        });
      });
    }).then(function (rec) {
      if (!limit) return rec;
      return pruneCategory(record.category, limit).then(function () { return rec; });
    });
  }

  /** Keep the `limit` newest sets of a category; delete the rest. 0 = no limit. */
  function pruneCategory(category, limit) {
    if (!limit) return Promise.resolve(0);
    return tx([STORE_FILES], 'readwrite', function (t, done) {
      var os = t.objectStore(STORE_FILES);
      var idx = os.index('category');
      var rows = [];
      idx.openCursor(IDBKeyRange.only(category)).onsuccess = function (ev) {
        var cur = ev.target.result;
        if (cur) { rows.push({ key: cur.primaryKey, at: cur.value.importedAt || 0 }); cur.continue(); }
        else {
          rows.sort(function (a, b) { return b.at - a.at; });
          var dropped = rows.slice(Math.max(1, limit));
          dropped.forEach(function (r) { os.delete(r.key); });
          done(dropped.length);
        }
      };
    });
  }

  /** Delete one set by its key. */
  function deleteFile(id) {
    return tx([STORE_FILES], 'readwrite', function (t, done) {
      reqPromise(t.objectStore(STORE_FILES).delete(id)).then(function () { done(true); });
    });
  }

  function clearCategory(category) {
    return tx([STORE_FILES], 'readwrite', function (t, done) {
      var os = t.objectStore(STORE_FILES);
      var idx = os.index('category');
      idx.openCursor(IDBKeyRange.only(category)).onsuccess = function (ev) {
        var cur = ev.target.result;
        if (cur) { os.delete(cur.primaryKey); cur.continue(); }
        else done(true);
      };
    });
  }

  /* ---------------------------------------------------------------- *
   * Points of interest.
   *
   * They used to live in a store of their own, as one current set. They are
   * now sets like everything else - so a second CSV adds points instead of
   * replacing them - and they live in the same store under the category
   * 'poi'. The old store is read once, moved across and emptied; a base
   * written by an earlier version must not lose the operator's own points.
   *
   * Unlike the enemy categories, they are never pruned: a feed of what the
   * enemy sees goes stale, our own objects do not.
   * ---------------------------------------------------------------- */

  /** Move a set written by an older version into the shared store. */
  function migratePoi() {
    return getLegacyPoi().then(function (rec) {
      if (!rec) return false;
      var moved = {};
      Object.keys(rec).forEach(function (k) { if (k !== 'id') moved[k] = rec[k]; });
      moved.category = 'poi';
      if (!moved.importedAt) moved.importedAt = Date.now();
      return putFile(moved, 0).then(function () { return clearLegacyPoi(); })
        .then(function () { return true; });
    });
  }

  function getLegacyPoi() {
    return tx([STORE_POI], 'readonly', function (t, done) {
      reqPromise(t.objectStore(STORE_POI).get('current')).then(function (r) {
        done(r || null);
      });
    }).then(openRecord);
  }

  function clearLegacyPoi() {
    return tx([STORE_POI], 'readwrite', function (t, done) {
      reqPromise(t.objectStore(STORE_POI).delete('current')).then(function () { done(true); });
    });
  }

  /** Write one set of points of interest: the editor's save, or an import. */
  /* `keep` не задали - межі немає: так точки інтересу поводилися, відколи
     стали наборами. Вимкнені набори передають сюди одиницю, і друга CSV
     заміняє першу, як до 1.12. */
  function putPoi(record, keep) {
    record.category = 'poi';
    return putFile(record, keep == null ? 0 : keep);
  }

  /** Drop every set of points of interest, old store included. */
  function clearPoi() {
    return clearCategory('poi').then(clearLegacyPoi);
  }

  /** The merged view the rest of the application works with, or null. */
  function poiView(list) {
    if (!list || !list.length) return null;
    var points = [], bytes = 0;
    for (var i = 0; i < list.length; i++) {
      var pts = list[i].points || [];
      for (var k = 0; k < pts.length; k++) points.push(pts[k]);
      bytes += list[i].fileSize || 0;
    }
    return {
      fileName: list[0].fileName,
      importedAt: list[0].importedAt,
      fileSize: bytes,
      pointCount: points.length,
      setCount: list.length,
      points: points
    };
  }

  /* ---------------------------------------------------------------- *
   * Settings
   * ---------------------------------------------------------------- */
  function loadSettings() {
    return tx([STORE_SETTINGS], 'readonly', function (t, done) {
      var stored = {};
      t.objectStore(STORE_SETTINGS).openCursor().onsuccess = function (ev) {
        var cur = ev.target.result;
        if (cur) { stored[cur.value.key] = cur.value.value; cur.continue(); }
        else done(fromStored(stored));
      };
    });
  }

  /* Settings written by an older version are read, not discarded: the boolean
     offlineMap became the three-state mapMode, and a base that still carries
     the old key must land on the mode that means the same thing. */
  /**
   * Записи бази -> налаштування.
   *
   * Запечатане відкладається вбік ДО `migrate()`: та впізнає перелік за
   * масивом, і шифротекст маршрутів для неї - зіпсований перелік, який треба
   * замінити порожнім. Саме так після відмикання зникали маршрути.
   */
  function fromStored(stored) {
    var out = Object.assign({}, C.DEFAULTS), sealed = {};
    Object.keys(stored).forEach(function (k) {
      var v = stored[k];
      if (SEALED_SETTINGS.indexOf(k) >= 0 && v && v.sealed) sealed[k] = v.sealed;
      else out[k] = v;
    });
    out = migrate(out, stored);
    out.sealedParts = sealed;
    return out;
  }

  function migrate(out, stored) {
    if (stored.mapMode == null && stored.offlineMap != null) {
      out.mapMode = stored.offlineMap ? 'offline' : 'online';
    }
    if (['online', 'frozen', 'offline'].indexOf(out.mapMode) < 0) {
      out.mapMode = C.DEFAULTS.mapMode;
    }
    if (!Array.isArray(out.tileIndex)) out.tileIndex = [];
    /* The directory arrived later: a settings record written before it
       existed must not leave the lookup undefined. */
    if (!out.deltaLayers || typeof out.deltaLayers !== 'object') out.deltaLayers = {};
    /* The radius used to go to five kilometres. At that distance a report is
       about a district, not about a point, and the matching line crossed half
       the screen; the range is now 10-500 m, and a stored value above it is
       brought down rather than left to draw a picture the slider can no
       longer express. */
    var rl = C.LIMITS.radius;
    if (!(out.radius >= rl[0])) out.radius = C.DEFAULTS.radius;
    if (out.radius > rl[1]) out.radius = rl[1];
    var kl = C.LIMITS.keepSets;
    if (!(out.keepSets >= kl[0])) out.keepSets = C.DEFAULTS.keepSets;
    if (out.keepSets > kl[1]) out.keepSets = kl[1];
    if (!out.matchScope || typeof out.matchScope !== 'object') out.matchScope = {};
    /* Гама з майбутньої версії або зіпсований запис не має залишати маршрути
       без кольору: невідома назва повертається до типової. */
    if (!C.ROUTE_PALETTES.some(function (p) { return p.key === out.routePalette; })) {
      out.routePalette = C.DEFAULTS.routePalette;
    }
    if (!out.routeColors || typeof out.routeColors !== 'object') out.routeColors = {};
    /* Маршрути руху й переправи зʼявилися в 1.14.0: база, написана раніше,
       не має лишати перелік невизначеним - на ньому будується панель. */
    /* Вимикач зовнішнього прокладання зник разом із ним. */
    delete out.routeOnline;
    if (!Array.isArray(out.routes)) out.routes = [];
    if (!Array.isArray(out.crossings)) out.crossings = [];
    if (!out.logiOptions || typeof out.logiOptions !== 'object') out.logiOptions = {};
    out.logiOptions = EA.routes.splitStored(out.logiOptions);
    /* Вигляд добирається по частинах: запис, зроблений до появи вузлів, має
       лишитися чинним, а не повернутися до типового цілком. */
    var rs = {};
    Object.keys(C.DEFAULTS.routeStyle).forEach(function (part) {
      var src = (out.routeStyle && out.routeStyle[part]) || {};
      rs[part] = Object.assign({}, C.DEFAULTS.routeStyle[part]);
      Object.keys(rs[part]).forEach(function (k) {
        if (src[k] != null) rs[part][k] = src[k];
      });
    });
    out.routeStyle = rs;
    return out;
  }

  /* The tile index is a list of map squares this browser has shown: not
     coordinates, but enough to name the district someone was working in. It is
     the only setting worth sealing - theme, radius and map mode say nothing
     about anyone. The overlay directory is sealed for the same reason: overlay
     names are the names of someone's sectors and units. */
  /* Маршрути, переправи й збережені значення полів запиту - власні дані
     підрозділу, і то найчутливіші з усіх: маршрут руху о/с разом із датою
     й екіпажем. Вони шифруються нарівні з джерелами. */
  var SEALED_SETTINGS = ['tileIndex', 'deltaLayers',
                         'routes', 'crossings', 'logiOptions'];
  /* Усе, що лежить у сховищі записів. `roads` - дороги завантажених районів:
     самі вони не таємниця, але перелік районів каже, де працює підрозділ.
     `places` - довідник населених пунктів, і свій теж. */
  var SEALED_CATS = ['poi', 'roads', 'places'].concat(Object.keys(C.CATEGORIES));

  /** Шифрування ввімкнене, а ключа немає: сесію замкнено. */
  function lockedNow() {
    return !!(state.settings && state.settings.vault) && !vaultOn();
  }

  function saveSetting(key, value) {
    /* Замкнена сесія вичистила ці значення з памʼяті. Записати їх зараз
       означало б покласти порожнє, ще й відкритим текстом, поверх справжніх. */
    if (SEALED_SETTINGS.indexOf(key) >= 0 && lockedNow()) return Promise.resolve(false);
    var pre = (vaultOn() && SEALED_SETTINGS.indexOf(key) >= 0)
      ? EA.vault.seal(value).then(function (blob) { return { sealed: blob }; })
      : Promise.resolve(value);
    return pre.then(function (stored) {
      return tx([STORE_SETTINGS], 'readwrite', function (t, done) {
        reqPromise(t.objectStore(STORE_SETTINGS).put({ key: key, value: stored }))
          .then(function () { done(true); });
      });
    });
  }

  /** Decode settings values sealed by saveSetting. Call after unlocking. */
  function openSettings(settings) {
    var parts = settings.sealedParts || {};
    return Promise.all(Object.keys(parts).map(function (k) {
      return EA.vault.open(parts[k]).then(function (v) { settings[k] = v; });
    })).then(function () {
      settings.sealedParts = {};
      return settings;
    });
  }

  /**
   * Re-write every stored record through the current vault state: called once
   * after a passphrase is set (plaintext -> sealed) and once after it is
   * removed (sealed -> plaintext). Both directions run with the key in memory,
   * so the data passes through, never through the disk twice.
   */
  function resealAll(settings) {
    var cats = SEALED_CATS;
    var work = Promise.resolve(null);
    cats.forEach(function (cat) {
      work = work.then(function () {
        return getFiles(cat).then(function (list) {
          /* Every set, not only the newest: a sealed base with one plaintext
             record in it is a plaintext base. The records are rewritten in
             place, so the limit must not prune what is merely being
             re-encrypted. */
          var chain = Promise.resolve(null);
          list.forEach(function (rec) {
            chain = chain.then(function () { return putFile(rec, 0); });
          });
          return chain;
        });
      });
    });
    return work.then(function () {
      if (!settings) return null;
      /* Усі, а не вибрані: маршрути, переправи й поля запиту лишалися б у
         базі відкритим текстом до першої ж правки. */
      return SEALED_SETTINGS.reduce(function (chain, key) {
        return chain.then(function () {
          return settings[key] ? saveSetting(key, settings[key]) : null;
        });
      }, Promise.resolve(null));
    });
  }

  /* ---------------------------------------------------------------- *
   * Wipe
   * ---------------------------------------------------------------- */
  function clearAll() {
    return new Promise(function (resolve, reject) {
      if (db) { db.close(); db = null; }
      opening = null;
      var req = root.indexedDB.deleteDatabase(C.DB_NAME);
      req.onsuccess = function () { resolve(true); };
      req.onerror = function () {
        reject(new Error('Не вдалося видалити базу даних: ' +
          (req.error && req.error.message ? req.error.message : 'невідома помилка')));
      };
      req.onblocked = function () {
        reject(new Error('Видалення заблоковане іншою вкладкою застосунку. ' +
          'Закрийте інші вкладки й повторіть.'));
      };
    });
  }

  /** Rough storage usage, when the browser exposes it. */
  function usage() {
    if (!root.navigator || !navigator.storage || !navigator.storage.estimate) {
      return Promise.resolve(null);
    }
    return navigator.storage.estimate().catch(function () { return null; });
  }

  /* ---------------------------------------------------------------- *
   * In-memory application state
   * ---------------------------------------------------------------- */
  var state = {
    settings: Object.assign({}, C.DEFAULTS),
    // Category -> sets, newest first. An empty list means nothing is loaded.
    files: { poi: [], awareness: [], planned: [], mining: [] },
    poi: null,                                  // { fileName, importedAt, points }
    matchResult: null,
    diffResult: null,
    diffMeta: null
  };

  /** Every set of a category, newest first. */
  function sets(category) {
    var list = state.files[category];
    return Array.isArray(list) ? list : (list ? [list] : []);
  }

  /** The newest set of a category - the one a report speaks of by default. */
  function activeRecord(category) { return sets(category)[0] || null; }

  EA.store = {
    open: open,
    sha256Hex: sha256Hex,
    openSettings: openSettings, resealAll: resealAll,
    fromStored: fromStored, SEALED_SETTINGS: SEALED_SETTINGS, SEALED_CATS: SEALED_CATS,
    getFiles: getFiles, putFile: putFile,
    clearCategory: clearCategory, pruneCategory: pruneCategory, deleteFile: deleteFile,
    migratePoi: migratePoi, putPoi: putPoi, clearPoi: clearPoi, poiView: poiView,
    loadSettings: loadSettings, saveSetting: saveSetting,
    clearAll: clearAll, usage: usage,
    state: state, sets: sets, activeRecord: activeRecord
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
