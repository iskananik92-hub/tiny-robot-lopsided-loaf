// Tiny Robot, Triumphantly Lopsided Loaf
// ---------------------------------------
// A code-drawn picture for the make.fun bounty "One Image: A Friendly Robot
// Trying to Bake Bread". One clear comic idea, readable at thumbnail size:
// a tiny, earnest kitchen robot, dusted head to toe in flour, lifts a HUGE
// hilariously lopsided sourdough loaf overhead like a trophy and leans hard
// the other way to counterbalance it — proud, oblivious, one foot braced.
//
// Pure Node, no dependencies: this file carries its own anti-aliased shape
// rasterizer (signed-distance shapes rendered at 2x supersampling, then
// box-downsampled) and its own PNG encoder (CRC32 + zlib deflate).
// Output: exactly 1024x1024 PNG at $MAKEFUN_OUTPUT_DIR/entry.png
// (default /output/entry.png). No text is drawn in the image.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

// ---------------------------------------------------------------------------
// Rasterizer core. All drawing coordinates are in the final 1024x1024 space;
// the framebuffer is SS times larger and downsampled at the end, which plus
// the smooth SDF edges gives clean anti-aliasing everywhere.
// ---------------------------------------------------------------------------

const SIZE = 1024;
const SS = 2;
const W = SIZE * SS;
const H = SIZE * SS;
const fb = new Float32Array(W * H * 4); // RGBA, 0..255, premultiplied-ish blend

type RGBA = [number, number, number, number];
type ColorFn = (x: number, y: number) => RGBA;
type SdfFn = (x: number, y: number) => number;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function mix(c1: RGBA, c2: RGBA, t: number): RGBA {
  return [
    lerp(c1[0], c2[0], t),
    lerp(c1[1], c2[1], t),
    lerp(c1[2], c2[2], t),
    lerp(c1[3], c2[3], t),
  ];
}

// Hex colour helper: col("#e88f4a") or col("#e88f4a", 0.6) for alpha.
function col(hex: string, alpha = 1): RGBA {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha * 255];
}

// Fill every pixel whose signed distance is < 0, with a ~1px smooth edge.
// The bounding box (in 1024-space) keeps each shape cheap.
function fill(
  bbox: [number, number, number, number],
  sdf: SdfFn,
  color: RGBA | ColorFn,
  feather = 1.1,
): void {
  const x0 = Math.max(0, Math.floor(bbox[0] * SS));
  const y0 = Math.max(0, Math.floor(bbox[1] * SS));
  const x1 = Math.min(W - 1, Math.ceil(bbox[2] * SS));
  const y1 = Math.min(H - 1, Math.ceil(bbox[3] * SS));
  const colorFn: ColorFn = typeof color === "function" ? color : () => color;
  for (let py = y0; py <= y1; py++) {
    const y = (py + 0.5) / SS;
    let i = (py * W + x0) * 4;
    for (let px = x0; px <= x1; px++, i += 4) {
      const x = (px + 0.5) / SS;
      const d = sdf(x, y);
      if (d > feather) continue;
      const cover = clamp01(0.5 - d / (2 * feather));
      if (cover <= 0) continue;
      const c = colorFn(x, y);
      const a = (c[3] / 255) * cover;
      if (a <= 0) continue;
      const inv = 1 - a;
      fb[i] = c[0] * a + fb[i] * inv;
      fb[i + 1] = c[1] * a + fb[i + 1] * inv;
      fb[i + 2] = c[2] * a + fb[i + 2] * inv;
      fb[i + 3] = 255 * a + fb[i + 3] * inv;
    }
  }
}

// --- Signed-distance primitives (negative inside) ---------------------------

function sdCircle(cx: number, cy: number, r: number): SdfFn {
  return (x, y) => Math.hypot(x - cx, y - cy) - r;
}

// Ellipse, optionally rotated by `rot` radians. Distance is approximate
// (scaled), which is plenty for smooth edges and soft shading.
function sdEllipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot = 0,
): SdfFn {
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  const m = Math.min(rx, ry);
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    return (Math.hypot(lx / rx, ly / ry) - 1) * m;
  };
}

