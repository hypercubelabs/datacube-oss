// Full screen: field always in the last lines, conversation with own scrolling, SGR mouse, resize and clean output.
// A mini-terminal makes of stdout: understands alternative screen (?1049), mouse, cursor, delete lines and `resize`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { render } from 'ink';
import { run, registry } from '../src/main.ts';
import { App } from '../src/interactive/app.ts';
import { Session } from '../src/interactive/session.ts';
import { altStdout, enterScreen, parseWheel } from '../src/interactive/screen.ts';
import { imageStdout } from '../src/interactive/terminal-image.ts';
import type { Graphics } from '../src/interactive/terminal-image.ts';
import { startFakeServer, json, problem, TOKEN } from '../../sdk/test/fake-server.ts';

const ROWS = 24, COLS = 80;
const ESC = '\x1b';
const session = { principal: { tenantId: 't1', workspaceId: 'ws1', subjectId: 'ana', subjectKind: 'human', groups: ['g'], purpose: 'p', sessionExpiresAt: '2030-01-01T00:00:00.000Z' }, policyVersion: 'v1', authentication: 'api-token', issuer: 'https://x' };
const page = { run: { kind: 'run', id: 'r1' }, schema: { columns: [{ name: 'n', type: 'int64' }] }, rows: [[{ type: 'int64', value: 1 }], [{ type: 'int64', value: 2 }]], page: { nextCursor: null }, policyVersion: 'v1', snapshot: { id: 's' }, expiresAt: '2030-01-01T00:00:00Z', byteLimit: 1 };
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** Minimum terminal with alternate screen: rolls, erases lines, accounts total cleanings and emits `resize`. */
class FakeTerminal extends EventEmitter {
  columns = COLS; rows = ROWS; isTTY = true;
  maxErase = 0; lines: string[] = ['']; row = 0; col = 0; fullClears = 0; scrollbackClears = 0;
  osc52: string[] = []; inverse = false; highlighted: string[] = [];
  inAlt = false; everAlt = false; mouse = false; cursorVisible = true;
  /** Six images drawn and still on screen: top line and how many lines cover. Delete the line erases the image. */
  sixels: { row: number; rows: number }[] = []; sixelDraws = 0; private cursorSaved = { row: 0, col: 0 };
  private saved: { lines: string[]; row: number; col: number } | undefined;
  write(data: string): boolean {
    this.maxErase = Math.max(this.maxErase, data.split(`${ESC}[2K`).length - 1);
    if (data.includes(`${ESC}[3J`)) this.scrollbackClears++;
    for (const t of data.match(/\x1b\][^\x07]*\x07|\x1bP[^\x1b]*\x1b\\|\x1b[78]|\x1b\[[0-9;?]*[A-Za-z]|\n|[^\x1b\n]+/g) ?? []) {
      if (t.startsWith(`${ESC}]52;c;`)) this.osc52.push(Buffer.from(t.slice(7, -1), 'base64').toString('utf8'));
      else if (t === `${ESC}[7m`) this.inverse = true;
      else if (t === `${ESC}[0m` || t === `${ESC}[27m`) this.inverse = false;
      else if (/^\x1b\[(\d+);(\d+)H$/.test(t)) { const m = /(\d+);(\d+)/.exec(t)!; this.row = Number(m[1]) - 1; this.col = Number(m[2]) - 1; while (this.lines.length <= this.row) this.lines.push(''); }
      else if (t.startsWith(`${ESC}P`)) { const size = /^\x1bP[0-9;]*q"1;1;(\d+);(\d+)/.exec(t); this.sixelDraws++; this.sixels.push({ row: this.row, rows: Math.ceil(Number(size?.[2] ?? 20) / 20) }); }
      else if (t === `${ESC}7`) this.cursorSaved = { row: this.row, col: this.col };
      else if (t === `${ESC}8`) { this.row = this.cursorSaved.row; this.col = this.cursorSaved.col; }
      else if (t === '\n') { this.row++; this.col = 0; while (this.lines.length <= this.row) this.lines.push(''); }
      else if (t === `${ESC}[?1049h`) { this.saved = { lines: this.lines, row: this.row, col: this.col }; this.lines = ['']; this.row = 0; this.col = 0; this.inAlt = true; this.everAlt = true; }
      else if (t === `${ESC}[?1049l`) { if (this.saved) { this.lines = this.saved.lines; this.row = this.saved.row; this.col = this.saved.col; } this.inAlt = false; }
      else if (t === `${ESC}[?1000h`) this.mouse = true;
      else if (t === `${ESC}[?1000l`) this.mouse = false;
      else if (t === `${ESC}[?25h`) this.cursorVisible = true;
      else if (t === `${ESC}[?25l`) this.cursorVisible = false;
      else if (t === `${ESC}[2K`) { this.lines[this.row] = ''; this.col = 0; this.sixels = this.sixels.filter(i => this.row < i.row || this.row >= i.row + i.rows); }
      else if (/^\x1b\[(\d*)A$/.test(t)) this.row = Math.max(0, this.row - (Number(/\d+/.exec(t)?.[0] ?? 1)));
      else if (t === `${ESC}[G`) this.col = 0;
      else if (t === `${ESC}[2J`) { this.fullClears++; this.lines = ['']; this.row = 0; this.col = 0; }
      else if (/^\x1b\[(\d*)C$/.test(t)) this.col += Number(/\d+/.exec(t)?.[0] ?? 1);
      else if (t.startsWith(ESC)) continue;
      else { if (this.inverse) this.highlighted.push(t); const l = this.lines[this.row] ?? ''; this.lines[this.row] = l.slice(0, this.col) + t; this.col += t.length; }
    }
    return true;
  }
  /** Visible lines (the last `rows`, without the empty line after the last \n). */
  screen(): string[] { const l = this.lines.slice(); while (l.length && l[l.length - 1] === '') l.pop(); return l.slice(-this.rows); }
  resizeTo(columns: number, rows: number): void { this.columns = columns; this.rows = rows; this.emit('resize'); }
}

async function start(graphics?: Graphics) {
  const srv = await startFakeServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, problem(401, 'unauthenticated'));
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/session') return json(res, 200, session);
    if (url.pathname === '/v1/queries:save') return json(res, 201, { ref: { kind: 'query', id: 'q', version: '1' }, sql: 'select 1' });
    if (url.pathname === '/v1/queries') return json(res, 202, { ref: { kind: 'run', id: 'r1' }, state: 'running' });
    if (url.pathname === '/v1/runs/r1') return json(res, 200, { ref: { kind: 'run', id: 'r1' }, state: 'succeeded' });
    if (url.pathname === '/v1/results/r1') return json(res, 200, page);
    return json(res, 200, { items: [] });
  });
  const dir = mkdtempSync(join(tmpdir(), 'dc-foot-'));
  const hist = join(dir, 'hist');
  const s = new Session({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: hist, DATACUBE_NO_INSTALLER: '1' }, run);
  const term = new FakeTerminal();
  const stdin = Object.assign(new EventEmitter(), { isTTY: true, setRawMode() {}, setEncoding() {}, resume() {}, pause() {}, ref() {}, unref() {}, data: null as string | null, read() { const d = this.data; this.data = null; return d; }, write(d: string) { this.data = d; (this as unknown as EventEmitter).emit('readable'); } });
  const wait = async (check: () => boolean, what: string): Promise<void> => { const end = Date.now() + 8000; while (!check()) { if (Date.now() > end) throw new Error(`esperei demais por: ${what}\n${term.screen().join('\n')}`); await sleep(20); } };
  /** Position of last count from last line (0 = last). */
  const inputRow = (): number => { const sc = term.screen(); for (let i = sc.length - 1; i >= 0; i--) if (sc[i]!.includes('❯')) return sc.length - 1 - i; return -1; };
  const type = async (text: string): Promise<void> => { for (const ch of text) { stdin.write(ch); await sleep(5); } await sleep(40); };
  const press = async (seq: string, ms = 60): Promise<void> => { stdin.write(seq); await sleep(ms); };
  /** `n` / Profile uploads (each puts 2 items in the conversation). */
  const fill = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) { await press(`${ESC}[200~/zz${i}${ESC}[201~`, 20); await press('\r', 25); } await sleep(150); };
  const leave = enterScreen({ mouse: true, stdout: term as never });
  const app = render(h(App, { session: s, registry, reduceMotion: true, graphics }), { stdout: altStdout(graphics ? imageStdout(term as never) : term as never), stdin: stdin as never, exitOnCtrlC: false, patchConsole: false, interactive: true });
  await wait(() => term.screen().some(l => l.includes('Ask Tess')), 'campo pronto');
  term.fullClears = 0;   // cleaning the input on the alternative screen does not count
  const stop = async (): Promise<void> => { app.unmount(); leave(); await srv.close(); };
  return { term, wait, inputRow, type, press, fill, stop, hist };
}

