#!/usr/bin/env python3
# =============================================================================
# Build: concatenate src/ + vendor/ into the single deliverable
#        enemy-awareness.html
#
#   python build.py
#
# No bundler, no transpilation - plain concatenation into one document that
# opens over file:// with zero external dependencies.
#
# (This replaces build.mjs, which needed Node. The output is byte-identical in
# structure; only the build host changed.)
# =============================================================================
import base64
import hashlib
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
EN_DASH = '–'
EM_DASH = '—'


def read(rel):
    with io.open(os.path.join(ROOT, rel), encoding='utf-8') as fh:
        return fh.read()


# The tile origins must appear in exactly two places: the CSP meta tag below
# and EA.CONST.TILE_ORIGINS. They are kept in sync by reading the constant.
const_src = read('src/const.js')
# The whole list, in source order: img-src names every address a tile may
# come from, and the application talks to the one the operator picked.
TILE_ORIGINS = re.findall(
    r"'([^']+)'",
    re.search(r'TILE_ORIGINS:\s*\[([^\]]+)\]', const_src).group(1))
TILE_ORIGIN = ' '.join(TILE_ORIGINS)
LINK_ORIGIN = re.search(r"MAP_LINK_ORIGIN:\s*'([^']+)'", const_src).group(1)
ROADS_ORIGIN = re.search(r"ROADS_ORIGIN:\s*'([^']+)'", const_src).group(1)
COPYRIGHT = re.search(r"COPYRIGHT:\s*'([^']+)'", const_src).group(1)
AUTHOR = re.search(r"AUTHOR:\s*'([^']+)'", const_src).group(1)
REPO_URL = re.search(r"REPO_URL:\s*'([^']+)'", const_src).group(1)
APP_VERSION = re.search(r"APP_VERSION:\s*'([^']+)'", const_src).group(1)
BUILD_DATE = re.search(r"BUILD_DATE:\s*'([^']+)'", const_src).group(1)

# --- the build signature -----------------------------------------------------
# A file cannot hold its own digest, so the document is first written with a
# field of 64 zeros, hashed with those zeros in place, and only then gets the
# digest. Every substitution keeps the length of the field, otherwise the size
# written a step earlier would stop being true. EA.integrity repeats the same
# zeroing when it checks a file. The CSP hashes of the inline scripts are
# computed the same way, and must stay out of the scripts themselves.
SIG_ZEROS = '0' * 64
SIZE_ZEROS = '0' * 9


def csp_placeholder(n):
    return 'sha256-' + str(n) * 43 + '='


def sha256_b64(text):
    return base64.b64encode(hashlib.sha256(text.encode('utf-8')).digest()).decode('ascii')


def sha256_hex(data):
    return hashlib.sha256(data).hexdigest()


# --- version protocol --------------------------------------------------------
# The version lives in two places by necessity - the constant the application
# shows and the changelog the operator reads - so the build checks that they
# agree. Forgetting to bump the version stops the build instead of shipping a
# file whose signature claims a version nobody described.
changelog_src = read('src/changelog.js')
top_entry = re.search(r"version:\s*'([^']+)',\s*[\r\n]+\s*date:\s*'([^']+)'", changelog_src)
if not top_entry:
    raise SystemExit('src/changelog.js: ne chytayetsya verhniy zapys')
if top_entry.group(1) != APP_VERSION:
    raise SystemExit('APP_VERSION (%s) ne zbihayetsya z changelog (%s)'
                     % (APP_VERSION, top_entry.group(1)))
if top_entry.group(2) != BUILD_DATE:
    raise SystemExit('BUILD_DATE (%s) ne zbihayetsya z changelog (%s)'
                     % (BUILD_DATE, top_entry.group(2)))
# Верхній запис - версія, яку саме збирають: вписати в неї хеш готового файла
# неможливо. Числа туди кладе tools/record-release.py наступним випуском.
_top_at = changelog_src.index(top_entry.group(1))
_top_block = changelog_src[_top_at:changelog_src.index('changes:', _top_at)]
if 'sha256:' in _top_block:
    raise SystemExit('verhniy zapys changelog nese sha256 - hesh potochnoyi zbirky '
                     'ne mozhe buty v niy samiy')

