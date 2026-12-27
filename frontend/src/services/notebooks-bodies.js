// Pure parts of the notebook screens: bodies, conversions and output reading. No store, no network.
import {phrase} from '../core/i18n.js';
export const RESOURCE_PREFIX = 'nb-';
export const MAX_CELLS = 100;
export const CELL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const LANGUAGE = {Python: 'python', SQL: 'sql'};
const LABEL = {python: 'Python', sql: 'SQL'};
export const FINAL_CELL = ['succeeded', 'failed', 'canceled', 'expired'];

export const resourceId = serverId => RESOURCE_PREFIX + serverId;
export const serverId = id => String(id).startsWith(RESOURCE_PREFIX) ? String(id).slice(RESOURCE_PREFIX.length) : null;
export const stamp = (date = new Date()) => date.toISOString().slice(0, 16).replace('T', ' ');

// Local cells ({id, language: Python|SQL|Markdown, content}) -> contract cells.
export function cellsBody(cells) {
  if (!Array.isArray(cells) || cells.length > MAX_CELLS) throw new Error(phrase('A notebook can have up to 100 cells.'));
  const seen = new Set();
  return cells.map((cell, index) => {
    const id = CELL_ID.test(String(cell.id ?? '')) && !seen.has(cell.id) ? cell.id : `cell-${index + 1}-${Math.random().toString(36).slice(2, 8)}`;
    seen.add(id);
    const source = String(cell.content ?? '');
    if (source.length > 100000) throw new Error(phrase('A cell can have up to 100,000 characters.'));
    if (cell.language === 'Markdown') return {id, kind: 'markdown', source};
    const language = LANGUAGE[cell.language];
    if (!language) throw new Error(phrase('Only Python, SQL and Markdown cells are available in this installation.'));
    return {id, kind: 'code', language, source};
  });
}
export const createBody = ({name, parentId, language = 'python', cells = []}) => {
  const title = String(name ?? '').trim();
  if (!title || title.length > 120) throw new Error(phrase('Enter a name with up to 120 characters.'));
  return {name: title, parentId, language, cells};
};
export const saveBody = ({cells, language}) => ({cells, ...(language ? {language} : {})});
export const executeBody = ({version, cellIds, datasets}) => ({version, ...(cellIds?.length ? {cellIds} : {}), ...(datasets?.length ? {datasets: datasets.slice(0, 16)} : {})});

// Contract document -> working copy row of the editor. Only Python, SQL and Markdown exist.
export function rowFrom(doc, etag, previous = {}) {
  if (!doc?.asset || !Array.isArray(doc.cells)) throw new Error(phrase('The server returned an incompatible notebook.'));
  const cells = doc.cells.map(cell => ({id: cell.id, language: cell.kind === 'markdown' ? 'Markdown' : LABEL[cell.language ?? doc.language] ?? 'Python', content: cell.source}));
  if (!cells.length) cells.push({id: `cell-${Math.random().toString(36).slice(2, 10)}`, language: LABEL[doc.language] ?? 'Python', content: ''});
  const [first, ...rest] = cells;
  const now = new Date().toISOString();
  return {
    id: resourceId(doc.ref.id), type: 'Notebook', name: doc.asset.name, folder: 'Home', owner: previous.owner ?? phrase('Unknown user'), language: first.language, defaultLanguage: LABEL[doc.language] ?? 'Python',
    primaryCellId: first.id, content: first.content, cells: rest, parameters: [], comments: [], versions: [], createdAt: previous.createdAt ?? now, updatedAt: now,
    remote: {notebookId: doc.ref.id, ref: doc.ref, version: doc.version?.ref?.version ?? null, etag, parent: doc.asset.parent?.id ?? null, savedSignature: signatureOf([first, ...rest])},
  };
}
export const signatureOf = cells => JSON.stringify(cells.map(cell => [cell.id, cell.language, cell.content ?? '']));


// Outputs of one cell -> what the editor draws. Text is plain text, a table is rows of values, a Plotly figure is drawn, an error is a failed cell.
export function resultFrom(items) {
  if (!items.length) return {kind: 'text', text: ''};
  const failure = items.find(item => item.kind === 'error');
  if (failure) return {kind: 'error', message: failure.text || phrase('The cell failed.')};
  const table = items.find(item => item.kind === 'table');
  const truncated = items.some(item => item.truncated);
  // Figure Plotly (DAT-248 E6-19): display(fig) or fig.show(); the text of the cell (print) comes together, before the figures.
  const figures = items.filter(item => item.kind === 'plotly' && item.figure).map(item => item.figure);
  if (figures.length) return {kind: 'plotly', figures, text: items.filter(item => item.kind === 'text').map(item => item.text).join('')};
  if (table) return {kind: 'table', columns: table.columns.map(name => ({name, type: 'string'})), rows: table.rows.map(row => Object.fromEntries(table.columns.map((name, i) => [name, row[i]]))), note: truncated ? phrase('Output truncated') : undefined};
  return {kind: 'text', text: items.map(item => item.text).join('') + (truncated ? '\n… output truncated' : '')};
}

// Tables named after FROM or JOIN, resolved in the Catalog to the datasets the notebook declares for its SQL cells.
export const tableNames = sql => [...new Set([...String(sql).matchAll(/\b(?:from|join)\s+([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*){0,2})/gi)].map(match => match[1]))];
export const qualified = name => { const parts = name.split('.'); return parts.length === 3 ? name : parts.length === 2 ? `workspace.${name}` : `workspace.default.${name}`; };
