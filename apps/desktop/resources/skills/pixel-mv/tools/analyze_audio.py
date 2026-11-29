#!/usr/bin/env python3
"""像素风MV制作 —— 音频分析
用法: python3 analyze_audio.py <audio> [lyrics.lrc] > analysis.txt
输出: 元数据、时长、BPM 估计、0.5s 能量包络（找前奏/段落/安静处/结尾），LRC 解析结果与行长。
"""
import sys, subprocess, re, json
import numpy as np

audio = sys.argv[1]
lrc = sys.argv[2] if len(sys.argv) > 2 else None

meta = subprocess.run(['ffmpeg', '-hide_banner', '-i', audio], capture_output=True, encoding="utf-8", errors="replace").stderr
print('==== META'); print('\n'.join(l for l in meta.splitlines() if re.search(r'title|artist|album|Duration|Stream', l)))

raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', audio, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], capture_output=True, check=True).stdout
a = np.frombuffer(raw, np.int16).astype(float) / 32768
sr = 8000
dur = len(a) / sr
print(f'==== DURATION {dur:.2f}s')

# BPM
hop = 80; n = len(a) // hop
e = np.log(1e-6 + (a[:n * hop].reshape(n, hop) ** 2).sum(1))
# A short excerpt can have too few samples to estimate even one four-beat lag.
if len(e) >= 401:
    on = np.maximum(0, np.diff(e, prepend=e[0]))
    on -= on.mean()
    fps = sr / hop
    window = on[:int(90 * fps)]
    ac = np.correlate(window, window, 'full')[len(window) - 1:]
    best = sorted(((sum(ac[int(round(60 / b * fps * k))] for k in (1, 2, 4)), b) for b in np.arange(60, 180, 0.5)), reverse=True)
    print('==== BPM candidates', [float(b) for _, b in best[:4]], '(取最可信者；半/倍速都可能)')
else:
    print('==== BPM: excerpt too short for an estimate')

# envelope
w = sr // 2; m = len(a) // w
r = np.sqrt((a[:m * w].reshape(m, w) ** 2).mean(1))
rn = r / (r.max() + 1e-9) if len(r) else r
print('==== ENERGY (0.5s, # = 能量)')
for i in range(m):
    print(f'{i * 0.5:7.1f} ' + '#' * int(rn[i] * 50))

# quiet regions & big changes
print('==== QUIET (<25% 持续>=1.5s)')
q = rn < 0.25; start = None
for i, v in enumerate(list(q) + [False]):
    if v and start is None: start = i
    if not v and start is not None:
        if (i - start) >= 3: print(f'  {start * 0.5:.1f}-{i * 0.5:.1f}')
        start = None

if lrc:
    print('==== LRC')
    rows = []
    for line in open(lrc, encoding='utf-8', errors='ignore'):
        for mm in re.finditer(r'\[(\d+):(\d+(?:\.\d+)?)\]', line):
            txt = re.sub(r'\[.*?\]', '', line).strip()
            rows.append((int(mm.group(1)) * 60 + float(mm.group(2)), txt))
    rows.sort()
    for i, (t, txt) in enumerate(rows):
        nt = rows[i + 1][0] if i + 1 < len(rows) else dur
        print(f'  {t:7.2f}  gap->{nt - t:5.2f}s  {txt}')
    print('  提示: 0~4s 内的“词/曲/编曲…”是制作信息，不当作演唱字幕；最后一行与长间隙需按能量包络手工给出结束时间。')
