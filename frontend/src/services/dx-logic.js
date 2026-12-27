// DAT-9 part 3: logic of AIP Logic. Block chain (inputs, LLM, create object set, semantic search, function call, condition, loop, output), tools with real
// settings, the simulated run (debugger, routing, edits, tokens), run metrics, branches, history and model migration. Pure logic: no HTML.
import {T} from '../core/foundry-strings.js';
import {D,mutate,now,typeById,allTypes,objectsOf,val,linksOf,M,ME} from './dx-data.js';
import {matches} from './dx-explore.js';
import {addDays} from './dx-ws.js';
import {phrase, intlLocale} from '../core/i18n.js';

const t=T.lg,clone=x=>structuredClone(x);
export const snake=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'')||'block';
export const outVarOf=b=>b.v||snake(b.title);
export const STRATEGIES=['Chain of thought','Single completion','Self-consistency (3 samples)'];
export const TIMEZONES=['America/Sao_Paulo','UTC','America/New_York','Europe/Lisbon','Asia/Tokyo'];
export const COND_OPS=[['is','is'],['is not','is not'],['contains','contains'],['>','>'],['<','<']];
export const ROUTE_PROPS=[['days_late',phrase('Days late')],['total_value','Total value'],['priority','Priority'],['status','Status']];

// ---------- documents for semantic search (simulated) ----------
export const DOCS=[
 {id:'aurora',name:'Aurora_SLA.pdf',pages:14,passages:[{p:4,text:'Section 4: late deliveries can be rescheduled once without penalty.'},{p:7,text:'Section 7: three delays in 30 days allow the buyer to switch supplier.'},{p:9,text:'Section 9: packaging orders above 500 units have priority loading.'}]},
 {id:'valley',name:'Valley_Grains_Terms.pdf',pages:22,passages:[{p:2,text:'Section 2: delays above 5 days trigger a credit on the next invoice.'},{p:6,text:'Section 6: grain deliveries need a quality certificate at the dock.'}]},
 {id:'serra',name:'Serra_Dairy_Contract.pdf',pages:18,passages:[{p:3,text:'Section 3: cold chain failures cancel the delivery with full refund.'},{p:8,text:'Section 8: rescheduling a dairy delivery is allowed up to 24 hours before the dock slot.'}]},
 {id:'coastal',name:'Coastal_Beverages_Terms.pdf',pages:11,passages:[{p:5,text:'Section 5: beverage deliveries delayed by weather are rescheduled without penalty.'}]},
 {id:'policy',name:'Delivery_Policy.pdf',pages:12,passages:[{p:4,text:'Section 4: orders more than 5 days late are escalated to a logistics manager.'},{p:6,text:'Section 6: the customer must be notified before any new delivery date is confirmed.'},{p:10,text:'Section 10: partial deliveries are allowed when the customer agrees in writing.'}]}
];
export const docById=id=>DOCS.find(d=>d.id===id);
const words=s=>String(s||'').toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>3);
/** Passages ranked by shared words with the query. */
export function semanticSearch(query,docIds,topK=3){
 const q=new Set(words(query)),out=[];
 for(const id of docIds){const d=docById(id);if(!d)continue;for(const p of d.passages){const sc=words(p.text).filter(w=>q.has(w)).length;out.push({doc:d.name,page:p.p,text:p.text,score:sc});}}
 out.sort((a,b)=>b.score-a.score);
 return out.slice(0,Math.max(1,topK)).map(x=>({...x,sim:Math.min(0.99,Math.round((0.52+x.score*0.09)*100)/100)}));
}

// ---------- models ----------
export const endpoints=()=>D().endpoints||[];
export const allModels=()=>[...t.models,...endpoints().map(e=>[`endpoint.${e.name}`,'Additional',`Your own endpoint: ${e.url}`])];

