// AI Gateway > page of one model service (AIM-09): Permissions, Lineage, Budgets, Policies and the metrics, all from real routes.
// Rendered inside components/ai-gateway-live.js (scoped controls: data-a becomes data-gateway-a there).
import {t as tr, formatNumber, formatDate} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {gatewayOf, gatewayCheck, gatewayBody, piiText} from '../services/serving-api.js';
import {GATEWAY_USAGE_SQL, GATEWAY_USAGE_TABLE, INFERENCE_PAYLOAD_SQL, INFERENCE_PAYLOAD_TABLE} from '../services/ai-usage-api.js';

export const MODEL_PANELS = ['overview', 'routing', 'metrics', 'permissions', 'lineage', 'budgets', 'governance', 'policies'];
export const PERIODS = ['24h', '7d', '30d'];
const LABEL = {overview: 'gateway.model.overview', routing: 'gateway.model.routing', metrics: 'gateway.model.metrics', permissions: 'gateway.model.permissions', lineage: 'gateway.model.lineage', budgets: 'gateway.model.budgets', governance: 'gateway.model.governance', policies: 'gateway.model.policies'};
const num = value => value === null || value === undefined ? tr('gateway.model.notMeasured') : formatNumber(value);
const when = iso => formatDate(iso);
const usd = value => value === null || value === undefined ? tr('gateway.model.notMeasured') : '$' + value;

export function modelTabs(s, href) {
  return `<nav class="amd-tabs" role="tablist" aria-label="${esc(tr('gateway.model.tabs'))}">${MODEL_PANELS.map(k => `<a role="tab" aria-selected="${s.panel === k}" href="${href(s, {panel: k})}">${esc(tr(LABEL[k]))}${k === 'policies' ? ' <span class="gwk-beta">' + esc(tr('gateway.model.beta')) + '</span>' : ''}</a>`).join('')}</nav>`;
}

// Gateway config lives on the 'serving' routing policy, keyed by model id (Governance tab of this page).
export function servingPolicy(m, policies) { return policies.find(p => p.ref.id === 'serving' && p.allowedModels.some(ref => ref.id === m.ref.id)) ?? null; }

// Governance setup: four tasks computed from the real state of the model.
export function setupTasks(m, policies) {
  const serving = servingPolicy(m, policies), gw = gatewayOf(serving, m.ref.id);
  return [
    {key: 'usage', done: gw.usageTracking, title: tr('gateway.model.setupUsage'), note: tr('gateway.model.setupUsageNote')},
    {key: 'inference', done: gw.inferenceTable, title: tr('gateway.model.setupInference'), note: tr('gateway.model.setupInferenceNote')},
    {key: 'rate', done: ['endpoint', 'user'].some(k => gw[k].calls !== null || gw[k].tokens !== null), title: tr('gateway.model.setupRate'), note: tr('gateway.model.setupRateNote')},
    {key: 'policies', done: policies.length > 0, title: tr('gateway.model.setupPolicies'), note: tr('gateway.model.setupPoliciesNote')},
  ].map(task => ({...task, link: serving && task.key !== 'policies' ? '#/ai-gateway?tab=models&amp;id=' + encodeURIComponent(m.ref.id) + '&amp;panel=governance' : ''}));
}
export function governanceAside(m, policies, extra) {
  const tasks = setupTasks(m, policies), done = tasks.filter(x => x.done).length;
  const owner = m.createdByName || m.createdBy || '—';
  return `<aside class="agd-about"><h4>${esc(tr('gateway.model.about'))}</h4><dl><dt>${esc(tr('gateway.model.owner'))}</dt><dd>${esc(owner)}</dd></dl>${extra}<h4>${esc(tr('gateway.model.setup'))}</h4><p>${esc(tr('gateway.model.setupCount', {done, total: tasks.length}))}</p><progress value="${done}" max="${tasks.length}"></progress>${tasks.map(x => `<h4>${x.done ? '✓' : '○'} ${esc(x.title)} ${!x.done && x.link ? `<a class="btn" href="${x.link}">${esc(tr('gateway.model.setUp'))}</a>` : ''}</h4><p>${esc(x.note)}</p>`).join('')}<h4>${esc(tr('gateway.model.tags'))}</h4><span class="amd-tag">${esc(m.providerModelId)}</span></aside>`;
}

