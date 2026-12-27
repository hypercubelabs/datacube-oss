// DAT-9 part 3: logic of the Agent Studio. Tools with settings (object query, semantic search, function, action, commands), application state as context,
// the simulated answers (build from the real objectives and from the tools that are configured), and registered sessions. Pure logic: no HTML.
import {D,mutate,now,typeById,objectsOf,objId,val,M} from './dx-data.js';
import {workshopState,modById,varById,setValue,addDays} from './dx-ws.js';
import {xs,exploreRows} from './dx-explore.js';
import {semanticSearch,DOCS,docById,simulate,blocksOf,fnById} from './dx-logic.js';
import {actionById,defaults,executeAction} from './dx-actions.js';
import {T} from '../core/foundry-strings.js';

const tg=T.ag;
export const TOOL_KINDS=['objects','semantic','function','action','commands'];
export const COMMANDS=[['open_object','Open an object'],['navigate','Go to a page of the application'],['filter','Filter the table']];
const rid=()=>'t'+Math.random().toString(36).slice(2,8);
/** Tool in the current shape. Agents saved before tools had settings kept [name, description] pairs. */
export function normAgentTool(x){
 if(!Array.isArray(x))return x;
 const [name,note]=x;
 if(/^Query/i.test(name))return {id:rid(),kind:'objects',name,note,cfg:{types:['order','supplier','delivery'],limit:100}};
 if(/^Semantic/i.test(name))return {id:rid(),kind:'semantic',name,note,cfg:{docs:['aurora','policy'],topK:3}};
 if(/^Reschedule|^Escalate|^Cancel/i.test(name))return {id:rid(),kind:'action',name,note,cfg:{action:/Escalate/i.test(name)?'escalate':/Cancel/i.test(name)?'cancel':'reschedule',confirm:true}};
 if(/Triage|function/i.test(note||name))return {id:rid(),kind:'function',name,note,cfg:{fn:D().functions.find(f=>f.name===name)?.id||'triage'}};
 return {id:rid(),kind:'commands',name,note,cfg:{allowed:['open_object','navigate','filter']}};
}
export const toolsOf=ag=>(ag?.tools||[]).map(normAgentTool);
export const fnTool=f=>({id:rid(),kind:'function',name:f.name,note:tg.fnNote,cfg:{fn:f.id}});
export function newAgentTool(kind){
 const names={objects:'Query objects',semantic:'Semantic search',function:'Call function',action:'Apply action',commands:'Application commands'};
 const cfg={objects:{types:['order'],limit:100},semantic:{docs:DOCS.slice(0,2).map(d=>d.id),topK:3},function:{fn:D().functions[0]?.id||''},action:{action:M().actions.find(a=>a.status!=='Draft')?.id||'',confirm:true},commands:{allowed:['open_object','navigate','filter']}}[kind];
 return {id:rid(),kind,name:names[kind],note:'',cfg};
}
export function toolSummary(x){
 const c=x.cfg||{};
 if(x.kind==='objects')return tg.sumObjects((c.types||[]).map(id=>typeById(id)?.name||id).join(', ')||tg.none,c.limit);
 if(x.kind==='semantic')return tg.sumSemantic((c.docs||[]).map(id=>docById(id)?.name||id).join(', ')||tg.none,c.topK);
 if(x.kind==='function')return tg.sumFunction(fnById(c.fn)?.name||tg.none);
 if(x.kind==='action')return tg.sumAction(actionById(c.action)?.name||tg.none,!!c.confirm);
 return tg.sumCommands((c.allowed||[]).map(k=>COMMANDS.find(z=>z[0]===k)?.[1]||k).join(', ')||tg.none);
}

// ---------- application state as context ----------
export function explorerState(typeId='order'){
 const t=typeById(typeId);if(!t)return null;
 const st=xs(typeId),rows=exploreRows(typeId,st);
 return {source:'explorer',module:tg.explorerName,type:typeId,typeName:t.name,ids:rows.map(r=>objId(t,r)),n:rows.length,filters:st.filters.map(f=>({prop:f.prop,value:f.value,label:`${t.props.find(p=>p.key===f.prop)?.name||f.prop} ${f.op}`})),selected:st.sel?.[0]||''};
}
/** What the application shows now, if the agent receives it. */
export function appContext(state){
 if(!state?.on)return null;
 return state.source==='explorer'?explorerState():workshopState();
}
export const contextText=c=>c?tg.ctxLine(c.n,c.typeName,c.filters.map(f=>`${f.label||f.prop}: ${f.value}`).join('; ')||tg.noFilters,c.selected):tg.ctxOff;

