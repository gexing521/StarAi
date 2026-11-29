#!/usr/bin/env python3
"""像素风MV制作 —— 通用渲染器
项目目录结构:
  project/
    config.json   # 见 SKILL.md「config.json」一节
    scenes.py     # 本曲专属场景函数 sc_xxx(lt, dur, t, p) -> PIL.Image (480x270 或 240x135)
用法:
  python3 render.py <project> still <outdir> t1 t2 ...      # 抽帧 (960x540 PNG)
  python3 render.py <project> sheet <name> [t ...]          # 每个镜头抽一帧 → 3x3 联系表
  python3 render.py <project> range <f0> <f1> <out.mp4>      # 渲染帧区间（被 build.py 并行调用）
"""
import sys, os, re, json, subprocess, importlib.util
sys.dont_write_bytecode = True
import numpy as np
from PIL import Image, ImageDraw

ENGINE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ENGINE)
from lib import *  # noqa

PROJ = os.path.abspath(sys.argv[1])
sys.path.insert(0, PROJ)
CFG = json.load(open(os.path.join(PROJ, 'config.json'), encoding='utf-8'))
spec = importlib.util.spec_from_file_location('scenes', os.path.join(PROJ, 'scenes.py'))
S = importlib.util.module_from_spec(spec); spec.loader.exec_module(S)

FPS = CFG.get('fps', 30)
DUR = float(CFG['duration'])
SW, SH2 = 960, 540            # 字幕层分辨率；最终 nearest 放大到 1920x1080

# ------------------------------------------------------------------ lyrics
def load_lyrics():
    sub = CFG['subtitles']
    skip_before = sub.get('skip_before', 0.0)
    lead = sub.get('lead', 0.12)
    rows = []
    for line in open(os.path.join(PROJ, sub['lrc']) if not os.path.isabs(sub['lrc']) else sub['lrc'], encoding='utf-8', errors='ignore'):
        m = re.match(r'\[(\d+):(\d+(?:\.\d+)?)\](.*)', line.strip())
        if not m: continue
        t = int(m.group(1)) * 60 + float(m.group(2))
        if t < skip_before: continue
        rows.append((t, m.group(3).strip()))
    out = []
    for i, (t, txt) in enumerate(rows):
        if not txt: continue
        nt = rows[i + 1][0] if i + 1 < len(rows) else t + 3.2
        end = min(nt - 0.08, t + sub.get('max_line', 6.0))
        out.append([t - lead, end, txt])
    for k, v in sub.get('end_fix', {}).items():       # {"65.89": 69.2}  按原始时间戳修正结束
        for L in out:
            if abs(L[0] + lead - float(k)) < 0.02: L[1] = v
    for k, v in sub.get('text_fix', {}).items():      # 错字/断行修正 {"原句": "新句"}
        for L in out:
            if L[2] == k: L[2] = v
    return out
LYR = load_lyrics()

def style_of(t):
    for blk in CFG['subtitles'].get('styles', []):
        if blk['from'] <= t < blk['to']: return blk
    return CFG['subtitles'].get('default_style', {})

# ------------------------------------------------------------------ shots
SH = []
for s in CFG['shots']:
    SH.append((float(s['t']), getattr(S, s['scene']), s.get('p', {}), float(s.get('dissolve', 0))))
SH.sort(key=lambda x: x[0])

def shot_at(t):
    i = 0
    for k, s in enumerate(SH):
        if t >= s[0]: i = k
    return i

def render_scene(i, t):
    st, fn, p, _ = SH[i]
    en = SH[i + 1][0] if i + 1 < len(SH) else DUR
    img = fn(t - st, en - st, t, p)
    if img.size != (W, H): img = img.resize((W, H), Image.NEAREST)
    return img

# ------------------------------------------------------------------ subtitles
def split_line(txt, maxc):
    if len(txt) <= maxc: return [txt]
    parts = txt.split(' ')
    if len(parts) > 1:
        best = min(range(1, len(parts)), key=lambda k: abs(len(' '.join(parts[:k])) - len(' '.join(parts[k:]))))
        return [' '.join(parts[:best]), ' '.join(parts[best:])]
    h = (len(txt) + 1) // 2
    return [txt[:h], txt[h:]]