function sdRoundRect(
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  r: number,
  rot = 0,
): SdfFn {
  const cos = Math.cos(-rot);
  const sin = Math.sin(-rot);
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const lx = Math.abs(dx * cos - dy * sin) - (hw - r);
    const ly = Math.abs(dx * sin + dy * cos) - (hh - r);
    const ax = Math.max(lx, 0);
    const ay = Math.max(ly, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(lx, ly), 0) - r;
  };
}

// Thick line segment with round caps — arms, legs, slashes, wobble arcs
// (arcs are chained short capsules).
function sdCapsule(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: number,
): SdfFn {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy || 1;
  return (x, y) => {
    const t = clamp01(((x - x1) * vx + (y - y1) * vy) / len2);
    return Math.hypot(x - (x1 + vx * t), y - (y1 + vy * t)) - r;
  };
}

// Polygon via edge distance + even-odd sign.
function sdPolygon(pts: Array<[number, number]>): SdfFn {
  return (x, y) => {
    let d = Infinity;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      const vx = xj - xi;
      const vy = yj - yi;
      const t = clamp01(((x - xi) * vx + (y - yi) * vy) / (vx * vx + vy * vy || 1));
      d = Math.min(d, Math.hypot(x - (xi + vx * t), y - (yi + vy * t)));
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside ? -d : d;
  };
}

const union = (...fns: SdfFn[]): SdfFn => (x, y) =>
  Math.min(...fns.map((f) => f(x, y)));

// --- Shape drawing conveniences ---------------------------------------------

function ellipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: RGBA | ColorFn,
  rot = 0,
  feather = 1.1,
): void {
  const ext = Math.max(rx, ry) + feather + 2;
  fill([cx - ext, cy - ext, cx + ext, cy + ext], sdEllipse(cx, cy, rx, ry, rot), color, feather);
}

function circle(cx: number, cy: number, r: number, color: RGBA | ColorFn, feather = 1.1): void {
  ellipse(cx, cy, r, r, color, 0, feather);
}

function capsule(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: number,
  color: RGBA | ColorFn,
  feather = 1.1,
): void {
  const pad = r + feather + 2;
  fill(
    [Math.min(x1, x2) - pad, Math.min(y1, y2) - pad, Math.max(x1, x2) + pad, Math.max(y1, y2) + pad],
    sdCapsule(x1, y1, x2, y2, r),
    color,
    feather,
  );
}

function roundRect(
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  r: number,
  color: RGBA | ColorFn,
  rot = 0,
): void {
  const ext = Math.hypot(hw, hh) + 4;
  fill([cx - ext, cy - ext, cx + ext, cy + ext], sdRoundRect(cx, cy, hw, hh, r, rot), color);
}

function polygon(pts: Array<[number, number]>, color: RGBA | ColorFn): void {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  fill(
    [Math.min(...xs) - 3, Math.min(...ys) - 3, Math.max(...xs) + 3, Math.max(...ys) + 3],
    sdPolygon(pts),
    color,
  );
}

// Arc stroke: chained capsules along a circular arc (wobble lines, smiles).
function arcStroke(
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
  width: number,
  color: RGBA | ColorFn,
): void {
  const steps = Math.max(8, Math.floor(Math.abs(a1 - a0) * r / 6));
  let prev: [number, number] = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
  for (let i = 1; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    const p: [number, number] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    capsule(prev[0], prev[1], p[0], p[1], width / 2, color);
    prev = p;
  }
}

// Soft radial shading for a blob centred at (cx, cy): light from upper-left,
// so the colour slides from `light` through `base` to `dark` diagonally.
// This is what makes shapes feel rendered instead of flat clip-art.
function shaded(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  light: RGBA,
  base: RGBA,
  dark: RGBA,
): ColorFn {
  return (x, y) => {
    const t = clamp01(0.5 + ((x - cx) / rx) * 0.38 + ((y - cy) / ry) * 0.42);
    return t < 0.5 ? mix(light, base, t * 2) : mix(base, dark, (t - 0.5) * 2);
  };
}

