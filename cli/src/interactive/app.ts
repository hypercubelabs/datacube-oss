import {cliText} from '../strings.ts';
// Interactive mode screen (Ink). Without JSX: the code runs directly by Node (type removal), then the elements exit createElement.
import { writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Text, measureElement, useApp, useInput, usePaste, useStdout } from 'ink';
import type { DOMElement } from 'ink';
import { parseMouse } from './screen.ts';
import { SCREEN, osc52, cellsOf, colOfText } from './selection.ts';
import type { ScreenText } from './selection.ts';
import type { Key } from 'ink';
import type { ResultPage, TypedValue } from '@datacube/sdk';
import type {ResumeItem} from './session.ts';
import {resumeStrings} from './resume-strings.ts';
import {Markdown,CodeBlock} from './markdown.ts';
import type { Command } from '../types.ts';
import { renderTable } from '../output.ts';
import { CLI_VERSION } from '../version.ts';
import { tessStreamStrings } from './strings.ts';
import { installerText } from '../installer/strings.ts';
import {citationQuery,insertCitation,citationStrings} from './citations.ts';
import type {Citation} from './citations.ts';
import { completeHost, findLocalInstallation } from './session.ts';
import { updateNotice } from '../installer/notice.ts';
import { NL, effortWord, modelReport, parseEffort, pickModel, routingLines, routingStrings } from './routing.ts';
import { classifyLine, filterPalette, paletteEntries, paletteQuery, resultCsv, splitArgs } from './input.ts';
import type { PaletteEntry } from './input.ts';
import type { ConnectResult, Session } from './session.ts';
import { openInBrowser } from './browser-login.ts';
import type { TessState } from './tess-raster.ts';
import { GraphicsContext, TessImage, TessSpace } from './tess-image.ts';
import { PIXEL } from './terminal-image.ts';
import type { Graphics } from './terminal-image.ts';
import { ProposalBody, ProposalCard, proposalOptions } from './proposal-card.ts';
import type { ProposalOption } from './proposal-card.ts';
import { proposalRefs, proposalStrings } from '../proposals.ts';
import type { ProposalView } from '../proposals.ts';

const C = { ink: '#EEEEEA', steel: '#9C9EA3', dim: '#6E7076', lime: '#C7FF9F', line: '#2C2E33', tint: '#1E1F23' } as const;
const FRAME_MS = 80;
/** After that, the wait is a long load: the cube becomes the brand's Tesserate. */
const LONG_LOAD_S = 10;
const STOPPED = Symbol('stopped');
const PALETTE_ROWS = 8;
const TABLE_ROWS = 50;

export interface AppProps {
  session: Session;
  registry: readonly Command[];
  reduceMotion: boolean;
  resume?:boolean|undefined;
  /** Actual image (sixel) or reserve in meio-bloco; no value, reserve. */
  graphics?: Graphics | undefined;
}

// --- Items of transcription ------------------------------------------------------------------------

type Item =
  | { id: number; kind: 'header'; state: TessState; status: string; session: HeaderInfo }
  | { id: number; kind: 'input'; text: string }
  | { id: number; kind: 'text'; text: string; tone?: 'dim' | 'error' | 'ok' }
  | { id: number; kind: 'table'; page: ResultPage; ms: number }
  | { id: number; kind: 'tess'; agent: string; answer: string; sql: string | null; ms?: number; notes?: string[] }
  | { id: number; kind: 'proposal'; view: ProposalView; details: boolean };

type NewItem = Item extends infer I ? (I extends Item ? Omit<I, 'id'> : never) : never;

interface HeaderInfo { ready: boolean; profile: string; host?: string | undefined; userName?: string | undefined; workspaceId?: string | undefined; agent?: string | undefined }

/** Opening in Claude Code format: the large cube and three lines next to it (name and version, Tess, user and address). */
function Header({ state, status, info, reduceMotion }: { state: TessState; status: string; info: HeaderInfo; reduceMotion: boolean }): ReactNode {
  const tess = info.ready ? ['Tess', info.agent, info.workspaceId ? `workspace ${info.workspaceId}` : undefined].filter(Boolean).join(' · ') : `Tess · ${status}`;
  const who = [info.userName, info.host].filter(Boolean).join(' · ') || `${cliText.profile}${info.profile}`;
  return h(Box, { flexDirection: 'row', gap: 2, alignItems: 'center', marginTop: 1, paddingLeft: 1 },
    h(TessImage, { state, size: 'large', reduceMotion }),
    h(Box, { flexDirection: 'column' },
      h(Text, null, h(Text, { bold: true }, 'Datacube CLI'), h(Text, { color: C.dim }, ` v${CLI_VERSION}`)),
      h(Text, { color: C.steel, wrap: 'truncate-end' }, tess),
      h(Text, { color: C.steel, wrap: 'truncate-end' }, who)));
}

const cell = (v: TypedValue | undefined): string => {
  if (!v || v.type === 'null') return 'NULL';
  const value = (v as { value?: unknown }).value;
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};
const plural = (n: number, one: string, many: string): string => `${n.toLocaleString(cliText.enUs)} ${n === 1 ? one : many}`;
const seconds = (ms: number): string => `${(ms / 1000).toLocaleString(cliText.enUs, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} s`;

function ResultTable({ page, ms }: { page: ResultPage; ms: number }): ReactNode {
  const rows = page.rows.slice(0, TABLE_ROWS);
  const columns = page.schema.columns.map((c, i) => ({ header: c.name, get: (row: TypedValue[]) => cell(row[i]) }));
  const text = rows.length ? renderTable(rows, columns) : cliText.noRows2;
  const more = page.rows.length - rows.length;
  const extra = page.page.nextCursor ? cliText.moreRowsAreAvailableOnTheServer : '';
  return h(Box, { flexDirection: 'column', paddingLeft: 2 },
    ...text.split('\n').map((l, i) => h(Text, { key: i, wrap: 'truncate-end' }, l)),
    h(Text, { color: C.dim }, `${plural(page.rows.length, cliText.row, cliText.rows)} · ${seconds(ms)}${more > 0 ? `${cliText.showing}${TABLE_ROWS}` : ''}${extra}${cliText.exportCsvSavesAllRows}`));
}

/** Measure how many lines the item occupies on the screen when Static prints it (for the footer to know how much space is left). */
function Printed({ onHeight, children }: { onHeight: (lines: number) => void; children?: ReactNode }): ReactNode {
  const ref = useRef<DOMElement>(null);
  useEffect(() => { if (ref.current) onHeight(measureElement(ref.current).height); }, []);
  return h(Box, { ref, flexDirection: 'column' }, children);
}

/** Estimate (upwards) of the lines of an item not yet measured, so the footer never pushes the screen on the frame in which the item is printed. */
function estimateLines(item: Item, width: number): number {
  const wrapped = (text: string, room: number): number => text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / Math.max(8, room))), 0);
  switch (item.kind) {
    case 'header': return 9;
    case 'input': return 2 + wrapped(item.text, width - 5);
    case 'text': return wrapped(item.text, width - 4);
    case 'table': return item.page.rows.length + 6;
    case 'tess': return 3 + (item.notes?.length ?? 0) + wrapped(item.answer, Math.min(width - 12, 88)) + (item.sql ? 3 + wrapped(item.sql, Math.min(width - 12, 88)) : 0);
    case 'proposal': return 14;
  }
  return 4;
}

