from lib import *

SKY = {
    'day': [(0, C('#6fb8e0')), (0.7, C('#bfe4ee')), (1, C('#e8f4ee'))],
    'dawn': [(0, C('#7f8fc8')), (0.55, C('#e8b8c0')), (1, C('#fde2c0'))],
    'dusk': [(0, C('#3e3270')), (0.45, C('#b8587a')), (0.8, C('#f0906a')), (1, C('#f8c078'))],
    'night': [(0, C('#0b0d2a')), (0.6, C('#1c2050')), (1, C('#33306a'))],
    'autumn': [(0, C('#8ab8d8')), (0.7, C('#e8d8b8')), (1, C('#f4e0b0'))],
}
AMB = {'day': (255, 255, 255), 'dawn': (246, 222, 222), 'dusk': (240, 176, 170), 'night': (86, 96, 158),
       'autumn': (255, 232, 196)}
BEAT = 60 / 85.0
BEAT0 = 0.0

def beat_pulse(t, k=6):
    ph = ((t - BEAT0) % BEAT) / BEAT
    return math.exp(-ph * k)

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

# ================================================================== horse
_horse = {}
def horse_spr(frame, rider=None, lady=False, stand=False):
    key = (frame, rider, lady, stand)
    if key in _horse: return _horse[key]
    im = Image.new('RGBA', (52, 56), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    oy = 20
    body, hl = C('#23202c'), C('#4c4860')
    bob = [0, -1, 0, 1][frame % 4] if not stand else 0
    legs = {
        0: [((33, 20), (38, 33)), ((31, 20), (29, 34)), ((14, 20), (12, 34)), ((12, 20), (5, 31))],
        1: [((33, 20), (41, 28)), ((31, 20), (36, 31)), ((14, 20), (17, 34)), ((12, 20), (10, 34))],
        2: [((33, 20), (29, 34)), ((31, 20), (25, 33)), ((14, 20), (19, 32)), ((12, 20), (14, 34))],
        3: [((33, 20), (42, 31)), ((31, 20), (38, 33)), ((14, 20), (6, 29)), ((12, 20), (3, 31))],
        'stand': [((33, 20), (34, 34)), ((30, 20), (30, 34)), ((15, 20), (15, 34)), ((12, 20), (11, 34))],
    }['stand' if stand else frame % 4]
    for (a, b) in legs:
        d.line([(a[0], a[1] + oy + bob), (b[0], b[1] + oy)], fill=body, width=2)
        d.rectangle([b[0] - 1, b[1] + oy, b[0] + 1, b[1] + oy + 1], fill=C('#8a8090'))
    d.ellipse([9, 9 + oy + bob, 37, 23 + oy + bob], fill=body)
    d.polygon([(31, 12 + oy + bob), (39, 0 + oy + bob), (44, 2 + oy + bob), (37, 17 + oy + bob)], fill=body)
    d.polygon([(39, -1 + oy + bob), (48, 3 + oy + bob), (47, 7 + oy + bob), (41, 6 + oy + bob)], fill=body)
    d.point([(42, 2 + oy + bob)], fill=(240, 230, 220))
    d.line([(39, -3 + oy + bob), (40, -1 + oy + bob)], fill=body)
    d.line([(37, 0 + oy + bob), (31, 11 + oy + bob)], fill=hl)
    d.line([(12, 11 + oy + bob), (30, 11 + oy + bob)], fill=hl)
    tl = [(10, 12), (5, 15), (2, 20 + frame % 2)]
    d.line([(x, y + oy + bob) for x, y in tl], fill=body, width=2)
    # saddle + bridle
    d.rectangle([18, 8 + oy + bob, 27, 11 + oy + bob], fill=C('#b0302e'))
    d.line([(18, 12 + oy + bob), (27, 12 + oy + bob)], fill=C('#e8b84e'))
    d.line([(41, 4 + oy + bob), (33, 10 + oy + bob)], fill=C('#e8b84e'))
    spr = outline(im)
    if rider:
        p = person('rider', 0, 'forward', 0, False, frame % 2, 0, 1).crop((0, 0, 32, 30))
        if lady:
            pl = person('lady', 0, 'forward', 0, False, 0, 0, 1).crop((0, 0, 32, 30))
            spr.paste(pl, (2, 1 + oy - 22 + bob), pl)
        spr.paste(p, (9, oy - 21 + bob), p)
    _horse[key] = spr
    return spr

# ================================================================== title plaque close-up (0 - 4.07)
def sc_plaque(lt, dur, t, p):
    mode = p.get('mode', 'open')
    tilt = int(smooth((lt - 2.4) / 1.6) * 10) if mode == 'open' else 0
    img = grad(W, H + 40, SKY['dawn'] if mode != 'night' else SKY['night']).crop((0, 0, W, H))
    d = ImageDraw.Draw(img)
    oy = -tilt
    # upper eave (roof) across top
    d.polygon([(-10, 40 + oy), (490, 40 + oy), (470, 0 + oy), (10, 0 + oy)], fill=ROOF)
    for xx in range(0, 480, 5):
        d.line([(xx, 2 + oy), (xx, 38 + oy)], fill=mix(ROOF, (0, 0, 0), 0.25))
        d.rectangle([xx, 38 + oy, xx + 3, 41 + oy], fill=RIDGE)
        d.point([(xx + 1, 42 + oy)], fill=C('#8fa0b8'))
    d.line([(-10, 40 + oy), (490, 40 + oy)], fill=RIDGE)
    # dougong bracket band
    d.rectangle([0, 44 + oy, 480, 62 + oy], fill=C('#2f6f6a'))
    for xx in range(0, 480, 16):
        d.rectangle([xx + 2, 46 + oy, xx + 13, 52 + oy], fill=C('#3e8fb0'))
        d.rectangle([xx + 5, 53 + oy, xx + 10, 60 + oy], fill=C('#4fa07a'))
        d.point([(xx + 7, 48 + oy), (xx + 8, 48 + oy)], fill=C('#f2c94c'))
        d.line([(xx + 2, 52 + oy), (xx + 13, 52 + oy)], fill=C('#1e3a40'))
    d.rectangle([0, 62 + oy, 480, 68 + oy], fill=C('#b0302e'))
    d.line([(0, 64 + oy), (480, 64 + oy)], fill=C('#e8b84e'))
    # wall & pillars
    d.rectangle([0, 69 + oy, 480, 270], fill=C('#9a2e28'))
    for xx in (40, 420):
        d.rectangle([xx, 69 + oy, xx + 18, 270], fill=C('#b8382e'))
        d.line([(xx + 3, 69 + oy), (xx + 3, 270)], fill=C('#d8584a'))
        d.line([(xx + 18, 69 + oy), (xx + 18, 270)], fill=C('#6a1e1e'))
    for xx in range(70, 410, 12):
        d.line([(xx, 70 + oy), (xx, 270)], fill=C('#8a2824'))
    # plaque
    px0, py0, px1, py1 = 120, 74 + oy, 360, 176 + oy
    d.rectangle([px0 - 6, py0 - 6, px1 + 6, py1 + 6], fill=C('#e8b84e'))
    d.rectangle([px0 - 4, py0 - 4, px1 + 4, py1 + 4], fill=C('#7a4a1e'))
    d.rectangle([px0 - 2, py0 - 2, px1 + 2, py1 + 2], fill=C('#f2d27a'))
    d.rectangle([px0, py0, px1, py1], fill=C('#1c2c4c'))
    for (cx_, cy_) in ((px0, py0), (px1, py0), (px0, py1), (px1, py1)):
        d.rectangle([cx_ - 8, cy_ - 8, cx_ + 8, cy_ + 8], fill=C('#e8b84e'))
        d.rectangle([cx_ - 5, cy_ - 5, cx_ + 5, cy_ + 5], fill=C('#b0302e'))
        d.point([(cx_, cy_)], fill=C('#f2d27a'))
    # plaque texture
    for yy in range(py0 + 3, py1, 6):
        d.line([(px0 + 2, yy), (px1 - 2, yy)], fill=C('#22345a'))
    # text with stroke reveal
    m = text_mask('游京', 76, 1)
    tx, ty = (px0 + px1) // 2 - m.width // 2, (py0 + py1) // 2 - m.height // 2
    rev = smooth((lt - 0.15) / 1.5) if mode == 'open' else 1.0
    ma = np.array(m) > 0
    xs = np.arange(m.width)[None, :]
    ys = np.arange(m.height)[:, None]
    th = BAYER[ys % 4, xs % 4]
    prog = (xs / m.width) * 0.8 + (ys / m.height) * 0.2
    vis = ma & (prog + th * 0.15 < rev * 1.15)
    shadow = Image.fromarray((vis * 255).astype(np.uint8))
    img.paste(C('#0c1428'), (tx + 3, ty + 3), shadow)
    gold = Image.new('RGB', m.size, C('#f2c94c'))
    gd = ImageDraw.Draw(gold)
    for yy in range(m.height):
        if yy < m.height * 0.35: gd.line([(0, yy), (m.width, yy)], fill=C('#ffe89a'))
        elif yy > m.height * 0.75: gd.line([(0, yy), (m.width, yy)], fill=C('#d8a038'))
    # glint sweep
    gx = (lt - 1.8) * 160
    if 0 < gx < m.width + 40:
        for k in range(6):
            gd.line([(gx - k - 20, 0), (gx - k - 20 - m.height * 0.4, m.height)], fill=(255, 255, 240))
    img.paste(gold, (tx, ty), shadow)
    # sparkle while writing
    if mode == 'open' and 0.15 < lt < 2.2:
        r = random.Random(int(lt * 15))
        for i in range(8):
            sx = tx + r.random() * m.width * min(1, rev * 1.1)
            sy = ty + r.random() * m.height
            d.point([(sx, sy), (sx + 1, sy), (sx - 1, sy), (sx, sy + 1), (sx, sy - 1)], fill=(255, 250, 220))
    # little seal + singer
    if lt > 1.2 or mode != 'open':
        d.rectangle([px1 - 30, py1 - 24, px1 - 12, py1 - 6], fill=C('#c8342e'))
        sm = text_mask('海伦', 8, 1)
        img.paste(C('#ffe8d0'), (px1 - 21 - sm.width // 2, py1 - 15 - sm.height // 2), sm)
    # hanging lanterns
    lights = []
    for i, lx in enumerate((84, 396)):
        sw = math.sin(t * 2 + i) * 2
        d.line([(lx, 66 + oy), (lx + sw, 96 + oy)], fill=(60, 30, 30))
        spr = lantern_spr(True).resize((27, 39), Image.NEAREST)
        paste(img, spr, lx + sw - 13, 96 + oy)
        lights.append((lx + sw, 116 + oy, 40, (255, 140, 60), 0.9))
    img = add_lights(img, lights)
    # swallows
    birds(img, t, 3, 5, (0, 190, 480, 240), C('#2a2030'))
    # bottom stone lintel
    d = ImageDraw.Draw(img)
    d.rectangle([0, 236 + oy + 30, 480, 270], fill=C('#7a7070'))
    # petals drifting
    particles(img, t, 16, 3, [C('#f8b8c8'), C('#ffe0e8')], vy=10, wind=14)
    if mode == 'open' and lt < 0.25:
        img = dissolve(new(), img, lt / 0.25)
    return img

# ================================================================== canal wide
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

def sc_canal(lt, dur, t, p):
    mode = p.get('mode', 'open')
    tod = {'open': 'dawn', 'busy': 'day', 'night': 'night', 'end': 'dawn', 'festival': 'night'}[mode]
    img = grad(W, 150, SKY[tod]).resize((W, 150))
    full = new(); full.paste(img, (0, 0)); img = full
    d = ImageDraw.Draw(img)
    if tod == 'night':
        stars(img, t, 120, 7, (0, 0, W, 110))
        d.ellipse([380, 22, 404, 46], fill=C('#fff4d0')); d.ellipse([384, 24, 404, 44], fill=C('#fff8e4'))
        d.point([(388, 30), (392, 36), (386, 38)], fill=C('#e8dcb0'))
    else:
        sy = 96 if mode != 'end' else 96 - lt * 1.2
        d.ellipse([340, sy, 368, sy + 28], fill=C('#fff0d0'))
        for i, (cx_, cy_, w_) in enumerate(((60, 40, 90), (250, 30, 70), (400, 60, 80))):
            cloud(d, (cx_ + t * (2 + i)) % 560 - 80, cy_, w_, mix(SKY[tod][-1][1], (255, 255, 255), 0.6), mix(SKY[tod][1][1], (255, 255, 255), 0.2))
    # hills
    hc = mix(SKY[tod][1][1], (90, 90, 130), 0.35)
    d.polygon([(0, 128), (60, 104), (120, 118), (190, 98), (260, 114), (330, 100), (420, 116), (480, 104), (480, 140), (0, 140)], fill=hc)
    far_city(img, 132, 11, mix(hc, (60, 60, 90), 0.3), h=30)
    gate_far(img, 240, 112, C('#8c7f80'), ROOF)
    # banks
    d.polygon([(0, 140), (130, 140), (40, 270), (0, 270)], fill=C('#8f8a86'))
    d.polygon([(350, 140), (480, 140), (480, 270), (440, 270)], fill=C('#8f8a86'))
    # water
    wimg = new(W, 130)
    water(wimg, 0, 130, C('#6aa0b8') if tod != 'night' else C('#22305a'), C('#2e5a78') if tod != 'night' else C('#101838'), t, seed=3,
          hi=C('#d8f0f0') if tod != 'night' else C('#4a5a90'))
    mask = Image.new('L', (W, 130), 0); md = ImageDraw.Draw(mask)
    md.polygon([(130, 0), (350, 0), (440, 130), (40, 130)], fill=255)
    img.paste(wimg, (0, 140), mask)
    d = ImageDraw.Draw(img)
    # bank stones
    for k in range(0, 130, 6):
        xl = 130 - k * 90 / 130
        xr = 350 + k * 90 / 130
        d.line([(xl - 20 - k * 0.6, 140 + k), (xl, 140 + k)], fill=C('#6f6a6a'))
        d.line([(xr, 140 + k), (xr + 20 + k * 0.6, 140 + k)], fill=C('#6f6a6a'))
    d.line([(130, 140), (40, 270)], fill=C('#5a5658'), width=2)
    d.line([(350, 140), (440, 270)], fill=C('#5a5658'), width=2)
    # bank houses
    for i in range(4):
        shop(img, 4 + i * 40 - 30 - i * 10, 140 + i * 2, 36, 22, kind=i, seed=i)
    for i in range(3):
        shop(img, 360 + i * 36, 140, 34, 22, kind=i + 1, seed=i + 5)
    lights = []
    # willows
    willow(img, 30, 250, t, C('#7cbf6a'), C('#4f9a5a'), size=1.2, seed=1)
    willow(img, 460, 236, t, C('#7cbf6a'), C('#4f9a5a'), size=1.0, seed=2)
    if mode == 'busy':
        blossom_tree(img, 420, 200, t, C('#f8b0c8'), C('#e888a8'), size=0.9, seed=4)
    # boats
    if mode == 'open':
        bx = -40 + smooth(lt / 6.0) * 250 + lt * 3
        boat(img, bx, 214, t, 1)
        draw_person(img, 'boatman', bx + 26, 208, t, arm='forward', seed=2)
        d.line([(bx + 34, 186), (bx + 44, 226)], fill=C('#6a4a32'))
        draw_person(img, 'scholar', bx - 6, 208, t, look=1 if lt > 5 else 0, seed=1)
    elif mode == 'end':
        bx = 250 - lt * 9
        sc = max(0.5, 1 - lt * 0.035)
        boat(img, bx, 196 - lt * 1.5, t, -1)
        draw_person(img, 'scholar', bx + 6, 190 - lt * 1.5, t, facing=-1, arm='up' if 3 < lt < 6 else 'down', seed=1)
        draw_person(img, 'boatman', bx - 24, 190 - lt * 1.5, t, facing=-1, arm='forward', seed=2)
    elif mode == 'busy':
        for i, (bx0, by, sp, f) in enumerate(((60, 170, 12, 1), (300, 186, -9, -1), (150, 226, 7, 1), (380, 160, -5, -1))):
            bx = (bx0 + lt * sp) % 560 - 40
            boat(img, bx, by, t + i, f, canopy=i % 2 == 0)
            draw_person(img, npc_kind(i + 20) if i else 'boatman', bx + 20 * f, by - 6, t, facing=f, arm='forward', seed=i)
        draw_person(img, 'scholar', 92, 176, t, seed=1, facing=1, look=1)
    # lantern motif
    lan = []
    if mode == 'open':
        lan = [(170 + lt * 4, 246)]
    elif mode == 'end':
        lan = [(230 + lt * 3.5, 232 - lt * 1.6)]
    elif mode == 'night':
        r = random.Random(4)
        lan = [(130 + r.random() * 220 + lt * (3 + r.random() * 3), 160 + r.random() * 100) for i in range(14)]
    elif mode == 'festival':
        r = random.Random(5)
        lan = [((70 + r.random() * 340 + lt * (3 + r.random() * 4)), 150 + r.random() ** 0.8 * 118) for i in range(40)]
    if tod != 'day':
        img = tint(img, AMB[tod] if mode != 'end' else mix(AMB['dawn'], (255, 255, 255), smooth(lt / 14)))
    d = ImageDraw.Draw(img)
    if tod == 'night':
        for i, (x0, w_) in enumerate(((0, 120), (360, 120))):
            for k in range(5):
                lx = x0 + 10 + k * 24
                draw_hanging_lantern(img, lx, 122 + (k % 2) * 2, t, True, lights, seed=k + i)
        for (x, y) in lan:
            if y > 140:
                reflection(img, x, y + 4, y + 18, C('#c88040'), t, seed=int(x))
        if mode == 'festival':
            for i in range(14):
                age = (t * 0.8 + i * 0.37) % 2.2
                fx = 60 + (i * 97) % 360; fy = 40 + (i * 53) % 50
                lights += firework(img, fx, fy, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], seed=i)
            r = random.Random(8)
            for i in range(26):
                sx = r.random() * W + math.sin(t + i) * 4
                sy = (140 - (t * (4 + r.random() * 5) + r.random() * 200) % 200)
                if sy > -10:
                    paste(img, sky_lantern_spr(), sx, sy)
                    lights.append((sx + 3, sy + 4, 10, (255, 140, 50), 1))
    for (x, y) in lan:
        lit = tod != 'day'
        paste(img, lotus_spr(lit, written=(mode == 'end')), x - 7, y - 8 + math.sin(t * 2 + x) * 0.8)
        if lit: lights.append((x, y - 4, 16 if mode != 'festival' else 12, (255, 170, 80), 1))
    img = add_lights(img, lights)
    if mode in ('open', 'end'):
        img = mist(img, 132, t, (250, 230, 230), alpha=0.6, seed=2, h=18)
    if mode == 'busy':
        particles(img, t, 24, 9, [C('#f8b8c8'), C('#ffe0e8')], vy=10, wind=16)
    return img

# ================================================================== pier (spring)
def sc_pier(lt, dur, t, p):
    mode = p.get('mode', 'arrive')
    img = grad(W, H, SKY['day'])
    d = ImageDraw.Draw(img)
    for i, (cx_, cy_, w_) in enumerate(((40, 30, 100), (300, 18, 90))):
        cloud(d, (cx_ + t * 3) % 560 - 80, cy_, w_, (250, 252, 250), C('#cfe4ec'))
    far_city(img, 120, 21, C('#a8b8c8'), h=40, pagoda_x=400)
    # bridge in background over water
    wimg = new(W, 140)
    water(wimg, 0, 140, C('#78b0c0'), C('#3a6a88'), t, seed=4, hi=C('#e0f4f4'))
    img.paste(wimg, (0, 130))
    d = ImageDraw.Draw(img)
    bridge(img, 250, 140, 200, 30, C('#c8c0b8'), C('#8a8288'))
    # people crossing bridge
    for i in range(5):
        u = ((lt * (0.05 + i * 0.012) + i * 0.21) % 1)
        bx = 150 + u * 200
        by = 110 - math.sin(u * math.pi) * 0 - (0 if (bx < 190 or bx > 310) else 0)
        yb = 110 + (abs(bx - 250) > 60) * (abs(bx - 250) - 60) * 0.75
        draw_person(img, npc_kind(i + 3), bx, yb, t, walking=True, facing=1 if i % 2 else -1, seed=i)
        d.line([(150, 106), (350, 106)], fill=(0, 0, 0, 0)) if False else None
    # embankment steps foreground
    d.polygon([(0, 196), (300, 196), (340, 270), (0, 270)], fill=C('#a8a29a'))
    for k, yy in enumerate(range(196, 270, 9)):
        d.line([(0, yy), (300 + (yy - 196) * 0.55, yy)], fill=C('#7a746e'))
        for xx in range(-10 + (k % 2) * 10, 300, 20):
            d.line([(xx, yy), (xx, yy + 9)], fill=C('#8a847e'))
    d.line([(300, 196), (340, 270)], fill=C('#5a5658'), width=2)
    # mooring post
    d.rectangle([286, 186, 292, 206], fill=C('#6a4a32')); d.line([(286, 186), (286, 206)], fill=C('#8a6a48'))
    # boat docked
    boat(img, 360, 222, t, -1)
    draw_person(img, 'boatman', 386, 216, t, facing=-1, arm='forward', seed=2)
    blossom_tree(img, 430, 190, t, C('#f8b0c8'), C('#e888a8'), size=1.1, seed=5)
    # scholar
    if mode == 'arrive':
        u = smooth((lt - 0.4) / 2.6)
        sx = 330 - u * 130
        sy = 214 - (math.sin(u * math.pi) * 4)
        walking = 0.4 < lt < 3.0
        draw_person(img, 'scholar', sx, sy, t, walking=walking, facing=-1, look=1 if lt > 3.2 else 0, seed=1)
    else:
        draw_person(img, 'scholar', 200, 214, t, facing=1, look=1, seed=1)
        for i in range(6):
            draw_person(img, npc_kind(i + 40), (i * 83 + lt * (10 + i * 3) * (1 if i % 2 else -1)) % 520 - 20, 230 + (i % 3) * 12, t, walking=True, facing=1 if i % 2 else -1, seed=i)
    willow(img, 40, 260, t, C('#86c870'), C('#58a060'), size=1.3, seed=7)
    particles(img, t, 40 if mode != 'arrive' else 22, 4, [C('#f8b8c8'), C('#ffe0e8'), C('#e888a8')], vy=12, wind=18)
    return img

# ================================================================== desk close-up
def sc_desk(lt, dur, t, p):
    mode = p.get('mode', 'think')
    night = mode in ('write',)
    lo = new(240, 135, C('#6a4632'))
    d = ImageDraw.Draw(lo)
    # wall
    d.rectangle([0, 0, 240, 135], fill=C('#d8c8a8') if not night else C('#c8b898'))
    for yy in range(0, 100, 10):
        d.line([(0, yy), (240, yy)], fill=C('#cbb998'))
    # moon window
    wx, wy, wr = 150, 46, 38
    win = grad(80, 80, SKY['day'] if not night else SKY['night'])
    wd = ImageDraw.Draw(win)
    if not night:
        wd.ellipse([-10, 30, 50, 70], fill=C('#f8b0c8')); wd.ellipse([30, 40, 90, 80], fill=C('#e888a8'))
        wd.polygon([(0, 70), (20, 50), (40, 62), (60, 48), (80, 60), (80, 80), (0, 80)], fill=C('#4d5872'))
    else:
        stars(win, t, 30, 3, (0, 0, 80, 50))
        wd.ellipse([46, 8, 62, 24], fill=C('#fff4d0'))
        for i in range(6):
            yy = 70 - (t * 6 + i * 13) % 70
            wd.rectangle([8 + i * 12, yy, 11 + i * 12, yy + 3], fill=C('#ffcf6a'))
    mm = Image.new('L', (80, 80), 0); ImageDraw.Draw(mm).ellipse([2, 2, 78, 78], fill=255)
    lo.paste(win, (wx - 40, wy - 40), mm)
    d.ellipse([wx - 40, wy - 40, wx + 40, wy + 40], outline=C('#6a4632'), width=3)
    d.line([(wx - 38, wy), (wx + 38, wy)], fill=C('#6a4632'))
    d.line([(wx, wy - 38), (wx, wy + 38)], fill=C('#6a4632'))
    # hanging scroll left
    d.rectangle([20, 10, 46, 70], fill=C('#f4ecd8')); d.rectangle([18, 8, 48, 11], fill=C('#6a4632')); d.rectangle([18, 69, 48, 72], fill=C('#6a4632'))
    d.polygon([(24, 50), (30, 40), (36, 46), (42, 36), (42, 62), (24, 62)], fill=C('#8a9aa8'))
    # person (2x sprite is natural here since lo-res)
    arm = 'chin'
    if mode == 'think':
        arm = 'chin' if lt < 3.1 else ('forward' if lt < 5.2 else 'chin')
    elif mode == 'write':
        arm = 'forward'
    draw_person(lo, 'scholar', 70, 106, t, arm=arm, look=1 if mode == 'think' and lt < 3 else 0, seed=1)
    # desk
    d.rectangle([0, 96, 240, 135], fill=C('#7a4e32'))
    d.line([(0, 96), (240, 96)], fill=C('#a87048'))
    d.line([(0, 100), (240, 100)], fill=C('#5a3a26'))
    # paper
    d.polygon([(64, 99), (150, 99), (156, 120), (60, 120)], fill=C('#f8f2e2'))
    d.line([(60, 120), (156, 120)], fill=C('#c8bca0'))
    if mode == 'think':
        if lt > 5.0:
            sz = min(4, int((lt - 5.0) * 10) + 1)
            d.ellipse([96 - sz, 108 - sz // 2, 96 + sz, 108 + sz // 2], fill=C('#1a1620'))
        # brush
        if arm == 'forward':
            bx, by = 92, 92 - int(math.sin(lt * 3) * 2)
            d.line([(bx, by - 10), (bx, by)], fill=C('#6a4632'))
            d.rectangle([bx - 1, by, bx + 1, by + 3], fill=C('#1a1620'))
            if 4.4 < lt < 5.0:
                d.point([(bx, by + 4 + (lt - 4.4) * 20)], fill=C('#1a1620'))
        # thought bubble ?
        if 0.6 < lt < 3.1 or lt > 5.4:
            q = text_mask('？', 14, 1)
            bx_, by_ = 84, 30 + int(math.sin(t * 3) * 1)
            d.ellipse([bx_ - 2, by_ - 2, bx_ + 16, by_ + 16], fill=(250, 250, 246), outline=OUT)
            d.point([(80, 50), (78, 54)], fill=(250, 250, 246))
            lo.paste(OUT, (bx_ + 7 - q.width // 2, by_ + 7 - q.height // 2), q)
    else:
        # writing: characters appear
        txt = '游京惜繁华'
        n = min(len(txt), int(lt * 2.2))
        for i in range(n):
            m = text_mask(txt[i], 12, 1)
            lo.paste(C('#1a1620'), (74 + i * 15, 103), m)
        bx = 74 + n * 15 + 4
        d.line([(bx, 88), (bx, 100)], fill=C('#6a4632'))
        d.rectangle([bx - 1, 100, bx + 1, 103], fill=C('#1a1620'))
    # inkstone & teacup
    d.rectangle([170, 104, 192, 114], fill=C('#2a2630')); d.rectangle([174, 106, 182, 110], fill=C('#141018'))
    d.rectangle([204, 102, 214, 112], fill=C('#e8f0f0')); d.line([(204, 102), (214, 102)], fill=C('#88b0c0'))
    if not night:
        for i in range(3):
            yy = 98 - ((t * 8 + i * 6) % 18)
            d.point([(208 + math.sin(t * 2 + i) * 2, yy)], fill=(255, 255, 255))
    lights = []
    if night:
        lo = tint(lo, (150, 130, 150))
        d = ImageDraw.Draw(lo)
        d.rectangle([222, 80, 230, 96], fill=C('#f4e8c8')); d.point([(226, 78)], fill=C('#ffd060'))
        lights.append((226, 80, 60, (255, 160, 70), 0.9))
        lo = add_lights(lo, lights)
    particles(lo, t, 6, 2, [C('#f8b8c8')], area=(110, 0, 200, 100), vy=8, wind=6) if not night else None
    return up2(lo)

# ================================================================== rooftops panorama
def sc_roofs(lt, dur, t, p):
    mode = p.get('mode', 'day')
    tod = 'day' if mode == 'day' else 'night'
    pan = lt * 10
    img = grad(W, H, SKY[tod])
    d = ImageDraw.Draw(img)
    if tod == 'night':
        stars(img, t, 120, 9, (0, 0, W, 120))
        d.ellipse([60, 26, 88, 54], fill=C('#fff4d0'))
    else:
        for i, (cx_, cy_, w_) in enumerate(((60, 26, 100), (300, 40, 90), (520, 20, 80))):
            cloud(d, (cx_ - pan * 0.1 + t * 2) % 620 - 100, cy_, w_, (252, 252, 250), C('#cfe4ec'))
    far_city(img, 150, 31, mix(SKY[tod][1][1], (100, 110, 140), 0.4), h=60, pagoda_x=int(330 - pan * 0.2))
    # mid rooftops rows
    layers = [(170, 0.45, mix(ROOF, (140, 160, 190), 0.4)), (200, 0.7, mix(ROOF, (110, 120, 150), 0.2)), (238, 1.0, ROOF)]
    lights = []
    for li, (gy, par, col) in enumerate(layers):
        r = random.Random(li + 50)
        x = -((pan * par) % 70) - 70
        k = int((pan * par) // 70)
        while x < W + 70:
            rr = random.Random(k * 13 + li)
            w_ = 50 + rr.randint(0, 20)
            hh = 18 + rr.randint(0, 10) + li * 6
            wallc = mix(WALL, col, 0.35 - li * 0.1)
            d.rectangle([x, gy - hh, x + w_, H], fill=wallc)
            for wx in range(int(x) + 6, int(x + w_) - 8, 12):
                d.rectangle([wx, gy - hh + 8, wx + 6, gy - hh + 14], fill=C('#5a3a2c') if tod == 'day' else C('#ffd27a'))
                if tod == 'night': lights.append((wx + 3, gy - hh + 11, 8 + li * 2, (255, 150, 60), 0.7))
            roof(d, x, x + w_, gy - hh, 8 + li * 3, col, mix(col, (0, 0, 0), 0.35), curl=3 + li)
            x += w_ + 6; k += 1
    # kites / sky lanterns
    if tod == 'day':
        for i in range(3):
            kx = 100 + i * 140 + math.sin(t * 0.8 + i) * 10 - pan * 0.15
            ky = 50 + i * 12 + math.sin(t * 1.3 + i) * 6
            d.polygon([(kx, ky - 6), (kx + 5, ky), (kx, ky + 7), (kx - 5, ky)], fill=[C('#e8402e'), C('#f2c94c'), C('#3e8fb0')][i])
            d.line([(kx, ky + 7), (kx - 4, ky + 14), (kx + 2, ky + 20)], fill=(250, 250, 250))
            d.line([(kx, ky), (kx + 40, ky + 120)], fill=(240, 240, 230))
        birds(img, t, 6, 4, (0, 30, W, 100), C('#3a3040'))
    # balcony foreground with scholar
    d.rectangle([0, 214, 170, 270], fill=C('#6a4632'))
    d.rectangle([0, 214, 170, 217], fill=C('#a87048'))
    for xx in range(4, 168, 10):
        d.rectangle([xx, 222, xx + 3, 262], fill=C('#8a5a3a'))
    d.rectangle([0, 220, 170, 222], fill=C('#5a3a26'))
    if tod == 'night':
        img = tint(img, (120, 120, 180))
        d = ImageDraw.Draw(img)
        r = random.Random(3)
        for i in range(30):
            sx = (r.random() * W * 1.4 - pan * 0.5) % (W + 20) - 10
            sy = 200 - (t * (5 + r.random() * 4) + r.random() * 260) % 260
            paste(img, sky_lantern_spr(), sx, sy)
            lights.append((sx + 3, sy + 4, 10, (255, 140, 50), 1))
        for i in range(10):
            age = (t * 0.7 + i * 0.41) % 2.3
            lights += firework(img, 160 + (i * 71) % 300, 40 + (i * 37) % 50, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], seed=i)
    draw_person(img, 'scholar', 100, 214, t, look=1, facing=1, arm='down' if mode == 'day' else 'up', seed=1)
    if tod == 'night':
        img = add_lights(img, lights)
    return img

# ================================================================== long street scroll
STREET_SIGNS = ['茶', '酒', '布', '药', '饼', '当', '书', '糖']

def street_world(img, camx, ground, tod, t, lights, lan_lit, autumn=False, stage_x=None, stage_kind='day', crowd=6, scholar=None):
    camx = int(round(camx))
    d = ImageDraw.Draw(img)
    # far layer
    far_city(img, ground - 70, 77, mix(SKY[tod][1][1], (110, 110, 140), 0.45), h=40, pagoda_x=int(380 - camx * 0.15) % 900)
    # buildings
    lanterns = []
    wins = []
    x0 = int(camx // 96) - 1
    for k in range(x0, x0 + 8):
        bx = k * 96 - camx
        if stage_x is not None and stage_x - 100 < k * 96 < stage_x + 130:
            continue
        rr = random.Random(k)
        shop(img, bx, ground, 88, 56 + rr.randint(0, 8), sign=STREET_SIGNS[k % len(STREET_SIGNS)], night=(tod == 'night'),
             seed=k, lanterns=lanterns, wins=wins, kind=k % 3, story2=(k % 3 == 1))
    # trees between
    if autumn:
        for k in range(x0, x0 + 8):
            if k % 3 == 0:
                tx = k * 96 + 92 - camx
                blossom_tree(img, tx, ground + 6, t, C('#f2c040'), C('#e09a30'), trunk=C('#5a3c34'), size=0.9, seed=k)
    # stage
    if stage_x is not None:
        sx = int(stage_x - camx)
        draw_stage(img, sx, ground, t, tod, lights, kind=stage_kind)
    # ground
    stone_ground(img, ground, H, C('#b4aca2') if tod != 'night' else C('#9a948e'), C('#958d84'), x_off=-camx)
    d = ImageDraw.Draw(img)
    return lanterns, wins

def draw_stage(img, sx, ground, t, tod, lights, kind='day', scale_people=True):
    d = ImageDraw.Draw(img)
    # stage platform
    d.rectangle([sx - 80, ground - 90, sx + 80, ground - 22], fill=C('#3a1e22'))
    # backdrop curtain
    d.rectangle([sx - 72, ground - 84, sx + 72, ground - 22], fill=C('#b8302e'))
    for xx in range(sx - 70, sx + 72, 8):
        d.line([(xx, ground - 84), (xx, ground - 22)], fill=C('#982624'))
    d.rectangle([sx - 30, ground - 80, sx + 30, ground - 50], fill=C('#e8b84e'))
    d.rectangle([sx - 27, ground - 77, sx + 27, ground - 53], fill=C('#2a6a5a'))
    m = text_mask('京城', 14, 1)
    img.paste(C('#f6d26a'), (sx - m.width // 2, ground - 65 - m.height // 2), m)
    for px_ in (sx - 80, sx + 76):
        d.rectangle([px_, ground - 96, px_ + 4, ground - 22], fill=PILLAR)
    roof(d, sx - 86, sx + 86, ground - 96, 14, C('#3e6a5a'), C('#264438'), curl=6)
    d.rectangle([sx - 86, ground - 22, sx + 86, ground - 6], fill=C('#6a4632'))
    d.line([(sx - 86, ground - 22), (sx + 86, ground - 22)], fill=C('#a87048'))
    for xx in range(sx - 84, sx + 86, 12):
        d.line([(xx, ground - 20), (xx, ground - 6)], fill=C('#4a2e22'))
    # performer
    arm = 'up' if int(t / BEAT) % 2 == 0 else 'forward'
    draw_person(img, 'opera', sx + 10, ground - 22, t, arm=arm, mouth=int(t * 4) % 2, facing=-1, seed=3)
    draw_person(img, 'clown', sx - 30, ground - 22, t, arm='up' if int(t / BEAT + 1) % 2 else 'down', facing=1, seed=4)
    # sleeve
    sw = math.sin(t * 4) * 6
    d.line([(sx + 4, ground - 52), (sx - 6 + sw, ground - 64), (sx - 14 + sw, ground - 58)], fill=(250, 250, 250), width=2)

def sc_street(lt, dur, t, p):
    mode = p.get('mode', 'day')
    tod = {'day': 'day', 'autumn': 'autumn', 'night': 'night', 'nightautumn': 'night'}[mode]
    autumn = 'autumn' in mode
    speed = p.get('speed', 22)
    stop_at = p.get('stop_at', None)
    cam0 = p.get('cam0', 0)
    stage_x = p.get('stage_x', None)
    stage_x = int(stage_x) if stage_x is not None else None
    if stop_at is not None:
        # decelerate to stop at stop_at seconds
        if lt < stop_at - 1.2:
            camx = cam0 + speed * lt
        else:
            a = stop_at - 1.2
            u = min(lt - a, 1.2)
            camx = cam0 + speed * a + speed * (u - u * u / 2.4)
        moving = lt < stop_at
    else:
        camx = cam0 + speed * lt
        moving = speed > 0
    ground = 206
    img = grad(W, H, SKY[tod])
    d = ImageDraw.Draw(img)
    if tod == 'night':
        stars(img, t, 80, 11, (0, 0, W, 100))
        d.ellipse([400, 20, 420, 40], fill=C('#fff4d0'))
    else:
        for i, (cx_, cy_, w_) in enumerate(((60, 26, 100), (300, 40, 90))):
            cloud(d, (cx_ - camx * 0.05 + t * 2) % 600 - 100, cy_, w_, (252, 252, 248), mix(SKY[tod][1][1], (255, 255, 255), 0.3))
    lights = []
    lanterns, wins = street_world(img, camx, ground, tod, t, lights, tod == 'night', autumn=autumn, stage_x=stage_x,
                                  stage_kind='night' if tod == 'night' else 'day')
    # NPCs
    r = random.Random(17)
    people = []
    for i in range(p.get('crowd', 7)):
        kind = npc_kind(i + int(p.get('seed', 0)))
        f = 1 if r.random() < 0.5 else -1
        sp = (8 + r.random() * 10) * f
        wx = r.random() * 900 + sp * lt
        sx = (wx - camx) % 700 - 110
        fy = ground + 8 + r.randint(0, 3) * 7
        people.append((fy, kind, sx, f, i))
    if stage_x is not None:
        for i in range(7):
            ax = stage_x - camx - 66 + i * 22
            people.append((ground + 14 + (i % 2) * 8, npc_kind(i + 60), ax, -1 if i % 2 else 1, 100 + i))
    for fy, kind, sx, f, i in sorted(people, key=lambda q: q[0]):
        if i >= 100:
            draw_person(img, kind, sx, fy, t, facing=1, look=1, seed=i, arm='up' if (int(t / BEAT) + i) % 4 == 0 else 'down')
        else:
            draw_person(img, kind, sx, fy, t, walking=True, facing=f, seed=i)
    # scholar
    sxp = p.get('sx', 180)
    draw_person(img, 'scholar', sxp, ground + 20, t, walking=moving, facing=1, look=0 if moving else 1, seed=1,
                arm='down')
    if tod != 'day':
        img = tint(img, AMB[tod])
    d = ImageDraw.Draw(img)
    for i, (lx, ly) in enumerate(lanterns):
        draw_hanging_lantern(img, lx, ly, t, tod == 'night', lights, seed=i)
    if tod == 'night':
        for (wx, wy, ww) in wins:
            lights.append((wx, wy, ww // 2 + 8, (255, 150, 60), 0.6))
        # string of lanterns across top
        for k in range(-1, 12):
            lx = int(k * 44 - (camx * 1.15) % 44)
            ly = 18 + int(abs(math.sin((lx + camx * 1.15) / 88 * math.pi)) * 8)
            draw_hanging_lantern(img, lx, ly, t, True, lights, seed=k, kind='red' if k % 2 else 'yellow')
        d.line([(0, 16), (W, 16)], fill=(40, 30, 40))
        img = add_lights(img, lights)
    if autumn:
        particles(img, t, 46, 21, [C('#f2c040'), C('#e09a30'), C('#f8d870')], vy=16, wind=-10, amp=8)
    elif tod == 'day':
        particles(img, t, 10, 22, [C('#f8b8c8')], vy=10, wind=12)
    else:
        particles(img, t, 20, 23, [C('#ffe08a'), C('#ffb060')], area=(0, 0, W, 200), vy=-6, wind=4, amp=5)
    # foreground pillar passing (parallax 1.6)
    if p.get('fg', True):
        for k in range(-1, 3):
            fx = k * 380 - (camx * 1.6) % 380
            d = ImageDraw.Draw(img)
            pc = C('#5a1e1e') if tod == 'night' else C('#8a2c28')
            d.rectangle([fx, 0, fx + 18, H], fill=pc)
            d.line([(fx + 3, 0), (fx + 3, H)], fill=mix(pc, (255, 255, 255), 0.15))
    return img

# ================================================================== clown crowd (medium, half-res)
def sc_clown(lt, dur, t, p):
    night = p.get('mode') == 'night'
    lo = grad(240, 135, SKY['night' if night else 'day'])
    d = ImageDraw.Draw(lo)
    lights = []
    # backdrop shops
    shop(lo, -20, 96, 84, 56, sign='茶', kind=1, seed=3, night=night)
    shop(lo, 160, 96, 90, 60, sign='糖', kind=2, seed=4, night=night)
    stone_ground(lo, 96, 135, C('#b4aca2'), C('#958d84'))
    # clown center juggling
    cx = 118
    draw_person(lo, 'clown', cx, 108, t, arm='up', mouth=1, seed=4, look=1, facing=1 if int(t / BEAT / 2) % 2 else -1)
    for i in range(3):
        ph = (t / (BEAT * 2) + i / 3) % 1
        bx = cx - 10 + ph * 22 if ph < 0.5 else cx + 12 - (ph - 0.5) * 2 * 22 + 0
        by = 62 - math.sin(ph * math.pi * 2 if ph < 0.5 else (ph - 0.5) * 2 * math.pi) * 0 - math.sin(ph * math.pi) * 24
        col = [C('#e8402e'), C('#3e8fb0'), C('#f2c94c')][i]
        d.rectangle([bx - 1, by - 1, bx + 2, by + 2], fill=col)
        d.point([(bx - 2, by), (bx + 3, by)], fill=col)
        if night: lights.append((bx, by, 6, tuple(int(c * 0.6) for c in col), 1))
    # crowd foreground (laughing heads)
    for i, x in enumerate(range(10, 240, 26)):
        if 96 < x < 140: continue
        bounce = int(beat_pulse(t + i * 0.1) * 2)
        kind = 'scholar' if i == 2 else npc_kind(i + 80)
        draw_person(lo, kind, x, 140 - bounce + (i % 2) * 4, t, look=2, mouth=int(t * 3 + i) % 2, facing=1 if x < 118 else -1, seed=i)
    # kid on shoulders
    draw_person(lo, 'kid', 200, 108, t, arm='up', mouth=1, facing=-1, seed=9)
    draw_person(lo, npc_kind(90), 200, 136, t, facing=-1, look=2, seed=10)
    if night:
        lo = tint(lo, (120, 120, 180))
        for i, lx in enumerate((40, 74, 180, 214)):
            draw_hanging_lantern(lo, lx, 36, t, True, lights, seed=i)
        for i in range(4):
            age = (t * 0.9 + i * 0.5) % 2
            lights += firework(lo, 40 + i * 50, 18 + (i % 2) * 8, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i], n=12, R=14, seed=i)
        lo = add_lights(lo, lights)
    return up2(lo)

# ================================================================== old city at dusk (wide)
def sc_oldcity(lt, dur, t, p):
    night = p.get('mode') == 'night'
    img = grad(W, H, SKY['night' if night else 'dusk'])
    d = ImageDraw.Draw(img)
    pan = lt * 6
    if night:
        stars(img, t, 140, 21, (0, 0, W, 140))
    else:
        d.ellipse([300 - pan * 0.1, 112, 340 - pan * 0.1, 152], fill=C('#ffd890'))
        d.ellipse([306 - pan * 0.1, 118, 334 - pan * 0.1, 146], fill=C('#fff0c0'))
        for i, (cx_, cy_, w_) in enumerate(((40, 60, 120), (260, 40, 110), (420, 80, 90))):
            cloud(d, (cx_ + t * 2) % 600 - 100, cy_, w_, C('#f8a888'), C('#c86880'))
    far = C('#6a4a78') if not night else C('#262650')
    mid = C('#4a3462') if not night else C('#1a1a3a')
    near = C('#2e2042') if not night else C('#100e24')
    far_city(img, 170, 41, far, h=60, pagoda_x=int(140 - pan * 0.3))
    far_city(img, 200, 42, mid, h=50, pagoda_x=None)
    lights = []
    # city wall walkway foreground
    d = ImageDraw.Draw(img)
    d.rectangle([0, 220, W, H], fill=near)
    for xx in range(0, W, 14):
        d.rectangle([xx - (pan % 14), 210, xx + 7 - (pan % 14), 220], fill=near)
    if night:
        r = random.Random(5)
        for i in range(60):
            x = r.random() * W; y = 170 + r.random() * 46
            d.point([(x, y), (x + 1, y)], fill=C('#ffcf6a'))
            if i % 4 == 0: lights.append((x, y, 6, (255, 140, 50), 0.8))
        for i in range(24):
            sx = (r.random() * W + math.sin(t + i) * 4)
            sy = 200 - (t * (5 + r.random() * 4) + r.random() * 240) % 240
            paste(img, sky_lantern_spr(), sx, sy)
            lights.append((sx + 3, sy + 4, 10, (255, 140, 50), 1))
    # scholar silhouette on wall
    spr = person('scholar', int(t * 6) % 4 if lt < dur * 0.7 else 0, 'down', 1, False, int(t * 6) % 2, 0, 1)
    sil = Image.new('RGBA', spr.size, (*near, 255))
    x_s = 120 + min(lt, dur * 0.7) * 10
    img.paste(sil, (int(x_s), 210 - 43 + 2), spr)
    birds(img, t, 7, 14, (0, 50, W, 140), near)
    img = add_lights(img, lights)
    return img

# ================================================================== qin pavilion
def sc_qin(lt, dur, t, p):
    night = p.get('mode') == 'night'
    lo = grad(240, 135, SKY['night' if night else 'dusk'])
    d = ImageDraw.Draw(lo)
    if night:
        stars(lo, t, 40, 31, (0, 0, 240, 60))
        d.ellipse([180, 10, 204, 34], fill=C('#fff4d0'))
    else:
        d.ellipse([190, 50, 214, 74], fill=C('#ffe0a0'))
    wimg = new(240, 45)
    water(wimg, 0, 45, C('#a86080') if not night else C('#2a3060'), C('#5a3a68') if not night else C('#101838'), t, seed=7,
          hi=C('#f8c0a0') if not night else C('#6a7ab0'), density=1.4)
    lo.paste(wimg, (0, 90))
    d = ImageDraw.Draw(lo)
    # lotus leaves on water
    for i in range(8):
        lx = (i * 37 + 10) % 240; ly = 100 + (i * 13) % 30
        d.ellipse([lx - 6, ly - 2, lx + 6, ly + 2], fill=C('#4f8f5a')); d.line([(lx - 4, ly - 1), (lx + 3, ly - 1)], fill=C('#6fb070'))
    # pavilion
    d.rectangle([40, 92, 180, 98], fill=C('#8a5a3a'))
    for xx in (46, 172):
        d.rectangle([xx, 30, xx + 4, 92], fill=PILLAR)
    roof(d, 36, 184, 30, 16, C('#3e6a5a'), C('#264438'), curl=7)
    d.rectangle([44, 30, 176, 34], fill=C('#2f6f6a'))
    # railing
    for xx in range(42, 180, 6):
        d.line([(xx, 84), (xx, 92)], fill=C('#6a4632'))
    d.line([(42, 84), (180, 84)], fill=C('#6a4632'))
    # lady + qin
    draw_person(lo, 'lady', 120, 90, t, arm='forward', look=-1 if not night else 0, facing=-1, seed=6)
    d.rectangle([82, 74, 116, 77], fill=C('#5a3426'))
    d.line([(82, 74), (116, 74)], fill=C('#8a5a3a'))
    for k in range(4):
        vib = int(math.sin(t * 40 + k) * 1) if beat_pulse(t + k * 0.2) > 0.4 else 0
        d.line([(84, 75 + vib * (k % 2)), (114, 75)], fill=C('#f2e0c0')) if k == 0 else None
    for i, xx in enumerate((86, 92, 98, 104, 110)):
        d.point([(xx, 73)], fill=C('#f2c94c'))
    d.rectangle([84, 78, 86, 84], fill=C('#5a3426')); d.rectangle([112, 78, 114, 84], fill=C('#5a3426'))
    if night:
        draw_person(lo, 'scholar', 150, 90, t, look=0, facing=-1, seed=1)
    # notes
    for i in range(5):
        ph = (t * 0.35 + i / 5) % 1
        nx = 90 - ph * 70 + math.sin(ph * 8 + i) * 6
        ny = 66 - ph * 50
        if ph < 0.9: note(d, nx, ny, C('#fff0d0'))
    lights = []
    if night:
        lo = tint(lo, (130, 130, 190))
        for i, lx in enumerate((60, 160)):
            draw_hanging_lantern(lo, lx, 36, t, True, lights, seed=i)
        lo = add_lights(lo, lights)
    particles(lo, t, 10, 31, [C('#f8b8c8'), C('#fff0d0')], area=(0, 0, 240, 135), vy=6, wind=-8)
    return up2(lo)

# ================================================================== night sky tilt -> canal steps with kids
def sc_sky_tilt(lt, dur, t, p):
    fw = p.get('mode') == 'fireworks'
    TH = 470
    big = grad(W, TH, [(0, C('#05061a')), (0.45, C('#141844')), (0.7, C('#2a2a5e')), (1, C('#33306a'))])
    d = ImageDraw.Draw(big)
    # milky way band
    r = random.Random(3)
    for i in range(700):
        u = r.random()
        x = u * W
        y = 40 + u * 160 + r.gauss(0, 18)
        c = mix(C('#6a6aa8'), C('#e8e0ff'), r.random())
        if math.sin(t * (1 + r.random() * 2) + i) > -0.5:
            d.point([(x, y)], fill=c)
    stars(big, t, 200, 41, (0, 0, W, 300))
    lights = []
    if fw:
        for i in range(10):
            age = (t * 0.8 + i * 0.29) % 2.2
            lights += firework(big, 60 + (i * 89) % 360, 60 + (i * 61) % 180, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], R=40, seed=i)
    # skyline bottom
    far_city(big, 340, 51, C('#1a1a3a'), h=50, pagoda_x=380)
    wimg = new(W, TH - 360)
    water(wimg, 0, TH - 360, C('#22305a'), C('#101838'), t, seed=9, hi=C('#4a5a90'))
    big.paste(wimg, (0, 360))
    d = ImageDraw.Draw(big)
    for i in range(14):
        x = 20 + i * 34
        d.point([(x, 344 - (i % 3) * 2)], fill=C('#ffcf6a'))
        lights.append((x, 344, 6, (255, 140, 50), 0.7))
    # tilt
    u = smooth(lt / max(0.1, dur * 0.85))
    oy = int(u * (TH - H))
    big = add_lights(big, lights)
    return big.crop((0, oy, W, oy + H))

def sc_kids(lt, dur, t, p):
    mode = p.get('mode', 'kids')
    img = grad(W, H, SKY['night'])
    d = ImageDraw.Draw(img)
    stars(img, t, 60, 61, (0, 0, W, 70))
    far_city(img, 100, 62, C('#3a3a6a'), h=40)
    gate_far(img, 360, 70, C('#5a5470'), C('#3a405a'))
    wimg = new(W, 170)
    water(wimg, 0, 170, C('#4a6090'), C('#1a2448'), t, seed=11, hi=C('#8a9ac8'))
    img.paste(wimg, (0, 100))
    d = ImageDraw.Draw(img)
    # stone steps left bottom
    d.polygon([(0, 180), (210, 180), (250, 270), (0, 270)], fill=C('#a8a29a'))
    for yy in range(180, 270, 10):
        d.line([(0, yy), (210 + (yy - 180) * 0.44, yy)], fill=C('#7a746e'))
    d.line([(210, 180), (250, 270)], fill=C('#5a5658'), width=2)
    willow(img, 30, 196, t, C('#7cbf6a'), C('#4f9a5a'), size=1.1, seed=12)
    # characters
    if mode == 'kids':
        draw_person(img, 'kid', 160, 192, t, arm='forward', look=2, seed=5)
        draw_person(img, 'kid2', 190, 202, t, arm='forward', look=2, facing=1, seed=6)
        draw_person(img, 'scholar', 92, 192, t, look=1, seed=1)
    else:  # release
        draw_person(img, 'scholar', 196, 200, t, arm='forward' if lt < 1.6 else 'down', look=2, seed=1)
        draw_person(img, 'kid', 140, 192, t, arm='up', mouth=1, seed=5)
        draw_person(img, 'kid2', 110, 196, t, arm='up', mouth=1, seed=6)
    img = tint(img, AMB['night'])
    lights = []
    # lanterns: launched from steps drifting out
    r = random.Random(13)
    n = 10 if mode == 'kids' else 34
    for i in range(n):
        born = r.random() * (dur + 4) - 4 if mode == 'kids' else r.random() * 8 - 8
        if i == 0: born = 0.6
        age = lt - born
        if age < 0: continue
        x = 220 + age * (8 + r.random() * 6) + r.random() * 20
        y = 210 - age * (2.4 + r.random() * 1.5) + r.random() * 10 - 5
        if i == 0 and mode == 'release':
            x = 222 + max(0, lt - 1.2) * 8; y = 214 - max(0, lt - 1.2) * 3
        if x > W + 10 or y < 104: continue
        reflection(img, x, y + 4, y + 16, C('#a86030'), t, seed=i)
        paste(img, lotus_spr(True, written=(mode == 'release' and i == 0)), x - 7, y - 8)
        lights.append((x, y - 4, 16 if i else 22, (255, 170, 80), 1))
    if mode == 'release':
        for i in range(8):
            age = (t * 0.7 + i * 0.4) % 2.3
            lights += firework(img, 260 + (i * 47) % 200, 30 + (i * 29) % 40, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], seed=i)
    img = add_lights(img, lights)
    return img

# ================================================================== balcony + veil
def sc_balcony(lt, dur, t, p):
    mode = p.get('mode', 'veil')
    lo = grad(240, 135, SKY['night'])
    d = ImageDraw.Draw(lo)
    stars(lo, t, 30, 71, (0, 0, 240, 40))
    # building facade
    d.rectangle([20, 0, 220, 135], fill=C('#c8b8a0'))
    d.rectangle([20, 70, 220, 74], fill=C('#6a3a2a'))
    for xx in (20, 216):
        d.rectangle([xx, 0, xx + 4, 135], fill=PILLAR)
    # window opening
    d.rectangle([70, 10, 170, 66], fill=C('#ffcf8a'))
    d.rectangle([66, 8, 174, 10], fill=BEAM); d.rectangle([66, 66, 174, 70], fill=BEAM)
    # lady inside
    draw_person(lo, 'lady', 124, 70, t, arm='head' if mode == 'veil' and lt > 0.6 else 'forward', look=-2 if mode == 'veil' else -2, facing=-1, seed=6)
    # veil curtain (dithered translucent) parted progressively
    lift = smooth((lt - 0.4) / 1.6) if mode == 'veil' else 1.0
    a = np.array(lo)
    ys, xs = np.mgrid[0:135, 0:240]
    th = BAYER[ys % 4, xs % 4]
    for side in (0, 1):
        x0, x1 = (70, 120) if side == 0 else (120, 170)
        edge = (120 - 50 * lift + np.sin(ys / 6 + t * 2) * 2) if side == 0 else (120 + 50 * lift + np.sin(ys / 6 + t * 2 + 1) * 2)
        if side == 0:
            m = (xs >= 70) & (xs < edge) & (ys >= 10) & (ys < 66)
        else:
            m = (xs > edge) & (xs <= 170) & (ys >= 10) & (ys < 66)
        m &= th < 0.55
        a[m] = (a[m] * 0.3 + np.array(C('#f8c8d8')) * 0.7).astype(np.uint8)
    lo = Image.fromarray(a)
    d = ImageDraw.Draw(lo)
    # lattice frame edges
    d.rectangle([70, 10, 170, 66], outline=BEAM)
    # balcony rail
    d.rectangle([56, 66, 184, 88], fill=C('#8a3a2a'))
    for xx in range(60, 182, 6):
        d.rectangle([xx, 74, xx + 2, 86], fill=C('#5a2a20'))
    d.line([(56, 72), (184, 72)], fill=C('#e8b84e'))
    lights = []
    if mode == 'meet':
        draw_person(lo, 'rider', 150, 132, t, look=2, arm='up', seed=7)
        paste(lo, horse_spr(0, stand=True), 154, 132 - 54)
    lo = tint(lo, (180, 170, 210))
    for lx in (40, 200):
        draw_hanging_lantern(lo, lx, 14, t, True, lights, seed=lx)
    lights.append((120, 40, 46, (200, 120, 60), 0.6))
    lo = add_lights(lo, lights)
    particles(lo, t, 8, 72, [C('#f8b8c8')], vy=8, wind=6)
    return up2(lo)

# ================================================================== inn & moored boats
def sc_inn(lt, dur, t, p):
    festive = p.get('mode') == 'festive'
    img = grad(W, H, SKY['night'])
    d = ImageDraw.Draw(img)
    stars(img, t, 70, 81, (0, 0, W, 90))
    d.ellipse([60, 24, 82, 46], fill=C('#fff4d0'))
    far_city(img, 120, 82, C('#3a3a6a'), h=40)
    wimg = new(W, 130)
    water(wimg, 0, 130, C('#3a5080'), C('#141c40'), t, seed=13, hi=C('#7080b8'))
    img.paste(wimg, (0, 160))
    d = ImageDraw.Draw(img)
    # inn building on bank right
    d.rectangle([180, 150, W, 166], fill=C('#8f8a86'))
    wins = []
    shop(img, 210, 152, 150, 70, sign='酒', kind=0, seed=2, night=True, wins=wins, story2=True)
    shop(img, 366, 152, 110, 60, sign='栈', kind=1, seed=3, night=True, wins=wins)
    # flag
    fx, fy = 200, 70
    d.line([(fx, fy), (fx, 152)], fill=C('#5a3a26'), width=2)
    wave = int(math.sin(t * 3) * 2)
    d.polygon([(fx + 1, fy + 2), (fx + 24, fy + 4 + wave), (fx + 22, fy + 34 + wave), (fx + 1, fy + 32)], fill=C('#e8e0c8'))
    d.line([(fx + 1, fy + 2), (fx + 24, fy + 4 + wave)], fill=C('#c8342e'))
    m = text_mask('酒', 14, 1)
    img.paste(C('#c8342e'), (fx + 5, fy + 10 + wave // 2), m)
    # boats moored
    for i, (bx, by) in enumerate(((90, 200), (160, 236), (40, 252))):
        boat(img, bx, by, t + i * 1.3, 1)
    # scholar walking to the door
    sx = 230 + min(lt, 2.2) * 26 if not festive else 300
    draw_person(img, 'scholar', sx, 166, t, walking=(lt < 2.2 and not festive), facing=1, seed=1)
    if festive:
        for i in range(5):
            draw_person(img, npc_kind(i + 120), 220 + i * 50, 166 + (i % 2) * 2, t, arm='up' if (int(t / BEAT) + i) % 2 else 'down', mouth=1, facing=1 if i % 2 else -1, seed=i)
    img = tint(img, AMB['night'])
    lights = []
    for (wx, wy, ww) in wins:
        lights.append((wx, wy, ww // 2 + 10, (255, 150, 60), 0.7))
    for k in range(6):
        draw_hanging_lantern(img, 224 + k * 44, 96, t, True, lights, seed=k)
    for i, (bx, by) in enumerate(((90, 200), (160, 236), (40, 252))):
        draw_hanging_lantern(img, bx + 22, by - 30, t, True, lights, seed=i + 9, kind='yellow')
        reflection(img, bx + 22, by + 4, by + 24, C('#a86030'), t, seed=i)
    if festive:
        for i in range(8):
            age = (t * 0.8 + i * 0.33) % 2.2
            lights += firework(img, 80 + (i * 61) % 320, 30 + (i * 23) % 40, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], seed=i)
    img = add_lights(img, lights)
    return img

# ================================================================== rider gallop
def sc_rider(lt, dur, t, p):
    mode = p.get('mode', 'night')
    tod = 'night' if 'night' in mode else 'day'
    lady = 'lady' in mode
    speed = 120
    camx = lt * speed + p.get('cam0', 3000)
    ground = 206
    img = grad(W, H, SKY[tod])
    d = ImageDraw.Draw(img)
    if tod == 'night':
        stars(img, t, 80, 91, (0, 0, W, 100))
        d.ellipse([400, 20, 420, 40], fill=C('#fff4d0'))
    lights = []
    lanterns, wins = street_world(img, camx, ground, tod, t, lights, tod == 'night')
    # horse runs at fixed screen position
    hx = 200 + math.sin(lt * 1.3) * 10
    fr = int(t * 12) % 4
    paste(img, horse_spr(fr, rider=True, lady=lady), hx - 26, ground + 22 - 56)
    # dust
    for i in range(6):
        ph = (t * 3 + i / 6) % 1
        dx = hx - 26 - ph * 40
        d = ImageDraw.Draw(img)
        d.ellipse([dx - 3 * ph * 2, ground + 18 - ph * 6, dx + 3 * ph * 2, ground + 20], fill=mix(C('#c8bca8'), C('#b4aca2'), ph))
    if tod != 'day':
        img = tint(img, AMB[tod])
    for i, (lx, ly) in enumerate(lanterns):
        draw_hanging_lantern(img, lx, ly, t, tod == 'night', lights, seed=i, amp=2.5)
    if tod == 'night':
        for (wx, wy, ww) in wins:
            lights.append((wx, wy, ww // 2 + 8, (255, 150, 60), 0.6))
        if lady:
            for i in range(8):
                age = (t * 0.8 + i * 0.33) % 2.2
                lights += firework(img, 60 + (i * 61) % 360, 30 + (i * 23) % 40, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], seed=i)
        img = add_lights(img, lights)
    # speed lines
    d = ImageDraw.Draw(img)
    r = random.Random(int(t * 10))
    for i in range(6):
        y = r.randint(150, 260); x = r.randint(0, W)
        d.line([(x, y), (x + 30, y)], fill=(240, 240, 230) if tod == 'day' else (120, 120, 170))
    return img

def sc_rider_close(lt, dur, t, p):
    """rider slows & stops below lady's window - medium"""
    lady_on = p.get('mode') == 'together'
    lo = grad(240, 135, SKY['night'])
    d = ImageDraw.Draw(lo)
    stars(lo, t, 30, 92, (0, 0, 240, 40))
    shop(lo, -10, 112, 120, 70, sign='绸', kind=2, seed=7, night=True, story2=True)
    shop(lo, 120, 112, 120, 64, sign='茶', kind=0, seed=8, night=True)
    stone_ground(lo, 112, 135, C('#9a948e'), C('#858078'))
    u = smooth(lt / 2.0)
    hx = -30 + u * 150 if not lady_on else 30 + lt * 40
    fr = int(t * 12) % 4 if (u < 1 or lady_on) else 0
    stand = u >= 1 and not lady_on
    paste(lo, horse_spr(fr, rider=True, lady=lady_on, stand=stand), hx - 26, 132 - 56)
    lights = []
    lo = tint(lo, (120, 120, 180))
    for i, lx in enumerate((20, 90, 150, 220)):
        draw_hanging_lantern(lo, lx, 34, t, True, lights, seed=i)
    if lady_on:
        for i in range(5):
            age = (t * 0.8 + i * 0.43) % 2.2
            lights += firework(lo, 30 + i * 45, 14 + (i % 2) * 8, age, [C('#ff6a6a'), C('#ffd060'), C('#80d0ff'), C('#ff90e0')][i % 4], n=12, R=16, seed=i)
    lo = add_lights(lo, lights)
    if lady_on:
        particles(lo, t, 12, 93, [C('#f8b8c8')], vy=8, wind=-10)
    return up2(lo)

# ================================================================== rooftop drinking under moon
def sc_drink(lt, dur, t, p):
    lo = grad(240, 135, [(0, C('#0b0d2a')), (1, C('#2a2a60'))])
    d = ImageDraw.Draw(lo)
    stars(lo, t, 60, 101, (0, 0, 240, 100))
    mx, my = 160, 44
    for rr, c in ((34, C('#2e3270')), (28, C('#3c4080'))):
        d.ellipse([mx - rr, my - rr, mx + rr, my + rr], fill=c)
    d.ellipse([mx - 22, my - 22, mx + 22, my + 22], fill=C('#fff4d0'))
    d.ellipse([mx - 10, my - 8, mx - 2, my], fill=C('#f0e4b8')); d.ellipse([mx + 6, my + 4, mx + 12, my + 10], fill=C('#f0e4b8'))
    far_city(lo, 110, 102, C('#1a1a3a'), h=30)
    # roof ridge diagonal
    d.polygon([(0, 104), (240, 92), (240, 135), (0, 135)], fill=C('#2c3146'))
    for xx in range(0, 240, 5):
        d.line([(xx, 104 - xx * 0.05), (xx + 6, 135)], fill=C('#3a405a'))
    d.line([(0, 104), (240, 92)], fill=C('#4a5272'), width=2)
    # scholar sitting on ridge drinking (sprite cropped so legs hidden by ridge)
    lift = (int(lt / (BEAT * 2)) % 2 == 1)
    spr = person('scholar', 0, 'up' if lift else 'forward', 1 if lift else 0, False, int(t * 3) % 2, 0, 1)
    sx, sy = 96, 98 - 32
    lo.paste(spr.crop((0, 0, 32, 34)), (sx - 14, sy), spr.crop((0, 0, 32, 34)))
    # wine gourd
    gx, gy = (sx + 8, sy + 8) if lift else (sx + 12, sy + 20)
    d.ellipse([gx - 2, gy - 2, gx + 2, gy + 2], fill=C('#d8a048')); d.ellipse([gx - 3, gy + 1, gx + 3, gy + 7], fill=C('#d8a048'))
    d.point([(gx, gy - 3)], fill=C('#c8342e'))
    # fireflies / drifting petals
    particles(lo, t, 10, 103, [C('#ffe08a')], area=(0, 40, 240, 120), vy=-3, wind=3, amp=4)
    # sky lanterns
    lights = [(mx, my, 50, (60, 60, 40), 1)]
    for i in range(6):
        sx_ = 20 + i * 38 + math.sin(t + i) * 3
        sy_ = 120 - (t * 5 + i * 21) % 130
        paste(lo, sky_lantern_spr(), sx_, sy_)
        lights.append((sx_ + 3, sy_ + 4, 8, (255, 140, 50), 1))
    lo = add_lights(lo, lights)
    return up2(lo)

# ================================================================== market (bun stall / peddler) medium
def sc_market(lt, dur, t, p):
    mode = p.get('mode', 'bun')
    lo = grad(240, 135, SKY['day'])
    d = ImageDraw.Draw(lo)
    for i, (cx_, cy_, w_) in enumerate(((20, 10, 70), (150, 6, 60))):
        cloud(d, (cx_ + t * 2) % 300 - 40, cy_, w_, (252, 252, 248), C('#cfe4ec'))
    shop(lo, -10, 100, 110, 60, sign='饼', kind=1, seed=11)
    shop(lo, 112, 100, 130, 62, sign='货', kind=2, seed=12, story2=True)
    stone_ground(lo, 100, 135, C('#b4aca2'), C('#958d84'))
    if mode == 'bun':
        # steamer stall
        d.rectangle([30, 86, 90, 112], fill=C('#8a5a3a')); d.line([(30, 86), (90, 86)], fill=C('#b88a5a'))
        for i, sx in enumerate((38, 58)):
            for k in range(3):
                d.rectangle([sx, 76 - k * 6, sx + 16, 80 - k * 6], fill=C('#c8a070')); d.line([(sx, 76 - k * 6), (sx + 16, 76 - k * 6)], fill=C('#e8c890'))
        for i in range(6):
            d.ellipse([34 + i * 9, 82, 40 + i * 9, 86], fill=C('#f8ecd0'))
        for i in range(10):
            ph = (t * 0.6 + i / 10) % 1
            sx = 46 + (i % 2) * 20 + math.sin(ph * 8 + i) * 4
            sy = 60 - ph * 40
            if ph < 0.9: d.point([(sx, sy), (sx + 1, sy), (sx, sy - 1)], fill=(255, 255, 255))
        draw_person(lo, 'peddler', 60, 86, t, arm='forward', mouth=int(t * 3) % 2, facing=1, seed=12)
        u = smooth(lt / 1.6)
        draw_person(lo, 'scholar', 160 - u * 24, 116, t, walking=lt < 1.6, facing=-1, look=1, seed=1, mouth=0)
        if lt > 1.6:
            # smell wisps to nose
            for i in range(3):
                ph = (t * 0.8 + i / 3) % 1
                d.point([(80 + ph * 34, 76 + math.sin(ph * 9) * 3)], fill=C('#fff0d0'))
            d.text((126, 74), '~', fill=(255, 255, 255))
    else:
        # peddler with lucky knots & pinwheels
        d.rectangle([110, 88, 190, 112], fill=C('#8a5a3a')); d.line([(110, 88), (190, 88)], fill=C('#b88a5a'))
        d.line([(114, 40), (114, 88)], fill=C('#6a4632')); d.line([(186, 40), (186, 88)], fill=C('#6a4632'))
        d.line([(114, 42), (186, 42)], fill=C('#6a4632'))
        for i, kx in enumerate(range(120, 184, 10)):
            ky = 46 + math.sin(t * 2 + i) * 1
            d.line([(kx, 42), (kx, ky)], fill=C('#c8342e'))
            d.polygon([(kx, ky), (kx + 4, ky + 4), (kx, ky + 8), (kx - 4, ky + 4)], fill=C('#e8402e'))
            d.point([(kx, ky + 4)], fill=C('#f2c94c'))
            d.line([(kx, ky + 8), (kx, ky + 14)], fill=C('#e8402e'))
        for i, wx in enumerate((124, 150, 176)):
            ang = t * 6 + i
            cols = [C('#e8402e'), C('#f2c94c'), C('#3e8fb0'), C('#7cc07a')]
            for k in range(4):
                a = ang + k * 1.57
                d.polygon([(wx, 76), (wx + math.cos(a) * 6, 76 + math.sin(a) * 6), (wx + math.cos(a + 0.8) * 4, 76 + math.sin(a + 0.8) * 4)], fill=cols[k])
            d.line([(wx, 76), (wx, 90)], fill=C('#6a4632'))
        draw_person(lo, 'peddler', 150, 92, t, arm='forward', mouth=int(t * 3) % 2, facing=-1, seed=13)
        holding = lt > 1.4 and mode == 'knot'
        draw_person(lo, 'scholar', 70, 116, t, arm='up' if holding else 'forward', facing=1 if mode == 'knot' else (1 if lt < 0.8 else -1), look=1, seed=1)
        if holding:
            for kk in (0, 6):
                kx, ky = 78 + kk, 52
                d.polygon([(kx, ky), (kx + 3, ky + 3), (kx, ky + 6), (kx - 3, ky + 3)], fill=C('#e8402e'))
                d.line([(kx, ky + 6), (kx, ky + 10)], fill=C('#e8402e'))
        if mode == 'notes':
            for i in range(5):
                ph = (t * 0.4 + i / 5) % 1
                nx = 240 - ph * 180; ny = 50 + math.sin(ph * 10 + i) * 8
                note(d, nx, ny, [C('#3e3a8a'), C('#c8342e')][i % 2])
    particles(lo, t, 8, 111, [C('#f8b8c8')], vy=8, wind=8)
    return up2(lo)

# ================================================================== lady with veil passing (medium)
def sc_veil_pass(lt, dur, t, p):
    lo = grad(240, 135, SKY['day'])
    shop(lo, -10, 100, 120, 62, sign='绸', kind=2, seed=21)
    shop(lo, 120, 100, 130, 60, sign='书', kind=0, seed=22)
    stone_ground(lo, 100, 135, C('#b4aca2'), C('#958d84'))
    d = ImageDraw.Draw(lo)
    blossom_tree(lo, 200, 104, t, C('#f8b0c8'), C('#e888a8'), size=0.8, seed=23)
    lx = 60 + lt * 22
    draw_person(lo, 'lady', lx, 128, t, walking=True, facing=1, speed=6, seed=6)
    # veil hat: wide brim with gauze
    hy = 128 - 43 + 6
    d.rectangle([lx - 9, hy - 6, lx + 9, hy - 5], fill=C('#d8c8a0'))
    d.rectangle([lx - 2, hy - 9, lx + 2, hy - 6], fill=C('#d8c8a0'))
    gust = smooth((lt - 1.0) / 0.8) * (1 - smooth((lt - 2.2) / 0.5))
    a = np.array(lo)
    ys, xs = np.mgrid[0:135, 0:240]
    th = BAYER[ys % 4, xs % 4]
    m = (xs >= lx - 9) & (xs <= lx + 9 + gust * 6) & (ys >= hy - 4) & (ys <= hy + 14 - gust * 9) & (th < 0.5)
    a[m] = (a[m] * 0.35 + np.array(C('#fff0f4')) * 0.65).astype(np.uint8)
    lo = Image.fromarray(a)
    draw_person(lo, 'scholar', 200, 132, t, look=1, facing=-1, seed=1)
    particles(lo, t, 20, 24, [C('#f8b8c8'), C('#ffe0e8')], vy=10, wind=20 + gust * 30)
    return up2(lo)

# ================================================================== grand opera stage (wide & close)
def sc_opera(lt, dur, t, p):
    mode = p.get('mode', 'wide')
    if mode == 'wide':
        img = grad(W, H, SKY['night'])
        d = ImageDraw.Draw(img)
        stars(img, t, 60, 121, (0, 0, W, 60))
        lights = []
        # big stage
        sx, ground = 240, 230
        zoom = 1 + smooth(lt / dur) * 0
        d.rectangle([60, 40, 420, 200], fill=C('#2a1418'))
        d.rectangle([80, 60, 400, 190], fill=C('#b8302e'))
        for xx in range(80, 400, 10):
            d.line([(xx, 60), (xx, 190)], fill=C('#982624'))
        d.rectangle([180, 66, 300, 104], fill=C('#e8b84e')); d.rectangle([184, 70, 296, 100], fill=C('#2a6a5a'))
        m = text_mask('游京', 24, 1)
        img.paste(C('#f6d26a'), (240 - m.width // 2, 85 - m.height // 2), m)
        for px_ in (60, 410):
            d.rectangle([px_, 30, px_ + 10, 200], fill=PILLAR)
            d.line([(px_ + 2, 30), (px_ + 2, 200)], fill=C('#d8584a'))
        roof(d, 44, 436, 30, 26, C('#3e6a5a'), C('#264438'), curl=10)
        d.rectangle([50, 30, 430, 38], fill=C('#2f6f6a'))
        for xx in range(52, 430, 10):
            d.rectangle([xx, 31, xx + 6, 36], fill=C('#3e8fb0'))
        d.rectangle([40, 190, 440, 206], fill=C('#6a4632')); d.line([(40, 190), (440, 190)], fill=C('#a87048'))
        # performers
        beat_i = int(t / BEAT)
        draw_person(img, 'opera', 240, 190, t, arm='up' if beat_i % 2 == 0 else 'forward', mouth=int(t * 4) % 2, facing=1 if (beat_i // 4) % 2 else -1, seed=3)
        draw_person(img, 'clown', 160, 190, t, arm='up' if beat_i % 2 else 'down', facing=1, seed=4)
        draw_person(img, 'rider', 320, 190, t, arm='forward', facing=-1, seed=7)
        # sleeves
        for side in (-1, 1):
            sw = math.sin(t * 3 + side) * 10
            pts = [(240 + side * 6, 166), (240 + side * 20 + sw, 150), (240 + side * 34 + sw * 1.5, 160), (240 + side * 40 + sw, 176)]
            d.line(pts, fill=(250, 250, 250), width=2)
        img = tint(img, (150, 140, 190))
        d = ImageDraw.Draw(img)
        for k in range(8):
            draw_hanging_lantern(img, 80 + k * 46, 44, t, True, lights, seed=k)
        # spotlights
        pulse = beat_pulse(t)
        lights.append((240, 150, 90, (int(120 + 60 * pulse), 90, 50), 1))
        # audience silhouettes foreground
        for i in range(16):
            x = i * 32 + 6
            bob = int(beat_pulse(t + i * 0.07) * 3)
            d.ellipse([x - 9, 236 - bob, x + 9, 256 - bob], fill=C('#120e1e'))
            d.rectangle([x - 14, 250 - bob, x + 14, 270], fill=C('#120e1e'))
            if i % 3 == 0:
                d.rectangle([x - 2, 226 - bob, x + 2, 236 - bob], fill=C('#120e1e'))
        img = add_lights(img, lights)
        particles(img, t, 30, 122, [C('#f8b8c8'), C('#ffe08a')], area=(60, 40, 420, 200), vy=10, wind=4)
        return img
    elif mode == 'close':
        lo = new(240, 135, C('#b8302e'))
        d = ImageDraw.Draw(lo)
        for xx in range(0, 240, 8):
            d.line([(xx, 0), (xx, 135)], fill=C('#982624'))
        # spotlight circle
        pulse = beat_pulse(t)
        d.ellipse([60, 10, 180, 140], fill=C('#d8504a'))
        d.ellipse([80, 24, 160, 140], fill=C('#e8685a'))
        # performer scaled 2x more (4x overall) - draw big
        beat_i = int(t / BEAT)
        spr = person('opera', 0, 'up' if beat_i % 2 == 0 else 'forward', 0, (t % 3.1) < 0.1, 0, int(t * 4) % 2, -1 if (beat_i // 2) % 2 else 1)
        big = spr.resize((64, 92), Image.NEAREST)
        lo.paste(big, (120 - 32, 135 - 88), big)
        # water sleeves - long flowing ribbons swing on beats
        for side in (-1, 1):
            ph = (t / BEAT) % 2
            amp = math.sin(ph * math.pi) * 30
            pts = []
            for k in range(14):
                u = k / 13
                x = 120 + side * (10 + u * 60)
                y = 70 - amp * math.sin(u * math.pi) * (0.8 if side > 0 else 1.0) + u * 20 + math.sin(t * 4 + u * 6) * 4
                pts.append((x, y))
            d.line(pts, fill=(250, 250, 250), width=4)
            d.line(pts, fill=C('#d8d8f0'), width=1)
        lo = add_lights(lo, [(120, 70, 70, (int(50 + 80 * pulse), 40, 20), 1)])
        particles(lo, t, 24, 131, [C('#f8b8c8'), C('#ffe08a'), C('#ffffff')], vy=16, wind=0)
        return up2(lo)
    else:  # audience: scholar inspired, lit faces
        lo = new(240, 135, C('#140e20'))
        d = ImageDraw.Draw(lo)
        d.rectangle([0, 0, 240, 50], fill=C('#5a1e22'))
        for xx in range(0, 240, 6):
            d.line([(xx, 0), (xx, 50)], fill=C('#4a161a'))
        lights = []
        for i in range(8):
            x = 14 + i * 30
            if i == 3: continue
            draw_person(lo, npc_kind(i + 140), x, 120 + (i % 2) * 6, t, look=2, facing=1 if i < 3 else -1, mouth=int(t * 2 + i) % 2, seed=i)
        arm = 'down' if lt < 1.2 else 'up'
        draw_person(lo, 'scholar', 104, 116, t, look=2, arm=arm, mouth=1 if lt > 1.2 else 0, seed=1)
        if lt > 1.2:
            # brush raised + sparkle
            d.line([(112, 52), (112, 62)], fill=C('#6a4632'))
            r = random.Random(int(t * 8))
            for i in range(6):
                sx = 112 + r.randint(-10, 10); sy = 50 + r.randint(-10, 6)
                d.point([(sx, sy), (sx + 1, sy), (sx - 1, sy), (sx, sy + 1), (sx, sy - 1)], fill=C('#ffe08a'))
        lo = tint(lo, (180, 140, 170))
        lights.append((110, 40, 120, (110, 60, 40), 1))
        lo = add_lights(lo, lights)
        return up2(lo)

# ================================================================== end card
def sc_endcard(lt, dur, t, p):
    img = sc_plaque(10, 10, t, {'mode': 'end'})
    d = ImageDraw.Draw(img)
    return img
