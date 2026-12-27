import {LGRA,LGRI} from './lineage-real.js';
import {SSA,SSI,SSS} from './semantic-search.js';
import {LIFECYCLE_ACTIONS} from './resource-lifecycle-menu.js';
import {ACA,ACI} from './account-demo.js';
import {PCA,PCI} from './platform-config.js';
import {PA,PI,PS} from './profile-local.js';
import {DXA,DXI,DXS} from './dx.js';
import {MV,MVI,MVS,startMetricViewCreate} from './metric-view.js';
import {EXPERIMENT_RESOURCE_TYPE} from '../services/experiments.js';
import {PL,PLI,PLS} from './pipeline.js';
import {PIPELINE_TYPES} from '../services/pipelines.js';
import {settingsService} from '../services/settings.js';
import {STA} from './settings.js';
import {SVA,SVI} from './serving-real.js';
import {VPA,VPI,openVisualPrep,createVisualPrep} from './visual-data-prep.js';
import {MGA,MGI} from './migration-project.js';
import {HOSTED_A,HOSTED_IN} from './hosted-apps.js';
import {customConnectorSubmits} from './custom-connector.js';
import {aiUsageSubmits} from './ai-usage.js';
import {IGA,IGI} from './ingestion.js';
import {IOSA,IOSI} from './ingestion-object-storage.js';
import {RUA,RUI} from './runs.js';
import {ALA,ALI,ALS,openAlert,createAlert,closeAlertsOverlay} from './alerts.js';
import {GNA,GNI,GNS,closeGenieAgentsOverlay,openGenieAgent,newGenieAgent} from './genie-agents.js';
import {ONA,ONI,ONS} from './genie-one.js';
import {OTA,OTI,OTS} from './ontology.js';
import {OSECA,OSECI} from './ontology-security.js';
import {ORA,ORI} from './ontology-rich.js';
import {TSPA,TSPS} from './time-series.js';
import {OVRA,OVRI,OVRS} from './object-view-real.js';
import {OIFA,OIFI} from './ontology-interfaces.js';
import {OSA} from './ontology-sources.js';
import {OFA,OFI} from './ontology-functions.js';
import {AQA,AQI} from './action-queue.js';
import {AUTOA,AUTOI} from './automate.js';
import {AGSA,AGSI} from './agent-studio-real.js';
import {logicActions as LOGRA,logicInputs as LOGRI} from './logic-real.js';
import {EVA,EVI} from './evaluations-real.js';
import {APPRA,APPRI} from './approvals.js';
import {BRA,BRI} from './ontology-branches.js';
import {SGA,SGI} from './ontology-suggest.js';
import {AUA} from './action-author.js';
import {AURA} from './action-rules-author.js';
import {APRA} from './action-propose.js';
import {LBA,LBI,LBS} from './lakebase.js';
import {DBA,DBI,DBS,closeDashboardsOverlay,openDashboard,createDashboard} from './dashboards.js';
import {Q,QI,QS,closeQueriesOverlay} from './queries.js';
import {PM,PMI,PMS,closeItemShare} from './permissions.js';
import {QT,QTI,QTS,closeQueryTags} from './query-tags.js';
import {SN,SNI,SNS,closeQuerySnippetOverlay} from './query-snippets.js';
import {IDEA_A,IDEA_IN,IDEA_S} from './ideas.js';
import {DQA,DQI,DQS} from './data-quality.js';
import {MP,MPI,MPS,closeMarketplaceOverlay} from './marketplace.js';
import {D,DI,DS,closeDiscoverOverlay} from './discover.js';
import {AI,AII,AIS,closeAiSearchOverlay} from './compute-ai-search.js';
import {WP,WPI,closeWarehousePermissions} from './warehouse-permissions.js';
import {QH,QHI,QHS,closeHistoryOverlay} from './query-history.js';
import {S,store} from '../core/store.js';
import {focus} from '../core/utils.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {homeService} from '../services/home.js';
import {presentRead} from '../shell/loading.js';
import {toast} from '../ui/toast.js';
import {JA,JI} from './jobs.js';
import {JD,JDI,JDS} from './job-details.js';
import {CPA,CPI} from './compute.js';
import {CSP,CSPI,CSPS,closeServerlessOverlay} from './compute-serverless.js';
import {CW,CWI,CWS,closeWarehouseOverlay} from './compute-warehouses.js';
import {IDA,IDI,IDS,closeIdentityDialog} from './identity.js';
import {DVA,DVS} from './developer.js';
import {MKA,MKS} from './markings.js';
import {CKA,CKS} from './checkpoints.js';
import {QRA,QRI} from './quiver-real.js';
import {WRA,WRI} from './workshop-real.js';
import {VRA,VRI} from './vertex-real.js';
import {MAPRA,MAPRI} from './map-real.js';
import {SRA,SRI,SRS} from './settings-real.js';
import {NA,NI} from './notify.js';
import {CDA,CDS} from './catalog-drops.js';
import {TEA,TEI,TES} from './tess-editor.js';
import {TRA} from './tess-routing.js';
import {NTA,NTI,NTS} from './notebook-tess.js';
import {TCA,TCS} from './tess-catalog.js';
import {THA,THI,THS,tessDrawerSend} from './tess-home.js';
import {TCHA,TCHI,TCHS} from './tess-chat.js';
import {W,WI,WS} from './workspace.js';
import {WM,WMI,WMS} from './workspace-more.js';
import {E,EI,ES,createAuthoring,openAuthoring} from './editor.js';
import {resources} from '../services/resources.js';
import {workspaceView} from '../services/workspace-view.js';
import {R,RI,RS} from './recents.js';
import {CA,CI,CS} from './catalog.js';
import {DCA,DCI,dcClose} from './data-classification.js';
import {VA,VI,VS} from './volumes.js';
import {DBC,DBCI,DBCS} from './db-connector.js';
import {CCA,CCI,CCS} from './catalog-connections.js';
import {SMA} from './schema-models.js';
import {CSEA,CSEI,CSES} from './catalog-secrets.js';
import {CSKA,CSKI,CSKS} from './catalog-skills.js';
import {CSVA} from './catalog-services.js';
import {GFA,GFI,GFS} from './git-folders.js';
import {BNA,BNI,BNS} from './bundles.js';
import {CMA} from './catalog-metastore.js';
import {G,GI,GS,closeGlobalSearch,homeInlineInput,openHomeSearchFull} from './global-search.js';
import {APA,API,APS} from './apps.js';
import {GC} from './governance-core.js';
import {GT,GTI,GTS} from './governed-tags.js';
import {TAA,TAI,TAS} from './tag-automations.js';
import {PA as POLA,PI as POLI,PS as POLS} from './policies.js';
import {FA,FI,FS} from './functions.js';
import {FCA,FCI} from './function-chooser.js';
import {TGA,TGI,TGS} from './table-governance.js';
let homeRequest,homeSelection;
export function cancelHome(){homeRequest?.abort();homeRequest=null;}
async function readHome(read){
 cancelHome();const controller=homeRequest=new AbortController();
 const current=()=>homeRequest===controller&&S.ui.route==='home';
 S.ui.homeStatus='loading';S.ui.homeError=null;render();
 try{const items=await presentRead(()=>read(controller.signal),{signal:controller.signal,isCurrent:current});if(!current())return;S.ui.homeItems=items;S.ui.homeStatus='success';}
 catch(error){if(controller.signal.aborted||!current()||error.name==='AbortError')return;S.ui.homeStatus='error';S.ui.homeError=error.message;}
 if(current())render();
}
export function loadHome(){const category=S.ui.homeCategory;homeSelection={category};return readHome(signal=>homeService.list(category,{signal}));}
window.addEventListener('local:state',()=>{if(S.ui.route!=='home')return;if(homeSelection?.query!==undefined){const query=homeSelection.query;return readHome(signal=>homeService.search(query,{signal}));}return loadHome();});
export const A={...IDEA_A,...LOGRA,...LGRA,...LIFECYCLE_ACTIONS,...ACA,...PCA,...EVA,...SSA,...DCA,...GC,...GT,...TAA,...POLA,...FA,...FCA,...TGA,...DXA,...PA,...MV,...PL,...MGA,...HOSTED_A,
  ...ORA,...OIFA,...OSA,...TSPA,...OVRA,
  ...TRA,...AUTOA,...AGSA,...APPRA,...BRA,...SGA,...DQA,...APA,...STA,...W,...WM,...E,...R,...CA,...VA,...DBC,...CCA,...SMA,...CSEA,...CSKA,...CSVA,...GFA,...BNA,...CMA,...G,...JA,...JD,...CPA,...QH,...CW,...TCA,...THA,...TCHA,...IDA,...DVA,...MKA,...CKA,...QRA,...WRA,...VRA,...MAPRA,...SRA,...CDA,...NA,...TEA,...NTA,...CSP,...WP,...AI,...D,...MP,...SN,...QT,...Q,...PM,...DBA,...GNA,...ONA,...OTA,...OSECA,...OFA,...AQA,...LBA,...ALA,...IGA,...IOSA,...VPA,...SVA,...RUA,...AUA,...AURA,...APRA,
  skip(){focus('#main-content');},
  toggleNav(){if(S.ui.route==='tess'&&innerWidth>=768){S.ui.tessMainNav=!S.ui.tessMainNav;render();return;}if(innerWidth<768)S.ui.mobileNav=!S.ui.mobileNav;else store.preference('collapsed',!store.get().preferences.collapsed);render();},
  closeNav(){S.ui.mobileNav=false;render();focus('[data-focus="toggleNav"]');},
  navGroup(el){store.update(data=>data.preferences.groups[el.dataset.value]=!data.preferences.groups[el.dataset.value]);render();},
  menu(el){const type=el.dataset.menu;if(S.ui.overlay?.type===type){this.closeOverlay();return;}openOverlay(type,el);renderOverlay();},
  closeOverlay(options){if(S.ui.overlay?.type?.startsWith('dc'))return dcClose(options||{});if(S.ui.overlay?.type==='identityDialog')return closeIdentityDialog(options||{});if(S.ui.overlay?.type==='itemShare')return closeItemShare(options||{});if(S.ui.overlay?.type?.startsWith('profileLocal'))return PA.profileLocalClose(options);if(S.ui.overlay?.type?.startsWith('alerts'))return closeAlertsOverlay(options||{});if(S.ui.overlay?.type?.startsWith('genieAgents'))return closeGenieAgentsOverlay(options||{});if(S.ui.overlay?.type?.startsWith('dashboards'))return closeDashboardsOverlay(options||{});if(S.ui.overlay?.type?.startsWith('queries'))return closeQueriesOverlay(options||{});if(S.ui.overlay?.type==='queryTags')return closeQueryTags(options||{});if(S.ui.overlay?.type?.startsWith('snippet'))return closeQuerySnippetOverlay(options||{});if(['marketplaceDetail','marketplaceAccess'].includes(S.ui.overlay?.type))return closeMarketplaceOverlay(options||{});if(S.ui.overlay?.type?.startsWith('discover'))return closeDiscoverOverlay(options||{});if(S.ui.overlay?.type?.startsWith('computeAi')||S.ui.overlay?.aiParent)return closeAiSearchOverlay(options||{});if(S.ui.overlay?.type==='warehousePermissions')return closeWarehousePermissions(options||{});if(S.ui.overlay?.type?.startsWith('history'))return closeHistoryOverlay(options||{});if(['computeActions','computePageSize','computePermissions'].includes(S.ui.overlay?.type))return closeServerlessOverlay(options||{});if(['computeWarehouseForm','computeWarehousePicker','computeWarehouseActions','computeWarehouseDelete','computeMonitorOptions','computeMonitorCalendar','computeMonitorPresets'].includes(S.ui.overlay?.type))return closeWarehouseOverlay(options||{});if(['jobsPicker','jobsCreate','jobsRunColumns','jobsRunActions'].includes(S.ui.overlay?.type))return JA.jobsCloseMenu(options||{});if(S.ui.overlay?.type==='search')return closeGlobalSearch(options||{});const recentsFilter=S.ui.route==='recents'&&['recentsTypes','recentsPeriod'].includes(S.ui.overlay?.type);const opener=closeOverlay();if(recentsFilter)render();else renderOverlay();if(!recentsFilter||options?.restoreFocus!==false)focus(opener);},
  homeMode(el){homeSelection=null;S.ui.homeMode=el.dataset.value;S.ui.homeQuery='';store.preference('homeMode',el.dataset.value);render();focus('#home-query');},
  homeCategory(el){S.ui.homeCategory=el.dataset.value;store.preference('homeCategory',el.dataset.value);loadHome();},
  retryHome(){loadHome();},
  dismissBanner(){homeService.dismissBanner();render();},
  async feedback(el){try{await homeService.feedback(el.dataset.id,el.dataset.value);}catch(error){toast(error.message,true);}render();},
  genie(el){openOverlay('genie',el);renderOverlay();focus('#genie-query');},
  openHomeResource(el,event){event?.preventDefault();location.hash=homeService.open(el.dataset.id);},
  openResource(el,event){if(el.dataset.id?.startsWith('metric_')){event?.preventDefault();location.hash='#/catalog?metric='+encodeURIComponent(el.dataset.id);return;}const resource=workspaceView.require(el.dataset.id);if(resource.type===EXPERIMENT_RESOURCE_TYPE&&resource.isManaged){event?.preventDefault();location.hash='#/experiments?id='+encodeURIComponent(resource.id);return;}if(PIPELINE_TYPES.has(resource.type)){event?.preventDefault();location.hash='#/jobs-and-pipelines?pipeline='+encodeURIComponent(resource.id);return;}if(resource?.type==='Visual data prep'){event?.preventDefault();openVisualPrep(resource.id);return;}if(resource?.type==='Migration Project'){event?.preventDefault();location.hash='#/migration-project?project='+encodeURIComponent(resource.id);return;}if(['Alert','Legacy Alert'].includes(resource?.type)){event?.preventDefault();openAlert(resource.id);return;}if(resource?.type==='Tess Agent'){event?.preventDefault();openGenieAgent(resource.id);return;}if(resource?.type==='Dashboard'){event?.preventDefault();openDashboard(resource.id);return;}if(resource&&['Query','Notebook','File','Markdown'].includes(resource.type)){event.preventDefault();openAuthoring(resource.id);}else if(workspaceView.snapshot().preferencesEditable)store.visit(el.dataset.id);},
  settings(){A.closeOverlay();location.hash='#/settings?section=profile';},
  theme(el){settingsService.set('theme',el.dataset.value);A.closeOverlay();},
  newResource(el){if(el.dataset.value==='Notebook'){A.closeOverlay();createAuthoring('Notebook');return;}if(el.dataset.value==='Query'){A.closeOverlay();location.hash='#/sql-editor?new=1';return;}if(el.dataset.value==='Metric view'){A.closeOverlay();startMetricViewCreate(el);return;}if(el.dataset.value==='Experiment'){A.closeOverlay();location.hash='#/experiments?new=1';return;}if(el.dataset.value==='Model'){A.closeOverlay();location.hash='#/models?new=1';return;}if(el.dataset.value==='Visual data prep'){A.closeOverlay();return createVisualPrep();}if(el.dataset.value==='Migration Project'){A.closeOverlay({restoreFocus:false});openOverlay('migrationNew',null);S.ui.overlay.name='Migration Project';renderOverlay();focus('.mgn input[name=name]');return;}if(el.dataset.value==='Datacube Database'){A.closeOverlay();location.hash='#/lakebase?new=1';return;}if(el.dataset.value==='App'){A.closeOverlay();location.hash='#/apps/create';return;}if(el.dataset.value==='Add or upload data'){A.closeOverlay();location.hash='#/data-ingestion';return;}if(el.dataset.value==='Alert'){A.closeOverlay();return createAlert();}if(el.dataset.value==='Tess Agent'){A.closeOverlay();return newGenieAgent(el);}if(el.dataset.value==='Dashboard'){A.closeOverlay();createDashboard();return;}if(['Job','ETL pipeline'].includes(el.dataset.value)){A.closeOverlay();location.hash='#/jobs-and-pipelines?create='+encodeURIComponent(el.dataset.value==='Job'?'job':'etl');return;}if(['Query','Notebook','File','Markdown'].includes(el.dataset.value)){A.closeOverlay();createAuthoring(el.dataset.value);return;}},
  newUnavailable(el){const opener=S.ui.overlay?.opener;openOverlay('newInfo',el);S.ui.overlay.item=el.dataset.value;S.ui.overlay.opener=opener||S.ui.overlay.opener;renderOverlay();},
  switchApp(el){if(el.dataset.value==='Tess'){A.closeOverlay({restoreFocus:false});location.hash='#/tess';return;}if(el.dataset.value==='Warehouse'){A.closeOverlay();location.hash='#/home';return;}if(el.dataset.value==='Datacube Database Postgres'){A.closeOverlay();location.hash='#/lakebase';return;}if(el.dataset.value==='Apps'){A.closeOverlay();location.hash='#/apps';return;}const opener=S.ui.overlay?.opener;openOverlay('appsInfo',el);S.ui.overlay.app=el.dataset.value;S.ui.overlay.opener=opener||S.ui.overlay.opener;renderOverlay();},
};
export const IN={...CSKI,...IDEA_IN,...LOGRI,...LGRI,...ACI,...PCI,...EVI,...AUTOI,...AGSI,...APPRI,...BRI,...SGI,...SSI,...OVRI,...ORI,...OIFI,...DQI,...DCI,...GTI,...TAI,...POLI,...FI,...FCI,...TGI,...THI,...TCHI,...DXI,...API,...PI,...MVI,...PLI,...WI,...WMI,...EI,...RI,...CI,...VI,...DBCI,...CCI,...CSEI,...GFI,...BNI,...GI,...JI,...JDI,...CPI,...QHI,...CWI,...IDI,...QRI,...WRI,...VRI,...MAPRI,...SRI,...NI,...TEI,...NTI,...CSPI,...WPI,...AII,...DI,...MPI,...SNI,...QTI,...QI,...PMI,...DBI,...GNI,...ONI,...OTI,...OSECI,...OFI,...AQI,...LBI,...ALI,...IGI,...IOSI,...VPI,...MGI,...HOSTED_IN,...SVI,...RUI,homeQuery(el){S.ui.homeQuery=el.value;if(S.ui.homeMode==='Search')homeInlineInput();},genieQuery(el){S.ui.genieQuery=el.value;}};
export const SUBMIT={...CSKS,...customConnectorSubmits,...aiUsageSubmits,...IDEA_S,...SSS,...DQS,...GTS,...TAS,...POLS,...FS,...TGS,...THS,...TCHS,...CDS,...DXS,...OTS,...TSPS,...OVRS,...APS,...PS,...MVS,...PLS,...WS,...WMS,...ES,...RS,...CS,...VS,...DBCS,...CCS,...CSES,...GFS,...BNS,...GS,...JDS,...QHS,...CWS,...TCS,...IDS,...DVS,...MKS,...CKS,...SRS,...TES,...NTS,...CSPS,...AIS,...DS,...MPS,...SNS,...QTS,...QS,...PMS,...DBS,...GNS,...ONS,...LBS,...ALS,async homeSearch(){const text=S.ui.homeQuery.trim();if(S.ui.homeMode==='Ask'){if(!text)return A.openOne();S.ui.homeQuery='';location.hash='#/tess?q='+encodeURIComponent(text);return;}if(!text)return;if(S.ui.homeMode==='Code'){S.ui.homeQuery='';location.hash='#/tess?q='+encodeURIComponent(text);return;}openHomeSearchFull();}};
