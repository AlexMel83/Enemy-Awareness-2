#!/usr/bin/env python3
"""Minimal PNG reader/writer (stdlib only).

The build machine has no imaging library, and the project rule is "no
dependencies", so the few operations the favicon needs - decode, recolour,
box-filter resize, encode - are implemented here directly.

Supports the colour types actually produced by common exporters:
truecolour (2), truecolour+alpha (6), greyscale (0), greyscale+alpha (4)
and palette (3), at 8 bits per channel. Interlaced files are rejected.
"""
import struct
import zlib


def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def read(path):
    """Return (width, height, pixels) with pixels as a flat RGBA bytearray."""
    with open(path, 'rb') as fh:
        data = fh.read()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('не PNG')

    pos = 8
    idat = bytearray()
    palette = None
    trns = None
    width = height = depth = ctype = None
    while pos < len(data):
        (length,) = struct.unpack('>I', data[pos:pos + 4])
        ctag = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctag == b'IHDR':
            width, height, depth, ctype, _, _, interlace = struct.unpack('>IIBBBBB', chunk)
            if depth != 8:
                raise ValueError('підтримується лише 8 біт на канал, тут %d' % depth)
            if interlace:
                raise ValueError('черезрядковий PNG не підтримується')
        elif ctag == b'PLTE':
            palette = chunk
        elif ctag == b'tRNS':
            trns = chunk
        elif ctag == b'IDAT':
            idat += chunk
        elif ctag == b'IEND':
            break

    raw = zlib.decompress(bytes(idat))
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    stride = width * channels

    # Undo the per-scanline filters.
    out = bytearray(stride * height)
    prev = bytearray(stride)
    p = 0
    for y in range(height):
        ft = raw[p]
        p += 1
        line = bytearray(raw[p:p + stride])
        p += stride
        if ft == 1:
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 0xFF
        elif ft == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif ft == 3:
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ft == 4:
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                up = prev[i]
                ul = prev[i - channels] if i >= channels else 0
                line[i] = (line[i] + _paeth(left, up, ul)) & 0xFF
        elif ft != 0:
            raise ValueError('невідомий фільтр рядка %d' % ft)
        out[y * stride:(y + 1) * stride] = line
        prev = line

    # Normalise to RGBA.
    px = bytearray(width * height * 4)
    for i in range(width * height):
        s = i * channels
        d = i * 4
        if ctype == 6:
            px[d:d + 4] = out[s:s + 4]
        elif ctype == 2:
            px[d:d + 3] = out[s:s + 3]
            px[d + 3] = 255
        elif ctype == 0:
            g = out[s]
            px[d] = px[d + 1] = px[d + 2] = g
            px[d + 3] = 255
        elif ctype == 4:
            g = out[s]
            px[d] = px[d + 1] = px[d + 2] = g
            px[d + 3] = out[s + 1]
        elif ctype == 3:
            idx = out[s]
            px[d] = palette[idx * 3]
            px[d + 1] = palette[idx * 3 + 1]
            px[d + 2] = palette[idx * 3 + 2]
            px[d + 3] = trns[idx] if trns and idx < len(trns) else 255
    return width, height, px


def write(path, width, height, px):
    """Write a flat RGBA bytearray as an 8-bit RGBA PNG."""
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)                       # filter: none
        raw += px[y * stride:(y + 1) * stride]

    def chunk(tag, payload):
        return (struct.pack('>I', len(payload)) + tag + payload +
                struct.pack('>I', zlib.crc32(tag + payload) & 0xFFFFFFFF))

    out = b'\x89PNG\r\n\x1a\n'
    out += chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
    out += chunk(b'IDAT', zlib.compress(bytes(raw), 9))
    out += chunk(b'IEND', b'')
    with open(path, 'wb') as fh:
        fh.write(out)
    return len(out)


def resize(width, height, px, nw, nh):
    """Box-filter downscale (the only direction the favicon needs)."""
    out = bytearray(nw * nh * 4)
    for y in range(nh):
        y0 = y * height // nh
        y1 = max(y0 + 1, (y + 1) * height // nh)
        for x in range(nw):
            x0 = x * width // nw
            x1 = max(x0 + 1, (x + 1) * width // nw)
            r = g = b = a = n = 0
            for yy in range(y0, y1):
                base = yy * width
                for xx in range(x0, x1):
                    s = (base + xx) * 4
                    al = px[s + 3]
                    # Weight colour by alpha so transparent pixels do not wash
                    # the edges out to grey.
                    r += px[s] * al
                    g += px[s + 1] * al
                    b += px[s + 2] * al
                    a += al
                    n += 1
            d = (y * nw + x) * 4
            if a:
                out[d] = min(255, r // a)
                out[d + 1] = min(255, g // a)
                out[d + 2] = min(255, b // a)
            out[d + 3] = a // n if n else 0
    return out
