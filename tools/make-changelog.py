#!/usr/bin/env python3
"""Write the changelog section of README.md from src/changelog.js.

    python tools/make-changelog.py

One source, two readers: the application shows EA.CHANGELOG in
«Про застосунок → Що нового», and README carries the same list between the
markers below. Editing README by hand would put the two out of step, so the
section is generated; the file to edit is src/changelog.js.

Exit code 1 means the section changed - useful in a check before a commit:

    python tools/make-changelog.py --check
"""
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
START = '<!-- CHANGELOG:START -->'
END = '<!-- CHANGELOG:END -->'


def read(rel):
    with io.open(os.path.join(ROOT, rel), encoding='utf-8') as fh:
        return fh.read()


def parse_entries(src):
    """src/changelog.js is data, not code: read it with a regex rather than
    running it, so the tool needs no JavaScript engine."""
    body = src[src.index('EA.CHANGELOG = ['):]
    entries = []
    # Між version/date і changes можуть стояти інші поля (розмір, хеш випуску),
    # тож шукаємо їх нежадібно, а не впритул одне за одним.
    for block in re.finditer(
            r"version:\s*'([^']+)',\s*date:\s*'([^']+)',[\s\S]*?changes:\s*\[(.*?)\]\s*\}",
            body, re.S):
        version, date, raw = block.group(1), block.group(2), block.group(3)
        lines = []
        # Each change is one or more single-quoted chunks joined by +.
        for item in re.finditer(r"((?:'(?:[^'\\]|\\.)*'\s*\+?\s*)+)", raw):
            text = ''.join(re.findall(r"'((?:[^'\\]|\\.)*)'", item.group(1)))
            text = text.replace("\\'", "'").strip()
            if text:
                lines.append(text)
        entries.append((version, date, lines))
    if not entries:
        raise SystemExit('src/changelog.js: записів не знайдено')
    return entries


def render(entries):
    out = []
    for version, date, lines in entries:
        out.append('### %s – %s' % (version, date))
        out.append('')
        for line in lines:
            out.append('- %s' % line)
        out.append('')
    return '\n'.join(out).rstrip()


def main():
    entries = parse_entries(read('src/changelog.js'))
    section = render(entries)

    path = os.path.join(ROOT, 'README.md')
    with io.open(path, encoding='utf-8', newline='') as fh:
        readme = fh.read()
    nl = '\r\n' if '\r\n' in readme else '\n'
    if START not in readme or END not in readme:
        raise SystemExit('README.md: немає маркерів %s / %s' % (START, END))

    head = readme[:readme.index(START) + len(START)]
    tail = readme[readme.index(END):]
    updated = head + nl + nl + section.replace('\n', nl) + nl + nl + tail

    if updated == readme:
        sys.stdout.write('README.md: розділ змін уже актуальний\n')
        return 0
    if '--check' in sys.argv:
        sys.stdout.write('README.md: розділ змін застарів, запустіть без --check\n')
        return 1
    with io.open(path, 'w', encoding='utf-8', newline='') as fh:
        fh.write(updated)
    sys.stdout.write('README.md: розділ змін оновлено (%d версій)\n' % len(entries))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
