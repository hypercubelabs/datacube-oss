// DAT-240: model of Data Lineage and Workflow Lineage. Everything comes from the authorized graph of GET /v1/lineage-graph
// (loaded by actions/lineage-real.js); nothing here is a seed, a sample or a copy kept apart.
//  - Data Lineage: source > raw dataset > transform > dataset > object type > action > function/analysis > application/automation;
//  - Workflow Lineage: object types, action types, functions, applications, analyses and automations (impact analysis).
// Node ids are the server ids (kind:id, kind:id@version for a pinned older version). Edges go from the dependency (left) to its consumer (right).
import {T} from '../core/foundry-strings.js';
import {phrase, t} from '../core/i18n.js';
import '../core/foundry-strings-lineage.js';
import {registerOpenIn} from './dx-openin.js';
import {SYSTEM_TYPES} from './external-data-api.js';

// ---------- preferences of this session (color criterion, flow); never data ----------
const PREFS={};
export const prefs=()=>PREFS;
export const setPref=(k,v)=>{PREFS[k]=v;};

// ---------- categories ----------
export const CATS=['source','raw','transform','dataset','type','action','fn','analysis','app','auto'];
export const CAT_TONE={source:'indigo',raw:'brown',transform:'teal',dataset:'lime',type:'type',action:'action',fn:'neutral',app:'app',analysis:'charcoal',auto:'auto'};
export const CAT_ICON={source:'link',raw:'folder',transform:'swap',dataset:'table',type:'cube',action:'bolt',fn:'flow',app:'grid',analysis:'chart',auto:'clock'};
export const CAT_COL={source:'src',raw:'raw',transform:'trf',dataset:'ds',type:'ty',action:'ac',fn:'use',analysis:'use',app:'app',auto:'app'};
const TRANSFORM=new Set(['query','notebook','job','pipeline']);
const WORKFLOW={type:'type',action:'action',function:'fn',app:'app',dashboard:'app',analysis:'analysis',automation:'auto'};

const enc=encodeURIComponent;
/** Screen that owns a node (the same addresses the rest of the product uses). */
export function hrefOf(n){
 const id=enc(n.resourceId);
 switch(n.kind){
  case 'type':return '#/ontology?view=type&t='+id;
  case 'action':return '#/actions?a='+id;
  case 'function':return '#/ontology?view=function&f='+id+(n.version?'&version='+enc(n.version):'');
  case 'app':return '#/workshop?mode=app&id='+id;
  case 'automation':return '#/automate?id='+id;
  case 'analysis':return '#/quiver?open='+id;
  case 'dashboard':return '#/dashboards?id='+id;
  case 'query':return '#/editor?id='+id;
  case 'notebook':return '#/editor?id='+enc('nb-'+n.resourceId);
  case 'job':return '#/jobs-and-pipelines?id='+id;
  case 'pipeline':return '#/jobs-and-pipelines?pipeline='+id;
  // The source is the intake connector (resourceId); the table opens by full name, like the rest of the Catalog (#/catalog?table=c.s.t).
  case 'source':return '#/data-ingestion?connectors=true&id='+id;
  case 'dataset':return n.catalog&&n.schema&&n.table?'#/catalog?table='+enc(`${n.catalog}.${n.schema}.${n.table}`):'#/catalog';
  // External metadata (Create lineage relationship): its page in Catalog › External Data, on the Lineage tab.
  case 'external':return '#/catalog?externalMetadata='+enc(n.name)+'&tab=Lineage';
  default:return '';
 }
}
const pinned=n=>n.id.includes('@');
const titleOf=n=>n.kind==='dataset'&&n.table?n.table:n.name+(pinned(n)&&n.version?' · '+n.version:'');
const pathOf=n=>n.kind==='dataset'?(n.catalog&&n.schema&&n.table?`${n.catalog}.${n.schema}.${n.table}`:n.name):'';

export function finishGraph(nodes,edges){
 const ok=new Set(nodes.map(n=>n.id));
 edges=edges.filter(e=>ok.has(e.from)&&ok.has(e.to)&&e.from!==e.to);
 const out={},inn={};edges.forEach(e=>{(out[e.from]||=[]).push(e.to);(inn[e.to]||=[]).push(e.from);});
 return {nodes,edges,out,inn,byId:Object.fromEntries(nodes.map(n=>[n.id,n]))};
}
/** Ids reached from `id` following the edges (dir "down" = consumers, "up" = dependencies), up to `levels` steps. */
export function reach(g,id,dir,levels=99){
 const adj=dir==='up'?g.inn:g.out,seen=new Set(),levelOf={};
 let front=[id];
 for(let l=1;l<=levels&&front.length;l++){
  const nx=[];
  front.forEach(x=>(adj[x]||[]).forEach(y=>{if(y!==id&&!seen.has(y)){seen.add(y);levelOf[y]=l;nx.push(y);}}));
  front=nx;
 }
 return {ids:seen,levelOf};
}