# --- vendored code is pinned -------------------------------------------------
# Leaflet is the only third-party code in the deliverable and lives in the
# repository rather than in a package manager. vendor/SHA256SUMS pins it: a
# quiet edit would otherwise ship with the next build and be signed with it.
vendor_bad = []
with io.open(os.path.join(ROOT, 'vendor/SHA256SUMS'), encoding='utf-8') as _fh:
    for line in _fh.read().strip().split('\n'):
        want, name = line.split()
        with open(os.path.join(ROOT, 'vendor', name), 'rb') as _vf:
            got = hashlib.sha256(_vf.read()).hexdigest()
        if got != want:
            vendor_bad.append('%s: %s zamist %s' % (name, got[:16], want[:16]))
if vendor_bad:
    raise SystemExit('vendor/ ne zbihayetsya z vendor/SHA256SUMS: ' + '; '.join(vendor_bad))

# The favicon is inlined as a data: URI, like every other asset.
# src/favicon.png comes from the supplied emblem via tools/make-favicon.py:
# it is scaled, never redrawn.
with open(os.path.join(ROOT, 'src/favicon.png'), 'rb') as _fh:
    FAVICON = 'data:image/png;base64,' + base64.b64encode(_fh.read()).decode('ascii')

# Leaflet's stylesheet references PNG sprites next to itself. Those relative
# URLs would resolve against file:// and 404. Every default marker is replaced
# by an inline-SVG divIcon, so the image references are stripped outright -
# this is what makes "no request other than tiles" verifiable.
leaflet_css = re.sub(r"url\((['\"]?)images/[^)]*\)", 'none', read('vendor/leaflet.css'))
# url(#...) is a same-document fragment (legacy VML behaviour hook), not a fetch.
still = re.findall(r"url\(\s*['\"]?(?!data:|#)[^)]*\)", leaflet_css)
if still:
    raise SystemExit('leaflet.css posylayetsya na zovnishni resursy: ' + ', '.join(still))


FONT_MIME = {'woff2': 'font/woff2', 'woff': 'font/woff', 'ttf': 'font/ttf', 'otf': 'font/otf'}


def inline_fonts(css):
    """url("./fonts/X") -> data: URI, so the deliverable stays one file."""
    def sub(m):
        file = m.group(1)
        ext = file.rsplit('.', 1)[-1].lower()
        mime = FONT_MIME.get(ext)
        if not mime:
            raise SystemExit('nevidomyy format shryfta: ' + file)
        with open(os.path.join(ROOT, 'src', 'fonts', file), 'rb') as fh:
            data = base64.b64encode(fh.read()).decode('ascii')
        return 'url(data:' + mime + ';base64,' + data + ')'
    return re.sub(r'''url\(\s*['"]?\./fonts/([^)'"]+?)['"]?\s*\)''', sub, css)


# --- minification ------------------------------------------------------------
# Дзеркало minifyJs / minifyCss з build.mjs: лише коментарі й відступи, жодних
# перейменувань і склеювання рядків. Обидва збирачі мають давати той самий
# байт, тож алгоритм тут повторюється один в один.
KEYWORDS_BEFORE_REGEX = {
    'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
    'case', 'do', 'else', 'yield', 'await', 'throw',
}

_WORD = re.compile(r'[\w$]')
_VALUE_BEFORE = re.compile(r'[\w$)\]]')


TIGHT = '{}()[];,:?=<>&|!*%'


def tight_js(a, b):
    # May the space between `a` and `b` go? Mirrors tightJs() in build.mjs.
    if a in ('', '\n', ' '):
        return True
    if a == '-' and b == '>':
        return False
    if a in TIGHT or b in TIGHT:
        return True
    return (a in '+-') != (b in '+-')


def tight_css(a, b):
    return a in ('', '\n', ' ') or a in '{};,:' or b in '{};,'


