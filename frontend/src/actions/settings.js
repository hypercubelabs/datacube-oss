import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {settingsService} from '../services/settings.js';
import {SETTINGS_SECTIONS} from '../core/settings-navigation.js';
import {render} from '../shell/render.js';
import {presentRead} from '../shell/loading.js';
import {focus} from '../core/utils.js';

let request,writing=0,refreshing=0;
// The Settings page now shows only Identity and access (src/actions/identity.js); the local preferences have no screen, so nothing here reactions.
const active=()=>false;
export const settingsState=()=>S.ui.settings||={section:'profile',status:'idle',snapshot:null,select:null,error:null,notice:null,navOpen:false};
export function cancelSettings(){request?.abort();request=null;if(S.ui.settings)Object.assign(S.ui.settings,{select:null,navOpen:false,notice:null});}
export async function loadSettings(){
 request?.abort();const ctl=request=new AbortController(),u=settingsState(),section=S.ui.params.section||S.ui.params.tab||'profile';
 if(u.status==='idle')u.navOpen=true;else if(u.section!==section)u.navOpen=false;
 Object.assign(u,{section:SETTINGS_SECTIONS.has(section)?section:'profile',status:'loading',snapshot:null,select:null,error:null,notice:null});render();
 const current=()=>active()&&request===ctl;
 try{const result=await presentRead(()=>{refreshing++;try{return settingsService.get({signal:ctl.signal});}finally{refreshing--;}},{signal:ctl.signal,isCurrent:current});if(!current())return;Object.assign(u,{snapshot:result,status:'ready'});}
 catch(error){if(ctl.signal.aborted||!current())return;Object.assign(u,{status:'error',error:error.message,snapshot:null});}
 if(current()){render();if(u.status==='ready'&&u.section==='preferences'&&S.ui.params.picker==='theme'&&u.snapshot.canEdit)STA.settingsPicker({dataset:{value:'theme'}});}
}
function closeSelect({restore=true}={}){const u=settingsState(),key=u.select;u.select=null;render();if(restore&&key)focus('[data-focus="settings-'+key+'"]');}
export const STA={
 settingsRetry(){return loadSettings();},
 settingsNav(){settingsState().navOpen=!settingsState().navOpen;render();focus(settingsState().navOpen?'#settings-nav [aria-current=page]':'[data-focus="settings-nav"]');},
 settingsPicker(el){const key=el.dataset.value,u=settingsState();if(!['theme','language','dateFormat','timeFormat'].includes(key)||u.status!=='ready')return;refreshing++;try{const fresh=settingsService.snapshot();u.snapshot=fresh;if(!fresh.canEdit){u.select=null;u.error=phrase('Local settings are read-only.');u.notice=null;}else{u.select=u.select===key?null:key;u.error=null;u.notice=null;}}catch(error){Object.assign(u,{snapshot:null,select:null,status:'error',error:error.message,notice:null});}finally{refreshing--;render();if(u.select){const option=document.querySelector('#settings-'+key+'-options [aria-selected=true]:not([disabled])')||document.querySelector('#settings-'+key+'-options [role=option]:not([disabled])');option?.focus();}else focus(u.snapshot?.canEdit?'[data-focus="settings-'+key+'"]':'[data-keep="settings-content"]');}},
 settingsChoose(el){const u=settingsState(),key=u.select,value=el.dataset.value;if(!key)return;writing++;try{u.snapshot=settingsService.set(key,value);u.select=null;u.error=null;u.notice=phrase('Preference saved locally.');}catch(error){u.error=error.message;try{u.snapshot=settingsService.snapshot();if(!u.snapshot.canEdit){u.select=null;u.notice=null;}}catch(freshError){Object.assign(u,{snapshot:null,status:'error',select:null,error:freshError.message,notice:null});}}finally{writing--;render();focus(u.snapshot?.canEdit?'[data-focus="settings-'+key+'"]':'[data-keep="settings-content"]');}},
 settingsToggle(el){const u=settingsState();if(u.status!=='ready')return;writing++;try{u.snapshot=settingsService.set('plotly',!settingsService.snapshot().plotly);u.error=null;u.notice=null;}catch(error){u.error=error.message;}finally{writing--;}render();focus('[data-focus="settings-plotly"]');},
 settingsInfo(el){const u=settingsState();u.notice=(el.dataset.value||phrase('This setting'))+phrase(' is managed by workspace admins and is unavailable in Datacube.');render();},
 settingsMfa(){settingsState().notice=phrase('Manage MFA is unavailable in Datacube.');render();},
 settingsDismissNotice(){settingsState().notice=null;render();}
};
document.addEventListener('click',event=>{if(active()&&settingsState().select&&!event.target.closest('[data-settings-select]')){settingsState().select=null;setTimeout(()=>{if(active()&&!settingsState().select)render();},0);}});
document.addEventListener('keydown',event=>{
 if(!active()||S.ui.overlay)return;const u=settingsState();if(!u.select){if(['ArrowDown','ArrowUp'].includes(event.key)&&event.target.matches('[data-a=settingsPicker]')){event.preventDefault();STA.settingsPicker(event.target);}return;}
 if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();closeSelect();return;}
 if(event.key==='Tab'){closeSelect();return;}
 if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)||!event.target.closest('[data-settings-select]'))return;
 event.preventDefault();event.stopImmediatePropagation();const options=[...document.querySelectorAll('#settings-'+u.select+'-options [role=option]:not([disabled])')],at=options.indexOf(document.activeElement),next=options[event.key==='Home'?0:event.key==='End'?options.length-1:(at+(event.key==='ArrowDown'?1:-1)+options.length)%options.length];next?.focus();
},true);
window.addEventListener('local:state',()=>{if(!active()||writing||refreshing)return;loadSettings();});
