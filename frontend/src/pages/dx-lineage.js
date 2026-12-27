// DAT-10 / DAT-240: Data Lineage, Workflow Lineage (real graph of GET /v1/lineage-graph), object type graph (Object Explorer) and the "Open in..." menu.
// Everything is drawn by the reusable graph (pages/dx-graph.js); the model comes from services/dx-lineage.js. Events live in actions/dx-lineage.js.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import '../core/foundry-strings-lineage.js';
import {t as tr,formatDate} from '../core/i18n.js';
import {M,typeById,allTypes,typeCount,linksOf} from '../services/dx-data.js';
import * as L from '../services/dx-lineage.js';
import {tabsFor,detail} from '../services/lineage-details.js';
import {lineageState} from '../actions/lineage-real.js';
import {openInItems} from '../services/dx-openin.js';
import {skeleton} from '../shell/skeletons.js';
import {dxi,head,badge,kv,searchBox,tabs,empty,menuBtn,menuLink,statusBadge,num} from './dx-kit.js';
import {graphHtml,gst} from './dx-graph.js';
import {render} from '../shell/render.js';

const t=T.ln;
/** State of each graph on screen (selection and zoom live in the graph module itself). */
export const LS={};
export const vs=gid=>LS[gid]||(LS[gid]={focusKey:undefined,shown:null,hist:[],levels:2,dir:'both',fq:'',tab:'overview',wq:'',impact:false,prop:''});
const compact=n=>n>=1000?(n>=10000?Math.round(n/1000):Math.round(n/100)/10)+'k':String(n);
const params=()=>S.ui.params||{};
const KIND={type:'type',action:'action',fn:'fn',app:'app',analysis:'analysis',auto:'auto'};
const ctxOf=n=>['dataset','raw'].includes(n.cat)&&n.path?'table:'+n.path:KIND[n.cat]?`${KIND[n.cat]}:${n.raw}`:'';
const kindOfNode=n=>ctxOf(n).split(':')[0];
const critSelect=(act,gid,cur,labels,keys)=>`<select class="dx-input sm" data-in="${act}" data-g="${esc(gid)}" aria-label="${esc(t.colorBy)}">${keys.map(k=>`<option value="${k}" ${k===cur?'selected':''}>${esc(labels[k])}</option>`).join('')}</select>`;

// ---------- "Open in..." menu ----------
/** Button with the menu "Open in..." for an item (table, type, object, app, action, fn, analysis, auto). */
export function openInMenu(kind,id,{cls='btn dx-sm',label=t.openIn}={}){
 const items=openInItems(kind,id);
 if(!items.length)return '';
 return menuBtn('openin:'+kind+':'+id,label,items.map(i=>menuLink(i.label,i.href)).join(''),{cls,icon:'around'});
}

// ---------- shared pieces ----------
const buildBadge=b=>badge(t.buildNames[b]||b,{ok:'ok',running:'info',failed:'bad',stale:'warn'}[b]||'gray');
const healthBadge=h=>badge(t.healthNames[h]||h,{healthy:'ok',critical:'bad',unknown:'warn'}[h]||'gray');
const markBadge=m=>badge(t.markNames[m]||m,{public:'ok',internal:'info',restricted:'warn'}[m]||'gray');
const legendFor=(values,labels)=>values.map(([key,tone])=>({key,label:labels[key]||key,tone}));
const when=v=>v?esc(formatDate(v)):'—';
/** Loading, error and truncated states shared by the two pages (the graph comes from actions/lineage-real.js). */
function loadState(title,sub,icon){
 const header=head(title,{sub:esc(sub),icon,actions:`<button class="btn dx-sm" data-a="lineageRefresh">${esc(tr('lineage.refresh'))}</button>`});
 if(lineageState.status==='idle'||lineageState.status==='loading')return `<div class="dx-page ln">${header}${skeleton(tr('lineage.loading'))}</div>`;
 if(lineageState.status==='error')return `<div class="dx-page ln">${header}${empty(tr('lineage.error'),lineageState.error,`<button class="btn" data-a="lineageRefresh">${esc(tr('lineage.retry'))}</button>`)}</div>`;
 return '';
}
const truncatedBanner=()=>lineageState.truncated?`<p class="dx-banner warn" role="status">${dxi('warn')}<span>${esc(tr('lineage.truncated'))}</span></p>`:'';

