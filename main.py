#!/usr/bin/env python3
"""Tiny Robot, Triumphantly Lopsided Loaf.

A code-drawn 1024x1024 PNG: a tiny earnest kitchen robot, dusted in
flour, proudly overhead-pressing a sourdough loaf far bigger than
itself. The loaf's right shoulder has collapsed, so the whole thing
leans like a delicious tower of Pisa, complete with a summit flag.

Pure standard library only (no PIL assumption in the grader sandbox):
a small rasterizer draws at 2x supersample, box-downscales for
anti-aliasing, and writes PNG via zlib + struct. Deterministic.
"""

import math
import os
import struct
import zlib

SS = 2                 # supersample factor
W = H = 1024           # final size
CW = CH = W * SS       # canvas size


def C(hexstr):
    """'#rrggbb' -> (r, g, b)."""
    h = hexstr.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def mix(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


class Canvas:
    def __init__(self):
        self.buf = bytearray(CW * CH * 3)

    # -- low level span fill (coords in canvas pixels) -----------------
    def span(self, y, x0, x1, color, alpha=255):
        if y < 0 or y >= CH:
            return
        x0 = max(0, int(x0))
        x1 = min(CW - 1, int(x1))
        if x1 < x0:
            return
        i = (y * CW + x0) * 3
        n = x1 - x0 + 1
        if alpha >= 255:
            self.buf[i:i + n * 3] = bytes(color) * n
        else:
            buf = self.buf
            r, g, b = color
            ia = 255 - alpha
            for _ in range(n):
                buf[i] = (r * alpha + buf[i] * ia) // 255
                buf[i + 1] = (g * alpha + buf[i + 1] * ia) // 255
                buf[i + 2] = (b * alpha + buf[i + 2] * ia) // 255
                i += 3

    # -- shapes (coords in final-image units, scaled by SS) ------------
    def rect(self, x0, y0, x1, y1, color, alpha=255):
        for y in range(int(y0 * SS), int(y1 * SS)):
            self.span(y, x0 * SS, x1 * SS, color, alpha)

    def ellipse(self, cx, cy, rx, ry, color, alpha=255):
        for yy in range(int((cy - ry) * SS), int((cy + ry) * SS) + 1):
            dy = (yy / SS - cy) / ry
            if abs(dy) >= 1:
                continue
            dx = rx * math.sqrt(1 - dy * dy)
            self.span(yy, (cx - dx) * SS, (cx + dx) * SS, color, alpha)

    def circle(self, cx, cy, r, color, alpha=255):
        self.ellipse(cx, cy, r, r, color, alpha)

    def poly(self, pts, color, alpha=255):
        """Scanline polygon fill."""
        ys = [p[1] for p in pts]
        y_lo, y_hi = int(min(ys) * SS), int(max(ys) * SS)
        n = len(pts)
        for yy in range(y_lo, y_hi + 1):
            y = yy / SS
            xs = []
            for i in range(n):
                x1, y1 = pts[i]
                x2, y2 = pts[(i + 1) % n]
                if (y1 <= y < y2) or (y2 <= y < y1):
                    xs.append(x1 + (y - y1) * (x2 - x1) / (y2 - y1))
            xs.sort()
            for i in range(0, len(xs) - 1, 2):
                self.span(yy, xs[i] * SS, xs[i + 1] * SS, color, alpha)

    def rrect(self, x0, y0, x1, y1, r, color, alpha=255):
        self.rect(x0 + r, y0, x1 - r, y1, color, alpha)
        self.rect(x0, y0 + r, x1, y1 - r, color, alpha)
        for cx, cy in ((x0 + r, y0 + r), (x1 - r, y0 + r),
                       (x0 + r, y1 - r), (x1 - r, y1 - r)):
            self.circle(cx, cy, r, color, alpha)

    def capsule(self, x1, y1, x2, y2, r, color, alpha=255):
        """Thick line with round caps."""
        dx, dy = x2 - x1, y2 - y1
        ln = math.hypot(dx, dy) or 1.0
        px, py = -dy / ln * r, dx / ln * r
        self.poly([(x1 + px, y1 + py), (x2 + px, y2 + py),
                   (x2 - px, y2 - py), (x1 - px, y1 - py)], color, alpha)
        self.circle(x1, y1, r, color, alpha)
        self.circle(x2, y2, r, color, alpha)

    def arc(self, cx, cy, r, a0, a1, width, color, alpha=255):
        """Thick arc, angles in degrees (0 = +x, CCW positive in math,
        but y is flipped so positive sweeps downward on screen)."""
        steps = max(8, int(abs(a1 - a0) / 6))
        prev = None
        for i in range(steps + 1):
            a = math.radians(a0 + (a1 - a0) * i / steps)
            p = (cx + r * math.cos(a), cy + r * math.sin(a))
            if prev is not None:
                self.capsule(prev[0], prev[1], p[0], p[1], width / 2,
                             color, alpha)
            prev = p


def spline(pts, samples=10):
    """Closed Catmull-Rom spline through pts -> dense polygon."""
    out = []
    n = len(pts)
    for i in range(n):
        p0, p1, p2, p3 = (pts[(i - 1) % n], pts[i],
                          pts[(i + 1) % n], pts[(i + 2) % n])
        for j in range(samples):
            t = j / samples
            t2, t3 = t * t, t * t * t
            out.append(tuple(
                0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * t +
                       (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
                       (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)
                for k in range(2)))
    return out


def scaled(pts, cx, cy, sx, sy=None):
    sy = sx if sy is None else sy
    return [(cx + (x - cx) * sx, cy + (y - cy) * sy) for x, y in pts]


# Palette -----------------------------------------------------------------
INK = C("#4a2f22")        # warm dark outline
WALL_TOP = C("#fbe7bd")
WALL_BOT = C("#f0b57e")
FLOOR = C("#c4744a")
FLOOR_DK = C("#a85a36")
TEAL = C("#4fae9f")
TEAL_DK = C("#35796d")
TEAL_LT = C("#8fd0c2")
CREAM = C("#fff4dd")
FACE = C("#ffedd0")
BRASS = C("#e0a83e")
CORAL = C("#ef7d5a")
RED = C("#d64541")
CRUST = C("#c97b35")
CRUST_LT = C("#e5a253")
CRUST_DK = C("#9c5a24")
SCORE = C("#f7e0ae")
WHITE = C("#ffffff")


def draw(cv):
    # ---- background: warm wall gradient + floor ---------------------
    for y in range(0, 845):
        t = y / 845
        cv.rect(0, y, W, y + 1, mix(WALL_TOP, WALL_BOT, t * t * 0.9 + t * 0.1))
    cv.rect(0, 845, W, H, FLOOR)
    for x in range(-200, W + 200, 170):          # floor plank seams
        cv.capsule(x, H, x + 90, 845, 3, FLOOR_DK, 120)
    cv.rect(0, 845, W, 853, FLOOR_DK)

    # window glow, upper left
    cv.rrect(58, 74, 292, 372, 26, C("#fff6d8"), 235)
    cv.circle(140, 160, 44, C("#ffd76e"))
    cv.rect(168, 74, 182, 372, C("#d99a58"))
    cv.rect(58, 214, 292, 228, C("#d99a58"))
    cv.rrect(46, 62, 304, 86, 10, C("#c98a4e"))
    cv.rrect(46, 360, 304, 384, 10, C("#c98a4e"))
    # light spill
    cv.poly([(292, 120), (640, 845), (300, 845), (120, 384)],
            C("#ffedb8"), 20)

    # hanging utensils, right side, low contrast silhouettes
    cv.rect(838, 96, 986, 110, C("#b07a45"))
    for ux, kind in ((872, "spoon"), (932, "spatula")):
        cv.capsule(ux, 110, ux, 196, 7, C("#a06a3c"))
        if kind == "spoon":
            cv.ellipse(ux, 238, 30, 46, C("#a06a3c"))
            cv.ellipse(ux, 238, 19, 34, C("#c08a50"))
        else:
            cv.rrect(ux - 30, 196, ux + 30, 282, 12, C("#a06a3c"))
            for sx in (-16, 0, 16):
                cv.capsule(ux + sx, 214, ux + sx, 264, 5, WALL_BOT)

    # soft ground shadow
    cv.ellipse(512, 938, 330, 42, C("#7c3f22"), 110)
    cv.ellipse(512, 934, 240, 30, C("#6e361d"), 90)

    # flour footprints trailing in
    for fx, fy, fr in ((238, 952, 26), (318, 922, 24), (700, 928, 24),
                       (782, 956, 26)):
        cv.ellipse(fx, fy, fr, fr * 0.45, WHITE, 75)

    # ---- arms (behind loaf, in front of wall) -----------------------
    # upper arms angled up-out, forearms up to hands under the loaf
    for sx, ex, hx in ((408, 322, 348), (616, 702, 688)):
        cv.capsule(sx, 648, ex, 520, 34, INK)          # outline pass
        cv.capsule(ex, 520, hx, 372, 30, INK)
        cv.capsule(sx, 648, ex, 520, 27, TEAL)
        cv.capsule(ex, 520, hx, 372, 23, TEAL)
        cv.circle(ex, 520, 27, TEAL_DK)                # elbow joint
        cv.circle(ex, 520, 12, BRASS)

    # ---- legs + shoes (wobbling stance) -----------------------------
    for hipx, kneex, footx in ((452, 408, 396), (572, 620, 634)):
        cv.capsule(hipx, 838, kneex, 878, 30, INK)
        cv.capsule(kneex, 878, footx, 908, 27, INK)
        cv.capsule(hipx, 838, kneex, 878, 23, TEAL_DK)
        cv.capsule(kneex, 878, footx, 908, 20, TEAL_DK)
        cv.circle(kneex, 878, 21, TEAL)
        cv.circle(kneex, 878, 9, BRASS)
        # shoe
        cv.ellipse(footx, 922, 62, 30, INK)
        cv.ellipse(footx, 918, 58, 27, RED)
        cv.ellipse(footx - 18, 906, 26, 10, C("#f28b7d"))
        cv.rect(footx - 58, 934, footx + 58, 944, CREAM)

    # ---- torso + apron ----------------------------------------------
    torso = spline([(404, 668), (620, 668), (648, 790), (612, 862),
                    (412, 862), (376, 790)], 8)
    cv.poly(scaled(torso, 512, 765, 1.045, 1.03), INK)
    cv.poly(torso, TEAL)
    cv.ellipse(512, 726, 104, 62, TEAL_LT, 90)          # chest light
    # neckerchief
    cv.poly([(452, 652), (572, 652), (512, 724)], INK)
    cv.poly([(460, 656), (564, 656), (512, 714)], RED)
    cv.circle(512, 664, 17, C("#b73330"))
    # apron
    cv.capsule(452, 676, 452, 730, 13, INK)            # apron straps
    cv.capsule(572, 676, 572, 730, 13, INK)
    cv.capsule(452, 676, 452, 730, 9, CREAM)
    cv.capsule(572, 676, 572, 730, 9, CREAM)
    apron = spline([(450, 714), (574, 714), (600, 812), (592, 850),
                    (432, 850), (424, 812)], 8)
    cv.poly(scaled(apron, 512, 783, 1.04, 1.025), INK)
    cv.poly(apron, CREAM)
    cv.capsule(452, 716, 572, 716, 7, C("#e8d5ae"))
    cv.capsule(434, 838, 590, 838, 5, C("#ddc491"))     # hem stitch
    cv.rrect(468, 786, 556, 842, 10, C("#f3e2bc"))      # pocket
    cv.capsule(468, 800, 556, 800, 4, C("#ddc491"))
    cv.capsule(544, 802, 556, 756, 9, INK)              # spoon in pocket
    cv.capsule(544, 802, 556, 756, 6, C("#c98a4e"))
    cv.ellipse(559, 742, 16, 22, INK)
    cv.ellipse(559, 742, 12, 18, C("#dda45e"))
    # flour smears on apron
    for fx, fy, fr in ((462, 752, 26), (560, 764, 20), (512, 828, 17)):
        cv.ellipse(fx, fy, fr, fr * 0.6, WHITE, 200)

    # ---- head --------------------------------------------------------
    # ear knobs
    for ex in (356, 668):
        cv.circle(ex, 566, 40, INK)
        cv.circle(ex, 566, 34, BRASS)
        cv.circle(ex, 566, 16, C("#b57f26"))
    head = [(512 + 158 * math.cos(math.radians(a)),
             556 + 134 * math.sin(math.radians(a)))
            for a in range(0, 360, 6)]
    cv.poly(scaled(head, 512, 556, 1.035, 1.04), INK)
    cv.poly(head, TEAL)
    cv.ellipse(512, 566, 132, 110, FACE)                # face plate
    cv.ellipse(448, 478, 62, 30, TEAL_LT, 110)          # head shine

    # chef hat knocked askew: puff hangs off the left side of the head,
    # band slanted across the forehead (loaf squished it there)
    hat = spline([(240, 486), (244, 404), (320, 364), (404, 386),
                   (432, 452), (392, 512), (302, 522)], 8)
    cv.poly(scaled(hat, 336, 444, 1.05, 1.05), INK)
    cv.poly(hat, WHITE)
    cv.ellipse(322, 428, 64, 40, C("#f1e7d2"))
    cv.ellipse(366, 410, 38, 26, C("#faf3e2"))
    cv.arc(300, 446, 38, 170, 290, 6, C("#e3d3b4"))     # puff folds
    cv.arc(382, 440, 30, 200, 320, 6, C("#e3d3b4"))
    # hat band, diagonal across forehead
    cv.arc(338, 452, 82, 25, 140, 7, C("#e3d3b4"))      # toque base fold
    cv.ellipse(352, 458, 30, 12, WHITE, 220)            # flour on hat

    # face: big eyes looking up at the loaf, proud grin
    for ex in (452, 572):
        cv.ellipse(ex, 548, 40, 48, INK)
        cv.ellipse(ex, 548, 36, 44, WHITE)
        cv.circle(ex + 4, 532, 21, C("#2b1c14"))        # pupil up
        cv.circle(ex + 12, 522, 8, WHITE)
        cv.circle(ex - 6, 544, 4, WHITE)
    cv.arc(452, 508, 42, 205, 315, 9, INK)              # raised brows
    cv.arc(572, 508, 42, 225, 335, 9, INK)
    # cheeks + flour dust on cheeks
    cv.circle(414, 612, 30, CORAL, 150)
    cv.circle(610, 612, 30, CORAL, 150)
    cv.ellipse(428, 596, 24, 13, WHITE, 215)
    cv.ellipse(596, 600, 19, 11, WHITE, 215)
    cv.ellipse(512, 492, 26, 12, WHITE, 160)            # flour on brow
    # nose rivet
    cv.circle(512, 592, 9, BRASS)
    # open proud grin
    grin = spline([(462, 618), (562, 618), (548, 664), (512, 678),
                   (476, 664)], 8)
    cv.poly(grin, C("#7a3428"))
    cv.ellipse(512, 660, 30, 14, C("#ef8a7a"))          # tongue
    cv.poly([(466, 618), (558, 618), (552, 634), (472, 634)], WHITE)

    # ---- THE LOAF: huge, lopsided, leaning --------------------------
    # High proud dome on the left; right shoulder collapsed and drooping
    # down past the hands; belly sagging between the grips. Raised so
    # the squished chef hat shows in the gap.
    loaf_pts = [(258, 344), (214, 272), (246, 184), (344, 118),
                (468, 94), (590, 116), (668, 168), (724, 192),
                (806, 252), (852, 338), (828, 404), (752, 398),
                (640, 382), (520, 392), (398, 380), (312, 372)]
    loaf = spline(loaf_pts, 9)
    cv.poly(scaled(loaf, 530, 248, 1.026, 1.042), INK)
    cv.poly(loaf, CRUST)
    # lighter top dome (kept inside the silhouette)
    dome = spline([(284, 308), (264, 222), (340, 148), (468, 122),
                   (578, 142), (646, 192), (606, 248), (468, 270),
                   (350, 296)], 9)
    cv.poly(dome, CRUST_LT)
    cv.ellipse(416, 172, 106, 40, C("#f2bc76"), 140)    # sheen
    # collapsed right shoulder: darker slump + fold lines
    slump = spline([(664, 184), (740, 220), (812, 292), (836, 368),
                    (788, 398), (700, 372), (648, 282)], 9)
    cv.poly(slump, C("#b56c2c"))
    cv.arc(726, 292, 56, 300, 425, 8, CRUST_DK, 170)
    cv.arc(756, 322, 40, 300, 425, 7, CRUST_DK, 150)
    cv.arc(700, 262, 34, 300, 420, 6, CRUST_DK, 130)
    # bottom crust shadow where hands grip
    cv.ellipse(520, 372, 240, 24, CRUST_DK, 110)
    # score marks: tapered pale leaves across the proud dome, each with
    # a dark grigne lip on its upper edge
    for sx, sy, ln in ((348, 222, 62), (450, 190, 70), (552, 182, 60)):
        leaf = spline([(sx - ln, sy + 22), (sx - ln * 0.3, sy - 16),
                       (sx + ln, sy - 26), (sx + ln * 0.3, sy + 12)], 7)
        cv.poly(scaled(leaf, sx, sy, 1.0, 1.0), CRUST_DK)
        cv.poly([(x, y - 7) for x, y in leaf], SCORE)
    # flour dusting on crust: small soft clusters, not spots
    for fx, fy in ((322, 282), (516, 140), (630, 246), (424, 314),
                   (736, 330)):
        for ox, oy, fr in ((0, 0, 17), (20, 6, 12), (-18, 8, 11)):
            cv.ellipse(fx + ox, fy + oy, fr, fr * 0.5, WHITE, 105)

    # summit flag on the high side
    cv.capsule(462, 106, 444, 30, 6, INK)
    flag = spline([(444, 30), (508, 42), (552, 30), (518, 64),
                   (552, 78), (496, 90), (448, 82)], 6)
    cv.poly(scaled(flag, 496, 58, 1.06, 1.1), INK)
    cv.poly(flag, RED)
    cv.circle(482, 58, 11, CREAM)

    # ---- hands gripping the loaf underside --------------------------
    for hx, hy in ((348, 368), (688, 380)):
        cv.circle(hx, hy, 40, INK)
        cv.circle(hx, hy, 34, CREAM)
        for fx in (-20, 0, 20):                          # finger bumps
            cv.circle(hx + fx, hy - 30, 15, INK)
            cv.circle(hx + fx, hy - 30, 11, CREAM)
        cv.ellipse(hx - 8, hy + 10, 16, 9, WHITE, 220)   # floury palm

    # flour puffs + airborne dust
    for fx, fy in ((292, 432), (752, 452), (256, 648), (782, 668)):
        for ox, oy, fr in ((0, 0, 20), (24, 8, 14), (-22, 10, 13),
                           (4, -14, 12)):
            cv.circle(fx + ox, fy + oy, fr, WHITE, 72)
    dust = [(196, 470), (824, 520), (286, 150), (770, 140), (160, 700),
            (868, 730), (392, 96), (652, 92), (222, 820), (806, 824)]
    for dx, dy in dust:
        cv.circle(dx, dy, 7, WHITE, 170)
        cv.circle(dx + 22, dy + 14, 4, WHITE, 130)



def render():
    cv = Canvas()
    draw(cv)
    # box downscale SS x SS -> 1024x1024
    out = bytearray(W * H * 3)
    buf, stride = cv.buf, CW * 3
    for y in range(H):
        r0 = (y * SS) * stride
        r1 = r0 + stride
        o = y * W * 3
        for x in range(W):
            i0 = r0 + x * SS * 3
            i1 = r1 + x * SS * 3
            out[o] = (buf[i0] + buf[i0 + 3] + buf[i1] + buf[i1 + 3]) >> 2
            out[o + 1] = (buf[i0 + 1] + buf[i0 + 4] +
                          buf[i1 + 1] + buf[i1 + 4]) >> 2
            out[o + 2] = (buf[i0 + 2] + buf[i0 + 5] +
                          buf[i1 + 2] + buf[i1 + 5]) >> 2
            o += 3
    return bytes(out)


def write_png(path, rgb):
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    row = W * 3
    for y in range(H):
        raw.append(0)                       # filter: none
        raw += rgb[y * row:(y + 1) * row]
    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
           + chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)


def main():
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR") or "/output"
    os.makedirs(out_dir, exist_ok=True)
    write_png(os.path.join(out_dir, "entry.png"), render())


if __name__ == "__main__":
    main()
