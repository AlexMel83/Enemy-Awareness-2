/* =============================================================================
 * EA.ui.map – Leaflet wiring, inline-SVG markers and a hand-rolled clusterer.
 *
 * Leaflet's default marker icons pull PNGs from a CDN, so they are never used:
 * every marker is an L.divIcon carrying inline SVG.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var ui = EA.ui, C = EA.CONST, geo = EA.geo;
  var el = ui.el;

  var map = null;
  var tileLayers = [];   // a source may stack several layers (imagery + labels)
  var offlineGrid = null;
  var scaleCtl = null;

  // Feature groups, one per toggleable layer.
  var groups = {};
  var LAYER_DEFS = [
    { key: 'poi',        label: 'Точки інтересу',  color: 'var(--layer-poi)' },
    { key: 'awareness',  label: 'Обізнаність',     color: 'var(--layer-awareness)' },
    { key: 'planned',    label: 'Планові цілі',    color: 'var(--layer-planned)' },
    { key: 'mining',     label: 'Мінування',       color: 'var(--layer-mining)' },
    { key: 'circles',    label: 'Кола радіусів',   color: 'var(--layer-circle)' },
    { key: 'links',      label: 'Лінії до маркерів',    color: 'var(--layer-link)' },
    { key: 'diff',       label: 'Порівняння',      color: 'var(--layer-diff)' },
    { key: 'routes',     label: 'Маршрути руху',   color: 'var(--layer-route)' },
    { key: 'crossings',  label: 'Переправи',       color: 'var(--layer-crossing)' }
  ];
  var visible = {};
  var probeGroup = null;

  // Raw data held per layer so clustering can re-render on view change.
  // `diff` goes through the same machinery as the others: without viewport
  // culling and clustering a large comparison puts thousands of markers into
  // the DOM at once and the map becomes unusable.
  var data = { poi: [], awareness: [], planned: [], mining: [], diff: [] };
  /* Lines and areas live in their own group per layer, drawn when the data
     changes and not on every pan: a route of six thousand vertices redrawn
     with each mouse move is a frozen map, and unlike markers a line has
     nothing to gain from culling - it is usually longer than the screen. */
  var shapeGroups = {};
  var diffLines = [];
  var badges = {};           // poi name -> match count
  var clusterMinVisible = C.DEFAULTS.clusterMinVisible;
  var clusterEnabled = C.DEFAULTS.clusterEnabled;

  /* ---------------------------------------------------------------- *
   * Marker shapes – one distinct silhouette per kind.
   *
   * The three data layers use the glyphs in src/icons-vendor.js: the unit's
   * own chevron for our points, an article for what the enemy sees, a cross
   * for what the enemy plans. Comparison markers keep the plain
   * geometry - there the shape carries the meaning (added / removed /
   * changed) and a glyph would only crowd it.
   * ---------------------------------------------------------------- */
  var GLYPHS = {
    poi: 'ea:chevron',
    awareness: 'tdesign:ai-article-filled',
    planned: 'tdesign:add',
    mining: 'ea:mine'
  };
  /* A third smaller than the first pass: at 22-24 px the glyphs read as
     illustrations and crowd each other where points sit close together. The
     outline keeps them legible at this size. */
  /* The chevron is narrow and tall (100x160), so it takes a smaller width to
     stand the same height on the map as the other two. */
  var GLYPH_SIZE_BASE = { poi: 12, awareness: 15, planned: 15, mining: 15 };
  var GLYPH_SIZE = Object.assign({}, GLYPH_SIZE_BASE);
  var markerScale = 1;

  /**
   * How big the glyphs are drawn.
   *
   * The map draws its own content, so no stylesheet multiplier reaches it:
   * the size is a number here, and changing it rebuilds the icon sizes and
   * redraws. Anchors follow from the same numbers, so a scaled marker still
   * sits on its point rather than beside it.
   */
  function setMarkerScale(pct) {
    var k = Math.max(0.5, Math.min(3, (+pct || 100) / 100));
    if (k === markerScale) return;
    markerScale = k;
    Object.keys(GLYPH_SIZE_BASE).forEach(function (key) {
      GLYPH_SIZE[key] = Math.max(6, Math.round(GLYPH_SIZE_BASE[key] * k));
      SIZES[key] = EA.vendorIconSize(GLYPHS[key], GLYPH_SIZE[key]);
    });
    renderPoints();
  }

  /**
   * Гліф категорії для панелей: той самий, що й на мапі.
   *
   * Два набори значків - один на мапі, другий у переліку - це два словники
   * на одну мову, і вони розійдуться на першій же зміні.
   */
  function glyphFor(kind) {
    return svgMarker(kind, 'var(' + ((C.CATEGORIES[kind] || {}).cssVar || '--layer-poi') + ')');
  }

  /** Знак зміни в порівнянні: форма та сама, що й на мапі. */
  function diffGlyph(kind) { return svgMarker('diff-' + kind, 'var(--layer-diff)'); }

  function svgMarker(kind, color, opts) {
    var o = opts || {};
    var stroke = o.selected ? 'var(--color-white)' : 'rgba(0,0,0,.65)';
    var w = o.selected ? 2.5 : 1.5;
    if (GLYPHS[kind]) {
      return EA.vendorIcon(GLYPHS[kind], GLYPH_SIZE[kind], color, stroke, w);
    }
    switch (kind) {
      case 'diff-added':
        return '<svg width="18" height="18" viewBox="0 0 18 18">' +
          '<circle cx="9" cy="9" r="6.5" fill="var(--diff-added)" stroke="' + stroke + '" stroke-width="1.5"/>' +
          '<path d="M9 5.5v7M5.5 9h7" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>';
      case 'diff-removed':
        return '<svg width="18" height="18" viewBox="0 0 18 18">' +
          '<circle cx="9" cy="9" r="6.5" fill="var(--diff-removed)" stroke="' + stroke + '" stroke-width="1.5"/>' +
          '<path d="M5.5 9h7" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>';
      case 'diff-changed':
        return '<svg width="18" height="18" viewBox="0 0 18 18">' +
          '<circle cx="9" cy="9" r="6.5" fill="var(--diff-changed)" stroke="' + stroke + '" stroke-width="1.5"/>' +
          '<path d="M5.8 9.5l2 2 4.4-4.4" stroke="#1a1a1a" stroke-width="1.8" ' +
          'stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
      case 'diff-unchanged':
        return '<svg width="14" height="14" viewBox="0 0 14 14">' +
          '<circle cx="7" cy="7" r="4.5" fill="var(--diff-unchanged)" stroke="' + stroke + '" stroke-width="1"/></svg>';
      /* Where the operator jumped to, not something imported: a ring with
         a cross, so it reads as a place on the map rather than a point in a
         file. */
      case 'probe':
        return '<svg width="22" height="22" viewBox="0 0 22 22">' +
          '<circle cx="11" cy="11" r="7" fill="none" stroke="rgba(0,0,0,.65)" stroke-width="4"/>' +
          '<circle cx="11" cy="11" r="7" fill="none" stroke="var(--text-accent)" stroke-width="2"/>' +
          '<path d="M11 1v5M11 16v5M1 11h5M16 11h5" stroke="rgba(0,0,0,.65)" stroke-width="4" stroke-linecap="round"/>' +
          '<path d="M11 1v5M11 16v5M1 11h5M16 11h5" stroke="var(--text-accent)" stroke-width="2" stroke-linecap="round"/></svg>';
      case 'diff-from':
        return '<svg width="14" height="14" viewBox="0 0 14 14">' +
          '<circle cx="7" cy="7" r="4" fill="none" stroke="var(--diff-changed)" ' +
          'stroke-width="2" stroke-dasharray="3 2"/></svg>';
      default:
        throw new Error('Невідомий тип маркера: ' + kind);
    }
  }

  var SIZES = {
    poi: EA.vendorIconSize(GLYPHS.poi, GLYPH_SIZE.poi),
    awareness: EA.vendorIconSize(GLYPHS.awareness, GLYPH_SIZE.awareness),
    planned: EA.vendorIconSize(GLYPHS.planned, GLYPH_SIZE.planned),
    mining: EA.vendorIconSize(GLYPHS.mining, GLYPH_SIZE.mining),
    'diff-added': [18, 18], 'diff-removed': [18, 18], 'diff-changed': [18, 18],
    'diff-unchanged': [14, 14], 'diff-from': [14, 14], probe: [22, 22]
  };

  /* Leaflet writes a string tooltip straight into innerHTML, so a placemark
     named "<img src=x onerror=...>" in an imported file would run code the
     moment the operator hovers the marker. Every tooltip is therefore a text
     node inside an element: the browser never parses the value as markup. */
  function textTooltip(s) {
    return ui.el('span', { text: s == null || s === '' ? '–' : String(s) });
  }

  function markerIcon(kind, color, opts) {
    var o = opts || {};
    var size = SIZES[kind];
    /* A node rather than a string: the wrapper used to carry a style attribute,
       which the policy no longer allows. Leaflet takes an element here, and the
       SVG inside carries presentation attributes only. */
    var node = el('div', { class: 'ea-marker' });
    node.innerHTML = svgMarker(kind, color, o);
    if (o.badge) node.appendChild(el('span', { class: 'ea-badge', text: String(Number(o.badge)) }));
    /* The amplifier says which set the marker came from. Without it a faded
       marker only says "older", and the operator has no way to ask which
       export put it there. */
    if (o.amp) node.appendChild(el('span', { class: 'ea-amp', text: String(Number(o.amp)) }));
    /* Боєздатна - суцільна риска, не боєздатна - розірвана: колір не має
       бути єдиною ознакою. */
    if (o.combat === 'ready' || o.combat === 'unfit') {
      node.appendChild(el('span', { class: 'ea-combat', 'data-state': o.combat }));
    }
    if (o.alpha != null && o.alpha < 1) node.style.opacity = String(o.alpha);
    return L.divIcon({
      html: node,
      className: '',
      iconSize: size,
      iconAnchor: [size[0] / 2, size[1] / 2]
    });
  }

  function clusterIcon(count, color) {
    var d = count < 10 ? 28 : count < 100 ? 34 : count < 1000 ? 40 : 46;
    var fs = count < 100 ? 12 : count < 1000 ? 11 : 10;
    var node = el('div', { class: 'ea-cluster', text: String(count) });
    node.style.width = d + 'px';
    node.style.height = d + 'px';
    node.style.background = color;
    node.style.fontSize = fs + 'px';
    return L.divIcon({
      html: node,
      className: '',
      iconSize: [d, d],
      iconAnchor: [d / 2, d / 2]
    });
  }

  /* ---------------------------------------------------------------- *
   * Init
   * ---------------------------------------------------------------- */
  function init(settings) {
    map = L.map('map', {
      center: C.MAP.center,
      zoom: C.MAP.zoom,
      zoomControl: true,
      preferCanvas: true,
      worldCopyJump: false,
      attributionControl: true
    });

    // Top left is taken by the panel-collapse button, so zoom moves opposite.
    map.zoomControl.setPosition('topright');
    [['.leaflet-control-zoom-in', 'Наблизити'], ['.leaflet-control-zoom-out', 'Віддалити']]
      .forEach(function (z) {
        var b = map.zoomControl.getContainer().querySelector(z[0]);
        b.title = z[1];
        b.setAttribute('aria-label', z[1]);
      });
    scaleCtl = L.control.scale({ metric: true, imperial: false, maxWidth: 160 }).addTo(map);

    LAYER_DEFS.forEach(function (d) {
      groups[d.key] = L.layerGroup().addTo(map);
      visible[d.key] = true;
    });
    /* Shapes ride with their layer's switch: a route hidden while its marker
       stays would be a map that contradicts its own legend. */
    SHAPED.forEach(function (k) { shapeGroups[k] = L.layerGroup().addTo(map); });
    // The dashed old→new connectors ride along with the "diff" toggle.
    groups.diffLines = L.layerGroup().addTo(map);
    /* The jump marker has no chip of its own: it is one point the operator put
       there a moment ago, not a layer of data to switch on and off. */
    probeGroup = L.layerGroup().addTo(map);
    /* Маршрути й переправи - власна робота оператора, а не шар даних, тож
       у них своя група: їхні позначки тягають мишкою, і через кластери,
       відсів по вікну й перемальовування даних вони не проходять. */
    routeGroup = groups.routes;
    crossGroup = groups.crossings;

    applyTiles(settings);

    /* Клік по мапі в режимі постановки ставить точку. Слухач стоїть перед
       рештою, бо в цьому режимі клік означає саме це й більше нічого. */
    map.on('click', function (ev) {
      if (touchMode()) { tap(ev.containerPoint); return; }
      if (!drawMode) { if (cardHost && cardHost.active()) cardHost.close(); return; }
      /* Клік по наявній переправі відкриває її, а не ставить другу поверх.
         Перевірка стоїть тут, а не лише на самій позначці: мапа малює
         вектори на canvas, і подія позначки не спиняє події мапи - дві
         переправи в одній точці були саме з цього. Міряється в пікселях,
         бо влучність пальця й миші теж у пікселях, а не в метрах. */
      var hit = crossingAt(ev.containerPoint);
      if (hit) {
        if (routeHooks.onCrossing) routeHooks.onCrossing(hit.id);
        return;
      }
      /* Те саме з лінією маршруту, який правлять: клік по ній ставить
         вузол, а не опорну точку. Подія самої лінії для цього не
         годиться: вектори малюються на canvas, і вона не спиняє події
         мапи - додавалися обидві точки зараз. Той самий розрахунок,
         що й для переправ, і з тієї самої причини. */
      var seen = knownAt(ev.containerPoint);
      if (seen && routeHooks.onKnown) { routeHooks.onKnown(seen); return; }
      var line = routeLineAt(ev.containerPoint);
      if (line && routeHooks.onLine) {
        routeHooks.onLine(line, ev.latlng);
        return;
      }
      if (routeHooks.onAdd) routeHooks.onAdd(drawMode, ev.latlng.lat, ev.latlng.lng);
    });
    watchFingers();
    map.on('mousemove', function (ev) { updateCursor(ev.latlng, settings); });
    map.on('mouseout', function () { setCursorText('–'); });
    map.on('moveend zoomend', function () { renderPoints(); });
    /* Смуга радіуса вздовж лінії міряється в пікселях, а не в метрах, тож
       на кожному зумі її товщину перераховують. */
    map.on('zoomend', sizeCorridors);
    map.on('zoomend', sizeRouteTags);
    /* Розмір знака й довжина біло-червоного відрізка - від масштабу. */
    map.on('zoomend', renderCrossings);
    map.on('moveend', renderKnown);
    /* Підписи стоять у пікселях, тож після кожного руху мапи їх треба
       розсувати наново: те, що на одному зумі лежало окремо, на іншому
       накладається. */
    map.on('moveend zoomend', scheduleSpread);

    // Leaflet derives its view from the container's measured box. If the
    // container is resized (panel collapsed, drawer opened, window resized, a
    // responsive breakpoint crossed) the map must be told, or it keeps a stale
    // – possibly zero – size and renders nothing.
    if (typeof ResizeObserver === 'function') {
      var pending = null;
      new ResizeObserver(function () {
        if (pending) return;
        pending = requestAnimationFrame(function () {
          pending = null;
          map.invalidateSize({ animate: false });
          renderPoints();
          fitWanted();
        });
      }).observe(document.getElementById('map'));
    }
    return map;
  }

  /** Cursor readout: only the system the operator picked, not all of them. */
  /* The readout of the cursor lives in the placeholder of the coordinate
     field: an empty field says where the pointer is, and the moment something
     is typed into it, it is a mark to be checked. Two boxes for one pair of
     numbers were one box too many. */
  /* Кут мапи, а не плейсхолдер поля. Поле координати має свою підказку -
     які формати воно приймає, - і підміняти її бігучими числами
     означало забрати те, без чого поле не скаже про себе нічого. */
  function setCursorText(text) {
    var field = ui.$('#coordGoInput');
    if (field) field.placeholder = text && text !== '\u2013' ? text : COORD_HINT;
  }
  var COORD_HINT = 'MGRS, WGS84 або УСК';
  function updateCursor(latlng, settings) {
    var sys = settings.displaySystem || C.DEFAULTS.displaySystem;
    var all = geo.formatAll(latlng.lat, latlng.lng, settings);
    setCursorText(all[sys] || all.mgrs);
  }

  /* ---------------------------------------------------------------- *
   * Tile index: which tiles this browser has already fetched.
   *
   * The application cannot cache tile IMAGES itself - storing bytes would
   * mean fetching from the tile host, which connect-src does not name. What
   * it can do is remember WHICH tiles were displayed successfully, because an
   * <img> that loaded once is in the browser's own HTTP cache. In frozen mode
   * only those tiles are requested, so a previously browsed area still draws
   * from disk and nothing new ever leaves the device. Tiles never visited are
   * left as blank squares rather than fetched.
   *
   * The index holds tile numbers, never coordinates of anything of yours.
   * ---------------------------------------------------------------- */
  var TILE_INDEX_MAX = 40000;     // ~1.2 MB of keys; far more than one area needs
  var tileSeen = Object.create(null);
  var tileOrder = [];
  var tileDirty = false;

  function tileKey(url, coords) {
    return url + '|' + coords.z + '/' + coords.x + '/' + coords.y;
  }

  function rememberTile(key) {
    if (tileSeen[key]) return;
    tileSeen[key] = 1;
    tileOrder.push(key);
    while (tileOrder.length > TILE_INDEX_MAX) delete tileSeen[tileOrder.shift()];
    if (tileDirty) return;
    tileDirty = true;
    // Coalesce a pan's worth of tiles into one write instead of one per tile.
    setTimeout(function () {
      tileDirty = false;
      EA.bus.emit('tiles-seen', { keys: tileOrder.slice() });
    }, 3000);
  }

  /** Restore the index saved by a previous session. */
  function loadTileIndex(keys) {
    tileSeen = Object.create(null);
    tileOrder = [];
    (keys || []).forEach(function (k) {
      if (tileSeen[k]) return;
      tileSeen[k] = 1;
      tileOrder.push(k);
    });
    return tileOrder.length;
  }
  function tileIndexSize() { return tileOrder.length; }
  function clearTileIndex() {
    tileSeen = Object.create(null);
    tileOrder = [];
    EA.bus.emit('tiles-seen', { keys: [] });
  }

  /* A tile layer that requests only what this browser has already shown once.
     Unknown tiles resolve to an empty image: Leaflet needs the element back,
     but without a src it never touches the network. */
  var FrozenTileLayer = L.TileLayer.extend({
    createTile: function (coords, done) {
      var tile = document.createElement('img');
      tile.alt = '';
      if (!tileSeen[tileKey(this._url, coords)]) {
        tile.className = 'tile-gap';
        setTimeout(function () { done(null, tile); }, 0);
        return tile;
      }
      L.DomEvent.on(tile, 'load', L.Util.bind(this._tileOnLoad, this, done, tile));
      L.DomEvent.on(tile, 'error', L.Util.bind(this._tileOnError, this, done, tile));
      tile.src = this.getTileUrl(coords);
      return tile;
    }
  });

  /**
   * Apply the map mode.
   *
   *   online  - tiles are fetched normally and every one that loads is indexed
   *   frozen  - only already-seen tiles are requested; no new area is fetched
   *   offline - no tile is ever requested: a grey grid and the scale bar
   */
  function applyTiles(settings) {
    for (var i = 0; i < tileLayers.length; i++) map.removeLayer(tileLayers[i]);
    tileLayers = [];
    if (offlineGrid) { offlineGrid.remove(); offlineGrid = null; }

    /* Доки оператор не вибрав, чи йти в мережу, туди не йде нічого. */
    var mode = settings.privacyAccepted ? settings.mapMode || C.DEFAULTS.mapMode : 'offline';
    if (mode === 'offline') {
      offlineGrid = el('div', { class: 'offline-grid' });
      ui.$('#map').appendChild(offlineGrid);
      map.attributionControl.setPrefix('Офлайн-режим – тайли вимкнено');
      return;
    }

    var frozen = mode === 'frozen';
    var src = tileSource(settings);
    for (var j = 0; j < src.layers.length; j++) {
      var opts = {
        maxZoom: src.maxZoom,
        /* Past this level the source has no imagery and answers with a grey
           "not available" tile, which is a valid image and would be drawn as
           one. Leaflet stretches the last real level instead. */
        maxNativeZoom: src.nativeZoom || src.maxZoom,
        attribution: j === 0 ? src.attribution : null,
        crossOrigin: false
      };
      var layer = frozen ? new FrozenTileLayer(src.layers[j], opts)
                         : L.tileLayer(src.layers[j], opts);
      if (!frozen) {
        layer.on('tileload', function (ev) {
          rememberTile(tileKey(ev.target._url, ev.coords));
        });
      }
      layer.addTo(map);
      tileLayers.push(layer);
    }
    map.attributionControl.setPrefix(frozen
      ? 'Лише збережена мапа – нових запитів немає'
      : '');
  }

  /** Resolve the configured tile source, falling back to the default. */
  function tileSource(settings) {
    return C.TILE_SOURCES[settings.tileSource] || C.TILE_SOURCES[C.DEFAULTS.tileSource];
  }

  /**
   * The legend as a row of chips rather than a collapsible panel: the layers
   * are few, and a panel that has to be opened hides the very colours the map
   * is drawn with. Each chip is still a toggle, and its pressed state is what
   * the map reads.
   */
  /* Showing and hiding a layer lives in one function because two things do
     it: the operator with the chip, and the application when the brief is
     switched to its anonymous form and the map has to stop showing where the
     points are. */
  function applyLayer(key, on) {
    visible[key] = on;
    if (!map || !groups[key]) return;
    if (on) groups[key].addTo(map);
    else map.removeLayer(groups[key]);
    if (shapeGroups[key]) {
      if (on) shapeGroups[key].addTo(map);
      else map.removeLayer(shapeGroups[key]);
    }
    if (key === 'diff' && groups.diffLines) {
      if (on) groups.diffLines.addTo(map);
      else map.removeLayer(groups.diffLines);
    }
  }

  /** Show or hide a layer; says whether anything changed. */
  function setLayerVisible(key, on) {
    if (!(key in groups)) return false;
    var want = !!on;
    if ((visible[key] !== false) === want) return false;
    applyLayer(key, want);
    return true;
  }

  /* ---------------------------------------------------------------- *
   * Point layers with clustering
   * ---------------------------------------------------------------- */
  function setPoints(key, points) {
    data[key] = points || [];
    /* Номер маршруту в порядку додавання ставиться ОДИН раз і тут, а не в
       двох місцях малювання: лінію й маркер того самого обʼєкта не можна
       пофарбувати по-різному, а порахувати порядок окремо в кожному - саме
       той спосіб, яким вони розходяться. */
    if (key === 'poi') {
      var n = 0;
      for (var i = 0; i < data[key].length; i++) {
        var pt = data[key][i];
        pt.__routeNo = (pt.geom && pt.geom.path && pt.geom.path.length > 1) ? n++ : null;
      }
    }
    renderShapes(key);
    renderPoints();
  }

  /**
   * Lines and areas of one layer.
   *
   * An object with geometry is drawn twice: the shape itself, and the marker
   * at its representative place, which carries the name, the card and the
   * amplifier. Without the shape a kilometre of route is one dot; without the
   * marker there is nothing to click on and nothing to count.
   */
  /* ---------------------------------------------------------------- *
   * Кольори маршрутів
   *
   * Наші лінії різняться між собою кольором за ПОРЯДКОМ, у якому їх додали:
   * десять маршрутів одного кольору - це десять ліній, про які не скажеш,
   * котра з них котра, а доповідь називає їх поіменно. Перелік дає
   * налаштування (гама плюс те, що оператор перевизначив); порожній перелік
   * повертає поведінку «усі точки інтересу одного кольору».
   *
   * Порядок рахується серед НАШИХ обʼєктів із геометрією: номер маршруту -
   * це те, скільки маршрутів було до нього, а не скільки рядків у файлі.
   * ---------------------------------------------------------------- */
  var routeColors = [];
  function setRouteColors(list) {
    routeColors = (list || []).slice();
    renderShapes('poi');
    renderPoints();
  }
  function routeColor(key, p) {
    var n = p && p.__routeNo;
    if (key !== 'poi' || n == null || !routeColors.length) return COLORS[key];
    return routeColors[n % routeColors.length];
  }

  function renderShapes(key) {
    var g = shapeGroups[key];
    if (!g) return;
    g.clearLayers();
    var pts = data[key] || [];
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var gm = p.geom;
      if (!gm || !gm.path || gm.path.length < 2) continue;
      if (!isShown(key, p) || (ownHidden && key === 'poi' && gm.kind === 'area')) continue;
      var tone = routeColor(key, p);
      var latlngs = gm.path.map(function (v) { return [v.lat, v.lon]; });
      var alpha = setAlpha(p);
      var opts = {
        color: paint(tone),
        weight: 2.5,
        opacity: 0.9 * alpha,
        /* Leaflet thins a polyline by pixels; the default drops vertices a
           route needs at close zoom, and keeping them all costs nothing a
           viewport-culled map cannot pay. */
        smoothFactor: 1,
        interactive: true
      };
      if (gm.kind === 'area') {
        opts.fillColor = paint(tone);
        opts.fillOpacity = 0.14 * alpha;
      }
      var shape = gm.kind === 'area' ? L.polygon(latlngs, opts) : L.polyline(latlngs, opts);
      shape.bindTooltip(textTooltip(p.name), { sticky: true });
      (function (point) {
        shape.on('click', function (ev) {
          if (touchMode()) return;
          /* Картка описує те місце, куди клацнули: у лінії свого «тут» немає,
             а середина - не відповідь на питання «що це за місце». */
          var card = popupBuilder
            ? popupBuilder(key, point, { lat: ev.latlng.lat, lon: ev.latlng.lng })
            : null;
          if (card) {
            openCard(ev.latlng.lat, ev.latlng.lng, card);
          }
          EA.bus.emit('point-click', { layer: key, point: point });
        });
      })(p);
      g.addLayer(shape);
    }
  }
  function setBadges(map2) { badges = map2 || {}; renderPoints(); }
  function setClusterMinVisible(n) { clusterMinVisible = n; }
  function setClusterEnabled(on) {
    clusterEnabled = !!on;
    renderPoints();
  }
  /** How many markers the current view would draw with clustering off. */
  function visibleCount() {
    if (!map) return 0;
    var bounds = map.getBounds().pad(0.25), n = 0;
    CLUSTERED.forEach(function (k) {
      if (!visible[k]) return;
      var arr = data[k];
      for (var i = 0; i < arr.length; i++) {
        if (bounds.contains([arr[i].lat, arr[i].lon])) n++;
      }
    });
    return n;
  }

  var COLORS = {
    poi: 'var(--layer-poi)',
    awareness: 'var(--layer-awareness)',
    planned: 'var(--layer-planned)',
    mining: 'var(--layer-mining)',
    diff: 'var(--diff-changed)'
  };
  var CLUSTERED = ['poi', 'awareness', 'planned', 'mining', 'diff'];
  var SHAPED = ['poi', 'awareness', 'planned', 'mining'];

  /* Every set is drawn at full strength.
   *
   * The older ones were dimmed at first, so the freshest would not have to
   * argue with them for the eye. On a satellite image that reads as "this one
   * matters less", and a mined strip from last week does not matter less - it
   * is still where our people walk. Which set a marker came from is said by
   * the number on it, not by how washed out it is. */
  /* Canvas does not know CSS variables.
   *
   * The map is drawn with preferCanvas, so a polyline's colour ends up in
   * ctx.strokeStyle - and "var(--layer-mining)" is not a colour there: the
   * context keeps whatever it had, which is black. Markers are DOM and do
   * understand the variable, so the two would disagree on the same layer.
   * Every colour handed to a vector therefore goes through here first, and
   * the answers are cached until the theme changes them. */
  var colorCache = Object.create(null);
  function paint(color) {
    var m = /^var\((--[\w-]+)\)$/.exec(String(color || ''));
    if (!m) return color;
    if (colorCache[color]) return colorCache[color];
    var v = '';
    try {
      v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
    } catch (e) { v = ''; }
    if (v) colorCache[color] = v;
    return v || color;
  }

  /** The theme changed, so every resolved colour is stale. */
  function repaint() {
    colorCache = Object.create(null);
    renderPoints();
    SHAPED.forEach(renderShapes);
    renderRoutes();
    renderCrossings();
  }

  function setAlpha(p) { return dim && !dim.keep[poiKey(p)] ? DIMMED : 1; }

  /**
   * Приглушити все, крім одного маршруту і його збігів (етап «Перевірити» до
   * 860 px). `o` - `{ route, points }`; null - повернути як було.
   */
  var dim = null, DIMMED = 0.35;
  function setDim(o) {
    var id = o ? o.route + '|' + o.points.map(poiKey).join() : null;
    if ((dim && dim.id) === id || (!dim && !id)) return;
    dim = null;
    if (o) {
      dim = { id: id, route: o.route, keep: Object.create(null) };
      o.points.forEach(function (p) { dim.keep[poiKey(p)] = true; });
    }
    if (!map) return;
    Object.keys(shapeGroups).forEach(renderShapes);
    if (lastMatches) setMatches(lastMatches.result, lastMatches.settings);
    else renderPoints();
  }
  function keptMark(p) { return !!(dim && dim.keep[poiKey(p)]); }

  /** Points of one layer inside the padded viewport. */
  /**
   * Обʼєкт із геометрією позначки НЕ отримує.
   *
   * Позначка лінії стояла на її середині, і це була крапка, якої в даних
   * немає: оператор бачив маркер посеред поля й читав його як окремий
   * обʼєкт, а клік по ньому казав координати місця, де нічого не стоїть.
   * Усе, що вона несла, перейшло на саму фігуру - назва в підказці, картка
   * по кліку, номер набору в картці, - а колір лінії тепер каже й те, що
   * казав ампліфікатор.
   */
  function hasShape(p) {
    return !!(p && p.geom && p.geom.path && p.geom.path.length > 1);
  }

  /* Анонімна форма: власних точок і ділянок на мапі немає, маршрути є. */
  var ownHidden = false;

  function setOwnPointsHidden(on) {
    if (ownHidden === !!on) return;
    ownHidden = !!on;
    if (!map) return;
    map.closePopup();
    renderShapes('poi');
    renderPoints();
  }

  /* ---------------------------------------------------------------- *
   * Що з даних сховано
   *
   * Ховає мапа, а не той, хто дає точки: сховане й далі перевіряється, і
   * маркер, до якого перейшли зі списку, має зʼявитися на своєму місці.
   * ---------------------------------------------------------------- */
  var hiddenLayers = {};        // { poi: true, mining: true }
  var onlyRoute = null;         // видно лише цей маршрут і його загрози
  var allThreats = false;       // котрі загрози його, невідомо: видно всі
  var routeMarks = new Set();   // ті самі загрози
  var peek = null;              // { own, theirs } - сховане, до якого перейшли

  function setHiddenLayers(keys) {
    hiddenLayers = Object.assign({}, keys);
    peek = null;
    if (map) { map.closePopup(); refilter(); }
  }
  /** Лишити цей маршрут і те, що йому загрожує; null - усе. Власні точки
      ховаються завжди, а загрози - лише коли відомо, котрі його. */
  function setOnlyRoute(id, unsure) {
    if (onlyRoute === (id || null) && allThreats === !!unsure) return;
    onlyRoute = id || null;
    allThreats = !!unsure;
    peek = null;
    if (map) refilter();
  }
  function refilter() {
    if (lastMatches) setMatches(lastMatches.result, lastMatches.settings);
    else { Object.keys(shapeGroups).forEach(renderShapes); renderPoints(); }
  }
  function isShown(key, p) {
    if (peek && (peek.own === p || peek.theirs === p)) return true;
    if (hiddenLayers[key]) return false;
    if (!onlyRoute) return true;
    return key !== 'poi' && (allThreats || routeMarks.has(p));
  }
  /** Чи видно збіг: сховане не лишає по собі ліній у порожнечу. */
  function matchShown(own, m) {
    if (peek && peek.own === own && peek.theirs === m.point) return true;
    if (!own.__route && hiddenLayers.poi) return false;
    return !hiddenLayers[m.type] && (!onlyRoute || own.__route === onlyRoute);
  }

  function inViewport(key) {
    var pts = data[key];
    if (!pts.length || (ownHidden && key === 'poi')) return [];
    var bounds = map.getBounds().pad(0.25);
    var out = [];
    for (var i = 0; i < pts.length; i++) {
      if (hasShape(pts[i]) || !isShown(key, pts[i])) continue;
      if (bounds.contains([pts[i].lat, pts[i].lon])) out.push(pts[i]);
    }
    return out;
  }

  /**
   * Render one data layer. Points outside the padded viewport are skipped, and
   * once the view is crowded the visible set is bucketed into a pixel grid so
   * the marker count stays bounded no matter how large the file is.
   *
   * `doCluster` is decided once for ALL layers together: the operator sees one
   * map, not three independent ones, and three layers of 25 points each are
   * just as unreadable as one layer of 75.
   */
  function renderLayer(key, doCluster, inView) {
    var g = groups[key];
    g.clearLayers();
    if (!inView || !inView.length) return;

    if (!doCluster) {
      for (var j = 0; j < inView.length; j++) addMarker(g, key, inView[j]);
      return;
    }

    // Pixel-grid clustering at the current zoom.
    var CELL = 58;
    var cells = new Map();
    for (var k = 0; k < inView.length; k++) {
      var pt = inView[k];
      var pxl = map.latLngToLayerPoint([pt.lat, pt.lon]);
      var ck = Math.floor(pxl.x / CELL) + ':' + Math.floor(pxl.y / CELL);
      var b = cells.get(ck);
      if (!b) { b = []; cells.set(ck, b); }
      b.push(pt);
    }
    cells.forEach(function (bucket) {
      if (bucket.length === 1) { addMarker(g, key, bucket[0]); return; }
      // A point carrying a match badge must stay individually visible.
      var flagged = bucket.filter(function (p) { return badges[poiKey(p)] || keptMark(p); });
      flagged.forEach(function (p) { addMarker(g, key, p); });
      var rest = bucket.length - flagged.length;
      if (rest <= 0) return;
      var sumLat = 0, sumLon = 0, n = 0;
      bucket.forEach(function (p) {
        if (badges[poiKey(p)] || keptMark(p)) return;
        sumLat += p.lat; sumLon += p.lon; n++;
      });
      var cm = L.marker([sumLat / n, sumLon / n], {
        icon: clusterIcon(rest, paint(COLORS[key])),
        opacity: dim ? DIMMED : 1,
        keyboard: false
      });
      cm.on('click', function () {
        var lats = bucket.map(function (p) { return p.lat; });
        var lons = bucket.map(function (p) { return p.lon; });
        map.fitBounds([[Math.min.apply(null, lats), Math.min.apply(null, lons)],
                       [Math.max.apply(null, lats), Math.max.apply(null, lons)]], { padding: [40, 40] });
      });
      cm.bindTooltip(textTooltip(EA.report.nPoints(rest)), { direction: 'top' });
      g.addLayer(cm);
    });
  }

  function poiKey(p) { return p.lat.toFixed(6) + '|' + p.lon.toFixed(6); }

  function addMarker(g, key, p) {
    if (key === 'poi') shownOwn.push(p);
    var badge = key === 'poi' ? badges[poiKey(p)] : null;
    // Diff markers carry their own kind (added / removed / changed / …).
    var iconKind = key === 'diff' ? p.kind : key;
    var m = L.marker([p.lat, p.lon], {
      opacity: setAlpha(p),
      /* Позначка маршруту - того самого кольору, що й сама лінія: інакше
         вони читаються як два різні обʼєкти в одному місці. */
      icon: markerIcon(iconKind, routeColor(key, p), {
        badge: badge || null,
        amp: p.__setNo || null,
        combat: key === 'poi' ? p.combat : null,
        alpha: setAlpha(p)
      }),
      keyboard: false,
      riseOnHover: true
    });
    m.bindTooltip(textTooltip(p.name + (key !== 'poi' ? '' : p.combat === 'unfit' ? ', не боєздатний'
      : p.combat === 'ready' ? ', боєздатний' : '')), { direction: 'top', offset: [0, -10] });
    m.on('click', function () {
      /* У режимі правки маршруту клік по НАШІЙ позначці ставить її пунктом
         маршруту. Точка інтересу - це місце, яке вже назвали й перевірили;
         ставити поруч із нею ще одну опорну точку «на око» означало б
         вести маршрут повз неї на двадцять метрів і назвати в запиті на
         логістику не те місце. */
      if (drawMode === 'route' && key === 'poi' && routeHooks.onPoi) {
        routeHooks.onPoi(p);
        return;
      }
      /* The card is built by the application, not here: it shows imported text
         and has to go through the same escaping and the same copy buttons as
         the rest of the interface. The map only knows when to ask for it. */
      var card = popupBuilder ? popupBuilder(key, p) : null;
      /* The card is put on the MAP, not bound to the marker. Opening it pans
         the view a little to fit it, panning re-renders the layers, and a
         re-rendered layer takes its markers - and a marker's own popup - with
         it: the card would flash and vanish. The map keeps it until the next
         click. */
      if (card) {
        openCard(p.lat, p.lon, card);
      }
      if (key === 'diff') EA.bus.emit('diff-click', { point: p, kind: p.kind });
      else EA.bus.emit('point-click', { layer: key, point: p });
    });
    g.addLayer(m);
  }

  var shownOwn = [];            // свої точки, намальовані поодинці, а не в кластері

  function renderPoints() {
    if (!map) return;
    shownOwn = [];
    var visible = {}, total = 0;
    CLUSTERED.forEach(function (k) {
      visible[k] = inViewport(k);
      total += visible[k].length;
    });
    var doCluster = clusterEnabled && total > clusterMinVisible;
    CLUSTERED.forEach(function (k) { renderLayer(k, doCluster, visible[k]); });
    renderDiffLines();
  }

  /** Dashed old→new connectors, culled to the viewport like the markers. */
  function renderDiffLines() {
    if (!map || !groups.diffLines) return;
    groups.diffLines.clearLayers();
    if (!diffLines.length) return;
    var b = map.getBounds().pad(0.25);
    for (var i = 0; i < diffLines.length; i++) {
      var l = diffLines[i];
      if (!b.contains(l.from) && !b.contains(l.to)) continue;
      L.polyline([l.from, l.to], {
        color: paint('var(--diff-changed)'), weight: 2, dashArray: '5 4', opacity: 0.95
      }).addTo(groups.diffLines);
    }
  }

  /* ---------------------------------------------------------------- *
   * Match overlay: radius circles and labelled links
   * ---------------------------------------------------------------- */
  /* ---------------------------------------------------------------- *
   * Радіус навколо лінії - смуга, а не коло
   *
   * Коло навколо позначки маршруту - відповідь на інше питання. Позначка
   * лінії - її середина, а радіус зіставлення стосується КОЖНОГО її метра:
   * міна за 13 м від дальнього кінця шестикілометрового маршруту в тому колі
   * не лежить, хоча збігом вона є. Намальоване так коло суперечить власній
   * доповіді застосунку, і оператор вірить картинці.
   *
   * Смуга будується самою лінією, намальованою завтовшки у два радіуси:
   * круглі кінці й стики дають рівно той самий відступ за кінцями й на
   * поворотах, що й справжній буфер. Leaflet міряє товщину в пікселях, тож
   * її перераховують на кожному зумі.
   * ---------------------------------------------------------------- */
  var corridors = [];

  function pixelsPerMetre() {
    if (!map) return 0;
    var c = map.getCenter();
    var east = L.latLng(c.lat, c.lng + 0.01);
    var metres = map.distance(c, east);
    if (!metres) return 0;
    return map.latLngToLayerPoint(c).distanceTo(map.latLngToLayerPoint(east)) / metres;
  }

  function sizeCorridors() {
    var k = pixelsPerMetre();
    for (var i = 0; i < corridors.length; i++) {
      /* Стеля - щоб на найбільшому зумі товщина не ставала числом, яким
         canvas давиться; підлога - щоб на найменшому смуга не зникла. */
      var w = Math.max(2, Math.min(4000, corridors[i].metres * 2 * k));
      corridors[i].line.setStyle({ weight: w });
    }
  }

  function addRadius(poi, radius) {
    var path = poi.geom && poi.geom.path && poi.geom.path.length > 1 ? poi.geom.path : null;
    if (!path) {
      L.circle([poi.lat, poi.lon], {
        radius: radius,
        color: paint('var(--layer-circle)'),
        weight: 1,
        fillColor: paint('var(--layer-circle)'),
        fillOpacity: 0.06,
        interactive: false
      }).addTo(groups.circles);
      return;
    }
    var ll = path.map(function (v) { return [v.lat, v.lon]; });
    /* Замкнена ділянка: смуга йде по всьому кільцю, тож останній відрізок
       дописується назад до першої вершини. */
    if (poi.geom.kind === 'area') {
      var a = path[0], z = path[path.length - 1];
      if (a.lat !== z.lat || a.lon !== z.lon) ll.push([a.lat, a.lon]);
    }
    /* Коло несло ще й обведення в повну силу, а смуга - сама собі заливка:
       без обведення 0.06 на знімку не видно взагалі, тож прозорість тут
       помітно більша, ніж у заливці кола: 0.06 на супутниковому знімку не
       видно взагалі. */
    var line = L.polyline(ll, {
      color: paint('var(--layer-circle)'),
      opacity: 0.3,
      weight: 2,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(groups.circles);
    corridors.push({ line: line, metres: radius });
  }

  var lastMatches = null;
  function setMatches(result, settings) {
    lastMatches = result ? { result: result, settings: settings } : null;
    corridors = [];
    groups.circles.clearLayers();
    /* `clearLayers()` знімає лінії, але підпис, прикріплений постійним
       тултіпом, лишався у своїй панелі: з кожним перерахунком - а доповідь
       перескладається на кожну зміну радіуса - на мапі осідав ще один
       «7 м», який уже нічого не підписує. Тому спершу відвʼязуємо підписи,
       а потім прибираємо те, що все одно лишилося: своїх підписів тут зараз
       не має бути жодного. */
    groups.links.eachLayer(function (l) {
      if (l.closeTooltip) l.closeTooltip();
      if (l.unbindTooltip) l.unbindTooltip();
    });
    groups.links.clearLayers();
    var ghosts = labelNodes();
    for (var gi = ghosts.length - 1; gi >= 0; gi--) {
      if (ghosts[gi].parentNode) ghosts[gi].parentNode.removeChild(ghosts[gi]);
    }
    var b = {};
    routeMarks = new Set();
    if (onlyRoute && result) {
      result.byPoi.forEach(function (e) {
        if (e.poi.__route === onlyRoute) e.matches.forEach(function (m) { routeMarks.add(m.point); });
      });
    }
    Object.keys(shapeGroups).forEach(renderShapes);
    if (!result) { setBadges(b); return; }

    // Distance labels are pinned open only while there are few enough of them
    // to stay readable; beyond that they would cover the map and they appear
    // on hover instead.
    var labelled = 0;
    result.byPoi.forEach(function (e) { labelled += e.matches.length; });
    var permanentLabels = labelled <= 40;

    result.byPoi.forEach(function (entry) {
      var matches = entry.matches;
      if (!matches.length) return;
      b[poiKey(entry.poi)] = matches.length;
      /* Приглушена мапа каже про один маршрут: чужі кола й підписи на ній
         читалися б як його власні. */
      if (dim && (entry.poi.__route && (entry.poi.__route.id || entry.poi.__route)) !== dim.route) return;

      var seen = matches.filter(function (m) { return matchShown(entry.poi, m); });
      if (seen.length || (entry.poi.__route ? !onlyRoute : !hiddenLayers.poi && !onlyRoute)) {
        addRadius(entry.poi, result.radius);
      }

      seen.forEach(function (m) {
        /* Лінія з'єднує те, що справді виміряли: найближчий метр їхнього
           об'єкта й найближчий метр нашого. Протягнута від позначки посеред
           шестикілометрового маршруту, вона перетнула б екран і назвала
           відстань, якої ніхто не перевірить. */
        var at = m.at || { lat: m.point.lat, lon: m.point.lon };
        var from = m.from || { lat: entry.poi.lat, lon: entry.poi.lon };
        var line = L.polyline(
          [[from.lat, from.lon], [at.lat, at.lon]],
          { color: paint('var(--layer-link)'), weight: 1.5, opacity: 0.9, interactive: true }
        );
        /* Сама відстань. Азимут поруч із нею нічого не вирішує: напрямок
           видно з лінії, яку він підписує, а два числа на одному підписі
           читаються довше за одне.

           «0 м» читається як похибка округлення, а нуль тут означає інше:
           наше лежить УСЕРЕДИНІ їхньої ділянки, і це сказано словом. */
        line.bindTooltip(textTooltip(m.inside ? 'у межах'
                                   : m.dist < 1 ? 'перетин' : Math.round(m.dist) + ' м'), {
          permanent: permanentLabels, direction: 'center', className: 'ea-link-label'
        });
        line.on('click', function () {
          if (touchMode()) return;
          EA.bus.emit('match-click', { poi: entry.poi, match: m });
        });
        line.addTo(groups.links);
      });
    });
    sizeCorridors();
    setBadges(b);
    spreadLabels();
  }

  /* ---------------------------------------------------------------- *
   * Підписи відстаней: щоб не лягали на те, що підписують
   *
   * Підпис стоїть посеред лінії збігу. На ста метрах це порожнє місце, а на
   * семи - рівно те саме місце, де стоять обидва маркери: підпис накриває і
   * позначку ворога, і точку інтересу, тобто саме те, заради чого на нього
   * дивляться. Leaflet колізій не знає - підписи малюються там, де сказано.
   *
   * Тому після кожного перемальовування йде прохід, який розсуває їх: кожен
   * підпис зміщується від маркерів і від сусідніх підписів, доки не
   * перестане їх накривати. Зсув кладеться в `margin`, а не в `transform`:
   * трансформацію Leaflet переписує на кожному русі мапи, а поля - ні.
   * ---------------------------------------------------------------- */
  var spreadTimer = null;
  var SPREAD_PAD = 3;          // зазор між прямокутниками, px
  /* Куди пробувати відсунути підпис. Угору першим: підпис над позначкою
     читається як її підпис, а не як сусідній обʼєкт. Далі вниз і вбік, і
     аж потім по діагоналі - вона зміщує підпис від лінії по обох осях
     заразом, тож її беремо, лише коли прямі напрямки зайняті. */
  var SPREAD_DIRS = [[0, -1], [0, 1], [-1, 0], [1, 0],
                     [-1, -1], [1, -1], [-1, 1], [1, 1]];
  var SPREAD_RINGS = [14, 22, 32, 44, 58, 74];

  function labelNodes() {
    var pane = map && map.getPane && map.getPane('tooltipPane');
    return pane ? pane.querySelectorAll('.ea-link-label') : [];
  }

  function rectOf(node) {
    var r = node.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
  }

  function shifted(r, dx, dy) {
    return { l: r.l + dx, t: r.t + dy, r: r.r + dx, b: r.b + dy, w: r.w, h: r.h };
  }

  function overlap(a, c) {
    return a.l < c.r + SPREAD_PAD && a.r + SPREAD_PAD > c.l &&
           a.t < c.b + SPREAD_PAD && a.b + SPREAD_PAD > c.t;
  }

  function clears(r, obstacles) {
    for (var i = 0; i < obstacles.length; i++) {
      if (overlap(r, obstacles[i])) return false;
    }
    return true;
  }

  /**
   * Розсунути підписи відстаней, щоб вони не накривали те, що підписують.
   *
   * Підпис стоїть посеред лінії збігу. На ста метрах це порожнє місце, а на
   * двох - рівно між двома маркерами, і підпис накриває обидва: і позначку
   * ворога, і точку інтересу, тобто саме те, заради чого на нього дивляться.
   * Leaflet колізій не знає - підписи малюються там, де сказано.
   *
   * Шукається МІСЦЕ, а не напрямок відштовхування. Перший підхід складав
   * вектори від кожної перешкоди, і підпис, затиснутий між двома маркерами -
   * одним згори, другим знизу, - діставав дві протилежні сили, які гасили
   * одна одну: він лишався там, де був. Тому тут перебір: позиція на місці,
   * потім кільця навколо неї, і береться перша, де підпис нікого не накриває.
   *
   * Прямокутники зчитуються з DOM ОДИН раз, а далі зсуваються арифметично:
   * читання після кожного запису змушувало б браузер рахувати розкладку
   * наново на кожну позицію-кандидата.
   */
  function spreadLabels() {
    if (!map) return;
    var nodes = labelNodes();
    if (!nodes.length) return;
    var i, k, d;

    for (i = 0; i < nodes.length; i++) {
      nodes[i].style.marginLeft = '0px';
      nodes[i].style.marginTop = '0px';
    }

    var pane = map.getPane('markerPane');
    var icons = pane ? pane.querySelectorAll('.leaflet-marker-icon') : [];
    /* Маркери - нерухомі перешкоди: їх ставить не підпис, а дані. */
    var obstacles = [];
    for (i = 0; i < icons.length; i++) obstacles.push(rectOf(icons[i]));
    routeTags.forEach(function (it) {
      var tagNode = it.tag.getElement && it.tag.getElement();
      if (tagNode && tagNode.offsetWidth) obstacles.push(rectOf(tagNode));
    });
    crossLabels.forEach(function (it) {
      if (it.node.style.visibility !== 'hidden') obstacles.push(rectOf(it.node));
    });

    for (i = 0; i < nodes.length; i++) {
      var base = rectOf(nodes[i]);
      var best = null;
      if (clears(base, obstacles)) {
        best = base;
      } else {
        for (k = 0; k < SPREAD_RINGS.length && !best; k++) {
          for (d = 0; d < SPREAD_DIRS.length && !best; d++) {
            var cand = shifted(base, SPREAD_DIRS[d][0] * SPREAD_RINGS[k],
                                     SPREAD_DIRS[d][1] * SPREAD_RINGS[k]);
            if (clears(cand, obstacles)) best = cand;
          }
        }
      }
      /* Місця не знайшлося зовсім - лишаємо підпис там, де він є. Відсунути
         його кудись навмання гірше: він однаково когось накриє, але вже не
         над своєю лінією. */
      if (!best) best = base;
      if (best !== base) {
        nodes[i].style.marginLeft = Math.round(best.l - base.l) + 'px';
        nodes[i].style.marginTop = Math.round(best.t - base.t) + 'px';
      }
      /* Поставлений підпис сам стає перешкодою для наступних. */
      obstacles.push(best);
    }
  }

  function scheduleSpread() {
    clearTimeout(spreadTimer);
    spreadTimer = setTimeout(function () { placeCrossLabels(); spreadLabels(); }, 60);
  }

  /* ---------------------------------------------------------------- *
   * Diff overlay
   * ---------------------------------------------------------------- */
  function setDiff(result, showUnchanged) {
    data.diff = [];
    diffLines = [];
    if (!result) {
      groups.diff.clearLayers();
      if (groups.diffLines) groups.diffLines.clearLayers();
      return;
    }
    var add = function (p, kind, label) {
      data.diff.push({
        lat: p.lat, lon: p.lon, name: p.name, id: p.id, time: p.time,
        extra: p.extra, kind: kind, kindLabel: label, __sourceFile: p.__sourceFile
      });
    };
    result.added.forEach(function (p) { add(p, 'diff-added', 'Додано у файлі B'); });
    result.removed.forEach(function (p) { add(p, 'diff-removed', 'Прибрано (було у файлі A)'); });
    result.changed.forEach(function (ch) {
      add(ch.to, 'diff-changed', 'Змінено');
      if (ch.moved) {
        add(ch.from, 'diff-from', 'Стара позиція');
        diffLines.push({ from: [ch.from.lat, ch.from.lon], to: [ch.to.lat, ch.to.lon] });
      }
    });
    if (showUnchanged) {
      result.unchanged.forEach(function (ch) { add(ch.to, 'diff-unchanged', 'Без змін'); });
    }
    renderPoints();
  }

  /** Drop the comparison overlay entirely. */
  function clearDiff() {
    data.diff = [];
    diffLines = [];
    groups.diff.clearLayers();
    if (groups.diffLines) groups.diffLines.clearLayers();
  }

  /* ---------------------------------------------------------------- *
   * Navigation
   * ---------------------------------------------------------------- */
  /**
   * Mark the coordinate the operator jumped to. One at a time: the mark says
   * "here", and two of them say nothing.
   */
  function setProbe(lat, lon, label) {
    if (!map || !probeGroup) return;
    probeGroup.clearLayers();
    L.marker([lat, lon], {
      icon: markerIcon('probe', 'var(--text-accent)'),
      interactive: true,
      keyboard: false
    }).bindTooltip(textTooltip(label || 'Перехід за координатами'),
                   { direction: 'top' }).addTo(probeGroup);
  }

  function clearProbe() { if (probeGroup) probeGroup.clearLayers(); }

  function focus(lat, lon, zoom) {
    if (!map) return;
    EA.bus.emit('map-wanted', {});
    viewTo(lat, lon, Math.max(zoom || 15, map.getZoom()));
  }

  /** Найглибший зум, який дає обране джерело тайлів. */
  function maxZoom() {
    return map ? map.getMaxZoom() : 19;
  }

  /**
   * Який зум потрібен, щоб побачити збіг на відстані `dist` метрів.
   *
   * Сім метрів на зумі 16 - це сім пікселів: лінія збігу, обидва її кінці й
   * підпис над ними лягають в одну пляму, і перехід за рядком доповіді
   * показує, що «десь тут», замість показати що саме. Чим ближчий збіг, тим
   * глибший потрібен зум - і для найближчих це останній крок, який узагалі
   * має джерело.
   *
   * Межі задані в метрах, а не в пікселях, бо саме в метрах написана
   * доповідь, з якої оператор сюди переходить.
   */
  function zoomForDistance(dist) {
    var top = maxZoom();
    var d = dist == null ? null : +dist;
    if (!isFinite(d) || d < 0) return Math.min(top, 16);
    if (d < 10) return top;            // перетин і майже перетин
    if (d < 30) return top - 1;
    if (d < 100) return top - 2;
    if (d < 300) return top - 3;
    /* Далі зупиняємось: на 14 в кадр уже входить і точка, і околиця, а
       видалятися ще більше означає шукати обʼєкт очима. */
    return Math.max(14, top - 4);
  }

  /** Показати сховану пару, до якої переходять, і лише її. */
  function reveal(lat, lon) {
    var was = peek, same = function (p) {
      return p && Math.abs(p.lat - lat) < 1e-7 && Math.abs(p.lon - lon) < 1e-7;
    };
    peek = null;
    ((lastMatches && lastMatches.result.byPoi) || []).some(function (e) {
      return e.matches.some(function (m) {
        if (!same(m.at || m.point) && !same(m.from || e.poi)) return false;
        if (!matchShown(e.poi, m)) peek = { own: e.poi, theirs: m.point };
        return true;
      });
    });
    if (was || peek) refilter();
  }

  /** Перехід до збігу: зум обирається за відстанню, а не береться сталим. */
  function focusMatch(lat, lon, dist) {
    if (!map) return;
    EA.bus.emit('map-wanted', {});
    reveal(lat, lon);
    viewTo(lat, lon, zoomForDistance(dist));
  }

  /* ---------------------------------------------------------------- *
   * Видима частина мапи
   *
   * До 860 px частину мапи накривають шторка й поле координат. Мапа під ними
   * лишається на місці, а вид рахується для того, що видно: інакше збіг, до
   * якого перейшли, опиняється рівно під карткою, яка його описує.
   * ---------------------------------------------------------------- */
  var insets = { t: 0, r: 0, b: 0 };
  var wanted = null;            // що показати, щойно мапа матиме розмір

  function setInsets(o) {
    insets = { t: o.t || 0, r: o.r || 0, b: o.b || 0 };
  }

  /** Поставити місце посередині видимої частини. */
  function viewTo(lat, lon, zoom) {
    var z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom));
    aim = { lat: lat, lon: lon, zoom: z, at: Date.now() };
    var p = map.project([lat, lon], z).add([insets.r / 2, (insets.b - insets.t) / 2]);
    map.setView(map.unproject(p, z), z, { animate: !ui.calm() });
  }

  /* Куди щойно полетіли: картка, відкрита слідом, змінює видиму частину, і
     місце треба поставити наново, а не лишити під нею. */
  var aim = null;

  /** Картка відкрилася: місце, про яке вона каже, має лишитися на видноті. */
  function keepInView(lat, lon, room) {
    if (!map) return;
    if (aim && Date.now() - aim.at < 1000) { viewTo(aim.lat, aim.lon, aim.zoom); return; }
    var size = map.getSize(), p = map.latLngToContainerPoint([lat, lon]);
    var pad = room == null ? 32 : room;
    if (p.x < pad || p.x > size.x - insets.r - pad ||
        p.y < insets.t + pad || p.y > size.y - insets.b - pad) viewTo(lat, lon, map.getZoom());
  }

  function fitTo(pts) {
    if (!pts.length) return false;
    var size = map.getSize();
    /* Схована мапа розміру не має, і вид, порахований для нуля, - вид у
       нікуди. Показати треба тоді, коли її відкриють. */
    if (!size.x || !size.y) { wanted = pts; return true; }
    wanted = null;
    var pad = Math.min(48, Math.round(size.x / 9));
    map.fitBounds(pts, { paddingTopLeft: [pad, pad + insets.t],
                         paddingBottomRight: [pad + insets.r, pad + insets.b],
                         maxZoom: 16, animate: !ui.calm() });
    return true;
  }
  function fitWanted() { if (wanted && map.getSize().x) fitTo(wanted); }

  function fitAll() {
    if (!map) return false;
    var pts = [];
    CLUSTERED.forEach(function (k) {
      if (!visible[k]) return;
      data[k].forEach(function (p) { if (isShown(k, p)) pts.push([p.lat, p.lon]); });
    });
    return fitTo(pts);
  }

  /** Bring a list of points (one set, one object) into view. */
  function fitPoints(points) {
    if (!map || !points || !points.length) return false;
    EA.bus.emit('map-wanted', {});
    return fitTo(latLngsOf(points));
  }

  function latLngsOf(points) {
    var pts = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (p.geom && p.geom.path && p.geom.path.length) {
        for (var k = 0; k < p.geom.path.length; k++) {
          pts.push([p.geom.path[k].lat, p.geom.path[k].lon]);
        }
      } else if (geo.isValidLatLon(p.lat, p.lon)) {
        pts.push([p.lat, p.lon]);
      }
    }
    return pts;
  }

  /**
   * Показати щойно додане. Якщо все воно вже в кадрі, вид не чіпається:
   * оператор стоїть там, де йому треба.
   */
  function showAdded(points) {
    if (!map || !points || !points.length) return false;
    var pts = latLngsOf(points), size = map.getSize();
    var all = size.x > 0 && pts.length > 0 && pts.every(function (ll) {
      var p = map.latLngToContainerPoint(ll);
      return p.x >= 0 && p.x <= size.x - insets.r && p.y >= insets.t && p.y <= size.y - insets.b;
    });
    return all ? false : fitPoints(points);
  }

  function invalidate() { if (map) { map.invalidateSize(); fitWanted(); } }

  /* The popup content comes from ui-app; the map holds the callback and
     nothing else. Null means a layer without a card. */
  var popupBuilder = null;
  function setPopupBuilder(fn) { popupBuilder = fn; }

  /** Закрити картку. `true`, якщо було що закривати. */
  function closePopup() {
    if (cardHost && cardHost.close()) return true;
    var was = !!(map && map._popup && map.hasLayer(map._popup));
    if (was) map.closePopup();
    return was;
  }

  /** Відступ картки від верху мапи: під полем пошуку, яке лежить поверх неї.
      Міряється, а не задається: висота поля залежить від масштабу й шрифту. */
  function cardTop() {
    var bar = document.getElementById('coordGo'), b = bar && bar.getBoundingClientRect();
    if (!b || !b.height) return 24;
    return Math.max(24, Math.ceil(b.bottom - map.getContainer().getBoundingClientRect().top) + 12);
  }

  /**
   * Відкрити картку в заданому місці.
   *
   * Будує її застосунок, мапа лише показує: у картці чужий текст і ті самі
   * кнопки, що й у решті інтерфейсу. Картка лягає НА МАПУ, а не на маркер:
   * відкриття зсуває вид, зсув перемальовує шар, а перемальований шар
   * забирає свої маркери разом із їхніми попапами.
   */
  function openCard(lat, lon, node, onClose) {
    if (!map || !node) return null;
    if (cardHost && cardHost.active()) {
      cardHost.open(node, onClose);
      keepInView(lat, lon);
      return null;
    }
    /* On a phone the card is as wide as the screen allows and no wider:
       a fixed 340 px leaves it hanging over the right edge, where the last
       column of every row is unreadable. */
    var wide = Math.max(220, Math.min(340, map.getSize().x - 48));
    var card = L.popup({ maxWidth: wide, minWidth: Math.min(260, wide),
                         autoPanPaddingTopLeft: [24, cardTop()],
                         /* Праворуч угорі стоїть зум: картка стає поруч. */
                         autoPanPaddingBottomRight: [64, 24], closeButton: !node.querySelector('.cross-card__head') })
      .setLatLng([lat, lon]).setContent(node);
    if (onClose) card.on('remove', onClose);
    /* Кнопка, яка натиском прибирає сама себе, для Leaflet уже не в картці, і
       такий натиск він вважав кліком по мапі - картка закривалася. */
    node.addEventListener('click', function (ev) { ev.stopPropagation(); });
    return card.openOn(map);
  }

  /* Де відкривати картку до 860 px. Задає застосунок: мапа про шторку знає
     лише те, скільки місця вона забирає. */
  var cardHost = null;
  function setCardHost(host) { cardHost = host; }

  /** Вміст картки змінив висоту: лишити її в кадрі. */
  function updateCard() {
    if (cardHost && cardHost.active()) { cardHost.update(); return; }
    if (map && map._popup && map.hasLayer(map._popup)) map._popup.update();
  }

  /* ================================================================== *
   * Маршрути руху й переправи
   *
   * Малюються окремо від шарів даних: це не вивантаження, яке відсівають по
   * вікну й збирають у кластери, а кілька десятків точок, які оператор сам
   * поставив і сам тягає. Кластер над власним маршрутом ховав би саме те,
   * що зараз правлять.
   * ================================================================== */
  var routeGroup = null, crossGroup = null;
  var routeData = [], crossData = [], routeStyle = null;
  var movingCross = null;        // переправа, яку зараз дозволено тягати
  var editingRoute = null;          // id маршруту, чиї точки зараз тягають
  var drawMode = null;              // 'route' | 'crossing' | null
  var routeHooks = {};              // onAdd / onMove / onPick

  /*
   * Знаки переправ.
   *
   * Стан читається за щитком - квадрат, трикутник, восьмикутник, - бо обмежена
   * й непрохідна обидві червоні. Кольори знака сталі й від теми не залежать:
   * це дорожній знак, а не частина інтерфейсу. На 18 px міст перетворився б на
   * пляму, тож для дрібного масштабу є спрощений знак.
   */
  var CROSS_SIGN = {
    ok: {
      full: '<path d="M9 2.500H45.500V39L39 45.500H2.500V9z" fill="#3ddc84" stroke="#0a0f06" stroke-width="2.500" stroke-linejoin="round"/>' +
            '<path d="M5.500 13h37v6h-3V34.500h-5a10.500 11 0 0 0-21 0h-5V19h-3z" fill="#0a0f06"/>' +
            '<path d="M9 40.5c2.500-2.800 5-2.800 7.500 0s5 2.800 7.500 0 5-2.800 7.500 0 5 2.800 7.500 0" fill="none" stroke="#0a0f06" stroke-width="2.600" stroke-linecap="round"/>',
      small: '<path d="M9 3H45V39L39 45H3V9z" fill="#3ddc84" stroke="#0a0f06" stroke-width="4" stroke-linejoin="round"/>' +
            '<path d="M7 13h34v7h-3v17h-5a9 11 0 0 0-18 0h-5V20H7z" fill="#0a0f06"/>'
    },
    limited: {
      full: '<path d="M24 2.500 46.500 44.500H1.500z" fill="#fff" stroke="#0a0f06" stroke-width="3" stroke-linejoin="round"/>' +
            '<path d="M24 7.500 42.300 41.800H5.700z" fill="none" stroke="#e5262b" stroke-width="4" stroke-linejoin="round"/>' +
            '<path d="M24 15v9" stroke="#0a0f06" stroke-width="4.500" stroke-linecap="round"/>' +
            '<circle cx="24" cy="29.300" r="2.400" fill="#0a0f06"/>' +
            '<path d="M12.500 35h23M18 35v4M30 35v4" fill="none" stroke="#0a0f06" stroke-width="3.200"/>',
      small: '<path d="M24 3 46 44H2z" fill="#fff" stroke="#0a0f06" stroke-width="4" stroke-linejoin="round"/>' +
            '<path d="M24 11 39 40H9z" fill="none" stroke="#e5262b" stroke-width="5" stroke-linejoin="round"/>' +
            '<path d="M24 20v9M24 34.500v1" stroke="#0a0f06" stroke-width="6" stroke-linecap="round"/>'
    },
    closed: {
      full: '<path d="M15 2.500h18L45.500 15v18L33 45.500H15L2.500 33V15z" fill="#d32020" stroke="#0a0f06" stroke-width="2.500" stroke-linejoin="round"/>' +
            '<path d="M15.900 5h16.200L43 15.900v16.200L32.100 43H15.900L5 32.100V15.900z" fill="none" stroke="#fff" stroke-width="1.600" stroke-linejoin="round"/>' +
            '<path d="M6.500 16.500H22l-3.500 5.500h-2.500V34h-5V22H6.500z" fill="#fff"/>' +
            '<path d="m27.500 17.500 14 8.500-3 5-14.500-8.800z" fill="#fff"/>' +
            '<path d="M33 31.500V34h5v-3z" fill="#fff"/>' +
            '<path d="M14 38c2.500-2.800 5-2.800 5.500 0s4 2.800 5.500 0 4-2.800 5.500 0 2.500 2.200 4 0.500" fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round"/>',
      small: '<path d="M15 3h18L45 15v18L33 45H15L3 33V15z" fill="#d32020" stroke="#0a0f06" stroke-width="4" stroke-linejoin="round"/>' +
            '<path d="m16 16 16 16M32 16 16 32" stroke="#fff" stroke-width="7" stroke-linecap="round"/>'
    }
  };

  /* Міст і брід, про які знає лише карта. Круг - четверта форма: стану в
     нього немає, тож ні квадратом, ні трикутником, ні восьмикутником бути
     не може, і кольору стану теж. */
  var KNOWN_RIM = '<circle cx="24" cy="24" r="20.500" fill="#dfe3d6" stroke="#0a0f06" stroke-width="3.500"/>';
  [['bridge', '<path d="M8 17h32v6h-4v10h-5a7 8 0 0 0-14 0h-5V23H8z" fill="#3c4434"/>'],
   ['ford', '<path d="M10 19c3.500-4 7-4 10.500 0s7 4 10.500 0 5-3 7-1.500M10 30c3.500-4 7-4 10.500 0s7 4 10.500 0 5-3 7-1.500" fill="none" stroke="#3c4434" stroke-width="4" stroke-linecap="round"/>']
  ].forEach(function (k) { CROSS_SIGN[k[0]] = { full: KNOWN_RIM + k[1], small: KNOWN_RIM + k[1] }; });

  /** Знак стану переправи: той самий на мапі, у переліку, картці й стрічці. */
  function crossGlyph(key, size) {
    var sign = CROSS_SIGN[key] || CROSS_SIGN.ok;
    return el('span', { class: 'cross-pin cross-pin--' + key, 'aria-hidden': 'true',
      html: '<svg viewBox="0 0 48 48" width="' + size + '" height="' + size + '">' +
            (size <= 20 ? sign.small : sign.full) + '</svg>' });
  }

  /** Розмір знака. Вибрана й непрохідна на відкритому маршруті - завжди великі:
      саме про них зараз питають. */
  function crossTier(cr) {
    var z = map.getZoom();
    if (z >= 15 || cr.id === crossView.selected || cr.id === movingCross ||
        (crossView.loud && crossView.loud[cr.id])) return 44;
    return z >= 12 ? 32 : 18;
  }

  /** Позначка переправи. Коробка завжди 44 px - це зона дотику, а знак у ній
      такий, як каже масштаб. */
  function crossingMarker(cr, st) {
    var size = crossTier(cr), zone = 44;
    var box = crossGlyph(st.key, size);
    var on = cr.id === crossView.selected;
    var icon = L.divIcon({ html: '', className: 'cross-pin-wrap' + (on ? ' cross-pin-wrap--on' : ''),
                           iconSize: [zone, zone], iconAnchor: [zone / 2, zone / 2] });
    /* Переправу тягають мишкою - але тільки ту, яку відкрили й попросили
       пересунути. `L.marker`, а не `circleMarker`, - бо тягати вміє лише
       маркер. */
    var moving = movingCross === cr.id;
    var m = L.marker([cr.lat, cr.lon],
                     { icon: icon, draggable: moving, keyboard: false, zIndexOffset: 1000 });
    if (moving) {
      box.classList.add('cross-pin--moving');
      m.on('add', function () { if (m.dragging) m.dragging.enable(); });
    }
    m.once('add', function () {
      var root = m.getElement();
      if (!root) return;
      ui.clear(root);
      root.appendChild(box);
      if (size < 44) return;
      var label = el('span', { class: 'cross-label' }, [
        el('strong', { text: EA.routes.crossingName(cr) }),
        el('span', { class: 'cross-label__state', 'data-state': st.key, text: st.label }),
        cr.note ? el('span', { class: 'cross-label__note', text: cr.note }) : null
      ]);
      root.appendChild(label);
      crossLabels.push({ root: root, node: label });
    });
    m.on('dragstart', function () { closePopup(); if (moving) showWas(cr, m); });
    m.on('drag', function () {
      var ll = m.getLatLng();
      if (!wasLine) return;
      wasLine.setLatLngs([[cr.lat, cr.lon], ll]);
      m.setTooltipContent(textTooltip('Відпустіть, щоб поставити тут, ' +
        Math.round(geo.haversine(cr.lat, cr.lon, ll.lat, ll.lng)) + ' м від попереднього'));
    });
    m.on('dragend', function () {
      var ll = m.getLatLng();
      if (routeHooks.onCrossingMove) routeHooks.onCrossingMove(cr.id, ll.lat, ll.lng);
    });
    return m;
  }

  /* Звідки переправу забрали: без цього під час перенесення не видно, чи
     зсунули її на десять метрів, чи на кілометр. */
  var wasLine = null;
  function showWas(cr, m) {
    var ring = L.circleMarker([cr.lat, cr.lon], { radius: 16, weight: 2, dashArray: '4 4',
      color: '#fff', fill: false, interactive: false });
    ring.bindTooltip(textTooltip('Було тут'), { permanent: true, direction: 'left', offset: [-14, 0] });
    wasLine = L.polyline([[cr.lat, cr.lon], [cr.lat, cr.lon]],
                         { color: '#fff', weight: 2, dashArray: '5 5', interactive: false });
    crossGroup.addLayer(wasLine);
    crossGroup.addLayer(ring);
    m.unbindTooltip();
    m.bindTooltip(textTooltip('Відпустіть, щоб поставити тут'),
                  { permanent: true, direction: 'bottom', offset: [0, 16] }).openTooltip();
  }

  function styleOf(part) {
    var st = routeStyle || (C.DEFAULTS && C.DEFAULTS.routeStyle) || {};
    return st[part] || {};
  }

  /**
   * Позначка, яку можна тягати.
   *
   * `L.circleMarker` тягати не вміє (він малюється на canvas і своєї DOM не
   * має), тож опорна точка й вузол - це `L.marker` з власною іконкою.
   * Вигляд задає CSSOM (`style.cssText`), а не атрибут `style` у розмітці:
   * його не пропускає політика.
   */
  /* Іконка будується елементом, а не рядком HTML: у назві точки чужий
     текст, а Leaflet пише рядок через innerHTML. */
  /* `pinned` - постійний підпис замість підказки при наведенні. Це один
     і той самий напис, тож і `bindTooltip` має бути один: другий виклик відв'язує
     перший разом із його слухачем `add`, і постійний підпис виходить прив'язаний,
     але ніколи не відкритий. */
  function handleMarker(part, lat, lon, label, title, pinned, chosen) {
    var st = styleOf(part), touch = cardHost && cardHost.active();
    var size = Math.max(4, +st.size || 8) * 2, zone = size;
    /* Палець накриває 18 px цілком: пункт більший, а зона дотику ще більша. */
    if (touch) { size = part === 'anchor' ? (chosen ? 38 : 30) : (chosen ? 30 : Math.max(18, size)); zone = 44; }
    var box = el('span', { class: 'rt-handle rt-handle--' + part + (chosen ? ' rt-handle--on' : '') });
    box.style.cssText =
      'width:' + size + 'px;height:' + size + 'px;' +
      'background:' + paint(st.color || '#fff') + ';' +
      'border-color:' + paint(st.stroke || '#000') + ';' +
      'opacity:' + (st.opacity == null ? 1 : st.opacity) + ';';
    var icon = L.divIcon({
      html: '', className: 'rt-handle-wrap',
      iconSize: [zone, zone], iconAnchor: [zone / 2, zone / 2]
    });
    var m = L.marker([lat, lon], { icon: icon, draggable: false, keyboard: false,
                                   zIndexOffset: touch ? 500 : 0 });
    m.once('add', function () {
      var root = m.getElement();
      if (!root) return;
      ui.clear(root);
      root.appendChild(box);
      if (label != null) box.appendChild(el('i', { class: 'rt-handle__no', text: String(label) }));
    });
    if (title) {
      m.bindTooltip(textTooltip(title), pinned
        ? { permanent: true, direction: 'right', offset: [10, 0], className: 'rt-label' }
        : { direction: 'top' });
    }
    return m;
  }

  var chosenPoint = null;       // точка, чию картку відкрито

  var namedRoute = null;        // видно лише його: пункти підписано
  var openedRoute = null;       // його ручні вузли видно й поза правкою

  /** Перемалювати маршрути. `routes` - уже відфільтровані до показаних. */
  function setRoutes(routes, style, opts) {
    var o = opts || {};
    routeData = routes || [];
    if (style) routeStyle = style;
    if (o.editing !== undefined) editingRoute = o.editing;
    chosenPoint = o.chosen || null;
    namedRoute = o.named || null;
    openedRoute = o.open || null;
    renderRoutes();
  }

  /**
   * Перемалювати переправи. `editId` - та, яку зараз правлять: лише вона
   * тягається мишкою.
   *
   * Позначка, що тягається завжди, - це позначка, яку зсувають випадково:
   * мапу тягають тією самою кнопкою, і промах по переправі переносить її
   * на кілометр, перекладаючи маршрути. Тому перетягування вмикає кнопка
   * «Пересунути» в картці, і вимикається воно на першому ж русі.
   */
  function setCrossings(list, style, view) {
    crossData = list || [];
    if (style) routeStyle = style;
    crossView = view || {};
    movingCross = crossView.moving || null;
    renderCrossings();
  }

  /* Що з переправами зараз на екрані: `selected` - чия картка відкрита,
     `moving` - котру пересувають, `loud` - котрі показати великими,
     `old` - дороги, замість яких пішов обхід. */
  var crossView = {};
  var crossLabels = [];

  /**
   * Підписи переправ шукають вільний бік: низ, верх, праворуч, ліворуч.
   *
   * Спершу так, щоб не накрити нічого; коли даних навколо забагато - щоб не
   * накрити хоча б пунктів маршруту, інших знаків і підписів. Не вийшло -
   * знак лишається без підпису: назва є в картці.
   */
  function placeCrossLabels() {
    if (!map || !crossLabels.length) return;
    var frame = map.getContainer().getBoundingClientRect();
    var see = { l: frame.left, t: frame.top + insets.t, r: frame.right - insets.r, b: frame.bottom - insets.b };
    var pane = map.getPane('markerPane');
    var own = [], all = [];
    [].forEach.call(pane.querySelectorAll('.leaflet-marker-icon'), function (n) {
      var sign = n.querySelector('.cross-pin, .rt-handle');
      (sign ? own : all).push({ of: n, r: rectOf(sign || n) });
    });
    routeTags.forEach(function (it) {
      var n = it.tag.getElement && it.tag.getElement();
      if (n && n.offsetWidth) own.push({ of: n, r: rectOf(n) });
    });
    crossLabels.forEach(function (it) {
      var s = it.node.style;
      s.visibility = 'hidden';
      s.left = s.top = '0px';
      var base = rectOf(it.node), box = rectOf(it.root);
      var w = base.r - base.l, h = base.b - base.t;
      var cx = (box.l + box.r) / 2, cy = (box.t + box.b) / 2, gap = 26;
      var spots = [[cx - w / 2, cy + gap], [cx - w / 2, cy - gap - h],
                   [cx + gap, cy - h / 2], [cx - gap - w, cy - h / 2]];
      var found = null;
      [own.concat(all), own].forEach(function (list) {
        var walls = list.filter(function (o) { return o.of !== it.root; }).map(function (o) { return o.r; });
        spots.forEach(function (p) {
          if (found) return;
          var r = { l: p[0], t: p[1], r: p[0] + w, b: p[1] + h };
          if (r.l < see.l || r.t < see.t || r.r > see.r || r.b > see.b) return;
          if (clears(r, walls)) found = r;
        });
      });
      if (!found) return;
      s.left = Math.round(found.l - base.l) + 'px';
      s.top = Math.round(found.t - base.t) + 'px';
      s.visibility = '';
      own.push({ of: it.node, r: found });
    });
  }

  /** Відрізок маршруту біля обмеженої переправи: біло-червоний, як стрічка. */
  function drawLimited() {
    var limited = crossData.filter(function (cr) { return EA.routes.stateOf(cr).key === 'limited'; });
    if (!limited.length || !visible.routes) return;
    var half = Math.min(400, Math.max(20, 34 / (pixelsPerMetre() || 1)));
    var w = Math.max(3, +styleOf('line').weight || 4);
    routeData.forEach(function (rt) {
      var path = EA.routes.path(rt);
      EA.routes.crossingsOn(rt, limited).forEach(function (c) {
        var bit = EA.routes.around(path, c.at.lat, c.at.lon, half)
          .map(function (v) { return [v.lat, v.lon]; });
        if (bit.length < 2) return;
        crossGroup.addLayer(L.polyline(bit, { color: '#ffffff', weight: w + 1, lineCap: 'butt', interactive: false }));
        crossGroup.addLayer(L.polyline(bit, { color: '#e5262b', weight: w + 1, lineCap: 'butt',
                                              dashArray: '7 7', interactive: false }));
      });
    });
  }

  /**
   * Режим постановки. Доки він увімкнений, клік по мапі ставить точку, а не
   * відкриває картку: два значення одного кліку - найшвидший спосіб
   * поставити опорну точку там, де хотіли подивитися об'єкт.
   */
  /* ---------------------------------------------------------------- *
   * Дотик у побудові (до 860 px)
   *
   * Що зробить дотик, вирішує одне місце - `tapTarget()`, - а не слухачі
   * окремих позначок: під пальцем їх буває кілька, і кожна вважала б дотик
   * своїм. Позначки даних тоді подій не ловлять (`data-touch` у стилях), а
   * пункти маршруту ловлять лише перетягування.
   * ---------------------------------------------------------------- */
  var FINGER = 22;              // px: пів зони дотику
  var fingers = { n: 0, many: false, at: 0, x: 0, y: 0, bad: false };
  var lastTap = null;

  function touchMode() { return !!(drawMode && cardHost && cardHost.active()); }

  /** Дотик - це натиск без руху, одним пальцем і недовгий. */
  function watchFingers() {
    var box = map.getContainer();
    var on = function (name, fn) { box.addEventListener(name, fn, { capture: true, passive: true }); };
    on('pointerdown', function (ev) {
      fingers.n = ev.isPrimary === false ? fingers.n + 1 : 1;
      if (fingers.n === 1) {
        fingers.many = fingers.bad = false;
        fingers.at = Date.now();
        fingers.x = ev.clientX;
        fingers.y = ev.clientY;
      } else fingers.many = true;
    });
    on('pointermove', function (ev) {
      if (fingers.n && Math.hypot(ev.clientX - fingers.x, ev.clientY - fingers.y) > 10) fingers.bad = true;
    });
    on('pointerup', function () {
      if (Date.now() - fingers.at > 500) fingers.bad = true;
      fingers.n = Math.max(0, fingers.n - 1);
    });
    on('pointercancel', function () { fingers.bad = true; fingers.n = 0; });
  }

  function tap(pt) {
    var foul = fingers.many || fingers.bad;
    fingers.many = fingers.bad = false;
    if (foul) return;
    /* Подвійний дотик - це одне рішення: другий пункт за два пікселі від
       першого не ставлять навмисно. */
    var now = Date.now();
    if (lastTap && now - lastTap.t < 300 && lastTap.p.distanceTo(pt) < FINGER) { lastTap = null; return; }
    lastTap = { t: now, p: pt };
    var ll = map.containerPointToLatLng(pt);
    updateCursor(ll, EA.store.state.settings);
    if (drawMode === 'move') { routeHooks.onPlace(ll.lat, ll.lng); return; }
    var hit = tapTarget(pt);
    if (hit.point != null) routeHooks.onPick(editingRoute, hit.point);
    else if (hit.crossing) routeHooks.onCrossing(hit.crossing.id);
    else if (hit.poi) routeHooks.onPoi(hit.poi);
    else if (hit.known) routeHooks.onKnown(hit.known);
    else if (hit.line) routeHooks.onLine(hit.line, ll);
    else routeHooks.onAdd(drawMode, ll.lat, ll.lng);
  }

  /** Що лежить під пальцем: порядок перевірок і є порядком переваг. */
  function tapTarget(pt) {
    var near = function (items) {
      var best = null, d = FINGER;
      items.forEach(function (it) {
        var x = map.latLngToContainerPoint([it.lat, it.lon]).distanceTo(pt);
        if (x < d) { d = x; best = it; }
      });
      return best;
    };
    if (drawMode === 'route') {
      var rt = routeData.filter(function (r) { return r.id === editingRoute; })[0];
      var p = near(((rt && rt.points) || []).filter(function (q) { return !q.road; }));
      if (p) return { point: rt.points.indexOf(p) };
    }
    var cr = crossingAt(pt);
    if (cr) return { crossing: cr };
    var seen = knownAt(pt);
    if (drawMode !== 'route') return { known: seen };
    var own = visible.poi && !ownHidden ? near(shownOwn) : null;
    if (own) return { poi: own };
    if (seen) return { known: seen };
    return { line: routeLineAt(pt) };
  }

  function setDrawMode(mode, hooks) {
    drawMode = mode || null;
    routeHooks = hooks || routeHooks || {};
    if (map) {
      var box = map.getContainer();
      if (drawMode) box.setAttribute('data-draw', drawMode);
      else box.removeAttribute('data-draw');
      if (touchMode()) { box.setAttribute('data-touch', ''); map.doubleClickZoom.disable(); }
      else { box.removeAttribute('data-touch'); map.doubleClickZoom.enable(); }
    }
  }

  var routeTags = [];           // підписи ділянок, що не йдуть дорогою

  function renderRoutes() {
    if (!routeGroup) return;
    routeGroup.clearLayers();
    routeTags = [];
    if (!visible.routes) return;
    var ls = styleOf('line');
    routeData.forEach(function (rt) {
      /* Ділянка, що не йде дорогою, - пунктир із підписом: пряма, намальована
         суцільною, обіцяла б дорогу, якої там ніхто не знайшов. */
      EA.routes.runs(rt).forEach(function (run) {
        var line = L.polyline(run.path.map(function (v) { return [v.lat, v.lon]; }), {
          color: paint(ls.color || '#00e5ff'),
          weight: Math.max(1, +ls.weight || 4),
          opacity: ls.opacity == null ? 0.9 : +ls.opacity,
          dashArray: run.state === 'road' ? null : '8 8',
          smoothFactor: 1,
          interactive: true
        });
        line.bindTooltip(textTooltip(EA.routes.routeName(rt)), { sticky: true });
        /* Слухача на самій лінії немає: клік по ній ловить
           `routeLineAt()` в обробнику мапи - одним рішенням на один
           клік, а не двома незалежними. */
        routeGroup.addLayer(line);
        if (run.state === 'road') return;
        var mid = EA.geo.pathMidpoint(run.path);
        var tag = L.tooltip({ permanent: true, direction: 'center',
                              className: 'ea-route-tag' })
          .setLatLng([mid.lat, mid.lon])
          .setContent(textTooltip(run.state === 'file' ? 'лінія з файла'
            : run.state === 'manual' ? 'проведено вручну' : 'пряма, не дорога'));
        routeGroup.addLayer(tag);
        routeTags.push({ tag: tag, path: run.path });
      });
      var editing = editingRoute === rt.id;
      var anchorNo = 0;
      (rt.points || []).forEach(function (p, i) {
        var isAnchor = p.kind !== 'node';
        if (isAnchor) anchorNo++;
        /* Вершини, покладені дорогою, позначками не стають НІКОЛИ: їх
           сотні, тягати їх безглуздо (це сама дорога, а не рішення
           оператора), і на знімку з них виходить суцільний пунктир. Щоб
           увести дорогу своїм шляхом, клацають по лінії - з цього робиться
           звичайний вузол, який уже тягається. */
        if (p.road) return;
        /* Поза правкою ручні вузли видно лише у відкритого маршруту: в
           інших вони нічого не позначають. */
        if (!editing && !isAnchor && openedRoute !== rt.id) return;
        var title = isAnchor ? (p.name || ('Пункт ' + anchorNo)) : 'Вузол';
        /* Назви пунктів на знімку: номер нічого не каже тому, хто читає
           маршрут через кімнату, а назва - каже. */
        var m = handleMarker(isAnchor ? 'anchor' : 'node', p.lat, p.lon,
                             isAnchor ? anchorNo : null, title,
                             isAnchor && (rt.labels || namedRoute === rt.id), p === chosenPoint);
        if (editing) {
          m.options.draggable = true;
          m.on('add', function () { if (m.dragging) m.dragging.enable(); });
          (function (id, idx) {
            /* Числа в маршруті правляться на `dragend`, а не на кожен
               піксель руху: перекладати маршрут по переправах сорок разів
               за секунду нема потреби. */
            m.on('dragend', function (ev) {
              var ll = ev.target.getLatLng();
              if (routeHooks.onMove) routeHooks.onMove(id, idx, ll.lat, ll.lng);
            });
            m.on('click', function (ev) {
              if (ev.originalEvent) L.DomEvent.stop(ev.originalEvent);
              if (touchMode()) { tap(map.mouseEventToContainerPoint(ev.originalEvent)); return; }
              if (routeHooks.onPick) routeHooks.onPick(id, idx);
            });
          })(rt.id, i);
        }
        routeGroup.addLayer(m);
      });
    });
    sizeRouteTags();
  }

  /* Підпис стоїть, доки ділянка на екрані довша за нього самого. На дрібному
     масштабі він накрив би весь маршрут, а пунктир лишається й без нього. */
  function sizeRouteTags() {
    if (!map) return;
    routeTags.forEach(function (it) {
      var node = it.tag.getElement && it.tag.getElement();
      if (!node) return;
      node.style.display = '';
      var px = 0;
      for (var k = 1; k < it.path.length; k++) {
        px += map.latLngToLayerPoint([it.path[k - 1].lat, it.path[k - 1].lon])
          .distanceTo(map.latLngToLayerPoint([it.path[k].lat, it.path[k].lon]));
      }
      if (px < node.offsetWidth + 24) node.style.display = 'none';
    });
    scheduleSpread();
  }

  /**
   * Лінія маршруту, який зараз правлять, під точкою кліку - або
   * нічого. Віддає ідентифікатор маршруту.
   *
   * Міряється в пікселях: влучність миші теж у пікселях, і та 
   * сама лінія на різних зумах має ловитися однаково.
   */
  function routeLineAt(pt) {
    if (!map || !visible.routes || !editingRoute) return null;
    var near = touchMode() ? FINGER : Math.max(8, (+styleOf('line').weight || 4) / 2 + 6);
    for (var i = 0; i < routeData.length; i++) {
      var rt = routeData[i];
      if (rt.id !== editingRoute) continue;
      var path = EA.routes.path(rt);
      for (var k = 1; k < path.length; k++) {
        var a = map.latLngToContainerPoint([path[k - 1].lat, path[k - 1].lon]);
        var b = map.latLngToContainerPoint([path[k].lat, path[k].lon]);
        if (distToSeg(pt, a, b) <= near) return rt.id;
      }
    }
    return null;
  }

  /** Відстань від точки до відрізка, все в пікселях. */
  function distToSeg(p, a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = dx * dx + dy * dy;
    var t = len ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len : 0;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    var qx = a.x + t * dx - p.x, qy = a.y + t * dy - p.y;
    return Math.sqrt(qx * qx + qy * qy);
  }

  /* ---- Мости й броди з карти ------------------------------------------
   * Їх сотні на район, тож стоять вони лише зблизька й лише в кадрі. Ті, що
   * на відкритому маршруті, видно й здалеку: саме про них питають.
   * -------------------------------------------------------------------- */
  var KNOWN_ZOOM = 14, KNOWN_ROUTE_ZOOM = 11;
  var knownGroup = null, knownShown = [];

  function renderKnown() {
    if (!crossGroup) return;
    if (knownGroup) crossGroup.removeLayer(knownGroup);
    knownGroup = L.layerGroup();
    knownShown = [];
    if (!visible.crossings || !map) return;
    var z = map.getZoom(), box = map.getBounds().pad(0.1), on = crossView.onRoute || {};
    if (z < KNOWN_ROUTE_ZOOM) return;
    knownShown = (crossView.known || []).filter(function (c) {
      return (z >= KNOWN_ZOOM || on[c.id]) && box.contains([c.lat, c.lon]);
    });
    knownShown.forEach(function (c) {
      var sign = crossGlyph(c.kind, z >= KNOWN_ZOOM ? 24 : 18), picked = crossView.selected === c.id;
      var m = L.marker([c.lat, c.lon], { keyboard: false, zIndexOffset: 400, icon: L.divIcon({
        html: '', className: 'cross-pin-wrap' + (picked ? ' cross-pin-wrap--on' : ''),
        iconSize: [44, 44], iconAnchor: [22, 22] }) });
      m.once('add', function () {
        var root = m.getElement();
        if (root) { ui.clear(root); root.appendChild(sign); }
      });
      m.bindTooltip(textTooltip(EA.routes.knownName(c) + ' – стан невідомий'),
                    { direction: 'top', offset: [0, -12] });
      m.on('click', function (ev) {
        if (ev.originalEvent) L.DomEvent.stop(ev.originalEvent);
        if (touchMode()) { tap(map.mouseEventToContainerPoint(ev.originalEvent)); return; }
        if (routeHooks.onKnown) routeHooks.onKnown(c);
      });
      knownGroup.addLayer(m);
    });
    crossGroup.addLayer(knownGroup);
  }

  /** Міст чи брід з карти під точкою кліку, або нічого. */
  function knownAt(pt) {
    var best = null, d = FINGER;
    knownShown.forEach(function (c) {
      var x = map.latLngToContainerPoint([c.lat, c.lon]).distanceTo(pt);
      if (x < d) { d = x; best = c; }
    });
    return best;
  }

  /** Переправа під точкою кліку, або нічого. `pt` - точка в пікселях мапи. */
  function crossingAt(pt) {
    if (!map || !visible.crossings) return null;
    var best = null, bestD = 22;   // половина зони дотику
    for (var i = 0; i < crossData.length; i++) {
      var cr = crossData[i];
      var p = map.latLngToContainerPoint([cr.lat, cr.lon]);
      var d = Math.sqrt((p.x - pt.x) * (p.x - pt.x) + (p.y - pt.y) * (p.y - pt.y));
      if (d < bestD) { bestD = d; best = cr; }
    }
    return best;
  }

  function renderCrossings() {
    if (!crossGroup) return;
    crossGroup.clearLayers();
    knownGroup = null;
    knownShown = [];
    wasLine = null;
    crossLabels = [];
    if (!visible.crossings) return;
    (crossView.old || []).forEach(function (path) {
      crossGroup.addLayer(L.polyline(path.map(function (v) { return [v.lat, v.lon]; }),
        { color: '#ff5a5f', weight: 4, dashArray: '1 8', lineCap: 'round', interactive: false }));
    });
    drawLimited();
    crossData.forEach(function (cr) {
      var st = EA.routes.stateOf(cr);
      var m = crossingMarker(cr, st);
      if (crossTier(cr) < 44) {
        m.bindTooltip(textTooltip(EA.routes.crossingName(cr) + ' - ' + st.short),
                      { direction: 'top', offset: [0, -14] });
      }
      (function (id) {
        m.on('click', function (ev) {
          if (ev.originalEvent) L.DomEvent.stop(ev.originalEvent);
          if (touchMode()) { tap(map.mouseEventToContainerPoint(ev.originalEvent)); return; }
          if (routeHooks.onCrossing) routeHooks.onCrossing(id);
        });
      })(cr.id);
      crossGroup.addLayer(m);
    });
    renderKnown();
    placeCrossLabels();
    scheduleSpread();
  }

  ui.map = {
    init: init, applyTiles: applyTiles,
    crossGlyph: crossGlyph,
    setRoutes: setRoutes, setCrossings: setCrossings, setDrawMode: setDrawMode,
    renderRoutes: renderRoutes, renderCrossings: renderCrossings,
    setPoints: setPoints, setMatches: setMatches, setDiff: setDiff, clearDiff: clearDiff,
    setClusterMinVisible: setClusterMinVisible,
    setLayerVisible: setLayerVisible,
    setClusterEnabled: setClusterEnabled,
    visibleCount: visibleCount,
    focus: focus, fitAll: fitAll, fitPoints: fitPoints, showAdded: showAdded, setDim: setDim, keepInView: keepInView,
    setInsets: setInsets, invalidate: invalidate, tileSource: tileSource,
    /* Потрібен і поза цим модулем: прев'ю імпорту малює свою мапу з тими
       самими чужими назвами, і підказка там має бути так само елементом. */
    textTooltip: textTooltip,
    setPopupBuilder: setPopupBuilder, openCard: openCard, setCardHost: setCardHost, updateCard: updateCard,
    center: function () { var c = map && map.getCenter(); return c ? { lat: c.lat, lon: c.lng } : null; },
    setHiddenLayers: setHiddenLayers, setOnlyRoute: setOnlyRoute,
    closePopup: closePopup, setOwnPointsHidden: setOwnPointsHidden, setProbe: setProbe, clearProbe: clearProbe,
    focusMatch: focusMatch, zoomForDistance: zoomForDistance, maxZoom: maxZoom,
    glyphFor: glyphFor, diffGlyph: diffGlyph,
    renderPoints: renderPoints, repaint: repaint, updateCursor: updateCursor,
    setMarkerScale: setMarkerScale, setRouteColors: setRouteColors,
    loadTileIndex: loadTileIndex, tileIndexSize: tileIndexSize,
    clearTileIndex: clearTileIndex,
    get instance() { return map; },
    LAYER_DEFS: LAYER_DEFS
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
