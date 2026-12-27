// AI Gateway > Govern menu (AIM-04): Traces and Agent Configuration, from real routes.
// Rendered inside components/ai-gateway-live.js (scoped controls: data-a becomes data-gateway-a there).
import {phrase, t as tr, formatNumber, formatDate} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {personLabel} from '../services/people.js';

const when = iso => formatDate(iso);
const num = value => value === null || value === undefined ? tr('gateway.model.notMeasured') : formatNumber(value);
const crumbs = title => `<nav class="gwk-crumbs"><a href="#/ai-gateway">${esc(tr('playground.gatewayName'))}</a> › ${esc(title)}</nav>`;
export const TRACE_STATUS = ['succeeded', 'failed', 'canceled', 'refused', 'invalid_output', 'unfinished', 'running', 'accepted'];

// One list for both sources: gateway invocations and document agent traces.
export function unifyTraces(gateway, docs) {
  const fromGateway = (gateway?.items ?? []).map(x => ({source: 'gateway', id: x.id, at: x.createdAt, model: x.model.id, agent: x.agent.id, status: x.state, millis: x.latencyMillis, input: x.inputTokens, output: x.outputTokens, by: x.requestedBy, detail: [[tr('gateway.traces.mode'), x.mode], [tr('gateway.traces.attempts'), String(x.attempts)], [tr('gateway.traces.cost'), x.costUsd === null ? tr('gateway.model.notMeasured') : '$' + x.costUsd]], spans: []}));
  const fromDocs = (docs?.items ?? []).map(x => ({source: 'agent', id: x.id, at: x.startedAt, model: x.model.id, agent: x.agent.id, status: x.status, millis: Math.round(x.durationMicros / 1000), input: x.inputTokens, output: x.outputTokens, by: x.requestedBy, detail: [[tr('gateway.traces.kind'), x.kind], [tr('gateway.traces.version'), 'v' + x.version], [tr('gateway.traces.modelCalls'), String(x.modelCalls)], [tr('gateway.traces.inputChars'), num(x.inputChars)]], spans: x.spans}));
  return [...fromGateway, ...fromDocs].sort((a, b) => b.at.localeCompare(a.at));
}
export function filterTraces(rows, f) {
  const q = (f.query || '').trim().toLowerCase();
  return rows.filter(r => (!f.source || r.source === f.source) && (!f.status || r.status === f.status) && (!q || [r.id, r.model, r.agent, r.by].join(' ').toLowerCase().includes(q)));
}