// ---------- default and blank chains ----------
const SYS='You are a logistics analyst at Lumina. Summarize the order delay and its impact on the customer.';
const TASK='Here are the order details:\n{{order}}\n\nHere are the policy passages:\n{{policy_search}}';
const allQ=(id)=>{const x=typeById(id);return {id,props:(x?.props||[]).map(p=>p.key),links:linksOf(id).map(l=>l.id)};};
const queryTool=()=>({n:'Query objects',types:['order','supplier','delivery'].map(allQ),limit:{max:1000,sort:'',dir:'desc'}});
export const defaultBlocks=()=>[
 {id:'in',k:'in',title:t.blockIn,vars:[['order','Order']]},
 {id:'impact',k:'llm',v:'delay_impact',title:'Delay Impact',desc:'Summarize the delay and its impact on the customer.',inputs:['order'],model:t.models[0][0],temp:'0.2',seed:'42',max:'4096',strategy:STRATEGIES[0],sys:SYS,data:'Here are the order details:\n{{order}}',outType:'String',tools:[queryTool()]},
 {id:'policies',k:'fn',v:'supplier_policies',title:'All Supplier Policies',desc:'Create an object set with the supplier of the order.',inputs:['order'],cfg:{type:'supplier',filters:[{prop:'name',op:'is',value:'{{order.supplier}}'}]}},
 {id:'search',k:'sem',v:'policy_search',title:'Policy Semantic Search',desc:'Find the policy passages related to the delay.',inputs:['delay_impact','supplier_policies'],cfg:{docs:['aurora','valley','policy'],query:'late delivery rescheduling penalty {{delay_impact}}',topK:3}},
 {id:'resolution',k:'llm',v:'resolution',title:'Resolution',desc:'Propose how to resolve the delay.',inputs:['delay_impact','policy_search'],model:t.models[1][0],temp:'0.2',seed:'42',max:'4096',strategy:STRATEGIES[0],sys:'Propose the best way to resolve the delay, respecting the supplier policy.',data:TASK,outType:'String',tools:[]},
 {id:'action',k:'llm',v:'action',title:'Action',desc:'Commit the recommended action on the order.',inputs:['resolution'],model:t.models[0][0],temp:'0',seed:'42',max:'2048',strategy:STRATEGIES[1],sys:'Your task is to determine the appropriate action from the tools you have available, and commit that action.',data:'Here are the resolution details:\n{{resolution}}',outType:'Ontology edits',tools:[{n:'Apply actions',actions:['reschedule','escalate'],confirm:false},{n:'Current date',tz:'America/Sao_Paulo',fmt:'date-time'}]},
 {id:'out',k:'out',title:t.blockOut,sel:'action',type:'edits',route:{mode:'rule',prop:'days_late',op:'>',value:'3'}}
];
export const blankBlocks=()=>[{id:'in',k:'in',title:t.blockIn,vars:[]},{id:'out',k:'out',title:t.blockOut,sel:'',type:'value',route:{mode:'auto',prop:'days_late',op:'>',value:'3'}}];
export const initialBlocks=id=>id==='triage'?defaultBlocks():blankBlocks();
export const fnById=id=>D().functions.find(f=>f.id===id);
export const curBranch=f=>f?.branch&&f.branches?.[f.branch]?f.branch:'main';
/** Blocks of the function on the branch being edited (older saved blocks are brought up to the current shape). */
export function blocksOf(id){
 const f=fnById(id);if(!f)return initialBlocks(id);
 const b=curBranch(f);
 return (b==='main'?(f.blocks||initialBlocks(id)):f.branches[b].blocks).map(normBlock);
}
export function normBlock(b){
 if(b.k==='llm'){b.tools=(b.tools||[]).map(normTool);b.strategy||=STRATEGIES[0];b.inputs||=[];}
 else if(b.k==='fn'){b.cfg||={type:'supplier',filters:[]};b.inputs||=[];}
 else if(b.k==='sem'){b.cfg||={docs:['aurora','policy'],query:'',topK:3};b.inputs||=[];}
 else if(b.k==='out'){b.route||={mode:'auto',prop:'days_late',op:'>',value:'3'};}
 return b;
}
// ---------- tools ----------
/** Brings a tool saved in an older shape (names only) to the current one. */
export function normTool(x){
 if(x.n==='Query objects'){
  if(!x.types?.length||typeof x.types[0]==='string'){
   const names=x.types||[];
   x.types=allTypes().filter(ty=>names.includes(ty.name)||names.includes(ty.id)).map(ty=>allQ(ty.id));
  }
  x.limit||={max:1000,sort:'',dir:'desc'};
 }else if(x.n==='Apply actions'&&!x.actions){
  x.actions=M().actions.filter(a=>(x.items||[]).includes(a.name)).map(a=>a.id);x.confirm??=true;
 }else if(x.n==='Call function'&&!x.fn){x.fn=D().functions.find(f=>(x.items||[]).includes(f.name))?.id||'';}
 else if(x.n==='Calculator tool'||x.n==='Calculator'){x.n='Calculator';x.dp??=2;}
 else if(x.n==='Current date'){x.tz||='America/Sao_Paulo';x.fmt||='date-time';}
 return x;
}
export function newTool(name){
 if(name==='Query objects')return {n:name,types:[allQ('order')],limit:{max:1000,sort:'',dir:'desc'}};
 if(name==='Apply actions')return {n:name,actions:M().actions.filter(a=>a.status!=='Draft').slice(0,1).map(a=>a.id),confirm:true};
 if(name==='Call function')return {n:name,fn:''};
 if(name==='Calculator tool'||name==='Calculator')return {n:'Calculator',dp:2};
 return {n:name,tz:'America/Sao_Paulo',fmt:'date-time'};
}
export const toolCounts=tool=>{
 const props=tool.types.reduce((a,x)=>a+x.props.length,0),links=new Set(tool.types.flatMap(x=>x.links)).size;
 return {props,links,types:tool.types.length};
};
export function tzNow(tz){
 try{return new Intl.DateTimeFormat(intlLocale(),{timeZone:tz,dateStyle:'medium',timeStyle:'short'}).format(new Date());}catch{return new Date().toISOString();}
}