/** `image`: Only the last Tess response takes the cube; the previous ones have the empty place, so as not to repeat the drawing. */
function renderItem(item: Item, reduceMotion: boolean, width: number, image = false): ReactNode {
  switch (item.kind) {
    case 'header':
      return h(Box, { key: item.id, marginBottom: 1 }, h(Header, { state: item.state, status: item.status, info: item.session, reduceMotion: true }));
    case 'input':
      // What the person typed in, in a clear track (as in Codex).
      return h(Box, { key: item.id, marginTop: 1, width: Math.max(10, width - 1), backgroundColor: C.tint, paddingX: 1 },
        h(Text, { wrap: 'wrap' }, h(Text, { bold: true }, '❯ '), item.text));
    case 'text':
      return h(Box, { key: item.id, paddingLeft: 2 }, h(Text, { color: item.tone === 'error' ? 'red' : item.tone === 'dim' ? C.dim : item.tone === 'ok' ? C.ink : undefined },
        item.tone === 'ok' ? h(Text, { color: C.lime }, '✓ ') : null, item.text.replace(/\n+$/, '')));
    case 'table':
      return h(Box, { key: item.id, marginTop: 1 }, h(ResultTable, { page: item.page, ms: item.ms }));
    case 'tess':
      return h(Box, { key: item.id, marginTop: 1, paddingLeft: 1, gap: 2, width: Math.min(width - 1, 100) },
        image ? h(TessImage, { state: 'answer', size: 'small', reduceMotion: true }) : h(TessSpace, { size: 'small' }),
        h(Box, { flexDirection: 'column', flexShrink: 1 },
          h(Text, { bold: true }, 'Tess', h(Text, { color: C.dim, bold: false }, `${item.agent==='Tess'?'':` · ${item.agent}`}${item.ms===undefined?'':` · ${seconds(item.ms)}`}`)),
          h(Markdown,{source:item.answer,width:Math.max(16,Math.min(width-12,88))}),
          item.sql ? h(CodeBlock,{source:item.sql,language:'sql',width:Math.max(16,Math.min(width-12,88))}) : null,
          ...(item.notes ?? []).map((note, i) => h(Text, { key: `note${i}`, color: C.dim, wrap: 'truncate-end' }, note))));
    case 'proposal':
      return h(Box, { key: item.id, marginTop: 1, paddingLeft: 1, gap: 2, width: Math.min(width - 1, 100) },
        h(TessSpace, { size: 'small' }),
        h(Box, { flexDirection: 'column', flexShrink: 1 }, h(Text, { color: C.dim }, proposalStrings.title), h(ProposalBody, { view: item.view, details: item.details }),
          h(Text, { color: C.dim, wrap: 'wrap' }, item.view.url)));
  }
  return null;
}

// --- Text entry --------------------------------------------------------------------------------------------------

interface LineState { value: string; cursor: number }

/** Start and end of the line (between breaks) where the cursor is. */
const lineStart = (v: string, c: number): number => (c <= 0 ? 0 : v.lastIndexOf('\n', c - 1) + 1);
const lineEnd = (v: string, c: number): number => { const i = v.indexOf('\n', c); return i < 0 ? v.length : i; };

/** ↑/↓ within the text of several lines, keeping the column; null when already in the first/last line (there is the history). */
function moveVertical(s: LineState, dir: -1 | 1): LineState | null {
  const start = lineStart(s.value, s.cursor), col = s.cursor - start;
  if (dir < 0) {
    if (start === 0) return null;
    const prevStart = lineStart(s.value, start - 1);
    return { ...s, cursor: Math.min(prevStart + col, start - 1) };
  }
  const end = lineEnd(s.value, s.cursor);
  if (end >= s.value.length) return null;
  return { ...s, cursor: Math.min(end + 1 + col, lineEnd(s.value, end + 1)) };
}

/** Keys that jump line: LF (Ctrl+Enter on Windows console, Ctrl+J) arrives as text; CSI-u (Return with Ctrl/Shift) comes in `key`; xterm arrives as echo. */
/** Echo of Enter sequences with modifier that Ink delivers as text (without ESC), so they never enter the field. */
const isNewlineEcho = (input: string): boolean => /^\[27;[25];13~$/.test(input) || /^\[13;[25]u$/.test(input);

function editLine(s: LineState, input: string, key: Key): LineState | null {
  if (key.leftArrow) return { ...s, cursor: Math.max(0, s.cursor - 1) };
  if (key.rightArrow) return { ...s, cursor: Math.min(s.value.length, s.cursor + 1) };
  if (key.home || (key.ctrl && input === 'a')) return { ...s, cursor: lineStart(s.value, s.cursor) };
  if (key.end || (key.ctrl && input === 'e')) return { ...s, cursor: lineEnd(s.value, s.cursor) };
  if (key.ctrl && input === 'u') { const from = lineStart(s.value, s.cursor); return { value: s.value.slice(0, from) + s.value.slice(s.cursor), cursor: from }; }
  if (key.ctrl && input === 'w') {
    const before = s.value.slice(0, s.cursor).replace(/\S+\s*$/, '');
    return { value: before + s.value.slice(s.cursor), cursor: before.length };
  }
  if (key.backspace) {
    if (!s.cursor) return s;
    return { value: s.value.slice(0, s.cursor - 1) + s.value.slice(s.cursor), cursor: s.cursor - 1 };
  }
  if (key.delete) return { value: s.value.slice(0, s.cursor) + s.value.slice(s.cursor + 1), cursor: s.cursor };
  if (key.ctrl || key.meta || key.escape || key.return || key.tab || key.upArrow || key.downArrow || key.pageUp || key.pageDown) return null;
  if (!input || isNewlineEcho(input)) return null;
  const text = input.replace(/\r\n?/g, '\n');
  return { value: s.value.slice(0, s.cursor) + text + s.value.slice(s.cursor), cursor: s.cursor + text.length };
}

/** How many lines the field shows at most: the smallest between 10 and a third of the window. */
export const maxInputLines = (rows: number): number => Math.max(1, Math.min(10, Math.floor(rows / 3)));

/** Terminal window size; Ink does not render again when it changes, then hook listens to `resize`. */
export function useTerminalSize(stdout: NodeJS.WriteStream | undefined): { rows: number; columns: number } {
  const read = (): { rows: number; columns: number } => ({ rows: stdout?.rows || 24, columns: stdout?.columns || 80 });
  const [size, setSize] = useState(read);
  useEffect(() => {
    if (!stdout) return;
    const onResize = (): void => { const next = read(); setSize(old => (old.rows === next.rows && old.columns === next.columns ? old : next)); };
    onResize();
    stdout.on('resize', onResize);
    return () => { stdout.off('resize', onResize); };
  }, [stdout]);
  return size;
}

/** Text box attached below, between two fine lines, with the sign . */
function InputLine({ line, mask, placeholder, width, maxLines = 1 }: { line: LineState; mask?: boolean; placeholder?: string | undefined; width: number; maxLines?: number }): ReactNode {
  const full = Math.max(10, width - 1);
  const room = Math.max(10, full - 3);   // "..and the cursor
  const rule = h(Text, { color: C.line }, '─'.repeat(full));
  const sign = (first: boolean): ReactNode => h(Text, first ? { bold: true } : { dimColor: true }, first ? '❯ ' : '  ');
  /** Line with cursor: window around the cursor, in one line. */
  const cursorBody = (text: string, col: number): ReactNode => {
    const start = Math.max(0, Math.min(col - room + 1, text.length - room + 1));
    const view = text.slice(start, start + room);
    const c = col - start;
    return h(Text, { wrap: 'truncate-end' }, start > 0 ? h(Text, { color: C.dim }, '…') : null, view.slice(start > 0 ? 1 : 0, c), h(Text, { inverse: true }, view[c] ?? ' '), view.slice(c + 1));
  };
  if (!line.value && placeholder) {
    return h(Box, { flexDirection: 'column', width: full }, rule, h(Box, null, sign(true), h(Text, null, h(Text, { inverse: true }, placeholder[0]), h(Text, { color: C.dim }, placeholder.slice(1, room)))), rule);
  }
  if (mask) {
    // Secret: never the text, just a short mark and size (a long token does not break the box). Always one line.
    const body = h(Text, null, '•'.repeat(Math.min(line.value.length, 12)), h(Text, { inverse: true }, ' '),
      line.value ? h(Text, { color: C.dim }, `  ${line.value.length}${cliText.characters}`) : null);
    return h(Box, { flexDirection: 'column', width: full }, rule, h(Box, null, sign(true), body), rule);
  }
  const lines = line.value.split('\n');
  const before = line.value.slice(0, line.cursor).split('\n');
  const cursorLine = before.length - 1, cursorCol = before[cursorLine]!.length;
  const shown = Math.max(1, Math.min(maxLines, lines.length));
  // More lines than the limit: the field rolls from the inside and shows the stretch around the cursor.
  const first = Math.max(0, Math.min(cursorLine - Math.floor(shown / 2), lines.length - shown));
  const rows = lines.slice(first, first + shown).map((text, i) => {
    const index = first + i;
    return h(Box, { key: index }, sign(index === 0),
      index === cursorLine ? cursorBody(text, cursorCol) : h(Text, { wrap: 'truncate-end' }, text.slice(0, room)));
  });
  return h(Box, { flexDirection: 'column', width: full }, rule, ...rows, rule);
}

/** Step with the brightness passing (as in Codex): track of 5 letters that sweeps the text in 2 s. */
export function shimmer(text: string, seconds: number, reduceMotion: boolean): { text: string; color: string }[] {
  if (reduceMotion) return [{ text, color: C.steel }];
  const chars = [...text], padding = 10, period = chars.length + padding * 2;
  const pos = (seconds % 2) / 2 * period, half = 5;
  const base = [0x9C, 0x9E, 0xA3], peak = [0xEE, 0xEE, 0xEA];
  return chars.map((ch, i) => {
    const d = Math.abs(i + padding - pos);
    const k = d <= half ? 0.5 * (1 + Math.cos(Math.PI * d / half)) : 0;
    const color = '#' + base.map((v, j) => Math.round(v + (peak[j]! - v) * k).toString(16).padStart(2, '0')).join('');
    return { text: ch, color };
  });
}

/** Workline: cube thinking (long load testerate), step with brightness, time, "esc to interrupt" and detail. */
function WorkingLine({ label, detail, since, reduceMotion }: { label: string; detail?: string | undefined; since: number; reduceMotion: boolean }): ReactNode {
  const [, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick(n => n + 1), reduceMotion ? 1000 : FRAME_MS); return () => clearInterval(id); }, [reduceMotion]);
  const elapsed = (Date.now() - since) / 1000;
  const text = label.replace(/…$/, '');
  return h(Box, { marginTop: 1, paddingLeft: 1, gap: 2, alignItems: 'center' },
    h(TessImage, { state: elapsed >= LONG_LOAD_S ? 'tesseract' : 'think', size: 'small', reduceMotion }),
    h(Box, { flexDirection: 'column', flexShrink: 1 },
      h(Text, { wrap: 'truncate-end' }, ...shimmer(text, elapsed, reduceMotion).map((s, i) => h(Text, { key: i, bold: true, color: s.color }, s.text)),
        h(Text, { color: C.dim }, ` (${Math.floor(elapsed)}s • esc to interrupt)`)),
      detail ? h(Text, { color: C.dim, wrap: 'truncate-end' }, `  └ ${detail}`) : null));
}