def minify_js(src):
    out = []
    i, n = 0, len(src)
    last = ''
    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ''
        if c in '"\'`':
            j = i + 1
            while j < n:
                if src[j] == '\\':
                    j += 2
                    continue
                if src[j] == c:
                    j += 1
                    break
                j += 1
            out.append(src[i:j])
            last = c
            i = j
            continue
        if c == '/' and nxt == '*':
            end = src.find('*/', i + 2)
            i = n if end < 0 else end + 2
            continue
        if c == '/' and nxt == '/':
            j = i
            while j < n and src[j] != '\n':
                j += 1
            i = j
            continue
        if c == '/':
            is_regex = (not _VALUE_BEFORE.match(last or ' ')) or last in KEYWORDS_BEFORE_REGEX
            if is_regex:
                j = i + 1
                in_class = False
                while j < n:
                    ch = src[j]
                    if ch == '\\':
                        j += 2
                        continue
                    if ch == '[':
                        in_class = True
                    elif ch == ']':
                        in_class = False
                    elif ch == '/' and not in_class:
                        j += 1
                        break
                    elif ch == '\n':
                        break
                    j += 1
                while j < n and 'a' <= src[j] <= 'z':
                    j += 1
                out.append(src[i:j])
                last = '/'
                i = j
                continue
        if _WORD.match(c):
            j = i
            while j < n and _WORD.match(src[j]):
                j += 1
            word = src[i:j]
            out.append(word)
            last = word
            i = j
            continue
        if c == ' ':
            if nxt != ' ' and not (nxt and tight_js(out[-1][-1] if out else '', nxt)):
                out.append(c)
            i += 1
            continue
        out.append(c)
        if not c.isspace():
            last = c
        i += 1
    text = ''.join(out)
    return '\n'.join(l for l in (x.strip() for x in text.split('\n')) if l)


def minify_css(src):
    out = []
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if c in '"\'':
            j = i + 1
            while j < n:
                if src[j] == '\\':
                    j += 2
                    continue
                if src[j] == c:
                    j += 1
                    break
                j += 1
            out.append(src[i:j])
            i = j
            continue
        if c == '/' and i + 1 < n and src[i + 1] == '*':
            end = src.find('*/', i + 2)
            i = n if end < 0 else end + 2
            continue
        if c == ' ':
            nxt = src[i + 1] if i + 1 < n else ''
            if nxt != ' ' and not (nxt and tight_css(out[-1][-1] if out else '', nxt)):
                out.append(c)
            i += 1
            continue
        out.append(c)
        i += 1
    text = ''.join(out)
    return '\n'.join(l for l in (x.strip() for x in text.split('\n')) if l)

# --- minifier self-test ------------------------------------------------------
# Ті самі випадки, що й у build.mjs: мінімізатор, який зʼїдає скісну риску
# всередині рядка, псує файл тихо.
MIN_CASES = [
    ('var s = "a // b";', 'var s="a // b";'),
    ("var s = 'text /* not a comment */ here';", "var s='text /* not a comment */ here';"),
    ('var u = "http://example.com/a";', 'var u="http://example.com/a";'),
    ('var re = /\\/\\*/;', 'var re=/\\/\\*/;'),
    ('return /x/.test(s);', 'return /x/.test(s);'),
    ('var half = (a + b) / 2; // hvist', 'var half=(a+b)/ 2;'),
    ('/* blok\n   na dva ryadky */\ncode();', 'code();'),
    ('  vidstup();  ', 'vidstup();'),
    ('var cls = /[",;\\n]/.test(s);', 'var cls=/[",;\\n]/.test(s);'),
    ('x = a + +b - -c + d++ + e;', 'x=a+ +b- -c+d++ +e;'),
    ('while (n-- > 0) { f(`a  b`); }', 'while(n-- >0){f(`a  b`);}'),
    ('if (/x/g in o) return typeof y;', 'if(/x/g in o)return typeof y;'),
]
for _inp, _want in MIN_CASES:
    _got = minify_js(_inp)
    if _got != _want:
        raise SystemExit('minifikator zipsuvav kod: %r -> %r, ochikuvalos %r'
                         % (_inp, _got, _want))
