// DAT-131: branch selector, branch banner, the list of proposals and the review screen (diff per resource, conversation, approval, preview and merge).
import {phrase, intlLocale} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {BR} from '../core/ontology-branch-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {dxi, badge, head, empty, field} from './dx-kit.js';
import {brState, currentBranch} from '../actions/ontology-branches.js';
import {activeBranch} from '../services/ontology-branches-api.js';
import {isLive, tone, showValue, groupFields, previewRows, resourceKey} from '../services/ontology-branches-bodies.js';
import {personLabel} from '../services/people.js';
const whenText = iso => iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';

const who = id => esc(personLabel(id));
const stateBadge = state => badge(BR.states[state] || state, tone(state));

/** The branch selector shown at the top of the Ontology Manager, Actions and Automate. */
export function branchBar() {
  const u = brState(), cur = activeBranch(), live = u.list.items.filter(b => isLive(b.state)), now = currentBranch();
  const options = live.map(b => `<option value="${esc(b.ref.id)}" ${b.ref.id === cur ? 'selected' : ''}>${esc(BR.label)}: ${esc(b.name)}</option>`).join('');
  const missing = cur && !now ? `<option value="${esc(cur)}" selected>${esc(BR.label)}: …</option>` : '';
  return `<span class="dx-branch"><select class="dx-input sm" data-in="dxBranchSel" aria-label="${BR.label}"><option value="main" ${cur ? '' : 'selected'}>${BR.label}: ${BR.main}</option>${options}${missing}</select>`
    + `<button class="btn dx-sm" data-a="dxBranchNew">${dxi('branch')}${BR.newBranch}</button>`
    + (now ? `<a class="btn dx-sm" href="#/ontology?view=proposal&b=${encodeURIComponent(now.ref.id)}">${now.proposal ? BR.viewProposal : BR.openProposal}</a>` : '')
    + `</span>`;
}
export function branchBanner() {
  const now = currentBranch();
  if (!activeBranch()) return '';
  const name = now?.name || '…';
  return `<div class="dx-banner info br-banner">${dxi('branch')}<span>${esc(BR.banner(name))}${now && now.conflictCount ? ` <strong>${esc(BR.bannerStale)}</strong>` : ''}</span>`
    + (now ? `<span class="br-banner-n">${esc(BR.changesN(now.changes.length))}</span>` : '') + `</div>`;
}

// ---------- list of proposals ----------
export function proposalsList() {
  const u = brState(), l = u.list;
  const tabs = `<nav class="dx-tabs" role="tablist" aria-label="${BR.proposals}">${BR.filters.map(([k, label]) => `<button role="tab" class="${k === u.filter ? 'on' : ''}" aria-selected="${k === u.filter}" data-a="brFilter" data-value="${k}">${label}</button>`).join('')}</nav>`;
  const rows = l.items.filter(b => (u.filter ? b.state === u.filter : b.state !== 'discarded') && (u.filter !== 'open' || !b.proposal || b.state === 'open'));
  let body;
  if (l.status === 'idle' || l.status === 'loading') body = skeleton(BR.loading);
  else if (l.status === 'error') body = empty(BR.loadFail, l.error, `<button class="btn" data-a="brRetry">${BR.retry}</button>`);
  else if (!rows.length) body = empty(BR.noProposals, BR.noProposalsText, `<button class="btn primary" data-a="dxBranchNew">${BR.newBranch}</button>`);
  else body = `<div class="dx-table" style="--cols:minmax(180px,2fr) minmax(110px,1fr) 150px 120px 170px"><div class="dx-tr h"><span>${BR.colProposal}</span><span>${BR.colState}</span><span>${BR.colBy}</span><span>${BR.colChanges}</span><span>${BR.colUpdated}</span></div>`
    + rows.map(b => `<div class="dx-tr"><span><a href="#/ontology?view=proposal&b=${encodeURIComponent(b.ref.id)}"><strong>${esc(b.proposal?.title || b.name)}</strong></a><small class="dx-mute">${BR.colBranch}: ${esc(b.name)}</small></span><span>${stateBadge(b.state)}${b.conflictCount ? ' ' + badge(BR.conflict.split(' after')[0], 'warn') : ''}</span><span>${who(b.proposal?.openedBy || b.createdBy)}</span><span>${esc(BR.changesN(b.changes.length))}</span><span>${esc(whenText(b.updatedAt))}</span></div>`).join('') + '</div>';
  return `${head(BR.proposals, {icon: 'user', sub: BR.proposalsSub, actions: branchBar()})}${tabs}${body}`;
}