// Deterministic pseudo-random generator so the flour dusting is identical
// on every run (the entry must be reproducible).
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// PNG encoder: signature, IHDR, one IDAT (zlib deflate of filter-0 scanlines
// after 2x box downsampling), IEND. CRC32 implemented from the polynomial.
// ---------------------------------------------------------------------------

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePng(): Buffer {
  // Box-downsample SSxSS -> 1024x1024 RGB.
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 3));
  let o = 0;
  for (let y = 0; y < SIZE; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < SIZE; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < SS; dy++) {
        let i = ((y * SS + dy) * W + x * SS) * 4;
        for (let dx = 0; dx < SS; dx++, i += 4) {
          r += fb[i];
          g += fb[i + 1];
          b += fb[i + 2];
        }
      }
      const n = SS * SS;
      raw[o++] = Math.round(r / n);
      raw[o++] = Math.round(g / n);
      raw[o++] = Math.round(b / n);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Scene. Composition notes:
//  - The loaf is the biggest shape and sits high, leaning hard to the right
//    with a fat round end and a drooping tip: the visual punchline.
//  - The robot is large, centred slightly left, and leans LEFT against the
//    loaf's lean, one foot braced and one lifted — the counterbalance is
//    the comic timing. Its eyes look up at the loaf, not at the viewer:
//    earnest pride, totally oblivious to how lopsided the loaf is.
//  - The kitchen stays quiet (warm wall, soft halo glow, low counter, two
//    small props) so the silhouette pops at any size. No text anywhere.
// ---------------------------------------------------------------------------

const WHITE = col("#fffdf6");

function drawBackground(): void {
  // Warm cream-to-peach wall gradient.
  fill([0, 0, SIZE, SIZE], () => -1, (_x, y) =>
    mix(col("#fff0d4"), col("#ffc894"), clamp01(y / SIZE)),
  );
  // Soft halo glow behind the loaf: separates the crust from the wall and
  // makes the trophy-lift read like a little stage moment.
  for (let i = 5; i >= 1; i--) {
    circle(545, 290, 300 + i * 26, col("#fff8e2", 0.10), 30);
  }
  circle(545, 290, 302, col("#fff3d0", 0.55), 24);
  // Faint tiled backsplash low on the wall — kitchen hint, kept quiet.
  for (let row = 0; row < 3; row++) {
    for (let cIdx = 0; cIdx < 8; cIdx++) {
      const tx = 64 + cIdx * 128 + (row % 2) * 64;
      const ty = 700 + row * 66;
      roundRect(tx, ty, 58, 28, 10, col("#ffffff", 0.13));
      roundRect(tx, ty, 58, 28, 10, col("#e8a06a", 0.10));
    }
  }
  // Wooden counter: top surface band plus front face, low in frame.
  fill([0, 892, SIZE, SIZE], (_x, y) => 892 - y, (_x, y) =>
    mix(col("#c07c44"), col("#8a5227"), clamp01((y - 892) / 132)),
  );
  fill([0, 892, SIZE, 910], (_x, y) => Math.abs(y - 901) - 9, col("#e0a061"));
  // A few quiet wood grain streaks on the counter front.
  const rand = rng(7101);
  for (let i = 0; i < 26; i++) {
    const gy = 922 + rand() * 88;
    const gx = rand() * 900;
    capsule(gx, gy, gx + 70 + rand() * 130, gy + (rand() - 0.5) * 6, 2.2, col("#6f3f1c", 0.25));
  }
}

// Small storytelling props, kept at the edges so they never fight the hero.
function drawPropsBack(): void {
  // Tipped flour sack, left edge, flour spilling out.
  ellipse(178, 902, 108, 20, col("#7c4a22", 0.35), 0, 8); // contact shadow
  const sack = union(
    sdRoundRect(168, 822, 76, 82, 34, -0.10),
    sdEllipse(168, 752, 62, 34, -0.10),
  );
  fill([70, 700, 270, 920], sack, shaded(168, 822, 90, 100, col("#f7e8c8"), col("#ecd3a4"), col("#cda96f")));
  // Folded-over sack top and a soft flour mound peeking out.
  roundRect(168, 756, 66, 22, 18, col("#dcc08d"), -0.10);
  ellipse(168, 744, 48, 20, shaded(168, 744, 48, 20, WHITE, col("#f6ecd8"), col("#e2d2b2")));
  // Simple wheat sprig printed on the sack (no text, just a quiet motif).
  capsule(168, 872, 168, 800, 4, col("#b98a4a", 0.8));
  for (let i = 0; i < 4; i++) {
    const wy = 812 + i * 16;
    ellipse(150, wy, 17, 8, col("#c79a55", 0.85), -0.7);
    ellipse(186, wy, 17, 8, col("#c79a55", 0.85), 0.7);
  }
  // Spilled flour puddle in front of the sack.
  ellipse(252, 908, 74, 15, col("#fff6e2", 0.9), 0, 5);
  ellipse(300, 916, 40, 10, col("#fff6e2", 0.7), 0, 5);
}

