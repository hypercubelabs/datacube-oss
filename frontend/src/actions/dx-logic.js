// DAT-9 part 3: actions of AIP Logic. Functions (create, rename, delete, publish, settings, model migration), blocks of every kind, inputs as chips, "/" variables
// in prompts, tools with their own settings (objects, actions, function, calculator, date), preview run, metrics, undo, branches and history.
import {DX} from '../data/dx-lumina.js';
import {render} from '../shell/render.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {D,M,mutate,save,remove,now,uniqueId,allTypes,typeById,linksOf,publishVersion,ME} from '../services/dx-data.js';
import {fnById,blocksOf,editBlocks,undoRedo,restoreVersion,branchNew,branchSwitch,branchMerge,branchDiscard,migrateModel,modelUsage,allModels,newTool,simulate,recordRun,outVarOf,snake,typeEdit,typeEnd,curBranch,TIMEZONES,STRATEGIES} from '../services/dx-logic.js';
import {fnTool} from '../services/dx-agent.js';
import {openForm,openConfirm,toast} from './dx-dialog.js';
import {openCaseForm} from './dx-evals.js';
import {removeCase} from '../services/dx-evals.js';
import {logicActions,logicInputs} from './logic-real.js';

const tl=T.lg;
const L=()=>DX.logic;
const go=h=>{location.hash=h.replace(/^#/,'');};
const params=()=>S.ui.params||{};
const fnId=()=>params().fn||'triage';
const block=id=>blocksOf(fnId()).find(b=>b.id===id);
const edit=(fn,what)=>editBlocks(fnId(),fn,what);
const patch=(bid,fn,what)=>edit(bl=>{const b=bl.find(x=>x.id===bid);if(b)fn(b,bl);},what);
const toolsIn=(bl,bid)=>bl.find(x=>x.id===bid)?.tools||[];

/** Preview run on the test object. until: block id for "Run block" (stops there). */
function runSim(until=''){
 const id=fnId(),f=fnById(id);if(!f)return;
 const sim=simulate(f,blocksOf(id),L().test,{until});
 L().result=sim;L().ran=true;
 if(!until)recordRun(id,sim);
 render();
}
function toolForm(bid,i){
 const b=block(bid),tool=b?.tools?.[i];if(!tool)return;
 const set=(fn,what)=>patch(bid,x=>fn(x.tools[i]),what);
 if(tool.n==='Query objects'){
  L().qd={block:bid,idx:i,types:Object.fromEntries(tool.types.map(x=>[x.id,{props:[...x.props],links:[...x.links]}])),open:tool.types[0]?.id};render();return;
 }
 if(tool.n==='Apply actions'){
  const acts=M().actions,vals={confirm:!!tool.confirm,...Object.fromEntries(acts.map(a=>['a_'+a.id,(tool.actions||[]).includes(a.id)]))};
  openForm({title:tl.toolCfgT(tool.n),note:tl.applyNote,vals,fields:[...acts.map(a=>({key:'a_'+a.id,type:'check',label:'',text:`${a.name}${a.status==='Draft'?` (${T.c.status.Draft})`:''}`})),{key:'confirm',type:'check',label:'',text:tl.askConfirm}],label:T.c.save,run(v){
   const sel=acts.filter(a=>v['a_'+a.id]).map(a=>a.id);
   if(!sel.length)return tl.pickAction;
   set(x=>{x.actions=sel;x.confirm=!!v.confirm;},`Configured ${tool.n}`);toast(tl.toolSaved);
  }});
  return;
 }
 if(tool.n==='Call function'){
  const fs=D().functions.filter(x=>x.id!==fnId());
  openForm({title:tl.toolCfgT(tool.n),vals:{fn:tool.fn||fs[0]?.id||''},fields:[{key:'fn',label:tl.f.function,type:'select',options:fs.map(x=>[x.id,x.name])}],label:T.c.save,run(v){if(!v.fn)return tl.noFunction;set(x=>{x.fn=v.fn;},`Configured ${tool.n}`);toast(tl.toolSaved);}});
  return;
 }
 if(tool.n==='Calculator'){
  openForm({title:tl.toolCfgT(tool.n),vals:{dp:tool.dp??2},fields:[{key:'dp',label:tl.f.decimals,type:'number'}],label:T.c.save,run(v){const n=Math.round(+v.dp);if(!(n>=0&&n<=10))return tl.decimalsBad;set(x=>{x.dp=n;},`Configured ${tool.n}`);toast(tl.toolSaved);}});
  return;
 }
 openForm({title:tl.toolCfgT(tool.n),note:tl.dateNote,vals:{tz:tool.tz||TIMEZONES[0],fmt:tool.fmt||'date-time'},fields:[{key:'tz',label:tl.f.tz,type:'select',options:TIMEZONES},{key:'fmt',label:tl.f.dateFmt,type:'select',options:[['date-time',tl.f.dt],['date',tl.f.dOnly]]}],label:T.c.save,run(v){set(x=>{x.tz=v.tz;x.fmt=v.fmt;},`Configured ${tool.n}`);toast(tl.toolSaved);}});
}
function limitsForm(bid,i){
 const b=block(bid),tool=b?.tools?.[i];if(!tool||tool.n!=='Query objects')return;
 const props=tool.types.flatMap(ty=>(typeById(ty.id)?.props||[]).map(p=>[p.key,`${typeById(ty.id).name}.${p.name}`]));
 openForm({title:tl.limitsT,note:tl.limitsNote,vals:{max:tool.limit?.max??1000,sort:tool.limit?.sort||'',dir:tool.limit?.dir||'desc'},fields:[{key:'max',label:tl.f.maxObjects,type:'number',req:true},{key:'sort',label:tl.f.sortBy,type:'select',options:[['',tl.f.noSort],...props]},{key:'dir',label:tl.f.dir,type:'select',options:[['desc',tl.f.desc],['asc',tl.f.asc]]}],label:T.c.save,run(v){
  const n=Math.round(+v.max);if(!(n>=1&&n<=10000))return tl.limitBad;
  patch(bid,x=>{x.tools[i].limit={max:n,sort:v.sort,dir:v.dir};},tl.limitsHist);toast(tl.limitsSaved(n));
 }});
}
const NEW={
 llm:bl=>({k:'llm',title:tl.newTitles.llm,desc:tl.newDescs.llm,model:tl.models[0][0],temp:'0.2',seed:'42',max:'4096',strategy:STRATEGIES[0],sys:'',data:'',outType:'String',tools:[]}),
 fn:()=>({k:'fn',title:tl.newTitles.fn,desc:tl.newDescs.fn,cfg:{type:allTypes()[0]?.id||'order',filters:[]}}),
 sem:()=>({k:'sem',title:tl.newTitles.sem,desc:tl.newDescs.sem,cfg:{docs:['policy'],query:'',topK:3}}),
 call:()=>({k:'call',title:tl.newTitles.call,desc:tl.newDescs.call,cfg:{fn:''}}),
 cond:()=>({k:'cond',title:tl.newTitles.cond,desc:'',cfg:{var:'',op:'is',value:'',skip:1}}),
 loop:()=>({k:'loop',title:tl.newTitles.loop,desc:'',cfg:{over:'',body:1,max:3}})
};
const setIn=(el,key)=>{
 const bid=el.dataset.block,v=el.value;
 if(el.tagName==='SELECT'){
  patch(bid,b=>{
   if(key==='type'){b.cfg.type=v;b.cfg.filters=[];}
   else if(key==='fprop'){b.cfg.filters=v?[{prop:v,op:'is',value:''}]:[];}
   else if(key==='fop'){(b.cfg.filters[0]||={}).op=v;}
   else b.cfg[key]=['topK','skip','body','max'].includes(key)?+v:v;
  },tl.histCfg);
  render();return;
 }
 return v;
};

export const LGA={
 ...logicActions,
 dxLogicNew(){
  openForm({title:tl.newTitle,vals:{name:''},fields:[{key:'name',label:tl.nameL,req:true,ph:tl.namePh},{key:'folder',label:tl.folder,type:'select',options:[tl.folderV]}],label:T.c.create,run(v){
   const name=v.name.trim();
   if(D().functions.some(f=>f.name.toLowerCase()===name.toLowerCase()))return tl.nameTaken;
   const id=uniqueId(name,D().functions.map(f=>f.id));
   save('functions',{id,name,by:ME.name,when:now(),blank:true});L().ran=false;L().result=null;go('#/aip-logic?fn='+id);
  }});
 },
 dxLogicRename(el){
  const f=fnById(el.dataset.id);if(!f)return;
  openForm({title:tl.renameTitle,vals:{name:f.name},fields:[{key:'name',label:tl.nameL,req:true}],label:T.c.save,run(v){
   const name=v.name.trim();
   if(D().functions.some(x=>x.id!==f.id&&x.name.toLowerCase()===name.toLowerCase()))return tl.nameTaken;
   save('functions',{id:f.id,name,when:now()});toast(tl.renamed);
  }});
 },
 dxLogicDelete(el){
  const f=fnById(el.dataset.id);if(!f)return;
  openConfirm({title:tl.deleteTitle,text:tl.deleteText(f.name),label:T.c.delete,run(){remove('functions',f.id);toast(tl.deleted(f.name));if(params().fn)go('#/aip-logic');}});
 },
 dxLogicRun(){runSim();},
 dxLgBlkRun(el){runSim(el.dataset.block);},
 dxLogicClear(){L().ran=false;L().result=null;render();},
 dxLogicPublish(){const id=fnId();mutate(d=>{const f=d.functions.find(x=>x.id===id);if(f){f.version=publishVersion(!!f.published,f.version);f.published=true;f.when=now();f.dirty=false;}});toast(tl.publishToast);render();},
 dxLogicToAgent(){
  const f=fnById(fnId());if(!f)return;
  mutate(d=>{const ag=d.agents.find(a=>a.id==='assist')||d.agents[0];if(!ag)return;ag.tools=ag.tools.map(x=>Array.isArray(x)?{id:'t'+Math.random().toString(36).slice(2,7),kind:'function',name:x[0],cfg:{fn:''},note:x[1]}:x);if(!ag.tools.some(x=>x.kind==='function'&&x.cfg.fn===f.id))ag.tools.unshift(fnTool(f));});
  toast(tl.toAgentToast);go('#/agent-studio?id='+(D().agents.some(a=>a.id==='assist')?'assist':D().agents[0]?.id||''));
 },
 dxLogicSaveCase(){
  // DAT-12: the case goes to the Evals tab (input, expected result and criterion), where it can be run and compared on other models
  const order=L().test,f=fnById(fnId());
  openCaseForm('fn',{name:f?`${f.name} · ${order.slice(-6)}`:order,input:order,criterion:'route',expected:L().ran&&L().result?.ok?L().result.route:'AUTOMATED'});
 },
 dxLogicCase(el){L().test=el.dataset.value;L().ran=false;L().result=null;render();},
 dxLogicCaseDel(el){removeCase(el.dataset.id);render();},
 dxLgRTab(el){L().rtab=el.dataset.value;render();},
 dxLgUndo(){undoRedo(fnId(),'undo');render();},
 dxLgRedo(){undoRedo(fnId(),'redo');render();},
 dxLgRestore(el){restoreVersion(fnId(),el.dataset.value);toast(tl.restored);render();},
 // branches
 dxLgBranchSwitch(el){DX.ui.menu=null;branchSwitch(fnId(),el.dataset.value);L().ran=false;L().result=null;toast(el.dataset.value==='main'?tl.onMain:tl.onBranch(el.dataset.value));render();},
 dxLgBranchNew(){
  DX.ui.menu=null;
  openForm({title:tl.branchNewT,note:tl.branchNote,vals:{name:''},fields:[{key:'name',label:tl.branchName,req:true,ph:tl.branchPh}],label:tl.branchCreate,run(v){
   const name=snake(v.name).replace(/_/g,'-');
   if(name==='main')return tl.branchReserved;
   if(fnById(fnId())?.branches?.[name])return tl.branchTaken;
   branchNew(fnId(),name);toast(tl.branchCreated(name));
  }});
 },
 dxLgBranchMerge(){
  const f=fnById(fnId());if(!f||curBranch(f)==='main')return;DX.ui.menu=null;
  openConfirm({title:tl.mergeT,text:tl.mergeText(curBranch(f)),danger:false,label:tl.mergeBranch,run(){const b=curBranch(f);branchMerge(fnId());toast(tl.merged(b));}});
 },
 dxLgBranchDiscard(){
  const f=fnById(fnId());if(!f||curBranch(f)==='main')return;DX.ui.menu=null;
  openConfirm({title:tl.discardT,text:tl.discardText(curBranch(f)),label:tl.discardBranch,run(){branchDiscard(fnId());toast(tl.discarded);}});
 },
 dxLgSettings(){
  const f=fnById(fnId());if(!f)return;
  openForm({title:tl.settingsT,note:tl.settingsNote,vals:{runAs:f.runAs||'user'},fields:[{key:'runAs',label:tl.f.runAs,type:'select',options:[['user',tl.runAsUser],['project',tl.runAsProject]],hint:tl.f.runAsHint}],label:T.c.save,run(v){save('functions',{id:f.id,runAs:v.runAs,when:now()});toast(tl.settingsSaved);}});
 },
 dxLgMigrate(){
  const use=modelUsage(),from=Object.keys(use);
  if(!from.length){toast(tl.migrateNone);return;}
  const models=allModels().map(m=>m[0]);
  openForm({title:tl.migrateT,note:tl.migrateNote,vals:{from:from[0],to:models.find(x=>x!==from[0])||models[0]},fields:[{key:'from',label:tl.f.fromModel,type:'select',options:from.map(m=>[m,`${m.replace('system.ai.','')} (${tl.blocksN(use[m])})`])},{key:'to',label:tl.f.toModel,type:'select',options:models.map(m=>[m,m.replace('system.ai.','')])}],label:tl.migrate,run(v){
   if(v.from===v.to)return tl.migrateSame;
   const n=migrateModel(v.from,v.to);toast(tl.migrated(n));
  }});
 },
 // blocks
 dxLgAddBlock(el){
  const kind=el.dataset.value,mk=NEW[kind];if(!mk)return;
  edit(bl=>{
   const prev=bl[bl.length-2],inputs=[...bl[0].vars.map(v=>v[0])];
   if(prev&&!['in','cond','loop'].includes(prev.k)&&!inputs.includes(outVarOf(prev)))inputs.push(outVarOf(prev));
   const b={id:kind+Date.now(),inputs:['cond','loop'].includes(kind)?undefined:inputs,...mk(bl)};
   if(b.inputs===undefined)delete b.inputs;
   bl.splice(bl.length-1,0,b);
  },tl.histAdd(tl.newTitles[kind]));
  toast(tl.blkAdded);render();
 },
 dxLgBlkSkip(el){patch(el.dataset.block,b=>{b.skip=!b.skip;},tl.histSkip);render();},
 dxLgBlkCopy(el){edit(bl=>{const i=bl.findIndex(x=>x.id===el.dataset.block);if(i<0)return;const c=structuredClone(bl[i]);c.id=bl[i].k+Date.now();c.title=bl[i].title+' '+tl.copySuffix;if(c.v)c.v=snake(c.title);bl.splice(i+1,0,c);},tl.blkCopied);toast(tl.blkCopied);render();},
 dxLgBlkDel(el){
  const bid=el.dataset.block,b=block(bid);if(!b)return;
  openConfirm({title:tl.deleteBlockT,text:tl.deleteBlockText(b.title),label:T.c.delete,run(){
   edit(bl=>{const i=bl.findIndex(x=>x.id===bid);if(i>=0)bl.splice(i,1);const o=bl.find(x=>x.k==='out');if(o&&o.sel===bid)o.sel=bl.find(x=>x.k==='llm')?.id||'';},tl.histDel(b.title));
   toast(tl.blkDeleted);
  }});
 },
 dxLgBlkEdit(el){
  const bid=el.dataset.block,b=block(bid);if(!b)return;
  const hasVar=!['cond','loop','in','out'].includes(b.k);
  openForm({title:tl.editBlockT,wide:true,vals:{title:b.title,desc:b.desc||'',v:outVarOf(b)},fields:[{key:'title',label:tl.nameL,req:true},{key:'desc',label:tl.desc,type:'textarea'},...(hasVar?[{key:'v',label:tl.f.outVar,req:true,hint:tl.f.outVarHint}]:[])],run(v){
   const nv=snake(v.v||b.title),old=outVarOf(b);
   if(hasVar&&nv!==old&&blocksOf(fnId()).some(x=>x.id!==bid&&x.k!=='in'&&outVarOf(x)===nv))return tl.varTaken;
   edit(bl=>{
    const x=bl.find(y=>y.id===bid);if(!x)return;
    x.title=v.title.trim();x.desc=v.desc.trim();
    if(hasVar&&nv!==old){
     x.v=nv;
     const re=new RegExp('\\{\\{'+old+'(?=[}.])','g');
     for(const o of bl){
      if(o.inputs)o.inputs=o.inputs.map(n=>n===old?nv:n);
      for(const k of ['sys','data'])if(o[k])o[k]=o[k].replace(re,'{{'+nv);
      if(o.cfg?.query)o.cfg.query=o.cfg.query.replace(re,'{{'+nv);
     }
    }
   },tl.histEdit(v.title));
   toast(tl.blkSaved);
  }});
 },
 dxLgInputDel(el){patch(el.dataset.block,b=>{b.inputs=(b.inputs||[]).filter(x=>x!==el.dataset.value);},tl.histInputs);render();},
 dxLgInAdd(){
  openForm({title:tl.addInputT,vals:{name:'',type:'Order'},fields:[{key:'name',label:tl.varName,req:true,hint:tl.varHint},{key:'type',label:tl.varType,type:'select',options:[...allTypes().map(x=>x.name),'String','Number','Date']}],label:T.c.add,run(v){
   const name=v.name.trim().replace(/\s+/g,'_').toLowerCase();
   if(!/^[a-z][a-z0-9_]*$/.test(name))return tl.varBad;
   if(blocksOf(fnId())[0].vars.some(x=>x[0]===name))return tl.varTaken;
   edit(bl=>{bl[0].vars.push([name,v.type]);},tl.histAdd(name));toast(tl.inputAdded);
  }});
 },
 dxLgInDel(el){edit(bl=>{bl[0].vars.splice(+el.dataset.value,1);},tl.histInputs);render();},
 dxLgOutType(el){edit(bl=>{const o=bl.find(x=>x.k==='out');if(o)o.type=el.dataset.value;},tl.histOut);render();},
 // "/" in a prompt
 dxLgSlashPick(el){
  const sl=L().slash;if(!sl)return;
  const name=el.dataset.value;
  patch(sl.block,(b)=>{
   const path=sl.field.split('.');let o=b;for(const k of path.slice(0,-1))o=o[k];
   const txt=String(o[path.at(-1)]||''),i=txt[sl.pos]==='/'?sl.pos:txt.lastIndexOf('/');
   o[path.at(-1)]=i<0?txt+`{{${name}}}`:txt.slice(0,i)+`{{${name}}}`+txt.slice(i+1);
   b.inputs||=[];if(!b.inputs.includes(name.split('.')[0])&&b.k!=='cond')b.inputs.push(name.split('.')[0]);
  },tl.histSlash(name));
  L().slash=null;render();
 },
 // tools
 dxLgToolMenu(el){L().toolMenu=L().toolMenu===el.dataset.value?null:el.dataset.value;render();},
 dxLgAddTool(el){
  const [name]=tl.toolMenu[+el.dataset.value],bid=el.dataset.block;
  let idx=0;
  patch(bid,b=>{b.tools.push(newTool(name));idx=b.tools.length-1;},tl.histAdd(name));
  L().toolMenu=null;toast(tl.toolAdded);
  if(name!=='Calculator tool')toolForm(bid,idx);else render();
 },
 dxLgToolCfg(el){toolForm(el.dataset.block,+el.dataset.value);},
 dxLgToolLimits(el){limitsForm(el.dataset.block,+el.dataset.value);},
 dxLgToolDel(el){patch(el.dataset.block,b=>{b.tools.splice(+el.dataset.value,1);},tl.histTool);render();},
 // query tool dialog
 dxLgQOpen(el){const q=L().qd;if(q){q.open=el.dataset.value;render();}},
 dxLgQAll(el){
  const q=L().qd;if(!q)return;const [kind,id]=el.dataset.value.split(':'),st=q.types[id],x=typeById(id);if(!st||!x)return;
  if(kind==='props')st.props=x.props.map(p=>p.key);else st.links=[...new Set([...st.links,...linksOf(id).map(l=>l.id)])];
  render();
 },
 dxLgQNone(el){const q=L().qd;if(!q)return;const [kind,id]=el.dataset.value.split(':'),st=q.types[id];if(!st)return;st[kind]=[];render();},
 dxLgQClose(){L().qd=null;render();},
 dxLgQSave(){
  const q=L().qd;if(!q)return;
  const types=Object.entries(q.types).map(([id,x])=>({id,props:[...x.props],links:[...x.links]}));
  if(!types.length){toast(tl.pickType);return;}
  patch(q.block,b=>{b.tools[q.idx].types=types;},tl.histQuery);
  L().qd=null;toast(tl.toolSaved);render();
 },
 // models
 dxLgModelOpen(el){const m=L().modelOpen;m[el.dataset.value]=!m[el.dataset.value];render();},
 dxLgModelDlg(el){L().modelDlg=el.dataset.value;const b=block(el.dataset.value);L().mHi=b?.model||'';L().mq='';render();},
 dxLgModelHi(el){L().mHi=el.dataset.value;render();},
 dxLgModelClose(){L().modelDlg=null;render();},
 dxLgModelUse(){const id=L().modelDlg,hi=L().mHi;patch(id,b=>{if(hi)b.model=hi;},tl.histModel);L().modelDlg=null;render();},
 dxLgEndpoint(){
  openForm({title:tl.endpointT,note:tl.endpointNote,vals:{name:'',url:'https://'},fields:[{key:'name',label:tl.nameL,req:true,ph:'my-tuned-model'},{key:'url',label:tl.f.url,req:true}],label:T.c.add,run(v){
   const name=snake(v.name).replace(/_/g,'-');
   if(!/^https?:\/\/\S+$/.test(v.url.trim()))return tl.endpointBad;
   if(allModels().some(m=>m[0]==='endpoint.'+name))return tl.endpointTaken;
   mutate(d=>{(d.endpoints||=[]).push({id:'ep'+Date.now(),name,url:v.url.trim()});});
   L().mHi='endpoint.'+name;toast(tl.endpointAdded);
  }});
 }
};
export const LGI={
 ...logicInputs,
 dxLogicQuery(el){L().q=el.value;render();},
 dxLogicTest(el){L().test=el.value;L().ran=false;L().result=null;render();},
 dxLgModelQuery(el){L().mq=el.value;render();},
 dxLgOutSel(el){edit(bl=>{const o=bl.find(x=>x.k==='out');if(o)o.sel=el.value;},tl.histOut);},
 dxLgRoute(el){edit(bl=>{const o=bl.find(x=>x.k==='out');if(!o)return;(o.route||={mode:'auto',prop:'days_late',op:'>',value:'3'})[el.dataset.key]=el.value;},tl.histRoute);if(el.tagName==='SELECT')render();},
 dxLgInputAdd(el){if(!el.value)return;patch(el.dataset.block,b=>{b.inputs=[...(b.inputs||[]),el.value];},tl.histInputs);render();},
 dxLgDoc(el){patch(el.dataset.block,b=>{const d=new Set(b.cfg.docs||[]);if(el.checked)d.add(el.dataset.value);else d.delete(el.dataset.value);b.cfg.docs=[...d];},tl.histCfg);render();},
 dxLgField(el,ev){
  const bid=el.dataset.block,key=el.dataset.key;
  if(el.tagName==='SELECT'){patch(bid,b=>{b[key]=el.value;},tl.histCfg);render();return;}
  if(ev?.type==='change'){typeEnd(fnId(),tl.histCfg);return;}
  typeEdit(fnId(),bid,key,el.value);
 },
 dxLgCfg(el,ev){
  const key=el.dataset.key,bid=el.dataset.block;
  if(setIn(el,key)===undefined)return;
  if(ev?.type==='change'){typeEnd(fnId(),tl.histCfg);return;}
  const path=key==='fval'?'cfg.filters.0.value':'cfg.'+key;
  typeEdit(fnId(),bid,path,['topK','skip','body','max'].includes(key)?+el.value:el.value);
 },
 dxLgText(el,ev){
  const bid=el.dataset.block,field=el.dataset.field;
  if(ev?.type==='change'){typeEnd(fnId(),tl.histPrompt);return;}
  typeEdit(fnId(),bid,field,el.value);
  const pos=el.selectionStart,sl=L().slash;
  if(el.value[pos-1]==='/'){L().slash={block:bid,field,pos:pos-1};render();}
  else if(sl&&el.value[sl.pos]!=='/'){L().slash=null;render();}
 },
 dxLgQType(el){
  const q=L().qd;if(!q)return;const id=el.dataset.value,x=typeById(id);
  if(el.checked){q.types[id]={props:(x?.props||[]).map(p=>p.key),links:[]};q.open=id;}
  else{delete q.types[id];if(q.open===id)q.open=Object.keys(q.types)[0];}
  render();
 },
 dxLgQProp(el){const q=L().qd,st=q?.types[el.dataset.type];if(!st)return;st.props=el.checked?[...new Set([...st.props,el.dataset.value])]:st.props.filter(x=>x!==el.dataset.value);render();},
 dxLgQLink(el){const q=L().qd,st=q?.types[el.dataset.type];if(!st)return;st.links=el.checked?[...new Set([...st.links,el.dataset.value])]:st.links.filter(x=>x!==el.dataset.value);render();}
};
