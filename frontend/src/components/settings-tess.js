// Settings › Workspace admin › Tess › Models (ADR-27): Auto or a specific model, the allowed models with their level, the cost tier, the
// fallback order and the choice of the person. Pure renderer; src/actions/settings-real.js owns the state `u.tessRouting`.
import {esc} from '../core/utils.js';
import {t as tr} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {row, switchOn} from './settings-real.js';
import {COST_TIERS, fallbackList} from '../services/tess-routing.js';

const COST_KEYS = {low: 'tessAuto.costLow', balanced: 'tessAuto.costBalanced', high: 'tessAuto.costHigh'};
const nameOf = (r, id) => r.models.find(model => model.id === id)?.name ?? id;
export const tessRoutingDirty = r => !!r?.form && JSON.stringify(r.form) !== r.saved;

function chips(r, off) {
  if (!r.models.length) return `<span class="identity-muted">${esc(tr('tessAuto.noModels'))}</span>`;
  const form = r.form;
  return `<div class="tess-chips">${r.models.map(model => {
    const on = form.allowed.includes(model.id), tier = form.tiers[model.id];
    return `<span class="dx-chip tess-chip${on ? ' on' : ''}"><button type="button" class="tess-chip-main" aria-pressed="${on}" aria-label="${esc(tr('tessAuto.allowToggle', {model: model.name}))}" data-a="srTessAllow" data-id="${esc(model.id)}"${off}>${esc(model.name)}</button>`
      + (on ? `<button type="button" class="tess-chip-tier" aria-label="${esc(tr('tessAuto.tierChange', {model: model.name, tier: tr('tessAuto.tier' + (tier === 'fast' ? 'Fast' : 'Strong'))}))}" data-a="srTessTier" data-id="${esc(model.id)}"${off}>${esc(tr('tessAuto.tier' + (tier === 'fast' ? 'Fast' : 'Strong')))}</button>` : '')
      + '</span>';
  }).join('')}</div>`;
}
function order(r, off) {
  const list = fallbackList(r.form);
  return `<ol class="tess-order">${list.map((id, i) => `<li><span>${esc(nameOf(r, id))}</span><span class="tess-order-btns"><button type="button" class="icon-btn" aria-label="${esc(tr('tessAuto.moveUp', {model: nameOf(r, id)}))}" data-a="srTessMove" data-id="${esc(id)}" data-dir="-1"${i === 0 ? ' disabled' : off}>↑</button><button type="button" class="icon-btn" aria-label="${esc(tr('tessAuto.moveDown', {model: nameOf(r, id)}))}" data-a="srTessMove" data-id="${esc(id)}" data-dir="1"${i === list.length - 1 ? ' disabled' : off}>↓</button></span></li>`).join('')}</ol>`;
}
export function tessModels(u) {
  const r = u.tessRouting;
  if (!r) return `<p class="identity-empty">${esc(tr('tessAuto.noPolicy'))}</p>`;
  if (!r.form) return `<p class="settings-warning" role="status">${esc(tr('tessAuto.noPolicy'))}</p>`;
  const admin = sessionInfo.isAdmin(), form = r.form, dirty = tessRoutingDirty(r), off = admin && !r.saving ? '' : ' disabled';
  const modelSelect = `<select class="settings-native" aria-label="${esc(tr('tessAuto.modelLabel'))}" data-in="srTessModelPick" data-focus="sr-tess-model-pick"${off}><option value="auto"${form.mode === 'auto' ? ' selected' : ''}>${esc(tr('tessAuto.modelAuto'))}</option>${form.allowed.map(id => `<option value="${esc(id)}"${form.mode === 'fixed' && form.fixed === id ? ' selected' : ''}>${esc(nameOf(r, id))}</option>`).join('')}</select>`;
  const cost = `<div class="dx-seg" role="group" aria-label="${esc(tr('tessAuto.costLabel'))}">${COST_TIERS.map(id => `<button type="button" class="${form.costTier === id ? 'on' : ''}" aria-pressed="${form.costTier === id}" data-a="srTessCost" data-value="${id}"${off}>${esc(tr(COST_KEYS[id]))}</button>`).join('')}</div>`;
  const providers = `<a class="btn" href="#/ai-gateway">${esc(tr('tessAuto.manageProviders'))}</a>`;
  const error = r.error ? `<p class="settings-error" role="alert">${esc(r.error)}</p>` : '';
  const actions = admin ? `<div class="settings-cell-container"><div class="settings-cell"><div class="settings-label"></div><div class="settings-value"><button type="button" class="btn primary" data-a="srTessRoutingSave" data-focus="sr-tess-routing-save"${dirty && !r.saving ? '' : ' disabled'}>${esc(tr(r.saving ? 'tessAuto.saving' : 'tessAuto.save'))}</button><button type="button" class="btn" data-a="srTessRoutingReset"${dirty && !r.saving ? '' : ' disabled'}>${esc(tr('tessAuto.discard'))}</button></div></div></div>` : `<p class="identity-muted">${esc(tr('tessAuto.readOnly'))}</p>`;
  return `<section>${row(tr('tessAuto.modelLabel'), tr(form.mode === 'fixed' && r.models.find(m => m.id === form.fixed)?.price?.billing === 'provider_managed' ? 'tessAccount.billing' : 'tessAuto.modelHint'), modelSelect)}`
    + row(tr('tessAuto.allowedLabel'), tr('tessAuto.allowedHint'), `<span class="settings-nc">${chips(r, off)}${providers}</span>`)
    + row(tr('tessAuto.costLabel'), tr('tessAuto.costHint'), cost)
    + row(tr('tessAuto.fallbackLabel'), tr('tessAuto.fallbackHint'), order(r, off))
    + row(tr('tessAuto.personChoice'), '', switchOn(form.personChoice, 'srTessPerson', !admin || r.saving, tr('tessAuto.personChoice'), 'sr-tess-person'))
    + `</section>${error}${actions}`;
}
