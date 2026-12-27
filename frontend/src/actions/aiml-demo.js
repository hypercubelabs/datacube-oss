import {S} from '../core/store.js';
import {profileLocal} from '../services/profile-local.js';
import {render} from '../shell/render.js';
import {isAiMlDemo} from '../core/aiml-demo-routes.js';
import {newAiMlDemoState} from '../components/aiml-demo.js';
import {exampleExperimentIds,findExampleRun,filterExampleRuns} from '../components/aiml-experiments-data.js';
import {newModelDemoState,enterModelDemo,modelDemoAction,modelDemoInput} from '../components/aiml-models.js';
import {newFeatureDemoState,enterFeatureDemo,featureDemoAction,featureDemoInput} from '../components/aiml-features.js';
import {newPlaygroundDemoState,playgroundDemoAction,playgroundDemoInput} from '../components/aiml-playground.js';
import {newGatewayDemoState,enterGatewayDemo,gatewayDemoAction,gatewayDemoInput} from '../components/aiml-gateway.js';
import {newAgentsDemoState,enterAgentsDemo,agentsDemoAction,agentsDemoInput} from '../components/aiml-agents.js';
let state=newAiMlDemoState(),route='';
let menuTrigger='';
export const aiMlDemoState=()=>state;
export function enterAiMlDemo(next,params={}){
 if(next!==route){state=newAiMlDemoState();route=next;}
 if(next==='models'){state.models||=newModelDemoState();enterModelDemo(state.models,params);return;}
 if(next==='features'){state.features||=newFeatureDemoState();enterFeatureDemo(state.features,params);return;}
 if(next==='playground'){state.playground||=newPlaygroundDemoState();return;}
 if(next==='ai-gateway'){state.gateway||=newGatewayDemoState();enterGatewayDemo(state.gateway,params);return;}
 if(next==='agents'){state.agents||=newAgentsDemoState();enterAgentsDemo(state.agents,params);return;}
 state.tab=['all','agents','ml','forecasting'].includes(params.tab)?params.tab:'all';
 const id=exampleExperimentIds.includes(params.id)?params.id:'';
 if(id!==state.id){state.compareIds=[];state.runQuery='';state.closedSections=[];state.diff=[];}
 state.id=id;state.view=['runs','models','traces'].includes(params.view)?params.view:'runs';
 state.run=id&&findExampleRun(params.run)?params.run:'';state.runPanel=params.panel==='metrics'?'metrics':'overview';
 const compared=[...new Set(String(params.compare||'').split(',').filter(findExampleRun))];
 state.comparison=Boolean(id&&compared.length>=2);if(state.comparison)state.compareIds=compared;
 state.plot=params.plot==='scatter'?'scatter':'parallel';state.menu='';state.create=false;
}
export function leaveAiMlDemo(next){if(!isAiMlDemo(next)){state=newAiMlDemoState();route='';}}
const active=e=>e.target instanceof Element&&e.target.closest('[data-demo-root]')&&isAiMlDemo(S.ui.route)&&profileLocal.session().status==='active';
const focus=selector=>document.querySelector(selector)?.focus({preventScroll:true});
const actionSelector=el=>'[data-demo-a="'+CSS.escape(el.dataset.demoA)+'"]'+['value','key','kind','endpoint'].filter(k=>el.dataset[k]).map(k=>'[data-'+k+'="'+CSS.escape(el.dataset[k])+'"]').join('');
function menu(el,kind,width,height){
 state.menu=state.menu===kind?'':kind;
 if(!state.menu)return;
 menuTrigger=actionSelector(el);
 const b=el.getBoundingClientRect(),below=b.bottom+4;
 state.menuPos={left:Math.max(8,Math.min(innerWidth-width-8,b.right-width)),top:below+height>innerHeight&&b.top>height+8?b.top-height-4:below};
}
document.addEventListener('click',e=>{
 if(!active(e))return;
 const el=e.target.closest('[data-demo-a]');if(!el)return;
 e.preventDefault();e.stopImmediatePropagation();if(el.disabled||el.getAttribute('aria-disabled')==='true')return;
 let nextFocus=actionSelector(el);
 if(route==='models'){if(!modelDemoAction(state.models,el))return;render();focus(nextFocus);return;}
 if(route==='features'){if(!featureDemoAction(state.features,el))return;render();focus(nextFocus);return;}
 if(route==='playground'){if(!playgroundDemoAction(state.playground,el))return;render();focus(state.playground.dialog?'[data-demo-in="pgModelQuery"]':nextFocus);return;}
 if(route==='ai-gateway'){if(!gatewayDemoAction(state.gateway,el))return;render();focus(state.gateway.dialog?'[data-demo-in="gdRateInput"]':nextFocus);return;}
 if(route==='agents'){if(!agentsDemoAction(state.agents,el))return;render();focus(state.agents.dialog==='create-agent'?'[data-demo-a="aaChip"]':state.agents.dialog?'[data-demo-in="adSourceQuery"]':nextFocus);return;}
 switch(el.dataset.demoA){
  case 'exDismiss':state.banner=false;break;
  case 'exMenu':menu(el,'create',375,210);nextFocus=state.menu?'[role="menu"] [role^="menuitem"]:not([disabled])':nextFocus;break;
  case 'exMenuClose':state.menu='';nextFocus=menuTrigger;break;
  case 'exScope':state.scope=el.dataset.value;break;
  case 'exColumns':menu(el,'columns',220,263);nextFocus=state.menu?'[role="menu"] [role^="menuitem"]:not([disabled])':nextFocus;break;
  case 'exColToggle':if(el.dataset.key==='name')return;state.columns=state.columns.includes(el.dataset.key)?state.columns.filter(k=>k!==el.dataset.key):[...state.columns,el.dataset.key];break;
  case 'exClear':state.query='';nextFocus='[data-demo-in="exQuery"]';break;
  case 'exSortBy':state.sort=el.dataset.value;break;
  case 'exNewKind':state.create=true;state.menu='';nextFocus='[data-demo-in="exCreateName"]';break;
  case 'exCreateCancel':state.create=false;state.name='';nextFocus='[data-demo-a="exMenu"]';break;
  case 'exDemoInfo':state.info=!state.info;break;
  case 'exDemoDismiss':state.intro=false;break;
  case 'exDemoClearSelection':state.compareIds=[];nextFocus='[data-demo-in="runSelectAll"]';break;
  case 'exDemoCompare':if(state.compareIds.length<2)return;location.hash='#/experiments?'+new URLSearchParams({id:state.id,compare:state.compareIds.join(',')});return;
  case 'exDemoSection':if(!['visuals','details','parameters','metrics','artifacts','tags'].includes(el.dataset.key))return;state.closedSections=state.closedSections.includes(el.dataset.key)?state.closedSections.filter(k=>k!==el.dataset.key):[...state.closedSections,el.dataset.key];break;
  default:return;
 }render();focus(nextFocus);
},true);
function input(e){
 if(!active(e))return;const el=e.target,key=el.dataset.demoIn;if(!key)return;e.stopImmediatePropagation();if(el.disabled)return;
 if(route==='models'){if(modelDemoInput(state.models,el)){render();focus('[data-demo-in="'+CSS.escape(key)+'"]');}return;}
 if(route==='features'){if(featureDemoInput(state.features,el)){render();focus('[data-demo-in="'+CSS.escape(key)+'"]');}return;}
 if(route==='playground'){if(playgroundDemoInput(state.playground,el)){render();focus('[data-demo-in="'+CSS.escape(key)+'"]'+(el.dataset.endpoint?'[data-endpoint="'+CSS.escape(el.dataset.endpoint)+'"]':'')+(el.dataset.key?'[data-key="'+CSS.escape(el.dataset.key)+'"]':'')+(el.getAttribute('type')?'[type="'+CSS.escape(el.getAttribute('type'))+'"]':''));}return;}
 if(route==='ai-gateway'){if(gatewayDemoInput(state.gateway,el)){render();focus('[data-demo-in="'+CSS.escape(key)+'"]'+(el.dataset.key?'[data-key="'+CSS.escape(el.dataset.key)+'"]':''));}return;}
 if(route==='agents'){if(agentsDemoInput(state.agents,el)){render();focus('[data-demo-in="'+CSS.escape(key)+'"]');}return;}
 if(key==='exQuery')state.query=el.value;
 else if(key==='exCreateName'){state.name=el.value;return;}
 else if(['runQuery','metricQuery','parameterQuery','chartQuery'].includes(key))state[key]=el.value.slice(0,500);
 else if(key==='runSelect'&&findExampleRun(el.dataset.id))state.compareIds=el.checked?[...new Set([...state.compareIds,el.dataset.id])]:state.compareIds.filter(id=>id!==el.dataset.id);
 else if(key==='runSelectAll')state.compareIds=el.checked&&!state.empty?filterExampleRuns(state.runQuery).rows.map(r=>r.id):[];
 else if(key==='compareDiff'&&['parameters','metrics','tags'].includes(el.dataset.key))state.diff=el.checked?[...new Set([...state.diff,el.dataset.key])]:state.diff.filter(k=>k!==el.dataset.key);
 else if(key==='plotAxis'&&['x','y'].includes(el.dataset.key)&&['learning_rate','max_depth','accuracy','rmse'].includes(el.value))state[el.dataset.key]=el.value;
 else return;
 render();focus('[data-demo-in="'+CSS.escape(key)+'"]'+(el.dataset.id?'[data-id="'+CSS.escape(el.dataset.id)+'"]':'')+(el.dataset.key?'[data-key="'+CSS.escape(el.dataset.key)+'"]':''));
}
document.addEventListener('input',input,true);
document.addEventListener('change',e=>{if(e.target.type==='checkbox'||e.target.tagName==='SELECT')input(e);},true);
document.addEventListener('submit',e=>{if(active(e)){e.preventDefault();e.stopImmediatePropagation();}},true);
document.addEventListener('keydown',e=>{
 if(!active(e))return;
 if(['Enter',' '].includes(e.key)&&e.target.matches('[data-demo-a="pgModelPick"],[data-demo-a="gwCreatePick"]')){e.preventDefault();e.stopImmediatePropagation();e.target.click();return;}
 if(e.key==='Escape'&&route==='models'&&(state.models.menu||state.models.dialog||state.models.peek)){e.preventDefault();e.stopImmediatePropagation();state.models.menu='';state.models.dialog=false;state.models.peek='';render();return;}
 if(e.key==='Escape'&&route==='features'&&state.features.pop){e.preventDefault();e.stopImmediatePropagation();state.features.pop='';render();return;}
 if(e.key==='Escape'&&route==='playground'){e.preventDefault();e.stopImmediatePropagation();Object.assign(state.playground,{dialog:null,panel:null,menu:''});render();return;}
 if(e.key==='Escape'&&route==='ai-gateway'){e.preventDefault();e.stopImmediatePropagation();state.gateway.dialog=null;state.gateway.menu='';state.gateway.rates={};render();return;}
 if(e.key==='Escape'&&route==='agents'&&state.agents.dialog){e.preventDefault();e.stopImmediatePropagation();state.agents.dialog=null;state.agents.sourceQuery='';state.agents.sourceScope='For you';render();focus(state.agents.create?'[data-demo-a="adSource"]':'[data-demo-a="aaCreateOpen"]');return;}
 if((e.ctrlKey||e.metaKey)&&['s','enter'].includes(e.key.toLowerCase())){e.preventDefault();e.stopImmediatePropagation();return;}
 if(e.key==='Escape'&&state.menu){e.preventDefault();e.stopImmediatePropagation();state.menu='';render();focus(menuTrigger);return;}
 const root=e.target.closest('[role="menu"],[role="tablist"],[role="radiogroup"]');
 if(!root||!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
 const nodes=[...root.querySelectorAll('[role^="menuitem"]:not([disabled]),[role="tab"]:not([disabled]):not([aria-disabled="true"]),[role="radio"]:not([disabled])')].filter(el=>el.getClientRects().length);
 if(!nodes.length)return;e.preventDefault();e.stopImmediatePropagation();
 const delta=['ArrowDown','ArrowRight'].includes(e.key)?1:-1;
 const next=nodes[e.key==='Home'?0:e.key==='End'?nodes.length-1:(nodes.indexOf(e.target)+delta+nodes.length)%nodes.length];next.focus();if(root.getAttribute('role')!=='menu')next.click();
},true);
