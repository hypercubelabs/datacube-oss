// Tess cube in pixels, with the official brand renderer numbers (fonte/tess-cube.js):
// isometric geometry, dark faces with light edge, rotate 0.70 s + pause 0.45 s (top with green contour and 14% green),
// light 0.25 s and rise 2.2 in 0.5 s, pulse of approval every 1.2 s and the tesserate of long loads.
// From here, the actual image (sixel) and the meio-bloco backup design are left for terminals without image.

export type TessState = 'idle' | 'think' | 'answer' | 'approve' | 'tesseract';
/** Pixel: -1 is transparent; the rest is 0xRRGGBB. */
export interface Raster { width: number; height: number; data: Int32Array }
/** Pose of a frame: everything that changes the drawing (serves the frame cache key). */
export interface TessPose { mode: 'cube' | 'tesseract'; state: TessState; phi: number; lift: number; fill: number; pulse: number; spin: number }

export const TIMING = { period: 1.15, turn: 0.70, fill: 0.25, pop: 0.5, popLift: 2.2, approvePulse: 1.2, tesseractSpeed: 0.9 } as const;
type RGB = [number, number, number];
const LIME: RGB = [0xC7, 0xFF, 0x9F], INK: RGB = [0xEE, 0xEE, 0xEA], PLANE: RGB = [0x16, 0x17, 0x1A];
const S1: RGB = [0x0F, 0x10, 0x12], S2: RGB = [0x08, 0x09, 0x0A];
/** Background assumed when the terminal does not say his (mark Void). */
export const VOID = 0x0D0E10;
// meio-bloco reserve: with few pixels almost black faces disappear; uses the approved drawing tones.
const PIXEL_S1: RGB = [0x4A, 0x4C, 0x53], PIXEL_S2: RGB = [0x2A, 0x2C, 0x31];

const CX = 20, TOPY = 18, H = 20, S = 10, C30 = Math.cos(Math.PI / 6);
// Cut from the drawing box (brand units): fits the whole spin and the rise of the response.
const VIEW = { x: 1, y: 5, w: 38, h: 44 } as const;
export const TESS_ASPECT = VIEW.w / VIEW.h;

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
const mix = (a: RGB, b: RGB, f: number): RGB => [0, 1, 2].map(i => Math.round(a[i]! + (b[i]! - a[i]!) * f)) as RGB;
const P = (x: number, y: number, z: number): [number, number] => [CX + (x - z) * C30, TOPY + (x + z) * 0.5 - y];
const corners = (phi: number, r = S): [number, number][] =>
  [0, 1, 2, 3].map(k => { const a = phi + Math.PI / 4 + k * Math.PI / 2; return [r * Math.SQRT2 * Math.cos(a), r * Math.SQRT2 * Math.sin(a)]; });

/** Cube pose in `state` state, `t` seconds after entering it. Reduced movement: only the color changes. */
export function tessPose(state: TessState, t: number, reduceMotion = false): TessPose {
  const base: TessPose = { mode: 'cube', state, phi: 0, lift: 0, fill: 0, pulse: 1, spin: 0 };
  if (state === 'tesseract') return { ...base, mode: 'tesseract', spin: reduceMotion ? 0.4 : t * TIMING.tesseractSpeed };
  if (state === 'think') {
    const i = Math.floor(t / TIMING.period), f = reduceMotion ? 0 : clamp((t % TIMING.period) / TIMING.turn);
    return { ...base, phi: reduceMotion ? 0 : ((i + ease(f)) % 4) * Math.PI / 2 };
  }
  if (state === 'answer' || state === 'approve') {
    const lift = state === 'answer' && !reduceMotion && t < TIMING.pop ? Math.sin(t / TIMING.pop * Math.PI) * TIMING.popLift : 0;
    const pulse = state === 'approve' && !reduceMotion ? 0.35 + 0.65 * (0.5 + 0.5 * Math.cos(t * Math.PI * 2 / TIMING.approvePulse)) : 1;
    return { ...base, lift, fill: reduceMotion ? 1 : clamp(t / TIMING.fill), pulse };
  }
  return base;
}

/** Rounds the pose to the cache: smaller differences than this do not appear in a few pixels. */
export const poseKey = (p: TessPose): string =>
  `${p.mode}:${p.state}:${p.phi.toFixed(2)}:${p.lift.toFixed(1)}:${p.fill.toFixed(1)}:${p.pulse.toFixed(2)}:${(p.spin % (Math.PI * 2)).toFixed(2)}`;

