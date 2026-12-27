// Tess chat: pure helpers shared by the renderers and the actions (ages, step summaries, chips in an answer, menu filtering).
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {markdownSafe} from '../core/markdown-safe.js';

// "now", "5m", "3h", "2d", "6w" as in the history list.
export function ageLabel(iso, now = Date.now()) {
  // No date (or the placeholder of the 1970 epoch) shows no age at all, never "56y".
  if (iso === null || iso === undefined || iso === '') return '';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time) || time < Date.UTC(2000, 0, 1)) return '';
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return phrase('now');
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d`;
  if (seconds < 365 * 86400) return `${Math.floor(seconds / (7 * 86400))}w`;
  return `${Math.floor(seconds / (365 * 86400))}y`;
}
// "30s", "1m 05s" for a duration in milliseconds.
export function durationLabel(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}
export const clock = iso => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` : ''; };
// "1 step" / "4 steps"
export const stepsLabel = steps => phrase`${steps.length} step${steps.length === 1 ? '' : 's'}`;
export const STEP_STATES = Object.freeze({running: phrase('Running'), done: phrase('Done'), failed: phrase('Failed'), awaiting_approval: phrase('Waiting for approval')});
export const stepList = message => (Array.isArray(message?.steps) ? message.steps : []).filter(step => step && typeof step === 'object');
export const isRunning = steps => steps.some(step => step.state === 'running');
// A read step that waits for the person (Ask first). Proposals wait in Actions instead, so they never count here.
export const needsDecision = step => step?.state === 'awaiting_approval' && step.toolName !== 'propose_action';
export const pendingStep = conversation => { const last = [...(conversation?.messages || [])].reverse().find(m => m.role === 'assistant'); return last ? stepList(last).find(needsDecision) || null : null; };
// The id of the proposal a propose_action step created ("Proposal <id> created; ...").
export const proposalOf = step => step?.toolName === 'propose_action' && step.state === 'awaiting_approval' ? (/^Proposal (\S+) created/.exec(String(step.output || ''))?.[1] || null) : null;

// The three states of the thumbs: voting hides the other thumb; voting again with the same value clears it.
// run_sql step result: "1 row" / "3 rows" and the CSV of the rows the step carries (cells escaped; formula-looking cells are prefixed with ' so spreadsheets never run them).
export const rowsLabel = total => phrase`${total} row${total === 1 ? '' : 's'}`;
export function stepCsv(table) {
  const cell = value => {
    const text = value === null || value === undefined ? '' : String(value), safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  };
  return [table.columns, ...table.rows].map(row => row.map(cell).join(',')).join('\n') + '\n';
}
export const nextRating = (current, clicked) => (current === clicked ? null : clicked);

// A conversation title for lists: the generated title, never an empty row.
export const titleOf = conversation => String(conversation?.title || '').trim() || phrase('New chat');
// The text to copy for "Copy debug info": only ids and states, never content.
export function debugInfo(conversation, message) {
  return JSON.stringify({conversation: conversation?.ref?.id, revision: conversation?.ref?.version, message: message?.id, invocation: message?.invocation?.id ?? null, steps: stepList(message).map(step => ({kind: step.kind, toolName: step.toolName ?? null, state: step.state, durationMs: step.durationMs ?? null}))}, null, 2);
}

// Chips for the objects an answer used. `labels` maps a source resource id to {name, href?}; unknown ones get a short, honest name.
// `short` is what a chip shows (the table name without catalog and schema); `name` stays the full name for the title and the Catalog link.
export const shortName = full => { const text = String(full ?? ''); return text.split('.').filter(Boolean).pop() || text; };
export const isTableKind = kind => kind === 'table' || kind === 'dataset';
export const nameChip = full => ({id: full, name: full, short: shortName(full), href: '#/catalog?table=' + encodeURIComponent(full), kind: 'table'});
export function chipsFor(sources, labels) {
  const seen = new Set(), chips = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    const id = source?.resource?.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const known = labels?.get?.(id), kind = source.kind || 'object';
    chips.push({id, name: known?.name || `${kind} ${id.slice(0, 8)}`, short: known?.name ? shortName(known.name) : '', href: known?.href || '', kind});
  }
  return chips;
}
// The chips of one step: the full table names the server recorded (`found`), else the sources the step read (citation ids) looked up in the
// message's own sources, so no chip ever shows a raw citation id.
export function stepChips(step, sources, labels) {
  if (Array.isArray(step?.found)) return step.found.filter(name => typeof name === 'string' && name).map(nameChip);
  const byCitation = new Map((Array.isArray(sources) ? sources : []).map(source => [source?.citationId, source]));
  return chipsFor((Array.isArray(step?.sources) ? step.sources : []).map(id => byCitation.get(id)).filter(Boolean), labels);
}
// The answer as HTML: markdown, with `name` in code spans (the full or the short name of a source) turned into clickable object chips.
// `chip(chip)` draws one chip (icon and short name); without it a plain text chip is used.
export function answerHtml(text, chips, chip = item => `<span class="tc-chip">${esc(item.short || item.name)}</span>`) {
  let html = markdownSafe(text);
  for (const item of chips) {
    if (!item.name) continue;
    for (const label of new Set([item.name, item.short].filter(Boolean))) html = html.split(`<code>${esc(label)}</code>`).join(chip(item));
  }
  return html;
}
// The kind of a result column, read from its values (the step carries names and rows only): "number", "boolean", "date" or "text".
export function columnKind(rows, index) {
  const values = (Array.isArray(rows) ? rows : []).map(row => row?.[index]).filter(value => value !== null && value !== undefined && value !== '');
  if (!values.length) return 'text';
  if (values.every(value => typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value)))) return 'number';
  if (values.every(value => typeof value === 'boolean' || /^(true|false)$/i.test(String(value)))) return 'boolean';
  if (values.every(value => /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(String(value)))) return 'date';
  return 'text';
}
// Panel open/closed after a press on the top button: decided by what is on screen (the panel hides on the editors and on the full page,
// where a stale "open" flag would make the first press close a panel nobody sees).
export const toggledOpen = shown => !shown;

