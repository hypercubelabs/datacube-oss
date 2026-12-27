import {QUERY_VISUALIZATION as qvText} from '../core/query-visualization-strings.js';
import {QV} from './query-visualizations.js';
import {QUERY_PARAMETER as qp} from '../core/query-parameter-strings.js';
import {scanParameters,PARAMETER_TYPES,contractTypeOf,valueOf} from '../services/query-parameters.js';
import {nbtAccept,nbtOpen} from './notebook-tess.js';
import {versionActions,versionInputs,restoreVersion,onRestoreDialog} from './versions.js';
import {openCommentComposer,loadComments,refreshCommentMarks,commentInput,pickMention,bindCollab} from './collab.js';
import {offerMove,openAssetMove} from './workspace.js';
import {addQueryToDashboard} from './dashboards.js';
import {dashboardsApi} from '../services/dashboards-api.js';
import {workspaceApi} from '../services/workspace-api.js';
import {assetIdOf,setEditorInfoRedraw} from '../services/editor-info.js';
import {phrase, t} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {computeInfo} from '../services/compute-api.js';
import {sessionCompute} from '../services/session-compute.js';
import {querySchedules} from '../services/query-schedules.js';
import {workspaceAccess,workspacePreferencesEditable} from '../services/workspace-access.js';
import {createVisualPrep} from './visual-data-prep.js';
import {createAlert} from './alerts.js';
import {openQueryTags} from './query-tags.js';
import {S,store,uid} from '../core/store.js';
import {EU} from '../core/editor-state.js';
import {fileExecutions,fileRuns,isTerminal} from '../services/file-executions.js';
import {resources} from '../services/resources.js';
import {authoring} from '../services/authoring.js';
import {sqlEditorEntry} from '../services/sql-editor-entry.js';
import {queryOptions} from '../services/query-options.js';
import {sqlStatements} from '../services/sql-statements.js';
import {queryExport} from '../services/query-export.js';
import {editorPreferences} from '../services/editor-preferences.js';
import {sqlFormatter,mapSqlOffset} from '../services/sql-formatter.js';
import {editorRemote,DEFAULT_CONTEXT} from '../services/editor-remote.js';
import {catalogApi} from '../services/catalog-api.js';
import {ensureCatalogTree} from './catalog.js';
import {ensureWorkspaceTree} from './workspace.js';
import {executeCell} from '../services/notebook.js';
import {notebookRemote,datasetsFor,computeAtCapacity,runCells as runNotebookCells} from '../services/notebooks-api.js';
import {fileRemote} from '../services/files-api.js';
import {openCloneAsset} from './workspace-more.js';
import {bindParameters} from '../services/parameters.js';
import {mountEditor,editorFor,selectedText,hasSelection,querySource,queryStatements,focusEditor,setLanguage,disposeCellEditor,disposeResourceEditors,insertEditorText,synchronizeResourceModels,sqlEditorSnapshot,applySqlFormat} from '../ui/code-editor.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {openItemShare} from './permissions.js';
import {toast} from '../ui/toast.js';
import {shareGrants,notebookComments} from '../services/notebook-collab.js';
import {readScheduleForm,scheduleDefaults} from '../components/notebook-collab.js';
import {focus,esc} from '../core/utils.js';
import {paletteItems} from '../overlays/editor.js';
import {markdownPreview,parametersPanel} from '../pages/editor.js';
import {syncParameters} from '../services/query-parameters.js';
import {openGitDialog} from './git-folders.js';
import {notificationsApi} from '../services/notifications-api.js';
import {saveFailureText} from '../real/run-errors.js';
const saveTimers=new Map();
// SQL Editor Help: the Datacube documentation pages instead of the reference (news, community and support); the address comes from the
// installation (GET /v1/session docsUrl, SET-19).
const HELP_PATHS={whatsNew:'resources/release-notes/',community:'contributing/',support:'operate/troubleshooting/'},helpLink=key=>HELP_PATHS[key]===undefined?null:new URL(HELP_PATHS[key],sessionInfo.docsUrl()).href;
export const focusedAuthoringId=()=>[EU.activeId,EU.splitId].includes(EU.focusedId)?EU.focusedId:EU.activeId;
let actionResourceId=null;
const actionId=()=>actionResourceId||focusedAuthoringId();
const current=()=>actionId()&&authoring.get(actionId());
// Follows a file run (Run of the file editor) until a final state; a newer run of the same file replaces the older one on screen.
async function runFile(id,fileId,revision){
 const run={status:'starting',execution:null,error:null};fileRuns.set(id,run);render();
 try{run.execution=await fileExecutions.start(fileId,{revision});run.status='running';}
 catch(error){run.status='error';run.error=error.message;render();return;}
 render();
 while(fileRuns.get(id)===run&&!isTerminal(run.execution.state)){
  await new Promise(done=>setTimeout(done,1000));
  if(fileRuns.get(id)!==run)return;
  try{run.execution=await fileExecutions.get(fileId,run.execution.ref.id);}catch(error){run.status='error';run.error=error.message;break;}
  render();
 }
 if(fileRuns.get(id)===run){run.status=run.status==='error'?'error':'done';render();}
}
const visible=id=>id===EU.activeId||id===EU.splitId;
function switchReview(id){
 if(EU.focusedId===id)return;
 if(EU.rightPanel==='versions' && EU.versions?.id!==id){EU.rightPanel=null;EU.versions=null;}
 if(EU.rightPanel==='comments' && EU.focusedId)EU.rightPanel=null;
}
export function focusAuthoringPane(id){if(!id||!visible(id)||!authoring.get(id))return false;const panel=EU.rightPanel;switchReview(id);EU.focusedId=id;if(panel!==EU.rightPanel)renderOverlay();document.querySelectorAll('.authoring-pane').forEach(pane=>pane.classList.toggle('focused-pane',pane.dataset.resourceId===id));return true;}
function closeTabs(ids){const closing=[...new Set(ids)].filter(id=>EU.tabs.includes(id)),dirty=closing.filter(id=>authoring.get(id)?.dirty);if(dirty.length){dialog('unsaved',null,{resourceId:dirty[0],closeIds:closing,dirtyIds:dirty});return;}finishCloseTabs(closing);}
function finishCloseTabs(ids){const closingActive=ids.includes(EU.activeId)||(S.ui.route==='editor'&&ids.includes(S.ui.params.id));for(const id of ids){clearTimeout(saveTimers.get(id));authoring.close(id);disposeResourceEditors(id);}EU.tabs=EU.tabs.filter(id=>!ids.includes(id));if(ids.includes(EU.splitId))EU.splitId=null;if(ids.includes(EU.focusedId))EU.focusedId=null;if(workspacePreferencesEditable(store.get()))store.preference('authoringTabs',EU.tabs);if(closingActive){const next=EU.tabs.at(-1);location.hash=next?`/editor?id=${encodeURIComponent(next)}`:'/workspace?folder=Home';}else render();}
const key=(id,cell)=>`${id}:${cell}`;
function close(){const intent=S.ui.overlay?.kind==='deleteCell'?S.ui.overlay.intent:null;if(intent)authoring.cancelCellDelete(intent);const opener=closeOverlay();renderOverlay();focus(opener);}
// Names written in the SQL ({{name}} or :name) become parameter widgets above the result; only that panel is redrawn, never the editor.
function syncQueryParameters(id,sql){const session=authoring.get(id);if(!session||session.resource.type!=='Query'||!editorRemote.isRemote(id))return;const {entries,changed:differs}=syncParameters(sql,session.resource.parameters||[],uid);if(!differs)return;authoring.patch(id,{parameters:entries});const pane=document.querySelector(`[data-resource-id="${CSS.escape(id)}"]`),old=pane?.querySelector('.authoring-parameters'),html=parametersPanel(authoring.get(id),queryOptions.get(id).parametersPanel);if(!pane)return;if(old){if(html)old.outerHTML=html;else old.remove();}else if(html)pane.querySelector('.query-code')?.insertAdjacentHTML('afterend',html);}
function changed(id,cell,value){if(EU.nbTess?.pending?.[id+':'+cell])return;document.querySelector(`[data-cell-placeholder="${CSS.escape(cell)}"]`)?.toggleAttribute('hidden',!!value);if(value)document.querySelector('.nbt-empty')?.setAttribute('hidden','');let session;try{session=authoring.patchCell(id,cell,{content:value});}catch(error){toast(error.message,true);render();return;}clearTimeout(saveTimers.get(id));saveTimers.set(id,setTimeout(async()=>{try{if(session.resource.type==='Notebook'&&notebookRemote.isRemote(id)){await save(id,{quiet:true});return;}if(session.resource.type==='Notebook')authoring.save(id,{version:false});else authoring.persistDraft(id);updateDirtyChrome(id);}catch(error){toast(error.message,true);}},250));updateDirtyChrome(id);syncQueryParameters(id,value);const preview=document.querySelector(`[data-markdown-preview="${CSS.escape(id)}"]`);if(preview)preview.innerHTML=markdownPreview(value);}
const settingsActive=overlay=>!!overlay&&S.ui.route==='editor'&&S.ui.overlay===overlay&&overlay.type==='editorDialog'&&overlay.kind==='settings';
function settingError(overlay,error){if(settingsActive(overlay)){overlay.error=error.message;renderOverlay();}else toast(error.message,true);}
function formatQuery(session,cell){const editorKey=key(session.id,cell),snapshot=sqlEditorSnapshot(editorKey);if(!snapshot||snapshot.value!==authoring.cells(session.id).find(value=>value.id===cell)?.content)throw Error(phrase('The focused SQL editor is unavailable.'));const preferences=editorPreferences.get(),preferenceSignature=JSON.stringify(preferences),sourceSignature=session.sourceSignature,draftSignature=session.draftSignature,result=sqlFormatter.format(snapshot.value,preferences);const currentSession=authoring.open(session.id),currentPreferences=editorPreferences.get(),currentSnapshot=sqlEditorSnapshot(editorKey);if(S.ui.route!=='editor'||focusedAuthoringId()!==session.id||currentSession!==session||!currentSession.canEdit||currentSession.conflict||currentSession.sourceSignature!==sourceSignature||currentSession.draftSignature!==draftSignature||JSON.stringify(currentPreferences)!==preferenceSignature||!currentSnapshot||currentSnapshot.version!==snapshot.version||currentSnapshot.value!==snapshot.value)throw Error(phrase('The SQL draft changed. Reload before formatting.'));if(result.text===snapshot.value)return false;if(!applySqlFormat(editorKey,snapshot,result,mapSqlOffset))throw Error(phrase('The focused SQL editor changed. Reload before formatting.'));return true;}
function finishNotebookDelete(id,result){if(result.cut)EU.clipboard=result.cut;disposeCellEditor(id,result.removedCellId);synchronizeResourceModels(id,result.cells);render();const editorKey=key(id,result.activeCell),cellSelector='.notebook-cell.selected[data-cell="'+CSS.escape(result.activeCell)+'"]';focusEditor(editorKey,{predicate:()=>S.ui.route==='editor'&&!S.ui.overlay&&EU.focusedId===id&&!!document.querySelector('.authoring-pane.focused-pane[data-resource-id="'+CSS.escape(id)+'"] '+cellSelector)});}function deleteNotebookCell(el,{cut=false}={}){const session=current(),cellId=el?.dataset?.cell||session?.activeCell;if(!session||!cellId)return;let intent;try{const preferences=editorPreferences.get();intent=authoring.prepareCellDelete(session.id,cellId,{cut});if(preferences.commandDeleteConfirmation){const editorKey=key(session.id,cellId),returnFocusSelector='[data-editor-key="'+CSS.escape(editorKey)+'"] textarea';dialog('deleteCell',el,{intent,returnFocusSelector});return;}finishNotebookDelete(session.id,authoring.commitCellDelete(intent));}catch(error){if(intent)authoring.cancelCellDelete(intent);toast(error.message,true);}}
function updateDirtyChrome(id){const session=authoring.get(id);if(!session)return;const pane=document.querySelector(`[data-resource-id="${CSS.escape(id)}"]`),button=pane?.querySelector('[data-testid="editor-save"]');if(button){if(session.resource.type==='Query'){button.disabled=!session.canEdit||!!session.conflict;button.textContent=session.dirty||session.resource.remote?.contextDirty?'Save*':phrase('Save');}else button.disabled=!session.dirty||!session.canEdit||session.conflict;}const schedule=pane?.querySelector('[data-a="editorSchedule"]');if(schedule&&session.resource.type==='Query'){schedule.disabled=!resources.get(id)?.content?.trim();schedule.title=schedule.disabled?phrase('Save a query before scheduling'):'';}const placeholder=pane?.querySelector('.editor-placeholder');if(placeholder)placeholder.hidden=Boolean(session.resource.content);const tab=document.querySelector(`[role="tab"][data-id="${CSS.escape(id)}"]`);if(tab){let dot=tab.querySelector('.unsaved-dot');if(session.dirty&&!dot){dot=document.createElement('span');dot.className='unsaved-dot';dot.setAttribute('aria-label',phrase('Unsaved changes'));tab.append(dot);}else if(!session.dirty)dot?.remove();}}
export function prepareEditorRoute(id){
 S.ui.sqlEditorEntry=null;S.ui.editorUnavailable=false;let session;
 try{session=authoring.open(id);}catch{authoring.evict(id);disposeResourceEditors(id);EU.activeId=null;EU.focusedId=null;EU.splitId=null;S.ui.editorUnavailable=true;return;}
 const resource=session.resource;
 if(resource.type==='Query'&&sqlEditorEntry.select({id}).status!=='ready'){authoring.evict(id);disposeResourceEditors(id);EU.activeId=null;EU.context='SQL Editor';S.ui.sqlEditorEntry={status:'unavailable'};return;}
 if(resource.type==='Query'){try{EU.hideNav=!queryOptions.get(id).topNavigation;}catch{EU.hideNav=false;}document.documentElement.dataset.hideNavigation=String(EU.hideNav);}
 EU.tabs=EU.tabs.filter(tab=>{try{workspaceAccess(store.get(),tab,{types:['Query','Notebook','File','Markdown']});return true;}catch{return false;}});
 if(!EU.tabs.includes(id))EU.tabs.push(id);if(EU.splitId===id)EU.splitId=EU.activeId&&EU.activeId!==id?EU.activeId:null;if(EU.splitId&&!EU.tabs.includes(EU.splitId))EU.splitId=null;if(EU.activeId&&EU.activeId!==id)EU.recentActiveId=EU.activeId;switchReview(id);EU.activeId=id;EU.focusedId=id;EU.context=resource.type==='Query'?phrase('SQL Editor'):phrase('Workspace');
 if(workspacePreferencesEditable(store.get())){store.update(data=>{data.preferences.authoringTabs=[...EU.tabs];if(resource.type==='Query')data.preferences.sqlEditorActiveId=id;});store.visit(id);}
}
export function prepareSqlEditorRoute(id){try{const selected=sqlEditorEntry.select({...(id!==undefined?{id}:{}),activeId:EU.activeId||undefined});if(selected.status==='ready'){prepareEditorRoute(selected.id);return;}EU.activeId=null;EU.focusedId=null;EU.splitId=null;EU.context='SQL Editor';S.ui.sqlEditorEntry=selected;}catch{EU.activeId=null;EU.focusedId=null;EU.splitId=null;EU.context='SQL Editor';S.ui.sqlEditorEntry={status:'unavailable'};}}
export async function createRemoteNotebook(parentId){try{const id=await notebookRemote.create(parentId);location.hash=`/editor?id=${encodeURIComponent(id)}`;}catch(error){toast(error.message,true);}}
// Create > File / Markdown and File > New file: the file exists on the server from the start and opens in the same editor as a notebook.
export async function createRemoteFile(kind,parentId,language){try{const id=await fileRemote.create(kind,parentId,language);location.hash=`/editor?id=${encodeURIComponent(id)}`;}catch(error){toast(error.message,true);}}
export function createAuthoring(type,folder){if(type==='Notebook')return createRemoteNotebook(folder);if(type==='File'||type==='Markdown')return createRemoteFile(type,folder);if(type==='Query'){location.hash='#/sql-editor?new=1';return null;}throw Error(phrase('Choose an authorable resource type.'));}
export function openAuthoring(id){location.hash=`/editor?id=${encodeURIComponent(id)}`;}
// The side panels load their trees when they open or when the editor route is entered, never from render (render calls hydrateAuthoring).
export function loadEditorPanel(){if(S.ui.route!=='editor')return;if(EU.leftPanel==='catalog')void ensureCatalogTree();if(EU.leftPanel==='workspace')void ensureWorkspaceTree();}
export async function hydrateAuthoring(){if(S.ui.route!=='editor'||!EU.activeId)return;for(const id of [...new Set([EU.activeId,EU.splitId].filter(Boolean))]){const session=authoring.get(id);if(!session||(session.resource.type==='Query'&&sqlEditorEntry.select({id}).status!=='ready'))continue;applyAuthoringAccess(id,session);for(const cell of authoring.cells(id)){const editorKey=key(id,cell.id),host=document.querySelector(`[data-editor-key="${CSS.escape(editorKey)}"]`);if(host)mountEditor(host,{key:editorKey,value:cell.content,language:cell.language||session.resource.language,notebook:session.resource.type==='Notebook',editorOptions:{readOnly:!session.canEdit||session.conflict||!!session.fileLanguageChanging},onFocus:()=>{const different=focusedAuthoringId()!==id;focusAuthoringPane(id);session.activeCell=cell.id;if(different&&EU.rightPanel&&!S.ui.overlay)renderOverlay();},onChange:value=>changed(id,cell.id,value),onRun:['Query','Notebook'].includes(session.resource.type)?()=>runCells(id,[cell.id]):undefined,onTess:session.resource.type==='Notebook'?()=>nbtOpen(id,cell.id):undefined,onSave:()=>save(id)}).catch(error=>toast(error.message,true));}}}
// What the server clones: a saved notebook, query or file of the Workspace (null for a draft that exists only in this browser).
function cloneTarget(session){const row=resources.get(session.id),meta=row?.remote;if(!meta)return null;if(meta.notebookId)return {id:meta.notebookId,kind:'notebook',name:row.name,parent:meta.parent};if(meta.fileId)return {id:meta.fileId,kind:'file',name:row.name,parent:meta.parent};if(row.type==='Query'&&meta.version)return {id:session.id,kind:'query',name:row.name};return null;}
let saveError='';
async function saveOne(id=actionId(),{quiet=false}={}){saveError='';try{clearTimeout(saveTimers.get(id));const open=authoring.get(id),submitted=open?structuredClone(open.resource):null;if(open?.resource.type==='Query'&&editorRemote.isRemote(id)&&(open.dirty||!resources.get(id).remote.version||resources.get(id).remote.contextDirty))await editorRemote.save(id,submitted.content,submitted);if(open?.resource.type==='Notebook'&&notebookRemote.isRemote(id)&&notebookRemote.dirty(id,authoring.cells(id)))await notebookRemote.save(id,authoring.cells(id));if(['File','Markdown'].includes(open?.resource.type)&&fileRemote.isRemote(id)&&open.dirty)await fileRemote.save(id,submitted.content);authoring.save(id,open?.resource.type==='Query'&&editorRemote.isRemote(id)||open?.resource.type==='Notebook'&&notebookRemote.isRemote(id)||['File','Markdown'].includes(open?.resource.type)&&fileRemote.isRemote(id)?{snapshot:submitted}:{});updateDirtyChrome(id);if(!quiet){if(open?.resource.type==='Query'&&editorRemote.isRemote(id))void offerMove(id);toast(open?.resource.type==='Query'&&authoring.get(id)?.dirty?qvText.newerDraft:phrase('Saved'));}return true;}catch(error){saveError=saveFailureText(error,authoring.get(id)?.resource.type);toast(saveError,true);return false;}}
const pendingSaves=new Map();
setEditorInfoRedraw(()=>renderOverlay());
// File › Add to dashboard (the reference product): choose an existing dashboard or a new one; the saved query becomes a table widget (actions/dashboards.js).
async function openAddToDashboard(session,el){if(!await save(session.id,{quiet:true}))return;dialog('addToDashboard',el,{dashboards:null,saving:false});const o=S.ui.overlay;try{const page=await dashboardsApi.list({limit:100});if(S.ui.overlay===o){o.dashboards=page.items;renderOverlay();}}catch(error){if(S.ui.overlay===o){o.error=error.message;renderOverlay();}}}
// Columns of the last output of the editor; without result, the server executes the query saved to descobri-las.
const resultColumns=session=>session.outputs?.[session.resource.primaryCellId]?.result?.columns;
// Share of a server query opens its permissions. In the reference every query already exists on the server, so a new query is stored first
// (a failed save shows its own message and the dialog stays closed); it never asks the server for a query that does not exist yet.
async function shareRemoteQuery(id,el){if(!resources.get(id)?.remote?.version&&!await save(id,{quiet:true}))return;const row=resources.get(id),queryId=row?.remote?.queryId;if(!queryId)return;openItemShare({kind:'query',id:queryId,name:row.name,link:'#/editor?id='+encodeURIComponent(queryId)},el);}
async function save(id=actionId(),options={}){if(pendingSaves.has(id)){await pendingSaves.get(id);return save(id,options);}const job=saveOne(id,options);pendingSaves.set(id,job);try{return await job;}finally{if(pendingSaves.get(id)===job)pendingSaves.delete(id);}}
// A notebook of the server runs its saved version on the real API: stateless, one cell after the other, advanced by the client.
async function runRemoteNotebook(session,cellIds){
 const id=session.id;try{authoring.assertRun(id);}catch(error){toast(error.message,true);return;}
 const snapshot=authoring.cells(id).filter(cell=>cellIds.includes(cell.id)&&['Python','SQL'].includes(cell.language)&&!cell.skip);
 if(!snapshot.length){toast(phrase('Choose a Python or SQL cell to run'));return;}
 if(!await save(id,{quiet:true})){const first=snapshot[0];session.outputs[first.id]={id:first.id,status:'error',message:saveError||phrase('The notebook was not saved.')};EU.outputVisible=true;render();return;}
 const meta=resources.get(id).remote,controller=session.run=new AbortController(),started=new Map();EU.outputVisible=true;
 for(const cell of snapshot)session.outputs[cell.id]={id:cell.id,status:'running'};render();
 try{
  const datasets=await datasetsFor(snapshot,controller.signal);
  await runNotebookCells(meta.notebookId,{version:meta.version,cellIds:snapshot.map(cell=>cell.id),datasets,signal:controller.signal,onCell:(cellId,info)=>{
   if(info.state==='running'){started.set(cellId,performance.now());return;}
   const duration=Math.round(performance.now()-(started.get(cellId)??performance.now()));
   session.outputs[cellId]=info.state==='succeeded'?{id:cellId,status:'success',result:info.result,at:new Date().toISOString(),duration}:{id:cellId,status:'error',message:info.message};if(visible(id))render();}});
  for(const cell of snapshot)if(session.outputs[cell.id]?.status==='running')delete session.outputs[cell.id];
 }catch(error){
  const stopped=error?.status===409&&error.code==='invalid_transition';
  const needsTable=error?.status===400&&error.details?.some(item=>item.field==='body.datasets');
  const limit=error?.status===429&&error.code==='quota_exceeded'&&error.details?.find(item=>item.field.startsWith('body.budget.'));
  const message=computeAtCapacity(error)?t('editor.notebook.capacity'):limit?t('editor.notebook.budget',{resource:limit.field.split('.').at(-1)}):stopped?t('editor.notebook.computeStopped'):needsTable?phrase('A SQL cell needs at least one table from the Catalog, for example SELECT * FROM workspace.default.pedidos LIMIT 5.'):error.name==='AbortError'?phrase('Cancelled'):error.serverMessage||error.message;
  for(const cell of snapshot)if(session.outputs[cell.id]?.status==='running')session.outputs[cell.id]={id:cell.id,status:error.name==='AbortError'?'cancelled':'error',message,...(stopped?{stopped:true}:{})};
 }finally{if(session.run===controller)session.run=null;render();}
}
async function runCells(id,cellIds,{selected=false,allRows=false}={}){
 const session=authoring.get(id);if(!session||!['Notebook','Query'].includes(session.resource.type))return;if(session.run){toast(phrase('A run is already in progress'));return;}
 if(session.resource.type==='Notebook')for(const cid of cellIds)nbtAccept(id,cid);
 if(session.resource.type==='Notebook'&&notebookRemote.isRemote(id))return runRemoteNotebook(session,cellIds);
 if(session.resource.type==='Query'){try{queryOptions.get(id);}catch(error){toast(error.message,true);return;}}try{authoring.assertRun(id);}catch(error){toast(error.message,true);return;}if(session.resource.type==='Query'&&!selected&&!authoring.cells(id).some(cell=>cellIds.includes(cell.id)&&String(cell.content||'').trim()))return;if(!await save(id,{quiet:true})){const failed=authoring.get(id);if(failed){failed.outputs[failed.resource.primaryCellId]={id:failed.resource.primaryCellId,status:'error',message:saveError||phrase('The query was not saved.')};EU.outputVisible=true;render();}return;}if(session.resource.type==='Query'&&editorRemote.isRemote(id)&&(authoring.get(id)!==session||session.dirty||resources.get(id)?.remote?.contextDirty)){toast(qvText.changed,true);return;}const runSourceSignature=session.sourceSignature;
 let completed=null;const produced=new Set();const startedAt=new Date().toISOString(),started=performance.now(),controller=session.run=new AbortController();
 const snapshot=authoring.cells(id).filter(cell=>cellIds.includes(cell.id)),selectedSource=selected?selectedText(key(id,cellIds[0])):null;
 session.runtimeVariables||=new Map();EU.outputVisible=true;
 try{
  for(const cell of snapshot){
   if(controller.signal.aborted||authoring.get(id)!==session)break;if(cell.skip)continue;
   const start=performance.now();session.outputs[cell.id]={id:cell.id,status:'running'};if(visible(id))render();
   try{
    const query=session.resource.type==='Query',options=query?queryOptions.get(id):null,content=selected?selectedSource:query?querySource(key(id,cell.id),options.runAllStatements,cell.content):cell.content,source=query?content:bindParameters(content,session.resource.parameters||[]);
    let result;
    if(query){if(!source.trim()){delete session.outputs[cell.id];return null;}const progress=progress=>{const out=session.outputs[cell.id];if(out?.status!=='running')return;const hint=['accepted','queued','preparing'].includes(progress.state)?(progress.seconds>=10?phrase('Waiting for compute. Other jobs are using it right now; your query starts as soon as one finishes.'):phrase('Waiting for compute...')):'';if(out.hint!==hint){out.hint=hint;if(visible(id))render();}};let remote;
     // SQL-04: Run selected runs the selection, Run all states off runs the cursor instruction and turned on rotates each instruction in order (the result is the last);
     // LIMIT 1000 off and Run and download all rows read all pages of the result.
     if(editorRemote.isGovernance(source))remote=await editorRemote.runGovernance(session.id,source);else for(const statement of queryStatements(key(id,cell.id),{allStatements:options.runAllStatements,selected},cell.content)){if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');remote=await editorRemote.run(session.id,controller.signal,progress,{statement,allRows:allRows||!options.limit1000});}
     result={kind:remote.kind??'table',rows:remote.rows,columns:remote.columns,note:remote.note,runId:remote.runId,queryRef:remote.queryRef,expiresAt:remote.expiresAt,policyVersion:remote.policyVersion,...(remote.allRows?{allRows:true}:{})};}
    else result=await executeCell(source,{name:session.resource.name,language:cell.language,signal:controller.signal,variables:session.runtimeVariables,resourceId:session.id,warehouseId:EU.compute==='Serverless Starter Warehouse'?'local-starter-warehouse':undefined});
    if(authoring.get(id)!==session||session.sourceSignature!==runSourceSignature)break;authoring.assertRun(id);if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');session.outputs[cell.id]={id:cell.id,status:'success',result,at:new Date().toISOString(),duration:Math.round(performance.now()-start)};produced.add(cell.id);
   }catch(error){if(authoring.get(id)!==session||session.sourceSignature!==runSourceSignature||!session.canRun||session.conflict)break;session.outputs[cell.id]={id:cell.id,status:error.name==='AbortError'?'cancelled':'error',message:error.name==='AbortError'?phrase('Cancelled'):error.message,...(error.warehouseStopped?{stopped:true}:session.resource.type==='Query'&&error.name!=='AbortError'?{diagnosable:true}:{})};break;}
   finally{if(visible(id))render();}
  }
  if(authoring.get(id)!==session||session.sourceSignature!==runSourceSignature)return;authoring.assertRun(id);session.variables=Object.fromEntries(session.runtimeVariables);
  const outputs=structuredClone(session.outputs),status=controller.signal.aborted?'Cancelled':snapshot.some(cell=>outputs[cell.id]?.status==='error')?'Failed':'Succeeded';
  authoring.commitRun(id,{expectedSignature:runSourceSignature,outputs,run:{id:uid(),resourceId:id,name:session.resource.name,type:session.resource.type,startedAt,status,duration:Math.round(performance.now()-started),cellIds:snapshot.map(cell=>cell.id),local:true}});if(status==='Succeeded'&&produced.has(cellIds.at(-1)))completed={status:'success',output:structuredClone(session.outputs[cellIds.at(-1)])};
 }catch(error){toast(error.message,true);}
 finally{if(session.run===controller)session.run=null;if(visible(id))render();}
 return completed;
}
function scopeEditorOpener(el){const pane=el?.closest?.('[data-resource-id]');if(!pane||!S.ui.overlay?.opener)return;const cell=el.dataset.cell?`[data-cell="${CSS.escape(el.dataset.cell)}"]`:'';S.ui.overlay.opener=`[data-resource-id="${CSS.escape(pane.dataset.resourceId)}"] ${S.ui.overlay.opener}${cell}`;}
function dialog(kind,el,extra={}){openOverlay('editorDialog',el);scopeEditorOpener(el);Object.assign(S.ui.overlay,{kind,resourceId:actionId(),...extra});renderOverlay();}
function mutateCells(fn){const session=current();if(!session)return;fn(session);if(session.resource.type==='Notebook')authoring.save(session.id,{version:false});else authoring.persistDraft(session.id);render();}
async function loadContextLists(o,withCatalogs){try{if(withCatalogs)o.catalogs=(await catalogApi.listCatalogs()).map(c=>c.id);o.schemas=(await catalogApi.listSchemas(o.catalog)).map(c=>c.name);}catch(error){o.error=error.message;}if(S.ui.overlay===o)renderOverlay();}
// DAT-143: rename of the open query or notebook (File > Rename and the title of the tab). Saved ones go to the server.
const canRenameTab=id=>{const row=resources.get(id);return !!row&&!row.deletedAt&&['Query','Notebook'].includes(row.type)&&!fileRemote.isRemote(id)&&authoring.get(id)?.canEdit!==false;};
async function renameResource(id,name){authoring.assertEdit(id);if(notebookRemote.isRemote(id))return notebookRemote.rename(id,name);if(fileRemote.isRemote(id))return fileRemote.rename(id,name);if(editorRemote.isRemote(id))return editorRemote.rename(id,name);return authoring.rename(id,name);}
async function changeFileLanguage(session,language){
 if(session.fileLanguageChanging||session.resource.language===language)return;
 const {id}=session,editorKey=key(id,session.resource.primaryCellId);
 session.fileLanguageChanging=true;
 editorFor(editorKey)?.updateOptions({readOnly:true});
 try{
  if(!await save(id,{quiet:true}))throw Error(saveError||t('editor.fileRun.saveFirst'));
  await fileRemote.setLanguage(id,language);
  await setLanguage(editorKey,language);
  fileRuns.delete(id);
 }catch(error){toast(error.message,true);}
 finally{session.fileLanguageChanging=false;render();}
}
async function commitTabRename(value){const id=EU.renaming;if(!id)return;EU.renaming=null;const name=String(value??'').trim();if(!name||name===resources.get(id)?.name){render();return;}try{await renameResource(id,name);toast(phrase('Renamed'));}catch(error){toast(error.message,true);}render();}
// New comment box: Escape cancels it; a click outside cancels it too when nothing was typed (a typed draft is kept).
const composingComment=()=>EU.rightPanel==='comments'&&EU.commentCell!==undefined&&EU.commentCell!==false;
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&composingComment()&&event.target?.closest?.('.comment-composer')){event.preventDefault();E.editorCommentCancel();}});
document.addEventListener('mousedown',event=>{if(!composingComment()||String(EU.commentDraft||'').trim())return;if(event.target?.closest?.('.comment-composer,.selection-bar,.popover,.mention-menu,[data-a="editorCommentStart"],[data-a="editorPanel"]'))return;E.editorCommentCancel();});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&EU.renaming&&event.target?.closest?.('.authoring-tab-rename')){event.preventDefault();EU.renaming=null;render();}});
export const E={
 ...QV,
 editorSettingsSection(el){const panel=document.querySelector('.editor-settings-panel');if(panel)panel.scrollTop=0;S.ui.overlay.section=el.dataset.value;S.ui.overlay.error=null;renderOverlay();},
 editorSettingToggle(el){const overlay=S.ui.overlay;if(!settingsActive(overlay))return;try{const prefs=editorPreferences.get();if(!settingsActive(overlay))return;editorPreferences.set(el.dataset.key,!prefs[el.dataset.key]);if(settingsActive(overlay))overlay.error=null;render();}catch(error){settingError(overlay,error);}},
 editorTab(el,event){const id=el.dataset.id;/* DAT-143: clicking the name of the open tab edits it (as in the reference product) */if(S.ui.route==='editor'&&id===EU.activeId&&event?.target?.closest?.('.authoring-tab-name')&&canRenameTab(id)){EU.renaming=id;EU.renameAt=Date.now();render();focus('.authoring-tab-rename input');document.querySelector('.authoring-tab-rename input')?.select();return;}openAuthoring(id);},
 editorCloseTab(el){closeTabs([el.dataset.id]);},
 editorFinishClose(id){finishCloseTabs([id]);},
 editorFocusPane(el){focusAuthoringPane(el.dataset.id);render();focusEditor(key(el.dataset.id,current().activeCell));},
 editorFilePreview(){const session=current();session.preview=!session.preview;render();},
 // Run of the open .py or .sql (SQL-07): starts it on the server and follows the monitor until it ends; Stop asks the server to cancel.
 editorFileRun(){const session=current(),remote=session?.resource?.remote;if(!session||!remote?.fileId||session.dirty||session.fileLanguageChanging)return;runFile(session.id,remote.fileId,remote.revision);},
 async editorFileStop(){const session=current(),run=session&&fileRuns.get(session.id),remote=session?.resource?.remote;if(!run?.execution||!remote?.fileId)return;try{run.execution=await fileExecutions.stop(remote.fileId,run.execution.ref.id);}catch(error){toast(error.message,true);}render();},
 editorFileRunClose(){const session=current();if(session){fileRuns.delete(session.id);render();}},
 editorMenu(el){const name=el.dataset.menu;if(S.ui.overlay?.type==='editorMenu'&&S.ui.overlay.menu===name&&S.ui.overlay.resourceId===actionId()){close();return;}openOverlay('editorMenu',el);scopeEditorOpener(el);Object.assign(S.ui.overlay,{menu:name,cell:el.dataset.cell,resourceId:focusedAuthoringId()});renderOverlay();},
 async editorStartCompute(){try{const {computePools}=await import('../services/compute-pools-api.js');const {computeInfo}=await import('../services/compute-api.js');const pools=computePools.cachedList().length?computePools.cachedList():await computePools.list();const pool=(current()?.resource.type==='Query'&&sessionCompute.current())||pools.find(p=>!p.admitted)||pools[0];if(!pool)throw new Error(phrase('No SQL warehouse found.'));if(current()?.resource.type!=='Notebook'||!await computePools.startStopped())await computePools.setRunning(pool.id,true);toast(phrase('SQL warehouse starting'));await computeInfo.refresh(true);render();}catch(error){toast(error.message,true);}},
 async editorSave(){const id=actionId();if(await save(id)&&fileRemote.isRemote(id)&&EU.rightPanel==='versions'&&actionId()===id)await E.editorVersionsLoad();},editorRun(){const session=current();if(session)runCells(session.id,[session.resource.primaryCellId],session.resource.type==='Query'&&hasSelection(key(session.id,session.resource.primaryCellId))?{selected:true}:undefined);},editorRunAll(){const session=current();if(session)runCells(session.id,authoring.cells(session.id).map(cell=>cell.id));},editorRunCell(el){const session=current();if(session){session.activeCell=el.dataset.cell;runCells(session.id,[el.dataset.cell]);}},
 editorSelectCell(el){const session=current();if(!session)return;session.activeCell=el.dataset.cell;el.closest?.('.authoring-pane')?.querySelectorAll('.notebook-cell').forEach(cell=>cell.classList.toggle('selected',cell.dataset.cell===session.activeCell));},
 editorAddCell(el){mutateCells(session=>{session.activeCell=authoring.insertCell(session.id,el.dataset.cell,el.dataset.value==='Markdown'?'Markdown':authoring.defaultLanguage(session.id));});},
 editorDeleteCell(el){deleteNotebookCell(el);},
 editorDropCell(el,event){if(!canDropAuthoringCell(el)){endAuthoringCellDrag();return;}const resourceId=EU.draggingResourceId,dragged=EU.draggingCell;try{mutateCells(session=>{if(session.id!==resourceId)throw new Error(phrase('Cannot move cells between resources'));const cells=authoring.cells(resourceId),from=cells.findIndex(cell=>cell.id===dragged),[cell]=cells.splice(from,1),target=cells.findIndex(cell=>cell.id===el.dataset.cell),rect=el.getBoundingClientRect();cells.splice(target+(event.clientY>rect.top+rect.height/2?1:0),0,cell);authoring.replaceCells(resourceId,cells);session.activeCell=cell.id;});}finally{endAuthoringCellDrag();}},
 editorCollapseCell(el){mutateCells(session=>{const cell=authoring.cells(session.id).find(cell=>cell.id===el.dataset.cell);authoring.patchCell(session.id,cell.id,{collapsed:!cell.collapsed});});},
 editorFocusCell(el){const session=current();session.focusCell=session.focusCell===el.dataset.cell?null:el.dataset.cell;render();},
 editorJumpCell(el){document.querySelector(`[data-cell="${CSS.escape(el.dataset.cell)}"]`)?.scrollIntoView({block:'center'});focusEditor(key(actionId(),el.dataset.cell));},
 editorLeftPanel(el){const sameResource=document.querySelector('.editor-inner-panel')?.dataset.resourceId===current()?.id;EU.leftPanel=EU.leftPanel===el.dataset.value&&sameResource?null:el.dataset.value;render();if(EU.leftPanel==='catalog')void ensureCatalogTree();if(EU.leftPanel==='workspace')void ensureWorkspaceTree();},
 async editorCompute(el){openOverlay('editorCompute',el);renderOverlay();try{await computeInfo.refresh();}catch{/* keeps what is known */}if(S.ui.overlay?.type==='editorCompute')renderOverlay();},
 // SQL-18: The query runs on the SQL warehouse chosen for the session (the same as Catalog); the server gives reading and execution in the pool every run.
 editorComputePick(el){close();try{sessionCompute.select(el.dataset.value);}catch(error){toast(error.message,true);}render();},
 async editorContext(el){const session=current(),context=resources.get(session.id)?.remote?.context||DEFAULT_CONTEXT;openOverlay('editorContext',el);Object.assign(S.ui.overlay,{id:session.id,catalog:context.catalog,schema:context.schema,catalogs:null,schemas:null,error:null});renderOverlay();await loadContextLists(S.ui.overlay,true);},
 async editorContextCatalog(el){const o=S.ui.overlay;if(o?.type!=='editorContext')return;o.catalog=el.dataset.value;o.schemas=null;renderOverlay();await loadContextLists(o,false);},
 editorContextSchema(el){const o=S.ui.overlay;if(o?.type!=='editorContext')return;editorRemote.setContext(o.id,{catalog:o.catalog,schema:el.dataset.value});close();render();},
 editorCatalogRefresh(){return ensureCatalogTree({refresh:true});},
 editorTableMenu(el){openOverlay('editorTreeMenu',el);Object.assign(S.ui.overlay,{id:el.dataset.id,kind:el.dataset.kind||'Table',name:el.dataset.name||''});renderOverlay();focus('[data-pop-root] .menu-item:not([disabled])');},
 editorInfoRetry(){EU.info=null;renderOverlay();},
 // Catalog Tree › table: Create query opens a new query with the SELECT of the table; Share (Permissions) opens its permissions.
 async editorTreeCreateQuery(el){closeOverlay();renderOverlay();try{const table=await catalogApi.getTable(el.dataset.id);location.hash='#/sql-editor?'+new URLSearchParams({new:'1',...(table.catalog&&table.schema?{catalog:table.catalog,schema:table.schema}:{}),sql:`SELECT * FROM ${table.fullName} LIMIT 100`});}catch(error){toast(error.message,true);}},
 async editorTreeShare(el){
  const menu=S.ui.overlay,id=el.dataset.id,opener=(typeof menu?.opener==='string'?document.querySelector(menu.opener):null)||el;
  const active=()=>S.ui.route==='editor'&&S.ui.overlay===menu&&menu?.type==='editorTreeMenu'&&menu.id===id;
  if(!active())return;
  try{const table=await catalogApi.getTable(id);if(!active())return;if(!table?.datasetId)throw Error(t('sqlEditor.tableUnavailable'));openItemShare({kind:'dataset',id:table.datasetId,name:table.fullName,link:'#/catalog?table='+encodeURIComponent(id)+'&tab=Overview'},opener);}
  catch(error){if(!active())return;closeOverlay();renderOverlay();toast(error.message,true);}
 },
 async editorInsertName(el){
  const session=authoring.assertEdit(actionId());closeOverlay();renderOverlay();
  // Node that is not table: the name enters as it is in the cursor (catalogue, schema, volume, function, metric view or column).
  if(el.dataset.kind&&el.dataset.kind!=='Table'){try{await insertEditorText(key(session.id,session.activeCell),el.dataset.value||el.dataset.id);}catch(error){toast(error.message,true);}render();return;}
  try{const table=await catalogApi.getTable(el.dataset.id);
   const cell=authoring.cells(session.id).find(item=>item.id===session.activeCell);await insertEditorText(key(session.id,session.activeCell),cell?.content?.trim()?table.fullName:`SELECT * FROM ${table.fullName} LIMIT 100`);}catch(error){toast(error.message,true);}
  render();
 },
 editorPanel(el){const sameResource=document.querySelector('.editor-drawer')?.dataset.resourceId===current()?.id;const before=EU.rightPanel;EU.rightPanel=EU.rightPanel===el.dataset.value&&sameResource?null:el.dataset.value;if(EU.rightPanel==='info')EU.info=null;if(before==='versions'||EU.rightPanel==='versions')render();else renderOverlay();if(EU.rightPanel==='comments')loadComments(current()?.id);if(EU.rightPanel==='versions')E.editorVersionsLoad?.();refreshCommentMarks(current()?.id);},
 editorOutput(){EU.outputVisible=!EU.outputVisible;render();},editorShowOutput(){EU.outputVisible=true;render();},editorExpandOutput(){EU.outputExpanded=!EU.outputExpanded;render();},
 editorHideNav(){const session=current();if(session?.resource.type==='Query'){const opts=queryOptions.get(session.id);queryOptions.set(session.id,'topNavigation',!opts.topNavigation);EU.hideNav=opts.topNavigation;}else EU.hideNav=!EU.hideNav;document.documentElement.dataset.hideNavigation=String(EU.hideNav);render();},
 editorSplit(el,vertical=false){const candidates=EU.tabs.filter(id=>id!==EU.activeId&&resources.get(id)&&!resources.get(id).deletedAt&&(resources.get(id).type!=='Query'||sqlEditorEntry.select({id}).status==='ready'));if(EU.splitId&&el===null&&!!vertical!==!!EU.splitVertical)EU.splitVertical=!!vertical;else if(EU.splitId){EU.splitId=null;EU.splitVertical=false;EU.focusedId=EU.activeId;}else if(candidates.length){EU.splitId=candidates[0];EU.splitVertical=!!vertical;authoring.open(EU.splitId);}else{dialog('split',null);return;}render();},
 editorPalette(el){EU.paletteQuery='';dialog('palette',el);},editorShare(el){const open=current();if(open&&open.resource.type==='Notebook'&&notebookRemote.isRemote(open.id)){const sid=resources.get(open.id).remote.notebookId;return openItemShare({kind:'notebook',id:sid,name:open.resource.name,link:'#/editor?id=nb-'+encodeURIComponent(sid)},el);}if(open&&fileRemote.isRemote(open.id))return openItemShare({kind:'file',id:resources.get(open.id).remote.fileId,name:open.resource.name,link:'#/editor?id='+encodeURIComponent(open.id)},el);if(open&&open.resource.type==='Query'&&editorRemote.isRemote(open.id))return shareRemoteQuery(open.id,el);toast(t('editor.shareUnsaved'),true);},async editorSchedule(el){const session=current();if(!session)return;if(session.resource.type==='Query'&&!resources.get(session.id)?.content?.trim()){toast(phrase('Save a query before scheduling'),true);return;}if(session.resource.type==='Query'&&editorRemote.isRemote(session.id)&&!resources.get(session.id)?.remote?.version&&!await save(session.id,{quiet:true}))return;if(!querySchedules.isRemote(session.id)){toast(t('editor.scheduleUnsaved'),true);return;}return openQuerySchedules(session,el);},editorGenerate(el){EU.rightPanel='genie';EU.genieCell=el?.dataset.cell||current()?.activeCell;renderOverlay();},
 async editorAddParameter(){const session=current();authoring.assertEdit(session.id);let number=1;while(session.resource.parameters.some(p=>p.name===`param_${number}`))number++;const name=`param_${number}`;if(!await insertEditorText(key(session.id,session.activeCell),':'+name))throw Error(qp.editorUnavailable);if(session.resource.type!=='Query'||!editorRemote.isRemote(session.id))authoring.patch(session.id,{parameters:[...session.resource.parameters,{id:uid(),name,title:name,type:'String',value:''}]});authoring.persistDraft(session.id);render();},
 editorEditParameter(el){dialog('parameter',el,{parameterId:el.dataset.id});},
 editorCloseWithoutSaving(){const ids=S.ui.overlay.closeIds||[S.ui.overlay.resourceId];for(const id of ids)authoring.evict(id);close();finishCloseTabs(ids);},
 editorReloadDraft(){const id=actionId();if(!id)return;clearTimeout(saveTimers.get(id));authoring.evict(id);disposeResourceEditors(id);authoring.open(id);render();},
 editorKeepDraft(el){const id=actionId();if(id)dialog('keepDraft',el,{resourceId:id,baseline:authoring.reviewConflict(id)});},
 editorDiscardDraft(el){const id=actionId();if(id)dialog('revert',el,{resourceId:id});},
 editorDiscardClose(){const o=S.ui.overlay,ids=o.closeIds||[o.resourceId];try{authoring.discardMany(ids);for(const id of ids)clearTimeout(saveTimers.get(id));close();finishCloseTabs(ids);}catch(error){o.error=error.message;renderOverlay();}},
 async editorCopyLink(){try{await navigator.clipboard.writeText(shareGrants.link(actionId()));toast(phrase('Link copied'));}catch{toast(phrase('Could not copy the link'),true);}},
 async editorResolveComment(el){try{const session=current(),thread=notebookComments.threads(session.id).find(value=>value.id===el.dataset.id);await notebookComments.setResolved(session.id,el.dataset.id,!thread?.resolved);renderOverlay();refreshCommentMarks(session.id);}catch(error){toast(error.message,true);}},
 editorRestoreVersion(el){const session=current(),version=resources.get(session.id).versions.find(value=>value.id===el.dataset.id);if(!version)return;const {id,at,...patch}=version;authoring.patch(session.id,structuredClone(patch));synchronizeResourceModels(session.id,authoring.cells(session.id));save(session.id);render();},
 editorAddDependency(){const name=EU.dependency?.trim();if(!name)return;const session=current();resources.update(session.id,{dependencies:[...new Set([...(resources.get(session.id).dependencies||[]),name])]});EU.dependency='';renderOverlay();},
 editorCatalogExpand(){EU.catalogExpanded=!EU.catalogExpanded;render();},
 editorDeleteParameter(el){const session=current();if(session.resource.type==='Query'&&editorRemote.isRemote(session.id)){toast(qp.remove);return;}authoring.patch(session.id,{parameters:session.resource.parameters.filter(parameter=>parameter.id!==el.dataset.id)});authoring.persistDraft(session.id);render();},
 async editorCommand(el){const command=el.dataset.value,menu=S.ui.overlay,id=menu?.resourceId||actionId(),session=authoring.get(id);if(!session){if(id){clearTimeout(saveTimers.get(id));disposeResourceEditors(id);EU.tabs=EU.tabs.filter(value=>value!==id);if(EU.activeId===id)EU.activeId=null;if(EU.splitId===id)EU.splitId=null;if(EU.focusedId===id)EU.focusedId=EU.activeId; if(S.ui.overlay?.resourceId===id)S.ui.overlay=null;EU.clipboard=null;EU.commentDraft='';EU.dependency='';EU.geniePrompt='';EU.genieSuggestion=null;S.ui.editorUnavailable=true;}if(command!=='unavailable')render();return;}if(command==='unavailable')return;if(command.startsWith('submenu:')){if(el.closest?.('.editor-query-menu-root'))menu.submenuParents=[];menu.submenuParents||=[];menu.submenuParents.push(menu.submenu||null);menu.submenu=command.slice(8);renderOverlay();focus('.editor-query-submenu [role^="menuitem"]:not([disabled])');return;}if(command.startsWith('queryOption:')){const field=command.slice(12),opts=queryOptions.get(session.id);queryOptions.set(session.id,field,!opts[field]);render();return;}const cell=menu?.cell||session.activeCell,editor=editorFor(key(session.id,cell));close();const opener=(typeof menu?.opener==='string'?document.querySelector(menu.opener):null)||el;
  if(command==='queryTags'){openQueryTags(el,session.id,menu?.opener);return;}
  if(command==='feedback'){
   const {CMA}=await import('./catalog-menus.js');
   if(S.ui.route==='editor'&&current()===session&&!S.ui.overlay)CMA.catalogFeedbackOpen(opener||el);
   return;
  }
  if(command.startsWith('help:')){const key=command.slice(5);if(key==='support'&&sessionInfo.defaults().helpCenter===false)return;const url=helpLink(key);if(url)window.open(url,'_blank','noopener,noreferrer');return;}
  // Request or vote for a feature: the Ideas Portal of workspace (#/ideas), if the administrator did not shut it down.
  if(command==='ideas'){if(sessionInfo.defaults().ideasPortal!==false)location.hash='#/ideas';return;}
  if(command==='createTable'){const c=resources.get(session.id)?.remote?.context||DEFAULT_CONTEXT;location.hash='#/data-ingestion?'+new URLSearchParams({source:'files-create-or-modify-table',catalog:c.catalog,schema:c.schema});return;}
  if(command==='addData'){location.hash='#/data-ingestion';return;}
  // SQL-09 (DAT-248): Commit to Git... saves the query and opens the Git dialog of the Git folder containing it (the same path as WSP-01).
  if(command==='commitToGit'){if(!await save(session.id,{quiet:true}))return;const queryId=resources.get(session.id)?.remote?.queryId;if(!queryId){toast(t('git.dialog.notInFolder'),true);return;}return openGitDialog(opener,{containing:queryId,title:session.resource.name});}
  if(command==='addToDashboard'){await openAddToDashboard(session,opener);return;}
  if(command==='createAlert'){if(await save(session.id,{quiet:true}))createAlert({query:session.id});return;}
  if(command==='querySnippets'){window.open(location.origin+'/#/query-snippets','_blank','noopener,noreferrer');return;}
  if(command==='settings'){dialog('settings',el,{section:'general'});return;}
  if(command.startsWith('workspaceTheme:')){editorPreferences.set('enableDarkMode',{'light':'Light mode','dark':'Dark mode','system':'Use system default settings'}[command.split(':')[1]]);render();return;}
  if(command.startsWith('editorTheme:')){editorPreferences.set('editorCustomLightTheme',command.slice(12));render();return;}
  if(command.startsWith('appearance:')){const field=command.slice(11);if(['lineNumbers','parametersPanel','topNavigation'].includes(field)){const opts=queryOptions.get(session.id);queryOptions.set(session.id,field,!opts[field]);if(field==='topNavigation'){EU.hideNav=opts.topNavigation;document.documentElement.dataset.hideNavigation=String(EU.hideNav);}}else{const prefs=editorPreferences.get();editorPreferences.set(field,!prefs[field]);}render();return;}
  if(command.startsWith('queryDownload:')){const completed=await runCells(session.id,[cell],{allRows:true});const output=completed?.output;if(completed?.status==='success'&&output?.status==='success'){const file=queryExport(output.result.rows,command.split(':')[1]);download(session.resource.name+'.'+file.extension,file.bytes,file.mime);}return;}

  if(['tabRecent','tabLeft','tabRight'].includes(command)){const tabs=EU.tabs.filter(id=>resources.get(id)&&!resources.get(id).deletedAt),index=tabs.indexOf(session.id),id=command==='tabRecent'?(tabs.includes(EU.recentActiveId)?EU.recentActiveId:tabs.filter(id=>id!==session.id).at(-1)):tabs[(index+(command==='tabLeft'?-1:1)+tabs.length)%tabs.length];if(id)openAuthoring(id);return;}
  if(command==='closeCurrent'){closeTabs([session.id]);return;}if(command==='split'||command==='splitVertical'){E.editorSplit(null,command==='splitVertical');return;}if(command==='openExisting'){location.hash='#/queries';return;}
  if(['undo','redo','replace','save','revert','clone','share','schedule','rename','move','trash','parameter','insertAbove','insertBelow','moveUp','moveDown','deleteCell','skipCell','cutCell','pasteCell'].includes(command)||['snippet:','language:','catalog:','schema:'].some(prefix=>command.startsWith(prefix)))authoring.assertEdit(session.id);
  if(command==='revert'){dialog('revert',el);return;}
  if(command==='cancel'){session.run?.abort();return;}if(command==='runAll'){E.editorRunAll();return;}if(command==='runCell'){runCells(session.id,[cell]);return;}if(command==='runSelected'){runCells(session.id,[cell],{selected:true});return;}if(command==='runAbove'||command==='runBelow'){const cells=authoring.cells(session.id),index=cells.findIndex(c=>c.id===cell);runCells(session.id,(command==='runAbove'?cells.slice(0,index+1):cells.slice(index)).map(c=>c.id));return;}
  if(command==='format'){try{const fresh=authoring.assertEdit(session.id),target=authoring.cells(session.id).find(value=>value.id===cell);if(target?.language==='SQL')formatQuery(fresh,cell);else{editor?.trigger('toolbar','editor.action.formatDocument',null);editor?.focus();}}catch(error){toast(error.message,true);}return;}if(['undo','redo','find','replace'].includes(command)){editor?.trigger('toolbar',command==='find'?'actions.find':command==='replace'?'editor.action.startFindReplaceAction':command,null);editor?.focus();return;}
  if(command==='palette'){E.editorPalette(el);return;}
  if(command.startsWith('menu:')){openOverlay('editorMenu',el);if(menu?.opener)S.ui.overlay.opener=menu.opener;Object.assign(S.ui.overlay,{menu:command.slice(5),cell,resourceId:session.id});renderOverlay();return;}
  if(command.startsWith('panel:')){E.editorLeftPanel({dataset:{value:command.slice(6)}});return;}
  if(command.startsWith('context:')){EU.context=command.slice(8);render();return;}
  if(command.startsWith('compute:')){EU.compute=command.slice(8);render();return;}
  if(command==='runDownload'){await runCells(session.id,[cell]);const rows=session.outputs[cell]?.result?.rows;if(rows?.length)download(session.resource.name+'.csv',Object.keys(rows[0]).map(csv).join(',')+'\n'+rows.map(row=>Object.values(row).map(csv).join(',')).join('\n'),'text/csv');return;}
  if(command==='newVisualPrep'){createVisualPrep({folder:session.resource.folder});return;}if(command==='newAlert'){createAlert({parent:session.resource.folder});return;}if(command==='save'){save();return;}if(command==='newNotebook'||command==='newQuery'||command==='newFile'){if(command==='newQuery'){location.hash='#/sql-editor?new=1';return;}createAuthoring(command==='newNotebook'?'Notebook':'File',session.resource.remote?.parent);return;}
  if(command==='favorite'){if(!workspacePreferencesEditable(store.get()))throw Error(phrase('Local preferences are read-only.'));store.favorite(session.id);return;}if(command==='clone'){const target=cloneTarget(session);if(target){if(!await save(session.id,{quiet:true}))return;return openCloneAsset(el,target);}save();const clone=resources.duplicate(session.id);openAuthoring(clone.id);return;}if(command==='share'){E.editorShare();return;}if(command==='schedule'){E.editorSchedule();return;}if(command==='rename'){dialog('rename',el);return;}if(command==='move'){const assetId=assetIdOf(session.id);if(assetId){try{await openAssetMove(assetId,opener);}catch(error){toast(error.message,true);}return;}dialog('move',el);return;}if(command==='trash'){dialog('trash',el);return;}if(command==='parameter'){E.editorAddParameter();return;}
  if(command.startsWith('language:')){const language=command.split(':')[1];if(menu?.menu==='fileLanguage'&&fileRemote.isRemote(session.id))return changeFileLanguage(session,language);if(menu?.menu==='defaultLanguage'&&session.resource.type==='Notebook')authoring.setDefaultLanguage(session.id,language);else{const target=menu?.menu==='cellLanguage'?cell:session.resource.primaryCellId;authoring.patchCell(session.id,target,{language});await setLanguage(key(session.id,target),language);}if(session.resource.type==='Notebook')authoring.save(session.id,{version:false});else authoring.persistDraft(session.id);render();return;}
  if(command.startsWith('catalog:')||command.startsWith('schema:')){const [name,value]=command.split(':');session.resource[name]=value;resources.update(session.id,{[name]:value});render();return;}
  if(command==='clearOutputs'){session.outputs={};render();return;}if(command==='clearCellOutput'){delete session.outputs[cell];render();return;}if(command==='insertAbove'||command==='insertBelow'){const cells=authoring.cells(session.id),index=cells.findIndex(c=>c.id===cell);mutateCells(()=>authoring.insertCell(session.id,command==='insertAbove'?(index?cells[index-1].id:null):cell,authoring.defaultLanguage(session.id)));return;}if(command==='moveUp'||command==='moveDown'){mutateCells(()=>authoring.moveCell(session.id,cell,command==='moveUp'?-1:1));return;}if(command==='deleteCell'){E.editorDeleteCell({dataset:{cell}});return;}if(command==='skipCell'){mutateCells(()=>{const value=authoring.cells(session.id).find(c=>c.id===cell);authoring.patchCell(session.id,cell,{skip:!value.skip});});return;}
  if(command==='copyCell'||command==='cutCell'){const copied=structuredClone(authoring.cells(session.id).find(c=>c.id===cell));if(command==='cutCell')deleteNotebookCell({dataset:{cell}},{cut:true});else EU.clipboard=copied;return;}if(command==='pasteCell'&&EU.clipboard){mutateCells(()=>{const id=authoring.insertCell(session.id,cell,EU.clipboard.language);authoring.patchCell(session.id,id,{content:EU.clipboard.content});});return;}
  if(command==='fullWidth'){EU.wide=!EU.wide;render();return;}if(command.startsWith('display:')){EU.display=command.split(':')[1];render();return;}if(command==='theme'){openOverlay('theme',el);renderOverlay();return;}if(command==='shortcuts'){dialog('shortcuts',el);return;}if(command==='export'){dialog('export',el);return;}if(command==='info'){EU.rightPanel=EU.rightPanel==='info'?null:'info';EU.info=null;renderOverlay();return;}if(command==='genie'){EU.rightPanel=EU.rightPanel==='genie'?null:'genie';renderOverlay();return;}if(command==='comments'){EU.rightPanel='comments';renderOverlay();loadComments(session?.id);return;}if(command==='commentCell'){openCommentComposer(session.id,{cell});return;}if(command==='versions'){EU.rightPanel=EU.rightPanel==='versions'?null:'versions';renderOverlay();if(EU.rightPanel==='versions')E.editorVersionsLoad();return;}if(command==='closeOthers'){closeTabs(EU.tabs.filter(id=>id!==session.id));return;}if(command==='closeAll'){closeTabs([...EU.tabs]);return;}
 },
};
// Schedule of a saved query (SQL-05): its schedules are jobs of the server. Compute is Serverless (the server picks) or a SQL warehouse the person sees.
const queryComputeChoices=()=>[{value:'Serverless',label:phrase('Serverless'),detail:t('sqlEditor.scheduleServerless')},...sessionCompute.pools().map(pool=>({value:pool.id,label:pool.name,detail:pool.status}))];
const queryScheduleDefaults=resource=>({...scheduleDefaults(resource),notifications:[],compute:sessionCompute.poolId()||phrase('Serverless')});
// The notification destinations the person can use go into the Notifications of the dialog (R3B); without any, only email addresses.
async function openQuerySchedules(session,el){let items;try{await computeInfo.refresh();}catch{/* the list keeps what is known */}try{items=await querySchedules.refresh(session.id);}catch(error){toast(error.message,true);return;}const destinations=await notificationsApi.usable().catch(()=>[]);dialog('schedule',el,{server:true,items,destinations,computeChoices:queryComputeChoices(),view:items.length?'list':'form',form:items.length?null:queryScheduleDefaults(session.resource)});}
export const EI={editorParameter(el){const session=current();authoring.patch(session.id,{parameters:session.resource.parameters.map(parameter=>parameter.id===el.dataset.id?{...parameter,value:el.value}:parameter)});authoring.persistDraft(session.id);},editorSettingSelect(el){const overlay=S.ui.overlay;if(!settingsActive(overlay))return;try{if(!settingsActive(overlay))return;editorPreferences.set(el.dataset.key,el.value);render();}catch(error){settingError(overlay,error);}},editorSettingNumber(el,event){const overlay=S.ui.overlay;if(!settingsActive(overlay))return;try{if(el.value==='')throw new Error(phrase('Enter a number'));const value=Number(el.value);if(!Number.isFinite(value))throw new Error(phrase('Enter a number'));const prefs=editorPreferences.get();if(!settingsActive(overlay))return;if(prefs[el.dataset.key]===value){overlay.error=null;return;}editorPreferences.set(el.dataset.key,value);if(settingsActive(overlay))overlay.error=null;if(event?.type!=='input')render();}catch(error){if(event?.type!=='input')settingError(overlay,error);}},editorTitle(el){try{authoring.rename(actionId(),el.value);}catch(error){toast(error.message,true);}},editorPrompt(el){EU.geniePrompt=el.value;},editorComment(el){commentInput(el);},editorDependency(el){EU.dependency=el.value;},editorPaletteSearch(el){EU.paletteQuery=el.value;document.querySelector('.editor-command-list').innerHTML=paletteItems();}};
export const EB={editorTabRenameBlur(el){/* DAT-146: the focus lost right after click (new tab rendering) canceled the editing; only true output */if(Date.now()-(EU.renameAt||0)<500){setTimeout(()=>{const i=document.querySelector('.authoring-tab-rename input');if(i){i.focus();i.select();}},0);return;}return commitTabRename(el.value);},editorSettingNumber(el,event){EI.editorSettingNumber(el,event);},editorCellTitle(el){mutateCells(session=>authoring.patchCell(session.id,el.dataset.cell,{title:el.value}));}};
function csv(value){return '"'+String(value??'').replaceAll('"','""')+'"';}
function download(name,content,type='text/plain'){const url=URL.createObjectURL(new Blob([content],{type})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export const ES={
 editorTabRenameSave(form){return commitTabRename(form.elements.name.value);},
 async editorForm(form){const o=S.ui.overlay,session=authoring.get(o.resourceId),fields=Object.fromEntries(new FormData(form));try{
  if(o.kind==='restoreVersion'){
   if(o.saving)return;
   o.saving=true;
   try{await restoreVersion(session,o.versionKey);}finally{o.saving=false;}
   if(S.ui.overlay===o)close();
   toast(phrase('Version restored'));
   if(EU.rightPanel==='versions'&&actionId()===session.id)await E.editorVersionsLoad();
   return;
  }
  if(o.kind==='deleteCell'){const result=authoring.commitCellDelete(o.intent);close();finishNotebookDelete(session.id,result);return;}
  if(o.kind==='rename'){await renameResource(session.id,fields.name);close();render();return;}
  if(o.kind==='addToDashboard'){if(o.saving||!o.dashboards)return;o.saving=true;o.error=null;renderOverlay();try{const row=resources.get(session.id),ref=row?.remote?.ref;if(!ref?.version||session.dirty)throw Error(t('sqlEditor.saveFirst'));const columns=resultColumns(session)?.length?resultColumns(session):await dashboardsApi.queryColumns(ref);if(!columns?.length)throw Error(t('sqlEditor.noColumns'));await addQueryToDashboard(fields.dashboard||null,{id:session.id,name:row.name,ref},columns);if(S.ui.overlay===o)close();toast(t('sqlEditor.addedToDashboard'));}catch(error){if(S.ui.overlay===o){o.saving=false;o.error=error.message;renderOverlay();}else toast(error.message,true);}return;}
  if(o.kind==='move'){resources.update(session.id,{folder:fields.folder});session.resource.folder=fields.folder;}
  if(o.kind==='trash'){
   const id=session.id,workspaceAsset=notebookRemote.isRemote(id)||fileRemote.isRemote(id),query=editorRemote.isRemote(id);
   if(workspaceAsset)await workspaceApi.trashItem(assetIdOf(id));
   else if(query)await editorRemote.trash(id);
   resources.trash(id);close();E.editorFinishClose(id);
   if(workspaceAsset||query)resources.forget(id);
   return;
  }
  if(o.kind==='unsaved'){
   if(o.saving)return;
   const ids=o.closeIds||[session.id];
   o.saving=true;
   try{
    for(const id of ids){
     if(S.ui.overlay!==o)return;
     if(authoring.get(id)?.dirty&&!await save(id,{quiet:true}))throw Error(phrase('Could not save all changes. All tabs remain open.'));
    }
    if(S.ui.overlay!==o)return;
    if(ids.some(id=>authoring.get(id)?.dirty))throw Error(phrase('Could not save all changes. All tabs remain open.'));
    close();finishCloseTabs(ids);
   }finally{o.saving=false;}
   return;
  }
  if(o.kind==='schedule'){authoring.assertEdit(session.id);const form=readScheduleForm(document.querySelector('[data-modal-root] form'),o.form||scheduleDefaults(session.resource));o.form=form;await querySchedules.create(session.id,form);o.items=querySchedules.list(session.id);toast(t('sqlEditor.scheduleCreated'));o.view='list';o.form=null;o.error=null;renderOverlay();focus('[data-a="editorScheduleNew"]');return;}
  if(o.kind==='parameter'){if(fields.title.length>128)throw new Error(qp.labelTooLong);if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(fields.name))throw new Error(qp.invalid);if(session.resource.type==='Query'&&editorRemote.isRemote(session.id)&&!scanParameters(session.resource.content).includes(fields.name))throw new Error(qp.rename);if(!PARAMETER_TYPES.some(([type])=>type===fields.type)&&!['Text','Number','Date and Time','Boolean'].includes(fields.type))throw new Error(qp.unknownType);if(session.resource.parameters.some(p=>p.id!==o.parameterId&&p.name===fields.name))throw new Error(phrase('This keyword already exists'));const previous=session.resource.parameters.find(p=>p.id===o.parameterId),parameter={...previous,...fields,id:o.parameterId||uid()};if(previous?.type!==fields.type&&parameter.column?.type!==contractTypeOf(fields.type))delete parameter.column;if(fields.value!=='')valueOf(parameter);const parameters=o.parameterId?session.resource.parameters.map(p=>p.id===o.parameterId?parameter:p):[...session.resource.parameters,parameter];authoring.patch(session.id,{parameters});authoring.persistDraft(session.id);}
  if(o.kind==='revert'){clearTimeout(saveTimers.get(session.id));authoring.discard(session.id);synchronizeResourceModels(session.id,authoring.cells(session.id));}
  if(o.kind==='keepDraft'){clearTimeout(saveTimers.get(session.id));authoring.adoptDraft(session.id,o.baseline);}
  if(o.kind==='export'){const value=session.resource;if(fields.format==='JSON')download(value.name+'.json',JSON.stringify(value,null,2),'application/json');else if(fields.format==='HTML')download(value.name+'.html',`<!doctype html><meta charset="utf-8"><title>${esc(value.name)}</title><h1>${esc(value.name)}</h1>${authoring.cells(session.id).map(cell=>`<pre>${esc(cell.content)}</pre>`).join('')}`,'text/html');else download(value.name+(value.type==='Query'?'.sql':({Python:'.py',SQL:'.sql',Markdown:'.md',JavaScript:'.js',JSON:'.json',YAML:'.yaml'}[value.language]||'.txt')),authoring.cells(session.id).map(cell=>cell.content).join('\n\n'));}
  close();render();
}catch(error){o.error=error.message;renderOverlay();if(o.kind==='deleteCell'&&S.ui.overlay===o)document.querySelector('[data-modal-root] [data-a="closeOverlay"]')?.focus();}},
 async editorComment(){const session=current();if(!session||EU.commentResource&&EU.commentResource!==session.id)return;const draft=EU.commentDraft,anchor=EU.commentAnchor;try{await notebookComments.add(session.id,{text:EU.commentDraft,cell:EU.commentCell||null,anchor:anchor||null});if(draft!==EU.commentDraft||anchor!==EU.commentAnchor||EU.commentResource!==session.id)return;EU.commentDraft='';EU.commentCell=undefined;EU.commentAnchor=null;EU.mention=null;EU.commentTab='open';renderOverlay();refreshCommentMarks(session.id);}catch(error){toast(error.message,true);}},
 async editorCommentSave(form){const session=current();try{await notebookComments.edit(session.id,form.dataset.id,EU.commentEdit?.text,form.dataset.reply||null);EU.commentEdit=null;renderOverlay();}catch(error){toast(error.message,true);}},
 async editorCommentReply(form){const session=current();try{const was=notebookComments.threads(session.id).find(value=>value.id===form.dataset.id);await notebookComments.reply(session.id,form.dataset.id,EU.replyDraft);if(was?.resolved&&!notebookComments.remote(session.id))await notebookComments.setResolved(session.id,form.dataset.id,false);EU.replyDraft='';EU.replyTo=null;renderOverlay();refreshCommentMarks(session.id);}catch(error){toast(error.message,true);}},

};
export function flushAuthoring(event){for(const id of EU.tabs){clearTimeout(saveTimers.get(id));try{const session=authoring.get(id);if(session?.dirty){if(session.resource.type==='Notebook'&&notebookRemote.isRemote(id)){authoring.persistDraft(id);if(event?.type!=='pagehide')void save(id,{quiet:true});}else if(session.resource.type==='Notebook')authoring.save(id,{version:false});else authoring.persistDraft(id);}}catch{}}}
window.addEventListener('pagehide',flushAuthoring);

// Keep the originating resource through synchronous nested commands and overlay focus restoration.
// Async handlers capture their session before their first await.
for(const handlers of [E,EI,EB,ES])for(const [name,handler]of Object.entries(handlers))handlers[name]=function(element,...args){const previous=actionResourceId,id=element?.closest?.('[data-resource-id]')?.dataset.resourceId||element?.dataset?.resourceId||S.ui.overlay?.resourceId||previous||focusedAuthoringId();actionResourceId=id;if(id)focusAuthoringPane(id);try{return handler.call(this,element,...args);}finally{actionResourceId=previous;}};

export function beginAuthoringCellDrag(element,event){const resourceId=element?.closest?.('.authoring-pane')?.dataset.resourceId,cellId=element?.dataset.cellDrag,session=authoring.get(resourceId);if(!session||session.resource.type!=='Notebook'||!authoring.cells(resourceId).some(cell=>cell.id===cellId)){event?.preventDefault();endAuthoringCellDrag();return false;}EU.draggingResourceId=resourceId;EU.draggingCell=cellId;focusAuthoringPane(resourceId);if(event?.dataTransfer){event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',cellId);}return true;}
export function canDropAuthoringCell(element){const id=element?.closest?.('.authoring-pane')?.dataset.resourceId;if(!id||id!==EU.draggingResourceId||!EU.draggingCell||element.dataset.cell===EU.draggingCell||authoring.get(id)?.resource.type!=='Notebook')return false;const cells=authoring.cells(id);return cells.some(cell=>cell.id===EU.draggingCell)&&cells.some(cell=>cell.id===element.dataset.cell);}
export function endAuthoringCellDrag(){EU.draggingCell=null;EU.draggingResourceId=null;document.querySelectorAll('.notebook-cell-row.drag-over').forEach(row=>row.classList.remove('drag-over'));}


// Menu navigation stays within the open branch; text entry keeps its own keys.
export function editorKeydown(event){
 const menu=S.ui.overlay;
 if(menu?.type==='editorMenu'&&['queryRoot','queryRun'].includes(menu.menu)){
  if((event.key==='Escape'||event.key==='ArrowLeft')&&menu.submenu){event.preventDefault();const previous=menu.submenu;menu.submenu=menu.submenuParents?.pop()||null;renderOverlay();const root=menu.submenu?'.editor-query-submenu':'.editor-query-menu-root';document.querySelector(root+' [data-value="submenu:'+previous+'"]')?.focus();return true;}
  if(event.key==='ArrowRight'&&event.target.dataset.value?.startsWith('submenu:')){event.preventDefault();E.editorCommand(event.target);return true;}
 }
 if(S.ui.route!=='editor'||!current()||S.ui.overlay)return false;
 const ctrl=event.ctrlKey||event.metaKey,key=event.key.toLowerCase();let command;
 if(ctrl&&event.altKey){if(key==='arrowleft')command='tabLeft';else if(key==='arrowright')command='tabRight';else if(key==='w')command='closeCurrent';else if(event.shiftKey&&key==='a')command='closeAll';else if(event.code==='Backslash')command=event.shiftKey?'splitVertical':'split';else if(key==='f'&&current().resource.type==='Query')command='replace';}
 else if(ctrl&&key==='e')command='tabRecent';
 else if(ctrl&&event.shiftKey&&key==='f'&&current().resource.type==='Query')command='format';
 if(!command)return false;event.preventDefault();E.editorCommand({dataset:{value:command}});return true;
}

const refreshedModels=new Map();let deferredAuthoringState=false;
function applyAuthoringAccess(id,session){
 const pane=document.querySelector('.authoring-pane[data-resource-id="'+CSS.escape(id)+'"]');if(!pane)return;
 const blocked=!session.canEdit||session.conflict;
 if(!session.canRun||session.conflict)for(const control of pane.querySelectorAll('[data-a="editorRun"],[data-a="editorRunAll"],[data-a="editorRunCell"]'))control.disabled=true;
 if(blocked){for(const control of pane.querySelectorAll('[data-a="editorSave"],[data-a="editorRun"],[data-a="editorRunAll"],[data-a="editorRunCell"],[data-a="editorSchedule"],[data-a="editorShare"],[data-a="editorGenerate"],[data-a="editorAddCell"],[data-a="editorDeleteCell"],[data-a="editorCollapseCell"],[data-a="editorAddParameter"],[data-a="editorEditParameter"],[data-a="editorDeleteParameter"],[data-menu="defaultLanguage"],[data-menu="fileLanguage"],[data-menu="cellLanguage"]'))control.disabled=true;
 for(const input of pane.querySelectorAll('input[data-in="editorParameter"],input[data-blur="editorCellTitle"]'))input.readOnly=true;
 for(const grip of pane.querySelectorAll('[draggable]'))grip.draggable=false;}
 if(session.refresh!==(refreshedModels.get(id)||0)){synchronizeResourceModels(id,authoring.cells(id));refreshedModels.set(id,session.refresh);}
}
window.addEventListener('local:state',()=>{
 if(authoring.writing()){if(!deferredAuthoringState){deferredAuthoringState=true;queueMicrotask(()=>{deferredAuthoringState=false;window.dispatchEvent(new CustomEvent('local:state'));});}return;}const invalid=[];
 for(const id of [...new Set([...EU.tabs,EU.activeId,EU.splitId].filter(Boolean))]){
  try{const session=authoring.open(id);if(!session)throw Error(phrase('This resource is unavailable.'));if(session.refresh!==(refreshedModels.get(id)||0)){synchronizeResourceModels(id,authoring.cells(id));refreshedModels.set(id,session.refresh);}}
  catch{invalid.push(id);clearTimeout(saveTimers.get(id));authoring.evict(id);disposeResourceEditors(id);refreshedModels.delete(id);}
 }
 if(invalid.length){EU.tabs=EU.tabs.filter(id=>!invalid.includes(id));if(invalid.includes(EU.activeId)){EU.activeId=null;S.ui.editorUnavailable=true;}if(invalid.includes(EU.splitId))EU.splitId=null;if(invalid.includes(EU.focusedId))EU.focusedId=EU.activeId;EU.clipboard=null;EU.commentDraft='';EU.dependency='';EU.geniePrompt='';if(invalid.includes(S.ui.overlay?.resourceId))S.ui.overlay=null;}
 if(S.ui.route==='editor')render();
});

// Editor comments and Schedule (services: services/notebook-collab.js and services/query-schedules.js); Share opens server permissions.
Object.assign(E,{
 editorMention(el){pickMention(el.dataset.value);},
 editorCommentTab(el){EU.commentTab=el.dataset.value==='resolved'?'resolved':'open';renderOverlay();},
 editorCommentStart(){const session=current(),cell=session?.activeCell||authoring.cells(session.id)[0]?.id||null;openCommentComposer(session.id,{cell});},
 editorCommentCancel(){EU.commentCell=undefined;EU.commentAnchor=null;EU.mention=null;EU.commentDraft='';renderOverlay();refreshCommentMarks(actionId());},
 editorCommentReplyOpen(el){if(EU.replyTo===el.dataset.id||EU.commentEdit)return;EU.replyTo=el.dataset.id;EU.replyDraft='';EU.commentMenu=null;renderOverlay();focus('.comment-reply-form textarea');},
 editorCommentMenu(el){const key=el.dataset.reply?el.dataset.id+':'+el.dataset.reply:el.dataset.id;EU.commentMenu=EU.commentMenu===key?null:key;renderOverlay();focus('[data-a="editorCommentMenu"][aria-expanded="true"]');},
 editorCommentEdit(el){const session=current(),thread=notebookComments.threads(session.id).find(value=>value.id===el.dataset.id),entry=el.dataset.reply?(thread?.replies||[]).find(value=>value.id===el.dataset.reply):thread;if(!entry)return;EU.commentEdit={id:el.dataset.id,reply:el.dataset.reply||null,text:entry.text};EU.commentMenu=null;renderOverlay();focus('.comment-edit textarea');},
 editorCommentEditCancel(){EU.commentEdit=null;renderOverlay();},
 async editorCommentLink(el){EU.commentMenu=null;renderOverlay();try{await navigator.clipboard.writeText(`${shareGrants.link(actionId())}&comment=${encodeURIComponent(el.dataset.id)}`);toast(phrase('Link copied'));}catch{toast(phrase('Could not copy the link'),true);}},
 editorCommentGenie(){const draft=EU.commentDraft||'';EU.commentDraft=(draft&&!/s$/.test(draft)?draft+' ':draft)+'@Tess Code ';renderOverlay();focus('.comment-composer textarea');},
 editorReplyCancel(){EU.replyTo=null;EU.replyDraft='';renderOverlay();},
 async editorCommentDelete(el){try{EU.commentMenu=null;await notebookComments.remove(actionId(),el.dataset.id,el.dataset.reply||null);renderOverlay();refreshCommentMarks(actionId());}catch(error){toast(error.message,true);}},
 editorScheduleNew(){const o=S.ui.overlay,session=current();o.view='form';o.form=queryScheduleDefaults(session.resource);o.error=null;renderOverlay();focus('#sched-name');},
 editorScheduleBack(){const o=S.ui.overlay;o.view='list';o.form=null;o.error=null;renderOverlay();focus('[data-a="editorScheduleNew"]');},
 async editorScheduleToggle(el){const o=S.ui.overlay;try{const id=actionId(),item=querySchedules.list(id).find(value=>value.id===el.dataset.id);await querySchedules.setEnabled(id,el.dataset.id,!item?.enabled);o.items=querySchedules.list(id);o.error=null;renderOverlay();}catch(error){S.ui.overlay.error=error.message;renderOverlay();}},
 async editorScheduleDelete(el){const o=S.ui.overlay;try{const id=actionId();await querySchedules.remove(id,el.dataset.id);o.items=querySchedules.list(id);o.error=null;renderOverlay();}catch(error){S.ui.overlay.error=error.message;renderOverlay();}},
 editorScheduleForm(el){const o=S.ui.overlay,form=el.closest('form');let next=readScheduleForm(form,o.form),op=el.dataset.op,value=el.dataset.value;
  if(op==='mode'){next.mode=value;next.computeOpen=false;}if(op==='advanced')next.advanced=!next.advanced;if(op==='computeToggle')next.computeOpen=!next.computeOpen;if(op==='compute'){next.compute=value;next.computeOpen=false;}
  if(op==='addNotify')next.notifications=[...next.notifications,{email:'',events:['On failure']}];if(op==='removeNotify')next.notifications=next.notifications.filter((_,i)=>i!==Number(value));
  if(op==='addParam')next.parameters=[...next.parameters,{key:'',value:''}];if(op==='removeParam')next.parameters=next.parameters.filter((_,i)=>i!==Number(value));
  o.form=next;renderOverlay();focus(op==='computeToggle'||op==='compute'?'.schedule-compute-button':op==='advanced'?'.schedule-advanced':op==='addNotify'?'[name="notify_email_'+(next.notifications.length-1)+'"]':op==='addParam'?'[name="param_key_'+(next.parameters.length-1)+'"]':'#sched-name');}
});
Object.assign(EI,{
 editorScheduleNotifyDest(el){const o=S.ui.overlay,next=readScheduleForm(el.closest('form'),o.form);o.form=next;renderOverlay();focus(`[name="notify_dest_${Number(el.dataset.index)}"]`);},
 editorScheduleCronUnit(el){const o=S.ui.overlay,next=readScheduleForm(el.closest('form'),o.form);o.form=next;renderOverlay();focus('[name="cronUnit"]');},
 editorScheduleShowCron(el){const o=S.ui.overlay,next=readScheduleForm(el.closest('form'),o.form);next.showCron=el.checked;o.form=next;renderOverlay();focus('[name="showCron"]');},
 editorReply(el){EU.replyDraft=el.value;const button=el.closest('form')?.querySelector('button.primary');if(button)button.disabled=!el.value.trim();},
 editorCommentEditText(el){if(EU.commentEdit)EU.commentEdit.text=el.value;}
});
bindCollab();
Object.assign(E,versionActions);Object.assign(EI,versionInputs);onRestoreDialog((el,key)=>dialog('restoreVersion',el,{versionKey:key}));
