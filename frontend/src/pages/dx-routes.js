// DAT-8: dispatch of the new screens (proposal). Each route returns the page HTML; the shell and menu are the replica ones.
import {pageOntology} from './ontology-manager.js';
import {pageExplorer} from './object-explorer.js';
import {pageObject} from './object-view.js';
import {pageActions} from './action-types.js';
import {pageActionsReal} from './actions-queue.js';
import {pageAutomateReal as pageAutomate} from './automate-real.js';
import {pageAgentStudioReal} from './agent-studio-real.js';
import {pageApprovalsReal} from './approvals-real.js';
import {pageWorkshopReal as pageWorkshop} from './workshop-real.js';
import {pageQuiverReal as pageQuiver} from './quiver-real.js';
import {pageVertexReal as pageVertex} from './vertex-real.js';
import {pageMapReal as pageMap} from './map-real.js';
import {realLogicPage} from './logic-real.js';
import {dialogHtml} from './dx-dialog-view.js';
import {realState,realObjects} from '../services/dx-real.js';
import {skeleton} from '../shell/skeletons.js';
import {empty} from './dx-kit.js';
import {S} from '../core/store.js';
import {esc} from '../core/utils.js';
import {pageLineage,pageWorkflowLineage} from './dx-lineage.js';
import {T} from '../core/foundry-strings.js';
import {phrase, t as tr} from '../core/i18n.js';
const PAGES={ontology:pageOntology,explorer:pageExplorer,object:pageObject,actions:()=>pageActionsReal(pageActions),automate:pageAutomate,approvals:pageApprovalsReal,workshop:pageWorkshop,quiver:pageQuiver,vertex:pageVertex,map:pageMap,'aip-logic':()=>realLogicPage(S.ui.params?.fn||''),'agent-studio':pageAgentStudioReal,lineage:pageLineage,'workflow-lineage':pageWorkflowLineage};
const FILL=new Set(['workshop','quiver','aip-logic','agent-studio']);
export const isDx=route=>route in PAGES;
export const dxFill=(route,params)=>FILL.has(route)&&!!(params?.mode==='edit'||params?.mode==='new'||params?.mode==='app'||params?.fn||params?.id||params?.from||params?.open);
// Screens whose data is real: show loading and errors in the approved style; once loaded draw the approved page and disable the controls the API cannot serve.
const REAL=new Set(['ontology','explorer','object','actions']);
const UNAVAILABLE=`disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
// Controls that edit local data (automations, saved explorations, objects, action types). The server owns all of these.
// One per line: each front connecting one of these controls to the server takes away only its line (DAT-248).
const BLOCKED_ACTIONS=Object.freeze([
 'AutoTab',
 'CapTog',
 'PropoMerge',
 'PropoNew',
 'PropoOpen',
 'PropoReject',
 'ViewDef',
 'ViewDel',
 'ViewEdit',
 'ViewNew',
 'ActionOpen',
 'OrderCancel',
 'ActDelete',
 'ActFailMsg',
 'ActItemDel',
 'ActItemEdit',
 'ActItemMove',
 'ActItemNew',
 'ActPerm',
 'ActSecDel',
 'ActSecEdit',
 'ActSecNew',
 'ActSubmitLabel',
 'ActSuccessMsg',
 'ActTest',
 'ActWriteback',
 'ActionOpenTest',
]);
const BLOCKED=new RegExp(`dx(${BLOCKED_ACTIONS.join('|')})$`);
const unavailable=html=>html.replace(/<(button|a|input|select|textarea)\b([^>]*?)\bdata-(a|in)="(dx\w+)"/g,(match,tag,before,kind,name)=>BLOCKED.test(name)&&!/\bdisabled\b/.test(before)?`<${tag}${before}${UNAVAILABLE} data-${kind}="${name}"`:match);
function realPage(route){
 const s=realState,params=S.ui.params||{};
 const wait=(label)=>`<div class="dx-page">${skeleton(label)}</div>`;
 const fail=(title,text,more='')=>`<div class="dx-page">${empty(title,text,`<button class="btn" data-a="otRetry">${phrase`Try again`}</button>`+more)}</div>`;
 const detail=route==='actions'&&(params.a||params.p);
 if(!detail&&(s.typesStatus==='idle'||s.typesStatus==='loading'))return wait(phrase('Loading the ontology'));
 if(!detail&&s.typesStatus==='error')return fail(phrase('Unable to load the ontology'),s.typesError||'');
 if(route==='actions'){
  if(s.definitionsStatus==='idle'||s.definitionsStatus==='loading')return wait(phrase('Loading actions'));
  if(s.definitionsStatus==='error')return fail(phrase('Unable to load the actions'),s.definitionsError||'');
 }
 // Type that does not exist or that the person does not read (the server does not list it): message and returns, like the Ontology Manager, instead of forever loading.
 const unknownType=['explorer','object'].includes(route)&&params.t&&!s.types.some(x=>x.id===params.t);
 const backToExplorer=type=>`<a class="btn" href="${type?'#/explorer?t='+encodeURIComponent(type):'#/explorer'}">${esc(tr('navigation.backToExplorer'))}</a>`;
 if(unknownType)return `<div class="dx-page">${empty(T.ont.typeNotFound,tr('navigation.typeNotFoundText'),backToExplorer(''))}</div>`;
 if(route==='explorer'&&params.t){const o=realObjects(params.t);if(['idle','loading'].includes(o.status))return wait(phrase('Loading objects'));if(o.status==='error')return fail(phrase('Unable to load the objects'),o.error||'');}
 // Object missing or unaccessed: In addition to trying again, it returns to Object Explorer in the object type.
 if(route==='object'){const o=realObjects(params.t);if(['idle','loading'].includes(o.status))return wait(phrase('Loading the object'));if(o.status==='error')return fail(phrase('Unable to load this object'),o.error||'',backToExplorer(params.t));}
 return unavailable(PAGES[route]());
}
export const dxPage=route=>`<div class="dx-root dx-r-${route}">${REAL.has(route)?realPage(route):PAGES[route]()}${dialogHtml()}</div>`;