function Palette({ entries, selected }: { entries: PaletteEntry[]; selected: number }): ReactNode {
  if (!entries.length) return h(Box, { paddingLeft: 2 }, h(Text, { color: C.dim }, cliText.noCommandMatchesThisNameEscCloses));
  const start = Math.max(0, Math.min(selected - Math.floor(PALETTE_ROWS / 2), entries.length - PALETTE_ROWS));
  const view = entries.slice(start, start + PALETTE_ROWS);
  const width = Math.min(30, Math.max(...entries.map(e => e.name.length + 1)) + 2);
  // Long name shortens the group and keeps the verb: /notification-destin... list.
  const label = (name: string): string => {
    const full = `/${name}`, room = width - 2;
    if (full.length <= room) return full.padEnd(width);
    const space = full.lastIndexOf(' ');
    const verb = space > 0 ? full.slice(space) : '';
    return `${full.slice(0, Math.max(2, room - verb.length - 1))}…${verb}`.padEnd(width);
  };
  const rows: ReactNode[] = [];
  let lastSection: string | undefined;
  view.forEach((e, i) => {
    const index = start + i;
    if (e.section !== lastSection) {
      rows.push(h(Text, { key: `s${index}`, color: C.dim }, `  ${e.section === 'session' ? cliText.session : 'DATACUBE'}`));
      lastSection = e.section;
    }
    const on = index === selected;
    rows.push(h(Text, { key: index, wrap: 'truncate-end' },
      h(Text, { color: on ? C.lime : undefined }, `${on ? '  ❯ ' : '    '}${label(e.name)}`),
      h(Text, { color: on ? C.ink : C.steel }, e.summary)));
  });
  rows.push(h(Text, { key: 'k', color: C.dim }, `${cliText.selectsTabCompletesEnterRunsEscCloses}${entries.length > PALETTE_ROWS ? ` · ${selected + 1}${cliText.of}${entries.length}` : ''}`));
  return h(Box, { flexDirection: 'column' }, ...rows);
}

// --- Application ------------------------------------------------------------------------------------

type Mode =
  | { kind: 'booting' }
  | { kind: 'prompt' }
  | {kind:'resume';items:ResumeItem[];selected:number}
  | { kind: 'proposal'; views: ProposalView[]; selected: number; option: number; details: boolean }
  | { kind: 'login-method'; choice: LoginMethod; message?: string | undefined }
  | { kind: 'login-host'; method: LoginMethod; message?: string | undefined }
  | { kind: 'login-token'; host: string; message?: string | undefined };
type LoginMethod = 'browser' | 'token';
const METHODS: { method: LoginMethod; label: string; hint: string }[] = [
  { method: 'browser', label: cliText.text1InTheBrowser, hint: cliText.openTheInstallationLoginPageAndReturn },
  { method: 'token', label: cliText.text2PasteAToken, hint: cliText.createdInSettingsTokens },
];

const HELP = [
  cliText.howToUse,
  cliText.openTheCommandListTypeToFilter,
  cliText.selectRunSqlOnTheDefaultPool,
  cliText.textAskTessAQuestion,
  cliText.historyTabCompletesEscClosesTheList,
  cliText.ctrlEnterNewLine,
  cliText.scrollKeys,
  cliText.selectWithShift,
  cliText.footerHelp,
  cliText.ctrlLClearScreenPressCtrlC,
  cliText.scriptCommandsAreUnchangedDatacubeCatalogsList,
].join('\n');

const statusOf = (r: ConnectResult): string =>
  r.status === 'ready' ? cliText.ready : r.status === 'no-profile' ? cliText.noProfileOnThisComputer : r.status === 'unauthorized' ? cliText.tokenRejectedByTheInstallation : r.status === 'busy' ? cliText.installationIsRestartingOrBusy : cliText.installationIsUnreachable;

