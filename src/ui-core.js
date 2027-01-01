/* =============================================================================
 * EA.ui core – DOM helpers, inline SVG icon set, event bus, toasts, modals.
 * All icons are inline SVG: the app must not request a single image.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});
  var C = EA.CONST, geo = EA.geo;
  var ui = EA.ui || (EA.ui = {});

  /* ---------------------------------------------------------------- *
   * Event bus – the only cross-module channel.
   * ---------------------------------------------------------------- */
  var handlers = {};
  EA.bus = {
    on: function (evt, fn) { (handlers[evt] || (handlers[evt] = [])).push(fn); },
    emit: function (evt, payload) {
      var list = handlers[evt] || [];
      for (var i = 0; i < list.length; i++) {
        try { list[i](payload); }
        catch (err) { console.error('[EA] обробник події "' + evt + '" впав:', err); }
      }
    }
  };

  /* ---------------------------------------------------------------- *
   * DOM helpers
   * ---------------------------------------------------------------- */
  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  /* Every field needs an id: a label points at it, and a browser without one
     cannot tell one field from another. Most fields here are built in code and
     have nothing to name them after, so they get a number. */
  var FIELD_TAGS = { input: 1, select: 1, textarea: 1 };
  var fieldSeq = 0;
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') n.className = v;
        /* cssText, not setAttribute('style', …): a style attribute is inline
           CSS and the policy no longer allows it, while the CSSOM path is not
           inline at all. Same result on screen, one fewer thing the policy has
           to permit. */
        else if (k === 'style') n.style.cssText = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'html') n.innerHTML = v;
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'dataset') Object.keys(v).forEach(function (d) { n.dataset[d] = v[d]; });
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    if (FIELD_TAGS[tag] && !n.id && !n.name) n.id = 'ea-f' + (++fieldSeq);
    (children || []).forEach(function (c) {
      if (c == null) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    /* Кнопка з самим значком: назву, яку чує читач екрана, має бачити й той,
       хто навів курсор. */
    if (tag === 'button' && !n.title && !n.textContent.trim() && attrs && attrs['aria-label']) {
      n.title = attrs['aria-label'];
    }
    return n;
  }
  /* A caption and the field it belongs to. Written together because apart they
     drift: a label that points at nothing is worse than no label - the pointer
     says the pair exists. */
  function field(caption, control, opts) {
    var o = opts || {};
    var lab = el('label', { class: o.labelClass, text: caption });
    /* The caller may hand over a wrapper (a field with a clear button is one),
       and a label must point at the control, not at the box around it. */
    var target = control && control.id ? control
      : (control && control.querySelector && control.querySelector('input,select,textarea'));
    if (target && target.id) lab.setAttribute('for', target.id);
    return el('div', { class: o.class ? 'field ' + o.class : 'field' },
              [lab, control].concat(o.extra || []));
  }

  /**
   * A field that can be emptied in one click, and that says whether what is
   * in it is already a whole value.
   *
   * Both halves answer the same question - "is this ready?" - which a field
   * with a format cannot answer by looking like a field. The cross removes a
   * half-typed value without selecting it first; the focus ring turns green
   * the moment the value parses, and stays the usual accent while it does not.
   * Green only on focus: a screen of green rings is a decoration, not an
   * answer.
   *
   * The input keeps its place in the DOM: the box is inserted where it stood,
   * so a caller that already appended it does not have to know about this.
   */
  function clearable(input, opts) {
    var o = opts || {};
    var clear = el('button', {
      class: 'input-box__clear', type: 'button', tabindex: '-1',
      title: 'Очистити поле', 'aria-label': 'Очистити поле',
      html: icon('close', 12)
    });
    var parent = input.parentNode, next = input.nextSibling;
    var box = el('div', { class: 'input-box' });
    box.appendChild(input);
    box.appendChild(clear);
    if (parent) parent.insertBefore(box, next);

    function refresh() {
      var v = String(input.value == null ? '' : input.value);
      box.dataset.filled = v.trim() ? '1' : '';
      if (!o.validate) return;
      /* Three states, not two: empty says nothing, half-typed is not an
         error - it is a value still being written. */
      input.dataset.valid = !v.trim() ? '' : (o.validate(v) ? 'ok' : 'partial');
    }
    input.addEventListener('input', refresh);
    input.addEventListener('change', refresh);
    clear.addEventListener('click', function () {
      input.value = '';
      refresh();
      // The same event a keystroke would raise: whoever listens sees no
      // difference between an emptied field and one deleted by hand.
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
    refresh();
    return box;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ---------------------------------------------------------------- *
   * Icons – inline SVG, currentColor, 16px grid.
   * ---------------------------------------------------------------- */
  var ICONS = {
    chevron: '<path d="M6 4l4 4-4 4"/>',
    'chevron-left': '<path d="M10 4L6 8l4 4"/>',
    grip: '<g fill="currentColor" stroke="none"><circle cx="6" cy="4" r="1"/><circle cx="10" cy="4" r="1"/><circle cx="6" cy="8" r="1"/><circle cx="10" cy="8" r="1"/><circle cx="6" cy="12" r="1"/><circle cx="10" cy="12" r="1"/></g>',
    search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.4 10.4L14 14"/>',
    bridge: '<path d="M1.5 5.5h13M3 5.5V13M13 5.5V13M3 11a5 5 0 0110 0"/>',
    move: '<path d="M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2"/>',
    undo: '<path d="M6 3L2.5 6.5 6 10M2.5 6.5H10a3.5 3.5 0 010 7H6"/>',
    redo: '<path d="M10 3l3.5 3.5L10 10M13.5 6.5H6a3.5 3.5 0 000 7h4"/>',
    calendar: '<rect x="2" y="3.5" width="12" height="10.5"/><path d="M2 7h12M5 1.5v3.5M11 1.5v3.5"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    table: '<rect x="2" y="3" width="12" height="10"/><path d="M2 6.5h12M6 3v10"/>',
    list: '<path d="M2 4h12M2 8h12M2 12h12"/>',
    map: '<path d="M1.5 4l4.3-1.5 4.4 1.5 4.3-1.5V12l-4.3 1.5L5.8 12l-4.3 1.5zM5.8 2.5V12M10.2 4v9.5"/>',
    route: '<circle cx="3.5" cy="12.5" r="1.6"/><circle cx="12.5" cy="3.5" r="1.6"/><path d="M4.7 11.3l6.6-6.6"/>',
    report: '<path d="M3.5 1.5h6l3 3v10h-9zM6 7h4M6 10h4"/>',
    download: '<path d="M8 2v8M4.5 7L8 10.5 11.5 7M2.5 13h11"/>',
    check: '<path d="M3 8.5l3.2 3.2L13 5"/>',
    alert: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.7M8 10.8v.3"/>',
    'chevron-down': '<path d="M4 6l4 4 4-4"/>',
    'chevron-up': '<path d="M4 10l4-4 4 4"/>',
    target: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1.8"/><path d="M8 .5v2M8 13.5v2M.5 8h2M13.5 8h2"/>',
    upload: '<path d="M8 11V3M5 6l3-3 3 3M2.5 11v2h11v-2"/>',
    // Sliders, not a cog with rays: the old glyph was a dot surrounded by
    // spokes, which sat next to the theme toggle looking like a second sun.
    settings: '<path d="M2 4h5.5M10.5 4H14M2 8h2.5M7.5 8H14M2 12h6.5M11.5 12H14"/>' +
              '<circle cx="9" cy="4" r="1.5"/><circle cx="6" cy="8" r="1.5"/><circle cx="10" cy="12" r="1.5"/>',
    sun: '<circle cx="8" cy="8" r="3.2"/><path d="M8 .8v2M8 13.2v2M.8 8h2M13.2 8h2M3 3l1.4 1.4M11.6 11.6L13 13M13 3l-1.4 1.4M4.4 11.6L3 13"/>',
    moon: '<path d="M13.5 9.5A6 6 0 016.5 2.5a6 6 0 107 7z"/>',
    trash: '<path d="M3 4h10M6.5 4V2.5h3V4M4.5 4l.6 9h5.8l.6-9"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 3.5h-8v8"/>',
    'lock-open': '<rect x="3" y="7" width="10" height="7" rx="1.5"/>' +
          '<path d="M5.5 7V4.3a2.5 2.5 0 014.8-1"/>',
    lock: '<rect x="3" y="7" width="10" height="7" rx="1.5"/>' +
          '<path d="M5.5 7V4.8a2.5 2.5 0 015 0V7"/>',
    /* Стрілка проти годинникової: «повернути як було». Дуга з розривом
       угорі й вістря на її початку - так само її малюють скрізь, і саме
       тому її впізнають без підпису. */
    reset: '<path d="M3 8a5 5 0 1 0 1.6-3.7"/><path d="M2.5 2.6V5.6h3"/>',
    eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/>' +
         '<circle cx="8" cy="8" r="2"/>',
    /* Перекреслене око, а не інший значок: два стани однієї кнопки
       мають бути впізнаванно тією самою кнопкою. */
    'eye-off': '<path d="M1.5 8S4 3.5 8 3.5c1 0 1.9.3 2.7.7M14.5 8s-1.2 2.2-3.3 3.4"/>' +
               '<path d="M6.6 6.6a2 2 0 0 0 2.8 2.8"/><path d="M2 2l12 12"/>',
    dots: '<circle cx="8" cy="3" r="1"/><circle cx="8" cy="8" r="1"/>' +
          '<circle cx="8" cy="13" r="1"/>'
  };
  function icon(name, size) {
    var p = ICONS[name];
    if (!p) throw new Error('Невідома іконка: ' + name);
    var s = size || 16;
    return '<svg viewBox="0 0 16 16" width="' + s + '" height="' + s + '" fill="none" ' +
      'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true">' + p + '</svg>';
  }
  /** Replace every <span data-icon="…"> in a subtree with its SVG. */
  function hydrateIcons(ctx) {
    $$('[data-icon]', ctx || document).forEach(function (n) {
      if (n.dataset.iconDone) return;
      n.innerHTML = icon(n.dataset.icon, n.dataset.iconSize ? +n.dataset.iconSize : 16);
      n.dataset.iconDone = '1';
      n.style.display = 'inline-flex';
    });
  }

  /* ---------------------------------------------------------------- *
   * Clipboard – no permissions API needed for the execCommand fallback,
   * which matters under file:// where navigator.clipboard may be absent.
   * ---------------------------------------------------------------- */
  /**
   * Копіювання, яке завжди каже, чи вийшло: `true` або `false`, і ніколи не
   * відхиляється. Доти воно резолвилося без значення, а викликачі перевіряли
   * `if (!ok)` - і вдале копіювання читалося як невдача.
   */
  function copyText(text) {
    if (root.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; })
        .catch(function (err) {
          console.warn('[EA] clipboard API відхилив запис, використовую запасний шлях:', err);
          return legacyCopy(text);
        });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    var ta = el('textarea', { style: 'position:fixed;opacity:0;pointer-events:none' });
    ta.value = text;
    /* Фокус вертається: копіювання не має виганяти з рядка того, хто йде
       переліком із клавіатури. */
    var was = document.activeElement;
    document.body.appendChild(ta);
    ta.select();
    var done = false;
    try { done = document.execCommand('copy'); } catch (err) { done = false; }
    ta.remove();
    if (was && was.focus) was.focus();
    return done;
  }
  var COPY_REFUSED = 'Браузер не дав скопіювати. Виділіть текст і натисніть Ctrl+C.';
  /** Для ланцюжків із `catch`: невдале копіювання стає помилкою з текстом. */
  function mustCopy(ok) { if (!ok) throw new Error(COPY_REFUSED); }
  /** A small "copy" button bound to a value. */
  function copyButton(getValue, label) {
    var b = el('button', {
      class: 'copy-btn', type: 'button',
      title: 'Копіювати' + (label ? ' – ' + label : ''),
      html: icon('copy', 12) + '<span></span>'
    });
    b.addEventListener('click', function (ev) {
      ev.stopPropagation();
      copyText(getValue()).then(mustCopy).then(function () {
        var s = b.querySelector('span');
        s.textContent = 'скопійовано';
        setTimeout(function () { s.textContent = ''; }, 1400);
      }).catch(function (err) {
        ui.toast.simple('err', 'Копіювання не вдалося', err.message);
      });
    });
    return b;
  }

  /* ---------------------------------------------------------------- *
   * Coordinate rendering – every point is shown in all three systems.
   * ---------------------------------------------------------------- */
  function coordBlock(lat, lon, settings) {
    var order = EA.report.systemOrder(settings.primarySystem);
    var all = geo.formatAll(lat, lon, settings);
    var wrap = el('div', { class: 'coord-block' });
    order.concat(['dms']).forEach(function (k) {
      var row = el('div', { class: 'toast__row' }, [
        el('dt', { text: EA.report.SYS_LABEL[k] }),
        el('dd', { class: 'coord', text: all[k] })
      ]);
      row.appendChild(copyButton(function () { return all[k]; }, EA.report.SYS_LABEL[k]));
      wrap.appendChild(row);
    });
    return wrap;
  }

  /* ---------------------------------------------------------------- *
   * Toasts
   * ---------------------------------------------------------------- */
  var stack = null, stackHead = null, stackWatcher = null;

  /* ---------------------------------------------------------------- *
   * Message log – the last N messages survive being dismissed, so a
   * brief that was closed by accident can be brought back instead of
   * having to re-run the analysis.
   * ---------------------------------------------------------------- */
  var LOG_LIMIT = 10;
  var log = [];
  var logSeq = 0;

  function record(entry) {
    entry.id = ++logSeq;
    entry.ts = Date.now();
    log.unshift(entry);
    while (log.length > LOG_LIMIT) log.pop();
    EA.bus.emit('log-changed', { count: log.length });
    return entry;
  }
  function logEntries() { return log.slice(); }
  function clearLog() { log = []; EA.bus.emit('log-changed', { count: 0 }); }

  function fmtTime(ms) {
    var d = new Date(ms), p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /* The header is part of the stack, not a fixture: once the last message is
     dismissed there is nothing left to head, and a bar reading "Повідомлення"
     over an empty area only covers the map. Removals happen from several
     places (close button, cap on the stack, clearAll, timeouts), so the rule is
     enforced by observing the container rather than at each call site. */
  function watchStack() {
    if (stackWatcher || typeof MutationObserver !== 'function') return;
    stackWatcher = new MutationObserver(function () {
      if (!stack || !stackHead || stackHead.parentNode !== stack) return;
      if (!stack.querySelector('.toast')) stack.removeChild(stackHead);
    });
    stackWatcher.observe(stack, { childList: true });
  }

  function ensureStack() {
    if (!stack) { stack = $('#toastStack'); watchStack(); }
    if (!stackHead) {
      stackHead = el('div', { class: 'toast-stack__head' }, [
        el('span', { class: 'eyebrow', text: 'Повідомлення' })
      ]);
      var spacer = el('div', { class: 'header__spacer' });
      var journal = el('button', { class: 'btn btn--sm btn--ghost', text: 'Журнал' });
      journal.addEventListener('click', function () { ui.toast.openLog(); });
      var collapse = el('button', { class: 'btn btn--sm btn--ghost', text: 'Згорнути всі' });
      collapse.addEventListener('click', function () { ui.toast.clearAll(); });
      stackHead.appendChild(spacer);
      stackHead.appendChild(journal);
      stackHead.appendChild(collapse);
    }
    if (stack.children.length === 0) stack.appendChild(stackHead);
    else if (stack.firstChild !== stackHead) stack.insertBefore(stackHead, stack.firstChild);
    return stack;
  }

  /* Messages clear themselves after a few seconds. The exception is a report:
     it is written to be read and copied, so it waits to be dismissed. Nothing
     is lost either way - every message stays in the journal. */
  var TOAST_TTL = 5000;

  function autoDismiss(node, o) {
    if (o.sticky) return;
    var ms = o.timeout == null ? TOAST_TTL : o.timeout;
    if (!ms) return;
    var timer = setTimeout(function () { node.remove(); }, ms);
    // Reading a message should not race a timer: hovering holds it.
    node.addEventListener('mouseenter', function () { clearTimeout(timer); });
  }

  /* `replace` keeps a message in its place while its content is rebuilt: a
     brief that follows the matching radius has to show the new numbers, and a
     message that jumped to the top of the stack on every step of the slider
     would be unreadable while it is being dragged. */
  function push(node, replace, quiet) {
    var s = ensureStack();
    if (replace && replace.isConnected && replace.parentNode === s) {
      /* Переписування на місці прокрутку НЕ чіпає: оператор читає цю саму
         доповідь, а радіус міняють, дивлячись на неї. Смикнути стрічку тут
         означало б відібрати в нього рядок, який він читає. */
      s.replaceChild(node, replace);
      return node;
    }
    s.insertBefore(node, stackHead.nextSibling);
    // Keep the stack bounded so it can never cover the map.
    var toasts = $$('.toast', s);
    while (toasts.length > 8) { s.removeChild(toasts.pop()); }
    /* Нове повідомлення стає ЗГОРИ, а стопка прокручувана. Якщо оператор
       перед тим гортав її вниз, щойно завантажений імпорт лягав над полем
       зору: на екрані не змінювалося нічого, і здавалося, що натиснуте не
       спрацювало. Тож стрічка вертається до початку й коротко підсвічує те,
       що прийшло, - інакше про появу нового доводиться здогадуватися. */
    s.scrollTop = 0;
    /* Підсвічується ОДНЕ повідомлення - те, задля якого стрічку й
       прокрутили. Коли імпорт перескладає стопку цілком, усі попередні
       йдуть `quiet`: чотири підсвічені рядки заразом не вказують ні на що,
       а саме вказати - єдине, задля чого підсвічування тут є. */
    if (quiet) return node;
    node.setAttribute('data-fresh', '1');
    setTimeout(function () { node.removeAttribute('data-fresh'); }, 1200);
    return node;
  }

  ui.toast = {
    /** Plain notification. kind: info | ok | warn | err */
    simple: function (kind, title, body, opts) {
      var o = opts || {};
      var node = el('div', { class: 'toast toast--' + kind });
      var head = el('div', { class: 'toast__head' }, [
        el('div', { class: 'toast__title', text: title })
      ]);
      /* Орган керування в самій шапці повідомлення. Потрібен там, де
         доповідь не лише розповідає, а й залежить від перемикача: читати її
         й шукати той перемикач у лівій панелі - два різні місця для однієї
         думки. У журнал він не йде: журнал зберігає текст, а не поведінку. */
      if (o.headExtra) head.appendChild(o.headExtra);
      var x = el('button', { class: 'btn btn--icon btn--sm', title: 'Закрити', html: icon('close', 14) });
      x.addEventListener('click', function () { node.remove(); });
      head.appendChild(x);
      node.appendChild(head);
      if (body) {
        node.appendChild(el('div', {
          class: 'toast__body' + (o.copyText ? ' toast__body--report' : ''), text: body
        }));
      }
      if (o.details && o.details.length) {
        var d = el('details');
        if (o.detailsOpen) d.setAttribute('open', '');
        d.appendChild(el('summary', { text: o.detailsLabel || ('Подробиці (' + o.details.length + ')') }));
        var ul = el('ul');
        /* A row is either a line of text or a line you can act on: the brief
           lists points of interest, and each of them is a place on the map and
           a message to its unit. Strings stay strings, so every other caller
           is unaffected. */
        o.details.slice(0, 200).forEach(function (t) {
          if (t && typeof t === 'object') {
            var btn = el('button', { class: 'toast__pick', type: 'button',
                                     text: t.text, title: t.title || '' });
            btn.addEventListener('click', function () { t.onClick(btn); });
            ul.appendChild(el('li', { class: 'toast__pick-item' }, [btn]));
          } else {
            ul.appendChild(el('li', { text: t }));
          }
        });
        if (o.details.length > 200) ul.appendChild(el('li', { text: '…та ще ' + (o.details.length - 200) }));
        d.appendChild(ul);
        node.appendChild(d);
      }
      var actions = (o.actions || []).slice();
      // A message carrying `copyText` gets a copy button of its own, so the
      // text can be lifted straight into a report without re-typing it.
      if (o.copyText) {
        actions.unshift({
          label: 'Копіювати',
          primary: true,
          onClick: function (n) {
            /* Resolved at click time: a brief that can be switched to its
               anonymous form must copy what is on screen now, not what it
               said when the message appeared. */
            copyText(typeof o.copyText === 'function' ? o.copyText() : o.copyText).then(mustCopy).then(function () {
              var b = n.querySelector('.toast__actions .btn');
              if (!b) return;
              var was = b.textContent;
              b.textContent = 'Скопійовано';
              setTimeout(function () { b.textContent = was; }, 1500);
            }).catch(function (err) {
              ui.toast.simple('err', 'Копіювання не вдалося', err.message, { log: false });
            });
          }
        });
      }
      if (actions.length) {
        var bar = el('div', { class: 'toast__actions' });
        actions.forEach(function (a) {
          var b = el('button', { class: 'btn btn--sm' + (a.primary ? ' btn--primary' : ''), text: a.label });
          b.addEventListener('click', function () {
            try { a.onClick(node); } catch (err) {
              ui.toast.simple('err', 'Дія не виконалась', err.message, { log: false });
            }
          });
          bar.appendChild(b);
        });
        node.appendChild(bar);
      }
      push(node, o.replace, o.quiet);
      if (o.log !== false) {
        /* The journal keeps text, not behaviour: a replayed row cannot lead
           anywhere, so rows are written down as their labels. */
        var logDetails = (o.details || []).map(function (t) {
          return (t && typeof t === 'object') ? t.text : t;
        });
        record({ kind: kind, title: title, body: body || null,
                 details: logDetails.length ? logDetails : null,
                 detailsLabel: o.detailsLabel || null,
                 copyText: (typeof o.copyText === 'function' ? o.copyText() : o.copyText) || null });
      }
      autoDismiss(node, o);
      return node;
    },

    /** Re-raise a logged message. */
    replay: function (entry) {
      // Recalled on purpose, so it waits for the operator rather than a timer.
      return ui.toast.simple(entry.kind, entry.title, entry.body, {
        details: entry.details, detailsLabel: entry.detailsLabel,
        copyText: entry.copyText, log: false, sticky: true
      });
    },

    entries: logEntries,
    /* Запис у журнал без повідомлення на екрані: квитанція про імпорт
       живе в зоні додавання, але історію вона має залишати ту саму. */
    note: function (kind, title, body) {
      return record({ kind: kind, title: title, body: body || null,
                      details: null, detailsLabel: null, copyText: null });
    },
    /* Замок сесії стирає журнал: у ньому лежать доповіді з позивними,
       населеними пунктами й відстанями. */
    clearLog: clearLog,

    /** Journal of the last messages, with replay and copy for each. */
    openLog: function () {
      var body = el('div', { class: 'stack' }, [
        el('p', { class: 'hint', text: 'Останні ' + LOG_LIMIT + '. Зникають після закриття вкладки' })
      ]);
      var items = logEntries();
      if (!items.length) {
        body.appendChild(el('div', { class: 'notice', text: 'Повідомлень ще не було.' }));
      }
      items.forEach(function (e) {
        var card = el('div', { class: 'card log-item' });
        card.appendChild(el('div', { class: 'log-item__meta' }, [
          el('span', { class: 'tag tag--' + (e.kind === 'err' ? 'err' : e.kind === 'warn' ? 'warn' : e.kind === 'ok' ? 'ok' : ''), text: fmtTime(e.ts) })
        ]));
        card.appendChild(el('div', { class: 'log-item__title', text: e.title }));
        if (e.body) card.appendChild(el('div', { class: 'log-item__body', text: e.body }));
        if (e.copyText) {
          card.appendChild(el('div', { class: 'log-item__text mono', text: e.copyText }));
        }
        var bar = el('div', { class: 'toast__actions' });
        var show = el('button', { class: 'btn btn--sm', text: 'Показати знову' });
        show.addEventListener('click', function () { ui.toast.replay(e); });
        bar.appendChild(show);
        if (e.copyText) {
          var cp = el('button', { class: 'btn btn--sm btn--primary', text: 'Копіювати' });
          cp.addEventListener('click', function () {
            copyText(e.copyText).then(mustCopy).then(function () {
              cp.textContent = 'Скопійовано';
              setTimeout(function () { cp.textContent = 'Копіювати'; }, 1500);
            }).catch(function (err) {
              ui.toast.simple('err', 'Копіювання не вдалося', err.message, { log: false });
            });
          });
          bar.appendChild(cp);
        }
        card.appendChild(bar);
        body.appendChild(card);
      });

      var wipe = el('button', { class: 'btn btn--danger', text: 'Очистити журнал' });
      var close = el('button', { class: 'btn btn--primary', text: 'Закрити' });
      var m = modal({
        title: 'Журнал повідомлень',
        body: body,
        footer: [wipe, el('div', { class: 'spacer' }), close]
      });
      wipe.addEventListener('click', function () { clearLog(); m.close(); });
      close.addEventListener('click', m.close);
      return m;
    },

    /** The rich per-match toast required by the brief. */
    match: function (ctx) {
      var s = ctx.settings;
      var m = ctx.match, poi = ctx.poi;
      var node = el('div', { class: 'toast toast--' + m.type });

      /* Категорія, відстань і азимут - надзаголовок у кольорі шару: три теги
         під заголовком повторювали те саме трьома плашками. */
      var head = el('div', { class: 'toast__head' }, [
        el('div', { class: 'toast__titles' }, [
          el('div', { class: 'toast__eyebrow toast__eyebrow--' + m.type,
            text: C.CATEGORIES[m.type].label + ' · ' + Math.round(m.dist) + ' м · азимут ' +
                  Math.round(m.bearing) + '°' }),
          el('div', { class: 'toast__title', text: poi.name + ' ↔ ' + (m.point.name || 'без назви') })
        ])
      ]);
      var x = el('button', { class: 'btn btn--icon btn--sm', title: 'Закрити', html: icon('close', 14) });
      x.addEventListener('click', function () { node.remove(); });
      head.appendChild(x);
      node.appendChild(head);

      var body = el('div', { class: 'toast__body' });
      var idRow = el('div', { class: 'toast__row' }, [
        el('dt', { text: 'ID' }),
        el('dd', { text: m.point.id || 'не вказано' })
      ]);
      body.appendChild(idRow);
      body.appendChild(el('div', { class: 'toast__row' }, [
        el('dt', { text: 'Час джерела' }),
        el('dd', { text: m.point.time || 'не вказано' })
      ]));
      body.appendChild(el('div', { class: 'toast__row' }, [
        el('dt', { text: 'Джерело' }),
        el('dd', { text: m.point.__sourceFile || 'не вказано' })
      ]));
      body.appendChild(coordBlock(m.point.lat, m.point.lon, s));
      node.appendChild(body);

      var actions = el('div', { class: 'toast__actions' });
      var bShow = el('button', { class: 'btn btn--sm btn--primary', text: 'Показати на мапі' });
      bShow.addEventListener('click', function () { EA.bus.emit('focus-point', { lat: m.point.lat, lon: m.point.lon }); });
      var bAdd = el('button', { class: 'btn btn--sm', text: 'Додати до доповіді' });
      bAdd.addEventListener('click', function () {
        EA.bus.emit('report-pin', { poi: poi, match: m });
        bAdd.textContent = 'Додано';
        bAdd.disabled = true;
      });
      var bClose = el('button', { class: 'btn btn--sm', text: 'Закрити' });
      bClose.addEventListener('click', function () { node.remove(); });
      [bShow, bAdd, bClose].forEach(function (b) { actions.appendChild(b); });
      node.appendChild(actions);

      autoDismiss(node, ctx);

      record({
        kind: m.type, title: poi.name + ' ↔ ' + (m.point.name || 'без назви'),
        body: C.CATEGORIES[m.type].label + ', ' + Math.round(m.dist) + ' м, азимут ' +
              Math.round(m.bearing) + '°',
        copyText: poi.name + ' - ' + (m.point.name || 'без назви') + ', ' +
                  Math.round(m.dist) + ' м, азимут ' + Math.round(m.bearing) + '° ' +
                  geo.formatAll(m.point.lat, m.point.lon, s).mgrs
      });
      return push(node);
    },

    clearAll: function () {
      if (!stack) return;
      $$('.toast', stack).forEach(function (n) { n.remove(); });
      if (stackHead && stackHead.parentNode) stackHead.remove();
    }
  };

  /* ---------------------------------------------------------------- *
   * Modal
   * ---------------------------------------------------------------- */
  var openModals = [];

  /**
   * opts: { title, body: Node, footer: [Node], width, onClose, dismissable }
   * Returns { close }.
   */
  /** Чи просила система обійтися без руху. */
  function calm() {
    return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function modal(opts) {
    var rootEl = $('#modalRoot');
    var backdrop = el('div', { class: 'modal-backdrop' });
    var box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true',
                          'aria-label': opts.title });
    if (opts.width) box.style.width = opts.width;

    /* The heading is a block, not a line: an eyebrow says what kind of dialog
       this is, and the title may break into a second, accented line. */
    var titleBox = el('div', { class: 'modal__titles' });
    if (opts.eyebrow) titleBox.appendChild(el('div', { class: 'modal__eyebrow', text: opts.eyebrow }));
    var h2 = el('h2', { class: 'modal__title', text: opts.title });
    if (opts.titleAccent) {
      h2.appendChild(el('br'));
      h2.appendChild(el('span', { class: 'modal__title-accent', text: opts.titleAccent }));
    }
    titleBox.appendChild(h2);
    if (opts.sub) titleBox.appendChild(el('p', { class: 'modal__sub', text: opts.sub }));

    var head = el('div', { class: 'modal__head' }, [titleBox]);
    var closeBtn = el('button', { class: 'btn btn--icon', title: 'Закрити', html: icon('close') });
    closeBtn.setAttribute('aria-label', 'Закрити');
    if (!opts.required) head.appendChild(closeBtn);
    box.appendChild(head);
    if (opts.wide) box.classList.add('modal--wide');

    var body = el('div', { class: 'modal__body' });
    if (opts.body) body.appendChild(opts.body);
    box.appendChild(body);

    if (opts.footer && opts.footer.length) {
      var foot = el('div', { class: 'modal__foot' });
      opts.footer.forEach(function (f) { foot.appendChild(f); });
      box.appendChild(foot);
    }
    backdrop.appendChild(box);
    rootEl.appendChild(backdrop);

    /* Фокус повертається туди, звідки вікно відкрили: інакше після Esc він
       падає на початок сторінки, і дорогу до кнопки треба проходити заново. */
    var cameFrom = document.activeElement;
    /* Панелі перемальовуються, і вузол, з якого відкрили вікно, до його
       закриття може вже не бути в документі. За id його знаходять заново:
       інакше фокус після Esc падає на початок сторінки. */
    var cameFromId = cameFrom && cameFrom.id ? cameFrom.id : null;
    function backTo() {
      if (cameFrom && cameFrom.isConnected) return cameFrom;
      return cameFromId ? document.getElementById(cameFromId) : null;
    }

    var asking = false;
    var api = {
      close: function () {
        backdrop.remove();
        openModals = openModals.filter(function (m) { return m !== api; });
        document.removeEventListener('keydown', trapTab, true);
        var back = backTo();
        if (back && back.focus) back.focus();
        if (opts.onClose) opts.onClose();
      },
      required: !!opts.required,
      /* Закрити на прохання людини - хрестик, Esc, клік повз вікно. Вікно з
         незбереженим (`mayClose`) спершу питає. */
      ask: function () {
        if (asking) return;
        var ok = opts.mayClose ? opts.mayClose() : true;
        if (!ok || !ok.then) { if (ok) api.close(); return; }
        asking = true;
        ok.then(function (yes) { asking = false; if (yes) api.close(); });
      },
      body: body
    };

    var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), ' +
                    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    function focusables() {
      return Array.prototype.filter.call(box.querySelectorAll(FOCUSABLE), function (n) {
        return n.offsetParent !== null || n === document.activeElement;
      });
    }
    /* Вікно тримає фокус: Tab з останнього елемента веде на перший, а не
       під накладку, де його не видно й не зрозуміло, де шукати. */
    function trapTab(ev) {
      if (ev.key !== 'Tab') return;
      if (openModals[openModals.length - 1] !== api) return;
      var list = focusables();
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (!box.contains(document.activeElement)) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
        return;
      }
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', trapTab, true);
    closeBtn.addEventListener('click', api.ask);
    if (opts.dismissable !== false && !opts.required) {
      backdrop.addEventListener('mousedown', function (ev) {
        if (ev.target === backdrop) api.ask();
      });
    }
    openModals.push(api);
    hydrateIcons(box);
    /* Перший фокус - на тому, заради чого вікно відкрили, а не на хрестику.
       `opts.focus` дає його явно - там, де дія незворотна й ставати має «Скасувати». */
    var want = opts.focus && opts.focus.focus ? opts.focus
             : (body.querySelector(FOCUSABLE) || closeBtn);
    setTimeout(function () { if (want && want.isConnected) want.focus(); }, 0);
    return api;
  }
  /* Вікно, на яке треба відповісти (`required`), Esc не закриває - лише замок
     сесії, якому `force` і потрібен. */
  function closeTopModal(force) {
    if (!openModals.length) return false;
    var top = openModals[openModals.length - 1];
    if (force) top.close();
    else if (!top.required) top.ask();
    return true;
  }

  /** Yes/no dialog. Resolves true on confirm, false otherwise. */
  function confirmDialog(opts) {
    return new Promise(function (resolve) {
      var body = el('div', { class: 'stack' });
      if (opts.message) body.appendChild(el('p', { text: opts.message, style: 'margin:0' }));
      if (opts.extra) body.appendChild(opts.extra);
      var decided = false;
      var no = el('button', { class: 'btn', text: opts.cancelLabel || 'Скасувати' });
      var yes = el('button', {
        class: 'btn ' + (opts.danger ? 'btn--danger' : 'btn--primary'),
        text: opts.confirmLabel || 'Підтвердити'
      });
      var mark = opts.icon === undefined ? (opts.danger ? 'trash' : null) : opts.icon;
      if (mark) yes.insertBefore(el('span', { html: icon(mark, 16) }), yes.firstChild);
      var m = modal({
        title: opts.title,
        width: 'min(35rem, 100%)',
        body: body,
        footer: [no, yes],
        /* Стає на «Скасувати»: підтвердження питають перед тим, чого не
           відкотити, і пробіл на фокусі не має його вчиняти. */
        focus: no,
        onClose: function () { if (!decided) resolve(false); }
      });
      no.addEventListener('click', function () { decided = true; m.close(); resolve(false); });
      yes.addEventListener('click', function () { decided = true; m.close(); resolve(true); });
    });
  }

  /* ---------------------------------------------------------------- *
   * Blob download – no network involved.
   * ---------------------------------------------------------------- */
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Revoke after the browser has had a chance to start the download.
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* Години й хвилини місцевого часу. */
  function fmtClock(ms) {
    var d = new Date(ms);
    var z = function (n) { return (n < 10 ? '0' : '') + n; };
    return z(d.getHours()) + ':' + z(d.getMinutes());
  }

  function fmtBytes(n) {
    if (n == null) return 'не вказано';
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
    return (n / 1048576).toFixed(1) + ' МБ';
  }

  /* ================================================================== *
   * Меню рядка
   *
   * Рідкі дії над одним обʼєктом - замінити файл, порівняти,
   * видалити. Кожна власною кнопкою в рядку робила рядок панеллю
   * керування, у якій назву треба шукати.
   *
   * Закриття вертає фокус на кнопку, з якої відкрили: інакше Tab після
   * Esc починає з початку сторінки.
   * ================================================================== */
  var openMenu = null;

  function closeMenu(back) {
    if (!openMenu) return false;
    var m = openMenu;
    openMenu = null;
    if (m.node.parentNode) m.node.parentNode.removeChild(m.node);
    if (m.btn) {
      m.btn.setAttribute('aria-expanded', 'false');
      if (back) m.btn.focus();
    }
    document.removeEventListener('mousedown', m.away, true);
    return true;
  }

  /**
   * Показати меню під кнопкою.
   *
   * `items`: { label, run, danger, disabled, why } або { sep: true }.
   */
  function menu(btn, items) {
    if (openMenu && openMenu.btn === btn) { closeMenu(true); return null; }
    closeMenu(false);
    var box = el('div', { class: 'menu', role: 'menu', tabindex: '-1' });
    var cells = [];
    items.forEach(function (it) {
      if (it.sep) { box.appendChild(el('hr', { class: 'menu__sep' })); return; }
      var b = el('button', {
        class: 'menu__item' + (it.danger ? ' menu__item--danger' : ''),
        type: 'button', text: it.label,
        role: it.checked == null ? 'menuitem' : 'menuitemcheckbox',
        'aria-checked': it.checked == null ? null : String(!!it.checked),
        title: it.why || ''
      });
      if (it.disabled) b.disabled = true; else cells.push(b);
      b.addEventListener('click', function () {
        closeMenu(true);
        if (it.run) it.run();
      });
      box.appendChild(b);
    });

    var r = btn.getBoundingClientRect();
    /* Меню ставиться в `body`, а не в рядок: рядок прокручується й
       обрізається своєю панеллю, і меню з пʼятьма діями втрачало б дві
       останні. Це CSSOM, а не атрибут `style=`, якого не пропускає CSP. */
    document.body.appendChild(box);
    /* Не вміщується під кнопкою - стає над нею; не вміщується ніде - тулиться
       до краю екрана й прокручується всередині себе. */
    var gap = 4, edge = 8, vw = root.innerWidth, vh = root.innerHeight;
    var w = box.offsetWidth, h = box.offsetHeight;
    var top = r.bottom + gap;
    if (top + h > vh - edge) top = r.top - gap - h;
    if (top < edge) top = Math.max(edge, vh - edge - h);
    var left = Math.max(edge, Math.min(r.left, vw - edge - w));
    box.style.cssText = 'top:' + Math.round(top) + 'px;left:' + Math.round(left) + 'px';
    btn.setAttribute('aria-expanded', 'true');

    function away(ev) {
      if (box.contains(ev.target) || btn.contains(ev.target)) return;
      closeMenu(false);
    }
    document.addEventListener('mousedown', away, true);
    openMenu = { node: box, btn: btn, away: away };

    box.addEventListener('keydown', function (ev) {
      var i = cells.indexOf(document.activeElement);
      if (ev.key === 'Escape') { ev.preventDefault(); closeMenu(true); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); cells[(i + 1) % cells.length].focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); cells[(i <= 0 ? cells.length : i) - 1].focus(); }
      else if (ev.key === 'Home') { ev.preventDefault(); cells[0].focus(); }
      else if (ev.key === 'End') { ev.preventDefault(); cells[cells.length - 1].focus(); }
    });
    if (cells.length) cells[0].focus();
    return box;
  }

  Object.assign(ui, {
    $: $, $$: $$, el: el, field: field, clearable: clearable, clear: clear, esc: esc,
    icon: icon, hydrateIcons: hydrateIcons, ICONS: ICONS,
    copyText: copyText, copyButton: copyButton, coordBlock: coordBlock,
    calm: calm,
    modal: modal, closeTopModal: closeTopModal, confirmDialog: confirmDialog,
    copyRefused: COPY_REFUSED, mustCopy: mustCopy,
    download: download, fmtBytes: fmtBytes, fmtClock: fmtClock,
    menu: menu, closeMenu: closeMenu
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
