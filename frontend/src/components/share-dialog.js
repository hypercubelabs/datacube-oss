// Share dialog (people and groups, level per row, inherited marked, fixed owner, Copy link) and the Permissions tab
// of the Catalog, both on the real per-item permissions. Pure renderers: the actions own the state.
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {principalName} from '../services/people.js';
import {levelsFor, levelLabel, isDataKind} from '../services/permissions-api.js';
import {GRANT_KINDS, privilegeGroups, isSupported, presetNames} from '../services/privileges.js';
import {phrase, t} from '../core/i18n.js';

const avatar = kind => `<span class="collab-avatar">${ic(kind === 'group' ? 'users' : 'user')}</span>`;
const item = (selected, label, attrs) => `<button type="button" role="menuitem" class="share-menu-item" ${attrs}><span class="share-check">${selected ? ic('check') : ''}</span>${esc(label)}</button>`;
const levelMenu = (kind, current, action, extra = '', tail = '') => `<div class="share-menu" role="menu">${levelsFor(kind).map(level => item(level === current, levelLabel(level, kind), `data-a="${action}" data-value="${esc(level)}" ${extra}`)).join('')}${tail}</div>`;
export const keyOf = principal => `${principal.kind}:${principal.id}`;
export const grantObject = (grant, perms, name) => grant.inheritedFrom ? grant.inheritedFrom.id ?? phrase`all ${grant.inheritedFrom.kind}s` : (name || perms.id);

