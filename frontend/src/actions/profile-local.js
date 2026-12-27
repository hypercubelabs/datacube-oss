import {sessionInfo} from '../core/session-info.js';
import {phrase, t} from '../core/i18n.js';
import {S,store} from '../core/store.js';
import {profileLocal} from '../services/profile-local.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {openAccountDemo,accountHash} from './account-demo.js';
const state=()=>S.ui.profileLocal||={error:null,notice:null};
function close({restore=true}={}){const opener=closeOverlay();renderOverlay();if(restore)focus(opener);}
function sync(){const u=state();if(S.ui.overlay)Object.assign(S.ui.overlay,{error:u.error,notice:u.notice});}
function focusSession(){const session=profileLocal.session();focus(session.status==='error'?'[data-a="profileLocalRetry"]':session.status==='ended'?'[data-focus="profile-local-resume"]':S.ui.overlay?'[data-modal-root] button:not([disabled]),[data-modal-root] input,[data-modal-root] textarea,[data-pop-root] [role^="menuitem"],.drawer button':'#main-content');}
function open(type,el){const u=state();u.error=null;u.notice=null;openOverlay(type,el);sync();renderOverlay();}
export const PA={
 // DAT-248 (slice 4): choose another workspace from the top selector; the server decides, the application reloads.
 async switchWorkspace(el){const id=el.dataset.value||'';close();try{await sessionInfo.switchWorkspace(id);}catch(error){toast(error?.message&&!/^[a-z_]+$/.test(error.message)?error.message:t('shell.switchWorkspaceFailed'),true);}},
 workspaceInfo(el){open('profileLocalInfo',el);},
 async workspaceCopy(el){const label=el.dataset.value,text=el.dataset.copy||'';close();try{await navigator.clipboard.writeText(text);toast(phrase('Copied ')+label,false,{placement:'side',title:phrase('Success')});}catch{toast(phrase('Copy is unavailable in this browser'),true);}},
 async previews(el){
  open('profileLocalPreviews',el);const o=S.ui.overlay;if(!o)return;o.previews={status:'loading',items:[]};renderOverlay();
  try{const {accountFeatures}=await import('../services/account-features-api.js');const f=await accountFeatures.get({force:true});if(S.ui.overlay===o){o.previews={status:'ready',items:f.items};renderOverlay();}}
  catch{if(S.ui.overlay===o){o.previews={status:'error',items:[]};renderOverlay();}}
 },
 // SHL-09: New › More opens and closes the list of entries.
 newMore(){const o=S.ui.overlay;if(o?.type==='new'){o.moreOpen=!o.moreOpen;renderOverlay();}},
 // R3G: The feedback from the profile menu goes to the server (POST /v1/feedback, same dialog as Catalog), never stays only in the browser.
 async sendFeedback(el){const {CMA}=await import('./catalog-menus.js');CMA.catalogFeedbackOpen(el);},
 logout(){close({restore:false});return sessionInfo.logout();},
 account(el){openAccountDemo(el);accountHash();},
 profileLocalClose(){close();},
 profileLocalResume(){try{profileLocal.resumeSession();store.refresh({notify:true});state().error=null;}catch(error){state().error=error.message;}render();focusSession();},
 profileLocalRetry(){const session=profileLocal.session();if(session.status==='active')store.refresh({notify:true});state().error=session.error||null;render();focusSession();},
 profileLocalSettings(){close({restore:false});location.hash='#/settings';}
};
export const PI={};
export const PS={
 profileLocalConfirmLogout(){const u=state();try{profileLocal.endSession();close({restore:false});render();focus('[data-focus="profile-local-resume"]');}catch(error){u.error=error.message;sync();renderOverlay();}}
};
window.addEventListener('storage',event=>{if(event.key!==profileLocal.key)return;if(profileLocal.session().status==='active')store.refresh({notify:true});render();});
