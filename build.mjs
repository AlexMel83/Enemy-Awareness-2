/* =============================================================================
 * Build: concatenate src/ + vendor/ into the single deliverable
 *        enemy-awareness.html
 *
 *   node build.mjs
 *
 * No bundler, no transpilation – plain concatenation into one document that
 * opens over file:// with zero external dependencies.
 * ========================================================================== */
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(fileURLToPath(import.meta.url));
/* Line endings are normalised on read: the vendored files use CRLF, and the
   Python fallback builder (build.py) reads in text mode. Without this the two
   builders would emit files that differ by ~8 KB of carriage returns. */
const read = (p) => readFileSync(join(ROOT, p), 'utf8').split('\r\n').join('\n');

/* The tile origins must appear in exactly two places: the CSP meta tag below
   and EA.CONST.TILE_ORIGINS. They are kept in sync by reading the constant. */
const constSrc = read('src/const.js');
/* The whole list, in source order: img-src names every address a tile may
   come from, and the application talks to the one the operator picked. */
const TILE_ORIGINS = (/TILE_ORIGINS:\s*\[([^\]]+)\]/.exec(constSrc)[1]
  .match(/'[^']+'/g) || []).map((s) => s.slice(1, -1));
const TILE_ORIGIN = TILE_ORIGINS.join(' ');
const LINK_ORIGIN = /MAP_LINK_ORIGIN:\s*'([^']+)'/.exec(constSrc)[1];
const ROADS_ORIGIN = /ROADS_ORIGIN:\s*'([^']+)'/.exec(constSrc)[1];
const AUTHOR = /AUTHOR:\s*'([^']+)'/.exec(constSrc)[1];
const COPYRIGHT = /COPYRIGHT:\s*'([^']+)'/.exec(constSrc)[1];
const REPO_URL = /REPO_URL:\s*'([^']+)'/.exec(constSrc)[1];
const APP_VERSION = /APP_VERSION:\s*'([^']+)'/.exec(constSrc)[1];
const BUILD_DATE = /BUILD_DATE:\s*'([^']+)'/.exec(constSrc)[1];

/* --- the build signature ---------------------------------------------------
   A file cannot hold its own digest, so the document is first written with a
   field of 64 zeros, hashed with those zeros in place, and only then gets the
   digest. Every substitution keeps the length of the field, otherwise the
   size written a step earlier would stop being true. EA.integrity repeats the
   same zeroing when it checks a file.

   The CSP hashes of the inline scripts are computed the same way, and for the
   same reason they must stay out of the scripts themselves. */
const SIG_ZEROS = '0'.repeat(64);
const SIZE_ZEROS = '0'.repeat(9);
const CSP_PLACEHOLDER = (n) => 'sha256-' + String(n).repeat(43) + '=';
const sha256b64 = (s) => createHash('sha256').update(s, 'utf8').digest('base64');
const sha256hex = (buf) => createHash('sha256').update(buf).digest('hex');
const pad9 = (n) => String(n).padStart(9, '0');

/* --- version protocol -------------------------------------------------------
   The version lives in two places by necessity - the constant the application
   shows and the changelog the operator reads - so the build checks that they
   agree. Forgetting to bump the version, or writing an entry without touching
   the constant, stops the build instead of shipping a file whose signature
   claims a version nobody described. */
