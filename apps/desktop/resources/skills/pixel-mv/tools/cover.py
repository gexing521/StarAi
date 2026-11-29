"""像素风MV制作 —— 封面生成（3:4 与 4:3 各自构图）
用法: python3 cover.py <project_dir> <out_dir> <歌名>
读取 project/config.json 的 "cover" 段:
  {"title": "游京", "seal": "海伦", "tagline": "滔滔江水 · 悠悠大运河旁"}
默认使用“夜河灯船”构图，各项目可复制此工具后改写。
"""
import sys, os, json
sys.dont_write_bytecode = True
ENGINE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'engine')
sys.path.insert(0, ENGINE)
from lib import *
from PIL import Image, ImageDraw
PROJ = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else '.'
CC = json.load(open(os.path.join(PROJ, 'config.json'), encoding='utf-8')).get('cover', {})

def title_block(txt, sz):
    m = text_mask(txt, sz, 1)
    w, h = m.size
    img = Image.new('RGBA', (w + 8, h + 8), (0, 0, 0, 0))
    sh = Image.new('RGBA', m.size, (12, 20, 40, 255))
    for dx, dy in ((3, 3), (2, 3), (3, 2), (4, 4)):
        img.paste(sh, (4 + dx, 4 + dy), m)
    for dx, dy in ((-2, 0), (2, 0), (0, -2), (0, 2), (-2, -2), (2, 2), (-2, 2), (2, -2)):
        img.paste((40, 22, 24, 255), (4 + dx, 4 + dy), m)
    gold = Image.new('RGBA', m.size, (242, 201, 76, 255))
    gd = ImageDraw.Draw(gold)
    for yy in range(h):
        if yy < h * 0.38: gd.line([(0, yy), (w, yy)], fill=(255, 234, 160, 255))
        elif yy > h * 0.74: gd.line([(0, yy), (w, yy)], fill=(214, 150, 50, 255))
    img.paste(gold, (4, 4), m)
    return img