// ---------- review ----------
const fieldTable = (all, key, r) => {
  const fields = all.filter(f => JSON.stringify(f.before) !== JSON.stringify(f.after));
  if (!fields.length) return `<p class="dx-mute">${BR.noFieldChanges}</p>`;
  const open = r.open[key], g = groupFields(fields, open ? 400 : 12);
  return `<div class="dx-table br-diff" style="--cols:minmax(180px,1.4fr) minmax(140px,1fr) minmax(140px,1fr)"><div class="dx-tr h"><span>${phrase`Field`}</span><span>${BR.before}</span><span>${BR.after}</span></div>`
    + g.shown.map(f => `<div class="dx-tr"><span><code>${esc(f.path)}</code></span><span class="${f.before === null ? 'br-none' : 'br-old'}">${esc(showValue(f.before))}</span><span class="${f.after === null ? 'br-none' : 'br-new'}">${esc(showValue(f.after))}</span></div>`).join('')
    + `</div>${g.hidden ? `<button class="btn dx-sm" data-a="brOpenToggle" data-key="${esc(key)}">${esc(BR.showMore(g.hidden))}</button>` : ''}`;
};
function previewBox(res, r) {
  const p = r.preview[res.resourceId];
  const button = `<button class="btn dx-sm" data-a="brPreview" data-rid="${esc(res.resourceId)}" ${p?.status === 'loading' ? 'disabled aria-busy="true"' : ''}>${BR.preview}</button>`;
  if (!p) return `<div class="br-preview">${button}<small class="dx-mute">${BR.previewNote}</small></div>`;
  if (p.status === 'loading') return `<div class="br-preview">${button}${skeleton(BR.previewing)}</div>`;
  if (p.status === 'error') return `<div class="br-preview">${button}<p class="au-note bad" role="alert">${esc(p.error)}</p></div>`;
  const d = p.data;
  if (d.issues.length) return `<div class="br-preview">${button}<ul class="br-issues">${d.issues.map(i => `<li class="au-note bad">${esc(i.message)}</li>`).join('')}</ul></div>`;
  const rows = previewRows(d);
  return `<div class="br-preview">${button}${rows.length ? `<div class="br-scroll"><table class="br-table"><thead><tr>${d.columns.map(c => `<th>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${rows.map(x => `<tr>${x.cells.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="dx-mute">${BR.previewNone}</p>`}${d.truncated ? `<small class="dx-mute">${BR.previewMore}</small>` : ''}</div>`;
}
function resourceCard(res, r, editable) {
  const key = resourceKey(res.resourceKind, res.resourceId), conflict = res.conflict;
  const choice = r.choices[key] || 'keep-branch';
  const resolve = conflict && editable ? `<div class="br-resolve"><p>${esc(BR.conflictHelp)}</p>${res.mainChanges.length ? `<h4 class="dx-label">${BR.mainChangedFields} v${res.baseVersion}</h4>${fieldTable(res.mainChanges, key + ':main', r)}` : ''}<label class="au-field"><select class="dx-input sm" data-in="brChoice" data-key="${esc(key)}"><option value="keep-branch" ${choice === 'keep-branch' ? 'selected' : ''}>${BR.keepBranch}</option><option value="take-main" ${choice === 'take-main' ? 'selected' : ''}>${BR.takeMain}</option></select></label></div>` : '';
  const comment = `<button class="btn dx-sm" data-a="brComment" data-kind="${res.resourceKind}" data-rid="${esc(res.resourceId)}" ${r.form.comment.trim() ? '' : 'disabled'} title="${esc(BR.comment)}">${BR.comment}</button>`;
  return `<article class="dx-box br-res ${conflict ? 'conflict' : ''}" aria-label="${esc(res.resourceId)}"><header><div><span>${badge(BR.kinds[res.resourceKind], 'gray')} ${badge(BR.changeKind[res.change], res.change === 'create' ? 'ok' : 'info')}${conflict ? ' ' + badge(BR.conflict, 'warn') : ''}</span><h3>${esc(res.resourceId)}</h3></div>`
    + `<div class="br-res-a">${editable ? `<button class="btn dx-sm" data-a="brRevert" data-kind="${res.resourceKind}" data-rid="${esc(res.resourceId)}">${BR.revert}</button>` : ''}</div></header>`
    + `<p class="${res.check.ok ? 'br-ok' : 'br-bad'}">${res.check.ok ? BR.checkOk : BR.checkBad}${res.check.message ? ` · ${esc(res.check.message)}` : ''}</p>${resolve}${fieldTable(res.fields, key, r)}${res.resourceKind === 'object-type' ? previewBox(res, r) : ''}</article>`;
}
function conversation(r) {
  const items = r.activity.map(a => `<li><strong>${who(a.subjectId)}</strong> ${esc(BR.activity[a.kind] || a.kind)}${a.resourceId ? ` <code>${esc(a.resourceId)}</code>` : ''}${a.message ? `<q>${esc(a.message)}</q>` : ''}<small class="dx-mute">${esc(whenText(a.createdAt))}</small></li>`).join('');
  return `<section class="dx-box br-talk"><header><h3>${BR.comments}</h3></header>${items ? `<ul class="br-activity">${items}</ul>` : `<p class="dx-mute">${BR.noComments}</p>`}`
    + `<label class="au-field"><textarea class="dx-input" rows="2" maxlength="2000" data-in="brCommentText" data-focus="br-comment" placeholder="${esc(BR.commentPh)}">${esc(r.form.comment)}</textarea></label>`
    + `<div class="dx-btnrow"><button class="btn dx-sm" data-a="brComment" ${r.form.comment.trim() ? '' : 'disabled'}>${BR.comment}</button></div></section>`;
}
function actions(r) {
  const b = r.branch, diff = r.diff, busy = r.busy ? 'disabled aria-busy="true"' : '';
  const stale = b.conflictCount > 0, mergeable = diff.mergeable;
  const message = `<label class="au-field"><span>${BR.messageL}</span><textarea class="dx-input" rows="2" maxlength="2000" data-in="brMessage" data-focus="br-message">${esc(r.form.message)}</textarea></label>`;
  if (!isLive(b.state)) return '';
  const update = stale ? `<button class="btn primary" data-a="brRebase" ${busy}>${BR.updateBranch}</button>` : '';
  if (b.state === 'open' || b.state === 'changes_requested') {
    return `<section class="dx-box"><header><h3>${BR.openProposalT}</h3></header><label class="au-field"><span>${BR.titleL}</span><input class="dx-input" data-in="brTitle" data-focus="br-title" maxlength="120" placeholder="${esc(BR.titlePh)}" value="${esc(r.form.title)}"></label>`
      + `<label class="au-field"><span>${BR.summaryL}</span><textarea class="dx-input" rows="2" maxlength="2000" data-in="brSummary">${esc(r.form.summary)}</textarea></label>`
      + `<div class="dx-btnrow">${update}<button class="btn primary" data-a="brPropose" ${busy}>${b.autoApproveProposals ? BR.sendAuto : BR.send}</button><button class="btn" data-a="dxBranchDiscard" data-id="${esc(b.ref.id)}" ${busy}>${BR.discard}</button></div></section>`;
  }
  return `<section class="dx-box"><header><h3>${BR.review}</h3></header>${message}<div class="dx-btnrow">${update}`
    + (b.state === 'in_review' ? `<button class="btn primary" data-a="brApprove" ${busy}>${BR.approve}</button>` : '')
    + `<button class="btn" data-a="brAskChanges" ${busy}>${BR.requestChanges}</button>`
    + (b.state === 'approved' ? `<button class="btn primary" data-a="brMerge" ${busy || (mergeable ? '' : 'disabled')}>${BR.merge}</button>` : '')
    + `<button class="btn" data-a="dxBranchDiscard" data-id="${esc(b.ref.id)}" ${busy}>${BR.discard}</button></div></section>`;
}
export function proposalPage() {
  const r = brState().review;
  const back = `<a class="dx-back" href="#/ontology?view=proposals">${dxi('back')}${BR.back}</a>`;
  if (!r || r.status === 'loading') return back + skeleton(BR.loading);
  if (r.status === 'error' && !r.branch) return back + empty(BR.loadFail, r.error, `<button class="btn" data-a="brRefresh">${BR.retry}</button>`);
  const b = r.branch, d = r.diff, editable = isLive(b.state);
  const note = r.note ? `<p class="au-note ${r.note.ok ? 'ok' : 'bad'}" role="${r.note.ok ? 'status' : 'alert'}">${esc(r.note.text)}</p>` : '';
  const use = editable && activeBranch() !== b.ref.id ? `<button class="btn dx-sm" data-a="dxBranchUse" data-id="${esc(b.ref.id)}">${BR.editHere}</button>` : '';
  const meta = `<p class="dx-mute br-meta">${BR.colBranch}: <strong>${esc(b.name)}</strong> · ${BR.by} ${who(b.proposal?.openedBy || b.createdBy)} · ${esc(whenText(b.updatedAt))}${b.approvals.length ? ` · ${b.approvals.map(a => a.automatic ? esc(BR.autoApproved) : phrase`${BR.approved.replace('.', '')} by ${who(a.subjectId)}`).join(', ')}` : ''}</p>`;
  const settings = `<section class="dx-box"><header><h3>${BR.branchSettings}</h3></header><label><input type="checkbox" data-a="brAutoApproval" ${b.autoApproveProposals ? 'checked' : ''} ${!b.canManageAutoApproval || r.busy || !editable ? 'disabled' : ''}> ${BR.autoApproval}</label><p class="dx-mute">${BR.autoApprovalHelp}</p></section>`;
  return `${back}${head(b.proposal?.title || b.name, {icon: 'branch', sub: stateBadge(b.state) + (b.proposal?.description ? ' ' + esc(b.proposal.description) : ''), actions: use + `<button class="btn dx-sm" data-a="brRefresh">${BR.refresh}</button>`})}${meta}${note}`
    + (b.conflictCount && editable ? `<div class="dx-banner warn" role="alert">${dxi('warn')}<span>${esc(BR.conflictBlocks)}</span></div>` : '')
    + `<section><div class="dx-sec-h"><h2>${BR.resources}</h2><span class="dx-count">${d.resources.length}</span></div>${d.resources.length ? d.resources.map(x => resourceCard(x, r, editable)).join('') : `<p class="dx-mute">${BR.noChanges}</p>`}</section>`
    + settings + actions(r) + conversation(r);
}
