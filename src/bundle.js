/* =============================================================================
 * EA.bundle – export and import of everything the operator has built up.
 *
 * Why it exists: the valuable part is not the imported file, it is the work
 * done on top of it - settlements typed in by hand, the current set of points,
 * the settlement reference. That work lives in one browser profile, and a
 * profile is one cleared cache away from gone. A bundle is that work in a file.
 *
 * The file describes itself. The first fields say what it is, which version
 * wrote it and whether the payload is encrypted, so the application can tell a
 * bundle from any other JSON and knows to ask for a passphrase before reading
 * an encrypted one - instead of failing with a parse error.
 *
 *   { "format": "enemy-awareness/bundle", "version": 1,
 *     "createdAt": "…", "app": "1.7.0", "encrypted": false, "data": { … } }
 *
 * Encrypted, the payload is replaced by the sealed blob and the key derivation
 * parameters travel with it: the same passphrase opens the bundle on another
 * machine, where this browser's vault configuration does not exist.
 *
 *   { …, "encrypted": true,
 *     "kdf": { "salt": [...], "iterations": 600000 },
 *     "sealed": { "iv": [...], "data": [...] } }
 *
 * The passphrase itself is never written down, here or anywhere else.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};

  var FORMAT = 'enemy-awareness/bundle';
  var VERSION = 1;
  var NOT_OURS = 'Це не набір даних Enemy Awareness. ' +
                 'Оберіть файл, збережений кнопкою «Зберегти набір».';

  function setsOf(state, cat) {
    var v = state.files && state.files[cat];
    if (!v) return [];
    /* Вбудований приклад - не дані оператора, у файл він не йде. */
    return (Array.isArray(v) ? v : [v]).filter(function (r) { return !r.__demo; });
  }

  /** What goes into a bundle. Everything else is either derived or a setting. */
  function collect(state) {
    var cats = Object.keys((EA.CONST && EA.CONST.CATEGORIES) || {});
    var sets = {}, newest = {};
    cats.forEach(function (cat) {
      var list = setsOf(state, cat);
      sets[cat] = list;
      newest[cat] = list[0] || null;
    });
    /* Точки інтересу теж набори. `poi` лишається зведеним виглядом - саме
       його читає збірка, яка знала один набір, - а самі набори йдуть у
       `sets.poi` поруч із рештою. */
    sets.poi = setsOf(state, 'poi');
    return {
      poi: setsOf(state, 'poi').length || !(state.files && state.files.poi && state.files.poi.length)
        ? state.poi || null : null,
      /* Two shapes of the same thing, on purpose. `sets` is what a category
         now holds - up to five exports, newest first. `files` keeps the
         newest one alone, where a build that knew only one source per
         category looks: a set of data written here should still open there,
         with the picture it would have had. */
      files: newest,
      sets: sets,
      /* The settlement directory travels with the set: on a machine without a
         network this is how it gets there. */
      gazetteer: (EA.gazetteer && EA.gazetteer.forBundle()) || null,
      /* Маршрути й переправи - власна робота, якої ніде більше немає.
         Завантажених доріг тут немає: вони великі, і їх можна взяти знову. */
      routes: ((state.settings && state.settings.routes) || []).map(EA.routes.bare),
      crossings: ((state.settings && state.settings.crossings) || []).slice()
    };
  }

  /** Every set of one category in a bundle, whichever shape wrote it. */
  function bundleSets(data, cat) {
    var d = data || {};
    if (d.sets && Array.isArray(d.sets[cat])) return d.sets[cat];
    var one = d.files && d.files[cat];
    return one ? [one] : [];
  }

  /**
   * Маршрути або переправи з набору: перелік або null.
   *
   * Null - набір старіший за них, і поточних чіпати не можна. Порожній
   * перелік - це перелік: його зберегли порожнім.
   */
  function bundleRoutes(data) { return cleanList(data && data.routes, EA.routes.cleanRoute); }
  function bundleCrossings(data) { return cleanList(data && data.crossings, EA.routes.cleanCrossing); }
  function cleanList(list, clean) {
    return Array.isArray(list) ? list.map(clean).filter(Boolean) : null;
  }

  /** Населені пункти набору: до 2.2.0 записами, далі одним рядком. */
  function bundlePlaces(data) {
    var g = (data && data.gazetteer) || {};
    return Array.isArray(g.entries) ? g.entries : g.packed ? EA.gazetteer.unpack(g.packed) : [];
  }

  function counts(data) {
    var d = data || {};
    var poiSets = bundleSets(d, 'poi');
    var out = {
      poi: poiSets.length
        ? poiSets.reduce(function (n, r) { return n + ((r && r.pointCount) || 0); }, 0)
        : ((d.poi && d.poi.pointCount) || (d.poi && d.poi.points ? d.poi.points.length : 0)),
      gazetteer: bundlePlaces(d).length,
      routes: (bundleRoutes(d) || []).length,
      crossings: (bundleCrossings(d) || []).length
    };
    Object.keys((EA.CONST && EA.CONST.CATEGORIES) || {}).forEach(function (cat) {
      out[cat] = bundleSets(d, cat).reduce(function (n, rec) {
        return n + ((rec && rec.pointCount) || 0);
      }, 0);
    });
    return out;
  }

  /**
   * Build the file text. With `opts.seal` the payload is encrypted with the
   * key already in memory - the one the vault derived from the passphrase -
   * and the derivation parameters are copied in so the same phrase opens the
   * file elsewhere.
   */
  function toText(state, opts) {
    var o = opts || {};
    var data = collect(state);
    var envelope = {
      format: FORMAT,
      version: VERSION,
      createdAt: new Date().toISOString(),
      app: (EA.CONST && EA.CONST.APP_VERSION) || null,
      encrypted: false
    };
    if (!o.seal) {
      /* Скільки чого всередині - видно лише у відкритому наборі. У
         зашифрованому навіть лічильники мовчать: кількість точок теж дещо
         говорить про підрозділ. */
      envelope.counts = counts(data);
      envelope.data = data;
      return Promise.resolve(JSON.stringify(envelope, null, 2));
    }
    var cfg = EA.vault.config();
    if (!cfg || !EA.vault.isUnlocked()) {
      return Promise.reject(new Error('Сховище замкнене: зашифрувати вивантаження нічим'));
    }
    return EA.vault.seal(data).then(function (blob) {
      envelope.encrypted = true;
      envelope.kdf = { salt: Array.from(cfg.salt), iterations: cfg.iterations };
      envelope.sealed = { iv: Array.from(blob.iv), data: Array.from(blob.data) };
      return JSON.stringify(envelope, null, 2);
    });
  }

  /**
   * Read the envelope. Never throws on foreign content: it answers what the
   * file is, and the caller decides what to say about it.
   */
  function parse(text) {
    var obj;
    try { obj = JSON.parse(String(text)); } catch (err) {
      return { ok: false, reason: NOT_OURS };
    }
    if (!obj || obj.format !== FORMAT) {
      return { ok: false, reason: NOT_OURS };
    }
    if (obj.version > VERSION) {
      return { ok: false, reason: 'Набір збережено новішою версією (' +
                                  (obj.app || ('формат ' + obj.version)) + '). Оновіть застосунок.' };
    }
    if (obj.encrypted) {
      if (!obj.kdf || !obj.sealed) return { ok: false, reason: 'Зашифрований набір неповний' };
      return { ok: true, encrypted: true, envelope: obj };
    }
    if (!obj.data) return { ok: false, reason: 'У наборі немає даних' };
    return { ok: true, encrypted: false, envelope: obj, data: obj.data };
  }

  /**
   * Open an encrypted bundle with a passphrase. The key is derived from the
   * parameters inside the file, so a bundle from another machine opens with
   * the phrase it was written with - this browser's vault is not involved.
   */
  function unseal(envelope, passphrase) {
    return EA.vault._deriveKey(
      passphrase,
      new Uint8Array(envelope.kdf.salt),
      envelope.kdf.iterations
    ).then(function (key) {
      return EA.vault.open(envelope.sealed, key);
    });
  }

  EA.bundle = {
    sets: bundleSets, places: bundlePlaces, routes: bundleRoutes, crossings: bundleCrossings,
    FORMAT: FORMAT,
    VERSION: VERSION,
    collect: collect,
    counts: counts,
    toText: toText,
    parse: parse,
    unseal: unseal
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
