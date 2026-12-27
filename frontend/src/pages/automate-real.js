import {phrase} from '../core/i18n.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {resourceMenuButton} from '../components/resource-lifecycle-menu.js';
// DAT-135: Automatic on the real API. List (name, state, condition, effects, last run, owner), creation in steps
// (Condition, Effects, Review) and the details with the execution history and its receipts. No demonstration date.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {AUTO} from '../core/automate-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {dxi, badge, head, empty, kv, crumbs, searchBox} from './dx-kit.js';
import {autoState} from '../actions/automate.js';
import {personLabel} from '../services/people.js';
import {sessionInfo} from '../core/session-info.js';
import {objectHref, objectKeyOf} from '../services/object-links.js';
import {conditionText, effectText, whenText, filterable, OPERATORS, EVERY_SECONDS, UNIT_SECONDS, schedulePreview, scheduleBody, actionParams, functionParams, sourcesFor} from '../services/automate-bodies.js';

const W = AUTO.wiz;
const refs = () => autoState().refs;
const typeName = id => { const t = refs().types.find(x => x.id === id); return t?.displayName || id; };
const destName = id => refs().dests.find(d => d.id === id)?.name || id;
const opt = (list, value, ph) => `${ph !== undefined ? `<option value="">${esc(ph)}</option>` : ''}${list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}`;
const select = (path, value, list, ph, label, extra = '') => `<select class="dx-input" data-in="auSet" data-path="${path}" data-render="1" aria-label="${esc(label)}" ${extra}>${opt(list, value, ph)}</select>`;
const input = (path, value, ph, label, extra = '') => `<input class="dx-input" data-in="auSet" data-path="${path}" data-focus="${path}" value="${esc(value ?? '')}" placeholder="${esc(ph || '')}" aria-label="${esc(label)}" ${extra}>`;
const field = (label, control, hint = '') => `<label class="au-field"><span>${esc(label)}</span>${control}${hint ? `<small class="dx-mute">${esc(hint)}</small>` : ''}</label>`;
const note = n => n ? `<p class="au-note ${n.ok ? 'ok' : 'bad'}" role="${n.ok ? 'status' : 'alert'}">${esc(n.text)}</p>` : '';
const stateBadge = a => a.archived?badge(lt.archived,'gray'):a.state === 'paused' ? badge(AUTO.state.paused, 'gray') : a.status === 'error' ? badge(AUTO.status.error, 'bad') : badge(AUTO.state.enabled, 'ok');
const RUN_TONE = {running: 'info', succeeded: 'ok', partial: 'warn', failed: 'bad', skipped: 'gray'};
const FX_TONE = {proposed: 'info', running: 'info', succeeded: 'ok', queued: 'info', delivered: 'ok', failed: 'bad', skipped: 'gray'};
const toggleBtn = (a, cls = 'btn dx-sm') => {
  if(a.archived)return '';const busy = autoState().busy === a.id;
  return `<button class="${cls}" data-a="auToggle" data-id="${esc(a.id)}" ${busy ? 'disabled' : ''}>${a.state === 'paused' ? AUTO.resume : AUTO.pause}</button>`;
};
const fxList = (a, sep = '<br>') => a.effects.map(e => esc(effectText(e, destName))).join(sep);

