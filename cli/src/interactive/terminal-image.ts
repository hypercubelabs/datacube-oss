// Real image in the terminal (sixel), along with Ink.
//
// Ink can only draw text. The image component draws, instead, lines of markers (private, width
// 1) and saves the image encoded in a record. Ink output passes through `imageStdout`, which changes
// the markers by terminal sequences: on the top lines, only advances the cursor; on the last, turns the cursor to the
// top of the box, draws the image and returns. Thus Ink keeps measuring, erasing and redesigning as always.
// Terminal without pixel (or no answer to the question) gets the backup drawing in meio-bloco.
import type { Raster } from './tess-raster.ts';

export type Graphics =
  | { kind: 'pixel' }
  /** `stable`: inside the rolling area; the box keeps the size of meio-bloco, so the height of the item does not change when the image enters or leaves. */
  | { kind: 'sixel'; cellWidth: number; cellHeight: number; background?: number | undefined; stable?: boolean | undefined };

export const PIXEL: Graphics = { kind: 'pixel' };

// ---Sixel encoding ----------------------------------------------------------------------------------------------

/** Encodes the image in pixel (up to 255 colors; the rest turns the color closer by rounding). Pixel-1 becomes transparent. */
export function encodeSixel(r: Raster): string {
  const { width: w, height: h, data } = r;
  let step = 4, keys: Int32Array, palette: Map<number, number>;
  // Round the colors until they fit into the palette.
  for (;;) {
    palette = new Map();
    keys = new Int32Array(w * h);
    const q = (v: number): number => Math.min(255, Math.round(v / step) * step);
    for (let i = 0; i < data.length; i++) {
      const v = data[i]!;
      if (v < 0) { keys[i] = -1; continue; }
      const k = (q((v >> 16) & 255) << 16) | (q((v >> 8) & 255) << 8) | q(v & 255);
      let idx = palette.get(k);
      if (idx === undefined) { idx = palette.size; palette.set(k, idx); }
      keys[i] = idx;
    }
    if (palette.size <= 255) break;
    step *= 2;
  }
  const pct = (v: number): number => Math.round(v * 100 / 255);
  let out = `\x1bP0;1;0q"1;1;${w};${h}`;
  for (const [k, idx] of palette) out += `#${idx};2;${pct((k >> 16) & 255)};${pct((k >> 8) & 255)};${pct(k & 255)}`;
  for (let y0 = 0; y0 < h; y0 += 6) {
    // Colours present in this 6-line range.
    const used = new Set<number>();
    for (let y = y0; y < Math.min(h, y0 + 6); y++) for (let x = 0; x < w; x++) { const k = keys[y * w + x]!; if (k >= 0) used.add(k); }
    let first = true;
    for (const idx of used) {
      let line = '', run = 0, prev = -1;
      const flush = (): void => {
        if (run === 0) return;
        const ch = String.fromCharCode(63 + prev);
        line += run > 3 ? `!${run}${ch}` : ch.repeat(run);
      };
      for (let x = 0; x < w; x++) {
        let bits = 0;
        for (let b = 0; b < 6 && y0 + b < h; b++) if (keys[(y0 + b) * w + x] === idx) bits |= 1 << b;
        if (bits === prev) run++; else { flush(); prev = bits; run = 1; }
      }
      if (prev !== 0) flush();   // the empty end of the line does not need to go
      out += `${first ? '' : '$'}#${idx}${line}`;
      first = false;
    }
    if (y0 + 6 < h) out += '-';
  }
  return `${out}\x1b\\`;
}

// --- Markers and registration ------------------------------------------------------------------------

const SLOT_BASE = 0xE000, SLOTS = 4096, ROW_BASE = 0xF000, FILL = '';
interface Entry { data: string; rows: number; cols: number }
const registry = new Map<number, Entry>();
let nextSlot = 0;

/** A place for a picture on the screen (each component saves yours). */
export function allocSlot(): number {
  const slot = nextSlot;
  nextSlot = (nextSlot + 1) % SLOTS;
  return slot;
}

/** Update the place image and return the lines of markers that Ink will draw instead. */
export function placeImage(slot: number, data: string, cols: number, rows: number): string[] {
  registry.set(slot, { data, rows, cols });
  const lead = String.fromCharCode(SLOT_BASE + slot);
  return Array.from({ length: rows }, (_, r) => lead + String.fromCharCode(ROW_BASE + r) + FILL.repeat(Math.max(0, cols - 2)));
}