const changelogSrc = read('src/changelog.js');
const topEntry = /version:\s*'([^']+)',[\s\S]*?date:\s*'([^']+)'/.exec(changelogSrc);
if (!topEntry) throw new Error('src/changelog.js: не читається верхній запис');
if (topEntry[1] !== APP_VERSION) {
  throw new Error('APP_VERSION (' + APP_VERSION + ') не збігається з верхнім записом ' +
                  'у changelog (' + topEntry[1] + ')');
}
if (topEntry[2] !== BUILD_DATE) {
  throw new Error('BUILD_DATE (' + BUILD_DATE + ') не збігається з датою верхнього ' +
                  'запису в changelog (' + topEntry[2] + ')');
}
/* Верхній запис - це версія, яку саме зараз збирають, і вписати в неї хеш
   готового файла неможливо: від вписування він зміниться. Числа туди кладе
   tools/record-release.py уже наступним випуском. */
const topBlock = changelogSrc.slice(changelogSrc.indexOf(topEntry[0]),
                                    changelogSrc.indexOf('changes:', changelogSrc.indexOf(topEntry[0])));
if (/sha256:/.test(topBlock)) {
  throw new Error('верхній запис changelog несе sha256: хеш поточної збірки не ' +
                  'може бути в ній самій - приберіть його');
}

/* --- vendored code is pinned ------------------------------------------------
   Leaflet is the only third-party code in the deliverable, and it lives in the
   repository rather than in a package manager. That removes the install-time
   supply chain but not the repository one: a quiet edit to vendor/leaflet.js
   would ship with the next build and be signed along with everything else.
   vendor/SHA256SUMS pins both files; changing them is a deliberate act that
   updates the pin in the same commit. */
const vendorSums = read('vendor/SHA256SUMS').trim().split('\n');
const vendorBad = [];
for (const line of vendorSums) {
  const [want, name] = line.trim().split(/\s+/);
  const got = sha256hex(readFileSync(join(ROOT, 'vendor', name)));
  if (got !== want) vendorBad.push(name + ': ' + got.slice(0, 16) + '… замість ' + want.slice(0, 16) + '…');
}
if (vendorBad.length) {
  throw new Error('vendor/ не збігається з vendor/SHA256SUMS: ' + vendorBad.join('; ') +
                  '. Якщо оновлення навмисне - перерахуйте пін у тому самому коміті.');
}

/* The favicon is inlined as a data: URI like every other asset: a separate
   icon file would be one more request, and a missing one a 404 in the tab.
   src/favicon.png is produced from the supplied emblem by
   tools/make-favicon.py - it is scaled, never redrawn. */
const FAVICON = 'data:image/png;base64,' +
  readFileSync(join(ROOT, 'src/favicon.png')).toString('base64');

/* Leaflet's stylesheet references PNG sprites next to itself. Those relative
   URLs would resolve against file:// and 404. Every default marker is replaced
   by an inline-SVG divIcon, so the image references are stripped outright –
   this is what makes "no request other than tiles" verifiable. */
let leafletCss = read('vendor/leaflet.css')
  .replace(/url\((['"]?)images\/[^)]*\)/g, 'none');
// `url(#…)` is a same-document fragment (legacy VML behaviour hook), not a fetch.
const stillReferencing = leafletCss.match(/url\(\s*['"]?(?!data:|#)[^)]*\)/g);
if (stillReferencing) {
  throw new Error('leaflet.css ще посилається на зовнішні ресурси: ' + stillReferencing.join(', '));
}

/* Fonts are inlined the same way as every other asset: `url("./fonts/X")` in
   the stylesheet becomes a data: URI, so the deliverable stays a single file
   and adds no network request. A relative URL would resolve against file://
   and 404 - and under the CSP it could not be fetched anyway. */
const FONT_MIME = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
const inlineFonts = (css) => css.replace(/url\(\s*['"]?\.\/fonts\/([^)'"]+?)['"]?\s*\)/g, (m, file) => {
  const ext = file.split('.').pop().toLowerCase();
  const mime = FONT_MIME[ext];
  if (!mime) throw new Error('Невідомий формат шрифта: ' + file);
  const data = readFileSync(join(ROOT, 'src/fonts', file)).toString('base64');
  return 'url(data:' + mime + ';base64,' + data + ')';
});

/* --- minification ----------------------------------------------------------
   Comments, indentation and spaces next to punctuation: no renaming, no
   joining of lines, no clever rewrites. That keeps two properties the project needs. The two builders must
   agree byte for byte, and a hand-written minifier is the only kind that can be
   mirrored exactly in Python; and a stack trace from the shipped file still
   points at the same line as the source.

   The scanner has to know what it is looking at, or it eats a slash inside a
   string and corrupts the file. It tracks strings, template literals and the
   difference between a regular expression and division - the classic case is
   `return /re/.test(x)`, where the slash follows a keyword rather than a
   value. */
const KEYWORDS_BEFORE_REGEX = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'case', 'do', 'else', 'yield', 'await', 'throw'
]);

function minifyJs(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let lastSignificant = '';   // остання значуща лексема (символ або слово)

  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    // рядки й шаблони
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c) { j++; break; }
        j++;
      }
      out += src.slice(i, j);
      lastSignificant = c;
      i = j;
      continue;
    }

    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '/' && next === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      i = j;
      continue;
    }
    if (c === '/') {
      /* Регулярний вираз чи ділення? Дивимось на попереднє значуще: після
         значення - ділення, після оператора чи ключового слова - вираз. */
      const isRegex = !(/[\w$)\]]/.test(lastSignificant)) ||
                      KEYWORDS_BEFORE_REGEX.has(lastSignificant);
      if (isRegex) {
        let j = i + 1, inClass = false;
        while (j < n) {
          const ch = src[j];
          if (ch === '\\') { j += 2; continue; }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) { j++; break; }
          else if (ch === '\n') break;
          j++;
        }
        while (j < n && /[a-z]/.test(src[j])) j++;   // прапорці
        out += src.slice(i, j);
        lastSignificant = '/';
        i = j;
        continue;
      }
    }

    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      out += word;
      lastSignificant = word;
      i = j;
      continue;
    }

    if (c === ' ') {
      if (next !== ' ' && !(next && tightJs(out[out.length - 1], next))) out += c;
      i++;
      continue;
    }

    out += c;
    if (!/\s/.test(c)) lastSignificant = c;
    i++;
  }

  return out.split('\n').map(function (l) { return l.trim(); })
            .filter(function (l) { return l.length; }).join('\n');
}