export function principalChoices(o) {
  // The owner cannot be changed; everyone else (even with an inherited row) can receive a direct grant.
  const owner = (o.perms?.grants || []).find(g => g.owner)?.principal;
  return (o.d.results || []).filter(p => !owner || keyOf(p) !== keyOf(owner));
}
// While "Searching…" shows, the list counts as empty: stale results are invisible and must not be picked.
export const visibleChoices = o => o.d.searching ? [] : principalChoices(o);
function suggestions(o) {
  const d = o.d, list = visibleChoices(o);
  const body = d.searching ? `<p class="share-suggest-empty">${phrase`Searching…`}</p>` : list.map((p, i) => `<button type="button" role="option" id="share-opt-${i}" class="share-suggest-item${i === d.activeIndex ? ' is-active' : ''}" aria-selected="${d.selected.some(s => keyOf(s) === keyOf(p))}" data-a="ishareSharePick" data-kind="${esc(p.kind)}" data-id="${esc(p.id)}">${avatar(p.kind)}<span class="share-name">${esc(p.displayName)}</span>${d.selected.some(s => keyOf(s) === keyOf(p)) ? `<span class="share-check">${ic('check')}</span>` : ''}</button>`).join('') || `<p class="share-suggest-empty">${phrase`No results found`}</p>`;
  return `<div class="share-suggest" id="share-suggest-list" role="listbox" aria-multiselectable="true" aria-label="${phrase`Suggested choices`}"><div class="share-suggest-heading">${d.query.trim() ? phrase('Results') : phrase('Suggested choices')}</div>${body}${d.truncated ? `<p class="share-suggest-empty">${phrase`Type to narrow the list`}</p>` : ''}</div>`;
}
const row = (o, grant) => {
  const p = grant.principal, perms = o.perms, kind = perms.kind;
  let right;
  if (grant.owner) right = `<span class="share-perm">${phrase`Owner`}</span>`;
  else if (grant.inheritedFrom) right = `<span class="share-perm" title="${esc(grant.operations.join(', '))}">${esc(grant.level ? levelLabel(grant.level, kind) : phrase('Custom access'))} <small>(${phrase`inherited)`}</small></span>`;
  else if (!grant.editable) right = `<span class="share-perm" title="${esc(grant.operations.join(', '))}">${esc(grant.level ? levelLabel(grant.level, kind) : phrase('Custom access'))}</span>`;
  else {
    const open = o.rowMenu === grant.policyId;
    right = `<span class="share-perm share-select-wrap"><button type="button" class="share-select" data-a="ishareRowMenu" data-policy="${esc(grant.policyId)}" aria-haspopup="menu" aria-expanded="${open}" aria-label="${phrase`Permission for ${esc(p.displayName)}`}">${esc(levelLabel(grant.level, kind))}${ic('chevron')}</button>${open ? levelMenu(kind, grant.level, 'ishareRowPick', `data-policy="${esc(grant.policyId)}"`, `<div class="share-menu-divider"></div>${item(false, phrase('Remove'), `data-a="ishareRemove" data-policy="${esc(grant.policyId)}"`)}`) : ''}</span>`;
  }
  return `<div class="permission-row" data-policy="${esc(grant.policyId)}">${avatar(p.kind)}<span class="share-name">${esc(principalName(p))}</span>${right}</div>`;
};
// Privilege presets and the privileges grouped as in the reference product (Grant on <object>). The ones this installation cannot store are disabled.
// USE CATALOG and USE SCHEMA exist; where they are disabled, the tooltip says where they are granted.
const prerequisiteWhere = privilege => privilege === 'USE CATALOG' ? t('share.useCatalogWhere') : privilege === 'USE SCHEMA' ? t('share.useSchemaWhere') : '';
function privilegePicker(o) {
  const kind = o.perms.kind, chosen = new Set(o.d.privs);
  return `<label class="form-field share-presets">${phrase`Privilege presets`}<select data-in="ishareGrantPreset" aria-label="${phrase`Privilege presets`}"><option value="">${phrase`Select a preset`}</option>${presetNames.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}</select></label><div class="share-privileges" role="group" aria-label="${phrase`Privileges`}">${privilegeGroups(kind).map(([group, list]) => `<fieldset><legend>${esc(group)}</legend>${list.map(privilege => { const ok = isSupported(kind, privilege); return `<label class="catalog-choice${ok ? '' : ' disabled'}" ${ok ? '' : prerequisiteWhere(privilege) ? `title="${esc(prerequisiteWhere(privilege))}"` : `title="${phrase`This installation does not store this privilege for this type of object yet`}"`}><input type="checkbox" data-in="ishareGrantPriv" data-priv="${esc(privilege)}" ${chosen.has(privilege) ? 'checked' : ''} ${ok ? '' : 'disabled aria-disabled="true"'}> ${esc(privilege)}</label>`; }).join('')}</fieldset>`).join('')}</div>`;
}
export function shareDialog(o) {
  const grant = o.mode === 'grant', title = grant ? (['governed_tag', 'governed_tags'].includes(o.kind) ? phrase('Grant permissions') : phrase`Grant on ${o.name}`) : phrase`Sharing: ${o.name}`;
  let content;
  if (o.status === 'loading') content = `<p role="status" class="share-suggest-empty">${phrase`Loading permissions…`}</p>`;
  else if (o.status === 'error') content = `<p role="alert" class="form-error">${esc(o.error)}</p><button type="button" class="btn" data-a="ishareRetry">${phrase`Try again`}</button>`;
  else {
    const d = o.d, kind = o.perms.kind, canEdit = o.canEdit !== false, active = grant || d.active || d.selected.length > 0 || d.open, advanced = grant && GRANT_KINDS.includes(kind);
    const combo = canEdit ? `<div class="share-add"><div class="share-combo${active ? ' active' : ''}${d.open ? ' open' : ''}">${d.selected.map(p => `<span class="share-chip">${esc(p.displayName)}<button type="button" data-a="ishareChipRemove" data-kind="${esc(p.kind)}" data-id="${esc(p.id)}" aria-label="${phrase`Remove ${esc(p.displayName)}`}">${ic('close')}</button></span>`).join('')}<input name="principal" data-a="ishareOpen" data-in="ishareSearch" value="${esc(d.query)}" placeholder="${d.selected.length ? '' : phrase('Type to add multiple users or groups')}" autocomplete="off" role="combobox" aria-haspopup="listbox" aria-autocomplete="list" aria-controls="share-suggest-list" aria-expanded="${d.open}" ${d.open && d.activeIndex >= 0 && d.activeIndex < visibleChoices(o).length ? `aria-activedescendant="share-opt-${d.activeIndex}"` : ''} aria-label="${phrase`Add users or groups`}"><button type="button" class="share-combo-chevron" tabindex="-1" data-a="ishareToggle" aria-label="${phrase`Show suggestions`}">${ic('chevron')}</button></div>${active && !advanced ? `<div class="share-select-wrap"><button type="button" class="share-select" data-a="ishareLevelMenu" aria-haspopup="menu" aria-expanded="${d.menu === 'draft'}">${esc(levelLabel(d.level))}${ic('chevron')}</button>${d.menu === 'draft' ? levelMenu(kind, d.level, 'ishareLevelPick') : ''}</div>` : ''}</div>` : `<p class="share-suggest-empty">${phrase`You can see who has access, but only people who can manage this item can change it.`}</p>`;
    const suggest = canEdit && d.open ? suggestions(o) : '';
    const actions = canEdit && active ? `<div class="share-actions"><button class="btn" type="button" data-a="${grant ? 'closeOverlay' : 'ishareCancel'}">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${d.selected.length && (!advanced || d.privs.length) && !o.saving ? '' : 'disabled'}>${advanced ? phrase('Grant') : grant ? phrase('Confirm') : phrase('Add')}</button></div>` : '';
    const list = grant ? '' : `<h3 class="share-heading">${phrase`People with access`} <span class="share-info" title="${phrase`People and groups who can access this item`}">${ic('Info')}</span></h3><div class="share-list">${o.perms.grants.map(g => row(o, g)).join('')}</div>`;
    content = active ? `${combo}${suggest}${advanced && canEdit ? privilegePicker(o) : ''}${actions}` : `${combo}${list}`;
    if (!grant) content += `<footer class="share-footer"><button type="button" class="text-link share-copy" data-a="ishareCopyLink">${ic('link')}${phrase`Copy link`}</button></footer>`;
  }
  return `<div class="modal-wrap" data-modal-root><section class="modal share-modal" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title"><header><h2 id="share-dialog-title">${esc(title)}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${ic('close')}</button></header><form data-submit="ishareSubmit">${content}${o.status === 'ready' && o.error ? `<p role="alert" class="form-error">${esc(o.error)}</p>` : ''}</form></section></div>`;
}
export function revokeDialog(o) {
  const rows = o.revoke || [];
  return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title"><header><h2 id="share-dialog-title">${phrase`Revoke privileges`}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${ic('close')}</button></header><form data-submit="ishareRevokeConfirm"><p>${phrase`Revoke ${rows.length} ${rows.length === 1 ? phrase('privilege') : phrase('privileges')} on ${esc(o.name)}?`}</p><ul>${rows.map(g => `<li>${esc(g.principal.displayName)}: ${esc(levelLabel(g.level))}</li>`).join('')}</ul>${o.error ? `<p role="alert" class="form-error">${esc(o.error)}</p>` : ''}<footer><button class="btn" type="button" data-a="closeOverlay">${phrase`Cancel`}</button><button class="btn primary" type="submit" ${o.saving ? 'disabled' : ''}>${phrase`Revoke`}</button></footer></form></section></div>`;
}