// ---------- Data Lineage ----------
function initialShown(g,focus,up=4,down=2){
  const s=new Set([focus]);
  L.reach(g,focus,'up',up).ids.forEach(x=>s.add(x));
  L.reach(g,focus,'down',down).ids.forEach(x=>s.add(x));
  return s;
}
const cols=key=>tr(key).split('|');
function tabBody(n,tab){
 if(tab==='overview')return '';
 if(tab==='health'){
  const q=n.health==='healthy'?'passed':n.health==='critical'?'quarantined':'unknown';
  return `<p>${healthBadge(n.health)} ${esc(tr('lineage.health.'+q))}</p><div class="dx-btnrow"><a class="btn dx-sm" href="#/governance/data-quality-monitoring">${esc(tr('lineage.healthOpen'))}</a></div>`;
 }
 const d=detail(n,tab);
 if(d.status==='loading')return `<p class="dx-mute" role="status">${esc(tr('lineage.tabLoading'))}</p>`;
 if(d.status==='error')return `<div class="dx-banner warn">${dxi('warn')}<span>${esc(tr('lineage.tabError'))}: ${esc(d.error)}</span></div><button class="btn dx-sm" data-a="dxLnTabRetry" data-g="lineage" data-value="${esc(tab)}">${esc(tr('lineage.retry'))}</button>`;
 const v=d.value;
 const table=(heads,rows)=>`<div class="ln-scroll"><div class="dx-table" style="--cols:repeat(${heads.length},minmax(110px,1fr))"><div class="dx-tr h">${heads.map(c=>`<span>${esc(c)}</span>`).join('')}</div>${rows.map(r=>`<div class="dx-tr">${r.map(c=>`<span>${c}</span>`).join('')}</div>`).join('')}</div></div>`;
 if(tab==='preview'){
  if(!v?.length)return `<p class="dx-mute">${esc(tr('lineage.previewEmpty'))}</p>`;
  const names=Object.keys(v[0]);
  return `<p class="dx-mute">${esc(tr('lineage.previewNote',{name:n.path||n.title}))}</p>${table(names,v.map(r=>names.map(k=>esc(r[k]??''))))}`;
 }
 if(tab==='history'){
  if(!v?.length)return `<p class="dx-mute">${esc(tr('lineage.historyEmpty'))}</p>`;
  return table(cols('lineage.historyCols'),v.map(h=>[`<code>${esc(h.version)}</code>`,esc(h.operation||'—'),esc(h.actor||'—'),h.rowCount==null?'—':num(h.rowCount),when(h.committedAt)]));
 }
 if(tab==='builds'){
  const top=n.build!=='none'?`<p>${esc(tr('lineage.buildState',{state:t.buildNames[n.build]||n.build}))} ${buildBadge(n.build)}</p>`:'';
  if(!v?.length)return `${top}<p class="dx-mute">${esc(tr('lineage.buildsEmpty'))}</p>`;
  if(n.kind==='job')return top+table(cols('lineage.jobRunCols'),v.map(r=>[`<a href="#/jobs-and-pipelines?id=${encodeURIComponent(n.raw)}&run=${encodeURIComponent(r.id)}"><code>${esc(r.id)}</code></a>`,statusBadge(r.status),when(r.createdAt),when(r.finishedAt)]));
  return top+table(cols('lineage.buildCols'),v.map(h=>[`<code>${esc(h.version)}</code>`,`<a href="#/runs?id=${encodeURIComponent(h.producerRun)}"><code>${esc(h.producerRun)}</code></a>`,h.rowCount==null?'—':num(h.rowCount),when(h.committedAt)]));
 }
 if(tab==='code')return v?`<p class="dx-mute">${esc(tr('lineage.codeNote'))}</p><pre class="ln-code"><code>${esc(v)}</code></pre>`:`<p class="dx-mute">${esc(tr('lineage.codeEmpty'))}</p>`;
 return '';
}
function bottomPanel(g,n,st,gid){
 const avail=tabsFor(n),cur=avail.includes(st.tab)?st.tab:'overview';
 const items=avail.map(k=>[k,t.tabs[k]]);
 const body=cur==='overview'?`<div class="ln-ov">${nodePanel(g,n,gid)}</div>`:tabBody(n,cur);
 return `<section class="dx-box ln-bottom" aria-label="${esc(t.tabsLabel)}"><header><h3>${esc(n.title)}</h3><span class="dx-mute">${esc(t.catLabels[n.cat])}</span></header>${tabs(items,cur,'dxLnTab',`data-g="${esc(gid)}"`)}<div class="ln-bbody" role="tabpanel">${body}</div></section>`;
}
function nodePanel(g,n,gid){
 const rows=[[t.kv.category,esc(t.catLabels[n.cat])]];
 if(n.path)rows.push([t.kv.path,`<code>${esc(n.path)}</code>`]);
 if(n.adapter)rows.push([tr('lineage.kvAdapter'),esc(n.adapter)]);
 if(n.version)rows.push([tr('lineage.kvVersion'),`<code>${esc(n.version)}</code>`]);
 if(n.cols.length)rows.push([tr('lineage.kvColumns'),String(n.cols.length)]);
 if(n.build!=='none')rows.push([t.kv.build,buildBadge(n.build)]);
 if(n.health!=='none')rows.push([t.kv.health,healthBadge(n.health)]);
 if(n.mark!=='none')rows.push([tr('lineage.kvMarking'),markBadge(n.mark)]);
 if(n.state&&n.kind!=='dataset')rows.push([tr('lineage.kvStatus'),esc(n.state)]);
 if(n.at)rows.push([tr('lineage.kvActivity'),when(n.at)]);
 const near=(dir)=>(dir==='up'?g.inn:g.out)[n.id]||[];
 const list=(dir,lab)=>`<h4 class="dx-mute">${esc(lab)} <span class="dx-count">${near(dir).length}</span></h4>${near(dir).length?`<ul class="dx-ul">${near(dir).map(i=>`<li>${badge(t.catLabels[g.byId[i].cat],'gray')}<button class="dx-link" data-a="dxLnPick" data-g="${esc(gid)}" data-value="${esc(i)}">${esc(g.byId[i].title)}</button></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.noneConnected)}</p>`}`;
 const kind=kindOfNode(n);
 return `<div>${kv(rows)}<div class="dx-btnrow">${n.href?`<a class="btn dx-sm" href="${esc(n.href)}">${esc(t.openItem)}</a>`:''}${kind?openInMenu(kind,n.raw??n.path):''}<button class="btn dx-sm" data-a="dxLnFocus" data-g="${esc(gid)}" data-value="${esc(n.id)}">${esc(t.focusHere)}</button></div></div><div>${list('up',t.kv.parents)}</div><div>${list('down',t.kv.children)}</div>`;
}
/** The Data Lineage graph with its tools and bottom panel. `focus` is a node id (server id or tbl:, ty:, ap:...). */
export function lineageView({gid,focus}){
 const st=vs(gid),gs=gst(gid),pf=L.prefs();
 const g=L.dataModel(lineageState);
 if(!g.nodes.length)return `${head(t.title,{sub:esc(t.sub),icon:'flow'})}${empty(t.empty.title,tr('lineage.emptyHint'),`<a class="btn primary" href="#/data-ingestion">${esc(t.catLabels.source)}</a>`)}`;
 const fallback=(g.nodes.find(n=>n.cat==='type')||g.nodes.find(n=>n.cat==='dataset'||n.cat==='raw')||g.nodes[0]).id;
 const asked=L.resolveFocus(g,focus);
 if(st.paramKey!==(focus||'')){st.paramKey=focus||'';st.override=null;}
 const want=(st.override&&g.byId[st.override]?st.override:'')||asked||fallback;
 if(st.focusKey!==want){st.focusKey=want;st.shown=null;st.hist=[];st.fq='';gs.sel=undefined;gs.view=null;gs.auto=true;gs.off.clear();}
 if(focus&&!asked&&!st.override)return `${head(t.title,{sub:esc(t.sub),icon:'flow'})}<div class="dxg-empty"><strong>${esc(t.notFound.title)}</strong><p>${esc(t.notFound.text)}</p><a class="btn primary" href="#/lineage">${esc(t.empty.btn)}</a></div>`;
 if(!st.shown)st.shown=initialShown(g,want);
 [...st.shown].forEach(id=>{if(!g.byId[id])st.shown.delete(id);});
 st.allIds=g.nodes.map(n=>n.id);
 const shown=st.shown,crit=L.CRITERIA[pf.color]?pf.color:'category',C=L.CRITERIA[crit],tone=Object.fromEntries(C.values);
 const flow=pf.flow!==false;
 const sel=(()=>{const s=gs.sel===undefined?want:gs.sel;return s&&shown.has(s)?s:null;})();
 const nodes=g.nodes.filter(n=>shown.has(n.id)).map(n=>{
  const v=C.of(n);
  return {id:n.id,type:v,col:L.CAT_COL[n.cat],title:n.title,tone:tone[v]||'neutral',icon:L.CAT_ICON[n.cat],strip:true,
   sub:n.sub,badge:n.build==='failed'||n.health==='critical'?'!':'',cls:n.build==='stale'?'stale':'',ctx:ctxOf(n),
   tip:`${n.path||n.title} · ${t.catLabels[n.cat]}`};
 });
 const edges=g.edges.filter(e=>shown.has(e.from)&&shown.has(e.to));
 const hidden=(id,dir)=>((dir==='up'?g.inn:g.out)[id]||[]).filter(x=>!shown.has(x));
 const pushHist=()=>{st.hist.push([...shown]);if(st.hist.length>20)st.hist.shift();};
 const dirs=st.dir==='both'?['up','down']:[st.dir];
 const centre=sel||want;
 const addable=new Set();dirs.forEach(d=>L.reach(g,centre,d,st.levels).ids.forEach(x=>{if(!shown.has(x))addable.add(x);}));
 st.addable=[...addable];
 const legend=legendFor(C.values,t.critValues[crit]).filter(l=>nodes.some(n=>n.type===l.key));
 const cnt=L.countBuilds(g,shown);
 const hits=L.findColumn(g,st.fq);
 const toolbar=`<button class="btn dx-sm" data-a="dxLnFlow" data-g="${esc(gid)}" aria-pressed="${flow}" title="${esc(flow?t.flowOn:t.flowOff)}">${dxi('flow')}${esc(t.flow)}</button><button class="btn dx-sm" data-a="dxLnUndo" data-g="${esc(gid)}" ${st.hist.length?'':'disabled'}>${dxi('undo')}${esc(t.undo)}</button><button class="btn dx-sm" data-a="dxLnRemove" data-g="${esc(gid)}" ${sel&&shown.size>1?'':'disabled'}>${dxi('close')}${esc(t.remove)}</button><button class="btn dx-sm" data-a="dxLnAll" data-g="${esc(gid)}" ${shown.size>=g.nodes.length?'disabled':''}>${esc(t.showAll)}</button>`;
 const headActions=`<span class="ln-builds" role="status" aria-label="${esc(t.builds)}">${badge(t.buildsRunning(cnt.running),'info')}${badge(t.buildsOk(cnt.ok),'ok')}${badge(t.buildsFailed(cnt.failed),cnt.failed?'bad':'gray')}</span><button class="btn dx-sm" data-a="lineageRefresh">${esc(tr('lineage.refresh'))}</button>`;
 const tools=`<div class="ln-tools" data-lngid="${esc(gid)}" role="group" aria-label="${esc(t.title)}">
 <label class="ln-f">${esc(t.colorBy)} ${critSelect('dxLnColor',gid,crit,t.crit,Object.keys(L.CRITERIA))}</label>
 <div class="ln-f ln-exp"><span>${esc(t.expand)}</span><select class="dx-input sm" data-in="dxLnDir" data-g="${esc(gid)}" aria-label="${esc(t.expand)}">${Object.entries(t.expandDir).map(([k,l])=>`<option value="${k}" ${k===st.dir?'selected':''}>${esc(l)}</option>`).join('')}</select><select class="dx-input sm" data-in="dxLnLevels" data-g="${esc(gid)}" aria-label="${esc(t.expandLevels(2))}">${[1,2,3,4].map(n=>`<option value="${n}" ${n===st.levels?'selected':''}>${esc(t.expandLevels(n))}</option>`).join('')}</select><button class="btn dx-sm primary" data-a="dxLnExpand" data-g="${esc(gid)}" ${addable.size?'':'disabled'} title="${esc(addable.size?t.expandOf(g.byId[centre].title):t.nothingToAdd)}">${dxi('plus')}${esc(addable.size?t.addNodes(addable.size):t.nothingToAdd)}</button></div>
 ${searchBox(st.fq,t.findPh,'dxLnFind','ln-find-'+gid.replace(/\W/g,''))}
 </div>${st.fq?`<div class="ln-hits dx-box" role="region" aria-label="${esc(t.findColumn)}">${hits.length?`<h4>${esc(t.findHits(hits.length))}</h4><ul>${hits.map(h=>`<li>${dxi('table')}<span><strong>${esc(h.node.title)}</strong><small>${esc(h.cols.join(', '))}</small></span><button class="btn dx-sm" data-a="dxLnPick" data-g="${esc(gid)}" data-value="${esc(h.node.id)}">${esc(t.findShow)}</button></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.findNone)}</p>`}</div>`:''}`;
 const graph=graphHtml({
  id:gid,label:t.label,nodes,edges,
  columns:Object.entries(t.cols).map(([key,title])=>({key,title})),
  legend,legendTitle:t.legendTitle(t.crit[crit]),legendPos:'strip',eye:true,defaultSel:want,mode:'deps',flow,toolbar,
  expand:id=>({up:hidden(id,'up').length,down:hidden(id,'down').length}),
  onExpand:(id,dir)=>{pushHist();hidden(id,dir).forEach(x=>shown.add(x));render();},
  noPanel:true,noDim:true,depLabel:n=>t.focusing(n.title),
  empty:t.empty
 });
 const selNode=sel?g.byId[sel]:null;
 return `${head(t.title,{sub:esc(t.sub),icon:'flow',actions:headActions})}${truncatedBanner()}${tools}${graph}${selNode?bottomPanel(g,selNode,st,gid):''}`;
}
export function pageLineage(){
 return loadState(t.title,t.sub,'flow')||`<div class="dx-page ln">${lineageView({gid:'lineage',focus:params().focus||''})}</div>`;
}

// ---------- Workflow Lineage ----------
function wfPanel(g,n,gid,st){
 const near=[...(g.inn[n.id]||[]),...(g.out[n.id]||[])].map(i=>g.byId[i]);
 const rows=[[t.wfKv.kind,esc(t.catLabels[n.kind])],[t.wfKv.status,n.status==='Issues'?badge(t.wfValues.status.Issues,'bad'):badge(t.wfValues.status[n.status]||n.status,n.status==='Draft'?'warn':'ok')]];
 if(n.version)rows.push([tr('lineage.kvVersion'),`<code>${esc(n.version)}</code>`]);
 rows.push([t.wfKv.deps,String((g.inn[n.id]||[]).length)],[t.wfKv.usage,String(n.usage)]);
 let extra='';
 if(st.impact){
  const im=L.impactOf(g,n.id);
  extra=`<h4 class="dx-label">${esc(t.impactTitle(n.title))}</h4>${im.total?`<p><strong>${esc(t.impactTotal(im.total))}</strong></p>${Object.entries(im.by).map(([k,list])=>`<h5 class="dx-mute">${esc(t.impactKind[k]||k)} <span class="dx-count">${list.length}</span></h5><ul class="dx-ul">${list.map(i=>`<li><button class="dx-link" data-a="dxLnWfPick" data-g="${esc(gid)}" data-value="${esc(i.id)}">${esc(i.title)}</button> <small class="dx-mute">${esc(t.impactLevel(i.level))}</small></li>`).join('')}</ul>`).join('')}`:`<p class="dx-mute">${esc(t.impactNone)}</p>`}`;
 }
 const linkOf=i=>g.edges.find(e=>e.link&&(e.from===n.id&&e.to===i.id||e.to===n.id&&e.from===i.id));
 const kind=({type:'type',action:'action',fn:'fn',app:'app',analysis:'analysis',auto:'auto'})[n.kind];
 return `${kv(rows)}${extra}<h4 class="dx-mute">${esc(t.connected)} <span class="dx-count">${near.length}</span></h4>${near.length?`<ul class="dx-ul">${near.map(i=>{const l=linkOf(i);return `<li>${l?badge(l.label,'info'):badge(t.catLabels[i.kind],'gray')}<button class="dx-link" data-a="dxLnWfPick" data-g="${esc(gid)}" data-value="${esc(i.id)}">${esc(i.title)}</button>${l?.name?` <small class="dx-mute">${esc(l.name)}</small>`:''}</li>`;}).join('')}</ul>`:`<p class="dx-mute">${esc(t.noneConnected)}</p>`}<div class="dx-btnrow">${n.href?`<a class="btn dx-sm" href="${esc(n.href)}">${esc(t.openItem)}</a>`:''}${kind?openInMenu(kind,n.raw):''}</div>`;
}
export function pageWorkflowLineage(){
 const waiting=loadState(t.wfTitle,t.wfSub,'around');if(waiting)return waiting;
 const gid='wflineage',st=vs(gid),gs=gst(gid),pf=L.prefs(),p=params();
 const g=L.workflowAttrs(L.workflowGraph(lineageState));
 const focus=L.resolveFocus(g,p.focus||'');
 if(st.focusKey!==(p.focus||'')){st.focusKey=p.focus||'';gs.sel=focus||undefined;gs.view=null;gs.auto=true;gs.off.clear();}
 if(!g.nodes.length)return `<div class="dx-page ln">${head(t.wfTitle,{sub:esc(t.wfSub),icon:'around'})}${empty(t.tgEmpty.title,t.tgEmpty.text,`<a class="btn primary" href="#/ontology">${esc(t.tgEmpty.btn)}</a>`)}</div>`;
 const crit=L.WF_CRITERIA[pf.wfColor]?pf.wfColor:'kind',C=L.WF_CRITERIA[crit],tone=Object.fromEntries(C.values);
 const col={type:'ty',action:'ac',fn:'use',analysis:'use',app:'app',auto:'app'};
 const nodes=g.nodes.map(n=>{
  const v=C.of(n),base={id:n.id,type:v,col:col[n.kind]||'use',title:n.title,tone:tone[v]||'neutral',icon:L.CAT_ICON[n.kind],strip:true,ctx:ctxOf({cat:n.kind,raw:n.raw}),href:n.href};
  if(n.kind==='type'){
   const acts=(g.out[n.id]||[]).filter(i=>g.byId[i].kind==='action').length,links=g.edges.filter(e=>e.link&&(e.from===n.id||e.to===n.id)).length;
   return {...base,counters:[{icon:'list',n:n.props??0,label:t.wfCnt.props},{icon:'link',n:links,label:t.wfCnt.links},{icon:'bolt',n:acts,label:t.wfCnt.actions}],tip:t.wfTip(n.title,T.ont.mapKindOf.type,t.wfDepActions(acts))};
  }
  return {...base,counters:[{icon:'link',n:(g.inn[n.id]||[]).length,label:t.wfCnt.uses},{icon:'grid',n:(g.out[n.id]||[]).length,label:t.wfCnt.users}],tip:t.wfTip(n.title,t.catLabels[n.kind])};
 });
 const edges=g.edges.map(e=>({from:e.from,to:e.to,label:e.label||'',link:!!e.link}));
 const q=st.wq.trim().toLowerCase(),found=q?g.nodes.filter(n=>n.title.toLowerCase().includes(q)).slice(0,6):[];
 const apps=g.nodes.filter(n=>n.kind==='app'||n.kind==='analysis');
 const selId=gs.sel,mode=st.impact?'down':'neighbors';
 const tools=`<div class="ln-tools" role="group" aria-label="${esc(t.wfTitle)}">
 ${searchBox(st.wq,t.wfSearchPh,'dxLnWfQuery','ln-wf-q')}
 <label class="ln-f">${esc(t.wfApp)} <select class="dx-input sm" data-in="dxLnWfApp" aria-label="${esc(t.wfChoose)}"><option value="">${esc(apps.length?t.wfChoose:t.wfNoApps)}</option>${apps.map(a=>`<option value="${esc(a.id)}" ${a.id===selId?'selected':''}>${esc(a.title)}</option>`).join('')}</select></label>
 <label class="ln-f">${esc(t.colorBy)} ${critSelect('dxLnWfColor',gid,crit,t.wfCrit,Object.keys(L.WF_CRITERIA))}</label>
 <button class="btn dx-sm ${st.impact?'primary':''}" data-a="dxLnWfImpact" aria-pressed="${st.impact}" title="${esc(st.impact?t.impactOnTip:t.impactOffTip)}">${dxi('warn')}${esc(t.impact)}</button>
 </div>${q?`<div class="ln-hits dx-box" role="region" aria-label="${esc(t.wfSearch)}">${found.length?`<ul>${found.map(n=>`<li>${dxi(L.CAT_ICON[n.kind])}<span><strong>${esc(n.title)}</strong><small>${esc(t.catLabels[n.kind])}</small></span><button class="btn dx-sm" data-a="dxLnWfPick" data-g="${gid}" data-value="${esc(n.id)}">${esc(t.findShow)}</button></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.wfNoHits)}</p>`}</div>`:''}`;
 // Application filter: an application keeps only what it uses (its dependencies) on the canvas.
 const appSel=selId&&g.byId[selId]&&(g.byId[selId].kind==='app'||g.byId[selId].kind==='analysis')?selId:null;
 const keep=appSel?new Set([appSel,...L.reach(g,appSel,'up').ids]):null;
 const graph=graphHtml({
  id:gid,label:t.wfLabel,nodes:keep?nodes.filter(n=>keep.has(n.id)):nodes,edges:keep?edges.filter(e=>keep.has(e.from)&&keep.has(e.to)):edges,
  columns:[{key:'ty',title:T.ont.mapCols.type},{key:'ac',title:T.ont.mapCols.action},{key:'use',title:t.cols.use},{key:'app',title:t.cols.app}],
  legend:legendFor(C.values,t.wfValues[crit]).filter(l=>nodes.some(n=>n.type===l.key)),legendTitle:t.legendTitle(t.wfCrit[crit]),legendPos:'strip',mode,impactFn:id=>L.impactOf(g,id).ids,
  defaultSel:focus||null,
  panel:n=>wfPanel(g,g.byId[n.id],gid,st),panelEmpty:st.impact?t.impactPick:T.ont.mapPanelEmpty,
  depLabel:n=>t.impactBand(n.title,L.impactOf(g,n.id).total)
 });
 return `<div class="dx-page ln ln-wf">${head(t.wfTitle,{sub:esc(t.wfSub),icon:'around',actions:`<button class="btn dx-sm" data-a="lineageRefresh">${esc(tr('lineage.refresh'))}</button>`})}${truncatedBanner()}${tools}${graph}</div>`;
}

// ---------- object type graph (Object Explorer, Graph mode) ----------
export const typeGraphLink=typeId=>`#/explorer?view=graph${typeId?'&t='+encodeURIComponent(typeId):''}`;
const GROUP_TONES=['type','teal','indigo','purple','lime','brown','charcoal'];
function typePanel(x,gid){
 const m=M(),rows=linksOf(x.id);
 const name=id=>typeById(id)?.name||id;
 return `${kv([[T.ont.mapObjects,typeCount(x)==null?'—':num(typeCount(x))],[T.ont.mapProps,String(x.props.length)],[t.tgGroups,esc(x.groups.join(', ')||'—')]])}<p class="dx-mute">${esc(x.desc||'')}</p><h4 class="dx-mute">${esc(t.tgLinks)} <span class="dx-count">${rows.length}</span></h4>${rows.length?`<ul class="dx-ul">${rows.map(l=>`<li>${badge(l.card,'info')}<span class="ln-lk"><strong>${esc(l.name)}</strong><small>${esc(t.tgSentence(name(l.from),name(l.to),l.card))}</small></span></li>`).join('')}</ul>`:`<p class="dx-mute">${esc(t.tgNoLinks)}</p>`}<div class="dx-btnrow"><a class="btn dx-sm primary" href="#/explorer?t=${esc(x.id)}">${esc(t.tgExplore(x.plural||x.name))}</a>${openInMenu('type',x.id)}<a class="btn dx-sm" href="#/ontology?view=type&t=${esc(x.id)}">${esc(t.openType)}</a></div>`;
}
export function pageTypeGraph(){
 const types=allTypes(),p=params(),gid='exgraph';
 if(!types.length)return `<div class="dx-page ln">${head(t.tgTitle,{sub:t.tgSub,icon:'around'})}${empty(t.tgEmpty.title,t.tgEmpty.text,`<a class="btn primary" href="#/ontology">${esc(t.tgEmpty.btn)}</a>`)}</div>`;
 const m=M(),groups=[...new Set(types.flatMap(x=>x.groups.slice(0,1)))],tone=Object.fromEntries(groups.map((g,i)=>[g,GROUP_TONES[i%GROUP_TONES.length]]));
 const nodes=types.map(x=>{
  const g0=x.groups[0]||groups[0];
  return {id:x.id,type:g0,title:x.name,tone:tone[g0]||'type',icon:'cube',strip:true,ctx:'type:'+x.id,
   counters:[{icon:'list',n:x.props.length,label:t.tgCnt.props},{icon:'link',n:linksOf(x.id).length,label:t.tgCnt.links},{icon:'cube',n:typeCount(x)==null?'—':compact(typeCount(x)),label:t.tgCnt.objects}],tip:`${x.name} · ${x.groups.join(', ')}`};
 });
 const edges=m.links.filter(l=>types.some(x=>x.id===l.from)&&types.some(x=>x.id===l.to)).map(l=>({from:l.from,to:l.to,label:l.card}));
 const graph=graphHtml({
  id:gid,label:t.tgLabel,nodes,edges,legend:groups.map(g=>({key:g,label:g,tone:tone[g]})),legendTitle:t.tgGroups,legendPos:'strip',mode:'neighbors',
  defaultSel:p.t&&typeById(p.t)?p.t:null,panel:n=>typePanel(typeById(n.id),gid),panelEmpty:t.tgPanelEmpty
 });
 return `<div class="dx-page ln">${head(t.tgTitle,{sub:t.tgSub,icon:'around',actions:`<a class="btn" href="#/explorer${p.t?'?t='+esc(p.t):''}">${dxi('back')}${esc(t.tgBack)}</a>`})}${graph}</div>`;
}