// The composer menus. A trailing "@word" or a leading "/word" opens a menu; the word filters it.
export function menuTrigger(draft, caret = draft.length) {
  const before = String(draft ?? '').slice(0, caret);
  const slash = /^\/([A-Za-z]*)$/.exec(before);
  if (slash) return {type: 'slash', query: slash[1].toLowerCase()};
  const at = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (at) return {type: 'at', query: at[1].toLowerCase()};
  return null;
}
export const AT_CATEGORIES = Object.freeze([
  {value: 'Table', label: phrase('Tables')}, {value: 'Notebook', label: phrase('Notebooks')}, {value: 'Query', label: phrase('Queries')},
  {value: 'File', label: phrase('Files')}, {value: 'Folder', label: phrase('Folders')},
]);
// Replaces the trailing @word with "@name " (the object stays a mention the request will carry).
export const insertMention = (draft, name) => String(draft ?? '').replace(/(^|\s)@[^\s@]*$/, `$1@${name} `);
export const insertCommand = (draft, name) => String(draft ?? '').replace(/^\/[A-Za-z]*$/, `${name} `);

// The suggestions of the empty state, by screen (the first one always works anywhere).
export function suggestionsFor(route) {
  const base = [phrase('What can Tess do?')];
  const byRoute = {
    home: [phrase('Run exploratory data analysis'), phrase('Find data')],
    catalog: [phrase('Find tables I can use'), phrase('Describe the selected table')],
    dashboards: [phrase('Which tables feed my dashboards?'), phrase('Suggest a chart for my data')],
    queries: [phrase('Find queries about orders'), phrase('Explain my latest query')],
    editor: [phrase('Explain this code'), phrase('Generate tests for this code')],
    'sql-editor': [phrase('Write a query to count rows'), phrase('Explain my query')],
    'genie-agents': [phrase('Which tables could a new Tess agent use?')],
  };
  return [...base, ...(byRoute[route] || [phrase('Find data'), phrase('Run exploratory data analysis')])];
}
export const ROUTE_LABELS = Object.freeze({home: phrase('Home'), catalog: phrase('Catalog'), dashboards: phrase('Dashboards'), queries: phrase('Queries'), workspace: phrase('Workspace'), recents: phrase('Recents'), editor: phrase('Editor'), 'sql-editor': phrase('SQL Editor'), runs: phrase('Runs'), 'genie-agents': 'Tess Agents', compute: phrase('Compute'), alerts: phrase('Alerts'), 'jobs-and-pipelines': 'Jobs & Pipelines', settings: phrase('Settings'), actions: phrase('Actions##ontology')});
export const routeLabel = route => ROUTE_LABELS[route] || '';

// A call that failed without an answer from the server (dropped connection, a proxy timeout page): the turn may still finish on the server.
export const isTransportError = error => Boolean(error) && typeof error.status !== 'number' && /unexpected response|connection was interrupted/i.test(String(error.message || ''));
// The assistant message that answered the last time `prompt` was asked, or null while the conversation has no answer for it.
export function replyTo(conversation, prompt) {
  const messages = conversation?.messages || [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && messages[i].content === prompt) {
      const reply = messages.slice(i + 1).find(m => m.role === 'assistant');
      return reply && !stepList(reply).some(needsDecision) && !isRunning(stepList(reply)) ? reply : null;
    }
  }
  return null;
}
