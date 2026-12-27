// DAT-178 T6: Monitor and Benchmark of a Tess Agent on the real API (/v1/tess-agents/{id}/health and /benchmarks). Only people who manage the agent see them.
// Layout follows the reference Tess space (Monitor: questions with ratings and filters, weekly numbers; Benchmarks: reference questions a person picks,
// run in bulk, Good / Bad / Manual review needed). Added for Datacube: latency, cost, error and fallback numbers, compute queue and cold start,
// and the prompt and model version on every bad rating. The answer and the sources of a question show only if the viewer can read those sources now.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {personLabel} from '../services/people.js';

export function newHealthState() {
  return {range: '7d', rating: 'all', status: 'all', open: null, data: null, detail: null, detailError: null, loading: true, error: null, forbidden: false,
    bench: null, benchLoading: true, benchError: null, selected: {}, form: null, busy: false, added: {}};
}

const money = v => v === null || v === undefined ? '—' : '$' + Number(v).toFixed(3);
const secs = ms => ms === null || ms === undefined ? '—' : ms >= 60000 ? Math.round(ms / 60000 * 10) / 10 + ' min' : ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms';
const when = iso => typeof iso === 'string' && iso.length >= 16 ? iso.slice(0, 16).replace('T', ' ') : '—';
const badge = (kind, label) => `<span class="gh-badge gh-${kind}">${esc(label)}</span>`;
const ratingBadge = r => r === 'good' ? badge('good', t('health.good')) : r === 'bad' ? badge('bad', t('health.bad')) : badge('none', t('health.notRated'));
const statusBadge = q => q.status === 'error' ? badge('bad', t('health.statusError')) : q.status === 'fallback' ? badge('warn', t('health.statusFallback')) : badge('good', t('health.statusOk'));
const person = id => personLabel(id) || id;
const questionText = q => q.question ?? t('health.notSaved');

function kpi(label, value, note) { return `<div class="gh-kpi"><span class="gh-kpi-l">${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></div>`; }
function bars(days) {
  const values = days.map(d => d.questions), max = Math.max(1, ...values);
  return `<div class="gh-bars" role="img" aria-label="${esc(t('health.perDay'))}">${days.map(d => `<span class="gh-bar" title="${d.questions}" style="--h:${Math.round(d.questions / max * 100)}%"><i></i><em>${esc(d.day.slice(8))}</em></span>`).join('')}</div>`;
}
const select = (label, action, value, options) => `<label class="gh-filter"><span>${esc(label)}</span><select data-in="${action}" aria-label="${esc(label)}">${options.map(([v, l]) => `<option value="${v}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
const blocked = () => `<div class="gh"><div class="gh-main"><section class="gh-sec" role="alert"><h2>${esc(t('health.blockedTitle'))}</h2><p class="gh-hint">${esc(t('health.blockedBody'))}</p></section></div></div>`;
const failure = (message, retry) => `<div class="gh"><div class="gh-main"><p class="gh-warn" role="alert">${esc(message)}</p><p><button type="button" class="btn" data-a="${retry}">${esc(t('health.retry'))}</button></p></div></div>`;

