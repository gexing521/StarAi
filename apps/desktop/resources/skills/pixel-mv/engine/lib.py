import os
from pathlib import Path
from functools import lru_cache
import numpy as np, math, random
from PIL import Image, ImageDraw, ImageFont, ImageChops

W, H = 480, 270
@lru_cache(maxsize=1)
def _font_source():
    """Use the installed CJK face without writing into the bundled skill."""
    override = os.environ.get("PIXEL_MV_FONT")
    if override:
        return Path(override).expanduser(), 0
    windows_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    candidates = [
        (Path("/System/Library/Fonts/Hiragino Sans GB.ttc"), 1),
        (windows_fonts / "msyh.ttc", 0),
        (windows_fonts / "simhei.ttf", 0),
        (Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"), 2),
        (Path("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"), 2),
        (Path("/System/Library/Fonts/PingFang.ttc"), 0),
    ]
    for path, index in candidates:
        if path.is_file():
            return path, index
    raise OSError("Install a Chinese font or set PIXEL_MV_FONT to a Chinese TTF/TTC/OTF file.")


@lru_cache(maxsize=None)
def font(sz, idx=1):
    path, face = _font_source()
    # The original drawing library uses Hiragino's regular (0) and bold (1).
    if path.name == "Hiragino Sans GB.ttc" and not os.environ.get("PIXEL_MV_FONT"):
        face = idx
    return ImageFont.truetype(str(path), sz, index=face)


def C(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))

def mix(a, b, f):
    f = max(0.0, min(1.0, f))
    return tuple(int(a[i] + (b[i] - a[i]) * f) for i in range(3))

def smooth(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)

BAYER = (np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]) + 0.5) / 16

OUT = (38, 26, 40)

# ---------------------------------------------------------------- gradients
def grad(w, h, stops, q=3):
    ys = np.arange(h)
    p = ys / max(1, h - 1)
    pos = np.array([s[0] for s in stops], float)
    cols = np.array([s[1] for s in stops], float)
    idx = np.clip(np.searchsorted(pos, p, side='right') - 1, 0, len(pos) - 2)
    f = np.clip((p - pos[idx]) / (pos[idx + 1] - pos[idx]), 0, 1)
    th = BAYER[ys[:, None] % 4, np.arange(w)[None, :] % 4]
    fq = f * q
    base = np.floor(fq)
    rem = fq - base
    level = np.clip((base[:, None] + (rem[:, None] > th)) / q, 0, 1)
    c = cols[idx][:, None, :] * (1 - level[..., None]) + cols[idx + 1][:, None, :] * level[..., None]
    return Image.fromarray(c.astype(np.uint8), 'RGB')

def dither_mask(w, h, amount, seed=0):
    """boolean mask, True where pixel 'on' for amount 0..1 (ordered dither)"""
    th = BAYER[np.arange(h)[:, None] % 4, np.arange(w)[None, :] % 4]
    return th < amount

