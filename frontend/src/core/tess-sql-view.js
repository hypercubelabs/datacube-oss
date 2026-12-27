// The SQL a Tess step shows: formatted in several lines with the app's own SQL formatter (the one of the SQL Editor) and colored with the
// syntax highlighting of the SQL Editor (Monaco's colorizer, loaded on demand). Until the colors arrive the plain text shows; the colored
// HTML is cached per text and theme, and the elements that already show the text are updated in place.
import {esc} from './utils.js';
import {sqlFormatter} from '../services/sql-formatter.js';
import {editorPreferences} from '../services/editor-preferences.js';

export function formatSqlText(sql) {
  const source = String(sql ?? '');
  try { const text = sqlFormatter.format(source, editorPreferences.get()).text; return text.trim() ? text : source; } catch { return source; }
}
const cache = new Map(), pending = new Set();
const theme = () => (typeof document !== 'undefined' && document.documentElement?.dataset?.theme) || 'light';
const keyOf = text => theme() + '\u0000' + text;
export function highlightedSql(text) {
  const key = keyOf(text);
  if (cache.has(key)) return cache.get(key);
  if (typeof document === 'undefined' || typeof window === 'undefined' || pending.has(key)) return null;
  pending.add(key);
  void import('../ui/code-editor.js').then(async ({loadMonaco}) => {
    const monaco = await loadMonaco();
    // An editor on screen already applied its theme; otherwise the app's default theme is applied so the colors match the page.
    if (!document.querySelector('[data-editor-key]')) monaco.editor.setTheme('datacube-' + theme());
    const html = await monaco.editor.colorize(text, 'sql', {tabSize: 2});
    cache.set(key, html);
    for (const element of document.querySelectorAll('[data-tc-sql]')) if (element.dataset.tcSql === text) element.innerHTML = html;
  }).catch(() => { /* plain text stays */ }).finally(() => pending.delete(key));
  return null;
}
export const sqlHtml = text => highlightedSql(text) ?? esc(text);
