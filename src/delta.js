/* =============================================================================
 * EA.delta – reading a Delta situation report and finding the way back to the
 * object it came from.
 *
 * A Delta export (awareness or planned targets, the columns are the same) names
 * every object by a UUID and names the overlay it lives on, but it does NOT
 * carry the overlay's own id - and the monitor needs both to open an object:
 *
 *     .../monitor/map?layerId=<overlay uuid>&objectId=<object uuid>
 *
 * So the overlay id is asked once, in the popup of the first object of an
 * unknown overlay, and kept in a directory the operator can edit, export and
 * carry to another machine. Nothing is guessed: without an id the popup shows
 * the field instead of a link, because a link to the wrong overlay is worse
 * than no link.
 *
 * NOTHING HERE TOUCHES THE NETWORK. The address is built as text; it opens
 * only when the operator clicks it, in a new tab of their own browser.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var UUID_ANY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().trim()
      .replace(/[\s_\-.()\/]+/g, '');
  }

  /* Column -> field. The English names come from the export itself and are
     stable; the Ukrainian ones are overlay attributes and may be absent, which
     is why every one of them is optional and anything unrecognised still
     reaches the popup through `rest`. */
  var COLUMNS = [
    ['objectId',   ['objectid']],
    ['layer',      ['overlayname', 'overlay', 'шар']],
    ['type',       ['app6dtype', 'тип']],
    ['sidc',       ['app6dsidc', 'sidc']],
    ['name',       ['name', 'назва']],
    ['status',     ['statusofpresence']],
    ['observed',   ['часвиявлення', 'observationdatetime']],
    ['updated',    ['updatingdatetime']],
    ['created',    ['objectcreationdatetime']],
    ['creator',    ['objectcreator']],
    ['editor',     ['objectlasteditor']],
    ['settlement', ['closestsettlement']],
    ['comment',    ['comments', 'коментар', 'коментарі']],
    ['category',   ['категорія']],
    ['identification', ['ідентифікація']],
    ['reliability', ['надійністьдостовірність', 'достовірність', 'надійність']],
    ['source',     ['типджерела']],
    ['note',       ['зауваженняштабу']],
    ['info',       ['додатковаінформація']]
  ];

  /* Columns that say nothing in a popup: the coordinate is drawn separately and
     in every system at once, and the count column is empty in every export
     seen so far. */
  var SKIP = ['coordinatesmgrs', 'coordinates', 'objectscount'];

  /**
   * Recognise one record - a CSV row by header, or the ExtendedData of a KML
   * placemark - as a Delta object.
   *
   * The UUID in `object id` is what makes it one: a file that merely has a
   * column called "name" is not a Delta export, and a half-recognised record
   * would promise a link it cannot build.
   */
  function fromRecord(rec) {
    if (!rec) return null;
    var by = Object.create(null), labels = Object.create(null);
    Object.keys(rec).forEach(function (k) {
      var v = rec[k] == null ? '' : String(rec[k]).trim();
      if (!v) return;
      var n = norm(k);
      if (by[n] == null) { by[n] = v; labels[n] = String(k).trim(); }
    });
    if (!by.objectid || !UUID.test(by.objectid)) return null;

    var meta = { rest: [] };
    var taken = Object.create(null);
    COLUMNS.forEach(function (pair) {
      /* Every spelling of a field is spoken for, not just the one that won:
         an export carries both "observation date/time" and its Ukrainian twin,
         and the loser would otherwise be listed as an unknown column - the same
         time shown twice under two names. */
      pair[1].forEach(function (n) { taken[n] = true; });
      for (var i = 0; i < pair[1].length; i++) {
        if (by[pair[1][i]] == null) continue;
        meta[pair[0]] = by[pair[1][i]];
        return;
      }
    });
    SKIP.forEach(function (n) { taken[n] = true; });
    Object.keys(by).forEach(function (n) {
      if (taken[n]) return;
      meta.rest.push({ label: labels[n], value: by[n] });
    });
    return meta;
  }

  /** Directory key for an overlay name: the same overlay written with other
      spacing or case must not become a second entry. */
  function layerKey(name) {
    return norm(name);
  }

  /**
   * An overlay id out of whatever the operator pasted: the bare UUID, or the
   * whole monitor address copied from the browser. Taking the first UUID of a
   * full address would take the object id whenever it comes first, so the
   * named parameter wins when it is there.
   */
  function layerIdFrom(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    if (UUID.test(s)) return s.toLowerCase();
    var named = /layerid=([0-9a-f-]{36})/i.exec(s);
    if (named && UUID.test(named[1])) return named[1].toLowerCase();
    var any = UUID_ANY.exec(s);
    return any && !/objectid=/i.test(s.slice(0, any.index)) ? any[0].toLowerCase() : null;
  }

  /** The monitor address of one object. Null unless both ids are known. */
  function url(layerId, objectId) {
    if (!layerId || !objectId || !UUID.test(layerId) || !UUID.test(objectId)) return null;
    return EA.CONST.DELTA_ORIGIN + '/monitor/map?layerId=' + encodeURIComponent(layerId) +
           '&objectId=' + encodeURIComponent(objectId);
  }

  EA.delta = {
    fromRecord: fromRecord, layerKey: layerKey, layerIdFrom: layerIdFrom, url: url,
    isUuid: function (s) { return UUID.test(String(s || '')); }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
