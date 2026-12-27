// Security tab of a real object type: the approved layout (access policy and the list with roles) on the permissions of the server.
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {head, dxi, ibtn} from './dx-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {branchBar, branchBanner} from './ontology-branches.js';
import {securityOf, policyOf, rowsOf, canManage, candidatesOf, ROLES} from '../services/ontology-security.js';

const POLICIES = [['Restricted', 'restricted'], ['Organization', 'organization'], ['Open', 'open']];
const label = p => p.kind === 'group' ? t('ontology.security.group', {name: p.displayName || p.id}) : p.displayName || p.id;
const off = on => on ? '' : ' disabled aria-disabled="true"';

export function describeSecurityError(error) {
  if (!error) return '';
  if (error.status === 403) return t('ontology.security.forbidden');
  if (error.status === 404) return t('ontology.security.missing');
  if (error.status === 409 || error.status === 412) return t('ontology.security.conflict');
  return t('ontology.security.failed', {message: error.message || String(error.status || '')});
}

export function realSecurityTab(x, title) {
  const s = securityOf(x.id);
  const header = `${head(title, {sub: esc(t('ontology.security.sub')), actions: branchBar()})}${branchBanner()}`;
  if (!s || s.status === 'loading') return header + skeleton(t('ontology.security.loading'));
  if (s.status === 'error') return `${header}<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(describeSecurityError(s.error))}</span><button class="btn dx-sm" data-a="dxSecRetry">${esc(t('ontology.security.retry'))}</button></div>`;
  const data = s.data, manage = canManage(data) && !s.saving, policy = policyOf(data), rows = rowsOf(data), free = candidatesOf(data, s.principals);
  const pick = free.some(p => `${p.kind}:${p.id}` === s.pick) ? s.pick : free[0] ? `${free[0].kind}:${free[0].id}` : '';
  const radios = POLICIES.map(([value, key]) => `<label class="dx-check dx-radio"><input type="radio" name="policy" data-in="dxSecPolicy" value="${value}" ${policy === value ? 'checked' : ''}${off(manage)}> <span><strong>${esc(t('ontology.security.' + key))}</strong><small class="dx-mute">${esc(t(`ontology.security.${key}Text`))}</small></span></label>`).join('');
  const addRole = ROLES.includes(s.addRole) ? s.addRole : 'view';
  const add = manage && free.length ? `<span class="dx-addgrp"><select class="dx-input sm" data-in="dxSecGroupPick" aria-label="${esc(t('ontology.security.pick'))}">${free.map(p => `<option value="${esc(`${p.kind}:${p.id}`)}" ${`${p.kind}:${p.id}` === pick ? 'selected' : ''}>${esc(label(p))}</option>`).join('')}</select><select class="dx-input sm" data-in="dxSecAddRole" aria-label="${esc(t('ontology.security.addRole'))}">${ROLES.map(level => `<option value="${level}" ${level === addRole ? 'selected' : ''}>${esc(t('ontology.security.' + level))}</option>`).join('')}</select><button class="btn dx-sm" data-a="dxSecAdd">${dxi('plus')}${esc(t('ontology.security.add'))}</button></span>` : '';
  const role = g => {
    const name = label(g.principal);
    if (g.owner) return `<span>${esc(t('ontology.security.manage'))} <small class="dx-mute">${esc(t('ontology.security.ownerTag'))}</small></span><span></span>`;
    const select = `<select class="dx-input sm" data-in="dxSecRole" data-kind="${esc(g.principal.kind)}" data-id="${esc(g.principal.id)}" aria-label="${esc(t('ontology.security.roleOf', {name}))}"${off(manage)}><option value="">${esc(t('ontology.security.noAccess'))}</option>${ROLES.map(level => `<option value="${level}" ${level === g.level ? 'selected' : ''}>${esc(t('ontology.security.' + level))}</option>`).join('')}</select>`;
    return `<span>${select}</span><span>${manage ? ibtn('trash', t('ontology.security.remove', {name}), 'dxSecDel', `data-kind="${esc(g.principal.kind)}" data-id="${esc(g.principal.id)}"`) : ''}</span>`;
  };
  const table = rows.length ? `<div class="dx-table" style="--cols:minmax(140px,2fr) minmax(120px,1.5fr) 44px"><div class="dx-tr h"><span>${esc(t('ontology.security.name'))}</span><span>${esc(t('ontology.security.role'))}</span><span></span></div>${rows.map(g => `<div class="dx-tr"><span>${dxi(g.principal.kind === 'group' ? 'grid' : 'user')} ${esc(label(g.principal))}</span>${role(g)}</div>`).join('')}</div>` : `<p class="dx-mute">${esc(t('ontology.security.none'))}</p>`;
  const effect = t(`ontology.security.${POLICIES.find(([value]) => value === policy)[1]}Effect`);
  const notice = s.error ? `<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(describeSecurityError(s.error))}</span></div>` : '';
  return `${header}${notice}<section class="dx-box"><header><h3>${esc(t('ontology.security.policy'))}</h3></header><div class="dx-radios">${radios}</div></section>
 <section class="dx-box"><header><h3>${esc(t('ontology.security.people'))} <span class="dx-count">${rows.length}</span></h3>${add}</header>${table}<p class="dx-mute">${esc(effect)}</p><p class="dx-mute">${esc(t('ontology.security.roles'))}</p>${canManage(data) ? '' : `<p class="dx-mute">${esc(t('ontology.security.readOnly'))}</p>`}</section>`;
}