function questionRow(q, h) {
  return `<tr class="gh-row" aria-selected="${h.open === q.id}"><td>${esc(when(q.at))}</td><td>${esc(person(q.userId))}</td><td class="gh-q"><button type="button" class="gh-link" data-a="ghOpen" data-id="${esc(q.id)}">${esc(questionText(q))}</button></td><td>${ratingBadge(q.rating)}</td><td>${statusBadge(q)}</td><td class="gh-n">${esc(secs(q.latencyMs))}</td><td class="gh-n">${esc(money(q.costUsd))}</td></tr>`;
}
function reviewRow(r, h) {
  const added = r.inBenchmarks || h.added[r.messageId];
  return `<tr><td class="gh-q">${esc(r.question)}</td><td>${esc(person(r.userId))}</td><td><code>${esc(r.promptVersion || '—')}</code></td><td><code>${esc(r.model || '—')}</code></td><td>${added ? badge('good', t('health.inBenchmarks')) : `<button type="button" class="btn small" data-a="ghToBenchmark" data-conversation="${esc(r.conversationId)}" data-message="${esc(r.messageId)}"${h.busy ? ' disabled' : ''}>${esc(t('health.addToBenchmarks'))}</button>`}</td></tr>`;
}
function drawer(h) {
  if (!h.open) return '';
  const d = h.detail, q = d?.question;
  const body = h.detailError ? `<p class="gh-warn" role="alert">${esc(h.detailError)}</p>` : !d ? `<p class="gh-hint" role="status">${esc(t('health.loading'))}</p>` : `
  <p class="gh-dq">${esc(questionText(q))}</p>
  ${d.sourcesHidden ? `<p class="gh-warn" role="note">${esc(t('health.sourcesHidden'))}</p>` : d.answer ? `<p class="gh-ans">${esc(d.answer)}</p>` : `<p class="gh-hint">${esc(t('health.noAnswer'))}</p>`}
  <dl class="gh-meta"><dt>${esc(t('health.user'))}</dt><dd>${esc(person(q.userId))}</dd><dt>${esc(t('health.rating'))}</dt><dd>${ratingBadge(q.rating)}</dd><dt>${esc(t('health.promptVersion'))}</dt><dd><code>${esc(q.promptVersion || '—')}</code></dd><dt>${esc(t('health.model'))}</dt><dd><code>${esc(q.model || '—')}</code></dd><dt>${esc(t('health.cost'))}</dt><dd>${esc(money(q.costUsd))}</dd>${q.status === 'fallback' ? `<dt>${esc(t('health.fallback'))}</dt><dd>${esc(t('health.fallbackUsed'))}</dd>` : ''}${d.errorCode ? `<dt>${esc(t('health.error'))}</dt><dd><code>${esc(d.errorCode)}</code></dd>` : ''}${d.sourcesHidden ? '' : `<dt>${esc(t('health.sources'))}</dt><dd>${esc(String(d.sourceCount))}</dd>`}</dl>
  <h4>${esc(t('health.steps'))}</h4>${d.steps.length ? `<ol class="gh-steps">${d.steps.map(step => `<li><span>${esc(step.name)}</span><b>${esc(secs(step.ms))}</b></li>`).join('')}</ol>` : `<p class="gh-hint">${esc(t('health.noSteps'))}</p>`}
  ${q.coldStart ? `<p class="gh-warn">${esc(t('health.coldNote', {time: secs(q.computeWaitMs)}))}</p>` : ''}
  ${q.messageId && q.rating !== 'none' ? `<div class="gh-dact">${(d.addedFromDetail || h.added[q.messageId]) ? badge('good', t('health.inBenchmarks')) : `<button type="button" class="btn primary" data-a="ghToBenchmark" data-conversation="${esc(q.conversationId)}" data-message="${esc(q.messageId)}"${h.busy ? ' disabled' : ''}>${esc(t('health.addToBenchmarks'))}</button>`}</div>` : ''}`;
  return `<aside class="gh-drawer" aria-label="${esc(t('health.questionDetail'))}"><div class="gh-dh"><h3>${esc(t('health.questionDetail'))}</h3><button type="button" class="gr-ib" data-a="ghClose" aria-label="${esc(t('health.close'))}">×</button></div>${body}</aside>`;
}

