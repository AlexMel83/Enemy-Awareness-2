/* =============================================================================
 * EA.ui.app – import flow, history, diff, matching, toasts, report, settings.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var ui = EA.ui, C = EA.CONST, geo = EA.geo, parsers = EA.parsers, store = EA.store;
  var el = ui.el, $ = ui.$, $$ = ui.$$;
  var S = store.state;

  /* Every category of enemy data, in the order they stand in the panel. The
     list is read from the constants rather than written out here: a fourth
     category added there must not have to be hunted for in a dozen literals,
     which is exactly what the third one had to be. */
  var CATS = Object.keys(C.CATEGORIES);

  /** Categories that hold at least one set. */
  function loadedCats() {
    return CATS.filter(function (c) {
      return !!store.activeRecord(c) && !rowSkipped(c);
    });
  }

  /* Рядок даних відповідає на два питання: чи видно його на мапі і чи
     перевіряється він на загрози. Орган один - кнопка, що ходить чотирма
     станами: «на мапі й перевіряється», «лише на мапі», «лише перевіряється»,
     «вимкнено». Це погляд: живе в памʼяті сторінки. Виняток - перевірка своїх
     точок (`poiCheck`): орієнтири маршруту лишаються орієнтирами й завтра. */
  var hiddenRows = Object.create(null), skippedRows = Object.create(null);
  function rowHidden(key) { return !!hiddenRows[key]; }
  function rowSkipped(key) {
    return key === 'poi' ? S.settings.poiCheck === false : !!skippedRows[key];
  }
  /** Номер стану: 0 - усе, 1 - лише мапа, 2 - лише перевірка, 3 - нічого. */
  function rowMode(key) { return (rowHidden(key) ? 2 : 0) + (rowSkipped(key) ? 1 : 0); }
  function setRowMode(key, mode) {
    var skip = mode % 2 === 1;
    if (mode > 1) hiddenRows[key] = true; else delete hiddenRows[key];
    if (key !== 'poi') {
      if (skip) skippedRows[key] = true; else delete skippedRows[key];
    } else if (skip !== rowSkipped('poi')) setSetting('poiCheck', !skip);
    ui.map.setHiddenLayers(hiddenRows);
    runMatching(false);
    renderAll();
  }
  /** Чи є дані, яких перевірка не бачить, бо їх вимкнено. */
  function anythingSkipped() {
    return ['poi'].concat(CATS).some(function (k) { return heldSets(k).length && rowSkipped(k); }) ||
           Object.keys(hiddenSets).length > 0;
  }

  /* Анонімна форма - одна на весь застосунок. Два незалежні перемикачі
     запамятали б кожен своє «що було видно» і повернули картину, яку інший
     уже змінив. */
  var anonForm = false;
  function anonOn() { return anonForm; }

  /** Форма одна на все: текст, перелік, вердикт і шари мапи. */
  function setAnonForm(on) {
    if (anonForm === !!on) return;
    anonForm = !!on;
    setAnonLayers(anonForm);
    $('#workspace').dataset.anon = String(anonForm);
    $('#anonBar').hidden = !anonForm;
    openRow = null;
    renderThreats();
    renderHeaderStats(S.matchResult);
    refreshBriefDialog();
    refreshLiveProbe();
    ui.routes.refreshHits();
  }

  /**
   * Does this category count only its freshest set, or all of them?
   *
   * ALL of them, unless the operator says otherwise. Until 1.12.0 the default
   * was the freshest set alone, on the reasoning that the same object seen in
   * five exports is one object and not five threats. That reasoning cost more
   * than it saved: every set is DRAWN, so five mines stood on the map beside
   * a route while the report counted two, and a mine lying ON the route was
   * passed over in silence because it came from an older layer. A marker the
   * operator can see and the report will not name is the worst answer the
   * application can give. Repetition across exports is noise that can be read
   * and dismissed; a missing mine cannot.
   *
   * The switch stands in the category's own head and still narrows the count
   * to the freshest set - and when it does, the header says how many matches
   * that choice is hiding.
   */
  function scopeOf(cat) {
    var m = S.settings.matchScope || {};
    return m[cat] === 'latest' ? 'latest' : 'all';
  }

  /* Sets switched off by hand.
   *
   * "Показати" is also the filter: a set the operator has put aside leaves
   * the map AND the count. A filter that only dims the picture while the
   * numbers still include what you cannot see would be worse than none.
   * This is a view, like the folding of the accordions, so it lives in the
   * page and not in the settings. */
  var hiddenSets = Object.create(null);
  function setKey(cat, rec) { return cat + ':' + (rec && rec.id); }
  function isSetHidden(cat, rec) { return !!hiddenSets[setKey(cat, rec)]; }
  function setSetHidden(cat, rec, hidden) {
    if (hidden) hiddenSets[setKey(cat, rec)] = true;
    else delete hiddenSets[setKey(cat, rec)];
  }

  /**
   * Набори категорії, з якими застосунок працює, від найсвіжішого.
   *
   * Доки набори вимкнені, він працює рівно з одним - поточним джерелом.
   * Записи понад нього можуть лежати в базі (відновлення з набору даних,
   * щойно вимкнений перемикач), але їх немає ніде: ні в переліку, ні на
   * мапі, ні в лічильниках, ні в збігах. Показати набір, якого застосунок
   * не рахує, означає спитати оператора про річ, якої для нього немає.
   */
  function heldSets(cat) {
    var list = store.sets(cat);
    return setsOn() ? list : list.slice(0, 1);
  }

  /** Те саме, без тих, які оператор відклав кнопкою «Показати». */
  function liveSets(cat) {
    return heldSets(cat).filter(function (rec) { return !isSetHidden(cat, rec); });
  }

  /**
   * The points a category contributes.
   *
   * `all` is what the map draws; without it the category's own switch
   * decides, and the freshest set that is still switched on is the one that
   * speaks. Points of interest are ours and always count whole.
   */
  /* Скільки мілісекунд ще вважається тим самим імпортом, коли записи
     старі й batchId у них немає. Набори одного файла пишуться підряд і
     різняться одиницями мілісекунд, а два імпорти руками - секундами. */
  var BATCH_MS = 5000;

  /**
   * Набори, що прийшли ОДНИМ імпортом, від найсвіжішого.
   *
   * «Свіжий набір» - це один імпорт, а не один запис. Карта з пʼятьма шарами
   * лягає пʼятьма наборами з різними іменами й різним часом у назвах; брати з
   * них лише перший означало б викинути чотири пʼятих того, що оператор
   * щойно завантажив, - і саме так губилася міна, що лежала на маршруті.
   */
  function freshBatch(list) {
    if (list.length < 2) return list;
    var head = list[0], out = [head];
    for (var i = 1; i < list.length; i++) {
      var r = list[i];
      var same = head.batchId && r.batchId
        ? head.batchId === r.batchId
        : Math.abs((head.importedAt || 0) - (r.importedAt || 0)) <= BATCH_MS;
      if (!same) break;
      out.push(r);
    }
    return out;
  }

  /**
   * Чи ввімкнена робота з наборами даних.
   *
   * Типово НІ, і це свідомо. Набори відповідають на питання «що змінилося
   * від учора до сьогодні», а щоденна робота ставить інше: «що зараз поруч
   * із нами». Накопичені вивантаження тримають на екрані старе, яке оператор
   * мусить подумки відкидати, а діалог «шари - це набори?» питає про це на
   * кожному імпорті карти.
   *
   * Вимкнені набори повертають поведінку до 1.12 цілком: одне поточне
   * джерело на категорію, нове замінює попереднє, карта з кількох шарів
   * лягає одним набором, і діалогу немає. Сама функція нікуди не дівається -
   * вмикається одним перемикачем у «Аналізі».
   */
  function setsOn() { return !!S.settings.useSets; }

  /** Скільки наборів тримати: один, доки набори вимкнені. */
  function keepLimit() {
    return setsOn() ? Math.max(1, S.settings.keepSets || 1) : 1;
  }

  function pointsFor(cat, all) {
    /* Мапі йде все: що з того ховати, вирішує вона (`setHiddenLayers`), бо
       маркер, до якого перейшли зі списку, має зʼявитися. */
    if (!all && rowSkipped(cat)) return [];
    /* `liveSets` уже віддає одне поточне джерело, доки набори вимкнені. */
    var list = liveSets(cat);
    if (setsOn() && !all && cat !== 'poi' && scopeOf(cat) !== 'all') list = freshBatch(list);
    var out = [];
    list.forEach(function (rec) {
      (rec.points || []).forEach(function (pt) { out.push(pt); });
    });
    return out;
  }

  function setScope(cat, scope) {
    var m = Object.assign({}, S.settings.matchScope || {});
    m[cat] = scope === 'latest' ? 'latest' : 'all';
    S.settings.matchScope = m;
    return setSetting('matchScope', m);
  }

  /* Sources chosen for comparison. They live in memory only: comparing two
     files answers a question, it does not make either of them the picture the
     application works from. */
  var diffSlots = { diffA: null, diffB: null };
  /* Link the next import came from, when it was started from the link dialog. */
  var pendingSourceUrl = null;
  var lastError = null;

  /* ================================================================== *
   * Error surfacing – no silent catch anywhere in the app.
   * ================================================================== */
  function fail(context, err, text) {
    lastError = err;
    console.error('[EA] ' + context, err);
    ui.toast.simple('err', context, text || (err && err.message ? err.message : String(err)), {
      actions: [{
        label: 'Подробиці',
        onClick: function () { showErrorHelp(context, err); }
      }]
    });
  }
  function showErrorHelp(context, err) {
    var body = el('div');
    body.appendChild(el('p', { text: context }));
    body.appendChild(el('pre', {
      class: 'mono',
      style: 'white-space:pre-wrap;background:var(--bg-input);padding:var(--space-3);margin:0',
      text: (err && err.stack) ? err.stack : String(err)
    }));
    body.appendChild(el('div', {
      class: 'notice',
      html: '<strong>Що можна зробити:</strong><br>' +
        '• Перевірте, що файл не порожній і має розширення .kml або .csv.<br>' +
        '• Якщо проблема у сховищі – закрийте інші вкладки застосунку та перезавантажте сторінку.<br>' +
        '• У приватному режимі браузера IndexedDB часто недоступний; відкрийте файл у звичайному вікні.<br>' +
        '• Якщо помилка повторюється – «Стерти всі дані» в налаштуваннях поверне застосунок у вихідний стан.'
    }));
    var close = el('button', { class: 'btn btn--primary', text: 'Зрозуміло' });
    var m = ui.modal({ title: 'Подробиці помилки', body: body, footer: [close] });
    close.addEventListener('click', m.close);
  }

  /* ================================================================== *
   * Settings
   * ================================================================== */
  /** Хост обраного провайдера підкладки – для текстів про приватність. */
  function tileHost() {
    var src = C.TILE_SOURCES[S.settings.tileSource] || C.TILE_SOURCES[C.DEFAULTS.tileSource];
    return src.origin || '';
  }
  function setSetting(key, value) {
    S.settings[key] = value;
    return store.saveSetting(key, value).catch(function (err) {
      fail('Не вдалося зберегти налаштування «' + key + '»', err);
    });
  }

  /**
   * How big each part of the interface is drawn.
   *
   * Four separate numbers, because the four are read at different distances:
   * the brief is read across a room when someone else is at the keyboard, the
   * panel and the table are read by whoever is working, and the markers are
   * read on a map that may be a laptop screen in a vehicle. One global zoom
   * would make all four wrong at once.
   *
   * Three go into root custom properties the stylesheet already multiplies
   * by; the fourth goes to the map, which draws its own content and knows
   * nothing of CSS.
   */
  function scaleOf(key) {
    var lim = C.LIMITS.scale;
    var v = +S.settings[key];
    if (!isFinite(v)) v = 100;
    return Math.max(lim[0], Math.min(lim[1], v));
  }

  function applyScales() {
    var root2 = document.documentElement;
    root2.style.setProperty('--scale-report', String(scaleOf('scaleReport') / 100));
    root2.style.setProperty('--scale-panel', String(scaleOf('scalePanel') / 100));
    root2.style.setProperty('--scale-table', String(scaleOf('scaleDrawer') / 100));
    if (ui.map && ui.map.setMarkerScale && ui.map.instance) {
      ui.map.setMarkerScale(scaleOf('scaleMarkers'));
      ui.map.invalidate();
    }
  }

  /**
   * Десять кольорів, якими зараз фарбуються маршрути, по порядку.
   *
   * Гама дає основу, оператор перевизначає окремі номери. Резолвер один на
   * застосунок: мапа й налаштування мусять показувати те саме, і другий
   * перелік тут був би другою правдою.
   */
  function routePalette() {
    var key = S.settings.routePalette;
    var found = null;
    C.ROUTE_PALETTES.forEach(function (p2) { if (p2.key === key) found = p2; });
    return found || C.ROUTE_PALETTES[0];
  }

  function routeColorList() {
    var base = routePalette().colors;
    var own = S.settings.routeColors || {};
    return base.map(function (c, i) { return own[i] || c; });
  }

  function applyRouteColors() {
    if (ui.map && ui.map.setRouteColors && ui.map.instance) {
      ui.map.setRouteColors(routeColorList());
    }
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', S.settings.theme);
    var b = $('#btnTheme');
    if (b) {
      var dark = S.settings.theme === 'dark';
      b.innerHTML = ui.icon(dark ? 'sun' : 'moon');
      /* Підпис каже, що станеться після натиску, а не як зараз. */
      b.title = dark ? 'Увімкнути світлу тему' : 'Увімкнути темну тему';
      b.setAttribute('aria-label', b.title);
    }
    /* Лінії й ділянки мапи малюються на canvas, куди CSS-змінна не доходить:
       колір їм підставляють числом, а числа щойно змінилися разом із темою. */
    if (ui.map && ui.map.repaint && ui.map.instance) ui.map.repaint();
  }

  function toggleTheme() {
    return setSetting('theme', S.settings.theme === 'dark' ? 'light' : 'dark').then(function () {
      applyTheme();
      paintSettings();
      ui.map.renderPoints();
      if (S.matchResult) ui.map.setMatches(S.matchResult, S.settings);
      if (S.diffResult) ui.map.setDiff(S.diffResult, S.settings.showUnchanged);
    });
  }

  var MAP_MODE_BADGE = {
    online: 'Офлайн-обробка',
    frozen: 'Офлайн-обробка · збережена мапа',
    offline: 'Офлайн-обробка · 0 запитів'
  };

  /**
   * The badge says two things at once: the processing is local, and whether
   * what it produced is encrypted. The second line is the one that changes,
   * and the button beside it does something about it - encrypting when the
   * data lies open, locking the session when it does not.
   */
  function applyPrivacyBadge() {
    var b = $('#privacyBadge');
    var mode = S.settings.mapMode || C.DEFAULTS.mapMode;
    $('#privacyBadgeText').textContent = MAP_MODE_BADGE[mode] || MAP_MODE_BADGE.online;

    var on = vaultEnabled();
    /* Поки даних немає, шифрувати нічого, і попереджати ні про що. */
    var empty = !haveOurs() && !CATS.some(function (c) { return !!store.activeRecord(c); });
    b.dataset.vault = on ? 'on' : empty ? 'idle' : 'off';
    var sub = $('#privacyBadgeVault');
    if (sub) {
      sub.textContent = on ? 'дані зашифровано'
        : empty ? 'шифрування вимкнено' : 'дані не зашифровано';
    }

    var act = $('#btnVaultAction');
    if (!act) return;
    if (!EA.vault.available()) { act.hidden = true; return; }
    act.hidden = false;
    act.className = 'btn vault-btn';
    act.dataset.vault = b.dataset.vault;
    if (on) {
      act.innerHTML = ui.icon('lock', 16) + '<span>Замкнути</span>';
      act.title = 'Замкнути: ключ зникає з памʼяті, дані – з екрана';
      act.setAttribute('aria-label', 'Замкнути');
    } else {
      act.innerHTML = ui.icon('lock-open', 16) + '<span>Зашифрувати</span>';
      act.title = 'Зашифрувати сховище парольною фразою';
      act.setAttribute('aria-label', 'Зашифрувати');
    }
  }

  /* ================================================================== *
   * File reading and import
   * ================================================================== */
  var pendingCategory = null;

  function pickFile(category) {
    pendingCategory = category;
    var picker = $('#filePicker');
    picker.accept = category === 'poi' ? '.csv,.txt' : '.kml,.kmz,.csv,.txt,.xml';
    picker.value = '';
    picker.click();
  }

  /* What counts as a whole value in the fields that have a format. One
     parser for all of them - the same one the import uses - so a string the
     field calls complete is a string the application can actually read. */
  function coordIsWhole(v) {
    var c = geo.parseCoordString(String(v).trim(), S.settings);
    if (!c) return false;
    /* «37U CQ» розбирається - це квадрат 100 км, і формально координата.
       Але для роботи це ще не значення, тож поле не каже «готово», поки
       не дописані цифри. */
    return c.format !== 'MGRS' || c.precision > 0;
  }
  function coordListIsWhole(text) {
    // Ціле - це коли розібрано кожен рядок: один нерозібраний означає, що
    // частину точок буде мовчки пропущено. Рахує той самий розбирач, що й
    // імпорт, тож поле не може вважати цілим те, чого він не візьме.
    var r = EA.parsers.parseTextList(text, S.settings);
    return r.points.length > 0 && !r.skipped.length;
  }

  /** Read a file as raw bytes; text decoding is decided afterwards. */
  function readFileBytes(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(new Uint8Array(r.result)); };
      r.onerror = function () {
        reject(new Error('Не вдалося прочитати файл «' + file.name + '»: ' +
          (r.error && r.error.message ? r.error.message : 'невідома помилка')));
      };
      r.readAsArrayBuffer(file);
    });
  }

  /**
   * Decode bytes to text. UTF-8 first; if it produces replacement characters,
   * Windows-1251 is tried, because Ukrainian CSV exports are still often
   * produced in that code page and would otherwise arrive as mojibake.
   */
  function decodeText(bytes) {
    function tryDecode(enc) {
      try {
        var s = new TextDecoder(enc).decode(bytes);
        return { text: s, bad: (s.match(/�/g) || []).length, encoding: enc };
      } catch (err) {
        return null;
      }
    }
    var utf8 = tryDecode('utf-8');
    if (!utf8) throw new Error('Браузер не зміг декодувати вміст файла');
    if (utf8.bad === 0) return utf8;
    var cp1251 = tryDecode('windows-1251');
    if (cp1251 && cp1251.bad < utf8.bad) return cp1251;
    return utf8;
  }

  function looksLikeKml(name, text) {
    if (/\.kml$/i.test(name) || /\.xml$/i.test(name)) return true;
    return /<\s*kml[\s>]/i.test(text.slice(0, 4000)) || /<\s*Placemark[\s>]/i.test(text.slice(0, 8000));
  }

  /** Try to read a timestamp out of a file name such as "… 16.26 18.09.26.kml". */
  /* Час із назви читає розбирач: так само датовані шари карти, і порядок, у
     якому вони лягають наборами, залежить від того самого читання. */
  function sourceTimeFromName(name) { return parsers.timeFromName(name); }

  /* Читання великого файла показується там, де його почали, - у зоні
     додавання. Накладка на всю мапу затуляла рівно те, заради чого
     файл і читають. */
  function progressOverlay(title) {
    var host = $('#addSummary');
    var line = el('p', { class: 'add-progress__line', text: title });
    var fill = el('div', { class: 'progress-fill' });
    if (host) {
      ui.clear(host);
      host.appendChild(el('div', { class: 'add-progress' }, [
        line, el('div', { class: 'progress-rail' }, [fill])
      ]));
    }
    return {
      update: function (done, total) {
        fill.style.width = (total ? (done / total * 100) : 0).toFixed(1) + '%';
        line.textContent = title + ', ' +
          (total ? Math.round(done / total * 100) : 0) + ' %';
      },
      done: function () { if (host) ui.clear(host); refreshState(); }
    };
  }

  function handleFile(file, category, opts) {
    var o = opts || {};
    if (!file) return;
    if (file.size > C.FILE_SIZE.max) {
      addError(file.name, 'Файл має ' + ui.fmtBytes(file.size) + ', а межа – ' +
        ui.fmtBytes(C.FILE_SIZE.max) + '. Розділіть його на частини й додайте їх окремо.');
      return;
    }
    if (file.size > C.FILE_SIZE.warn) {
      ui.toast.simple('warn', 'Великий файл',
        'Файл має ' + ui.fmtBytes(file.size) + ', читання триватиме довше. Не закривайте вкладку.');
    }
    /* Категорію щойно визначили за назвою самої карти - питати про неї ще раз
       означало б перепитувати власну ж відповідь. */
    if (o.silent) { readAndImport(file, category, o); return; }
    /* Зона додавання категорії не знає й знати не може: її дає назва файла,
       а мовчить назва - питаємо. Доти 'аuto' йшло в `confirmCategory` як
       готова категорія, і кнопка «Файл» у зоні додавання падала з помилкою. */
    if (category === 'auto') {
      categoryFromName(file.name, null, { allowPoi: true, file: file }).then(function (cat) {
        if (!cat) return;
        readAndImport(file, cat, Object.assign({}, o, { silent: true }));
      });
      return;
    }
    confirmCategory(file.name, category).then(function (go) {
      if (go) readAndImport(file, go, o);
    });
  }

  function readAndImport(file, category, opts) {
    var o = opts || {};
    var prog = progressOverlay('Читаю файл');
    var meta = {
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type || null,
      sourceTime: sourceTimeFromName(file.name),
      sourceUrl: pendingSourceUrl
    };
    pendingSourceUrl = null;
    var rawBytes = null;

    readFileBytes(file).then(function (bytes) {
      if (!bytes.length) throw new Error('Файл порожній. Перевірте вивантаження й додайте його ще раз.');
      rawBytes = bytes;
      // KMZ is a ZIP wrapper around doc.kml – unpack it before anything else.
      if (/\.kmz$/i.test(file.name) || EA.zip.isZip(bytes)) return unpackKmz(file, bytes, meta);
      return { text: decodeText(bytes).text, kmz: null, encoding: decodeText(bytes).encoding };
    }).then(function (step) {
      var text = step.text;
      if (!text.trim()) throw new Error('Файл порожній. Перевірте вивантаження й додайте його ще раз.');
      var isKml = step.kmz ? true : looksLikeKml(file.name, text);
      meta.fileType = meta.fileType ||
        (step.kmz ? 'application/vnd.google-earth.kmz'
                  : isKml ? 'application/vnd.google-earth.kml+xml' : 'text/csv');

      if (isKml) {
        if (category === 'poi') {
          throw new Error('Мої точки додаються лише з CSV, а це ' + (step.kmz ? 'KMZ' : 'KML') +
            '. Збережіть перелік як CSV.');
        }
        var res = parsers.parseKML(text);
        refreshState();
        return finishImport(category, meta, rawBytes, res.points, res.skipped, res.duplicates, {
          source: step.kmz ? 'KMZ' : 'KML',
          kmzEntry: step.kmz ? step.kmz.name : null,
          docName: res.docName,
          folders: res.folders
        }, o);
      }
      refreshState();
      return importCsv(category, meta, text, rawBytes, step.encoding, o);
    }).catch(function (err) {
      console.error('[EA] Імпорт не вдався', err);
      lastError = err;
      addError(file.name, importTrouble(err), category);
    });
  }

  /**
   * Помилка розбору словами того, хто додає файл: що не так і що зробити.
   * Розбирачі кажуть про байти («DEFLATE: потік обірвано»), і в журналі
   * консолі це лишається, а оператору з цим робити нічого.
   */
  function importTrouble(err) {
    var m = (err && err.message) || String(err);
    if (/немає жодного \.kml/.test(m)) {
      return 'В архіві немає жодного файла KML. Збережіть карту ще раз як KML або KMZ і додайте новий файл.';
    }
    if (/перевищує/.test(m)) {
      return 'Після розпакування файл більший за 256 МБ, тому читання зупинено. Перевірте, звідки цей архів.';
    }
    if (/DEFLATE|ZIP/.test(m)) {
      return 'Архів пошкоджено, розпакувати його не вдалося. Завантажте файл ще раз або ' +
             'розпакуйте його самі й додайте doc.kml.';
    }
    if (/ENTITY/.test(m)) {
      return 'Файл KML містить визначення, які можуть підвісити браузер, тому його не прочитано. ' +
             'Збережіть карту ще раз зі звичайного джерела.';
    }
    if (/<Placemark>|жодної придатної/.test(m)) {
      return 'У файлі немає жодної придатної координати. Відкрийте його й перевірте колонку з координатами.';
    }
    return m;
  }

  /** Unpack a KMZ and return its KML as text. */
  function unpackKmz(file, bytes, meta) {
    return EA.zip.extractKml(bytes).then(function (found) {
      var decoded = decodeText(found.bytes);
      return { text: decoded.text, encoding: decoded.encoding, kmz: found };
    }).catch(function (err) {
      throw err;
    });
  }

  /* ================================================================== *
   * CSV: діалог колонок лише за сумніву
   *
   * Доти він ставав на кожен CSV, і щоденне вивантаження з одного
   * й того самого джерела щоразу вимагало підтвердити ті самі колонки.
   * Питання, на яке відповідь завжди одна, перестають читати - і тоді
   * воно не спиняє й тоді, коли відповідь мала б бути іншою.
   *
   * Сумнів - це рівно три речі: немає колонки координат, немає колонки
   * назви, або є пропущені рядки. Усе інше йде відразу, а діалог
   * лишається за кнопкою «Переглянути» у підсумку.
   * ================================================================== */

  function importCsv(category, meta, text, rawBytes, encoding, impOpts) {
    var parsed = parsers.parseCSV(text);
    if (!parsed.rows.length) {
      throw new Error('\u0423 \u0444\u0430\u0439\u043b\u0456 \u00ab' + meta.fileName + '\u00bb \u043d\u0435\u043c\u0430\u0454 \u0440\u044f\u0434\u043a\u0456\u0432 \u0434\u0430\u043d\u0438\u0445' +
        (parsed.errors.length ? ' (' + parsed.errors[0] + ')' : '') + '.');
    }
    var guess = parsers.guessMapping(parsed.headers, parsed.rows, S.settings);
    var hasCoord = guess.coordMode === 'latlon'
      ? (guess.lat != null && guess.lon != null)
      : (guess.combined != null || guess.usk != null || guess.mgrs != null);
    var openDlg = function () {
      return openMappingDialog(category, meta, text, rawBytes, encoding, impOpts);
    };
    if (!hasCoord || guess.name == null) return openDlg();

    var prog = progressOverlay('\u0420\u043e\u0437\u0431\u0456\u0440 \u0444\u0430\u0439\u043b\u0430 \u00ab' + meta.fileName + '\u00bb');
    return parsers.rowsToPointsAsync(parsed.headers, parsed.rows, guess, S.settings, prog.update)
      .then(function (res) {
        prog.done();
        /* Пропущений рядок - це координата, якої застосунок не зрозумів,
           а не порожнє місце в файлі: його правлять, і правити треба
           відразу, а не дізнаватись про нього з лічильника. */
        if (res.skipped.length || !res.points.length) return openDlg();
        return finishImport(category, meta, rawBytes, res.points, res.skipped,
          res.duplicates, {
            source: 'CSV', delimiter: parsed.delimiter, encoding: encoding,
            mapping: guess, csvErrors: parsed.errors
          }, Object.assign({}, impOpts, { review: openDlg }));
      })
      .catch(function (err) { prog.done(); throw err; });
  }

  /* ---------------------------------------------------------------- *
   * CSV column-mapping dialog with a live preview and a mini-map.
   * ---------------------------------------------------------------- */
  function openMappingDialog(category, meta, text, rawBytes, encoding, impOpts) {
    var parsed = parsers.parseCSV(text);
    if (!parsed.rows.length) {
      throw new Error('У файлі «' + meta.fileName + '» немає рядків даних' +
        (parsed.errors.length ? ' (' + parsed.errors[0] + ')' : '') + '.');
    }
    var guess = parsers.guessMapping(parsed.headers, parsed.rows, S.settings);
    var mapping = Object.assign({}, guess);

    var body = el('div');

    body.appendChild(el('div', {
      class: 'notice',
      html: '<strong>' + ui.esc(meta.fileName) + '</strong> – рядків: ' + parsed.rows.length +
        ', колонок: ' + parsed.headers.length +
        ', роздільник: <code>' + ui.esc(parsed.delimiter === '\t' ? '\\t' : parsed.delimiter) + '</code>' +
        (encoding && encoding !== 'utf-8' ? ', кодування: <code>' + ui.esc(encoding) + '</code>' : '') +
        (parsed.errors.length ? '<br>Рядків із нетиповою кількістю колонок: ' + parsed.errors.length +
          ' – їх буде імпортовано з доповненням порожніми значеннями.' : '')
    }));

    function colSelect(current, allowNone) {
      var s = el('select', { class: 'select' });
      if (allowNone) s.appendChild(el('option', { value: '', text: '– не використовувати –' }));
      parsed.headers.forEach(function (h, i) {
        s.appendChild(el('option', { value: String(i), text: (i + 1) + '. ' + h }));
      });
      s.value = current == null ? '' : String(current);
      return s;
    }

    var modeSel = el('select', { class: 'select' }, [
      el('option', { value: 'latlon', text: 'Дві колонки: широта + довгота' }),
      el('option', { value: 'combined', text: 'Одна колонка з координатами' }),
      el('option', { value: 'usk', text: 'Одна колонка УСК-2000 (X, Y)' }),
      el('option', { value: 'mgrs', text: 'Одна колонка MGRS' })
    ]);
    modeSel.value = mapping.coordMode || 'combined';

    var selLat = colSelect(mapping.lat, true);
    var selLon = colSelect(mapping.lon, true);
    var selCombined = colSelect(mapping.combined != null ? mapping.combined :
                                (mapping.usk != null ? mapping.usk : mapping.mgrs), true);
    var selName = colSelect(mapping.name, true);
    var selDesc = colSelect(mapping.desc, true);
    var selTime = colSelect(mapping.time, true);
    var selId = colSelect(mapping.id, true);
    var selSettlement = colSelect(mapping.settlement, true);

    var grid = el('div', { class: 'form-grid' });
    function fieldOf(label, node) {
      return ui.field(label, node);
    }
    var fLat = fieldOf('Колонка широти', selLat);
    var fLon = fieldOf('Колонка довготи', selLon);
    var fCombined = fieldOf('Колонка координат', selCombined);
    grid.appendChild(fieldOf('Спосіб задання координат', modeSel));
    grid.appendChild(fLat);
    grid.appendChild(fLon);
    grid.appendChild(fCombined);
    grid.appendChild(fieldOf('Назва', selName));
    grid.appendChild(fieldOf('Опис', selDesc));
    grid.appendChild(fieldOf('Час', selTime));
    grid.appendChild(fieldOf('Стабільний ID', selId));
    var fSettlement = fieldOf('Населений пункт', selSettlement);
    grid.appendChild(fSettlement);
    body.appendChild(grid);

    /* The settlement column decides whether the short brief can say WHERE a
       point under threat is. Without it the brief still works but names bare
       points, which is exactly the thing that has to be read aloud. So the
       gap is shown here - and can be closed here too: the rows that lack a
       name get an input right in this dialog, because this is the moment the
       operator is already looking at the file. */
    var placeMsg = el('div');
    var placeActions = el('div', { class: 'poi-card__actions' });
    var placeNote = el('div', { class: 'notice notice--warn' }, [placeMsg, placeActions]);
    if (category === 'poi') {
      body.appendChild(placeNote);
      selSettlement.addEventListener('change', refreshPreview);
    }
    var WHY_PLACE = 'Саме за населеним пунктом коротка доповідь каже, де саме точка ' +
      'під загрозою: «…найближчий 135 м в м.Словʼянськ».';

    function placeColumn() {
      return selSettlement.value === '' ? null : +selSettlement.value;
    }
    function blankRows(col) {
      var out = [];
      if (col == null) return out;
      parsed.rows.forEach(function (r, i) {
        var v = r[col];
        if (v == null || String(v).trim() === '') out.push(i);
      });
      return out;
    }

    /* A file with no settlement column at all still has to be fillable, so the
       column is created here rather than sending the operator back to a text
       editor. It behaves like any other column from this point on. */
    function addPlaceColumn() {
      var idx = parsed.headers.length;
      parsed.headers.push('населений пункт');
      parsed.rows.forEach(function (r) { r[idx] = ''; });
      selSettlement.appendChild(el('option', {
        value: String(idx), text: (idx + 1) + '. населений пункт'
      }));
      selSettlement.value = String(idx);
      refreshPreview();
    }

    /** Counter only: the names themselves are filled in the table below. */
    function refreshPlaceMsg() {
      var col = placeColumn();
      var blank = blankRows(col).length;
      var bad = col == null || blank > 0;
      fSettlement.classList.toggle('field--needed', bad);
      placeNote.classList.toggle('notice--warn', bad);
      placeNote.classList.toggle('notice--ok', !bad);
      if (col == null) {
        placeMsg.innerHTML = '<strong>Колонку з населеним пунктом не визначено.</strong> ' +
          WHY_PLACE + ' Без неї точки підуть у доповідь без привʼязки до ' +
          'місцевості. Оберіть колонку зі списку або додайте її – і впишіть ' +
          'назви в таблиці нижче.';
      } else if (blank) {
        placeMsg.innerHTML = '<strong>Колонка є, але порожня в ' + blank + ' із ' +
          parsed.rows.length + ' рядків.</strong> ' + WHY_PLACE + ' Ці точки будуть ' +
          'без привʼязки до місцевості – впишіть назви в таблиці нижче.';
      } else {
        placeMsg.innerHTML = '<strong>Населений пункт указано для всіх ' +
          parsed.rows.length + ' рядків.</strong>';
      }
      ui.clear(placeActions);
      if (col == null) {
        var add = el('button', { class: 'btn btn--sm', text: 'Додати колонку населеного пункту' });
        add.addEventListener('click', addPlaceColumn);
        placeActions.appendChild(add);
      }
    }

    var uskNote = el('div', { class: 'notice notice--warn', style: 'display:none' });
    body.appendChild(uskNote);

    /* ---------------------------------------------------------------- *
     * Прев'ю: усе, що піде в імпорт, і його ж можна тут виправити.
     *
     * Таблиця на п'ять рядків відповідала на питання «чи ті колонки обрано»,
     * але не на питання «чи все гаразд із даними»: решта файла лишалася
     * невидимою до самого імпорту, а побачивши помилку, оператор мусив іти
     * правити CSV у редакторі й починати спочатку. Тому тут усі рядки -
     * сторінками, бо тисяча полів введення поклала б вкладку, - і кожна
     * клітинка, яка кудись потрапить, редагується на місці. Правка йде в самі
     * рядки CSV, тож імпорт бере вже виправлене.
     * ---------------------------------------------------------------- */
    var PAGE_SIZE = 50;
    /* Рядки, які зараз на екрані: мапа має кому сказати, що точку зсунули. */
    var rowSync = Object.create(null);
    var MARKER_MAX = 1000;
    var page = 1;
    var rowState = [];                 // по рядку файла: {point} або {reason}

    var previewInfo = el('p', { class: 'eyebrow preview-info' });
    var tableWrap = el('div', { class: 'preview-scroll' });
    var pager = el('div', { class: 'pager' });
    var previewWrap = el('div', { class: 'preview-wrap' });
    var miniMapEl = el('div', { class: 'mini-map mini-map--tall', id: 'miniMap' });
    previewWrap.appendChild(el('div', { class: 'preview-main' },
                               [previewInfo, tableWrap, pager]));
    previewWrap.appendChild(miniMapEl);
    body.appendChild(el('div', {}, [
      el('h3', { text: 'Що буде імпортовано' }), previewWrap
    ]));

    var miniMap = null, miniLayer = null;
    var okBtn = el('button', { class: 'btn btn--primary', text: 'Імпортувати' });
    var cancelBtn = el('button', { class: 'btn', text: 'Скасувати' });

    function currentMapping() {
      var mode = modeSel.value;
      var m = {
        coordMode: mode,
        lat: selLat.value === '' ? null : +selLat.value,
        lon: selLon.value === '' ? null : +selLon.value,
        combined: null, usk: null, mgrs: null,
        name: selName.value === '' ? null : +selName.value,
        desc: selDesc.value === '' ? null : +selDesc.value,
        time: selTime.value === '' ? null : +selTime.value,
        id: selId.value === '' ? null : +selId.value,
        settlement: selSettlement.value === '' ? null : +selSettlement.value
      };
      var ci = selCombined.value === '' ? null : +selCombined.value;
      if (mode === 'combined') m.combined = ci;
      else if (mode === 'usk') m.usk = ci;
      else if (mode === 'mgrs') m.mgrs = ci;
      return m;
    }

    /* Рядок розбирається поодинці, а не весь файл разом: так номер рядка в
       таблиці завжди збігається з номером рядка у файлі - розбирач цілого
       файла викидає непрохідні рядки й повтори, і вирівнювання губиться. */
    function parseRow(i, m) {
      var r = parsers.rowsToPoints(parsed.headers, [parsed.rows[i]], m, S.settings);
      if (r.points.length) return { point: r.points[0] };
      return { point: null,
               reason: (r.skipped[0] && r.skipped[0].reason) || 'не розпізнано' };
    }

    function parseAll() {
      var m = currentMapping();
      rowState = [];
      for (var i = 0; i < parsed.rows.length; i++) rowState.push(parseRow(i, m));
    }

    function renderInfo() {
      var ok = 0, formats = {}, seen = new Set(), dupes = 0;
      rowState.forEach(function (st) {
        if (!st.point) return;
        ok++;
        formats[st.point.srcFormat] = (formats[st.point.srcFormat] || 0) + 1;
        var key = st.point.lat.toFixed(7) + '|' + st.point.lon.toFixed(7) + '|' + st.point.name;
        if (seen.has(key)) dupes++; else seen.add(key);
      });
      var fmtList = Object.keys(formats).map(function (k) {
        return k + ': ' + formats[k];
      }).join(', ');
      previewInfo.textContent = 'Розпізнано ' + ok + ' із ' + parsed.rows.length +
        ' рядків. Формати – ' + (fmtList || 'не визначено') + '.' +
        (dupes ? ' Повторів буде відкинуто: ' + dupes + '.' : '') +
        ' Будь-яке значення можна виправити в таблиці, а точку - перетягнути на мапі.';

      var hasUsk = !!formats.USK2000;
      uskNote.style.display = hasUsk ? '' : 'none';
      if (hasUsk) {
        uskNote.innerHTML = 'Розпізнано УСК-2000. Ширина зони: <strong>' + S.settings.uskZoneWidth +
          '°</strong>, зона за умовчанням (коли її немає в префіксі Y): <strong>' +
          S.settings.defaultUskZone + '</strong>. Змінити можна в налаштуваннях.';
      }
      /* Кнопка каже, скільки рядків справді піде: у файлі їх чотири, а
         придатний один, і «Імпортувати» про це не казало. */
      okBtn.textContent = ok
        ? 'Додати ' + EA.report.plural(ok, '1 рядок', ok + ' рядки', ok + ' рядків')
        : 'Додавати нічого';
      okBtn.disabled = ok === 0;
    }

    /* Мапа тут не картинка, а друга половина перевірки: помилкову систему
       координат видно не в числах, а в тому, що точки лягли в Атлантику. Тож
       вона рухається й масштабується, як звичайна мапа, а маркер веде до
       свого рядка в таблиці. */
    function renderMap(fit) {
      if (!miniMap) {
        miniMap = L.map(miniMapEl, { attributionControl: false, zoomControl: true })
          .setView(C.MAP.center, 9);
        if (S.settings.mapMode !== 'offline') {
          var src = ui.map.tileSource(S.settings);
          src.layers.forEach(function (url) {
            L.tileLayer(url, { maxZoom: src.maxZoom,
                               maxNativeZoom: src.nativeZoom || src.maxZoom }).addTo(miniMap);
          });
        }
      }
      if (miniLayer) miniLayer.remove();
      miniLayer = L.layerGroup().addTo(miniMap);
      var pts = [];
      for (var i = 0; i < rowState.length && pts.length < MARKER_MAX; i++) {
        if (!rowState[i].point) continue;
        pts.push(addMarker(i, rowState[i].point));
      }
      if (fit && pts.length) miniMap.fitBounds(pts, { padding: [24, 24], maxZoom: 13 });
      setTimeout(function () { if (miniMap) miniMap.invalidateSize(); }, 30);
      return pts;
    }

    /* Маркер перетягується: координату в полі ще треба прочитати й звірити, а
       зсунуту на мапі точку видно одразу. Поки її тягнуть, числа в рядку
       йдуть слідом; відпустили - значення лягає у файл, який піде в імпорт.
       L.marker, а не circleMarker: перетягування вміє тільки він. Вигляд -
       класом у CSS, бо атрибут style політика сторінки не пропускає. */
    function addMarker(i, p) {
      var mk = L.marker([p.lat, p.lon], {
        icon: L.divIcon({ className: 'preview-pin', iconSize: [14, 14] }),
        draggable: true, autoPan: true, keyboard: false,
        title: 'Перетягніть, щоб виправити координату'
      });
      /* Елемент, а не рядок: назва прийшла з чужого файла, і Leaflet пише
         підказку через innerHTML. */
      mk.bindTooltip(ui.map.textTooltip(p.name), { direction: 'top', offset: [0, -8] });
      mk.on('click', function () { goToRow(i); });
      mk.on('drag', function (ev) { liveCoord(i, ev.target.getLatLng()); });
      mk.on('dragend', function (ev) { commitCoord(i, ev.target.getLatLng()); });
      mk.addTo(miniLayer);
      return [p.lat, p.lon];
    }

    /* Координата, записана назад у рядок файла.
     *
     * Формат беремо той, у якому колонка вже живе: дві колонки - градуси,
     * УСК лишається УСК, WKT лишається WKT. В усіх інших випадках пишемо
     * MGRS - це те, що оператор читає вголос. Розбирач однаково впізнає
     * будь-який із них, тож рядок після правки читається так само. */
    function writeCoord(i, lat, lon, m) {
      if (m.coordMode === 'latlon') {
        if (m.lat == null || m.lon == null) return false;
        parsed.rows[i][m.lat] = lat.toFixed(7);
        parsed.rows[i][m.lon] = lon.toFixed(7);
        return true;
      }
      var col = m.coordMode === 'combined' ? m.combined
              : m.coordMode === 'usk' ? m.usk : m.mgrs;
      if (col == null) return false;
      var was = String(parsed.rows[i][col] == null ? '' : parsed.rows[i][col]);
      if (m.coordMode === 'usk') {
        parsed.rows[i][col] = geo.formatAll(lat, lon, S.settings).usk;
      } else if (/^\s*POINT/i.test(was)) {
        /* Сім знаків, а не шість: на шести округлення з’їдає останній метр, і
           вписаний квадрат вертався на одиницю меншим. */
        parsed.rows[i][col] = 'POINT (' + lon.toFixed(7) + ' ' + lat.toFixed(7) + ')';
      } else {
        parsed.rows[i][col] = geo.formatMgrs(lat, lon, S.settings.mgrsPrecision);
      }
      return true;
    }

    /* Поки маркер тягнуть - лише числа в рядку; розбирати файл на кожен
       піксель руху нема потреби. */
    function liveCoord(i, ll) {
      var sync = rowSync[i];
      if (sync) sync.live(ll.lat, ll.lng);
    }

    /** Відпустили маркер - координата лягає у файл. */
    function commitCoord(i, ll) {
      var m = currentMapping();
      if (!writeCoord(i, ll.lat, ll.lng, m)) return;
      rowState[i] = parseRow(i, m);
      var sync = rowSync[i];
      if (sync) sync.paint();
      renderInfo();
    }

    /** Веде таблицю до рядка, на маркер якого клікнули. */
    function goToRow(i) {
      var want = Math.floor(i / PAGE_SIZE) + 1;
      if (want !== page) { page = want; renderTable(); }
      var tr = tableWrap.querySelector('tr[data-row="' + i + '"]');
      if (!tr) return;
      tr.scrollIntoView({ block: 'center' });
      tr.classList.add('preview-row--hot');
      setTimeout(function () { tr.classList.remove('preview-row--hot'); }, 1200);
    }

    /* Правка клітинки не перебудовує таблицю: оператор друкує, і вузол під
       курсором має лишитися тим самим. Перераховуються тільки змінені рядки,
       і з паузою - розбір на кожну натиснуту клавішу нічого не додає. */
    var dirty = Object.create(null), repaint = Object.create(null), dirtyTimer = null;
    function queueRow(i, paint) {
      dirty[i] = true;
      repaint[i] = paint;
      clearTimeout(dirtyTimer);
      dirtyTimer = setTimeout(function () {
        var m = currentMapping();
        Object.keys(dirty).forEach(function (k) {
          var idx = +k;
          rowState[idx] = parseRow(idx, m);
          if (repaint[idx]) repaint[idx]();
        });
        dirty = Object.create(null);
        renderInfo();
        if (category === 'poi') refreshPlaceMsg();
        renderMap(false);
      }, 300);
    }

    function cellInput(i, col, placeholder, clean) {
      if (col == null) {
        return el('span', { class: 'preview-none', text: '–',
                            title: 'Колонку не обрано – нема куди записати' });
      }
      var v = parsed.rows[i][col];
      /* Населений пункт показуємо без підпису, який ставить Дельта: колонка,
         де в кожному рядку стоїть «населений пункт: …», читається як стовпчик
         однакових слів. Імпорт однаково зніме підпис, а вписане руками так і
         лишиться назвою. */
      var inp = el('input', { class: 'input input--cell', type: 'text',
                              value: v == null ? ''
                                : (clean ? parsers.cleanSettlement(v) : String(v)),
                              placeholder: placeholder || '' });
      inp.addEventListener('input', function () {
        parsed.rows[i][col] = inp.value;
      });
      return inp;
    }

    function renderTable() {
      ui.clear(tableWrap);
      ui.clear(pager);
      rowSync = Object.create(null);
      var total = parsed.rows.length;
      var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (page > pages) page = pages;
      if (page < 1) page = 1;
      var from = (page - 1) * PAGE_SIZE;
      var to = Math.min(total, from + PAGE_SIZE);

      var m = currentMapping();
      var coordCols = m.coordMode === 'latlon' ? [m.lat, m.lon]
        : [m.coordMode === 'combined' ? m.combined
           : m.coordMode === 'usk' ? m.usk : m.mgrs];

      var tbl = el('table', { class: 'table preview-table' });
      tbl.appendChild(el('thead', {}, [el('tr', {}, [
        el('th', { scope: 'col', text: '#' }),
        el('th', { scope: 'col', text: 'Назва' }),
        el('th', { scope: 'col', text: 'Населений пункт' }),
        el('th', { scope: 'col', text: 'MGRS' }),
        el('th', { scope: 'col', text: m.coordMode === 'latlon' ? 'Широта й довгота' : 'Як у файлі' }),
        el('th', { scope: 'col', text: '' })
      ])]));
      var tb = el('tbody');

      for (var i = from; i < to; i++) {
        tb.appendChild(buildRow(i, m, coordCols));
      }
      tbl.appendChild(tb);
      tableWrap.appendChild(tbl);

      var prev = el('button', { class: 'btn btn--sm', text: '‹' });
      var next = el('button', { class: 'btn btn--sm', text: '›' });
      prev.disabled = page <= 1;
      next.disabled = page >= pages;
      prev.addEventListener('click', function () { page--; renderTable(); });
      next.addEventListener('click', function () { page++; renderTable(); });
      pager.appendChild(prev);
      pager.appendChild(el('span', { class: 'pager__info',
        text: 'рядки ' + (from + 1) + '–' + to + ' із ' + total +
              (pages > 1 ? ' · стор. ' + page + '/' + pages : '') }));
      pager.appendChild(next);
    }

    function buildRow(i, m, coordCols) {
      var tr = el('tr', { 'data-row': String(i) });

      var coordCell = el('td', { class: 'preview-coord' });
      var rawInputs = [];
      coordCols.forEach(function (col, k) {
        var inp = cellInput(i, col, k === 0 && coordCols.length > 1 ? 'широта'
                                  : coordCols.length > 1 ? 'довгота' : '');
        if (inp.tagName === 'INPUT') {
          rawInputs.push(inp);
          inp.addEventListener('input', function () { queueRow(i, paint); });
        }
        coordCell.appendChild(inp);
      });

      /* MGRS теж поле, а не підпис: квадрат читають уголос і звіряють із
         повідомленням, і виправляти його зручніше саме в такому вигляді.
         Введене сюди лягає назад у колонку координат - у тому форматі, у
         якому вона живе, - і рядок перераховується, як від будь-якої іншої
         правки. */
      var mgrsInp = el('input', { class: 'input input--cell input--mgrs', type: 'text',
                                  placeholder: 'MGRS', spellcheck: 'false' });
      var reason = el('span', { class: 'preview-reason' });
      mgrsInp.addEventListener('input', function () {
        var c = geo.parseCoordString(mgrsInp.value, S.settings);
        var okNow = !!(c && geo.isValidLatLon(c.lat, c.lon));
        mgrsInp.classList.toggle('input--bad', !okNow && mgrsInp.value.trim() !== '');
        if (!okNow) return;
        if (!writeCoord(i, c.lat, c.lon, currentMapping())) return;
        queueRow(i, paint);
      });

      function setLive(lat, lon) {
        var all = geo.formatAll(lat, lon, S.settings);
        if (document.activeElement !== mgrsInp) mgrsInp.value = all.mgrs;
        mgrsInp.title = all.dd;
      }

      function paint() {
        var st = rowState[i] || {};
        if (st.point) {
          setLive(st.point.lat, st.point.lon);
          mgrsInp.classList.remove('input--bad');
          reason.textContent = '';
          tr.classList.remove('preview-row--bad');
        } else {
          if (document.activeElement !== mgrsInp) mgrsInp.value = '';
          reason.textContent = st.reason || 'не розпізнано';
          tr.classList.add('preview-row--bad');
        }
        /* Поля вихідних координат ідуть слідом за правкою MGRS і за
           перетягуванням маркера - але не під курсором: поле, у яке зараз
           друкують, переписувати не можна. */
        rawInputs.forEach(function (inp, k) {
          if (document.activeElement === inp) return;
          var col = coordCols[k];
          if (col == null) return;
          var v = parsed.rows[i][col];
          inp.value = v == null ? '' : String(v);
        });
      }

      rowSync[i] = { paint: paint, live: setLive };

      var nameInp = cellInput(i, m.name, 'назва');
      if (nameInp.tagName === 'INPUT') {
        nameInp.addEventListener('input', function () { queueRow(i, paint); });
      }
      var placeInp = cellInput(i, m.settlement, 'населений пункт', true);
      if (placeInp.tagName === 'INPUT') {
        placeInp.addEventListener('input', function () { queueRow(i, paint); });
      }

      var go = el('button', { class: 'btn btn--icon btn--sm', type: 'button',
                              title: 'Показати на мапі', html: ui.icon('target', 14) });
      go.addEventListener('click', function () {
        var st = rowState[i];
        if (!st || !st.point || !miniMap) return;
        miniMap.setView([st.point.lat, st.point.lon], 14);
      });

      tr.appendChild(el('td', { class: 'preview-num', text: String(i + 1) }));
      tr.appendChild(el('td', {}, [nameInp]));
      tr.appendChild(el('td', {}, [placeInp]));
      tr.appendChild(el('td', { class: 'preview-mgrs' }, [mgrsInp, reason]));
      tr.appendChild(coordCell);
      tr.appendChild(el('td', {}, [go]));
      paint();
      return tr;
    }

    function refreshPreview() {
      var mode = modeSel.value;
      fLat.style.display = fLon.style.display = mode === 'latlon' ? '' : 'none';
      fCombined.style.display = mode === 'latlon' ? 'none' : '';

      parseAll();
      renderInfo();
      if (category === 'poi') refreshPlaceMsg();
      renderTable();
      renderMap(true);
    }

    [modeSel, selLat, selLon, selCombined, selName, selDesc, selTime, selId, selSettlement]
      .forEach(function (n) { n.addEventListener('change', refreshPreview); });

    var m = ui.modal({
      eyebrow: 'Імпорт · ' + meta.fileName,
      title: 'Зіставлення колонок',
      body: body,
      footer: [cancelBtn, okBtn],
      dismissable: false
    });
    cancelBtn.addEventListener('click', m.close);
    okBtn.addEventListener('click', function () {
      var mp = currentMapping();
      m.close();
      var p2 = progressOverlay('Розбір файла «' + meta.fileName + '»');
      parsers.rowsToPointsAsync(parsed.headers, parsed.rows, mp, S.settings, p2.update)
        .then(function (res) {
          p2.done();
          return finishImport(category, meta, rawBytes, res.points, res.skipped, res.duplicates, {
            source: 'CSV', delimiter: parsed.delimiter, encoding: encoding,
            mapping: mp, csvErrors: parsed.errors
          }, impOpts);
        })
        .catch(function (err) { p2.done(); fail('Розбір CSV не вдався', err); });
    });
    refreshPreview();
    return null;
  }

  /* ---------------------------------------------------------------- *
   * Persisting an import
   * ---------------------------------------------------------------- */
  function finishImport(category, meta, rawBytes, points, skipped, duplicates, extra, opts) {
    if (!points.length) {
      throw new Error('У файлі немає жодної придатної координати. ' +
        'Відкрийте його й перевірте колонку з координатами.');
    }
    /* Хеш рахується з сирих байтів файла, тож упізнає його таким, яким його
       передали, незалежно від того, як його потім декодували чи розпакували.
       Ним же впізнається повторне завантаження того самого вивантаження. */
    /* Назва населеного пункту - це те, завдяки чому доповідь каже, ДЕ саме
       точка під загрозою. Якщо її немає у файлі, а довідник її знає, питати
       про це окремою кнопкою немає сенсу: відповідь уже є. Колонку з файла
       не чіпаємо - вона авторитетніша за найближчого сусіда. */
    if (category === 'poi') autoSettlements(points);
    var o = Object.assign({}, opts, { again: {
      meta: meta, bytes: rawBytes, points: points, skipped: skipped,
      duplicates: duplicates, extra: extra || {}, opts: opts } });
    return store.sha256Hex(rawBytes).then(function (hash) {
      if (category === 'poi') {
        /* «Переглянути» – функція, і в запис бази вона йти не може:
           IndexedDB клонує значення, і функція в `meta` валила весь імпорт
           через DataCloneError. Живе вона в памяті сторінки, як і в категоріях
           ворога. */
        return savePoi(meta, hash, points, skipped, duplicates, extra, o);
      }
      return saveFile(category, meta, hash, points, skipped, duplicates, extra, o);
    });
  }

  /**
   * Заповнити порожні населені пункти з довідника. Повертає, скільком точкам
   * це вдалося.
   *
   * Радіус той самий, що й у кнопці ручного визначення: 15 км - відстань, на
   * якій найближче село ще щось каже про місце, а далі вже називає район.
   */
  var AUTO_PLACE_RADIUS = 15000;

  function autoSettlements(points) {
    if (!EA.gazetteer.count()) return 0;
    var n = 0;
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (p.settlement && String(p.settlement).trim()) continue;
      if (!geo.isValidLatLon(p.lat, p.lon)) continue;
      var r = EA.gazetteer.resolve(p.lat, p.lon, AUTO_PLACE_RADIUS);
      if (r) { p.settlement = r.label; n++; }
    }
    return n;
  }

  /* ================================================================== *
   * Довідник населених пунктів
   *
   * Лежить у базі браузера, категорія `places`, щонайбільше двома записами:
   * перелік з OpenStreetMap (`packed`) і свій файл оператора (`own`). У роботі
   * свій, доки він є. Перелік завантажується один раз: на першому запуску або
   * коли його забракло. Запит завжди той самий (`gazetteer.query()`), тож про
   * район роботи не каже нічого. У режимах без мережі - лише кнопкою.
   * ================================================================== */
  var placesRead = null;            // база читається раз
  var placesJob = null;             // завантаження, яке вже йде
  var placesEpoch = 0;              // міняється із замком сесії
  var placesFailedAt = 0;
  var osmPlaces = null, ownPlaces = null;

  function netAllowed() {
    return !!S.settings.privacyAccepted && (S.settings.mapMode || C.DEFAULTS.mapMode) === 'online';
  }

  function usePlaces() {
    if (ownPlaces) EA.gazetteer.load(ownPlaces.entries, ownPlaces.meta);
    else if (osmPlaces) EA.gazetteer.loadOsm(osmPlaces);
    else EA.gazetteer.clear();
    ui.routes.render();
  }

  function readPlaces() {
    if (!placesRead) {
      var at = placesEpoch;
      placesRead = store.getFiles('places').then(function (rows) {
        if (at !== placesEpoch) return;
        rows.forEach(function (r) {
          if (r.own) ownPlaces = ownPlaces || r;
          else osmPlaces = osmPlaces || r;
        });
        usePlaces();
      }).catch(function (err) { placesRead = null; throw err; });
    }
    return placesRead;
  }

  function savePlaces(rec) {
    return store.putFile(rec, 0).catch(function (err) {
      /* Довідник уже в памʼяті й працює, але завтра його не буде. */
      ui.toast.simple('warn', 'Довідник не збережено в базу', err && err.message);
    });
  }

  function fetchPlaces() {
    if (placesJob) return placesJob;
    var at = placesEpoch;
    var job = ui.routes.askOsm(EA.gazetteer.query(), 150000, true).then(function (text) {
      var got = EA.gazetteer.pack(text);
      /* Відповідь після замка лягла б у базу відкритим текстом. */
      if (at !== placesEpoch) throw new Error('сесію замкнено');
      var rec = { category: 'places', fileName: 'OpenStreetMap', packed: got.packed, full: true,
                  pointCount: got.count, osmDate: new Date().toISOString().slice(0, 10), importedAt: Date.now() };
      if (osmPlaces && osmPlaces.id != null) rec.id = osmPlaces.id;
      osmPlaces = rec;
      if (!ownPlaces) usePlaces();
      return savePlaces(rec);
    }).then(fillWaiting);
    function end() { if (placesJob === job) placesJob = null; }
    placesJob = job;
    job.then(end, function () { placesFailedAt = Date.now(); end(); });
    return job;
  }

  /**
   * Довідник у роботу: з бази, а немає там - з мережі. Віддає кількість назв.
   * `force` - натиск оператора: він діє і в режимах без мережі.
   */
  function ensurePlaces(force) {
    return readPlaces().then(function () {
      if (EA.gazetteer.count()) {
        /* Перелік із набору, збереженого до 2.2.0, знає лише кілька районів. */
        var partial = !ownPlaces && osmPlaces && !osmPlaces.full;
        if (partial && netAllowed() && Date.now() - placesFailedAt >= 60000) {
          return fetchPlaces().catch(function () {});
        }
        return fillWaiting();
      }
      if (!force && (!netAllowed() || Date.now() - placesFailedAt < 60000)) return null;
      return fetchPlaces();
    }).then(function () { return EA.gazetteer.count(); });
  }

  /** Те саме, коли відповіді ніхто не чекає: без довідника застосунок працює. */
  function warmPlaces() {
    ensurePlaces().catch(function (err) {
      console.warn('[EA] довідник населених пунктів:', err && err.message);
    });
  }

  /** Точки, додані до появи довідника, дістають назви, щойно він є. */
  function fillWaiting() {
    var wait = store.sets('poi').filter(function (r) { return r.placesWait; });
    if (!wait.length || !EA.gazetteer.count()) return null;
    return Promise.all(wait.map(function (r) {
      autoSettlements(r.points);
      var rec = Object.assign({}, r);
      delete rec.placesWait;
      return store.putPoi(rec);
    })).then(reloadAll).then(function () { runMatching(false); });
  }

  /** Свій файл замість переліку з OpenStreetMap. */
  function setOwnPlaces(entries, meta) {
    var rec = { category: 'places', own: true, fileName: meta.fileName || 'довідник',
                entries: entries, meta: meta, pointCount: entries.length, importedAt: Date.now() };
    if (ownPlaces && ownPlaces.id != null) rec.id = ownPlaces.id;
    ownPlaces = rec;
    usePlaces();
    return savePlaces(rec).then(fillWaiting);
  }

  /** Повернутися до переліку з OpenStreetMap; немає його в базі - завантажити. */
  function dropOwnPlaces() {
    var was = ownPlaces;
    return (osmPlaces ? Promise.resolve(null) : fetchPlaces()).then(function () {
      if (!was) return null;
      ownPlaces = null;
      usePlaces();
      return was.id != null ? store.deleteFile(was.id) : null;
    });
  }

  /** Довідник із набору даних: він заміняє поточний, як і решта набору. */
  function restorePlaces(g) {
    var meta = g.meta || {};
    var list = EA.bundle.places({ gazetteer: g }).filter(function (e) {
      return e && e.name && geo.isValidLatLon(e.lat, e.lon);
    }).map(function (e) {
      return { name: String(e.name), kind: String(e.kind || 'other'), lat: e.lat, lon: e.lon };
    });
    if (!list.length) return Promise.resolve(null);
    return readPlaces().then(function () {
      if (!meta.bundled) return setOwnPlaces(list, { fileName: String(meta.fileName || 'довідник'), importedAt: Date.now() });
      var date = /^\d{4}-\d\d-\d\d$/.test(meta.date || '') ? meta.date : '';
      var job = null;
      var full = meta.full === true;
      if (!osmPlaces || (full && !osmPlaces.full) ||
          (full === !!osmPlaces.full && date > (osmPlaces.osmDate || ''))) {
        var packed = EA.gazetteer.packEntries(list);
        var rec = { category: 'places', fileName: 'OpenStreetMap', packed: packed, full: full,
                    pointCount: packed.split(';').length, osmDate: date, importedAt: Date.now() };
        if (osmPlaces && osmPlaces.id != null) rec.id = osmPlaces.id;
        osmPlaces = rec;
        job = savePlaces(rec);
      }
      return Promise.resolve(job).then(dropOwnPlaces).then(usePlaces).then(warmPlaces);
    });
  }

  function forgetPlaces() {
    placesEpoch++;
    placesRead = placesJob = osmPlaces = ownPlaces = null;
    EA.gazetteer.clear();
  }

  function nPlaces(n) {
    return n.toLocaleString('uk-UA') + ' ' +
      EA.report.plural(n, 'населений пункт', 'населені пункти', 'населених пунктів');
  }
  /** Що зараз із довідником - одним рядком. */
  function placesState() {
    var n = EA.gazetteer.count(), m = EA.gazetteer.info();
    if (ownPlaces) return 'Свій довідник «' + ownPlaces.fileName + '»: ' + nPlaces(n);
    if (placesJob) return 'Завантажую довідник';
    if (!n) return 'Ще не завантажено';
    return nPlaces(n) + (m && m.date ? ', дані на ' + m.date : '');
  }
  /** Кнопка завантаження: підпис і дія. `paint` перемальовує місце, де вона стоїть. */
  function placesAction(paint) {
    var label = ownPlaces ? 'Повернути перелік OpenStreetMap' : osmPlaces ? 'Оновити' : 'Завантажити';
    return { label: label, run: function () {
      var job = ownPlaces ? dropOwnPlaces() : fetchPlaces();
      paint();
      job.then(function () { paint(); }, function (err) {
        paint();
        ui.toast.simple('err', 'Довідник не завантажено', err.message + '.');
      });
    } };
  }

  /* ================================================================== *
   * Підсумок додавання
   *
   * Квитанція стоїть там, де була дія - у зоні додавання, а не в стопці
   * повідомлень над мапою. Доповідь відповідає на питання ·що зараз
   * поруч·, а квитанція - на питання ·чи прочиталось те, що я дав·;
   * друге стосується поля, у яке вставляли.
   *
   * У журнал вона пишеться однаково (`ui.toast.note`): історія має
   * лишатись тією самою, де б повідомлення не стояло на екрані.
   * ================================================================== */

  /** Що можна скасувати зараз: один останній імпорт. */
  var lastImport = null;

  function clearSummary() {
    var host = $('#addSummary');
    if (host) ui.clear(host);
    lastImport = null;
  }

  /**
   * Знімок категорії перед записом.
   *
   * Підрізання видаляє записи з бази насправді, тож «Скасувати» має
   * чим їх повернути. Без цього скасування прибирало б новий набір,
   * але не вертало того, що він витіснив, - тобто не скасовувало б.
   */
  function snapshotCategory(cat) {
    return store.sets(cat).map(function (r) { return r; });
  }

  /** Повернути категорію до знімка. */
  function undoImport(quiet) {
    var li = lastImport;
    if (!li) return Promise.resolve();
    clearSummary();
    var have = {};
    store.sets(li.cat).forEach(function (r) { have[r.id] = r; });
    var chain = Promise.resolve();
    /* Спершу геть новий, тоді назад те, що він витіснив: зворотний
       порядок відразу витіснив би повернуте тією самою межею. */
    if (li.id != null && have[li.id]) {
      chain = chain.then(function () { return store.deleteFile(li.id); });
    }
    li.before.forEach(function (rec) {
      if (have[rec.id]) return;
      chain = chain.then(function () {
        var copy = Object.assign({}, rec);
        return store.putFile(copy, 0);
      });
    });
    return chain.then(reloadAll).then(function () {
      if (quiet) return;
      runMatching(null);
      var back = li.before[0];
      var where = li.cat === 'poi' ? 'Мої точки' : C.CATEGORIES[li.cat].label;
      addNotice('info', back
        ? 'Скасовано. У категорії «' + where + '» знову ' +
            EA.report.quoted(back.fileName) + '.'
        : 'Скасовано. Категорія «' + where + '» порожня.');
    });
  }

  /* ---------------------------------------------------------------- *
   * Відповіді зони додавання
   *
   * Усе, що стосується щойно доданого, стоїть під тим самим полем.
   * Підтвердження зникає за 5 с, решта лишається: помилка, яка зникла сама,
   * - це помилка, про яку не дізналися.
   * ---------------------------------------------------------------- */
  var noteTimer = null;
  var NOTE_MS = 5000;

  /**
   * `o.head` - жирний початок, `o.text` - решта, `o.acts` - кнопки,
   * `o.skipped` - пропущені рядки, `o.where` - вузол замість `head`.
   */
  function showNote(kind, o) {
    var host = $('#addSummary');
    if (!host) return null;
    clearTimeout(noteTimer);
    ui.clear(host);
    var box = el('div', { class: 'add-note', 'data-kind': kind });
    var p = el('p', { class: 'add-note__text' });
    if (o.where) p.appendChild(o.where);
    if (o.head) p.appendChild(el('strong', { text: o.head + ' ' }));
    p.appendChild(document.createTextNode(o.text || ''));
    box.appendChild(p);
    if (o.hits) {
      box.appendChild(el('p', { class: 'add-note__hits', 'data-danger': String(!!o.hits.danger),
                                text: o.hits.text }));
    }
    if (o.skipped && o.skipped.length) {
      /* Чому саме пропущено - це те, що правлять, тож стоїть поруч,
         а не в журналі. */
      var det = el('details', { class: 'add-note__why' });
      det.appendChild(el('summary', { text: 'Чому пропущено (' + o.skipped.length + ')' }));
      det.appendChild(el('ul', {}, o.skipped.slice(0, 50).map(function (sk) {
        return el('li', { text: 'рядок ' + sk.line + ': ' + sk.reason });
      })));
      box.appendChild(det);
    }
    if (o.acts && o.acts.length) box.appendChild(el('div', { class: 'add-note__acts' }, o.acts));
    host.appendChild(box);

    var fades = kind === 'ok' || kind === 'info' || o.fades;
    if (fades) {
      /* Таймер стоїть, доки на підсумку курсор або фокус: «Скасувати» не
         має зникати з-під руки. */
      var arm = function () {
        clearTimeout(noteTimer);
        noteTimer = setTimeout(function () {
          if (box.contains(document.activeElement) || box.matches(':hover')) { arm(); return; }
          box.remove();
        }, NOTE_MS);
      };
      arm();
      /* Поле може бути згорнуте разом із панеллю: тоді підтвердження видно
         в кутку мапи, а не ніде. */
      if (!box.offsetParent) ui.toast.simple(kind === 'warn' ? 'info' : 'ok', o.head ? o.head.replace(/\.$/, '') : 'Дані додано',
        (o.hits ? o.hits.text + ' ' : '') + (o.text || ''), { log: false });
    } else revealAdd();
    return box;
  }

  /** Питання й помилка мають бути видні, навіть якщо панель згорнуто. */
  function revealAdd() {
    if (paneMode !== 'situation') setPane('situation');
    if (innerWidth <= 860) { if (sheet !== 'add') openSheet('add'); }
    else if (leftFolded()) foldLeft(false, true);
    var host = $('#addSummary');
    if (host) host.scrollIntoView({ block: 'nearest' });
  }

  function smallBtn(text, run) {
    var b = el('button', { class: 'btn btn--sm', type: 'button', text: text });
    b.addEventListener('click', run);
    return b;
  }

  /** Короткий рядок у зоні додавання, із записом у журнал. */
  function addNotice(kind, text, extra) {
    ui.toast.note(kind === 'err' ? 'err' : kind === 'warn' ? 'warn' : 'ok', 'Додавання даних', text);
    return showNote(kind || 'info', { text: text, acts: extra });
  }

  /** «Файл не додано»: причина, що зробити й що з попередніми даними. */
  function addError(name, why, category) {
    EA.bus.emit('source-done', { ok: false });
    ui.toast.note('err', 'Файл не додано', name + '. ' + why);
    return showNote('err', { head: 'Файл не додано.',
      text: name + '. ' + why + ' Попередні дані лишилися без змін.',
      acts: [smallBtn('Обрати інший файл', function () { pickFile(category || 'auto'); })] });
  }

  /**
   * Підсумок: куди додано, скільки, і дві дії – переглянути й скасувати.
   *
   * Категорію названо вголос, і тут же її міняють: файл власних обʼєктів, що
   * ліг в обізнаність ворога, ззовні виглядає точно так само й мовчки дає
   * нуль збігів.
   */
  function importSummaryToast(meta, points, skipped, duplicates, note, kind, category) {
    var where = categoryLabel(category);
    var hits = hitVerdict(category, lastImport ? [lastImport.id] : []);
    var line = EA.report.nObjects(points.length) + ', пропущено ' + skipped.length +
               (duplicates ? ', повторів відкинуто: ' + duplicates : '') +
               (note ? '. ' + note : '');
    ui.toast.note('ok', 'Додано в «' + where + '»', meta.fileName + ': ' + line + '. ' + hits.text);

    var acts = hits.danger ? [smallBtn('Показати загрози', showThreats)] : [];
    /* «Переглянути» є завжди, навіть коли діалог не спитав: файл, у який
       не можна зазирнути, доводиться брати на віру. */
    if (lastImport && lastImport.review) {
      acts.push(smallBtn('Переглянути', function () { lastImport.review(); }));
    }
    if (lastImport && lastImport.id != null) {
      acts.push(smallBtn('Скасувати', function () { undoImport(); }));
    }
    showNote('ok', { where: whereSelect(category), text: line, hits: hits, acts: acts,
                     skipped: skipped.length ? skipped : null });
  }

  /**
   * Скільки збігів саме в цих наборах - словами.
   *
   * Файл дають заради цієї відповіді, тож її має і новий файл, і повторний.
   * Нуль, причина нуля й «не пораховано» - три різні відповіді.
   */
  function hitVerdict(cat, ids) {
    var why = whyNotJudged();
    if (!ourPoints().length || (cat === 'poi' && why)) {
      return { text: 'Загрози не пораховано. ' + (why || '') };
    }
    var n = 0, objects = 0, near = null;
    function add(count, threatened, m) {
      n += count;
      objects += threatened;
      if (m && (!near || m.dist < near.dist)) near = m;
    }
    if (cat === 'poi') {
      if (rowSkipped('poi')) return { text: 'Ці точки зараз не перевіряються.' };
      var mine = S.matchResult.byPoi.filter(function (e) {
        return e.matches.length && ids.indexOf(e.poi.__setId) >= 0;
      });
      mine.forEach(function (e) { add(0, 1, e.matches[0]); });
      n = EA.matcher.markersOf(mine).total;
    } else {
      ids.forEach(function (id) {
        var st = (S.setStats || {})[cat + ':' + id];
        if (st) add(st.matches, st.threatened, st.near);
      });
    }
    var text = n
      ? 'Маркерів поруч: ' + n + ', під загрозою ' + EA.report.nObjects(objects) +
        (anonOn() ? '' : ', найближчий: ' + distWords(near)) + '.'
      : 'Маркерів поруч немає' + (anonOn() ? '.' : ' у радіусі ' + S.settings.radius + ' м.');
    if (cat !== 'poi') {
      var areas = S.settings.matchAreas ? 0 : heldSets(cat).reduce(function (k, rec) {
        return ids.indexOf(rec.id) < 0 ? k : k + (rec.points || []).filter(function (p) {
          return p.geom && p.geom.kind === 'area';
        }).length;
      }, 0);
      if (areas) text += ' Полігони (' + areas + ') не рахуються.';
      if (rowSkipped(cat)) text += ' Перевірку цього джерела вимкнено, тож у загрозах цього немає.';
    }
    return { text: text, danger: n > 0 };
  }

  /** «Додано в [категорія]» - категорія списком, бо її можна змінити. */
  function whereSelect(category) {
    var again = lastImport && lastImport.again;
    var sel = el('select', { class: 'select add-note__where', 'aria-label': 'Категорія доданого' });
    ['poi'].concat(CATS).forEach(function (c) {
      /* Мої точки беруться лише з CSV: карта ними не буває. */
      if (c === 'poi' && c !== category && again && /^KM/.test(again.extra.source || '')) return;
      sel.appendChild(el('option', { value: c, text: rowTitle(c), selected: c === category || null }));
    });
    sel.value = category;
    sel.disabled = !again;
    sel.addEventListener('change', function () {
      var to = sel.value;
      undoImport(true).then(function () {
        return finishImport(to, again.meta, again.bytes, again.points, again.skipped,
                            again.duplicates, again.extra, again.opts);
      }).catch(function (err) { fail('Категорію не змінено', err); });
    });
    return el('span', { class: 'add-note__head' }, [el('strong', { text: 'Додано в ' }), sel]);
  }

  /**
   * Is this exact set already held?
   *
   * The hash is taken over the file's raw bytes, so it answers the question
   * the operator actually has: is this the same export I already loaded? A
   * repeated link, a file dragged in twice, the same map read again an hour
   * later with nothing changed on it - all of them used to add another set
   * and push a real one off the end of the category.
   *
   * The same NAME with different content is not a duplicate: every daily
   * export from the same source is called the same thing, and refusing it
   * would refuse the work.
   */
  function duplicateSet(category, hash, fileName) {
    /* Лише набори, з якими працюють: файл, що лежить у базі прихованим,
       треба зробити поточним, а не назвати копією. */
    var list = heldSets(category);
    if (!hash) return null;
    for (var i = 0; i < list.length; i++) {
      var h = list[i].hash || '';
      /* Карта, розкладена по шарах, лишає в кожному наборі хеш файла плюс
         назву шару: без цієї перевірки те саме вивантаження, вставлене
         вдруге, додало б ще пʼять наборів і витиснуло справжні. */
      if (h === hash || h.indexOf(hash + ':') === 0) {
        return { rec: list[i], no: i + 1, sameName: list[i].fileName === fileName,
                 layers: h !== hash };
      }
    }
    return null;
  }

  function duplicateToast(category, dup, fileName) {
    lastImport = null;
    var ids = dup.layers
      ? heldSets(category).filter(function (r) {
          return (r.hash || '').split(':')[0] === dup.rec.hash.split(':')[0];
        }).map(function (r) { return r.id; })
      : [dup.rec.id];
    var hits = hitVerdict(category, ids);
    var text = EA.report.quoted(fileName) + ', ' + categoryLabel(category).toLowerCase() +
               '. Другої копії не створено.';
    ui.toast.note('warn', 'Цей файл уже додано', text + ' ' + hits.text);
    showNote('warn', { head: 'Цей файл уже додано.', text: text, hits: hits, fades: true,
      acts: [smallBtn('Показати загрози', showThreats)] });
  }

  /** Права панель перед очима, фокус - на першому рядку. */
  function showThreats() {
    if (innerWidth <= 860) showPane('threats');
    else if (rightFolded()) foldRight(false, true);
    focusOn('#threatList button') || focusOn('#btnReport');
  }

  /**
   * Which set leaves when every slot is taken.
   *
   * Not simply the oldest: a set that still produces matches is the reason
   * the category is kept at all, and an export from a week ago that still has
   * our people standing inside it is worth more than a fresh one that touches
   * nothing. So the oldest set WITHOUT matches goes first; only when every
   * set has matches does the oldest of them go - and then the operator is
   * told, because that is a loss, not housekeeping.
   */
  function chooseVictim(cat, keep) {
    var list = store.sets(cat);
    if (list.length < keep) return null;
    var oldestFirst = list.slice().reverse();
    var stats = S.setStats || {};
    for (var i = 0; i < oldestFirst.length; i++) {
      var st = stats[cat + ':' + oldestFirst[i].id];
      if (!st || !st.matches) return { rec: oldestFirst[i], withMatches: false, stat: null };
    }
    return { rec: oldestFirst[0], withMatches: true, stat: stats[cat + ':' + oldestFirst[0].id] };
  }

  function saveFile(category, meta, hash, points, skipped, duplicates, extra, opts) {
    if (demoOn) {
      return reloadAll().then(function () {
        return saveFile(category, meta, hash, points, skipped, duplicates, extra, opts);
      });
    }
    var o = opts || {};
    var dup = duplicateSet(category, hash, meta.fileName);
    if (dup) {
      duplicateToast(category, dup, meta.fileName);
      /* Нічого не додано - але питання поставлено, і відповідь на нього є.
         Оператор вставив посилання, щоб дізнатися, що зараз поруч із нами;
         «такий набір уже завантажено» каже лише, чому в базі не побільшало,
         і лишити його єдиною відповіддю означало б змусити людину тиснути
         «Перевірити» після кожного повторного посилання. Тож доповідь
         складається, і саме ця категорія йде згори. */
      EA.bus.emit('source-done', { ok: true, category: category, duplicate: true });
      return Promise.resolve(null);
    }
    var record = {
      category: category,
      fileName: meta.fileName,
      sourceUrl: meta.sourceUrl || null,
      fileSize: meta.fileSize,
      fileType: meta.fileType,
      sourceTime: meta.sourceTime,
      importedAt: Date.now(),
      pointCount: points.length,
      hash: hash,
      skippedCount: skipped.length,
      duplicateCount: duplicates,
      meta: extra || {},
      points: points
    };
    var prev = store.activeRecord(category);
    var keep = keepLimit();
    var held = store.sets(category).length;
    /* Знімок до запису: підрізання видаляє записи насправді, і без копії
       «Скасувати» прибрало б новий набір, але не повернуло того, що
       він витіснив, - тобто не скасувало б. */
    var before = snapshotCategory(category);

    var summary = null;
    var go = function () {
      var victim = keep > 1 ? chooseVictim(category, keep) : null;
      var room = victim ? store.deleteFile(victim.rec.id) : Promise.resolve(null);
      return room.then(function () {
        /* Місце вже звільнено за змістом, а не за віком, тож автоматичне
           підрізання тут нічого робити не має. */
        return store.putFile(record, victim ? 0 : keep);
      }).then(function () {
        lastImport = { cat: category, id: record.id, before: before,
                       review: o.review || null, again: o.again || null };
        var note = keep === 1
          ? (prev ? 'Замість ' + EA.report.quoted(prev.fileName) + '.' : null)
          : 'Набір 1 з ' + Math.min(held + 1, keep) + '.' +
            (victim ? ' Прибрано найстаріший: ' + EA.report.quoted(victim.rec.fileName) + '.' : '');
        summary = function () {
          importSummaryToast(meta, points, skipped, duplicates, note, 'ok', category);
        };
        /* Втрата набору, у якому були збіги, - це новина, а не прибирання:
           про неї кажуть окремо й називають, що саме пішло. */
        if (victim && victim.withMatches) {
          var lost = victim.stat ? victim.stat.matches : 0;
          ui.toast.simple('warn', 'Прибрано набір із загрозами',
            'Прибрано набір ' + EA.report.quoted(victim.rec.fileName) + ': у ньому ' +
            EA.report.plural(lost, 'був ', 'було ', 'було ') + EA.report.nMatches(lost) +
            ' поруч із вами. Щоб зберігати більше, змініть межу в налаштуваннях.');
        }
        return reloadAll();
      }).then(function () {
        runMatching(null);
        /* Після зіставлення: підсумок каже, скільки у файлі збігів. */
        summary();
        /* Поле швидкого джерела дізнається, що робота скінчилася, звідси:
           шлях від вставленого посилання до запису в базі асинхронний, і поле
           інакше лишалося б із текстом і підказкою «читаю карту…». */
        EA.bus.emit('source-done', { ok: true, category: category, points: points });
      });
    };

    /* Шари одного файла - одна порція даних, і лягають вони одним набором.
       Застосунок питав, чи вважати їх окремими наборами, і питав на кожному
       імпорті карти; відповідь при цьому завжди була та сама, бо шари
       прийшли разом.

       Заміна теж не питає: вставлене посилання чи обраний файл - це вже
       розпорядження «працюй із цим», і діалог «замінити джерело?» стояв
       рівно між ним і роботою. Що саме замінено, каже тост після імпорту. */
    return go();
  }

  /**
   * A set of our own points.
   *
   * Importing a second CSV **adds** to what is held rather than replacing it:
   * a unit works from several lists - one per element, one that arrived by
   * radio, one someone typed - and the old behaviour made the operator merge
   * them in a spreadsheet before the application would look at them. Nothing
   * is ever pruned here: an enemy feed goes stale, our own objects do not.
   */
  function savePoi(meta, hash, points, skipped, duplicates, extra, opts) {
    if (demoOn) {
      return reloadAll().then(function () {
        return savePoi(meta, hash, points, skipped, duplicates, extra, opts);
      });
    }
    var dup = duplicateSet('poi', hash, meta.fileName);
    if (dup) {
      duplicateToast('poi', dup, meta.fileName);
      /* Те саме й для власних точок: набір не змінився, а відповідь
         «що зараз поруч» оператор усе одно просив. */
      EA.bus.emit('source-done', { ok: true, category: 'poi', duplicate: true });
      return Promise.resolve(null);
    }
    var had = store.sets('poi').length;
    var adds = setsOn();
    var before = snapshotCategory('poi');
    var kept = EA.matcher.carryCombat((S.poi && S.poi.points) || [], points);
    var write = function () {
      var blind = !EA.gazetteer.count();
      if (!blind) autoSettlements(points);
      return store.putPoi({
        placesWait: blind || undefined,
        fileName: meta.fileName, fileSize: meta.fileSize, fileType: meta.fileType,
        importedAt: Date.now(), pointCount: points.length, hash: hash,
        meta: extra || {}, points: points
      }, keepLimit());
    };
    /* Імпорт не питає - ні тут, ні в категоріях ворога. Обраний файл і є
       розпорядженням «працюй із цим», а що саме сталося з попереднім,
       каже тост після імпорту: «замінено» чи «додано до наявних». */
    return write().then(function (rec) {
      lastImport = { cat: 'poi', id: rec && rec.id != null ? rec.id : null,
                     before: before, review: (opts && opts.review) || null,
                     again: (opts && opts.again) || null };
      return reloadAll();
    }).then(function () {
      runMatching(null);
      importSummaryToast(meta, points, skipped, duplicates,
        [(adds && had) ? 'Додано до наявних, набір ' + (had + 1) + '.'
                       : (had ? 'Замість попередніх точок.' : ''),
         kept ? 'Стан боєздатності збережено, точок: ' + kept + '.' : '']
          .filter(Boolean).join(' ') || null, 'ok', 'poi');
      /* Довідника ще немає: назви стануть самі, щойно він завантажиться. */
      if (EA.gazetteer.count()) offerSettlements(true);
      else ensurePlaces().then(function (n) { if (!n) offerSettlements(true); },
                               function () { offerSettlements(true); });
      EA.bus.emit('source-done', { ok: true, category: 'poi', points: points });
    });
  }

  /* ================================================================== *
   * Loading state from the database
   * ================================================================== */
  function reloadAll() {
    var all = ['poi'].concat(CATS);
    var jobs = all.map(function (cat) { return store.getFiles(cat); });
    return Promise.all(jobs).then(function (res) {
      all.forEach(function (cat, i) {
        var list = res[i] || [];
        /* Every point carries the name of the file it came from, so a report
           can cite it, and the number of its set, so a marker can say which
           export put it there. Number 1 is the freshest; the number is left
           off when the category holds a single set, because then it answers a
           question nobody has. */
        list.forEach(function (rec, k) {
          (rec.points || []).forEach(function (p) {
            p.__sourceFile = rec.fileName;
            p.__setNo = list.length > 1 ? k + 1 : null;
            p.__setId = rec.id;
          });
        });
        S.files[cat] = list;
      });
      /* Точки інтересу теж набори - друга CSV доповнює перелік, а не стирає
         його. Решта застосунку працює з ними як з одним набором, тож тут
         вони зводяться в один вигляд, а самі набори лишаються в S.files. */
      S.poi = store.poiView(liveSets('poi'));
      /* У щойно перечитаній базі прикладу немає. */
      demoOn = false;
      paintDemoNote();
      renderAll();
    });
  }

  /* ================================================================== *
   * Matching
   * ================================================================== */
  /**
   * Recompute every layer (the map shows them all), but report on one source:
   * `announce` is the category just imported or explicitly re-matched, or a
   * falsy value when nothing is to be announced.
   */
  /**
   * What each set, on its own, costs us.
   *
   * The headline matching answers "what is the situation", and it honours the
   * category's scope - so sets behind the freshest contribute nothing to it.
   * The sets themselves still need an answer to "what do YOU give us": the
   * card shows it, and the rule that decides which set leaves when the slots
   * are full depends on it. So every set of every category is matched once
   * more, scope aside; a few thousand points cost a few milliseconds.
   */
  function computeSetStats(pois, radius) {
    var out = Object.create(null);
    if (!pois.length) return out;
    CATS.forEach(function (cat) {
      /* Набір, якого застосунок не показує, не має й числа: інакше в картці
         з'являються збіги, яких доповідь не називає. */
      var list = heldSets(cat);
      if (!list.length) return;
      var pts = [];
      list.forEach(function (rec) {
        (rec.points || []).forEach(function (pt) { pts.push(pt); });
      });
      /* Той самий відбір, що й у самому зіставленні: інакше картка набору
         показує збіги, яких доповідь не називає. */
      pts = matchable(pts);
      if (!pts.length) return;
      var layer = {};
      layer[cat] = pts;
      var res = EA.matcher.match(pois, layer, radius);
      var counted = new Set();
      res.byPoi.forEach(function (e) {
        var seen = Object.create(null);
        e.matches.forEach(function (m) {
          var id = m.point.__setId;
          if (id == null) return;
          var k = cat + ':' + id;
          if (!out[k]) out[k] = { matches: 0, threatened: 0, near: m };
          if (m.dist < out[k].near.dist) out[k].near = m;
          if (!counted.has(m.point)) { counted.add(m.point); out[k].matches++; }
          if (!seen[k]) { seen[k] = 1; out[k].threatened++; }
        });
      });
    });
    return out;
  }

  /**
   * Те з набору, що бере участь у зіставленні.
   *
   * Полігон накриває все, що в ньому лежить, і одна ділянка на квадратний
   * кілометр робить «під загрозою» цілий район - збіги є, а новини в них
   * немає. Важливо знати, що поряд із МАРШРУТОМ і з ТОЧКОЮ с/п, а не те, що
   * вони десь у районі; тож полігони типово не рахуються, і вимикач стоїть
   * у «Аналізі».
   *
   * Відсіваються ділянки з ОБОХ боків - і ворожі, і наші. Район, намальований
   * у точках інтересу, дає ту саму нечитабельну відповідь, з якого боку на
   * нього не дивись.
   *
   * Фільтр стоїть ТУТ, а не в `pointsFor()`: на мапі полігони лишаються в
   * обох станах. Вимикається рахунок, а не показ - інакше оператор не знає,
   * що ділянка взагалі є.
   */
  function matchable(points) {
    if (S.settings.matchAreas) return points;
    return points.filter(function (p) {
      return !(p.geom && p.geom.kind === 'area' && p.geom.path && p.geom.path.length > 1);
    });
  }

  /**
   * Наш бік зіставлення: те, про що питають «що з ворожого поруч».
   *
   * Одне джерело на всі місця, які це питання ставлять - і доповідь після
   * імпорту, і перехід за координатою. Доти координата рахувалася лише по
   * точках інтересу: маршрут, що проходить за десять метрів від введеної
   * позначки, відповіді не давав, хоча те саме зіставлення в доповіді про
   * нього казало.
   */
  /** Чи є наш бік узагалі - поза прапорцями, які його вимикають. */
  function haveOurs() {
    if (S.poi && S.poi.points && S.poi.points.length) return true;
    var rts = (S.settings.routes || []);
    for (var i = 0; i < rts.length; i++) {
      if (EA.routes.path(rts[i]).length) return true;
    }
    return false;
  }

  /** Точки без ліній, відкритих маршрутами: обʼєкт має бути один. */
  function ownLayer(pois) {
    var taken = EA.routes.openedLines(pois, S.settings.routes);
    return taken.size ? pois.filter(function (p) { return !taken.has(p); }) : pois;
  }

  function ourPoints() {
    var pois = (S.poi && S.poi.points) || [];
    var routePts = (ui.routes && ui.routes.matchPoints) ? ui.routes.matchPoints() : [];
    pois = ownLayer(pois);
    /* Два боки зіставлення, два вимикачі в заголовках розділів. Вимкнений
       бік не рахується, але з мапи не зникає: оператор має бачити, що саме
       він вимкнув. */
    var off = rowSkipped('poi');
    return (off ? [] : pois.filter(function (p) { return !EA.matcher.isUnfit(p); })).concat(routePts);
  }

  /** Скільки точок не перевіряється, бо вони не боєздатні. */
  function unfitCount() {
    return ((S.poi && S.poi.points) || []).filter(EA.matcher.isUnfit).length;
  }

  /** Боєздатна точка, не боєздатна чи не вказано. Лягає в базу одразу. */
  function setCombat(point, value) {
    if (value) point.combat = value; else delete point.combat;
    var rec = (S.files.poi || []).filter(function (r) { return r.id === point.__setId; })[0];
    runMatching(false);
    if (!rec || rec.__demo) return;
    store.putPoi(rec).catch(function (err) {
      ui.toast.simple('err', 'Стан точки не збережено', err && err.message);
    });
  }

  function runMatching(announce) {
    var pois = S.poi ? S.poi.points : [];
    /* Маршрути руху йдуть у зіставлення нарівні з точками інтересу: це така
       сама наша позначка, тільки лінійна, і питання до неї те саме - що
       з ворожого лежить близько. Окремого матчера вони не мають і не
       потребують: `asPoint()` віддає їх у тій формі, яку матчер уже знає.
       На мапу вони при цьому не йдуть - їх малює власний шар, де їхні
       позначки тягають мишкою. */
    var mine = ourPoints();
    /* Two different questions, two different sets of points: what is MATCHED
       is what the category's own switch asks for, and what is DRAWN is every
       set it holds - the older ones faded, with their number on the marker.
       A map that hides what it is not counting would leave the operator
       wondering where last week's minefield went. */
    var layers = {};
    CATS.forEach(function (cat) { layers[cat] = matchable(pointsFor(cat, false)); });
    /* Наші ділянки так само поза рахунком: питання стоїть про маршрут і про
       точку с/п, а не про район, у якому вони лежать. */
    var matchPois = matchable(mine);
    if (!mine.length) {
      S.matchResult = null;
      S.setStats = Object.create(null);
      /* Точки інтересу лишаються на мапі, навіть коли їх не рахують.
         Вимкнений прапорець каже «не перевіряти», а не «прибрати»: частина
         цих точок - орієнтири самого маршруту, і зникла позначка забирає
         ту саму картинку, по якій маршрут і ведуть. Вимикається рахунок, а
         не показ - так само, як із полігонами. */
      ui.map.setPoints('poi', ownLayer(pois));
      CATS.forEach(function (cat) { ui.map.setPoints(cat, pointsFor(cat, true)); });
      ui.map.setMatches(null, S.settings);
      renderMatchSummary();
      renderSetsLead();
      renderDataRows();
      renderThreats();
      refreshState();
      ui.routes.refreshHits();
      return;
    }
    S.matchResult = EA.matcher.match(matchPois, layers, S.settings.radius);
    S.matchedAt = Date.now();
    S.setStats = computeSetStats(matchPois, S.settings.radius);

    ui.map.setPoints('poi', ownLayer(pois));
    CATS.forEach(function (cat) { ui.map.setPoints(cat, pointsFor(cat, true)); });
    ui.map.setMatches(S.matchResult, S.settings);

    renderMatchSummary();
    // The category panels carry their own counts.
    renderSetsLead();
    renderDataRows();
    renderThreats();
    refreshState();
    ui.routes.refreshHits();

    /* Доповідь на екрані - твердження про поточний радіус, тож
       відкрите вікно доповіді й жива доповідь за координатою
       перераховуються на місці, а нових повідомлень не з'являється. */
    refreshBriefDialog();
    refreshLiveProbe();
  }

  /* Anonymising is not only about words. The map beside the message shows
     exactly what the words stop saying - where the points are, how far the
     markers stand, which circle each one sits in - so the layers that draw
     that go off with the wording and come back with it. Enemy layers stay:
     they are what the message is about.

     One switch for every brief that has an anonymous form: two of them would
     each remember their own "what was visible before" and put back a picture
     the other had already changed. */
  var HIDDEN_WHEN_ANON = ['circles', 'links'];
  function setAnonLayers(on) {
    /* Точки інтересу гасить сама мапа: маршрут із того самого файла
       лишається, він у анонімній формі на місці. */
    ui.map.setOwnPointsHidden(on);
    applyMapLayers();
  }

  /* Вікно доповіді відкрите - перерахуємо текст у ньому. Доповідь -
     твердження про поточний радіус, і радіус міняють, дивлячись на неї. */
  var briefRefresh = null;
  function refreshBriefDialog() {
    if (briefRefresh) briefRefresh();
  }

  /* ================================================================== *
   * Settlement names for points of interest
   *
   * The application carries no list of settlements. A name is either present
   * in the imported file, typed in here, or taken from a settlement file the
   * operator supplies. Everything below runs on this device.
   * ================================================================== */

  /** Offered after a POI import when some points have no settlement. */
  function offerSettlements(auto) {
    if (!S.poi || !S.poi.points.length) return;
    var cov = EA.gazetteer.coverage(S.poi.points);
    if (!cov.missing) return;
    if (auto) {
      ui.toast.simple('info', 'Населений пункт не вказано',
        'У ' + cov.missing + ' із ' + cov.total + ' точок інтересу немає населеного пункту. ' +
        'У короткій доповіді вони будуть без прив\'язки до населеного пункту.',
        {
          actions: [{
            label: 'Заповнити', primary: true,
            onClick: function (n) { n.remove(); openPoiEditor({ onlyMissing: true }); }
          }]
        });
      return;
    }
    openPoiEditor();
  }

  /**
   * Видалити рядок даних цілком: свої точки або категорію ворога.
   *
   * Вікно називає збіги, які зникнуть зі списку. Порожній список після
   * видалення читається як «чисто», і сказати, що це не так, треба до
   * натиску, а не після.
   */
  function confirmDropRow(key) {
    var sets = store.sets(key);
    if (!sets.length) return;
    var own = key === 'poi';
    var plural = EA.report.plural;
    var total = sets.reduce(function (n, r) { return n + (r.pointCount || 0); }, 0);
    var files = sets.map(function (r) { return EA.report.quoted(r.fileName); }).join(', ');
    var rows = EA.report.threatRows(ownMatches(own), { type: own ? null : key, anon: anonOn() });
    var hits = own ? EA.matcher.markersOf((ownMatches(own) || { byPoi: [] }).byPoi).total
      : ((S.matchResult && S.matchResult.byType[key]) || {}).markers || 0;
    var name = rowTitle(key), low = name.charAt(0).toLowerCase() + name.slice(1);
    var what = own ? ['загрози', 'її'] : [C.CATEGORIES[key].ofLabel,
      { awareness: 'її', planned: 'їх', mining: 'його' }[key]];

    ui.confirmDialog({
      title: 'Видалити «' + name + '»?',
      message: EA.report.nObjects(total) + ' з ' +
        plural(sets.length, 'файла ', 'файлів ', 'файлів ') + files + ' ' +
        plural(total, 'зникне', 'зникнуть', 'зникнуть') + ' із цього пристрою. ' +
        plural(sets.length, 'Сам файл на диску лишиться.', 'Самі файли на диску лишаться.',
                            'Самі файли на диску лишаться.'),
      extra: !hits ? null : warnBox('Зі списку загроз ' +
        plural(hits, 'зникне ', 'зникнуть ', 'зникнуть ') + EA.report.nMatches(hits), [
        el('ul', { class: 'warn-box__list' }, rows.slice(0, 6).map(function (r) {
          return el('li', { text: r.name + (anonOn() ? '' : ' – ' +
            (r.inside ? 'у межах' : r.crossing ? 'перетин' : r.dist + ' м')) });
        }).concat(rows.length > 6 ? el('li', { text: 'і ще ' + (rows.length - 6) }) : [])),
        el('p', { class: 'hint', text: 'Це не означає, що ' + what[0] + ' там немає: застосунок ' +
                                       'просто перестане ' + what[1] + ' перевіряти.' })
      ]),
      confirmLabel: 'Видалити ' + low, danger: true
    }).then(function (yes) {
      if (!yes) return;
      return (own ? store.clearPoi() : store.clearCategory(key)).then(function () {
        lastImport = null;
        clearSummary();
        return reloadAll();
      }).then(function () {
        runMatching(false);
        ui.toast.simple('ok', 'Видалено', name + '.');
      });
    }).catch(function (err) { fail('Не видалено', err); });
  }

  /** Збіги без маршрутів: видалення точок їх не зачіпає. */
  function ownMatches(own) {
    if (!own || !S.matchResult) return S.matchResult;
    return Object.assign({}, S.matchResult, {
      byPoi: (S.matchResult.byPoi || []).filter(function (e) { return !e.poi.__route; })
    });
  }

  /**
   * Редактор точок інтересу.
   *
   * Правиться копія: доки не натиснуто «Зберегти зміни», у точках не міняється
   * нічого, і закрити без збереження справді означає нічого не змінити.
   */
  function openPoiEditor(opts) {
    if (demoOn || !S.poi || !S.poi.points.length) {
      ui.toast.simple('warn', 'Точок ще немає', 'Спершу додайте файл зі своїми точками.');
      return;
    }
    var PAGE = 7;
    var filled = function (v) { return !!(v && String(v).trim()); };
    var mgrs = function (p) { return geo.formatMgrs(p.lat, p.lon, 5); };
    var rows = S.poi.points.map(function (p) {
      return { p: p, name: p.name || '', place: p.settlement || '', coord: mgrs(p), was: mgrs(p) };
    });
    var removed = 0, page = 1, tab = 'points', saved = false;

    function changed(r) {
      return !r.p || r.name.trim() !== (r.p.name || '') || r.coord.trim() !== r.was ||
             r.place.trim() !== (r.p.settlement || '');
    }
    function changes() { return rows.filter(changed).length + removed; }
    function parse(v) { return geo.parseCoordString(v.trim(), S.settings); }
    function problem(r) {
      if (!r.name.trim()) return 'Впишіть назву.';
      if (r.coord.trim() !== r.was && !parse(r.coord)) {
        return 'Це не координата. Приклад: 37U CQ 26250 85845 або 49.50, 36.60.';
      }
      return null;
    }

    /* ---- вкладка «Точки» ------------------------------------------------ */
    var addName = el('input', { class: 'input', type: 'text', placeholder: 'Назва', 'aria-label': 'Назва' });
    var addCoord = el('input', { class: 'input', type: 'text', placeholder: 'MGRS, WGS84 або УСК-2000',
                                 'aria-label': 'Координата' });
    var addPlace = el('input', { class: 'input', type: 'text', placeholder: 'Населений пункт, якщо відомий',
                                 'aria-label': 'Населений пункт' });
    var addErr = el('p', { class: 'field__err', role: 'alert' });
    var addBtn = el('button', { class: 'btn', type: 'button' }, [
      el('span', { html: ui.icon('plus', 16) }), el('span', { text: 'Додати точку' })
    ]);
    function addPoint() {
      var r = { p: null, name: addName.value, place: addPlace.value, coord: addCoord.value, was: '' };
      var bad = problem(r) || (parse(r.coord) ? null : 'Впишіть координату.');
      addErr.textContent = bad || '';
      if (bad) { (r.name.trim() ? addCoord : addName).focus(); return; }
      r.coord = mgrs(parse(r.coord));
      r.at = parse(addCoord.value);
      r.typed = r.coord;
      rows.push(r);
      addName.value = addCoord.value = addPlace.value = '';
      find.value = '';
      only.checked = false;
      page = Math.ceil(rows.length / PAGE);
      paintTable();
      addName.focus();
    }
    addBtn.addEventListener('click', addPoint);
    [addName, addCoord, addPlace].forEach(function (n) {
      n.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') addPoint(); });
    });

    var find = el('input', { class: 'input', type: 'search', 'aria-label': 'Знайти точку',
                             placeholder: 'Знайти за назвою або населеним пунктом' });
    find.addEventListener('input', function () { page = 1; paintTable(); });
    var only = el('input', { type: 'checkbox' });
    only.checked = !!(opts && opts.onlyMissing);
    only.addEventListener('change', function () { page = 1; paintTable(); });
    var onlyText = el('span');
    var total = el('span', { class: 'poi-ed__total', role: 'status' });
    var table = el('div', { class: 'poi-ed__rows' });
    var pager = el('div', { class: 'poi-ed__pager' });

    var pointsPane = el('div', { class: 'stack' }, [
      el('div', { class: 'poi-ed__new' }, [
        el('strong', { text: 'Нова точка' }),
        el('div', { class: 'poi-ed__add' }, [addName, addCoord, addPlace, addBtn]), addErr
      ]),
      el('div', { class: 'poi-ed__bar' }, [
        find, el('label', { class: 'poi-ed__only' }, [only, onlyText]), total
      ]),
      table, pager
    ]);

    function shown() {
      var q = find.value.trim().toLowerCase();
      return rows.filter(function (r) {
        return (!only.checked || !filled(r.place)) &&
               (!q || (r.name + ' ' + r.place).toLowerCase().indexOf(q) >= 0);
      });
    }

    function cell(r, key, label, o) {
      var inp = el('input', { class: 'input' + (o && o.cls ? ' ' + o.cls : ''), type: 'text',
                              value: r[key], 'aria-label': label + ': ' + (r.name || 'без назви') });
      if (o && o.off) { inp.disabled = true; inp.title = o.off; }
      return el('div', { class: 'poi-ed__cell' }, [
        el('span', { class: 'poi-ed__lbl', 'aria-hidden': 'true', text: label }), inp
      ]);
    }

    function paintTable() {
      ui.clear(table);
      ui.clear(pager);
      var list = shown();
      var pages = Math.max(1, Math.ceil(list.length / PAGE));
      page = Math.min(page, pages);
      var from = (page - 1) * PAGE;
      total.textContent = EA.report.nObjects(list.length);
      if (list.length) {
        table.appendChild(el('div', { class: 'poi-ed__row poi-ed__row--head', 'aria-hidden': 'true' },
          ['Назва', 'Населений пункт', 'Координата, MGRS', ''].map(function (t) {
            return el('span', { text: t });
          })));
      } else {
        table.appendChild(el('p', { class: 'hint', text: only.checked && !find.value.trim()
          ? 'Усі точки мають населений пункт.' : 'Нічого не знайдено.' }));
      }
      list.slice(from, from + PAGE).forEach(function (r) {
        var err = el('p', { class: 'field__err', role: 'alert' });
        var cells = [
          cell(r, 'name', 'Назва', { cls: 'poi-ed__name' }),
          cell(r, 'place', 'Населений пункт'),
          cell(r, 'coord', 'Координата, MGRS', { cls: 'mono', off: r.p && r.p.geom
            ? 'Це лінія або ділянка: одної координати в неї немає' : null })
        ];
        ['name', 'place', 'coord'].forEach(function (k, i) {
          var inp = $('input', cells[i]);
          inp.addEventListener('input', function () { r[k] = inp.value; paintFoot(); });
          inp.addEventListener('change', function () {
            var bad = problem(r);
            err.textContent = bad || '';
            row.dataset.bad = bad ? (r.name.trim() ? 'coord' : 'name') : '';
          });
        });
        var del = el('button', { class: 'btn btn--icon', type: 'button', html: ui.icon('trash', 16),
                                 title: 'Видалити точку', 'aria-label': 'Видалити точку ' + r.name });
        del.addEventListener('click', function () {
          if (r.p) removed++;
          rows.splice(rows.indexOf(r), 1);
          paintTable();
          ($('.btn--icon', table) || find).focus();
        });
        var bad = problem(r);
        err.textContent = bad || '';
        var row = el('div', { class: 'poi-ed__row', 'data-bad': bad ? (r.name.trim() ? 'coord' : 'name') : '' },
                     cells.concat(del, err));
        table.appendChild(row);
      });

      if (pages > 1) {
        var step = function (icon, label, d, off) {
          var b = el('button', { class: 'btn btn--icon', type: 'button', html: ui.icon(icon, 16),
                                 'aria-label': label, title: label, 'data-key': label });
          b.disabled = off;
          b.addEventListener('click', function () {
            page += d;
            paintTable();
            var same = $('[data-key="' + label + '"]', pager);
            if (same.disabled) same = $('button:not(:disabled)', pager);
            same.focus();
          });
          return b;
        };
        pager.appendChild(el('span', { role: 'status', text: (from + 1) + '–' +
          Math.min(from + PAGE, list.length) + ' із ' + list.length }));
        pager.appendChild(step('chevron-left', 'Попередні', -1, page <= 1));
        pager.appendChild(step('chevron', 'Наступні', 1, page >= pages));
      }
      paintFoot();
    }

    /* ---- вкладка «Довідник» --------------------------------------------- */
    var gazPane = el('div', { class: 'stack' });
    var limit = 15000;
    var gazPicker = el('input', { type: 'file', accept: '.csv,.kml,.kmz,.txt', hidden: true });
    gazPicker.addEventListener('change', function () {
      var f = gazPicker.files && gazPicker.files[0];
      if (!f) return;
      loadGazetteerFile(f).then(function (n) {
        paintGaz();
        ui.toast.simple('ok', 'Довідник завантажено', f.name + ': ' + nPlaces(n) + '.');
      }).catch(function (err) { fail('Довідник не завантажено', err); });
    });

    function paintGaz(result) {
      ui.clear(gazPane);
      var n = EA.gazetteer.count(), own = !!ownPlaces;
      var act = placesAction(function () { if (gazPane.isConnected) paintGaz(); });
      gazPane.appendChild(el('div', { class: 'poi-ed__new' }, [
        el('strong', { role: 'status', text: placesState() }),
        el('p', { class: 'hint', text: own ? 'Він замінив перелік з OpenStreetMap.'
          : 'Уся Україна. За її межами довідник мовчить: назву впишіть самі або завантажте свій перелік.' })
      ]));
      var rad = el('input', { class: 'input input--num', type: 'number', min: 100, max: 50000,
                              step: 100, value: String(limit) });
      rad.addEventListener('change', function () {
        limit = Math.max(100, Math.min(50000, Math.round(+rad.value) || 15000));
        rad.value = String(limit);
      });
      [
        actionRow('Заповнити порожні населені пункти',
          'У межах радіуса пошуку. Уже вписані назви не змінюються', 'Заповнити порожні', fillEmpty,
          { disabled: !n }),
        setRow('Радіус пошуку, м',
          'Найближчий населений пункт далі за цю відстань не підставляється', rad, { key: 'gaz-radius' }),
        actionRow('Свій довідник', 'CSV або KML із назвами й координатами. Замінить перелік з OpenStreetMap',
          'Вибрати файл', function () { gazPicker.value = ''; gazPicker.click(); }),
        actionRow('Вивантажити поточний', 'Той самий CSV можна виправити й завантажити назад',
          'Вивантажити', saveGazetteer, { icon: 'download', disabled: !n }),
        actionRow('Перелік з OpenStreetMap', own ? 'Свій довідник буде прибрано'
          : 'Завантажується один раз і лежить у цьому браузері. Про ваші точки в запиті нічого немає',
          act.label, act.run, { disabled: !!placesJob })
      ].forEach(function (r) { gazPane.appendChild(r); });
      gazPane.appendChild(el('p', { class: 'hint', role: 'status', text: result ||
        'Пошук іде на цьому пристрої, координати нікуди не надсилаються.' }));
      gazPane.appendChild(gazPicker);
    }

    function fillEmpty() {
      var got = 0, missed = 0;
      rows.forEach(function (r) {
        if (filled(r.place)) return;
        var at = r.coord.trim() === r.was ? r.p : parse(r.coord);
        var hit = at && EA.gazetteer.resolve(at.lat, at.lon, limit);
        if (hit) { r.place = hit.label; got++; } else missed++;
      });
      paintTable();
      paintGaz('Заповнено ' + got + ', не знайдено в межах ' + limit + ' м: ' + missed + '.');
      $('.set-row .btn', gazPane).focus();
    }

    /* ---- вікно ---------------------------------------------------------- */
    var tabs = el('div', { class: 'poi-ed__tabs', role: 'group', 'aria-label': 'Розділ' });
    [['points', 'Точки'], ['gaz', 'Довідник населених пунктів']].forEach(function (t) {
      var b = el('button', { class: 'tabs__tab', type: 'button', text: t[1], 'data-tab': t[0] });
      b.addEventListener('click', function () { showTab(t[0]); });
      tabs.appendChild(b);
    });
    var state = el('span', { class: 'poi-ed__state', role: 'status' });
    var cancel = el('button', { class: 'btn', type: 'button', text: 'Скасувати' });
    var save = el('button', { class: 'btn btn--primary', type: 'button', text: 'Зберегти зміни' });
    var done = el('button', { class: 'btn btn--primary', type: 'button', text: 'Готово' });

    function paintFoot() {
      var n = changes();
      onlyText.textContent = 'Лише без населеного пункту: ' +
        rows.filter(function (r) { return !filled(r.place); }).length;
      state.textContent = n ? 'Незбережених змін: ' + n : 'Змін поки немає';
      save.disabled = !n;
    }
    function showTab(key) {
      tab = key;
      Array.prototype.forEach.call(tabs.children, function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.tab === key));
      });
      pointsPane.hidden = key !== 'points';
      gazPane.hidden = key !== 'gaz';
      cancel.hidden = save.hidden = key !== 'points';
      done.hidden = key !== 'gaz';
    }

    paintTable();
    paintGaz();
    showTab(tab);
    var names = store.sets('poi').map(function (r) { return r.fileName; });
    var editor = ui.modal({
      title: 'Точки інтересу', sub: names.join(', '), width: 'min(65rem, 100%)',
      body: el('div', { class: 'poi-ed' }, [tabs, pointsPane, gazPane]),
      footer: [state, cancel, save, done], focus: find,
      mayClose: function () {
        var n = changes();
        if (saved || !n) return true;
        return ui.confirmDialog({
          title: 'Закрити без збереження?',
          message: 'Зміни в ' + n + ' ' + EA.report.plural(n, 'точці', 'точках', 'точках') +
                   ' буде втрачено.',
          cancelLabel: 'Повернутися', confirmLabel: 'Закрити без збереження', danger: true, icon: null
        });
      }
    });
    cancel.addEventListener('click', editor.ask);
    /* Заповнені з довідника назви ще не збережено: «Готово» веде туди, де їх
       видно й де стоїть кнопка збереження. */
    done.addEventListener('click', function () {
      if (changes()) { showTab('points'); save.focus(); } else editor.close();
    });
    save.addEventListener('click', function () {
      var bad = rows.filter(problem)[0];
      if (bad) {
        find.value = '';
        only.checked = false;
        page = Math.floor(rows.indexOf(bad) / PAGE) + 1;
        paintTable();
        var at = $('[data-bad="name"], [data-bad="coord"]', table);
        if (at) $$('input', at)[at.dataset.bad === 'name' ? 0 : 2].focus();
        return;
      }
      if (!rows.length) {
        ui.toast.simple('warn', 'Не збережено', 'Щоб прибрати всі точки, виберіть «Видалити» ' +
                        'в меню «Мої точки».', { log: false });
        return;
      }
      save.disabled = true;
      savePoiEdits(rows).then(function () {
        saved = true;
        editor.close();
        ui.toast.simple('ok', 'Точки збережено', EA.report.nObjects(rows.length) + '.');
      }).catch(function (err) { save.disabled = false; fail('Точки не збережено', err); });
    });
  }

  /**
   * Розкласти відредаговане назад по наборах.
   *
   * Точка, додана руками, набору не має й лягає в найсвіжіший. Набір, з якого
   * прибрали все, видаляється: порожній запис нічого не означає.
   */
  function savePoiEdits(rows) {
    var sets = store.sets('poi');
    if (!sets.length) return Promise.reject(new Error('Точок у сховищі вже немає.'));
    var byId = new Map();
    sets.forEach(function (r) { byId.set(r.id, []); });
    rows.forEach(function (r) {
      var next = Object.assign(r.p ? {} : { id: null, desc: '', time: null,
        extra: { 'Додано вручну': EA.report.fmtTs(Date.now()) } }, r.p || {}, {
        name: r.name.trim(), settlement: r.place.trim() || null
      });
      if (r.coord.trim() !== r.was) {
        /* Щойно вписану координату беремо такою, якою її вписали, а не
           округленою до метра в полі таблиці. */
        var at = r.at && r.coord === r.typed ? r.at : geo.parseCoordString(r.coord.trim(), S.settings);
        next.lat = at.lat;
        next.lon = at.lon;
        next.srcFormat = at.format;
        next.srcPrecision = at.precision || null;
      }
      byId.get(byId.has(next.__setId) ? next.__setId : sets[0].id).push(next);
    });
    return Promise.all(sets.map(function (r) {
      var pts = byId.get(r.id);
      if (!pts.length) return store.deleteFile(r.id);
      /* Назви щойно переглянув оператор: самі вони більше не підставляються. */
      return store.putPoi(Object.assign({}, r, { points: pts, pointCount: pts.length, placesWait: undefined }));
    })).then(reloadAll).then(function () { runMatching(false); });
  }

  /**
   * Довідник віддається тим самим CSV, який приймає назад імпорт: правити
   * перелік зручно в таблиці, і другий редактор тут нічого б не додав.
   */
  function saveGazetteer() {
    var snap = EA.gazetteer.snapshot();
    if (!snap) return;
    var out = [['name', 'type', 'lat', 'lon']];
    snap.entries.forEach(function (e) {
      out.push([e.name, e.kind || 'other', e.lat.toFixed(5), e.lon.toFixed(5)]);
    });
    ui.download('довідник населених пунктів.csv', out.map(function (r) {
      return r.map(EA.report.csvEscape).join(',');
    }).join('\r\n'), 'text/csv;charset=utf-8');
  }

  /** Read a settlement file the operator picked and keep it in the base. */
  function loadGazetteerFile(file) {
    return readFileBytes(file).then(function (bytes) {
      if (/\.kmz$/i.test(file.name) || EA.zip.isZip(bytes)) {
        return EA.zip.extractKml(bytes).then(function (found) {
          return { text: decodeText(found.bytes).text, kml: true };
        });
      }
      var dec = decodeText(bytes);
      return { text: dec.text, kml: looksLikeKml(file.name, dec.text) };
    }).then(function (step) {
      var pts;
      if (step.kml) {
        pts = parsers.parseKML(step.text).points;
      } else {
        var parsed = parsers.parseCSV(step.text);
        var mapping = parsers.guessMapping(parsed.headers, parsed.rows, S.settings);
        if (!mapping.coordMode) {
          throw new Error('У довіднику «' + file.name + '» не знайдено колонки з координатами.');
        }
        pts = parsers.rowsToPoints(parsed.headers, parsed.rows, mapping, S.settings).points;
      }
      if (!pts.length) throw new Error('Довідник «' + file.name + '» не містить прохідних записів.');
      return readPlaces().then(function () {
        return setOwnPlaces(EA.gazetteer.fromPoints(pts, 'type'),
                            { fileName: file.name, importedAt: Date.now(), count: pts.length });
      }).then(function () { return EA.gazetteer.count(); });
    });
  }

  /**
   * Raise the current brief on demand, without re-importing anything.
   *
   * Коли доповідати нема чого, сказати треба, чого саме бракує. Один рядок
   * «завантажте точки інтересу та джерело ворога» називав точки інтересу
   * навіть тоді, коли наш бік був - просто маршрутом: оператор провів
   * маршрут, лишив прапорець, натиснув «Перевірити» й прочитав, що його
   * роботи не існує. Бракує завжди одного з двох боків (або обох), і
   * речення називає рівно той.
   */
  /** Клік по лінії збігу відкриває той самий рядок у списку загроз. */
  function openThreatOf(poi, type) {
    var byType = S.settings.threatGroup !== 'own';
    var row = EA.report.threatRows(S.matchResult, { type: byType ? type : null, sources: sourceInfo() })
      .filter(function (x) { return x.name === poi.name && x.lat === poi.lat && x.lon === poi.lon; })[0];
    if (!row) return;
    if (threatFilter && threatFilter !== type) threatFilter = null;
    delete closedGroups[type];
    if (narrow()) { threatCard(type + '|' + row.key); return; }
    openRow = (byType ? type : '') + '|' + row.key;
    if (rightFolded()) foldRight(false, true);
    renderThreats();
    var n = $('#threatList [data-open="true"]');
    if (n) n.scrollIntoView({ block: 'nearest' });
  }

  var heavyClusterWarned = false;
  /**
   * Turn clustering on or off, persist it, and warn once if switching it off
   * means drawing a very large number of individual markers.
   */
  function setClustering(enabled) {
    return setSetting('clusterEnabled', !!enabled).then(function () {
      ui.map.setClusterEnabled(!!enabled);
      var n = ui.map.visibleCount();
      if (!enabled && n > 2000 && !heavyClusterWarned) {
        heavyClusterWarned = true;
        ui.toast.simple('warn', 'Кластеризацію вимкнено',
          'У видимій області ' + n.toLocaleString('uk-UA') + ' точок – вони малюються ' +
          'окремими маркерами, тож мапа може пригальмовувати. Наблизьте масштаб або ' +
          'увімкніть кластеризацію назад.',
          {
            actions: [{
              label: 'Увімкнути назад', primary: true,
              onClick: function (node) { setClustering(true); node.remove(); }
            }]
          });
      }
      if (enabled) heavyClusterWarned = false;
    });
  }

  /* ================================================================== *
   * Diff
   * ================================================================== */
  var DIFF_KIND = {
    'diff-added':     { label: 'Додано у файлі B',          tag: 'added' },
    'diff-removed':   { label: 'Прибрано (було у файлі A)', tag: 'removed' },
    'diff-changed':   { label: 'Змінено',                   tag: 'changed' },
    'diff-from':      { label: 'Стара позиція',             tag: 'changed' },
    'diff-unchanged': { label: 'Без змін',                  tag: '' }
  };

  /**
   * Toast for a marker on the comparison layer. Shows the point in every
   * coordinate system, primary first, with copy buttons – same as a match
   * toast. Previously this only printed decimal degrees, which is useless
   * when the analyst works in MGRS.
   */
  function diffToast(point, kind) {
    var meta = DIFF_KIND[kind] || { label: 'Порівняння', tag: '' };
    var body = el('div', { class: 'toast__body' });
    body.appendChild(el('div', { class: 'toast__actions' }, [
      el('span', { class: 'tag' + (meta.tag ? ' tag--' + meta.tag : ''), text: meta.label }),
      S.diffMeta ? el('span', { class: 'tag', text: 'B: ' + S.diffMeta.fileB }) : null
    ]));
    body.appendChild(el('div', { class: 'toast__row' }, [
      el('dt', { text: 'ID' }), el('dd', { text: point.id || 'не вказано' })
    ]));
    body.appendChild(el('div', { class: 'toast__row' }, [
      el('dt', { text: 'Час джерела' }), el('dd', { text: point.time || 'не вказано' })
    ]));
    body.appendChild(ui.coordBlock(point.lat, point.lon, S.settings));

    var node = ui.toast.simple('info', point.name || 'Точка', null, {
      actions: [{
        label: 'Показати на мапі', primary: true,
        onClick: function () { ui.map.focus(point.lat, point.lon, 16); }
      }]
    });
    // Insert the detail block above the action row.
    node.insertBefore(body, node.querySelector('.toast__actions'));
    return node;
  }

  /** Drop the comparison result, its map layer and the record selection. */
  function clearDiff() {
    if (!S.diffResult) return;
    var was = S.diffCat;
    S.diffResult = null;
    S.diffMeta = null;
    S.diffCat = null;
    diffSlots.diffA = null;
    diffSlots.diffB = null;
    ui.map.clearDiff();
    renderDataRows();
    renderThreats();
  }

  function runDiff() {
    var A = diffSlots.diffA, B = diffSlots.diffB;
    if (!A || !B) {
      ui.toast.simple('warn', 'Потрібні два набори',
        'Позначте два набори однієї категорії – старіший стане A, новіший B.');
      return;
    }

    S.diffResult = EA.differ.diff(A.points || [], B.points || [], S.settings.diffTolerance);
    S.diffMeta = { fileA: A.fileName, fileB: B.fileName };

    ui.map.setDiff(S.diffResult, S.settings.showUnchanged);
    renderDataRows();
    /* Порівняння читають у правій колонці, а не у вікні поверх неї: вікно
       затуляло мапу, на якій саме й видно, що зсунулося. Деталі - за «Усією
       таблицею», як і в загрозах. */
    renderThreats();

    if (innerWidth <= 860) showPane('threats');
    else if (rightFolded()) foldRight(false, true);
  }

  /* ================================================================== *
   * Rendering – sidebar
   * ================================================================== */
  function renderAll() {
    renderDataRows();
    renderSetsLead();
    renderMatchSummary();
    updateImportHighlight();
    refreshState();
  }

  /**
   * Highlight the first import step that has nothing loaded yet, so the
   * emphasis explains itself instead of being a fixed decoration.
   */
  function updateImportHighlight() {
    var filled = { poi: !!(S.poi && S.poi.pointCount) };
    CATS.forEach(function (c) { filled[c] = !!store.activeRecord(c); });
    var next = ['poi'].concat(CATS).filter(function (k) { return !filled[k]; })[0];
    $$('[data-load]').forEach(function (b) {
      b.classList.toggle('btn--primary', b.dataset.load === next);
    });
    var poiBtn = $('#btnPoi');
    // Once a set is loaded this button is replaced by the set's own card,
    // which carries its own highlighting.
    if (poiBtn) poiBtn.classList.toggle('btn--primary', next === 'poi');
  }

  /**
   * File names in this workflow almost always name their own category. When
   * the name and the chosen destination disagree it is nearly always a misclick,
   * and the cost is silent: the file imports fine and simply produces no
   * matches. So ask, but let the operator overrule - the name is only a hint.
   */
  /* File names in this workflow rarely spell a category out in full: a file
     may be called "планові", "цілі" or "обізнаність" and nothing more. Each
     word on its own is therefore a hint, and the pair is not required. */
  var NAME_HINTS = [
    { re: /обізнан|awareness/i, category: 'awareness' },
    { re: /мінув|мінуван|міну|мін[аиі]\b|mine|minefield/i, category: 'mining' },
    { re: /планов|ціл[ей]?\b|target/i, category: 'planned' },
    { re: /точк[иі]\s*інтерес|\bпоі\b|\bpoi\b/i, category: 'poi' }
  ];
  function categoryLabel(key) {
    if (key === 'poi') return 'Точки інтересу';
    /* Ключ, якого немає в переліку, не має валити імпорт цілком: це підпис
       у повідомленні, а не рішення. */
    return C.CATEGORIES[key] ? C.CATEGORIES[key].label : 'не вказано';
  }

  /**
   * Which of the two sources a map belongs to, decided by its own name.
   *
   * The hints are the same ones that catch a file dropped into the wrong step.
   * A name that says nothing is not guessed at: a source put in the wrong
   * category imports without a single error and simply never produces a
   * match, so the question goes to the operator instead.
   */
  function categoryFromName(name, alsoText, opts) {
    var o = opts || {};
    /* Карта за посиланням точками інтересу не буває, а файл у зоні
       додавання - щонайчастіше саме вони. Звідси `allowPoi`. */
    var ok = function (cat) { return o.allowPoi ? true : cat !== 'poi'; };
    var hint = NAME_HINTS.filter(function (h) { return h.re.test(name || ''); })[0];
    if (hint && ok(hint.category)) return Promise.resolve(hint.category);
    /* Назва карти промовчала - слухаємо текст, у який було загорнуте
       посилання. Він теж написаний оператором і теж про ці дані. */
    if (alsoText) {
      var second = NAME_HINTS.filter(function (h) { return h.re.test(alsoText); })[0];
      if (second && ok(second.category)) return Promise.resolve(second.category);
    }
    return chooseCategory(name, o);
  }

  /* Питання про категорію стоїть під полем, а не вікном: воно про файл,
     який щойно поклали сюди. Нове додавання знімає старе питання. */
  var dropQuestion = null;
  function askWhere(text, head, options) {
    if (dropQuestion) dropQuestion();
    return new Promise(function (resolve) {
      var done = function (v) { dropQuestion = null; resolve(v); };
      dropQuestion = function () { done(null); };
      var box = showNote('ask', { head: head, text: text, acts: options.map(function (o) {
        return smallBtn(o.label, function () { clearSummary(); done(o.value); });
      }) });
      ui.toast.note('warn', head || 'Категорія', text);
      if (!box) { done(null); return; }
      var first = box.querySelector('button');
      if (first) first.focus();
    });
  }

  function chooseCategory(name, opts) {
    var o = opts || {};
    return countInFile(o.file).then(function (n) {
      if (n == null) return null;
      return askWhere(
        (name ? name + '. ' : '') + (n ? EA.report.nObjects(n) + ', координати розпізнано. ' : '') +
          (name ? (o.file ? 'Назва файла' : 'Назва карти') + ' не каже категорії, тож ' +
                  (o.file ? 'він ще не доданий.' : 'її ще не додано.') : ''),
        'Що це за дані?',
        (o.allowPoi ? ['poi'].concat(CATS) : CATS).map(function (c) {
          return { label: rowTitle(c), value: c };
        }));
    });
  }

  /**
   * Скільки обʼєктів у файлі - щоб питання казало, про що воно. `null` -
   * файл не читається зовсім: тоді питати нема про що, і про це вже сказано.
   */
  function countInFile(file) {
    if (!file || file.size > C.FILE_SIZE.warn) return Promise.resolve(0);
    return readFileBytes(file).then(function (bytes) {
      if (!bytes.length) throw new Error('Файл порожній. Перевірте вивантаження й додайте його ще раз.');
      if (/\.kmz$/i.test(file.name) || EA.zip.isZip(bytes)) {
        return EA.zip.extractKml(bytes).then(function (f) { return decodeText(f.bytes).text; });
      }
      return decodeText(bytes).text;
    }).then(function (text) {
      if (looksLikeKml(file.name, text)) return parsers.parseKML(text).points.length;
      var csv = parsers.parseCSV(text);
      var map = parsers.guessMapping(csv.headers, csv.rows, S.settings);
      return parsers.rowsToPointsAsync(csv.headers, csv.rows, map, S.settings, function () {})
        .then(function (r) { return r.points.length; });
    }).catch(function (err) {
      console.error('[EA] Файл не прочитано', err);
      addError(file.name, importTrouble(err));
      return null;
    });
  }

  /** Категорія, у яку справді класти, або null, якщо питання зняли. */
  function confirmCategory(fileName, chosen) {
    /* Немає куди класти - немає й розбіжності, про яку питати. */
    if (chosen !== 'poi' && !C.CATEGORIES[chosen]) return Promise.resolve(chosen);
    var hint = NAME_HINTS.filter(function (h) { return h.re.test(fileName); })[0];
    if (!hint || hint.category === chosen) return Promise.resolve(chosen);
    var by = categoryLabel(hint.category).toLowerCase();
    return askWhere('За назвою це ' + by + ', а ви додаєте в «' + categoryLabel(chosen) + '».', '', [
      { label: 'Додати в «' + categoryLabel(hint.category) + '»', value: hint.category },
      { label: 'Додати в «' + categoryLabel(chosen) + '»', value: chosen }
    ]);
  }

  /**
   * Step 1 of the panel. While nothing is loaded it is a button that opens the
   * file picker directly - a dialog in front of a single obvious action is a
   * click that buys nothing. Once a set exists the button is replaced by the
   * set itself: source file, statistics and the three things that can be done
   * to it, each one action deep.
   */
  /**
   * Our own points, in the first step of the route.
   *
   * They are sets too now, so the step shows the same accordions as a
   * category: a second CSV adds a list rather than replacing the one that is
   * there. What is not the same is the limit - there is none - and the
   * editor, which works across all of them at once: the operator edits the
   * points they have, not the file they came in.
   */
  /* Доки своїх точок немає, рядка даних теж немає - є кнопка на їх
     місці. Зона додавання приймає й їх, але CSV із власними точками
     додають один раз, і шукати для цього зону не має сенсу. */

  /* ================================================================== *
   * Layout: the header situation, the drawer summary strip and the
   * state of the route in the left panel.
   *
   * These render nothing but their own node from the arguments given, so the
   * same numbers can be pushed from any branch without going through state.
   * ================================================================== */

  function nearestOf(r) {
    var best = null;
    (r.byPoi || []).forEach(function (e) {
      if (!e.nearest) return;
      if (!best || e.nearest.dist < best.m.dist) best = { poi: e.poi, m: e.nearest };
    });
    return best;
  }

  /** Нуль метрів називається словом: «0 м» у рядку читається як похибка. */
  function distWords(m) {
    return m.inside ? 'у межах' : m.dist < 1 || m.crossing ? 'перетин' : Math.round(m.dist) + ' м';
  }

  /**
   * Чому оцінювати не було чого - або null, якщо було.
   *
   * Підказка каже, чого бракує **зараз**, а не те саме за будь-якого стану.
   */
  function whyNotJudged() {
    var ours = ourPoints();
    var anyEnemy = CATS.some(function (cat) { return !!store.activeRecord(cat); });
    if (!ours.length && haveOurs()) return 'Ваші точки й маршрути вимкнено з перевірки.';
    if (!ours.length) {
      return anyEnemy
        ? 'Джерело ворога додано, а ваших точок ще немає.'
        : 'Даних ще немає – додайте свої точки й хоча б одне джерело ворога.';
    }
    if (!loadedCats().length) {
      if (anyEnemy) return 'Перевірку даних ворога вимкнено.';
      var n = S.poi && S.poi.pointCount;
      return (n ? 'Точки додано (' + n + ').' : 'Маршрути додано (' + ours.length + ').') +
             ' Додайте джерело ворога.';
    }
    return null;
  }

  /**
   * Числа обстановки в шапці.
   *
   * Число саме каже, що воно означає: нуль збігів - добра новина, і читати її
   * тим самим кольором, що й тривогу, значить змусити вдивлятися в цифру.
   * `key` дає стилям прибирати комірки в порядку важливості.
   */
  function renderHeaderStats(r) {
    var box = $('#headerStats');
    if (!box) return;
    ui.clear(box);
    var why = whyNotJudged();
    if (why || !r) {
      box.appendChild(el('div', { class: 'header__hint', text: why || '' }));
      sayHeader(why || '');
    } else {
      /* Анонімна форма не називає найближчого: метри ставлять нашу точку на
         мапу. Немає збігу - немає й відстані. */
      var best = anonOn() ? null : nearestOf(r);
      var cells = [
        { key: 'radius', val: r.radius + ' м', label: 'радіус' },
        { key: 'total', val: String(r.markers),
          label: EA.report.plural(r.markers, 'маркер', 'маркери', 'маркерів'), lead: true,
          state: r.total ? 'warn' : 'ok' },
        { key: 'threatened', val: r.threatened + ' / ' + r.poiCount,
          label: 'під загрозою', lead: true, state: r.threatened ? 'danger' : 'ok' }
      ];
      if (best) {
        cells.push({ key: 'nearest', val: Math.round(best.m.dist) + ' м', label: 'найближчий' });
      }
      cells.forEach(function (c) {
        var cell = el('div', {
          class: 'header-stat' + (c.lead ? ' header-stat--lead' : ''), 'data-key': c.key
        }, [
          el('div', { class: 'header-stat__val', text: c.val }),
          el('div', { class: 'header-stat__label', text: c.label })
        ]);
        if (c.state) cell.dataset.state = c.state;
        box.appendChild(cell);
      });
      sayHeader(cells.map(function (c) { return c.val + ' ' + c.label; }).join(', '));
    }
    applyPrivacyBadge();
    renderRails();
  }

  var sayTimer = null;
  function sayHeader(text) {
    clearTimeout(sayTimer);
    sayTimer = setTimeout(function () {
      var live = $('#headerLive');
      if (live && live.textContent !== text) live.textContent = text;
    }, 600);
  }

  /* ================================================================== *
   * Encryption at rest and the session lock
   *
   * The passphrase never leaves this function alive: it goes into PBKDF2 and
   * the derived key stays in EA.vault, in memory, until the session is locked
   * - by the idle timer, by the button, or by closing the tab. There is no
   * recovery path on purpose, and the interface says so before anything is
   * encrypted rather than after.
   * ================================================================== */
  var lockTimer = null;
  var lockActivity = null;

  var LOCK_CHOICES = [
    ['5', '5 хвилин'],
    ['15', '15 хвилин'],
    ['60', '1 година'],
    ['0', 'Не замикати']
  ];

  function vaultEnabled() { return !!(S.settings && S.settings.vault); }

  /** Idle timer: any input resets it, expiry drops the key. */
  function armLockTimer() {
    disarmLockTimer();
    if (!vaultEnabled() || !EA.vault.isUnlocked()) return;
    var minutes = +(S.settings.lockTimeout || 0);
    if (!minutes) return;
    var ms = minutes * 60000;
    var deadline = Date.now() + ms;
    lockActivity = function () { deadline = Date.now() + ms; };
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (ev) {
      document.addEventListener(ev, lockActivity, { passive: true });
    });
    lockTimer = setInterval(function () {
      if (Date.now() >= deadline) lockNow(true);
    }, 5000);
  }

  function disarmLockTimer() {
    if (lockTimer) { clearInterval(lockTimer); lockTimer = null; }
    if (lockActivity) {
      ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (ev) {
        document.removeEventListener(ev, lockActivity);
      });
      lockActivity = null;
    }
  }

  /**
   * Drop the key and everything derived from it. Not just a screen over the
   * data: the points leave memory and the map, because a lock that only hides
   * the window is a lock in name.
   */
  function lockNow(byTimer) {
    disarmLockTimer();
    /* Відкрите вікно доповіді - це позивні з відстанями поверх замка. */
    while (ui.closeTopModal(true)) { /* закрити всі */ }
    closeSettings(true);
    briefRefresh = null;
    lastImport = null;
    ui.clear($('#addSummary'));
    EA.vault.lock();
    demoOn = false;
    paintDemoNote();
    S.poi = null;
    ['poi'].concat(CATS).forEach(function (k) { S.files[k] = []; });
    store.state.poi = null;
    S.matchResult = null;
    S.diffResult = null;
    ['poi'].concat(CATS).forEach(function (k) { ui.map.setPoints(k, []); });
    /* Маршрут руху з датою й екіпажем каже про підрозділ більше, ніж будь-яке
       джерело ворога: замок, що лишає його на мапі, - не замок. Завантажені
       дороги теж ідуть: перелік районів каже, де працюють. */
    S.settings.routes = [];
    S.settings.crossings = [];
    S.settings.logiOptions = {};
    ui.map.closePopup();
    ui.routes.dropView();
    lastAdded = null;
    sheet = null;
    sheetFull = false;
    ui.routes.forgetRoads();
    forgetPlaces();
    ui.routes.draw();
    ui.routes.render();
    ui.map.setMatches(null);
    ui.map.clearDiff();
    liveProbe = null;
    ui.map.clearProbe();
    refreshLiveProbe();
    closeTable(true);
    var goInput = $('#coordGoInput');
    if (goInput) goInput.value = '';
    /* The journal keeps briefs - call signs, settlements, distances - and a
       lock that leaves them on screen is not a lock. Same for anything the
       drawer has already drawn. */
    ui.toast.clearLog();
    ui.toast.clearAll();
    applyPrivacyBadge();
    /* Числа й рядки теж кажуть про підрозділ: екран під замком порожній. */
    S.setStats = {};
    renderHeaderStats(null);
    renderThreats();
    renderAll();
    refreshState();
    var t = +S.settings.lockTimeout;
    showLockScreen((byTimer
      ? 'Сесію замкнено після ' + (t === 60 ? 'години' : t + ' хвилин') + ' простою.'
      : 'Сесію замкнено вами.') +
      ' Дані прибрано з екрана й памʼяті, поки ви не введете фразу.');
  }

  /** Поле фрази з помилкою словами під ним. */
  function phraseField(label) {
    var inp = el('input', { class: 'input', type: 'password', autocomplete: 'off' });
    var err = el('p', { class: 'field__err', role: 'alert' });
    var node = ui.field(label, inp, { extra: [err] });
    err.id = inp.id + '-err';
    inp.setAttribute('aria-describedby', err.id);
    var say = function (text) {
      err.textContent = text || '';
      node.dataset.bad = text ? 'true' : '';
      inp.setAttribute('aria-invalid', String(!!text));
      if (text) { inp.focus(); inp.select(); }
    };
    inp.addEventListener('input', function () { say(''); });
    return { input: inp, node: node, say: say };
  }

  function warnBox(title, kids) {
    return el('div', { class: 'warn-box' }, [
      el('strong', { class: 'warn-box__title' }, [
        el('span', { html: ui.icon('alert', 18) }), el('span', { text: title })
      ])
    ].concat(kids));
  }

  /**
   * Замкнений екран: стоїть під шапкою на місці робочого місця.
   *
   * Це не накладка поверх даних - за ним порожньо: ключ, точки й мапа вже
   * прибрані з памʼяті.
   */
  function showLockScreen(why) {
    var view = $('#lockView');
    ui.clear(view);
    var phrase = phraseField('Парольна фраза');
    var goText = el('span', { text: 'Відімкнути' });
    var go = el('button', { class: 'btn btn--primary btn--block', type: 'submit' }, [
      el('span', { html: ui.icon('lock-open', 16) }), goText
    ]);
    var wipe = el('button', { class: 'link-btn', type: 'button', text: 'Стерти дані й почати заново' });
    wipe.addEventListener('click', confirmWipeAll);
    var form = el('form', { class: 'lock__box' }, [
      el('span', { class: 'lock__icon', html: ui.icon('lock', 44) }),
      el('h2', { class: 'lock__title', text: 'Дані замкнено' }),
      el('p', { class: 'lock__why', text: why }),
      phrase.node, go,
      el('div', { class: 'lock__lost' }, [
        el('p', { class: 'hint', text: 'Фразу неможливо відновити. Якщо її забуто, лишається ' +
                                       'стерти дані й завантажити файли заново.' }), wipe
      ])
    ]);
    view.appendChild(form);
    view.hidden = false;
    $('#app').dataset.locked = 'true';
    $('#workspace').inert = true;
    setTimeout(function () { phrase.input.focus(); }, 0);

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (go.disabled) return;
      phrase.say('');
      go.disabled = true;
      goText.textContent = 'Перевіряю…';
      var reset = function () { go.disabled = false; goText.textContent = 'Відімкнути'; };
      EA.vault.unlock(phrase.input.value, S.settings.vault).then(function (ok) {
        if (!ok) {
          reset();
          phrase.say('Фраза не підходить. Перевірте розкладку й великі літери.');
          return;
        }
        /* Замок вичистив ці значення з памʼяті, тож розкривати треба те, що
           лежить у базі: інакше маршрути після відмикання не вертаються. */
        return store.loadSettings().then(function (fresh) {
          Object.assign(S.settings, fresh);
          return store.openSettings(S.settings);
        }).then(function () {
          ui.map.loadTileIndex(S.settings.tileIndex);
          // Відімкнули - аж тепер можна прочитати й перенести старі точки.
          return store.migratePoi().then(reloadAll);
        }).then(function () {
          view.hidden = true;
          ui.clear(view);
          delete $('#app').dataset.locked;
          $('#workspace').inert = false;
          ui.routes.draw();
          ui.routes.render();
          runMatching(false);
          ui.map.fitAll();
          ui.routes.layAll();
          warmPlaces();
          armLockTimer();
          applyPrivacyBadge();
          focusOn('#threatList button');
        });
      }).catch(function (e) {
        reset();
        phrase.say((e && e.message) || 'Не вдалося відімкнути.');
      });
    });
  }

  /** Turn encryption on: passphrase, repeat, timeout, then re-seal the base. */
  function openVaultSetup() {
    var p1 = phraseField('Фраза, щонайменше 8 символів');
    var p2 = phraseField('Повторіть фразу');
    var timeoutSel = el('select', { class: 'select' },
      LOCK_CHOICES.map(function (c) { return el('option', { value: c[0], text: c[1] }); }));
    timeoutSel.value = String(S.settings.lockTimeout != null ? S.settings.lockTimeout : 15);

    var body = el('div', { class: 'stack' }, [
      warnBox('Фразу неможливо відновити', [el('p', { text:
        'Її ніде не записано, запасного ключа немає. Забудете фразу – дані втрачено, ' +
        'доведеться стерти їх і завантажити файли заново. Запишіть її там, де зберігаєте ' +
        'інші ключі.' })]),
      p1.node, p2.node, ui.field('Замикати після простою', timeoutSel),
      el('p', { class: 'hint', text: 'Шифруються точки, джерела, маршрути, переправи й перелік ' +
        'переглянутих квадратів мапи. Тема, радіус і режим мапи лишаються відкритими.' })
    ]);

    var cancel = el('button', { class: 'btn', type: 'button', text: 'Скасувати' });
    var goText = el('span', { text: 'Зашифрувати' });
    var go = el('button', { class: 'btn btn--primary', type: 'button' }, [
      el('span', { html: ui.icon('lock', 16) }), goText
    ]);
    var dlg = ui.modal({ title: 'Зашифрувати дані', width: 'min(37.5rem, 100%)', body: body,
                         footer: [cancel, go], focus: p1.input,
                         onClose: function () { paintSettings(); } });
    cancel.addEventListener('click', dlg.close);
    [p1, p2].forEach(function (f) {
      f.input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') go.click(); });
    });
    go.addEventListener('click', function () {
      var n = p1.input.value.length;
      p1.say('');
      p2.say('');
      if (n < 8) {
        p1.say('У фразі ' + n + ' ' + EA.report.plural(n, 'символ', 'символи', 'символів') +
               ', потрібно щонайменше 8.');
        return;
      }
      if (p1.input.value !== p2.input.value) {
        p2.say('Фрази не збігаються. Введіть ту саму ще раз.');
        return;
      }
      go.disabled = true;
      goText.textContent = 'Шифрую…';
      EA.vault.create(p1.input.value).then(function (cfg) {
        S.settings.vault = cfg;
        S.settings.lockTimeout = +timeoutSel.value;
        return store.resealAll(S.settings).then(function () {
          return Promise.all([
            store.saveSetting('vault', cfg),
            store.saveSetting('lockTimeout', +timeoutSel.value)
          ]);
        });
      }).then(function () {
        dlg.close();
        armLockTimer();
        applyPrivacyBadge();
        ui.toast.simple('ok', 'Дані зашифровано', 'Ключ живе лише в памʼяті цієї вкладки.');
        refreshState();
      }).catch(function (e) {
        go.disabled = false;
        goText.textContent = 'Зашифрувати';
        p1.say('Не вдалося зашифрувати: ' + ((e && e.message) || e));
      });
    });
    return dlg;
  }

  /** Turn it off: the data goes back to plaintext, and that is said plainly. */
  function disableVault() {
    ui.confirmDialog({
      title: 'Вимкнути шифрування?',
      message: 'Дані буде переписано відкрито: їх прочитає кожен, хто має доступ до цього браузера.',
      confirmLabel: 'Вимкнути шифрування', danger: true, icon: 'lock-open'
    }).then(function (go) {
      if (!go) return;
      var settings = S.settings;
      /* Read everything while the key still works, then drop the key and write
         it back: the plaintext never meets a half-configured vault. */
      var cats = store.SEALED_CATS;
      var cache = {};
      var chain = Promise.resolve(null);
      cats.forEach(function (cat) {
        chain = chain.then(function () {
          return store.getFiles(cat).then(function (list) { cache[cat] = list; });
        });
      });
      chain.then(function () {
        EA.vault.lock();
        delete settings.vault;
        var jobs = [];
        /* Кожен набір, а не лише свіжий: один відкритий запис у зашифрованій
           базі - це вже відкрита база, і навпаки. */
        cats.forEach(function (cat) {
          (cache[cat] || []).forEach(function (rec) { jobs.push(store.putFile(rec, 0)); });
        });
        /* Усі, що шифрувалися: забутий тут запис лишився б під ключем,
           якого вже немає, тобто втраченим назавжди. */
        store.SEALED_SETTINGS.forEach(function (k) {
          if (settings[k]) jobs.push(store.saveSetting(k, settings[k]));
        });
        return Promise.all(jobs);
      }).then(function () {
        /* Параметри ключа йдуть останніми: обірветься щось раніше - фраза
           ще відкриє те, чого не встигли переписати. */
        return store.saveSetting('vault', null);
      }).then(function () {
        disarmLockTimer();
        applyPrivacyBadge();
        paintSettings();
        ui.toast.simple('warn', 'Шифрування вимкнено', 'Дані знову лежать відкрито.');
        refreshState();
      }).catch(function (e) { fail('Не вдалося вимкнути шифрування', e); });
    });
  }

  /* ================================================================== *
   * Bundles: the operator's own work, in a file
   *
   * The imported files are replaceable - they came from somewhere and can
   * come again. What cannot is the work done here: settlements typed in by
   * hand, the current set of points, the settlement reference held only in
   * memory. One cleared profile and it is gone. A bundle is that work saved,
   * and it is encrypted whenever this browser encrypts anything.
   * ================================================================== */

  function bundleFileName(sealed) {
    var d = new Date();
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return 'enemy-awareness ' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' +
           pad(d.getDate()) + ' ' + pad(d.getHours()) + pad(d.getMinutes()) +
           (sealed ? ' (зашифровано)' : '') + '.json';
  }

  /* Числа читають уголос, тож іменник узгоджується з числом, а порожня
     категорія каже «без даних», а не «0». */
  function bundleSummary(c) {
    var plural = EA.report.plural;
    var part = function (label, n, one, few, many) {
      return label + ' – ' + (n ? n + ' ' + plural(n, one, few, many) : 'без даних');
    };
    var cats = CATS.map(function (cat) {
      return part(C.CATEGORIES[cat].label.toLowerCase(), c[cat], 'точка', 'точки', 'точок');
    });
    return EA.report.nPoints(c.poi) + ' інтересу, ' + cats.join(', ') + ', ' +
           part('довідник', c.gazetteer, 'запис', 'записи', 'записів') + ', ' +
           part('маршрути', c.routes, 'маршрут', 'маршрути', 'маршрутів') + ', ' +
           part('переправи', c.crossings, 'переправа', 'переправи', 'переправ');
  }

  function exportBundle() {
    var sealed = vaultEnabled() && EA.vault.isUnlocked();
    var counts = EA.bundle.counts(EA.bundle.collect(S));
    var anyCat = CATS.some(function (cat) { return !!counts[cat]; });
    if (!counts.poi && !anyCat && !counts.gazetteer && !counts.routes && !counts.crossings) {
      ui.toast.simple('warn', 'Зберігати нічого',
        'Спершу додайте точки, джерела або маршрути.', { log: false });
      return;
    }
    EA.bundle.toText(S, { seal: sealed }).then(function (text) {
      ui.download(bundleFileName(sealed), text, 'application/json;charset=utf-8');
      ui.toast.simple('ok', 'Набір даних збережено',
        'У файлі: ' + bundleSummary(counts) + '. ' +
        (sealed
          ? 'Файл зашифровано тією самою парольною фразою, що й сховище.'
          : 'Файл не зашифровано: увімкніть шифрування сховища, і вивантаження ' +
            'теж стане зашифрованим.'));
    }).catch(function (err) { fail('Не вдалося зберегти набір даних', err); });
  }

  /** Write an opened bundle into the base, replacing what is there. */
  function applyBundle(data, srcName) {
    var jobs = [];
    /* Набір даних старого зразка несе один запис точок інтересу, новий -
       список. Читаються обидва, бо файл, збережений учора, має відкритися. */
    var poiSets = EA.bundle.sets(data, 'poi');
    if (!poiSets.length && data.poi) poiSets = [data.poi];
    var poiChain = store.clearPoi();
    poiSets.slice().reverse().forEach(function (rec) {
      poiChain = poiChain.then(function () {
        var copy = Object.assign({}, rec);
        delete copy.id;
        return store.putPoi(copy);
      });
    });
    jobs.push(poiChain);
    CATS.forEach(function (cat) {
      var list = EA.bundle.sets(data, cat);
      /* Сховище наповнюється по одному набору, від найстарішого: `putFile`
         підрізає категорію за межею, тож порядок визначає, що лишиться. */
      var chain = store.clearCategory(cat);
      list.slice().reverse().forEach(function (rec) {
        chain = chain.then(function () {
          /* Номер запису - справа тієї бази, з якої набір вийшов. Узятий сюди,
             він у чистій базі збігався з номером щойно записаних точок
             інтересу й затирав їх. */
          var copy = Object.assign({}, rec, { category: cat });
          delete copy.id;
          return store.putFile(copy, Math.max(list.length, S.settings.keepSets || 1));
        });
      });
      jobs.push(chain);
    });
    /* Набір, старіший за маршрути, поточних не чіпає. */
    jobs.push(ui.routes.replaceAll(EA.bundle.routes(data), EA.bundle.crossings(data)));
    return Promise.all(jobs).then(function () {
      if (EA.bundle.counts(data).gazetteer) {
        return restorePlaces(data.gazetteer);
      }
      return null;
    }).then(reloadAll).then(function () {
      return null;
    }).then(function () {
      runMatching(false);
      ui.map.fitAll();
      var c = EA.bundle.counts(data);
      ui.routes.layAll();
      ui.toast.simple('ok', 'Набір даних відновлено',
        'З «' + srcName + '»: ' + bundleSummary(c) + '.');
    });
  }

  /** Ask for the passphrase a bundle was sealed with; it may not be ours. */
  function askBundlePassphrase(envelope, srcName) {
    var phrase = phraseField('Фраза набору');
    var cancel = el('button', { class: 'btn', type: 'button', text: 'Скасувати' });
    var go = el('button', { class: 'btn btn--primary', type: 'button', text: 'Відкрити набір' });
    var dlg = ui.modal({
      title: 'Відкрити зашифрований набір', sub: srcName, width: 'min(35rem, 100%)',
      body: el('div', { class: 'stack' }, [
        el('p', { text: 'Потрібна фраза, з якою цей файл зберігали. Вона може відрізнятися ' +
                        'від фрази цього браузера.' }),
        phrase.node
      ]),
      footer: [cancel, go], focus: phrase.input
    });
    cancel.addEventListener('click', dlg.close);
    function attempt() {
      if (go.disabled) return;
      phrase.say('');
      go.disabled = true;
      go.textContent = 'Розшифровую…';
      EA.bundle.unseal(envelope, phrase.input.value).then(function (data) {
        dlg.close();
        return confirmAndApply(data, srcName);
      }).catch(function () {
        go.disabled = false;
        go.textContent = 'Відкрити набір';
        phrase.say('Фраза не підходить до цього набору. Перевірте розкладку й великі літери.');
      });
    }
    go.addEventListener('click', attempt);
    phrase.input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') attempt(); });
  }

  /** Nothing is overwritten silently: the counts are shown before the swap. */
  function confirmAndApply(data, srcName) {
    var c = EA.bundle.counts(data);
    var now = EA.bundle.counts(EA.bundle.collect(S));
    var table = el('table', { class: 'table bundle-table' });
    table.appendChild(el('thead', {}, [el('tr', {}, ['Дані', 'Зараз', 'У файлі'].map(function (t) {
      return el('th', { scope: 'col', text: t });
    }))]));
    var rows = el('tbody');
    [['Мої точки', 'poi']].concat(CATS.map(function (cat) {
      return [C.CATEGORIES[cat].label, cat];
    })).concat([['Довідник', 'gazetteer', !c.gazetteer],
                ['Маршрути', 'routes', !EA.bundle.routes(data)],
                ['Переправи', 'crossings', !EA.bundle.crossings(data)]]).forEach(function (r) {
      rows.appendChild(el('tr', {}, [
        el('th', { scope: 'row', text: r[0] }),
        el('td', { text: String(now[r[1]]) }),
        el('td', { text: r[2] ? (r[1] === 'gazetteer' ? 'немає, лишиться поточний' : 'немає, лишаться поточні') : String(c[r[1]]) })
      ]));
    });
    table.appendChild(rows);
    return ui.confirmDialog({
      title: 'Відновити набір даних?',
      extra: el('div', { class: 'stack' }, [table,
        el('div', { class: 'notice notice--warn' }, [
          el('strong', { text: 'Поточні дані буде замінено. ' }),
          el('span', { text: 'Якщо вони ще потрібні, спершу збережіть їх окремим набором.' })
        ]),
        el('p', { class: 'hint', text: 'Дані з файла лишаються на цьому пристрої.' })]),
      confirmLabel: 'Відновити набір'
    }).then(function (go) {
      if (!go) return null;
      return applyBundle(data, srcName).catch(function (err) {
        fail('Не вдалося відновити набір даних', err);
      });
    });
  }

  function pickBundleFile() {
    var picker = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    document.body.appendChild(picker);
    picker.addEventListener('change', function () {
      var f = picker.files && picker.files[0];
      picker.remove();
      if (f) importBundleFile(f);
    });
    picker.click();
  }

  function importBundleFile(file) {
    if (!file) return;
    file.text().then(function (text) {
      var parsed = EA.bundle.parse(text);
      if (!parsed.ok) {
        ui.toast.simple('err', 'Набір не відкрито', parsed.reason);
        return;
      }
      if (parsed.encrypted) return askBundlePassphrase(parsed.envelope, file.name);
      return confirmAndApply(parsed.data, file.name);
    }).catch(function (err) { fail('Не вдалося прочитати файл', err); });
  }

  /** The pair of buttons in settings, next to storage usage. */
  /**
   * Довідник шарів Дельти в налаштуваннях.
   *
   * Він порожній, доки оператор не вкаже перший шар: застосунок не знає чужих
   * номерів і не вигадує їх. Записи можна правити, вивантажити й перенести на
   * іншу машину - інакше кожен новий браузер починав би з порожнього.
   */
  function buildDeltaLayersSection() {
    var box = el('div', { class: 'integrity' });
    var list = el('div', { class: 'layer-dir' });

    function entries() {
      var dir = deltaDir();
      return Object.keys(dir).map(function (k) {
        return { key: k, name: (dir[k] && dir[k].name) || k, id: (dir[k] && dir[k].id) || '' };
      }).sort(function (a, b) { return a.name.localeCompare(b.name, 'uk'); });
    }

    function write(dir) {
      return setSetting('deltaLayers', dir).then(render);
    }

    function render() {
      ui.clear(list);
      var rows = entries();
      if (!rows.length) {
        list.appendChild(el('div', { class: 'eyebrow',
          style: 'text-transform:none;letter-spacing:normal',
          text: 'Поки порожньо. Номер шару питають у картці першого обʼєкта цього шару.' }));
        return;
      }
      rows.forEach(function (r) {
        var idInp = el('input', { class: 'input input--sm', type: 'text', value: r.id });
        var del = el('button', { class: 'btn btn--sm', text: 'Прибрати' });
        idInp.addEventListener('change', function () {
          var id = EA.delta.layerIdFrom(idInp.value);
          if (!id) {
            idInp.value = r.id;
            ui.toast.simple('warn', 'Не схоже на номер шару',
              'Потрібен ідентифікатор шару або адреса монітора, яка його містить.');
            return;
          }
          var cur = deltaDir(), dir = {};
          Object.keys(cur).forEach(function (k) { dir[k] = cur[k]; });
          dir[r.key] = { name: r.name, id: id };
          write(dir);
        });
        del.addEventListener('click', function () {
          var cur = deltaDir(), dir = {};
          Object.keys(cur).forEach(function (k) { if (k !== r.key) dir[k] = cur[k]; });
          write(dir);
        });
        list.appendChild(el('div', { class: 'layer-dir__row' }, [
          el('div', { class: 'layer-dir__name', text: r.name, title: r.name }),
          idInp, del
        ]));
      });
    }

    var exp = el('button', { class: 'btn btn--sm', text: 'Експорт' });
    exp.addEventListener('click', function () {
      var rows = entries();
      if (!rows.length) {
        ui.toast.simple('warn', 'Довідник порожній', 'Експортувати нічого.');
        return;
      }
      var payload = {
        format: 'enemy-awareness/delta-layers', version: 1,
        layers: rows.map(function (r) { return { name: r.name, id: r.id }; })
      };
      ui.download('delta-layers.json', JSON.stringify(payload, null, 2), 'application/json');
      ui.toast.simple('ok', 'Довідник шарів вивантажено',
        rows.length + ' ' + EA.report.plural(rows.length, 'запис', 'записи', 'записів') +
        ' у delta-layers.json.');
    });

    var imp = el('button', { class: 'btn btn--sm', text: 'Імпорт' });
    var impFile = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    imp.addEventListener('click', function () { impFile.click(); });
    impFile.addEventListener('change', function () {
      var f = impFile.files && impFile.files[0];
      impFile.value = '';
      if (!f) return;
      f.text().then(function (text) {
        var data = JSON.parse(text);
        var incoming = data && Array.isArray(data.layers) ? data.layers : null;
        if (!incoming) throw new Error('У файлі немає переліку шарів.');
        var cur = deltaDir(), dir = {};
        Object.keys(cur).forEach(function (k) { dir[k] = cur[k]; });
        var added = 0, bad = 0;
        incoming.forEach(function (r) {
          var name = r && r.name ? String(r.name).trim() : '';
          var id = EA.delta.layerIdFrom(r && r.id);
          if (!name || !id) { bad++; return; }
          dir[EA.delta.layerKey(name)] = { name: name, id: id };
          added++;
        });
        if (!added) throw new Error('Жодного придатного запису у файлі.');
        return write(dir).then(function () {
          ui.toast.simple('ok', 'Довідник шарів доповнено',
            added + ' ' + EA.report.plural(added, 'запис', 'записи', 'записів') + ' прийнято' +
            (bad ? ', ' + bad + ' пропущено без номера шару' : '') + '.');
        });
      }).catch(function (err) { fail('Довідник шарів не прочитано', err); });
    });

    box.appendChild(el('p', { class: 'integrity__note', text:
      'Вивантаження Дельти називає обʼєкт і шар, але не дає шарові номера, а без ' +
      'нього адреса монітора неповна. Номер питають один раз – у картці першого ' +
      'обʼєкта незнайомого шару – і далі беруть звідси. Довідник лишається на цьому ' +
      'пристрої; експорт переносить його на інший.' }));
    box.appendChild(list);
    box.appendChild(el('div', { class: 'integrity__actions' }, [exp, imp, impFile]));
    render();
    return box;
  }

  /* ------------------------------------------------------------------ *
   * What changed, version by version. Folded away by default: it is read
   * once after an update and never again, so it has no claim on the
   * height of the dialog. The list is EA.CHANGELOG - the same source the
   * README section is generated from, so the two cannot drift apart.
   * ------------------------------------------------------------------ */
  function buildChangelogSection() {
    var log = EA.CHANGELOG || [];
    var box = el('div', { class: 'changelog', dataset: { open: 'true' } });
    if (!log.length) return box;

    var body = el('div', { class: 'changelog__body', id: 'changelogBody' });
    log.forEach(function (entry) {
      var list = el('ul', { class: 'changelog__list' });
      (entry.changes || []).forEach(function (line) {
        list.appendChild(el('li', { text: line }));
      });
      /* Розмір і хеш випуску: копія розходиться по руках і живе довго, тож
         питання «чи це справжній 1.7.1» має мати відповідь усередині. Для
         поточної версії їх немає - вписати у файл його власний хеш неможливо,
         про неї каже підпис збірки нижче. */
      var head = el('div', { class: 'changelog__entry-head' }, [
        el('span', { class: 'changelog__entry-version', text: entry.version }),
        el('span', { class: 'changelog__entry-date', text: entry.date })
      ]);
      var marks = entry.sha256
        ? el('div', { class: 'changelog__hash mono',
                      title: 'SHA-256 цієї збірки: ' + entry.sha256 }, [
            document.createTextNode(entry.size.toLocaleString('uk-UA') + ' Б · '),
            el('span', { text: entry.sha256.slice(0, 16) + '…' })
          ])
        : el('div', { class: 'changelog__hash', text:
            'поточна збірка – розмір і хеш у «Перевірити файл застосунку»' });
      if (entry.sha256) marks.appendChild(ui.copyButton(function () { return entry.sha256; }, 'SHA-256 ' + entry.version));
      body.appendChild(el('div', { class: 'changelog__entry' }, [head, marks, list]));
    });

    box.appendChild(body);
    return box;
  }

  /* ------------------------------------------------------------------ *
   * Integrity: what this build says about itself, and a check of a file
   * against that.
   *
   * The honest boundary is stated in the interface, not only here: a file
   * that checks itself catches damage, not an attacker, because whoever
   * rewrites the application rewrites the expected value with it. The
   * check that holds is the external one, so the commands for it are
   * offered right next to the button.
   * ------------------------------------------------------------------ */
  function buildIntegritySection(opts) {
    /* Two homes, one procedure. The banner shows the short form - the operator
       has just been handed a file and wants to know whether it is the one that
       was published; settings show the same thing plus the commands, for the
       check that does not depend on this file. */
    var compact = !!(opts && opts.compact);
    var box = el('div', { class: 'integrity' + (compact ? ' integrity--compact' : '') });
    box.appendChild(el('h4', { class: 'eyebrow eyebrow--accent', text: 'Перевірка цілісності' }));

    var sig = EA.integrity.self();
    if (!sig) {
      box.appendChild(el('p', { class: 'integrity__note', text:
        'Застосунок запущено з вихідних файлів, а не зі зібраного деліверабла: ' +
        'підпису збірки тут немає і перевіряти нічого.' }));
      return box;
    }

    var rows = el('dl', { class: 'integrity__facts' });
    function fact(label, value, copy) {
      rows.appendChild(el('dt', { text: label }));
      var dd = el('dd', {}, [el('span', { class: 'mono', text: value })]);
      if (copy) dd.appendChild(ui.copyButton(function () { return value; }, label));
      rows.appendChild(dd);
    }
    fact('Версія', C.APP_VERSION + ' від ' + sig.date, false);
    fact('Розмір', sig.size.toLocaleString('uk-UA') + ' Б (' + ui.fmtBytes(sig.size) + ')', false);
    fact('Підпис збірки', sig.sha256, true);
    box.appendChild(rows);

    box.appendChild(el('p', { class: 'integrity__note' }, [
      document.createTextNode('Підпис – це SHA-256 цього файла, порахований із зануленим ' +
        'полем самого підпису: вписати в файл його власний хеш неможливо. Зовнішні ' +
        'програми дадуть інше число – те, що опубліковане в '),
      el('a', { href: C.REPO_URL + '/blob/main/SHA256SUMS', target: '_blank',
                rel: 'noopener noreferrer', text: 'SHA256SUMS' }),
      document.createTextNode(' у репозиторії ' + C.REPO_URL.replace('https://', '') + '.')
    ]));

    var picker = el('input', { type: 'file', accept: '.html,text/html', hidden: true });
    var run = el('button', { class: 'btn', type: 'button', text: 'Перевірити файл' });
    var result = el('div', { class: 'integrity__result' });
    run.addEventListener('click', function () { picker.value = ''; picker.click(); });
    picker.addEventListener('change', function () {
      var f = picker.files && picker.files[0];
      if (!f) return;
      ui.clear(result);
      result.appendChild(el('div', { class: 'integrity__note', text: 'Рахую SHA-256…' }));
      EA.integrity.check(f).then(function (r) {
        renderIntegrityResult(result, f, r, sig);
      }).catch(function (err) {
        ui.clear(result);
        result.appendChild(el('div', { class: 'notice notice--err', text:
          'Не вдалося прочитати файл: ' + (err && err.message ? err.message : err) }));
      });
    });
    box.appendChild(el('div', { class: 'integrity__actions' }, [run, picker]));
    box.appendChild(result);

    if (compact) return box;

    var cmd = 'sha256sum enemy-awareness.html';
    var cmdWin = 'Get-FileHash enemy-awareness.html -Algorithm SHA256';
    box.appendChild(el('div', { class: 'integrity__note' }, [
      el('strong', { text: 'Перевірка, яка не залежить від цього файла. ' }),
      document.createTextNode('Порахуйте хеш власним інструментом і звірте з SHA256SUMS у ' +
        'репозиторії. Або зберіть деліверабл із джерел: два незалежні збирачі ' +
        'дають байт-у-байт однаковий файл, тож ваш хеш має збігтися.')
    ]));
    var cmds = el('div', { class: 'integrity__cmds' });
    [['Linux, macOS', cmd], ['Windows PowerShell', cmdWin],
     ['Windows cmd', 'certutil -hashfile enemy-awareness.html SHA256']].forEach(function (c) {
      var line = el('div', { class: 'integrity__cmd' }, [
        el('span', { class: 'eyebrow', text: c[0] }),
        el('code', { class: 'mono', text: c[1] })
      ]);
      line.appendChild(ui.copyButton(function () { return c[1]; }, c[0]));
      cmds.appendChild(line);
    });
    box.appendChild(cmds);
    return box;
  }

  function renderIntegrityResult(host, file, r, sig) {
    ui.clear(host);
    var verdict = r.ok
      ? ['ok', 'Файл відповідає власному підпису']
      : r.signed
        ? ['err', 'Файл не відповідає власному підпису']
        : ['warn', 'У файлі немає підпису збірки'];
    host.appendChild(el('div', { class: 'notice notice--' + verdict[0] }, [
      el('strong', { text: verdict[1] }),
      el('br'),
      document.createTextNode(file.name + ' · ' + r.size.toLocaleString('uk-UA') + ' Б' +
        (r.sizeOk === false ? ' (очікувалося ' + r.sizeExpected.toLocaleString('uk-UA') + ')' : ''))
    ]));

    var rows = el('dl', { class: 'integrity__facts' });
    rows.appendChild(el('dt', { text: 'SHA-256 файла' }));
    var dd = el('dd', {}, [el('span', { class: 'mono', text: r.fileHash })]);
    dd.appendChild(ui.copyButton(function () { return r.fileHash; }, 'SHA-256 файла'));
    rows.appendChild(dd);
    host.appendChild(rows);
    if (r.signature && sig) {
      rows.appendChild(el('dt', { text: 'Ця ж збірка' }));
      rows.appendChild(el('dd', { text: r.signature === sig.sha256
        ? 'так, підпис той самий, що у відкритого зараз файла'
        : 'ні, це інша збірка застосунку' }));
    }
    host.appendChild(el('div', { class: 'integrity__note', text:
      'Це число дають sha256sum, Get-FileHash і certutil – його й звіряйте з ' +
      'опублікованим. Збіг із підписом усередині файла ловить пошкодження, але ' +
      'не зловмисну підміну: той, хто змінив застосунок, змінив би й підпис.' }));
  }

  /* ================================================================== *
   * Categories
   *
   * One row each: what is held, how old it is, whether it counts. The sets
   * themselves live in their own window, opened from the row's menu.
   * ================================================================== */

  /**
   * Рядок під заголовком «Дані ворога» - стан, а не довідка.
   *
   * Від нього залежить єдине, що тут справді треба знати наперед: чи зітре
   * наступний імпорт поточне джерело, чи стане перед ним. Доти на цьому
   * місці стояло пояснення, як усе влаштовано; його читають один раз, а
   * місце в панелі воно займає щодня.
   */
  function renderSetsLead() {
    var box = $('#setsLead');
    if (!box) return;
    box.textContent = setsOn()
      ? 'Робота з наборами даних увімкнена: категорія тримає кілька останніх ' +
        'наборів, свіжий перший, а номер набору стоїть на маркері.'
      : 'Робота з наборами даних вимкнена: на категорію зберігається одне ' +
        'поточне джерело, і нове замінює попереднє.';
  }

  /**
   * Matches that the category's own switch is leaving out of the count.
   *
   * `computeSetStats()` already matches every set, so the numbers are there;
   * what is asked here is only how many of them belong to sets the current
   * scope does not count.
   */
  function hiddenMatches(cat) {
    if (cat === 'poi' || scopeOf(cat) === 'all') return 0;
    var live = liveSets(cat);
    if (live.length < 2) return 0;
    var counted = Object.create(null);
    freshBatch(live).forEach(function (r) { counted[r.id] = 1; });
    var stats = S.setStats || {};
    var n = 0;
    for (var i = 0; i < live.length; i++) {
      if (counted[live[i].id]) continue;
      var st = stats[cat + ':' + live[i].id];
      if (st) n += st.matches;
    }
    return n;
  }

  /**
   * Перемикач обсягу зіставлення - один орган керування, два місця.
   *
   * Він стоїть і в картці категорії, і в шапці її доповіді: доповідь - це
   * твердження про обраний обсяг, і міняти обсяг, читаючи її, треба там, де
   * її читають. Обидва примірники будуються тут, тож не розʼїдуться; стан
   * вони беруть зі `scopeOf()`, а після перемикання все перемальовується
   * само - доповідь переписується на місці через `refreshBriefDialog`.
   *
   * Прапорцем він бути не може: прапорці в цій панелі означають вибір
   * набору на порівняння, і квадратик поруч із набором читався як «цей теж
   * беремо».
   */
  function scopeToggle(cat, after) {
    var row = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Перевіряти маркери' });
    [['all', 'в усіх наборах'], ['latest', 'лише в останньому']].forEach(function (o) {
      var on = (scopeOf(cat) === 'all') === (o[0] === 'all');
      var b = el('button', { type: 'button', text: o[1], 'aria-pressed': String(on) });
      b.addEventListener('click', function () {
        setScope(cat, o[0]);
        runMatching(false);
        renderDataRows();
        if (after) after();
      });
      row.appendChild(b);
    });
    var hid = hiddenMatches(cat);
    return el('div', { class: 'scope-pick' }, [
      el('p', { class: 'field__label', text: 'Перевіряти маркери' }), row,
      hid ? el('p', { class: 'sets-dlg__empty', text: 'У старіших ще ' + EA.report.nMatches(hid) + '.' }) : null
    ]);
  }

  var ROW_ORDER = ['poi'].concat(CATS);

  /* `state` - у рядку, `say` - підказка кнопки. Порядок і є порядком кроків. */
  var ROW_MODES = [
    { say: 'На мапі й перевіряється' },
    { say: 'На мапі, не перевіряється', state: 'не перевіряється' },
    { say: 'Не на мапі, але перевіряється', state: 'сховано на мапі' },
    { say: 'Не на мапі й не перевіряється', state: 'сховано, не перевіряється' }
  ];

  /** Скільки обʼєктів у категорії - одне число і для рядка, і для смуги. */
  function rowCount(key) {
    if (key === 'poi') return (S.poi && S.poi.pointCount) || 0;
    return heldSets(key).reduce(function (n, r) { return n + (r.pointCount || 0); }, 0);
  }

  /** Стан рядка словами. */
  function rowState(key) {
    var sets = heldSets(key);
    if (!sets.length) return 'Не завантажено';
    var count = rowCount(key);
    var bits = [EA.report.nObjects(count)];
    var age = EA.report.ageWords(stampOf(sets[0]));
    if (sets.length > 1) {
      bits.unshift(sets.length + ' ' +
        EA.report.plural(sets.length, 'набір', 'набори', 'наборів'));
      if (age) bits.push('останній ' + age);
    } else if (age) {
      bits.push(age);
    }
    var skipped = sets.reduce(function (n, r) { return n + (r.skippedCount || 0); }, 0);
    if (skipped) {
      bits.push('пропущено ' + skipped + ' ' +
        EA.report.plural(skipped, 'рядок', 'рядки', 'рядків'));
    }
    if (rowMode(key)) bits.push(ROW_MODES[rowMode(key)].state);
    return bits.join(', ');
  }

  /* Час джерела й нічого більше: час імпорту на його місці читався б як
     час даних, а це різні речі. */
  function stampOf(rec) {
    if (!rec) return null;
    return rec.sourceTime || (rec.fileName ? parsers.timeFromName(rec.fileName) : null) || null;
  }

  /** Рядок про звужений обсяг: скільки збігів цей вибір ховає. */
  function scopeNote(cat) {
    if (cat === 'poi' || !setsOn() || scopeOf(cat) === 'all' || heldSets(cat).length < 2) return null;
    var n = hiddenMatches(cat);
    if (!n) return 'Перевіряється лише останній набір';
    return 'Перевіряється лише останній набір. У старіших ще ' +
           EA.report.nMatches(n);
  }

  function rowTitle(key) {
    return key === 'poi' ? 'Мої точки' : C.CATEGORIES[key].label;
  }

  /** Усі точки рядка - для «Показати все на мапі». */
  function rowPoints(key) {
    var out = [];
    heldSets(key).forEach(function (r) { out = out.concat(r.points || []); });
    return out;
  }

  function dataRow(key) {
    var sets = heldSets(key);
    var li = el('li', { class: 'data-row', 'data-kind': key,
                        'data-empty': sets.length ? 'false' : 'true',
                        'data-off': rowSkipped(key) ? 'true' : 'false' });

    var glyph = el('span', { class: 'data-row__glyph', 'aria-hidden': 'true' });
    glyph.innerHTML = ui.map.glyphFor(key);
    li.appendChild(glyph);

    var main = el('div', { class: 'data-row__main' }, [
      el('span', { class: 'data-row__title', text: rowTitle(key) }),
      el('span', { class: 'data-row__state', text: rowState(key) })
    ]);
    /* Скільки збігів дає саме це джерело - у його рядку: підсумок імпорту
       зникає, а питання «що в цьому файлі» лишається. */
    if (key !== 'poi' && sets.length && !rowSkipped(key) && S.matchResult) {
      var hits = ((S.matchResult.byType || {})[key] || {}).markers || 0;
      main.appendChild(document.createTextNode(', '));
      main.appendChild(el('span', { class: 'data-row__hits', 'data-danger': String(hits > 0),
        text: hits ? EA.report.nMatches(hits) + ' поруч' : 'поруч немає' }));
    }
    var note = scopeNote(key);
    if (key === 'poi' && !rowSkipped(key) && unfitCount()) {
      note = [note, 'не боєздатних: ' + unfitCount() + ', їх не перевіряють'].filter(Boolean).join(', ');
    }
    if (sets.length && note) {
      main.appendChild(el('span', { class: 'data-row__note', text: note }));
    }
    li.appendChild(main);

    if (!sets.length) {
      var add = el('button', { class: 'btn btn--sm', type: 'button', text: 'Додати' });
      add.addEventListener('click', function () {
        if (key === 'poi') pickFile('poi'); else openReplaceDialog(key);
      });
      li.appendChild(el('div', { class: 'data-row__acts' }, [add]));
      return li;
    }

    /* Око - мапа, лупа - перевірка. Стан кажуть і значки, і слова рядка. */
    var mode = rowMode(key), next = (mode + 1) % ROW_MODES.length;
    var eye = el('button', {
      class: 'btn btn--icon btn--sm data-row__mode', type: 'button', 'data-key': 'mode:' + key,
      title: ROW_MODES[mode].say + '. Натисніть: ' + ROW_MODES[next].say.toLowerCase(),
      'aria-label': rowTitle(key) + ': ' + ROW_MODES[mode].say.toLowerCase() +
                    '. Перемкнути: ' + ROW_MODES[next].say.toLowerCase(),
      html: ui.icon(rowHidden(key) ? 'eye-off' : 'eye', 15) +
            (rowSkipped(key) ? '' : ui.icon('search', 13))
    });
    eye.addEventListener('click', function () { setRowMode(key, next); });

    var more = el('button', {
      class: 'btn btn--icon btn--sm', type: 'button',
      'aria-haspopup': 'menu', 'aria-expanded': 'false',
      'aria-label': 'Інші дії: ' + rowTitle(key),
      html: ui.icon('dots', 15)
    });
    more.addEventListener('click', function () { ui.menu(more, rowMenu(key)); });

    li.appendChild(el('div', { class: 'data-row__acts' }, [eye, more]));
    return li;
  }

  function rowMenu(key) {
    var sets = heldSets(key);
    var items = [{
      label: 'Показати все на мапі',
      run: function () {
        if (!ui.map.fitPoints(rowPoints(key))) {
          ui.toast.simple('warn', 'Нема чого показати', rowTitle(key), { log: false });
        }
      }
    }];
    /* Прикладу немає в базі, тож правити, заміняти й видаляти нічого. */
    if (demoOn) return items.concat({ label: 'Прибрати приклад', run: hideDemo });
    if (key === 'poi') {
      items.push({ label: 'Редагувати точки',
                   run: function () { openPoiEditor({}); } });
      items.push({ label: setsOn() ? 'Додати файл' : 'Замінити файл',
                   run: function () { pickFile('poi'); } });
    } else {
      items.push({ label: setsOn() ? 'Додати файл' : 'Замінити файл',
                   run: function () { openReplaceDialog(key); } });
    }
    items.push({ sep: true });
    items.push({
      label: 'Набори',
      why: setsOn() ? null : 'Робота з наборами вимкнена в налаштуваннях',
      run: function () { openSetsDialog(key); }
    });
    if (key !== 'poi') {
      items.push({
        label: 'Порівняти два набори',
        disabled: sets.length < 2,
        why: sets.length < 2
          ? 'Для порівняння потрібні два набори. Увімкніть «Зберігати кілька ' +
            'наборів» у налаштуваннях і додайте другий файл.'
          : null,
        run: function () { openSetsDialog(key, true); }
      });
    }
    items.push({ sep: true });
    items.push({
      label: 'Видалити', danger: true,
      run: function () { confirmDropRow(key); }
    });
    return items;
  }

  function renderDataRows() {
    var host = $('#dataRows');
    if (!host) return;
    keepFocus(host, function () {
      ui.clear(host);
      ROW_ORDER.forEach(function (key) { host.appendChild(dataRow(key)); });
    });
    ui.hydrateIcons(host);
  }

  /* ================================================================== *
   * Діалог «Набори»
   *
   * Усе, що раніше жило в розгорнутому акордеоні категорії: обсяг
   * зіставлення, перелік наборів із числами й порівняння. Це питання,
   * яке ставлять раз на тиждень, тож воно й стоїть у вікні, а не в панелі.
   * ================================================================== */

  function openSetsDialog(cat, startCompare) {
    var body = el('div', { class: 'sets-dlg' });
    var m = null;

    function paint() {
      ui.clear(body);
      var list = heldSets(cat);

      if (cat !== 'poi') {
        /* Обсяг - це твердження про те, що саме рахується, і стоїть він
           поруч із переліком, який тим вибором звужується. */
        body.appendChild(scopeToggle(cat, paint));
      }

      if (!list.length) {
        body.appendChild(el('p', { class: 'sets-dlg__empty',
          text: 'У цій категорії ще немає жодного набору.' }));
        return;
      }
      if (list.length < 2) {
        body.appendChild(el('p', { class: 'sets-dlg__empty',
          text: 'Для порівняння потрібні два набори. Увімкніть «Зберігати ' +
                'кілька наборів» у налаштуваннях і додайте другий файл.' }));
      }

      var ul = el('ul', { class: 'sets-dlg__list' });
      list.forEach(function (rec, i) {
        var hidden = isSetHidden(cat, rec);
        var st = (S.setStats || {})[cat + ':' + rec.id];
        var li = el('li', { class: 'sets-dlg__item', 'data-off': hidden ? 'true' : 'false' });
        li.appendChild(el('span', { class: 'sets-dlg__no', text: String(i + 1) }));
        var txt = el('div', { class: 'sets-dlg__body' }, [
          el('span', { class: 'sets-dlg__name', text: rec.fileName }),
          el('span', { class: 'sets-dlg__meta',
            text: [EA.report.nObjects(rec.pointCount), EA.report.ageWords(stampOf(rec))]
                    .filter(Boolean).join(', ') +
                  (cat === 'poi' ? ''
                    : ', маркерів поруч: ' + ((st && st.matches) || 0)) +
                  (hidden ? ', сховано' : '') })
        ]);
        if (rec.sourceUrl) {
          txt.appendChild(el('a', { class: 'sets-dlg__meta', href: rec.sourceUrl,
            target: '_blank', rel: 'noopener noreferrer', text: rec.sourceUrl }));
        }
        li.appendChild(txt);

        var fit = el('button', { class: 'btn btn--sm', type: 'button', text: 'Показати все на мапі' });
        fit.addEventListener('click', function () {
          if (!ui.map.fitPoints(rec.points || [])) {
            ui.toast.simple('warn', 'Нема чого показати', rec.fileName, { log: false });
          }
        });
        var vis = el('button', { class: 'btn btn--sm', type: 'button',
                                 text: hidden ? 'Показати' : 'Сховати' });
        vis.addEventListener('click', function () {
          setSetHidden(cat, rec, !hidden);
          if (cat === 'poi') S.poi = store.poiView(liveSets('poi'));
          runMatching(false);
          renderAll();
          paint();
        });
        var del = el('button', { class: 'btn btn--sm', type: 'button',
                                 text: 'Видалити' });
        del.addEventListener('click', function () {
          if (m) m.close();
          confirmDropSet(cat, rec);
        });
        li.appendChild(el('div', { class: 'sets-dlg__acts' }, [fit, vis, del]));

        if (cat !== 'poi' && list.length > 1 && compareActive(cat)) {
          var pick = el('input', { type: 'checkbox', class: 'sets-dlg__pick',
                                   'aria-label': 'Узяти в порівняння: ' + rec.fileName });
          pick.checked = comparePicked(rec);
          pick.disabled = !pick.checked && comparePick.length >= 2;
          pick.addEventListener('change', function () {
            pickForCompare(cat, rec, pick.checked);
            if (S.diffResult && m) m.close();
            else paint();
          });
          li.insertBefore(pick, li.firstChild);
        }
        ul.appendChild(li);
      });
      body.appendChild(ul);

      if (cat !== 'poi' && list.length > 1) {
        var cmp = el('button', { class: 'btn', type: 'button',
          text: compareActive(cat) ? 'Завершити вибір' : 'Порівняти два набори' });
        cmp.addEventListener('click', function () {
          var on = compareActive(cat);
          if (on && S.diffResult && S.diffCat === cat) clearDiff();
          setCompareMode(cat, !on);
          paint();
        });
        body.appendChild(el('p', { class: 'sets-dlg__empty',
          text: 'Виберіть два набори. Старіший стане початковим.' }));
        body.appendChild(cmp);
      }
    }

    paint();
    if (startCompare && !compareActive(cat)) { setCompareMode(cat, true); paint(); }
    var close = el('button', { class: 'btn', type: 'button', text: 'Закрити' });
    m = ui.modal({
      title: 'Набори: ' + rowTitle(cat).toLowerCase(),
      body: body, footer: [close]
    });
    close.addEventListener('click', function () { m.close(); });
    return m;
  }

  /**
   * The three ways a source can arrive. Kept in one place because the empty
   * slot and the replace dialog must offer the same
   * three - a button that silently means "file only" is a trap once the last
   * import came from a link or from text.
   */
  /**
   * How a source gets in: a link first, a file and a text list under it.
   *
   * The link is the common case - reports arrive as a map, not as a file - so
   * it is a field standing open rather than a button that opens a dialog that
   * holds a field. The two buttons under it are the other ways in, and they
   * stay buttons because they open the operating system's own dialogs.
   */
  function sourceChooser(target, onChosen, opts) {
    var o = opts || {};
    var box = el('div', { class: 'source-pick' });
    if (o.explain) {
      box.appendChild(el('p', { class: 'source-pick__lead', text:
        'Посилання на карту Google My Maps – застосунок прочитає її сам і ' +
        'зіставить одразу. «Файл» – KML, KMZ або CSV з вашого диска. ' +
        '«Текстом» – список координат, скопійований із повідомлення.' }));
    }

    var inp = el('input', { class: 'input', type: 'url',
                            placeholder: 'посилання на карту (mid=…)' });
    var hint = el('div', { class: 'eyebrow source-pick__hint' });
    var go = el('button', { class: 'btn btn--primary btn--sm', text: 'Відкрити' });
    go.disabled = true;

    function refresh() {
      var url = kmlExportUrl(inp.value);
      go.disabled = !url;
      hint.textContent = !inp.value.trim() ? ''
        : (url ? 'Посилання розпізнано' : 'У посиланні немає параметра mid або це не карта Google');
      hint.style.color = url ? 'var(--status-ok)' : 'var(--status-warn)';
    }
    function submit() {
      if (!kmlExportUrl(inp.value)) return;
      var url = inp.value.trim();
      lastAuto = url;
      if (onChosen) onChosen();
      if (S.settings.fetchLinks === false) { openLinkDialog(target, url); return; }
      importFromLink(target, url);
    }

    /* Розпізнане посилання береться в роботу саме: натискати кнопку після
       вставлення - зайвий крок, бо іншого наміру, ніж «читай оцю карту», у
       вставленого посилання немає. Пауза перед запуском - щоб не смикатися,
       поки адресу ще дописують руками, а `lastAuto` - щоб та сама адреса не
       пішла вдруге від зайвої події. Кнопка лишається: нею повторюють спробу,
       якщо запит не вдався. */
    var autoTimer = null, lastAuto = null;
    var AUTO_DELAY = 450;
    function scheduleAuto() {
      clearTimeout(autoTimer);
      var url = inp.value.trim();
      if (!kmlExportUrl(url) || url === lastAuto) return;
      hint.textContent = 'Посилання розпізнано – читаю карту…';
      autoTimer = setTimeout(function () {
        // Поле могло змінитися або зникнути разом із діалогом, поки чекали.
        if (!inp.isConnected || inp.value.trim() !== url) return;
        submit();
      }, AUTO_DELAY);
    }
    inp.addEventListener('input', function () { refresh(); scheduleAuto(); });
    inp.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(autoTimer); submit(); }
    });
    go.addEventListener('click', function () { clearTimeout(autoTimer); submit(); });

    box.appendChild(el('div', { class: 'source-pick__row' }, [
      ui.clearable(inp, { validate: function (v) { return !!kmlExportUrl(v); } }), go
    ]));
    box.appendChild(hint);

    var file = el('button', { class: 'btn' }, [
      el('span', { 'data-icon': 'upload' }), el('span', { text: ' Файл' })
    ]);
    file.addEventListener('click', function () {
      if (onChosen) onChosen();
      pickFile(target);
    });
    var text = el('button', { class: 'btn', text: 'Текстом' });
    text.addEventListener('click', function () {
      if (onChosen) onChosen();
      openTextDialog(target);
    });
    box.appendChild(el('div', { class: 'poi-card__actions' }, [file, text]));
    ui.hydrateIcons(box);
    refresh();
    return box;
  }

  /* ------------------------------------------------------------------ *
   * Швидке джерело – поле під радіусом у кроці 2.
   *
   * Після того як точки інтересу завантажено, щоденна робота - це вставити
   * свіже вивантаження й прочитати доповідь. Тому під радіусом стоїть одне
   * поле, яке приймає і те, і те:
   *
   *   - посилання на карту – читається саме, а вид даних (обізнаність чи
   *     планові цілі) береться з назви самої карти;
   *   - текст – список координат, який стає обізнаністю ворога: по радіо
   *     передають те, що ворог бачить, а не його плани.
   *
   * Згоди на заміну поле не питає: на категорію зберігається одне поточне
   * джерело, і вставлене посилання не має іншого наміру, ніж «працюй із цим».
   * Що саме замінено, каже тост після імпорту.
   * ------------------------------------------------------------------ */
  function buildQuickSource() {
    var host = $('#addDrop');
    if (!host) return;
    ui.clear(host);

    var area = el('textarea', { class: 'add-box__text', spellcheck: 'false',
      'aria-label': 'Додати дані',
      placeholder: 'Перетягніть сюди файл, вставте посилання на карту або координати текстом' });
    var plus = el('button', { class: 'btn btn--icon add-box__file', type: 'button',
      title: 'Обрати файл', 'aria-label': 'Обрати файл', html: ui.icon('plus', 18) });
    plus.addEventListener('click', function () { pickFile('auto'); });
    var hint = el('p', { class: 'add-box__hint', role: 'status' });
    var add = el('button', { class: 'btn btn--sm btn--primary', type: 'button', hidden: true });
    host.appendChild(el('div', { class: 'add-box' }, [
      area,
      hint,
      el('div', { class: 'add-box__foot' }, [plus, add]),
      el('div', { class: 'add-box__over', 'aria-hidden': 'true', text: 'Відпустіть, щоб додати' })
    ]));

    /* Посилання читається саме: іншого наміру в нього немає. Текст чекає на
       кнопку - вона каже, скільки точок розпізнано, і дописати ще рядок
       можна, не додавши половини. `last` - щоб та сама адреса не пішла
       вдруге від зайвої події. */
    var timer = null, last = null, parsed = null;
    var DELAY = 450;

    function read() {
      var value = area.value, text = value.trim();
      parsed = null;
      add.hidden = true;
      hint.textContent = '';
      if (!text) return;
      if (kmlExportUrl(value)) { runLink(value); return; }
      var res = parsers.parseTextList(value, S.settings);
      if (!res.points.length) {
        hint.textContent = /https?:|google\.[a-z.]+\/maps/i.test(text)
          ? 'У посиланні немає номера карти. Відкрийте карту, скопіюйте адресу ще раз ' +
            'або збережіть її як KML.'
          : 'Це не схоже ні на посилання на карту, ні на координати. Приймаються MGRS, ' +
            'WGS84, УСК-2000 і посилання Google My Maps.';
        return;
      }
      parsed = res;
      var n = res.points.length, bad = res.skipped.length;
      if (bad) {
        hint.textContent = 'Розпізнано ' + n + ' ' +
          EA.report.plural(n, 'координату', 'координати', 'координат') + ', не розпізнано ' + bad + ' ' +
          EA.report.plural(bad, 'рядок', 'рядки', 'рядків') + ': ' +
          res.skipped.slice(0, 12).map(function (s) { return s.line; }).join(', ') +
          (bad > 12 ? '…' : '') + '.';
      }
      add.textContent = 'Додати ' + n + ' ' + EA.report.plural(n, 'точку', 'точки', 'точок');
      add.hidden = false;
    }

    function addText() {
      if (!parsed) read();
      if (!parsed) return;
      var bytes = new TextEncoder().encode(area.value);
      var meta = {
        fileName: 'Список координат (' + EA.report.fmtTs(Date.now()) + ')',
        fileSize: bytes.length, fileType: 'text/plain', sourceTime: null, sourceUrl: null
      };
      var res = parsed;
      parsed = null;
      try {
        Promise.resolve(finishImport('awareness', meta, bytes, res.points, res.skipped,
                                     res.duplicates, { source: 'текст' }, { silent: true }))
          .catch(function (err) { fail('Не вдалося додати список', err); });
      } catch (err) { fail('Не вдалося додати список', err); }
    }
    add.addEventListener('click', function () { addText(); area.focus(); });
    area.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); addText(); }
    });

    function runLink(value) {
      if (value === last) return;
      last = value;
      var raw = value.trim();
      /* Вимкнене читання за посиланням повертає старий шлях: файл завантажує
         браузер, а категорію питаємо, бо назви карти ми ще не бачили. */
      if (S.settings.fetchLinks === false) {
        chooseCategory(null).then(function (cat) { if (cat) openLinkDialog(cat, linkIn(raw)); });
        return;
      }
      importFromLink('auto', raw, { silent: true, hintText: raw });
    }

    area.addEventListener('input', function () {
      clearTimeout(timer);
      if (!area.value.trim()) { last = null; read(); return; }
      timer = setTimeout(function () { if (area.isConnected) read(); }, DELAY);
    });

    /* Імпорт асинхронний, тож поле дізнається про його кінець подією, а не з
       власного виклику. Після помилки текст лишається: його правлять. */
    EA.bus.on('source-done', function (p) {
      if (!area.isConnected) return;
      clearTimeout(timer);
      last = null;
      if (p && p.ok) { area.value = ''; read(); }
    });
    return host;
  }

  /* Файл кидають на все вікно, а підсвічується поле: туди ж прийде й
     відповідь. Лічильник потрібен, бо dragleave приходить і тоді, коли
     курсор переходить між дітьми. */
  function bindFileDrop() {
    var depth = 0;
    var hasFile = function (ev) {
      return ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types || [], 'Files') >= 0;
    };
    var mark = function (on) {
      var h = $('#addDrop');
      if (h) h.dataset.over = String(on);
    };
    window.addEventListener('dragenter', function (ev) {
      if (!hasFile(ev)) return;
      depth++;
      mark(true);
    });
    window.addEventListener('dragover', function (ev) { if (hasFile(ev)) ev.preventDefault(); });
    window.addEventListener('dragleave', function (ev) {
      if (!hasFile(ev)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) mark(false);
    });
    window.addEventListener('drop', function (ev) {
      if (!hasFile(ev)) return;
      ev.preventDefault();
      depth = 0;
      mark(false);
      var f = ev.dataTransfer.files[0];
      if (f && !(vaultEnabled() && !EA.vault.isUnlocked())) handleFile(f, 'auto');
    });
  }

  function openReplaceDialog(cat) {
    var list = store.sets(cat);
    var rec = list[0];
    var keep = keepLimit();
    var body = el('div');
    body.appendChild(el('div', { class: 'notice', html:
      (rec ? 'Свіжий набір: <strong>' + ui.esc(rec.fileName) + '</strong> – ' +
             EA.report.nPoints(rec.pointCount) + '.<br>'
           : 'У категорії ще нічого немає.<br>') +
      (keep > 1
        ? 'Нове джерело стане набором 1; попередні лишаться позаду нього. ' +
          'Категорія тримає до ' + keep + ' наборів' +
          (list.length >= keep ? ', тож найстаріший зникне.' : '.')
        : 'Межа - один набір на категорію, тож нове джерело замінить поточне.') }));
    var dlg;
    body.appendChild(sourceChooser(cat, function () { if (dlg) dlg.close(); },
                                   { explain: true }));
    var close = el('button', { class: 'btn', text: 'Скасувати' });
    dlg = ui.modal({
      eyebrow: categoryLabel(cat),
      title: keepLimit() > 1 ? 'Додати джерело' : 'Замінити джерело',
      body: body, footer: [close]
    });
    close.addEventListener('click', dlg.close);
    /* Курсор одразу в полі посилання: діалог відкрили, щоб замінити
       джерело, а найчастіше джерело - це карта, посилання на яку вже
       лежить у буфері. Лишається вставити.
       Через такт: діалог щойно з'явився, і фокус у вузлі, який ще
       домальовується, браузер не ставить. */
    var linkField = body.querySelector('input[type="url"]');
    if (linkField) setTimeout(function () { linkField.focus(); }, 50);
  }

  /* ------------------------------------------------------------------ *
   * Coordinates pasted as text.
   *
   * Reports arrive in chats far more often than as files, so the list is
   * accepted as it is written: numbered lines, a coordinate each, sometimes a
   * word about it. Nothing but the coordinate is guessed at - a line without
   * one is reported, not invented.
   * ------------------------------------------------------------------ */
  function openTextDialog(target) {
    var dlg;
    var body = el('div');
    body.appendChild(el('div', { class: 'notice', html:
      'Вставте список координат – MGRS, WGS84 (DD чи DMS) або УСК-2000, по одній ' +
      'на рядок. Номер на початку рядка й підпис після тире чи двокрапки ' +
      'розпізнаються: <code>3. 37U CQ 52958 28290 - пункт-3</code>.' }));

    var area = el('textarea', { class: 'input', rows: '10', spellcheck: 'false',
      style: 'width:100%;resize:vertical;font-family:var(--font-mono)',
      placeholder: '1. 37U CQ 53719 29382\n2. 37U CQ 54479 30475 - ціль' });
    body.appendChild(ui.field('Список координат',
      ui.clearable(area, { validate: coordListIsWhole })));

    var status = el('div', { class: 'notice' });
    var preview = el('div', { style: 'max-height:12rem;overflow:auto' });
    body.appendChild(status);
    body.appendChild(preview);

    var parsed = { points: [], skipped: [], duplicates: 0 };
    function refresh() {
      parsed = parsers.parseTextList(area.value, S.settings);
      ui.clear(preview);
      var n = parsed.points.length;
      status.className = 'notice' + (n ? '' : ' notice--warn');
      status.innerHTML = n
        ? '<strong>Розпізнано ' + EA.report.nPoints(n) + '.</strong>' +
          (parsed.skipped.length ? ' Пропущено рядків: ' + parsed.skipped.length + '.' : '') +
          (parsed.duplicates ? ' Повторів відкинуто: ' + parsed.duplicates + '.' : '')
        : 'Координат поки не знайдено.';
      ok.disabled = !n;
      if (!n) return;
      var tbl = el('table', { class: 'table' });
      tbl.appendChild(el('thead', {}, [el('tr', {}, [
        el('th', { scope: 'col', text: '#' }), el('th', { scope: 'col', text: 'Назва' }), el('th', { scope: 'col', text: 'MGRS' })
      ])]));
      var tb = el('tbody');
      parsed.points.slice(0, 50).forEach(function (pt, i) {
        tb.appendChild(el('tr', {}, [
          el('td', { text: String(i + 1) }),
          el('td', { text: pt.name }),
          el('td', { class: 'coord', text: geo.formatMgrs(pt.lat, pt.lon, S.settings.mgrsPrecision) })
        ]));
      });
      tbl.appendChild(tb);
      preview.appendChild(tbl);
      if (parsed.skipped.length) {
        var d = el('details');
        d.appendChild(el('summary', { text: 'Пропущені рядки (' + parsed.skipped.length + ')' }));
        var ul = el('ul');
        parsed.skipped.slice(0, 50).forEach(function (sk) {
          ul.appendChild(el('li', { text: 'рядок ' + sk.line + ': ' + sk.reason }));
        });
        d.appendChild(ul);
        preview.appendChild(d);
      }
    }
    area.addEventListener('input', refresh);

    var cancel = el('button', { class: 'btn', text: 'Скасувати' });
    var ok = el('button', { class: 'btn btn--primary', text: 'Додати', disabled: true });
    ok.addEventListener('click', function () {
      var text = area.value;
      dlg.close();
      var meta = {
        fileName: 'Список координат (' + EA.report.fmtTs(Date.now()) + ')',
        fileSize: new TextEncoder().encode(text).length,
        fileType: 'text/plain',
        sourceTime: null,
        sourceUrl: null
      };
      try {
        finishImport(target, meta, new TextEncoder().encode(text),
                     parsed.points, parsed.skipped, parsed.duplicates, { source: 'текст' });
      } catch (err) { fail('Не вдалося додати список', err); }
    });
    dlg = ui.modal({
      eyebrow: target === 'poi' ? 'Точки інтересу' : C.CATEGORIES[target].label,
      title: 'Список координат',
      body: body, footer: [cancel, ok]
    });
    cancel.addEventListener('click', dlg.close);
    refresh();
  }

  /** Drop one set, leaving the rest of the category where it is. */
  function confirmDropSet(cat, rec) {
    if (!rec) return;
    var st = (S.setStats || {})[cat + ':' + rec.id];
    var hits = st ? st.matches : 0;
    ui.confirmDialog({
      title: 'Видалити набір?',
      message: EA.report.quoted(rec.fileName) + ' – ' + EA.report.nObjects(rec.pointCount) + ', ' +
               EA.report.fmtTs(rec.importedAt) + '. Сам файл на диску лишиться.',
      extra: !hits ? null : warnBox('У наборі ' + EA.report.nMatches(hits), [
        el('p', { class: 'hint', text: 'Без нього застосунок ці обʼєкти не перевірятиме.' })
      ]),
      confirmLabel: 'Видалити набір', danger: true
    }).then(function (yes) {
      if (!yes) return;
      return store.deleteFile(rec.id).then(function () {
        /* categoryLabel(), а не C.CATEGORIES[cat]: набори бувають і в точках
           інтересу, а їх у переліку категорій ворога немає. Запис уже
           видалено, тож виняток тут не скасовував видалення - він з'їдав
           reloadAll() після нього, і набір зникав аж після перезавантаження
           сторінки. */
        ui.toast.simple('ok', 'Набір видалено', categoryLabel(cat) + ' · ' + rec.fileName);
        return reloadAll();
      }).then(function () { runMatching(false); });
    }).catch(function (err) { fail('Не вдалося видалити набір', err); });
  }

  /* ------------------------------------------------------------------ *
   * Import by link.
   *
   * The fallback for when reading maps by link is switched off or the request
   * failed: the application then asks the browser to download the file.
   *
   * What it can do is turn a map link into its KML export address, open that
   * in a tab so the browser downloads the file, and remember the link as the
   * source of the import once the downloaded file is picked.
   * ------------------------------------------------------------------ */
  /**
   * Адреса експорту KML з того, що вставив оператор.
   *
   * Вставляють не лише посилання. По радіо й у чатах іде повідомлення цілком:
   * заголовок, час, посилання, гриф - і людина копіює його все. Доти такий
   * текст не був ні посиланням (бо `URL()` не розбирає абзац), ні списком
   * координат (бо координат у ньому немає), тож не ставалося нічого. Тепер
   * посилання шукається і ВСЕРЕДИНІ тексту: решта повідомлення - обгортка,
   * і те, що в ній сказано, читається окремо як підказка про категорію.
   */
  function kmlExportUrl(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    var whole = exportUrlOf(text);
    if (whole) return whole;
    /* Ціле не розібралося - шукаємо лексему, схожу на адресу. Беремо першу,
       що справді дає номер карти: випадкове слово з крапкою нею не стане. */
    var parts = text.split(/[\s<>"'()\[\]]+/);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].length < 12) continue;
      var got = exportUrlOf(parts[i]);
      if (got) return got;
    }
    return null;
  }

  /**
   * Саме посилання з тексту, у який його вставили.
   *
   * Джерелом запамʼятовується адреса карти, а не весь абзац: у картці обʼєкта
   * з неї робиться клікабельне посилання, а гриф і час поруч із ним там
   * нікому не потрібні - і зберігати їх у базі теж немає потреби.
   */
  function linkIn(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (exportUrlOf(text)) return text;
    var parts = text.split(/[\s<>"'()\[\]]+/);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].length >= 12 && exportUrlOf(parts[i])) return parts[i];
    }
    return text;
  }

  function exportUrlOf(raw) {
    var u;
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    /* Скопійоване з адресного рядка посилання часто приходить без схеми:
       браузер її не показує, людина копіює те, що бачить. Без неї URL() не
       розбирає рядок узагалі, і посилання на карту діставалося розбирачу
       координат, який знаходив у ньому «точку» 0°, 1°. Схема дописується
       тільки тому, що схоже на хост із шляхом, - довільний текст лишається
       текстом. */
    if (!/^[a-z][a-z0-9+.-]*:/i.test(text) && /^[a-z0-9.-]+\.[a-z]{2,}(\/|\?)/i.test(text)) {
      text = 'https://' + text;
    }
    try { u = new URL(text); } catch (err) { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    var mid = u.searchParams.get('mid');
    /* "google." at the start is not enough: google.evil.com would pass it. The
       host must be google plus country-domain labels and nothing else. */
    if (!mid || !/^(www\.)?google(\.[a-z]{2,3})+$/i.test(u.hostname)) return null;
    /* The address is assembled on OUR origin constant, not on the one in the
       link: the link supplies an id, nothing more. That is also what lets the
       policy name a single host instead of a wildcard. */
    return C.MAP_LINK_ORIGIN + '/maps/d/kml?mid=' + encodeURIComponent(mid) + '&forcekml=1';
  }
  /* ------------------------------------------------------------------ *
   * A map behind a link, read directly.
   *
   * The export address is built here, from EA.CONST.MAP_LINK_ORIGIN and the
   * map id in the pasted link - never from the link's own host. A look-alike
   * domain therefore cannot point the request anywhere: the only thing it can
   * supply is an id, and the only thing that comes back is read as a file.
   *
   * The request carries no cookies and no referrer, happens only in answer to
   * a link the operator typed, and is the single fetch() in the application -
   * both builders count it and fail if a second one appears.
   * ------------------------------------------------------------------ */
  var LINK_TIMEOUT = 30000;

  function fetchMapLink(exportUrl) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, LINK_TIMEOUT);
    return fetch(exportUrl, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'follow',
      signal: ctl ? ctl.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('сервер відповів ' + res.status);
      /* The ceiling is the same one a picked file meets: the parsing happens in
         this tab either way, and a reply without a limit would hang it. */
      var len = +res.headers.get('content-length');
      if (len && len > C.FILE_SIZE.max) {
        throw new Error('файл більший за межу (' + ui.fmtBytes(len) + ')');
      }
      return res.arrayBuffer();
    }).then(function (buf) {
      clearTimeout(timer);
      var bytes = new Uint8Array(buf);
      if (bytes.length > C.FILE_SIZE.max) {
        throw new Error('файл більший за межу (' + ui.fmtBytes(bytes.length) + ')');
      }
      if (!bytes.length) throw new Error('порожня відповідь');
      return bytes;
    }).catch(function (err) {
      clearTimeout(timer);
      throw (err && err.name === 'AbortError')
        ? new Error('час очікування вийшов (' + Math.round(LINK_TIMEOUT / 1000) + ' с)')
        : err;
    });
  }

  /** The map's own title, so the source is named by what it is. */
  function kmlTitle(bytes) {
    try {
      var head = new TextDecoder('utf-8').decode(bytes.subarray(0, 4096));
      var m = /<name>([^<]{1,120})<\/name>/.exec(head);
      var t = m && m[1].trim();
      if (!t) return null;
      /* Назва карти часто кінчається крапкою чи пробілом, а до неї ще
         додається розширення: без цього виходить «назва..kml». */
      return t.replace(/[\\/:*?"<>|]/g, ' ').replace(/[\s.]+$/, '').trim() || null;
    } catch (err) { return null; }
  }

  /**
   * Fetch the map a link points at and import it like any other file: the same
   * size limits, the same parser, the same confirmation before replacing.
   */
  function importFromLink(target, rawUrl, opts) {
    var o = opts || {};
    var exportUrl = kmlExportUrl(rawUrl);
    if (!exportUrl) return;
    var prog = progressOverlay('Читаю карту за посиланням…');
    fetchMapLink(exportUrl).then(function (bytes) {
      prog.done();
      var zipped = EA.zip.isZip(bytes);
      var name = (kmlTitle(bytes) || 'карта за посиланням') + (zipped ? '.kmz' : '.kml');
      pendingSourceUrl = linkIn(rawUrl);
      var file = new File([bytes], name, {
        type: zipped ? 'application/vnd.google-earth.kmz'
                     : 'application/vnd.google-earth.kml+xml'
      });
      /* Карта сама каже, що вона таке: вид даних беремо з її назви тими
         самими підказками, що ловлять файл, покладений не в той крок. Якщо
         назва мовчить - питаємо, бо покладене не в ту категорію джерело
         імпортується без помилок і просто не дає збігів. */
      if (target !== 'auto') { handleFile(file, target, o); return; }
      /* Назва карти - перше слово, але не єдине: у повідомленні, з якого взяли
         посилання, категорія часто названа прямо («Планові цілі ворога…»), і
         питати після цього означає питати про те, що вже сказано. */
      categoryFromName(name, o.hintText).then(function (cat) {
        if (!cat) return;
        handleFile(file, cat, Object.assign({}, o, { silent: true }));
      });
    }).catch(function (err) {
      prog.done();
      /* Falling back rather than failing: the browser can still fetch what the
         page could not - a login wall, a network without this host, a map that
         is not shared. The old path asks the browser to download it. */
      EA.bus.emit('source-done', { ok: false });
      var why = 'Карту не прочитано: ' + ((err && err.message) || 'невідома помилка') +
        '. Перевірте мережу й доступ до карти або завантажте її файлом.';
      addNotice('err', why, [
        smallBtn('Спробувати ще раз', function () { importFromLink(target, rawUrl, o); }),
        smallBtn('Завантажити файл у браузері', function () {
          if (target !== 'auto') { openLinkDialog(target, linkIn(rawUrl)); return; }
          /* Карти немає, тож і назви, з якої читався вид даних, теж. */
          chooseCategory(null).then(function (cat) {
            if (cat) openLinkDialog(cat, linkIn(rawUrl));
          });
        })
      ]);
    });
  }

  /** target: the category the file will become a set of. */
  function openLinkDialog(target, prefill) {
    var body = el('div');
    body.appendChild(el('div', { class: 'notice', html:
      '<strong>Файл карти завантажить ваш браузер.</strong> Це запасний шлях: ' +
      'читання карт за посиланням вимкнено, або запит не вдався. Посилання ' +
      'перетворюється на адресу експорту KML, ви обираєте завантажений файл, а ' +
      'застосунок запамʼятовує посилання як джерело. Ваші точки нікуди не йдуть.' }));

    var inp = el('input', { class: 'input', type: 'url',
                            placeholder: 'посилання на карту з параметром mid' });
    var hint = el('div', { class: 'eyebrow',
      style: 'text-transform:none;letter-spacing:normal;word-break:break-all' });
    var open = el('button', { class: 'btn btn--primary', text: 'Завантажити файл KML' });
    /* Hidden until the download has actually been started: offering to pick a
       file that does not exist yet is an instruction pretending to be a
       button. */
    var pick = el('button', { class: 'btn', text: 'Обрати завантажений файл',
                              style: 'display:none' });
    var exportUrl = null;

    function refresh() {
      exportUrl = kmlExportUrl(inp.value);
      open.disabled = !exportUrl;
      hint.textContent = inp.value.trim()
        ? (exportUrl ? 'Адреса експорту: ' + exportUrl
                     : 'У посиланні немає параметра mid – відкрийте карту вручну ' +
                       'і скористайтесь її власним експортом у KML.')
        : '';
      hint.style.color = exportUrl ? 'var(--status-ok)' : 'var(--status-warn)';
    }
    inp.addEventListener('input', refresh);
    open.addEventListener('click', function () {
      if (!exportUrl) return;
      root.open(exportUrl, '_blank', 'noopener');
      pick.style.display = '';
      pick.classList.add('btn--primary');
      open.classList.remove('btn--primary');
    });
    pick.addEventListener('click', function () {
      pendingSourceUrl = inp.value.trim();
      dlg.close();
      pickFile(target);
    });

    body.appendChild(ui.field('Вставте посилання на карту',
      ui.clearable(inp, { validate: function (v) { return !!kmlExportUrl(v); } }),
      { extra: [hint] }));
    var close = el('button', { class: 'btn', text: 'Скасувати' });
    var dlg = ui.modal({
      eyebrow: target === 'poi' ? 'Точки інтересу' : C.CATEGORIES[target].label,
      title: 'Джерело за посиланням',
      body: body, footer: [close, open, pick]
    });
    close.addEventListener('click', dlg.close);
    /* Посилання вже ввели у виборі джерела - переписувати його вдруге не
       треба, тож поле приходить заповненим і одразу перевіреним. */
    if (prefill) inp.value = prefill;
    refresh();
    if (prefill) inp.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /* ================================================================== *
   * Comparison of two sources, neither of which is stored
   * ================================================================== */
  /* ================================================================== *
   * Comparison of two sets of ONE category
   *
   * Comparing awareness against mined ground answered a question nobody has:
   * the two describe different things, and every object of one is "added"
   * against the other. What is worth comparing is the same category a day
   * apart - and that now lives where those sets live, in the category itself.
   *
   * So the panel has no comparison section of its own any more. A category
   * holding more than one set offers "Порівняти набори"; the sets grow
   * checkboxes, two of them can be ticked, and the second tick runs it.
   * ================================================================== */
  var compareCat = null;      // категорія, у якій зараз обирають
  var comparePick = [];       // id обраних наборів, не більше двох

  function compareActive(cat) { return compareCat === cat; }
  function comparePicked(rec) { return comparePick.indexOf(rec.id) >= 0; }

  function setCompareMode(cat, on) {
    compareCat = on ? cat : null;
    comparePick = [];
    renderAll();
  }

  /**
   * Дві позначені - це вже розпорядження порівняти.
   *
   * Третю не беремо: порівняння завжди між двома, і мовчки відкинути одну з
   * трьох означало б порівняти не те, що обрали. Прапорці решти наборів
   * вимикаються, доки одну з двох не знімуть.
   */
  function pickForCompare(cat, rec, on) {
    if (on) {
      if (comparePick.length >= 2 || comparePicked(rec)) return;
      comparePick = comparePick.concat([rec.id]);
    } else {
      comparePick = comparePick.filter(function (id) { return id !== rec.id; });
    }
    renderDataRows();
    if (comparePick.length === 2) runCompareSets(cat);
  }

  function runCompareSets(cat) {
    var list = store.sets(cat).filter(function (r) { return comparePicked(r); });
    if (list.length !== 2) return;
    /* A - старіше, B - новіше: порівняння читається як «що змінилося відтоді
       й дотепер», і зворотний порядок перевернув би «додано» з «прибрано». */
    list.sort(function (a, b) {
      /* Старіший - за часом даних: учорашнє вивантаження, додане після
         сьогоднішнього, все одно вчорашнє. */
      var ta = stampOf(a), tb = stampOf(b);
      if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
      return (a.importedAt || 0) - (b.importedAt || 0);
    });
    var slot = function (rec) {
      return { fileName: rec.fileName, sourceUrl: rec.sourceUrl || null,
               sourceTime: rec.sourceTime, pointCount: (rec.points || []).length,
               points: rec.points || [], id: rec.id };
    };
    diffSlots.diffA = slot(list[0]);
    diffSlots.diffB = slot(list[1]);
    S.diffCat = cat;
    runDiff();
  }

  function renderMatchSummary() {
    // Числа живуть у вердикті шапки й у переліку загроз.
    renderHeaderStats(S.matchResult);
    var box = $('#matchSummary');
    if (!box) return;
    ui.clear(box);
    var r = S.matchResult;
    var loaded = loadedCats();
    // Nothing to compare against: a card of zeroes would only state that the
    // work has not started yet, which the import buttons already say.
    if (!r || !loaded.length) return;
    /* Split by category before the total: "3 matches" does not say whether the
       enemy has merely seen the point or has planned a strike on it, and those
       two are not the same news. */
    var card = el('div', { class: 'card' }, [
      el('div', { class: 'eyebrow', text: 'Результат зіставлення' })
    ]);
    loaded.forEach(function (cat) {
      var bt = (r.byType && r.byType[cat]) || { total: 0, threatened: 0, nearest: null };
      card.appendChild(el('div', { class: 'match-row match-row--' + cat }, [
        el('span', { class: 'match-row__dot' }),
        el('span', { class: 'match-row__lbl', text: C.CATEGORIES[cat].short }),
        el('span', { class: 'match-row__val',
          text: EA.report.nMatches(bt.markers || 0) + ' · ' + EA.report.nPoints(bt.threatened) })
      ]));
      if (bt.nearest != null) {
        card.appendChild(el('div', { class: 'hist-item__meta',
          text: 'найближчий ' + Math.round(bt.nearest) + ' м' }));
      }
    });
    card.appendChild(el('div', { class: 'summary-strip', style: 'border:0;background:transparent;padding:var(--space-2) 0' }, [
      el('div', { class: 'stat stat--lead' }, [
        el('span', { class: 'stat__val', text: String(r.markers) }),
        el('span', { class: 'stat__lbl',
          text: EA.report.plural(r.markers, 'маркер', 'маркери', 'маркерів') +
                (loaded.length > 1 ? ' разом' : '') })
      ]),
      el('div', { class: 'stat' }, [
        el('span', { class: 'stat__val', text: r.threatened + '/' + r.poiCount }),
        el('span', { class: 'stat__lbl',
          text: EA.report.plural(r.threatened, 'точка', 'точки', 'точок') + ' під загрозою' })
      ])
    ]));
    card.appendChild(el('div', { class: 'hist-item__meta',
      text: '0–50 м: ' + r.buckets.d50 + ' · 50–100: ' + r.buckets.d100 +
            ' · 100–200: ' + r.buckets.d200 + ' · >200: ' + r.buckets.dFar }));
    box.appendChild(card);
  }

  /* ================================================================== *
   * Перелік загроз
   *
   * Стопка доповідей поверх мапи була чергою повідомлень: кожне
   * стосувалося одного джерела, жило своїм життям, і щоб зібрати
   * картину, оператор мусив прочитати чотири й скласти їх у голові.
   * Перелік каже відразу все: що під загрозою, від чого й як близько.
   * ================================================================== */

  /** Час і назва джерела по категоріях - для моделі переліку. */
  function sourceInfo() {
    var out = {};
    CATS.forEach(function (cat) {
      var rec = store.activeRecord(cat);
      if (!rec) return;
      /* Час даних - це час із назви вивантаження (`sourceTime`), а не час
         імпорту: файл від учора, доданий щойно, казав би про себе
         «дані на зараз». */
      out[cat] = {
        name: rec.fileName || null,
        /* Скільки обʼєктів у джерелі – з самого запису, а не зі збігів:
           «Перевірено: Мінування, 0 обʼєктів» над файлом із двома ділянками
           читається як «файл порожній». */
        count: rec.pointCount != null ? rec.pointCount : null,
        time: rec.sourceTime || (rec.fileName ? parsers.timeFromName(rec.fileName) : null)
      };
    });
    return out;
  }

  var threatFilter = null;      // null = усі
  var openRow = null;           // ключ розкритого рядка

  function catGlyph(type) {
    var span = el('span', { class: 'threat__glyph', 'aria-hidden': 'true' });
    /* Гліф темним контуром під заливкою - як і на мапі: жовта обізнаність
       на світлій поверхні інакше не набирає порога, а колір категорії
       міняти не можна. Поруч завжди стоїть назва словом: колір ніколи не
       єдиною ознакою. */
    span.innerHTML = ui.map.glyphFor(type);
    return span;
  }

  /** Мітка праворуч у рядку: відстань або слово. */
  function threatMark(row) {
    if (row.inside) return { text: 'У межах', danger: true };
    if (row.crossing) return { text: 'Перетин', danger: true };
    return { text: row.dist + ' м', danger: false };
  }

  /** Рядок загрози. `group` - категорія, коли список зібрано за типом. */
  function threatRow(row, group) {
    var key = (group || '') + '|' + row.key;
    var open = openRow === key;
    var mark = threatMark(row);
    var li = el('li', { class: 'threat' + (group ? ' threat--line' : ''), 'data-open': String(open) });
    /* Анонімна форма не каже ні відстані, ні «перетину», ні тлом рядка:
       метри разом із населеним пунктом ставлять нашу точку на мапу. */
    if (mark.danger && !anonOn()) li.dataset.danger = '1';

    var head = el('button', { class: 'threat__head', type: 'button',
                              'data-key': 'row:' + key, 'aria-expanded': String(open) });
    var place = row.settlement || 'н.п. не вказано';
    var title = el('span', { class: 'threat__title' }, [
      el('span', { class: 'threat__name', text: row.name || 'без назви' })
    ]);
    if (group) {
      title.appendChild(document.createTextNode(' '));
      title.appendChild(el('span', { class: 'threat__place', text: place }));
    }
    head.appendChild(title);
    if (!anonOn()) {
      head.appendChild(el('span', {
        class: 'threat__mark' + (mark.danger ? ' threat__mark--danger' : '')
      }, mark.danger
        ? [el('span', { html: ui.icon('alert', 13) }), el('span', { text: mark.text })]
        : [document.createTextNode(mark.text)]));
    }
    if (!group) {
      var lines = el('span', { class: 'threat__cats' });
      row.cats.forEach(function (c) {
        var bits = [c.label, c.dataAt];
        /* Своя відстань - лише там, де вона не та сама, що велика праворуч. */
        if (!anonOn() && row.cats.length > 1 && distWords(c) !== distWords(row)) bits.push(distWords(c));
        bits.push(place);
        lines.appendChild(el('span', { class: 'threat__cat' }, [
          catGlyph(c.type), el('span', { class: 'threat__cat-text', text: bits.filter(Boolean).join(', ') })
        ]));
      });
      head.appendChild(lines);
    }
    head.addEventListener('click', function () {
      if (narrow()) { threatCard(key); return; }
      openRow = open ? null : key;
      renderThreats();
      if (!openRow) return;
      /* Рядок веде мапу до виміряного метра, а не до позначки: у лінії
         позначка - середина, і збіг може бути за кілометр від неї. */
      var at = row.at || { lat: row.lat, lon: row.lon };
      ui.map.focusMatch(at.lat, at.lon, row.dist);
    });
    li.appendChild(head);

    /* Кнопка копіювання стоїть поруч, а не всередині кнопки рядка: кнопка в
       кнопці - це розмітка, яку браузер править на свій розсуд. */
    var say = function () { return row.message({ anon: anonOn(), radius: S.settings.radius }); };
    var copy = el('button', {
      class: 'btn btn--icon threat__copy', type: 'button', 'data-key': 'copy:' + key,
      title: 'Скопіювати повідомлення',
      'aria-label': 'Скопіювати повідомлення для ' + (row.name || 'обʼєкта'),
      html: ui.icon('copy')
    });
    function doCopy() {
      copyMessage(demoTag(say())).then(function (ok) {
        if (!ok) return;
        copy.dataset.done = '1';
        copy.innerHTML = ui.icon('check');
        setTimeout(function () {
          delete copy.dataset.done;
          copy.innerHTML = ui.icon('copy');
        }, 1400);
      });
    }
    copy.addEventListener('click', doCopy);
    li.appendChild(copy);

    if (open) {
      var body = el('div', { class: 'threat__body' });
      var src = row.cats.map(function (c) { return c.source; }).filter(Boolean);
      if (src.length) {
        body.appendChild(el('p', { class: 'threat__src', text: 'Джерело: ' + src.join(', ') }));
      }
      body.appendChild(el('div', { class: 'threat__msg' }, [
        el('span', { class: 'threat__msg-label', text: 'Текст повідомлення' }),
        el('span', { text: say() })
      ]));
      var cp = el('button', { class: 'btn btn--primary', type: 'button', 'data-key': 'copy2:' + key }, [
        el('span', { html: ui.icon('copy') }), el('span', { text: ' Скопіювати повідомлення' })
      ]);
      cp.addEventListener('click', doCopy);
      body.appendChild(cp);
      /* Лінію правлять у «Маршрутах»: рядок загрози - місце, де про неї
         дізнаються. */
      var ours = ((S.matchResult || {}).byPoi || []).map(function (b) { return b.poi; })
        .filter(function (p) { return p.name === row.name && p.lat === row.lat && p.lon === row.lon; })[0];
      if (ours && (ours.__route || EA.routes.isLine(ours))) {
        var toRoutes = el('button', { class: 'btn', type: 'button', 'data-key': 'route:' + key,
                                      text: 'Відкрити в маршрутах' });
        toRoutes.addEventListener('click', function () { openInRoutes(ours); });
        body.appendChild(toRoutes);
      }
      li.appendChild(body);
    }
    return li;
  }

  /** Скопіювати й сказати, чи вийшло. Повертає обіцянку з true або false. */
  function copyMessage(text, done) {
    return ui.copyText(text).then(function (ok) {
      if (ok) ui.toast.simple('ok', done || 'Повідомлення скопійовано', done ? '' : text, { timeout: 5000 });
      else ui.toast.simple('warn', 'Не скопійовано', ui.copyRefused);
      return ok;
    });
  }

  /** Повідомлення про один наш обʼєкт і одну категорію. */
  function messageFor(poi, type) {
    var row = EA.report.threatRows(S.matchResult, { type: type, sources: sourceInfo() })
      .filter(function (x) { return x.name === poi.name && x.lat === poi.lat && x.lon === poi.lon; })[0];
    return row ? row.message : function () { return ''; };
  }

  /* Згорнуті групи - погляд, а не налаштування: між сеансами не живуть. */
  var closedGroups = Object.create(null);

  function threatGroupHead(g) {
    var open = !closedGroups[g.type];
    var b = el('button', { class: 'threat-group__head', type: 'button',
                           'data-key': 'group:' + g.type, 'aria-expanded': String(open) }, [
      el('span', { class: 'threat-group__chev', html: ui.icon('chevron', 14) }),
      catGlyph(g.type),
      el('span', { class: 'threat-group__name', text: g.label + ': ' + g.count }),
      el('span', { class: 'threat-group__note', text: open || anonOn()
        ? g.dataAt : 'найближчий ' + distWords(g.nearest) })
    ]);
    b.addEventListener('click', function () {
      if (open) closedGroups[g.type] = true; else delete closedGroups[g.type];
      renderThreats();
    });
    return el('li', { class: 'threat-group' }, [b]);
  }

  function setFilter(type) {
    threatFilter = type;
    openRow = null;
    renderThreats();
  }

  /** Скільки полігонів у джерелах ворога - для рядка під переліком. */
  function enemyAreas() {
    var n = 0;
    loadedCats().forEach(function (cat) {
      pointsFor(cat).forEach(function (pt) {
        if (pt.geom && pt.geom.kind === 'area') n++;
      });
    });
    return n;
  }

  function renderFilter() {
    var box = $('#threatFilter');
    var loaded = S.diffResult || whyNotJudged() ? [] : loadedCats();
    /* Категорію, що зникла з-під вибору, вибраною лишати не можна: список
       стояв би порожнім без видимої причини. */
    if (threatFilter && loaded.indexOf(threatFilter) < 0 && !S.diffResult) threatFilter = null;
    drawFilter(box, loaded);
  }

  /** Той самий фільтр стоїть і над списком, і над таблицею. */
  function drawFilter(box, loaded) {
    box.hidden = loaded.length < 2;
    keepFocus(box, function () {
      ui.clear(box);
      if (loaded.length < 2) return;
      [null].concat(loaded).forEach(function (t) {
        var b = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(threatFilter === t) });
        if (t) b.appendChild(catGlyph(t));
        b.appendChild(el('span', { text: t ? C.CATEGORIES[t].short : 'Усі' }));
        b.addEventListener('click', function () { setFilter(t); });
        box.appendChild(b);
      });
    });
  }

  /* Понад двісті рядків малюються частинами: перелік на кілька тисяч
     рядків перебудовувався б на кожен рух повзунка. */
  var ROWS_STEP = 200;
  var rowsShown = ROWS_STEP;

  function renderThreats() {
    if (!$('#threatList')) return;
    drawThreatPanel();
    refreshTable();
  }

  function drawThreatPanel() {
    var host = $('#threatList');
    renderFilter();
    $('#threatOnly').textContent = '';
    $('#btnReport').classList.toggle('btn--primary', !openRow && !liveProbe);
    /* Порівняння заступає список загроз, а не стає поруч із ним: це дві
       відповіді на різні питання («що зараз поруч» і «що змінилося відтоді»),
       і два списки в одній колонці читалися б як один. */
    if (S.diffResult) {
      $('#threatGroupBy').hidden = true;
      keepFocus(host, function () { renderCompare(host); });
      return;
    }
    setThreatsHead(null);
    var r = S.matchResult;
    if (!r || whyNotJudged()) {
      $('#threatGroupBy').hidden = true;
      $('#threatNote').textContent = '';
      refreshState();
      return;
    }
    keepFocus(host, function () { drawThreats(host, r); });

    /* Полігони типово не входять у збіги, але на мапі вони є, і
       промовчати про це не можна: оператор бачить фігуру й не знаходить її
       в списку. */
    $('#threatNote').textContent = !enemyAreas() ? ''
      : S.settings.matchAreas
        ? 'Полігони теж перевіряються.'
        : 'Полігони видно на мапі, але їх не перевіряють.';
    if (unfitCount()) {
      $('#threatNote').textContent += ($('#threatNote').textContent ? ' ' : '') +
        'Не боєздатних точок: ' + unfitCount() + ', їх не перевіряють.';
    }
    if (threatFilter) {
      $('#threatOnly').textContent = 'У доповідь увійде лише ' +
        C.CATEGORIES[threatFilter].label.toLowerCase() + '.';
    }
  }

  function drawThreats(host, r) {
    var opts = { sources: sourceInfo(), type: threatFilter, anon: anonOn() };
    var byType = S.settings.threatGroup !== 'own';
    $$('#threatGroupBy button').forEach(function (b) {
      b.setAttribute('aria-pressed', String((b.dataset.group === 'type') === byType));
    });
    ui.clear(host);

    var left = rowsShown, below = 0;
    function put(rows, group) {
      rows.slice(0, Math.max(0, left)).forEach(function (row) { host.appendChild(threatRow(row, group)); });
      below += Math.max(0, rows.length - Math.max(0, left));
      left -= rows.length;
    }
    var any;
    if (byType) {
      var groups = EA.report.threatGroups(r, opts);
      any = groups.length;
      groups.forEach(function (g) {
        host.appendChild(threatGroupHead(g));
        if (!closedGroups[g.type]) put(g.rows, g.type);
      });
    } else {
      var rows = EA.report.threatRows(r, opts);
      any = rows.length;
      put(rows, null);
    }
    $('#threatGroupBy').hidden = !any;
    if (!any) { host.appendChild(noThreats(r)); return; }
    if (below) {
      var more = el('button', { class: 'link-btn threats__more', type: 'button', text: 'Нижче ще ' + below });
      more.addEventListener('click', function () { rowsShown += ROWS_STEP; renderThreats(); });
      host.appendChild(el('li', {}, [more]));
    }
  }

  /** «Збігів немає» - і рівно в яких межах це перевірено. */
  function noThreats(r) {
    if (threatFilter) {
      return el('li', { class: 'threats__empty' }, [
        el('p', { class: 'threats__empty-lead',
          text: 'У категорії «' + C.CATEGORIES[threatFilter].label + '» маркерів поруч немає.' })
      ]);
    }
    var li = el('li', { class: 'threats__empty' }, [
      el('h3', { class: 'threats__empty-title threats__empty-title--ok' }, [
        el('span', { class: 'threats__ok', html: ui.icon('check', 24) }),
        el('span', { text: anythingSkipped() ? 'Маркерів поруч немає серед даних, які перевіряються' : 'Маркерів поруч немає' })
      ]),
      el('p', { class: 'threats__empty-lead',
        text: 'У радіусі ' + r.radius + ' м від ваших ' + r.poiCount + ' ' +
              EA.report.plural(r.poiCount, 'обʼєкта', 'обʼєктів', 'обʼєктів') +
              ' немає жодного ворожого маркера чи лінії.' }),
      /* «Перевірено все, що надано» - це межа відповіді, а не ввічливість:
         застосунок не знає, чого йому не дали. */
      el('p', { class: 'threats__empty-lead',
        text: 'Перевірено все, що надано, о ' + ui.fmtClock(Date.now()) + '.' })
    ]);
    var areas = S.settings.matchAreas ? 0 : enemyAreas();
    if (areas) {
      li.appendChild(el('p', { class: 'threats__empty-lead',
        text: 'У джерелах є ' + areas + ' ' + EA.report.plural(areas, 'полігон', 'полігони', 'полігонів') +
              '. Вони видні на мапі, але їх не перевіряють.' }));
    }
    var info = sourceInfo();
    li.appendChild(el('h4', { class: 'threats__seen-title', text: 'Перевірено' }));
    li.appendChild(el('ul', { class: 'threats__seen' }, loadedCats().map(function (cat) {
      var glyph = el('span', { class: 'data-row__glyph', 'aria-hidden': 'true' });
      glyph.innerHTML = ui.map.glyphFor(cat);
      return el('li', {}, [glyph, el('span', {}, [
        el('strong', { text: C.CATEGORIES[cat].label }),
        el('span', { class: 'threats__seen-sub', text:
          [EA.report.nObjects((info[cat] || {}).count || 0),
           EA.report.dataAt((info[cat] || {}).time)].filter(Boolean).join(', ') })
      ])]);
    })));
    return li;
  }

  /** Шапка правої колонки: загрози або порівняння. */
  function setThreatsHead(mode) {
    var t = $('#threatsTitle'), tbl = $('#btnTable'), end = $('#btnEndDiff');
    if (!t || !tbl) return;
    var diff = mode === 'diff';
    t.textContent = diff ? 'Порівняння' : 'Загрози';
    tbl.dataset.mode = diff ? 'diff' : '';
    /* «Уся таблиця» веде до того ж, що й панель, тільки повніше, - і під
       час порівняння теж. Вихід - окрема кнопка: кнопка, яка то відкриває,
       то закриває, помиляється рівно тоді, коли спішать. */
    if (end) end.hidden = !diff;
  }

  var DIFF_GROUPS = [
    { key: 'removed', label: 'Зникло' },
    { key: 'added', label: 'Додано' },
    { key: 'changed', label: 'Змінено' }
  ];

  /**
   * Порівняння двох наборів у правій колонці.
   *
   * Кожен рядок каже не саме «додано», а що це означає для нас:
   * поруч із якою нашою точкою й за скільки метрів. Перелік самих лише
   * змін – це відповідь про чужий файл, а питали про своїх людей.
   */
  var diffOpen = Object.create(null);

  /** Набір називається часом своїх даних, а без часу - назвою файла. */
  function setWhen(name) {
    var t = name && parsers.timeFromName(name);
    return t ? EA.report.dataAt(t).replace(/^дані на /, '') : EA.report.quoted(name || 'не вказано');
  }

  function renderCompare(host) {
    setThreatsHead('diff');
    ui.clear(host);
    var d = S.diffResult, meta = S.diffMeta || {};
    var cat = S.diffCat;

    var lead = el('li', { class: 'threats__lead' }, [
      el('p', { class: 'threats__lead-line' }, [
        cat ? catGlyph(cat) : null,
        el('span', { text: (cat ? C.CATEGORIES[cat].label + ': ' : '') +
          'від ' + setWhen(meta.fileA) + ' до ' + setWhen(meta.fileB) })
      ]),
      el('p', { class: 'threats__lead-note', text:
        'Без змін ' + d.counts.unchanged + '. Зсувом вважається понад ' +
        S.settings.diffTolerance + ' м.' })
    ]);
    host.appendChild(lead);

    DIFF_GROUPS.forEach(function (g) {
      var items = d[g.key] || [];
      if (!items.length) return;
      host.appendChild(el('li', { class: 'threats__group' }, [
        el('span', { text: g.label }), el('span', { text: String(items.length) })
      ]));
      /* Угорі - те, що змінилося для нас; решта за посиланням. Перелік самих
         лише змін - це відповідь про чужий файл, а питали про своїх людей. */
      var rows = items.map(function (it) { return diffFact(g.key, it); });
      var main = rows.filter(function (r) { return r.main; });
      if (!main.length) main = rows.slice(0, 1);
      var rest = rows.filter(function (r) { return main.indexOf(r) < 0; });
      if (diffOpen[g.key]) { main = main.concat(rest); rest = []; }
      main.slice(0, ROWS_STEP).forEach(function (r) { host.appendChild(diffRow(g.key, r)); });
      if (!rest.length) return;
      var more = el('button', { class: 'link-btn threats__more', type: 'button',
        text: 'Ще ' + rest.length + (g.key === 'changed'
          ? (rest.every(function (r) { return r.timeOnly; }) ? ', змінився лише час' : '')
          : ', поруч із вашими точками немає') });
      more.addEventListener('click', function () { diffOpen[g.key] = true; renderThreats(); });
      host.appendChild(el('li', {}, [more]));
    });

    $('#threatNote').textContent =
      'Порівнюються два набори однієї категорії. Загрози повернуться, ' +
      'щойно порівняння завершити.';
  }

  /** Найближча наша точка до точки з порівняння. */
  function nearestOurs(pt) {
    if (!geo.isValidLatLon(pt.lat, pt.lon)) return null;
    var best = null;
    ourPoints().forEach(function (our) {
      /* Наша точка буває й лінією: до маршруту міряємо до найближчого
         його метра, а не до позначки посеред нього. */
      var d = our.geom ? geo.nearestOnGeom(pt.lat, pt.lon, our.geom) : null;
      var dist = d ? d.dist : geo.haversine(pt.lat, pt.lon, our.lat, our.lon);
      if (dist == null || isNaN(dist)) return;
      if (!best || dist < best.dist) best = { dist: dist, poi: our };
    });
    return best;
  }

  /** Що означає одна зміна для нас: `main` - стоїть у списку одразу. */
  function diffFact(kind, it) {
    var pt = kind === 'changed' ? it.to : it;
    var near = nearestOurs(pt);
    var within = !!near && near.dist <= S.settings.radius;
    var out = { pt: pt, near: near, name: pt.name || parsers.autoName(pt, 0) || 'без назви' };
    if (kind === 'changed') {
      out.what = changeWords(it, near, within);
      out.timeOnly = !it.moved && !it.renamed && !realAttrs(it).length;
      out.main = !out.timeOnly;
    } else {
      /* Анонімна форма не каже, що поруч: відстань до названого маркера
         ставить нашу точку на мапу. */
      out.what = anonOn() ? ''
        : within ? relWords(near, kind === 'removed')
        : 'У радіусі ' + S.settings.radius + ' м ваших точок немає';
      out.main = within && !anonOn();
    }
    return out;
  }

  function diffRow(kind, f) {
    var li = el('li', { class: 'threat threat--diff' });
    var btn = el('button', { class: 'threat__head', type: 'button' }, [
      el('span', { class: 'threat__glyph', 'aria-hidden': 'true', html: ui.map.diffGlyph(kind) }),
      el('span', {}, [
        el('span', { class: 'threat__name', text: f.name }),
        f.what ? el('span', { class: 'threat__sub', text: f.what }) : null
      ])
    ]);
    btn.addEventListener('click', function () {
      if (innerWidth <= 860) showPane('map');
      ui.map.focusMatch(f.pt.lat, f.pt.lon, f.near ? f.near.dist : 100);
    });
    li.appendChild(btn);
    return li;
  }

  /* Нуль метрів називається словом: «за 0 м» читається як похибка
     округлення, а це не похибка. */
  function relWords(near, past) {
    var name = EA.report.quoted(near.poi.name);
    if (near.dist < 1) {
      return (past ? 'Перетинала ' : 'Перетинає ') + name + whereOf(near.poi);
    }
    return (past ? 'Була за ' : 'За ') + Math.round(near.dist) + ' м від ' +
           name + whereOf(near.poi);
  }

  /** Населений пункт нашої точки, якщо він відомий. */
  function whereOf(poi) {
    return poi.settlement ? ', ' + EA.gazetteer.labelOf(poi.settlement) : '';
  }

  /** Що саме змінилося в обʼєкті. */
  /**
   * Поля, які справді змінилися. Колонка, якої в одному з файлів немає
   * зовсім, - це інша форма вивантаження, а не зміна обʼєкта: «був 2, став не
   * вказано» на кожному рядку ховає ті зміни, заради яких порівнюють.
   */
  function realAttrs(it) {
    return (it.attrs || []).filter(function (f) {
      return [diffSlots.diffA, diffSlots.diffB].every(function (s) {
        return !s || (s.points || []).some(function (p) {
          var v = (p.extra || {})[f.key];
          if (v == null) v = p[f.key];
          return v != null && v !== '';
        });
      });
    });
  }

  function changeWords(it, near, within) {
    var bits = [];
    if (it.moved) {
      var line = 'Зсув ' + Math.round(it.dist) + ' м';
      if (within && it.from && !anonOn()) {
        var wasHit = near.poi.geom
          ? geo.nearestOnGeom(it.from.lat, it.from.lon, near.poi.geom) : null;
        var was = wasHit ? wasHit.dist
          : geo.haversine(it.from.lat, it.from.lon, near.poi.lat, near.poi.lon);
        line += '. До ' + EA.report.quoted(near.poi.name) + ' було ' +
                Math.round(was) + ' м, стало ' + Math.round(near.dist) + ' м';
      }
      bits.push(line);
    }
    if (it.renamed) {
      bits.push('Назва була ' + EA.report.quoted(it.from.name || 'не вказано') +
                ', стала ' + EA.report.quoted(it.to.name || 'не вказано'));
    }
    realAttrs(it).forEach(function (f) {
      bits.push(EA.report.quoted(f.key) + ' був ' +
                EA.report.quoted(f.from == null ? 'не вказано' : String(f.from)) +
                ', став ' +
                EA.report.quoted(f.to == null ? 'не вказано' : String(f.to)));
    });
    return bits.length ? bits.join('. ') : 'Змінився лише час';
  }

  /* ================================================================== *
   * Таблиці: «Уся таблиця»
   *
   * Нижньої шухляди більше немає. Вона лежала поверх мапи, забирала в неї
   * третину висоти назавжди й мала власну висоту, яку оператор мусив
   * налаштовувати мишкою, - орган керування заради органа керування. Те, що
   * в ній читали, читають не водночас із мапою, а замість неї: таблиця
   * збігів відкривається на місці мапи й закривається назад.
   * ================================================================== */
  var matchSort = { key: 'dist', dir: 1 };

  var tableQuery = '';

  /* Таблиця стоїть на місці мапи й загроз, а не вікном поверх них: її читають
     замість мапи, і назад веде одна кнопка. */
  var tableTab = null;

  function openTable(tab) {
    var v = $('#tableView');
    tableTab = tab === 'diff' ? 'diff' : 'matches';
    tableQuery = '';
    v.hidden = false;
    $('#workspace').dataset.table = tableTab;
    ui.clear(v);
    var back = el('button', { class: 'btn', type: 'button' }, [
      el('span', { 'data-icon': 'map' }), el('span', { text: ' Показати мапу' })
    ]);
    back.addEventListener('click', function () { closeTable(); });
    var head = el('div', { class: 'table-view__head' }, [
      el('h2', { class: 'threats__title', text: tableTab === 'diff' ? 'Порівняння' : 'Усі маркери поруч' })
    ]);
    if (tableTab === 'matches') {
      head.appendChild(el('div', { class: 'threats__filter', id: 'tableFilter', role: 'group',
                                   'aria-label': 'Фільтр за категорією' }));
      /* Поле стоїть поза таблицею: сортування й фільтр перемальовують її, і
         поле всередині губило б фокус на першій літері. */
      var find = el('input', { class: 'input', type: 'search', id: 'tableFind',
        placeholder: 'Назва або населений пункт', 'aria-label': 'Знайти в таблиці' });
      find.addEventListener('input', function () { tableQuery = find.value; refreshTable(); });
      head.appendChild(find);
    }
    head.appendChild(back);
    v.appendChild(head);
    v.appendChild(el('div', { class: 'table-view__body', id: 'tableBody', tabindex: '0' }));
    var foot = el('div', { class: 'table-view__foot' }, [
      el('p', { class: 'threats__note', id: 'tableNote' })
    ]);
    if (tableTab === 'matches') {
      var rep = el('button', { class: 'btn btn--primary', type: 'button', text: 'Скласти доповідь' });
      rep.addEventListener('click', openBriefDialog);
      foot.appendChild(rep);
    }
    v.appendChild(foot);
    ui.hydrateIcons(v);
    refreshTable();
    back.focus();
  }

  /** Час спостереження тим самим записом, що й час даних. */
  function seenAt(t) {
    if (!t) return 'не вказано';
    var w = EA.report.dataAt(t);
    return /^дані на /.test(w) ? w.replace(/^дані на /, '') : String(t);
  }

  function closeTable(quiet) {
    if (!tableTab) return false;
    tableTab = null;
    delete $('#workspace').dataset.table;
    var v = $('#tableView');
    v.hidden = true;
    ui.clear(v);
    setTimeout(ui.map.invalidate, 60);
    if (!quiet) focusOn(rightFolded() && innerWidth > 860 ? '#rightRail button' : '#btnTable');
    return true;
  }

  /** Числа в таблиці - ті самі, що й у списку, і міняються разом із ним. */
  function refreshTable() {
    if (!tableTab) return;
    if (tableTab === 'diff' && !S.diffResult) { closeTable(); return; }
    var body = $('#tableBody');
    var f = $('#tableFilter');
    if (f) drawFilter(f, whyNotJudged() ? [] : loadedCats());
    keepFocus(body, function () {
      ui.clear(body);
      if (tableTab === 'diff') renderDiffTable(body); else renderMatchTable(body);
    });
    $('#tableNote').textContent = tableTab === 'diff'
      ? 'Без змін ' + S.diffResult.counts.unchanged + '. Зсувом вважається понад ' +
        S.settings.diffTolerance + ' м.'
      : 'Один рядок – один маркер поруч із вашим обʼєктом. ' + (S.settings.matchAreas
        ? 'Полігони теж перевіряються.' : 'Полігони не перевіряються.');
  }

  function sysHeaders() {
    return EA.report.systemOrder(S.settings.primarySystem);
  }

  function renderMatchTable(host) {
    var r = S.matchResult;
    if (!r || !r.total || whyNotJudged()) {
      host.appendChild(el('div', { class: 'table-empty',
        text: whyNotJudged() || 'Маркерів поруч немає.' }));
      return;
    }
    var rows = [];
    r.byPoi.forEach(function (e) {
      e.matches.forEach(function (m) {
        if (!threatFilter || m.type === threatFilter) rows.push({ poi: e.poi, m: m });
      });
    });

    var q = tableQuery.trim().toLowerCase();
    if (q) {
      rows = rows.filter(function (row) {
        return [row.poi.name, row.poi.settlement, row.m.point.name,
                row.m.point.__sourceFile].some(function (v) {
          return v && String(v).toLowerCase().indexOf(q) >= 0;
        });
      });
      if (!rows.length) {
        var empty = el('div', { class: 'table-empty' }, [
          el('p', { text: 'За запитом «' + tableQuery + '» нічого немає.' })
        ]);
        var all2 = el('button', { class: 'btn btn--sm', type: 'button', text: 'Показати всі' });
        all2.addEventListener('click', function () {
          tableQuery = '';
          var fld = $('#tableFind');
          if (fld) fld.value = '';
          ui.clear(host);
          renderMatchTable(host);
        });
        empty.appendChild(all2);
        host.appendChild(empty);
        return;
      }
    }

    /* Column order follows how the line is read aloud: which object, how far,
       where it is, what it is, its coordinates, the azimuth, then provenance.
       Coordinates appear in the one system picked in the drawer header, not in
       all three at once. */
    var sys = S.settings.displaySystem || C.DEFAULTS.displaySystem;
    /* Анонімна форма прибирає колонку цілком, а не пише в ній рисочки:
       порожня колонка «Відстань» читається як поламка, а не як рішення. */
    var anon = anonOn();
    var cols = [
      { key: 'poi', label: 'Мій обʼєкт' },
      anon ? null : { key: 'dist', label: 'Відстань' },
      { key: 'type', label: 'Категорія' },
      { key: 'name', label: 'Що поруч' },
      { key: 'coord', label: 'Координата, ' + EA.report.SYS_LABEL[sys] },
      { key: 'settlement', label: 'Населений пункт' },
      { key: 'time', label: 'Час спостереження' },
      { key: 'act', label: 'Дії', hide: true }
    ].filter(Boolean);

    rows.sort(function (a, b) {
      /* Сортування за відстанню саме по собі казало б, що ближче, а це
         й є те, що анонімна форма ховає. */
      var k = anon && matchSort.key === 'dist' ? 'poi' : matchSort.key;
      var d = matchSort.dir;
      var va, vb;
      if (k === 'dist') { va = a.m.dist; vb = b.m.dist; }
      else if (k === 'bearing') { va = a.m.bearing; vb = b.m.bearing; }
      else if (k === 'poi') { va = a.poi.name; vb = b.poi.name; }
      else if (k === 'settlement') { va = a.poi.settlement || ''; vb = b.poi.settlement || ''; }
      else if (k === 'type') { va = a.m.type; vb = b.m.type; }
      else if (k === 'name') { va = a.m.point.name || ''; vb = b.m.point.name || ''; }
      else if (k === 'time') { va = a.m.point.time || ''; vb = b.m.point.time || ''; }
      else { va = a.m.point.__sourceFile || ''; vb = b.m.point.__sourceFile || ''; }
      if (va < vb) return -d;
      if (va > vb) return d;
      return 0;
    });

    var table = el('table', { class: 'table' });
    var tr = el('tr');
    cols.forEach(function (c2) {
      var th = el('th', { scope: 'col' });
      if (c2.key === 'coord' || c2.key === 'act') {
        th.appendChild(el('span', { class: c2.hide ? 'sr-only' : null, text: c2.label }));
      } else {
        /* Сортує кнопка, а не сам заголовок: до комірки з клавіатури не
           дійти. */
        var on = matchSort.key === c2.key;
        th.setAttribute('aria-sort', on ? (matchSort.dir > 0 ? 'ascending' : 'descending') : 'none');
        var sb = el('button', { class: 'table__sort', type: 'button', 'data-key': 'sort:' + c2.key }, [
          el('span', { text: c2.label }),
          on ? el('span', { class: 'table__dir', 'data-dir': String(matchSort.dir),
                            html: ui.icon('chevron', 12) }) : null
        ]);
        sb.addEventListener('click', function () {
          if (on) matchSort.dir = -matchSort.dir;
          else { matchSort.key = c2.key; matchSort.dir = 1; }
          refreshTable();
        });
        th.appendChild(sb);
      }
      tr.appendChild(th);
    });
    table.appendChild(el('thead', {}, [tr]));

    var tb = el('tbody');
    rows.forEach(function (row) {
      /* Для лінії чи ділянки координата збігу - найближча до точки інтересу
         точка самої геометрії, а не позначка посеред неї: саме туди міряно
         відстань, і саме її передають підрозділу. */
      var at = row.m.at || { lat: row.m.point.lat, lon: row.m.point.lon };
      var all = geo.formatAll(at.lat, at.lon, S.settings);
      var kind = EA.report.geomLabel(row.m.point);
      var near = row.m.inside || row.m.dist < 1;
      /* Рядок таблиці веде туди ж, куди й рядок списку: на мапу, до
         виміряного метра. */
      var go = function () {
        closeTable(true);
        if (innerWidth <= 860) showPane('map');
        ui.map.focusMatch(at.lat, at.lon, row.m.dist);
      };
      var nameBtn = el('button', { class: 'table__open', type: 'button', text: row.poi.name,
                                   title: 'Показати на мапі' });
      nameBtn.addEventListener('click', function (ev) { ev.stopPropagation(); go(); });
      var cp = el('button', { class: 'btn btn--icon threat__copy table__copy', type: 'button',
        title: 'Скопіювати повідомлення',
        'aria-label': 'Скопіювати повідомлення для ' + row.poi.name, html: ui.icon('copy') });
      cp.addEventListener('click', function (ev) {
        ev.stopPropagation();
        copyMessage(demoTag(messageFor(row.poi, row.m.type)({ anon: anon, radius: S.settings.radius })));
      });
      var trr = el('tr', { 'data-danger': near && !anon ? '1' : null }, [
        el('td', {}, [nameBtn]),
        anon ? null : el('td', { class: 'dist' }, near
          ? [el('span', { class: 'threat__mark threat__mark--danger' }, [
              el('span', { html: ui.icon('alert', 13) }),
              el('span', { text: row.m.inside ? 'У межах' : 'Перетин' })])]
          : [Math.round(row.m.dist) + ' м']),
        el('td', {}, [el('span', { class: 'table__cat' }, [catGlyph(row.m.type),
          el('span', { text: C.CATEGORIES[row.m.type].short })])]),
        el('td', { text: (row.m.point.name || 'без назви') + (kind ? ' (' + kind + ')' : '') }),
        el('td', { class: 'coord', text: all[sys] }),
        el('td', { text: row.poi.settlement || 'не вказано' }),
        el('td', { text: seenAt(row.m.point.time) }),
        el('td', { class: 'table__act' }, [cp])
      ]);
      trr.addEventListener('click', go);
      tb.appendChild(trr);
    });
    table.appendChild(tb);
    host.appendChild(table);
  }

  function renderDiffTable(host) {
    var d = S.diffResult;
    if (!d) {
      host.appendChild(el('div', { class: 'table-empty',
        text: 'Порівняння не виконувалось. Виберіть «Порівняти два набори» в меню категорії ' +
              'й позначте два набори.' }));
      return;
    }
    /* Перемикач стоїть над таблицею, яку він змінює. */
    var unchanged = el('input', { type: 'checkbox' });
    unchanged.checked = !!S.settings.showUnchanged;
    unchanged.addEventListener('change', function () {
      setSetting('showUnchanged', unchanged.checked).then(function () {
        if (!S.diffResult) return;
        ui.map.setDiff(S.diffResult, S.settings.showUnchanged);
        refreshTable();
      });
    });
    host.appendChild(el('div', { class: 'toolbar' }, [
      el('label', { class: 'switch-row' }, [unchanged, el('span', { text: 'Показувати «без змін»' })])
    ]));
    var order = sysHeaders();
    var table = el('table', { class: 'table' });
    table.appendChild(el('thead', {}, [el('tr', {}, [
      el('th', { scope: 'col', text: 'Стан' }),
      el('th', { scope: 'col', text: 'Назва' }),
      el('th', { scope: 'col', text: 'Що змінилось' })
    ].concat(order.map(function (k) { return el('th', { scope: 'col', text: EA.report.SYS_LABEL[k] }); })))]));

    var tb = el('tbody');
    function addRow(cls, label, point, what) {
      var all = geo.formatAll(point.lat, point.lon, S.settings);
      var trr = el('tr', { class: cls }, [
        el('td', {}, [el('span', { class: 'tag tag--' + cls.replace('row-', ''), text: label })]),
        el('td', { text: point.name || '–' }),
        el('td', { text: what || '' })
      ].concat(order.map(function (k) { return el('td', { class: 'coord', text: all[k] }); })));
      trr.addEventListener('click', function () {
        closeTable(true);
        if (innerWidth <= 860) showPane('map');
        ui.map.focus(point.lat, point.lon, 16);
      });
      tb.appendChild(trr);
    }
    d.added.forEach(function (p) { addRow('row-added', 'додано', p, ''); });
    d.removed.forEach(function (p) { addRow('row-removed', 'зникло', p, ''); });
    d.changed.forEach(function (ch) {
      var what = [];
      if (ch.moved) what.push('зсув ' + Math.round(ch.dist) + ' м');
      if (ch.renamed) what.push('назва: «' + ch.from.name + '» → «' + ch.to.name + '»');
      if (ch.timeChanged) what.push('час: ' + (ch.from.time || 'не вказано') + ' → ' + (ch.to.time || 'не вказано'));
      realAttrs(ch).forEach(function (a) {
        what.push(a.key + ': ' + (a.from == null ? 'не вказано' : a.from) +
                  ' → ' + (a.to == null ? 'не вказано' : a.to));
      });
      addRow('row-changed', 'змінено', ch.to, what.join('; '));
    });
    if (S.settings.showUnchanged) {
      d.unchanged.forEach(function (ch) { addRow('row-unchanged', 'без змін', ch.to, ''); });
    }
    table.appendChild(tb);
    host.appendChild(table);
  }

  /* ================================================================== *
   * Empty / ready state
   * ================================================================== */
  /**
   * Порожній стан живе в панелі загроз, а не накладкою над мапою.
   *
   * Картка посеред екрана накривала і мапу, і панель, і кнопку,
   * якою її мали б закрити - перший екран ставав глухим кутом. Тепер
   * це вміст правої панелі: там, де потім стоятиме відповідь, стоїть те, чого
   * для неї бракує. Мапа лишається вільною.
   */
  function refreshState() {
    var host = $('#threatList');
    if (!host) return;
    if (S.diffResult) return;
    var why = whyNotJudged();
    if (!why) return;
    ui.clear(host);
    var card = el('li', { class: 'threats__empty' });
    card.appendChild(el('h3', { class: 'threats__empty-title',
      text: 'Перевіряти ще нічого' }));
    /* Сховане й вимкнене - не те саме, що відсутнє: дані є, і список кроків
       «додайте» тут збивав би. */
    if (haveOurs() && CATS.some(function (c) { return !!store.activeRecord(c); })) {
      card.appendChild(el('p', { class: 'threats__empty-lead', text: why }));
      host.appendChild(card);
      return;
    }
    /* Порожній перелік не означає «загрози немає», і сказати це треба
       словами: тиша на екрані читається як «чисто». */
    card.appendChild(el('p', { class: 'threats__empty-lead',
      text: 'Доки даних немає, застосунок не знає, чи є загроза. ' +
            'Порожній список не означає, що її немає.' }));
    var ol = el('ol', { class: 'threats__empty-steps' });
    [['Мої точки',
      'CSV із назвами й координатами.'],
     ['Хоча б одне джерело ворога',
      'обізнаність, планові цілі або мінування: CSV, KML, KMZ чи ' +
      'посилання на карту. Обізнаність можна вставити й текстом.']
    ].forEach(function (st) {
      ol.appendChild(el('li', {}, [
        el('strong', { text: st[0] }),
        document.createTextNode(' – ' + st[1])
      ]));
    });
    card.appendChild(ol);
    if (nothingAtAll()) {
      var tryIt = el('button', { class: 'btn btn--block', type: 'button',
                                 text: 'Спробувати на прикладі' });
      tryIt.addEventListener('click', showDemo);
      card.appendChild(tryIt);
    }
    host.appendChild(card);
  }

  /* ================================================================== *
   * Вбудований приклад
   *
   * Лише в памʼяті: у базу не пишеться, у набір даних не йде. Координати
   * круглі, назви вигадані - приклад не має називати місце, де працюють.
   * ================================================================== */
  var demoOn = false;
  var DEMO_FILE = 'Приклад, не ваші дані';
  var DEMO_NOTE = 'Це приклад: усі назви й координати вигадано.';
  /* Біля двох точок є маркери ближче за типові 100 м, решта чисті: видно і
     загрозу, і її відсутність. */
  var DEMO = {
    poi: [['Клен-1', 49.50, 36.50, 'Вербове'], ['Липа-2', 49.51, 36.52, 'Вербове'],
          ['Явір-3', 49.49, 36.48, 'Соснове'], ['Верба-4', 49.50, 36.54, 'Соснове'],
          ['Дуб-5', 49.48, 36.51, 'Кленове']],
    awareness: [['Спостерігач', 49.5005, 36.5005], ['Ретранслятор', 49.53, 36.55]],
    planned: [['Планова ціль 1', 49.47, 36.47], ['Планова ціль 2', 49.52, 36.46]],
    mining: [['Мінний рубіж', 49.5103, 36.5202]]
  };

  function nothingAtAll() {
    return !demoOn && !haveOurs() &&
      ['poi'].concat(CATS).every(function (cat) { return !store.sets(cat).length; });
  }

  function showDemo() {
    if (!nothingAtAll()) return;
    demoOn = true;
    Object.keys(DEMO).forEach(function (cat) {
      var id = 'demo-' + cat;
      S.files[cat] = [{
        id: id, category: cat, __demo: true, fileName: DEMO_FILE,
        importedAt: Date.now(), sourceTime: null, pointCount: DEMO[cat].length, meta: {},
        points: DEMO[cat].map(function (d, i) {
          return { id: id + '-' + (i + 1), name: d[0], lat: d[1], lon: d[2],
                   settlement: d[3] || null, desc: '', extra: {},
                   __sourceFile: DEMO_FILE, __setId: id, __setNo: null };
        })
      }];
    });
    S.poi = store.poiView(liveSets('poi'));
    runMatching(false);
    renderAll();
    paintDemoNote();
    ui.map.fitAll();
    focusOn('#btnEndDemo');
  }

  /** Приклад бази не чіпав, тож прибрати його - це перечитати базу. */
  function hideDemo() {
    return reloadAll().then(function () {
      runMatching(false);
      refreshState();
      focusOn('#threatList button');
    }).catch(function (err) { fail('Приклад не прибрано', err); });
  }

  /** Смуга над списком: без неї вигадані числа читаються як справжні. */
  function paintDemoNote() {
    $('#demoBar').hidden = !demoOn;
  }

  /** Текст, що піде з екрана, несе попередження сам. */
  function demoTag(text) { return demoOn ? DEMO_NOTE + '\n\n' + text : text; }

  /* ================================================================== *
   * Report
   * ================================================================== */
  /* ================================================================== *
   * Вікно доповіді
   *
   * Доповідь - це те, що пішле нагору або в сусідній підрозділ,
   * і вона одна на всі джерела. Доти кожна категорія говорила своє
   * окремим повідомленням, і віддати можна було лише одне з них.
   *
   * Перегляд і буфер - це той самий рядок: вікно, яке показує одне,
   * а копіює інше, гірше за вікно без перегляду.
   * ================================================================== */

  function openBriefDialog() {
    var loaded = loadedCats();
    var why = whyNotJudged();
    if (!S.matchResult || why) {
      ui.toast.simple('warn', 'Доповідати ще нічого', why || '', { log: false });
      return null;
    }
    var chosen = {};
    /* Вибрана в панелі категорія і є складом доповіді; решту додають
       прапорцями. */
    loaded.forEach(function (c) { chosen[c] = !threatFilter || threatFilter === c; });
    var form = anonForm ? 'anon' : 'short';
    var scope = 'matches', fmt = 'md';

    var FORMS = [
      { key: 'short', label: 'Коротка', why: 'З відстанями, для свого підрозділу' },
      { key: 'anon', label: 'Анонімна', why: 'Без відстаней: у тексті, списку, шапці й на мапі' },
      { key: 'full', label: 'Повна', why: 'Файл із джерелами й усіма маркерами поруч' }
    ];
    var side = el('div', { class: 'brief-dlg__side' });
    var forms = el('fieldset', { class: 'brief-dlg__set' }, [el('legend', { text: 'Форма' })]);
    var firstForm = null;
    FORMS.forEach(function (f) {
      var r = el('input', { type: 'radio', name: 'briefForm', value: f.key });
      r.checked = form === f.key;
      if (r.checked) firstForm = r;
      r.addEventListener('change', function () {
        if (!r.checked) return;
        form = f.key;
        /* Анонімна форма гасить і картинку: текст, що мовчить про
           відстані, поруч із екраном, де вони намальовані лінійкою,
           нічого не приховує. */
        if (form !== 'full') setAnonForm(form === 'anon');
        paint();
      });
      forms.appendChild(el('label', { class: 'pick-card' }, [r, el('span', {}, [
        el('strong', { text: f.label }), el('span', { class: 'pick-card__why', text: f.why })
      ])]));
    });
    side.appendChild(forms);

    /* Джерела вибирають деревом: категорія, а в ній - обʼєкти зі збігами.
       Вимкнений обʼєкт випадає з тексту, а скільки їх вимкнено, каже рядок
       під деревом: у самому тексті цього вже не видно. */
    var skip = Object.create(null), opened = Object.create(null);
    var tree = el('div', { class: 'brief-tree' });
    var cut = el('p', { class: 'notice notice--warn', role: 'status' });
    side.appendChild(el('fieldset', { class: 'brief-dlg__set' },
      [el('legend', { text: 'Джерела' }), tree, cut]));

    function catRows(c) {
      return EA.report.threatRows(S.matchResult, { type: c, anon: form === 'anon' });
    }
    function skipped(c, rows) {
      return rows.filter(function (r) { return skip[c] && skip[c][r.key]; }).length;
    }
    function pickObject(c, rows, key, on) {
      if (!chosen[c]) {
        /* Галузь була вимкнена: увімкнути один обʼєкт - значить лише його. */
        skip[c] = Object.create(null);
        rows.forEach(function (r) { skip[c][r.key] = true; });
        chosen[c] = true;
      }
      if (!skip[c]) skip[c] = Object.create(null);
      if (on) delete skip[c][key]; else skip[c][key] = true;
      /* Без жодного обʼєкта категорія не «чиста», а невибрана. */
      if (skipped(c, rows) === rows.length) { chosen[c] = false; delete skip[c]; }
      paint();
    }

    function drawTree() {
      var info = sourceInfo(), off = 0;
      ui.clear(tree);
      loaded.forEach(function (c) {
        var rows = catRows(c), n = chosen[c] ? skipped(c, rows) : 0;
        off += n;
        var k = el('input', { type: 'checkbox', 'data-key': 'cat:' + c });
        k.checked = chosen[c];
        k.indeterminate = n > 0;
        k.addEventListener('change', function () {
          chosen[c] = n > 0 || k.checked;
          delete skip[c];
          paint();
        });
        var open = !!opened[c] && rows.length > 0, id = 'briefTree-' + c;
        var more = el('button', { class: 'btn btn--icon btn--bare brief-tree__more', type: 'button',
          'data-key': 'open:' + c, 'aria-expanded': String(open), 'aria-controls': id,
          'aria-label': 'Обʼєкти: ' + C.CATEGORIES[c].label, html: ui.icon('chevron', 14) });
        more.disabled = !rows.length;
        more.addEventListener('click', function () { opened[c] = !open; paint(); });
        tree.appendChild(el('div', { class: 'brief-tree__cat' }, [more,
          el('label', { class: 'brief-dlg__src' }, [
            k, catGlyph(c), el('span', { text: C.CATEGORIES[c].short + ': ' +
              (n ? (rows.length - n) + ' із ' + rows.length : rows.length) }),
            el('span', { class: 'brief-dlg__age', text: EA.report.ageWords((info[c] || {}).time) })
          ])]));
        var ul = el('ul', { class: 'brief-tree__list', id: id });
        ul.hidden = !open;
        if (open) {
          rows.forEach(function (r) {
            var b = el('input', { type: 'checkbox', 'data-key': 'obj:' + c + ':' + r.key });
            b.checked = chosen[c] && !(skip[c] && skip[c][r.key]);
            b.addEventListener('change', function () { pickObject(c, rows, r.key, b.checked); });
            ul.appendChild(el('li', {}, [el('label', { class: 'brief-dlg__src' }, [
              b, el('span', { class: 'brief-tree__name', text: r.name }),
              el('span', { class: 'brief-dlg__age', text: form === 'anon' ? '' : distWords(r) })
            ])]));
          });
        }
        tree.appendChild(ul);
      });
      cut.hidden = !off;
      cut.textContent = 'Вимкнено рядків: ' + off + '. У доповіді їх не буде, хоча загроза є.';
    }

    /* Текст прокручується, тож мусить бути в порядку фокуса: інакше його
       не прогорнути з клавіатури. */
    var pre = el('div', { class: 'brief-dlg__text', tabindex: '0', role: 'region',
                          'aria-label': 'Перегляд: саме це буде скопійовано' });
    var view = el('div', { class: 'brief-dlg__main' }, [
      el('p', { class: 'field__label', text: 'Перегляд: саме це буде скопійовано' }), pre
    ]);

    var fmtSel = el('select', { class: 'select' }, [
      ['md', 'Markdown (.md)'], ['html', 'HTML для друку (.html)'], ['csv', 'CSV'],
      ['json', 'JSON'], ['kml', 'KML для мапи']
    ].map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    fmtSel.addEventListener('change', function () { fmt = fmtSel.value; });
    var scopeRow = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Що включити' });
    [['matches', 'Лише під загрозою'], ['full', 'Усі мої точки']].forEach(function (o) {
      var b = el('button', { type: 'button', text: o[1], 'aria-pressed': String(scope === o[0]) });
      b.addEventListener('click', function () {
        scope = o[0];
        Array.prototype.forEach.call(scopeRow.children, function (n) {
          n.setAttribute('aria-pressed', String(n === b));
        });
      });
      scopeRow.appendChild(b);
    });
    var full = el('div', { class: 'brief-dlg__main' }, [
      el('p', { class: 'field__label', text: 'Що включити' }), scopeRow,
      ui.field('Формат', fmtSel),
      el('p', { class: 'notice notice--warn',
        text: 'Повна доповідь містить відстані й координати ваших точок.' })
    ]);

    function types() { return loaded.filter(function (c) { return chosen[c]; }); }

    function picked() { return EA.report.withoutObjects(S.matchResult, skip); }

    /* Читаємо поточний результат, а не знімок на момент відкриття:
       радіус міняють, дивлячись на цей текст. */
    function currentText() {
      return demoTag(EA.report.brief(picked(),
        { types: types(), sources: sourceInfo(), anon: form === 'anon' }));
    }

    function paint() {
      keepFocus(tree, drawTree);
      var none = !types().length, isFull = form === 'full';
      view.hidden = isFull;
      full.hidden = !isFull;
      pre.textContent = none ? 'Виберіть хоча б одне джерело.' : currentText();
      copy.hidden = isFull;
      copy.disabled = none;
      dl.disabled = none;
      dl.lastChild.textContent = isFull ? ' Завантажити файл' : ' Завантажити';
      dl.classList.toggle('btn--primary', isFull);
    }

    var dl = el('button', { class: 'btn', type: 'button' }, [
      el('span', { html: ui.icon('download') }), el('span')
    ]);
    var copy = el('button', { class: 'btn btn--primary', type: 'button' }, [
      el('span', { html: ui.icon('copy') }), el('span', { text: ' Скопіювати доповідь' })
    ]);
    copy.addEventListener('click', function () { copyMessage(currentText(), 'Доповідь скопійовано'); });
    dl.addEventListener('click', function () {
      if (form === 'full') { saveFullReport(types(), scope, fmt, picked()); return; }
      var name = 'enemy-awareness-' + fileStamp() + '.txt';
      ui.download(name, currentText(), 'text/plain;charset=utf-8');
      ui.toast.simple('ok', 'Файл збережено', 'Файл ' + name + ' збережено.');
    });

    var body = el('div', { class: 'brief-dlg' }, [side, view, full]);
    paint();
    /* Доки вікно відкрите, `runMatching` переписує його текст на місці. */
    briefRefresh = paint;
    return ui.modal({
      title: 'Доповідь', wide: true, body: body, footer: [dl, copy], focus: firstForm,
      onClose: function () { if (briefRefresh === paint) briefRefresh = null; }
    });
  }

  function fileStamp() { return new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16); }

  /** Повна доповідь - файл із джерелами й усіма збігами вибраних категорій. */
  function saveFullReport(types, scope, fmt, result) {
    try {
      var active = {};
      types.forEach(function (c) { active[c] = store.activeRecord(c); });
      var model = EA.report.build({
        scope: scope,
        settings: S.settings,
        matchResult: EA.report.onlyTypes(result, types),
        activeRecords: active,
        poiMeta: S.poi,
        diff: S.diffResult ? { result: S.diffResult, meta: S.diffMeta } : null
      });
      var out = fmt === 'kml'
        ? { text: EA.report.toKML(model), mime: 'application/vnd.google-earth.kml+xml', ext: 'kml' }
        : EA.report.serialise(model, fmt);
      var name = 'enemy-awareness-' + fileStamp() + '.' + out.ext;
      ui.download(name, out.text, out.mime);
      ui.toast.simple('ok', 'Файл збережено', 'Файл ' + name + ' збережено.');
    } catch (err) {
      fail('Формування доповіді не вдалося', err);
    }
  }

  /* ================================================================== *
   * Картка маркера
   *
   * Клік по маркеру показує те, що про цю позначку відомо: для обʼєкта Дельти
   * - його поля й посилання назад у монітор, для будь-якої іншої точки -
   * координату, час і джерело, з якого вона потрапила в застосунок. Нічого не
   * вигадується: поля, якого немає у файлі, у картці немає теж.
   * ================================================================== */

  /** Overlay directory: { нормалізована назва: { name, id } }. */
  function deltaDir() {
    var d = S.settings.deltaLayers;
    return d && typeof d === 'object' ? d : {};
  }

  function deltaLink(meta) {
    if (!meta || !meta.layer) return null;
    var rec = deltaDir()[EA.delta.layerKey(meta.layer)];
    return rec && rec.id ? EA.delta.url(rec.id, meta.objectId) : null;
  }

  function rememberDeltaLayer(name, id) {
    var cur = deltaDir(), dir = {};
    Object.keys(cur).forEach(function (k) { dir[k] = cur[k]; });
    dir[EA.delta.layerKey(name)] = { name: String(name), id: id };
    return setSetting('deltaLayers', dir);
  }

  /** Звідки ця точка взялася: імʼя файла або посилання, за яким його прочитано. */
  function sourceOf(layerKey, point) {
    if (layerKey === 'poi') {
      return point.__sourceFile ? { fileName: point.__sourceFile } : null;
    }
    /* The marker belongs to the set it was imported with, not to whatever is
       freshest now: a card that names the newest file over a marker from the
       set behind it answers the wrong question. */
    var list = store.sets(layerKey);
    var rec = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === point.__setId) { rec = list[i]; break; }
    }
    if (!rec) rec = list[0];
    if (!rec) return null;
    return { fileName: rec.fileName, sourceUrl: rec.sourceUrl || null,
             setNo: point.__setNo || null };
  }

  function popupRow(label, value) {
    if (value == null || String(value).trim() === '') return null;
    return el('div', { class: 'popup__row' }, [
      el('dt', { text: label }),
      el('dd', { text: String(value) })
    ]);
  }

  /**
   * Поля обʼєкта Дельти в порядку, у якому їх читають: що це, звідки відомо,
   * коли побачили й коли правили, на якому шарі лежить.
   */
  function deltaRows(meta) {
    var rows = [];
    var add = function (label, value) {
      var r = popupRow(label, value);
      if (r) rows.push(r);
    };
    add('Тип обʼєкта', meta.type);
    add('Категорія', meta.category);
    add('Стан', meta.status);
    add('Ідентифікація', meta.identification);
    add('Тип джерела', meta.source);
    add('Достовірність', meta.reliability);
    add('Час виявлення', meta.observed);
    add('Час редагування', meta.updated);
    add('Шар', meta.layer);
    add('Населений пункт', meta.settlement);
    add('Коментар', meta.comment);
    add('Зауваження штабу', meta.note);
    add('Додаткова інформація', meta.info);
    (meta.rest || []).forEach(function (r) { add(r.label, r.value); });
    return rows;
  }

  /**
   * Поле для ідентифікатора шару.
   *
   * Його немає у вивантаженні: Дельта називає обʼєкт і шар, але не дає шарові
   * номера, а без нього адреса монітора неповна. Тому його питають один раз -
   * тут, біля першого обʼєкта незнайомого шару, - і далі беруть із довідника.
   * Приймається і сам номер, і адреса, скопійована з монітора цілком.
   */
  function layerIdField(meta, redraw) {
    var inp = el('input', { class: 'input input--sm', type: 'text',
      placeholder: 'ID шару або адреса з монітора' });
    var save = el('button', { class: 'btn btn--sm btn--primary', text: 'Зберегти' });
    var hint = el('div', { class: 'popup__hint', text:
      'Шар «' + meta.layer + '» ще не знайомий. Відкрийте його в моніторі й ' +
      'вставте сюди адресу: застосунок візьме з неї номер шару й запамʼятає ' +
      'його для всіх обʼєктів цього шару.' });
    var box = ui.clearable(inp, {
      validate: function (v) {
        if (!v.trim()) return '';
        return EA.delta.layerIdFrom(v) ? 'ok' : 'partial';
      }
    });
    var doSave = function () {
      var id = EA.delta.layerIdFrom(inp.value);
      if (!id) {
        hint.textContent = 'Тут має бути номер шару або адреса монітора, яка його містить.';
        return;
      }
      rememberDeltaLayer(meta.layer, id).then(function () {
        ui.toast.simple('ok', 'Шар запамʼятано',
          'Обʼєкти шару «' + meta.layer + '» тепер відкриваються в Дельті одним кліком. ' +
          'Довідник шарів – у налаштуваннях, розділ «Дані й про застосунок».');
        redraw();
      }).catch(function (err) { fail('Шар не збережено', err); });
    };
    save.addEventListener('click', doSave);
    inp.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); doSave(); }
    });
    return el('div', { class: 'popup__ask' }, [hint,
      el('div', { class: 'popup__ask-row' }, [box, save])]);
  }

  /** Картка однієї точки. Повертає елемент або null, якщо показувати нічого. */
  /**
   * `at` - місце кліку, коли клацнули по фігурі, а не по позначці.
   *
   * У лінії немає свого «тут»: координата її середини - число, якого в даних
   * немає й на яке не можна послатися. Клацнули в певному місці маршруту -
   * картка про це місце й каже, і саме його кладе в буфер.
   */
  /** Найближчий збіг цього обʼєкта - з того самого рахунку, що й список. */
  function nearestTo(layerKey, point) {
    var best = null;
    ((S.matchResult || {}).byPoi || []).forEach(function (e) {
      if (layerKey === 'poi' && (e.poi.lat !== point.lat || e.poi.lon !== point.lon ||
                                 e.poi.name !== point.name)) return;
      e.matches.forEach(function (m) {
        if (layerKey !== 'poi' && m.point !== point) return;
        if (best && best.m.dist <= m.dist) return;
        best = { m: m, name: layerKey === 'poi' ? (m.point.name || 'без назви') : e.poi.name };
      });
    });
    return best;
  }

  function combatField(point, redraw) {
    var now = point.combat === 'ready' || point.combat === 'unfit' ? point.combat : '';
    var box = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Боєздатність' });
    [['ready', 'Боєздатний'], ['unfit', 'Не боєздатний']].forEach(function (s) {
      var b = el('button', { type: 'button', 'data-combat': s[0], text: s[1],
                             'aria-pressed': String(now === s[0]) });
      /* Повторний натиск знімає стан: інакше помилку не прибрати. */
      b.addEventListener('click', function () {
        setCombat(point, now === s[0] ? '' : s[0]);
        redraw();
        ui.map.updateCard();
        var again = document.querySelector('.popup [data-combat="' + s[0] + '"]');
        if (again) again.focus();
      });
      box.appendChild(b);
    });
    return el('div', { class: 'popup__combat' }, [box,
      el('p', { class: 'popup__hint', role: 'status', text: now === 'unfit'
        ? 'Цю точку не перевіряють на загрози.' : now ? '' : 'Стан не вказано, точку перевіряють.' })]);
  }

  function buildPointPopup(layerKey, point, at) {
    if (layerKey === 'diff') return null;
    var wrap = el('div', { class: 'popup' });

    function draw() {
      ui.clear(wrap);
      var meta = point.delta || null;
      var title = point.name || (meta && meta.type) || 'Без назви';
      wrap.appendChild(el('div', { class: 'popup__title', text: title }));
      wrap.appendChild(el('div', { class: 'popup__sub',
        text: (layerKey === 'poi' ? 'Мої точки' : (C.CATEGORIES[layerKey] || {}).label || '') +
              (meta ? ', обʼєкт Дельти' : '') }));
      /* Найближче - перше, про що питають, клацнувши по позначці. Анонімна
         форма його не називає. */
      var near = anonOn() ? null : nearestTo(layerKey, point);
      if (near) {
        wrap.appendChild(el('div', { class: 'popup__near',
          text: 'Найближче: ' + near.name + ', ' + distWords(near.m) }));
      }
      if (meta && meta.name && meta.name !== title) {
        wrap.appendChild(el('div', { class: 'popup__sub', text: meta.name }));
      }

      var list = el('dl', { class: 'popup__list' });
      if (meta) {
        deltaRows(meta).forEach(function (r) { list.appendChild(r); });
      } else {
        /* Звичайна точка: усе, що про неї є у файлі. Для карти з посилання це
           щонайменше назва, координата й саме джерело. */
        [popupRow('Час', point.time),
         popupRow('Опис', point.desc),
         popupRow('Населений пункт', point.settlement ? EA.gazetteer.labelOf(point.settlement) : '')]
          .forEach(function (r) { if (r) list.appendChild(r); });
        var ex = point.extra || {};
        Object.keys(ex).forEach(function (k) {
          var r = popupRow(k, ex[k]);
          if (r) list.appendChild(r);
        });
      }
      if (list.children.length) wrap.appendChild(list);

      var kind = EA.report.geomLabel(point);
      if (kind) {
        var path = point.geom.path;
        var len = geo.pathLength(path);
        list.appendChild(el('div', { class: 'popup__row' }, [
          el('dt', { text: kind === 'ділянка' ? 'Ділянка' : 'Лінія' }),
          el('dd', { text: path.length + ' ' +
            EA.report.plural(path.length, 'вершина', 'вершини', 'вершин') +
            (len >= 1000 ? ' · ' + (len / 1000).toFixed(1) + ' км'
                         : ' · ' + Math.round(len) + ' м') })
        ]));
        if (!wrap.contains(list) && list.children.length) wrap.appendChild(list);
      }

      /* Клацнули по фігурі - картка називає те місце, куди клацнули. Це
         єдина координата, яку тут можна чесно показати: середина лінії нічого
         не позначає, і переписана в доповідь вона вказала б не туди. */
      var spot = kind && at && geo.isValidLatLon(at.lat, at.lon) ? at : null;
      wrap.appendChild(el('div', { class: 'popup__head',
        text: spot ? 'Координати в місці кліку' : 'Координати' }));
      wrap.appendChild(ui.coordBlock(spot ? spot.lat : point.lat,
                                     spot ? spot.lon : point.lon, S.settings));

      var src = sourceOf(layerKey, point);
      if (src) {
        var srcList = el('dl', { class: 'popup__list' });
        var r1 = popupRow('Джерело', src.fileName);
        if (r1) srcList.appendChild(r1);
        var rSet = src.setNo ? popupRow('Набір', '№ ' + src.setNo +
          (src.setNo === 1 ? ' (свіжий)' : '')) : null;
        if (rSet) srcList.appendChild(rSet);
        if (src.sourceUrl) {
          srcList.appendChild(el('div', { class: 'popup__row' }, [
            el('dt', { text: 'Посилання' }),
            el('dd', {}, [el('a', { href: src.sourceUrl, target: '_blank',
              rel: 'noopener noreferrer', text: 'карта, з якої прочитано' })])
          ]));
        }
        if (srcList.children.length) wrap.appendChild(srcList);
      }

      if (layerKey === 'poi' && !kind) wrap.insertBefore(combatField(point, draw), wrap.children[2] || null);
      if (layerKey === 'poi' && EA.routes.isLine(point)) {
        var toRoutes = el('button', { class: 'btn btn--sm', type: 'button', text: 'Відкрити в маршрутах' });
        toRoutes.addEventListener('click', function () { openInRoutes(point); });
        wrap.appendChild(el('div', { class: 'popup__actions' }, [toRoutes]));
      }
      if (meta) {
        var href = deltaLink(meta);
        if (href) {
          wrap.appendChild(el('div', { class: 'popup__actions' }, [
            el('a', { class: 'btn btn--sm btn--primary', href: href,
              target: '_blank', rel: 'noopener noreferrer', text: 'Відкрити в Дельті' })
          ]));
        } else if (meta.layer) {
          wrap.appendChild(layerIdField(meta, draw));
        }
      }
    }

    draw();
    return wrap;
  }

  /* ================================================================== *
   * Налаштування
   *
   * Вікно на весь екран ПІД шапкою: тему й замок натискають, не закриваючи
   * його, а числа шапки показують, що зробила зміна. Робоче місце під ним
   * лишається в розкладці (мапа не губить розмірів), але стає `inert`.
   * ================================================================== */
  var SECTIONS = [
    ['privacy', 'Приватність і мережа'],
    ['check', 'Перевірка'],
    ['map', 'Мапа й координати'],
    ['look', 'Вигляд'],
    ['data', 'Дані й про застосунок']
  ];
  var settingsAt = null;            // відкритий розділ або null
  var lastSection = 'privacy';

  function openSettings(section) {
    lastSection = typeof section === 'string' ? section : lastSection;
    var first = !settingsAt;
    settingsAt = lastSection;
    var v = $('#settingsView');
    v.hidden = false;
    $('#workspace').inert = true;
    $('#btnSettings').setAttribute('aria-expanded', 'true');
    if (innerWidth <= 860) openSheet(null);
    ui.clear(v);

    var nav = el('nav', { class: 'settings__nav', 'aria-label': 'Розділи налаштувань' },
      SECTIONS.map(function (s) {
        var b = el('button', { type: 'button', class: 'settings__tab', 'data-key': 'tab:' + s[0], text: s[1] });
        b.addEventListener('click', function () { lastSection = settingsAt = s[0]; paintSettings(true); });
        return b;
      }));
    var foot = el('footer', { class: 'footer' });
    renderFooter(foot);
    v.appendChild(el('div', { class: 'settings__side' }, [
      el('h2', { class: 'settings__title', text: 'Налаштування' }), nav, foot
    ]));

    var x = el('button', { class: 'btn btn--icon', type: 'button', html: ui.icon('close'),
                           title: 'Закрити налаштування', 'aria-label': 'Закрити налаштування' });
    x.addEventListener('click', function () { closeSettings(); });
    v.appendChild(el('div', { class: 'settings__main' }, [
      el('div', { class: 'settings__head' }, [
        el('h3', { class: 'settings__name', id: 'settingsName' }),
        el('span', { class: 'settings__saved', text: 'Зміни зберігаються одразу' }), x
      ]),
      el('div', { class: 'settings__body', id: 'settingsBody', tabindex: '-1' })
    ]));
    paintSettings(true);
    if (first) focusOn('.settings__tab[aria-current]');
  }

  function closeSettings(quiet) {
    if (!settingsAt) return false;
    settingsAt = null;
    var v = $('#settingsView');
    v.hidden = true;
    ui.clear(v);
    $('#workspace').inert = false;
    $('#btnSettings').setAttribute('aria-expanded', 'false');
    setTimeout(ui.map.invalidate, 60);
    if (!quiet) focusOn('#btnSettings');
    return true;
  }

  /** Перемалювати відкритий розділ: щось змінилося поза ним або поруч. */
  function paintSettings(fromTop) {
    if (!settingsAt) return;
    var host = $('#settingsBody');
    $$('.settings__tab').forEach(function (b) {
      if (b.dataset.key === 'tab:' + settingsAt) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    $('#settingsName').textContent = SECTIONS.filter(function (s) { return s[0] === settingsAt; })[0][1];
    keepFocus(host, function () {
      ui.clear(host);
      host.appendChild(el('div', { class: 'settings__list' }, SECTION_ROWS[settingsAt]()));
    });
    if (fromTop) host.scrollTop = 0;
  }

  /* ---- рядок: підпис, пояснення, орган керування ---------------------- */

  function sameAsDefault(key) {
    var a = S.settings[key], b = C.DEFAULTS[key];
    if ((a && typeof a === 'object') || (b && typeof b === 'object')) {
      return JSON.stringify(a || {}) === JSON.stringify(b || {});
    }
    return String(a) === String(b);
  }

  /**
   * Стрілка «повернути типове». Її не видно, доки значення типове, тож вона
   * сама показує, що саме переставили. `say` каже типове словами: «online»
   * у підказці - це код, а не відповідь.
   */
  function resetBtn(key, title, say, set) {
    var tip = 'Повернути типове: ' + say(C.DEFAULTS[key]);
    var b = el('button', { class: 'btn btn--icon btn--sm set-row__reset', type: 'button',
      title: tip, 'aria-label': tip + ' – ' + title, 'data-key': 'reset:' + key,
      html: ui.icon('reset', 14) });
    b.hidden = sameAsDefault(key);
    b.addEventListener('click', function () { set(C.DEFAULTS[key]); });
    return b;
  }

  function setRow(title, hint, ctl, opts) {
    var o = opts || {};
    var field = ctl && /^(INPUT|SELECT)$/.test(ctl.tagName) ? ctl : null;
    var name = el(field ? 'label' : 'div', { class: 'set-row__name', text: title });
    var note = hint ? el('p', { class: 'set-row__hint', text: hint }) : null;
    if (field) name.setAttribute('for', field.id);
    if (note) {
      note.id = 'set-h-' + (o.key || title).replace(/[^\wа-яіїєґ]+/gi, '-');
      if (ctl && ctl.setAttribute) ctl.setAttribute('aria-describedby', note.id);
    }
    return el('div', { class: 'set-row' + (o.cls ? ' ' + o.cls : '') }, [
      el('div', { class: 'set-row__text' }, [name, note]),
      el('div', { class: 'set-row__ctl' }, [o.reset || null].concat(ctl, o.extra || []))
    ]);
  }

  /** Записати значення, застосувати й перемалювати розділ. */
  function commit(key, v, apply) {
    var p = setSetting(key, v);
    if (apply) apply(v);
    paintSettings();
    return p.then(afterSettingChange);
  }

  function numRow(title, hint, key, lim, opts) {
    var o = opts || {};
    var inp = el('input', { class: 'input input--num', type: 'number', min: lim[0], max: lim[1],
                            step: o.step || 1, value: String(S.settings[key]), 'data-key': key });
    inp.disabled = !!o.disabled;
    var set = function (v) { commit(key, v, o.apply); };
    inp.addEventListener('change', function () {
      var v = parseFloat(inp.value);
      if (!isFinite(v)) v = C.DEFAULTS[key];
      set(Math.max(lim[0], Math.min(lim[1], Math.round(v))));
    });
    return setRow(title, hint, inp, { key: key, reset: resetBtn(key, title, String, set) });
  }

  function selRow(title, hint, key, options, opts) {
    var o = opts || {};
    var sel = el('select', { class: 'select', 'data-key': key }, options.map(function (x) {
      return el('option', { value: String(x[0]), text: x[1] });
    }));
    sel.value = String(S.settings[key]);
    sel.disabled = !!o.disabled;
    var set = function (v) { commit(key, v, o.apply); };
    sel.addEventListener('change', function () {
      var hit = options.filter(function (x) { return String(x[0]) === sel.value; })[0];
      set(hit[0]);
    });
    return setRow(title, hint, sel, { key: key, extra: o.extra, reset: resetBtn(key, title, function (v) {
      var hit = options.filter(function (x) { return String(x[0]) === String(v); })[0];
      return hit ? hit[1] : String(v);
    }, set) });
  }

  function switchRow(title, hint, key, apply) {
    var on = !!S.settings[key];
    var b = el('button', { class: 'switch', type: 'button', role: 'switch', 'data-key': key,
                           'aria-checked': String(on), 'aria-label': title });
    var set = function (v) { commit(key, v, apply); };
    b.addEventListener('click', function () { set(!S.settings[key]); });
    return setRow(title, hint, b, { key: key, reset: resetBtn(key, title, function (v) {
      return v ? 'увімкнено' : 'вимкнено';
    }, set) });
  }

  function actionRow(title, hint, label, run, opts) {
    var o = opts || {};
    var b = el('button', { class: 'btn', type: 'button', 'data-key': 'act:' + title }, [
      o.icon ? el('span', { html: ui.icon(o.icon, 16) }) : null, el('span', { text: label })
    ]);
    b.disabled = !!o.disabled;
    b.addEventListener('click', run);
    return setRow(title, hint, b, { key: 'act-' + title, extra: o.extra });
  }

  /**
   * Масштаб: повзунок тягнуть, дивлячись на результат, тож він діє одразу,
   * а в базу лягає після паузи. Розділ при цьому НЕ перемальовується: вузол
   * під пальцем має лишитися тим самим.
   */
  function scaleRow(title, key) {
    var lim = C.LIMITS.scale, timer = null;
    var out = el('output', { class: 'range-value', text: scaleOf(key) + ' %' });
    var inp = el('input', { type: 'range', class: 'range-input', min: lim[0], max: lim[1], step: 5,
                            value: String(scaleOf(key)), 'data-key': key });
    var back = resetBtn(key, title, function (v) { return v + ' %'; }, function (v) {
      inp.value = String(v);
      show(v);
      inp.focus();
    });
    function show(v) {
      out.textContent = v + ' %';
      S.settings[key] = v;
      applyScales();
      back.hidden = sameAsDefault(key);
      clearTimeout(timer);
      timer = setTimeout(function () { setSetting(key, v); }, 300);
    }
    inp.addEventListener('input', function () { show(+inp.value); });
    return setRow(title, null, inp, { key: key, reset: back, extra: [out], cls: 'set-row--range' });
  }

  function infoDialog(title, body, focus) {
    var ok = el('button', { class: 'btn btn--primary', type: 'button', text: 'Готово' });
    var m = ui.modal({ title: title, body: body, footer: [ok], focus: focus,
                       onClose: function () { paintSettings(); } });
    ok.addEventListener('click', m.close);
    return m;
  }

  /* ---- розділи ---------------------------------------------------------- */

  function applyMode() {
    ui.map.applyTiles(S.settings);
    applyPrivacyBadge();
    warmPlaces();
  }

  function vaultRow() {
    if (!EA.vault.available()) {
      return setRow('Шифрування', 'Цей браузер не дає засобів шифрування, тож зашифрувати дані тут неможливо.', null);
    }
    if (!vaultEnabled()) {
      return actionRow('Шифрування', 'Вимкнено. Дані в цьому браузері лежать відкрито',
        'Увімкнути шифрування', openVaultSetup, { icon: 'lock-open' });
    }
    var off = el('button', { class: 'btn', type: 'button', text: 'Вимкнути' });
    off.addEventListener('click', disableVault);
    return actionRow('Шифрування', 'Увімкнено. Без фрази дані не прочитати',
      'Замкнути зараз', function () { lockNow(false); }, { icon: 'lock', extra: [off] });
  }

  function addressesDialog() {
    var line = function (what, list, note) {
      return el('div', { class: 'addr' }, [
        el('strong', { text: what }),
        el('div', {}, list.map(function (o) { return el('code', { class: 'addr__host', text: o }); })),
        el('p', { class: 'hint', text: note })
      ]);
    };
    infoDialog('Дозволені адреси', el('div', { class: 'stack' }, [
      el('p', { text: 'Ваших даних застосунок не надсилає нікуди. З цих адрес він лише завантажує довідкові матеріали.' }),
      line('Знімки мапи', C.TILE_ORIGINS, 'Лише з обраного сервера: ' + tileHost() +
           '. У запиті номер квадрата мапи, який ви відкрили.'),
      line('Карта за посиланням', [C.MAP_LINK_ORIGIN],
           'Лише коли ви вставили посилання. У запиті номер цієї карти.'),
      line('Дороги й назви населених пунктів', [C.ROADS_ORIGIN],
           'Дороги – один раз на район, у запиті лише його номер. Назви – один раз на всю Україну, ' +
           'запит в усіх однаковий.'),
      el('p', { class: 'hint', text: 'Як і кожен сайт, ці сервери бачать вашу IP-адресу. ' +
        'Іншої адреси браузер не відкриє: перелік записано в політику безпеки цього файла.' })
    ]));
  }

  function roadsDialog() {
    infoDialog('Дороги районів', el('div', { class: 'stack' }, [
      el('p', { class: 'hint', text: 'Дороги завантажуються один раз і лежать у цьому браузері, ' +
        'а маршрут рахується на пристрої. У запиті до ' + C.ROADS_ORIGIN.replace(/^https?:\/\//, '') +
        ' є лише номер району, ваших координат немає.' }),
      ui.routes.roadsSection(),
      el('p', { class: 'hint', text: 'Дані: ' + EA.ROADS_DATA.credit + '.' })
    ]));
  }

  /* Прапорці «Показувати на мапі» й самі шари: значення одне, а в анонімній
     формі кола й лінії погашено, хоч би що тут стояло. */
  function applyMapLayers() {
    var want = S.settings.mapLayers || {};
    ['circles', 'links', 'diff'].forEach(function (k) {
      ui.map.setLayerVisible(k, want[k] !== false && !(anonOn() && HIDDEN_WHEN_ANON.indexOf(k) >= 0));
    });
  }

  function showOnMapRow() {
    var box = el('div', { class: 'set-checks', role: 'group', 'aria-label': 'Показувати на мапі' });
    var add = function (key, label, on, set) {
      var cb = el('input', { type: 'checkbox', 'data-key': 'show:' + key });
      cb.checked = on;
      cb.addEventListener('change', function () { set(cb.checked); });
      box.appendChild(el('label', { class: 'switch-row' }, [cb, el('span', { text: label })]));
    };
    [['circles', 'Кола радіусів'], ['links', 'Лінії до маркерів'], ['diff', 'Порівняння']].forEach(function (x) {
      add(x[0], x[1], (S.settings.mapLayers || {})[x[0]] !== false, function (v) {
        var next = Object.assign({}, S.settings.mapLayers);
        next[x[0]] = v;
        setSetting('mapLayers', next);
        applyMapLayers();
        paintSettings();
      });
    });
    add('clusters', 'Групи близьких точок', S.settings.clusterEnabled !== false, function (v) {
      setClustering(v);
      paintSettings();
    });
    var back = resetBtn('mapLayers', 'Показувати на мапі', function () { return 'усе'; }, function (v) {
      setSetting('mapLayers', v);
      setClustering(C.DEFAULTS.clusterEnabled);
      applyMapLayers();
      paintSettings();
    });
    back.hidden = sameAsDefault('mapLayers') && sameAsDefault('clusterEnabled');
    return setRow('Показувати на мапі', null, box, { reset: back, cls: 'set-row--wide' });
  }

  function themeRow() {
    var set = function (v) { if (v !== S.settings.theme) toggleTheme(); };
    var seg = el('div', { class: 'segmented set-theme', role: 'group', 'aria-label': 'Тема' },
      [['dark', 'Темна'], ['light', 'Світла']].map(function (t) {
        var b = el('button', { type: 'button', text: t[1], 'data-key': 'theme:' + t[0],
                               'aria-pressed': String(S.settings.theme === t[0]) });
        b.addEventListener('click', function () { set(t[0]); });
        return b;
      }));
    return setRow('Тема', null, seg, { reset: resetBtn('theme', 'Тема', function (v) {
      return v === 'dark' ? 'темна' : 'світла';
    }, set) });
  }

  /**
   * Кольори маршрутів за порядком додавання. Зразок і є органом керування:
   * підпис «колір 4» нічого не каже. Перевизначені номери переживають зміну
   * гами: оператор обрав саме їх.
   */
  function paletteRows() {
    var pal = routePalette(), own = S.settings.routeColors || {};
    var set = function (i, next) {
      var m = Object.assign({}, S.settings.routeColors || {});
      if (next == null) delete m[i]; else m[i] = next;
      S.settings.routeColors = m;
      applyRouteColors();
      return m;
    };
    var box = el('div', { class: 'swatches' }, pal.colors.map(function (def, i) {
      var inp = el('input', { type: 'color', class: 'swatch__input', value: own[i] || def,
                              'data-key': 'color:' + i, 'aria-label': 'Колір маршруту ' + (i + 1) });
      var back = el('button', { class: 'btn btn--icon btn--sm swatch__reset', type: 'button',
        title: 'Повернути колір гами', 'aria-label': 'Повернути колір гами, маршрут ' + (i + 1),
        html: ui.icon('reset', 12) });
      back.hidden = !own[i];
      /* `input` іде, доки тягнуть палітру: фарбуємо одразу, а пишемо в базу
         й перемальовуємо розділ на `change`. */
      inp.addEventListener('input', function () { set(i, inp.value); });
      inp.addEventListener('change', function () { commit('routeColors', set(i, inp.value), applyRouteColors); });
      back.addEventListener('click', function () { commit('routeColors', set(i, null), applyRouteColors); });
      return el('div', { class: 'swatch' }, [inp, el('span', { class: 'swatch__no', text: String(i + 1) }), back]);
    }));
    return [
      selRow('Кольори маршрутів', 'За порядком додавання: гама «' + pal.label + '»', 'routePalette',
        C.ROUTE_PALETTES.map(function (p) { return [p.key, p.label]; }), { apply: applyRouteColors }),
      el('div', { class: 'set-row set-row--swatches' }, [box])
    ];
  }

  /** Лінія, пункт і позначка лежать одне на одному, тож вигляд у кожного свій. */
  function styleTable() {
    var write = function (part, patch) {
      /* Пишеться НОВИЙ обʼєкт: правка на місці лишила б сховище з тим самим
         посиланням, яке вже «збережене». */
      var next = {};
      Object.keys(C.DEFAULTS.routeStyle).forEach(function (k) {
        next[k] = Object.assign({}, C.DEFAULTS.routeStyle[k], (S.settings.routeStyle || {})[k]);
      });
      Object.assign(next[part], patch);
      setSetting('routeStyle', next);
      ui.routes.draw();
      paintSettings();
    };
    var cell = function (part, key, name, lim) {
      var st = (S.settings.routeStyle || {})[part] || C.DEFAULTS.routeStyle[part];
      if (st[key] === undefined) return el('td', { text: '–' });
      var inp = el('input', { class: lim ? 'input input--num' : 'swatch__input',
        type: lim ? 'number' : 'color', value: String(st[key]), 'aria-label': name,
        'data-key': 'style:' + part + ':' + key });
      if (lim) { inp.min = lim[0]; inp.max = lim[1]; inp.step = lim[2]; }
      inp.addEventListener('change', function () {
        var v = inp.value;
        if (lim) {
          v = parseFloat(v);
          if (!isFinite(v)) v = C.DEFAULTS.routeStyle[part][key];
          v = Math.max(lim[0], Math.min(lim[1], v));
        }
        var patch = {};
        patch[key] = v;
        write(part, patch);
      });
      return el('td', {}, [inp]);
    };
    var rows = [['line', 'Лінія маршруту', 'weight', [1, 12, 1]],
                ['anchor', 'Пункт', 'size', [4, 20, 1]],
                ['node', 'Позначка на лінії', 'size', [3, 16, 1]]].map(function (r) {
      var def = C.DEFAULTS.routeStyle[r[0]];
      var now = Object.assign({}, def, (S.settings.routeStyle || {})[r[0]]);
      var back = el('button', { class: 'btn btn--icon btn--sm', type: 'button', html: ui.icon('reset', 14),
        title: 'Повернути типовий вигляд', 'aria-label': 'Повернути типовий вигляд: ' + r[1] });
      back.hidden = JSON.stringify(now) === JSON.stringify(def);
      back.addEventListener('click', function () { write(r[0], def); });
      return el('tr', {}, [
        el('th', { scope: 'row', text: r[1] }),
        cell(r[0], 'color', r[1] + ': колір'),
        cell(r[0], 'stroke', r[1] + ': контур'),
        cell(r[0], r[2], r[1] + ': розмір', r[3]),
        cell(r[0], 'opacity', r[1] + ': прозорість', [0.1, 1, 0.05]),
        el('td', {}, [back])
      ]);
    });
    return el('div', { class: 'set-table' }, [el('table', { class: 'table' }, [
      el('thead', {}, [el('tr', {}, ['На мапі', 'Колір', 'Контур', 'Розмір', 'Прозорість'].map(function (t) {
        return el('th', { scope: 'col', text: t });
      }).concat(el('td')))]),
      el('tbody', {}, rows)
    ])]);
  }

  /** Перелік «назва - кількість»: вікна видалення й стирання. */
  function countList(rows) {
    return el('dl', { class: 'count-list' }, rows.map(function (r) {
      return el('div', {}, [el('dt', { text: r[0] }), el('dd', { text: String(r[1]) })]);
    }));
  }

  /**
   * Стирання всього. Кількості справжні: «усі дані» без числа не каже, чого
   * саме не стане. Під замком їх не прочитати, і вікно так і каже.
   */
  function confirmWipeAll() {
    var locked = vaultEnabled() && !EA.vault.isUnlocked();
    var extra = el('div', { class: 'stack' });
    if (locked) {
      extra.appendChild(el('p', { class: 'hint', text: 'Дані замкнено, тож скільки їх, застосунок не бачить.' }));
    } else {
      var c = EA.bundle.counts(EA.bundle.collect(S));
      extra.appendChild(countList([['Мої точки', c.poi]].concat(CATS.map(function (cat) {
        return [C.CATEGORIES[cat].label, c[cat]];
      }), [['Маршрути', c.routes], ['Переправи', c.crossings],
           ['Налаштування й запамʼятовані шари Дельти', 'усі']])));
      var save = el('button', { class: 'btn btn--block', type: 'button' }, [
        el('span', { html: ui.icon('download', 16) }), el('span', { text: 'Спершу зберегти набір даних' })
      ]);
      save.addEventListener('click', exportBundle);
      extra.appendChild(save);
    }
    return ui.confirmDialog({
      title: 'Стерти всі дані?',
      message: 'Буде стерто все, що застосунок зберігає в цьому браузері. Повернути це неможливо.',
      extra: extra, confirmLabel: 'Стерти все', danger: true
    }).then(function (yes) {
      if (yes) return store.clearAll().then(function () { root.location.reload(); });
    }).catch(function (err) { fail('Дані не стерто', err); });
  }

  function wipeRow() {
    var row = actionRow('Стерти всі дані', 'Точки, джерела, маршрути й налаштування в цьому браузері.',
      'Стерти всі дані', confirmWipeAll, { icon: 'trash' });
    store.usage().then(function (u) {
      var n = row.querySelector('.set-row__hint');
      if (u && u.usage != null) n.textContent += ' Зайнято ' + ui.fmtBytes(u.usage);
    }).catch(function () { /* браузер не каже обсягу - рядок лишається без нього */ });
    return row;
  }

  function layersHint() {
    var names = Object.keys(deltaDir()).map(function (k) { return deltaDir()[k].name || k; });
    var tail = 'Потрібні, щоб відкривати обʼєкти в Дельті';
    if (!names.length) return 'Поки порожньо. ' + tail;
    return names.length + ' ' + EA.report.plural(names.length, 'шар', 'шари', 'шарів') + ': ' +
           names.slice(0, 3).join(', ') + (names.length > 3 ? ' та інші' : '') + '. ' + tail;
  }

  var SECTION_ROWS = {
    privacy: function () {
      var n = ui.map.tileIndexSize();
      var places = placesAction(function () { if (settingsAt === 'privacy') paintSettings(); });
      return [
        selRow('Мапа', 'Сервер підкладки бачить, який район ви переглядаєте', 'mapMode', [
          ['online', 'Завантажувати з мережі'], ['frozen', 'Лише збережена мапа'], ['offline', 'Без мапи']
        ], { apply: applyMode }),
        actionRow('Збережена мапа', 'Запамʼятовано квадратів: ' + n.toLocaleString('uk-UA') +
          '. Лише номери, самі знімки в кеші браузера', 'Забути квадрати', function () {
            ui.map.clearTileIndex();
            ui.map.applyTiles(S.settings);
            paintSettings();
          }, { disabled: !n }),
        actionRow('Дозволені адреси', 'Звідки завантажуються мапа, дороги й назви. Ваших даних у запитах немає',
          'Показати адреси', addressesDialog),
        actionRow('Дороги районів', 'Завантажуються один раз, коли в районі вперше будують маршрут. ' +
          'Маршрут рахується на пристрої', 'Переглянути райони', roadsDialog),
        actionRow('Довідник населених пунктів', placesState() +
          '. Завантажується один раз, пошук іде на пристрої', places.label, places.run,
          { disabled: !!placesJob }),
        switchRow('Читати карту за посиланням',
          'Без входу й без cookie. Вимкнено: файл завантажує браузер', 'fetchLinks'),
        switchRow('Перехоплювати F12 і меню правої кнопки',
          'Барʼєр від випадкового натиску, а не захист', 'blockDevKeys'),
        vaultRow(),
        selRow('Замикати після простою', 'Працює, коли шифрування ввімкнено', 'lockTimeout',
          LOCK_CHOICES, { disabled: !vaultEnabled(), apply: armLockTimer })
      ];
    },

    check: function () {
      return [
        el('p', { class: 'settings__lead',
          text: 'Радіус перевірки змінюється в лівій панелі режиму «Обстановка».' }),
        switchRow('Перевіряти й полігони',
          'Вимкнено: ділянки видно на мапі, але загрозою вони не вважаються', 'matchAreas'),
        numRow('Зсув у порівнянні, м', 'Менший зсув вважається тим самим місцем',
          'diffTolerance', C.LIMITS.diffTolerance),
        switchRow('Зберігати кілька наборів',
          'Вимкнено: новий файл замінює попередній у своїй категорії', 'useSets',
          function () { reloadAll().then(function () { runMatching(false); }); }),
        numRow('Скільки наборів тримати', 'Коли місця немає, зникає найстаріший набір без маркерів поруч',
          'keepSets', C.LIMITS.keepSets, { disabled: !setsOn() })
      ];
    },

    map: function () {
      return [
        selRow('Підкладка', 'Google глибший, але сервіс не опублікований і може перестати відповідати',
          'tileSource', Object.keys(C.TILE_SOURCES).map(function (k) {
            var s = C.TILE_SOURCES[k];
            return [k, (s.provider ? s.provider + ', ' : '') + s.label];
          }), { apply: function () { ui.map.applyTiles(S.settings); } }),
        selRow('Основна система координат', 'Перша в таблицях і доповідях', 'primarySystem',
          [['dd', 'WGS84'], ['mgrs', 'MGRS'], ['usk', 'УСК-2000']]),
        selRow('Система на мапі й у таблиці', 'Під курсором і в таблиці маркерів', 'displaySystem',
          [['mgrs', 'MGRS'], ['dd', 'WGS84'], ['dms', 'DMS'], ['usk', 'УСК-2000']]),
        numRow('Точність MGRS, знаків на вісь', '5 – до 1 м, 1 – до 10 км', 'mgrsPrecision', C.LIMITS.mgrsPrecision),
        selRow('Ширина зони УСК-2000', null, 'uskZoneWidth', [[6, '6° (зони 4–7)'], [3, '3°']]),
        numRow('Зона УСК-2000 за умовчанням', 'Коли в координаті зони немає', 'defaultUskZone', [1, 60]),
        showOnMapRow(),
        numRow('Групувати від, видимих точок', 'Рахуються точки у видимій частині мапи',
          'clusterMinVisible', [5, 5000])
      ];
    },

    look: function () {
      return [themeRow()].concat(paletteRows(), styleTable(), [
        el('h4', { class: 'settings__sub', text: 'Розмір тексту й позначок' }),
        scaleRow('Список загроз', 'scaleReport'),
        scaleRow('Ліва панель', 'scalePanel'),
        scaleRow('Таблиця маркерів', 'scaleDrawer'),
        scaleRow('Позначки на мапі', 'scaleMarkers')
      ]);
    },

    data: function () {
      var src = C.TILE_SOURCES[S.settings.tileSource] || C.TILE_SOURCES[C.DEFAULTS.tileSource];
      var link = el('a', { class: 'link-btn', href: C.REPO_URL, target: '_blank', rel: 'noopener noreferrer',
                           text: 'Вихідний код і ліцензія' });
      return [
        actionRow('Зберегти набір даних', 'Точки, джерела, довідник, маршрути й переправи. ' +
          (vaultEnabled() ? 'Файл буде зашифровано тією самою фразою'
                          : 'Поки шифрування вимкнено, файл прочитає кожен, хто його має'),
          'Зберегти набір', exportBundle, { icon: 'download' }),
        actionRow('Відновити з файла', 'Замінить поточні дані. Спершу покаже, що всередині',
          'Обрати файл набору', pickBundleFile, { icon: 'report' }),
        wipeRow(),
        actionRow('Шари Дельти', layersHint(), 'Переглянути шари', function () {
          infoDialog('Шари Дельти', buildDeltaLayersSection());
        }),
        el('h4', { class: 'settings__sub', text: 'Про застосунок' }),
        setRow(C.APP_NAME + ' ' + C.APP_VERSION, 'Підкладку надає ' + (src.provider || tileHost()) +
          '. У складі Leaflet 1.9.4. Ліцензія MIT', link),
        actionRow('Перевірити файл застосунку',
          'Знаходить пошкодження, а не підміну. Від підміни захищає звірка з опублікованим хешем',
          'Перевірити копію', function () { infoDialog('Перевірити файл застосунку', buildIntegritySection()); }),
        actionRow('Журнал повідомлень', 'Останні 10. Зникають після закриття вкладки', 'Відкрити журнал',
          function () { ui.toast.openLog(); }),
        actionRow('Що нового', 'Перелік змін за версіями', 'Переглянути зміни', function () {
          infoDialog('Що нового', buildChangelogSection());
        })
      ];
    }
  };

  /* Межу змінили - зайві набори мають піти зараз, а не при наступному
     імпорті: інакше в категорії лишається те, чого оператор уже не просив
     зберігати, і на мапі воно так і стоїть. */
  function applyKeepLimit() {
    var keep = keepLimit();
    /* Точки інтересу теж: вимкнені набори означають одну поточну CSV, а не
       «одне джерело ворога й купу наших файлів». */
    var cats = setsOn() ? CATS : ['poi'].concat(CATS);
    var jobs = cats.map(function (cat) { return store.pruneCategory(cat, keep); });
    return Promise.all(jobs).then(function (dropped) {
      var n = dropped.reduce(function (a, b) { return a + (b || 0); }, 0);
      if (!n) return null;
      ui.toast.simple('ok', 'Старі набори прибрано',
        n + ' ' + EA.report.plural(n, 'набір', 'набори', 'наборів') + ' понад нову межу.');
      return reloadAll().then(function () { runMatching(false); });
    }).catch(function (err) { fail('Не вдалося підрізати набори', err); });
  }

  function afterSettingChange() {
    applyScales();
    applyKeepLimit();
    ui.map.setClusterMinVisible(S.settings.clusterMinVisible);
    ui.map.setClusterEnabled(S.settings.clusterEnabled);
    syncControls();
    runMatching(false);
    if (S.diffResult) ui.map.setDiff(S.diffResult, S.settings.showUnchanged);
    renderAll();
  }

  /* ---------------------------------------------------------------- *
   * One marker entered by hand, as a coordinate.
   *
   * Importing a file for a single square read over the radio is work for
   * nothing, so the coordinate goes in directly and is treated as a marker:
   * the points of interest inside the matching radius of it are under threat,
   * by the same arithmetic and the same wording as after an import. The radius
   * is the one in step 2 - a second radius of its own would mean two answers
   * to one question.
   * ---------------------------------------------------------------- */
  function goToCoord() {
    var inp = $('#coordGoInput');
    var raw = (inp.value || '').trim();
    if (!raw) { inp.focus(); return; }
    /* One parser for every format the app reads - the same one the import
       dialog uses - so the field needs no picker: MGRS, degrees, degrees with
       minutes and seconds, УСК-2000 and WKT are told apart by their shape. */
    var coord = EA.geo.parseCoordString(raw, {
      defaultUskZone: S.settings.defaultUskZone,
      uskZoneWidth: S.settings.uskZoneWidth
    });
    if (!coord) {
      var place = EA.gazetteer.search(raw, 1, ui.map.center())[0];
      if (place) { goToPlace(place); return; }
    }
    if (!coord && !EA.gazetteer.count() && /^[^\d]{3,}$/.test(raw)) { waitForPlaces(raw); return; }
    coordError(coord ? '' : coordTrouble(raw));
    if (!coord) { inp.focus(); return; }

    /* The coordinate is repeated back in the system the operator reads on
       screen, not in the one they typed: what they typed they already know,
       and what they are about to read aloud is this. */
    var where = EA.geo.formatAll(coord.lat, coord.lon, S.settings)[S.settings.displaySystem] ||
                EA.geo.formatDD(coord.lat, coord.lon);
    if (ui.routes.takesCoord()) {
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      ui.routes.addByCoord(coord.lat, coord.lon);
      return;
    }
    ui.map.setProbe(coord.lat, coord.lon, 'Перевірена координата');
    ui.map.focus(coord.lat, coord.lon, 15);
    liveProbe = { coord: coord, where: where, text: false };
    openRow = null;
    /* Відповідь стоїть у «Загрозах» першою групою, тож панель має бути
       перед очима. */
    if (narrow()) {
      closeTable(true);
      if (shownPane === 'threats') showPane('map');
      renderThreats();
      probeCard = el('div', { class: 'probe probe--card' });
      refreshLiveProbe();
      cardHost.open(probeCard, function () { probeCard = null; });
      ui.map.focus(coord.lat, coord.lon, 15);
      return;
    }
    if (rightFolded()) foldRight(false, true);
    closeTable(true);
    renderThreats();
    refreshLiveProbe();
  }

  /* ---- Населений пункт у тому самому полі ------------------------------ */

  /** Шукають назву, а довідника ще немає: завантажити й повторити пошук. */
  function waitForPlaces(raw) {
    var inp = $('#coordGoInput');
    var same = function () { return inp.value.trim() === raw; };
    inp.focus();
    if (!netAllowed()) {
      coordError('Довідник населених пунктів не завантажено. Кнопка – в налаштуваннях, «Приватність і мережа».');
      return;
    }
    coordError('Завантажую довідник населених пунктів…');
    ensurePlaces(true).then(function () {
      if (same()) { coordError(''); goToCoord(); }
    }, function (err) {
      if (same()) coordError('Довідник не завантажено: ' + err.message + '.');
    });
  }

  /** Чи це рівно назва з довідника. */
  function isPlace(v) {
    var hit = EA.gazetteer.search(v, 1)[0];
    return !!hit && EA.gazetteer.fold(hit.name) === EA.gazetteer.fold(v);
  }

  /**
   * Показати населений пункт. Пункту маршруту він не ставить і загроз не
   * перевіряє: центр села - це куди дивитися, а не де стоїть точка.
   */
  function goToPlace(e) {
    var inp = $('#coordGoInput');
    clearProbe();
    inp.value = e.name;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    $('#coordPlaces').hidden = true;
    inp.setAttribute('aria-expanded', 'false');
    coordError('');
    closeTable(true);
    if (narrow() && shownPane === 'threats') showPane('map');
    ui.map.setProbe(e.lat, e.lon, EA.gazetteer.label(e));
    placeShown = true;
    ui.map.focus(e.lat, e.lon, 14);
  }
  var placeShown = false;

  /** Список із третьої літери: стрілки, Enter або натиск. */
  function wirePlaces() {
    var inp = $('#coordGoInput'), pop = $('#coordPlaces'), found = [], at = -1;
    function close() {
      pop.hidden = true;
      at = -1;
      inp.setAttribute('aria-expanded', 'false');
      inp.removeAttribute('aria-activedescendant');
    }
    function mark() {
      $$('li', pop).forEach(function (li, i) { li.setAttribute('aria-selected', String(i === at)); });
      if (at < 0) { inp.removeAttribute('aria-activedescendant'); return; }
      inp.setAttribute('aria-activedescendant', 'place-' + at);
      pop.children[at].scrollIntoView({ block: 'nearest' });
    }
    inp.addEventListener('input', function () {
      if (placeShown) { placeShown = false; if (!liveProbe) ui.map.clearProbe(); }
      var v = inp.value.trim();
      if (!EA.gazetteer.count() && /^[^\d]{3,}$/.test(v)) {
        ensurePlaces().then(function (n) {
          if (n && document.activeElement === inp && inp.value.trim() === v) {
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }).catch(function () {});
      }
      found = document.activeElement !== inp || coordIsWhole(v) ? [] : EA.gazetteer.search(v, 20, ui.map.center());
      ui.clear(pop);
      at = -1;
      if (!found.length) { close(); return; }
      found.forEach(function (e, i) {
        var d = EA.roads.districtAt(e.lat, e.lon);
        var li = el('li', { class: 'memo__item', role: 'option', id: 'place-' + i, 'aria-selected': 'false' }, [
          el('span', {}, [el('span', { class: 'place__name', text: EA.gazetteer.label(e) }),
            d ? el('span', { class: 'place__in', text: EA.roads.fullName(d) }) : null,
            el('span', { class: 'place__at', text:
              geo.formatAll(e.lat, e.lon, S.settings)[S.settings.displaySystem] || geo.formatDD(e.lat, e.lon) })])]);
        li.addEventListener('click', function () { goToPlace(e); });
        pop.appendChild(li);
      });
      pop.hidden = false;
      inp.setAttribute('aria-expanded', 'true');
    });
    pop.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    inp.addEventListener('blur', close);
    inp.addEventListener('keydown', function (ev) {
      if (pop.hidden) return;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        at = ev.key === 'ArrowDown' ? (at + 1) % found.length : (at <= 0 ? found.length : at) - 1;
        mark();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        goToPlace(found[Math.max(0, at)]);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close();
      }
    });
  }

  /** Помилка стоїть під полем і зникає, щойно його правлять. */
  function coordError(text) {
    var n = $('#coordErr');
    n.textContent = text;
    n.hidden = !text;
    $('#coordGoInput').setAttribute('aria-invalid', String(!!text));
  }

  function coordTrouble(raw) {
    var m = /^\d{1,2}\s*[C-X]\s*[A-Z]{2}([\d\s]*)$/i.exec(raw);
    if (m && m[1].replace(/\s/g, '').length % 2) {
      return 'Бракує цифр: у MGRS на кожну вісь порівну, від 1 до 5.';
    }
    if (/^[^\d]{3,}$/.test(raw)) return 'Такого населеного пункту в довіднику немає.';
    return 'Це не координата. Приклад: 37U CQ 26250 85845 або 49.50, 36.60.';
  }

  var FORMAT_NAME = { MGRS: 'MGRS', USK2000: 'УСК-2000', WGS84: 'WGS84', 'WGS84-DMS': 'WGS84' };

  /* The answer about a coordinate follows the radius exactly as the list
     does: the mark stays where it was put, and the group is rewritten in
     place when the radius under it changes. */
  var liveProbe = null;
  var probeCard = null;         // та сама відповідь карткою, до 860 px

  function clearProbe() {
    liveProbe = null;
    if (probeCard) cardHost.close(true);
    ui.map.clearProbe();
    refreshLiveProbe();
    renderThreats();
  }

  function refreshLiveProbe() {
    var box = $('#probeBox');
    if (!box) return;
    box.hidden = !liveProbe;
    [box, probeCard].forEach(function (b) {
      if (b) keepFocus(b, function () { ui.clear(b); if (liveProbe) drawProbe(b); });
    });
  }

  function drawProbe(box) {
    var p = liveProbe, radius = S.settings.radius, anon = anonOn();
    var ours = ourPoints();
    var items = ours.length ? EA.report.probeItems(p.coord, ours, radius) : [];
    var off = el('button', { class: 'link-btn', type: 'button', text: 'Прибрати координату' });
    off.addEventListener('click', function () { clearProbe(); focusOn('#coordGoInput'); });

    box.appendChild(el('h3', { class: 'probe__title', text: 'Перевірена координата' }));
    if (!ours.length) {
      box.appendChild(el('p', { class: 'probe__sub', text: 'Координату показано на мапі. ' +
        'Ваших точок і маршрутів ще немає, порівняти нема з чим.' }));
      box.appendChild(off);
      return;
    }
    var n = items.length;
    box.appendChild(el('p', { class: 'probe__lead', role: 'status', text: n
      ? 'Поруч ' + n + ' ' + EA.report.plural(n, 'ваш обʼєкт', 'ваші обʼєкти', 'ваших обʼєктів') + '.'
      : 'Поруч ваших обʼєктів немає.' }));
    box.appendChild(el('p', { class: 'probe__sub',
      text: 'Розпізнано як ' + (FORMAT_NAME[p.coord.format] || p.coord.format || 'WGS84') +
            (anon ? '.' : ', радіус ' + radius + ' м.') }));
    if (n) {
      if (anon) items.sort(function (a, b) { return EA.report.cmpName(a.name, b.name); });
      box.appendChild(el('ul', { class: 'probe__list' }, items.map(function (it) {
        var bits = [];
        if (!anon && !it.inside && it.dist >= 1) bits.push('Азимут ' + it.bearing + '°');
        bits.push(it.settlement || 'н.п. не вказано');
        var b = el('button', { class: 'threat__head', type: 'button', 'data-key': 'probe:' + it.name }, [
          el('span', {}, [el('span', { class: 'threat__name', text: it.name }),
                          el('span', { class: 'threat__sub', text: bits.join(', ') })]),
          anon ? null : el('span', { class: 'threat__mark', text: distWords(it) })
        ]);
        b.addEventListener('click', function () {
          if (narrow() && !probeCard) showPane('map');
          ui.map.focusMatch(it.at ? it.at.lat : it.lat, it.at ? it.at.lon : it.lon, it.dist);
        });
        return el('li', { class: 'threat' }, [b]);
      })));
      var text = function () {
        return items.map(function (it) { return it.message({ where: p.where, anon: anon }); }).join('\n');
      };
      var cp = el('button', { class: 'btn btn--primary', type: 'button' }, [
        el('span', { html: ui.icon('copy') }), el('span', { text: ' Скопіювати повідомлення' })
      ]);
      cp.addEventListener('click', function () { copyMessage(text()); });
      box.appendChild(cp);
      var see = el('button', { class: 'link-btn', type: 'button', text: 'Переглянути текст',
                               'aria-expanded': String(p.text) });
      see.addEventListener('click', function () { p.text = !p.text; refreshLiveProbe(); });
      box.appendChild(el('div', { class: 'probe__acts' }, [see, off]));
      if (p.text) box.appendChild(el('p', { class: 'threat__msg', text: text() }));
      return;
    }
    box.appendChild(off);
  }

  function syncControls() {
    applyScales();
    applyRouteColors();
    $('#radiusRange').value = String(S.settings.radius);
    $('#radiusNum').value = String(S.settings.radius);
    // Вибір системи є у двох місцях - у смузі й у налаштуваннях; тримаємо їх
    // в одному стані, інакше смуга показує те, чого вже немає.
    var sys = $('#displaySystem');
    if (sys) sys.value = S.settings.displaySystem;
  }

  /** Повний перелік тверджень про приватність - за посиланням із вікна запуску. */
  function privacyDialog() {
    var POINTS = [
      ['Ваші дані нікуди не надсилаються',
       'Файли, точки, маршрути, переправи й координати лишаються на цьому пристрої. ' +
       'Застосунок лише завантажує довідкові матеріали: знімки мапи, дороги й назви населених пунктів.'],
      ['Усі обчислення – на цьому пристрої',
       'Розбір файлів, пошук загроз, прокладання маршруту, визначення населеного пункту, доповідь і ' +
       'запит рахує сам браузер. Сервера в застосунку немає.'],
      ['Зберігання лише тут',
       'Точки, джерела й налаштування лежать в IndexedDB цього браузера. Нічого не синхронізується.'],
      ['Що завантажується',
       'Знімки мапи з ' + tileHost() + ', за номером квадрата. ' +
       'Дороги району з ' + C.ROADS_ORIGIN.replace(/^https?:\/\//, '') +
       ', один раз, коли в ньому вперше будують маршрут: у запиті лише номер району. ' +
       'Назви населених пунктів усієї України звідти ж, один раз, завжди тим самим запитом. ' +
       'Карта з ' + C.MAP_LINK_ORIGIN.replace(/^https?:\/\//, '') +
       ', лише коли ви самі вставили посилання на неї. Дороги й назви далі лежать у цьому браузері.'],
      ['Що бачать ці сервери',
       'Вашу IP-адресу й те, що саме завантажено: який шматок мапи відкрито, дороги якого району. ' +
       'Ваших точок, маршрутів і переправ у запитах немає. Якщо й район перегляду має лишитися ' +
       'невідомим, виберіть «Без мапи».'],
      ['Мапу можна не завантажувати',
       'Режим «Лише збережена мапа» бере квадрати з кешу самого браузера й запитує ' +
       'лише ті, які ви вже переглядали. «Без мапи» – нуль запитів. В обох режимах дороги й довідник ' +
       'самі не завантажуються, лише кнопкою.'],
      ['Назви населених пунктів – теж тут',
       'Найближче село застосунок шукає у збереженому довіднику, а не питає про нього сервер. ' +
       'Назву так само можна взяти з вашого файла, вписати руками або підставити свій довідник.'],
      ['Жодної телеметрії',
       'Ні входу, ні аналітики, ні синхронізації. Інших адрес, крім названих вище, браузер не відкриє: ' +
       'це заборонено політикою безпеки самого файла, і збірка це перевіряє.'],
      ['Чужий файл не виконує код',
       'Назви з імпортованих файлів показуються як текст, а не як розмітка. CSP дозволяє ' +
       'лише два вбудовані скрипти за їхніми хешами: стороннього коду браузер не запустить.'],
      ['Файл можна перевірити',
       'Застосунок несе підпис збірки: розмір і SHA-256. Перевірка нижче звіряє з ним ' +
       'будь-яку копію. Це ловить пошкодження, а не зловмисника – від підміни рятує лише ' +
       'звірка з опублікованим хешем або збірка з джерел.']
    ];

    /* Фокус на самому тексті: перша кнопка стоїть під ним, і вікно
       відкривалося на кінці переліку. */
    var dl = el('dl', { class: 'claims', tabindex: '0', 'aria-label': 'Приватність' });
    POINTS.forEach(function (p2) {
      dl.appendChild(el('dt', { text: p2[0] }));
      dl.appendChild(el('dd', { text: p2[1] }));
    });
    infoDialog('Докладно про приватність',
      el('div', { class: 'stack' }, [dl, buildIntegritySection({ compact: true })]), dl);
  }

  /**
   * «Перш ніж почати»: єдине, що треба вирішити до першого квадрата мапи.
   *
   * До відповіді застосунок у мережу не ходить (`applyTiles`), тож вікно не
   * закривається без неї.
   */
  function showFirstRun() {
    var mode = S.settings.mapMode || C.DEFAULTS.mapMode;
    var first = null;
    var set = el('fieldset', { class: 'brief-dlg__set' }, [el('legend', { text: 'Мапа й мережа' })]);
    [['online', 'Мапа з мережі', 'Сервер підкладки бачить, який район ви переглядаєте'],
     ['frozen', 'Лише збережена мапа',
      'Тільки вже переглянуті квадрати, нових запитів немає. Спершу мапа порожня'],
     ['offline', 'Без мапи', 'Жодного запиту до підкладки, замість знімка сітка']
    ].forEach(function (o) {
      var r = el('input', { type: 'radio', name: 'firstMode', value: o[0] });
      r.checked = mode === o[0];
      if (r.checked) first = r;
      r.addEventListener('change', function () { if (r.checked) mode = o[0]; });
      set.appendChild(el('label', { class: 'pick-card' }, [r, el('span', {}, [
        el('strong', { text: o[1] }), el('span', { class: 'pick-card__why', text: o[2] })
      ])]));
    });

    var seal = el('input', { type: 'checkbox' });
    var body = el('div', { class: 'stack first-run' }, [
      el('p', { text: 'Застосунок не надсилає ваших даних нікуди: файли, точки й маршрути ' +
                      'лишаються на цьому пристрої, і всі обчислення йдуть тут само. ' +
                      'З мережі він лише завантажує мапу, дороги й назви населених пунктів.' }),
      set,
      el('p', { class: 'hint', text: 'Довідник населених пунктів завантажується один раз, зараз, ' +
        'якщо ви лишите мапу з мережі. Дороги – один раз на район, коли ви вперше будуєте ' +
        'в ньому маршрут. Карта за посиланням – коли ви його вставите.' }),
      !EA.vault.available() ? null : el('label', { class: 'first-run__seal' }, [seal, el('span', {}, [
        el('strong', { text: 'Зашифрувати дані фразою' }),
        el('span', { class: 'hint', text: 'Фразу неможливо відновити: забудете її, і дані ' +
                                          'втрачено. Можна ввімкнути пізніше.' })
      ])])
    ]);

    var more = el('button', { class: 'link-btn first-run__more', type: 'button',
                              text: 'Докладно про приватність' });
    more.addEventListener('click', privacyDialog);
    var demo = !nothingAtAll() ? null :
      el('button', { class: 'btn', type: 'button', text: 'Спробувати на прикладі' });
    var go = el('button', { class: 'btn btn--primary', type: 'button', text: 'Почати' });
    if (demo) demo.addEventListener('click', function () { start(showDemo); });
    var m = ui.modal({ title: 'Перш ніж почати', width: 'min(42.5rem, 100%)', required: true,
                       body: body, footer: [more, demo, go].filter(Boolean), focus: first });
    go.addEventListener('click', function () { start(null); });

    function start(then) {
      go.disabled = true;
      if (demo) demo.disabled = true;
      Promise.all([setSetting('mapMode', mode), setSetting('privacyAccepted', true)])
        .catch(function (err) {
          /* Приватне вікно не дає писати, але вибір уже зроблено: працюємо
             за ним до закриття вкладки. */
          S.settings.mapMode = mode;
          S.settings.privacyAccepted = true;
          fail('Вибір не збережено', err);
        }).then(function () {
          m.close();
          applyMode();
          ui.routes.layAll();
          if (then) then();
          if (seal.checked) openVaultSetup();
        });
    }
  }

  /* ================================================================== *
   * Wiring
   * ================================================================== */
  /**
   * Permanent credit line. Two links: the author goes to the repository, the
   * licence goes to the licence file itself, so neither has to be hunted for.
   */
  function renderFooter(host) {
    var foot = host || $('#appFooter');
    if (!foot) return;
    ui.clear(foot);
    var out = function (href, title, text) {
      return el('a', { href: href, target: '_blank', rel: 'noopener noreferrer',
                       title: title, text: text });
    };
    /* Перенос стоїть перед позивним: «Мелешко Олександр, позивний» в одному
       рядку й «Json» у другому читається як обірване речення. */
    foot.appendChild(el('span', { class: 'footer__line' }, [
      document.createTextNode('© 2026 розробник '),
      out(C.REPO_URL, 'Вихідний код на GitHub', C.AUTHOR_NAME),
      document.createTextNode(',')
    ]));
    foot.appendChild(el('span', { class: 'footer__line' }, [
      document.createTextNode('позивний «' + C.AUTHOR_CALLSIGN + '», '),
      out(C.REPO_URL + '/blob/main/LICENSE', 'Текст ліцензії', 'ліцензія ' + C.LICENSE)
    ]));
  }

  /* ---------------------------------------------------------------- *
   * Каркас: вкладки, згортання панелей, аркуш на вузькому екрані
   * ---------------------------------------------------------------- */

  /** Режим лівої панелі: обстановка або маршрути. Погляд, не налаштування. */
  var paneMode = 'situation';

  function setPane(mode) {
    paneMode = mode === 'routes' ? 'routes' : 'situation';
    $('#paneSituation').hidden = paneMode !== 'situation';
    $('#paneRoutes').hidden = paneMode !== 'routes';
    $('#tabSituation').setAttribute('aria-pressed', String(paneMode === 'situation'));
    $('#tabRoutes').setAttribute('aria-pressed', String(paneMode === 'routes'));
    $('#workspace').dataset.mode = paneMode;
    applyFolds();
    ui.routes.modeChanged();
  }

  /* Що режим «Маршрути» питає в решти застосунку. */
  ui.facts = {
    mode: function () { return paneMode; },
    anonOn: anonOn, loadedCats: loadedCats, catGlyph: catGlyph,
    ageOf: function (cat) { return EA.report.ageWords(stampOf(heldSets(cat)[0])); },
    hiddenEnemy: function () {
      return CATS.some(function (c) { return !!store.activeRecord(c); });
    },
    /** Показати мапу: на вузькому її закриває аркуш, у таблиці - таблиця. */
    toMap: function () {
      closeTable(true);
      if (narrow()) setFull(false);
    },
    narrow: narrow, leftFolded: leftFolded,
    /** Чи шторка на весь екран, і зміна цього. */
    isFull: function () { return sheetFull; },
    setFull: setFull,
    frame: frame
  };

  /** Лінію з файла чи маршрут зі списку загроз - у режим «Маршрути». */
  function openInRoutes(point) {
    var rec = heldSets('poi').filter(function (r) { return r.id === point.__setId; })[0];
    ui.map.closePopup();
    closeTable(true);
    if (narrow()) showPane('routes');
    else setPane('routes');
    if (narrow()) { /* шторка вже на місці */ }
    else if (leftFolded()) foldLeft(false, true);
    ui.routes.openLine(point, rec && rec.hash);
  }

  /* Від 861 до 1239 px ліва панель типово згорнута й розгортається поверх
     мапи; це вікно на хвилину, тож його стан між сеансами не зберігається. */
  var midOpen = false;
  function isMid() { return innerWidth > 860 && innerWidth < 1240; }
  function leftFolded() { return isMid() ? !midOpen : S.settings.foldLeft === true; }
  function rightKey() { return paneMode === 'routes' ? 'foldRightRoutes' : 'foldRight'; }
  function rightFolded() { return S.settings[rightKey()] !== false; }

  function applyFolds() {
    var ws = $('#workspace');
    ws.dataset.left = leftFolded() ? 'folded' : 'open';
    ws.dataset.right = rightFolded() ? 'folded' : 'open';
    renderRails();
    ui.routes.foldChanged();
    setTimeout(ui.map.invalidate, 60);
  }

  /** `keep` - фокус лишається там, куди веде сама дія. */
  function foldLeft(on, keep) {
    if (isMid()) midOpen = !on; else setSetting('foldLeft', !!on);
    applyFolds();
    if (!keep) focusOn(on ? '#leftRail button' : '#btnFoldLeft');
  }
  function foldRight(on, keep) {
    setSetting(rightKey(), !!on);
    applyFolds();
    if (!keep) focusOn(on ? '#rightRail button' : '#btnFoldRight');
  }
  function focusOn(sel) {
    var n = document.querySelector(sel);
    if (n) n.focus();
    return n;
  }

  /** Кнопка смуги: іконка, число, підпис; усе разом словами - в `say`. */
  function railItem(o) {
    var b = el('button', { class: 'rail__item' + (o.cls ? ' ' + o.cls : ''), type: 'button',
                           title: o.say, 'aria-label': o.say });
    if (o.type) b.appendChild(catGlyph(o.type));
    else if (o.icon) b.appendChild(el('span', { class: 'rail__icon', html: ui.icon(o.icon, 20) }));
    if (o.val != null) {
      var v = el('span', { class: 'rail__val', text: o.val });
      if (o.state) v.dataset.state = o.state;
      b.appendChild(v);
    }
    if (o.label) b.appendChild(el('span', { class: 'rail__label', text: o.label }));
    if (o.off) b.dataset.off = 'true';
    b.addEventListener('click', o.run);
    return b;
  }

  /** «від 01.01.26, 09:00» -> «01.01.26», «24 хв тому» -> «24 хв». */
  function ageShort(rec) {
    var a = EA.report.ageWords(stampOf(rec));
    return !a ? '–' : a.replace(/^від /, '').replace(/ тому$/, '').split(',')[0];
  }

  function renderRails() {
    if (!$('#leftRail') || !S.settings) return;
    renderLeftRail();
    renderRightRail();
  }

  function renderLeftRail() {
    var rail = $('#leftRail');
    keepFocus(rail, function () {
      ui.clear(rail);
      if (!leftFolded()) return;
      var openAnd = function (mode, sel) {
        return function () { setPane(mode); foldLeft(false, true); focusOn(sel); };
      };
      rail.appendChild(railItem({ icon: 'chevron', say: 'Розгорнути ліву панель', cls: 'rail__item--fold',
        run: function () { foldLeft(false); } }));
      rail.appendChild(railItem({ icon: 'plus', label: 'Додати', say: 'Додати дані',
        run: openAnd('situation', '#addDrop textarea') }));
      rail.appendChild(railItem({ icon: 'target', val: S.settings.radius + ' м', label: 'радіус',
        say: 'Радіус перевірки: ' + S.settings.radius + ' м', run: openAnd('situation', '#radiusNum') }));
      ROW_ORDER.forEach(function (key) {
        var sets = heldSets(key);
        rail.appendChild(railItem({ type: key, off: rowSkipped(key),
          val: sets.length ? String(rowCount(key)) : '–',
          label: rowSkipped(key) ? 'не перевір.' : rowHidden(key) ? 'сховано' : sets.length ? ageShort(sets[0]) : 'немає',
          say: rowTitle(key) + ': ' + rowState(key),
          run: openAnd('situation', '.data-row[data-kind="' + key + '"] button') }));
      });
      var rts = S.settings.routes || [];
      var hits = EA.matcher.markersOf(((S.matchResult || {}).byPoi || [])
        .filter(function (e) { return e.poi.__route; })).total;
      rail.appendChild(railItem({ icon: 'route', val: String(rts.length), label: 'маркерів ' + hits,
        cls: 'rail__item--last',
        say: 'Маршрути: ' + rts.length + ', маркерів поруч ' + hits, run: openAnd('routes', '#tabRoutes') }));
    });
  }

  function renderRightRail() {
    var rail = $('#rightRail');
    keepFocus(rail, function () {
      ui.clear(rail);
      if (!rightFolded()) return;
      var r = whyNotJudged() ? null : S.matchResult;
      rail.appendChild(railItem({ icon: 'chevron-left', say: 'Розгорнути праву панель', cls: 'rail__item--fold',
        run: function () { foldRight(false); } }));
      rail.appendChild(railItem({ icon: 'alert', val: r ? String(r.threatened) : '–',
        state: r ? (r.threatened ? 'danger' : 'ok') : null,
        label: r ? 'із ' + r.poiCount : 'не оцінено',
        say: r ? 'Під загрозою ' + r.threatened + ' із ' + r.poiCount : 'Загрози: ' + whyNotJudged(),
        run: function () { setFilter(null); foldRight(false); } }));
      if (r) {
        var groups = {};
        EA.report.threatGroups(r, { anon: anonOn() }).forEach(function (g) { groups[g.type] = g; });
        loadedCats().forEach(function (t) {
          var g = groups[t], near = g && !anonOn() ? distWords(g.nearest) : '';
          rail.appendChild(railItem({ type: t, val: String(g ? g.count : 0),
            state: g ? 'danger' : 'ok', label: near || 'маркерів',
            say: C.CATEGORIES[t].label + ': маркерів поруч ' + (g ? g.count : 0) +
                 (near ? ', найближчий – ' + near : ''),
            run: function () { setFilter(t); foldRight(false); } }));
        });
      }
      rail.appendChild(railItem({ icon: 'table', label: 'Таблиця', say: 'Уся таблиця', cls: 'rail__item--last',
        run: function () { $('#btnTable').click(); } }));
      rail.appendChild(railItem({ icon: 'report', label: 'Доповідь', say: 'Скласти доповідь',
        cls: 'rail__item--main', run: openBriefDialog }));
    });
  }

  /**
   * Перемалювати й повернути фокус і прокрутку.
   *
   * Списки перебудовуються на кожен рух радіуса, і без цього той, хто йде
   * ними з клавіатури, щоразу опинявся б на початку сторінки.
   */
  function keepFocus(host, draw) {
    var top = host.scrollTop, at = document.activeElement;
    var inside = at && at !== host && host.contains(at);
    var mark = inside ? at.dataset.key || at.getAttribute('aria-label') || at.textContent : null;
    draw();
    host.scrollTop = top;
    if (!inside) return;
    var same = $$('button, input, select, summary, a', host).filter(function (n) {
      return (n.dataset.key || n.getAttribute('aria-label') || n.textContent) === mark;
    })[0];
    if (same) same.focus({ preventScroll: true });
    else if (host.tabIndex === -1 && host.isConnected) host.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------ *
   * Екран до 860 px: вкладки й шторка
   *
   * Унизу три вкладки. Поверх мапи, над вкладками, лежить шторка: панель
   * маршруту, «Додати дані», «Дані й шари» або картка. Мапа під нею не
   * стискається, а вид рахується для тієї частини, яку видно (`setInsets`).
   * Стан - погляд, а не налаштування: живе в памʼяті сторінки.
   * ------------------------------------------------------------------ */
  var shownPane = 'map';        // 'map' | 'routes' | 'threats'
  var sheet = null;             // у вкладці «Мапа»: 'add' | 'data' | null
  var sheetFull = false;
  var lastAdded = null;         // точки останнього імпорту - для «Показати на мапі»

  function narrow() { return innerWidth <= 860; }

  function showPane(which) {
    shownPane = which === 'threats' || which === 'routes' ? which : 'map';
    sheet = null;
    sheetFull = false;
    if (narrow()) {
      ui.map.closePopup();
      var mode = shownPane === 'routes' ? 'routes' : 'situation';
      if (paneMode !== mode) setPane(mode);
    }
    closeTable(true);
    frame();
    /* Leaflet рахує вид із виміряної коробки контейнера, а схована
       мапа не має розміру зовсім. */
    if (shownPane !== 'threats') setTimeout(ui.map.invalidate, 60);
  }

  /** Відкрити «Додати дані» або «Дані й шари»; null - закрити. */
  function openSheet(kind) {
    if (kind && shownPane !== 'map') showPane('map');
    var was = sheet;
    if (kind) ui.map.closePopup();
    sheet = kind || null;
    sheetFull = false;
    frame();
    if (kind) focusOn('#sheetBar .sheet__title');
    else if (was) focusOn(was === 'add' ? '#btnSheetAdd' : '#btnSheet');
  }

  function setFull(on) {
    if (sheetFull === !!on) return;
    sheetFull = !!on;
    if (paneMode === 'routes') ui.routes.render();
    frame();
  }

  /** Поставити екран у відповідність до стану. */
  function frame() {
    var ws = $('#workspace'), n = narrow();
    ws.dataset.pane = shownPane;
    $$('.pane-tabs__tab').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.pane === shownPane));
    });
    var kind = !n ? null : shownPane === 'routes' ? 'routes' : shownPane === 'map' ? sheet : null;
    if (kind) ws.dataset.sheet = kind; else delete ws.dataset.sheet;
    if (kind && sheetFull) ws.dataset.full = ''; else delete ws.dataset.full;
    if (cardOpen) ws.dataset.card = ''; else delete ws.dataset.card;
    if (kind !== 'routes') renderSheet(kind);
    syncInsets();
  }

  /** Шапка й низ шторок «Додати дані» та «Дані й шари». */
  function renderSheet(kind) {
    var bar = $('#sheetBar'), foot = $('#sheetFoot');
    ui.clear(bar);
    ui.clear(foot);
    if (!kind) return;
    var x = el('button', { class: 'btn btn--icon btn--bare', type: 'button', title: 'Закрити',
                           'aria-label': 'Закрити', html: ui.icon('close') });
    x.addEventListener('click', function () { openSheet(null); });
    bar.appendChild(el('h2', { class: 'sheet__title', tabindex: '-1',
                               text: kind === 'add' ? 'Додати дані' : 'Дані й шари' }));
    bar.appendChild(x);
    var go;
    if (kind === 'data') {
      go = el('button', { class: 'btn btn--primary btn--lg btn--block', type: 'button' }, [
        el('span', { html: ui.icon('plus') }), el('span', { text: 'Додати дані' })]);
      go.addEventListener('click', function () { openSheet('add'); });
    } else if (lastAdded) {
      go = el('button', { class: 'btn btn--primary btn--lg btn--block', type: 'button', text: 'Показати на мапі' });
      go.addEventListener('click', function () {
        var pts = lastAdded;
        openSheet(null);
        ui.map.fitPoints(pts);
      });
    }
    if (go) foot.appendChild(go);
  }

  /** Яку частину мапи зараз видно. */
  function syncInsets() {
    var root = document.documentElement.style;
    if (!narrow()) {
      ui.map.setInsets({});
      root.removeProperty('--map-cover');
      root.removeProperty('--map-cover-side');
      return;
    }
    var box = $('#map').getBoundingClientRect();
    if (!box.height) return;
    var over = cardOpen ? $('#cardSheet') : $('#workspace').dataset.sheet ? $('#sidebar') : $('#mapMobile');
    var r = over.getBoundingClientRect(), o = { t: 0, r: 0, b: 0 };
    if (r.height) {
      if (r.left > box.left + 40 && r.height > box.height * 0.8) o.r = Math.max(0, box.right - r.left);
      else o.b = Math.max(0, box.bottom - r.top);
    }
    var bar = $('#coordGo').getBoundingClientRect();
    if (bar.height) o.t = Math.max(0, bar.bottom - box.top);
    ui.map.setInsets(o);
    root.setProperty('--map-cover', o.b + 'px');
    root.setProperty('--map-cover-side', o.r + 'px');
  }

  /* ---- Картка-шторка -------------------------------------------------- *
   * До 860 px картки з мапи відкриваються тут: спливне вікно на телефоні
   * ховало верх під поле координати, а правий край - під зум.
   * --------------------------------------------------------------------- */
  var cardOpen = null;          // { node, onClose, from }

  var cardHost = {
    active: narrow,
    open: function (node, onClose) {
      cardHost.close(true);
      var host = $('#cardSheet');
      cardOpen = { node: node, onClose: onClose, from: document.activeElement };
      host.appendChild(el('div', { class: 'sheet__grip', 'aria-hidden': 'true' }));
      if (!node.querySelector('.cross-card__head')) {
        var x = el('button', { class: 'btn btn--icon btn--bare card-sheet__x', type: 'button',
                               title: 'Закрити', 'aria-label': 'Закрити', html: ui.icon('close') });
        x.addEventListener('click', function () { ui.map.closePopup(); });
        host.appendChild(x);
      }
      host.appendChild(node);
      host.hidden = false;
      host.scrollTop = 0;
      if (shownPane === 'threats') { shownPane = 'map'; setTimeout(ui.map.invalidate, 60); }
      sheet = null;
      frame();
      var t = node.querySelector('.cross-card__title, .popup__title, .probe__title');
      if (t) {
        if (t.tagName !== 'BUTTON') t.tabIndex = -1;
        t.focus({ preventScroll: true });
      }
    },
    close: function (quiet) {
      if (!cardOpen) return false;
      var was = cardOpen, host = $('#cardSheet');
      var inside = host.contains(document.activeElement) || document.activeElement === document.body;
      cardOpen = null;
      ui.clear(host);
      host.hidden = true;
      if (was.onClose) was.onClose();
      frame();
      if (!quiet && inside) backTo(was.from);
      return true;
    },
    update: syncInsets
  };

  /** Фокус назад на те, чим відкрили; панель могла вже перемалюватися. */
  function backTo(node) {
    if (!node || node === document.body) return;
    var to = node.isConnected ? node : null;
    if (!to && node.dataset && node.dataset.key) {
      to = document.querySelector('[data-key="' + CSS.escape(node.dataset.key) + '"]');
    }
    if (to) to.focus({ preventScroll: true });
  }

  /**
   * Один крок назад: Esc і кнопка «Назад» телефона роблять те саме.
   * `true` - було що закрити.
   */
  function stepBack() {
    if (ui.closeTopModal()) return true;
    if (closeSettings()) return true;
    if (closeTable()) return true;
    if (ui.routes.exitModes()) return true;
    if (sheet) { openSheet(null); return true; }
    return false;
  }
  function canStepBack() {
    return !!(document.querySelector('.modal-backdrop') || settingsAt || tableTab ||
              cardOpen || sheet || ui.routes.canExit());
  }

  /* «Назад» телефона: доки є що закривати, в історії браузера лежить один
     запис, і натиск з'їдає його, а не сторінку. */
  var guarded = false;
  function guardBack() {
    if (guarded || !narrow() || !canStepBack()) return;
    guarded = true;
    root.history.pushState({ ea: 1 }, '');
  }
  function bindBack() {
    document.addEventListener('click', function () { setTimeout(guardBack, 0); });
    window.addEventListener('popstate', function () {
      if (!guarded) return;
      guarded = false;
      if (narrow() && stepBack()) setTimeout(guardBack, 0);
      else root.history.back();
    });
  }

  /** Потягнути за ручку: вгору - на весь екран, вниз - згорнути чи закрити. */
  function bindGrip(host) {
    var from = null;
    host.addEventListener('pointerdown', function (ev) {
      if (!ev.target.closest('.sheet__grip, .sheet__bar, .cross-card__head') ||
          ev.target.closest('button, input')) return;
      from = ev.clientY;
      host.setPointerCapture(ev.pointerId);
    });
    host.addEventListener('pointerup', function (ev) {
      if (from == null) return;
      var d = ev.clientY - from;
      from = null;
      if (Math.abs(d) < 30) return;
      if (host.id === 'cardSheet') { if (d > 0) ui.map.closePopup(); }
      else if (shownPane === 'routes') { if (ui.routes.canFull()) setFull(d < 0); }
      else if (d > 0 && !sheetFull) openSheet(null);
      else setFull(d < 0);
    });
    host.addEventListener('pointercancel', function () { from = null; });
  }

  /**
   * Загроза на телефоні: картка під мапою, стрілками - до наступної.
   * Порядок - від найближчої, а в анонімній формі за назвою.
   */
  function threatCard(key) {
    var anon = anonOn(), all = [];
    EA.report.threatGroups(S.matchResult, { sources: sourceInfo(), type: threatFilter, anon: anon })
      .forEach(function (g) {
        g.rows.forEach(function (r) { all.push({ row: r, type: g.type, key: g.type + '|' + r.key }); });
      });
    var close = function (r) { return r.inside || r.crossing ? -1 : r.dist; };
    all.sort(function (a, b) {
      return anon ? EA.report.cmpName(a.row.name, b.row.name) : close(a.row) - close(b.row);
    });
    if (!all.length) return;
    /* Список «за моїми точками» групи не називає: тоді береться найближчий
       збіг цього обʼєкта. */
    var i = all.findIndex(function (x) { return x.key === key; });
    if (i < 0) i = Math.max(0, all.findIndex(function (x) { return '|' + x.row.key === key; }));
    var it = all[i], row = it.row, mark = threatMark(row);
    var entry = (S.matchResult.byPoi || []).filter(function (e) {
      return e.poi.name === row.name && e.poi.lat === row.lat && e.poi.lon === row.lon; })[0];
    var enemy = entry && entry.matches.filter(function (m) { return m.type === it.type; })[0];
    var cat = row.cats[0];

    var box = el('div', { class: 'threat-card' });
    box.appendChild(el('div', { class: 'threat-card__head' }, [
      el('h2', { class: 'popup__title', text: row.name || 'без назви' }),
      anon ? null : el('span', { class: 'threat-card__mark', text: mark.text })]));
    box.appendChild(el('p', { class: 'popup__sub', text: C.CATEGORIES[it.type].label + ', ' +
      (row.settlement || 'н.п. не вказано') }));
    var dl = el('dl', { class: 'popup__list' });
    [popupRow('Обʼєкт ворога', enemy && enemy.point.name),
     anon ? null : popupRow('Координата', geo.formatAll(row.lat, row.lon, S.settings)[S.settings.displaySystem || 'mgrs']),
     popupRow('Джерело', [cat && cat.source, cat && cat.dataAt].filter(Boolean).join(', '))]
      .forEach(function (n) { if (n) dl.appendChild(n); });
    box.appendChild(dl);

    var step = function (by, icon, label) {
      var b = el('button', { class: 'btn btn--icon', type: 'button', 'data-key': 'threat' + by,
                             title: label, 'aria-label': label, html: ui.icon(icon) });
      if (!all[i + by]) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', function () {
        if (!all[i + by]) return;
        threatCard(all[i + by].key);
        focusOn('#cardSheet [data-key="threat' + by + '"]');
      });
      return b;
    };
    var cp = el('button', { class: 'btn btn--primary', type: 'button' }, [
      el('span', { html: ui.icon('copy') }), el('span', { text: 'Скопіювати' })]);
    cp.addEventListener('click', function () {
      copyMessage(demoTag(row.message({ anon: anonOn(), radius: S.settings.radius })));
    });
    box.appendChild(el('div', { class: 'threat-card__acts' }, [
      step(-1, 'chevron-left', 'Попередня загроза'), cp, step(1, 'chevron', 'Наступна загроза')]));
    box.appendChild(el('p', { class: 'threat-card__no', role: 'status',
      text: (i + 1) + ' із ' + all.length + (anon ? '' : ', від найближчої') }));
    if (entry && (entry.poi.__route || EA.routes.isLine(entry.poi))) {
      var to = el('button', { class: 'link-btn', type: 'button', text: 'Відкрити в маршрутах' });
      to.addEventListener('click', function () { openInRoutes(entry.poi); });
      box.appendChild(to);
    }
    var at = row.at || { lat: row.lat, lon: row.lon };
    cardHost.open(box);
    ui.map.invalidate();
    ui.map.focusMatch(at.lat, at.lon, row.dist);
  }

  function bindTabs() {
    $$('.tabs__tab').forEach(function (b) {
      b.addEventListener('click', function () { setPane(b.dataset.mode); });
    });
    $$('.pane-tabs__tab').forEach(function (b) {
      b.addEventListener('click', function () { showPane(b.dataset.pane); });
    });
  }

  function bindFrame() {
    $('#btnTheme').addEventListener('click', toggleTheme);
    $('#btnEndDemo').addEventListener('click', hideDemo);
    $('#btnSettings').addEventListener('click', function () {
      if (!closeSettings()) openSettings();
    });
    $('#btnFoldLeft').addEventListener('click', function () {
      foldLeft(true);
    });
    $('#btnFoldRight').addEventListener('click', function () { foldRight(true); });
    $('#btnSheet').addEventListener('click', function () { openSheet('data'); });
    $('#btnSheetAdd').addEventListener('click', function () { openSheet('add'); });
    ui.map.setCardHost(cardHost);
    bindBack();
    [$('#sidebar'), $('#cardSheet')].forEach(function (n) {
      bindGrip(n);
      if (typeof ResizeObserver === 'function') new ResizeObserver(syncInsets).observe(n);
    });
    $('#btnAnonOff').addEventListener('click', function () { setAnonForm(false); });
    $$('#threatGroupBy button').forEach(function (b) {
      b.addEventListener('click', function () {
        setSetting('threatGroup', b.dataset.group);
        openRow = null;
        renderThreats();
      });
    });
    /* Стрілки ходять рядками; Tab при цьому далі веде й до кнопок копіювання. */
    $('#threatList').addEventListener('keydown', function (ev) {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      var rows = $$('.threat__head, .threat-group__head', this);
      var i = rows.indexOf(document.activeElement);
      if (i < 0) return;
      ev.preventDefault();
      var next = rows[i + (ev.key === 'ArrowDown' ? 1 : -1)];
      if (next) next.focus();
    });
    var wasMid = isMid(), wasNarrow = narrow(), wasWide = innerWidth;
    window.addEventListener('resize', function () {
      if (narrow() !== wasNarrow) {
        wasNarrow = narrow();
        cardHost.close(true);
        showPane(paneMode === 'routes' ? 'routes' : 'map');
        ui.routes.modeChanged();
      } else if (wasNarrow) {
        /* Стрічка маршруту рахує позначки за шириною. Клавіатура телефона
           міняє лише висоту, і панель через неї не перебудовується. */
        if (innerWidth !== wasWide && paneMode === 'routes') ui.routes.render();
        frame();
      }
      wasWide = innerWidth;
      if (isMid() !== wasMid) { wasMid = isMid(); midOpen = false; }
      applyFolds();
    });
    applyTheme();
    applyFolds();
    frame();
  }

  function wire() {
    $('#appVersion').textContent = 'v' + C.APP_VERSION;
    renderFooter();
    buildQuickSource();

    $('#filePicker').addEventListener('change', function (ev) {
      var f = ev.target.files && ev.target.files[0];
      /* Без категорії файл йде звичайним шляхом зони додавання: назва
         каже сама, а мовчить - питаємо. */
      if (f) handleFile(f, pendingCategory || 'auto');
    });

    bindFrame();
    bindFileDrop();
    bindTabs();
    /* Одна кнопка на два стани колонки: поки йде порівняння, вона його й
       завершує: друга кнопка поруч означала б два виходи з одного стану. */
    $('#btnTable').addEventListener('click', function () {
      openTable(this.dataset.mode === 'diff' ? 'diff' : 'matches');
    });
    $('#btnEndDiff').addEventListener('click', function () { clearDiff(); });
    $('#btnReport').addEventListener('click', openBriefDialog);
    /* Маршрут змінився - числа перераховуються, але доповідей НЕ стає.
       Ведення маршруту - це десятки кліків підряд, і доповідь на кожен
       означала б стопку, що перескладається під рукою: оператор ставить
       наступну точку, а стрічка стрибає на початок із новим повідомленням
       про те, чого він ще не доробив. Доповідь складається там, де її
       просять: на імпорті даних ворога й на кнопці «Перевірити».
       `runMatching(false)` при цьому лишає числа чесними - шапка, шухляда
       й картки категорій показують стан після правки, а доповідь, яка вже
       на екрані, переписується на місці, бо вона твердження про поточний
       стан. */
    /* Згорнута група не має ховати перетин, який щойно приніс імпорт. */
    EA.bus.on('source-done', function (p) {
      if (p && p.ok && p.points) {
        lastAdded = p.points;
        if (narrow()) frame();
        ui.map.showAdded(p.points);
      }
      if (!p || !p.ok || !S.matchResult) return;
      /* Загрози показують те, що щойно дали: додали планові цілі - видно
         саме їх. Власні точки стосуються всіх категорій. */
      if (p.category) {
        delete closedGroups[p.category];
        setFilter(CATS.indexOf(p.category) >= 0 ? p.category : null);
      }
      EA.report.threatGroups(S.matchResult, {}).forEach(function (g) {
        if (closedGroups[g.type] && (g.nearest.inside || g.nearest.dist < 1)) {
          delete closedGroups[g.type];
          renderThreats();
        }
      });
    });
    EA.bus.on('routes-drawn', refreshState);
    EA.bus.on('map-wanted', function () { ui.routes.leaveAsk(); });
    EA.bus.on('routes-changed', function () { runMatching(false); });
    /* One button, two jobs, decided by the state it is showing. */
    $('#btnVaultAction').addEventListener('click', function () {
      if (vaultEnabled()) lockNow(false);
      else openVaultSetup();
    });

    EA.bus.on('open-sidebar', function () {
      if (narrow()) openSheet('data'); else foldLeft(false, true);
    });

    /* The radius has to react while the slider is being dragged and while the
       number is being typed – waiting for `change` (release / blur) makes the
       control feel dead and leaves the figures on screen contradicting the
       value in the box. Recomputation is debounced; persistence is debounced
       separately and never blocks the redraw. */
    var rr = $('#radiusRange'), rn = $('#radiusNum');
    var radiusRecalc = null, radiusSave = null;
    function setRadius(v, live) {
      var raw = parseFloat(v);
      if (!isFinite(raw)) {
        if (live) return;           // mid-typing (empty field): leave it alone
        raw = C.DEFAULTS.radius;
      }
      var x = Math.max(C.LIMITS.radius[0], Math.min(C.LIMITS.radius[1], Math.round(raw)));
      if (rr.value !== String(x)) rr.value = String(x);
      if (!live || document.activeElement !== rn) rn.value = String(x);
      if (S.settings.radius === x) return;

      S.settings.radius = x;        // in-memory first: the UI must not wait on IO
      clearTimeout(radiusRecalc);
      radiusRecalc = setTimeout(function () { runMatching(false); }, 90);
      clearTimeout(radiusSave);
      radiusSave = setTimeout(function () {
        store.saveSetting('radius', x).catch(function (err) {
          fail('Не вдалося зберегти радіус зіставлення', err);
        });
      }, 400);
    }
    rr.addEventListener('input', function () { setRadius(rr.value, true); });
    rr.addEventListener('change', function () { setRadius(rr.value, false); });
    rn.addEventListener('input', function () { setRadius(rn.value, true); });
    rn.addEventListener('change', function () { setRadius(rn.value, false); });
    rn.addEventListener('blur', function () { setRadius(rn.value, false); });

    $('#privacyBadge').addEventListener('click', privacyDialog);

    ui.clearable($('#coordGoInput'), { validate: function (v) { return coordIsWhole(v) || isPlace(v); } });
    wirePlaces();
    $('#coordGoInput').addEventListener('input', function () { coordError(''); });
    $('#coordGoInput').addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' || !this.value || ev.defaultPrevented) return;
      ev.stopPropagation();
      this.value = '';
      this.dispatchEvent(new Event('input', { bubbles: true }));
    });
    $('#coordGo').addEventListener('submit', function (ev) {
      ev.preventDefault();
      goToCoord();
    });

    EA.bus.on('match-click', function (p) { openThreatOf(p.poi, p.match.type); });
    EA.bus.on('focus-point', function (p) { ui.map.focus(p.lat, p.lon, 16); });
    EA.bus.on('warning', function (msg) { ui.toast.simple('warn', 'Увага', msg); });
    // Which tiles this browser has already shown, so a frozen cache survives
    // a restart. Tile numbers only; nothing about your points is written here.
    EA.bus.on('tiles-seen', function (p) {
      S.settings.tileIndex = p.keys;
      store.saveSetting('tileIndex', p.keys).catch(function (err) {
        console.warn('[EA] індекс тайлів не збережено:', err);
      });
    });
    EA.bus.on('diff-click', function (p) { diffToast(p.point, p.kind); });

    /* ---------------------------------------------------------------- *
     * Перехоплення F12 і контекстного меню
     *
     * Це барʼєр від випадкового натиску, і нічого більше. Сторінка не може
     * заборонити інструменти розробника: лишається меню браузера, окреме
     * вікно, запуск із ключем. Тому перехоплення вимикається в
     * налаштуваннях, а повідомлення при першому спрацюванні каже, чим воно
     * є насправді - щоб ніхто не будував на ньому розрахунків.
     * ---------------------------------------------------------------- */
    var devKeysExplained = false;

    function devKeysOn() { return S.settings.blockDevKeys !== false; }

    function isDevCombo(ev) {
      if (ev.key === 'F12') return true;
      var k = (ev.key || '').toLowerCase();
      var mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.shiftKey && (k === 'i' || k === 'j' || k === 'c')) return true;
      if (mod && !ev.shiftKey && k === 'u') return true;   // перегляд джерела
      return false;
    }

    function explainDevKeys() {
      if (devKeysExplained) return;
      devKeysExplained = true;
      ui.toast.simple('info', 'Інструменти розробника',
        'Натиск перехоплено. Це барʼєр від випадкового відкриття, а не захист: ' +
        'справжній захист – шифрування й замок. Вимкнути перехоплення можна в ' +
        'налаштуваннях.');
    }

    document.addEventListener('keydown', function (ev) {
      if (!devKeysOn() || !isDevCombo(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      explainDevKeys();
    }, true);

    document.addEventListener('contextmenu', function (ev) {
      if (!devKeysOn()) return;
      /* У полях введення меню лишається: там воно потрібне для вставки, і
         відбирати його означало б заважати роботі заради видимості. */
      var t = ev.target;
      if (t && (/^(INPUT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable)) return;
      ev.preventDefault();
      explainDevKeys();
    });

    // Hotkeys
    document.addEventListener('keydown', function (ev) {
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName);
      if (ev.key === 'Escape') {
        if (narrow()) { if (!stepBack()) ui.toast.clearAll(); return; }
        if (ui.closeTopModal()) return;
        if (closeSettings()) return;
        /* Режим постановки на мапі - теж стан, з якого треба вміти вийти,
           і він стоїть одразу за діалогом: доки він увімкнений, клік по
           мапі означає не те, що звичайно. */
        if (ui.routes && ui.routes.exitModes && ui.routes.exitModes()) return;
        if (closeTable()) return;
        if (ui.map.closePopup()) return;
        if (openRow) {
          var was = 'row:' + openRow;
          openRow = null;
          renderThreats();
          var back = $$('#threatList .threat__head').filter(function (n) { return n.dataset.key === was; })[0];
          if (back) back.focus();
          return;
        }
        if (isMid() && midOpen) { foldLeft(true); return; }
        ui.toast.clearAll();
        return;
      }
      if (!ev.ctrlKey && !ev.metaKey) return;
      if (typing && ev.key.toLowerCase() !== 'o') return;
      var k = ev.key.toLowerCase();
      /* Ctrl+F, Ctrl+D і Ctrl+O повернуто браузеру. Пошук по сторінці,
         закладка й відкриття файла - це те, чого людина чекає від браузера
         скрізь, і застосунок, який їх перехоплює, забирає звичні дії заради
         власних, які мають свої місця на екрані. */
      if (k === 'e') { ev.preventDefault(); openBriefDialog(); }
      else if (k === 'b') {
        /* Фокус на перший рядок загроз: саме туди дивиться той, хто щойно
           щось додав. */
        ev.preventDefault();
        var first = $('#threatList').querySelector('.threat__head') ||
                    $('#threatList').querySelector('button');
        (first || $('#threatList')).focus();
      }
    });

    window.addEventListener('error', function (ev) {
      console.error('[EA] необроблена помилка:', ev.error || ev.message);
    });
    window.addEventListener('unhandledrejection', function (ev) {
      var err = ev.reason instanceof Error ? ev.reason : new Error(String(ev.reason));
      fail('Дія не завершилася', err,
           'Перезавантажте сторінку; збережені дані лишаться. Подробиці – за кнопкою «Подробиці».');
    });
  }

  /* ================================================================== *
   * Boot
   * ================================================================== */
  function boot() {
    ui.hydrateIcons(document);
    try {
      store.open();
    } catch (err) {
      fail('Сховище недоступне', err);
    }
    store.loadSettings().then(function (s) {
      S.settings = s;
      applyTheme();
      applyPrivacyBadge();
      // The index must be in place before the map draws its first tile:
      // in frozen mode it decides which tiles may be requested at all.
      ui.map.loadTileIndex(S.settings.tileIndex);
      ui.map.init(S.settings);
      ui.map.setPopupBuilder(buildPointPopup);
      ui.map.setClusterMinVisible(S.settings.clusterMinVisible);
      ui.map.setClusterEnabled(S.settings.clusterEnabled);
      applyMapLayers();
      wire();
      /* Розділ маршрутів читає ті самі налаштування, тож він піднімається
         після того, як вони завантажені, і до першого зіставлення. */
      ui.routes.init();
      syncControls();
      ui.hydrateIcons(document);
      /* A sealed base is not read until the passphrase is in: reloadAll()
         would otherwise fail on every record, and a wall of errors is a worse
         answer than one honest screen. */
      if (S.settings.vault) {
        EA.vault.adopt(S.settings.vault);
        showLockScreen('Дані в цьому браузері зашифровано. Введіть фразу, щоб їх відкрити.');
        return null;
      }
      /* База, написана до того, як точки інтересу стали наборами, тримає їх
         в окремому сховищі. Переносимо раз і назавжди: власні точки не
         повинні зникнути від оновлення застосунку. */
      return store.migratePoi().then(reloadAll);
    }).then(function () {
      if (S.settings.vault && !EA.vault.isUnlocked()) return;
      runMatching(false);
      ui.routes.layAll();
      warmPlaces();
      if (!S.settings.privacyAccepted) showFirstRun();
      if (!ui.map.fitAll()) ui.map.renderPoints();
    }).catch(function (err) {
      /* Sealed records with no passphrase configured: the settings were wiped
         while the data stayed. One screen asking for the phrase is a better
         answer than a wall of read errors, and «Забув фразу» clears the base. */
      if (err && /зашифроване й замкнене/.test(err.message || '')) {
        showLockScreen('Записи в базі зашифровано, а налаштувань шифрування не знайдено. ' +
                       'Введіть фразу від цих даних.');
        return;
      }
      // Even if persistence is unavailable the app must still open and work
      // in memory, so the map is brought up regardless.
      fail('Ініціалізація завершилась з помилкою', err);
      try {
        if (!ui.map.instance) {
          applyTheme();
          ui.map.init(S.settings);
          ui.map.setPopupBuilder(buildPointPopup);
          wire();
          syncControls();
          ui.hydrateIcons(document);
          refreshState();
          if (!S.settings.privacyAccepted) showFirstRun();
        }
      } catch (err2) {
        console.error('[EA] аварійна ініціалізація теж не вдалася:', err2);
      }
    });
  }

  /* `importFile` is the same entry point the file picker uses, exposed so an
     import can be driven without the native dialog (drag-and-drop, automation). */
  ui.app = {
    boot: boot,
    importFile: handleFile,
    runMatching: runMatching,
    runDiff: runDiff,
    reloadAll: reloadAll,
    openTable: openTable,
    openBriefDialog: openBriefDialog,
    openSettings: openSettings, openPoiEditor: openPoiEditor
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
