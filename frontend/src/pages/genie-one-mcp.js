// DAT-206: "MCP servers" area of Customizations (next to Skills and Connectors). Real state from the server: connection, discovered / reviewed / enabled tools,
// last sync, and the person's own pending requests. Text that comes from a server (names, descriptions) is shown as plain, escaped data.
import {esc} from '../core/utils.js';
import {phrase, intlLocale,t} from '../core/i18n.js';
import {oi,skeleton} from '../components/genie-one-ui.js';
import {toast} from '../ui/toast.js';
import {render} from '../shell/render.js';
import {mcpApi, serverBody, reviewBody, mcpError, AUTH_KINDS, CALL_STATES, RISKS, CLASSES} from '../services/tess-mcp-api.js';

export const mcpState = {status: 'idle', admin: false, servers: [], calls: [], open: null, details: {}, form: null, review: null, busy: null, error: null};
const when = value => value ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : 'never';
const short = digest => String(digest || '').slice(7, 19);
const emptyForm = () => ({name: '', url: '', authKind: 'service_credential', domains: '', credential: ''});

export async function mcpLoad() {
  const s = mcpState;
  s.status = 'loading'; s.error = null; render();
  try {
    const [servers, calls] = await Promise.all([mcpApi.servers(), mcpApi.calls()]);
    s.admin = servers.admin; s.servers = servers.items; s.calls = calls.items; s.status = 'ready';
    if (s.open && !s.servers.some(item => item.serverId === s.open)) s.open = null;
    if (s.open) s.details[s.open] = await mcpApi.detail(s.open);
  } catch (error) { s.status = 'error'; s.error = mcpError(error); }
  render();
}
async function act(label, fn, done) {
  const s = mcpState;
  if (s.busy) return;
  s.busy = label; render();
  try { await fn(); if (done) toast(done); await mcpLoad(); }
  catch (error) { toast(mcpError(error), true); await mcpLoad().catch(() => {}); }
  finally { s.busy = null; render(); }
}

const stateBadge = server => server.state === 'disabled' ? `<span class="one-mcp-tag off">${phrase`Disabled`}</span>`
  : server.lastSyncStatus === 'error' ? `<span class="one-mcp-tag bad">${phrase`Error: ${esc(server.lastSyncError || phrase('unknown'))}`}</span>`
  : server.lastSyncStatus === 'ok' ? `<span class="one-mcp-tag ok">${phrase`Connected`}</span>` : `<span class="one-mcp-tag">${phrase`Not synced yet`}</span>`;
const toolLabel = tool => tool.state === 'schema_changed' ? phrase('Changed by the server: off until reviewed again') : tool.state === 'removed' ? phrase('No longer offered by the server') : tool.state === 'pending_review' ? phrase('Discovered: off until reviewed') : tool.enabled ? phrase('On') : phrase('Reviewed, off');