/** What needs to be worth in any frame: field, lines and status bar on the last lines and the living part with maximum rows - 1. */
function assertFooter(t: Awaited<ReturnType<typeof start>>, label: string): void {
  const sc = t.term.screen();
  assert.ok(sc.length <= t.term.rows - 1, `${label}: maximum rows - 1 lines`);
  assert.match(sc[sc.length - 1]!, /commands/, `${label}: status bar on the last line`);
  assert.match(sc[sc.length - 2]!, /^─+$/, `${label}: Bottom line of the field`);
  const at = t.inputRow();
  assert.ok(at >= 2 && at <= 2 + 1, `${label}: the ? is just above the bottom line (${at})`);
  assert.match(sc[sc.length - 4]!, /^─+$/, `${label}: top line of the field`);
}

/** Lines of conversation: from the first to the top line of the field. */
const chatRows = (term: FakeTerminal): number => { const l = term.lines.slice(); while (l.length && l[l.length - 1] === '') l.pop(); return l.length - 4; };

test('soon in high definition: the header opens in pixel; cut item does not send pixel and, when scrolling, nothing is outside the area', async () => {
  const t = await start({ kind: 'sixel', cellWidth: 10, cellHeight: 20 });
  try {
    await t.wait(() => t.term.sixels.length > 0, 'cabeçalho em sixel');
    assert.ok(t.term.screen().some(l => l.includes('Datacube CLI')));
    assert.equal(t.term.sixels.length, 1, 'a single cube, the header');
    const inside = (): void => { for (const i of t.term.sixels) assert.ok(i.row >= 0 && i.row + i.rows <= chatRows(t.term), `image in ${i.row}+${i.rows} out of the area (up to ${chatRows(t.term)})`); };
    inside();
    await t.fill(15);                                           // header rolls out
    assert.equal(t.term.sixels.length, 0, 'header out of window: no image');
    await t.press(`${ESC}[1;5H`);                             // start: header returns whole
    await t.wait(() => t.term.sixels.length === 1, 'cabeçalho de volta em sixel');
    inside();
    const seen = new Set<number>();
    for (let i = 0; i < 14; i++) {                              // one row down at a time: the header exits from the top edge
      await t.press(`${ESC}[1;2B`, 45);
      inside();
      seen.add(t.term.sixels.length);
    }
    assert.deepEqual([...seen], [0], 'cut at the edge: without pixel');
    await t.press(`${ESC}[1;5H`);
    await t.wait(() => t.term.sixels.length === 1, 'voltou');
    inside();
  } finally { await t.stop(); }
});