const empty = text => `<p class="gwk-empty" role="status">${esc(text)}</p>`;
const table = (heads, rows) => `<div class="afd-view-table"><table><thead><tr>${heads.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

// Panels that load on their own (activity, budgets, document agent traces): `state` is `{status, error, ...}`.
function loading(state) {
  if (!state || state.status === 'loading') return `<p role="status">${esc(tr('gateway.model.loading'))}</p>`;
  if (state.status === 'error') return `<p role="alert" class="form-error">${esc(state.error)}</p><button class="btn" data-a="gwRetry">${esc(tr('gateway.retry'))}</button>`;
  return '';
}

function chart(title, series, color, unit) {
  const w = 320, h = 90, max = Math.max(1, ...series.map(p => p.value ?? 0)), n = series.length, step = n ? w / n : w;
  const bars = series.map((p, i) => p.value === null ? '' : `<rect x="${(i * step + 1).toFixed(1)}" y="${(h - (p.value / max) * (h - 4)).toFixed(1)}" width="${Math.max(1, step - 2).toFixed(1)}" height="${((p.value / max) * (h - 4)).toFixed(1)}" fill="var(${color})"><title>${esc(when(p.start))}: ${esc(formatNumber(p.value))} ${esc(unit)}</title></rect>`).join('');
  return `<section class="agd-card agd-chart"><h4>${esc(title)}</h4><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}" width="100%" height="${h}" preserveAspectRatio="none">${bars}</svg><small>${esc(tr('gateway.model.peak', {value: formatNumber(max), unit}))}</small></section>`;
}
export function metricsPanel(s, m) {
  const a = s.activity, pending = loading(a);
  const picker = `<div class="gwk-controls" role="group" aria-label="${esc(tr('gateway.model.period'))}">${PERIODS.map(p => `<button class="btn" data-a="gwPeriod" data-value="${p}" aria-pressed="${s.period === p}">${esc(tr('gateway.model.period.' + p))}</button>`).join('')}</div>`;
  if (pending || !a) return `<div class="agd-metrics">${picker}${pending}</div>`;
  const pts = a.points;
  return `<div class="agd-metrics">${picker}<p>${esc(when(a.since))} – ${esc(when(a.through))}</p>${a.partial ? `<p role="status">${esc(tr('gateway.model.partial'))}</p>` : ''}
   <p>${esc(tr('gateway.model.totals', {calls: num(a.calls), errors: num(a.errors), input: num(a.inputTokens), output: num(a.outputTokens), cost: usd(a.costUsd)}))}</p>
   ${a.unmeasuredCalls ? `<p>${esc(tr('gateway.model.unmeasured', {n: a.unmeasuredCalls}))}</p>` : ''}
   <div class="agd-charts">${chart(tr('gateway.model.chartCalls'), pts.map(p => ({start: p.start, value: p.calls})), '--primary', tr('gateway.model.unitCalls'))}${chart(tr('gateway.model.chartErrors'), pts.map(p => ({start: p.start, value: p.errors})), '--text-3', tr('gateway.model.unitCalls'))}${chart(tr('gateway.model.chartTokens'), pts.map(p => ({start: p.start, value: p.inputTokens + p.outputTokens})), '--primary', tr('gateway.model.unitTokens'))}${chart(tr('gateway.model.chartLatency'), pts.map(p => ({start: p.start, value: p.latencyMillisP95})), '--text-3', tr('gateway.model.unitMs'))}</div></div>`;
}

const policyLink = (p, m) => p.ref.id === 'serving' ? `<a class="text-link" href="#/ai-gateway?tab=endpoints&amp;id=${encodeURIComponent(m.ref.id)}">${esc(tr('gateway.model.editPolicy'))}</a>` : `<a class="text-link" href="#/settings?section=workspace-tess">${esc(tr('gateway.model.editPolicy'))}</a>`;
export function policiesPanel(m, policies) {
  if (!policies.length) return empty(tr('gateway.model.policiesNone'));
  return `<p>${esc(tr('gateway.model.policiesNote'))}</p>` + table([tr('gateway.model.colPolicy'), tr('gateway.model.colMode'), tr('gateway.model.colVersion'), tr('gateway.model.colBudget'), tr('gateway.model.colRetention'), tr('gateway.model.colRegions'), ''],
    policies.map(p => [esc(p.ref.id), esc(p.mode), esc(p.ref.version), esc(usd(p.budgetUsd)), esc(p.retention), esc((p.regions || []).join(', ')), policyLink(p, m)]));
}

