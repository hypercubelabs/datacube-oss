import {cliText} from '../strings.ts';
// Screenless interactive mode parts: what to do with the typed line, the "/" palette and the CSV of the last result.
import type { Command } from '../types.ts';
import { routingStrings } from './routing.ts';

export type LineKind = { kind: 'empty' } | { kind: 'slash'; text: string } | { kind: 'sql'; sql: string } | { kind: 'tess'; prompt: string };

const SQL_START = /^(select|with|show|describe|desc|explain|values|from)\b/i;

/** "/..." is command; line starting as SQL runs as query; the rest is question for Tess. */
export function classifyLine(line: string): LineKind {
  const text = line.trim();
  if (!text) return { kind: 'empty' };
  if (text.startsWith('/')) return { kind: 'slash', text: text.slice(1).trim() };
  if (SQL_START.test(text)) return { kind: 'sql', sql: text.replace(/;\s*$/, '') };
  return { kind: 'tess', prompt: text };
}

/** Separate arguments as a simple shell: single and double quotes group, inverted bar escapes within double quotes. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = '', quote: '"' | "'" | null = null, has = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < text.length) cur += text[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; has = true; }
    else if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; }
    else cur += c;
  }
  if (quote) throw new Error(cliText.unclosedQuotationMark);
  if (cur || has) out.push(cur);
  return out;
}

export interface PaletteEntry {
  /** Text that goes to the line when completing without the bar. */
  name: string;
  summary: string;
  section: 'session' | 'datacube';
  usage?: string;
  /** You need an argument: Enter complete instead of running. */
  needsArgs?: boolean;
}

/** Commands that only exist in interactive mode. */
export const SESSION_COMMANDS: PaletteEntry[] = [
  { name: 'login', summary: cliText.connectToAnInstallationAddressAndToken, section: 'session' },
  { name: 'profile', summary: cliText.switchDatacubecfgProfile, section: 'session', usage: cliText.profile2 },
  { name: 'logout', summary: cliText.signOutOfThisSessionKeepThe, section: 'session' },
  { name: 'agent', summary: cliText.selectTheTessAgentForQuestions, section: 'session', usage: '[<id>]' },
  { name: 'model', summary: routingStrings.modelSummary, section: 'session', usage: '[auto|<name>]' },
  { name: 'effort', summary: routingStrings.effortSummary, section: 'session', usage: routingStrings.effortUsage },
  {name:'resume',summary:'Reopen one of your recent Tess conversations',section:'session'},
  { name: 'export csv', summary: cliText.saveTheLastResultAsCsvDefault, section: 'session', usage: cliText.file },
  { name: 'help', summary: cliText.showShortcutsAndUsage, section: 'session' },
  { name: 'clear', summary: cliText.clearTheScreen, section: 'session' },
  { name: 'exit', summary: cliText.exitDatacube, section: 'session' },
];

/** All palette commands: session commands and then CLI registration commands (new ones enter alone). */
export function paletteEntries(registry: readonly Command[]): PaletteEntry[] {
  const seen = new Set(SESSION_COMMANDS.map(e => e.name));
  const fromRegistry: PaletteEntry[] = [];
  for (const c of registry) {
    const name = c.path.join(' ');
    if (seen.has(name)) continue;
    seen.add(name);
    fromRegistry.push({ name, summary: c.summary, section: 'datacube', ...(c.usage ? { usage: c.usage } : {}), ...((c.minArgs ?? 0) > 0 ? { needsArgs: true } : {}) });
  }
  return [...SESSION_COMMANDS, ...fromRegistry];
}

/** Filter what comes after the bar: start of name first, then start word, then any snippet. */
export function filterPalette(entries: readonly PaletteEntry[], query: string): PaletteEntry[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return [...entries];
  const scored: { e: PaletteEntry; s: number; i: number }[] = [];
  entries.forEach((e, i) => {
    const n = e.name.toLowerCase();
    let s = -1;
    if (n.startsWith(q)) s = 0;
    else if (n.split(/[ -]/).some(w => w.startsWith(q))) s = 1;
    else if (n.includes(q)) s = 2;
    else if (e.summary.toLowerCase().includes(q)) s = 3;
    if (s >= 0) scored.push({ e, s, i });
  });
  return scored.sort((a, b) => a.s - b.s || a.i - b.i).map(x => x.e);
}

/** Is the line still choosing the command (nothing typed beyond the name)? So the palette is open. */
export function paletteQuery(line: string, entries: readonly PaletteEntry[]): string | null {
  if (!line.startsWith('/') || line.includes('\n')) return null;
  const rest = line.slice(1);
  // He has already completed a command and started the arguments: close the palette.
  if (entries.some(e => rest.startsWith(`${e.name} `) && (e.usage || e.section === 'datacube'))) return null;
  return rest;
}

type Cell = { type: string; value?: unknown };
/** CSV (RFC 4180) from a server result page. */
export function resultCsv(page: { schema: { columns: { name: string }[] }; rows: Cell[][] }): string {
  const esc = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const value = (c: Cell | undefined): string => (!c || c.type === 'null' ? '' : typeof c.value === 'object' ? JSON.stringify(c.value) : String(c.value));
  const lines = [page.schema.columns.map(c => esc(c.name)).join(',')];
  for (const row of page.rows) lines.push(page.schema.columns.map((_, i) => esc(value(row[i]))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
