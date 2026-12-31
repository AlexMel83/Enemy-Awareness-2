#!/usr/bin/env python3
"""Записати розмір і SHA-256 кожного випуску: у RELEASES.md і в перелік змін.

    python tools/record-release.py

Навіщо. `SHA256SUMS` описує **поточний** файл. Але копії розходяться по руках і
живуть довго: до аналітика може потрапити збірка тримісячної давнини, і питання
«чи це справжній 1.7.1» має мати відповідь, не пов'язану з тим, що лежить у
репозиторії сьогодні.

Звідки беруться числа. Кожен випуск лишився в історії git разом із самим
делівераблом, а версія записана в його підписі (`<meta name="ea-build">`). Скрипт
проходить історію, бере файл із тегу версії (а без тегу - останній її коміт) і рахує розмір та SHA-256
того файла - того самого, що дає `sha256sum`.

Куди пишуться.

  RELEASES.md       - таблиця всіх випусків; лежить поза збіркою, тож може
                      містити й поточну версію.
  src/changelog.js  - ті самі числа поруч із переліком змін, які застосунок
                      показує в «Про застосунок → Що нового».

Чому в changelog.js немає числа для поточної версії: вписати у файл його власний
хеш неможливо - хеш зміниться від самого вписування. Поточну збірку описує підпис
у `<head>` і `SHA256SUMS`; у переліку вона отримає свої числа з наступним
випуском.
"""
import hashlib
import io
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DELIVERABLE = 'enemy-awareness.html'
RELEASES = os.path.join(ROOT, 'RELEASES.md')
CHANGELOG = os.path.join(ROOT, 'src', 'changelog.js')

META = re.compile(rb'name="ea-build" content="v=([^;"]+);date=([^;"]+);size=(\d+);')


def version_key(v):
    """Порядок версій, що терпить бета-суфікс.

    «1.12.0.b» - бета тієї самої версії: вона старіша за 1.12.0 і новіша за
    1.11.0. Числові частини читаються числами, перша нечислова обриває
    перелік і стає міткою, яка опускає версію нижче за випуск без мітки.
    """
    nums, tag = [], ''
    for part in v.split('.'):
        if part.isdigit():
            nums.append(int(part))
        else:
            tag = part
            break
    return (tuple(nums), 0 if tag else 1, tag)


def from_git():
    """{версія: (дата, розмір, sha256)} з історії делівераблу."""
    log = subprocess.run(
        ['git', 'log', '--format=%H %ad', '--date=short', '--', DELIVERABLE],
        capture_output=True, text=True, cwd=ROOT).stdout.strip()
    found = {}
    if not log:
        return found
    for line in log.split('\n'):          # від новіших до старіших
        commit, date = line.split()
        blob = subprocess.run(['git', 'show', commit + ':' + DELIVERABLE],
                              capture_output=True, cwd=ROOT).stdout
        m = META.search(blob)
        if not m:
            continue
        ver = m.group(1).decode()
        if ver not in found:              # перший згори = останній коміт версії
            found[ver] = (m.group(2).decode(), len(blob), hashlib.sha256(blob).hexdigest())
    # Тег точніший за «останній коміт версії»: у гілці наступної версії номер
    # ще старий, а файл уже інший, і в перелік потрапив би хеш проміжної збірки.
    for ver in list(found):
        got = subprocess.run(['git', 'show', 'refs/tags/v' + ver + ':' + DELIVERABLE],
                             capture_output=True, cwd=ROOT)
        m = META.search(got.stdout) if got.returncode == 0 else None
        if m and m.group(1).decode() == ver:
            found[ver] = (m.group(2).decode(), len(got.stdout),
                          hashlib.sha256(got.stdout).hexdigest())
    return found


def from_worktree():
    """Поточний зібраний файл, якщо він є і несе підпис."""
    p = os.path.join(ROOT, DELIVERABLE)
    if not os.path.exists(p):
        return None
    with open(p, 'rb') as fh:
        blob = fh.read()
    m = META.search(blob)
    if not m:
        return None
    return (m.group(1).decode(), m.group(2).decode(), len(blob),
            hashlib.sha256(blob).hexdigest())


def write_releases(rows, current):
    lines = [
        '# Випуски',
        '',
        'Розмір і SHA-256 кожної випущеної збірки. Це те саме число, яке дають',
        '`sha256sum`, `Get-FileHash` і `certutil` - копію будь-якого віку є з чим',
        'звірити, не покладаючись на те, що лежить у репозиторії сьогодні.',
        '',
        '```bash',
        'sha256sum enemy-awareness.html                       # Linux, macOS',
        'Get-FileHash enemy-awareness.html -Algorithm SHA256  # Windows PowerShell',
        '```',
        '',
        'Перелік складає `python tools/record-release.py` з історії git, а не рука.',
        'Файл лежить **поза** збіркою: інакше запис хеша змінював би файл, хеш якого',
        'записують.',
        '',
        '| Версія | Дата | Розмір, байт | SHA-256 |',
        '|---|---|---:|---|',
    ]
    for ver in sorted(rows, key=version_key, reverse=True):
        date, size, sha = rows[ver]
        mark = ' **(поточна)**' if current and ver == current else ''
        lines.append('| %s%s | %s | %s | `%s` |' % (ver, mark, date, '{:,}'.format(size).replace(',', ' '), sha))
    lines += [
        '',
        'Версій, старших за появу підпису збірки, у переліку немає: у тих файлах',
        'не було чого фіксувати.',
        '',
    ]
    with io.open(RELEASES, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write('\n'.join(lines))


def update_changelog(rows, current):
    """Дописати size/sha256 у записи переліку змін - крім поточного."""
    with io.open(CHANGELOG, encoding='utf-8', newline='') as fh:
        src = fh.read()
    nl = '\r\n' if '\r\n' in src else '\n'
    out = src
    added = 0
    for ver, (date, size, sha) in rows.items():
        if ver == current:
            continue
        head = "      version: '%s'," % ver
        if head not in out:
            continue
        block_start = out.index(head)
        block_end = out.index('changes:', block_start)
        if 'sha256:' in out[block_start:block_end]:
            continue
        date_line = out.index("      date: '", block_start)
        date_end = out.index(nl, date_line) + len(nl)
        insert = ("      size: %d,%s      sha256: '%s',%s" % (size, nl, sha, nl))
        out = out[:date_end] + insert + out[date_end:]
        added += 1
    if added:
        with io.open(CHANGELOG, 'w', encoding='utf-8', newline='') as fh:
            fh.write(out)
    return added


def main():
    rows = from_git()
    cur = from_worktree()
    current = None
    if cur:
        ver, date, size, sha = cur
        current = ver
        rows[ver] = (date, size, sha)     # робоча копія свіжіша за історію

    if not rows:
        sys.stderr.write('історії делівераблу немає' + chr(10))
        return 1

    write_releases(rows, current)
    added = update_changelog(rows, current)

    out = sys.stdout
    out.write('RELEASES.md: %d випусків%s' % (len(rows), chr(10)))
    out.write('src/changelog.js: дописано числа для %d версій%s' % (added, chr(10)))
    if current:
        out.write('поточна %s чисел у переліку не має: вписати у файл його власний '
                  'хеш неможливо, для неї є підпис збірки й SHA256SUMS%s' % (current, chr(10)))
    if added:
        # Перелік змін лежить усередині делівераблу, тож дописані числа роблять
        # зібраний файл несинхронним із джерелами, доки його не перезібрано.
        out.write('%sПерелік змін змінився: перезберіть і запустіть ще раз - '
                  'другий прохід лише оновить рядок поточної версії.%s' % (chr(10), chr(10)))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