export function lineagePanel(s, m, policies) {
  const a = s.activity, docs = s.docAgents;
  const pending = loading(a);
  const agents = a?.status === 'ready' ? (a.callers.length ? `<ul>${a.callers.map(c => `<li><a class="text-link" href="#/agents?id=${encodeURIComponent(c.agent.id)}">${esc(c.agent.id)}</a> · ${esc(tr('gateway.model.calls', {n: c.calls}))} · ${esc(tr('gateway.model.lastCall', {at: when(c.lastCalledAt)}))}</li>`).join('')}</ul>` : `<p>${esc(tr('gateway.model.noAgents'))}</p>`) : '';
  const docRows = docs?.items?.length ? `<ul>${docs.items.map(d => `<li><a class="text-link" href="#/agents?id=${encodeURIComponent(d.agent.id)}">${esc(d.name || d.agent.id)}</a> · v${esc(d.version)}</li>`).join('')}</ul>` : `<p>${esc(tr('gateway.model.noDocAgents'))}</p>`;
  return `<div class="agd-layout"><section class="agd-card"><h4>${esc(tr('gateway.model.upstream'))}</h4><p>${esc(tr('gateway.model.provider'))}: <a class="text-link" href="#/ai-gateway?tab=providers&amp;id=${encodeURIComponent(m.provider.id)}">${esc(m.provider.id)}</a> · ${esc(m.providerModelId)}</p>
   <h4>${esc(tr('gateway.model.downstream'))}</h4>
   <h5>${esc(tr('gateway.model.usedByPolicies'))}</h5>${policies.length ? `<ul>${policies.map(p => `<li>${esc(p.ref.id)} · ${esc(p.mode)}</li>`).join('')}</ul>` : `<p>${esc(tr('gateway.model.policiesNone'))}</p>`}
   <h5>${esc(tr('gateway.model.usedByAgents'))}</h5>${pending}${agents}
   <h5>${esc(tr('gateway.model.usedByDocAgents'))}</h5>${docs?.status === 'error' ? `<p role="alert" class="form-error">${esc(docs.error)}</p>` : docs?.status === 'loading' || !docs ? `<p role="status">${esc(tr('gateway.model.loading'))}</p>` : docRows}
   <h5>${esc(tr('gateway.model.usedByApps'))}</h5><p>${esc(tr('gateway.model.appsNotTracked'))}</p></section></div>`;
}

export function budgetsPanel(s, m, policies) {
  const b = s.budgets, a = s.activity;
  const policyBudgets = policies.filter(p => p.budgetUsd !== undefined && p.budgetUsd !== null);
  let body = loading(b);
  if (b?.status === 'denied') body = `<p role="status">${esc(tr('gateway.model.budgetsAdminOnly'))}</p>`;
  else if (b?.status === 'ready') body = b.items.length ? table([tr('gateway.model.colBudget'), tr('gateway.model.colMonth'), tr('gateway.model.colSpent'), tr('gateway.model.colLimits')], b.items.map(x => [esc(x.name), esc(x.month), esc(x.measured ? '$' + x.spentUsd.toFixed(2) : tr('gateway.model.notMeasured')), esc(x.thresholds.map(l => '$' + l.amountUsd).join(' · '))])) : empty(tr('gateway.model.budgetsNone'));
  const own = a?.status === 'ready' ? `<p>${esc(tr('gateway.model.modelSpend', {cost: usd(a.costUsd), period: tr('gateway.model.period.' + a.period)}))}</p>` : '';
  return `<div class="agd-layout"><section class="agd-card"><h4>${esc(tr('gateway.model.budgetsWorkspace'))}</h4><p>${esc(tr('gateway.model.budgetsNote'))}</p>${body}${own}
   <h4>${esc(tr('gateway.model.budgetsPolicy'))}</h4>${policyBudgets.length ? table([tr('gateway.model.colPolicy'), tr('gateway.model.colBudget')], policyBudgets.map(p => [esc(p.ref.id), esc(usd(p.budgetUsd))])) : empty(tr('gateway.model.budgetsPolicyNone'))}</section></div>`;
}

