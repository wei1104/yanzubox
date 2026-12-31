"""Generate rounded YZ app icon (icon.png, icon.ico, icon.svg) for yanzubox.

Uses 4x supersampling in Pillow for smooth anti-aliased strokes and bevels,
and writes a matching vector build/icon.svg from the same path geometry.
"""
import math
import os
from PIL import Image, ImageDraw, ImageFilter, ImageChops

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")

# Geometry mapped to exact target outline bboxes on the 512 canvas.
SHEAR = 0.20
STROKE_W = 54.0
STROKE_R = STROKE_W / 2.0

# Target visible (stroke-inclusive) bboxes: (x0, y0, x1, y1)
Y_TARGET = (62.0, 130.0, 244.0, 382.0)
Z_TARGET = (282.0, 130.0, 450.0, 382.0)


def cubic(p0, p1, p2, p3, n=60):
    pts = []
    for i in range(n + 1):
        t = i / n
        mt = 1 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def quad(p0, p1, p2, n=40):
    pts = []
    for i in range(n + 1):
        t = i / n
        mt = 1 - t
        x = mt**2 * p0[0] + 2 * mt * t * p1[0] + t**2 * p2[0]
        y = mt**2 * p0[1] + 2 * mt * t * p1[1] + t**2 * p2[1]
        pts.append((x, y))
    return pts


def line(p0, p1, n=40):
    return [(p0[0] + (p1[0] - p0[0]) * i / n, p0[1] + (p1[1] - p0[1]) * i / n) for i in range(n + 1)]


def concat(*segs):
    out = []
    for s in segs:
        if out:
            out.extend(s[1:])
        else:
            out.extend(s)
    return out


def fit_group(paths, target):
    # apply italic shear (top leans right)
    sheared = [[(x + SHEAR * (100.0 - y), y) for (x, y) in pth] for pth in paths]
    min_x = min(p[0] for pth in sheared for p in pth)
    max_x = max(p[0] for pth in sheared for p in pth)
    min_y = min(p[1] for pth in sheared for p in pth)
    max_y = max(p[1] for pth in sheared for p in pth)
    tx0, ty0, tx1, ty1 = target
    sx = (tx1 - tx0 - STROKE_W) / (max_x - min_x)
    sy = (ty1 - ty0 - STROKE_W) / (max_y - min_y)
    out = []
    for pth in sheared:
        out.append([(tx0 + STROKE_R + (x - min_x) * sx, ty0 + STROKE_R + (y - min_y) * sy) for (x, y) in pth])
    return out


def build_paths():
    J = (75.0, 104.0)
    y_left_stem = concat(
        cubic((0.0, 0.0), (22.0, 36.0), (50.0, 80.0), J, 60),
        line(J, (75.0, 200.0), 30),
    )
    y_right = cubic((150.0, 0.0), (126.0, 40.0), (100.0, 80.0), J, 60)

    T0, T1, B0, B1 = (0.0, 0.0), (140.0, 0.0), (0.0, 200.0), (140.0, 200.0)
    d = 36.0

    def unit(vx, vy):
        L = math.hypot(vx, vy)
        return vx / L, vy / L

    ux, uy = unit(B0[0] - T1[0], B0[1] - T1[1])
    P1 = (T1[0] - d, T1[1])
    P2 = (T1[0] + ux * d, T1[1] + uy * d)
    vx, vy = unit(T1[0] - B0[0], T1[1] - B0[1])
    P3 = (B0[0] + vx * d, B0[1] + vy * d)
    P4 = (B0[0] + d, B0[1])

    z_path = concat(
        line(T0, P1, 20),
        quad(P1, T1, P2, 40),
        line(P2, P3, 60),
        quad(P3, B0, P4, 40),
        line(P4, B1, 20),
    )
    return fit_group([y_left_stem, y_right], Y_TARGET), fit_group([z_path], Z_TARGET)


def draw_stroke(draw, pts, r, scale, ox=0.0, oy=0.0):
    """Draw a round-cap, round-join stroke by stamping dense circles."""
    r_px = r * scale
    prev = None
    # estimate dense interpolation count for sub-pixel spacing
    samples = []
    for i, p in enumerate(pts):
        if prev is not None:
            dist = math.hypot(p[0] - prev[0], p[1] - prev[1]) * scale
            steps = max(1, int(dist / (0.6 * scale)))
            for k in range(steps):
                t = k / steps
                samples.append((prev[0] + (p[0] - prev[0]) * t + ox, prev[1] + (p[1] - prev[1]) * t + oy))
        prev = p
    samples.append((pts[-1][0] + ox, pts[-1][1] + oy))
    for x, y in samples:
        cx, cy = x * scale, y * scale
        draw.ellipse((cx - r_px, cy - r_px, cx + r_px, cy + r_px), fill=255)


