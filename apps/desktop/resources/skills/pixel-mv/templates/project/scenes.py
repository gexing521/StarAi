"""本曲专属场景。每个函数: sc_xxx(lt, dur, t, p) -> PIL.Image
lt=镜内时间  dur=镜长  t=全曲时间  p=config.shots[].p
返回 480x270（W,H）或 240x135 再 up2()。
大量可复用场景见 examples/youjing/scenes.py（可整段复制后改）。"""
from lib import *

BEAT = 60 / 90.0          # 改成本曲 BPM

def beat_pulse(t, k=6):
    return math.exp(-((t % BEAT) / BEAT) * k)

def sc_title(lt, dur, t, p):
    img = grad(W, H, [(0, C('#1c2050')), (1, C('#e8b8c0'))])
    m = text_mask('歌名', 64, 1)
    rev = smooth((lt - 0.1) / 1.4)                       # 0~1.5s 逐列显现，3s 内清晰
    a = np.array(m) > 0
    xs = np.arange(m.width)[None, :]
    vis = a & (xs / m.width < rev)
    msk = Image.fromarray((vis * 255).astype(np.uint8))
    img.paste((20, 14, 30), (W // 2 - m.width // 2 + 3, H // 2 - m.height // 2 + 3), msk)
    img.paste(C('#f2c94c'), (W // 2 - m.width // 2, H // 2 - m.height // 2), msk)
    particles(img, t, 20, 1, [C('#ffe08a')], vy=8, wind=6)
    return img

def sc_example(lt, dur, t, p):
    img = grad(W, H, [(0, C('#6fb8e0')), (1, C('#e8f4ee'))])
    far_city(img, 180, 3, C('#a8b8c8'), h=40, pagoda_x=380)
    stone_ground(img, 206, H, C('#b4aca2'), C('#958d84'), x_off=-int(lt * 20))
    shop(img, 40 - int(lt * 20), 206, 88, 60, sign='茶', kind=1, seed=1, story2=True)
    draw_person(img, 'scholar', 200, 226, t, walking=True, facing=1, seed=1)
    particles(img, t, 12, 2, [C('#f8b8c8')], vy=10, wind=12)
    return img