/** Does the state animate at this instant? (other than that the drawing does not change and need not redesign). */
export function isAnimating(state: TessState, t: number, reduceMotion: boolean): boolean {
  if (reduceMotion) return false;
  return state === 'think' || state === 'approve' || state === 'tesseract' || (state === 'answer' && t < TIMING.pop + 0.1);
}

/** Leaving from think, wait for the room to settle down: the cube never stops in the middle of the spin. */
export function canLeaveThink(t: number, reduceMotion: boolean): boolean {
  return reduceMotion || (t % TIMING.period) >= TIMING.turn;
}

// --- Primitives and rasterization ---------------------------------------------------------------------

type Pt = [number, number];
type Prim =
  | { kind: 'fill'; pts: Pt[]; color: RGB; a: number }
  | { kind: 'stroke'; pts: Pt[]; closed: boolean; color: RGB; a: number; w: number };

function primitives(p: TessPose, pixel: boolean): Prim[] {
  const out: Prim[] = [];
  // In the meio-bloco reservation there is no edge: in 1 pixel she would swallow the drawing.
  const edge = (pts: Pt[], color: RGB, w = 1, a = 1): void => { if (!pixel) out.push({ kind: 'stroke', pts, closed: true, color, a, w }); };
  if (p.mode === 'tesseract') {
    const oc = corners(0), ic = corners(p.spin, S * 0.46), y0 = -H / 2 + H * 0.23, y1 = -H / 2 - H * 0.23;
    const OT = oc.map(([x, z]) => P(x, 0, z)), OB = oc.map(([x, z]) => P(x, -H, z));
    const IT = ic.map(([x, z]) => P(x, y0, z)), IB = ic.map(([x, z]) => P(x, y1, z));
    const ln = (a: Pt, b: Pt, color: RGB, alpha: number, w: number): void => { out.push({ kind: 'stroke', pts: [a, b], closed: false, color, a: alpha, w: pixel ? Math.max(w, 1.2) : w }); };
    for (let k = 0; k < 4; k++) { ln(OT[k]!, IT[k]!, LIME, 0.5, 0.8); ln(OB[k]!, IB[k]!, LIME, 0.5, 0.8); }
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      ln(OT[k]!, OT[n]!, INK, 0.38, 1); ln(OB[k]!, OB[n]!, INK, 0.38, 1); ln(OT[k]!, OB[k]!, INK, 0.38, 1);
      ln(IT[k]!, IT[n]!, LIME, 1, 1.3); ln(IB[k]!, IB[n]!, LIME, 1, 1.3); ln(IT[k]!, IB[k]!, LIME, 1, 1.3);
    }
    out.push({ kind: 'fill', pts: IT, color: LIME, a: 0.35 });
    return out;
  }
  const lift = p.lift;
  const c = corners(p.phi);
  const T = c.map(([x, z]) => P(x, lift, z)), B = c.map(([x, z]) => P(x, lift - H, z));
  const faces: { v: number; pts: Pt[]; color: RGB }[] = [];
  for (let k = 0; k < 4; k++) {
    const n = p.phi + (k + 1) * Math.PI / 2, v = Math.cos(n - Math.PI / 4);   // facing the eye
    if (v <= 1e-3) continue;
    const f = clamp(Math.cos(n - Math.PI / 2));
    faces.push({ v, pts: [T[k]!, T[(k + 1) % 4]!, B[(k + 1) % 4]!, B[k]!], color: pixel ? mix(PIXEL_S2, PIXEL_S1, f) : mix(S2, S1, f) });
  }
  faces.sort((a, b) => a.v - b.v).forEach(f => { out.push({ kind: 'fill', pts: f.pts, color: f.color, a: 1 }); edge(f.pts, INK); });
  if (p.state === 'think') {
    out.push({ kind: 'fill', pts: T, color: pixel ? mix(PLANE, LIME, 0.45) : LIME, a: pixel ? 1 : 0.14 });
    if (!pixel) out.push({ kind: 'stroke', pts: T, closed: true, color: LIME, a: 1, w: 1.4 });
    return out;
  }
  out.push({ kind: 'fill', pts: T, color: pixel ? [0x6E, 0x70, 0x76] : PLANE, a: 1 });
  edge(T, INK);
  if (p.fill > 0 && (p.state === 'answer' || p.state === 'approve')) {
    // At meio-bloco approval, the contour pulse turns pulse from the top color.
    const color = pixel && p.state === 'approve' ? mix([0x5E, 0x75, 0x50], LIME, p.pulse) : LIME;
    out.push({ kind: 'fill', pts: T, color, a: p.fill });
    edge(T, INK);
  }
  if (p.state === 'approve' && !pixel) out.push({ kind: 'stroke', pts: T, closed: true, color: LIME, a: p.pulse, w: 1.8 });
  return out;
}

