// DAT-133: Agent Studio on the real API (list, editor, test chat, versions and run log).
import {esc} from '../core/utils.js';
import {STUDIO as t} from '../core/studio-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {dxi, badge, head, empty, kv, crumbs, searchBox, ibtn} from './dx-kit.js';
import {studioState, ownSession, ownAgent} from '../actions/agent-studio-real.js';
import {personLabel} from '../services/people.js';
import '../styles/pages/agent-studio-real.css';
import {evaluationView,evaluationTabs,evaluationsPage} from './evaluations-real.js';
import {phrase, intlLocale, t as tr} from '../core/i18n.js';

const note = n => n ? `<p class="ast-note ${n.ok ? 'ok' : 'bad'}" role="${n.ok ? 'status' : 'alert'}">${esc(n.text)}</p>` : '';
const when = iso => iso ? new Date(iso).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
const stateBadge = a => a.publishedVersion ? badge(t.published(a.publishedVersion), 'ok') : badge(t.notPublished, 'gray');
const toolText = tool => tool.kind === 'objects' ? t.toolSummary.objects(tool.objectTypes.join(', '))
  : tool.kind === 'semantic' ? t.toolSummary.semantic(tool.indexIds.join(', '))
  : tool.kind === 'function' ? t.toolSummary.function(tool.functionId, tool.version) : t.toolSummary.action(tool.actionIds.join(', '));

function list() {
  const u = studioState(), l = u.list;
  if (l.status === 'idle' || l.status === 'loading') return `<div class="dx-page">${skeleton(t.loading)}</div>`;
  if (l.status === 'error') return `<div class="dx-page">${empty(t.loadFail, l.error, `<button class="btn" data-a="stRetry">${t.retry}</button>`)}</div>`;
  const q = u.q.trim().toLowerCase(), rows = l.items.filter(a => !q || a.definition.name.toLowerCase().includes(q));
  const body = !l.items.length ? empty(t.emptyT, t.emptyText, `<button class="btn primary" data-a="stNew">${dxi('plus')}${t.newAgent}</button>`)
    : !rows.length ? empty(t.noMatch, '')
    : `<div class="dx-table" style="--cols:minmax(220px,2fr) 150px 90px minmax(160px,1.4fr) 140px 40px"><div class="dx-tr h">${t.cols.map(c => `<span>${c}</span>`).join('')}<span></span></div>${rows.map(a => `<div class="dx-tr"><span><a href="#/agent-studio?id=${encodeURIComponent(a.id)}"><strong>${esc(a.definition.name)}</strong></a></span><span>${stateBadge(a)}</span><span>${a.publishedVersion ? 'v' + a.publishedVersion : '—'}</span><span>${a.definition.tools.length}</span><span>${esc(personLabel(a.ownerSubjectId))}</span><span>${removeAgent(a)}</span></div>`).join('')}</div>`;
  return `<div class="dx-page">${head(t.title, {icon: 'bot', sub: t.sub, actions: `<button class="btn primary" data-a="stNew">${dxi('plus')}${t.newAgent}</button>`})}${l.items.length ? `<div class="dx-bar-row">${searchBox(u.q, t.search, 'stQuery', 'st-q')}</div>` : ''}${body}${deleteDialog(u)}</div>`;
}