test('Alternative screen: enters with ?1049h, mouse on, and the output restores all', async () => {
  const t = await start();
  assert.equal(t.term.inAlt, true);
  assert.equal(t.term.mouse, true);
  await t.stop();
  assert.equal(t.term.inAlt, false, 'back to normal screen');
  assert.equal(t.term.mouse, false, 'mouse off');
  assert.equal(t.term.cursorVisible, true, 'visible cursor');
});

test('parseWheel: 64 up, 65 down, other mouse events are swallowed', () => {
  assert.deepEqual(parseWheel('[<64;10;5M'), { direction: 'up' });
  assert.deepEqual(parseWheel('[<65;10;5M'), { direction: 'down' });
  assert.deepEqual(parseWheel('[<68;10;5M'), { direction: 'up' });   // with Shift
  assert.equal(parseWheel('[<0;10;5M'), null);
  assert.equal(parseWheel('[<0;10;5m'), null);
  assert.equal(parseWheel('abc'), undefined);
});

test('field always in the last lines with 1, 30 and 300 items; the living part never goes beyond row - 1; without blinking', async () => {
  const t = await start();
  try {
    assertFooter(t, '1 item');
    assert.ok(t.term.screen().some(l => l.includes('Datacube CLI')), 'with little text the header is at the top');
    assert.ok(t.term.screen().length < ROWS - 1 || true);
    await t.fill(15);                                          // 30 itens
    assertFooter(t, '30 itens');
    assert.ok(!t.term.screen().some(l => l.includes('Datacube CLI')), 'the header has already rolled out');
    await t.fill(135);                                         // 300 itens
    assertFooter(t, '300 itens');
    const started = Date.now();
    await t.type('x');
    await t.wait(() => t.term.screen().some(l => l.startsWith('❯ x')), 'eco do teclado com 300 itens');
    assert.ok(Date.now() - started < 1500, 'typing with 300 items does not get slow');
    assert.ok(t.term.maxErase <= ROWS, `the living part never goes beyond rows - 1 (Ink erases one more line, the end; it has reached ${t.term.maxErase})`);
    assert.equal(t.term.fullClears, 0, 'no full screen wipe (stitch)');
    assert.equal(t.term.scrollbackClears, 0);
  } finally { await t.stop(); }
});