// ---------- answers ----------
const orderIn=(text,ctx)=>{
 const m=/(?:lum-)?(?:\d{4}-)?(\d{6})/i.exec(text);
 if(m)return D().orders.find(o=>o.id.endsWith(m[1]))||null;
 if(ctx?.selected)return D().orders.find(o=>o.id===ctx.selected)||null;
 return null;
};
const shortDate=iso=>{const m=/^\d{4}-(\d\d)-(\d\d)$/.exec(iso||'');return m?`${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[1]-1]} ${+m[2]}`:iso;};
function dateIn(text,fallback){
 const iso=/(\d{4}-\d\d-\d\d)/.exec(text);if(iso)return iso[1];
 const mo=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'],m=new RegExp('('+mo.join('|')+')[a-z]*\\s+(\\d{1,2})','i').exec(text);
 if(m)return `2026-${String(mo.indexOf(m[1].toLowerCase())+1).padStart(2,'0')}-${String(+m[2]).padStart(2,'0')}`;
 return fallback;
}
const A=(text,o={})=>({role:'agent',text,sources:[],tool:tg.noTool,...o});
/** The agent's reply to a message, from its tools and the application state. */
export function answer(ag,text,ctx){
 const tools=toolsOf(ag),q=text.toLowerCase(),of=k=>tools.filter(x=>x.kind===k);
 const base={ctx:contextText(ctx)};
 // 1. commands: operate the application
 const cmds=of('commands');
 const open=/\b(open|go to)\b/.test(q),show=/\b(show|go to|navigate)\b.*\b(map|alerts?|proposals?|queue|materials?|mining|automation)\b/.test(q),flt=/\bfilter\b/.test(q);
 if((open||show||flt)&&!/resched/.test(q)){
  const allowed=cmds.flatMap(c=>c.cfg.allowed||[]);
  if(show){
   if(!allowed.includes('navigate'))return A(tg.cmdDenied(tg.cmdNavigate),{...base,tool:tg.noTool});
   const page=/map/.test(q)?'map':/alert/.test(q)?'alerts':/proposal/.test(q)?'proposals':/material/.test(q)?'materials':/mining/.test(q)?'mining':/automation/.test(q)?'ai':'queue';
   return A(tg.cmdNavigated(tg.pages[page]),{...base,tool:cmds[0].name,nav:`#/workshop?mode=app&id=m1&page=${page}`});
  }
  if(flt){
   if(!allowed.includes('filter'))return A(tg.cmdDenied(tg.cmdFilter),{...base});
   const st=['late','open','delivered','rescheduled'].find(s=>q.includes(s));
   if(!st)return A(tg.cmdFilterWhich,{...base,tool:cmds[0].name});
   const m=modById('m1');
   if(m&&varById(m,'fStatus'))setValue(m,'fStatus',st[0].toUpperCase()+st.slice(1));
   return A(tg.cmdFiltered(st),{...base,tool:cmds[0].name,nav:'#/workshop?mode=app&id=m1'});
  }
  if(open){
   if(!allowed.includes('open_object'))return A(tg.cmdDenied(tg.cmdOpen),{...base});
   const o=orderIn(text,ctx);
   if(!o)return A(tg.cmdWhichOrder,{...base,tool:cmds[0]?.name||tg.noTool});
   return A(tg.cmdOpened(o.id),{...base,tool:cmds[0].name,nav:`#/object/order/${encodeURIComponent(o.id)}`,sources:[`${o.id} · ${o.customer}`]});
  }
 }
 // 2. actions
 const act=/resched|postpone|move .*to/.test(q)?'reschedule':/cancel/.test(q)?'cancel':/escalat/.test(q)?'escalate':'';
 if(act){
  const tool=of('action').find(x=>x.cfg.action===act);
  if(!tool)return A(tg.noActionTool(tg.actionVerb[act]),{...base});
  const o=orderIn(text,ctx);
  if(!o)return A(tg.whichOrder,{...base,tool:tool.name});
  const date=act==='reschedule'?dateIn(text,addDays(o.due,5)):'';
  const exec={action:act,order:o.id,date};
  const label=act==='reschedule'?tg.willResched(o.id,shortDate(date)):act==='cancel'?tg.willCancel(o.id):tg.willEscalate(o.id);
  if(tool.cfg.confirm)return A(label+' '+tg.askConfirm,{...base,tool:tg.toolAwaiting(tool.name),confirm:true,exec,sources:[tg.policySrc]});
  const r=runExec(exec);
  return A(r.error||tg.doneMsg(o.id),{...base,tool:tg.toolExecuted(tool.name),done:!r.error,exec});
 }
 // 3. questions about what the application shows
 if(ctx&&/(this view|current|selected|filtered|these|on screen|in the app|how many|summar)/.test(q)){
  const lines=ctx.ids.slice(0,3).map(id=>`${id}${(()=>{const o=D().orders.find(x=>x.id===id);return o?' · '+o.customer:'';})()}`);
  return A(tg.ctxAnswer(ctx.n,ctx.typeName,ctx.filters.map(f=>`${f.label||f.prop} = ${f.value}`).join(', ')||tg.noFilters,ctx.selected),{...base,sources:lines,tool:tg.ctxTool(ctx.source==='explorer'?tg.explorerName:ctx.module)});
 }
 // 4. policies (semantic search)
 const sem=of('semantic');
 if(/(polic|sla|terms|contract|penalt|clause|allowed|rule)/.test(q)){
  if(!sem.length)return A(tg.noSemanticTool,{...base});
  const ps=semanticSearch(text,[...new Set(sem.flatMap(s=>s.cfg.docs||[]))],Math.max(...sem.map(s=>+s.cfg.topK||3)));
  if(!ps.length)return A(tg.noPassage,{...base,tool:sem[0].name});
  return A(tg.passageAnswer(ps[0].doc,ps[0].page,ps[0].text),{...base,tool:sem[0].name,sources:ps.map(p=>`${p.doc} · p.${p.page} (${p.sim})`)});
 }
 // 5. functions
 const fns=of('function');
 if(/(triage|classif|analy[sz]e|risk|diagnos)/.test(q)){
  if(!fns.length)return A(tg.noFunctionTool,{...base});
  const fn=fnById(fns[0].cfg.fn);if(!fn)return A(tg.fnMissing,{...base,tool:fns[0].name});
  const o=orderIn(text,ctx)||D().orders.find(x=>x.status==='Late')||D().orders[0];
  const sim=simulate(fn,blocksOf(fn.id),o.id);
  if(!sim.ok)return A(tg.fnFailed(fn.name,sim.err),{...base,tool:fns[0].name});
  return A(tg.fnAnswer(fn.name,o.id,sim.final,sim.route),{...base,tool:tg.fnTool(fn.name),sources:[`${o.id} · ${o.customer}`]});
 }
 // 6. object query
 const ot=of('objects');
 if(/(late|delay|order|supplier|customer|aurora|valley|serra|coastal|how many|which)/.test(q)){
  if(!ot.length)return A(tg.noObjectsTool,{...base});
  const allowed=new Set(ot.flatMap(x=>x.cfg.types||[])),lim=Math.min(...ot.map(x=>+x.cfg.limit||100));
  const type=/customer/.test(q)&&!/order/.test(q)?'customer':/supplier/.test(q)&&!/late|order|delay/.test(q)?'supplier':'order';
  if(!allowed.has(type))return A(tg.noTypeAccess(typeById(type)?.plural||type),{...base,tool:ot[0].name});
  if(type!=='order'){
   const rows=objectsOf(type).slice(0,lim),t=typeById(type);
   return A(tg.listAnswer(rows.length,t.plural||t.name),{...base,tool:ot[0].name,sources:rows.slice(0,3).map(r=>String(val(type,r,t.props.find(p=>p.title)?.key||t.props[0].key)))});
  }
  const sup=objectsOf('supplier').find(s=>q.includes(String(s.name).toLowerCase())||q.includes(String(s.name).toLowerCase().split(' ')[0]));
  let rows=objectsOf('order').slice(0,lim).filter(o=>/late|delay/.test(q)?o.status==='Late':true);
  if(sup)rows=rows.filter(o=>o.supplier===sup.name);
  rows.sort((a,b)=>b.days-a.days);
  const top=rows[0];
  return A(rows.length?tg.orderAnswer(rows.length,sup?.name,top.id,top.customer,top.days):tg.noRows,{...base,tool:ot[0].name,sources:rows.slice(0,3).map(o=>`${o.id} · ${o.customer}`)});
 }
 return A(tg.noAnswer,{...base});
}
/** Runs the action confirmed in the chat. */
export function runExec(ex){
 const a=actionById(ex.action);if(!a)return {error:T.act.notFound};
 const vals={...defaults(a)};
 if(ex.action==='reschedule'){vals['new-date']=ex.date;vals.reason='Assistant';}
 return executeAction(ex.action,vals,ex.order,{who:'Assistant'});
}

// ---------- sessions ----------
export const sessionsOf=agId=>(D().sessions||[]).filter(s=>s.agent===agId);
export function searchSessions(agId,q){
 const w=String(q||'').toLowerCase().trim(),all=sessionsOf(agId);
 return w?all.filter(s=>s.title.toLowerCase().includes(w)||s.msgs.some(m=>String(m.text).toLowerCase().includes(w))):all;
}
/** Saves the messages of a session (creates it on the first message). Returns the session id. */
export function saveSession(agId,sid,msgs,ctxLabel){
 let id=sid;
 mutate(d=>{
  d.sessions||=[];
  let s=id&&d.sessions.find(x=>x.id===id);
  if(!s){id='ses'+Date.now();s={id,agent:agId,title:'',when:now(),ctx:ctxLabel||'',msgs:[]};d.sessions.unshift(s);}
  s.msgs=JSON.parse(JSON.stringify(msgs));s.when=now();
  s.title=(msgs.find(m=>m.role==='user')?.text||tg.emptySession).slice(0,60);
  if(d.sessions.length>100)d.sessions.length=100;
 });
 return id;
}
export const deleteSession=id=>mutate(d=>{d.sessions=(d.sessions||[]).filter(s=>s.id!==id);});
