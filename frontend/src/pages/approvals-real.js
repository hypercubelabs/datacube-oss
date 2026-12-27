// DAT-136: Approvals. One inbox for what waits for a decision: Action proposals (also those an automation made) and Tess memory suggestions.
// Each item shows where it comes from, what changes, who asked, when and which objects it touches. Decisions go to the owner of each origin.
import {esc} from '../core/utils.js';
import {APR} from '../core/approvals-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {badge, head, empty, dateText} from './dx-kit.js';
import {dateTimeText} from './object-dates.js';
import {aprState, objectTitle, actionOf} from '../actions/approvals.js';
import {phrase, t, formatCurrency} from '../core/i18n.js';
import {definitionOf} from '../services/action-labels.js';
import {personLabel} from '../services/people.js';
import {changeLines, requesterText} from '../services/approvals-bodies.js';
import {objectHref, objectKeyOf} from '../services/object-links.js';
import {propertyLabel, typeLabel, valueText} from '../services/action-labels.js';

const STATE_LABEL = {...Object.fromEntries(APR.states), expired: phrase('Expired'), invalidated: phrase('Invalidated')};
const STATE_TONE = {approved: 'ok', rejected: 'bad', expired: 'gray', invalidated: 'warn'};
// Concrete type by display name (in an Action on interface, each object shows its type).
const typeName = (u, typeId) => u.typeRows?.[typeId]?.displayName || typeLabel(typeId);
const objectLink = (o, u) => { const title = objectTitle(u, o), key = objectKeyOf(o.typeId, o.objectId); return `<a href="${objectHref(o.typeId, o.objectId)}">${title ? `${esc(title)}</a> <small class="dx-mute">${esc(typeName(u, o.typeId))} · ${esc(key)}</small>` : `${esc(typeName(u, o.typeId))} · ${esc(key)}</a>`}`; };