if minify_css('.a :hover > b, i { margin: 0 calc(1px + 2px); } /* nota */') != \
        '.a :hover > b,i{margin:0 calc(1px + 2px);}':
    raise SystemExit('minifikator styliv pratsyuye ne tak')

def safe_script(s):
    """Guard against a literal </script> inside any embedded script."""
    return re.sub(r'</script', r'<\\/script', s, flags=re.I)


APP_FILES = [
    'src/const.js', 'src/geo.js', 'src/zip.js', 'src/delta.js', 'src/parsers.js', 'src/analysis.js',
    'src/roads-data.js', 'src/roads.js', 'src/routes.js',
    'src/store.js', 'src/report.js', 'src/gazetteer.js',
    'src/integrity.js',
    'src/changelog.js',
    'src/vault.js',
    'src/bundle.js',
    'src/icons-vendor.js',
    'src/ui-core.js', 'src/ui-map.js', 'src/ui-routes.js', 'src/ui-app.js',
]

# Only as many releases as "What's new" shows: the rest of the history lives in
# README and RELEASES.md. Same cut as recentLog() in build.mjs.
LOG_KEEP = 12


def recent_log(src):
    head = '\n    {\n      version:'
    at = -1
    for _ in range(LOG_KEEP + 1):
        at = src.find(head, at + 1)
        if at < 0:
            return src
    end = src.find('\n  ];', at)
    if src[at - 1] != ',' or end < 0:
        raise SystemExit('src/changelog.js: cannot read the list')
    return src[:at - 1] + src[end:]


app = '\n'.join(minify_js(safe_script(recent_log(read(f)) if f == 'src/changelog.js' else read(f)))
                for f in APP_FILES)
leaflet_js = safe_script(read('vendor/leaflet.js'))
leaflet_ver = re.search(r'Leaflet (\d+\.\d+\.\d+)', read('vendor/leaflet.js')).group(1)

html = """<!DOCTYPE html>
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
<meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; script-src '%(csp1)s' '%(csp2)s'; style-src '%(csp3)s' '%(csp4)s'; img-src 'self' data: blob: %(tile)s; connect-src %(link)s %(roads)s; object-src 'none'; base-uri 'none'; form-action 'none';">
<!--
  The build signature: the size of this file and its SHA-256 taken with the 64
  digits below replaced by zeros. A file cannot contain its own digest, hence
  the zeroed field; the check in «Про застосунок» repeats the same zeroing.

  It catches a corrupted or truncated copy, not an attacker: whoever edits the
  application edits this line too. The digest to trust is the published one,
  computed by a tool that is not this file.
-->
<meta name="ea-build" content="v=%(version)s;date=%(date)s;size=%(size)s;sha256=%(sig)s">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="dark light">
<meta name="robots" content="noindex,nofollow">
<meta name="author" content="%(author)s">
<meta name="description" content="%(copyright)s">
<link rel="icon" type="image/png" href="%(favicon)s">
<link rel="license" href="%(repo)s/blob/main/LICENSE">
<title>Enemy Awareness %(dash)s зіставлення обізнаності ворога з точками інтересу</title>

<style>
/* ===== vendored Leaflet %(lver)s stylesheet (image refs stripped) ===== */
%(lcss)s
</style>

<style>
%(acss)s
</style>
</head>
<body>
%(shell)s

<script>
/* ===== vendored Leaflet, inlined ===== */
%(ljs)s
</script>

<script>
/* =============================================================================
 * Enemy Awareness %(dash)s application code.
 * Single namespace: globalThis.EA. Modules: CONST, geo, zip, parsers, matcher,
 * differ, store, report, gazetteer, ui.
 * ========================================================================== */
%(app)s
</script>
</body>
</html>
""" % {
    'tile': TILE_ORIGIN,
    'link': LINK_ORIGIN,
    'roads': ROADS_ORIGIN,
    'csp1': csp_placeholder(1),
    'csp2': csp_placeholder(2),
    'csp3': csp_placeholder(3),
    'csp4': csp_placeholder(4),
    'version': APP_VERSION,
    'date': BUILD_DATE,
    'size': SIZE_ZEROS,
    'sig': SIG_ZEROS,
    'author': AUTHOR,
    'copyright': COPYRIGHT,
    'favicon': FAVICON,
    'repo': REPO_URL,
    'dash': EN_DASH,
    'lver': leaflet_ver,
    'lcss': leaflet_css,
    'acss': minify_css(inline_fonts(read('src/styles.css'))),
    'shell': read('src/shell.html'),
    'ljs': leaflet_js,
    'app': app,
}