export function monitorView(u) {
  const h = u.health;
  if (h.forbidden) return blocked();
  if (h.error && !h.data) return failure(h.error, 'ghRetry');
  if (!h.data) return `<div class="gh"><div class="gh-main"><p class="gh-hint" role="status">${esc(t('health.loading'))}</p></div></div>`;
  const w = h.data.metrics, rows = h.data.questions, bad = h.data.badRatings;
  return `<div class="gh"><div class="gh-main">${h.error ? `<p class="gh-warn" role="alert">${esc(h.error)}</p>` : ''}
  <div class="gh-sec"><h2>${esc(t(h.range === '1d' ? 'health.today' : 'health.thisWeek'))}</h2><div class="gh-kpis">
    ${kpi(t('health.questions'), String(w.questions), t('health.activeUsers', {count: w.users}))}
    ${kpi(t('health.latency'), `${secs(w.latencyP50Ms)} / ${secs(w.latencyP95Ms)}`, t('health.p50p95'))}
    ${kpi(t('health.costPerQuestion'), money(w.costPerQuestionUsd), t('health.costTotal', {total: money(w.costTotalUsd)}))}
    ${kpi(t('health.errorRate'), w.errorRate + '%', t('health.fallbackRate', {rate: w.fallbackRate}))}
    ${kpi(t('health.goodRatings'), w.goodShare === null ? '—' : w.goodShare + '%', t('health.ratedOf', {rated: w.rated, good: w.good, bad: w.bad}))}
    ${kpi(t('health.computeWait'), secs(w.computeWaitP95Ms), t('health.coldStarts', {count: w.coldStarts, last: secs(w.lastColdStartMs)}))}
  </div>${bars(h.data.daily)}</div>
  <div class="gh-sec"><div class="gh-sh"><h2>${esc(t('health.questionsList'))}</h2><div class="gh-filters">
    ${select(t('health.time'), 'ghRange', h.range, [['1d', t('health.today')], ['7d', t('health.last7')]])}
    ${select(t('health.rating'), 'ghRating', h.rating, [['all', t('health.all')], ['good', t('health.good')], ['bad', t('health.bad')], ['none', t('health.notRated')]])}
    ${select(t('health.status'), 'ghStatus', h.status, [['all', t('health.all')], ['ok', t('health.statusOk')], ['fallback', t('health.statusFallback')], ['error', t('health.statusError')]])}
  </div></div>
  <table class="gh-table"><thead><tr><th>${esc(t('health.when'))}</th><th>${esc(t('health.user'))}</th><th>${esc(t('health.question'))}</th><th>${esc(t('health.rating'))}</th><th>${esc(t('health.status'))}</th><th class="gh-n">${esc(t('health.latencyShort'))}</th><th class="gh-n">${esc(t('health.cost'))}</th></tr></thead><tbody>${rows.length ? rows.map(q => questionRow(q, h)).join('') : `<tr><td colspan="7" class="gh-empty">${esc(t('health.noRows'))}</td></tr>`}</tbody></table>${h.data.questionsTotal > rows.length ? `<p class="gh-hint">${esc(t('health.showingFirst', {shown: rows.length, total: h.data.questionsTotal}))}</p>` : ''}</div>
  <div class="gh-sec"><h2>${esc(t('health.reviewQueue'))}</h2><p class="gh-hint">${esc(t('health.reviewHint'))}</p>
  <table class="gh-table"><thead><tr><th>${esc(t('health.question'))}</th><th>${esc(t('health.user'))}</th><th>${esc(t('health.promptVersion'))}</th><th>${esc(t('health.model'))}</th><th></th></tr></thead><tbody>${bad.length ? bad.map(r => reviewRow(r, h)).join('') : `<tr><td colspan="5" class="gh-empty">${esc(t('health.noBad'))}</td></tr>`}</tbody></table></div></div>
  ${drawer(h)}</div>`;
}

const resultBadge = r => r === 'good' ? badge('good', t('health.good')) : r === 'bad' ? badge('bad', t('health.bad')) : r === 'manual' ? badge('warn', t('health.manualReview')) : r === 'error' ? badge('bad', t('health.error')) : r === 'running' ? badge('none', t('health.running')) : badge('none', t('health.notRun'));
function caseForm(f) {
  return `<form class="gh-form" data-submit="ghSave"><h3>${esc(t('health.addBenchmark'))}</h3>
  <label>${esc(t('health.question'))}<textarea data-in="ghField" data-field="question" rows="2">${esc(f.question)}</textarea></label>
  <label>${esc(t('health.referenceSql'))}<textarea data-in="ghField" data-field="expected" rows="3">${esc(f.expected)}</textarea></label>
  <div class="gh-dact"><button type="button" class="btn" data-a="ghFormCancel">${esc(t('health.cancel'))}</button><button type="submit" class="btn primary"${f.busy ? ' disabled' : ''}>${esc(t('health.addBenchmark'))}</button></div></form>`;
}
const sourceText = c => c.source.kind === 'rating' ? t('health.fromResponse', {user: person(c.source.askedBy), date: when(c.createdAt).slice(0, 10)}) : t('health.writtenBy', {user: person(c.createdBy)});
const REASONS = {
  not_found: 'health.reason.not_found', generated_sql_unavailable: 'health.reason.generated_sql_unavailable', reference_sql_unavailable: 'health.reason.reference_sql_unavailable',
  generated_failed: 'health.reason.generated_failed', reference_failed: 'health.reason.reference_failed', result_truncated: 'health.reason.result_truncated',
  interrupted: 'health.reason.interrupted', capability_unsupported: 'health.reason.capability_unsupported'};