export function tracesView(s) {
  const t = s.traces, title = tr('gateway.govern.traces.title');
  if (s.status === 'error') return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p role="alert" class="form-error">${esc(s.error)}</p><button class="btn" data-a="gwRetry">${esc(tr('gateway.retry'))}</button></section>`;
  if (!t || t.status === 'loading') return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p role="status">${esc(tr('gateway.model.loading'))}</p></section>`;
  const rows = filterTraces(unifyTraces(t.gateway, t.docs), t.filter), picked = rows.find(r => r.source + ':' + r.id === t.selected);
  const select = (key, values, label) => `<label>${esc(label)} <select class="gwk-input" data-in="gwTraceFilter" data-key="${key}"><option value="">${esc(tr('gateway.traces.all'))}</option>${values.map(([v, text]) => `<option value="${esc(v)}" ${t.filter[key] === v ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
  const errors = [t.gatewayError, t.docsError].filter(Boolean).map(e => `<p role="alert" class="form-error">${esc(e)}</p>`).join('');
  const detail = picked ? `<section class="agd-card" aria-label="${esc(tr('gateway.traces.detail'))}"><h4>${esc(tr('gateway.traces.detail'))}</h4><dl><dt>${esc(tr('gateway.traces.id'))}</dt><dd>${esc(picked.id)}</dd><dt>${esc(tr('gateway.traces.source'))}</dt><dd>${esc(tr('gateway.traces.source.' + picked.source))}</dd><dt>${esc(tr('gateway.traces.time'))}</dt><dd>${esc(when(picked.at))}</dd><dt>${esc(tr('gateway.traces.model'))}</dt><dd>${esc(picked.model)}</dd><dt>${esc(tr('gateway.traces.agent'))}</dt><dd>${esc(picked.agent)}</dd><dt>${esc(tr('gateway.traces.requestedBy'))}</dt><dd>${esc(picked.by)}</dd>${picked.detail.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>${picked.spans.length ? `<h4>${esc(tr('gateway.traces.spans'))}</h4><ul>${picked.spans.map(x => `<li>${esc(x.name)} · +${esc(num(x.offsetMicros / 1000))} ms · ${esc(num(x.durationMicros / 1000))} ms</li>`).join('')}</ul>` : ''}<p>${esc(tr('gateway.traces.noContent'))}</p></section>` : '';
  const body = rows.length ? `<div class="afd-view-table"><table><thead><tr>${['time', 'source', 'agent', 'model', 'status', 'duration', 'tokens', 'requestedBy'].map(k => `<th>${esc(tr('gateway.traces.' + k))}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr><td><button class="btn" data-a="gwTraceOpen" data-value="${esc(r.source + ':' + r.id)}" aria-pressed="${picked === r}">${esc(when(r.at))}</button></td><td>${esc(tr('gateway.traces.source.' + r.source))}</td><td>${esc(r.agent)}</td><td>${esc(r.model)}</td><td>${esc(phrase(r.status))}</td><td>${r.millis === null ? esc(tr('gateway.model.notMeasured')) : esc(num(r.millis)) + ' ms'}</td><td>${esc(num(r.input))} / ${esc(num(r.output))}</td><td>${esc(r.by)}</td></tr>`).join('')}</tbody></table></div>` : `<p role="status">${esc(tr('gateway.traces.empty'))}</p>`;
  return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p>${esc(tr('gateway.traces.note'))}</p>${errors}<div class="gwk-controls">${select('source', [['gateway', tr('gateway.traces.source.gateway')], ['agent', tr('gateway.traces.source.agent')]], tr('gateway.traces.source'))}${select('status', TRACE_STATUS.map(v => [v, v]), tr('gateway.traces.status'))}<input type="search" class="gwk-input" aria-label="${esc(tr('gateway.traces.search'))}" placeholder="${esc(tr('gateway.traces.search'))}" value="${esc(t.filter.query)}" data-in="gwTraceFilter" data-key="query" data-focus="gateway-traces-query"></div>${body}${t.partial ? `<p role="status">${esc(tr('gateway.model.partial'))}</p>` : ''}${detail}</section>`;
}

export function agentConfigView(s) {
  const c = s.agentConfig, title = tr('gateway.govern.agentConfig.title');
  if (s.status === 'error') return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p role="alert" class="form-error">${esc(s.error)}</p><button class="btn" data-a="gwRetry">${esc(tr('gateway.retry'))}</button></section>`;
  if (!c || c.status === 'loading') return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p role="status">${esc(tr('gateway.model.loading'))}</p></section>`;
  if (c.status === 'error') return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p role="alert" class="form-error">${esc(c.error)}</p><button class="btn" data-a="gwRetry">${esc(tr('gateway.retry'))}</button></section>`;
  const rows = c.items.map(({agent, spec}) => `<tr><td><a class="text-link" href="#/agents?id=${encodeURIComponent(agent.ref.id)}">${esc(agent.name)}</a></td><td>${esc(agent.kind === 'ie' ? tr('gateway.agentConfig.ie') : tr('gateway.agentConfig.tc'))}</td><td>${esc(phrase(agent.state))}</td><td>${spec ? esc(spec.model.id) : '—'}</td><td>${spec ? esc(spec.policy) : '—'}</td><td>${spec ? esc(num(spec.maxOutputTokens)) : '—'}</td><td>${agent.latestVersion ? 'v' + esc(agent.latestVersion) : '—'}</td><td>${esc(personLabel(agent.ownerSubjectId))}</td><td>${esc(tr('gateway.agentConfig.tracingOn', {days: c.storage?.retentionDays ?? 30}))}</td></tr>`).join('');
  const table = c.items.length ? `<div class="afd-view-table"><table><thead><tr>${['name', 'type', 'state', 'model', 'policy', 'maxTokens', 'version', 'owner', 'tracing'].map(k => `<th>${esc(tr('gateway.agentConfig.' + k))}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p role="status">${esc(tr('gateway.agentsEmpty'))}</p>`;
  return `<section class="gwk agd-list">${crumbs(title)}<h1>${esc(title)}</h1><p>${esc(tr('gateway.agentConfig.note'))}</p>${table}<p><button class="btn" disabled title="${esc(tr('gateway.agentConfig.externalWhy'))}">${esc(tr('gateway.agentConfig.external'))}</button> ${esc(tr('gateway.agentConfig.externalWhy'))}</p></section>`;
}