function drawPropsFront(): void {
  // Rolling pin resting on the counter, right edge.
  ellipse(818, 934, 128, 16, col("#7c4a22", 0.32), 0, 8);
  capsule(716, 918, 920, 904, 27, shaded(818, 911, 130, 30, col("#eec493"), col("#d9a869"), col("#b57f42")));
  capsule(672, 922, 722, 918, 11, col("#a86a35"));
  capsule(914, 905, 964, 900, 11, col("#a86a35"));
  circle(668, 922, 15, col("#8f5527"));
  circle(968, 900, 15, col("#8f5527"));
  // Flour dusting on the pin.
  ellipse(790, 902, 56, 12, col("#fff6e2", 0.55), -0.06, 6);
  // Little flour footprints trailing across the counter.
  const prints: Array<[number, number, number]> = [
    [300, 952, -0.3], [368, 968, 0.2], [448, 956, -0.2], [620, 966, 0.25], [692, 950, -0.25],
  ];
  for (const [px, py, rot] of prints) {
    ellipse(px, py, 20, 10, col("#fff6e2", 0.55), rot, 4);
    ellipse(px + 16, py - 8, 8, 6, col("#fff6e2", 0.5), rot, 4);
  }
}

// The loaf: union of blobs so one end is fat and round, the other droops.
// Drawn after the arms so the hands tuck under it; fingers come later.
const loafSdf = union(
  sdEllipse(545, 258, 298, 148, 0.22), // main body, right end sagging down
  sdEllipse(332, 208, 152, 138, -0.18), // fat round left end
  sdEllipse(792, 362, 132, 86, 0.58), // drooping tip
  sdEllipse(560, 326, 242, 108, 0.18), // heavy belly
);

function drawLoaf(): void {
  // Dark crust rim: the same union expanded, peeking out as an outline.
  fill([120, 30, 960, 500], (x, y) => loafSdf(x, y) - 11, col("#8f4d16"));
  // Golden crust with diagonal shading.
  fill(
    [120, 30, 960, 500],
    loafSdf,
    shaded(545, 258, 320, 170, col("#f6c06a"), col("#e09436"), col("#b0631d")),
  );
  // Warm toasted patches, clipped inside the loaf silhouette.
  const toast = (cx: number, cy: number, rx: number, ry: number, rot: number, a: number) =>
    fill(
      [cx - rx - 4, cy - ry - 4, cx + rx + 4, cy + ry + 4],
      (x, y) => Math.max(loafSdf(x, y) + 6, sdEllipse(cx, cy, rx, ry, rot)(x, y)),
      col("#c47424", a),
      14,
    );
  toast(360, 300, 130, 74, -0.2, 0.45);
  toast(700, 330, 120, 62, 0.4, 0.5);
  toast(560, 380, 170, 54, 0.15, 0.4);
  // Pale scored slashes across the top — the sourdough signature. Each is a
  // fat pale capsule with a thinner golden line inside it.
  const slashes: Array<[number, number, number, number]> = [
    [392, 196, 498, 150],
    [536, 224, 652, 182],
    [676, 278, 776, 252],
  ];
  for (const [x1, y1, x2, y2] of slashes) {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const ang = Math.atan2(y2 - y1, x2 - x1);
    ellipse(mx, my, 58, 24, col("#ffe9c0"), ang); // pale opened crumb
    ellipse(mx, my - 15, 52, 19, col("#dd9338"), ang); // crust bite -> crescent
    capsule(x1 + 20, y1 + 6, x2 - 20, y2 + 6, 4, col("#b0631d")); // dark slit
  }
  // Flour dusting along the top of the crust.
  const rand = rng(4242);
  for (let i = 0; i < 90; i++) {
    const t = rand();
    const fx = 260 + t * 560;
    const fy = 118 + t * 150 + (rand() - 0.5) * 66;
    if (loafSdf(fx, fy) < -14) {
      circle(fx, fy, 3 + rand() * 8, col("#fff6e2", 0.35 + rand() * 0.4), 4);
    }
  }
  ellipse(430, 128, 110, 24, col("#fff6e2", 0.32), 0.10, 16);
  ellipse(650, 196, 88, 20, col("#fff6e2", 0.26), 0.28, 16);
  // Pride sparkles around the trophy loaf (small four-point stars).
  const sparkle = (cx: number, cy: number, r: number) => {
    polygon(
      [[cx, cy - r], [cx + r * 0.26, cy - r * 0.26], [cx + r, cy], [cx + r * 0.26, cy + r * 0.26],
       [cx, cy + r], [cx - r * 0.26, cy + r * 0.26], [cx - r, cy], [cx - r * 0.26, cy - r * 0.26]],
      col("#ffd76a", 0.95),
    );
  };
  sparkle(196, 128, 30);
  sparkle(884, 168, 24);
  sparkle(852, 470, 19);
  // Wobble arcs by the drooping tip: it is still wobbling up there.
  arcStroke(806, 356, 108, -1.15, 0.55, 9, col("#c47424", 0.55));
  arcStroke(806, 356, 140, -0.95, 0.35, 9, col("#c47424", 0.35));
}