function toolRow(server, tool) {
  const form = mcpState.review?.server === server.serverId && mcpState.review.tool === tool.name ? mcpState.review.form : null;
  const review = tool.review;
  return `<li class="one-mcp-tool"><div class="one-mcp-tool-head"><strong>${esc(tool.name)}</strong><span class="one-mcp-tag${tool.enabled ? ' ok' : tool.state === 'schema_changed' ? ' bad' : ''}">${esc(toolLabel(tool))}</span><span class="one-mcp-digest" title="${phrase`Schema version (digest)`}">${esc(short(tool.schemaDigest))}</span></div>
  <p class="one-mcp-note"><em>${phrase`Server description (untrusted, only you see it):`}</em> ${esc(tool.description || phrase('none'))}</p>
  ${review ? `<p class="one-mcp-note">${esc(review.mode === 'write' ? phrase('Write') : phrase('Read'))} · ${phrase`risk ${esc(review.risk)} · data ${esc(review.classification)}${review.approvalRequired ? phrase(' · needs approval') : ''} · reviewed by ${esc(tool.reviewedBy || '')}`}</p>` : ''}
  ${form ? `<div class="one-mcp-form"><label>${phrase`What it does (the model sees only this)`}<input data-in="mcpReviewField" data-field="description" value="${esc(form.description)}" maxlength="300"></label>
    <label>${phrase`Kind`}<select data-in="mcpReviewField" data-field="mode"><option value="read"${form.mode !== 'write' ? ' selected' : ''}>${phrase`Read`}</option><option value="write"${form.mode === 'write' ? ' selected' : ''}>${phrase`Write (always a proposal with Approve)`}</option></select></label>
    <label>${phrase`Risk`}<select data-in="mcpReviewField" data-field="risk">${RISKS.map(r => `<option${form.risk === r ? ' selected' : ''}>${r}</option>`).join('')}</select></label>
    <label>${phrase`Data classification`}<select data-in="mcpReviewField" data-field="classification">${CLASSES.map(c => `<option${form.classification === c ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
    <label class="one-mcp-check"><input type="checkbox" data-in="mcpReviewField" data-field="enabled"${form.enabled !== false ? ' checked' : ''}> ${phrase`Turn on after saving`}</label>
    <div class="one-mcp-actions"><button class="one-pill small dark" data-a="mcpReviewSave">${phrase`Save review`}</button><button class="one-pill small" data-a="mcpReviewCancel">${phrase`Cancel`}</button></div></div>`
  : `<div class="one-mcp-actions">${tool.state !== 'removed' ? `<button class="one-pill small" data-a="mcpReviewOpen" data-server="${esc(server.serverId)}" data-tool="${esc(tool.name)}">${review && tool.state === 'reviewed' ? phrase('Edit review') : phrase('Review')}</button>` : ''}${tool.state === 'reviewed' ? `<button class="one-pill small" data-a="mcpToolToggle" data-server="${esc(server.serverId)}" data-tool="${esc(tool.name)}" data-on="${tool.enabled ? '0' : '1'}">${tool.enabled ? phrase('Turn off') : phrase('Turn on')}</button>` : ''}</div>`}</li>`;
}

function serverCard(server) {
  const open = mcpState.open === server.serverId, detail = mcpState.details[server.serverId];
  const t = server.tools;
  return `<div class="one-mcp-server"><div class="one-mcp-head"><strong>${esc(server.name)}</strong>${stateBadge(server)}<span class="one-spacer"></span><span class="one-mcp-note">${esc(AUTH_KINDS[server.authKind] || '')}</span></div>
  <p class="one-mcp-note">${esc(server.url)}<br>${phrase`Allowed domains: ${esc(server.egressDomains.join(', '))}`}</p>
  <p class="one-mcp-note">${phrase`${t.total} tool(s) · ${t.pendingReview} to review · ${t.reviewed} reviewed · ${t.enabled} on${t.schemaChanged ? phrase` · ${t.schemaChanged} changed by the server` : ''} · last sync ${esc(when(server.lastSyncAt))}`}</p>
  <div class="one-mcp-actions"><button class="one-pill small dark" data-a="mcpSync" data-id="${esc(server.serverId)}"${mcpState.busy ? ' disabled' : ''}>${mcpState.busy === 'sync:' + server.serverId ? phrase('Syncing…') : phrase('Discover tools')}</button><button class="one-pill small" data-a="mcpOpen" data-id="${esc(server.serverId)}">${open ? phrase('Hide tools') : phrase('Review tools')}</button><button class="one-pill small" data-a="mcpServerState" data-id="${esc(server.serverId)}" data-state="${server.state === 'active' ? 'disabled' : 'active'}">${server.state === 'active' ? phrase('Disable') : phrase('Enable')}</button>${server.authKind === 'person_oauth' ? `<button class="one-pill small" data-a="mcpConnect" data-id="${esc(server.serverId)}">${phrase`Connect my token`}</button>` : ''}</div>
  ${open ? (detail ? `<ul class="one-mcp-tools">${detail.toolList.length ? detail.toolList.map(tool => toolRow(server, tool)).join('') : `<li class="one-mcp-note">${phrase`No tools yet. Use "Discover tools".`}</li>`}</ul>` : skeleton('cards', 1)) : ''}</div>`;
}

function callRow(call) {
  const id = esc(call.callId), btn = (op, label, extra = '') => `<button class="one-pill small${op === 'approve' ? ' dark' : ''}" data-a="mcpCallDo" data-id="${id}" data-op="${op}"${extra}>${label}</button>`;
  return `<li class="one-mcp-call"><div><strong>${esc(call.tool)}</strong> <span class="one-mcp-tag${call.state === 'succeeded' || call.state === 'reconciled_applied' ? ' ok' : ['failed', 'effect_uncertain'].includes(call.state) ? ' bad' : ''}">${esc(CALL_STATES[call.state] || call.state)}</span></div>
  <p class="one-mcp-note">${call.mode === 'write' ? phrase('Write request') : phrase('Read')} · ${esc(when(call.createdAt))}${call.failureCode ? ` · ${esc(call.failureCode)}` : ''}</p>
  <div class="one-mcp-actions">${call.state === 'proposed' ? btn('approve', phrase('Approve and send')) + btn('reject', phrase('Reject')) + btn('cancel', phrase('Cancel')) : ''}${call.state === 'executing' ? btn('cancel', phrase('Stop')) : ''}${call.state === 'effect_uncertain' ? `<span class="one-mcp-note">${phrase`Check the other system, then confirm:`}</span>${btn('reconcile', phrase('It was applied'), ' data-outcome="applied"')}${btn('reconcile', phrase('It was not applied'), ' data-outcome="not_applied"')}` : ''}</div></li>`;
}

export function mcpPage(subnav) {
  const s = mcpState;
  const head = `<h1 class="one-title">${phrase`MCP servers`}</h1><p class="one-mcp-note">${phrase`Remote MCP servers your workspace admin allows. Tools start off; each one is reviewed before Tess can use it. Reads run with your permissions; writes are only proposals you approve.`}</p>`;
  if (s.status === 'error') return `<div class="one-split-page">${subnav}<div class="one-page">${head}<p class="one-empty-line">${esc(s.error || phrase('Unable to load MCP servers.'))}</p><button class="one-pill small" data-a="mcpReload">${phrase`Try again`}</button></div></div>`;
  if (s.status !== 'ready') return `<div class="one-split-page">${subnav}<div class="one-page">${head}${skeleton('cards', 3)}</div></div>`;
  const f = s.form;
  const form = f ? `<div class="one-mcp-form"><label>${phrase`Name`}<input data-in="mcpField" data-field="name" value="${esc(f.name)}" maxlength="120"></label>
    <label>${phrase`Server address (https)`}<input data-in="mcpField" data-field="url" value="${esc(f.url)}" placeholder="https://mcp.example.com/mcp"></label>
    <label>${phrase`Allowed domains (space or comma separated; must include the server host)`}<input data-in="mcpField" data-field="domains" value="${esc(f.domains)}" placeholder="mcp.example.com"></label>
    <label>${esc(t('mcpServers.catalog'))}<input data-in="mcpField" data-field="catalog" value="${esc(f.catalog || '')}" maxlength="63" autocomplete="off" spellcheck="false" placeholder="main"></label>
    <label>${esc(t('mcpServers.schema'))}<input data-in="mcpField" data-field="schema" value="${esc(f.schema || '')}" maxlength="63" autocomplete="off" spellcheck="false" placeholder="default"></label>
    <p class="one-mcp-note">${esc(t('mcpServers.locationHelp'))}</p>
    <label>${phrase`Authentication`}<select data-in="mcpField" data-field="authKind">${Object.entries(AUTH_KINDS).map(([k, v]) => `<option value="${k}"${f.authKind === k ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
    ${f.authKind === 'service_credential' ? `<label>${phrase`Service credential (stored in the vault, never shown again)`}<input type="password" autocomplete="off" data-in="mcpField" data-field="credential" value="${esc(f.credential)}"></label>` : ''}
    <div class="one-mcp-actions"><button class="one-pill small dark" data-a="mcpCreate"${s.busy ? ' disabled' : ''}>${phrase`Add server`}</button><button class="one-pill small" data-a="mcpFormToggle">${phrase`Cancel`}</button></div></div>` : '';
  const servers = s.admin ? `<div class="one-page-head"><h2 class="one-h4">${phrase`Servers`}</h2><span class="one-spacer"></span>${f ? '' : `<button class="one-pill dark small" data-a="mcpFormToggle">${oi('plus')}${phrase`Add server`}</button>`}</div>${form}${s.servers.length ? s.servers.map(serverCard).join('') : `<p class="one-empty-line">${phrase`No MCP servers yet.`}</p>`}` : `<p class="one-mcp-note">${phrase`Only a workspace admin can add or review servers. Your own requests appear below.`}</p>`;
  const calls = `<div class="one-page-head"><h2 class="one-h4">${phrase`My MCP requests`}</h2></div>${s.calls.length ? `<ul class="one-mcp-calls">${s.calls.map(callRow).join('')}</ul>` : `<p class="one-empty-line">${phrase`Nothing waiting for you.`}</p>`}`;
  return `<div class="one-split-page">${subnav}<div class="one-page">${head}${servers}${calls}</div></div>`;
}

export const MCP_ACTIONS = {
  mcpReload() { void mcpLoad(); },
  mcpFormToggle() { mcpState.form = mcpState.form ? null : emptyForm(); render(); },
  mcpField(el) { if (mcpState.form) { mcpState.form[el.dataset.field] = el.value; if (el.dataset.field === 'authKind') render(); } },
  mcpCreate() { try { const body = serverBody(mcpState.form); void act('create', async () => { await mcpApi.create(body); mcpState.form = null; }, phrase('Server added. Use "Discover tools" next.')); } catch (error) { toast(error.message, true); } },
  mcpOpen(el) { const id = el.dataset.id; mcpState.open = mcpState.open === id ? null : id; mcpState.review = null; if (mcpState.open) void mcpLoad(); else render(); },
  mcpSync(el) { const id = el.dataset.id; void act('sync:' + id, () => mcpApi.sync(id), phrase('Tools discovered. New or changed tools stay off until you review them.')); },
  mcpServerState(el) { const {id, state} = el.dataset; void act('state', () => mcpApi.setState(id, state), state === 'active' ? phrase('Server enabled.') : phrase('Server disabled: its tools are hidden right away.')); },
  mcpConnect(el) { const id = el.dataset.id, value = window.prompt(phrase('Paste your personal token for this server. It goes straight to the vault.')); if (value && value.trim()) void act('connect', () => mcpApi.connect(id, value.trim()), phrase('Your token was saved.')); },
  mcpReviewOpen(el) {
    const {server, tool} = el.dataset, detail = mcpState.details[server]?.toolList.find(item => item.name === tool);
    if (!detail) return;
    const r = detail.review;
    mcpState.review = {server, tool, form: {description: r?.description ?? '', mode: r?.mode ?? 'read', risk: r?.risk ?? 'low', classification: r?.classification ?? 'internal', approvalRequired: r?.approvalRequired ?? false, enabled: true}};
    render();
  },
  mcpReviewField(el) { const r = mcpState.review; if (!r) return; r.form[el.dataset.field] = el.type === 'checkbox' ? el.checked : el.value; if (el.dataset.field === 'mode') render(); },
  mcpReviewCancel() { mcpState.review = null; render(); },
  mcpReviewSave() {
    const r = mcpState.review; if (!r) return;
    try { const tool = mcpState.details[r.server].toolList.find(item => item.name === r.tool), body = reviewBody(tool, r.form); void act('review', async () => { await mcpApi.review(r.server, r.tool, body); mcpState.review = null; }, phrase('Review saved.')); }
    catch (error) { toast(error.message, true); }
  },
  mcpToolToggle(el) { const {server, tool, on} = el.dataset; void act('toggle', () => mcpApi.enable(server, tool, on === '1'), on === '1' ? phrase('Tool turned on.') : phrase('Tool turned off.')); },
  mcpCallDo(el) {
    const {id, op, outcome} = el.dataset;
    void act('call', () => mcpApi.decide(id, op, op === 'reconcile' ? {outcome} : {}), op === 'approve' ? phrase('Request sent.') : op === 'reject' ? phrase('Request rejected.') : op === 'cancel' ? phrase('Stopped.') : phrase('Thanks, recorded.'));
  },
};
