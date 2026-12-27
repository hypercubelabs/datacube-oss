// AI Gateway > Agent Integrations (AIM-06): connects Claude Code and Codex to the models of this workspace.
// Rendered inside components/ai-gateway-live.js (scoped controls: data-a becomes data-gateway-a there).
import {t as tr, formatNumber} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {settingsHref} from '../core/settings-navigation.js';
import {gi} from './gw-kit.js';
import {CODING_AGENTS, agentConfig, agentRun} from '../services/coding-agents.js';

const x = (key, params) => esc(tr('gateway.codingAgents.' + key, params));
export const TOKENS_HREF = settingsHref('developer') + '&view=access-tokens';
// What the page shows now: the program, its models and the chosen one (the first when the choice is not on the list).
export function agentChoice(s) {
  const agent = CODING_AGENTS.find(a => a.id === s.codingAgent) ?? CODING_AGENTS[0];
  const models = s.codingAgents?.find(item => item.id === agent.id)?.models ?? [];
  return {agent, models, model: models.find(m => m.id === s.codingModels?.[agent.id]) ?? models[0] ?? null};
}
export const agentText = (s, what, origin = location.origin) => {
  const {agent, model} = agentChoice(s);
  return model ? what === 'run' ? agentRun(agent.id) : agentConfig(agent.id, model, origin) : '';
};
const step = (n, title, body) => `<h4><span class="agd-step">${n}</span> ${title}</h4>${body}`;
const code = (s, what, label) => `<div class="agd-code"><pre tabindex="0" aria-label="${label}">${esc(agentText(s, what))}</pre><button class="btn" data-a="gwAgentCopy" data-value="${what}" data-focus="gw-agent-copy-${what}">${x('copy')}</button></div>`;

export function codingAgentsView(s) {
  const title = x('title'), top = `<nav class="gwk-crumbs"><a href="#/ai-gateway">${esc(tr('playground.gatewayName'))}</a> › ${title}</nav><h1>${title}</h1>`;
  const page = body => `<section class="gwk agd-list agd-agents">${top}${body}</section>`;
  if (s.status === 'error') return page(`<p role="alert" class="form-error">${esc(s.error)}</p><button class="btn" data-a="gwRetry">${esc(tr('gateway.retry'))}</button>`);
  if (!s.codingAgents) return page(`<p role="status">${esc(tr('gateway.model.loading'))}</p>`);
  const {agent, models, model} = agentChoice(s), codex = agent.id === 'codex';
  const tabs = `<nav class="amd-tabs" role="tablist" aria-label="${x('program')}">${CODING_AGENTS.map(a => `<button role="tab" aria-selected="${a.id === agent.id}" data-a="gwAgentPick" data-value="${a.id}" data-focus="gw-agent-${a.id}">${esc(a.name)}</button>`).join('')}</nav>`;
  if (!model) return page(`<p>${x('intro')}</p>${tabs}<div class="gwk-empty"><div><strong>${x('empty', {agent: agent.name})}</strong></div><div>${x(codex ? 'emptyCodex' : 'emptyClaude')}</div><a class="btn" href="#/ai-gateway?tab=providers">${x('seeProviders')}</a></div>`);
  const label = m => m.name === m.id ? m.id : `${m.id} (${m.name})`;
  const picker = `<label class="gwk-select full"><span class="gwk-select-face"><span class="gwk-select-text">${esc(label(model))}</span>${gi('chev')}</span><select aria-label="${x('model')}" data-in="gwAgentModel" data-focus="gw-agent-model">${models.map(m => `<option value="${esc(m.id)}"${m === model ? ' selected' : ''}>${esc(label(m))}</option>`).join('')}</select></label>`;
  const steps = step(1, x('stepModel'), picker)
    + step(2, x('stepToken'), `<p>${x('tokenHelp')}</p><a class="btn" href="${TOKENS_HREF}">${x('tokenButton')}</a>`)
    + step(3, x('stepConfig', {file: agent.file}), `<p>${x(codex ? 'configHelpCodex' : 'configHelpClaude')}</p>${code(s, 'config', x('configLabel', {file: agent.file}))}`)
    + step(4, x('stepRun', {agent: agent.name}), `<p>${x(codex ? 'runHelpCodex' : 'runHelpClaude')}</p>${code(s, 'run', x('runLabel'))}`);
  const about = `<aside class="agd-about"><h4>${x('aboutTitle')}</h4><p>${x('aboutAccess')}</p><p>${x('aboutLimits')}</p><p>${x('aboutText')}</p><p><a href="#/ai-gateway?tab=traces">${x('usage')}</a></p><h4>${x('model')}</h4><dl><dt>${x('provider')}</dt><dd>${esc(model.name)}</dd><dt>${x('context')}</dt><dd>${x('tokens', {n: formatNumber(model.contextTokens)})}</dd></dl></aside>`;
  return page(`<p>${x('intro')}</p>${tabs}<div class="agd-layout"><section class="agd-card"><div class="agd-start">${steps}</div></section>${about}</div>`);
}