def rounded_rect_mask(size, radius, box):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=radius, fill=255)
    return m


def make_svg(y_paths, z_paths):
    def to_d(pts):
        # use polyline path with round joins/caps; dense enough for smooth curves
        return "M " + " L ".join(f"{x:.2f},{y:.2f}" for x, y in pts)

    ys = "".join(f'<path d="{to_d(pth)}"/>' for pth in y_paths)
    zs = "".join(f'<path d="{to_d(pth)}"/>' for pth in z_paths)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#27272b"/><stop offset="1" stop-color="#0e0e11"/>
    </linearGradient>
    <linearGradient id="yz" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff3542"/><stop offset="1" stop-color="#c20612"/>
    </linearGradient>
    <filter id="ds" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#000000" flood-opacity="0.45"/>
    </filter>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="116" fill="url(#bg)" stroke="#e50914" stroke-opacity="0.4" stroke-width="3"/>
  <g fill="none" stroke="url(#yz)" stroke-width="{STROKE_W:.0f}" stroke-linecap="round" stroke-linejoin="round" filter="url(#ds)">
    <g>{ys}</g>
    <g>{zs}</g>
  </g>
</svg>
'''


def main():
    y_paths, z_paths = build_paths()
    y_s = y_paths
    z_s = z_paths

    for name, group in [("Y", y_s), ("Z", z_s)]:
        xs = [p[0] for pth in group for p in pth]
        ys = [p[1] for pth in group for p in pth]
        print(f"{name} bbox: x [{min(xs)-STROKE_R:.1f}, {max(xs)+STROKE_R:.1f}] y [{min(ys)-STROKE_R:.1f}, {max(ys)+STROKE_R:.1f}]")

    SS = 4
    W = 512 * SS
    # rounded square body
    body_box = (16 * SS, 16 * SS, 496 * SS, 496 * SS)
    body_mask = rounded_rect_mask((W, W), 116 * SS, body_box)

    # obsidian diagonal gradient (small buffer upscaled smoothly)
    small = Image.new("RGBA", (128, 128))
    sp = small.load()
    for y in range(128):
        for x in range(128):
            t = (x + y) / 256.0
            sp[x, y] = (int(42 - 28 * t), int(42 - 28 * t), int(48 - 30 * t), 255)
    bg = small.resize((W, W), Image.BILINEAR)
    # subtle radial top highlight
    glow_top = Image.new("L", (W, W), 0)
    gd = ImageDraw.Draw(glow_top)
    gd.ellipse((-60 * SS, -140 * SS, 360 * SS, 240 * SS), fill=42)
    glow_top = glow_top.filter(ImageFilter.GaussianBlur(90 * SS))
    bg = Image.composite(Image.new("RGBA", (W, W), (90, 90, 102, 255)), bg, glow_top)

    # red border rim (gradient feel: brighter top-left, softer bottom-right)
    border_outer = rounded_rect_mask((W, W), 116 * SS, (16 * SS, 16 * SS, 496 * SS, 496 * SS))
    border_inner = rounded_rect_mask((W, W), 113 * SS, (19 * SS, 19 * SS, 493 * SS, 493 * SS))
    rim = ImageChops.subtract(border_outer, border_inner)
    rim_small_a = Image.new("L", (128, 128))
    rap = rim_small_a.load()
    for y in range(128):
        for x in range(128):
            rap[x, y] = int(140 - 80 * (y / 128))
    rim_layer = Image.new("RGBA", (W, W), (255, 42, 56, 255))
    rim_layer.putalpha(ImageChops.multiply(rim, rim_small_a.resize((W, W), Image.BILINEAR)))

    # bottom red ambient glow inside the square
    amb = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    amb_mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(amb_mask).ellipse((70 * SS, 360 * SS, 450 * SS, 560 * SS), fill=150)
    amb_mask = ImageChops.multiply(amb_mask.filter(ImageFilter.GaussianBlur(42 * SS)), body_mask)
    amb.paste((210, 9, 22, 255), (0, 0, W, W), amb_mask)

    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    canvas.paste(bg, (0, 0), body_mask)
    canvas = Image.alpha_composite(canvas, amb)
    canvas.paste(rim_layer, (0, 0), rim)

    # YZ masks
    y_mask = Image.new("L", (W, W), 0)
    yd = ImageDraw.Draw(y_mask)
    for pth in y_s:
        draw_stroke(yd, pth, STROKE_R, SS)

    z_mask = Image.new("L", (W, W), 0)
    zd = ImageDraw.Draw(z_mask)
    for pth in z_s:
        draw_stroke(zd, pth, STROKE_R, SS)

    # dark separator gap if they overlap: keep Y and Z cleanly separated by carving Z halo out of Y? No -> check overlap first.
    overlap = ImageChops.multiply(y_mask, z_mask)
    print("overlap bbox:", overlap.getbbox())
    print("Y mask bbox:", [round(v / SS, 1) for v in y_mask.getbbox()])
    print("Z mask bbox:", [round(v / SS, 1) for v in z_mask.getbbox()])

    full_mask = ImageChops.lighter(y_mask, z_mask)

    # soft red glow behind letters
    glow = full_mask.filter(ImageFilter.GaussianBlur(22 * SS))
    glow_layer = Image.new("RGBA", (W, W), (229, 9, 20, 0))
    glow_layer.putalpha(glow.point(lambda v: int(v * 0.28)))
    canvas = Image.alpha_composite(canvas, glow_layer)

    # drop shadow
    sh = ImageChops.offset(full_mask.filter(ImageFilter.GaussianBlur(10 * SS)), 0, 9 * SS)
    sh_layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sh_layer.putalpha(sh.point(lambda v: int(v * 0.5)))
    canvas = Image.alpha_composite(canvas, sh_layer)

    # letter gradient fill
    gsmall = Image.new("RGBA", (4, W))
    gp = gsmall.load()
    y0, y1 = 126 * SS, 386 * SS
    for y in range(W):
        t = max(0.0, min(1.0, (y - y0) / (y1 - y0)))
        r = int(255 + (198 - 255) * t)
        g = int(56 + (8 - 56) * t)
        b = int(66 + (20 - 66) * t)
        for x in range(4):
            gp[x, y] = (r, g, b, 255)
    grad = gsmall.resize((W, W), Image.BILINEAR)
    canvas.paste(grad, (0, 0), full_mask)

    # subtle top-inner bevel highlight & bottom-inner shadow
    shifted_down = ImageChops.offset(full_mask, 0, 3 * SS)
    top_edge = ImageChops.subtract(full_mask, shifted_down).filter(ImageFilter.GaussianBlur(1.5 * SS))
    hl = Image.new("RGBA", (W, W), (255, 150, 155, 0))
    hl.putalpha(top_edge.point(lambda v: int(v * 0.55)))
    canvas = Image.alpha_composite(canvas, hl)

    shifted_up = ImageChops.offset(full_mask, 0, -4 * SS)
    bot_edge = ImageChops.subtract(full_mask, shifted_up).filter(ImageFilter.GaussianBlur(2 * SS))
    dk = Image.new("RGBA", (W, W), (110, 0, 8, 0))
    dk.putalpha(bot_edge.point(lambda v: int(v * 0.4)))
    canvas = Image.alpha_composite(canvas, dk)

    # clip everything outside rounded square (keep transparent corners)
    out = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    out.paste(canvas, (0, 0), body_mask)

    # Downsample
    icon512 = out.resize((512, 512), Image.LANCZOS)
    icon512.save(os.path.join(BUILD, "icon.png"))
    out.resize((256, 256), Image.LANCZOS).save(os.path.join(os.environ["TEMP"], "yz_preview_256.png"))
    icon512.save(os.path.join(BUILD, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    with open(os.path.join(BUILD, "icon.svg"), "w", encoding="utf-8") as f:
        f.write(make_svg(y_paths, z_paths))
    # small size legibility strip
    strip = Image.new("RGBA", (340, 80), (40, 40, 44, 255))
    for i, sz in enumerate([64, 48, 32, 24, 16]):
        x = 8 + i * 66
        strip.paste(icon512.resize((sz, sz), Image.LANCZOS), (x, 40 - sz // 2))
    strip.save(os.path.join(os.environ["TEMP"], "yz_sizes.png"))
    print("saved icon.png, icon.ico, icon.svg")


if __name__ == "__main__":
    main()