// Governance tab (moved here from Serving > endpoint, where the reference product now marks it legacy): usage tracking, inference table, rate limits,
// fallbacks and AI Guardrails of this model service. `s.gov` is {status, policy, draft, error, busy}; saving makes a new version of the serving policy.
export function governancePanel(s, m) {
  const g = s.gov;
  if (!g || g.status === 'loading') return `<p role="status">${esc(tr('gateway.model.loading'))}</p>`;
  if (g.status === 'error') return `<p role="alert" class="form-error">${esc(g.error)}</p><button class="btn" data-a="gwRetry">${esc(tr('gateway.retry'))}</button>`;
  if (g.status === 'unserved') return empty(tr('gateway.model.govNotServed'));
  const d = g.draft, off = g.busy ? 'disabled' : '', problem = gatewayCheck(d);
  const check = (key, label, disabled = '') => `<label class="srv-check"><input type="checkbox" data-in="gwGov" data-key="${key}" ${d[key] ? 'checked' : ''} ${off} ${disabled}> <span>${esc(label)}</span></label>`;
  const num = (key, label) => `<label class="agd-provider-field">${esc(label)}<input class="gwk-input" inputmode="numeric" maxlength="12" aria-label="${esc(label)}" placeholder="${esc(tr('gateway.model.govNoLimit'))}" value="${esc(d[key])}" data-in="gwGov" data-key="${key}" ${off}></label>`;
  const pii = (key, label) => `<label class="agd-provider-field">${esc(label)}<select class="gwk-input" aria-label="${esc(label)}" data-in="gwGov" data-key="${key}" ${off}>${['none', 'block', 'mask'].map(v => `<option value="${v}" ${d[key] === v ? 'selected' : ''}>${esc(piiText(v))}</option>`).join('')}</select></label>`;
  const others = g.policy.allowedModels.filter(ref => ref.id !== m.ref.id), noModel = !d.safetyModel;
  const classifier = `<label class="agd-provider-field">${esc(tr('gateway.model.govSafetyModel'))}<select class="gwk-input" aria-label="${esc(tr('gateway.model.govSafetyModel'))}" data-in="gwGov" data-key="safetyModel" ${g.busy || !others.length ? 'disabled' : ''}><option value="">${esc(tr('gateway.model.govChoose'))}</option>${others.map(ref => `<option value="${esc(ref.id)}" ${ref.id === d.safetyModel ? 'selected' : ''}>${esc(ref.id)}</option>`).join('')}</select></label>`;
  const safety = (key, label) => check(key, label, noModel && !d[key] ? 'disabled' : '');
  const sqlLink = (sql, table) => `<a class="text-link" href="#/sql-editor?new=1&amp;catalog=system&amp;schema=ai&amp;sql=${encodeURIComponent(sql)}" title="${esc(tr('serving.usageTrackingLink'))}">${esc(table)}</a>`;
  const section = (title, hint, body) => `<div class="agd-start"><h4>${esc(title)}</h4><p>${hint}</p>${body}</div>`;
  const t = key => tr('gateway.model.' + key);
  return `<div class="agd-layout"><section class="agd-card"><p>${esc(t('govNote'))}</p>${g.error ? `<p role="alert" class="form-error">${esc(g.error)}</p>` : ''}
   ${section(t('govUsage'), `${esc(t('govUsageHint'))} ${sqlLink(GATEWAY_USAGE_SQL, GATEWAY_USAGE_TABLE)}`, check('usageTracking', t('govUsageCheck')))}
   ${section(t('govInference'), `${esc(t('govInferenceHint'))} ${sqlLink(INFERENCE_PAYLOAD_SQL, INFERENCE_PAYLOAD_TABLE)}`, check('inferenceTable', t('govInferenceCheck')))}
   ${section(t('govRate'), esc(t('govRateHint')), `<div class="gwk-controls">${num('epCalls', t('govEpCalls'))}${num('epTokens', t('govEpTokens'))}${num('userCalls', t('govUserCalls'))}${num('userTokens', t('govUserTokens'))}</div>`)}
   ${section(t('govGuard'), esc(t('govGuardHint')), `<div class="gwk-controls">${pii('inputPii', t('govInPii'))}${pii('outputPii', t('govOutPii'))}${classifier}</div>${safety('inputSafety', t('govInSafety'))}${safety('outputSafety', t('govOutSafety'))}`)}
   ${section(t('govFallback'), esc(t('govFallbackHint')), check('fallbackEnabled', t('govFallbackCheck')))}
   ${section(t('govRoute'), esc(t('govRouteHint')), `<label class="srv-check"><input type="checkbox" disabled aria-disabled="true"> <span>${esc(t('govRouteNo'))}</span></label>`)}
   <footer class="gwk-create-foot"><span role="status">${esc(problem)}</span><button class="btn" data-a="gwGovReset" ${off}>${esc(t('govReset'))}</button><button class="btn primary" data-a="gwGovSave" ${g.busy || problem ? 'disabled' : ''}>${esc(t('govSave'))}</button></footer></section></div>`;
}
// What the Save button sends: the serving policy with this model's gateway entry replaced, and the etag the server must still match (If-Match).
export function governanceRequest(g, id) { return {body: gatewayBody({existing: g.policy, endpoint: id, draft: g.draft}), etag: g.policy.etag}; }