/* Чи можна прибрати пробіл між символами `a` і `b`. Плюс і мінус - лише коли
   поруч не другий такий самий: `a + +b` без пробілу стає `a++b`. Скісної риски
   тут немає: після неї стоять прапорці регулярного виразу. */
const TIGHT = '{}()[];,:?=<>&|!*%';
function tightJs(a, b) {
  if (!a || a === '\n' || a === ' ') return true;
  if (a === '-' && b === '>') return false;
  if (TIGHT.includes(a) || TIGHT.includes(b)) return true;
  return '+-'.includes(a) !== '+-'.includes(b);
}
/* У стилях пробіл перед двокрапкою значущий (`a :hover`), після неї - ні. */
function tightCss(a, b) {
  return !a || a === '\n' || a === ' ' || '{};,:'.includes(a) || '{};,'.includes(b);
}

/* Стилі простіші: рядків із лапками, що переносяться, тут немає, а data: URI
   живе в одному рядку. */
function minifyCss(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c) { j++; break; }
        j++;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === ' ') {
      const b = src[i + 1];
      if (b !== ' ' && !(b && tightCss(out[out.length - 1], b))) out += c;
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out.split('\n').map(function (l) { return l.trim(); })
            .filter(function (l) { return l.length; }).join('\n');
}

/* --- minifier self-test ----------------------------------------------------
   A minifier that eats a slash inside a string corrupts the file silently, and
   the corruption may sit in a branch nobody runs today. These cases are the
   ones that break naive strippers; the build refuses to produce a file if any
   of them stops holding. */