// ---- list ----
function list() {
  const u = autoState(), l = u.list;
  if (l.status === 'idle' || l.status === 'loading') return `<div class="dx-page">${skeleton(AUTO.loading)}</div>`;
  if (l.status === 'error') return `<div class="dx-page">${empty(AUTO.loadFail, l.error, `<button class="btn" data-a="auRetry">${AUTO.retry}</button>`)}</div>`;
  const q = u.q.trim().toLowerCase();
  const rows = l.items.filter(a => (!u.stateFilter || a.state === u.stateFilter) && (!q || a.name.toLowerCase().includes(q)));
  const body = !l.items.length ? empty(AUTO.emptyT, AUTO.emptyText, `<button class="btn primary" data-a="auNew">${dxi('plus')}${AUTO.newAuto}</button>`)
    : !rows.length ? empty(AUTO.noMatch, AUTO.noMatchText)
    : `<div class="dx-table" style="--cols:minmax(170px,1.6fr) 110px minmax(200px,2.2fr) minmax(170px,1.6fr) 150px minmax(110px,1fr) 90px"><div class="dx-tr h">${AUTO.cols.map(c => `<span>${c}</span>`).join('')}<span></span></div>${rows.map(a => `<div class="dx-tr"><span>${a.archived?`<strong>${esc(a.name)}</strong>`:`<a href="#/automate?id=${encodeURIComponent(a.id)}"><strong>${esc(a.name)}</strong></a>`}${a.description ? `<small class="dx-mute">${esc(a.description)}</small>` : ''}</span><span>${stateBadge(a)}</span><span>${esc(conditionText(a.condition, typeName))}</span><span>${fxList(a)}</span><span>${a.lastRunAt ? esc(whenText(a.lastRunAt)) : `<span class="dx-mute">${AUTO.never}</span>`}</span><span>${esc(personLabel(a.ownerSubjectId))}</span><span>${toggleBtn(a)}${resourceMenuButton({action:'auMenu',id:a.id,name:a.name,disabled:!!u.busy})}</span></div>`).join('')}</div>`;
  return `<div class="dx-page">${head(AUTO.title, {icon: 'bolt', sub: AUTO.sub, actions: `<button class="btn" data-a="auArchived">${u.archived?lt.showActive:lt.showArchived}</button><button class="btn" data-a="auRefresh">${AUTO.refresh}</button><button class="btn primary" data-a="auNew">${dxi('plus')}${AUTO.newAuto}</button>`})}${note(u.note)}<div class="au-bar">${searchBox(u.q, AUTO.searchPh, 'auQuery', 'au-q')}<select class="dx-input" data-in="auStateFilter" aria-label="${AUTO.detail.state}">${opt([['enabled', AUTO.state.enabled], ['paused', AUTO.state.paused]], u.stateFilter, AUTO.allStates)}</select></div>${body}</div>`;
}

// ---- detail ----
function receipt(e) {
  return `<div class="dx-card au-receipt"><strong>${esc(AUTO.effectKind[e.kind] || e.kind)}</strong> ${badge(AUTO.effectState[e.state] || e.state, FX_TONE[e.state] || 'gray')}<div>${esc(e.summary)}</div>${e.proposalId ? `<div><a class="dx-link" href="#/actions?p=${encodeURIComponent(e.proposalId)}">${AUTO.openProposal}</a></div><small class="dx-mute">${AUTO.proposalNote}</small>` : ''}${e.executionId ? `<small class="dx-mute">${phrase`Execution ${esc(e.executionId)}`}</small>` : ''}${e.deliveryId ? `<small class="dx-mute">${phrase`Delivery ${esc(e.deliveryId)}`}</small>` : ''}</div>`;
}
const triggerText = r => r.trigger.kind === 'object' && r.trigger.object
  ? `<a href="${objectHref(r.trigger.object.typeId, r.trigger.object.objectId)}">${esc(typeName(r.trigger.object.typeId))} · ${esc(objectKeyOf(r.trigger.object.typeId, r.trigger.object.objectId))}</a> <small class="dx-mute">rev ${r.trigger.object.revision}</small>`
  : esc(AUTO.scheduledFor(whenText(r.scheduledAt)));
