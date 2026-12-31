/* =============================================================================
 * Marker glyphs.
 *
 * Two are vendored from TDesign Icons (@iconify-json/tdesign), MIT licence,
 * (c) 2021 TDesign, Tencent. Copied here as path data rather than pulled from
 * a package: the deliverable is one file with no dependencies and no network,
 * so an icon set that installs itself is not an option. Two glyphs were taken,
 * nothing else.
 *
 * Two are drawn here, from geometry rather than copied from anywhere: three
 * bands at 45 degrees - the unit's own chevron - and a mine with its prongs.
 *
 *   tdesign:add               -> planned targets
 *   tdesign:ai-article-filled -> enemy awareness
 *   ea:chevron                -> points of interest
 *   ea:mine                   -> mined ground
 *
 * `box` is the viewBox of the original glyph; the marker code scales it.
 * `stroked` marks a glyph drawn with strokes rather than fills, which needs a
 * different treatment to stay visible over satellite imagery.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA = root.EA || {};

  EA.VENDOR_ICONS = {
    'tdesign:add': {
      box: '0 0 24 24',
      stroked: true,
      body: '<path d="M12 5v14m7-7H5"/>'
    },
    'tdesign:ai-article-filled': {
      box: '0 0 24 24',
      body: '<path d="M14.758 1.5A5.5 5.5 0 0 0 21.5 9.898V22.5h-19v-21zM7 15v2h7v-2zm0-4v2h8v-2zm0-4v2h4.5V7z"/>' +
            '<path d="M20.455 3.544L23.68 5l-3.225 1.455L19 9.68l-1.456-3.225L14.32 5l3.224-1.456L19 .32z"/>'
    },
    /* A mine: a body with prongs sticking out of it. Drawn here from
       geometry like the chevron, because a mined field needed a silhouette
       that is nobody else's - at marker size the eye reads the prongs long
       before it reads the colour. */
    'ea:mine': {
      box: '0 0 24 24',
      body: '<path d="M12 8a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"/>' +
            '<path d="M11 1h2v7h-2z"/><path d="M1 13h7v2H1z"/><path d="M16 13h7v2h-7z"/>' +
            '<path d="M4.6 4.9l1.4-1.4 4.6 4.6-1.4 1.4z"/>' +
            '<path d="M18 3.5l1.4 1.4-4.6 4.6-1.4-1.4z"/>'
    },
    /* Three parallel bands, each sheared 45 degrees, staggered down and to the
       left. Vertical sides, equal thickness, equal gaps - so the shape stays
       itself at marker size, where a faithful trace would turn to mush. */
    'ea:chevron': {
      box: '0 0 100 160',
      body: '<path d="M62 3v34L4 95V61z"/><path d="M96 18v34L4 144v-34z"/>' +
            '<path d="M96 64v34l-62 62v-34z"/>'
    }
  };

  /**
   * A vendored glyph as standalone SVG, painted for a map marker.
   *
   * Over satellite imagery a flat glyph disappears against light ground, so a
   * dark outline is drawn behind the fill: `paint-order="stroke"` puts the
   * stroke under the fill instead of over it, which keeps the shape readable
   * without thickening it. A stroke-drawn glyph gets the same treatment in two
   * passes, since there is no fill to sit on top.
   */
  EA.vendorIcon = function (name, size, color, stroke, width) {
    var ic = EA.VENDOR_ICONS[name];
    if (!ic) throw new Error('Невідома іконка: ' + name);
    var dims = ic.box.split(' ');
    var w = size, h = Math.round(size * (+dims[3] / +dims[2]));
    var open = '<svg width="' + w + '" height="' + h + '" viewBox="' + ic.box + '">';
    if (ic.stroked) {
      return open +
        '<g fill="none" stroke-linecap="square" stroke="' + stroke + '" stroke-width="' + (2 + width * 2) + '">' +
        ic.body + '</g>' +
        '<g fill="none" stroke-linecap="square" stroke="' + color + '" stroke-width="2">' +
        ic.body + '</g></svg>';
    }
    return open + '<g fill="' + color + '" stroke="' + stroke + '" stroke-width="' +
      (width * 2) + '" paint-order="stroke">' + ic.body + '</g></svg>';
  };

  /** Height of the glyph at a given width, so marker anchors stay centred. */
  EA.vendorIconSize = function (name, size) {
    var dims = EA.VENDOR_ICONS[name].box.split(' ');
    return [size, Math.round(size * (+dims[3] / +dims[2]))];
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
