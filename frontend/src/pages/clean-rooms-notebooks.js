// Catalog > Clean Rooms (CAT-08, part 2): the Notebooks and Runs tabs. Pure renderers; actions/catalog-clean-rooms-notebooks.js owns the state.
// Everything that comes from the server (code, comments, names, columns, output rows) is escaped and shown as text: another collaborator's
// code is never run or interpreted here, only the executor's engine runs it, after every approval.
import {esc} from '../core/utils.js';
import {intlLocale, t} from '../core/i18n.js';
import {spinner} from '../shell/skeletons.js';
import {ACTIVE_RUN} from '../services/clean-rooms.js';

const when = value => value ? new Date(value).toLocaleString(intlLocale()) : '—';
const loading = () => `<div role="status" aria-busy="true">${spinner('inline')}${esc(t('cleanRooms.loading'))}</div>`;
// A background refresh that failed: the message, and a Retry button once it gave up after repeated failures.
const pollNotice = ui => ui.pollError ? `${alertBox(ui.pollError)}${ui.pollStopped ? `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.pollStopped'))} <button class="btn" type="button" data-a="cleanRoomPollRetry">${esc(t('cleanRooms.retry'))}</button></p>` : ''}` : '';
const alertBox = text => text ? `<div class="form-error" role="alert">${esc(text)}</div>` : '';
const link = (ui, params, label, cls = '') => `<a ${cls ? `class="${cls}" ` : ''}href="#/catalog?cleanRoom=${encodeURIComponent(ui.room.id)}&${params}">${label}</a>`;
const badge = (kind, state) => `<span class="status-badge clean-rooms-state" data-state="${esc(state)}">${esc(t('cleanRooms.' + kind + '.' + state))}</span>`;
// The server stores a fixed Portuguese note per outcome; known ones map to locale keys, unknown ones show as they came (escaped by the caller).
const RUN_MESSAGES = {'Concluído.': 'succeeded', 'Cancelado.': 'canceled', 'Tempo esgotado.': 'timeout', 'Ativo indisponível ou sem autorização do dono.': 'assets', 'Limite de execução excedido.': 'quota', 'Erro no notebook.': 'notebook', 'Falha de infraestrutura.': 'infra', 'Saída apagada após 30 dias.': 'purged'};
export function runMessage(message) { if (!message) return '—'; const key = RUN_MESSAGES[message]; return key ? t('cleanRooms.runMsg.' + key) : message; }
const short = digest => String(digest || '').replace('sha256:', '').slice(0, 12) || '—';
// A TypedValue cell {type, value} (or a plain value) as text.
export function cell(value) {
  if (value === null || value === undefined) return 'null';
  const inner = typeof value === 'object' && 'value' in value ? value.value : value;
  if (inner === null || inner === undefined) return 'null';
  return typeof inner === 'object' ? JSON.stringify(inner) : String(inner);
}
export function grid(data, caption) {
  const columns = data?.columns || [], rows = data?.rows || [];
  if (!columns.length) return `<p class="catalog-form-help">${esc(t('cleanRooms.noRows'))}</p>`;
  return `<div class="catalog-grid clean-rooms-scroll" tabindex="0" role="region" aria-label="${esc(caption)}"><table class="catalog-landing-table"><caption class="visually-hidden">${esc(caption)}</caption><thead><tr>${columns.map(c => `<th>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(v => `<td>${esc(cell(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${rows.length ? '' : `<p class="catalog-form-help">${esc(t('cleanRooms.noRows'))}</p>`}${data?.page?.nextCursor || data?.previewTruncated ? `<p class="catalog-form-help">${esc(t('cleanRooms.truncated'))}</p>` : ''}`;
}

const active = ui => !ui.readOnly && ui.room.active && ui.room.state === 'active';
export const canAddNotebook = ui => active(ui) && ui.room.canModify;
export const canReview = ui => active(ui) && ui.room.canModify;
export const canRunVersion = (ui, version) => !!version && active(ui) && ui.room.canExecute && version.executorAlias === ui.room.me?.alias && version.current !== false && version.approval?.state === 'approved';
export const canRemoveNotebook = (ui, nb) => active(ui) && ui.room.canModify && (nb.authorAlias === ui.room.me?.alias || ui.room.isOwner);
export const canCancelRun = (ui, run) => active(ui) && ACTIVE_RUN.has(run?.state) && (run.executorAlias === ui.room.me?.alias || ui.room.isOwner);

// ---- Notebooks ----
function autoApproval(ui) {
  const room = ui.room, rule = ui.auto, can = active(ui) && room.canManage;
  const names = room.collaborators.filter(c => c.state === 'active').map(c => c.alias), d = ui.autoDraft || {authorAlias: rule?.authorAlias || '', runnerAlias: rule?.runnerAlias || names[0] || ''};
  const opts = (list, value, any) => `${any ? `<option value="" ${value ? '' : 'selected'}>${esc(t('cleanRooms.anyAuthor'))}</option>` : ''}${list.map(n => `<option value="${esc(n)}" ${n === value ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
  const state = ui.autoStatus === 'loading' ? loading() : rule ? `<p role="status">${esc(t('cleanRooms.autoActive', {author: rule.authorAlias || t('cleanRooms.anyAuthor'), runner: rule.runnerAlias}))}</p>` : `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.autoNone'))}</p>`;
  return `<section class="clean-rooms-auto" aria-labelledby="clean-rooms-auto-title"><h3 id="clean-rooms-auto-title">${esc(t('cleanRooms.autoTitle'))}</h3><p class="catalog-form-help">${esc(t('cleanRooms.autoHelp'))}</p>${state}
   <div class="clean-rooms-auto-row"><label class="form-field">${esc(t('cleanRooms.autoAuthor'))}<select aria-label="${esc(t('cleanRooms.autoAuthor'))}" data-in="cleanRoomAutoDraft" data-field="authorAlias" ${can && !ui.busy ? '' : 'disabled'}>${opts(names, d.authorAlias, true)}</select></label>
   <label class="form-field">${esc(t('cleanRooms.autoRunner'))}<select aria-label="${esc(t('cleanRooms.autoRunner'))}" data-in="cleanRoomAutoDraft" data-field="runnerAlias" ${can && !ui.busy ? '' : 'disabled'}>${opts(names, d.runnerAlias, false)}</select></label>
   <button class="btn" type="button" data-a="cleanRoomAutoSave" ${can && !ui.busy ? '' : 'disabled'} ${can ? '' : `title="${esc(t('cleanRooms.manageTip'))}"`}>${esc(t('cleanRooms.autoSave'))}</button>
   <button class="btn" type="button" data-a="cleanRoomAutoRemove" ${can && rule && !ui.busy ? '' : 'disabled'}>${esc(t('cleanRooms.autoRemove'))}</button></div></section>`;
}
function notebookList(ui) {
  const rows = (ui.notebooks || []).map(n => `<tr><td>${link(ui, 'tab=Notebooks&notebook=' + encodeURIComponent(n.id), esc(n.name))}</td><td>${esc(n.language)}</td><td>${esc(n.authorAlias)}</td><td>${esc(n.executorAlias)}</td><td>v${Number(n.currentVersion)}</td><td>${badge('approval', n.approval?.state || 'pending')}</td><td>${esc(when(n.updatedAt))}</td></tr>`).join('');
  const add = canAddNotebook(ui);
  return `<div class="catalog-object-details"><h3>${esc(t('cleanRooms.tab.Notebooks'))}</h3><p class="catalog-form-help">${esc(t('cleanRooms.nbHelp'))}</p>
   <div><button class="btn primary" type="button" data-a="cleanRoomNotebookAddOpen" ${add && !ui.busy ? '' : 'disabled'} ${add ? '' : `title="${esc(t('cleanRooms.readOnlyTip'))}"`}>${esc(t('cleanRooms.addNotebook'))}</button></div>
   ${ui.nbStatus === 'loading' ? loading() : ''}${alertBox(ui.nbStatus === 'error' ? ui.nbError : '')}
   ${rows ? `<div class="catalog-grid"><table class="catalog-landing-table"><thead><tr><th>${esc(t('cleanRooms.col.name'))}</th><th>${esc(t('cleanRooms.col.language'))}</th><th>${esc(t('cleanRooms.col.author'))}</th><th>${esc(t('cleanRooms.col.executor'))}</th><th>${esc(t('cleanRooms.col.version'))}</th><th>${esc(t('cleanRooms.col.approval'))}</th><th>${esc(t('cleanRooms.col.updated'))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : ui.nbStatus === 'ready' ? `<div class="catalog-empty" role="status"><h3>${esc(t('cleanRooms.noNotebooks'))}</h3></div>` : ''}
   ${autoApproval(ui)}</div>`;
}
// The project's code editor takes this placeholder over after the render (hydrateCleanRoomEditors); until then it shows the code as text.
export const editorHost = (kind, key, label, content) => `<div class="clean-rooms-editor-host" data-cr-editor="${kind}" data-editor-key="${esc(key)}" data-editor-label="${esc(label)}"><pre class="clean-rooms-code" tabindex="0" aria-label="${esc(label)}"><code>${esc(content)}</code></pre></div>`;
const codeBlock = (version, label) => `<pre class="clean-rooms-code" tabindex="0" aria-label="${esc(label)}"><code>${esc(version.content)}</code></pre>`;
function approvalSummary(version) {
  const a = version.approval || {};
  const names = (key, list) => `<div><dt>${esc(t('cleanRooms.approval.' + key))}</dt><dd>${(list || []).length ? esc(list.join(', ')) : '—'}</dd></div>`;
  return `<dl class="catalog-details-kv">${names('approved', a.approved)}${names('rejected', a.rejected)}${names('pending', a.pending)}</dl>`;
}
function codeTab(ui, nb) {
  const v = nb.data.version, canEdit = canReview(ui), d = nb.draft || {};
  if (!canEdit) return codeBlock(v, t('cleanRooms.code'));
  const names = ui.room.collaborators.filter(c => c.state === 'active').map(c => c.alias);
  return `<div class="clean-rooms-editor"><p class="catalog-form-help">${esc(t('cleanRooms.editHelp'))}</p>
   <div class="clean-rooms-auto-row"><label class="form-field">${esc(t('cleanRooms.col.language'))}<select aria-label="${esc(t('cleanRooms.col.language'))}" data-in="cleanRoomNbDraft" data-field="language" ${ui.busy ? 'disabled' : ''}>${['sql', 'python'].map(l => `<option value="${l}" ${l === d.language ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
   <label class="form-field">${esc(t('cleanRooms.col.executor'))}<select aria-label="${esc(t('cleanRooms.col.executor'))}" data-in="cleanRoomNbDraft" data-field="executorAlias" ${ui.busy ? 'disabled' : ''}>${names.map(n => `<option value="${esc(n)}" ${n === d.executorAlias ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label></div>
   <div class="form-field"><span>${esc(t('cleanRooms.code'))}</span>${editorHost('draft', `cleanroom:${ui.id}:${nb.data.id}:code`, t('cleanRooms.code'), d.content)}</div>
   <div><button class="btn primary" type="button" data-a="cleanRoomVersionAsk" ${ui.busy ? 'disabled' : ''}>${esc(t('cleanRooms.saveVersion'))}</button></div></div>`;
}
function versionsTab(ui, nb) {
  const list = nb.versions || [], shown = list.find(v => v.versionNo === nb.viewNo);
  const rows = list.slice().sort((a, b) => b.versionNo - a.versionNo).map(v => `<tr><td>v${Number(v.versionNo)}${v.current ? ` <small>(${esc(t('cleanRooms.current'))})</small>` : ''}</td><td>${esc(v.createdByAlias)}</td><td>${esc(v.executorAlias)}</td><td>${esc(v.language)}</td><td><code>${esc(short(v.digest))}</code></td><td>${badge('approval', v.approval?.state || 'pending')}</td><td>${esc(when(v.createdAt))}</td><td><button class="btn" type="button" data-a="cleanRoomVersionView" data-no="${Number(v.versionNo)}">${esc(t('cleanRooms.viewCode'))}</button></td></tr>`).join('');
  return `<div class="catalog-grid"><table class="catalog-landing-table"><thead><tr><th>${esc(t('cleanRooms.col.version'))}</th><th>${esc(t('cleanRooms.col.by'))}</th><th>${esc(t('cleanRooms.col.executor'))}</th><th>${esc(t('cleanRooms.col.language'))}</th><th>${esc(t('cleanRooms.col.digest'))}</th><th>${esc(t('cleanRooms.col.approval'))}</th><th>${esc(t('cleanRooms.col.when'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
   ${shown ? `<h4>${esc(t('cleanRooms.codeOfVersion', {no: shown.versionNo}))}</h4>${codeBlock(shown, t('cleanRooms.code'))}` : ''}`;
}
function reviewsTab(ui, nb) {
  const v = nb.data.version, reviews = v.reviews || [], can = canReview(ui) && v.current !== false;
  const list = reviews.map(r => `<li><strong>${esc(r.collaboratorAlias)}</strong> <span class="status-badge" data-state="${esc(r.decision)}">${esc(t('cleanRooms.decision.' + r.decision))}</span>${r.auto ? ` <small>(${esc(t('cleanRooms.auto'))})</small>` : ''} <small>${esc(when(r.createdAt))}</small>${r.comment ? `<p class="clean-rooms-comment">${esc(r.comment)}</p>` : ''}</li>`).join('');
  return `<p class="catalog-form-help">${esc(t('cleanRooms.reviewsHelp', {no: v.versionNo}))}</p>${approvalSummary(v)}
   <ul class="clean-rooms-reviews" aria-label="${esc(t('cleanRooms.nbTab.Reviews'))}">${list}</ul>${list ? '' : `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.noReviews'))}</p>`}
   <div class="clean-rooms-review"><label class="form-field">${esc(t('cleanRooms.comment'))}<textarea rows="3" maxlength="2000" aria-label="${esc(t('cleanRooms.comment'))}" data-in="cleanRoomReviewDraft" ${can && !ui.busy ? '' : 'disabled'}>${esc(nb.comment || '')}</textarea></label>
   <button class="btn primary" type="button" data-a="cleanRoomReview" data-decision="approve" ${can && !ui.busy ? '' : 'disabled'} ${can ? '' : `title="${esc(t('cleanRooms.modifyTip'))}"`}>${esc(t('cleanRooms.approve'))}</button>
   <button class="btn danger" type="button" data-a="cleanRoomReview" data-decision="reject" ${can && !ui.busy ? '' : 'disabled'}>${esc(t('cleanRooms.reject'))}</button></div>`;
}
function notebookPage(ui) {
  const nb = ui.nb, back = link(ui, 'tab=Notebooks', esc(t('cleanRooms.backToNotebooks')), 'btn clean-rooms-back');
  if (!nb || nb.status === 'loading') return `<div class="catalog-object-details">${back}${loading()}</div>`;
  if (nb.status === 'error') return `<div class="catalog-object-details">${back}${alertBox(nb.error || t('cleanRooms.loadFailed'))}</div>`;
  const data = nb.data, v = data.version, sub = ['Code', 'Versions', 'Reviews'].includes(nb.sub) ? nb.sub : 'Code';
  const run = canRunVersion(ui, v), tip = run ? '' : ui.readOnly ? t('cleanRooms.readOnlyTip') : v.executorAlias !== ui.room.me?.alias ? t('cleanRooms.runExecutorOnly', {executor: v.executorAlias}) : t('cleanRooms.runNeedsApproval');
  const tabs = ['Code', 'Versions', 'Reviews'].map(n => `<a role="tab" aria-selected="${n === sub}" tabindex="${n === sub ? 0 : -1}" href="#/catalog?cleanRoom=${encodeURIComponent(ui.room.id)}&tab=Notebooks&notebook=${encodeURIComponent(data.id)}&nbTab=${n}">${esc(t('cleanRooms.nbTab.' + n))}</a>`).join('');
  const body = sub === 'Versions' ? versionsTab(ui, nb) : sub === 'Reviews' ? reviewsTab(ui, nb) : codeTab(ui, nb);
  return `<div class="catalog-object-details">${back}<h3>${esc(data.name)}</h3>
   <dl class="catalog-details-kv"><div><dt>${esc(t('cleanRooms.col.author'))}</dt><dd>${esc(data.authorAlias)}</dd></div><div><dt>${esc(t('cleanRooms.col.executor'))}</dt><dd>${esc(v.executorAlias)}</dd></div><div><dt>${esc(t('cleanRooms.col.language'))}</dt><dd>${esc(v.language)}</dd></div><div><dt>${esc(t('cleanRooms.col.version'))}</dt><dd>v${Number(data.currentVersion)}</dd></div><div><dt>${esc(t('cleanRooms.col.approval'))}</dt><dd>${badge('approval', v.approval?.state || 'pending')}</dd></div></dl>
   <div class="clean-rooms-actions"><button class="btn primary" type="button" data-a="cleanRoomRun" ${run && !ui.busy ? '' : 'disabled'} ${tip ? `title="${esc(tip)}"` : ''}>${esc(t('cleanRooms.run'))}</button>
   <button class="btn danger" type="button" data-a="cleanRoomNotebookRemoveAsk" ${canRemoveNotebook(ui, data) && !ui.busy ? '' : 'disabled'}>${esc(t('cleanRooms.delete'))}</button></div>${tip && !run ? `<p class="catalog-form-help" role="status">${esc(tip)}</p>` : ''}
   <div class="catalog-tabs" role="tablist" aria-label="${esc(t('cleanRooms.nbTabs'))}">${tabs}</div><div role="tabpanel">${body}</div></div>`;
}
export const notebooksTab = ui => ui.room.invited ? `<div class="catalog-object-details"><p class="catalog-form-help" role="status">${esc(t('cleanRooms.acceptFirst'))}</p></div>` : ui.notebookId ? notebookPage(ui) : notebookList(ui);

// ---- Runs ----
function outputs(ui, run) {
  if (run.data && ACTIVE_RUN.has(run.data.state)) return `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.outputsWhenDone'))}</p>`;
  if (run.outputsStatus === 'loading') return loading();
  if (run.outputsStatus === 'hidden') return `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.outputsHidden'))}</p>`;
  const rows = (run.outputs || []).map(o => `<tr><td class="clean-rooms-cut" title="${esc(o.name)}">${esc(o.name)}</td><td class="clean-rooms-cut" title="${esc(o.fullName)}"><code>${esc(o.fullName)}</code></td><td>${Number(o.rowCount).toLocaleString(intlLocale())}</td><td>${Number(o.bytes).toLocaleString(intlLocale())}</td><td>${esc(when(o.expiresAt))}</td><td><button class="btn" type="button" data-a="cleanRoomOutputPreview" data-name="${esc(o.name)}" ${run.preview?.status === 'loading' ? 'disabled' : ''}>${esc(t('cleanRooms.preview'))}</button></td></tr>`).join('');
  const p = run.preview;
  return `${rows ? `<div class="catalog-grid"><table class="catalog-landing-table clean-rooms-outputs"><thead><tr><th>${esc(t('cleanRooms.col.name'))}</th><th>${esc(t('cleanRooms.col.table'))}</th><th>${esc(t('cleanRooms.col.rows'))}</th><th>${esc(t('cleanRooms.col.bytes'))}</th><th>${esc(t('cleanRooms.col.expires'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.noOutputs'))}</p>`}
   ${p ? `<h4>${esc(t('cleanRooms.previewOf', {name: p.name}))}</h4>${p.status === 'loading' ? loading() : p.status === 'error' ? alertBox(p.error) : grid(p.data, t('cleanRooms.previewRows'))}` : ''}`;
}
function runDetail(ui) {
  const run = ui.run, back = link(ui, 'tab=Runs', esc(t('cleanRooms.backToRuns')), 'btn clean-rooms-back');
  if (!run || run.status === 'loading') return `<div class="catalog-object-details">${back}${loading()}</div>`;
  if (run.status === 'error') return `<div class="catalog-object-details">${back}${alertBox(run.error || t('cleanRooms.loadFailed'))}</div>`;
  const d = run.data, live = ACTIVE_RUN.has(d.state);
  const result = run.resultStatus === 'loading' ? loading() : run.result ? grid(run.result, t('cleanRooms.result')) : d.state === 'succeeded' && d.resultDigest && d.executorAlias === ui.room.me?.alias ? `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.resultDigestOnly'))}</p><p><code>${esc(d.resultDigest)}</code></p>` : run.resultStatus === 'hidden' ? `<p class="catalog-form-help" role="status">${esc(t('cleanRooms.resultHidden'))}</p>` : `<p class="catalog-form-help" role="status">${esc(d.state === 'succeeded' ? t('cleanRooms.noResult') : t('cleanRooms.resultWhenDone'))}</p>`;
  return `<div class="catalog-object-details">${back}<h3>${esc(d.notebookName)}</h3>${pollNotice(ui)}
   <dl class="catalog-details-kv"><div><dt>${esc(t('cleanRooms.col.state'))}</dt><dd><span role="status">${badge('run', d.state)}</span>${live ? ` ${spinner('inline')}<small>${esc(t('cleanRooms.refreshing'))}</small>` : ''}</dd></div><div><dt>${esc(t('cleanRooms.col.message'))}</dt><dd>${esc(runMessage(d.message))}</dd></div><div><dt>${esc(t('cleanRooms.col.version'))}</dt><dd>v${Number(d.versionNo)}</dd></div><div><dt>${esc(t('cleanRooms.col.executor'))}</dt><dd>${esc(d.executorAlias)}</dd></div><div><dt>${esc(t('cleanRooms.col.started'))}</dt><dd>${esc(when(d.createdAt))}</dd></div><div><dt>${esc(t('cleanRooms.col.finished'))}</dt><dd>${esc(when(d.finishedAt))}</dd></div><div><dt>${esc(t('cleanRooms.col.expires'))}</dt><dd>${esc(when(d.expiresAt))}</dd></div></dl>
   <div class="clean-rooms-actions"><button class="btn danger" type="button" data-a="cleanRoomRunCancelAsk" ${canCancelRun(ui, d) && !ui.busy ? '' : 'disabled'}>${esc(t('cleanRooms.cancelRun'))}</button></div>
   <h4>${esc(t('cleanRooms.result'))}</h4>${result}<h4>${esc(t('cleanRooms.outputTables'))}</h4>${outputs(ui, run)}</div>`;
}
function runList(ui) {
  const rows = (ui.runs || []).map(r => `<tr><td>${link(ui, 'tab=Runs&run=' + encodeURIComponent(r.id), esc(r.notebookName))}</td><td>${badge('run', r.state)}</td><td>v${Number(r.versionNo)}</td><td>${esc(r.executorAlias)}</td><td>${esc(when(r.createdAt))}</td><td>${esc(when(r.expiresAt))}</td></tr>`).join('');
  return `<div class="catalog-object-details"><h3>${esc(t('cleanRooms.tab.Runs'))}</h3><p class="catalog-form-help">${esc(t('cleanRooms.runsHelp'))}</p>${ui.runsStatus === 'loading' ? loading() : ''}${alertBox(ui.runsStatus === 'error' ? ui.runsError : '')}${pollNotice(ui)}
   ${rows ? `<div class="catalog-grid"><table class="catalog-landing-table"><thead><tr><th>${esc(t('cleanRooms.col.notebook'))}</th><th>${esc(t('cleanRooms.col.state'))}</th><th>${esc(t('cleanRooms.col.version'))}</th><th>${esc(t('cleanRooms.col.executor'))}</th><th>${esc(t('cleanRooms.col.started'))}</th><th>${esc(t('cleanRooms.col.expires'))}</th></tr></thead><tbody>${rows}</tbody></table></div>` : ui.runsStatus === 'ready' ? `<div class="catalog-empty" role="status"><h3>${esc(t('cleanRooms.noRuns'))}</h3></div>` : ''}</div>`;
}
export const runsTab = ui => ui.room.invited ? `<div class="catalog-object-details"><p class="catalog-form-help" role="status">${esc(t('cleanRooms.acceptFirst'))}</p></div>` : ui.runId ? runDetail(ui) : runList(ui);
