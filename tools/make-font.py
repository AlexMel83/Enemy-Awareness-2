#!/usr/bin/env python3
"""Subset the interface font and write it as WOFF2.

    python tools/make-font.py

Why: the deliverable carries the font inside itself, and a full variable TTF in
base64 was 273 KB of a 958 KB file - more than a quarter of everything, for
glyphs the application never draws. Subsetting to the alphabets it actually
shows and compressing with WOFF2 leaves the same typeface at a fraction of the
size.

What stays: Latin-1, the Cyrillic block with the Ukrainian letters, the
typographic punctuation the interface uses, and the variable weight axis, cut
to 400-800 - the weights the design asks for.

What happens to a character outside the subset: the browser falls back to a
system font for that one character. A name in an unexpected alphabet stays
readable; only its shape differs.

Needs fonttools with WOFF2 support (a build-time tool, never shipped):

    python -m pip install "fonttools[woff]"
"""
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'src', 'fonts', 'Mulish-VariableFont_wght.ttf')
OUT = os.path.join(ROOT, 'src', 'fonts', 'Mulish-subset.woff2')

# Latin-1 covers the interface and most transliterated names; the Cyrillic
# block covers Ukrainian, including ґ і ї є, plus the neighbours a foreign file
# may bring. The rest is punctuation this project actually types: lapkas,
# dashes, the middle dot, the arrow in «→», the degree sign, the numero.
UNICODES = ','.join([
    'U+0020-007E',          # ASCII
    'U+00A0-00FF',          # Latin-1 supplement
    'U+0100-017F',          # Latin Extended-A (ś, ż у польських назвах)
    'U+0400-045F',          # кирилиця
    'U+0490-0491',          # ґ Ґ
    'U+2010-2027',          # тире, лапки, крапки
    'U+02BC',               # апостроф-модифікатор
    'U+2030-2044',          # проміле, штрихи, дроб
    'U+20AC,U+20B4',        # € ₴
    'U+2116',               # №
    'U+2190-2193',          # стрілки
    'U+2212',               # мінус
    'U+00B0,U+00B7',        # ° ·
    'U+2713,U+2717',        # ✓ ✗ у тестових звітах
])


def main():
    try:
        from fontTools import subset
        from fontTools.ttLib import TTFont
        from fontTools.varLib import instancer
    except ImportError:
        sys.stderr.write('Потрібен fonttools: python -m pip install "fonttools[woff]"\n')
        return 1

    before = os.path.getsize(SRC)
    args = [
        SRC,
        '--output-file=' + OUT,
        '--flavor=woff2',
        '--unicodes=' + UNICODES,
        # Змінна вісь ваги лишається: інтерфейс просить від 400 до 800 з одного
        # файла, і статичні накреслення довелося б класти окремо.
        '--layout-features=kern,liga,calt,locl',
        '--name-IDs=1,2,3,4,5,6',
        '--no-hinting',
        '--desubroutinize',
    ]
    subset.main(args)
    font = TTFont(OUT)
    font = instancer.instantiateVariableFont(font, {'wght': (400, 400, 800)})
    font.flavor = 'woff2'
    font.save(OUT)

    after = os.path.getsize(OUT)
    out = sys.stdout
    out.write('%s\n' % os.path.relpath(OUT, ROOT))
    out.write('  було:  %6.1f КБ (TTF)\n' % (before / 1024.0))
    out.write('  стало: %6.1f КБ (WOFF2), у base64 близько %.0f КБ\n'
              % (after / 1024.0, after * 4 / 3 / 1024.0))
    out.write('  економія в делівераблі: близько %.0f КБ\n'
              % ((before - after) * 4 / 3 / 1024.0))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