// ---------- variables available to a block ----------
/** Variables a block can use: the function inputs and the output of every block before it. */
export function varsBefore(bl,idx){
 const out=[];
 (bl[0]?.vars||[]).forEach(([n,ty])=>out.push({name:n,type:ty,from:'in'}));
 for(let i=1;i<idx;i++){
  const b=bl[i];if(!b||b.skip||['out','cond','loop'].includes(b.k))continue;
  out.push({name:outVarOf(b),type:b.k==='fn'?'Object set':b.k==='sem'?'Passages':'String',from:b.id});
 }
 return out;
}
export const chipVars=text=>[...String(text||'').matchAll(/\{\{([\w.]+)\}\}/g)].map(m=>m[1]);

// ---------- simulated run ----------
const ORDER_PROP={days_late:'days_late',total_value:'total_value',priority:'priority',status:'status'};
function ordText(o){return o?`${o.id} (${o.customer}, supplier ${o.supplier}, status ${o.status}, ${o.days} days late, $${o.value})`:'(no object)';}
/** Value of a variable or of a property of an object variable ({{order.supplier}}). */
function lookup(ctx,expr){
 const [base,...rest]=String(expr).split('.');
 const v=ctx.vars[base];
 if(v===undefined)return undefined;
 if(!rest.length)return v.text??v;
 const prop=rest.join('.');
 if(v.rec&&v.type==='order')return val('order',v.rec,prop)??v.rec[prop];
 if(v.rows&&prop==='count')return v.rows.length;
 return undefined;
}
const fill=(text,ctx)=>String(text||'').replace(/\{\{([\w.]+)\}\}/g,(_,e)=>{const x=lookup(ctx,e);return x===undefined?`{{${e}}}`:typeof x==='object'?JSON.stringify(x):String(x);});
const approxTokens=s=>Math.ceil(String(s).length/4);
/** Simulates a preview run of the chain with one test object. Nothing is changed in the ontology. */
export function simulate(f,bl,orderId,{until=''}={}){
 const o=D().orders.find(x=>x.id===orderId)||D().orders[0];
 const ctx={vars:{}},res=[],mul={};
 (bl[0]?.vars||[]).forEach(([n,ty])=>{ctx.vars[n]=ty==='Order'?{type:'order',rec:o,text:ordText(o)}:{text:ty==='Number'?'42':ty==='Date'?'2026-10-20':'sample'};});
 let fail='',skipN=0,msTotal=0,tokTotal=0;
 for(let i=1;i<bl.length;i++){
  const b=bl[i];
  if(b.k==='out')continue;
  const r={id:b.id,k:b.k,title:b.title,ok:true,ms:0,tokens:0};
  if(until&&res.some(x=>x.id===until))break;
  if(b.skip){r.skipped='skip';res.push(r);continue;}
  if(fail){r.skipped='failed';r.ok=false;res.push(r);continue;}
  if(skipN>0){skipN--;r.skipped='cond';res.push(r);continue;}
  try{
   if(b.k==='llm')runLlm(b,ctx,r);
   else if(b.k==='fn')runSet(b,ctx,r);
   else if(b.k==='sem')runSem(b,ctx,r);
   else if(b.k==='call')runCall(b,ctx,r);
   else if(b.k==='cond'){
    const x=lookup(ctx,b.cfg.var),pass=matches(x,{op:b.cfg.op,value:fill(b.cfg.value,ctx)});
    r.pass=pass;r.out=pass?t.condPass(b.cfg.var):t.condFail(b.cfg.var,b.cfg.skip);r.ms=20;
    if(!pass)skipN=+b.cfg.skip||0;
   }else if(b.k==='loop'){
    const set=lookup(ctx,b.cfg.over),n=set&&set.rows?set.rows.length:(Array.isArray(set)?set.length:1),it=Math.min(n||0,+b.cfg.max||3);
    r.iter=it;r.of=n||0;r.out=t.loopOut(it,n||0,b.cfg.body);r.ms=30*Math.max(1,it);
    // the blocks of the body run once per iteration: their time is multiplied
    for(let j=1;j<=(+b.cfg.body||0);j++)if(bl[i+j])mul[bl[i+j].id]=Math.max(1,it);
   }
  }catch(e){r.ok=false;r.err=e.message;fail=e.message;}
  if(mul[b.id]){r.ms*=mul[b.id];r.tokens*=mul[b.id];r.iter=mul[b.id];}
  msTotal+=r.ms;tokTotal+=r.tokens;res.push(r);
 }
 const outB=bl.at(-1),rt=outB?.route||{mode:'auto'};
 let route='AUTOMATED';
 if(rt.mode==='user')route='USER ACTION REQUIRED';
 else if(rt.mode==='rule'){const x=ORDER_PROP[rt.prop]?val('order',o,rt.prop)??o[rt.prop]:'';if(matches(x,{op:rt.op,value:rt.value}))route='USER ACTION REQUIRED';}
 const edits=!fail&&outB?.type==='edits'?editsFor(bl,outB,o):[];
 return {order:o.id,ok:!fail,err:fail,blocks:res,ms:Math.round(msTotal),tokens:tokTotal,route,edits,final:res.filter(x=>x.id===outB?.sel)[0]?.out||res.filter(x=>x.ok&&!x.skipped&&x.out).at(-1)?.out||''};
}
function toolsText(b,r){
 let extra=0;const calls=[];
 for(const x of b.tools||[]){
  if(x.n==='Query objects'){
   const c=toolCounts(x);
   const n=x.types.reduce((a,ty)=>a+Math.min(+x.limit?.max||1000,objectsOf(ty.id).length),0);
   extra+=n*Math.max(1,c.props)*3;calls.push(`${x.n}: ${n} objects, ${c.props} properties`);
  }else if(x.n==='Apply actions'){calls.push(`${x.n}: ${x.actions.map(id=>M().actions.find(a=>a.id===id)?.name||id).join(', ')||'none selected'}`);}
  else if(x.n==='Call function'){
   const fn=fnById(x.fn);if(!fn)throw new Error(t.errTool(b.title,x.n));
   calls.push(`${x.n}: ${fn.name}`);
  }else if(x.n==='Calculator'){calls.push(`Calculator: ${x.dp} decimals`);}
  else if(x.n==='Current date'){calls.push(`Current date: ${tzNow(x.tz)} (${x.tz})`);}
 }
 r.tools=calls;return extra;
}
function runLlm(b,ctx,r){
 if(!String(b.sys||'').trim()&&!String(b.data||'').trim())throw new Error(t.errEmpty(b.title));
 const sys=fill(b.sys,ctx),task=fill(b.data,ctx),extra=toolsText(b,r);
 r.prompt=sys;r.generated=task;
 const o=ctx.vars.order?.rec||D().orders[0];
 const late=D().orders.filter(x=>x.supplier===o.supplier&&x.status==='Late').length;
 let text;
 const id=b.id;
 if(id==='impact')text=`${o.supplier} has ${late} late orders in the base; ${o.customer} is exposed to stockouts (${o.days} days late).`;
 else if(id==='resolution')text=`Reschedule the delivery to ${shortDate(addDays(o.due,5))} and escalate if ${o.supplier} misses again.`;
 else if(id==='action'||b.outType==='Ontology edits')text=r.tools?.find(x=>x.startsWith('Apply actions'))?`${(b.tools.find(x=>x.n==='Apply actions')?.actions||[]).map(a=>M().actions.find(z=>z.id===a)?.name||a)[0]||'No action'} → ${shortDate(addDays(o.due,5))}`:t.genericOut(b.title);
 else text=t.genericOut(b.title)+' '+(task.split('\n')[0]||'').slice(0,90);
 if(b.strategy===STRATEGIES[2])r.tools=[...(r.tools||[]),'Self-consistency: 3 samples agree'];
 r.out=text;ctx.vars[outVarOf(b)]={text};
 r.tokens=approxTokens(sys+task)+extra+approxTokens(text)+(b.strategy===STRATEGIES[0]?180:0);
 r.ms=Math.round(380+r.tokens*1.4*(b.strategy===STRATEGIES[2]?2.4:1));
 if(b.model&&String(b.model).startsWith('endpoint.')&&!endpoints().some(e=>`endpoint.${e.name}`===b.model))throw new Error(t.errModel(b.title));
}
function runSet(b,ctx,r){
 const g=b.cfg||{},ty=typeById(g.type);
 if(!ty)throw new Error(t.errType(b.title));
 let rows=objectsOf(ty.id).filter(x=>(g.filters||[]).every(f=>!f.prop||matches(val(ty.id,x,f.prop),{op:f.op,value:fill(f.value,ctx)})));
 ctx.vars[outVarOf(b)]={rows,type:ty.id,text:`${rows.length} ${rows.length===1?ty.name:(ty.plural||ty.name)}`};
 r.out=ctx.vars[outVarOf(b)].text;r.rows=rows.slice(0,5).map(x=>String(val(ty.id,x,ty.props.find(p=>p.title)?.key||ty.props[0].key)));r.ms=140;
}
function runSem(b,ctx,r){
 const g=b.cfg||{};
 if(!(g.docs||[]).length)throw new Error(t.errDocs(b.title));
 const q=fill(g.query,ctx),ps=semanticSearch(q,g.docs,+g.topK||3);
 ctx.vars[outVarOf(b)]={text:ps.map(p=>`${p.doc} p.${p.page}: ${p.text}`).join(' | '),rows:ps};
 r.out=`${ps.length} passages`;r.passages=ps;r.generated=q;r.ms=260+ps.length*40;r.tokens=approxTokens(q)*2;
}
function runCall(b,ctx,r){
 const fn=fnById(b.cfg?.fn);
 if(!fn)throw new Error(t.errTool(b.title,'Call function'));
 ctx.vars[outVarOf(b)]={text:`Result of ${fn.name}`};r.out=`${fn.name}: ok`;r.ms=520;r.tokens=300;
}
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export const shortDate=iso=>{const m=/^\d{4}-(\d\d)-(\d\d)$/.exec(iso||'');return m?`${MON[+m[1]-1]} ${+m[2]}`:iso;};
/** Edits the Apply actions tool of the selected block would make on the test object. */
function editsFor(bl,outB,o){
 const b=bl.find(x=>x.id===outB.sel),tool=b?.tools?.find(x=>x.n==='Apply actions');
 if(!tool)return [];
 const rows=[];
 for(const id of tool.actions||[]){
  if(id==='reschedule'){rows.push(['promised_date',`${shortDate(o.due)} → ${shortDate(addDays(o.due,5))}`]);rows.push(['status',`${o.status} → Rescheduled`]);}
  else if(id==='escalate')rows.push(['priority',`${o.prio} → High`]);
  else if(id==='cancel')rows.push(['status',`${o.status} → Cancelled`]);
  else rows.push([M().actions.find(a=>a.id===id)?.name||id,t.edited]);
 }
 return rows;
}