// ---- Catalog Permissions tab ----
export function visibleGrants(p) {
  const q = (p.q || '').trim().toLowerCase();
  return (p.data?.grants || []).filter(g => {
    if (p.level && g.level !== p.level) return false;
    if (p.scope === 'inherited' && !g.inheritedFrom) return false;
    if (p.scope === 'direct' && g.inheritedFrom) return false;
    return !q || `${g.principal.displayName} ${g.principal.id} ${grantObject(g, p.data, p.name)} ${g.level}`.toLowerCase().includes(q);
  });
}
export function permissionsPanel(p) {
  if (!p || p.status === 'loading') return `<p role="status" class="share-suggest-empty">${phrase`Loading permissions…`}</p>`;
  if (p.status === 'error') return `<p role="alert" class="form-error">${esc(p.error)}</p><button class="btn" data-a="ipermRetry">${phrase`Try again`}</button>`;
  const grants = visibleGrants(p), sel = new Set(p.selected || []), canEdit = p.canEdit !== false;
  const opts = (items, current) => items.map(([v, l]) => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(l)}</option>`).join('');
  // One line only: Grant, Revoke, Privileges, Inherited and filter (350px) on the right.
  const head = `<div class="catalog-perm-toolbar"><button class="btn" data-a="ipermGrant" ${canEdit ? '' : `disabled title="${phrase`Only people who can manage this item can grant`}"`}>${phrase`Grant`}</button><button class="btn" data-a="ipermRevoke" ${sel.size && canEdit ? '' : 'disabled'}>${phrase`Revoke`}</button><select class="btn" data-in="ipermLevel" aria-label="${phrase`Privileges`}">${opts([['', phrase('Privileges')], ...levelsFor(p.data.kind).map(l => [l, l])], p.level || '')}</select><select class="btn" data-in="ipermScope" aria-label="${phrase`Inherited`}">${opts([['all', phrase('Inherited')], ['direct', phrase('Direct only')], ['inherited', phrase('Inherited only')]], p.scope || 'all')}</select><span class="spacer"></span><input class="catalog-perm-filter" data-in="ipermFilter" placeholder="${phrase`Filter by principal or object`}" aria-label="${phrase`Filter by principal or object`}" value="${esc(p.q || '')}"></div>`;
  const body = grants.map(g => {
    const can = g.editable && !g.inheritedFrom && !g.owner;
    return `<tr><td>${can ? `<input type="checkbox" data-in="ipermSelect" data-policy="${esc(g.policyId)}" ${sel.has(g.policyId) ? 'checked' : ''} aria-label="${phrase`Select ${esc(principalName(g.principal))}`}">` : ''}</td><td>${avatar(g.principal.kind)} ${esc(principalName(g.principal))}${g.owner ? ` <small>${phrase`(owner)`}</small>` : ''}</td><td><code title="${esc(g.operations.join(', '))}">${esc(g.level ?? g.operations.join(', '))}</code></td><td>${esc(grantObject(g, p.data, p.name))}${g.inheritedFrom ? ` <small>${phrase`(inherited)`}</small>` : ''}</td></tr>`;
  }).join('');
  return `${head}<div class="catalog-table-scroll" role="region" aria-label="${phrase`Permissions`}" tabindex="0"><table class="catalog-table-columns catalog-perm-table"><thead><tr><th scope="col" class="catalog-perm-check"><input type="checkbox" disabled aria-label="${phrase`Select all`}"></th><th scope="col">${phrase`Principal`}</th><th scope="col">${phrase`Privilege`}</th><th scope="col">${phrase`Object`}</th></tr></thead><tbody>${body || `<tr><td colspan="4">${phrase`No permissions granted yet.`}</td></tr>`}</tbody></table></div>`;
}
export {isDataKind};
