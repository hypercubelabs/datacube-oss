import {phrase} from '../core/i18n.js';
import {openResourceMenu} from './resource-lifecycle-menu.js';
// Settings › Markings: create categories and markings, manage who holds each role. Dataset-level apply/remove live in the dataset header (src/components/marking-badges.js).
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {markingsApi, markingError, forgetMarkings} from '../services/markings-api.js';
import {srState, loadSettingsReal} from './settings-real.js';
import {S} from '../core/store.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';

const reload = () => { forgetMarkings(); return loadSettingsReal({quiet: true}); };
async function run(job, done) {
  const u = srState(); if (u.busy) return;
  u.busy = true; u.error = null; render();
  try { await job(); toast(done); await reload(); }
  catch (error) { u.error = markingError(error); }
  u.busy = false; render();
}
// The picker value is "kind:id"; the kind never contains a colon, the id may.
const splitPrincipal = value => { const at = value.indexOf(':'); return {principalKind: value.slice(0, at), principalId: value.slice(at + 1)}; };
const text = (form, name) => String(new FormData(form).get(name) || '').trim();
async function onDataset(job, done) {
  try { await job(); forgetMarkings(); toast(done); render(); }
  catch (error) { toast(markingError(error), true); }
}
export const MKA = {
  markingCategoryMenu(el){openResourceMenu(el,()=>MKA.markingCategoryDelete(el));},
  markingCategoryDelete(el) { openOverlay('srDialog',el);Object.assign(S.ui.overlay,{kind:'deleteMarkingCategory',id:el.dataset.id,name:el.dataset.name,saving:false,error:null});render(); },
  async markingCategoryConfirm(){const o=S.ui.overlay;if(o?.type!=='srDialog'||o.kind!=='deleteMarkingCategory'||o.saving)return;o.saving=true;o.error=null;render();try{await markingsApi.deleteCategory(o.id);if(S.ui.overlay===o)closeOverlay();toast(lt.categoryDone);await reload();}catch(error){if(S.ui.overlay===o){o.saving=false;o.error=markingError(error);render();}}},
  markingApply(el) { return onDataset(() => markingsApi.apply(el.dataset.dataset, el.dataset.id), phrase('Marking added. Tables built from this one carry it too.')); },
  markingDelete(el) { return run(() => markingsApi.deleteMarking(el.dataset.id), phrase('Marking deleted')); },
  markingMemberRemove(el) { return run(() => markingsApi.removeMember(el.dataset.id, {principalKind: el.dataset.kind, principalId: el.dataset.pid, role: el.dataset.role}), phrase('Member removed')); },
};
export const MKS = {
  markingRemove(form) { return onDataset(() => markingsApi.remove(form.dataset.dataset, form.dataset.id, text(form, 'reason')), phrase('Marking removed')); },
  markingCategoryAdd(form) { return run(() => markingsApi.createCategory(text(form, 'name')), phrase('Category created')); },
  markingAdd(form) { return run(() => markingsApi.createMarking(form.dataset.category, text(form, 'name'), text(form, 'description')), phrase('Marking created')); },
  markingMemberAdd(form) { return run(() => markingsApi.addMember(form.dataset.id, {...splitPrincipal(text(form, 'principal')), role: text(form, 'role')}), phrase('Member added')); },
};