const MARKER = /([-])([-])(*)/g;

/** Swap the markers of an output snippet for the sequences that draw the images. */
export function expandMarkers(chunk: string): string {
  if (!/[-]/.test(chunk)) return chunk;
  return chunk.replace(MARKER, (_all, lead: string, rowCh: string, fill: string) => {
    const cols = 2 + fill.length;
    const entry = registry.get(lead.charCodeAt(0) - SLOT_BASE);
    const row = rowCh.charCodeAt(0) - ROW_BASE;
    const forward = `\x1b[${cols}C`;
    if (!entry || row !== entry.rows - 1) return forward;
    // Last line of the box: guard the cursor, climb to the top of the box, draw and come back.
    return `\x1b7${entry.rows > 1 ? `\x1b[${entry.rows - 1}A` : ''}${entry.data}\x1b8${forward}`;
  });
}

/** The same terminal, with the writing going through the marker exchange, everything else goes straight to the original. */
export function imageStdout<T extends NodeJS.WriteStream>(stdout: T): T {
  const write = (chunk: unknown, ...rest: unknown[]): boolean =>
    (stdout.write as (...a: unknown[]) => boolean)(typeof chunk === 'string' ? expandMarkers(chunk) : chunk, ...rest);
  return new Proxy(stdout, {
    get(target, prop) {
      if (prop === 'write') return write;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

// --- Discovery -------------------------------------------------------------------------------------

/** Reads the terminal responses: attributes (DA1, 4 = pixel), cell size (CSI 16 t) and background color (OSC 11). */
export function parseReplies(text: string): { sixel: boolean; cellWidth?: number; cellHeight?: number; background?: number } {
  const out: { sixel: boolean; cellWidth?: number; cellHeight?: number; background?: number } = { sixel: false };
  const da = /\x1b\[\?([\d;]*)c/.exec(text);
  if (da) out.sixel = da[1]!.split(';').includes('4');
  const cell = /\x1b\[6;(\d+);(\d+)t/.exec(text);
  if (cell) {
    const hh = Number(cell[1]), ww = Number(cell[2]);
    if (hh >= 6 && hh <= 200 && ww >= 3 && ww <= 100) { out.cellHeight = hh; out.cellWidth = ww; }
  }
  const bg = /\x1b\]11;rgb:([0-9a-f]{2,4})\/([0-9a-f]{2,4})\/([0-9a-f]{2,4})/i.exec(text);
  if (bg) out.background = (parseInt(bg[1]!.slice(0, 2), 16) << 16) | (parseInt(bg[2]!.slice(0, 2), 16) << 8) | parseInt(bg[3]!.slice(0, 2), 16);
  return out;
}

/**
 * * Ask the terminal if it shows image before Ink takes over. DATACUBE_GRAPHICS=pixel turns off the image; =sixel
 * force. No response in 400 ms, is the reserve in meio-bloco.
 */
export async function detectGraphics(env: Record<string, string | undefined>, stdin: NodeJS.ReadStream = process.stdin, stdout: NodeJS.WriteStream = process.stdout): Promise<Graphics> {
  const choice = env.DATACUBE_GRAPHICS?.toLowerCase();
  if (choice === 'pixel' || choice === 'off' || choice === 'none') return PIXEL;
  if (!stdin.isTTY || !stdout.isTTY || env.TERM === 'dumb' || typeof stdin.setRawMode !== 'function') return PIXEL;
  const text = await new Promise<string>(resolve => {
    let buffer = '';
    const done = (): void => {
      clearTimeout(timer);
      stdin.off('data', onData);
      try { stdin.setRawMode(false); } catch { /* terminal closed */ }
      stdin.pause();
      resolve(buffer);
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      // The DA1 answer comes last (his question was the last): it arrived, it was over.
      if (/\x1b\[\?[\d;]*c/.test(buffer)) done();
    };
    const timer = setTimeout(done, 400);
    try { stdin.setRawMode(true); } catch { clearTimeout(timer); resolve(''); return; }
    stdin.on('data', onData);
    stdin.resume();
    stdout.write('\x1b[16t\x1b]11;?\x1b\\\x1b[c');
  });
  const r = parseReplies(text);
  if (!r.sixel && choice !== 'sixel') return PIXEL;
  // Windows Terminal draws pixel in a virtual cell of 10 × 20.
  return { kind: 'sixel', cellWidth: r.cellWidth ?? 10, cellHeight: r.cellHeight ?? 20, background: r.background };
}
