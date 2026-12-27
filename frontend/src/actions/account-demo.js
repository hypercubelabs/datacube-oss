import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {focus} from '../core/utils.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {newAccountDemoState,tokenRows,tokenCsv} from '../components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText as text} from '../components/account-demo-strings.js';
import {phrase, t as tr} from '../core/i18n.js';

const state=()=>S.ui.accountDemo;
const active=()=>S.ui.overlay?.type==='accountDemo'&&state();
function paint({title=false}={}){renderOverlay();placeRowMenu();if(title)focus('[data-account-demo] [data-focus="ac-title"]');}
// The . . menu of the line is stuck in the cell (which cuts what goes past it): position fixed just below the button, above the table.
function placeRowMenu(){
 const menu=document.querySelector('[data-account-demo] .ac-row-menu'),opener=menu?.parentElement?.querySelector('[aria-haspopup="menu"]');if(!menu||!opener)return;
 const r=opener.getBoundingClientRect();menu.style.position='fixed';menu.style.top=`${Math.round(r.bottom+4)}px`;menu.style.left=`${Math.max(8,Math.round(r.right-menu.offsetWidth))}px`;menu.style.right='auto';
}
export function openAccountDemo(el){const opener=S.ui.overlay?.opener;S.ui.accountDemo={...newAccountDemoState(),workspace:currentWorkspace()};openOverlay('accountDemo',el);if(opener)S.ui.overlay.opener=opener;paint();void loadInstallation();void loadAccount();void loadWorkspaces();}
// The workspace of this installation: name given by the administrator, address of this own page and e-mail of whom it is logged in.
function currentWorkspace(){const who=sessionInfo.get();return {id:who.workspaceId,name:sessionInfo.workspaceLabel(),url:location.origin+'/',email:who.email,label:typeof sessionInfo.defaults==='function'?sessionInfo.defaults()?.label??null:null};}
// As in the reference, open workspace from Account Console opens another tab; the console continues on this one.
function openWorkspace(){window.open(location.origin+'/#/home','_blank','noopener');}
// Real users and groups: loaded upon entering User management and reloaded after each change.
// The API and the list of people enter by dynamic import; the console opens equal without them.
let loadSeq=0;
// Each area loads what the server has: User management (users, groups, main service and account roles),
// Token report (workspace tokens for the administrator; the others themselves) and Account settings (workspace name).
const AREA=view=>/^I(0[1-9]|10)$/.test(view)||view==='W04'?'identity':view==='S05'?'tokens':view==='T08'?'settings':view==='T06'||view==='T07'?'preferences':view==='U01'?'usage':view==='U02'||view==='U03'?'budgets':view==='C02'?'catalog':view==='T09'?'platform':view==='T05'||view==='P01'?'features':view==='W03'?'settings':view==='R01'||view==='R03'?'cloud':null;
async function loadArea(view){
 const u=active(),area=AREA(view);if(!u||!area)return;
 if(area==='platform'){const {loadPlatformConfig}=await import('./platform-config.js');return loadPlatformConfig();}
 const seq=++loadSeq;u.live=true;u.loading=true;u.error=null;u.loaded=area;paint();
 try{
  const {identityApi}=await import('../services/identity-api.js');
  const {consoleApi}=await import('../services/console-api.js');
  const admin=identityApi.isAdmin();
  const principals=()=>admin?consoleApi.principals().catch(()=>[]):Promise.resolve([]);
  if(area==='identity'){
   const [users,groups,list,roles,groupDetail]=await Promise.all([identityApi.users(),identityApi.groups(),principals(),accountRoles(),view==='I10'&&u.groupId?identityApi.group(u.groupId).catch(e=>{if(e?.status===404)return null;throw e;}):null]);
   if(seq!==loadSeq||active()!==u)return;Object.assign(u,{users,groups,principals:list,groupDetail},roles);
  }else if(area==='tokens'){
   // The administrator sees the tokens of all workspace (main people and service); the others, only the ones themselves.
   const [users,tokens,list]=await Promise.all([identityApi.users().catch(()=>[]),admin?consoleApi.workspaceTokens():consoleApi.tokens(),principals()]);
   if(seq!==loadSeq||active()!==u)return;
   const me=sessionInfo.get();
   const live=new Set(tokens.map(x=>x.id));
   Object.assign(u,{users,principals:list,tokenScope:admin?'workspace':'own',tokenSelected:(u.tokenSelected||[]).filter(id=>live.has(id)),tokens:tokens.map(x=>({...x,principalName:x.subjectId===me.subjectId?me.email:x.subjectId}))});
  }else if(area==='usage'){
   const {request}=await import('../real/api.js');
   const body=(await request('/v1/usage?days='+(u.usageDays||30))).body;
   if(!body||!Array.isArray(body.days))throw new Error(phrase('The server returned an incompatible usage report.'));
   if(seq!==loadSeq||active()!==u)return;u.usage=body;
  }else if(area==='budgets'){
   const {request}=await import('../real/api.js');
   // Whoever created it appears by e-mail, read from the user list (without saving copy in budget).
   const [body,users]=await Promise.all([request('/v1/budgets').then(r=>r.body),identityApi.users().catch(()=>[])]);
   if(!body||!Array.isArray(body.items))throw new Error(phrase('The server returned an incompatible budget list.'));
   if(seq!==loadSeq||active()!==u)return;u.budgets=body.items;u.users=users;
  }else if(area==='catalog'){
   const {catalogApi}=await import('../services/catalog-api.js');
   const {metastoreApi}=await import('../services/metastore-api.js');
   const [list,ms,users,groups,pr]=await Promise.all([catalogApi.listCatalogs(),metastoreApi.get().then(item=>({item}),error=>({error:error?.message||null})),identityApi.users().catch(()=>[]),identityApi.groups().catch(()=>[]),principals()]);
   if(seq!==loadSeq||active()!==u)return;u.catalogs=list.map(item=>item.name);Object.assign(u,{ms,users,groups,principals:pr,msLifetime:null,msLifetimeError:null});
  }else if(area==='cloud'){
   const cloud=await fetchCloud(admin);
   if(seq!==loadSeq||active()!==u)return;u.cloud=cloud;
  }else if(area==='features'){
   const {accountFeatures}=await import('../services/account-features-api.js');
   const features=await accountFeatures.get({force:true});
   if(seq!==loadSeq||active()!==u)return;u.features=features;
  }else if(area==='preferences'){
   const {preferencesApi,THEMES,LOCALES}=await import('../services/preferences-api.js');
   const prefs=await preferencesApi.get();
   if(seq!==loadSeq||active()!==u)return;Object.assign(u,{prefs,themes:THEMES,locales:LOCALES});
  }else{
   const {workspaceSettingsApi}=await import('../services/preferences-api.js');
   const settings=admin?await workspaceSettingsApi.get():null;
   if(seq!==loadSeq||active()!==u)return;u.settings=settings;
  }
  u.canManage=admin;u.loading=false;
 }catch(error){if(seq!==loadSeq||active()!==u)return;u.loading=false;u.error=error?.message||phrase('This page could not be loaded.');}
 paint();
}
const loadIdentity=()=>loadArea(active()?.view);
// Cloud resources: credentials and external locations (pages up to 100), plus permission to write (account or metastore admin;
// the server actually decides and responds 403 to those who cannot).
async function listAll(request,path){
 const items=[];let cursor=null;
 for(let i=0;i<20;i++){const body=(await request(path+'?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''))).body;items.push(...(Array.isArray(body?.items)?body.items:[]));cursor=body?.nextCursor||null;if(!cursor)break;}
 return items;
}
async function fetchCloud(admin){
 const {request}=await import('../real/api.js');
 const [credentials,locations,ms]=await Promise.all([listAll(request,'/v1/storage-credentials'),listAll(request,'/v1/external-locations'),request('/v1/metastore').then(r=>r.body,()=>null)]);
 const me=sessionInfo.get().subjectId,metaAdmin=!!ms&&[ms.owner,...(ms.admins||[])].some(p=>p&&p.kind==='human'&&p.id===me);
 return {credentials,locations,canEdit:!!admin||metaAdmin,readOnly:false};
}
async function reloadCloud(u){try{const cloud=await fetchCloud(u.canManage);if(active()===u)u.cloud={...cloud,readOnly:u.cloud?.readOnly||false};}catch{/* keeps the previous list */}}
// Account Workspaces (DAT-248, 5b slice): GET/POST/PATCH/DELETE /v1/account/workspaces and PUT .../admins/{subjectId}.
// The list is in u.ws; only Account admin writes, and a 403 from the server leaves the screen for reading only.
const WS='/v1/account/workspaces';
const etagOf=x=>x.etag||`"${x.revision}"`;
const isAdmin=u=>!!u.account?.roles?.includes('account_admin');
// 409 brings tables with content; the person reads what they keep, never the internal name. Execution is historical: there is no way to
// delete, so the phrase does not delete first.
const HISTORY=/^(fundacao\.(runs|run_attempts|run_profiles|runtime_bindings|compute_processes|artifacts|outbox|versions|policy_epochs|deletion_ledger)|jobs\.(job_runs|run_repairs|task_attempts)|dados\.(results|lineage)|transformacao\.query_result_cache)$/;
function notEmptyMessage(details){
 const tables=(details||[]).map(d=>d.field).filter(f=>typeof f==='string'&&f),history=tables.some(f=>HISTORY.test(f));
 const kinds=[...new Set(tables.filter(f=>!HISTORY.test(f)).map(f=>text.wsContent[f]||text.wsContent[f.split('.')[0]]||text.wsContentOther))];
 const items=(kinds.length?kinds:[text.wsContentOther]).join(', ');
 if(!history)return text.wsDeleteNotEmpty.replace('{items}',items);
 return kinds.length?text.wsDeleteUsedWith.replace('{items}',items):text.wsDeleteUsed;
}
export function workspaceError(error,kind){
 const status=error?.status,code=error?.code;
 if(status===403)return text.wsReadOnly;
 if(kind==='delete'){
  if(status===404||status===405)return text.wsDeleteMissing;
  if(status===409){
   if(code==='workspace_default')return text.wsDeleteDefault;
   if(code==='workspace_last')return text.wsDeleteLast;
   if(code==='workspace_not_empty')return notEmptyMessage(error.details);
   if(code==='revision_conflict')return text.wsChanged;
  }
 }
 if(kind==='create'){if(status===422||(status===409&&/limit/.test(code||'')))return text.wsLimit;if(status===409)return text.wsDuplicate;}
 if(kind==='rename'){if(status===409&&code==='revision_conflict')return text.wsChanged;if(status===409)return text.wsDuplicate;}
 return error?.message||phrase('The server did not confirm the action.');
}
async function loadWorkspaces(){
 const u=active();if(!u)return;
 u.wsLoading=true;u.wsError=null;paint();
 try{
  const {request,segment}=await import('../real/api.js');
  let ws;
  try{
   const body=(await request(WS)).body;
   if(!Array.isArray(body?.items))throw new Error(text.wsLoadFailed);
   ws={items:body.items.filter(x=>x&&typeof x.workspaceId==='string'),readOnly:false,fallback:false};
  }catch(error){
   if(error?.status!==403)throw error;
   ws={items:sessionInfo.workspaces().map(x=>({workspaceId:x.workspaceId,name:x.name,state:'',member:true})),readOnly:true,fallback:true};
  }
  const wanted=u.wsId||u.workspace?.id,chosen=ws.items.find(x=>x.workspaceId===wanted);
  if(u.view==='W03'&&chosen&&!ws.fallback){try{const r=await request(WS+'/'+segment(chosen.workspaceId));if(r.body?.workspaceId===chosen.workspaceId)Object.assign(chosen,r.body,{etag:r.etag||`"${r.body.revision}"`});}catch{/* list revision */}}
  if(active()!==u)return;
  u.ws=ws;
 }catch(error){if(active()!==u)return;u.wsError=error?.message||text.wsLoadFailed;}
 u.wsLoading=false;paint();
}
async function wsGuard(u,kind,work){
 if(u.busy)return false;u.busy=true;u.modalError=null;u.wsError=null;paint();let ok=false;
 try{await work();ok=true;}
 catch(error){
  if(error?.status===403&&u.ws)u.ws.readOnly=true;
  const message=workspaceError(error,kind);if(u.modal)u.modalError=message;else u.wsError=message;
  if(error?.status===409&&error.code==='revision_conflict'){u.busy=false;await loadWorkspaces();}
 }
 u.busy=false;paint();return ok;
}
async function assignMe(u,id){
 const {change,segment}=await import('../real/api.js');
 await change(WS+'/'+segment(id)+'/admins/'+segment(sessionInfo.get().subjectId),{method:'PUT'});
 const item=u.ws?.items?.find(x=>x.workspaceId===id);if(item){item.member=true;sessionInfo.rememberWorkspace(item);}
 u.wsNotice=null; // the "you're not admin yet" warning ceases to be valid before the screen is redesigned
}
async function openWorkspaceById(id){
 if(id===sessionInfo.get().workspaceId){openWorkspace();return;}
 try{await sessionInfo.switchWorkspace(id);}catch(error){const {toast}=await import('../ui/toast.js');toast(error?.message&&!/^[a-z_]+$/.test(error.message)?error.message:text.wsOpenFailed,true);}
}
const selected=u=>u?.ws?.items?.find(x=>x.workspaceId===(u.wsId||u.workspace?.id));
// Server refusals in short sentences; 400 says which field was not accepted.
// Error 400 with details[]: each refused field wins the text from the server (or, for URL, the s3:// hint).
const FIELD_HINTS={url:'Use an s3:// URL',roleArn:phrase('Use an IAM role ARN, like arn:aws:iam::123456789012:role/name')};
export function cloudFieldErrors(error){
 if(error?.status!==400||!Array.isArray(error.details))return null;
 const out={};for(const d of error.details){const f=d?.field;if(typeof f==='string'&&f&&!out[f])out[f]=(typeof d.message==='string'&&d.message)||FIELD_HINTS[f]||error.serverMessage||phrase('Check this field.');}
 return Object.keys(out).length?out:null;
}
export function cloudError(error,{creating=false,credential=false}={}){
 if(error?.status===403)return text.cloudReadOnly;
 if(error?.status===409)return creating?text.cloudDuplicate:credential?text.cloudInUse:text.cloudChanged;
 if(error?.status===412)return text.cloudChanged;
 if(error?.status===400){const field=error.details?.[0]?.field;return (field?phrase('Check the field "')+field+'". ':'')+(error.serverMessage||error.message);}
 return error?.message||phrase('The server did not confirm the action.');
}
// Account roles (GET /v1/account/roles): Only one Account admin reads; the others get the reason for the server.
async function accountRoles(){
 const {request}=await import('../real/api.js');
 try{const body=(await request('/v1/account/roles')).body;if(!body||!Array.isArray(body.roles)||!Array.isArray(body.items))throw new Error(phrase('The server returned an incompatible role list.'));return {accountRoles:body,rolesError:null};}
 catch(error){if(error?.status&&error.status!==403)throw error;return {accountRoles:null,rolesError:error?.serverMessage||null};}
}
// Account role (PUT/DELETE /v1/account/roles/{role}/members/{id}); server refusal appears as it came.
async function changeAccountRole(el,role){
 const u=active();if(!u?.accountRoles||u.busy)return;const id=String(el.dataset.value||'');if(!id)return;
 const same=x=>x.subjectId===id&&x.role===role,has=u.accountRoles.items.some(same),me=sessionInfo.get().subjectId;
 u.busy=true;u.error=null;paint();
 try{const {change,segment}=await import('../real/api.js');const path='/v1/account/roles/'+role+'/members/'+segment(id);
  const body=(await change(path,{method:has?'DELETE':'PUT',fresh:true})).body;
  if(has)u.accountRoles=body;else u.accountRoles={...u.accountRoles,items:[...u.accountRoles.items.filter(x=>!same(x)),body]};
  if(id===me&&u.account)u.account={...u.account,roles:[...(u.account.roles||[]).filter(r=>r!==role),...(has?[]:[role])]};
  if(has&&id===me&&role==='account_admin'){u.accountRoles=null;u.rolesError=tr('acc.roles.onlyAccountAdmin');}
  const {toast}=await import('../ui/toast.js');toast(tr('acc.roles.saved'));}
 catch(error){u.error=error?.serverMessage||error?.message||tr('acc.roles.failed');}
 u.busy=false;paint();
}
// The account of this installation (GET /v1/account): the account ID in the menu and the account roles of those who open it.
async function loadAccount(){
 const u=active();if(!u)return;
 try{const {request}=await import('../real/api.js');const body=(await request('/v1/account')).body;if(active()!==u||!body||typeof body.accountId!=='string')return;u.account={accountId:body.accountId,roles:Array.isArray(body.roles)?body.roles:[]};u.workspace={...u.workspace,accountId:body.accountId};paint();}
 catch{/* without the account, the ID becomes "—" and the account roles are turned off */}
}
async function savePreference(field,value){
 const u=active();if(!u?.prefs||u.busy||u.prefs[field]===value)return;
 u.busy=true;u.error=null;paint();
 try{const {preferencesApi}=await import('../services/preferences-api.js');u.prefs=await preferencesApi.save(u.prefs,{[field]:value});const {toast}=await import('../ui/toast.js');toast(phrase('Preferences saved'));}
 catch(error){u.error=error?.message||phrase('The preference was not saved.');}
 u.busy=false;paint();if(field==='theme')render();
}
// Date and status of installation for Workspaces (GET /v1/installation, readable throughout session).
async function loadInstallation(){
 const u=active();if(!u)return;
 try{const {request}=await import('../real/api.js');const body=(await request('/v1/installation')).body;if(active()!==u||!body)return;u.workspace={...u.workspace,install:{installedAt:body.installedAt,state:body.state,storage:body.storage||null,signInApps:Array.isArray(body.signInApps)?body.signInApps:[]}};paint();}
 catch{/* without the installation, date and state stay as "—" */}
}
const dialogValue=name=>document.querySelector(`[data-ac-dialog] [name="${name}"]`);
async function guarded(u,work){
 if(u.busy)return;u.busy=true;u.modalError=null;paint();
 try{await work();}catch(error){u.modalError=error?.message||phrase('The server did not confirm the action.');u.error=u.modal?u.error:u.modalError;}
 u.busy=false;paint();
}
// Budgets: The form saves the draft in the state (without repainting each key) and only saves it when confirming.
const BUDGET_ERRORS={thresholds:phrase('Each threshold needs a different amount.'),name:phrase('Enter a name.'),body:phrase('Check the name, the amounts (greater than zero, up to 2 decimals) and the email addresses.')};
function budgetBody(d){
 const name=String(d.name||'').trim();if(!name)throw new Error(BUDGET_ERRORS.name);
 const thresholds=d.thresholds.map(x=>{const amount=String(x.amountUsd||'').trim();if(!/^\d{1,9}(\.\d{1,2})?$/.test(amount)||!(Number(amount)>0))throw new Error(phrase('Enter each monthly threshold in dollars, greater than zero, with up to 2 decimals.'));
  const emails=String(x.emails||'').split(/[,;\s]+/).map(e=>e.trim()).filter(Boolean);if(emails.some(e=>!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(e)))throw new Error(phrase('Check the email addresses: separate them with commas.'));
  return {amountUsd:String(Number(amount)),emails};});
 if(new Set(thresholds.map(x=>Number(x.amountUsd))).size!==thresholds.length)throw new Error(BUDGET_ERRORS.thresholds);
 return {name,thresholds};
}
const budgetError=error=>error?.status===400&&error.details?.[0]?.field?(BUDGET_ERRORS[error.details[0].field]||BUDGET_ERRORS.body):error?.status===409?phrase('Someone changed this budget. Go back and open it again.'):error?.message||phrase('The budget was not saved.');
// Workspace label: PUT /v1/workspace-settings with If-Match and Idempotency-Key (workspaceSettingsApi.save); the other options follow as they are.
async function saveLabel(u,label){
 let done=false;
 await guarded(u,async()=>{
  const {workspaceSettingsApi}=await import('../services/preferences-api.js');
  try{u.settings=await workspaceSettingsApi.save(u.settings,{label});done=true;}
  catch(error){if(error?.status===409||error?.status===412){try{u.settings=await workspaceSettingsApi.get();}catch{/* Hold */}throw new Error(text.cloudChanged.replace('The list was reloaded; try again.','The label was reloaded; try again.'));}throw error;}
 });
 if(done){u.modal=null;u.workspace={...u.workspace,label:u.settings.label??null};paint();renderTopbarAgain();const {toast}=await import('../ui/toast.js');toast(text.labelSaved);}
}
// The top, below the console, also shows the new name.
function renderTopbarAgain(){render();}
function close(){if(!active())return;const opener=closeOverlay();S.ui.accountDemo=null;paint();focus(opener);if(/[?&]account=/.test(location.hash))history.pushState(null,'',location.pathname+'#/home');}
// Metastore (Admin & Sharing): PATCH /v1/metastore with If-Match from the revision shown; the idempotence key is stable until it works.
async function patchMetastore(u,body){
 if(u.busy||!u.ms?.item)return false;
 u.busy=true;u.msNotice=null;u.msLifetimeError=null;paint();let ok=false;
 try{
  const {change}=await import('../real/api.js');const shown=u.ms.item;
  const r=await change('/v1/metastore',{method:'PATCH',body,etag:shown.etag||`"${shown.revision}"`});
  u.ms={item:{...r.body,etag:r.etag||`"${r.body.revision}"`}};u.msLifetime=null;ok=true;const {toast}=await import('../ui/toast.js');toast(text.msSaved);
 }catch(error){
  if(error?.status===403){u.msReadOnly=true;}
  else if(error?.status===409){u.msNotice=text.msChanged;try{const {metastoreApi}=await import('../services/metastore-api.js');u.ms={item:await metastoreApi.get()};u.msLifetime=null;}catch{/* Keeps what was */}}
  else{const {metastoreError}=await import('../services/metastore-api.js');u.msNotice=metastoreError(error);}
 }
 u.busy=false;u.modal=null;u.msOwnerPick=null;paint();return ok;
}
export const ACA={
 acCloudOpen(el){const u=active();if(!u?.cloud)return;const credential=u.view==='R01';u.cloudDetail={kind:credential?'credential':'location',name:String(el.dataset.value||'')};u.modal=credential?'RD':'LD';u.modalOpener=null;u.modalReturn='[data-account-demo] [data-a="acCloudOpen"][data-value="'+CSS.escape(u.cloudDetail.name)+'"]';u.modalError=null;paint();focus('[data-ac-dialog] button:not([disabled])');},
 async acCloudCreate(){
  const u=active();if(!u?.cloud||!['R02','R04'].includes(u.modal)||u.busy||!u.cloud.canEdit||u.cloud.readOnly)return;
  const v=n=>String(dialogValue(n)?.value??'').trim(),credential=u.modal==='R02',comment=v('comment')||null,readOnly=!!dialogValue('readOnly')?.checked;
  const body=credential?{name:v('name'),purpose:'storage',type:'aws_iam_role',roleArn:v('roleArn'),comment,readOnly}:{name:v('name'),url:v('url'),credential:v('credential'),comment,readOnly};
  let done=false;
  u.cloudDraft={...body,comment:body.comment||''};u.cloudFields=null;
  await guarded(u,async()=>{
   const {change}=await import('../real/api.js');
   try{await change(credential?'/v1/storage-credentials':'/v1/external-locations',{method:'POST',body});done=true;}
   catch(error){if(error?.status===403)u.cloud.readOnly=true;const fields=cloudFieldErrors(error);if(fields){u.cloudFields=fields;throw new Error(text.cloudFixFields);}throw new Error(cloudError(error,{creating:true}));}
  });
  if(done){u.modal=null;u.cloudDraft=null;u.cloudFields=null;await reloadCloud(u);paint();const {toast}=await import('../ui/toast.js');toast(text.cloudSaved);}
 },
 acCloudDelete(){const u=active();if(!u?.cloud||!u.cloudDetail||!u.cloud.canEdit||u.cloud.readOnly||u.busy)return;u.modal='RX';u.modalReturn=null;u.modalError=null;paint();focus('[data-ac-dialog] button:not([disabled])');},
 async acCloudDeleteConfirm(){
  const u=active();if(!u?.cloud||u.modal!=='RX'||!u.cloudDetail||u.busy)return;
  const credential=u.cloudDetail.kind==='credential',x=(credential?u.cloud.credentials:u.cloud.locations).find(y=>y.name===u.cloudDetail.name);if(!x)return;
  let done=false;
  await guarded(u,async()=>{
   const {change,segment}=await import('../real/api.js');
   try{await change((credential?'/v1/storage-credentials/':'/v1/external-locations/')+segment(x.name),{method:'DELETE',etag:'"'+x.revision+'"'});done=true;}
   catch(error){if(error?.status===403)u.cloud.readOnly=true;if(error?.status===409||error?.status===412)await reloadCloud(u);throw new Error(cloudError(error,{credential}));}
  });
  if(done){u.modal=null;u.cloudDetail=null;await reloadCloud(u);paint();const {toast}=await import('../ui/toast.js');toast(text.cloudDeleted);}
 },
 acWsDetail(el){const u=active();if(!u)return;u.wsId=String(el.dataset.value||'');u.wsNotice=null;ACA.acNavigate({dataset:{value:'W03'}});},
 async acWsOpen(el){
  const u=active();if(!u?.ws)return;const id=String(el.dataset.value||''),item=u.ws.items.find(x=>x.workspaceId===id);if(!item)return;
  if(!item.member){
   if(!isAdmin(u)||u.ws.readOnly)return;
   if(!await wsGuard(u,'assign',()=>assignMe(u,id)))return;
  }
  await openWorkspaceById(id);
 },
 async acWsAssign(el){
  const u=active();if(!u?.ws)return;const id=String(el.dataset.value||'');if(!isAdmin(u)||u.ws.readOnly)return;
  if(await wsGuard(u,'assign',()=>assignMe(u,id))){const {toast}=await import('../ui/toast.js');toast(text.wsAssigned);}
 },
 async acWsCreate(){
  const u=active();if(!u||u.modal!=='W02'||u.busy||!isAdmin(u)||u.ws?.readOnly)return;
  const name=String(dialogValue('name')?.value??'').trim();u.wsDraft=name;
  if(!name){u.modalError=text.wsNameEmpty;paint();return;}
  let created=null;
  await wsGuard(u,'create',async()=>{const {change}=await import('../real/api.js');created=(await change(WS,{method:'POST',body:{name}})).body;});
  if(created?.workspaceId){u.modal=null;u.wsDraft=null;u.wsId=created.workspaceId;u.wsNotice=text.wsCreated;ACA.acNavigate({dataset:{value:'W03'}});}
 },
 async acWsRename(){
  const u=active(),sel=selected(u);if(!u||u.modal!=='WR'||u.busy||!sel||u.ws.readOnly)return;
  const name=String(dialogValue('name')?.value??'').trim();u.wsDraft=name;
  if(!name){u.modalError=text.wsNameEmpty;paint();return;}
  if(name===sel.name){u.modal=null;u.wsDraft=null;paint();return;}
  const ok=await wsGuard(u,'rename',async()=>{const {change,segment}=await import('../real/api.js');await change(WS+'/'+segment(sel.workspaceId),{method:'PATCH',body:{name},etag:etagOf(sel)});});
  if(ok){if(sel.member)sessionInfo.rememberWorkspace({workspaceId:sel.workspaceId,name});u.modal=null;u.wsDraft=null;await loadWorkspaces();const {toast}=await import('../ui/toast.js');toast(text.wsRenamed);}
 },
 async acWsDelete(){
  const u=active(),sel=selected(u);if(!u||u.modal!=='WX'||u.busy||!sel||u.ws.readOnly)return;
  if(String(dialogValue('confirm')?.value??'').trim()!==sel.name){u.modalError=text.wsDeleteMismatch;paint();return;}
  const ok=await wsGuard(u,'delete',async()=>{const {change,segment}=await import('../real/api.js');await change(WS+'/'+segment(sel.workspaceId),{method:'DELETE',etag:etagOf(sel)});});
  if(ok){sessionInfo.forgetWorkspace(sel.workspaceId);u.modal=null;u.wsId=null;ACA.acNavigate({dataset:{value:'W01'}});const {toast}=await import('../ui/toast.js');toast(text.wsDeleted);}
 },
 acWsMenu(){const u=active();if(!u)return;u.wsMenu=!u.wsMenu;paint();if(u.wsMenu)focus('[data-account-demo] .ac-row-menu button:not([disabled])');},
 async acWorkspaceLabelSave(){
  const u=active();if(!u||u.modal!=='WL'||!u.settings||u.busy)return;
  const label=String(dialogValue('labelText')?.value??'').trim(),color=String(dialogValue('labelColor')?.value||'default');
  if(label.length>40){u.modalError=phrase('Enter a label of up to 40 characters.');paint();return;}
  return saveLabel(u,label?{text:label,color}:null);
 },
 acWorkspaceLabelRemove(){const u=active();if(!u||u.modal!=='WL'||!u.settings||u.busy)return;return saveLabel(u,null);},
 acMsSharing(){const u=active();if(!u||u.busy||u.msReadOnly||!u.ms?.item)return;if(u.ms.item.externalSharingEnabled)return patchMetastore(u,{externalSharingEnabled:false});u.modal='MS';u.modalOpener=null;u.modalReturn='[data-account-demo] [data-a="acMsSharing"]';u.modalError=null;paint();focus('[data-ac-dialog] button:not([disabled])');},
 acMsSharingConfirm(){const u=active();if(!u||u.modal!=='MS')return;return patchMetastore(u,{externalSharingEnabled:true});},
 async acMsLifetimeSave(){const u=active();if(!u||u.busy||u.msReadOnly||!u.ms?.item)return;const raw=String(u.msLifetime??u.ms.item.recipientTokenLifetimeSeconds).trim(),n=Number(raw);
  if(!/^[0-9]+$/.test(raw)||!Number.isSafeInteger(n)||n<1||n>31536000){u.msLifetimeError=text.msLifetimeInvalid;paint();return;}
  if(n===u.ms.item.recipientTokenLifetimeSeconds){u.msLifetimeError=null;u.msLifetime=null;paint();return;}
  return patchMetastore(u,{recipientTokenLifetimeSeconds:n});},
 acMsOwner(){const u=active();if(!u||u.busy||u.msReadOnly||!u.ms?.item)return;u.modal='MO';u.msOwnerPick=null;u.modalOpener=null;u.modalReturn='[data-account-demo] [data-a="acMsOwner"]';u.modalError=null;paint();focus('[data-ac-dialog] select');},
 acMsOwnerSave(){const u=active();if(!u||u.modal!=='MO')return;const sel=dialogValue('msOwner'),v=String(u.msOwnerPick||sel?.value||''),i=v.indexOf(':');if(i<1)return;
  const kind=v.slice(0,i),id=v.slice(i+1),cur=u.ms?.item?.owner;if(cur&&cur.kind===kind&&cur.id===id){u.modal=null;paint();return;}
  return patchMetastore(u,{owner:{kind,id}});},
 acNavigate(el){const u=active(),view=el.dataset.value;if(!u||!Object.hasOwn(accountDemoViews,view))return;u.view=view;u.wsMenu=false;u.cloudDetail=null;u.query='';u.admins=false;u.sort=null;u.descending=false;u.page=0;u.menu=false;u.modal=null;u.invite=null;u.modalError=null;paint({title:true});accountHash();if(AREA(view)&&u.loaded!==AREA(view))void loadArea(view);if(view==='W01'||view==='W03')void loadWorkspaces();},
 acUser(el){const u=active();if(!u)return;u.userId=String(el.dataset.value||'');ACA.acNavigate({dataset:{value:'I03'}});},
 async acUserAdmin(el){const u=active();if(!u||!u.canManage)return;const user=(u.users||[]).find(x=>x.id===el.dataset.value);if(!user)return;await guarded(u,async()=>{const {identityApi}=await import('../services/identity-api.js');await identityApi.setUser(user,{workspaceAdmin:!user.workspaceAdmin});const {forgetPeople}=await import('../services/people.js');forgetPeople();});u.error=u.modalError;u.modalError=null;await loadIdentity();},
 async acInvite(){const u=active();if(!u||u.modal!=='I02')return;const email=dialogValue('email')?.value||'',admin=!!dialogValue('workspaceAdmin')?.checked;await guarded(u,async()=>{const {identityApi}=await import('../services/identity-api.js');const invitation=await identityApi.invite({email,workspaceAdmin:admin});u.invite={email:invitation.email,url:invitation.registrationUrl};});if(u.invite)focus('[data-focus="ac-invite-link"]');},
 async acPrincipalCreate(){const u=active();if(!u||u.modal!=='I06')return;const name=dialogValue('name')?.value||'';let done=false;await guarded(u,async()=>{const {consoleApi}=await import('../services/console-api.js');await consoleApi.createPrincipal(name);done=true;});if(done){u.modal=null;u.loaded=null;await loadArea(u.view);}},
 async acAccountNameSave(){const u=active();if(!u||!u.settings)return;const name=(document.querySelector('[data-account-demo] input[name="accountName"]')?.value||'').trim();if(!name){u.settingsError=phrase('Enter a name.');paint();return;}
  u.busy=true;u.settingsError=null;paint();
  try{const {workspaceSettingsApi}=await import('../services/preferences-api.js');u.settings=await workspaceSettingsApi.save(u.settings,{name});u.workspace={...u.workspace,name:sessionInfo.workspaceLabel()};const {toast}=await import('../ui/toast.js');toast(phrase('Workspace name saved'));}
  catch(error){u.settingsError=error?.message||phrase('The name was not saved.');}
  u.busy=false;paint();renderTopbarAgain();},
 acAccountNameCancel(){const u=active();if(!u)return;u.settingsError=null;paint();const input=document.querySelector('[data-account-demo] input[name="accountName"]');if(input&&u.settings)input.value=u.settings.name;},
 async acGroupCreate(){const u=active();if(!u||u.modal!=='I08')return;const name=dialogValue('name')?.value||'';let done=false;await guarded(u,async()=>{const {identityApi}=await import('../services/identity-api.js');await identityApi.createGroup(name);done=true;});if(done){u.modal=null;await loadIdentity();}},
 // Group (DAT-248): the line opens the detail; members and exclusion use the group etag (If-Match) and reload later.
 acGroup(el){const u=active();if(!u)return;u.groupId=String(el.dataset.value||'');u.groupDetail=null;u.loaded=null;ACA.acNavigate({dataset:{value:'I10'}});},
 async acGroupMembersAdd(){const u=active();if(!u||u.modal!=='I11'||!u.canManage)return;const ids=[...(u.memberPick||[])];if(!ids.length){u.modalError=phrase('Choose at least one user.');paint();return;}
  let group=u.groupDetail?.group,done=0,failed=false;if(!group)return;
  await guarded(u,async()=>{const {identityApi}=await import('../services/identity-api.js');try{for(const id of ids){const next=await identityApi.addMember(group,id);if(next?.etag)group={...group,...next};done++;u.memberPick=(u.memberPick||[]).filter(x=>x!==id);}}catch(error){failed=true;throw error;}});
  if(!failed){u.modal=null;u.memberPick=[];}
  if(done){const message=u.modalError;await loadIdentity();if(failed){u.modalError=message;paint();}else{const {toast}=await import('../ui/toast.js');toast(done===1?phrase('Member added'):phrase`${done} members added`);}}},
 async acGroupMemberRemove(el){const u=active();const group=u?.groupDetail?.group;if(!u||!u.canManage||!group)return;const id=String(el.dataset.value||'');
  let done=false;await guarded(u,async()=>{const {identityApi}=await import('../services/identity-api.js');await identityApi.removeMember(group,id);done=true;});
  const message=u.modalError;u.modalError=null;await loadIdentity();if(!done&&message){u.error=message;paint();}else if(done){const {toast}=await import('../ui/toast.js');toast(phrase('Member removed'));}},
 async acGroupDeleteConfirm(){const u=active();const group=u?.groupDetail?.group;if(!u||u.modal!=='I12'||!u.canManage||!group||group.reserved)return;let done=false;
  await guarded(u,async()=>{const {identityApi}=await import('../services/identity-api.js');await identityApi.deleteGroup(group);done=true;});
  if(done){u.modal=null;u.groupDetail=null;u.groupId=null;u.loaded=null;ACA.acNavigate({dataset:{value:'I07'}});const {toast}=await import('../ui/toast.js');toast(phrase('Group deleted'));}},
 acForm(el){const u=active(),kind=el.dataset.value;if(!u)return;if(kind==='I11')u.memberPick=[];u.wsDraft=null;if(kind==='C03'||kind==='T04')return ACA.acNavigate(el);if(!Object.hasOwn(accountDemoFormTitles,kind))return;u.modal=kind;u.modalOpener=el.dataset.value;u.invite=null;u.modalError=null;u.cloudDraft=null;u.cloudFields=null;paint();focus(document.querySelector('[data-ac-dialog] input[name]')?'[data-ac-dialog] input[name]':'[data-ac-dialog] button:not([disabled])');},
 acFormCancel(){const u=active();if(!u)return;if(u.pc)u.pc.dialog=null;const opener=u.modalOpener,back=u.modalReturn,invited=!!u.invite;u.modal=null;u.modalReturn=null;u.invite=null;u.modalError=null;u.cloudDraft=null;u.cloudFields=null;paint();if(invited)void loadIdentity();focus(back||`[data-account-demo] [data-a="acForm"][data-value="${opener}"]`);},
 acBudget(el){const u=active();if(!u)return;u.budgetId=String(el.dataset.value||'');u.budgetMenu=null;ACA.acNavigate({dataset:{value:'U03'}});},
 acBudgetMenu(el){const u=active();if(!u)return;const id=String(el.dataset.value||'');u.budgetMenu=u.budgetMenu===id?null:id;paint();if(u.budgetMenu)focus('[data-account-demo] .ac-row-menu button');},
 acBudgetNew(){const u=active();if(!u||!u.canManage)return;u.budgetDraft={name:'',thresholds:[{amountUsd:'',emails:''}]};u.budgetMenu=null;u.modalError=null;ACA.acNavigate({dataset:{value:'U04'}});focus('[data-focus="ac-budget-name"]');},
 acBudgetEdit(el){const u=active();if(!u||!u.canManage)return;const b=(u.budgets||[]).find(x=>x.id===el.dataset.value);if(!b)return;u.budgetId=b.id;u.budgetDraft={id:b.id,etag:b.etag,name:b.name,thresholds:b.thresholds.map(x=>({amountUsd:String(Number(x.amountUsd)),emails:x.emails.join(', ')}))};u.budgetMenu=null;u.modalError=null;ACA.acNavigate({dataset:{value:'U04'}});focus('[data-focus="ac-budget-name"]');},
 acBudgetThresholdAdd(){const u=active();const d=u?.budgetDraft;if(!d||d.thresholds.length>=4)return;d.thresholds.push({amountUsd:'',emails:''});paint();focus(`[data-account-demo] input[data-field="amount"][data-index="${d.thresholds.length-1}"]`);},
 acBudgetThresholdRemove(el){const u=active();const d=u?.budgetDraft,i=Number(el.dataset.value);if(!d||d.thresholds.length<2||!Number.isInteger(i)||i<0||i>=d.thresholds.length)return;d.thresholds.splice(i,1);paint();},
 async acBudgetSave(){const u=active();const d=u?.budgetDraft;if(!d||u.busy)return;let body;try{body=budgetBody(d);}catch(error){u.modalError=error.message;paint();return;}
  u.busy=true;u.modalError=null;paint();
  try{const {change}=await import('../real/api.js');const saved=(await change(d.id?'/v1/budgets/'+encodeURIComponent(d.id):'/v1/budgets',{method:d.id?'PUT':'POST',body,etag:d.etag})).body;
   u.budgets=[...(u.budgets||[]).filter(x=>x.id!==saved.id),saved].sort((a,b)=>a.name.localeCompare(b.name));u.budgetId=saved.id;u.budgetDraft=null;u.busy=false;u.loaded='budgets';ACA.acNavigate({dataset:{value:'U03'}});const {toast}=await import('../ui/toast.js');toast(text.budgetSaved);return;}
  catch(error){u.modalError=budgetError(error);}
  u.busy=false;paint();},
 acBudgetDelete(el){const u=active();if(!u||!u.canManage)return;u.budgetId=String(el.dataset.value||'');u.budgetMenu=null;u.modal='U05';u.modalOpener='U05';u.modalError=null;paint();focus('[data-ac-dialog] button:not([disabled])');},
 async acBudgetDeleteConfirm(){const u=active();if(!u||u.modal!=='U05')return;const b=(u.budgets||[]).find(x=>x.id===u.budgetId);if(!b)return;let done=false;
  await guarded(u,async()=>{const {change}=await import('../real/api.js');await change('/v1/budgets/'+encodeURIComponent(b.id),{method:'DELETE',etag:b.etag});done=true;});
  if(done){u.modal=null;u.budgets=(u.budgets||[]).filter(x=>x.id!==b.id);ACA.acNavigate({dataset:{value:'U02'}});const {toast}=await import('../ui/toast.js');toast(text.budgetDeleted);}},
 // Send feedback: the same POST /v1/feedback as workspace, with the text that the person wrote.
 acFeedback(el){const u=active();if(!u)return;u.menu=false;u.modal='FB';u.modalOpener=null;u.modalReturn=el?.dataset?.a==='acFeedback'?'[data-account-demo] .ac-feedback':null;u.modalError=null;paint();focus('[data-focus="ac-feedback-text"]');},
 async acFeedbackSend(){const u=active();if(!u||u.modal!=='FB')return;const value=dialogValue('feedback')?.value||'';let done=false;
  await guarded(u,async()=>{const {feedbackApi}=await import('../services/feedback-api.js');await feedbackApi.send(value);done=true;});
  if(done){u.modal=null;paint();const {toast}=await import('../ui/toast.js');toast(tr('acc.feedback.sent'));}},
 async acCopy(el){const value=String(el.dataset.value||'');if(!value)return;const {toast}=await import('../ui/toast.js');try{await navigator.clipboard.writeText(value);toast(tr('acc.copied'));}catch{toast(tr('acc.copyFailed'),true);}},
 acLogout(){if(!active())return;close();return sessionInfo.logout();},
 acPage(el){const u=active();if(!u)return;const page=Number.isInteger(u.page)?u.page:0;u.page=Math.max(0,el.dataset.value==='prev'?page-1:page+1);paint();},
 // My preferences › Register to sign-in method: two-factor authentication lives in Settings › Profile.
 // Feature enablement (PUT /v1/account/features with If-Match and Idempotency-Key); server refusal appears as it came.
 async acFeature(el){const u=active();if(!u?.features||u.busy)return;const key=String(el.dataset.value||''),item=u.features.items.find(x=>x.key===key);if(!item||!item.available)return;
  u.busy=true;u.error=null;paint();
  try{const {accountFeatures}=await import('../services/account-features-api.js');u.features=await accountFeatures.set(key,!item.enabled,u.features.etag);
   if(key==='tess'){const {tessStatus}=await import('../services/tess-status.js');void tessStatus.refresh({force:true});}
   const {toast}=await import('../ui/toast.js');toast(tr('acc.features.saved'));}
  catch(error){u.error=error?.serverMessage||error?.message||tr('acc.features.failed');if(error?.status===409){const {accountFeatures}=await import('../services/account-features-api.js');u.features=await accountFeatures.get({force:true}).catch(()=>u.features);}}
  u.busy=false;paint();},
 acRegisterMfa(){if(!active())return;close();location.hash='#/settings?section=profile';},
 // Account admin and Marketplace admin: the switch grants or takes the person's role (changeAccountRole).
 acAccountRole(el){return changeAccountRole(el,'account_admin');},
 acMarketplaceRole(el){return changeAccountRole(el,'marketplace_admin');},
 // Token report: Export lowers the CSV from what is filtered; Revoke asks confirmation and revokes the marked ones.
 async acTokenExport(){const u=active();if(!u)return;const rows=tokenRows(u);if(!rows.length)return;
  const csv=tokenCsv(rows,u.workspace?.name||''),url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=`token-report-${new Date().toISOString().slice(0,10)}.csv`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  const {toast}=await import('../ui/toast.js');toast(tr('acc.tokens.exported'));},
 acTokenRevoke(){const u=active();if(!u||!(u.tokenSelected||[]).length)return;u.modal='TR';u.modalOpener=null;u.modalReturn='[data-account-demo] [data-a="acTokenRevoke"]';u.modalError=null;paint();focus('[data-ac-dialog] button:not([disabled])');},
 async acTokenRevokeConfirm(){const u=active();if(!u||u.modal!=='TR'||u.busy)return;const picked=new Set(u.tokenSelected||[]),targets=(u.tokens||[]).filter(x=>picked.has(x.id));
  u.busy=true;u.modalError=null;paint();
  const {consoleApi}=await import('../services/console-api.js');let done=0,failure=null;
  for(const token of targets){try{await (u.tokenScope==='workspace'?consoleApi.revokeWorkspaceToken(token):consoleApi.revokeToken(token));done++;}catch(error){failure=error?.serverMessage||error?.message||'';}}
  u.busy=false;u.modal=null;u.tokenSelected=[];u.loaded=null;
  const {toast}=await import('../ui/toast.js');
  if(failure)u.error=tr('acc.tokens.revokeFailed',{message:failure});
  if(done)toast(tr('acc.tokens.revoked',{count:done}));
  await loadArea('S05');},
 acReturn:close,
 acOpenWorkspace(){const u=active();if(u?.wsMenu){u.wsMenu=false;paint();}openWorkspace();},
 acWorkspaceDetails(el){const u=active();if(!u)return;u.modal='WD';u.modalOpener=null;u.modalReturn=null;u.modalError=null;paint();focus('[data-ac-dialog] button:not([disabled])');},
 async acWorkspaceCopy(){const u=active();if(u?.wsMenu){u.wsMenu=false;paint();}const w=active()?.workspace||{};const text=[phrase('Workspace ID: ')+(w.id||'—'),'URL: '+(w.url||'—')].join(String.fromCharCode(10));const {toast}=await import('../ui/toast.js');try{await navigator.clipboard.writeText(text);toast(tr('acc.copied'));}catch{toast(tr('acc.copyFailed'),true);}},
 acSort(el){const u=active(),index=Number(el.dataset.value);if(!u||!Number.isInteger(index)||index<0||index>20)return;u.descending=u.sort===index?!u.descending:false;u.sort=index;paint();},
 acCollapse(){const u=active();if(!u)return;u.collapsed=!u.collapsed;paint();},
 acMenu(){const u=active();if(!u)return;u.menu=!u.menu;paint();},
 acPanel(el){if(!active())return;const panel=el.closest('.ac-panel'),body=panel?.querySelector('.ac-panel-body');if(!body)return;body.hidden=!body.hidden;for(const b of panel.querySelectorAll('header button'))b.setAttribute('aria-expanded',String(!body.hidden));},
 acUsageMode(el){const u=active();if(!u||!['current','legacy'].includes(el.dataset.value))return;u.usageMode=el.dataset.value;u.page=0;paint();},
 async acUsageLegacyExport(){const u=active();if(!u?.usage)return;
  const {legacyRows,legacyCsv}=await import('../services/usage-dashboard.js');const rows=legacyRows(u.usage,u.usageMeasure||'');if(!rows.length)return;
  const url=URL.createObjectURL(new Blob([legacyCsv(rows)],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');
  a.href=url;a.download=`usage-legacy-${u.usage.from}_${u.usage.to}.csv`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);},
 // Setup dashboard: opens the workspace usage dashboard; if not, create saved queries and dashboard with the report now.
 async acUsageSetup(){const u=active();if(!u?.usage||u.usageSetupBusy)return;
  u.usageSetupBusy=true;u.usageSetupError=null;paint();let openId=null;
  try{
   const {request,mutate,segment}=await import('../real/api.js');const {dashboardsApi}=await import('../services/dashboards-api.js');
   const lib=await import('../services/usage-dashboard.js');
   const found=(await dashboardsApi.list({limit:100,filters:{q:lib.USAGE_DASHBOARD_TITLE}})).items.find(x=>x.name===lib.USAGE_DASHBOARD_TITLE&&x.state!=='trashed');
   if(found)openId=found.id;
   else{
    const plan=lib.usageDashboardPlan(u.usage),refs={},suffix=new Date().toISOString().replace(/[-:T]/g,'').slice(0,14);
    for(const q of plan){const queryId=`usage-${q.key.replace(/_/g,'-')}-${suffix}`;const saved=(await mutate('/v1/queries:save',{queryId,sql:q.sql,dialect:'duckdb',parameters:null,context:{catalog:'workspace',schema:'default'}})).body;refs[q.key]=saved.ref;
     try{const {workspaceApi}=await import('../services/workspace-api.js');await workspaceApi.renameAsset(queryId,`${lib.USAGE_DASHBOARD_TITLE} - ${q.title}`);}catch{/* the identifier stays as the name */}}
    const doc=lib.usageDashboardDoc(u.usage,plan,refs,new Date().toISOString());
    openId=(await dashboardsApi.create(doc.title,doc.pages)).value.application.ref.id;
   }
  }catch(error){u.usageSetupError=error?.serverMessage||error?.message||tr('acc.roles.failed');}
  u.usageSetupBusy=false;paint();
  if(openId)location.hash='#/dashboards?id='+encodeURIComponent(openId)+'&mode=draft';},
};
// Island's own address: #/home?account=<area> opens the console directly in the area (account=console opens the start).
// The budget warning e-mail brings #/home?account=budgets&budget=<id>: opens the console directly in the budget.
const LINK_VIEWS={console:'W01',workspaces:'W01',catalog:'C01',usage:'U01',budgets:'U02',users:'I01',groups:'I07','service-principals':'I05',security:'S01',tokens:'S05',previews:'P01',settings:'T08',preferences:'T07',language:'T06','platform-configuration':'T09'};
export function openAccountFromLink(){
 const m=/^#\/home\?(.*)$/.exec(location.hash);if(!m)return;const q=new URLSearchParams(m[1]),area=q.get('account');if(!area||!Object.hasOwn(LINK_VIEWS,area))return;
 // Preserve the address so F5 reopens this area and Back and Forward navigate between areas.
 quiet=true;
 try{
  if(!active())openAccountDemo(null);const u=active();if(!u)return;
  const id=q.get('budget'),groupId=q.get('group');if(area==='groups'&&groupId&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(groupId)){u.groupId=groupId;u.groupDetail=null;u.loaded=null;ACA.acNavigate({dataset:{value:'I10'}});return;}
  if(area==='budgets'&&id&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)){u.budgetId=id;ACA.acNavigate({dataset:{value:'U03'}});}else ACA.acNavigate({dataset:{value:LINK_VIEWS[area]}});
 }finally{quiet=false;}
}
// Open area -> address (#/home?account=<area>).Daughter screens use the parent's area.
const VIEW_AREA={I10:'groups',I03:'users',U03:'budgets',U04:'budgets'};
for(const [area,view] of Object.entries(LINK_VIEWS))if(!VIEW_AREA[view])VIEW_AREA[view]=area;
let quiet=false;
export function accountHash(){
 if(quiet)return;const u=active();const area=u&&VIEW_AREA[u.view];if(!area)return;
 const hash=`#/home?account=${area}${u.view==='U03'&&u.budgetId?`&budget=${encodeURIComponent(u.budgetId)}`:''}${u.view==='I10'&&u.groupId?`&group=${encodeURIComponent(u.groupId)}`:''}`;
 if(location.hash===hash)return;
 // Outside #/home the route needs to change truth (the page shown matches the address); within it just stack the address.
 if(/^#\/home(\?|$)/.test(location.hash))history.pushState(null,'',location.pathname+hash);else location.hash=hash;
}
// Address without account= (Back to #/home or other screen) closes the console.
if(typeof window.addEventListener==='function')window.addEventListener('hashchange',()=>{if(active()&&!/[?&]account=/.test(location.hash))close();});
export const ACI={
 // Previews (ACC-06): Phase filter; liga/desliga is the same acFeature as Feature enablement.
 acPhase(el){const u=active();if(!u)return;u.phase=['public_preview','beta'].includes(el.value)?el.value:'';paint();},
 acFilter(el){const u=active();if(!u)return;u.query=el.value.slice(0,256);u.page=0;paint();},
 acTokenFilter(el){const u=active();const field=el.dataset.field;if(!u||!['principal','type','workspace','created','expires','lastUsed'].includes(field))return;u.tokenFilter={...(u.tokenFilter||{}),[field]:String(el.value).slice(0,128)};u.page=0;paint();},
 acTokenSelect(el){const u=active();const id=String(el.dataset.value||'');if(!u||!(u.tokens||[]).some(x=>x.id===id))return;const picked=new Set(u.tokenSelected||[]);if(el.checked)picked.add(id);else picked.delete(id);u.tokenSelected=[...picked];paint();},
 acUsageDays(el){const u=active();const n=Number(el.value);if(!u||![7,30,90].includes(n))return;u.usageDays=n;u.loaded=null;void loadArea('U01');},
 acBudgetField(el){const u=active();const d=u?.budgetDraft;if(!d)return;const field=el.dataset.field,i=Number(el.dataset.index);if(field==='name')d.name=el.value.slice(0,200);else if((field==='amount'||field==='emails')&&d.thresholds[i])d.thresholds[i][field==='amount'?'amountUsd':'emails']=el.value.slice(0,field==='amount'?16:2000);},
 acUsageMeasure(el){const u=active();if(!u)return;u.usageMeasure=String(el.value);u.page=0;paint();},
 acUsageMetric(el){const u=active();if(!u)return;u.usageMetric=String(el.value);paint();},
 acPreference(el){const field=el.dataset.field;if(field==='theme'||field==='locale')void savePreference(field,el.value);},
 acAdminFilter(el){const u=active();if(!u)return;u.admins=el.checked;u.page=0;paint();},
 acMsLifetime(el){const u=active();if(!u)return;u.msLifetime=String(el.value).slice(0,12);u.msLifetimeError=null;},
 acMsOwnerPick(el){const u=active();if(!u)return;u.msOwnerPick=String(el.value);},
 acMemberPick(el){const u=active();const id=String(el.dataset.value||'');if(!u||!id)return;const picked=new Set(u.memberPick||[]);if(el.checked)picked.add(id);else picked.delete(id);u.memberPick=[...picked];},
 acModalFilter(el){const u=active();if(!u)return;u.modalQuery=el.value.slice(0,256);paint();},
};
// Shortcuts and focus do not reach the editor/workspace maintained under the demonstration.
document.addEventListener('keydown',event=>{
 const u=active();if(!u)return;
 const root=document.querySelector('[data-ac-dialog]')||document.querySelector('[data-account-demo]');if(!root)return;
 event.stopImmediatePropagation();
 if(event.key==='Escape'){event.preventDefault();if(u.wsMenu&&!u.modal){u.wsMenu=false;paint();focus('[data-a="acWsMenu"]');}else if(u.budgetMenu){const id=u.budgetMenu;u.budgetMenu=null;paint();focus(`[data-a="acBudgetMenu"][data-value="${CSS.escape(id)}"]`);}else if(u.modal)ACA.acFormCancel();else if(u.menu){u.menu=false;paint();focus('[data-a="acMenu"]');}else close();return;}
 // Enter within the deadline of the saved metastore token, like the Save button next to it.
 if(event.key==='Enter'&&event.target.matches?.('[data-in="acMsLifetime"]')){event.preventDefault();ACA.acMsLifetimeSave();return;}
 // Entering a real dialogue field confirms, as in a form.
 if(event.key==='Enter'&&event.target.matches?.('[data-ac-dialog] input[name]:not([readonly])')){event.preventDefault();root.querySelector('footer .ac-primary:not([disabled])')?.click();return;}
 if((event.ctrlKey||event.metaKey)&&['s','p','enter'].includes(event.key.toLowerCase())){event.preventDefault();return;}
 if(event.key==='Tab'){
  const items=[...root.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')].filter(el=>el.getClientRects().length);
  const first=items[0],last=items.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
 }
 const group=event.target.closest('[role="tablist"],[role="radiogroup"]');
 if(group&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
  event.preventDefault();const items=[...group.querySelectorAll('button:not([disabled])')],index=items.indexOf(document.activeElement);const next=items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowRight'?1:-1)+items.length)%items.length];next?.click();
 }
},true);
document.addEventListener('pointerdown',event=>{
 const u=active(),grip=event.target.closest('[data-ac-resize]');if(!u||!grip||event.button!==0||u.view!=='W01')return;
 event.preventDefault();const table=grip.closest('table'),heads=[...table.querySelectorAll('th')],index=Number(grip.dataset.acResize);if(!Number.isInteger(index)||index<0||index>=heads.length)return;
 const widths=heads.map(th=>Math.max(80,Math.min(600,Math.round(th.getBoundingClientRect().width)))),start=event.clientX;
 grip.setPointerCapture(event.pointerId);
 const move=e=>{const next=[...widths];next[index]=Math.max(80,Math.min(600,widths[index]+e.clientX-start));u.columnWidths=next;table.style.width=next.reduce((a,b)=>a+b,0)+'px';heads.forEach((th,i)=>{th.style.width=next[i]+'px';});};
 const end=()=>{grip.removeEventListener('pointermove',move);grip.removeEventListener('pointerup',end);grip.removeEventListener('pointercancel',end);};
 grip.addEventListener('pointermove',move);grip.addEventListener('pointerup',end,{once:true});grip.addEventListener('pointercancel',end,{once:true});
});