// Property display name, type read by the ontology API when opening details; without it, the technical name.
const propertyName = (u, typeId, name) => u.typeRows?.[typeId]?.properties?.find(p => p.name === name)?.displayName || propertyLabel(typeId, name);
// Proposed value with the formatting of the property (Value formatting → Currency), such as Explorer and the chip; without it, as the server ordered.
const proposedValue = (u, c, line) => {
  const f = u.typeRows?.[c.typeId]?.properties?.find(p => p.name === c.property)?.valueFormatting, v = c.proposed?.value;
  if (v === null || v === undefined || typeof v === 'object') return line.value;
  if (c.proposed.type === 'date') return dateText(v);
  if (c.proposed.type === 'timestamp') return dateTimeText(v);
  return f?.kind === 'currency' ? formatCurrency(v, f) : String(valueText(c.typeId, c.property, v));
};
// Card summary of an Action proposal: the first three changes by property display name and formatted value (the server
// summary uses the technical name, which is for API and Tess). Memory hint keeps the server summary.
function summary(item, u) {
  if (item.origin !== 'action') return item.summary;
  const lines = changeLines(item), shown = lines.map((line, i) => [line, item.changes[i]]).filter(([line]) => line.kind === 'property').slice(0, 3);
  return shown.length ? shown.map(([line, c]) => `${propertyName(u, c.typeId, c.property)}: ${proposedValue(u, c, line)}`).join(', ') : item.summary;
}
function changes(item, u) {
  const lines = changeLines(item);
  if (!lines.length) return '';
  return `<h4 class="dx-label">${APR.changes}</h4><ul class="apr-changes">${lines.map((c, i) => c.kind === 'text'
    ? `<li><span class="dx-mute">${APR.memoryText}</span> <q>${esc(c.text)}</q></li>`
    : `<li>${objectLink({typeId: c.typeId, objectId: c.objectId}, u)} · <strong>${esc(propertyName(u, c.typeId, c.property))}</strong> → <code>${esc(proposedValue(u, item.changes[i], c))}</code> <small class="dx-mute">${APR.newValue}</small></li>`).join('')}</ul>`;
}
function decideBox(item, u, open) {
  const d = u.deciding;
  if (!d || d.id !== item.ref.id) return '';
  const approve = d.decision === 'approve', apply = approve && item.origin === 'action';
  // The box summarizes up to 50 property changes. Links and exclusions require prior proposal.
  const review = apply && (!item.changes.length || item.changes.length >= 50 || item.objects.length >= 50);
  const confirm = apply ? APR.approveAndApply : approve ? APR.confirmApprove : APR.confirmReject;
  const preview = apply && !open ? changes(item, u) || item.objects.map(o => objectLink(o, u)).join(' · ') : '';
  return `<div class="apr-decide" role="group" aria-label="${approve ? APR.approve : APR.reject}">
    ${preview}
    ${review ? `<p>${APR.reviewHint} <a class="dx-link" href="#/actions?p=${encodeURIComponent(item.ref.id)}">${APR.openProposal}</a></p>` : ''}
    ${apply ? `<p>${APR.applyHint}</p>` : ''}
    <label class="au-field"><span>${APR.reasonLabel}</span><textarea class="dx-input" rows="2" maxlength="500" data-in="aprReason" data-focus="apr-reason" placeholder="${esc(APR.reasonPh)}" ${d.busy ? 'disabled' : ''}>${esc(d.reason)}</textarea><small class="dx-mute">${APR.reasonHint}</small></label>
    ${d.error ? `<p class="au-note bad" role="alert">${esc(d.error)}</p>` : ''}
    <div class="dx-btnrow"><button class="btn ${approve ? 'primary' : 'dx-danger'}" data-a="aprConfirm" ${d.busy ? 'disabled aria-busy="true"' : ''}>${confirm}</button><button class="btn" data-a="aprCancel" ${d.busy ? 'disabled' : ''}>${APR.cancel}</button></div></div>`;
}
function card(item, u) {
  const open = u.open === item.ref.id, id = esc(item.ref.id);
  const buttons = item.canDecide
    ? `<button class="btn primary dx-sm" data-a="aprStart" data-value="approve" data-id="${id}">${APR.approve}</button><button class="btn dx-sm dx-danger" data-a="aprStart" data-value="reject" data-id="${id}">${APR.reject}</button>` : '';
  const decided = item.decision ? `<p class="dx-mute">${esc(APR.decidedBy(personLabel(item.decision.subjectId), dateTimeText(item.decision.decidedAt)))}${item.decision.reason ? ` · ${esc(APR.reasonShown(item.decision.reason))}` : ''}</p>` : '';
  const details = open ? `<div class="apr-details">${changes(item, u)}${item.objects.length ? `<h4 class="dx-label">${APR.affects}</h4><p>${item.objects.map(o => objectLink(o, u)).join(' · ')}</p>` : ''}${item.expiresAt ? `<p class="dx-mute">${APR.expires}: ${esc(dateTimeText(item.expiresAt))}</p>` : ''}${item.origin === 'action' ? `<p><a class="dx-link" href="#/actions?p=${encodeURIComponent(item.ref.id)}">${APR.openProposal}</a>${actionOf(u, item) ? ` · <a class="dx-link" href="#/actions?a=${encodeURIComponent(actionOf(u, item))}">${esc(definitionOf(actionOf(u, item))?.displayName ? t('approvals.openActionTypeNamed', {name: definitionOf(actionOf(u, item)).displayName}) : t('approvals.openActionType'))}</a>` : ''}</p>` : ''}</div>` : '';
  const app = item.application, appBadge = app ? ' ' + badge(app.state === 'applied' ? phrase('Applied') : app.state === 'failed' ? phrase('Not applied') : phrase('Not applied yet'), app.state === 'applied' ? 'ok' : 'warn') : '';
  const appNote = app?.state === 'failed' ? `<p class="dx-mute" role="status">${esc(APR.application.failed(app.reason || 'refused'))}</p>` : app?.state === 'not_applied' ? `<p class="dx-mute">${esc(APR.application.not_applied)}</p>` : '';
  const stateBadge = item.state === 'pending' ? '' : ' ' + badge(STATE_LABEL[item.state] || item.state, STATE_TONE[item.state] || 'gray') + appBadge;
  return `<article class="dx-box apr-card" aria-label="${esc(item.title)}"><header><div><span class="apr-origin">${badge(APR.originName[item.origin], item.origin === 'action' ? 'info' : 'gray')}${stateBadge}</span>
    <h3>${esc(item.title)}</h3></div><div class="apr-actions">${buttons}<button class="btn dx-sm" data-a="aprToggle" data-id="${id}" aria-expanded="${open}">${open ? APR.hide : APR.details}</button></div></header>
    ${summary(item, u) ? `<p>${esc(summary(item, u))}</p>` : ''}
    <p class="dx-mute apr-meta">${APR.requestedBy} ${esc(requesterText(item, personLabel, APR))} · ${esc(dateTimeText(item.requestedAt))}</p>${decided}${appNote}${details}${decideBox(item, u, open)}</article>`;
}
export function pageApprovalsReal() {
  const u = aprState(), l = u.list, c = l.counts;
  const note = u.note ? `<p class="au-note ${u.note.ok ? 'ok' : 'bad'}" role="${u.note.ok ? 'status' : 'alert'}">${esc(u.note.text)}</p>` : '';
  const stateTabs = `<nav class="dx-tabs" role="tablist" aria-label="${APR.title}">${APR.states.map(([k, label]) => `<button role="tab" class="${k === u.state ? 'on' : ''}" aria-selected="${k === u.state}" data-a="aprState" data-value="${k}">${label}${k === 'pending' && l.status !== 'idle' ? `<span class="dx-count">${c.total}</span>` : ''}</button>`).join('')}</nav>`;
  const chips = `<div class="apr-chips" role="group" aria-label="${phrase`Origin`}">${APR.origins.map(([k, label]) => {
    const n = k === 'action' ? c.action : k === 'memory' ? c.memory : c.total;
    return `<button class="btn dx-sm ${k === u.origin ? 'primary' : ''}" aria-pressed="${k === u.origin}" data-a="aprOrigin" data-value="${k}">${label}${u.state === 'pending' ? ` <span class="dx-count">${n}</span>` : ''}</button>`;
  }).join('')}<button class="btn dx-sm" data-a="aprRefresh">${APR.refresh}</button></div>`;
  let body;
  if (l.status === 'idle' || (l.status === 'loading' && !l.items.length)) body = skeleton(APR.loading);
  else if (l.status === 'error' && !l.items.length) body = empty(APR.loadFail, l.error, `<button class="btn" data-a="aprRetry">${APR.retry}</button>`);
  else if (!l.items.length) body = empty(APR.emptyT[u.state], APR.emptyText[u.state]);
  else body = `${l.partial ? `<p class="dx-mute">${APR.partial}</p>` : ''}<div class="apr-list">${l.items.map(i => card(i, u)).join('')}</div>${l.nextCursor ? `<div class="dx-btnrow"><button class="btn" data-a="aprMore">${APR.more}</button></div>` : ''}`;
  return `<div class="dx-page">${head(APR.title, {icon: 'check', sub: APR.sub})}${note}${stateTabs}${chips}${body}</div>`;
}