# --- sign the document -------------------------------------------------------
# Three substitutions, each keeping the length of what it replaces, so that a
# value written in one step stays true after the next:
#   1. the CSP hashes of the two inline scripts;
#   2. the byte size of the finished file;
#   3. its SHA-256, taken while the digest field is still zeros.
signed = html

# Only the document's own blocks: the application code contains the string
# "<style>" (the HTML export builds a stylesheet), and that is text in a script.
head_part = signed[:signed.index('</head>')]
blocks = (re.findall(r'<script>([\s\S]*?)</script>', signed) +
          re.findall(r'<style>([\s\S]*?)</style>', head_part))
if len(blocks) != 4:
    raise SystemExit('ochikuvalosya dva skrypty y dva styli, znaydeno %d' % len(blocks))
for i, body in enumerate(blocks):
    digest = 'sha256-' + sha256_b64(body)
    if len(digest) != len(csp_placeholder(i + 1)):
        raise SystemExit('dovzhyna hesha CSP zminylasya: ' + digest)
    signed = signed.replace(csp_placeholder(i + 1), digest, 1)

byte_size = len(signed.encode('utf-8'))
signed = signed.replace('size=' + SIZE_ZEROS, 'size=%09d' % byte_size, 1)
signed = signed.replace('sha256=' + SIG_ZEROS,
                        'sha256=' + sha256_hex(signed.encode('utf-8')), 1)

OUT = os.path.join(ROOT, 'enemy-awareness.html')
with io.open(OUT, 'w', encoding='utf-8', newline='\n') as fh:
    fh.write(signed)

# The value an outside tool prints: `sha256sum -c SHA256SUMS`, `Get-FileHash`,
# `certutil -hashfile`. This is the check that survives tampering, because it
# is not performed by the file being checked.
with open(OUT, 'rb') as _fh:
    out_bytes = _fh.read()
public_hash = sha256_hex(out_bytes)
with io.open(os.path.join(ROOT, 'SHA256SUMS'), 'w', encoding='utf-8', newline='\n') as fh:
    fh.write(public_hash + '  enemy-awareness.html\n')

size = os.path.getsize(OUT)
out = sys.stdout
out.write('enemy-awareness.html  %.1f KB\n' % (size / 1024.0))

# --- post-build assertions: the privacy claims must hold in the artefact -----
built = read('enemy-awareness.html')
app_only = built[built.index('Enemy Awareness %s application code' % EN_DASH):]

# Call sites, not bare words: the privacy banner legitimately names these APIs
# in its explanatory text, and that must not trip the assertion.
banned = [
    (r'new\s+XMLHttpRequest', 'new XMLHttpRequest'),
    (r'new\s+WebSocket', 'new WebSocket'),
    (r'\.sendBeacon\s*\(', 'navigator.sendBeacon()'),
    (r'new\s+EventSource', 'new EventSource'),
    (r'importScripts\s*\(', 'importScripts()'),
    (r'navigator\.connection', 'navigator.connection'),
]
problems = [label for pat, label in banned if re.search(pat, app_only)]

# Two network calls, not one: a link to a map is fetched directly so the
# operator does not have to download and open the file by hand. The guarantee
# is now "exactly one call site", and the build counts it.
fetch_calls = len(re.findall(r'[^.\w]fetch\s*\(', app_only))
if fetch_calls != 2:
    problems.append('fetch() у коді застосунку %d разів, має бути рівно два' % fetch_calls)