// ---------- data lineage ----------
const BUILD={succeeded:'ok',running:'running',failed:'failed'};
const HEALTH={passed:'healthy',quarantined:'critical',unknown:'unknown'};
/** The whole data lineage visible to the reader. `state` is the loaded graph ({nodes,edges}). */
export function dataModel(state){
 const src=state.nodes||[],kindOf=Object.fromEntries(src.map(n=>[n.id,n.kind]));
 const deps=(state.edges||[]).filter(e=>e.relation!=='relation'&&kindOf[e.to]==='dataset');
 // Derived data: written by a transform or another dataset, or built by a run that is not an ingestion load (a dataset fed by a source is raw data).
 const fromSource=new Set(deps.filter(e=>kindOf[e.from]==='source').map(e=>e.to));
 const fed=new Set(deps.filter(e=>TRANSFORM.has(kindOf[e.from])||kindOf[e.from]==='dataset').map(e=>e.to));
 src.forEach(n=>{if(n.kind==='dataset'&&BUILD[n.state]&&!fromSource.has(n.id))fed.add(n.id);});
 // External metadata: a system that only feeds data is a source; one that receives data (a BI report, a downstream topic) is an application.
 const fedExternal=new Set((state.edges||[]).filter(e=>e.relation!=='relation'&&kindOf[e.to]==='external').map(e=>e.to));
 const catOf=n=>n.kind==='source'?'source':n.kind==='external'?(fedExternal.has(n.id)?'app':'source'):n.kind==='dataset'?(fed.has(n.id)?'dataset':'raw'):TRANSFORM.has(n.kind)?'transform':WORKFLOW[n.kind]||null;
 const nodes=[];
 for(const n of src){
  const cat=catOf(n);if(!cat)continue;
  nodes.push({id:n.id,cat,kind:n.kind,raw:n.resourceId,title:titleOf(n),path:pathOf(n),sub:n.kind==='dataset'?(n.catalog&&n.schema?`${n.catalog}.${n.schema}`:''):n.kind==='source'&&n.adapter?n.adapter:n.kind==='external'?`${t('lineage.kind.external')} · ${SYSTEM_TYPES[n.adapter]||n.adapter||''}`:t('lineage.kind.'+n.kind),
   href:hrefOf(n),version:n.version||'',state:n.state||'',at:n.lastActivityAt||'',adapter:n.adapter||'',
   build:n.kind==='dataset'?BUILD[n.state]||'none':'none',health:n.kind==='dataset'?HEALTH[n.quality]||'unknown':'none',
   mark:n.kind==='dataset'&&n.classification?n.classification:'none',cols:Array.isArray(n.columns)?n.columns:[],
   table:n.catalog&&n.schema&&n.table?{catalog:n.catalog,schema:n.schema,table:n.table}:null});
 }
 const g=finishGraph(nodes,(state.edges||[]).filter(e=>e.relation!=='relation').map(e=>({from:e.from,to:e.to,label:e.version||''})));
 // a failed build leaves the datasets built on it out of date (only real states are propagated)
 g.nodes.filter(n=>n.build==='failed').forEach(n=>reach(g,n.id,'down').ids.forEach(id=>{const x=g.byId[id];if(x.build==='ok')x.build='stale';}));
 g.nodes.forEach(n=>{n.usage=reach(g,n.id,'down').ids.size;n.direct=(g.out[n.id]||[]).length;});
 return g;
}
/** Datasets that have a column whose name contains the text (columns come from the Catalog, already filtered by permission). */
export function findColumn(g,q){
 const s=String(q||'').trim().toLowerCase();
 if(!s)return [];
 return g.nodes.filter(n=>n.cols.length).map(n=>({node:n,cols:n.cols.filter(c=>c.toLowerCase().includes(s))})).filter(x=>x.cols.length);
}
export const countBuilds=(g,ids)=>{
 const c={running:0,ok:0,failed:0};
 g.nodes.filter(n=>(!ids||ids.has(n.id))&&n.build!=='none').forEach(n=>{if(n.build==='running')c.running++;else if(n.build==='failed')c.failed++;else c.ok++;});
 return c;
};
/** The node a focus parameter points to: server ids, or the short forms of the Open in menu (ty:, tbl:, ac:, fn:, ap:, an:, au:). */
export function resolveFocus(g,focus){
 if(!focus)return '';
 if(g.byId[focus])return focus;
 const i=focus.indexOf(':'),p=focus.slice(0,i),id=focus.slice(i+1);
 const kinds={ty:['type'],tbl:['dataset'],ac:['action'],fn:['function'],ap:['app','dashboard'],an:['analysis'],au:['automation']}[p];
 if(!kinds)return '';
 const hit=g.nodes.find(n=>kinds.includes(n.kind)&&!n.id.includes('@')&&(n.raw===id||p==='tbl'&&n.path===id));
 return hit?hit.id:'';
}