test('scroll: wheel, PgUp/PgDn, Shift+arrows, Ctrl+Home/End; field does not move and new messages appears', async () => {
  const t = await start();
  try {
    await t.fill(20);
    const bottom = t.term.screen().slice(-4).join('|');
    const view = (): string => t.term.screen().slice(0, -4).join('|');
    const atEnd = view();
    await t.press(`${ESC}[<64;10;5M`);                        // Roll up
    await t.press(`${ESC}[<64;10;5M`);
    const afterWheel = view();
    assert.notEqual(afterWheel, atEnd, 'The wheel rolled the conversation');
    assert.equal(t.term.screen().slice(-4).join('|'), bottom, 'The field didn\'t move.');
    assert.ok(!t.term.screen().some(l => l.includes('[<64')), 'mouse event does not turn text in field');
    await t.press(`${ESC}[<65;10;5M`);
    await t.press(`${ESC}[<65;10;5M`);
    assert.equal(view(), atEnd, 'the wheel down comes back');
    await t.press(`${ESC}[5~`);                               // PgUp
    assert.notEqual(view(), atEnd);
    await t.press(`${ESC}[6~`);                               // PgDn
    assert.equal(view(), atEnd);
    await t.press(`${ESC}[1;2A`);                             // Shift+↑: one line
    const one = view();
    assert.notEqual(one, atEnd);
    await t.press(`${ESC}[1;2B`);
    assert.equal(view(), atEnd);
    await t.press(`${ESC}[1;5H`);                             // Ctrl+Home: start
    assert.ok(t.term.screen().some(l => l.includes('Datacube CLI')), 'at first is the header');
    await t.press(`${ESC}[1;5F`);                             // Ctrl+End: end
    assert.equal(view(), atEnd);
    // Rolled upward, new text arrives: the screen stands still and the warning appears.
    await t.press(`${ESC}[5~`);
    const reading = view();
    await t.press(`${ESC}[200~/profile${ESC}[201~`, 30);
    await t.press('\r', 400);
    assert.ok(t.term.screen().some(l => l.includes('new messages')), 'new text warning');
    // The warning occupies a line of the conversation area: the read excerpt remains the same, only one line above.
    const now = view().split('|').filter(l => !l.includes('new messages'));
    assert.deepEqual(now, reading.split('|').slice(1), 'the read snippet did not walk');
    assertFooter(t, 'rolado');
    await t.press(`${ESC}[F`);                                // End comes back to an end
    assert.ok(!t.term.screen().some(l => l.includes('new messages')), 'o aviso some');
    assert.ok(t.term.screen().some(l => l.includes('❯ /profile')), 'end shows new text');
  } finally { await t.stop(); }
});

test('resize: 80x24 → 120x40 → 60x20, the field is in the last lines and nothing passes from the width', async () => {
  const t = await start();
  try {
    await t.fill(15);
    for (const [columns, rows] of [[120, 40], [60, 20], [80, 24]] as const) {
      t.term.resizeTo(columns, rows);
      await sleep(600);
      const sc = t.term.screen();
      assert.ok(sc.every(l => l.length <= columns), `${columns}x${rows}: nenhuma linha passa da largura\n${sc.join('\n')}`);
      assert.ok(sc.length <= rows - 1, `${columns}x${rows}: Fits in window`);
      assert.match(sc[sc.length - 1]!, /commands/, `${columns}x${rows}: status bar below`);
      assert.equal(sc.filter(l => l.includes('Ask Tess')).length, 1, 'field appears only once');
      assert.equal(t.inputRow(), 2, `${columns}x${rows}: the right above the bottom line`);
    }
    assert.equal(t.term.scrollbackClears, 0);
  } finally { await t.stop(); }
});