// ---------- metrics ----------
const SEED_RUNS=[
 {id:'s1',when:'Oct 18 11:20 AM',order:'LUM-2026-004873',ok:true,ms:6400,tokens:2277,route:'USER ACTION REQUIRED'},
 {id:'s2',when:'Oct 17 4:02 PM',order:'LUM-2026-004875',ok:true,ms:5900,tokens:2104,route:'USER ACTION REQUIRED'},
 {id:'s3',when:'Oct 17 9:15 AM',order:'LUM-2026-004871',ok:true,ms:6100,tokens:2250,route:'AUTOMATED'},
 {id:'s4',when:'Oct 16 2:40 PM',order:'LUM-2026-004880',ok:false,ms:1800,tokens:0,route:'',err:'Block Policy Semantic Search: no documents selected'},
 {id:'s5',when:'Oct 16 10:05 AM',order:'LUM-2026-004872',ok:true,ms:6800,tokens:2390,route:'USER ACTION REQUIRED'},
 {id:'s6',when:'Oct 15 3:30 PM',order:'LUM-2026-004874',ok:true,ms:5200,tokens:1980,route:'AUTOMATED'}
];
export const runsOf=f=>f.runs||(f.id==='triage'?SEED_RUNS:[]);
export function metricsOf(f){
 const runs=runsOf(f),ok=runs.filter(r=>r.ok),ms=ok.map(r=>r.ms).sort((a,b)=>a-b);
 return {total:runs.length,ok:ok.length,fail:runs.length-ok.length,rate:runs.length?Math.round(ok.length/runs.length*100):0,avg:ms.length?Math.round(ms.reduce((a,b)=>a+b,0)/ms.length):0,p95:ms.length?ms[Math.min(ms.length-1,Math.floor(ms.length*0.95))]:0,tokens:runs.reduce((a,r)=>a+(r.tokens||0),0),auto:runs.filter(r=>r.route==='AUTOMATED').length,user:runs.filter(r=>r.route==='USER ACTION REQUIRED').length,last:runs.slice(0,10).reverse()};
}
export function recordRun(fid,sim){
 mutate(d=>{const f=d.functions.find(x=>x.id===fid);if(!f)return;f.runs||=clone(f.id==='triage'?SEED_RUNS:[]);f.runs.unshift({id:'r'+Date.now(),when:now(),order:sim.order,ok:sim.ok,ms:sim.ms,tokens:sim.tokens,route:sim.ok?sim.route:'',err:sim.err||''});if(f.runs.length>60)f.runs.length=60;});
}