// ---------- workflow graph ----------
const STATUS=s=>{s=String(s||'').toLowerCase();return s==='published'?phrase('Published'):s==='draft'?phrase('Draft'):['paused','disabled','inactive'].includes(s)?phrase('Paused'):['error','failed','broken'].includes(s)?phrase('Issues'):phrase('Active');};
export function workflowGraph(state){
 const src=(state.nodes||[]).filter(n=>WORKFLOW[n.kind]),ids=new Set(src.map(n=>n.id));
 const nodes=src.map(n=>({id:n.id,kind:WORKFLOW[n.kind],apiKind:n.kind,raw:n.resourceId,title:titleOf(n),href:hrefOf(n),version:n.version||'',props:n.properties??null,status:STATUS(n.state)}));
 const edges=(state.edges||[]).filter(e=>ids.has(e.from)&&ids.has(e.to)).map(e=>e.relation==='relation'
  ?{from:e.from,to:e.to,label:e.cardinality==='one'?'N:1':'N:N',link:true,name:e.name||''}
  :{from:e.from,to:e.to,label:''});
 return finishGraph(nodes,edges);
}
export function workflowAttrs(g){
 const out={};g.edges.forEach(e=>{if(!e.link)(out[e.from]||=[]).push(e.to);});
 g.nodes.forEach(n=>{n.usage=reach({out,inn:{}},n.id,'down').ids.size;n.direct=(out[n.id]||[]).length;});
 return g;
}
/** Everything that depends on `id` (what breaks if it changes), grouped by kind. */
export function impactOf(g,id){
 // consumers follow the dependency edges; an object type also touches the types it is linked to (one step, in both directions)
 const adj={},level={},seen=new Set();
 g.edges.forEach(e=>{if(!e.link)(adj[e.from]||=[]).push(e.to);});
 let front=[id];
 for(let l=1;front.length;l++){const nx=[];front.forEach(x=>(adj[x]||[]).forEach(y=>{if(y!==id&&!seen.has(y)){seen.add(y);level[y]=l;nx.push(y);}}));front=nx;}
 g.edges.forEach(e=>{if(!e.link)return;const o=e.from===id?e.to:e.to===id?e.from:null;if(o&&o!==id&&!seen.has(o)){seen.add(o);level[o]=1;}});
 const by={};
 seen.forEach(x=>{const n=g.byId[x];(by[n.kind]||=[]).push({...n,level:level[x]});});
 Object.values(by).forEach(l=>l.sort((a,b)=>a.level-b.level||a.title.localeCompare(b.title)));
 return {ids:seen,by,total:seen.size};
}

// ---------- coloring criteria ----------
const heat=n=>n>=9?'high':n>=4?'medium':n>=1?'low':'none';
const HEAT=n=>n>=5?'heavy':n>=3?'moderate':n>=1?'light':'unused';
export const CRITERIA={
 category:{values:CATS.map(k=>[k,CAT_TONE[k]]),of:n=>n.cat},
 build:{values:[['ok','ok'],['running','app'],['failed','bad'],['stale','warn'],['none','neutral']],of:n=>n.build},
 health:{values:[['healthy','ok'],['critical','bad'],['unknown','warn'],['none','neutral']],of:n=>n.health},
 usage:{values:[['none','neutral'],['low','warn'],['medium','brown'],['high','bad']],of:n=>heat(n.usage)},
 marking:{values:[['public','ok'],['internal','app'],['restricted','warn'],['none','neutral']],of:n=>n.mark}
};
export const WF_CRITERIA={
 kind:{values:[['type','type'],['action','action'],['fn','neutral'],['app','app'],['analysis','charcoal'],['auto','auto']],of:n=>n.kind},
 usage:{values:[['unused','neutral'],['light','warn'],['moderate','brown'],['heavy','bad']],of:n=>HEAT(n.usage)},
 status:{values:[['Active','ok'],['Published','app'],['Draft','warn'],['Paused','neutral'],['Issues','bad']],of:n=>n.status}
};

// ---------- Open in... entries of the lineage (DAT-11 registers Vertex and Map the same way) ----------
const ID_TO_NODE={table:id=>'tbl:'+id,type:id=>'ty:'+id,object:id=>'ty:'+String(id).split('/')[0],app:id=>'ap:'+id,action:id=>'ac:'+id,fn:id=>'fn:'+id,analysis:id=>'an:'+id,auto:id=>'au:'+id};
export const nodeOfItem=(kind,id)=>ID_TO_NODE[kind]?.(id)||'';
registerOpenIn({id:'lineage',label:T.ln.openData,icon:'flow',order:10,kinds:['table','type','object','app','action','fn','analysis','auto'],href:(k,id)=>`#/lineage?focus=${encodeURIComponent(nodeOfItem(k,id))}`});
registerOpenIn({id:'wflineage',label:T.ln.openWorkflow,icon:'around',order:11,kinds:['type','object','app','action','fn','analysis','auto'],href:(k,id)=>`#/workflow-lineage?focus=${encodeURIComponent(nodeOfItem(k,id))}`});
