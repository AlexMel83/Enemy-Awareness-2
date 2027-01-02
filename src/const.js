/* =============================================================================
 * EA.CONST – every tunable in one place.
 * ========================================================================== */
(function (root) {
  'use strict';
  var EA = root.EA || (root.EA = {});

  EA.CONST = {
    APP_NAME: 'Enemy Awareness',
    APP_VERSION: '2.2.1',
    /* Set by hand when a build is released. Not the clock: both builders must
       produce a byte-identical file, and a timestamp would make that
       impossible. The date answers "which build is this", nothing more. */
    BUILD_DATE: '2027-01-02',

    /* Authorship and licence. Shown in the interface and stamped into every
       generated report. The repository link is a navigation target only:
       nothing is ever requested from it at runtime. */
    AUTHOR: 'Мелешко Олександр, позивний «Json»',
    AUTHOR_NAME: 'Мелешко Олександр',
    AUTHOR_CALLSIGN: 'Json',
    COPYRIGHT: '© 2026 розробник Мелешко Олександр, позивний «Json», ліцензія MIT',
    LICENSE: 'MIT',
    REPO_URL: 'https://github.com/AlexMel83/Enemy-Awareness-2',

    /* -------------------------------------------------------------------- *
     * TILE ORIGINS.
     *
     * Every address a map tile may come from. Both builders mirror this list
     * into the img-src directive of the Content-Security-Policy. The list is
     * what the policy ALLOWS; the application talks to exactly one of them at a
     * time - the provider chosen in the settings - and a tile request carries
     * the number of a map square, never a point.
     *
     * More than one provider because coverage differs. Where one has no imagery
     * at the deepest zoom another does, and the operator can see that for
     * themselves instead of being told the area has no picture.
     *
     * Why no OpenStreetMap: the public OSM tile servers enforce a usage policy
     * that rejects requests without an identifying Referer, and this app
     * deliberately sends `referrer: no-referrer`. That combination returns
     * HTTP 403 "App is not following the tile usage policy".
     *
     * NOTE ON AXIS ORDER: ArcGIS REST tiles are addressed {z}/{y}/{x}, not
     * {z}/{x}/{y} like OSM. Swapping them silently yields a wrong map.
     * -------------------------------------------------------------------- */
    TILE_ORIGINS: [
      'https://*.arcgisonline.com',
      'https://mt1.google.com'
    ],

    /* The one network destination that is not a picture: the KML export of a
       map the operator pastes a link to. The address is built here and not from
       the pasted link, so the only thing that varies is the map id; a link on a
       look-alike host cannot redirect the request anywhere else. Mirrored into
       connect-src by both builders.

       The request goes out WITHOUT cookies and WITHOUT a referrer, and only in
       answer to a link typed by hand. Nothing is sent to it: a map id travels
       in the address, the reply is read, and that is the whole exchange. */
    MAP_LINK_ORIGIN: 'https://www.google.com',

    /* Дороги для маршрутів: сервер даних OpenStreetMap.
     *
     * Звідси завантажується РАЙОН ЦІЛКОМ, один раз, у базу браузера, а
     * маршрут рахується на пристрої (`roads.js`). У запит іде лише номер
     * району зі сталого переліку: ні пункти, ні переправи, ні точки інтересу
     * в нього не потрапляють. Без куків і без реферера. Звідси ж довідник
     * населених пунктів: той запит завжди однаковий, про всю Україну. */
    ROADS_ORIGIN: 'https://overpass-api.de',

    /* The monitor an imported Delta object came from. This is a NAVIGATION
       target only: the address is built as text and opens in a new tab when
       the operator clicks it. Nothing is requested from it, so it stays out of
       connect-src - adding it there would widen the one network promise the
       build checks. */
    DELTA_ORIGIN: 'https://delta.mil.gov.ua',

    /* ЗУМ І ПОКРИТТЯ. `maxZoom` - доки пускає мапа, `nativeZoom` - доки
       сервер справді має знімок. За межами покриття Esri віддає не помилку, а
       сіру плитку з написом «Map data not yet available»: формально відповідь
       є, і браузер показує саме її. Над відкритою місцевістю знімок кінчається
       на 18-му, тож останній справжній рівень розтягується, а не підміняється
       сірим квадратом. Краще трохи розмито, ніж нічого: на максимальному зумі
       дивляться не на знімок, а на взаємне розташування позначок. */
    TILE_SOURCES: {
      hybrid: {
        label: 'гібрид (знімок + підписи)',
        provider: 'Esri',
        origin: 'server.arcgisonline.com',
        maxZoom: 19,
        nativeZoom: 18,
        attribution: 'Tiles © Esri – Maxar, Earthstar Geographics, GIS User Community',
        layers: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'
        ]
      },
      satellite: {
        label: 'супутник',
        provider: 'Esri',
        origin: 'server.arcgisonline.com',
        maxZoom: 19,
        nativeZoom: 18,
        attribution: 'Tiles © Esri – Maxar, Earthstar Geographics, GIS User Community',
        layers: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
        ]
      },
      topo: {
        label: 'топографічна',
        provider: 'Esri',
        origin: 'server.arcgisonline.com',
        maxZoom: 19,
        attribution: 'Tiles © Esri – Esri, DeLorme, NAVTEQ, TomTom, Intermap',
        layers: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'
        ]
      },

      /* Google serves imagery a couple of levels deeper than Esri over open
         country, and its labels are in the local language. The endpoint needs
         no key, but it is the one the Maps client uses rather than a published
         tile service: Google's terms do not provide for reading it directly,
         and it may answer differently or stop answering at any time. That is
         said in the settings too - a provider the operator picks is a decision
         they are entitled to make knowingly. */
      googleHybrid: {
        label: 'гібрид (знімок + підписи)',
        provider: 'Google',
        origin: 'mt1.google.com',
        maxZoom: 20,
        nativeZoom: 20,
        attribution: 'Знімки © Google',
        layers: ['https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}']
      },
      googleSat: {
        label: 'супутник',
        provider: 'Google',
        origin: 'mt1.google.com',
        maxZoom: 20,
        nativeZoom: 20,
        attribution: 'Знімки © Google',
        layers: ['https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}']
      }
    },

    DB_NAME: 'enemy-awareness',
    DB_VERSION: 1,

    /* ------------------------------------------------------------------ *
     * Гами для маршрутів
     *
     * Маршрути - наші обʼєкти, і їх буває багато: один колір на всіх робить
     * із десяти ліній одну плутанину. Колір дає ПОРЯДОК, у якому маршрути
     * додавали: перший маршрут - перший колір, і так по колу через десять.
     *
     * Кольори в межах гами мусять різнитися між собою - у цьому вся їхня
     * робота. Збіг із кольором шару ворога тут неминучий (десять помітних
     * кольорів не вміщаються між жовтим, червоним і фіолетовим), і це не
     * страшно: маршрут - лінія, а ворог - позначка, форма їх і розрізняє.
     * ------------------------------------------------------------------ */
    ROUTE_PALETTES: [
      { key: 'signal', label: 'Сигнальна',
        hint: 'Максимальний контраст між сусідніми маршрутами.',
        colors: ['#ff8c1a', '#00e5ff', '#b6ff00', '#ff4fa3', '#ffffff',
                 '#8b5cf6', '#ff3b30', '#00ffa3', '#ffd60a', '#4a9eff'] },
      { key: 'warm', label: 'Тепла',
        hint: 'Жовто-червоний діапазон: спокійніша за сигнальну на знімку.',
        colors: ['#ffd166', '#ffb703', '#fb8500', '#ff6b35', '#ef476f',
                 '#d62828', '#9d4edd', '#e07a5f', '#f4a261', '#fff3b0'] },
      { key: 'cool', label: 'Холодна',
        hint: 'Синьо-зелений діапазон: добре лягає на жовту й червону місцевість.',
        colors: ['#48cae4', '#00b4d8', '#0096c7', '#4cc9f0', '#80ffdb',
                 '#64dfdf', '#4361ee', '#7209b7', '#a8dadc', '#e0fbfc'] }
    ],

    DEFAULTS: {
      theme: 'dark',
      /* Google: знімок на два рівні глибший за Esri (zoom 20 проти 18
         справжніх) і підписи українською. На найглибшому кроці масштабу - а
         саме туди веде перехід до збігу за кілька метрів - Esri віддає сіру
         плитку, розтягнуту з 18-го рівня. Ендпойнт Google не опублікований,
         і про це сказано в налаштуваннях і README: провайдера видно й
         змінити його - один вибір зі списку. */
      tileSource: 'googleHybrid',   // key into TILE_SOURCES
      radius: 100,              // matching radius, metres
      diffTolerance: 10,        // diff coordinate tolerance, metres
      /* Чи брати в зіставлення ворожі ПОЛІГОНИ. Типово ні: ділянка накриває
         все, що в ній лежить, і одна велика фігура робить «під загрозою»
         цілий район - а працюють здебільшого з точками й лініями. Полігони
         лишаються на мапі в обох станах: вимикається рахунок, не показ. */
      matchAreas: false,
      /* Чи ввімкнена робота з наборами даних. Типово НІ.
         Набори корисні там, де порівнюють учорашнє з сьогоднішнім, але
         щоденна робота - це питання «що зараз поруч із нами». Накопичені
         вивантаження додають на екран старе, яке оператор мусить подумки
         відкидати, а діалог «шари - це набори?» питає про це на кожному
         імпорті. Вимкнені набори повертають поведінку до 1.12: одне
         поточне джерело на категорію, нове замінює попереднє. */
      useSets: false,
      /* Скільки вивантажень тримати в кожній категорії, коли набори
         ввімкнені. Новіше витискає найстаріше. */
      keepSets: 5,
      /* Категорія -> 'latest' | 'all': рахувати збіги лише зі свіжим набором
         чи з усіма збереженими. Перемикач стоїть у шапці категорії, бо це
         питання до неї, а не до всього застосунку. */
      matchScope: {},
      /* Масштаб окремих частин інтерфейсу, у відсотках. Застосунок стоїть і
         на ноутбуці в кунзі, і на моніторі в штабі; що саме збільшити -
         доповідь, панель чи позначки на мапі, - вирішує той, хто
         дивиться, і кожне окремо. */
      scaleReport: 100,
      scalePanel: 100,
      scaleDrawer: 100,         // таблиця збігів
      scaleMarkers: 100,
      /* Яка гама дає кольори маршрутам і що в ній перевизначив оператор.
         `routeColors` - номер у порядку (0..9) -> свій колір; порожньо
         означає «як у гамі». */
      routePalette: 'signal',
      routeColors: {},
      primarySystem: 'mgrs',    // dd | mgrs | usk - tables and reports
      displaySystem: 'mgrs',    // dd | dms | mgrs | usk - cursor readout and match table
      mgrsPrecision: 5,         // digits per axis, 1..5
      uskZoneWidth: 6,          // 6 or 3 degree zones
      defaultUskZone: 7,        // used when an easting carries no zone prefix
      // online = fetch tiles normally; frozen = request only tiles this browser
      // has already shown (no new area leaves the device); offline = no tile
      // request at all, points on a grey grid.
      mapMode: 'online',
      // Чи читати карту за посиланням самому. Вимкнене повертає старий шлях:
      // браузер завантажує файл, оператор обирає його руками.
      fetchLinks: true,
      tileIndex: [],            // tile numbers already seen; never coordinates
      clusterEnabled: true,     // master switch for map clustering
      /* Згорнуті панелі й групування загроз - вигляд робочого місця, і він
         має лишитися таким, яким його лишили. `foldRightRoutes` окремо: у
         «Маршрутах» права панель типово згорнута. */
      foldLeft: false,
      foldRight: false,
      foldRightRoutes: true,
      threatGroup: 'type',      // type | own
      /* Що домальовувати поверх даних. Групи точок - окремий ключ вище. */
      mapLayers: { circles: true, links: true, diff: true },
      // Renamed from clusterThreshold: the number now counts points VISIBLE in
      // the current view, not points in the file, so a stored old value must
      // not silently keep the previous behaviour.
      clusterMinVisible: 40,    // cluster once this many points are on screen
      // Шифрування вимкнене, доки користувач сам не задасть фразу; замок
      // сесії має сенс лише разом із ним.
      vault: null,
      lockTimeout: 15,          // хвилин простою; 0 - не замикати
      // Перехоплення F12 і контекстного меню. Це бар'єр від випадкового
      // натиску, а не захист: сторінка не може заборонити інструменти
      // розробника, і в інтерфейсі це сказано прямо.
      blockDevKeys: true,
      privacyAccepted: false,
      showUnchanged: false,
      /* Overlay name -> overlay uuid, for the link back to a Delta object.
         Filled by the operator from the popup; nothing is bundled. */
      deltaLayers: {},

      /* --- Маршрути руху й переправи ------------------------------- *
       *
       * Лежать у налаштуваннях, а не в сховищі джерел: це не вивантаження,
       * яке прийшло ззовні й старіє, а власна робота оператора, яку він
       * веде сам. Шифруються разом із рештою (`SEALED_SETTINGS`): маршрут
       * руху о/с каже про підрозділ більше, ніж будь-яке джерело ворога. */
      routes: [],
      crossings: [],
      /* Збережені значення полів запиту на логістику: ключ поля -> перелік,
         найсвіжіше першим. Підрозділ і засіб повторюються з рейсу в рейс, і
         набирати їх щоразу означає друкувати те саме двадцятий раз. */
      logiOptions: {},
      /* Два боки зіставлення, два вимикачі - у заголовках своїх розділів.
         Вимкнути можна будь-який: маршрут перевіряють окремо від точок с/п
         частіше, ніж здається, а точки без маршрутів - щодня. Обидва
         вимкнені означають, що рахувати нема чого, і доповідь так і каже.
         Окремо по кожному маршруту стоїть ще власна ознака `check`. */
      poiCheck: true,
      routeCheck: true,
      /* Вигляд маршруту. Три предмети - лінія, опорна точка, вузол, - і в
         кожного свій колір, контур, прозорість і розмір: маршрут малюють
         поверх знімка, і що на ньому видно, залежить від самого знімка. */
      routeStyle: {
        line:   { color: '#00e5ff', weight: 4, opacity: 0.9 },
        anchor: { color: '#ff8c1a', stroke: '#101418', size: 9, opacity: 1 },
        node:   { color: '#ffffff', stroke: '#101418', size: 6, opacity: 0.9 }
      }
    },

    /* Розміри вхідного файла. Це не безпека, а передбачуваність: розбір іде
       в цьому ж браузері, і 300-мегабайтний CSV просто підвісив би вкладку
       без пояснень. Попередження - на межі, з якої чекати доводиться помітно;
       відмова - там, де розбір уже не має шансів завершитися розумно. */
    FILE_SIZE: {
      warn: 32 * 1024 * 1024,
      max: 256 * 1024 * 1024
    },

    LIMITS: {
      radius: [10, 500],
      diffTolerance: [1, 500],
      keepSets: [1, 20],
      scale: [60, 200],
      mgrsPrecision: [1, 5]
    },

    /* `withLabel` - орудний відмінок («перетин із мінуванням»), `message` -
       як категорія зветься в повідомленні підрозділу. */
    /* `inLabel` is the locative form used in messages: "знайдено 14 збігів
       в обізнаності ворога". A label glued into a sentence with quotes and a
       nominative case reads like a machine; the case is part of the wording,
       so it is written out rather than derived. */
    /* Відмінки лежать поруч із назвою, а не складаються на місці: назва в
       називному, вставлена в речення, читається як заголовок, а не як його частина.
       `inLabel` - місцевий («знайдено в обізнаності»), `ofLabel` - родовий
       («у межах ділянки мінування»), `withLabel` - орудний («перетин із мінуванням»). */
    CATEGORIES: {
      awareness: { key: 'awareness', label: 'Обізнаність ворога', short: 'Обізнаність',
                   inLabel: 'в обізнаності ворога', ofLabel: 'обізнаності ворога',
                   withLabel: 'з обізнаністю ворога', message: 'Обізнаність',
                   cssVar: '--layer-awareness' },
      planned:   { key: 'planned',   label: 'Планові цілі',       short: 'Планові',
                   inLabel: 'у планових цілях', ofLabel: 'планових цілей',
                   withLabel: 'із плановими цілями', message: 'Планові цілі',
                   cssVar: '--layer-planned' },
      mining:    { key: 'mining',    label: 'Мінування',          short: 'Мінування',
                   inLabel: 'у мінуванні', ofLabel: 'мінування',
                   withLabel: 'із мінуванням', message: 'Мінування',
                   cssVar: '--layer-mining' }
    },

    MAP: {
      /* Round numbers on purpose: this is the view before any data exists, and
         a default has no business naming a place anyone works at. */
      center: [49.00, 37.60],
      zoom: 11
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