def cover(cw, ch, out):
    # lo-res canvas, upscale x4 (crisp pixels)
    k = 3
    lw, lh = cw // k, ch // k
    t = 3.3
    img = grad(lw, lh, [(0, C('#070923')), (0.55, C('#1a1d50')), (1, C('#3a2f6a'))])
    d = ImageDraw.Draw(img)
    stars(img, t, int(lw * lh / 200), 5, (0, 0, lw, int(lh * 0.6)))
    lights = []
    title_box = (lw * 0.12, lh * (0.12 if lh > lw else 0.06), lw * 0.88, lh * (0.46 if lh > lw else 0.46))
    # moon
    mx, my = int(lw * 0.78), int(lh * 0.16)
    for rr, c in ((int(lw * 0.11), C('#2a2e6a')), (int(lw * 0.085), C('#3a3e80'))):
        d.ellipse([mx - rr, my - rr, mx + rr, my + rr], fill=c)
    r0 = int(lw * 0.06)
    d.ellipse([mx - r0, my - r0, mx + r0, my + r0], fill=C('#fff4d0'))
    d.ellipse([mx - r0 // 2, my - r0 // 3, mx - 1, my + r0 // 5], fill=C('#f0e4b8'))
    # fireworks
    for i in range(4):
        lights += firework(img, int(lw * (0.15 + i * 0.22)), int(lh * (0.12 + (i % 2) * 0.08)), 0.75 + i * 0.12,
                             [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i], R=int(lw * 0.08), seed=i)
    # skyline with pagoda & gate
    wy = int(lh * 0.62)
    far_city(img, wy - 6, 51, C('#22224a'), h=40, pagoda_x=int(lw * 0.2))
    gate_far(img, int(lw * (0.5 if lh > lw else 0.72)), wy - 4, C('#3a3658'), C('#2a2e48'))
    # water
    wimg = new(lw, lh - wy)
    water(wimg, 0, lh - wy, C('#2a3a70'), C('#0e1434'), t, seed=9, hi=C('#6a7ab8'))
    img.paste(wimg, (0, wy))
    d = ImageDraw.Draw(img)
    for i in range(18):
        x = 4 + i * (lw // 18)
        d.point([(x, wy - 8 - (i % 3) * 2)], fill=C('#ffcf6a'))
        lights.append((x, wy - 8, 5, (255, 140, 50), 0.8))
    img = tint(img, (150, 150, 210))
    bx, by = int(lw * 0.5), int(lh * (0.83 if lh > lw else 0.80))
    # sky lanterns
    r = random.Random(7)
    for i in range(int(lw * lh / 2600)):
        x = r.random() * lw; y = r.random() * wy * 0.95
        if title_box[0] < x < title_box[2] and title_box[1] < y < title_box[3]: continue
        paste(img, sky_lantern_spr(), x, y)
        lights.append((x + 3, y + 4, 8, (255, 140, 50), 1))
    # lotus lanterns on water
    for i in range(12):
        x = r.random() * lw; y = wy + 6 + r.random() ** 0.7 * (lh - wy - 10)
        if abs(x - bx) < 80 and abs(y - by) < 50: continue
        reflection(img, x, y + 4, y + 14, C('#a86030'), t, seed=i)
        paste(img, lotus_spr(True), x - 7, y - 8)
        lights.append((x, y - 4, 14, (255, 170, 80), 1))
    # hero lotus lantern near scholar's hand
    lights.append((bx + 40, by + 8, 50, (255, 170, 80), 1))
    lights.append((bx, by - 30, 70, (90, 60, 30), 1))
    img = add_lights(img, lights)
    hero = Image.new('RGBA', (100, 60), (0, 0, 0, 0))
    boat(hero, 50, 50, 0.0, -1)
    draw_person(hero, 'boatman', 26, 44, 1.0, facing=-1, arm='forward', seed=2)
    draw_person(hero, 'scholar', 58, 44, 1.0, facing=-1, arm='forward', look=2, seed=1)
    hd = ImageDraw.Draw(hero)
    hd.line([(34, 18), (44, 58)], fill=C('#6a4a32'))
    ha = np.array(hero).astype(float)
    ha[..., :3] *= np.array([0.78, 0.78, 0.95])
    ha[..., :3] += np.array([40, 26, 6]) * (ha[..., 3:4] > 0)
    hero = Image.fromarray(np.clip(ha, 0, 255).astype(np.uint8))
    hero = hero.resize((200, 120), Image.NEAREST)
    img.paste(hero, (bx - 100, by - 100), hero)
    rw = Image.new('RGB', img.size, (0, 0, 0))
    reflection(img, bx + 46, by + 22, by + 48, C('#c88040'), 1.0, seed=3, width=6)
    paste(img, lotus_spr(True, written=True).resize((30, 22), Image.NEAREST), bx + 32, by + 2)
    img = add_lights(img, [(bx + 47, by + 8, 30, (255, 170, 80), 1)])
    # hanging lantern string at top
    d = ImageDraw.Draw(img)
    for x in range(-4, lw + 10, 22):
        sag = int(abs(math.sin((x + 4) / 44 * math.pi)) * 4)
        draw_hanging_lantern(img, x, 6 + sag, 0.0, True, None, seed=x)
    d.line([(0, 4), (lw, 4)], fill=(40, 30, 40))
    big = img.resize((cw, ch), Image.NEAREST)
    # title
    tsz = int(cw * (0.22 if ch > cw else 0.16))
    tb = title_block(CC.get('title', 'TITLE'), tsz)
    tx = cw // 2 - tb.width // 2
    ty = int(ch * (0.25 if ch > cw else 0.24)) - tb.height // 2
    # plaque behind title
    pd = ImageDraw.Draw(big)
    pad = int(tsz * 0.22)
    pd.rectangle([tx - pad - 8, ty - pad // 2 - 8, tx + tb.width + pad + 8, ty + tb.height + pad // 2 + 8], fill=C('#e8b84e'))
    pd.rectangle([tx - pad - 4, ty - pad // 2 - 4, tx + tb.width + pad + 4, ty + tb.height + pad // 2 + 4], fill=C('#7a4a1e'))
    pd.rectangle([tx - pad, ty - pad // 2, tx + tb.width + pad, ty + tb.height + pad // 2], fill=C('#1c2c4c'))
    for yy in range(ty - pad // 2 + 6, ty + tb.height + pad // 2, 12):
        pd.line([(tx - pad + 4, yy), (tx + tb.width + pad - 4, yy)], fill=C('#22345a'), width=2)
    for (cx_, cy_) in ((tx - pad, ty - pad // 2), (tx + tb.width + pad, ty - pad // 2), (tx - pad, ty + tb.height + pad // 2), (tx + tb.width + pad, ty + tb.height + pad // 2)):
        pd.rectangle([cx_ - 16, cy_ - 16, cx_ + 16, cy_ + 16], fill=C('#e8b84e'))
        pd.rectangle([cx_ - 10, cy_ - 10, cx_ + 10, cy_ + 10], fill=C('#b0302e'))
    big.paste(tb, (tx, ty), tb)
    # seal
    sz = int(tsz * 0.3)
    sx, sy = tx + tb.width + pad - sz - 10, ty + tb.height + pad // 2 - sz - 10
    pd.rectangle([sx, sy, sx + sz, sy + sz], fill=C('#c8342e'))
    sm = text_mask(CC.get('seal', ''), int(sz * 0.42), 1)
    big.paste(C('#ffe8d0'), (sx + sz // 2 - sm.width // 2, sy + sz // 2 - sm.height // 2), sm)
    # subtitle line
    sub = CC.get('tagline', '')
    sm = text_mask(sub, int(cw * (0.045 if ch > cw else 0.03)), 1)
    sy2 = ty + tb.height + pad // 2 + int(ch * 0.04)
    sx2 = cw // 2 - sm.width // 2
    pd.rectangle([sx2 - 24, sy2 - 12, sx2 + sm.width + 24, sy2 + sm.height + 12], fill=(16, 12, 30))
    pd.line([(sx2 - 16, sy2 - 12), (sx2 + sm.width + 16, sy2 - 12)], fill=C('#e8402e'), width=3)
    pd.line([(sx2 - 16, sy2 + sm.height + 12), (sx2 + sm.width + 16, sy2 + sm.height + 12)], fill=C('#e8402e'), width=3)
    big.paste((255, 236, 200), (sx2, sy2), sm)
    big.save(out)

if __name__ == '__main__':
    outdir, name = sys.argv[2], sys.argv[3]
    os.makedirs(outdir, exist_ok=True)
    cover(1080, 1440, os.path.join(outdir, f'{name}_封面_3比4.png'))
    cover(1440, 1080, os.path.join(outdir, f'{name}_封面_4比3.png'))
    print('covers ->', outdir)
