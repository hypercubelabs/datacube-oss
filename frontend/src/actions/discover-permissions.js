import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {discoverPermissions} from '../services/discover-permissions.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';

let read;
const state=()=>S.ui.discover.permissionsState||={status:'idle',rows:[],canManage:false,query:''};
export function cancelDiscoverPermissions(){read?.abort();if(S.ui.discover?.permissionsState)state().form=null;}
export async function loadDiscoverPermissions(){
 read?.abort();const controller=read=new AbortController(),u=state();u.status='loading';u.error=null;render();
 const active=()=>read===controller&&!controller.signal.aborted&&S.ui.route==='discover'&&S.ui.discover?.view==='manage'&&S.ui.discover.manageTab==='permissions';
 try{const result=await discoverPermissions.get({signal:controller.signal});if(!active())return;Object.assign(u,result,{status:'success'});}catch(error){if(!active()||error.name==='AbortError')return;u.status='error';u.error=error.message;}
 if(active())render();
}
export function closeDiscoverPermission(options={}){const u=state();if(u.form?.saving)return;if(u.form?.pickerOpen){u.form.pickerOpen=false;renderOverlay();focus('[data-focus="discover-permission-principal"]');return;}u.form=null;const opener=closeOverlay();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
export const DP={
 discoverPermissionRetry:loadDiscoverPermissions,
 async discoverPermissionGrant(el){const u=state();if(!u.canManage||u.status!=='success')return;const form=u.form={draft:{principalId:''},principals:[],canManage:u.canManage,query:'',pickerOpen:false};openOverlay('discoverPermissionGrant',el);renderOverlay();focus('[data-focus="discover-permission-principal"]');try{const granted=new Set(u.rows.map(row=>row.principalId)),principals=await discoverPermissions.principals();if(u.form!==form)return;form.principals=principals.filter(principal=>!granted.has(principal.id));}catch(error){if(u.form!==form)return;form.error=error.message;}renderOverlay();},
 discoverPermissionOpenPicker(){const form=state().form;if(!form||form.saving)return;form.pickerOpen=!form.pickerOpen;renderOverlay();focus('[data-focus="discover-permission-principal"]');},
 discoverPermissionSelect(el){const form=state().form;if(!form||form.saving)return;form.draft.principalId=el.dataset.value;form.pickerOpen=false;form.query='';form.error=null;renderOverlay();focus('[data-focus="discover-permission-principal"]');},
 discoverPermissionClose(){const form=state().form;if(form)form.pickerOpen=false;closeDiscoverPermission();},
 async discoverPermissionSave(){const u=state(),form=u.form;if(!form||form.saving||!u.canManage||!form.draft.principalId)return;form.saving=true;form.error=null;renderOverlay();try{const principal=form.principals.find(item=>item.id===form.draft.principalId)?.principal,result=await discoverPermissions.grant(principal);Object.assign(u,result);form.saving=false;form.pickerOpen=false;closeDiscoverPermission();render();toast(phrase('Permission granted'));}catch(error){form.saving=false;form.error=error.message;renderOverlay();}},
 async discoverPermissionRevoke(el){const u=state();if(!u.canManage||u.revoking)return;u.revoking=true;try{Object.assign(u,await discoverPermissions.revoke(u.rows.find(row=>row.principalId===el.dataset.value)));render();toast(phrase('Permission revoked'));}catch(error){toast(error.message,true);}finally{u.revoking=false;}}
};
export const DPI={discoverPermissionQuery(el){const u=state();if(u.form){u.form.query=el.value;u.form.pickerOpen=true;u.form.error=null;renderOverlay();}else{u.query=el.value;render();}}};