// Stubby arms raised overhead. Drawn before the head/loaf so shoulders tuck
// behind the body and hands disappear under the loaf; fingers drawn later.
function drawArms(): void {
  const shell = (cx: number, cy: number) =>
    shaded(cx, cy, 90, 90, col("#fff6e6"), col("#f0dcba"), col("#d3ae7d"));
  // Left arm (viewer left): shoulder -> elbow -> hand under the fat end.
  capsule(332, 692, 296, 522, 36, shell(314, 607));
  capsule(296, 522, 392, 372, 33, shell(344, 447));
  // Right arm: reaching further, under the heavy drooping side.
  capsule(578, 678, 672, 528, 36, shell(625, 603));
  capsule(672, 528, 664, 412, 33, shell(668, 470));
  // Teal elbow/shoulder joints.
  for (const [jx, jy] of [[332, 692], [296, 522], [578, 678], [672, 528]] as Array<[number, number]>) {
    circle(jx, jy, 24, shaded(jx, jy, 30, 30, col("#57b8b2"), col("#2e8b8b"), col("#1d5f63")));
    circle(jx - 7, jy - 8, 7, col("#bff0e4", 0.8));
  }
  // Mitten hands pressed under the loaf.
  circle(398, 366, 44, shell(398, 366));
  circle(662, 406, 44, shell(662, 406));
}

// Fingers curling over the loaf's lower edge — sells the grip and the effort.
function drawFingers(): void {
  const skin = shaded(520, 420, 220, 80, col("#fff6e6"), col("#f0dcba"), col("#d3ae7d"));
  // Palms pressed up under the loaf's lower edge.
  ellipse(402, 402, 48, 34, skin, -0.15);
  ellipse(666, 442, 48, 34, skin, 0.15);
  // Short fingers curling over the edge.
  for (let i = 0; i < 3; i++) {
    capsule(374 + i * 29, 398, 380 + i * 29, 362, 12.5, skin);
    capsule(638 + i * 29, 438, 644 + i * 29, 404, 12.5, skin);
  }
  // Thumbs on the near side.
  capsule(446, 398, 466, 368, 12.5, skin);
  capsule(710, 438, 730, 410, 12.5, skin);
}