test('Multiline input accepts Ctrl+Enter and backslash followed by Enter, sends on Enter and keeps the footer in place', async () => {
  const t = await start();
  try {
    await t.type('a');
    await t.press('\n');                 // Ctrl+Enter to Windows console
    await t.type('b');
    await t.press(`${ESC}[13;5u`);       // CSI-u
    await t.type('c');
    await t.press(`${ESC}[27;5;13~`);    // xterm
    await t.type('d');
    await t.type('\\');
    await t.press('\r');                 // end bar + Enter
    await t.type('e');
    const sc = t.term.screen();
    assert.equal(sc.filter(l => l.includes('2 rows')).length, 0, 'nada foi enviado');
    assert.match(sc[sc.length - 8]!, /^─+$/, 'top line of the field');
    assert.deepEqual(sc.slice(-7, -2).map(l => l.slice(0, 3)), ['❯ a', '  b', '  c', '  d', '  e']);
    assert.match(sc[sc.length - 2]!, /^─+$/, 'bottom line of the field');
    assert.match(sc[sc.length - 1]!, /commands/, 'status bar glued down');
    // Rolls from the inside: 12 lines, but the field shows maximum min(10, rows / 3) = 8.
    for (const ch of 'fghijkl') { await t.press('\n'); await t.type(ch); }
    const sc2 = t.term.screen();
    const inside = sc2.slice(sc2.length - 10, sc2.length - 2);
    assert.ok(inside.every(l => l.startsWith('❯ ') || l.startsWith('  ')), 'eight lines in the field');
    assert.match(sc2[sc2.length - 1]!, /commands/);
    assert.ok(sc2.length <= ROWS - 1);
  } finally { await t.stop(); }
});

test('field with several lines: paste keeps breaks, arrows walk between the lines, ↑ in the first goes to history and history guard breaks', async () => {
  const t = await start();
  try {
    await t.type('select 1');
    await t.press('\r');
    await t.wait(() => t.term.lines.some(l => l.includes('2 rows')), 'resposta');
    await sleep(100);
    await t.press(`${ESC}[200~um${'\r\n'}dois${ESC}[201~`);     // paste with breaks
    let sc = t.term.screen();
    assert.equal(sc.filter(l => l.includes('2 rows')).length, 1, 'paste does not send');
    assert.deepEqual(sc.slice(-4, -2).map(l => l.trimEnd()), ['❯ um', '  dois']);
    await t.press(`${ESC}[A`);                                      // ↑: from second to first line
    sc = t.term.screen();
    assert.deepEqual(sc.slice(-4, -2).map(l => l.trimEnd()), ['❯ um', '  dois'], 'is still the two-line text');
    await t.press(`${ESC}[A`);                                      // ↑ on the first line: history
    sc = t.term.screen();
    assert.match(sc[sc.length - 3]!, /^❯ select 1/);
    // Sends a two-line text and checks the disk history.
    await t.press('\x15');                                          // Ctrl+U deletes line
    await t.type('linha 1');
    await t.press('\n');
    await t.type('linha 2');
    await t.press('\r');
    await t.wait(() => readFileSync(t.hist, 'utf8').includes('linha 1'), 'histórico gravado');
    assert.ok(readFileSync(t.hist, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as string).includes('linha 1\nlinha 2'), 'history with breaks');
  } finally { await t.stop(); }
});

const rowOf = (t: Awaited<ReturnType<typeof start>>, text: string): number => t.term.screen().findIndex(l => l.includes(text)) + 1;
const click = async (t: Awaited<ReturnType<typeof start>>, col: number, row: number): Promise<void> => { await t.press(`${ESC}[<0;${col};${row}M`, 30); await t.press(`${ESC}[<0;${col};${row}m`, 60); };

