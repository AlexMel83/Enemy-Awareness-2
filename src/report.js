/* =============================================================================
 * EA.report – builds the report model and serialises it to MD / CSV / HTML / JSON.
 *
 * Rule: never invent data. A field absent from the source is rendered as
 * «не вказано», never guessed or left blank.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var geo = EA.geo;
  /* Константи читаються ліниво, а не при завантаженні модуля: порядок
     файлів у тестах інший, ніж у зібраному файлі, і захоплене `undefined`
     видавалося б лише там, де саме й мало ловитись. */
  function CONST() { return EA.CONST; }

  var NA = 'не вказано';

  function val(v) {
    if (v == null) return NA;
    var s = String(v).trim();
    return s === '' ? NA : s;
  }
  function fmtTs(ms) {
    if (!ms && ms !== 0) return NA;
    var d = new Date(ms);
    if (isNaN(d.getTime())) return NA;
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
           ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function coordSet(lat, lon, s) {
    return {
      dd: geo.formatDD(lat, lon),
      dms: geo.formatDMS(lat, lon),
      mgrs: geo.formatMgrs(lat, lon, s.mgrsPrecision),
      usk: geo.formatUsk(lat, lon, s.uskZoneWidth)
    };
  }
  /** Order the three systems so the user's primary one comes first. */
  function systemOrder(primary) {
    var all = ['dd', 'mgrs', 'usk'];
    var p = all.indexOf(primary) >= 0 ? primary : 'dd';
    return [p].concat(all.filter(function (x) { return x !== p; }));
  }
  var SYS_LABEL = { dd: 'WGS84 DD', dms: 'WGS84 DMS', mgrs: 'MGRS', usk: 'УСК-2000' };

  /**
   * Assemble the report model.
   *
   * opts: {
   *   scope: 'matches' | 'full',
   *   settings, matchResult,
   *   activeRecords: {<category>: rec|null, ...},
   *   poiMeta, diff: {result, meta} | null
   * }
   */
  function build(opts) {
    var s = opts.settings;
    var order = systemOrder(s.primarySystem);
    var m = opts.matchResult;
    var model = {
      meta: {
        app: CONST().APP_NAME + ' ' + CONST().APP_VERSION,
        generatedAt: fmtTs(Date.now()),
        generatedAtIso: new Date().toISOString(),
        scope: opts.scope,
        scopeLabel: { matches: 'тільки під загрозою', full: 'повний звіт' }[opts.scope] || opts.scope,
        radius: s.radius,
        diffTolerance: s.diffTolerance,
        primarySystem: s.primarySystem,
        systemOrder: order,
        mgrsPrecision: s.mgrsPrecision,
        uskZoneWidth: s.uskZoneWidth,
        uskParams: geo.USK2000_TO_WGS84,
        localOnly: true,
        author: CONST().AUTHOR,
        copyright: CONST().COPYRIGHT,
        license: CONST().LICENSE,
        repository: CONST().REPO_URL
      },
      sources: [],
      poi: null,
      summary: null,
      targets: [],
      diff: null
    };

    Object.keys(CONST().CATEGORIES).forEach(function (cat) {
      var rec = opts.activeRecords[cat];
      model.sources.push({
        category: cat,
        categoryLabel: CONST().CATEGORIES[cat].label,
        fileName: rec ? val(rec.fileName) : NA,
        importedAt: rec ? fmtTs(rec.importedAt) : NA,
        sourceTime: rec ? val(rec.sourceTime) : NA,
        pointCount: rec ? rec.pointCount : 0,
        fileSize: rec ? rec.fileSize : null,
        hash: rec ? val(rec.hash) : NA,
        used: !!rec
      });
    });
    if (opts.poiMeta) {
      model.poi = {
        fileName: val(opts.poiMeta.fileName),
        importedAt: fmtTs(opts.poiMeta.importedAt),
        pointCount: opts.poiMeta.pointCount,
        hash: val(opts.poiMeta.hash)
      };
    }

    if (m) {
      model.summary = {
        poiCount: m.poiCount,
        matchTotal: m.markers == null ? m.total : m.markers,
        threatened: m.threatened,
        radius: m.radius,
        buckets: {
          '0–50 м': m.buckets.d50,
          '50–100 м': m.buckets.d100,
          '100–200 м': m.buckets.d200,
          '>200 м': m.buckets.dFar
        }
      };

      for (var i = 0; i < m.byPoi.length; i++) {
        var entry = m.byPoi[i];
        var matches = entry.matches;
        if (!matches.length && opts.scope !== 'full') continue;

        var poi = entry.poi;

        model.targets.push({
          name: val(poi.name),
          id: val(poi.id),
          settlement: val(poi.settlement),
          coords: coordSet(poi.lat, poi.lon, s),
          lat: poi.lat, lon: poi.lon,
          matchCount: matches.length,
          matches: matches.map(function (mm) {
            return {
              type: mm.type,
              typeLabel: CONST().CATEGORIES[mm.type].label,
              name: val(mm.point.name),
              id: val(mm.point.id),
              dist: Math.round(mm.dist),
              bearing: Math.round(mm.bearing),
              time: val(mm.point.time),
              sourceFile: val(mm.point.__sourceFile),
              coords: coordSet(mm.point.lat, mm.point.lon, s),
              lat: mm.point.lat, lon: mm.point.lon
            };
          })
        });
      }
    }

    if (opts.diff && opts.diff.result) {
      var d = opts.diff.result, meta = opts.diff.meta || {};
      var lite = function (p) {
        return {
          name: val(p.name), id: val(p.id), time: val(p.time),
          coords: coordSet(p.lat, p.lon, s), lat: p.lat, lon: p.lon
        };
      };
      model.diff = {
        category: meta.category || NA,
        categoryLabel: meta.category ? CONST().CATEGORIES[meta.category].label : NA,
        fileA: val(meta.fileA), fileB: val(meta.fileB),
        dateA: meta.dateA ? fmtTs(meta.dateA) : NA,
        dateB: meta.dateB ? fmtTs(meta.dateB) : NA,
        tolerance: d.tolerance,
        counts: d.counts,
        added: d.added.map(lite),
        removed: d.removed.map(lite),
        changed: d.changed.map(function (ch) {
          return {
            name: val(ch.to.name), nameBefore: val(ch.from.name),
            by: ch.by, dist: Math.round(ch.dist),
            moved: ch.moved, renamed: ch.renamed, timeChanged: ch.timeChanged,
            from: lite(ch.from), to: lite(ch.to),
            attrs: ch.attrs.map(function (a) {
              return { key: a.key, from: a.from == null ? NA : a.from, to: a.to == null ? NA : a.to };
            })
          };
        })
      };
    }

    return model;
  }

  /* ================================================================== *
   * Serialisers
   * ================================================================== */

  function coordLine(coords, order) {
    return order.map(function (k) { return SYS_LABEL[k] + ': ' + coords[k]; }).join('  |  ');
  }

  function toMarkdown(model) {
    var order = model.meta.systemOrder;
    var L = [];
    L.push('# Доповідь – зіставлення обізнаності ворога з точками інтересу');
    L.push('');
    L.push('- **Сформовано:** ' + model.meta.generatedAt);
    L.push('- **Обсяг:** ' + model.meta.scopeLabel);
    L.push('- **Радіус зіставлення:** ' + model.meta.radius + ' м');
    L.push('- **Допуск порівняння:** ' + model.meta.diffTolerance + ' м');
    L.push('- **Основна система координат:** ' + SYS_LABEL[model.meta.primarySystem]);
    L.push('');
    L.push('## 1. Джерела');
    L.push('');
    L.push('| Категорія | Файл | Імпортовано | Точок | SHA-256 |');
    L.push('|---|---|---:|---:|---|');
    model.sources.forEach(function (s) {
      L.push('| ' + s.categoryLabel + ' | ' + s.fileName + ' | ' + s.importedAt + ' | ' +
             s.pointCount + ' | `' + String(s.hash).slice(0, 16) + '…` |');
    });
    if (model.poi) {
      L.push('| Точки інтересу | ' + model.poi.fileName + ' | ' + model.poi.importedAt + ' | ' +
             model.poi.pointCount + ' | `' + String(model.poi.hash).slice(0, 16) + '…` |');
    }
    L.push('');

    if (model.summary) {
      var s = model.summary;
      L.push('## 2. Зведення');
      L.push('');
      L.push('- Точок інтересу: **' + s.poiCount + '**');
      L.push('- Ворожих маркерів поруч: **' + s.matchTotal + '**');
      L.push('- Точок інтересу під загрозою (має поруч щонайменше один маркер): **' + s.threatened + '**');
      L.push('- Пари «точка інтересу – маркер» за відстанню:');
      Object.keys(s.buckets).forEach(function (k) {
        L.push('  - ' + k + ': ' + s.buckets[k]);
      });
      L.push('');
    }

    L.push('## 3. По кожній точці інтересу');
    L.push('');
    if (!model.targets.length) {
      L.push('_Маркерів поруч не виявлено._');
      L.push('');
    }
    model.targets.forEach(function (t, i) {
      L.push('### ' + (i + 1) + '. ' + t.name);
      L.push('');
      L.push('- **Координати:** ' + coordLine(t.coords, order));
      L.push('- **ID:** ' + t.id);
      L.push('- **Маркерів поруч:** ' + t.matchCount);
      L.push('');
      if (t.matches.length) {
        L.push('| Тип | Назва | Відстань | Азимут | Час джерела | ' +
               order.map(function (k) { return SYS_LABEL[k]; }).join(' | ') + ' |');
        L.push('|---|---|---:|---:|---|' + order.map(function () { return '---|'; }).join(''));
        t.matches.forEach(function (mm) {
          L.push('| ' + mm.typeLabel + ' | ' + mm.name + ' | ' + mm.dist + ' м | ' +
                 mm.bearing + '° | ' + mm.time + ' | ' +
                 order.map(function (k) { return mm.coords[k]; }).join(' | ') + ' |');
        });
        L.push('');
      }
    });

    if (model.diff) {
      var d = model.diff;
      L.push('## 4. Результати порівняння файлів');
      L.push('');
      L.push('- **Категорія:** ' + d.categoryLabel);
      L.push('- **A (старіший):** ' + d.fileA + ' (' + d.dateA + ')');
      L.push('- **B (новіший):** ' + d.fileB + ' (' + d.dateB + ')');
      L.push('- **Допуск:** ' + d.tolerance + ' м');
      L.push('- **Підсумок:** +' + d.counts.added + ' / −' + d.counts.removed +
             ' / ~' + d.counts.changed + ' (без змін: ' + d.counts.unchanged + ')');
      L.push('');
      if (d.added.length) {
        L.push('### Додано (' + d.added.length + ')');
        L.push('');
        d.added.forEach(function (p) { L.push('- ' + p.name + ' – ' + coordLine(p.coords, order)); });
        L.push('');
      }
      if (d.removed.length) {
        L.push('### Прибрано (' + d.removed.length + ')');
        L.push('');
        d.removed.forEach(function (p) { L.push('- ' + p.name + ' – ' + coordLine(p.coords, order)); });
        L.push('');
      }
      if (d.changed.length) {
        L.push('### Змінено (' + d.changed.length + ')');
        L.push('');
        d.changed.forEach(function (ch) {
          L.push('- **' + ch.name + '**' + (ch.renamed ? ' (було: ' + ch.nameBefore + ')' : ''));
          if (ch.moved) {
            L.push('  - зсув ' + ch.dist + ' м: ' + ch.from.coords[order[0]] +
                   ' → ' + ch.to.coords[order[0]]);
          }
          if (ch.timeChanged) L.push('  - час: ' + ch.from.time + ' → ' + ch.to.time);
          ch.attrs.forEach(function (a) { L.push('  - ' + a.key + ': ' + a.from + ' → ' + a.to); });
        });
        L.push('');
      }
    }

    L.push('---');
    L.push('');
    L.push('_Документ згенеровано локально в браузері застосунком ' + model.meta.app +
           '. Дані не передавалися в мережу._');
    L.push('');
    L.push('_Параметри перетворення УСК-2000 → WGS84: ' + model.meta.uskParams.source + '._');
    L.push('');
    L.push('_' + model.meta.copyright + ' · ' + model.meta.repository + '_');
    return L.join('\n');
  }

  function csvEscape(v) {
    var s = v == null ? '' : String(v);
    /* A cell that begins with =, +, - or @ is a formula for Excel and Calc:
       a point named "=HYPERLINK(...)" in someone else's file would run in the
       analyst's spreadsheet. A leading apostrophe keeps it a text value. */
    if (/^[=+@\t\r-]/.test(s)) s = "'" + s;
    return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(model) {
    var rows = [];
    var head = ['Розділ', 'Точка інтересу', 'Точка інтересу WGS84 DD',
                'Точка інтересу MGRS', 'Точка інтересу УСК-2000',
                'Тип', 'Об\'єкт', 'Відстань, м', 'Азимут, °', 'Час джерела',
                'Об\'єкт WGS84 DD', 'Об\'єкт WGS84 DMS', 'Об\'єкт MGRS', 'Об\'єкт УСК-2000',
                'Файл-джерело'];
    rows.push(head);

    model.targets.forEach(function (t) {
      if (!t.matches.length) {
        rows.push(['Маркери', t.name, t.coords.dd, t.coords.mgrs, t.coords.usk,
                   '', '', '', '', '', '', '', '', '', 'маркерів поруч немає']);
        return;
      }
      t.matches.forEach(function (mm) {
        rows.push(['Маркери', t.name, t.coords.dd, t.coords.mgrs, t.coords.usk,
                   mm.typeLabel, mm.name, mm.dist, mm.bearing, mm.time,
                   mm.coords.dd, mm.coords.dms, mm.coords.mgrs, mm.coords.usk,
                   mm.sourceFile]);
      });
    });

    if (model.diff) {
      var pushDiff = function (kind, p, extra) {
        rows.push(['Diff: ' + kind, p.name, p.coords.dd, p.coords.mgrs, p.coords.usk,
                   model.diff.categoryLabel, extra || '', '', '', '', p.time,
                   p.coords.dd, p.coords.dms, p.coords.mgrs, p.coords.usk,
                   '', '', '', '']);
      };
      model.diff.added.forEach(function (p) { pushDiff('додано', p); });
      model.diff.removed.forEach(function (p) { pushDiff('прибрано', p); });
      model.diff.changed.forEach(function (ch) {
        var what = [];
        if (ch.moved) what.push('зсув ' + ch.dist + ' м');
        if (ch.renamed) what.push('назва: ' + ch.nameBefore + ' → ' + ch.name);
        if (ch.timeChanged) what.push('час: ' + ch.from.time + ' → ' + ch.to.time);
        ch.attrs.forEach(function (a) { what.push(a.key + ': ' + a.from + ' → ' + a.to); });
        pushDiff('змінено', ch.to, what.join('; '));
      });
    }

    return '﻿' + rows.map(function (r) {
      return r.map(csvEscape).join(',');
    }).join('\r\n');
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toHTML(model) {
    var order = model.meta.systemOrder;
    var H = [];
    H.push('<!DOCTYPE html><html lang="uk"><head><meta charset="utf-8">');
    H.push('<meta name="viewport" content="width=device-width,initial-scale=1">');
    H.push('<title>Доповідь – ' + esc(model.meta.generatedAt) + '</title>');
    H.push('<style>' +
      'body{font-family:"Mulish",system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:32px;' +
      'background:#fff;color:#111;line-height:1.5;max-width:1100px}' +
      'h1,h2,h3{font-family:"Oswald","Arial Narrow",system-ui,sans-serif;text-transform:uppercase;' +
      'letter-spacing:-0.01em;line-height:1.1}' +
      'h1{font-size:28px;border-bottom:3px solid #f17a26;padding-bottom:8px}' +
      'h2{font-size:20px;margin-top:32px;color:#8a3f0c}' +
      'h3{font-size:16px;margin-top:20px}' +
      'table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}' +
      'th,td{border:1px solid #d8d8d8;padding:6px 8px;text-align:left;vertical-align:top}' +
      'th{background:#f4f4f4;font-weight:700}' +
      'tr:nth-child(even) td{background:#fafafa}' +
      '.num{text-align:right;font-variant-numeric:tabular-nums}' +
      '.meta{background:#faf5f0;border-left:4px solid #f17a26;padding:12px 16px;margin:16px 0}' +
      '.meta dl{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;margin:0}' +
      '.meta dt{font-weight:700}.meta dd{margin:0}' +
      '.add{color:#0a7d30}.rem{color:#b3261e}.chg{color:#8a6100}' +
      '.foot{margin-top:40px;padding-top:12px;border-top:1px solid #ccc;font-size:12px;color:#555}' +
      'code{font-family:ui-monospace,Menlo,monospace;font-size:12px}' +
      '@media print{body{padding:0}h2{page-break-after:avoid}table{page-break-inside:avoid}}' +
      '</style></head><body>');

    H.push('<h1>Доповідь – зіставлення обізнаності ворога з точками інтересу</h1>');
    H.push('<div class="meta"><dl>');
    H.push('<dt>Сформовано</dt><dd>' + esc(model.meta.generatedAt) + '</dd>');
    H.push('<dt>Обсяг</dt><dd>' + esc(model.meta.scopeLabel) + '</dd>');
    H.push('<dt>Радіус зіставлення</dt><dd>' + model.meta.radius + ' м</dd>');
    H.push('<dt>Допуск порівняння</dt><dd>' + model.meta.diffTolerance + ' м</dd>');
    H.push('<dt>Основна система</dt><dd>' + esc(SYS_LABEL[model.meta.primarySystem]) + '</dd>');
    H.push('</dl></div>');

    H.push('<h2>1. Джерела</h2><table><thead><tr><th>Категорія</th><th>Файл</th>' +
           '<th>Імпортовано</th><th class="num">Точок</th><th>SHA-256</th></tr></thead><tbody>');
    model.sources.forEach(function (s) {
      H.push('<tr><td>' + esc(s.categoryLabel) + '</td><td>' + esc(s.fileName) + '</td><td>' +
             esc(s.importedAt) + '</td><td class="num">' + s.pointCount + '</td><td><code>' +
             esc(String(s.hash).slice(0, 24)) + '</code></td></tr>');
    });
    if (model.poi) {
      H.push('<tr><td>Точки інтересу</td><td>' + esc(model.poi.fileName) + '</td><td>' +
             esc(model.poi.importedAt) + '</td><td class="num">' + model.poi.pointCount +
             '</td><td><code>' + esc(String(model.poi.hash).slice(0, 24)) + '</code></td></tr>');
    }
    H.push('</tbody></table>');

    if (model.summary) {
      var s2 = model.summary;
      H.push('<h2>2. Зведення</h2><table><tbody>');
      H.push('<tr><th>Точок інтересу</th><td class="num">' + s2.poiCount + '</td></tr>');
      H.push('<tr><th>Ворожих маркерів поруч</th><td class="num">' + s2.matchTotal + '</td></tr>');
      H.push('<tr><th>Точок інтересу під загрозою</th><td class="num">' + s2.threatened + '</td></tr>');
      Object.keys(s2.buckets).forEach(function (k) {
        H.push('<tr><th>Пар «точка – маркер» на відстані ' + esc(k) + '</th><td class="num">' + s2.buckets[k] + '</td></tr>');
      });
      H.push('</tbody></table>');
    }

    H.push('<h2>3. По кожній точці інтересу</h2>');
    if (!model.targets.length) H.push('<p><em>Маркерів поруч не виявлено.</em></p>');
    model.targets.forEach(function (t, i) {
      H.push('<h3>' + (i + 1) + '. ' + esc(t.name) + '</h3>');
      H.push('<p>' + order.map(function (k) {
        return '<strong>' + esc(SYS_LABEL[k]) + ':</strong> <code>' + esc(t.coords[k]) + '</code>';
      }).join(' &nbsp;|&nbsp; ') + '</p>');
      if (t.matches.length) {
        H.push('<table><thead><tr><th>Тип</th><th>Об\'єкт</th><th class="num">Відстань</th>' +
               '<th class="num">Азимут</th><th>Час джерела</th>' +
               order.map(function (k) { return '<th>' + esc(SYS_LABEL[k]) + '</th>'; }).join('') +
               '</tr></thead><tbody>');
        t.matches.forEach(function (mm) {
          H.push('<tr><td>' + esc(mm.typeLabel) + '</td><td>' + esc(mm.name) + '</td>' +
                 '<td class="num">' + mm.dist + ' м</td><td class="num">' + mm.bearing + '° ' +
                 '</td><td>' + esc(mm.time) + '</td>' +
                 order.map(function (k) { return '<td><code>' + esc(mm.coords[k]) + '</code></td>'; }).join('') +
                 '</tr>');
        });
        H.push('</tbody></table>');
      } else {
        H.push('<p><em>Маркерів поруч немає.</em></p>');
      }
    });

    if (model.diff) {
      var d = model.diff;
      H.push('<h2>4. Результати порівняння файлів</h2>');
      H.push('<div class="meta"><dl>');
      H.push('<dt>Категорія</dt><dd>' + esc(d.categoryLabel) + '</dd>');
      H.push('<dt>A (старіший)</dt><dd>' + esc(d.fileA) + ' – ' + esc(d.dateA) + '</dd>');
      H.push('<dt>B (новіший)</dt><dd>' + esc(d.fileB) + ' – ' + esc(d.dateB) + '</dd>');
      H.push('<dt>Допуск</dt><dd>' + d.tolerance + ' м</dd>');
      H.push('<dt>Підсумок</dt><dd><span class="add">+' + d.counts.added + '</span> / ' +
             '<span class="rem">−' + d.counts.removed + '</span> / ' +
             '<span class="chg">~' + d.counts.changed + '</span></dd>');
      H.push('</dl></div>');
      var tbl = function (title, cls, arr, extra) {
        if (!arr.length) return;
        H.push('<h3 class="' + cls + '">' + esc(title) + ' (' + arr.length + ')</h3>');
        H.push('<table><thead><tr><th>Назва</th>' +
               order.map(function (k) { return '<th>' + esc(SYS_LABEL[k]) + '</th>'; }).join('') +
               (extra ? '<th>Що змінилось</th>' : '') + '</tr></thead><tbody>');
        arr.forEach(function (row) {
          var p = extra ? row.to : row;
          H.push('<tr><td>' + esc(p.name) + '</td>' +
                 order.map(function (k) { return '<td><code>' + esc(p.coords[k]) + '</code></td>'; }).join('') +
                 (extra ? '<td>' + esc(extra(row)) + '</td>' : '') + '</tr>');
        });
        H.push('</tbody></table>');
      };
      tbl('Додано', 'add', d.added, null);
      tbl('Прибрано', 'rem', d.removed, null);
      tbl('Змінено', 'chg', d.changed, function (ch) {
        var what = [];
        if (ch.moved) what.push('зсув ' + ch.dist + ' м');
        if (ch.renamed) what.push('назва: ' + ch.nameBefore + ' → ' + ch.name);
        if (ch.timeChanged) what.push('час: ' + ch.from.time + ' → ' + ch.to.time);
        ch.attrs.forEach(function (a) { what.push(a.key + ': ' + a.from + ' → ' + a.to); });
        return what.join('; ');
      });
    }

    H.push('<div class="foot">Документ згенеровано локально в браузері застосунком ' +
           esc(model.meta.app) + '. Дані не передавалися в мережу.<br>' +
           'Параметри перетворення УСК-2000 → WGS84: ' + esc(model.meta.uskParams.source) + '.<br>' +
           esc(model.meta.copyright) + '. <a href="' + esc(model.meta.repository) + '">' +
           esc(model.meta.repository) + '</a></div>');
    H.push('</body></html>');
    return H.join('\n');
  }

  function toJSON(model) { return JSON.stringify(model, null, 2); }

  /* ---------------------------------------------------------------- *
   * Short spoken-style brief – the line an analyst passes on directly.
   * Exact shape agreed with the operator; do not reword casually.
   * ---------------------------------------------------------------- */
  var BRIEF_TAIL = 'Особовий склад попереджено. Переміщення не планується.';

  /**
   * Ukrainian plural agreement. "1 збіг" is how a program writes, not how
   * a report is read aloud, and this text is read aloud.
   */
  function plural(n, one, few, many) {
    var a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b > 1 && b < 5) return few;
    return many;
  }
  function nMatches(n) { return n + ' ' + plural(n, 'маркер', 'маркери', 'маркерів'); }
  function nPoints(n) { return n + ' ' + plural(n, 'точка', 'точки', 'точок'); }
  /* У рядку даних рахуємо об'єкти, а не точки: серед них бувають лінії
     й ділянки, і «51 точка» про набір із маршрутом обіцяє перелік позначок. */
  function nObjects(n) { return n + ' ' + plural(n, 'обʼєкт', 'обʼєкти', 'обʼєктів'); }

  /**
   * brief(matchResult, opts) -> plain-text report line.
   *
   * opts: { tail, type }
   *
   * `type` limits the brief to one source ('awareness' | 'planned'). Matching
   * is done per source, and a brief that merges two of them reports a picture
   * that was never assembled: what the enemy sees and what it plans to hit are
   * different news.
   *
   * "В радіусі 200м 6 точок інтересу із 26 під загрозою. Є маркери поблизу
   *  Вузол-3.0 - 1 збіг на відстані 135 м в н.п. Вербове, ... .
   *  Особовий склад попереджено. Переміщення не планується"
   *
   * "Найближчий" only makes sense among several: with a single match the
   * distance is simply the distance, so the wording changes with the count.
   *
   * The settlement suffix is omitted for a point that has no settlement, which
   * is why it is built per item rather than with a fixed template.
   *
   * With nothing under threat the brief stops after the count. The tail speaks
   * of a decision taken in response to a threat, so appending it to a clean
   * picture would report an action that was never called for.
   */
  /**
   * The brief, broken into its parts: one entry per threatened point of
   * interest, each with the sentence that describes it and the coordinates it
   * describes. The interface needs the parts - a row per point, clickable -
   * and brief() needs the sentences; building both from one function keeps
   * the wording in a single place.
   */
  /**
   * A call sign in quotes. Names carry quotes of their own - «Вузол «Ясень»»
   * closes twice and it is no longer clear where the name ends - so the inner
   * pair becomes the lower-and-upper form Ukrainian typography uses for nested
   * quotes: «Вузол „Ясень“».
   */
  /**
   * What kind of thing an object is, when it is not a point.
   *
   * A route and a mined strip are read differently from a marker: the
   * distance is to the nearest metre of them, and "35 м" without the word
   * would be taken for the distance to a dot that is not there.
   */
  function geomLabel(point) {
    var g = point && point.geom;
    if (!g || !g.path || g.path.length < 2) return null;
    return g.kind === 'area' ? 'ділянка' : 'лінія';
  }

  /*
   * Our own object, as a brief has to name it.
   *
   * In the table a line is a «лінія» - a shape. In a brief it is a route:
   * the thing our people walk along, and the reason the match matters. A
   * route under threat read as «точка інтересу» told the listener the wrong
   * news - that something stands at one spot - and the word «маршрут» is the
   * whole difference between "a marker is near a dot" and "a marker is near
   * the road the unit moves on".
   */
  var KIND_WORDS = {
    point: { one: 'точка інтересу', few: 'точки інтересу', many: 'точок інтересу',
             subj: 'точка', acc: 'точку', ins: 'з ', nom: '', gen: '' },
    route: { one: 'маршрут', few: 'маршрути', many: 'маршрутів',
             subj: 'маршрут', acc: 'маршрут', ins: 'з маршрутом ',
             nom: 'маршрут ', gen: 'маршруту ' },
    area:  { one: 'ділянка', few: 'ділянки', many: 'ділянок',
             subj: 'ділянка', acc: 'ділянку', ins: 'з ділянкою ',
             nom: 'ділянка ', gen: 'ділянки ' }
  };

  function kindOf(point) {
    var label = geomLabel(point);
    return label === 'ділянка' ? 'area' : label === 'лінія' ? 'route' : 'point';
  }

  function kindWords(kind) { return KIND_WORDS[kind] || KIND_WORDS.point; }

  /**
   * How near the nearest match is, said in words.
   *
   * A point inside a closed area is at zero metres, and "на відстані 0 м"
   * reads like a rounding error rather than like the news it is: the point
   * stands inside the area.
   */
  function nearPhrase(m, count, kind) {
    var w = kindWords(kind);
    /* Рід обʼєкта вже сказано перед назвою («маршруту «X»»), тож
       другий раз він лише довший. І другого тире в одному рядку теж
       не треба: ««X» – 1 збіг – перетин» читається як два обірвані речення. */
    if (m && m.inside) {
      return count === 1
        ? ', у межах ділянки'
        : ', найближча ділянка охоплює ' + w.acc;
    }
    /* Нуль метрів буває не лише в ділянці: наш маршрут і їхній рубіж можуть
       просто перетинатися. «На відстані 0 м» читається як похибка, а це не
       похибка - це перетин. */
    if (m && m.dist < 1) {
      return count === 1 ? ', перетин' : ', найближче – перетин';
    }
    return (count === 1 ? ' на відстані ' : ', найближчий ') +
           Math.round(m.dist) + ' м';
  }

  function quoted(name) {
    var inner = String(name == null ? '' : name)
      .replace(/«/g, '„')
      .replace(/»/g, '“');
    return '«' + inner + '»';
  }

  /**
   * A message for the unit standing at one point of interest.
   *
   * Назви файла-вивантаження в ньому немає: підрозділу, що стоїть на цій
   * точці, важливо, що до нього є збіг і на якій відстані, а не як
   * називається експорт у чиємусь файловому менеджері. Хто спитає - тому
   * скажуть; хто не спитає, тому не доведеться це читати.
   */
  /**
   * Повідомлення підрозділу про одну точку.
   *
   * `cat` - коротка назва категорії попереду. Той, хто отримає рядок у чаті,
   * не бачить екрана, з якого його скопіювали: «1 збіг на відстані 40 м»
   * без категорії не каже, чи це міна, чи спостерігач, а це різні рішення.
   */
  function unitMessage(name, count, dist, label, inside, kind, cat) {
    var w = kindWords(kind);
    var head = cat ? cat + ': ' : '';
    return function (opts) {
      var o = opts || {};
      var where = label ? ' в ' + label : '';
      if (o.anon) {
        return head + (head ? 'є' : 'Є') + ' маркер до ' + o.radius + ' м від ' + w.gen +
               quoted(name) + where + '.';
      }
      return head + w.nom + quoted(name) + ', ' + nMatches(count) +
             (inside
               ? (count === 1 ? ', у межах ділянки'
                              : ', найближча ділянка охоплює ' + w.acc)
               : dist < 1
                 ? (count === 1 ? ', перетин' : ', найближче – перетин')
                 : (count === 1 ? ' на відстані ' : ', найближчий ') + dist + ' м') +
             where + '.';
    };
  }

  /* ================================================================== *
   * Вік даних
   *
   * Застосунок подає факт і не оцінює його. Мітки «застаріле» немає
   * і бути не має: вивантаження тижневої давності може бути тим єдиним,
   * що в нас є, і слово «застаріле» порадило б не дивитись на нього.
   *
   * Дату не опускати, коли дані не сьогоднішні: «дані на 09:00» про
   * вчорашній файл прочитають як сьогоднішні.
   * ================================================================== */

  /** `'2026-01-01 09:00'` або `'2026-01-01'` → частини, або null. */
  function parseStamp(stamp) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(stamp || ''));
    if (!m) return null;
    return {
      y: +m[1], mo: +m[2], d: +m[3],
      hh: m[4] == null ? null : +m[4],
      mm: m[5] == null ? null : +m[5],
      date: new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0))
    };
  }

  function dd(n) { return (n < 10 ? '0' : '') + n; }

  function shortDate(t) { return dd(t.d) + '.' + dd(t.mo) + '.' + String(t.y).slice(2); }
  function hhmm(t) { return dd(t.hh) + ':' + dd(t.mm); }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() &&
           a.getDate() === b.getDate();
  }

  /**
   * Вік для рядка даних: «24 хв тому», «13 год тому», «від 01.01.26, 09:00».
   * Часу в джерелі немає - порожньо: фраза «час даних не вказано» стояла в
   * кожному рядку й у доповіді та нікому нічого не казала.
   * `now` передається ззовні, щоб функція лишалася чистою й під тестами.
   */
  function ageWords(stamp, now) {
    var t = parseStamp(stamp);
    if (!t) return '';
    var n = now ? new Date(now) : new Date();
    if (t.hh != null && sameDay(t.date, n)) {
      var min = Math.max(0, Math.round((n - t.date) / 60000));
      if (min < 60) return min + ' хв тому';
      return Math.round(min / 60) + ' год тому';
    }
    return 'від ' + shortDate(t) + (t.hh == null ? '' : ', ' + hhmm(t));
  }

  /** Вік для рядка загрози й доповіді: «дані на 21:46», «дані на 01.01.26». */
  function dataAt(stamp, now) {
    var t = parseStamp(stamp);
    if (!t) return '';
    var n = now ? new Date(now) : new Date();
    if (t.hh != null && sameDay(t.date, n)) return 'дані на ' + hhmm(t);
    return 'дані на ' + shortDate(t) + (t.hh == null ? '' : ', ' + hhmm(t));
  }

  /* ================================================================== *
   * Модель переліку загроз
   *
   * Одне джерело на чотири місця: вердикт у шапці, перелік у правій
   * панелі, вікно доповіді й таблиця. Доти кожне рахувало саме, і два
   * рахунки - це рівно той спосіб, яким картка розходиться з доповіддю.
   *
   * Один обʼєкт - один рядок, скільки б категорій його не стосувалося:
   * три рядки про один і той самий «Маршрут-1» читаються як три маршрути.
   * ================================================================== */

  /** Повідомлення рядка: по рядку на категорію, у сталому порядку. */
  function rowMessage(poi, cats, kind, label) {
    var lines = cats.map(function (c) {
        return unitMessage(poi.name, c.count, c.dist, label, c.inside, kind,
                           catShort(c.type));
      });
    return function (opts) {
      return lines.map(function (f) { return f(opts); }).join('\n');
    };
  }

  /** Числове порівняння назв: інакше «Липа-10» стає перед «Липа-7». */
  function cmpName(a, b) {
    return String(a || '').localeCompare(String(b || ''), 'uk', { numeric: true });
  }

  /**
   * Рядки переліку загроз.
   *
   * `opts.sources` - час даних по категоріях: `{ mining: { name, time } }`.
   * `opts.type` звужує до однієї категорії (фільтр у панелі).
   * `opts.anon` - форма без відстаней, упорядкована за назвою.
   */
  function threatRows(result, opts) {
    var o = opts || {};
    var src = o.sources || {};
    var now = o.now;
    if (!result) return [];
    var rows = [];
    (result.byPoi || []).forEach(function (e) {
      var matches = o.type
        ? e.matches.filter(function (m) { return m.type === o.type; })
        : e.matches;
      if (!matches.length) return;
      var place = EA.gazetteer.placeOnly(e.poi.settlement);
      var label = place ? EA.gazetteer.labelOf(place) : null;
      var kind = kindOf(e.poi);
      var nearest = matches[0];

      /* Категорії в сталому порядку констант, а не в порядку збігів:
         рядок, у якому підрядки міняються місцями від радіуса, читають
         щоразу наново. */
      var byCat = {};
      matches.forEach(function (m) {
        var c = byCat[m.type] || (byCat[m.type] = { type: m.type, count: 0, nearest: m });
        c.count++;
        if (m.dist < c.nearest.dist) c.nearest = m;
      });
      var cats = Object.keys(CONST().CATEGORIES)
        .filter(function (k) { return byCat[k]; })
        .map(function (k) {
          var c = byCat[k], info = src[k] || {};
          return {
            type: k,
            label: CONST().CATEGORIES[k].short,
            count: c.count,
            dist: Math.round(c.nearest.dist),
            inside: !!c.nearest.inside,
            crossing: !c.nearest.inside && c.nearest.dist < 1,
            at: c.nearest.at ? { lat: c.nearest.at.lat, lon: c.nearest.at.lon } : null,
            from: c.nearest.from ? { lat: c.nearest.from.lat, lon: c.nearest.from.lon } : null,
            dataAt: dataAt(info.time, now),
            source: info.name || null
          };
        });

      rows.push({
        key: objKey(e.poi),
        name: e.poi.name,
        kind: kind,
        count: matches.length,
        dist: Math.round(nearest.dist),
        inside: !!nearest.inside,
        crossing: !nearest.inside && nearest.dist < 1,
        lat: e.poi.lat,
        lon: e.poi.lon,
        at: nearest.from ? { lat: nearest.from.lat, lon: nearest.from.lon } : null,
        to: nearest.at ? { lat: nearest.at.lat, lon: nearest.at.lon } : null,
        settlement: label,
        cats: cats,
        /* Кілька категорій - окремий рядок на кожну, у сталому порядку. Одне
           речення про дві різні речі читається як одна річ. */
        message: rowMessage(e.poi, cats, kind, label)
      });
    });

    /* Порядок: «у межах» і «перетин», далі за відстанню, за рівної -
       за назвою. Анонімна форма відстаней не називає, тож і сортувати за
       ними не може: порядок сам по собі казав би, що ближче. */
    rows.sort(function (a, b) {
      if (o.anon) return cmpName(a.name, b.name);
      var pa = a.inside || a.crossing ? 0 : 1;
      var pb = b.inside || b.crossing ? 0 : 1;
      if (pa !== pb) return pa - pb;
      if (a.dist !== b.dist) return a.dist - b.dist;
      return cmpName(a.name, b.name);
    });
    return rows;
  }

  /** Той самий результат, але лише з вибраними категоріями. */
  function onlyTypes(result, types) {
    if (!result) return result;
    var ok = {};
    types.forEach(function (t) { ok[t] = true; });
    return narrowed(result, function (e, m) { return ok[m.type]; });
  }

  function objKey(poi) { return poi.name + '@' + poi.lat + ',' + poi.lon; }

  /**
   * Той самий результат без обʼєктів, які вимкнено в дереві доповіді.
   * `skip` - `{ mining: { ключ: true } }`, ключ той самий, що й у рядка.
   *
   * Обʼєкт, у якого так зникли всі збіги, йде зовсім: лишити його з нулем
   * означало б написати «загрози немає» про точку, під якою вона є.
   */
  function withoutObjects(result, skip) {
    if (!result) return result;
    var out = narrowed(result, function (e, m) {
      return !(skip[m.type] && skip[m.type][objKey(e.poi)]);
    });
    out.byPoi = out.byPoi.filter(function (e, i) {
      return e.matches.length || !result.byPoi[i].matches.length;
    });
    return out;
  }

  /** Результат, у якому лишилися збіги, що пройшли `keep`; числа - за ними. */
  function narrowed(result, keep) {
    var total = 0, threatened = 0, buckets = { d50: 0, d100: 0, d200: 0, dFar: 0 };
    var byPoi = result.byPoi.map(function (e) {
      var ms = e.matches.filter(function (m) { return keep(e, m); });
      total += ms.length;
      if (ms.length) threatened++;
      ms.forEach(function (m) {
        buckets[m.dist <= 50 ? 'd50' : m.dist <= 100 ? 'd100' : m.dist <= 200 ? 'd200' : 'dFar']++;
      });
      return Object.assign({}, e, { matches: ms, nearest: ms[0] || null });
    });
    return Object.assign({}, result,
      { byPoi: byPoi, total: total, markers: EA.matcher.markersOf(byPoi).total,
        threatened: threatened, buckets: buckets });
  }

  /**
   * Той самий перелік, зібраний за типом загрози: група - категорія, рядок -
   * наш обʼєкт у ній. Обʼєкт із двома категоріями стоїть в обох, і в кожній
   * зі своєю відстанню.
   *
   * Групи йдуть від найближчого збігу; за рівного - у сталому порядку
   * категорій. Анонімна форма бере лише сталий: порядок груп теж підказував
   * би, що ближче.
   */
  function threatGroups(result, opts) {
    var o = opts || {};
    var order = Object.keys(CONST().CATEGORIES);
    var groups = order.filter(function (t) { return !o.type || o.type === t; })
      .map(function (t) {
        var rows = threatRows(result, Object.assign({}, o, { type: t }));
        var near = null;
        rows.forEach(function (r) { if (!near || rankOf(r) < rankOf(near)) near = r; });
        return {
          type: t,
          label: CONST().CATEGORIES[t].label,
          count: EA.matcher.markersOf(result && result.byPoi).byType[t] || 0,
          dataAt: dataAt(((o.sources || {})[t] || {}).time, o.now),
          nearest: near,
          rows: rows
        };
      }).filter(function (g) { return g.rows.length; });
    if (!o.anon) {
      groups.sort(function (a, b) {
        return rankOf(a.nearest) - rankOf(b.nearest) ||
               order.indexOf(a.type) - order.indexOf(b.type);
      });
    }
    return groups;
  }

  /** «У межах» і «перетин» - перед будь-якою відстанню. */
  function rankOf(r) { return r.inside || r.crossing ? -1 : r.dist; }

  function briefItems(result, opts) {
    var o = opts || {};
    if (!result) return [];
    var out = [];
    for (var i = 0; i < result.byPoi.length; i++) {
      var e = result.byPoi[i];
      var matches = o.type
        ? e.matches.filter(function (m) { return m.type === o.type; })
        : e.matches;
      if (!matches.length) continue;
      var nearest = matches[0];
      var place = EA.gazetteer.placeOnly(e.poi.settlement);
      var label = place ? EA.gazetteer.labelOf(place) : null;
      // One match is a phrase - "1 збіг на відстані 135 м"; several make an
      // apposition, and that one takes a comma: "2 збіги, найближчий 135 м".
      /* The name is quoted in both forms: a call sign is several words long
         and sits in a list separated by commas, so without quotes it is not
         clear where one point ends and the next begins. */
      var kind = kindOf(e.poi);
      var words = kindWords(kind);
      var text = words.gen + quoted(e.poi.name) + ' – ' + nMatches(matches.length) +
                 nearPhrase(nearest, matches.length, kind) + (label ? ' в ' + label : '');
      /* The anonymous form drops the distance: a number in metres, with the
         settlement, narrows down where the point itself stands. The count of
         several matches stays - it says how serious it is without saying
         where - and a single match says nothing at all, so it goes too.
         The call sign is quoted here because nothing else separates it from
         what follows once the dash and the distance are gone. */
      var anon = words.gen + quoted(e.poi.name) +
                 (matches.length > 1 ? ' – ' + nMatches(matches.length) : '') +
                 (label ? ' в ' + label : '');
      out.push({
        name: e.poi.name,
        kind: kind,
        /* Our end of the measurement. On a route the anchor is its middle and
           the match may be a kilometre away from it, so a row that takes the
           map to the anchor would take it to the wrong place. */
        at: nearest.from ? { lat: nearest.from.lat, lon: nearest.from.lon } : null,
        settlement: label,
        count: matches.length,
        dist: Math.round(nearest.dist),
        lat: e.poi.lat,
        lon: e.poi.lon,
        text: text,
        anon: anon,
        /* The message sent to the unit standing at that point. Built by a
           factory rather than written inline: `var` in a loop gives every
           closure the values of the last iteration, and every row would then
           carry the last point's message. */
        message: unitMessage(e.poi.name, matches.length, Math.round(nearest.dist), label,
                             !!nearest.inside, kind, catShort(o.type))
      });
    }
    /* У переліку найближчі вгорі. Доти порядок був той, у якому точки
       лежать у файлі оператора, тобто ніякий: слухач чув найближчу
       загрозу третьою. Анонімна форма впорядкована за назвою: порядок
       за відстанню сам по собі казав би, що ближче. */
    out.sort(o.anon
      ? function (a, b) { return cmpName(a.name, b.name); }
      : function (a, b) { return a.dist - b.dist || cmpName(a.name, b.name); });
    return out;
  }

  /** Коротка назва категорії («Обізнаність») - для повідомлень. */
  function catShort(cat) { return cat && CONST().CATEGORIES[cat] ? CONST().CATEGORIES[cat].message : ''; }

  /** Повна назва («Обізнаність ворога») - для шапки абзацу доповіді. */
  function catLabel(cat) { return cat && CONST().CATEGORIES[cat] ? CONST().CATEGORIES[cat].label : ''; }

  /**
   * One paragraph, read aloud over the radio. `opts.anon` gives the form that
   * can be passed outside the unit: it keeps who is threatened and roughly
   * where, and drops the numbers that would let someone place the points -
   * exact distances and how many points there are in total.
   */
  /*
   * What exactly is under threat, counted by kind.
   *
   * "2 точки інтересу під загрозою", коли одна з них - маршрут руху о/с,
   * applies the wrong noun to the news: the listener pictures two dots and
   * misses the road. Коли все - точки, речення лишається дослівно тим самим,
   * тож звична доповідь не змінилася.
   */
  function threatWord(items) {
    var order = ['point', 'route', 'area'], counts = {}, parts = [];
    for (var i = 0; i < items.length; i++) {
      var k = items[i].kind || 'point';
      counts[k] = (counts[k] || 0) + 1;
    }
    for (var o = 0; o < order.length; o++) {
      var n = counts[order[o]];
      if (!n) continue;
      var w = kindWords(order[o]);
      parts.push(n + ' ' + plural(n, w.one, w.few, w.many));
    }
    if (parts.length < 2) return parts[0] || '';
    return parts.slice(0, -1).join(', ') + ' та ' + parts[parts.length - 1];
  }

  /*
   * Чисту картину теж називають родом, і з тієї самої причини.
   *
   * «Немає точок інтересу під загрозою», коли точки інтересу вимкнені й
   * перевіряються самі маршрути, - відповідь не на те питання, яке
   * поставили: оператор питав про дорогу, а почув про позначки, яких у
   * рахунку взагалі не було. Гірше: речення звучить як підтвердження, що
   * точки перевірено.
   *
   * `kinds` - роди нашого боку, як він пішов у зіставлення. Коли там самі
   * точки (звичайний випадок), речення лишається дослівно тим самим.
   */
  function noThreatWord(kinds) {
    var order = ['point', 'route', 'area'], seen = {}, parts = [];
    for (var i = 0; i < (kinds || []).length; i++) seen[kinds[i] || 'point'] = true;
    for (var o = 0; o < order.length; o++) {
      if (seen[order[o]]) parts.push(kindWords(order[o]).many);
    }
    if (!parts.length) return KIND_WORDS.point.many;
    if (parts.length < 2) return parts[0];
    return parts.slice(0, -1).join(', ') + ' та ' + parts[parts.length - 1];
  }

  /** Роди нашого боку з результату зіставлення: `byPoi` тримає всі наші
      точки, і ті, що без збігів, теж - саме вони тут і цікаві. */
  function ourKinds(result) {
    var out = [], b = (result && result.byPoi) || [];
    for (var i = 0; i < b.length; i++) out.push(kindOf(b[i].poi));
    return out;
  }

  /**
   * Збіги одного маршруту - з того самого результату, що й доповідь.
   *
   * Власного рахунку тут немає навмисно: два рахунки одного маршруту рано чи
   * пізно розійшлися б, і картка сказала б не те, що доповідь. `null` -
   * маршруту в зіставленні не було зовсім, а це не те саме, що «збігів немає».
   */
  function routeHits(result, routeId) {
    var b = (result && result.byPoi) || [];
    for (var i = 0; i < b.length; i++) {
      if (b[i].poi.__route !== routeId) continue;
      var m = b[i].matches;
      if (!m.length) return { total: 0, text: '' };
      var near = m[0], cat = CONST().CATEGORIES[near.type];
      return {
        total: m.length,
        text: 'Маркерів поруч: ' + m.length + '. Найближчий – ' +
              (near.inside ? 'у межах ділянки, ' + cat.label.toLowerCase()
               : near.dist < 1 ? 'перетин ' + cat.withLabel
               : Math.round(near.dist) + ' м, ' + cat.label.toLowerCase()) + '.'
      };
    }
    return null;
  }

  /**
   * Один абзац доповіді - про одне джерело, без завершальної фрази.
   *
   * Абзац починається категорією й часом даних: доповідь читають
   * уголос, і слухач має знати, про що саме йдеться, ще до чисел.
   * Назви файла тут немає й не буде: імʼя експорту нічого не каже тому,
   * хто стоїть на точці.
   */
  function briefPara(result, o) {
    var items = briefItems(result, o);
    var head = '';
    if (o.type) {
      head = [catLabel(o.type), dataAt(o.time, o.now)].filter(Boolean).join(', ') + '. ';
    }
    if (!items.length) {
      /* «0 точок інтересу із 26 під загрозою» - це лічильник, прочитаний
         уголос; чиста картина заслуговує речення. Анонімна форма не називає
         й радіуса: це теж число в метрах, і форма, яка його лишає,
         обіцяє більше, ніж робить. */
      return head + (o.anon
        ? 'Немає ' + noThreatWord(ourKinds(result)) + ' під загрозою.'
        : 'В радіусі ' + result.radius + ' м немає ' +
          noThreatWord(ourKinds(result)) + ' під загрозою.');
    }
    if (o.anon) {
      return head + 'Є маркери поблизу ' +
             items.map(function (it) { return it.anon; }).join(', ') + '.';
    }
    return head + 'В радіусі ' + result.radius + ' м ' + threatWord(items) +
           ' під загрозою. Є маркери поблизу ' +
           items.map(function (it) { return it.text; }).join(', ') + '.';
  }

  /** Найближчий збіг категорії, або Infinity, якщо їх немає. */
  function nearestIn(result, type) {
    var best = Infinity;
    (result.byPoi || []).forEach(function (e) {
      e.matches.forEach(function (m) {
        if ((!type || m.type === type) && m.dist < best) best = m.dist;
      });
    });
    return best;
  }

  /**
   * Доповідь: по абзацу на джерело, завершальна фраза одна й наприкінці.
   *
   * Доти доповідь стосувалася одного джерела, і щоб дізнатись, що поруч,
   * оператор мусив прочитати три різні тексти й скласти їх у голові -
   * а віддати нагору міг лише один із них.
   *
   * `opts.sources` - `{ cat: { time } }`; `opts.types` - які джерела взяти.
   * Числа різних джерел не додаються: той самий обʼєкт під загрозою
   * з двох боків - один обʼєкт, а не два.
   */
  function brief(result, opts) {
    var o = opts || {};
    if (!result) return '';
    var src = o.sources || {};
    var types = o.types || (o.type ? [o.type] : null);
    var tail = o.tail == null ? BRIEF_TAIL : o.tail;

    /* Абзацна форма - для того, хто попросив `types`, хоч би там було одне
       джерело: доповідь, яка міняє форму від того, скільки джерел обрано,
       перечитується наново на кожен прапорець. Тости передають `type` і
       лишаються одним рядком. */
    if (o.types) {
      /* Порядок сталий - із переліку категорій, а не від найближчого: доповідь
         слухають щодня, і місце джерела в ній мають знати наперед. */
      var paras = Object.keys(CONST().CATEGORIES).filter(function (t) {
        return types.indexOf(t) >= 0;
      }).map(function (t) {
        var one = Object.assign({}, o, { type: t, time: (src[t] || {}).time, tail: '' });
        return { t: t, near: nearestIn(result, t), text: briefPara(result, one) };
      });
      var any = paras.some(function (x) { return x.near < Infinity; });
      return paras.map(function (x) { return x.text; }).join('\n\n') +
             (any && tail ? '\n\n' + tail : '');
    }

    var type = types ? types[0] : null;
    var items = briefItems(result, Object.assign({}, o, { type: type }));
    if (!items.length) {
      return briefPara(result, Object.assign({}, o, {
        type: type, time: (src[type] || {}).time
      }));
    }
    /* The brief opens with the threat, not with the file it came from: an
       export name is a date and a time in someone's file manager, and it used
       to push the radius and the count into the second half of the sentence.
       The source is still named where it is asked for - in the message sent to
       a unit, and in the full report. The number of points in the set is not
       there either: it says how large the unit's list is without saying
       anything about the threat. */
    var body = briefPara(result, Object.assign({}, o, {
      type: type, time: (src[type] || {}).time
    }));
    return body + (tail ? ' ' + tail : '');
  }

  /* ---------------------------------------------------------------- *
   * A coordinate entered by hand is a marker like any other.
   *
   * The quickest way to enter one enemy mark is to read its square off the
   * radio - no file, no import. So the coordinate is treated as exactly that:
   * a marker, and the points of interest within the matching radius of it are
   * under threat, for the same reason and by the same arithmetic as the ones
   * that come out of a file.
   *
   * Which is why nothing here asks whether a point "has matches": the mark
   * standing at that distance is the match.
   * ---------------------------------------------------------------- */

  /** The message for the unit standing at that point. */
  function probeMessage(item) {
    return function (opts) {
      var o = opts || {};
      return 'Загроза' + (o.where ? ' за координатою ' + o.where : '') + ': ' +
             (o.anon ? item.anon : item.text) + '.';
    };
  }

  /**
   * Points of interest within `radius` of a coordinate, nearest first. The
   * radius is the matching radius - the same number the rest of the work uses,
   * because this is the same question asked about one mark.
   */
  function probeItems(coord, pois, radius) {
    var out = [];
    (pois || []).forEach(function (p) {
      if (!EA.geo.isValidLatLon(p.lat, p.lon)) return;
      /* A route is measured to its nearest metre here too. Measuring to the
         anchor would answer a different question - how far the middle of the
         line is - and the operator who typed the square is asking about the
         road, not about its midpoint. */
      var near = p.geom && p.geom.path && p.geom.path.length > 1
        ? EA.geo.nearestOnGeom(coord.lat, coord.lon, p.geom)
        : null;
      var dist = near ? near.dist : EA.geo.haversine(coord.lat, coord.lon, p.lat, p.lon);
      if (dist > radius) return;
      var place = EA.gazetteer.placeOnly(p.settlement);
      var kind = kindOf(p);
      var words = kindWords(kind);
      var atLat = near ? near.lat : p.lat;
      var atLon = near ? near.lon : p.lon;
      var item = {
        name: p.name,
        kind: kind,
        lat: p.lat,
        lon: p.lon,
        at: near ? { lat: near.lat, lon: near.lon } : null,
        inside: !!(near && near.inside),
        settlement: place ? EA.gazetteer.labelOf(place) : null,
        dist: Math.round(dist),
        /* Degrees, never a sixteen-point abbreviation: "ПдПдЗх" is read off a
           screen and guessed at, and the number is already exact. */
        bearing: Math.round(EA.geo.bearing(coord.lat, coord.lon, atLat, atLon))
      };
      item.text = words.nom + quoted(item.name) + ' – ' +
                  (item.inside ? 'координата в межах ділянки'
                               : item.dist < 1 ? 'перетин'
                               : item.dist + ' м, азимут ' + item.bearing + '°') +
                  (item.settlement ? ' в ' + item.settlement : '');
      /* The anonymous form drops the distance and the azimuth - and only
         those. The coordinate stays: it is the enemy mark, which is the thing
         being reported. What it must not carry out of the unit is where our
         own point stands, and a bearing with a distance from a known square
         is exactly that. */
      item.anon = words.nom + quoted(item.name) +
                  (item.settlement ? ' в ' + item.settlement : '');
      out.push(item);
    });
    out.sort(function (a, b) { return a.dist - b.dist; });
    out.forEach(function (it) { it.message = probeMessage(it); });
    return out;
  }

  /**
   * The same answer as a sentence, worded like the brief after an import: the
   * news is the same news, and two wordings for it would read as two different
   * findings. `where` is the coordinate as the operator sees it on screen.
   */
  function probeBrief(where, items, radius, opts) {
    var o = opts || {};
    var head = 'За координатою ' + where + ' в радіусі ' + radius + ' м ';
    if (!items.length) return head + 'немає ' + noThreatWord(o.kinds) + ' під загрозою.';
    var tail = o.tail == null ? BRIEF_TAIL : o.tail;
    return head + threatWord(items) + ' під загрозою: ' +
           items.map(function (it) { return o.anon ? it.anon : it.text; }).join(', ') +
           '.' + (tail ? ' ' + tail : '');
  }

  function serialise(model, format) {
    switch (format) {
      case 'md':   return { text: toMarkdown(model), mime: 'text/markdown;charset=utf-8', ext: 'md' };
      case 'csv':  return { text: toCSV(model),      mime: 'text/csv;charset=utf-8',      ext: 'csv' };
      case 'html': return { text: toHTML(model),     mime: 'text/html;charset=utf-8',     ext: 'html' };
      case 'json': return { text: toJSON(model),     mime: 'application/json;charset=utf-8', ext: 'json' };
      default: throw new Error('Невідомий формат доповіді: ' + format);
    }
  }

  /* ---------------------------------------------------------------- *
   * KML export of the matched picture. Always WGS84 – the format demands it.
   * ---------------------------------------------------------------- */
  function toKML(model) {
    function x(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    var K = [];
    K.push('<?xml version="1.0" encoding="UTF-8"?>');
    K.push('<kml xmlns="http://www.opengis.net/kml/2.2"><Document>');
    K.push('<name>' + x(CONST().APP_NAME + ' – доповідь ' + model.meta.generatedAt) + '</name>');
    K.push('<description>' + x('Радіус зіставлення: ' + model.meta.radius +
           ' м. Координати у WGS84 (вимога формату KML). Згенеровано локально.\n' +
           model.meta.copyright + ' · ' + model.meta.repository) + '</description>');
    // KML colours are aabbggrr, not rrggbb. These mirror the map legend:
    // POI orange #f17a26, awareness yellow #f5c518, planned targets red #ff4d4d,
    // mined ground purple #a855f7.
    var KML_COLOR = {
      poi:       'ff267af1',
      awareness: 'ff18c5f5',
      planned:   'ff4d4dff',
      mining:    'fff755a8'
    };
    ['poi'].concat(Object.keys(CONST().CATEGORIES)).forEach(function (k) {
      K.push('<Style id="' + k + '"><IconStyle><color>' + KML_COLOR[k] +
             '</color><scale>1.1</scale></IconStyle></Style>');
    });
    K.push('<Folder><name>Точки інтересу</name>');
    model.targets.forEach(function (t) {
      K.push('<Placemark><name>' + x(t.name) + '</name><styleUrl>#poi</styleUrl>' +
             '<description>' + x('Маркерів поруч: ' + t.matchCount + '\nMGRS: ' + t.coords.mgrs +
             '\nУСК-2000: ' + t.coords.usk) + '</description>' +
             '<Point><coordinates>' + t.lon.toFixed(7) + ',' + t.lat.toFixed(7) + ',0</coordinates></Point></Placemark>');
    });
    K.push('</Folder>');
    Object.keys(CONST().CATEGORIES).forEach(function (cat) {
      K.push('<Folder><name>' + x(CONST().CATEGORIES[cat].label) + '</name>');
      model.targets.forEach(function (t) {
        t.matches.filter(function (m) { return m.type === cat; }).forEach(function (m) {
          K.push('<Placemark><name>' + x(m.name) + '</name><styleUrl>#' + cat + '</styleUrl>' +
                 '<description>' + x('Точка інтересу: ' + t.name + '\nВідстань: ' + m.dist + ' м\nАзимут: ' +
                 m.bearing + '°\nЧас: ' + m.time +
                 '\nMGRS: ' + m.coords.mgrs + '\nУСК-2000: ' + m.coords.usk) + '</description>' +
                 '<Point><coordinates>' + m.lon.toFixed(7) + ',' + m.lat.toFixed(7) + ',0</coordinates></Point></Placemark>');
        });
      });
      K.push('</Folder>');
    });
    K.push('</Document></kml>');
    return K.join('\n');
  }

  EA.report = {
    build: build, serialise: serialise,
    toMarkdown: toMarkdown, toCSV: toCSV, toHTML: toHTML, toJSON: toJSON, toKML: toKML,
    brief: brief, briefItems: briefItems, BRIEF_TAIL: BRIEF_TAIL, quoted: quoted,
    probeItems: probeItems, probeBrief: probeBrief, routeHits: routeHits,
    NA: NA, SYS_LABEL: SYS_LABEL, systemOrder: systemOrder, fmtTs: fmtTs,
    plural: plural, nMatches: nMatches, nPoints: nPoints, nObjects: nObjects,
    csvEscape: csvEscape,
    geomLabel: geomLabel, kindOf: kindOf, nearPhrase: nearPhrase,
    threatWord: threatWord, noThreatWord: noThreatWord,
    onlyTypes: onlyTypes, withoutObjects: withoutObjects, threatRows: threatRows, threatGroups: threatGroups, ageWords: ageWords, dataAt: dataAt, cmpName: cmpName,
    briefPara: briefPara, catShort: catShort, catLabel: catLabel
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
