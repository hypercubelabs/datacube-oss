// Text selection within the app (like Claude Code): guard the last frame as plain text, highlights
// the drag with reverse video and delivers the visible text to the clipboard (OSC 52).

export interface Pos { row: number; col: number }   // 1-based, as in SGR mouse
export const SCREEN = Symbol.for('datacube.screen');

const strip = {
  sixel: /\x1bP[\s\S]*?\x1b\\/g,
  osc: /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,
  nonSgr: /\x1b\[[0-9;?]*[A-Za-ln-z]/g,
  sgr: /\x1b\[[0-9;]*m/g,
};

function wide(cp: number): boolean {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd);
}
function zero(cp: number): boolean { return (cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f); }

/** A line in screen cells: each character with the column (0-based) where it begins and the width. */
export function cellsOf(line: string): { ch: string; col: number; w: number }[] {
  const cells: { ch: string; col: number; w: number }[] = [];
  let col = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    const w = zero(cp) ? 0 : wide(cp) ? 2 : 1;
    cells.push({ ch, col, w });
    col += w;
  }
  return cells;
}
/** Column (0-based) where the `needle` section of the line begins, or -1. */
export function colOfText(line: string, needle: string): number {
  const at = line.indexOf(needle);
  return at < 0 ? -1 : cellsOf(line.slice(0, at)).reduce((n, c) => n + c.w, 0);
}
export function widthOf(text: string): number { return cellsOf(text).reduce((n, c) => n + c.w, 0); }
/** Excerpt of the line between columns [from, to] (0-based inclusive). */
function slice(line: string, from: number, to: number): string {
  return cellsOf(line).filter(c => c.col + Math.max(1, c.w) > from && c.col <= to).map(c => c.ch).join('');
}

export class ScreenText {
  raw: string[] = [];
  plain: string[] = [];
  /** Lines of the conversation area (from top to bottom); the selection never goes beyond here. */
  chatRows = 0;
  private anchor: Pos | null = null;
  private head: Pos | null = null;
  private painted: number[] = [];
  private readonly write: (text: string) => void;
  constructor(write: (text: string) => void) { this.write = write; }

  /** Called to each Ink writing: if it is a frame, keep the text and redesign the highlight above. */
  onWrite(chunk: string): void {
    const body = chunk.replace(strip.sixel, '').replace(strip.osc, '').replace(strip.nonSgr, '');
    if (!body.replace(strip.sgr, '').replace(/[\s]/g, '')) return;
    const lines = body.replace(/\r/g, '').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    this.raw = lines;
    this.plain = lines.map(l => l.replace(strip.sgr, ''));
    this.painted = [];
    this.paint();
  }

  hasSelection(): boolean { return this.anchor !== null && this.head !== null && !this.same(this.anchor, this.head); }
  selecting(): boolean { return this.anchor !== null; }
  private same(a: Pos, b: Pos): boolean { return a.row === b.row && a.col === b.col; }
  private clamp(p: Pos): Pos { return { row: Math.max(1, Math.min(Math.max(1, this.chatRows), p.row)), col: Math.max(1, p.col) }; }
  inChat(row: number): boolean { return row >= 1 && row <= this.chatRows; }

  begin(p: Pos): void { this.restore(); this.anchor = this.clamp(p); this.head = this.anchor; }
  extend(p: Pos): void { if (!this.anchor) return; this.head = this.clamp(p); this.restore(); this.paint(); }
  clear(): void { if (!this.anchor && !this.painted.length) return; this.anchor = null; this.head = null; this.restore(); }

  private ordered(): [Pos, Pos] | null {
    if (!this.anchor || !this.head) return null;
    const a = this.anchor, b = this.head;
    return a.row < b.row || (a.row === b.row && a.col <= b.col) ? [a, b] : [b, a];
  }
  /** Selected threads: [line, initial column, final column], all 0-based and already cut to the line text. */
  private spans(): { row: number; from: number; to: number }[] {
    const range = this.hasSelection() ? this.ordered() : null;
    if (!range) return [];
    const [s, e] = range, out: { row: number; from: number; to: number }[] = [];
    for (let row = s.row; row <= e.row; row++) {
      const text = (this.plain[row - 1] ?? '').trimEnd();
      const len = widthOf(text);
      const from = row === s.row ? s.col - 1 : 0;
      const to = Math.min(row === e.row ? e.col - 1 : len - 1, len - 1);
      out.push(len && from <= to ? { row, from, to } : { row, from: 0, to: -1 });   // empty line enters as blank line
    }
    return out;
  }
  /** The selected visible text: no codes, no spaces left at the end of the lines. */
  text(): string {
    const parts = this.spans().map(s => slice((this.plain[s.row - 1] ?? '').trimEnd(), s.from, s.to));
    return parts.join('\n').replace(/\s+$/, '');
  }
  lineCount(): number { return this.text() ? this.text().split('\n').length : 0; }

  private paint(): void {
    const spans = this.spans();
    if (!spans.length) return;
    let out = '\x1b7';
    for (const s of spans.filter(x => x.to >= x.from)) out += `\x1b[${s.row};${s.from + 1}H\x1b[7m${slice((this.plain[s.row - 1] ?? '').trimEnd(), s.from, s.to)}\x1b[0m`;
    this.painted = spans.filter(x => x.to >= x.from).map(s => s.row);
    this.write(out + '\x1b8');
  }
  /** Undo the highlight: rewrites the painted lines with the original contents of the frame. */
  private restore(): void {
    if (!this.painted.length) return;
    let out = '\x1b7';
    for (const row of this.painted) {
      const raw = this.raw[row - 1];
      if (raw === undefined || raw.includes('\x1bP')) continue;
      out += `\x1b[${row};1H\x1b[2K${raw}\x1b[0m`;
    }
    this.painted = [];
    this.write(out + '\x1b8');
  }
}

/** Text for terminal clipboard (OSC 52). */
export const osc52 = (text: string): string => `\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`;