function drawLegsAndBody(): void {
  // Ground shadow: the robot is standing ON the counter, hero-style.
  ellipse(468, 938, 252, 34, col("#7c4a22", 0.38), 0, 12);
  const shell = (cx: number, cy: number, r: number) =>
    shaded(cx, cy, r, r, col("#fff6e6"), col("#f0dcba"), col("#d3ae7d"));
  // Left leg braced, foot planted wide; right leg lifted, toe pointed —
  // the counterbalance pose.
  capsule(392, 848, 352, 912, 30, shell(372, 880, 60));
  capsule(536, 846, 640, 866, 30, shell(580, 857, 60));
  // Coral shoes.
  ellipse(332, 940, 68, 17, col("#a83c26")); // sole
  ellipse(332, 922, 64, 30, shaded(332, 922, 64, 30, col("#ff9a7a"), col("#f26d4d"), col("#c94a30")));
  ellipse(306, 910, 34, 15, col("#ffd9c9", 0.9), -0.15); // toe cap
  ellipse(672, 876, 64, 16, col("#a83c26"), -0.42); // sole, lifted foot
  ellipse(668, 860, 62, 29, shaded(668, 860, 62, 29, col("#ff9a7a"), col("#f26d4d"), col("#c94a30")), -0.42);
  ellipse(644, 846, 32, 14, col("#ffd9c9", 0.9), -0.42); // toe cap
  // Round teal body, leaning left (centre shifted left of the loaf).
  ellipse(458, 748, 172, 142, shaded(458, 748, 172, 142, col("#6fc7bd"), col("#35948f"), col("#1f6a6e")));
  // Cream belly panel.
  ellipse(452, 776, 118, 102, shaded(452, 776, 118, 102, col("#fff8ea"), col("#f3e2c2"), col("#dec096")));
  // Chest light: a proud glowing heart-ish button.
  circle(452, 728, 19, col("#ffd76a"));
  circle(452, 728, 19, col("#ffb84d", 0.55), 10);
  circle(446, 722, 6.5, col("#fff3c9"));
  // Neck ring.
  roundRect(448, 630, 56, 24, 18, shaded(448, 630, 56, 24, col("#57b8b2"), col("#2e8b8b"), col("#1d5f63")));
}

function drawHeadAndFace(): void {
  // Ear caps first (behind the head shell).
  for (const ex of [252, 618]) {
    circle(ex, 548, 38, shaded(ex, 548, 38, 38, col("#57b8b2"), col("#2e8b8b"), col("#1d5f63")));
    circle(ex, 548, 18, col("#f26d4d"));
    circle(ex - 6, 541, 6, col("#ffd9c9", 0.9));
  }
  // Big round head shell, shifted left against the loaf's lean.
  ellipse(435, 542, 188, 164, shaded(435, 542, 188, 164, col("#fffaf0"), col("#f6e3c0"), col("#dbb985")));
  // Dark face screen with a soft top glow.
  roundRect(435, 552, 148, 120, 78, (x, y) =>
    mix(col("#1d565e"), col("#0e2e36"), clamp01((y - 432) / 240)),
  );
  ellipse(390, 478, 104, 34, col("#bff0e4", 0.16), -0.18, 18); // screen sheen
  // Rosy cheek lights (drawn under the eyes so the glow feels embedded).
  ellipse(326, 606, 34, 20, col("#ff8f7a", 0.85), 0, 10);
  ellipse(548, 600, 34, 20, col("#ff8f7a", 0.85), 0, 10);
  // Wide proud eyes, pupils tipped UP at the loaf.
  for (const ex of [378, 492]) {
    ellipse(ex, 538, 37, 50, col("#fffdf4"));
    ellipse(ex + 9, 518, 20, 27, col("#173f43"));
    circle(ex + 16, 508, 8, col("#ffffff"));
    circle(ex + 2, 528, 4.5, col("#bff0e4"));
  }
  // Raised earnest brows.
  arcStroke(378, 492, 42, Math.PI * 1.18, Math.PI * 1.82, 10, col("#bff0e4"));
  arcStroke(492, 486, 42, Math.PI * 1.18, Math.PI * 1.82, 10, col("#bff0e4"));
  // Open proud smile with a little tongue.
  ellipse(437, 622, 42, 30, col("#7a2e22"));
  ellipse(437, 638, 30, 16, col("#ff8f7a"));
  arcStroke(437, 606, 46, Math.PI * 0.12, Math.PI * 0.88, 9, col("#fff3d9"));
  // Tiny nose dot.
  circle(437, 582, 7, col("#ffd9a8"));
  // One sweat drop of effort by the right ear — proud, but it's HEAVY.
  polygon([[700, 452], [684, 496], [716, 496]], col("#7fd4d9", 0.95));
  circle(700, 498, 17, col("#7fd4d9", 0.95));
  circle(694, 491, 5.5, col("#e6fbff"));
}

