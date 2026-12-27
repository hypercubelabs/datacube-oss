// Official Tess animations (docs/marca/MARCA.md §7; reference: datacube-site/src/scripts/tess-cube.js).
// Every SVG with the specified class and animation state (think, answer, approve or tesseract) starts animating when inserted into the page.
//   think: rotates a quarter back in 0.70 s (easeInOutCubic), pause 0.45 s, repeats; never cut in the middle of the spin.
//   answer: the top fills with green in 0.25 s and the cube rises 2.2 and settles in 0.5 s. Approves: pulsating green contour.
//   Tensseract: large load. With "reducing movement", nothing moves and only the color changes.
// data-tess-follow: The cube follows the activity of Tess (thinks while there is an order in progress, it lights up when it finishes).
const NS = 'http://www.w3.org/2000/svg';
const COLORS = {lime: 'var(--brand-signal)', ink: 'var(--tess-edge)', plane: 'var(--tess-plane)', s1: 'var(--tess-s1)', s2: 'var(--tess-s2)'};
const CX = 20, TOPY = 18, H = 20, s = 10, C30 = Math.cos(Math.PI / 6);
export const TIMING = {period: 1.15, turn: 0.70, fill: 0.25, pop: 0.5, popLift: 2.2, approvePulse: 1.2, tesseractSpeed: 0.9};
const P = (x, y, z) => [CX + (x - z) * C30, TOPY + (x + z) * 0.5 - y];
const pts = a => a.map(p => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join(' ');
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const stroke = (c, w = 1) => ({stroke: c, 'stroke-width': w, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke'});
function el(parent, tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.append(e); return e; }
const corners = (phi, r = s) => [0, 1, 2, 3].map(k => { const a = phi + Math.PI / 4 + k * Math.PI / 2; return [r * Math.SQRT2 * Math.cos(a), r * Math.SQRT2 * Math.sin(a)]; });
const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function solid(g, phi, top) {
  const c = corners(phi), T = c.map(([x, z]) => P(x, 0, z)), B = c.map(([x, z]) => P(x, -H, z)), faces = [];
  for (let k = 0; k < 4; k++) {
    const n = phi + (k + 1) * Math.PI / 2, v = Math.cos(n - Math.PI / 4);
    if (v <= 1e-3) continue;
    faces.push({v, p: [T[k], T[(k + 1) % 4], B[(k + 1) % 4], B[k]], fill: Math.cos(n - Math.PI / 2) > 0.5 ? COLORS.s1 : COLORS.s2});
  }
  faces.sort((a, b) => a.v - b.v).forEach(f => el(g, 'polygon', {points: pts(f.p), fill: f.fill, ...stroke(COLORS.ink)}));
  top(T);
}
function tesseract(g, t) {
  const oc = corners(0), ic = corners(t * TIMING.tesseractSpeed, s * 0.46), y0 = -H / 2 + H * 0.23, y1 = -H / 2 - H * 0.23;
  const OT = oc.map(([x, z]) => P(x, 0, z)), OB = oc.map(([x, z]) => P(x, -H, z)), IT = ic.map(([x, z]) => P(x, y0, z)), IB = ic.map(([x, z]) => P(x, y1, z));
  const ln = (a, b, at) => el(g, 'line', {x1: a[0], y1: a[1], x2: b[0], y2: b[1], ...at});
  const dim = {...stroke(COLORS.ink), 'stroke-opacity': 0.38}, wire = {...stroke(COLORS.lime, 0.8), 'stroke-opacity': 0.5}, lime = stroke(COLORS.lime, 1.3);
  for (let k = 0; k < 4; k++) { ln(OT[k], IT[k], wire); ln(OB[k], IB[k], wire); }
  for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; ln(OT[k], OT[n], dim); ln(OB[k], OB[n], dim); ln(OT[k], OB[k], dim); ln(IT[k], IT[n], lime); ln(IB[k], IB[n], lime); ln(IT[k], IB[k], lime); }
  el(g, 'polygon', {points: pts(IT), fill: COLORS.lime, 'fill-opacity': 0.35, stroke: 'none'});
}

const live = new Set();
let running = false;
// Tess activity on the page: orders in progress and when the last one finished.
const activity = {busy: 0, doneAt: 0};
export const tessActivity = {
  begin() { activity.busy++; },
  end() { activity.busy = Math.max(0, activity.busy - 1); if (!activity.busy) activity.doneAt = performance.now(); },
  get busy() { return activity.busy > 0; },
};

function draw(c, now) {
  if (c.follow) {
    const want = activity.busy ? 'think' : now - activity.doneAt < 2600 && activity.doneAt ? 'answer' : 'idle';
    if ((c.pending ?? c.state) !== want) c.pending = want;
  }
  const reduce = reduced(), t = (now - c.since) / 1000;
  if (c.pending) {
    const turning = c.state === 'think' && !reduce && (t % TIMING.period) < TIMING.turn;
    if (!turning) { c.state = c.pending; c.pending = null; c.since = now; c.dirty = true; return draw(c, now); }
  }
  const animated = !reduce && (c.mode === 'tesseract' || c.state === 'think' || c.state === 'approve' || (c.state === 'answer' && t < 0.6));
  if (!animated && !c.dirty) return;
  c.dirty = false;
  const svg = c.svg; svg.replaceChildren();
  if (c.mode === 'tesseract') return tesseract(svg, reduce ? 0.4 : t);
  if (c.state === 'think') {
    const i = Math.floor(t / TIMING.period), f = reduce ? 0 : clamp((t % TIMING.period) / TIMING.turn);
    return solid(svg, (i + ease(f)) * Math.PI / 2, T => el(svg, 'polygon', {points: pts(T), fill: COLORS.lime, 'fill-opacity': 0.14, ...stroke(COLORS.lime, 1.4)}));
  }
  const lit = c.state === 'answer' || c.state === 'approve';
  const lift = c.state === 'answer' && !reduce && t < TIMING.pop ? Math.sin(t / TIMING.pop * Math.PI) * TIMING.popLift : 0;
  const k = lit ? (reduce ? 1 : clamp(t / TIMING.fill)) : 0;
  const g = el(svg, 'g', {transform: `translate(0 ${-lift.toFixed(2)})`});
  solid(g, 0, T => {
    el(g, 'polygon', {points: pts(T), fill: COLORS.plane, ...stroke(COLORS.ink)});
    if (k > 0) el(g, 'polygon', {points: pts(T), fill: COLORS.lime, 'fill-opacity': k, ...stroke(COLORS.ink)});
    if (c.state === 'approve') el(g, 'polygon', {points: pts(T), fill: 'none', ...stroke(COLORS.lime, 1.8), 'stroke-opacity': reduce ? 1 : 0.35 + 0.65 * (0.5 + 0.5 * Math.cos(t * Math.PI * 2 / TIMING.approvePulse))});
  });
}
function loop(now) {
  for (const c of live) { if (!c.svg.isConnected) { live.delete(c); continue; } draw(c, now); }
  if (live.size) requestAnimationFrame(loop); else running = false;
}
const mounted = new WeakSet();
export function mountTess(svg) {
  if (mounted.has(svg)) return;
  mounted.add(svg);
  const follow = svg.hasAttribute('data-tess-follow'), tesseractMode = svg.dataset.tess === 'tesseract';
  svg.setAttribute('viewBox', '0 4 40 46'); svg.style.overflow = 'visible';
  live.add({svg, follow, state: follow ? 'idle' : tesseractMode ? 'idle' : svg.dataset.tess, mode: tesseractMode ? 'tesseract' : 'cube', since: svg.dataset.tess === 'think' && !follow ? 0 : performance.now(), pending: null, dirty: true});
  if (!running) { running = true; requestAnimationFrame(loop); }
}
const ANIMATED = 'svg.tess-cube[data-tess="think"],svg.tess-cube[data-tess="answer"],svg.tess-cube[data-tess="approve"],svg.tess-cube[data-tess="tesseract"],svg.tess-cube[data-tess-follow]';
export function scanTess(root = document) { root.querySelectorAll?.(ANIMATED).forEach(mountTess); if (root.matches?.(ANIMATED)) mountTess(root); }
let started = false;
export function startTessCubes() {
  if (started) return; started = true;
  scanTess();
  new MutationObserver(list => { for (const m of list) m.addedNodes.forEach(n => { if (n.nodeType === 1) scanTess(n); }); }).observe(document.documentElement, {childList: true, subtree: true});
}
