// Result of Run in the file editor (.py or .sql): state, standard output, table or error, as the reference file editor shows below the code.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';

const cell = value => value === null || value === undefined ? '<span class="muted">null</span>' : esc(String(value));
function output(item) {
  if (item.kind === 'table') return `<div class="file-run-table"><table><thead><tr>${item.columns.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${item.rows.map(row => `<tr>${row.map(v => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>${item.truncated ? `<p class="muted">${esc(t('editor.fileRun.truncated'))}</p>` : ''}</div>`;
  const text = `<pre class="file-run-text${item.kind === 'error' ? ' is-error' : ''}">${esc(item.text)}</pre>`;
  return item.truncated ? text + `<p class="muted">${esc(t('editor.fileRun.truncated'))}</p>` : text;
}
/** run = {status: 'starting'|'running'|'done'|'error', execution, error}; empty when the file never ran in this session. */
export function fileRunOutput(run) {
  if (!run) return '';
  const e = run.execution, state = run.status === 'error' ? 'error' : e?.state ?? 'running';
  const label = state === 'error' ? t('editor.fileRun.error') : t(`editor.fileRun.state.${state}`);
  const body = run.status === 'error' ? `<p class="file-run-text is-error" role="alert">${esc(run.error || t('editor.fileRun.error'))}</p>` : (e?.outputs ?? []).map(output).join('') || (state === 'running' ? '' : `<p class="muted">${esc(t('editor.fileRun.noOutput'))}</p>`);
  const stop = state === 'running' && e ? `<button class="btn editor-small" data-a="editorFileStop">${esc(t('editor.fileRun.stop'))}</button>` : '';
  return `<section class="file-run-output" aria-label="${esc(t('editor.fileRun.title'))}" aria-busy="${state === 'running'}"><header><strong>${esc(t('editor.fileRun.title'))}</strong><span class="file-run-state is-${esc(state)}" role="status">${esc(label)}</span>${stop}<button class="icon-btn" data-a="editorFileRunClose" aria-label="${esc(t('editor.fileRun.close'))}" title="${esc(t('editor.fileRun.close'))}">×</button></header>${body}</section>`;
}