export const errorReason = code => t(REASONS[code] || 'health.reason.other');
// The reason comes from the latest execution that brought this case (the list comes from the youngest to the oldest).
export const lastErrorCode = (h, caseId) => { for (const run of h.bench?.evaluations || []) { const r = (run.results || []).find(x => x.caseId === caseId); if (r) return r.state === 'error' ? r.errorCode || null : null; } return null; };
const resultCell = (h, c) => resultBadge(c.lastResult) + (c.lastResult === 'error' ? `<p class="gh-hint">${esc(errorReason(lastErrorCode(h, c.id)))}</p>` : '');
export const isRunning = h => !!h.bench?.evaluations?.some(e => e.state === 'running');
export function benchmarkView(u) {
  const h = u.health;
  if (h.forbidden) return blocked();
  if (h.benchError && !h.bench) return failure(h.benchError, 'ghRetry');
  if (!h.bench) return `<div class="gh"><div class="gh-main"><p class="gh-hint" role="status">${esc(t('health.loading'))}</p></div></div>`;
  const running = isRunning(h) || h.busy, picked = h.bench.cases.filter(c => h.selected[c.id]).length, max = h.bench.maxCasesPerRun;
  return `<div class="gh"><div class="gh-main">${h.benchError ? `<p class="gh-warn" role="alert">${esc(h.benchError)}</p>` : ''}${h.notice ? `<p class="gh-hint" role="status">${esc(h.notice)}</p>` : ''}
  <div class="gh-sh"><div><h2>${esc(t('health.benchmarks'))}</h2><p class="gh-hint">${esc(t('health.benchmarkHint', {max}))}</p></div><div class="gh-filters">
    <button type="button" class="btn" data-a="ghAddCase">${esc(t('health.addBenchmark'))}</button>
    <button type="button" class="btn"${picked && picked <= max && !running ? '' : ' disabled'} data-a="ghRunSelected">${esc(t('health.runSelected'))}</button>
    <button type="button" class="btn primary"${running || !h.bench.cases.length ? ' disabled' : ''} data-a="ghRunAll">${esc(isRunning(h) ? t('health.running') : t('health.runBenchmarks'))}</button></div></div>
  ${h.form ? caseForm(h.form) : ''}
  <table class="gh-table"><thead><tr><th></th><th>${esc(t('health.question'))}</th><th>${esc(t('health.referenceSql'))}</th><th>${esc(t('health.pickedFrom'))}</th><th>${esc(t('health.lastResult'))}</th><th>${esc(t('health.lastRun'))}</th></tr></thead><tbody>${h.bench.cases.length ? h.bench.cases.map(c => `<tr><td><input type="checkbox" data-in="ghPick" data-id="${esc(c.id)}" aria-label="${esc(t('health.select'))}"${h.selected[c.id] ? ' checked' : ''}></td><td class="gh-q">${esc(c.question)}</td><td class="gh-q">${c.referenceSql ? `<code>${esc(c.referenceSql)}</code>` : `<span class="gh-hint">${esc(t('health.noReference'))}</span>`}</td><td>${esc(sourceText(c))}</td><td>${resultCell(h, c)}</td><td>${esc(c.lastRunAt ? when(c.lastRunAt) : '—')}</td></tr>`).join('') : `<tr><td colspan="6" class="gh-empty">${esc(t('health.noCases'))}</td></tr>`}</tbody></table>
  <div class="gh-sec"><h2>${esc(t('health.evaluations'))}</h2><table class="gh-table"><thead><tr><th>${esc(t('health.evaluation'))}</th><th>${esc(t('health.status'))}</th><th>${esc(t('health.accuracy'))}</th><th>${esc(t('health.createdBy'))}</th></tr></thead><tbody>${h.bench.evaluations.length ? h.bench.evaluations.map(r => `<tr><td>${esc(when(r.startedAt))}</td><td>${esc(r.state === 'running' ? t('health.running') : r.state === 'interrupted' ? t('health.interrupted') : t('health.finished'))}</td><td>${esc(r.accuracy === null ? '—' : r.accuracy + '%')}</td><td>${esc(person(r.startedBy))}</td></tr>`).join('') : `<tr><td colspan="4" class="gh-empty">${esc(t('health.noEvaluations'))}</td></tr>`}</tbody></table></div></div></div>`;
}
export const healthView = u => u.roomView === 'benchmark' ? benchmarkView(u) : monitorView(u);