# Every host in the artefact is named here, comments included. Stripping
# comments first looked safer and was not: the stripper has no idea what a
# string is, and the tile origin with its wildcard opens a comment that runs to
# the next star-slash and takes the constants after it with it.
urls = re.findall(r'https?://[^\s"\'`)<;]+', built)
allowed_hosts = [
    'arcgisonline.com',   # the one tile origin (Esri World Imagery)
    'www.opengis.net',    # KML XML namespace (never requested)
    'www.w3.org',         # XML/SVG namespaces (never requested)
    'leafletjs.com',      # <a href> in Leaflet's attribution prefix
    'github.com',         # repository and licence links; navigation only
    'mt1.google.com',     # tiles, one of the imagery providers (img-src)
    'www.google.com',     # the map-link export (connect-src); the address is
                          # built from EA.CONST.MAP_LINK_ORIGIN, never from the
                          # pasted link
    'overpass-api.de',    # roads of a whole district (connect-src); the request
                          # carries a district number, never a coordinate
    'delta.mil.gov.ua',   # the monitor an imported object came from: an
                          # <a href> the operator clicks, never a request, and
                          # deliberately NOT in connect-src
    'bugs.chromium.org',    # cited in vendored Leaflet comments
    'bugzilla.mozilla.org', # cited in vendored Leaflet comments
]
foreign = []
for u in sorted(set(urls)):
    host = re.sub(r'^https?://', '', u).split('/')[0].split('?')[0].split('#')[0]
    host = re.sub(r'^\{s\}\.', '', host)
    host = re.sub(r'^\*\.', '', host)
    if not any(host == h or host.endswith('.' + h) for h in allowed_hosts):
        foreign.append(u)

# The artefact must carry no trace of externally supplied source files or of
# anyone's local paths. A regression here is a disclosure, not a cosmetic slip.
PRIVATE_MARKERS = [
    (r'[A-Za-z]:[\\/]{1,2}Users[\\/]', 'lokalnyy shlyah Windows'),
    (r'OneDrive', 'OneDrive'),
    (r'scratchpad', 'sluzhbovyy katalog'),
]
leaks = [label for pat, label in PRIVATE_MARKERS
         if re.search(pat, built, re.IGNORECASE)]

# Project rule: the em dash is not used anywhere.
em_dashes = built.count(EM_DASH)


# --- the signature must hold in the artefact ---------------------------------
# The check inside the application finds the digest by the marker below, so the
# marker must occur exactly once; a second occurrence anywhere would make the
# check read the wrong 64 bytes. Then the whole procedure is repeated here:
# zero the field, hash, compare. A build that cannot verify its own signature
# must not be shipped.
MARKER = 'sha256' + '='
marker_count = built.count(MARKER)
sig_at = built.index(MARKER) + len(MARKER)
embedded = built[sig_at:sig_at + 64]
zeroed = built[:sig_at] + SIG_ZEROS + built[sig_at + 64:]
recomputed = sha256_hex(zeroed.encode('utf-8'))
declared_size = int(re.search(r'name="ea-build"[^>]*size=(\d+)', built).group(1))
sig_problems = []
if marker_count != 1:
    sig_problems.append('marker pidpysu traplyayetsya %d raz(y)' % marker_count)
if recomputed != embedded:
    sig_problems.append('hesh ne shodytsya')
if declared_size != len(out_bytes):
    sig_problems.append('rozmir ne shodytsya')

out.write('perevirka:\n')
out.write('  zaboroneni merezhevi API: ' + (', '.join(problems) if problems else 'nemaye') + '\n')
out.write('  storonni URL: ' + (', '.join(foreign) if foreign else 'nemaye') + '\n')
out.write('  dovhi tire (em dash): ' + str(em_dashes) + '\n')
out.write('  slidy storonnih dzherel: ' + (', '.join(leaks) if leaks else 'nemaye') + '\n')
out.write('  pidpys zbirky: ' + (', '.join(sig_problems) if sig_problems else 'shodytsya') + '\n')

if problems or foreign or em_dashes or leaks or sig_problems:
    out.write('ZBIRKA NE PROYSHLA PEREVIRKU\n')
    raise SystemExit(1)