const MIN_CASES = [
  ['var s = "a // b";', 'var s="a // b";'],
  ["var s = 'text /* not a comment */ here';", "var s='text /* not a comment */ here';"],
  ['var u = "http://example.com/a";', 'var u="http://example.com/a";'],
  ['var re = /\\/\\*/;', 'var re=/\\/\\*/;'],
  ['return /x/.test(s);', 'return /x/.test(s);'],
  ['var half = (a + b) / 2; // хвіст', 'var half=(a+b)/ 2;'],
  ['/* блок\n   на два рядки */\ncode();', 'code();'],
  ['  відступ();  ', 'відступ();'],
  ['var cls = /[",;\\n]/.test(s);', 'var cls=/[",;\\n]/.test(s);'],
  ['x = a + +b - -c + d++ + e;', 'x=a+ +b- -c+d++ +e;'],
  ['while (n-- > 0) { f(`a  b`); }', 'while(n-- >0){f(`a  b`);}'],
  ['if (/x/g in o) return typeof y;', 'if(/x/g in o)return typeof y;']
];
for (const [input, want] of MIN_CASES) {
  const got = minifyJs(input);
  if (got !== want) {
    throw new Error('мінімізатор зіпсував код: ' + JSON.stringify(input) +
                    ' -> ' + JSON.stringify(got) + ', очікувалось ' + JSON.stringify(want));
  }
}
if (minifyCss('.a :hover > b, i { margin: 0 calc(1px + 2px); } /* нота */') !==
    '.a :hover > b,i{margin:0 calc(1px + 2px);}') {
  throw new Error('мінімізатор стилів працює не так, як очікувалось');
}

/* Guard against a literal </script> inside any embedded script. */
const safeScript = (s) => s.replace(/<\/script/gi, '<\\/script');

/* Перелік джерел винесений: його читає й збірка, й перевірки. */
const APP_FILES = ['src/const.js', 'src/geo.js', 'src/zip.js', 'src/delta.js', 'src/parsers.js', 'src/analysis.js',
        'src/roads-data.js', 'src/roads.js', 'src/routes.js',
        'src/store.js', 'src/report.js', 'src/gazetteer.js',
        'src/integrity.js',
        'src/changelog.js',
        'src/vault.js',
        'src/bundle.js',
        'src/icons-vendor.js',
        'src/ui-core.js', 'src/ui-map.js', 'src/ui-routes.js', 'src/ui-app.js'];

/* У файл іде рівно стільки випусків, скільки показує «Що нового»: решта
   історії стоїть у README й RELEASES.md, а носити її з собою нема навіщо. */
const LOG_KEEP = 12;
function recentLog(src) {
  const head = '\n    {\n      version:';
  let at = -1;
  for (let i = 0; i <= LOG_KEEP; i++) {
    at = src.indexOf(head, at + 1);
    if (at < 0) return src;
  }
  const end = src.indexOf('\n  ];', at);
  if (src[at - 1] !== ',' || end < 0) throw new Error('src/changelog.js: не читається перелік');
  return src.slice(0, at - 1) + src.slice(end);
}

const parts = {
  leafletCss,
  appCss: minifyCss(inlineFonts(read('src/styles.css'))),
  shell: read('src/shell.html'),
  leafletJs: safeScript(read('vendor/leaflet.js')),
  app: APP_FILES
        .map((f) => minifyJs(safeScript(f === 'src/changelog.js' ? recentLog(read(f)) : read(f))))
        .join('\n')
};

