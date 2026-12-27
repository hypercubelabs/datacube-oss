import {t as tr} from '../core/i18n.js';
// Pure presentation. Never import a service, session, product store or persistent adapter here.
import {esc} from '../core/utils.js';
import {listPage as experimentList,createPage as experimentCreate} from '../pages/experiments-list.js';
import {demoText as t} from './aiml-demo-strings.js';
import {AI_ML_DEMOS,isAiMlDemo} from '../core/aiml-demo-routes.js';
import {renderExperimentDetail} from './aiml-experiments-detail.js';
import {renderModelDemo} from './aiml-models.js';
import {renderFeatureDemo} from './aiml-features.js';
import {renderPlaygroundDemo} from './aiml-playground.js';
import {renderGatewayDemo} from './aiml-gateway.js';
import {renderAgentsDemo} from './aiml-agents.js';
import {scopeControls} from './scope-controls.js';
import {bundleDemoAssets} from './aiml-demo-assets.js';
import '../styles/pages/aiml-demo.css';
import '../styles/pages/aiml-experiments.css';

export const newAiMlDemoState=()=>({query:'',scope:'all',tab:'all',sort:'modified',columns:['name','type','description','owner','modified'],menu:'',banner:true,empty:false,create:false,name:'',id:'',view:'runs',run:'',runPanel:'overview',comparison:false,compareIds:[],runQuery:'',metricQuery:'',parameterQuery:'',chartQuery:'',plot:'parallel',x:'learning_rate',y:'accuracy',closedSections:[],diff:[],info:false,intro:true});
const buttons=new Set(['exDismiss','exMenu','exMenuClose','exScope','exClear','exSortBy','exCreateCancel','exNewKind','exColumns','exColToggle']);
const inputs=new Set(['exQuery','exCreateName']);
function demoHref(href){
 if(!/^#\/experiments(?:\?|$)/.test(href))return false;
 const params=new URLSearchParams(href.split('?')[1]?.replaceAll('&amp;','&')||'');
 const allowed={tab:/^(all|agents|ml|forecasting)$/,id:/^example-experiment-[01]$/,view:/^(runs|models|traces)$/,run:/^example-run-[123]$/,panel:/^(overview|metrics|system|traces|artifacts)$/,compare:/^example-run-[123](,example-run-[123]){1,2}$/,plot:/^(parallel|scatter)$/};
 return [...params].every(([key,value])=>allowed[key]?.test(value));
}
// Trusted renderer output only: remove every legacy dispatcher hook, then enable only
// implemented presentation actions. Unknown controls cannot reach legacy adapters.
export function sealDemoHtml(html,controls={}){
 return scopeControls(bundleDemoAssets(html).replace('Local experiments keep no artifact files.',t.artifactHint),{
  buttons:controls.buttons||buttons,inputs:controls.inputs||inputs,href:controls.href||demoHref,scope:'demo',
  buttonAllowed:(action,tag)=>action!=='exNewKind'||tag.includes('data-kind="ml"'),
 });
}
function experiments(s){
 if(s.create)return experimentCreate({createForm:{name:s.name}});
 const rows=s.empty?[]:t.experimentNames.map((name,i)=>({id:'example-experiment-'+i,name,type:t.machineLearning,description:t.experimentDescription,owner:t.exampleOwner,updatedAt:t.exampleDate,tags:[],canEdit:false})).filter(r=>(s.tab==='all'||r.type===({agents:'Agents',ml:t.machineLearning,forecasting:'Forecasting'})[s.tab])&&r.name.toLowerCase().includes(s.query.toLowerCase()));
 if(s.sort==='name')rows.sort((a,b)=>a.name.localeCompare(b.name));
 const u={...s,status:'ready',canCreate:true,columns:s.columns,visibleItems:rows,page:1,pages:1,size:25,listHref:'#/experiments',emptyHtml:!s.query?`<div class="aiml-ex-empty"><span aria-hidden="true">+</span><p>${esc(t.noExperiments)} <a aria-disabled="true">${esc(t.learnExperiments)}</a>.</p><button class="btn" data-a="exMenu">${esc(t.createExperiment)}</button></div>`:undefined,tabLinks:Object.fromEntries(['all','agents','ml','forecasting'].map(tab=>[tab,'#/experiments'+(tab==='all'?'':'?tab='+tab)]))};
 let html=experimentList(u);
 // Bundle the banner with the screen: the installation only copies selected public assets.
 html=html.replace(/<img class="(lt|dk)"[^>]*>/g,(_,theme)=>`<span class="exl-art ${theme}" role="img" aria-label="${tr('experiments.agentTracing')}"></span>`);
 if(!rows.length)html=html.replace(t.noResults,esc(s.query?t.noResults:t.noExperiments));
 // The observed machine-learning action opens the full-page MLflow form.
 return html;
}
export function renderExperimentsDemo(s){return s.id?renderExperimentDetail(s):sealDemoHtml(experiments(s));}
export function renderAiMlDemo(route,s){
 if(!isAiMlDemo(route))return '';
 return `<div class="aiml-demo" data-demo-root="${esc(route)}">${route==='models'?renderModelDemo(s.models,s.empty,sealDemoHtml):route==='features'?renderFeatureDemo(s.features,s.empty,sealDemoHtml):route==='playground'?renderPlaygroundDemo(s.playground,sealDemoHtml):route==='ai-gateway'?renderGatewayDemo(s.gateway,s.empty,sealDemoHtml):route==='agents'?renderAgentsDemo(s.agents,sealDemoHtml):s.id?renderExperimentDetail(s):sealDemoHtml(experiments(s))}</div>`;
}
export {AI_ML_DEMOS};

export const renderFeaturesDemo=(s,empty=false)=>renderFeatureDemo(s,empty,sealDemoHtml);

export const renderAgentsPresentation=s=>renderAgentsDemo(s,sealDemoHtml);