function detail() {
  const u = autoState(), d = u.detail;
  if (!d || d.status === 'loading') return `<div class="dx-page">${skeleton(AUTO.loading)}</div>`;
  if (d.status === 'error') return `<div class="dx-page">${empty(AUTO.notFound, d.error, `<a class="btn" href="#/automate">${AUTO.all}</a>`)}</div>`;
  const a = d.item, runs = d.runs, sel = runs[d.sel];
  const table = runs.length ? `<div class="dx-table" style="--cols:150px minmax(150px,1.6fr) minmax(130px,1.2fr) 120px">${`<div class="dx-tr h">${AUTO.runCols.map(c => `<span>${c}</span>`).join('')}</div>`}${runs.map((r, i) => `<button class="dx-tr ${r === sel ? 'on' : ''}" data-a="auRun" data-value="${i}"><span>${esc(whenText(r.startedAt))}</span><span>${triggerText(r)}</span><span>${r.effects.map(e => esc(AUTO.effectKind[e.kind])).join(', ') || '—'}</span><span>${badge(AUTO.runStatus[r.status] || r.status, RUN_TONE[r.status] || 'gray')}</span></button>`).join('')}</div>` : empty(AUTO.historyEmpty, AUTO.historyEmptyText);
  const panel = sel ? `<aside class="dx-box"><header><h3>${AUTO.receipts}</h3></header>${sel.errorCode ? `<p class="dx-bad">${esc(AUTO.runError[sel.errorCode] || AUTO.runError.dependency_unavailable)}</p>` : ''}${sel.effects.map(receipt).join('') || `<p class="dx-mute">${AUTO.noReceipts}</p>`}<small class="dx-mute">${esc(whenText(sel.startedAt))}${sel.finishedAt ? ' – ' + esc(whenText(sel.finishedAt)) : ''}</small></aside>` : `<aside class="dx-box"><p class="dx-mute">${AUTO.receiptsHint}</p></aside>`;
  return `<div class="dx-page">${crumbs([[AUTO.title, '#/automate'], [a.name]])}${head(a.name, {icon: 'bolt', sub: esc(a.description || ''), actions: `<button class="btn" data-a="auArchived">${u.archived?lt.showActive:lt.showArchived}</button><button class="btn" data-a="auRefresh">${AUTO.refresh}</button>${toggleBtn(a, 'btn primary')}<button class="btn" data-a="auLifecycle" data-id="${esc(a.id)}" ${u.busy?'disabled':''}>${lt.delete}</button>`})}${note(u.note)}${kv([
    [AUTO.detail.state, stateBadge(a)], [AUTO.detail.condition, esc(conditionText(a.condition, typeName))], [AUTO.detail.effects, fxList(a)],
    [AUTO.detail.limit, esc(AUTO.detail.limitValue(a.maxExecutionsPerDay))], [AUTO.detail.next, esc(a.nextEvaluationAt ? whenText(a.nextEvaluationAt) : '—')],
    [AUTO.detail.last, esc(a.lastRunAt ? whenText(a.lastRunAt) : AUTO.never)], [AUTO.detail.owner, esc(personLabel(a.ownerSubjectId))], [AUTO.detail.created, esc(whenText(a.createdAt))]])}
  <div class="dx-hist-grid"><section class="dx-box"><header><h3>${AUTO.history} <span class="dx-count">${runs.length}</span></h3><button class="btn dx-sm" data-a="auRefresh">${AUTO.refresh}</button></header>${table}</section>${panel}</div></div>`;
}