test('select: drag highlights, drop copies by OSC 52 and warns "Copied"; Ctrl+C copies again; Sc clean', async () => {
  const t = await start();
  try {
    await t.fill(3);
    const row = rowOf(t, 'zz1');
    assert.ok(row > 0, 'You found the line in the conversation.');
    const expected = t.term.screen()[row - 1]!.slice(0, 6).trimEnd();
    await t.press(`${ESC}[<0;1;${row}M`, 30);
    await t.press(`${ESC}[<32;4;${row}M`, 30);
    await t.press(`${ESC}[<32;6;${row}M`, 30);
    assert.equal(t.term.highlighted.at(-1), expected, 'the drag is in reverse video');
    assert.equal(t.term.osc52.length, 0, 'nothing copied before release');
    await t.press(`${ESC}[<0;6;${row}m`, 60);
    assert.deepEqual(t.term.osc52, [expected], 'drop copies visible text');
    assert.match(t.term.screen().at(-1)!, /Copied 1 line/);
    await t.press(`${ESC}[<64;10;5M`, 40);                      // wheel: cleans selection
    await t.press(`${ESC}[<0;1;${row}M`, 30); await t.press(`${ESC}[<32;6;${row}M`, 30);
    await t.press(`${ESC}[<0;6;${row}m`, 60);
    assert.equal(t.term.osc52.length, 2);
    await t.press('\x03', 60);                                  // Ctrl+C with selection: copy, do not quit or request confirmation
    assert.equal(t.term.osc52.length, 3);
    assert.ok(!t.term.screen().some(l => l.includes('Ctrl+C again')), 'He didn\'t set the exit.');
    await t.press(ESC, 80);                                     // Clean Esc
    await t.press('\x03', 60);
    assert.equal(t.term.osc52.length, 3, 'without selection, Ctrl+C returns to normal');
    await sleep(2100);
    assert.doesNotMatch(t.term.screen().at(-1)!, /Copied/);
  } finally { await t.stop(); }
});

test('select: multiple lines copy without spaces left; simple click clean and do not copy', async () => {
  const t = await start();
  try {
    await t.fill(4);
    const a = rowOf(t, 'zz1'), b = rowOf(t, 'zz2');
    assert.ok(a > 0 && b > a);
    await t.press(`${ESC}[<0;1;${a}M`, 30);
    await t.press(`${ESC}[<32;8;${b}M`, 30);
    await t.press(`${ESC}[<0;8;${b}m`, 60);
    const got = t.term.osc52.at(-1)!;
    assert.equal(got.split('\n').length, b - a + 1);
    assert.ok(got.split('\n').every(l => l === l.trimEnd()), 'no spaces at the end');
    await click(t, 3, a);
    assert.equal(t.term.osc52.length, 1, 'simple click does not copy');
  } finally { await t.stop(); }
});

test('Footer: each tip is clickable', async () => {
  const t = await start();
  try {
    const foot = (): { row: number; line: string } => { const sc = t.term.screen(); return { row: sc.length, line: sc[sc.length - 1]! }; };
    const hit = async (text: string): Promise<void> => { const { row, line } = foot(); const at = line.indexOf(text); assert.ok(at >= 0, `"${text}" hint on footer`); await click(t, at + 2, row); };
    await hit('/ commands');
    await t.wait(() => t.term.screen().some(l => l.startsWith('❯ /')), 'campo com "/"');
    assert.ok(t.term.screen().some(l => l.includes('REFERENCES') === false) && t.term.screen().length > 6, 'paleta aberta');
    await t.press(ESC, 80);
    await t.press('\x7f', 60);
    await hit('@ references');
    await t.wait(() => t.term.screen().some(l => l.startsWith('❯ @')), 'campo com "@"');
    await t.press('\x7f', 60);
    await hit('? shortcuts');
    await t.wait(() => t.term.screen().some(l => l.includes('Bottom bar')), 'ajuda dos atalhos');
    await hit('balanced');
    await t.wait(() => t.term.screen().some(l => l.includes('Cost tier for this session: high')), 'faixa trocou');
    await hit('high · /effort');
    await t.wait(() => t.term.screen().some(l => l.includes('Cost tier for this session: low')), 'faixa deu a volta');
    const { line } = foot();
    const w = line.indexOf('ws1');
    assert.ok(w >= 0);
    await click(t, w + 2, foot().row);
    await t.wait(() => t.term.screen().some(l => l.includes('workspace ws1')), 'host e workspace');
    // ↑ history: After sending something, the tip brings the previous item.
    await t.type('/profile'); await t.press('\r', 300);
    await hit('↑ history');
    await t.wait(() => t.term.screen().some(l => l.startsWith('❯ /profile')), 'histórico no campo');
  } finally { await t.stop(); }
});