// Tilted chef hat, slipping to one side from the effort.
function drawHat(): void {
  const hatShade = (cx: number, cy: number, r: number) =>
    shaded(cx, cy, r, r, col("#ffffff"), col("#f6ecd8"), col("#dcc7a0"));
  circle(222, 398, 56, hatShade(222, 398, 56));
  circle(298, 360, 70, hatShade(298, 360, 70));
  circle(372, 388, 54, hatShade(372, 388, 54));
  ellipse(298, 406, 104, 44, hatShade(298, 406, 104), -0.16);
  // Hat band, tilted with the hat.
  roundRect(300, 434, 98, 30, 24, shaded(300, 434, 98, 30, col("#ffffff"), col("#f1e2c4"), col("#d9bd8f")), -0.16);
  capsule(216, 454, 384, 422, 6, col("#e3c491", 0.8)); // band shadow line
}

// Flour everywhere: speckles and patches on the robot, puffs in the air,
// and a flour handprint slapped on the belly.
function drawFlour(): void {
  const rand = rng(90210);
  const speckle = (cx: number, cy: number, rx: number, ry: number, n: number, maxR: number) => {
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand());
      const fx = cx + Math.cos(a) * rx * d;
      const fy = cy + Math.sin(a) * ry * d;
      if (fx > 292 && fx < 578 && fy > 438 && fy < 668) continue; // face stays clean
      circle(fx, fy, 2 + rand() * maxR, col("#fffaf0", 0.5 + rand() * 0.5), 3);
    }
  };
  speckle(435, 414, 140, 30, 30, 6); // head shell top only, face stays clean
  speckle(298, 382, 110, 52, 26, 6); // hat
  speckle(458, 748, 150, 124, 60, 8); // body
  speckle(330, 560, 46, 170, 26, 6); // left arm
  speckle(652, 520, 46, 150, 26, 6); // right arm
  // Bigger soft flour patches.
  ellipse(322, 462, 34, 15, col("#fffaf0", 0.6), -0.4, 12);
  ellipse(540, 700, 40, 18, col("#fffaf0", 0.7), 0.5, 12);
  ellipse(392, 806, 48, 20, col("#fffaf0", 0.65), -0.3, 12);
  // Flour handprint on the belly.
  const hp = col("#fffaf0", 0.8);
  ellipse(516, 782, 19, 22, hp, 0.35, 5);
  const fingers: Array<[number, number, number, number]> = [
    [501, 764, 491, 740], [513, 760, 509, 734], [525, 761, 527, 736], [536, 768, 543, 746],
  ];
  for (const [x1, y1, x2, y2] of fingers) capsule(x1, y1, x2, y2, 7, hp);
  capsule(499, 786, 479, 775, 7, hp); // thumb
  // Puffs of flour in the air around the hands and feet.
  const puff = (cx: number, cy: number, r: number) => {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      circle(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.4, r * 0.52, col("#fffaf0", 0.38), 10);
    }
    circle(cx, cy, r * 0.6, col("#fffaf0", 0.5), 10);
  };
  puff(168, 300, 27);
  puff(912, 372, 24);
  puff(238, 888, 22);
  puff(588, 926, 19);
  // A few drifting flour motes catching the light.
  for (let i = 0; i < 24; i++) {
    const mx = 120 + rand() * 790;
    const my = 90 + rand() * 700;
    if (mx > 292 && mx < 578 && my > 438 && my < 668) continue;
    circle(mx, my, 2 + rand() * 3.5, col("#ffffff", 0.35 + rand() * 0.4), 3);
  }
}

function main(): void {
  drawBackground();
  drawPropsBack();
  drawLegsAndBody();
  drawArms();
  drawHeadAndFace();
  drawLoaf();
  drawHat();
  drawFingers();
  drawFlour();
  drawPropsFront();

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "entry.png"), encodePng());
}

main();