// ---- Wizard ----
function conditionStep(w) {
  const kinds = `<div class="dx-cards two">${[['objects', W.kindObjects, W.kindObjectsHelp], ['time', W.kindTime, W.kindTimeHelp]].map(([k, n, h]) => `<button class="dx-card dx-pick ${w.kind === k ? 'on' : ''}" data-a="auKind" data-value="${k}" aria-pressed="${w.kind === k}"><strong>${n}</strong><small>${h}</small></button>`).join('')}</div>`;
  if (w.kind === 'time') {
    const runs = schedulePreview(w);
    const when = w.mode === 'cron'
      ? field(W.cronL, input('cron', w.cron, '0 9 * * 1', W.cronL), W.cronHelp)
      : `<div class="au-row">${field(W.every, input('amount', w.amount, '1', W.every, 'inputmode="numeric"'))}${field(W.unit, select('unit', w.unit, Object.keys(UNIT_SECONDS).map(k => [k, W.units[k]]), undefined, W.unit))}</div>${field(W.startAt, input('startAt', w.startAt, '2026-10-30 09:00', W.startAt), W.startHelp)}`;
    return `${kinds}<h3>${W.mode}</h3>${select('mode', w.mode, [['interval', W.interval], ['cron', W.cron]], undefined, W.mode)}${when}<h4>${W.preview}</h4>${runs ? `<ol class="au-preview">${runs.map(r => `<li>${esc(whenText(r.toISOString()))}</li>`).join('')}</ol>` : `<p class="dx-mute">${W.previewNone}</p>`}`;
  }
  const type = refs().types.find(t => t.id === w.typeId), props = filterable(type);
  const filters = w.filters.map((f, i) => {
    const prop = props.find(p => p.name === f.property), ops = OPERATORS[prop?.type] || ['eq'];
    return `<div class="au-filter">${select(`filters.${i}.property`, f.property, props.map(p => [p.name, p.displayName || p.name]), W.propPh, W.property)}${select(`filters.${i}.operator`, f.operator, ops.map(o => [o, W.ops[o]]), undefined, W.operator)}${input(`filters.${i}.value`, f.value, prop ? (prop.type === 'date' ? 'YYYY-MM-DD' : prop.type === 'timestamp' ? 'YYYY-MM-DD HH:MM' : W.value) : W.value, W.value, prop?.type === 'boolean' ? 'list="au-bool"' : '')}<button class="icon-btn dx-ibtn" data-a="auFilterDel" data-index="${i}" aria-label="${W.removeFilter}" title="${W.removeFilter}">${dxi('trash')}</button></div>`;
  }).join('');
  return `${kinds}<h3>${W.type}</h3>${select('typeId', w.typeId, refs().types.map(t => [t.id, t.displayName || t.id]), W.typePh, W.type)}
  <datalist id="au-bool"><option value="true"><option value="false"></datalist>
  <h3>${W.filters}</h3><p class="dx-mute">${W.filtersHelp}</p>${filters}${w.typeId && w.filters.length < 8 ? `<button class="btn dx-sm" data-a="auFilterAdd">${dxi('plus')}${W.addFilter}</button>` : ''}
  <h3>${W.trigger}</h3><div class="dx-cards two">${[['entered', W.entered, W.enteredHelp], ['modified', W.modified, W.modifiedHelp]].map(([k, n, h]) => `<label class="dx-card dx-pick ${w.trigger === k ? 'on' : ''}"><input type="radio" name="au-trigger" data-in="auSet" data-path="trigger" data-render="1" value="${k}" ${w.trigger === k ? 'checked' : ''}><strong>${n}</strong><small>${h}</small></label>`).join('')}</div>
  ${field(W.evalEvery, select('every', w.every, EVERY_SECONDS.map(([s, l]) => [s, phrase(l)]), undefined, W.evalEvery), W.evalHelp)}`;
}
function mapping(e, i, params, w) {
  const timeOnly = w.kind === 'time', type = refs().types.find(t => t.id === w.typeId);
  if (!params.length) return '';
  return `<h4>${W.params}</h4>${timeOnly ? `<p class="dx-mute">${W.timeOnly}</p>` : ''}${params.map(p => {
    const m = e.map?.[p.name] || {src: 'static', value: ''}, srcs = sourcesFor(p, timeOnly), base = `effects.${i}.map.${p.name}`;
    const label = p.name + (p.required ? '' : W.optional);
    if (p.kind === 'objectList') return `<div class="au-param"><strong>${esc(label)}</strong><span class="dx-mute">${W.listParam}</span></div>`;
    const names = {object: W.srcObject, objectId: W.srcObjectId, property: W.srcProperty, static: W.srcStatic};
    const value = m.src === 'property' ? select(`${base}.value`, m.value, filterableAll(type), W.propPh, label) : m.src === 'static' ? input(`${base}.value`, m.value, W.fixedPh + (p.type ? ' · ' + p.type : ''), label) : '';
    return `<div class="au-param"><strong>${esc(label)}${p.typeId ? ` <small class="dx-mute">${esc(typeName(p.typeId))}</small>` : ''}</strong>${select(`${base}.src`, m.src, srcs.map(s => [s, names[s]]), undefined, W.paramFrom, srcs.length < 2 ? 'disabled' : '')}${value}</div>`;
  }).join('')}`;
}
const filterableAll = type => (type?.properties ?? []).map(p => [p.name, p.displayName || p.name]);
function effectCard(e, i, w) {
  const r = refs(), del = `<button class="icon-btn dx-ibtn" data-a="auEffectDel" data-index="${i}" aria-label="${W.removeEffect}" title="${W.removeEffect}">${dxi('trash')}</button>`;
  let body = '';
  if (e.kind === 'action') {
    body = (r.actions.length ? field(W.actionL, select(`effects.${i}.actionId`, e.actionId, r.actions.map(a => [a.id, a.id]), W.actionPh, W.actionL)) : `<p class="dx-mute">${W.noActions}</p>`) + `<small class="dx-mute">${W.actionNote}</small>` + (e.actionId ? mapping(e, i, actionParams(r.actions.find(a => a.id === e.actionId)), w) : '');
  } else if (e.kind === 'function') {
    const versions = r.versions[e.functionId];
    body = (r.functions.length ? field(W.functionL, select(`effects.${i}.functionId`, e.functionId, r.functions.map(f => [f.id, f.displayName || f.apiName]), W.functionPh, W.functionL)) : `<p class="dx-mute">${W.noFunctions}</p>`)
      + (e.functionId ? (versions ? (versions.length ? field(W.versionL, select(`effects.${i}.version`, e.version, versions.map(v => [v.version, 'v' + v.version]), W.versionPh, W.versionL), W.functionNote) : `<p class="dx-mute">${W.noVersions}</p>`) : skeleton(AUTO.loading)) : '')
      + (e.version ? mapping(e, i, functionParams(versions?.find(v => v.version === e.version)), w) : '');
  } else {
    body = (r.dests.length ? field(W.destL, select(`effects.${i}.destinationId`, e.destinationId, r.dests.map(d => [d.id, d.name]), W.destPh, W.destL)) : `<p class="dx-mute">${W.noDests}</p>`) + field(W.labelL, input(`effects.${i}.label`, e.label, 'High humidity in a unit', W.labelL, 'maxlength="80"'), W.labelHelp);
  }
  return `<section class="dx-box au-effect"><header><h3>${i + 1} · ${AUTO.effectKind[e.kind]}</h3>${del}</header>${body}</section>`;
}
function effectsStep(w) {
  return `<h3>${W.fx}</h3><p class="dx-mute">${W.fxHelp}</p>${w.effects.map((e, i) => effectCard(e, i, w)).join('') || `<p class="dx-mute">${W.noFxYet}</p>`}${w.effects.length < 3 ? `<div class="dx-btnrow">${[['action', W.addAction], ['function', W.addFunction], ['notification', W.addNotify]].map(([k, l]) => `<button class="btn dx-sm" data-a="auEffectAdd" data-value="${k}">${dxi('plus')}${l}</button>`).join('')}</div>` : ''}`;
}
function reviewStep(w) {
  const cond = w.kind === 'time' ? conditionText({kind: 'time', schedule: (() => { try { return scheduleBody(w); } catch { return {cron: w.cron}; } })()}) : conditionText({kind: 'objects', typeId: w.typeId, filters: w.filters.map(f => ({property: f.property, operator: f.operator, value: {value: f.value}})), trigger: w.trigger}, typeName);
  const fx = w.effects.map(e => esc(e.kind === 'action' ? effectText({kind: 'action', actionId: e.actionId}) : e.kind === 'function' ? effectText({kind: 'function', functionId: refs().functions.find(f => f.id === e.functionId)?.displayName || e.functionId, version: e.version}) : effectText({kind: 'notification', destinationId: e.destinationId}, destName)));
  return `<h3>${W.settings}</h3>${field(W.name, input('name', w.name, W.namePh, W.name, 'maxlength="200"'))}${field(W.description, `<textarea class="dx-input" data-in="auSet" data-path="description" data-focus="description" maxlength="1000" aria-label="${W.description}">${esc(w.description)}</textarea>`)}${field(W.limit, input('maxPerDay', w.maxPerDay, '100', W.limit, 'inputmode="numeric"'), W.limitHelp)}
  <h3>${W.reviewT}</h3>${kv([[AUTO.detail.condition, esc(cond)], [AUTO.detail.effects, fx.join('<br>')], [W.runsAs, esc(sessionInfo.get().email || W.you)]])}<p class="dx-mute">${W.runsAsHelp}</p>`;
}
function wizard() {
  const u = autoState(), w = u.wiz;
  if (!w) return `<div class="dx-page">${skeleton(AUTO.loading)}</div>`;
  const loading = refs().status !== 'ready';
  const body = loading ? skeleton(W.loadingRefs) : w.step === 0 ? conditionStep(w) : w.step === 1 ? effectsStep(w) : reviewStep(w);
  const steps = `<ol class="dx-steps h">${W.steps.map((s, i) => `<li class="${i === w.step ? 'on' : i < w.step ? 'done' : ''}"><span>${i < w.step ? dxi('check') : i + 1}</span>${s}</li>`).join('')}</ol>`;
  const nav = `<div class="dx-btnrow">${w.step > 0 ? `<button class="btn" data-a="auPrev">${W.previous}</button>` : `<a class="btn" href="#/automate">${AUTO.all}</a>`}${w.step < 2 ? `<button class="btn primary" data-a="auNext" ${loading ? 'disabled' : ''}>${W.next}</button>` : `<button class="btn primary" data-a="auCreate" ${w.saving ? 'disabled' : ''}>${w.saving ? W.creating : W.create}</button>`}</div>`;
  return `<div class="dx-page au-wizard">${crumbs([[AUTO.title, '#/automate'], [AUTO.newAuto]])}${head(AUTO.newAuto, {icon: 'bolt', sub: w.step === 0 ? W.condHelp : ''})}${steps}${refs().failed && !loading ? `<p class="au-note bad" role="alert">${W.refsFail}</p>` : ''}${w.error ? `<p class="au-note bad" role="alert">${esc(w.error)}</p>` : ''}<div class="au-body">${body}</div>${nav}</div>`;
}

export function pageAutomateReal() {
  const p = S.ui.params || {};
  return p.new ? wizard() : p.id ? detail() : list();
}