export function App({ session, registry, reduceMotion,resume,graphics }: AppProps): ReactNode {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { rows, columns: width } = useTerminalSize(stdout);
  const [items, setItems] = useState<Item[]>([]);
  // Height (measure) of each item of the conversation; those that have not yet been measured use the estimate.
  const [heights, setHeights] = useState<Record<number, number>>({});
  // Conversation scroll: lines above the end (0 = following the new text), and if you get new text while the person reads above.
  const [off, setOff] = useState(0);
  // Text selection in conversation (the controller comes from full screen stdout; without it, there is no selection).
  const screenText = (stdout as unknown as Record<symbol, ScreenText | undefined>)[SCREEN];
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressedAt = useRef<{ col: number; row: number } | null>(null);
  const [unseen, setUnseen] = useState(false);
  const [viewH, setViewH] = useState(() => Math.max(1, rows - 1 - 4));
  const viewRef = useRef<DOMElement>(null);
  const clearScreen = (): void => { setItems([]); setHeights({}); setOff(0); setUnseen(false); };
  const [mode, setMode] = useState<Mode>({ kind: 'booting' });
  const [effortText, setEffortWord] = useState(effortWord(session.effort));
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [boot, setBoot] = useState<{ state: TessState; status: string }>({ state: 'think', status: cliText.checkingTheConnection });
  const [line, setLineState] = useState<LineState>({ value: '', cursor: 0 });
  // The line is also in a ref: keys that arrive together (collar, quick typing) edit the younger version, not the last drawing.
  const lineRef = useRef(line);
  const inputRows = mode.kind === 'prompt' ? Math.min(maxInputLines(rows), line.value.split('\n').length) : 1;
  const itemsRef = useRef(items); itemsRef.current = items;
  const setLine = (next: LineState): void => { lineRef.current = next; setLineState(next); };
  const [busy, setBusyState] = useState<string | null>(null);
  // Workline: the current stage, the previous as detail and the beginning (for time).
  const busyRef = useRef<string | null>(null);
  const [busyDetail, setBusyDetail] = useState<string | undefined>(undefined);
  const busySince = useRef(Date.now());
  const setBusy = (label: string | null): void => {
    if (label && !busyRef.current) { busySince.current = Date.now(); setBusyDetail(undefined); }
    else if (label && busyRef.current && label !== busyRef.current) setBusyDetail(busyRef.current.replace(/…$/, ''));
    busyRef.current = label; setBusyState(label);
  };
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  const loginAbort = useRef<AbortController | null>(null);
  const bootAbort = useRef<AbortController | null>(null);
  const stopWaiting = useRef<(() => void) | null>(null);
  /** Installation found on this computer (local port), suggested by login. */
  const localHost = useRef<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [paletteClosed, setPaletteClosed] = useState(false);
  const [exitArmed, setExitArmed] = useState(false);
  const history = useRef<string[]>(session.loadHistory());
  const historyIndex = useRef<number | null>(null);
  const nextId = useRef(1);
  const resumeRequested=useRef(resume===true);

  const entries = useMemo(() => paletteEntries(registry), [registry]);
  const query = mode.kind === 'prompt' && !busy && !paletteClosed ? paletteQuery(line.value, entries) : null;
  const filtered = useMemo(() => (query === null ? [] : filterPalette(entries, query)), [entries, query]);
  const mention=mode.kind==='prompt'&&!busy&&!paletteClosed&&session.connected?citationQuery(line.value,line.cursor):null;
  const mentionKey=mention?JSON.stringify([session.host,session.tenantId,session.subjectId,session.workspaceId,session.profile,line.value,line.cursor]):null;
  const [references,setReferences]=useState<{key:string|null;items:Citation[];loading:boolean;error:boolean}>({key:null,items:[],loading:false,error:false});
  const activeReferences=references.key===mentionKey?references.items:[];
  const referenceSelected=Math.min(selected,Math.max(0,activeReferences.length-1));
  const referenceStart=Math.max(0,Math.min(referenceSelected-3,activeReferences.length-6));
  useEffect(()=>{
    if(!mentionKey||!mention){setReferences({key:null,items:[],loading:false,error:false});return;}
    const controller=new AbortController();
    setReferences({key:mentionKey,items:[],loading:true,error:false});
    const timer=setTimeout(()=>{void session.references(mention.query,controller.signal).then(items=>{if(!controller.signal.aborted)setReferences({key:mentionKey,items,loading:false,error:false});}).catch(()=>{if(!controller.signal.aborted)setReferences({key:mentionKey,items:[],loading:false,error:true});});},200);
    return()=>{clearTimeout(timer);controller.abort();};
  },[mentionKey]);

  const push = (...add: NewItem[]): void => setItems(prev => [...prev, ...add.map(a => ({ ...a, id: nextId.current++ }) as Item)]);
  const info = (): HeaderInfo => ({ ready: session.connected, profile: session.profile, host: session.host, userName: session.userName, workspaceId: session.workspaceId, agent: session.agent?.name });
  const insertNewline = (cur: LineState): void => { setLine({ value: cur.value.slice(0, cur.cursor) + '\n' + cur.value.slice(cur.cursor), cursor: cur.cursor + 1 }); setSelected(0); setPaletteClosed(false); };
  // Resize window: old measurements are no longer valid.
  useEffect(() => { setHeights({}); }, [width]);
  const heightOf = (item: Item): number => heights[item.id] ?? estimateLines(item, width);
  const total = items.reduce((n, item) => n + heightOf(item), 0);
  if (screenText) screenText.chatRows = viewH;
  const maxOff = Math.max(0, total - viewH);
  const scrollBy = (delta: number): void => setOff(o => Math.max(0, Math.min(maxOff, o + delta)));
  const toEnd = (): void => { setOff(0); setUnseen(false); };
  // New text with the person scrolling upwards: the screen is stopped where it reads and the warning appears.
  const seenItems = useRef(0);
  useEffect(() => {
    const added = items.slice(seenItems.current);
    seenItems.current = items.length;
    if (!added.length) return;
    if (off > 0) { setOff(o => o + added.reduce((n, item) => n + estimateLines(item, width), 0)); setUnseen(true); }
  }, [items]);
  useEffect(() => { if (off === 0 && unseen) setUnseen(false); }, [off]);
  // Real conversation area height (change with field, line of work and window).
  useEffect(() => { if (viewRef.current) { const hh = measureElement(viewRef.current).height; if (hh > 0 && hh !== viewH) setViewH(hh); } });
  const reset = (): void => { setLine({ value: '', cursor: 0 }); setSelected(0); setPaletteClosed(false); historyIndex.current = null; };

  // Start: Checks the connection with Tess by spinning; when responding, the top lights up and the box goes to transcription.
  useEffect(() => {
    let alive = true;
    let recheck: ReturnType<typeof setInterval> | undefined;
    void (async () => {
      const started = Date.now();
      // Installation that just went up may take time in the first answer: after 5 seconds, the box says it is waiting.
      const slow = setTimeout(() => { if (alive) setBoot(b => (b.state === 'think' ? { ...b, status: cliText.theInstallationIsTakingLongerToRespond } : b)); }, 5000);
      let result = await session.connect().finally(() => clearTimeout(slow)).catch((e: unknown): ConnectResult => ({ status: 'unreachable', host: session.host ?? '', message: e instanceof Error ? e.message : String(e) }));
      // Installation restarting or off-air: wait to return (every 3 s, up to 5 minutes) instead of showing error; Esc or Ctrl+C interrupts.
      if (alive && (result.status === 'busy' || result.status === 'unreachable')) {
        const abort = new AbortController();
        bootAbort.current = abort;
        setBoot({ state: 'think', status: cliText.datacubeIsRestartingReconnecting });
        result = await session.reconnect(result, abort.signal);
        bootAbort.current = null;
      }
      // At least a full spin, so the conference won't blink.
      const wait = reduceMotion ? 0 : Math.max(0, 1150 - (Date.now() - started));
      await new Promise(r => setTimeout(r, wait));
      if (!alive) return;
      setBoot({ state: result.status === 'ready' ? 'answer' : 'idle', status: statusOf(result) });
      await new Promise(r => setTimeout(r, reduceMotion ? 0 : 1300));
      if (!alive) return;
      push({ kind: 'header', state: result.status === 'ready' ? 'answer' : 'idle', status: statusOf(result), session: info() });
      // New version (CLI or Datacube): the warning is fixed on the footer without delaying the opening.
      void updateNotice(session.env).then(v => { if (alive && v) setUpdateVersion(v); }).catch(() => {});
      // CLI can be open for hours: it checks again every 30 minutes, so the version published in this meio-tempo appears on the footer.
      recheck = setInterval(() => { void updateNotice(session.env).then(v => { if (alive && v) setUpdateVersion(v); }).catch(() => {}); }, 30 * 60_000);
      recheck.unref?.();
      if (result.status === 'ready') {
        setMode({ kind: 'prompt' });
        if(resumeRequested.current){resumeRequested.current=false;void openResume();}
      } else {
        if (result.status !== 'no-profile') push({ kind: 'text', tone: 'error', text: result.message });
        if (result.status === 'busy') { setMode({ kind: 'prompt' }); return; }
        if (result.status === 'no-profile') localHost.current = await findLocalInstallation(session.env);
        if (!alive) return;
        openLogin(result.status !== 'no-profile' ? undefined : localHost.current
          ? `${cliText.noProfileConfiguredFoundAnInstallationOn}${localHost.current}`
          : cliText.noProfileConfiguredConnectTheCliTo);
      }
    })();
    return () => { alive = false; if (recheck) clearInterval(recheck); };
  }, []);

  /** Run something with Tess thinking. Esc stops waiting (the server can finish the order anyway). */
  async function work<T>(label: string, fn: (signal:AbortSignal) => Promise<T>,interrupted?:string): Promise<T | undefined> {
    setBusy(label);
    const controller=new AbortController();
    const stop = new Promise<typeof STOPPED>(resolve => { stopWaiting.current = () => {controller.abort();resolve(STOPPED);}; });
    try {
      const r = await Promise.race([fn(controller.signal), stop]);
      if (r === STOPPED) { push({ kind: 'text', tone: 'dim', text: interrupted??cliText.stoppedWaitingTheInstallationMayStillComplete }); return undefined; }
      return r as T;
    } catch (e) {
      push({ kind: 'text', tone: 'error', text: controller.signal.aborted&&interrupted?interrupted:`${cliText.error}${session.redact(e instanceof Error ? e.message : String(e))}` });
      return undefined;
    } finally { stopWaiting.current = null; setBusy(null); }
  }

  const needConnection = (): boolean => {
    if (session.connected) return true;
    push({ kind: 'text', tone: 'error', text: cliText.notConnectedToTheInstallationUseLogin });
    return false;
  };

  async function openResume():Promise<void>{
    if(!needConnection())return;
    const rows=await work(resumeStrings.loading,signal=>session.recentConversations(signal));
    if(rows)setMode({kind:'resume',items:rows,selected:0});
  }

  async function restoreConversation(selected:ResumeItem):Promise<void>{
    const conversation=await work(resumeStrings.opening,signal=>session.resumeConversation(selected,signal));
    if(!conversation)return;
    setMode({kind:'prompt'});setSelected(0);setPaletteClosed(false);historyIndex.current=null;
    const shown=conversation.messages.slice(-20);
    push({kind:'text',tone:'ok',text:resumeStrings.restored(conversation.title,shown.length)});
    // Restore transcription does not call submit/saveHistory or resend messages.
    for(const message of shown)push({kind:'input',text:session.redact(message.prompt)},{kind:'tess',agent:session.agent?.name??'Tess',answer:session.redact(message.answer),sql:message.sql?session.redact(message.sql):null});
    // Proposals for the messages resumed: reread now; those still waiting for decision open the card.
    const refs=shown.flatMap(message=>proposalRefs(message)).slice(-10);
    if(refs.length){const views=await work(proposalStrings.checking,()=>session.proposals(refs));if(views?.length)showProposals(views);}
  }

  function showProposals(views:ProposalView[]):void{
    setMode({kind:'proposal',views,selected:0,option:0,details:false});
  }

  /** Closes the card leaving the proposal in the transcript; Enter opens the approval screen in the browser. */
  function closeProposals(mode:Extract<Mode,{kind:'proposal'}>,open:boolean):void{
    for(const view of mode.views)push({kind:'proposal',view,details:mode.details&&view===mode.views[mode.selected]});
    const view=mode.views[mode.selected];
    if(open&&view&&view.check!=='unavailable'){
      try{(session.open??openInBrowser)(view.url);}catch{/* without browser: link stays on screen */}
      push({kind:'text',tone:'ok',text:proposalStrings.opened(view.url)});
    }else if(view&&view.check!=='unavailable'&&view.state==='preview')push({kind:'text',tone:'dim',text:proposalStrings.later(view.url)});
    setMode({kind:'prompt'});
  }

  function openLogin(message?: string): void {
    setMode({ kind: 'login-method', choice: 'browser', message });
  }

  function askHost(method: LoginMethod, message?: string): void {
    const host = session.host || localHost.current || '';
    setMode({ kind: 'login-host', method, message });
    setLine({ value: host, cursor: host.length });
  }

  const loggedIn = (r: ConnectResult): boolean => {
    if (r.status !== 'ready') return false;
    push({ kind: 'header', state: 'answer', status: cliText.ready, session: info() });
    push({ kind: 'text', tone: 'ok', text: `${cliText.signedInAs}${r.userName}${cliText.profile5}${session.profile}${cliText.savedTo}${session.configFile}` });
    setMode({ kind: 'prompt' });
    if(resumeRequested.current){resumeRequested.current=false;void openResume();}
    return true;
  };

  async function browserSubmit(host: string): Promise<void> {
    const abort = new AbortController();
    loginAbort.current = abort;
    const r = await work(cliText.waitingForBrowserSignIn, () => session.loginBrowser(host, {
      signal: abort.signal,
      open: url => { setLoginUrl(url); (session.open ?? openInBrowser)(url); },
    }));
    loginAbort.current = null;
    setLoginUrl(null);
    if (r && loggedIn(r)) return;
    setMode({ kind: 'login-method', choice: 'browser', message: r && r.status !== 'ready' ? `${statusOf(r)}${'message' in r ? `: ${r.message}` : ''}` : undefined });
  }

  async function slash(text: string): Promise<void> {
    let argv: string[];
    try { argv = splitArgs(text); } catch (e) { push({ kind: 'text', tone: 'error', text: `${cliText.error}${(e as Error).message}` }); return; }
    const [name, ...rest] = argv;
    switch (name) {
      case undefined: push({ kind: 'text', tone: 'dim', text: HELP }); return;
      case 'help': push({ kind: 'text', text: HELP }); return;
      case 'exit': case 'quit': exit(); return;
      case 'clear': clearScreen(); return;
      case 'login': case 'configure': openLogin(); return;
      case 'logout':
        session.logout();
        push({ kind: 'text', tone: 'dim', text: cliText.signedOutOfThisTerminalSessionThe });
        return;
      case 'profile': {
        if (!rest[0]) {
          const names = session.profiles();
          push({ kind: 'text', text: names.length ? `${cliText.profiles}${names.map(n => (n === session.profile ? `${n}${cliText.current}` : n)).join(', ')}${cliText.useProfileNameToSwitch}` : cliText.noSavedProfileUseLogin });
          return;
        }
        session.profile = rest[0];
        const r = await work(cliText.checkingTheProfile, () => session.connect());
        if (!r) return;
        if (r.status === 'ready') push({ kind: 'text', tone: 'ok', text: `${cliText.profile6}${session.profile}: ${r.userName}${cliText.at}${r.host}` });
        else push({ kind: 'text', tone: 'error', text: `${cliText.profile6}${session.profile}: ${statusOf(r)}${'message' in r ? ` (${r.message})` : ''}` });
        return;
      }
      case 'agent': {
        if (!needConnection()) return;
        if (!rest[0]) {
          const agents = await work(cliText.listingTessAgents, () => session.tessAgents());
          if (!agents) return;
          push({ kind: 'text', text: agents.length ? `${agents.map(a => `${a.ref.id === session.agent?.id ? '❯' : ' '} ${a.ref.id}  ${(a.definition as { name?: string } | null)?.name ?? ''}`).join('\n')}${cliText.useAgentIdToSelectAnAgent}` : cliText.noTessAgentIsAvailableInThis });
          return;
        }
        const chosen = await work(cliText.openingTheAgent, () => session.chooseAgent(rest[0]!));
        if (chosen) push({ kind: 'text', tone: 'ok', text: `${cliText.questionsWillGoTo}${chosen.name}.` });
        return;
      }
      case 'effort': {
        const effort = parseEffort(rest[0]);
        if (!rest[0] || !effort || rest.length > 1) { push({ kind: 'text', tone: rest[0] ? 'error' : 'dim', text: `${routingStrings.effortHelp}${rest[0] ? '' : ` ${routingStrings.effortSet(effortWord(session.effort))}`}` }); return; }
        session.effort = effort; setEffortWord(effortWord(effort));
        push({ kind: 'text', tone: 'ok', text: routingStrings.effortSet(effortWord(effort)) });
        return;
      }
      case 'model': {
        if (!needConnection()) return;
        const choice = await work(cliText.checkingTheProfile, () => session.routingChoice());
        if (!choice) { push({ kind: 'text', tone: 'error', text: routingStrings.unavailable }); return; }
        if (!rest[0]) { push({ kind: 'text', text: modelReport(choice, session.model).join(NL) }); return; }
        if (!choice.allow) { push({ kind: 'text', tone: 'dim', text: routingStrings.adminSet }); session.model = undefined; return; }
        if (['auto', 'default'].includes(rest[0].toLowerCase())) { session.model = undefined; push({ kind: 'text', tone: 'ok', text: routingStrings.sessionAuto }); return; }
        const picked = pickModel(choice, rest.join(' '));
        if (!picked.model) { push({ kind: 'text', tone: 'error', text: picked.error ?? routingStrings.usage }); return; }
        session.model = picked.model.id;
        push({ kind: 'text', tone: 'ok', text: routingStrings.sessionModel(picked.model.name) });
        return;
      }
      case 'resume': {await openResume();return;}
      case 'export': {
        if (rest[0] !== 'csv') { push({ kind: 'text', tone: 'error', text: cliText.useExportCsvFile }); return; }
        if (!session.lastResult) { push({ kind: 'text', tone: 'error', text: cliText.noResultToSaveRunAQuery }); return; }
        const file = resolvePath(rest[1] ?? `${cliText.result}${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`);
        try {
          writeFileSync(file, resultCsv(session.lastResult));
          push({ kind: 'text', tone: 'ok', text: `${plural(session.lastResult.rows.length, cliText.rowSaved, cliText.rowsSaved)}${cliText.at}${file}` });
        } catch (e) { push({ kind: 'text', tone: 'error', text: `${cliText.error}${(e as Error).message}` }); }
        return;
      }
    }
    // Any other: CLI log command, along the same path as binary.
    const out = await work(`${cliText.runningDatacube}${argv.join(' ')}…`, () => session.runCommand(argv));
    if (!out) return;
    if (out.stdout.trim()) push({ kind: 'text', text: out.stdout });
    if (out.stderr.trim()) push({ kind: 'text', tone: out.code ? 'error' : 'dim', text: out.stderr });
    if (!out.stdout.trim() && !out.stderr.trim()) push({ kind: 'text', tone: 'dim', text: out.code ? cliText.finishedWithAnError : cliText.done });
  }

  async function submit(raw: string): Promise<void> {
    const kind = classifyLine(raw);
    if (kind.kind === 'empty') return;
    history.current = [...history.current.filter(l => l !== raw.trim()), raw.trim()];
    session.saveHistory(raw.trim());
    push({ kind: 'input', text: raw.trim() });
    if (kind.kind === 'slash') return slash(kind.text);
    if (!needConnection()) return;
    if (kind.kind === 'sql') {
      const r = await work(cliText.runningOnTheDefaultPool, () => session.runSql(kind.sql));
      if (r) push({ kind: 'table', page: r.page, ms: r.ms });
      return;
    }
    const started = Date.now();
    const r = await work(tessStreamStrings.starting, signal => session.askTess(kind.prompt,{signal,onProgress:stage=>{if(!signal.aborted)setBusy(tessStreamStrings[stage]);},onReconnect:()=>{if(!signal.aborted)setBusy(cliText.reconnectingWaitingForDatacube);}}),tessStreamStrings.interrupted);
    if (r) { push({ kind: 'tess', agent: r.agentName, answer: r.answer, sql: r.sql, ms: Date.now() - started, notes: routingLines(r.routing) }); if (r.proposals.length) showProposals(r.proposals); }
  }

  async function loginSubmit(host: string, token: string): Promise<void> {
    const r = await work(`${cliText.checkingTheTokenAt}${host}…`, () => session.login(host, token));
    if (!r) { setMode({ kind: 'login-token', host }); return; }
    if (!loggedIn(r)) setMode({ kind: 'login-token', host, message: `${statusOf(r)}${'message' in r ? `: ${r.message}` : ''}` });
  }

  // Paste (Ctrl+V, right button): Enter as text, in a single line; never fire Enter.
  usePaste(text => {
    if (mode.kind === 'booting' || mode.kind === 'login-method') return;
    const cur = lineRef.current, flat = text.replace(/\r\n?|\n/g, ' ').replace(/[\x00-\x1f\x7f]/g, '');
    // In the main field line breaks stay (without sending); host and token are of one line.
    const clean = mode.kind === 'prompt' ? text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '') : flat;
    if (mode.kind === 'login-token' || mode.kind === 'login-host') {
      const v = mode.kind === 'login-token' ? clean.trim() : clean;
      setLine({ value: cur.value.slice(0, cur.cursor) + v + cur.value.slice(cur.cursor), cursor: cur.cursor + v.length });
      return;
    }
    setLine({ value: cur.value.slice(0, cur.cursor) + clean + cur.value.slice(cur.cursor), cursor: cur.cursor + clean.length });
    setSelected(0);
  });

  const stepHistory = (dir: -1 | 1): void => {
    const list = history.current;
    if (!list.length) return;
    let i = historyIndex.current ?? list.length;
    i = dir < 0 ? Math.max(0, i - 1) : i + 1;
    if (i >= list.length) { historyIndex.current = null; setLine({ value: '', cursor: 0 }); return; }
    historyIndex.current = i;
    setLine({ value: list[i]!, cursor: list[i]!.length });
  };

  // Copy the selected text (OSC 52) and notify in the status bar for 2 s.
  const copySelection = (): void => {
    if (!screenText) return;
    const text = screenText.text(), n = screenText.lineCount();
    if (!text) { screenText.clear(); return; }
    stdout.write(osc52(text));
    setCopied(`Copied ${n} line${n === 1 ? '' : 's'}`);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(null), 2000);
  };

  // Footer tips: each is a button. The position comes from the text of the last frame, so it's worth what's drawn.
  const footerAction = (id: string): void => {
    const cur = lineRef.current;
    if (id === 'commands') { if (!cur.value) { setLine({ value: '/', cursor: 1 }); setSelected(0); setPaletteClosed(false); } return; }
    if (id === 'references') {
      const before = cur.value.slice(0, cur.cursor), lead = before === '' || /\s$/.test(before) ? '' : ' ';
      setLine({ value: before + lead + '@' + cur.value.slice(cur.cursor), cursor: before.length + lead.length + 1 }); setSelected(0); setPaletteClosed(false); return;
    }
    if (id === 'history') { stepHistory(-1); return; }
    if (id === 'shortcuts') { push({ kind: 'text', tone: 'dim', text: HELP }); return; }
    if (id === 'effort') {
      const order = ['low', 'auto', 'high'] as const;
      const next = order[(order.indexOf(session.effort as 'low') + 1) % order.length]!;
      session.effort = next; setEffortWord(effortWord(next));
      push({ kind: 'text', tone: 'ok', text: routingStrings.effortSet(effortWord(next)) });
      return;
    }
    if (id === 'where') push({ kind: 'text', tone: 'dim', text: session.connected ? `Host ${session.host} · workspace ${session.workspaceId}` : cliText.notConnected });
  };
  const footerHit = (col: number, row: number): string | null => {
    const line = screenText?.plain[row - 1];
    if (!screenText || line === undefined || screenText.inChat(row)) return null;
    const targets: [string, string][] = [['commands', '/ commands'], ['references', '@ references'], ['history', '↑ history'], ['shortcuts', '? shortcuts'], ['effort', routingStrings.effortFooter(effortText)]];
    const here = session.connected ? [session.agent?.name, session.workspaceId].filter(Boolean).join(' · ') || session.profile : cliText.notConnected;
    if (here) targets.push(['where', here]);
    for (const [id, text] of targets) {
      const at = colOfText(line, text);
      if (at < 0) continue;
      const width = cellsOf(text).reduce((n, c) => n + c.w, 0);
      if (col - 1 >= at && col - 1 < at + width) return id;
    }
    return null;
  };

  const onMouse = (ev: NonNullable<ReturnType<typeof parseMouse>>): void => {
    if (ev.type === 'wheel') { screenText?.clear(); scrollBy(ev.direction === 'up' ? 3 : -3); return; }
    if (!screenText || ev.type === 'other') return;
    if (ev.type === 'press') {
      pressedAt.current = { col: ev.col, row: ev.row };
      if (screenText.inChat(ev.row)) screenText.begin({ col: ev.col, row: ev.row }); else screenText.clear();
      return;
    }
    if (ev.type === 'drag') { if (screenText.selecting()) screenText.extend({ col: ev.col, row: ev.row }); return; }
    const down = pressedAt.current; pressedAt.current = null;
    if (screenText.selecting()) {
      screenText.extend({ col: ev.col, row: ev.row });
      if (screenText.hasSelection()) copySelection(); else screenText.clear();
      return;
    }
    if (down && down.col === ev.col && down.row === ev.row && mode.kind === 'prompt') {
      const id = footerHit(ev.col, ev.row);
      if (id) footerAction(id);
    }
  };

  useInput((input, key) => {
    const cur = lineRef.current;
    // Quit: Ctrl+C clears the line; empty line asks for confirmation; Ctrl+D exits with empty line.
    if (bootAbort.current && (key.escape || (key.ctrl && input === 'c'))) { bootAbort.current.abort(); return; }
    if (key.ctrl && input === 'c' && screenText?.hasSelection()) { copySelection(); return; }
    if (key.escape && screenText?.hasSelection()) { screenText.clear(); return; }
    if (key.ctrl && input === 'c') {
      if (busy) return;
      if (cur.value && mode.kind === 'prompt') { reset(); return; }
      if (exitArmed || mode.kind !== 'prompt') { exit(); return; }
      setExitArmed(true);
      setTimeout(() => setExitArmed(false), 2000);
      return;
    }
    if (key.ctrl && input === 'd' && !cur.value) { exit(); return; }
    if (key.ctrl && input === 'l') { clearScreen(); return; }
    if (mode.kind === 'booting') return;
    // Mouse: the wheel rolls the conversation; any other mouse event is swallowed (never turns text in the field).
    const mouse = parseMouse(input);
    if (mouse !== undefined) { onMouse(mouse); return; }
    if ((key.pageUp || key.pageDown || (key.ctrl && (key.home || key.end)) || (key.shift && (key.upArrow || key.downArrow))) && screenText?.selecting()) screenText.clear();
    if (key.pageUp) { scrollBy(Math.max(1, viewH - 1)); return; }
    if (key.pageDown) { scrollBy(-Math.max(1, viewH - 1)); return; }
    if (key.ctrl && key.home) { setOff(maxOff); return; }
    if (key.ctrl && key.end) { toEnd(); return; }
    if (key.end && off > 0) { toEnd(); return; }
    if (key.shift && key.upArrow) { scrollBy(1); return; }
    if (key.shift && key.downArrow) { scrollBy(-1); return; }
    setExitArmed(false);
    // While something is spinning, you can type in the next line; Enter waits to finish.
    if (busy) {
      if (key.escape && loginAbort.current) { loginAbort.current.abort(); return; }
      if (key.escape && stopWaiting.current) { stopWaiting.current(); return; }
      const next = key.return ? null : editLine(cur, input, key);
      if (next) setLine(next);
      return;
    }

    if(mode.kind==='proposal'){
      // Select numbered (such as Codex approval): ↑↓ choose, Enter confirms, numbers and shortcuts go straight.
      const many=mode.views.length>1,view=mode.views[mode.selected],options=proposalOptions(view);
      const run=(id:ProposalOption):void=>{
        if(id==='open'){closeProposals(mode,true);return;}
        if(id==='details'){setMode({...mode,details:!mode.details});return;}
        closeProposals(mode,false);
      };
      if(key.escape){closeProposals(mode,false);return;}
      if(many&&key.leftArrow){setMode({...mode,selected:Math.max(0,mode.selected-1),option:0,details:false});return;}
      if(many&&key.rightArrow){setMode({...mode,selected:Math.min(mode.views.length-1,mode.selected+1),option:0,details:false});return;}
      if(key.upArrow){setMode({...mode,option:Math.max(0,mode.option-1)});return;}
      if(key.downArrow){setMode({...mode,option:Math.min(options.length-1,mode.option+1)});return;}
      if(input==='d'&&options.includes('details')){run('details');return;}
      const n=Number(input);
      if(Number.isInteger(n)&&n>=1&&n<=options.length){run(options[n-1]!);return;}
      if(key.return){run(options[Math.min(mode.option,options.length-1)]!);return;}
      return;
    }
    if(mode.kind==='resume'){
      if(key.escape){setMode({kind:'prompt'});return;}
      if(key.upArrow){setMode({...mode,selected:Math.max(0,mode.selected-1)});return;}
      if(key.downArrow){setMode({...mode,selected:Math.min(Math.max(0,mode.items.length-1),mode.selected+1)});return;}
      if(key.return){const selected=mode.items[mode.selected];if(selected)void restoreConversation(selected);return;}
      return;
    }
    if (mode.kind === 'login-method') {
      const pick = (method: LoginMethod): void => askHost(method);
      if (key.escape) { setMode({ kind: 'prompt' }); if (!session.connected) push({ kind: 'text', tone: 'dim', text: cliText.loginCancelledUseLoginWhenYouWant }); return; }
      if (key.upArrow || key.downArrow || key.tab) { setMode({ ...mode, choice: mode.choice === 'browser' ? 'token' : 'browser' }); return; }
      if (input === '1') return pick('browser');
      if (input === '2') return pick('token');
      if (key.return) return pick(mode.choice);
      return;
    }

    if (mode.kind === 'login-host' || mode.kind === 'login-token') {
      if (key.escape) {
        reset();
        setMode({ kind: 'prompt' });
        if (!session.connected) push({ kind: 'text', tone: 'dim', text: cliText.loginCancelledUseLoginWhenYouWant });
        return;
      }
      if (key.return) {
        const raw = cur.value.trim();
        if (!raw) return;
        reset();
        if (mode.kind === 'login-host') {
          const value = completeHost(raw);
          if (!value) { setMode({ ...mode, message: cliText.invalidAddressExamplesDatacubeExampleComHttp }); setLine({ value: raw, cursor: raw.length }); return; }
          if (mode.method === 'browser') void browserSubmit(value);
          else setMode({ kind: 'login-token', host: value });
        } else void loginSubmit(mode.host, raw);
        return;
      }
      const next = editLine(cur, input, key);
      if (next) setLine(next);
      return;
    }

    const referenceQuery=!paletteClosed&&session.connected?citationQuery(cur.value,cur.cursor):null;
    if(referenceQuery){
      const currentKey=JSON.stringify([session.host,session.tenantId,session.subjectId,session.workspaceId,session.profile,cur.value,cur.cursor]);
      const currentReferences=references.key===currentKey?references.items:[];
      if(key.escape){setPaletteClosed(true);return;}
      if(key.upArrow){setSelected(s=>Math.max(0,s-1));return;}
      if(key.downArrow){setSelected(s=>Math.min(Math.max(0,currentReferences.length-1),s+1));return;}
      if(key.tab||key.return){
        const picked=currentReferences[Math.min(selected,currentReferences.length-1)];
        if(picked){
          const snapshot={...cur};
          void work(citationStrings.checking,signal=>session.confirmReference(referenceQuery.query,picked,signal)).then(current=>{
            if(current&&lineRef.current.value===snapshot.value&&lineRef.current.cursor===snapshot.cursor){setLine(insertCitation(snapshot.value,referenceQuery,current));setSelected(0);setPaletteClosed(false);}
          });
        }
        return;
      }
    }
    // Open palette: arrow keys choose, full Tab, Enter wheel (or complete if the command asks argument).
    const q = mode.kind === 'prompt' && !paletteClosed ? paletteQuery(cur.value, entries) : null;
    const list = q === null ? [] : filterPalette(entries, q);
    if (q !== null) {
      if (key.escape) { setPaletteClosed(true); return; }
      if (key.upArrow) { setSelected(s => Math.max(0, s - 1)); return; }
      if (key.downArrow) { setSelected(s => Math.min(list.length - 1, s + 1)); return; }
      const pick = list[Math.min(selected, list.length - 1)];
      if (key.tab && pick) { const v = `/${pick.name} `; setLine({ value: v, cursor: v.length }); setSelected(0); return; }
      if (key.return && pick) {
        const typed = cur.value.slice(1).trim();
        if (pick.needsArgs && typed !== pick.name) { const v = `/${pick.name} `; setLine({ value: v, cursor: v.length }); setSelected(0); return; }
        const raw = typed.startsWith(pick.name) ? cur.value : `/${pick.name}`;
        reset();
        void submit(raw);
        return;
      }
    }

    // Ctrl+Enter / Shift+Enter (CSI-u and xterm) and "\" before Enter jump line; Enter itself sends.
    if (mode.kind === 'prompt' && ((key.return && (key.ctrl || key.shift)) || isNewlineEcho(input))) { insertNewline(cur); return; }
    if (key.return && mode.kind === 'prompt' && cur.value[cur.cursor - 1] === '\\') { setLine({ value: cur.value.slice(0, cur.cursor - 1) + '\n' + cur.value.slice(cur.cursor), cursor: cur.cursor }); setSelected(0); return; }
    if (key.return) { const raw = cur.value; reset(); void submit(raw); return; }
    // "?" with the empty line shows the shortcuts (like in Codex).
    if (input === '?' && !cur.value && !key.ctrl && !key.meta) { push({ kind: 'text', tone: 'dim', text: HELP }); return; }
    if (key.upArrow || key.downArrow) {
      // Text of several lines: arrows walk between lines; in the first (↑) or the last (↓) is worth the history.
      const moved = mode.kind === 'prompt' ? moveVertical(cur, key.upArrow ? -1 : 1) : null;
      if (moved) { setLine(moved); return; }
      stepHistory(key.upArrow ? -1 : 1);
      return;
    }
    if (mode.kind !== 'prompt' && /[\r\n]/.test(input)) return;   // host and token: one line only
    const next = editLine(cur, input, key);
    if (next) { setLine(next); setSelected(0); if (next.value !== cur.value) setPaletteClosed(false); }
  });

  const where = session.connected ? [session.agent?.name, session.workspaceId].filter(Boolean).join(' · ') || session.profile : cliText.notConnected;
  const footer = h(Box, { width: Math.max(10, width - 1), justifyContent: 'space-between' },
    h(Text, { color: exitArmed || copied ? C.ink : C.dim, wrap: 'truncate-end' }, exitArmed ? cliText.pressCtrlCAgainToExit : copied ?? citationStrings.footer),
    h(Box, { flexShrink: 1 },
      updateVersion ? h(Box, { flexShrink: 0 }, h(Text, { color: C.lime, wrap: 'truncate-end' }, `${installerText.updateAvailable(updateVersion)}  `)) : null,
      h(Text, { color: C.dim, wrap: 'truncate-end' }, `${routingStrings.effortFooter(effortText)}  ${where} `)));

  let live: ReactNode;
  if (mode.kind === 'booting') {
    live = h(Header, { state: boot.state, status: boot.status, info: info(), reduceMotion });
  }else if(mode.kind==='proposal'){
    live=h(ProposalCard,{views:mode.views,selected:mode.selected,option:mode.option,details:mode.details,width,cube:h(TessImage,{state:'approve',size:'small',reduceMotion})});
  }else if(mode.kind==='resume'){
    const start=Math.max(0,Math.min(mode.selected-3,mode.items.length-6));
    live=h(Box,{flexDirection:'column',paddingLeft:2,marginTop:1},
      h(Text,{color:C.dim},resumeStrings.title),
      ...(mode.items.length?mode.items.slice(start,start+6).map((item,index)=>h(Text,{key:item.id,color:start+index===mode.selected?C.lime:C.steel,wrap:'truncate-end'},`${start+index===mode.selected?'❯':' '} ${item.title} · ${item.agentName} · ${item.updatedAt}`)):[h(Text,{key:'empty',color:C.dim},resumeStrings.empty)]),
      h(Text,{color:C.dim},resumeStrings.hint));
  } else if (mode.kind === 'login-method') {
    live = h(Box, { flexDirection: 'column', marginTop: 1 },
      mode.message ? h(Text, { color: C.steel }, `  ${mode.message}`) : null,
      h(Text, null, cliText.howWouldYouLikeToSignIn),
      ...METHODS.map(m => {
        const on = m.method === mode.choice;
        return h(Text, { key: m.method }, h(Text, { color: on ? C.lime : undefined }, `${on ? '  ❯ ' : '    '}${m.label.padEnd(22)}`), h(Text, { color: C.steel }, m.hint));
      }),
      h(Text, { color: C.dim }, cliText.selectsEnterConfirmsEscExits));
  } else if (busy && loginUrl) {
    live = h(Box, { flexDirection: 'column', paddingLeft: 2 },
      h(Text, { color: C.steel }, cliText.openedTheInstallationLoginPageInYour),
      h(Text, { bold: true }, loginUrl),
      h(Text, { color: C.dim }, cliText.escCancels));
  } else if (mode.kind === 'login-host' || mode.kind === 'login-token') {
    const host = mode.kind === 'login-token' ? mode.host : undefined;
    live = h(Box, { flexDirection: 'column', marginTop: 1 },
      mode.message ? h(Text, { color: C.steel }, `  ${mode.message}`) : null,
      host ? h(Text, null, cliText.address, h(Text, { bold: true }, host)) : h(Text, null, cliText.installationAddress, h(Text, { color: C.dim }, cliText.onThisComputerInYourCompanyOr)),
      host ? h(Text, null, cliText.personalTokenCreateInSettingsTokensHidden) : null,
      h(InputLine, { line, mask: Boolean(host), width }),
      busy ? null : h(Text, { color: C.dim }, cliText.enterConfirmsEscCancels));
  } else {
    // InputLine already has the horizontal line on top and below.
    live = h(Box, { flexDirection: 'column' },
      h(InputLine, { line, width, maxLines: maxInputLines(rows), placeholder: !line.value ? cliText.askTessRunSqlOrType : undefined }),
      query !== null ? h(Palette, { entries: filtered, selected: Math.min(selected, Math.max(0, filtered.length - 1)) }) : mention
        ? h(Box,{flexDirection:'column',paddingLeft:2},
          h(Text,{color:C.dim},citationStrings.title),
          ...(activeReferences.length?activeReferences.slice(referenceStart,referenceStart+6).map((item,index)=>h(Text,{key:item.kind+item.resource.id,color:referenceStart+index===referenceSelected?C.lime:C.steel,wrap:'truncate-end'},`${referenceStart+index===referenceSelected?'❯':' '} ${item.kind} · ${item.title}`))
            :[h(Text,{key:'status',color:C.dim},references.key!==mentionKey||references.loading?citationStrings.loading:references.error?citationStrings.error:citationStrings.empty)]),
          h(Text,{color:C.dim},citationStrings.hint))
        : footer);
  }

  // Full screen: The conversation rolls inside the top area; the field, the line of work and the status bar are always below.
  // Only items near the window are drawn (an additional half-screen margin); the rest enter by measured or estimated height.
  const margin = Math.ceil(rows / 2);
  // Little text: it is just below the header, with empty space up to the footer; much text: glue at the end (or where the scroll stopped).
  const short = total <= viewH && off === 0;
  // Real image (sixel) only in INTEIRO item within the visible area; the cut on the edge is with meio-bloco, which Ink cuts along with the text.
  const sharp = new Set<number>();
  const visible: Item[] = [];
  let below = 0, distance = 0, gap = 0, started = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!, height = heightOf(item), top = distance + height;
    if (!started && top <= off - margin) { distance = top; gap = top; continue; }
    if (distance >= off + rows + margin) break;
    started = true;
    if (short || (distance >= off && top <= off + viewH)) sharp.add(item.id);
    visible.unshift(item); distance = top;
  }
  below = gap - off;
  const lastTess = items[items.length - 1]?.kind === 'tess' ? items[items.length - 1] : undefined;
  const sixelInScroll: Graphics = graphics?.kind === 'sixel' ? { ...graphics, stable: true } : PIXEL;
  const scroller = h(Box, { ref: viewRef, flexGrow: 1, flexShrink: 1, flexDirection: 'column', justifyContent: short ? 'flex-start' : 'flex-end', overflow: 'hidden' },
      h(Box, { flexDirection: 'column', flexShrink: 0, marginBottom: short ? 0 : below },
        ...visible.map(item => h(GraphicsContext.Provider, { key: item.id, value: sharp.has(item.id) ? sixelInScroll : PIXEL },
          h(Printed, { onHeight: n => setHeights(m => (m[item.id] === n ? m : { ...m, [item.id]: n })) },
            renderItem(item, reduceMotion, width, item === lastTess && mode.kind !== 'proposal'))))));
  const bottom = h(Box, { flexDirection: 'column', flexShrink: 0 },
    unseen ? h(Text, { color: C.lime, wrap: 'truncate-end' }, `  ${cliText.newMessagesEnd}`) : null,
    busy && !loginUrl ? h(WorkingLine, { key: 'working', label: busy, detail: busyDetail, since: busySince.current, reduceMotion }) : null,
    live);
  // Height is rows - 1: with the entire window Ink would clean the screen with each frame.
  return h(GraphicsContext.Provider, { value: graphics ?? PIXEL },
    h(Box, { flexDirection: 'column', height: Math.max(3, rows - 1), width: Math.max(10, width), overflow: 'hidden' },
      mode.kind === 'booting' ? live : [h(Box, { key: 'chat', flexDirection: 'column', flexGrow: 1, flexShrink: 1 }, scroller), h(Box, { key: 'bottom', flexDirection: 'column', flexShrink: 0 }, bottom)]));
}