def dissolve(a, b, f):
    """pixel dither transition from a to b"""
    if f <= 0: return a
    if f >= 1: return b
    th = BAYER[np.arange(H)[:, None] % 4, np.arange(W)[None, :] % 4]
    # coarse 2x2 blocks for chunkier look
    th2 = BAYER[(np.arange(H)[:, None] // 2) % 4, (np.arange(W)[None, :] // 2) % 4]
    m = th2 < f
    A = np.array(a); B = np.array(b)
    A[m] = B[m]
    return Image.fromarray(A)

def outline(img, col=OUT):
    a = np.array(img)
    al = a[..., 3] > 0
    d = np.zeros_like(al)
    d[1:, :] |= al[:-1, :]; d[:-1, :] |= al[1:, :]
    d[:, 1:] |= al[:, :-1]; d[:, :-1] |= al[:, 1:]
    o = d & ~al
    a[o] = (*col, 255)
    return Image.fromarray(a, 'RGBA')

def paste(dst, spr, x, y):
    dst.paste(spr, (int(round(x)), int(round(y))), spr)

def tint(img, col):
    """multiply RGB by col (ambient light)"""
    return ImageChops.multiply(img, Image.new('RGB', img.size, col))

def glow(layer_draw, x, y, r, col, k=1.0):
    """stepped pixel glow onto a black RGB layer (additive later)"""
    steps = [(1.0, 0.16), (0.7, 0.28), (0.42, 0.45), (0.2, 0.7)]
    for rr, inten in steps:
        R = max(1, int(r * rr))
        c = tuple(int(v * inten * k) for v in col)
        layer_draw.ellipse([x - R, y - R * 0.8, x + R, y + R * 0.8], fill=c)

def add_lights(img, lights):
    if not lights: return img
    layer = Image.new('RGB', img.size, (0, 0, 0))
    ld = ImageDraw.Draw(layer)
    for L in sorted(lights, key=lambda l: -l[2]):
        glow(ld, *L)
    # lighter-merge each light would be nicer; use screen with stepped
    return ImageChops.add(img, layer)

def text_mask(txt, sz, idx=1):
    f = font(sz, idx)
    bb = f.getbbox(txt)
    w, h = bb[2] - bb[0] + 2, bb[3] - bb[1] + 2
    m = Image.new('L', (w, h), 0)
    d = ImageDraw.Draw(m); d.fontmode = '1'
    d.text((1 - bb[0], 1 - bb[1]), txt, font=f, fill=255)
    return m

def draw_text(img, txt, x, y, sz, col, idx=1, out=None, center=False):
    m = text_mask(txt, sz, idx)
    if center: x -= m.width // 2
    if out:
        for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
            img.paste(out, (x + dx, y + dy), m)
    img.paste(col, (x, y), m)
    return m.width

# ---------------------------------------------------------------- persons
PERSON_KINDS = {
    'scholar': dict(robe=C('#e4f0f0'), shade=C('#a9c4cf'), sash=C('#3b6d8e'), acc=C('#3b6d8e'), hair=C('#1d1a26')),
    'lady': dict(robe=C('#f7d3da'), shade=C('#dd9fb3'), sash=C('#b23a55'), acc=C('#b23a55'), hair=C('#1d1a26')),
    'rider': dict(robe=C('#b0302e'), shade=C('#7a1f2a'), sash=C('#e8b84e'), acc=C('#e8b84e'), hair=C('#1d1a26')),
    'kid': dict(robe=C('#f59a48'), shade=C('#c96a32'), sash=C('#d03b3b'), acc=C('#fff0c8'), hair=C('#1d1a26')),
    'kid2': dict(robe=C('#7cc07a'), shade=C('#4f8f5a'), sash=C('#d03b3b'), acc=C('#fff0c8'), hair=C('#1d1a26')),
    'clown': dict(robe=C('#f2d85a'), shade=C('#c9a838'), sash=C('#3a8a5a'), acc=C('#d03b3b'), hair=C('#1d1a26')),
    'opera': dict(robe=C('#f4f2fb'), shade=C('#b9b6d6'), sash=C('#2f74b5'), acc=C('#e05a8a'), hair=C('#1d1a26')),
    'peddler': dict(robe=C('#9c7550'), shade=C('#6f5238'), sash=C('#3f3a36'), acc=C('#e8dcc0'), hair=C('#1d1a26')),
    'boatman': dict(robe=C('#6f7f8f'), shade=C('#4c5866'), sash=C('#2d2b30'), acc=C('#cfc6b0'), hair=C('#1d1a26')),
}
NPC_ROBES = [('#c86b5a', '#94483f'), ('#6b8fb8', '#4a6a8f'), ('#8fae6a', '#66804a'), ('#d6b46a', '#a88a48'),
             ('#9a7bb0', '#6f5888'), ('#e0c8a8', '#b49c80'), ('#5a7a78', '#3f5856'), ('#b85a7a', '#8a3f5a')]
SKIN, SKIN_S, BLUSH = C('#f6d1aa'), C('#dca37f'), C('#ee9a8e')
WHITE = (250, 250, 246)
_spr_cache = {}

def npc_kind(i):
    r = random.Random(i * 7919)
    a, b = NPC_ROBES[r.randrange(len(NPC_ROBES))]
    hat = r.choice(['bun', 'cap', 'straw', 'bun', 'lady'])
    return ('npc', C(a), C(b), hat, r.choice([C('#2b2730'), C('#3a3a40'), C('#e8e0d0')]))

def person(kind, walk=0, arm='down', look=0, blink=False, flut=0, mouth=0, facing=1):
    key = (kind, walk, arm, look, blink, flut, mouth, facing)
    if key in _spr_cache: return _spr_cache[key]
    im = Image.new('RGBA', (32, 46), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx = 14
    if isinstance(kind, tuple):
        _, robe, shade, hat, sashc = kind
        P = dict(robe=robe, shade=shade, sash=sashc, acc=sashc, hair=C('#1d1a26'))
        style = 'npc_' + hat
    else:
        P = PERSON_KINDS[kind]; style = kind
    robe, shade, sash, acc, hair = P['robe'], P['shade'], P['sash'], P['acc'], P['hair']
    bob = 1 if walk in (1, 3) else 0
    off = [0, 2, 0, -2][walk % 4]
    by = 2 + (0 if bob else 0)
    # shoes
    shoe = (40, 34, 44)
    d.rectangle([cx + 1 + off, 42, cx + 4 + off, 43], fill=shoe)
    d.rectangle([cx - 4 - off, 42, cx - 1 - off, 43], fill=shoe)
    yb = bob  # body offset up when bob
    # back sleeve
    d.polygon([(cx - 5, 21 - yb), (cx - 2, 21 - yb), (cx - 2, 32 - yb), (cx - 7, 31 - yb)], fill=shade)
    # robe body
    sway = off // 2
    d.polygon([(cx - 5, 20 - yb), (cx + 4, 20 - yb), (cx + 7 + sway, 41), (cx - 7 + sway, 41)], fill=robe)
    d.polygon([(cx - 5, 20 - yb), (cx - 1, 20 - yb), (cx - 2 + sway, 41), (cx - 7 + sway, 41)], fill=shade)
    d.line([(cx - 7 + sway, 41), (cx + 7 + sway, 41)], fill=shade)
    if style == 'clown':
        for yy in range(22, 41, 4):
            d.line([(cx - 5, yy - yb), (cx + 6, yy - yb)], fill=acc)
    if style == 'opera':
        for yy, xx in ((30, cx + 2), (34, cx - 1), (37, cx + 4)):
            d.point([(xx, yy), (xx + 1, yy), (xx, yy + 1)], fill=acc)
        d.line([(cx - 6 + sway, 39), (cx + 6 + sway, 39)], fill=P['sash'])
    if style == 'rider':
        d.line([(cx - 6 + sway, 39), (cx + 6 + sway, 39)], fill=acc)
        d.point([(cx + 1, 31 - yb), (cx + 3, 34 - yb), (cx - 2, 36)], fill=acc)
    # collar
    d.line([(cx + 1, 20 - yb), (cx + 4, 26 - yb)], fill=acc)
    d.line([(cx - 1, 20 - yb), (cx + 2, 26 - yb)], fill=WHITE if style not in ('opera',) else acc)
    # sash
    d.rectangle([cx - 5, 27 - yb, cx + 5, 28 - yb], fill=sash)
    d.line([(cx - 4, 29 - yb), (cx - 4, 33 - yb)], fill=sash)
    # front arm
    if arm == 'down':
        d.polygon([(cx + 1, 21 - yb), (cx + 5, 21 - yb), (cx + 7, 31 - yb), (cx + 2, 32 - yb)], fill=robe)
        d.line([(cx + 2, 32 - yb), (cx + 7, 31 - yb)], fill=shade)
        d.rectangle([cx + 5, 32 - yb, cx + 6, 33 - yb], fill=SKIN)
    elif arm == 'forward':
        d.polygon([(cx + 1, 21 - yb), (cx + 5, 21 - yb), (cx + 9, 24 - yb), (cx + 8, 28 - yb), (cx + 2, 28 - yb)], fill=robe)
        d.line([(cx + 8, 24 - yb), (cx + 8, 28 - yb)], fill=shade)
        d.rectangle([cx + 9, 25 - yb, cx + 10, 26 - yb], fill=SKIN)
    elif arm == 'up':
        d.polygon([(cx + 1, 22 - yb), (cx + 4, 20 - yb), (cx + 8, 12 - yb), (cx + 10, 14 - yb), (cx + 5, 24 - yb)], fill=robe)
        d.rectangle([cx + 8, 10 - yb, cx + 9, 11 - yb], fill=SKIN)
    elif arm == 'chin':
        d.polygon([(cx + 1, 21 - yb), (cx + 5, 21 - yb), (cx + 7, 27 - yb), (cx + 6, 19 - yb), (cx + 3, 28 - yb)], fill=robe)
        d.polygon([(cx + 2, 21 - yb), (cx + 6, 21 - yb), (cx + 7, 26 - yb), (cx + 3, 27 - yb)], fill=robe)
        d.rectangle([cx + 6, 17 - yb, cx + 7, 19 - yb], fill=SKIN)
    elif arm == 'head':
        d.polygon([(cx + 1, 21 - yb), (cx + 4, 20 - yb), (cx + 6, 10 - yb), (cx + 8, 11 - yb), (cx + 5, 24 - yb)], fill=robe)
        d.rectangle([cx + 4, 7 - yb, cx + 6, 9 - yb], fill=SKIN)
    # head
    hy = 9 - yb
    d.rectangle([cx - 3, hy, cx + 4, hy + 9], fill=SKIN)
    d.point([(cx - 3, hy), (cx + 4, hy), (cx - 3, hy + 9), (cx + 4, hy + 9)], fill=(0, 0, 0, 0))
    d.point([(cx - 1, hy + 5)], fill=SKIN_S)
    ey = hy + 4 - look
    if blink:
        d.line([(cx + 1, ey + 1), (cx + 2, ey + 1)], fill=hair)
    else:
        d.rectangle([cx + 2, ey, cx + 2, ey + 1], fill=hair)
        d.point([(cx + 3, ey)], fill=(60, 50, 70))
    d.point([(cx + 3, hy + 6)], fill=BLUSH)
    if mouth:
        d.rectangle([cx + 3, hy + 7, cx + 4, hy + 8], fill=(150, 60, 70))
    else:
        d.point([(cx + 4, hy + 7)], fill=(190, 110, 100))
    # hair base (back of head on left)
    d.rectangle([cx - 4, hy - 1, cx + 3, hy + 2], fill=hair)
    d.rectangle([cx - 4, hy - 1, cx - 1, hy + 7], fill=hair)
    d.point([(cx + 4, hy + 1), (cx + 2, hy + 3)], fill=hair)
    # styles
    if style == 'scholar':
        d.rectangle([cx - 2, hy - 5, cx + 1, hy - 1], fill=hair)
        d.line([(cx - 2, hy - 2), (cx + 1, hy - 2)], fill=WHITE)
        rib = [(cx - 3, hy - 3), (cx - 4, hy - 2 + flut), (cx - 5, hy - 2 + flut), (cx - 6, hy - 1), (cx - 7, hy - 1 + flut), (cx - 8, hy + flut)]
        for i, p in enumerate(rib):
            d.point([p, (p[0], p[1] + 1)], fill=WHITE)
    elif style in ('lady', 'npc_lady'):
        d.rectangle([cx - 6, hy + 1, cx - 3, hy + 17], fill=hair)
        d.rectangle([cx - 4, hy - 6, cx + 1, hy - 1], fill=hair)
        d.rectangle([cx - 6, hy - 4, cx - 4, hy - 1], fill=hair)
        if style == 'lady':
            d.point([(cx + 2, hy - 4), (cx + 3, hy - 5), (cx + 4, hy - 6)], fill=C('#f2c94c'))
            d.point([(cx + 4, hy - 5)], fill=C('#f2c94c'))
            d.rectangle([cx - 6, hy - 6, cx - 5, hy - 5], fill=C('#e04a5a'))
            d.point([(cx - 7, hy - 3)], fill=C('#e04a5a'))
    elif style == 'kid' or style == 'kid2':
        d.rectangle([cx - 4, hy - 4, cx - 2, hy - 1], fill=hair)
        d.rectangle([cx + 1, hy - 4, cx + 3, hy - 1], fill=hair)
        d.point([(cx - 3, hy - 4), (cx + 2, hy - 4)], fill=C('#e04040'))
    elif style == 'rider':
        d.rectangle([cx - 4, hy - 4, cx + 4, hy], fill=C('#22202a'))
        d.line([(cx - 4, hy - 1), (cx + 4, hy - 1)], fill=C('#e8b84e'))
        d.line([(cx - 9, hy - 3 + flut), (cx - 5, hy - 2)], fill=C('#22202a'))
        d.point([(cx + 1, hy - 5)], fill=C('#e8b84e'))
    elif style in ('peddler', 'npc_straw', 'boatman'):
        hc = C('#d9b878') if style != 'boatman' else C('#c9a868')
        d.polygon([(cx - 8, hy + 1), (cx + 9, hy + 1), (cx + 1, hy - 5)], fill=hc)
        d.line([(cx - 8, hy + 1), (cx + 9, hy + 1)], fill=mix(hc, (0, 0, 0), 0.3))
    elif style == 'npc_cap':
        d.rectangle([cx - 4, hy - 3, cx + 3, hy], fill=C('#2b2a33'))
        d.line([(cx - 7, hy - 1), (cx - 4, hy - 1)], fill=C('#2b2a33'))
    elif style == 'npc_bun':
        d.rectangle([cx - 2, hy - 4, cx + 1, hy - 1], fill=hair)
    elif style == 'clown':
        d.rectangle([cx + 1, hy + 2, cx + 4, hy + 6], fill=WHITE)
        d.rectangle([cx + 2, ey, cx + 2, ey + 1], fill=hair)
        d.rectangle([cx - 3, hy - 3, cx + 3, hy], fill=C('#2b2a33'))
        d.point([(cx, hy - 4)], fill=C('#d03b3b'))
    elif style == 'opera':
        d.rectangle([cx + 1, hy + 3, cx + 4, hy + 6], fill=C('#f08aa0'))
        d.rectangle([cx + 2, ey, cx + 2, ey + 1], fill=hair)
        d.rectangle([cx - 5, hy - 3, cx + 4, hy], fill=C('#2f74b5'))
        for xx in range(cx - 5, cx + 5, 2):
            d.point([(xx, hy - 4)], fill=C('#f2c94c'))
            d.point([(xx + 1, hy - 2)], fill=WHITE)
        d.rectangle([cx - 7, hy, cx - 5, hy + 14], fill=hair)
        d.rectangle([cx + 3, hy - 6, cx + 4, hy - 4], fill=C('#e04a5a'))
        d.rectangle([cx - 6, hy - 6, cx - 5, hy - 4], fill=C('#e04a5a'))
    spr = outline(im)
    if facing < 0: spr = spr.transpose(Image.FLIP_LEFT_RIGHT)
    _spr_cache[key] = spr
    return spr

def draw_person(img, kind, x, feet, t=0, walking=False, arm='down', look=0, facing=1, mouth=0, speed=8, seed=0):
    walk = int(t * speed) % 4 if walking else 0
    blink = ((t + seed * 0.37) % 3.7) < 0.12
    flut = int(t * 6 + seed) % 2
    spr = person(kind, walk, arm, look, blink, flut, mouth, facing)
    x0 = x - 14 if facing > 0 else x - (32 - 14)
    paste(img, spr, x0, feet - 43)

# ---------------------------------------------------------------- props
def lantern_spr(lit=True, kind='red'):
    key = ('lan', lit, kind)
    if key in _spr_cache: return _spr_cache[key]
    im = Image.new('RGBA', (9, 13), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    body = C('#e8402e') if kind == 'red' else C('#f6c050')
    if lit: body = mix(body, (255, 230, 160), 0.25)
    d.rectangle([3, 0, 5, 1], fill=C('#e8b84e'))
    d.ellipse([0, 2, 8, 9], fill=body)
    d.line([(2, 3), (2, 8)], fill=mix(body, (255, 255, 220), 0.4))
    d.line([(4, 2), (4, 9)], fill=mix(body, (0, 0, 0), 0.2))
    d.rectangle([3, 9, 5, 10], fill=C('#e8b84e'))
    d.line([(4, 11), (4, 12)], fill=C('#e8b84e'))
    spr = outline(im)
    _spr_cache[key] = spr
    return spr

def lotus_spr(lit=True, written=False):
    key = ('lotus', lit, written)
    if key in _spr_cache: return _spr_cache[key]
    im = Image.new('RGBA', (15, 11), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    pk, pk2, wh = C('#f48aa8'), C('#d65a84'), C('#fff1f4')
    d.rectangle([6, 1, 8, 5], fill=C('#fff4c8') if lit else C('#e8e0c8'))
    if lit:
        d.point([(7, 0)], fill=C('#ffd050'))
    d.polygon([(1, 6), (4, 2), (6, 7)], fill=pk)
    d.polygon([(13, 6), (10, 2), (8, 7)], fill=pk)
    d.polygon([(3, 8), (7, 3), (11, 8)], fill=pk2)
    d.point([(4, 2), (10, 2), (7, 3)], fill=wh)
    d.rectangle([2, 8, 12, 9], fill=C('#5a9a5a'))
    if written:
        d.point([(6, 2), (7, 3), (6, 4), (8, 2), (8, 4)], fill=(40, 30, 40))
    spr = outline(im)
    _spr_cache[key] = spr
    return spr

def sky_lantern_spr():
    key = 'skylan'
    if key in _spr_cache: return _spr_cache[key]
    im = Image.new('RGBA', (7, 9), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.polygon([(0, 1), (6, 1), (5, 7), (1, 7)], fill=C('#ffcf6a'))
    d.line([(0, 1), (6, 1)], fill=C('#ffe9b0'))
    d.rectangle([2, 7, 4, 8], fill=C('#ff8a3a'))
    _spr_cache[key] = im
    return im

def draw_hanging_lantern(img, x, y, t, lit, lights, seed=0, kind='red', amp=1.0):
    sw = int(round(math.sin(t * 2.2 + seed) * 1.0 * amp))
    d = ImageDraw.Draw(img)
    d.line([(x, y - 3), (x + sw, y)], fill=(60, 40, 40))
    paste(img, lantern_spr(lit, kind), x + sw - 4, y)
    if lit is not None and lights is not None and lit:
        lights.append((x + sw, y + 6, 22, (255, 150, 60), 1.0))

def water(img, y0, y1, top, bot, t, seed=1, hi=None, density=1.0, speed=1.0, x_off=0):
    w = img.width
    g = grad(w, y1 - y0, [(0, top), (1, bot)])
    img.paste(g, (0, y0))
    d = ImageDraw.Draw(img)
    hi = hi or mix(top, (255, 255, 255), 0.35)
    r = random.Random(seed)
    n = int((y1 - y0) * w / 260 * density)
    for i in range(n):
        yy = y0 + int((r.random() ** 1.3) * (y1 - y0))
        depth = (yy - y0) / max(1, y1 - y0)
        L = int(3 + depth * 10 * r.random() + 2)
        ph = r.random() * 6.28
        sp = (r.random() * 6 + 3) * speed
        xx = (r.random() * w * 1.5 + t * sp - x_off * (0.5 + depth)) % (w + 40) - 20
        if math.sin(t * 2.0 + ph) > -0.2:
            c = hi if r.random() < 0.6 else mix(top, bot, 0.5 + 0.5 * r.random())
            d.line([(xx, yy), (xx + L, yy)], fill=c)

def reflection(img, x, y0, y1, col, t, seed=0, width=3):
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    for yy in range(int(y0), int(y1), 2):
        if r.random() < 0.75:
            jit = int(math.sin(t * 4 + yy * 0.7 + seed) * 2)
            ww = max(1, int(width * (1 - (yy - y0) / max(1, (y1 - y0))) + 1))
            d.line([(x - ww + jit, yy), (x + ww + jit, yy)], fill=col)

def particles(img, t, n, seed, cols, area=(0, 0, W, H), vy=12, wind=8, amp=6, size=1, rot=True):
    d = ImageDraw.Draw(img)
    x0, y0, x1, y1 = area
    r = random.Random(seed)
    for i in range(n):
        bx, by = r.random(), r.random()
        sp = 0.6 + r.random() * 0.8
        ph = r.random() * 6.28
        c = cols[i % len(cols)]
        x = x0 + (bx * (x1 - x0) + wind * sp * t + math.sin(t * 1.3 + ph) * amp) % (x1 - x0)
        y = y0 + (by * (y1 - y0) + vy * sp * t) % (y1 - y0)
        if size == 1:
            if rot and int(t * 4 + ph) % 2:
                d.point([(x, y), (x + 1, y)], fill=c)
            else:
                d.point([(x, y), (x, y + 1)], fill=c)
        else:
            d.rectangle([x, y, x + size - 1, y + size - 1], fill=c)
            d.point([(x + size, y + 1)], fill=mix(c, (0, 0, 0), 0.25))

def stars(img, t, n, seed, area, col=(255, 250, 230)):
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    x0, y0, x1, y1 = area
    for i in range(n):
        x, y = x0 + r.random() * (x1 - x0), y0 + (r.random() ** 1.4) * (y1 - y0)
        tw = math.sin(t * (1 + r.random() * 3) + r.random() * 6)
        if r.random() < 0.12:
            if tw > -0.3:
                d.point([(x, y), (x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)], fill=mix(col, (180, 180, 255), 0.3))
                d.point([(x, y)], fill=(255, 255, 255))
        elif tw > -0.6:
            d.point([(x, y)], fill=mix(col, (120, 120, 180), r.random() * 0.6))

def cloud(d, x, y, w, col, shade):
    d.ellipse([x, y, x + w * 0.5, y + w * 0.28], fill=col)
    d.ellipse([x + w * 0.25, y - w * 0.12, x + w * 0.8, y + w * 0.25], fill=col)
    d.ellipse([x + w * 0.55, y + w * 0.02, x + w, y + w * 0.28], fill=col)
    d.rectangle([x + w * 0.1, y + w * 0.18, x + w * 0.92, y + w * 0.28], fill=col)
    d.line([(x + w * 0.12, y + w * 0.28), (x + w * 0.9, y + w * 0.28)], fill=shade)

def roof(d, x0, x1, y, h, col, ridge, curl=4):
    """chinese roof with upturned eaves; y = eave line"""
    d.polygon([(x0 - 2, y), (x1 + 2, y), (x1 - h * 0.6, y - h), (x0 + h * 0.6, y - h)], fill=col)
    # tile lines
    sh = mix(col, (0, 0, 0), 0.25)
    for xx in range(int(x0 + 2), int(x1 - 1), 3):
        top = y - h + 2
        d.line([(xx, y - 1), (xx, max(top, y - h + 1))], fill=sh)
    d.line([(x0 - 2, y), (x1 + 2, y)], fill=ridge)
    d.line([(x0 - 2, y + 1), (x1 + 2, y + 1)], fill=mix(col, (0, 0, 0), 0.45))
    d.rectangle([x0 + h * 0.6 - 2, y - h - 2, x1 - h * 0.6 + 2, y - h], fill=ridge)
    # curls
    d.line([(x0 - 2, y), (x0 - 2 - curl, y - curl)], fill=ridge)
    d.line([(x1 + 2, y), (x1 + 2 + curl, y - curl)], fill=ridge)
    d.point([(x0 + h * 0.6 - 4, y - h - 4), (x1 - h * 0.6 + 4, y - h - 4)], fill=ridge)
    d.line([(x0 + h * 0.6 - 3, y - h - 3), (x0 + h * 0.6 - 2, y - h - 2)], fill=ridge)
    d.line([(x1 - h * 0.6 + 3, y - h - 3), (x1 - h * 0.6 + 2, y - h - 2)], fill=ridge)

ROOF = C('#4d5872'); RIDGE = C('#2c3146')
PILLAR = C('#a8382e'); BEAM = C('#6b3a2a'); WALL = C('#eadfc6'); WOOD = C('#8a5a3a')

def shop(img, x, ground, w, h, sign=None, night=False, seed=0, lanterns=None, wins=None, kind=0, story2=False):
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    top = ground - h
    wall = mix(WALL, (200, 180, 150), r.random() * 0.4)
    d.rectangle([x, top, x + w, ground], fill=wall)
    # base stones
    d.rectangle([x, ground - 4, x + w, ground], fill=C('#8f8a86'))
    d.line([(x, ground - 4), (x + w, ground - 4)], fill=C('#6f6a6a'))
    # pillars
    for px_ in (x, x + w - 3) + ((x + w // 2 - 1,) if w > 70 else ()):
        d.rectangle([px_, top, px_ + 3, ground - 4], fill=PILLAR)
        d.line([(px_, top), (px_, ground - 4)], fill=mix(PILLAR, (255, 255, 255), 0.25))
    d.rectangle([x, top, x + w, top + 4], fill=BEAM)
    d.line([(x, top + 5), (x + w, top + 5)], fill=C('#d9a441'))
    # front: open counter or lattice
    mode = kind % 3
    winc = C('#ffd27a') if night else C('#5a3a2c')
    if mode == 0:
        # lattice windows both sides, door middle
        ww = max(4, (w - 16) // 2 - 6)
        wy0 = top + min(12, max(5, h // 3))
        wh = max(3, (h - 30) // 2)
        for wx in (x + 6, x + w - 6 - ww):
            d.rectangle([wx, wy0, wx + ww, wy0 + wh], fill=winc)
            for gx in range(wx + 3, wx + ww, 4):
                d.line([(gx, wy0), (gx, wy0 + wh)], fill=BEAM)
            for gy in range(wy0 + 3, wy0 + wh, 4):
                d.line([(wx, gy), (wx + ww, gy)], fill=BEAM)
            d.rectangle([wx, wy0, wx + ww, wy0 + wh], outline=BEAM)
            if wins is not None and night: wins.append((wx + ww // 2, wy0 + wh // 2, ww))
        dx = x + w // 2 - 7
        d.rectangle([dx, min(top + 16, ground - 8), dx + 14, ground - 4], fill=C('#3a2420') if not night else C('#f0a850'))
        d.line([(dx + 7, min(top + 16, ground - 8)), (dx + 7, ground - 4)], fill=BEAM)
        if wins is not None and night: wins.append((dx + 7, ground - 14, 14))
    elif mode == 1:
        # open shop counter with goods
        d.rectangle([x + 5, top + 10, x + w - 5, max(top + 10, ground - 14)], fill=C('#4a2e24') if not night else C('#e09848'))
        d.rectangle([x + 3, ground - 16, x + w - 3, ground - 6], fill=WOOD)
        d.line([(x + 3, ground - 16), (x + w - 3, ground - 16)], fill=C('#b88a5a'))
        gcols = [C('#e85a4a'), C('#f2c94c'), C('#7cc07a'), C('#6b9ad8'), C('#f4f0e0')]
        for gx in range(x + 8, x + w - 8, 5):
            c = gcols[r.randrange(len(gcols))]
            d.rectangle([gx, ground - 20, gx + 3, ground - 17], fill=c)
        for gx in range(x + 8, x + w - 10, 7):
            c = gcols[r.randrange(len(gcols))]
            d.rectangle([gx, top + 14, gx + 4, min(top + 22, ground - 16)], fill=c) if h > 34 else None
            d.line([(gx + 2, top + 10), (gx + 2, top + 14)], fill=C('#3a2a20'))
        if wins is not None and night: wins.append((x + w // 2, top + 25, w - 10))
    else:
        # cloth shop with hanging fabrics
        d.rectangle([x + 5, min(top + 10, ground - 6), x + w - 5, ground - 6], fill=C('#3a2a28') if not night else C('#d88840'))
        fcols = [C('#e86a7a'), C('#6aa8d8'), C('#f2d27a'), C('#8ad0a0'), C('#c88ae0')]
        for i, gx in enumerate(range(x + 8, x + w - 10, 8)):
            c = fcols[(i + seed) % len(fcols)]
            d.rectangle([gx, top + 10, gx + 5, min(top + 34 + (i % 3) * 4, ground - 8)], fill=c)
            d.line([(gx + 5, top + 10), (gx + 5, min(top + 34 + (i % 3) * 4, ground - 8))], fill=mix(c, (0, 0, 0), 0.3))
        if wins is not None and night: wins.append((x + w // 2, top + 30, w - 10))
    roof(d, x - 4, x + w + 4, top, 14, ROOF, RIDGE)
    if story2:
        t2 = top - 14 - 26
        d.rectangle([x + 8, t2, x + w - 8, top - 14], fill=wall)
        d.rectangle([x + 8, t2, x + w - 8, t2 + 3], fill=BEAM)
        for wx in range(x + 14, x + w - 20, 16):
            d.rectangle([wx, t2 + 8, wx + 10, t2 + 20], fill=winc)
            d.line([(wx + 5, t2 + 8), (wx + 5, t2 + 20)], fill=BEAM)
            d.line([(wx, t2 + 14), (wx + 10, t2 + 14)], fill=BEAM)
            if wins is not None and night: wins.append((wx + 5, t2 + 14, 10))
        d.rectangle([x + 4, top - 16, x + w - 4, top - 14], fill=BEAM)
        for bx in range(x + 6, x + w - 4, 4):
            d.line([(bx, top - 22), (bx, top - 16)], fill=BEAM)
        d.line([(x + 4, top - 22), (x + w - 4, top - 22)], fill=BEAM)
        roof(d, x + 4, x + w - 4, t2, 12, ROOF, RIDGE)
    if sign:
        sx = x + w - 20 if kind % 2 == 0 else x + 8
        d.rectangle([sx, top + 8, sx + 11, top + 26], fill=C('#2a2026'))
        d.rectangle([sx + 1, top + 9, sx + 10, top + 25], fill=C('#c9393a') if kind % 2 else C('#1f3a3a'))
        m = text_mask(sign, 9, 1)
        img.paste(C('#f6d26a'), (sx + 6 - m.width // 2, top + 17 - m.height // 2), m)
    if lanterns is not None:
        lanterns.append((x + 8, top + 7))
        lanterns.append((x + w - 8, top + 7))

def far_city(img, y, seed, col, w=None, h=40, pagoda_x=None):
    w = w or img.width
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    x = -10
    while x < w + 10:
        bw = r.randint(18, 40); bh = r.randint(6, h // 2)
        d.rectangle([x, y - bh, x + bw, y + 40], fill=col)
        d.polygon([(x - 4, y - bh), (x + bw + 4, y - bh), (x + bw - 4, y - bh - 6), (x + 4, y - bh - 6)], fill=col)
        d.point([(x - 5, y - bh - 1), (x + bw + 5, y - bh - 1)], fill=col)
        x += bw + r.randint(-4, 6)
    if pagoda_x is not None:
        pw = 26
        for i in range(7):
            ww = pw - i * 3
            yy = y - 10 - i * 11
            d.rectangle([pagoda_x - ww // 2 + 3, yy - 8, pagoda_x + ww // 2 - 3, yy], fill=col)
            d.polygon([(pagoda_x - ww // 2 - 3, yy - 8), (pagoda_x + ww // 2 + 3, yy - 8), (pagoda_x + ww // 2 - 2, yy - 12), (pagoda_x - ww // 2 + 2, yy - 12)], fill=col)
            d.point([(pagoda_x - ww // 2 - 4, yy - 9), (pagoda_x + ww // 2 + 4, yy - 9)], fill=col)
        d.line([(pagoda_x, y - 10 - 7 * 11 - 12), (pagoda_x, y - 10 - 6 * 11 - 12)], fill=col)

def willow(img, x, y, t, leaf, leaf2, trunk=C('#5a4434'), size=1.0, seed=0, strands=26):
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    s = size
    d.polygon([(x - 4 * s, y), (x + 4 * s, y), (x + 2 * s, y - 50 * s), (x - 1 * s, y - 50 * s)], fill=trunk)
    d.line([(x, y - 40 * s), (x - 18 * s, y - 62 * s)], fill=trunk, width=max(1, int(2 * s)))
    d.line([(x, y - 44 * s), (x + 20 * s, y - 64 * s)], fill=trunk, width=max(1, int(2 * s)))
    d.ellipse([x - 34 * s, y - 80 * s, x + 34 * s, y - 50 * s], fill=leaf2)
    d.ellipse([x - 26 * s, y - 84 * s, x + 26 * s, y - 58 * s], fill=leaf)
    for i in range(strands):
        sx = x - 34 * s + r.random() * 68 * s
        sy = y - 62 * s + r.random() * 10 * s
        L = (24 + r.random() * 40) * s
        ph = r.random() * 6.28
        c = leaf if r.random() < 0.5 else leaf2
        prev = (sx, sy)
        for k in range(1, int(L) + 1, 2):
            dx = math.sin(t * 1.6 + ph + k * 0.05) * (k / L) * 5 * s
            p = (sx + dx, sy + k)
            d.line([prev, p], fill=c)
            prev = p

def blossom_tree(img, x, y, t, petal, petal2, trunk=C('#5a3c34'), size=1.0, seed=0):
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    s = size
    d.polygon([(x - 4 * s, y), (x + 4 * s, y), (x + 3 * s, y - 34 * s), (x - 2 * s, y - 34 * s)], fill=trunk)
    d.line([(x, y - 30 * s), (x - 20 * s, y - 52 * s)], fill=trunk, width=max(1, int(2 * s)))
    d.line([(x + 1, y - 28 * s), (x + 22 * s, y - 50 * s)], fill=trunk, width=max(1, int(2 * s)))
    for i in range(16):
        bx = x + (r.random() - 0.5) * 64 * s
        by = y - 40 * s - r.random() * 34 * s
        rr = (6 + r.random() * 8) * s
        sw = math.sin(t * 1.2 + i) * 0.8
        d.ellipse([bx - rr + sw, by - rr * 0.8, bx + rr + sw, by + rr * 0.8], fill=petal2 if i % 3 == 0 else petal)
    for i in range(30):
        bx = x + (r.random() - 0.5) * 66 * s
        by = y - 38 * s - r.random() * 38 * s
        d.point([(bx, by)], fill=mix(petal, (255, 255, 255), 0.6))

def bridge(img, cx, y, w, h, col, shade, rail=True):
    """stone arch bridge; y = water line"""
    d = ImageDraw.Draw(img)
    x0, x1 = cx - w // 2, cx + w // 2
    d.polygon([(x0, y), (x0 + w * 0.2, y - h), (x1 - w * 0.2, y - h), (x1, y)], fill=col)
    ar = w * 0.22
    d.chord([cx - ar, y - h * 0.8, cx + ar, y + h * 0.8], 180, 360, fill=shade)
    for xx in range(int(x0 + 6), int(x1 - 4), 6):
        d.line([(xx, y - h + 2), (xx, y - h + 4)], fill=shade)
    if rail:
        d.line([(x0 + w * 0.2 - 6, y - h * 0.6 - 6), (x0 + w * 0.2, y - h - 6), (x1 - w * 0.2, y - h - 6), (x1 - w * 0.2 + 6, y - h * 0.6 - 6)], fill=shade, width=2)
        for xx in range(int(x0 + w * 0.2), int(x1 - w * 0.2) + 1, 8):
            d.rectangle([xx, y - h - 8, xx + 1, y - h], fill=shade)

def boat(img, x, y, t, facing=1, canopy=True):
    """wupeng boat; (x,y)=center at waterline"""
    im = Image.new('RGBA', (70, 26), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    hull, hull2 = C('#6a4632'), C('#4a2e22')
    d.polygon([(2, 15), (68, 13), (62, 22), (10, 22)], fill=hull)
    d.line([(2, 15), (68, 13)], fill=C('#9a6a48'))
    d.line([(8, 19), (64, 18)], fill=hull2)
    if canopy:
        d.chord([22, 3, 50, 27], 180, 360, fill=C('#2f2c34'))
        for xx in range(25, 49, 4):
            d.line([(xx, 6), (xx, 14)], fill=C('#46424e'))
        d.line([(23, 14), (49, 14)], fill=C('#1e1c22'))
    spr = outline(im)
    if facing < 0: spr = spr.transpose(Image.FLIP_LEFT_RIGHT)
    bob = math.sin(t * 2.0) * 1.0
    paste(img, spr, x - 35, y - 20 + bob)
    return bob

def stone_ground(img, y0, y1, base, line, seed=0, x_off=0):
    d = ImageDraw.Draw(img)
    d.rectangle([0, y0, img.width, y1], fill=base)
    r = random.Random(seed)
    row = 0
    yy = y0
    while yy < y1:
        hgt = 5 + row // 2
        d.line([(0, yy), (img.width, yy)], fill=line)
        off = (row * 7 + x_off) % 14
        for xx in range(-14 + int(off), img.width + 14, 14 + row):
            d.line([(xx, yy), (xx, yy + hgt)], fill=line)
        yy += hgt
        row += 1

def ripple_ring(img, x, y, t, col):
    d = ImageDraw.Draw(img)
    for k in range(2):
        ph = (t * 0.8 + k * 0.5) % 1
        rr = 3 + ph * 10
        if ph < 0.85:
            d.ellipse([x - rr, y - rr * 0.3, x + rr, y + rr * 0.3], outline=col)

# ---------------------------------------------------------------- shared scene helpers (firework, gate, mist...)
def new(w=W, h=H, col=(0, 0, 0)):
    return Image.new('RGB', (w, h), col)

def up2(img):
    return img.resize((img.width * 2, img.height * 2), Image.NEAREST)

def firework(img, x, y, age, col, n=18, R=34, seed=0):
    if age < 0 or age > 1.6: return []
    d = ImageDraw.Draw(img)
    if age < 0.35:
        yy = y + (0.35 - age) / 0.35 * 80
        d.point([(x, yy), (x, yy + 1)], fill=(255, 230, 180))
        return []
    a = (age - 0.35) / 1.25
    r = R * (1 - (1 - a) ** 2)
    fade = 1 - a
    c = mix((40, 30, 60), col, fade * 1.2)
    c2 = mix((40, 30, 60), (255, 250, 220), fade)
    rnd = random.Random(seed)
    for i in range(n):
        ang = i / n * 6.283 + rnd.random() * 0.2
        px_, py_ = x + math.cos(ang) * r, y + math.sin(ang) * r + a * a * 10
        d.point([(px_, py_), (px_ + 1, py_)], fill=c)
        px2, py2 = x + math.cos(ang) * r * 0.7, y + math.sin(ang) * r * 0.7 + a * a * 8
        if a < 0.7: d.point([(px2, py2)], fill=c2)
    return [(x, y, int(R * 1.4 * fade + 4), tuple(int(v * 0.6) for v in col), fade)]

def note(d, x, y, col):
    d.rectangle([x, y + 4, x + 2, y + 6], fill=col)
    d.line([(x + 2, y), (x + 2, y + 5)], fill=col)
    d.line([(x + 3, y), (x + 5, y + 1)], fill=col)

def birds(img, t, n, seed, area, col):
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    x0, y0, x1, y1 = area
    for i in range(n):
        x = x0 + (r.random() * (x1 - x0) + t * (14 + r.random() * 8)) % (x1 - x0 + 40) - 20
        y = y0 + r.random() * (y1 - y0) + math.sin(t * 1.5 + i) * 3
        f = int(t * 6 + i) % 2
        if f:
            d.point([(x - 2, y - 1), (x - 1, y), (x, y), (x + 1, y), (x + 2, y - 1)], fill=col)
        else:
            d.point([(x - 2, y + 1), (x - 1, y), (x, y), (x + 1, y), (x + 2, y + 1)], fill=col)

def mist(img, y, t, col, alpha=0.45, seed=0, h=14):
    a = np.array(img).astype(float)
    r = random.Random(seed)
    m = np.zeros(a.shape[:2], bool)
    xs = np.arange(img.width)
    for k in range(3):
        ph = r.random() * 6
        top = (y + k * h / 3 + np.sin(xs / 37 + t * 0.3 + ph) * 3).astype(int)
        for yy in range(h // 2):
            row = np.clip(top + yy, 0, img.height - 1)
            th = BAYER[row % 4, xs % 4]
            on = th < alpha * (1 - abs(yy - h / 4) / (h / 4 + 1))
            m[row[on], xs[on]] = True
    a[m] = a[m] * 0.45 + np.array(col) * 0.55
    return Image.fromarray(a.astype(np.uint8))

def gate_far(img, cx, wall_y, col_wall, col_roof, plaque=True, scale=1.0):
    d = ImageDraw.Draw(img)
    d.rectangle([0, wall_y, img.width, wall_y + 40], fill=col_wall)
    for xx in range(0, img.width, 8):
        d.rectangle([xx, wall_y - 3, xx + 4, wall_y], fill=col_wall)
    d.line([(0, wall_y + 6), (img.width, wall_y + 6)], fill=mix(col_wall, (0, 0, 0), 0.15))
    # gate arch
    d.rectangle([cx - 10, wall_y + 16, cx + 10, wall_y + 40], fill=mix(col_wall, (0, 0, 0), 0.5))
    d.ellipse([cx - 10, wall_y + 10, cx + 10, wall_y + 24], fill=mix(col_wall, (0, 0, 0), 0.5))
    # tower
    d.rectangle([cx - 34, wall_y - 22, cx + 34, wall_y], fill=C('#9a2e28'))
    for xx in range(cx - 32, cx + 33, 9):
        d.line([(xx, wall_y - 22), (xx, wall_y)], fill=C('#c0483a'))
    roof(d, cx - 40, cx + 40, wall_y - 22, 10, col_roof, mix(col_roof, (0, 0, 0), 0.4), curl=5)
    d.rectangle([cx - 24, wall_y - 46, cx + 24, wall_y - 34], fill=C('#9a2e28'))
    roof(d, cx - 30, cx + 30, wall_y - 46, 12, col_roof, mix(col_roof, (0, 0, 0), 0.4), curl=5)
    if plaque:
        d.rectangle([cx - 8, wall_y - 45, cx + 8, wall_y - 36], fill=C('#e8b84e'))
        d.rectangle([cx - 7, wall_y - 44, cx + 7, wall_y - 37], fill=C('#1c2c4c'))
        d.point([(cx - 4, wall_y - 41), (cx - 3, wall_y - 40), (cx + 3, wall_y - 42), (cx + 4, wall_y - 40), (cx + 3, wall_y - 39)], fill=C('#f2c94c'))