const html = `<!DOCTYPE html>
<html lang="uk" data-theme="dark">
<head>
<meta charset="utf-8">
<!--
  Content-Security-Policy – the privacy guarantee, enforced by the browser
  rather than promised in prose.

    connect-src         -> two hosts, both named in EA.CONST and nothing else:
                           the map-link export (the file a link points at is
                           fetched directly so the operator does not have to
                           download and open it by hand) and the OpenStreetMap
                           data server a whole district of roads is loaded
                           from, by district number and never by coordinate
                           (and the settlement directory, by a constant query):
                           the route itself is computed on the device. No
                           cookies, no referrer.
    img-src             -> only same-document data:/blob: images plus the tile host
    default-src 'self'  -> nothing may be pulled in from anywhere else

  Three network destinations, all named in EA.CONST: TILE_ORIGIN (img-src),
  MAP_LINK_ORIGIN and ROADS_ORIGIN (connect-src). Changing any of them means
  changing the directive below AND the constant; the build fails if any other
  address appears.
-->
<meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src '${CSP_PLACEHOLDER(1)}' '${CSP_PLACEHOLDER(2)}'; style-src '${CSP_PLACEHOLDER(3)}' '${CSP_PLACEHOLDER(4)}'; img-src 'self' data: blob: ${TILE_ORIGIN}; connect-src ${LINK_ORIGIN} ${ROADS_ORIGIN}; object-src 'none'; base-uri 'none'; form-action 'none';">
<!--
  The build signature: the size of this file and its SHA-256 taken with the 64
  digits below replaced by zeros. A file cannot contain its own digest, hence
  the zeroed field; the check in «Про застосунок» repeats the same zeroing.

  It catches a corrupted or truncated copy, not an attacker: whoever edits the
  application edits this line too. The digest to trust is the published one,
  computed by a tool that is not this file.
-->
<meta name="ea-build" content="v=${APP_VERSION};date=${BUILD_DATE};size=${SIZE_ZEROS};sha256=${SIG_ZEROS}">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="dark light">
<meta name="robots" content="noindex,nofollow">
<meta name="author" content="${AUTHOR}">
<meta name="description" content="${COPYRIGHT}">
<link rel="icon" type="image/png" href="${FAVICON}">
<link rel="license" href="${REPO_URL}/blob/main/LICENSE">
<title>Enemy Awareness – зіставлення обізнаності ворога з точками інтересу</title>

<style>
/* ===== vendored Leaflet ${/Leaflet (\d+\.\d+\.\d+)/.exec(read('vendor/leaflet.js'))[1]} stylesheet (image refs stripped) ===== */
${parts.leafletCss}
</style>

<style>
${parts.appCss}
</style>
</head>
<body>
${parts.shell}

<script>
/* ===== vendored Leaflet, inlined ===== */
${parts.leafletJs}
</script>

<script>
/* =============================================================================
 * Enemy Awareness – application code.
 * Single namespace: globalThis.EA. Modules: CONST, geo, zip, parsers, matcher,
 * differ, store, report, gazetteer, ui.
 * ========================================================================== */
${parts.app}
</script>
</body>
</html>
`;

/* --- sign the document ----------------------------------------------------
   Three substitutions, each keeping the length of what it replaces, so that a
   value written in one step stays true after the next:
     1. the CSP hashes of the two inline scripts;
     2. the byte size of the finished file;
     3. its SHA-256, taken while the digest field is still zeros.           */
let signed = html;

/* Only the document's own blocks: the application code itself contains the
   string "<style>" - the HTML export builds a stylesheet for the report - and
   that one is text inside a script, not a block the browser will execute. */
const headPart = signed.slice(0, signed.indexOf('</head>'));
const inlineBlocks = [
  ...[...signed.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]),
  ...[...headPart.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1])
];
if (inlineBlocks.length !== 4) {
  throw new Error('Очікувалося два скрипти й два стилі, знайдено ' + inlineBlocks.length);
}
inlineBlocks.forEach((body, i) => {
  const digest = 'sha256-' + sha256b64(body);
  if (digest.length !== CSP_PLACEHOLDER(i + 1).length) {
    throw new Error('Довжина хеша CSP змінилася: ' + digest);
  }
  signed = signed.replace(CSP_PLACEHOLDER(i + 1), digest);
});

const byteSize = Buffer.byteLength(signed, 'utf8');
signed = signed.replace('size=' + SIZE_ZEROS, 'size=' + pad9(byteSize));
signed = signed.replace('sha256=' + SIG_ZEROS,
                        'sha256=' + sha256hex(Buffer.from(signed, 'utf8')));

const OUT = join(ROOT, 'enemy-awareness.html');
writeFileSync(OUT, signed, 'utf8');

const size = statSync(OUT).size;
console.log('enemy-awareness.html  ' + (size / 1024).toFixed(1) + ' КБ');

