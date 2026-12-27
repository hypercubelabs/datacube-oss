import {phrase} from '../core/i18n.js';
import {loadLineage,cancelLineage} from '../actions/lineage-real.js';
import {isMetricViewRoute,loadMetricView,cancelMetricView,flushMetricViewDrafts} from '../actions/metric-view.js';
import {isPipelineRoute,loadPipeline,cancelPipeline,flushPipelineDraft} from '../actions/pipeline.js';
import {loadIdentity,cancelIdentity} from '../actions/identity.js';
import {loadDeveloper,cancelDeveloper} from '../actions/developer.js';
import {loadQuiver,cancelQuiver} from '../actions/quiver-real.js';
import {loadWorkshop,cancelWorkshop} from '../actions/workshop-real.js';
import {loadVertex,cancelVertex} from '../actions/vertex-real.js';
import {loadMap,cancelMap} from '../actions/map-real.js';
import {loadSettingsReal,cancelSettingsReal,wantedSection} from '../actions/settings-real.js';
import {loadModels,cancelModels} from '../actions/models-live.js';
import {loadFeatures,cancelFeatures} from '../actions/features-live.js';
import {loadExperiments,cancelExperiments} from '../actions/experiments-live.js';
import {loadGateway,cancelGateway} from '../actions/ai-gateway-live.js';
import {loadAgents,cancelAgents} from '../actions/document-agents-live.js';
import {loadPlayground,cancelPlayground} from '../actions/playground-live.js';
import {loadVisualPrep,cancelVisualPrep} from '../actions/visual-data-prep.js';
import {loadMigrationProject,cancelMigrationProject} from '../actions/migration-project.js';
import {loadHostedApps,cancelHostedApps} from '../actions/hosted-apps.js';
import {loadIngestion,cancelIngestion} from '../actions/ingestion.js';
import {loadAlerts,cancelAlerts} from '../actions/alerts.js';
import {loadGenieAgents,cancelGenieAgents} from '../actions/genie-agents.js';
import {loadOne,cancelOne} from '../actions/genie-one.js';
import {loadLakebase,cancelLakebase} from '../actions/lakebase.js';
import {loadMarketplace,cancelMarketplace} from '../actions/marketplace.js';
import {loadDiscover,cancelDiscover} from '../actions/discover.js';
import {cancelAiSearch} from '../actions/compute-ai-search.js';
import {loadQueryHistory,cancelQueryHistory} from '../actions/query-history.js';
import {loadDashboards,cancelDashboards,flushDashboardDraft} from '../actions/dashboards.js';
import {loadQueries,cancelQueries} from '../actions/queries.js';
import {loadQuerySnippets,cancelQuerySnippets} from '../actions/query-snippets.js';
import {loadIdeas,cancelIdeas} from '../actions/ideas.js';
import {loadDataQualityPage,cancelDataQuality} from '../actions/data-quality.js';
import '../styles/index.css';
import {S,store} from '../core/store.js';
import {parseRoute,oneRedirect} from '../core/routes.js';
import {routeRedirect} from '../core/route-redirects.js';
import {render} from '../shell/render.js';
import {tessChatReady} from '../actions/tess-chat.js';
import {loadHome,cancelHome} from '../actions/actions.js';
import {loadWorkspace,cancelWorkspace} from '../actions/workspace.js';
import {loadSearch,cancelSearch,resetHomeSearch} from '../actions/global-search.js';
import {C} from '../actions/catalog.js';
import {loadDc,cancelDc} from '../actions/data-classification.js';
import {loadJobs,cancelJobs} from '../actions/jobs.js';
import {loadJobDetail,cancelJobDetail,flushJobDetailDraft} from '../actions/job-details.js';
import {loadCompute,cancelCompute} from '../actions/compute.js';
import {loadRecents,cancelRecents} from '../actions/recents.js';
import {editorRemote} from '../services/editor-remote.js';
import {sqlEditorTarget,reopenSaved} from '../services/sql-editor-reopen.js';
import {notebookRemote} from '../services/notebooks-api.js';
import {fileRemote} from '../services/files-api.js';
import {resources} from '../services/resources.js';
import {EU} from '../core/editor-state.js';
import {enabledRoute} from '../core/capabilities.js';
import {activityApi} from '../services/activity-api.js';
import {loadOntology,loadExplorer,loadObjectPage,cancelOntology} from '../actions/ontology.js';
import {loadActionsPage,cancelActions} from '../actions/action-queue.js';
import {loadAutomatePage,cancelAutomate} from '../actions/automate.js';
import {loadStudioPage,cancelStudio} from '../actions/agent-studio-real.js';
import {loadApprovalsPage,cancelApprovals} from '../actions/approvals.js';
import {computeInfo} from '../services/compute-api.js';
import {frontVersion} from '../services/front-version.js';
import {loadRuns,cancelRuns} from '../actions/runs.js';
import {prepareEditorRoute,prepareSqlEditorRoute,flushAuthoring,loadEditorPanel} from '../actions/editor.js';
import './adapters.js';
import '../actions/events.js';
import '../actions/workspace-drag.js';
S.ui.catalog||=C.catalogState();
S.ui.homeMode='Ask';
{const saved=store.get().preferences?.homeCategory;if(['Suggested','Favorites','Popular',"What's new"].includes(saved))S.ui.homeCategory=saved;}
let editorToken=0;
const describe=error=>`${error.status?error.status+' · ':''}${error.code?error.code+' · ':''}${error.message||phrase('The operation was not confirmed.')}`;
// New query is already born saved on the server (editorRemote.create), as in the reference; if the server refuses, the local draft of before is left.
function createQuery(token,{context=null,sql=''}={}){
 EU.activeId=null;EU.focusedId=null;EU.splitId=null;EU.context='SQL Editor';S.ui.sqlEditorEntry={status:'loading'};
 const go=id=>{if(token===editorToken&&S.ui.route==='editor')location.replace('#/editor?id='+encodeURIComponent(id));};
 editorRemote.create({context,sql}).then(go,()=>go(editorRemote.draft({context,sql})));
}
// SQL Editor without query on route: reopen the last open query, as in reference (sqlEditorTarget); only creates another when there is nothing to reopen.
function reopenSqlEditor(token){
 const go=id=>location.replace('#/editor?id='+encodeURIComponent(id)),fresh=()=>createQuery(token),current=()=>token===editorToken&&S.ui.route==='editor';
 const target=sqlEditorTarget({activeId:EU.activeId,saved:store.get().preferences?.sqlEditorActiveId,tabs:EU.tabs,isQuery:id=>editorRemote.isRemote(id)});
 if(target.open){go(target.open);return;}
 if(!target.fetch){fresh();return;}
 EU.activeId=null;EU.focusedId=null;EU.splitId=null;EU.context='SQL Editor';S.ui.sqlEditorEntry={status:'loading'};
 reopenSaved(target.fetch,id=>editorRemote.open(id)).then(result=>{if(current())result==='open'?go(target.fetch):fresh();},error=>{if(!current())return;S.ui.sqlEditorEntry={status:'unavailable',message:describe(error)};render();});
}
// Queries open from the server: the working copy is fetched once, then the original editor takes over.
function prepareRemoteEditor(parsed){
 const p=parsed.params,token=++editorToken,sql=parsed.route==='sql-editor';
  if(p.new==='1'){createQuery(token,{context:p.catalog&&p.schema?{catalog:p.catalog,schema:p.schema}:null,sql:typeof p.sql==='string'?p.sql.slice(0,2000):''});return;}
 if(sql&&p.id===undefined){reopenSqlEditor(token);return;}
 const id=p.id;
 if(id===undefined){prepareEditorRoute(id);return;}
 const cached=resources.get(id)?.remote;
 if(cached?.queryId===id||cached?.notebookId&&id==='nb-'+cached.notebookId||cached?.fileId&&id==='file-'+cached.fileId){
  if(cached.queryId&&cached.version)void activityApi.record('query',cached.queryId);
  else if(cached.notebookId)void activityApi.record('notebook',cached.notebookId);
  else if(cached.fileId)void activityApi.record('file',cached.fileId);
  if(sql)prepareSqlEditorRoute(id);else prepareEditorRoute(id);return;
 }
 EU.activeId=null;EU.focusedId=null;EU.splitId=null;EU.context='SQL Editor';S.ui.sqlEditorEntry={status:'loading'};
 (id.startsWith('nb-')?notebookRemote.open(id):id.startsWith('file-')?fileRemote.open(id):editorRemote.open(id)).then(()=>{if(token!==editorToken||S.ui.route!=='editor')return;void activityApi.record(id.startsWith('nb-')?'notebook':id.startsWith('file-')?'file':'query',id.startsWith('nb-')?id.slice(3):id.startsWith('file-')?id.slice(5):id);prepareEditorRoute(id);render();},error=>{if(token!==editorToken||S.ui.route!=='editor')return;EU.activeId=null;S.ui.sqlEditorEntry={status:'unavailable',message:describe(error)};render();});
}
function routeInner(){if(frontVersion.reloadIfStale())return;{const moved=oneRedirect(location.hash)||routeRedirect(location.hash);if(moved)history.replaceState(null,'',moved);}computeInfo.refresh().then(changed=>{if(changed)render();});flushMetricViewDrafts();flushPipelineDraft();flushDashboardDraft();cancelQuerySnippets();cancelIdeas();flushAuthoring();cancelJobDetail();cancelCompute();cancelAiSearch();cancelSearch();cancelQueryHistory();const parsed=parseRoute();if(parsed.route==='home'&&S.ui.route!=='home')resetHomeSearch();if(!['lineage','workflow-lineage'].includes(parsed.route))cancelLineage();if(parsed.route!=='tess')cancelOne();if(parsed.route!=='lakebase')cancelLakebase();S.ui.route=parsed.route==='sql-editor'?'editor':parsed.route;S.ui.params=parsed.params;if(S.ui.route==='workspace'){EU.activeId=null;EU.focusedId=null;EU.splitId=null;}if(S.ui.route!=='catalog'||!isMetricViewRoute(parsed.params))cancelMetricView();if(S.ui.route!=='jobs-and-pipelines'||!isPipelineRoute(parsed.params))cancelPipeline();if(S.ui.route!=='editor')document.documentElement.dataset.hideNavigation='false';if(parsed.route!=='settings'){cancelIdentity();cancelDeveloper();cancelSettingsReal();};if(parsed.route!=='models')cancelModels();if(parsed.route!=='features')cancelFeatures();if(parsed.route!=='experiments')cancelExperiments();if(parsed.route!=='ai-gateway')cancelGateway();if(parsed.route!=='agents')cancelAgents();if(parsed.route!=='playground')cancelPlayground();if(parsed.route!=='visual-data-prep')cancelVisualPrep();if(parsed.route!=='migration-project')cancelMigrationProject();if(parsed.route!=='apps')cancelHostedApps();if(parsed.route!=='data-ingestion')cancelIngestion();if(parsed.route!=='alerts')cancelAlerts();if(parsed.route!=='genie-agents')cancelGenieAgents();if(parsed.route!=='dashboards')cancelDashboards();if(parsed.route!=='queries')cancelQueries();if(parsed.route!=='discover')cancelDiscover();if(parsed.route!=='marketplace')cancelMarketplace();if(parsed.route!=='home')cancelHome();if(parsed.route!=='workspace')cancelWorkspace();if(parsed.route!=='recents')cancelRecents();if(parsed.route!=='catalog')C.cancelCatalog();if(parsed.route!=='governance/data-quality-monitoring')cancelDataQuality();if(parsed.route!=='data-classification')cancelDc();if(parsed.route!=='jobs-and-pipelines')cancelJobs();if(parsed.route!=='runs')cancelRuns();if(parsed.route!=='actions')cancelActions();if(parsed.route!=='automate')cancelAutomate();if(parsed.route!=='agent-studio')cancelStudio();if(parsed.route!=='approvals')cancelApprovals();if(parsed.route!=='quiver')cancelQuiver();if(parsed.route!=='workshop')cancelWorkshop();if(parsed.route!=='vertex')cancelVertex();if(parsed.route!=='map')cancelMap();if(!['ontology','explorer','object'].includes(parsed.route))cancelOntology();S.ui.mobileNav=false;S.ui.overlay=null;if(parsed.route==='sql-editor'||S.ui.route==='editor')prepareRemoteEditor(parsed);if(S.ui.route==='editor')loadEditorPanel();if(S.ui.route==='workspace'&&innerWidth<=900)S.ui.workspace.panel=false;if(!enabledRoute(parsed.route))render();else if(S.ui.route==='settings'){if(wantedSection()==='workspace-identity-and-access'){cancelSettingsReal();cancelDeveloper();loadIdentity();}else if(wantedSection()==='developer'){cancelSettingsReal();cancelIdentity();loadDeveloper();}else{cancelIdentity();cancelDeveloper();loadSettingsReal();}}else if(S.ui.route==='workspace')loadWorkspace();else if(S.ui.route==='discover')loadDiscover();else if(S.ui.route==='marketplace')loadMarketplace();else if(S.ui.route==='recents')loadRecents({enter:true});else if(S.ui.route==='catalog'){if(isMetricViewRoute(S.ui.params)){C.cancelCatalog();loadMetricView();}else C.loadCatalog();}else if(S.ui.route==='governance/data-quality-monitoring')loadDataQualityPage();else if(S.ui.route==='data-classification')loadDc();else if(S.ui.route==='search')loadSearch();else if(S.ui.route==='jobs-and-pipelines'){if(isPipelineRoute(parsed.params)){cancelJobs();loadPipeline();}else if(parsed.params.create==='ingestion'){cancelJobs();render();}else if(parsed.params.id||parsed.params.create==='job'){cancelJobs();loadJobDetail();}else loadJobs({enter:true});}else if(S.ui.route==='runs')loadRuns({enter:true});else if(S.ui.route==='actions')loadActionsPage();else if(S.ui.route==='automate')loadAutomatePage();else if(S.ui.route==='agent-studio')loadStudioPage();else if(S.ui.route==='approvals')loadApprovalsPage();else if(['lineage','workflow-lineage'].includes(S.ui.route))loadLineage();else if(S.ui.route==='ontology')loadOntology();else if(S.ui.route==='quiver')loadQuiver();else if(S.ui.route==='workshop')loadWorkshop();else if(S.ui.route==='vertex')loadVertex();else if(S.ui.route==='map')loadMap();else if(S.ui.route==='explorer')loadExplorer();else if(S.ui.route==='object')loadObjectPage();else if(S.ui.route==='compute')loadCompute();else if(S.ui.route==='query-history')loadQueryHistory({enter:true});else if(S.ui.route==='query-snippets')loadQuerySnippets();else if(S.ui.route==='ideas')loadIdeas();else if(S.ui.route==='queries')loadQueries({enter:true});else if(S.ui.route==='dashboards')loadDashboards({enter:true});else if(S.ui.route==='genie-agents')loadGenieAgents({enter:true});else if(S.ui.route==='models')loadModels();else if(S.ui.route==='features')loadFeatures();else if(S.ui.route==='experiments')loadExperiments();else if(S.ui.route==='ai-gateway')loadGateway();else if(S.ui.route==='agents')loadAgents({enter:true});else if(S.ui.route==='playground')loadPlayground({enter:true});else if(S.ui.route==='visual-data-prep')loadVisualPrep({enter:true});else if(S.ui.route==='migration-project')loadMigrationProject();else if(S.ui.route==='apps')loadHostedApps();else if(S.ui.route==='lakebase')loadLakebase();else if(S.ui.route==='data-ingestion')loadIngestion({enter:true});else if(S.ui.route==='alerts')loadAlerts({enter:true});else if(S.ui.route==='tess')loadOne({enter:true});else{render();if(S.ui.route==='home')loadHome();}}
// A route change must always end in a page of that route: if a loader throws or a render was skipped, draw it anyway.
function route(){
 try{routeInner();}catch(error){console.error(error);try{render();}catch(renderError){console.error(renderError);}}
 queueMicrotask(()=>{const main=document.querySelector('#main-content');if(main&&main.dataset.keep!=='page:'+S.ui.route){try{render();}catch(error){console.error(error);}}});
}
window.addEventListener('hashchange',route);
// Budget Notice Link (e-mail): Open Account Console in Usage › Budgets.
const accountLink=()=>{if(/^#\/home\?.*account=/.test(location.hash))void import('../actions/account-demo.js').then(m=>m.openAccountFromLink());};
window.addEventListener('hashchange',accountLink);
window.addEventListener('pagehide',flushJobDetailDraft);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>render());
try{route();}finally{tessChatReady();accountLink();}