const field = (label, control, hint = '') => `<label class="ast-field"><span>${esc(label)}</span>${control}${hint ? `<small class="dx-mute">${esc(hint)}</small>` : ''}</label>`;
function toolsBlock(u, draft) {
  const opts = u.refs[u.kind] || [];
  const cards = draft.tools.map((x, i) => `<div class="dx-card dx-row"><span class="dx-tile">${dxi({objects: 'search', semantic: 'doc', function: 'flow', action: 'bolt'}[x.kind])}</span><span class="dx-card-t"><strong>${esc(x.name)}</strong><small>${esc(t.kinds[x.kind])} · ${esc(toolText(x))}</small></span>${ibtn('close', t.remove, 'stToolDel', `data-value="${i}"`)}</div>`).join('');
  return `<h3>${t.tools}</h3>${cards || `<p class="dx-mute">${t.noTools}</p>`}<div class="ast-add"><select class="dx-input" data-in="stKind" aria-label="${t.addTool}">${Object.keys(t.kinds).map(k => `<option value="${k}" ${u.kind === k ? 'selected' : ''}>${esc(t.kinds[k])}</option>`).join('')}</select>
    <select class="dx-input" data-in="stTarget" aria-label="${esc(t.pick[u.kind])}"><option value="">${esc(opts.length || u.refs.status !== 'ready' ? t.pickNone : t.noOptions)}</option>${opts.map(o => `<option value="${esc(o.id)}" ${u.target === o.id ? 'selected' : ''}>${esc(o.label)}${o.version ? ' · v' + esc(o.version) : ''}</option>`).join('')}</select>
    <button class="btn dx-sm" data-a="stToolAdd" ${u.target ? '' : 'disabled'}>${dxi('plus')}${t.addTool}</button></div><small class="dx-mute">${esc(t.kindHelp[u.kind])}</small>`;
}
function variablesBlock(draft) {
  const rows = draft.variables.map((v, i) => `<div class="ast-var"><input class="dx-input" data-in="stVar" data-index="${i}" data-path="name" data-focus="stv-n${i}" value="${esc(v.name)}" placeholder="${t.varName}" aria-label="${t.varName}"><input class="dx-input" data-in="stVar" data-index="${i}" data-path="description" data-focus="stv-d${i}" value="${esc(v.description)}" placeholder="${t.varDesc}" aria-label="${t.varDesc}">${ibtn('close', t.remove, 'stVarDel', `data-value="${i}"`)}</div>`).join('');
  return `<h3>${t.variables}</h3><p class="dx-mute">${t.variablesHint}</p>${rows || `<p class="dx-mute">${t.noVariables}</p>`}<button class="btn dx-sm" data-a="stVarAdd">${dxi('plus')}${t.addVar}</button>`;
}
function steps(turn) {
  if (!turn.steps.length) return '';
  return `<details class="ast-steps"><summary>${t.steps(turn.steps.length)}</summary><ol>${turn.steps.map(s => `<li class="${s.state}"><strong>${esc(t.tool[s.tool] || s.title)}</strong> ${badge(t.step[s.state], s.state === 'failed' ? 'bad' : s.state === 'done' ? 'ok' : 'warn')}<small class="dx-mute">${esc(s.input)}</small><span>${esc(s.output)}</span></li>`).join('')}</ol></details>`;
}
function citations(turn) {
  if (!turn.citations.length) return '';
  return `<details class="ast-steps" open><summary>${t.sources(turn.citations.length)}</summary><ol>${turn.citations.map(c => `<li><strong>${esc(c.title)}</strong><small class="dx-mute">${esc(c.excerpt)}</small></li>`).join('')}</ol></details>`;
}
function messages(rows) {
  return rows.map(m => m.role === 'user' ? `<div class="dx-msg u">${esc(m.text)}</div>`
    : `<div class="dx-msg a"><small>${esc(t.agent.toUpperCase())}</small><p>${esc(m.turn.state === 'failed' ? m.turn.error : m.turn.answer)}</p>${citations(m.turn)}${steps(m.turn)}${m.turn.proposal ? `<div class="ast-note ok">${esc(t.proposalMade)} <a href="#/approvals">${t.openApprovals}</a></div>` : ''}</div>`).join('');
}
function chat(u, agent) {
  const c = u.test;
  if (!agent.publishedVersion) return `<section class="dx-chat"><div class="dx-chat-b">${empty(t.test, t.needPublish)}</div></section>`;
  const declared = agent.definition.variables[0];
  const bar = `<div class="dx-chat-h">${declared ? `<input class="dx-input sm ast-sel" data-in="stSelection" data-focus="st-sel" value="${esc(c.selection)}" placeholder="${esc(t.selection)}" aria-label="${esc(t.selection)}" ${c.session ? 'disabled' : ''}>` : ''}<span class="grow"></span><button class="btn dx-sm" data-a="stStart" ${c.status === 'starting' ? 'disabled' : ''}>${c.session ? t.newSession : t.start}</button></div>`;
  if (!c.session) return `<section class="dx-chat">${bar}<div class="dx-chat-b"><p class="dx-mute">${t.testHint}</p>${note(c.error ? {ok: false, text: c.error} : null)}</div></section>`;
  return `<section class="dx-chat">${bar}<div class="dx-chat-b" data-keep="st-chat" role="log" aria-live="polite">${messages(c.messages)}${c.status === 'busy' ? `<p class="dx-mute" role="status">${t.thinking}</p>` : ''}</div>${note(c.error ? {ok: false, text: c.error} : null)}
    <div class="ast-mode"><select class="dx-input sm" data-in="stMode" aria-label="${t.modeHint}"><option value="ask" ${c.mode === 'ask' ? 'selected' : ''}>${t.ask}</option>${agent.definition.tools.some(x => x.kind === 'action') ? `<option value="act" ${c.mode === 'act' ? 'selected' : ''}>${t.propose}</option>` : ''}</select></div>
    <div class="dx-composer"><input class="dx-input" data-in="stDraft" data-focus="st-draft" value="${esc(c.draft)}" placeholder="${esc(t.placeholder)}" aria-label="${esc(t.placeholder)}"><button class="btn primary" data-a="stSend" aria-label="${t.send}" ${c.status === 'busy' ? 'disabled' : ''}>${dxi('send')}</button></div></section>`;
}
const removeButton = s => ownSession(s) ? ibtn('trash', tr('studio.delete.title'), 'stDelAsk', `data-id="${esc(s.id)}" data-focus="st-del-${esc(s.id)}"`) : '';
const removeAgent = a => ownAgent(a) ? ibtn('trash', tr('studio.agentDelete.title'), 'stAgentDelAsk', `data-id="${esc(a.id)}" data-focus="st-del-${esc(a.id)}"`) : '';
function deleteDialog(u) {
  const d = u.deleting; if (!d) return '';
  const off = d.busy ? 'disabled' : '', text = key => esc(d.agent && ['title', 'confirm'].includes(key) ? tr('studio.agentDelete.' + key, {name: d.agent.definition.name}) : tr('studio.delete.' + key, {name: d.session?.title}));
  return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="st-del-title" aria-describedby="st-del-text"><header><h2 id="st-del-title">${text('title')}</h2><button type="button" class="icon-btn" data-a="stDelCancel" aria-label="${text('close')}" ${off}>${dxi('close')}</button></header><form><p id="st-del-text">${text('confirm')}</p>${d.error ? `<div class="form-error" role="alert">${esc(d.error)}</div>` : ''}<footer><button class="btn" type="button" data-a="stDelCancel" data-focus="st-del-cancel" ${off}>${text('cancel')}</button><button class="btn danger" type="button" data-a="stDelConfirm" ${off}>${text('item')}</button></footer></form></section></div>`;
}
function logs(u) {
  const g = u.logs;
  if (u.logOpen) {
    const s = u.logOpen;
    return `<button class="btn dx-sm" data-a="stCloseLog">${dxi('back')}${t.log}</button>${removeButton(s)}<h5>${esc(s.title)}</h5><small class="dx-mute">${esc(personLabel(s.subjectId))} · v${s.version} · ${esc(when(s.createdAt))}</small>${s.turns.map(turn => `<div class="ast-turn"><div class="dx-msg u">${esc(turn.prompt)}</div>${turn.steps.length ? steps(turn) : `<small class="dx-mute">${t.steps(0)}</small>`}${turn.citations.length ? `<small class="dx-mute">${t.sources(turn.citations.length)}: ${turn.citations.map(c => esc(c.title)).join('; ')}</small>` : ''}${turn.proposal ? `<small>${esc(t.proposalMade)}</small>` : ''}${turn.state === 'failed' ? `<small class="ast-bad">${esc(turn.error || '')}</small>` : ''}</div>`).join('')}`;
  }
  if (g.status === 'loading' || g.status === 'idle') return skeleton(t.loading);
  return `<h5 class="dx-mute">${t.logHint}</h5>${g.items.length ? `<ul class="dx-ul ast-log">${g.items.map(s => `<li><span class="grow"><strong>${esc(s.title)}</strong><small class="dx-mute">${esc(personLabel(s.subjectId))} · v${s.version} · ${esc(t.turns(s.turns.length))} · ${esc(when(s.updatedAt))}</small></span><button class="btn dx-sm" data-a="stOpenLog" data-id="${esc(s.id)}">${t.log}</button>${removeButton(s)}</li>`).join('')}</ul>` : `<p class="dx-mute">${t.noLog}</p>`}`;
}
function versions(u) {
  const v = u.logs.versions;
  return v.length ? `<ul class="dx-ul">${v.map(x => `<li><span class="grow"><strong>v${x.version}</strong><small class="dx-mute">${esc(x.definition.name)} · ${esc(t.by)} ${esc(personLabel(x.publishedBy))} · ${esc(when(x.publishedAt))} · ${phrase`${x.definition.tools.length} tool(s)`}</small></span></li>`).join('')}</ul>` : `<p class="dx-mute">${t.noVersions}</p>`;
}
function editor() {
  const u = studioState(), d = u.detail;
  if (d.status === 'idle' || d.status === 'loading') return `<div class="dx-page">${skeleton(t.loading)}</div>`;
  if (d.status === 'missing') return `<div class="dx-page">${empty(t.notFound, t.notFoundText, `<a class="btn" href="#/agent-studio">${t.back}</a>`)}</div>`;
  if (d.status === 'error') return `<div class="dx-page">${empty(t.loadFail, d.error, `<button class="btn" data-a="stRetry">${t.retry}</button>`)}</div>`;
  const a = d.agent, draft = d.draft;
  const side = `<aside class="dx-agr"><div class="dx-agcard"><span class="dx-tile">${dxi('bot')}</span><strong>${esc(a.definition.name)}</strong></div><nav class="dx-tabs mini">${[['log', t.log], ['versions', t.versions]].map(([k, l]) => `<button class="${u.tab === k ? 'on' : ''}" data-a="stTab" data-value="${k}">${l}</button>`).join('')}</nav>${u.tab === 'log' ? logs(u) : versions(u)}</aside>`;
  const form = `<aside class="dx-agl ast-form">${field(t.fields.name, `<input class="dx-input" data-in="stField" data-path="name" data-focus="stf-name" value="${esc(draft.name)}" maxlength="200">`)}${field(t.fields.description, `<input class="dx-input" data-in="stField" data-path="description" data-focus="stf-desc" value="${esc(draft.description)}" maxlength="2000">`)}${field(t.fields.instructions, `<textarea class="dx-input ast-text" data-in="stField" data-path="instructions" data-focus="stf-ins" rows="7" maxlength="8000">${esc(draft.instructions)}</textarea>`, t.hints.instructions)}${field(t.fields.model, `<input class="dx-input" data-in="stField" data-path="modelPolicy" data-focus="stf-model" value="${esc(draft.modelPolicy)}">`, t.hints.model)}${toolsBlock(u, draft)}${variablesBlock(draft)}</aside>`;
  return `<div class="dx-ag"><header class="dx-edh"><span class="dx-tile">${dxi('bot')}</span><div class="dx-bc"><small>${t.crumb}</small><strong>${esc(a.definition.name)}</strong></div>${stateBadge(a)}<span class="grow"></span>${removeAgent(a)}<a class="btn" href="#/agent-studio">${t.back}</a><button class="btn" data-a="stSave">${t.save}</button><button class="btn primary" data-a="stPublish" ${u.busy ? 'disabled' : ''}>${u.busy ? t.publishing : t.publish}</button></header>${note(u.note)}${evaluationTabs('studio',a.id,JSON.stringify(a.definition)!==JSON.stringify(draft))}${evaluationView()?evaluationsPage('studio',a.id,a.definition.name):`<div class="dx-agb">${form}${chat(u, a)}${side}</div>`}${deleteDialog(u)}</div>`;
}
export function pageAgentStudioReal() {
  return (studioState(), (new URLSearchParams(location.hash.split('?')[1] || '').get('id') ? editor() : list()));
}