function inside(pts: Pt[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!, [xj, yj] = pts[j]!;
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function nearEdge(pts: Pt[], closed: boolean, x: number, y: number, half: number): boolean {
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[i]!, [bx, by] = pts[(i + 1) % pts.length]!;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? clamp(((x - ax) * dx + (y - ay) * dy) / len) : 0;
    const ex = ax + dx * t - x, ey = ay + dy * t - y;
    if (ex * ex + ey * ey <= half * half) return true;
  }
  return false;
}

/**
 * * Draws the pose in `width` × `height` pixels. `background` (0xRRGGBB) makes the image opaque at the bottom of the
 * terminal; without it, what is outside the cube is transparent. `pixel` is the version for meio-bloco (without edges, lighter faces).
 */
export function rasterTess(p: TessPose, width: number, height: number, opts: { background?: number | undefined; pixel?: boolean } = {}): Raster {
  const pixel = opts.pixel === true;
  const prims = primitives(p, pixel);
  const sc = Math.min(height / VIEW.h, width / VIEW.w);
  const ox = (width - VIEW.w * sc) / 2 - VIEW.x * sc, oy = (height - VIEW.h * sc) / 2 - VIEW.y * sc;
  // Points on the screen; the edge has fixed width in pixels (as in SVG, which uses non-scale dash).
  const screen = prims.map(q => ({ ...q, pts: q.pts.map(([x, y]) => [x * sc + ox, y * sc + oy] as Pt) }));
  const n = pixel ? 3 : 4;
  const bg = opts.background ?? VOID;
  const bgRGB: RGB = [(bg >> 16) & 255, (bg >> 8) & 255, bg & 255];
  const data = new Int32Array(width * height);
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    let r = 0, g = 0, b = 0, cover = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      const x = px + (sx + 0.5) / n, y = py + (sy + 0.5) / n;
      // Composition from back to front: current color and current opacity in the sample.
      let cr = 0, cg = 0, cb = 0, ca = 0;
      for (const q of screen) {
        const hit = q.kind === 'fill' ? inside(q.pts, x, y) : nearEdge(q.pts, q.closed, x, y, q.w / 2);
        if (!hit) continue;
        const a = q.a;
        cr = q.color[0] * a + cr * (1 - a); cg = q.color[1] * a + cg * (1 - a); cb = q.color[2] * a + cb * (1 - a);
        ca = a + ca * (1 - a);
      }
      r += cr; g += cg; b += cb; cover += ca;
    }
    const k = n * n, alpha = cover / k;
    const transparent = opts.background === undefined && alpha < 0.15;
    if (transparent) { data[py * width + px] = -1; continue; }
    // Premultiply colors: complete with the background what the sample did not cover.
    const rest = 1 - alpha;
    const R = Math.round(r / k + bgRGB[0] * rest), G = Math.round(g / k + bgRGB[1] * rest), B = Math.round(b / k + bgRGB[2] * rest);
    data[py * width + px] = (clamp(R, 0, 255) << 16) | (clamp(G, 0, 255) << 8) | clamp(B, 0, 255);
  }
  return { width, height, data };
}

/** A line of the reserve in meio-bloco: snippets with the character and colors from above (fg) and from below (bg). */
export type HalfBlockRow = { text: string; fg?: string | undefined; bg?: string | undefined }[];
const hex = (v: number): string => `#${v.toString(16).padStart(6, '0')}`;

/** Reserve for imageless terminals: each character shows two pixels vertically (.. with front and background). */
export function halfBlocks(r: Raster): HalfBlockRow[] {
  const rows: HalfBlockRow[] = [];
  for (let y = 0; y < r.height; y += 2) {
    const row: HalfBlockRow = [];
    for (let x = 0; x < r.width; x++) {
      const top = r.data[y * r.width + x]!, bottom = y + 1 < r.height ? r.data[(y + 1) * r.width + x]! : -1;
      const seg = top < 0 && bottom < 0 ? { text: ' ' }
        : top < 0 ? { text: '▄', fg: hex(bottom) }
        : bottom < 0 ? { text: '▀', fg: hex(top) }
        : { text: '▀', fg: hex(top), bg: hex(bottom) };
      const last = row[row.length - 1];
      if (last && last.fg === seg.fg && last.bg === seg.bg) last.text += seg.text; else row.push(seg);
    }
    rows.push(row);
  }
  return rows;
}
