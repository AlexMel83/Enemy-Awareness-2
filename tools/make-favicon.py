#!/usr/bin/env python3
"""Turn the emblem in src/emblem.png into the application favicon.

The emblem is a square picture on a near-black background. It is only scaled
down; the background is flattened to one colour first, because its faint noise
is invisible on a browser tab but inflates the PNG.

Nothing is redrawn - every visible pixel comes from the source file.

    python tools/make-favicon.py [size]
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import png  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'src', 'emblem.png')
OUT = os.path.join(ROOT, 'src', 'favicon.png')
SIZE = int(sys.argv[1]) if len(sys.argv) > 1 else 128

BACKGROUND = (0x0E, 0x0F, 0x11)
DARK = 48      # brightest channel below this is background, not drawing

w, h, px = png.read(SRC)
if w != h:
    raise SystemExit('src/emblem.png: a square picture is expected, got %dx%d' % (w, h))

flat = bytearray(px)
for i in range(0, len(flat), 4):
    if max(flat[i], flat[i + 1], flat[i + 2]) < DARK:
        flat[i], flat[i + 1], flat[i + 2] = BACKGROUND
    flat[i + 3] = 255

size = png.write(OUT, SIZE, SIZE, png.resize(w, h, flat, SIZE, SIZE))
print('src/favicon.png  %dx%d, %d bytes' % (SIZE, SIZE, size))