// ---------- editing: branches, history, undo ----------
const stacks={};
const sk=f=>f.id+'/'+curBranch(f);
export const canUndo=f=>!!(stacks[sk(f)]?.undo.length);
export const canRedo=f=>!!(stacks[sk(f)]?.redo.length);
function targetOf(f){const b=curBranch(f);if(b==='main')return f.blocks||(f.blocks=initialBlocks(f.id));return f.branches[b].blocks;}
function setTarget(f,bl){const b=curBranch(f);if(b==='main')f.blocks=bl;else f.branches[b].blocks=bl;}
/** Applies a change to the blocks (main or the branch). what: text for the history. */
export function editBlocks(fid,fn,what='Edited blocks'){
 mutate(d=>{
  const f=d.functions.find(x=>x.id===fid);if(!f)return;
  const bl=targetOf(f),st=(stacks[sk(f)]||={undo:[],redo:[]});
  st.undo.push(JSON.stringify(bl));if(st.undo.length>40)st.undo.shift();st.redo=[];
  fn(bl,f);f.when=now();
  (f.history||=[]).unshift({id:'h'+Date.now()+Math.random().toString(36).slice(2,4),when:now(),who:ME.name,branch:curBranch(f),what,snap:JSON.stringify(bl)});
  if(f.history.length>25)f.history.length=25;
  f.dirty=true;
 });
}
export function undoRedo(fid,dir){
 mutate(d=>{
  const f=d.functions.find(x=>x.id===fid);if(!f)return;
  const st=stacks[sk(f)];if(!st)return;
  const from=dir==='undo'?st.undo:st.redo,to=dir==='undo'?st.redo:st.undo;
  const prev=from.pop();if(!prev)return;
  to.push(JSON.stringify(targetOf(f)));setTarget(f,JSON.parse(prev));
  (f.history||=[]).unshift({id:'h'+Date.now(),when:now(),who:ME.name,branch:curBranch(f),what:dir==='undo'?'Undo':'Redo',snap:prev});
  if(f.history.length>25)f.history.length=25;f.dirty=true;
 });
}
export function restoreVersion(fid,hid){
 mutate(d=>{
  const f=d.functions.find(x=>x.id===fid);if(!f)return;
  const h=(f.history||[]).find(x=>x.id===hid);if(!h)return;
  const st=(stacks[sk(f)]||={undo:[],redo:[]});st.undo.push(JSON.stringify(targetOf(f)));st.redo=[];
  setTarget(f,JSON.parse(h.snap));
  f.history.unshift({id:'h'+Date.now(),when:now(),who:ME.name,branch:curBranch(f),what:`Restored version of ${h.when}`,snap:h.snap});
  if(f.history.length>25)f.history.length=25;f.dirty=true;
 });
}
export function branchNew(fid,name){
 mutate(d=>{const f=d.functions.find(x=>x.id===fid);if(!f)return;const base=clone(targetOf(f));(f.branches||={})[name]={by:ME.name,created:now(),blocks:clone(base),base:clone(base)};f.branch=name;});
}
export function branchSwitch(fid,name){mutate(d=>{const f=d.functions.find(x=>x.id===fid);if(f)f.branch=name==='main'||!f.branches?.[name]?'main':name;});}
export function branchMerge(fid){
 mutate(d=>{const f=d.functions.find(x=>x.id===fid);const b=f&&curBranch(f);if(!f||b==='main')return;f.blocks=clone(f.branches[b].blocks);delete f.branches[b];f.branch='main';f.when=now();(f.history||=[]).unshift({id:'h'+Date.now(),when:now(),who:ME.name,branch:'main',what:`Merged branch "${b}"`,snap:JSON.stringify(f.blocks)});});
}
export function branchDiscard(fid){mutate(d=>{const f=d.functions.find(x=>x.id===fid);const b=f&&curBranch(f);if(!f||b==='main')return;delete f.branches[b];f.branch='main';});}
export const branchChanges=f=>{const b=curBranch(f);if(b==='main')return 0;const cur=f.branches[b].blocks,base=f.branches[b].base||[];return cur.filter((x,i)=>JSON.stringify(x)!==JSON.stringify(base.find(y=>y.id===x.id))).length+base.filter(x=>!cur.some(y=>y.id===x.id)).length;};
/** Change the model in every block of every function (migration). Returns how many blocks changed. */
export function migrateModel(from,to){
 let n=0;
 mutate(d=>{
  for(const f of d.functions){
   const lists=[f.blocks,...Object.values(f.branches||{}).map(b=>b.blocks)].filter(Boolean);
   let changed=0;
   for(const bl of lists)for(const b of bl)if(b.k==='llm'&&b.model===from){b.model=to;changed++;}
   if(changed){n+=changed;(f.history||=[]).unshift({id:'h'+Date.now()+f.id,when:now(),who:ME.name,branch:curBranch(f),what:`Model migration: ${from} to ${to}`,snap:JSON.stringify(targetOf(f))});f.when=now();}
  }
 });
 return n;
}
/** Models in use by block (functions that use the default chain count too). */
export function modelUsage(){
 const m={};
 for(const f of D().functions){for(const b of (f.blocks||(f.id==='triage'?defaultBlocks():[])))if(b.k==='llm')m[b.model]=(m[b.model]||0)+1;}
 return m;
}