def draw_sub_line(lay, d, txt, y0, lt, al, st, sz):
    f = font(sz, 1)
    chars = list(txt)
    widths = [sz // 2 if ch == ' ' else int(f.getlength(ch)) + 1 for ch in chars]
    total = sum(widths); x0 = SW // 2 - total // 2
    pad = 18
    plate = (*st.get('plate', (20, 16, 30)), int(150 * al))
    acc = tuple(st.get('accent', (232, 64, 46)))
    col = tuple(st.get('color', (255, 246, 228)))
    d.rectangle([x0 - pad, y0 - 7, x0 + total + pad, y0 + sz + 7], fill=plate)
    d.line([(x0 - pad + 4, y0 - 7), (x0 + total + pad - 4, y0 - 7)], fill=(*acc, int(255 * al)))
    d.line([(x0 - pad + 4, y0 + sz + 7), (x0 + total + pad - 4, y0 + sz + 7)], fill=(*acc, int(255 * al)))
    mk = (x0 - pad - 12, y0 + sz // 2 - 5)
    if st.get('marker', 'lantern') == 'seal':
        d.rectangle([mk[0], mk[1], mk[0] + 8, mk[1] + 8], fill=(*acc, int(255 * al)))
    else:
        d.ellipse([mk[0], mk[1], mk[0] + 8, mk[1] + 10], fill=(*acc, int(255 * al)))
    per = min(0.07, 0.9 / max(1, len(chars)))
    x = x0
    for k, ch in enumerate(chars):
        ct = lt - k * per
        if ch != ' ' and ct > 0:
            pop = 2 if ct < 0.06 else (1 if ct < 0.12 else 0)
            m = text_mask(ch, sz, 1).point(lambda v: int(v * al))
            yy = y0 - pop
            for dx, dy in ((2, 2), (1, 2), (2, 1)):
                lay.paste((10, 8, 18, int(255 * al)), (x + dx, yy + dy), m)
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                lay.paste((30, 20, 34, int(255 * al)), (x + dx, yy + dy), m)
            lay.paste((*col, int(255 * al)), (x, yy), m)
        x += widths[k]

def sub_layer(t):
    lay = Image.new('RGBA', (SW, SH2), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    sub = CFG['subtitles']
    sz = sub.get('size', 28)
    for c in CFG.get('captions', []):   # 片头署名 / 角标 等固定文字
        if c['from'] <= t < c['to']:
            m = text_mask(c['text'], c.get('size', 20), 1)
            if c.get('pos') == 'corner':
                x, y = 28, 26
                d.rectangle([x - 8, y - 6, x + m.width + 8, y + m.height + 6], fill=(178, 40, 36, 230))
                d.rectangle([x - 6, y - 4, x + m.width + 6, y + m.height + 4], outline=(255, 214, 150, 230))
            else:
                x, y = SW // 2 - m.width // 2, c.get('y', 470)
                for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1), (1, 1)):
                    lay.paste((30, 20, 30, 255), (x + dx, y + dy), m)
            lay.paste((255, 236, 200, 255), (x, y), m)
    for (a, b, txt) in [l for l in LYR if l[0] <= t < l[1]]:
        al = max(0.0, min(1, (t - a) / 0.15, (b - t) / 0.18))
        if al <= 0: continue
        st = style_of(a)
        lines = split_line(txt, sub.get('max_chars', 16))
        ybase = sub.get('y', 474) - (len(lines) - 1) * (sz + 18)
        for li, L in enumerate(lines):
            draw_sub_line(lay, d, L, ybase + li * (sz + 18), t - a - li * 0.25, al, st, sz)
    return lay

# ------------------------------------------------------------------ frame
def frame(n):
    t = n / FPS
    i = shot_at(t)
    img = render_scene(i, t)
    st, _, _, tin = SH[i]
    if tin > 0 and t - st < tin and i > 0:
        img = dissolve(render_scene(i - 1, t), img, (t - st) / tin)
    fo = CFG.get('fade_out', 3.0)
    if fo and t > DUR - fo:
        img = dissolve(img, Image.new('RGB', (W, H), (8, 6, 14)), (t - (DUR - fo)) / fo)
    big = img.resize((SW, SH2), Image.NEAREST)
    lay = sub_layer(t)
    big.paste(lay, (0, 0), lay)
    return big

def render_range(a, b, out):
    cmd = ['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{SW}x{SH2}', '-r', str(FPS), '-i', '-',
           '-vf', 'scale=1920:1080:flags=neighbor', '-c:v', 'libx264', '-preset', 'medium', '-crf', '16',
           '-pix_fmt', 'yuv420p', '-tune', 'animation', out]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as process:
        with process.stdin as stream:
            for n in range(a, b):
                stream.write(frame(n).tobytes())
        if process.wait():
            raise subprocess.CalledProcessError(process.returncode, cmd)

def sheet(name, ts):
    import traceback
    if not ts:
        ts = [round(s[0] + ((SH[i + 1][0] if i + 1 < len(SH) else DUR) - s[0]) * 0.6, 2) for i, s in enumerate(SH)]
    ims = []
    failed = []
    for t in ts:
        try: ims.append(frame(int(t * FPS)))
        except Exception:
            failed.append(t)
            print('FAIL', t, SH[shot_at(t)][1].__name__); traceback.print_exc(limit=3)
            ims.append(Image.new('RGB', (SW, SH2), 'red'))
    os.makedirs(os.path.join(PROJ, 'qc'), exist_ok=True)
    for k in range(0, len(ims), 9):
        sh = Image.new('RGB', (SW * 3, SH2 * 3))
        for j, im in enumerate(ims[k:k + 9]): sh.paste(im, ((j % 3) * SW, (j // 3) * SH2))
        p = os.path.join(PROJ, 'qc', f'{name}{k // 9}.png'); sh.save(p); print(p)

    if failed:
        raise RuntimeError(f'Could not draw preview frames at {failed}. See red frames in the contact sheets.')

if __name__ == '__main__':
    cmd = sys.argv[2]
    if cmd == 'still':
        os.makedirs(sys.argv[3], exist_ok=True)
        for ts in sys.argv[4:]:
            frame(int(float(ts) * FPS)).save(os.path.join(sys.argv[3], f'f_{float(ts):07.2f}.png'))
    elif cmd == 'sheet':
        sheet(sys.argv[3], [float(x) for x in sys.argv[4:]])
    elif cmd == 'range':
        render_range(int(sys.argv[3]), int(sys.argv[4]), sys.argv[5])
