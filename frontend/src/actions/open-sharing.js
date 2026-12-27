import {S} from '../core/store.js';
import {render,renderOverlay} from '../shell/render.js';
import {closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {toast} from '../ui/toast.js';
import {openSharingApi as api,sharingLifetime,sharingLifetimeDraft,mergeSharingReceived,sharingProfile} from '../services/open-sharing-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {createSharingNotebookActions} from './open-sharing-notebooks.js';
import {createSharingObjectActions} from './open-sharing-objects.js';
export const sharingState=()=>S.ui.openSharing||={status:'idle',context:null,view:'received',kind:'shares',query:'',items:[],cursor:null,error:null,busy:false,wizard:null,recipient:null,expanded:null,provider:null,importDraft:null};
const text=key=>t('openSharing.'+key),url=(view,share)=>'#/catalog?'+new URLSearchParams({sharing:view,...(share?{share}:{})});
const notebookSharing=createSharingNotebookActions(sharingState),objectSharing=createSharingObjectActions(sharingState);
let epoch=0,controller,timer,targetEpoch=0,pickerEpoch=0,pickerController;
export function cancelSharing(){epoch++;targetEpoch++;pickerEpoch++;controller?.abort();pickerController?.abort();notebookSharing.cancel();objectSharing.cancel();clearTimeout(timer);}
function closeMenu(){closeOverlay();renderOverlay();}
const validName=v=>/^[a-z0-9][a-z0-9_]{0,62}$/.test(v);
async function list({more=false}={}){
 const s=sharingState(),mine=++epoch;controller?.abort();controller=new AbortController();s.status='loading';s.error=null;render();
 try{const page=s.view==='received'?await api.received({q:s.query,cursor:more?s.cursor:undefined,signal:controller.signal}):s.view==='providers'?await api.providers({q:s.query,cursor:more?s.cursor:undefined,signal:controller.signal}):await api.list(s.kind,{q:s.query,cursor:more?s.cursor:undefined,signal:controller.signal});if(mine!==epoch)return;const items=more?[...s.items,...page.items]:page.items;Object.assign(s,{items:s.view==='received'?mergeSharingReceived(items):items,cursor:page.nextCursor,status:'ready'});}
 catch(error){if(mine!==epoch||error.name==='AbortError')return;Object.assign(s,{status:'error',error:error.message});}render();if(s.focusTab){focus('[data-sharing-tab="'+s.view+'"]');s.focusTab=false;}if(s.focusKind){focus('[data-sharing-kind="'+s.kind+'"]');s.focusKind=false;}
}
export async function loadSharing(){
 cancelSharing();const s=sharingState(),mine=epoch,p=S.ui.params||{};Object.assign(s,{view:p.sharing==='received'?'received':p.sharing==='providers'?'providers':'sent',recipient:null,settings:null,provider:null,importDraft:null,wizard:null,notebookPicker:null,notebookView:null,objectPicker:null,volumeView:null,modelView:null,suspendConfirm:false,deleteConfirm:false,context:null,items:[],cursor:null,busy:false,error:null,status:'loading'});render();
 try{
  s.context=await api.context();if(mine!==epoch)return;
  if(p.sharing==='create'||p.share){
   const share=p.share?await api.get('shares',p.share):null,delivery=share?await api.delivery(share.id):{state:'draft',assets:[],recipientIds:[]};if(mine!==epoch)return;
   s.wizard={step:share?2:1,share,name:share?.name||'',description:share?.description||'',delivery,notebooks:[],notebooksLoaded:false,volumes:[],models:[],objectsLoaded:false,catalogs:[],schemas:[],tables:[],catalog:'',schema:'',recipients:[],recipientCursor:null,loading:false};s.status='ready';render();if(share)await loadWizardOptions();
  }else await list();
 }catch(error){if(mine!==epoch)return;Object.assign(s,{status:'error',error:error.message});render();}
}
async function loadWizardOptions(){
 const s=sharingState(),w=s.wizard;if(!w)return;w.loading=true;render();
 try{
  if(!w.catalogs.length)w.catalogs=await api.catalogs(sessionInfo.get().workspaceId);
  if(s.wizard!==w)return;
  for(const a of w.delivery.assets){if(a.availableColumns)continue;try{const detail=await catalogApi.getTable([a.catalog,a.schema,a.table].join('.'));if(s.wizard!==w)return;if(detail.datasetId===a.datasetId)a.availableColumns=detail.columns.map(c=>c.name);else a.unavailable=true;}catch{a.unavailable=true;}}
  if(!w.recipients.length){const page=await api.list('recipients');w.recipients=page.items;w.recipientCursor=page.nextCursor;}
 }catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){w.loading=false;render();}}
}
async function saveDelivery(w,state,changes={}){
 const result=await api.saveDelivery(w.share.id,{...w.delivery,...changes,state},w.share.revision);const previous=w.delivery.assets;w.delivery={...result,assets:result.assets.map(a=>({...a,availableColumns:previous.find(v=>v.datasetId===a.datasetId)?.availableColumns}))};w.share={...w.share,revision:result.revision};
}
async function saveStep(){
 const s=sharingState(),w=s.wizard,mine=epoch;if(!w||s.busy)return;
 if(w.step===1&&!validName(w.name.trim())){s.error=text('invalidName');render();return;}
 if(w.step===2&&w.delivery.assets.some(a=>!a.columns.length)){s.error=text('selectAssets');render();return;}
 if(w.step===4&&!w.delivery.recipientIds.length){s.error=text('selectRecipients');render();return;}
 const objects=w.volumes.some(v=>v.active)||w.models.some(v=>v.active);
 if(w.step===4&&!w.delivery.assets.length&&!objects&&!w.notebooks.some(v=>v.active)){s.error=text('selectDataOrNotebook');render();return;}
 if(w.step===4&&!w.delivery.assets.length&&!objects&&!w.recipients.some(r=>w.delivery.recipientIds.includes(r.id)&&r.authenticationType!=='open')){s.error=text('selectLocalRecipient');render();return;}
 s.busy=true;s.error=null;render();
 try{
  if(w.step===1){w.share=await api.save('shares',w.share?.id,{name:w.name,description:w.description},w.share?.revision);w.delivery=await api.delivery(w.share.id);}
  else if(w.step===2)await saveDelivery(w,w.delivery.state);
  else if(w.step===4){await saveDelivery(w,'active');if(mine!==epoch||S.ui.route!=='catalog')return;s.kind='shares';s.query='';toast(text('saved'));location.hash=url('sent');return;}
  if(s.wizard!==w||mine!==epoch)return;w.step++;if(w.step===2)await loadWizardOptions();if(w.step===3){if(!w.notebooksLoaded)await notebookSharing.loadMembers(w);if(s.wizard===w&&!w.objectsLoaded)await objectSharing.loadMembers(w);}
 }catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){s.busy=false;render();}}
}
async function chooseCatalog(el){const s=sharingState(),w=s.wizard;if(!w||s.busy)return;const selected=el.value,mine=++pickerEpoch;pickerController?.abort();pickerController=new AbortController();w.catalog=selected;w.schema='';w.schemas=[];w.tables=[];w.loading=true;s.error=null;render();try{const rows=selected?await catalogApi.listSchemas(selected,pickerController.signal):[];if(s.wizard===w&&mine===pickerEpoch&&w.catalog===selected)w.schemas=rows;}catch(error){if(s.wizard===w&&mine===pickerEpoch&&error.name!=='AbortError')s.error=error.message;}finally{if(s.wizard===w&&mine===pickerEpoch){w.loading=false;render();}}}
async function chooseSchema(el){const s=sharingState(),w=s.wizard;if(!w||s.busy)return;const selected=el.value,catalog=w.catalog,mine=++pickerEpoch;pickerController?.abort();pickerController=new AbortController();w.schema=selected;w.tables=[];w.loading=true;s.error=null;render();try{const rows=selected?await catalogApi.listTables(catalog,selected,pickerController.signal):[];if(s.wizard===w&&mine===pickerEpoch&&w.schema===selected&&w.catalog===catalog)w.tables=rows;}catch(error){if(s.wizard===w&&mine===pickerEpoch&&error.name!=='AbortError')s.error=error.message;}finally{if(s.wizard===w&&mine===pickerEpoch){w.loading=false;render();}}}
async function selectAsset(el){
 const s=sharingState(),w=s.wizard;if(!w||s.busy)return;const at=w.delivery.assets.findIndex(a=>a.datasetId===el.dataset.id);
 if(at>=0){w.delivery.assets.splice(at,1);render();return;}
 if(w.delivery.assets.length>=10){s.error=text('limit');render();return;}
 const table=w.tables.find(v=>v.datasetId===el.dataset.id);if(!table)return;s.busy=true;s.error=null;render();
 try{const detail=await catalogApi.getTable(table.id);if(s.wizard===w)w.delivery.assets.push({datasetId:table.datasetId,catalog:table.catalog,schema:table.schema,table:table.name,columns:detail.columns.map(c=>c.name),availableColumns:detail.columns.map(c=>c.name)});}
 catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){s.busy=false;render();}}
}
async function targets(q){const s=sharingState(),r=s.recipient,mine=++targetEpoch;if(!r)return;r.loading=true;render();try{const result=await api.context(q);if(s.recipient===r&&mine===targetEpoch){r.targets=result.targets;r.truncated=result.truncated;}}catch(error){if(s.recipient===r&&mine===targetEpoch)r.error=error.message;}finally{if(s.recipient===r&&mine===targetEpoch){r.loading=false;render();}}}
async function accessMetadata(r){const s=sharingState();if(r.authenticationType==='oidc'){try{const policy=await api.oidcPolicy(r.id);if(s.recipient===r)r.oidcPolicy=policy;}catch(error){if(s.recipient===r)r.error=error.message;}if(s.recipient===r)render();return;}if(r.authenticationType!=='open')return;try{const {activationLink,...metadata}=await api.activation(r.id);if(s.recipient===r)r.activation={...metadata,canCopy:Boolean(activationLink)};}catch(error){if(s.recipient===r)r.error=error.message;}if(s.recipient===r)render();}
async function changeAccess(){const s=sharingState(),r=s.recipient;if(!r?.confirmAccess||r.saving)return;const action=r.confirmAccess;if(action==='rotate'&&r.customLifetime&&!sharingLifetime(r)){r.error=text('invalidLifetime');render();return;}r.saving=true;r.error=null;render();try{const item=await api.access(r.id,action,r.revision,r);if(s.recipient!==r)return;Object.assign(r,{revision:item.revision,revokedAt:item.revokedAt,confirmAccess:null});await accessMetadata(r);if(s.wizard){const at=s.wizard.recipients.findIndex(v=>v.id===item.id);if(at>=0)s.wizard.recipients[at]=item;}else await list();toast(text('saved'));}catch(error){if(s.recipient===r)r.error=error.message;}finally{if(s.recipient===r){r.saving=false;render();}}}
// --- CON-06 (consumer): providers imported by the profile file, shares/tabelas from the provider and catalog from the share ---
async function openProvider(id){
 const s=sharingState(),mine=epoch,v={id,item:null,shares:[],tables:{},expanded:null,loading:true,saving:false,error:null,confirm:null,catalogName:'',replaceText:''};s.provider=v;render();
 try{v.item=await api.provider(id);if(mine!==epoch||s.provider!==v)return;v.shares=await api.providerShares(id);}
 catch(error){if(s.provider===v)v.error=error.message;}
 finally{if(s.provider===v){v.loading=false;render();}}
}
async function expandShare(v,share){
 const s=sharingState();v.expanded=v.expanded===share?null:share;v.error=null;render();
 if(v.expanded!==share||v.tables[share])return;v.loading=true;render();
 try{const tables=await api.providerTables(v.id,share);if(s.provider===v)v.tables[share]=tables;}
 catch(error){if(s.provider===v)v.error=error.message;}
 finally{if(s.provider===v){v.loading=false;render();}}
}
async function createCatalog(){
 const s=sharingState(),v=s.provider,mine=epoch;if(!v?.expanded||v.saving)return;const name=v.catalogName.trim();
 if(!validName(name)){v.error=text('invalidName');render();return;}
 v.saving=true;v.error=null;render();
 try{const created=await api.createCatalog(v.id,{name,share:v.expanded});if(mine!==epoch)return;toast(text('catalogCreated').replace('{name}',created.name));v.catalogName='';}
 catch(error){if(s.provider===v)v.error=error.message;}
 finally{if(s.provider===v){v.saving=false;render();}}
}
async function importProvider(){
 const s=sharingState(),d=s.importDraft,mine=epoch;if(!d||d.saving)return;
 const profile=sharingProfile(d.profileText);
 if(!validName(d.name.trim())){d.error=text('invalidName');render();return;}
 if(!profile){d.error=text('profileInvalid');render();return;}
 d.saving=true;d.error=null;render();
 try{await api.importProvider({name:d.name,description:d.description},profile);if(mine!==epoch)return;s.importDraft=null;toast(text('providerImported'));await list();}
 catch(error){if(s.importDraft===d){d.saving=false;d.error=error.message;render();}}
}
async function providerAction(){
 const s=sharingState(),v=s.provider,mine=epoch;if(!v?.item||!v.confirm||v.saving)return;
 const profile=v.confirm==='replace'?sharingProfile(v.replaceText):null;
 if(v.confirm==='replace'&&!profile){v.error=text('profileInvalid');render();return;}
 v.saving=true;v.error=null;render();
 try{
  if(v.confirm==='replace'){v.item=await api.replaceProfile(v.id,profile,v.item.revision);v.replaceText='';v.shares=await api.providerShares(v.id);v.tables={};toast(text('profileReplaced'));}
  else{await api.removeProvider(v.id,v.item.revision);if(mine!==epoch)return;s.provider=null;toast(text('providerRemoved'));await list();return;}
 }catch(error){if(s.provider===v)v.error=error.message;}
 finally{if(s.provider===v){v.saving=false;v.confirm=null;render();}}
}
function readProfileFile(el,assign){const file=el.files?.[0];if(!file)return;file.text().then(text=>{assign(text);render();}).catch(()=>{assign('');render();});}
export const SHA={
 ...notebookSharing.actions,
 ...objectSharing.actions,
 sharingImportOpen(){closeMenu();const s=sharingState();if(!s.context?.canCreate)return;s.importDraft={name:'',description:'',profileText:'',saving:false,error:null};render();focus('[data-sharing-import-name]');},
 sharingImportClose(){const s=sharingState();if(!s.importDraft?.saving){s.importDraft=null;render();focus('[data-sharing-import-open]');}},
 sharingImportSave:importProvider,
 sharingProviderOpen(el){return openProvider(el.dataset.id);},
 sharingProviderClose(){const s=sharingState();if(!s.provider?.saving){s.provider=null;render();}},
 sharingProviderShare(el){const v=sharingState().provider;if(v&&!v.saving)return expandShare(v,el.dataset.share);},
 sharingCreateCatalog:createCatalog,
 sharingProviderAsk(el){const v=sharingState().provider;if(v?.item&&!v.saving&&['replace','remove'].includes(el.dataset.value)){v.confirm=el.dataset.value;v.error=null;render();focus('[data-a="sharingProviderCancel"]');}},
 sharingProviderCancel(){const v=sharingState().provider;if(v&&!v.saving){v.confirm=null;v.replaceText='';render();}},
 sharingProviderConfirm:providerAction,
 sharingOpen(){closeMenu();location.hash=url('received');},
 sharingTab(el){sharingState().focusTab=true;location.hash=url(el.dataset.value);},
 sharingCollection(el){const s=sharingState();s.focusKind=true;s.kind=el.dataset.value;s.query='';return list();},
 sharingRefresh(){return list();},sharingMore(){return list({more:true});},
 sharingStart(){closeMenu();location.hash=url('create');},
 sharingEdit(el){location.hash=url('sent',el.dataset.id);},
 sharingCancel(){if(!sharingState().busy)location.hash=url('sent');},
 sharingNext:saveStep,
 sharingBack(){const s=sharingState();if(s.wizard&&!s.busy&&s.wizard.step>1){s.wizard.step--;s.error=null;render();}},
 sharingToggleAsset:selectAsset,
 sharingRemoveAsset(el){const s=sharingState();if(s.wizard&&!s.busy){s.wizard.delivery.assets=s.wizard.delivery.assets.filter(a=>a.datasetId!==el.dataset.id);render();}},
 sharingRecipientToggle(el){const s=sharingState(),w=s.wizard;if(!w||s.busy)return;const ids=w.delivery.recipientIds,index=ids.indexOf(el.dataset.id);if(index>=0)ids.splice(index,1);else if(ids.length<10)ids.push(el.dataset.id);else s.error=text('limit');render();},
 async sharingRecipientMore(){const s=sharingState(),w=s.wizard;if(!w?.recipientCursor||w.loading)return;w.loading=true;render();try{const page=await api.list('recipients',{cursor:w.recipientCursor});if(s.wizard===w){w.recipients.push(...page.items);w.recipientCursor=page.nextCursor;}}catch(error){s.error=error.message;}finally{if(s.wizard===w){w.loading=false;render();}}},
 sharingOpenRecipient(){closeMenu();const s=sharingState();if(!s.context?.canCreate)return;s.recipient={name:'',description:'',authenticationType:'local',email:'',issuer:'',jwksUri:'',subject:'',subjectClaim:'sub',customLifetime:false,...sharingLifetimeDraft(s.context.recipientTokenLifetimeSeconds||2592000),identifier:'',target:null,targets:s.context.targets,truncated:s.context.truncated,query:'',loading:false,saving:false,error:null};render();focus('[data-sharing-recipient-name]');},
 sharingRecipientEdit(el){const s=sharingState(),item=s.items.find(v=>v.id===el.dataset.id);if(!item)return;const target=s.context?.targets.find(v=>v.workspaceId===item.workspaceId&&v.subjectId===item.subjectId&&v.subjectKind===item.subjectKind)||{workspaceId:item.workspaceId,subjectId:item.subjectId,subjectKind:item.subjectKind,displayName:item.workspaceId};s.recipient={...item,authenticationType:item.authenticationType||'local',customLifetime:false,...sharingLifetimeDraft(s.context.recipientTokenLifetimeSeconds||2592000),identifier:'',target,targets:[],truncated:false,query:'',loading:false,saving:false,error:null};render();focus('[data-sharing-recipient-name]');void accessMetadata(s.recipient);},
 sharingCloseRecipient(){const s=sharingState();if(!s.recipient?.saving){s.recipient=null;targetEpoch++;render();focus('[data-sharing-recipient-open]');}},
 async sharingCreateRecipient(){const s=sharingState(),r=s.recipient;if(!r||r.saving)return;if(!validName(r.name.trim()))r.error=text('invalidName');else if(r.authenticationType!=='open'&&!r.target)r.error=text('selectTarget');else if(r.authenticationType==='open'&&!r.id&&r.customLifetime&&!sharingLifetime(r))r.error=text('invalidLifetime');else if(r.authenticationType==='oidc'&&!r.id&&(!/^https:\/\/\S+$/.test(String(r.issuer||'').trim())||!String(r.subject||'').trim()))r.error=text('selectIssuer');else{r.saving=true;r.error=null;render();try{const creating=!r.id,item=r.authenticationType==='open'&&creating?await api.openRecipient(r):r.authenticationType==='oidc'&&creating?await api.oidcRecipient(r):await api.recipient(r,r.target,r.id,r.revision);if(s.recipient!==r)return;if(s.wizard){const at=s.wizard.recipients.findIndex(v=>v.id===item.id);if(at>=0)s.wizard.recipients[at]=item;else{s.wizard.recipients.push(item);s.wizard.delivery.recipientIds.push(item.id);}}if(creating&&(item.authenticationType==='open'||item.authenticationType==='oidc')){Object.assign(r,item,{target:{workspaceId:item.workspaceId,subjectId:item.subjectId,subjectKind:item.subjectKind,displayName:item.workspaceId}});await accessMetadata(r);}else s.recipient=null;if(!s.wizard){s.kind='recipients';await list();}toast(text('saved'));return;}catch(error){if(s.recipient===r)r.error=error.message;}finally{if(s.recipient===r){r.saving=false;render();}}}render();},
 async sharingCopyActivation(){const s=sharingState(),r=s.recipient;if(!r?.id||r.saving)return;r.saving=true;r.error=null;render();try{const a=await api.activation(r.id);if(s.recipient!==r)return;if(!a.activationLink)throw new Error(text('activationUnavailable'));await navigator.clipboard.writeText(a.activationLink);toast(text('linkCopied'));}catch(error){if(s.recipient===r)r.error=error.message;}finally{if(s.recipient===r){r.saving=false;render();}}},
 async sharingCopyAudience(){const r=sharingState().recipient,value=r?.oidcPolicy?.audience;if(!value)return;try{await navigator.clipboard.writeText(value);toast(text('audienceCopied'));}catch{toast(text('audience'),true);}},
 sharingAccessAsk(el){const r=sharingState().recipient;if(r&&!r.saving&&['rotate','revoke'].includes(el.dataset.value)){r.confirmAccess=el.dataset.value;r.error=null;render();focus('[data-a="sharingAccessCancel"]');}},
 sharingAccessCancel(){const r=sharingState().recipient;if(r&&!r.saving){r.confirmAccess=null;render();}},sharingAccessConfirm:changeAccess,
 async sharingSettings(){const s=sharingState(),mine=epoch;if(!s.context?.canCreate)return;closeMenu();const v={loading:true,saving:false,error:null};s.settings=v;render();try{const item=await api.metastore();if(mine!==epoch||s.settings!==v)return;Object.assign(v,{item,enabled:item.externalSharingEnabled,...sharingLifetimeDraft(item.recipientTokenLifetimeSeconds||2592000),loading:false});}catch(error){if(mine===epoch&&s.settings===v)Object.assign(v,{loading:false,error:error.message});}if(s.settings===v){render();focus('[data-focus="sharing-external-switch"]');}},
 sharingSettingsClose(){const s=sharingState();if(!s.settings?.saving){s.settings=null;render();focus('[data-a="sharingSettings"]');}},
 sharingExternalToggle(){const s=sharingState(),v=s.settings;if(v&&!v.saving&&s.context?.externalSharingAvailable){v.enabled=!v.enabled;render();focus('[data-focus="sharing-external-switch"]');}},
 async sharingSettingsSave(){const s=sharingState(),v=s.settings,mine=epoch;if(!v?.item||v.saving)return;const lifetime=sharingLifetime(v);if(!lifetime){v.error=text('invalidLifetime');render();return;}v.saving=true;v.error=null;render();try{await api.settings(v.item,{externalSharingEnabled:v.enabled,recipientTokenLifetimeSeconds:lifetime});if(mine!==epoch)return;s.context=await api.context();if(mine!==epoch)return;s.settings=null;toast(text('saved'));}catch(error){if(s.settings===v)v.error=error.message;}finally{if(s.settings===v)v.saving=false;render();}},
 // Delete share (product dialogue, never confirm() from browser): The server cuts all access derived from the commit.
 sharingDeleteAsk(){const s=sharingState();if(!s.busy&&s.wizard?.share){s.deleteConfirm=true;s.error=null;render();focus('[data-a="sharingDeleteCancel"]');}},
 sharingDeleteCancel(){const s=sharingState();if(!s.busy){s.deleteConfirm=false;render();focus('[data-a="sharingDeleteAsk"]');}},
 async sharingDelete(){const s=sharingState(),w=s.wizard,mine=epoch;if(!w?.share||s.busy)return;s.busy=true;s.error=null;render();try{await api.remove('shares',w.share.id,w.share.revision);if(mine!==epoch||S.ui.route!=='catalog')return;s.deleteConfirm=false;s.kind='shares';location.hash=url('sent');toast(text('shareDeleted'));}catch(error){s.error=error.message;}finally{s.busy=false;render();}},
 // Delete recipient (confirmation within the dialogue itself): credentials, activation, OIDC policy and concessions fall together.
 sharingRecipientDeleteAsk(){const r=sharingState().recipient;if(r?.id&&!r.saving){r.confirmDelete=true;r.confirmAccess=null;r.error=null;render();focus('[data-a="sharingRecipientDeleteCancel"]');}},
 sharingRecipientDeleteCancel(){const r=sharingState().recipient;if(r&&!r.saving){r.confirmDelete=false;render();focus('[data-a="sharingRecipientDeleteAsk"]');}},
 async sharingRecipientDelete(){const s=sharingState(),r=s.recipient,mine=epoch;if(!r?.id||!r.confirmDelete||r.saving)return;r.saving=true;r.error=null;render();try{await api.remove('recipients',r.id,r.revision);if(s.recipient!==r||mine!==epoch)return;s.recipient=null;if(s.wizard){s.wizard.recipients=s.wizard.recipients.filter(v=>v.id!==r.id);s.wizard.delivery.recipientIds=s.wizard.delivery.recipientIds.filter(v=>v!==r.id);render();}else{s.kind='recipients';await list();}toast(text('recipientDeleted'));focus('[data-sharing-recipient-open]');}catch(error){if(s.recipient===r){r.saving=false;r.error=error.message;render();}}},
 sharingSuspendAsk(){const s=sharingState();if(!s.busy&&s.wizard?.share){s.suspendConfirm=true;render();focus('[data-a="sharingSuspendCancel"]');}},
 sharingSuspendCancel(){if(!sharingState().busy){sharingState().suspendConfirm=false;render();}},
 async sharingSuspend(){const s=sharingState(),w=s.wizard,mine=epoch;if(!w?.share||s.busy)return;s.busy=true;s.error=null;render();try{await saveDelivery(w,'suspended',{assets:[],recipientIds:[]});if(mine!==epoch||S.ui.route!=='catalog')return;s.suspendConfirm=false;location.hash=url('sent');toast(text('saved'));}catch(error){s.error=error.message;}finally{s.busy=false;render();}},
 sharingExpand(el){const s=sharingState(),key=el.dataset.key;s.expanded=s.expanded===key?null:key;render();},
 async sharingCopy(){const value=sharingState().context?.sharingIdentifier;if(value){try{await navigator.clipboard.writeText(value);toast(text('saved'));}catch{toast(text('sharingIdentifier'),true);}}},
};
export const SHI={
 ...notebookSharing.inputs,
 ...objectSharing.inputs,
 sharingSearch(el){sharingState().query=el.value;clearTimeout(timer);timer=setTimeout(()=>void list(),250);},
 sharingImportDraft(el){const d=sharingState().importDraft;if(d&&!d.saving&&['name','description','profileText'].includes(el.name))d[el.name]=el.value;},
 sharingImportFile(el){const d=sharingState().importDraft;if(d&&!d.saving)readProfileFile(el,text=>{d.profileText=text;});},
 sharingProviderDraft(el){const v=sharingState().provider;if(v&&!v.saving&&['catalogName','replaceText'].includes(el.name))v[el.name]=el.value;},
 sharingProviderFile(el){const v=sharingState().provider;if(v&&!v.saving)readProfileFile(el,text=>{v.replaceText=text;});},
 sharingDraft(el){const s=sharingState(),w=s.wizard;if(w&&!s.busy&&['name','description'].includes(el.name)){w[el.name]=el.value;const count=el.parentElement?.querySelector('[data-sharing-count]');if(count)count.textContent=w.description.length+' / 255';const next=document.querySelector('[data-a="sharingNext"]');if(next&&w.step===1)next.disabled=!validName(w.name.trim())||!w.share&&!s.context?.canCreate;}},
 sharingCatalog:chooseCatalog,sharingSchema:chooseSchema,
 sharingColumn(el){const s=sharingState(),w=s.wizard;if(!w||s.busy)return;const a=w.delivery.assets.find(v=>v.datasetId===el.dataset.id);if(!a)return;if(!el.checked)a.columns=a.columns.filter(v=>v!==el.dataset.column);else if(a.availableColumns?.includes(el.dataset.column)&&!a.columns.includes(el.dataset.column))a.columns.push(el.dataset.column);render();},
 sharingRecipientDraft(el){const r=sharingState().recipient;if(r&&!r.saving&&['name','description','email','issuer','jwksUri','subject','subjectClaim'].includes(el.name))r[el.name]=el.value;},
 sharingRecipientType(el){const s=sharingState(),r=s.recipient;if(r&&!r.id&&!r.saving&&['local','open','oidc'].includes(el.value)&&(el.value==='local'||s.context.externalSharingEnabled&&s.context.externalSharingAvailable)){r.authenticationType=el.value;r.error=null;render();focus('[data-sharing-recipient-type][value="'+el.value+'"]');}},
 sharingLifetime(el){const r=sharingState().recipient;if(!r||r.saving)return;if(el.name==='customLifetime'){r.customLifetime=el.checked;render();}else if(['lifetime','unit'].includes(el.name))r[el.name]=el.value;},
 sharingSettingsDraft(el){const v=sharingState().settings;if(!v||v.saving)return;if(el.name==='enabled'){v.enabled=el.checked;render();focus('[data-focus="sharing-external-switch"]');}else if(['lifetime','unit'].includes(el.name))v[el.name]=el.value;},
 sharingTarget(el){const r=sharingState().recipient;if(r&&!r.saving){r.identifier=el.value;r.target=r.targets.find(v=>v.sharingIdentifier===el.value)||null;}},
 sharingTargetSearch(el){const r=sharingState().recipient;if(r&&!r.saving){r.query=el.value;clearTimeout(timer);timer=setTimeout(()=>void targets(r.query),250);}},
};
if(typeof document!=='undefined'){
 document.addEventListener?.('keydown',event=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
  const button=event.target?.closest?.('[data-sharing-tab],[data-sharing-kind]');if(!button)return;
  const tab=button.hasAttribute('data-sharing-tab'),nodes=[...document.querySelectorAll(tab?'[data-sharing-tab]':'[data-sharing-kind]')],at=nodes.indexOf(button);
  const next=event.key==='Home'?0:event.key==='End'?nodes.length-1:(at+(event.key==='ArrowRight'?1:-1)+nodes.length)%nodes.length;
  event.preventDefault();const target=nodes[next];if(!target)return;if(tab)SHA.sharingTab({dataset:{value:target.dataset.sharingTab}});else void SHA.sharingCollection({dataset:{value:target.dataset.sharingKind}});
 });
 document.addEventListener?.('keydown',event=>{
  const s=S.ui.openSharing;if((!s?.recipient&&!s?.suspendConfirm&&!s?.deleteConfirm&&!s?.settings&&!s?.notebookPicker&&!s?.notebookView&&!s?.objectPicker&&!s?.volumeView&&!s?.modelView&&!s?.provider&&!s?.importDraft)||S.ui.route!=='catalog'||!S.ui.params?.sharing)return;
  if(event.key==='Escape'){
   event.preventDefault();
   if(s.notebookPicker)SHA.sharingNotebookClose();else if(s.notebookView?.destination)SHA.sharingNotebookCloneCancel();else if(s.notebookView)SHA.sharingNotebookClose();
   else if(s.objectPicker||s.volumeView||s.modelView)SHA.sharingObjectClose();
   else if(s.importDraft)SHA.sharingImportClose();else if(s.provider?.confirm)SHA.sharingProviderCancel();else if(s.provider)SHA.sharingProviderClose();
   else if(s.settings)SHA.sharingSettingsClose();else if(s.recipient?.confirmDelete)SHA.sharingRecipientDeleteCancel();else if(s.recipient?.confirmAccess)SHA.sharingAccessCancel();else if(s.recipient)SHA.sharingCloseRecipient();else if(s.deleteConfirm)SHA.sharingDeleteCancel();else SHA.sharingSuspendCancel();
  }
  if(event.key==='Tab'){const nodes=[...document.querySelectorAll('.sharing-dialog button:not([disabled]),.sharing-dialog input:not([disabled]),.sharing-dialog select:not([disabled]),.sharing-dialog textarea:not([disabled])')];const first=nodes[0],last=nodes.at(-1);if(!document.activeElement?.closest('.sharing-dialog')){event.preventDefault();(event.shiftKey?last:first)?.focus();}else if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
 });
}