/* --- publish the digest ---------------------------------------------------
   The value an outside tool prints: `sha256sum -c SHA256SUMS`, `Get-FileHash`,
   `certutil -hashfile`. This is the check that survives tampering, because it
   is not performed by the file being checked. */
const outBytes = readFileSync(OUT);
const publicHash = sha256hex(outBytes);
writeFileSync(join(ROOT, 'SHA256SUMS'), publicHash + '  enemy-awareness.html\n', 'utf8');
console.log('SHA256SUMS            ' + publicHash);

/* --- post-build assertions: the privacy claims must hold in the artefact --- */
const built = readFileSync(OUT, 'utf8');
const appOnly = built.slice(built.indexOf('Enemy Awareness – application code'));

/* Call sites, not bare words: the privacy banner legitimately names these APIs
   in its explanatory text, and that must not trip the assertion. */
const banned = [
  [/new\s+XMLHttpRequest/, 'new XMLHttpRequest'],
  [/new\s+WebSocket/, 'new WebSocket'],
  [/\.sendBeacon\s*\(/, 'navigator.sendBeacon()'],
  [/new\s+EventSource/, 'new EventSource'],
  [/importScripts\s*\(/, 'importScripts()'],
  [/navigator\.connection/, 'navigator.connection']
];
const problems = [];
for (const [re, label] of banned) if (re.test(appOnly)) problems.push(label);

/* Two network calls, not one: a link to a map is fetched directly so the
   operator does not have to download and open the file by hand. The guarantee
   is now "exactly one call site", and the build counts it - a second one would
   mean a second destination nobody described. */
const fetchCalls = (appOnly.match(/[^.\w]fetch\s*\(/g) || []).length;
if (fetchCalls !== 2) {
  problems.push('fetch() у коді застосунку ' + fetchCalls + ' разів, має бути рівно два');
}

/* Every host in the artefact is named here, comments included.
   Comments used to be stripped first, on the grounds that a URL in a comment
   cannot be requested - but the stripper has no idea what a string is, and the
   tile origin with its wildcard opens a comment that runs to the next
   star-slash and takes the constants after it with it. A check that silently
   stops looking is worse than one that asks for two more lines of allow-list,
   so the scan reads the whole file, and the two trackers the vendored library
   cites in its comments are named outright. */
const urls = built.match(/https?:\/\/[^\s"'`)<;]+/g) || [];
const allowedHosts = [
  'arcgisonline.com',         // the one tile origin (Esri World Imagery)
  'www.opengis.net',          // KML XML namespace (never requested)
  'www.w3.org',               // XML/SVG namespaces (never requested)
  'leafletjs.com',            // <a href> in Leaflet's attribution prefix; the
                              // app clears it via setPrefix(''), and an href is
                              // a navigation target, not an automatic request
  'github.com',               // repository and licence links; navigation only
  'mt1.google.com',           // tiles, one of the imagery providers (img-src)
  'www.google.com',           // the map-link export (connect-src); the address
                              // is built from EA.CONST.MAP_LINK_ORIGIN, never
                              // from the pasted link
  'overpass-api.de',          // roads of a whole district (connect-src); the
                              // request carries a district number, never a
                              // coordinate
  'delta.mil.gov.ua',         // the monitor an imported object came from: an
                              // <a href> the operator clicks, never a request,
                              // and deliberately NOT in connect-src
  'bugs.chromium.org',        // cited in vendored Leaflet comments
  'bugzilla.mozilla.org'      // cited in vendored Leaflet comments
];
const foreign = [...new Set(urls)].filter((u) => {
  const host = u.replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/^\{s\}\./, '').replace(/^\*\./, '');
  return !allowedHosts.some((h) => host === h || host.endsWith('.' + h));
});

/* Project rule: the artefact must carry no trace of externally supplied source
   files or of anyone's local paths. A regression here is a disclosure, not a
   cosmetic slip, so the build refuses to produce the file. */
const PRIVATE_MARKERS = [
  [/[A-Za-z]:[\\/]{1,2}Users[\\/]/i, 'локальний шлях Windows'],
  [/OneDrive/i, 'OneDrive'],
  [/scratchpad/i, 'службовий каталог збірки']
];
const leaks = [];
for (const [re, label] of PRIVATE_MARKERS) if (re.test(built)) leaks.push(label);

/* Project rule: the em dash is not used anywhere. */
const emDashes = (built.match(/\u2014/g) || []).length;

/* Кожне джерело має розбиратися як JS.
 *
 * Трапляється прямий апостроф у тексті в одинарних лапках: 'п'ять'
 * закінчується на другому апострофі, і далі йде вже не текст, а код. Доти
 * такий файл збирався мовчки, а застосунок не піднімався зовсім.
 * У проєкті для апострофа вживають ʼ (U+02BC).
 *
 * Регуляркою це не ловиться чесно: законні "ім'я" й 'об\\'єкт'
 * від неї не відрізнити без розбору. Тож тут справжній розбір.
 * У `build.py` цієї перевірки немає: парсера JS у Python немає, а файли
 * вони дають байт-у-байт однакові, тож спіймане тут стосується обох. */
const brokenSources = [];
for (const name of APP_FILES) {
  try { new Function(read(name)); }
  catch (err) { brokenSources.push(name + ': ' + err.message); }
}

/* --- the signature must hold in the artefact ------------------------------
   The check inside the application finds the digest by the marker below, so
   the marker must occur exactly once; a second occurrence anywhere - in a
   comment, in interface text - would make the check read the wrong 64 bytes.
   Then the whole procedure is repeated here: zero the field, hash, compare.
   A build that cannot verify its own signature must not be shipped. */
const MARKER = 'sha256' + '=';
const markerCount = built.split(MARKER).length - 1;
const sigAt = built.indexOf(MARKER) + MARKER.length;
const embedded = built.slice(sigAt, sigAt + 64);
const zeroedBytes = Buffer.from(
  built.slice(0, sigAt) + SIG_ZEROS + built.slice(sigAt + 64), 'utf8');
const recomputed = sha256hex(zeroedBytes);
const declaredSize = parseInt(/name="ea-build"[^>]*size=(\d+)/.exec(built)[1], 10);
const sigProblems = [];
if (markerCount !== 1) sigProblems.push('\u043c\u0430\u0440\u043a\u0435\u0440 \u043f\u0456\u0434\u043f\u0438\u0441\u0443 \u0442\u0440\u0430\u043f\u043b\u044f\u0454\u0442\u044c\u0441\u044f ' + markerCount + ' \u0440\u0430\u0437(\u0438)');
if (recomputed !== embedded) sigProblems.push('\u0445\u0435\u0448 \u043d\u0435 \u0441\u0445\u043e\u0434\u0438\u0442\u044c\u0441\u044f');
if (declaredSize !== outBytes.length) sigProblems.push('\u0440\u043e\u0437\u043c\u0456\u0440 \u043d\u0435 \u0441\u0445\u043e\u0434\u0438\u0442\u044c\u0441\u044f');

console.log('перевірка приватності:');
console.log('  заборонені мережеві API у коді застосунку: ' + (problems.length ? problems.join(', ') : 'немає'));
console.log('  сторонні URL: ' + (foreign.length ? foreign.join(', ') : 'немає'));
console.log('  довгі тире (em dash): ' + emDashes);
console.log('  джерела розбираються як JS: ' +
            (brokenSources.length ? brokenSources.join('; ') : 'усі'));
console.log('  сліди сторонніх джерел: ' + (leaks.length ? leaks.join(', ') : 'немає'));
console.log('  підпис збірки: ' + (sigProblems.length ? sigProblems.join(', ') : 'сходиться'));
if (problems.length || foreign.length || emDashes || leaks.length ||
    brokenSources.length || sigProblems.length) {
  console.error('ЗБІРКА НЕ ПРОЙШЛА ПЕРЕВІРКУ');
  process.exit(1);
}