// ---------- typing in a prompt: one undo step and one history entry per edit session ----------
let typing='';
function setPath(o,path,v){const ks=path.split('.');let x=o;for(const k of ks.slice(0,-1))x=x[k]||={};x[ks.at(-1)]=v;}
export function typeEdit(fid,bid,path,value){
 mutate(d=>{
  const f=d.functions.find(x=>x.id===fid);if(!f)return;
  const bl=targetOf(f),key=fid+'/'+bid+'/'+path;
  if(typing!==key){const st=(stacks[sk(f)]||={undo:[],redo:[]});st.undo.push(JSON.stringify(bl));if(st.undo.length>40)st.undo.shift();st.redo=[];typing=key;}
  const b=bl.find(x=>x.id===bid);if(b)setPath(b,path,value);
  f.when=now();f.dirty=true;
 });
}
export function typeEnd(fid,what){
 if(!typing)return;typing='';
 mutate(d=>{
  const f=d.functions.find(x=>x.id===fid);if(!f)return;
  (f.history||=[]).unshift({id:'h'+Date.now()+Math.random().toString(36).slice(2,4),when:now(),who:ME.name,branch:curBranch(f),what,snap:JSON.stringify(targetOf(f))});
  if(f.history.length>25)f.history.length=25;
 });
}
