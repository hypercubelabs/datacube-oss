import {timeSeriesProperties} from './time-series.js';
import {OBJECT_VIEW} from '../core/object-view-strings.js';
// DAT-8/DAT-9: Ontology Manager. Home, object type detail (overview, properties, map, security, data sources, capabilities, object views, automations, usage),
// resource lists (properties, link types, groups, functions), proposals, history, health, cleanup, branches and the "Create object type" wizard.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import '../core/foundry-strings-lineage.js';
import {DX,MAP_KIND} from '../data/dx-lumina.js';
import {openInMenu} from './dx-lineage.js';
import {BASE_TYPES,GROUP_ROLES} from '../data/dx-seed.js';
import {D,M,allTypes,typeById,typeCount,linksOf,otherEnd,depsOf,mapGraph,usageOf,colsFor,objectsOf} from '../services/dx-data.js';
import {graphHtml} from './dx-graph.js';
import {objectTypeApiTab} from './console-real.js';
import {T as TD} from '../core/foundry-strings-dev.js';
import {realState} from '../services/dx-real.js';
import {skeleton} from '../shell/skeletons.js';
import {functionList,functionPage} from './ontology-functions.js';
import {functionsState} from '../services/ontology-functions.js';
import {definitionPage,propertyDefinitionFields} from './ontology-rich.js';
import {RICH} from '../core/ontology-rich-strings.js';
import {LINKS} from '../core/ontology-link-strings.js';
import {INTERFACES} from '../core/ontology-interface-strings.js';
import {interfaceList,interfacePage,typeInterfaces} from './ontology-interfaces.js';
import {interfaceState} from '../services/ontology-interfaces-api.js';
import {isRich} from '../services/ontology-rich-fields.js';
import {writebackPanel} from './ontology-sources.js';
import {SOURCES} from '../core/ontology-source-strings.js';
import {MODELING} from '../core/ontology-modeling-strings.js';
import {TYPE_API_NAME} from '../services/ontology-names.js';
import {suggestButton,suggestModal,suggestionPage} from './ontology-suggest.js';
import {valueFormatFields} from './property-value-format.js';
import {OPERATIONAL_TYPES,linkKeyOf,sourceBaseTypes} from '../services/ontology-bodies.js';
import {branchBar,branchBanner,proposalsList,proposalPage} from './ontology-branches.js';
import {realSecurityTab} from './ontology-security.js';
import {dxi,badge,head,tabs,searchBox,num,typeLink,kv,field,empty,ibtn,toggle,statusBadge,typeIcon,tileStyle} from './dx-kit.js';
import {phrase, formatNumber,intlLocale,t as tr} from '../core/i18n.js';
import {typeUsage,usageWindow} from '../services/type-usage.js';
import {typeUse,ontologyChecks} from '../actions/ontology.js';
import {typeConsumers,typeAutomations} from '../services/type-usage.js';
import {hrefOf} from '../services/dx-lineage.js';
import {tableHref,typeSourceNodes,nodeTableName} from '../services/source-links.js';
import {AUTO} from '../core/automate-strings.js';
import {conditionText} from '../services/automate-bodies.js';
import {actionTypeHref} from '../services/ontology-action-links.js';

export {allTypes,typeById};
const O=()=>DX.ontology;
const t=T.ont;
const displayCount=n=>n==null?'—':num(n);
// Counting of objects of the type; while the first projection runs, "Indexing objects..." in place of a number.
const objectsText=x=>x.indexing?tr('ontology.indexingObjects'):t.objectsN(displayCount(typeCount(x)));
// Dependent on a type: the template links and what the server line graph connects to it. null while the graph does not arrive.
const consumersOf=x=>{const g=typeUse().graph;return g.status==='ready'?typeConsumers(g,x.id):null;};
const depsCount=x=>{const c=consumersOf(x);return c?linksOf(x.id).length+c.length:null;};
// Automations that observe the type of the Automate. null API while the list does not arrive.
const autosOf=x=>{const a=typeUse().autos;return a.status==='ready'?typeAutomations(a.items,x.id):null;};
const ICON={order:'doc',customer:'user',supplier:'flow',product:'cube',delivery:'send',warehouse:'grid'};
const tIcon=x=>typeIcon(x);
const EXTERNAL='snowflake.lumina_ext.orders';
export const TABLES=['lumina.sales.orders','lumina.sales.customers','lumina.logistics.deliveries','lumina.purchasing.suppliers','lumina.sales.products','lumina.logistics.warehouses',EXTERNAL];
const KNOWN_GROUPS=['Logistics','Sales','Analysts','Finance','Admins'];
const camel=s=>s.replace(/(^|[-_ ])(\w)/g,(_,a,c)=>c.toUpperCase());
const BASE_LABEL={string:phrase('String'),integer:phrase('Integer'),decimal:'Decimal',boolean:phrase('Boolean'),date:phrase('Date'),timestamp:'Timestamp',float:'Float',double:'Double',binary:phrase('Binary')};

export {branchBar,branchBanner};

// ---------- sidebar ----------
function sidebar(on){
 const m=M(),d=D(),checks=ontologyChecks(),nIssues=checks.health.status==='ready'?checks.health.items.length:null,nClean=checks.cleanup.status==='ready'?checks.cleanup.items.length:null;
 const props=m.types.reduce((n,x)=>n+x.props.length,0);
 const item=(href,label,icon,n,key)=>`<a class="dx-side-i ${on===key?'on':''}" href="${href}" ${on===key?'aria-current="page"':''}>${dxi(icon)}${label}${n!=null?`<em>${n}</em>`:''}</a>`;
 const openProps=d.proposals.filter(p=>p.status==='Open').length;
 return `<aside class="dx-side"><div class="dx-side-g">${item('#/ontology',t.discover,'search',null,'home')}${item('#/ontology?view=proposals',t.proposals,'user',null,'proposals')}${item('#/ontology?view=history',t.history,'clock',null,'history')}</div>
 <div class="dx-side-g"><h3>${t.resources}</h3>${item('#/ontology?view=res&k=types',t.res[0],'cube',m.types.length,'types')}${item('#/ontology?view=res&k=props',t.res[1],'list',props,'props')}${item('#/ontology?view=res&k=links',t.res[2],'link',m.links.length,'links')}${item('#/ontology?view=res&k=actions',t.res[3],'bolt',m.actions.length,'actions')}${item('#/ontology?view=res&k=groups',t.res[4],'grid',realState.groups.length,'groups')}${item('#/ontology?view=functions',t.res[5],'flow',functionsState.status==='idle'?null:functionsState.items.length,'functions')}</div>
 <div class="dx-side-g">${item('#/ontology?view=interfaces',INTERFACES.title,'grid',interfaceState.status==='ready'?interfaceState.items.length:null,'interfaces')}${item('#/ontology?view=definitions&kind=shared',RICH.shared,'globe',null,'shared')}${item('#/ontology?view=definitions&kind=values',RICH.valueTypes,'list',null,'values')}</div><div class="dx-side-g">${item('#/ontology?view=health',t.healthIssues,'warn',nIssues,'health')}${item('#/ontology?view=cleanup',t.cleanup,'check',nClean,'cleanup')}</div></aside>`;
}
const groupList=()=>realState.groups;
const typesOfGroup=id=>allTypes().filter(x=>(x.groupIds||[]).includes(id));
// Search results of the API (GET /v1/object-types?q=); while the answer is on its way the list is filtered here.
const searchIds=()=>{const q=(O().q||'').trim(),s=realState.search;return q&&s&&s.q===q?s.ids:null;};
const shell=(on,inner)=>`<div class="dx-split">${sidebar(on)}<div class="dx-pane">${inner}</div></div>`;

// ---------- home ----------
function card(x){
 return `<a class="dx-card dx-typecard" href="${typeLink(x.id)}"><span class="dx-tile"${tileStyle(x)}>${tIcon(x)}</span><span class="dx-card-t"><strong>${x.fav?'★ ':''}${esc(x.name)}</strong><small>${objectsText(x)}</small></span><span class="dx-card-m">${t.depsN(displayCount(depsCount(x)))}${x.isNew?' · '+badge(t.newBadge,'info'):''}</span><span class="dx-card-d">${x.groups.map(g=>`<span class="dx-grp">${esc(g)}</span>`).join('')}</span><p>${esc(x.desc)}</p></a>`;
}
/** Mini graph of a group: its types in a row, joined by the links among them. */
export function groupGraph(types,label){
 const ids=types.slice(0,4),w=220/ids.length,pos=Object.fromEntries(ids.map((x,i)=>[x.id,{x:i*w+w/2,name:x.name}]));
 const m=M(),lines=m.links.filter(l=>pos[l.from]&&pos[l.to]&&l.from!==l.to).map(l=>`<line x1="${pos[l.from].x}" y1="35" x2="${pos[l.to].x}" y2="35"/>`).join('');
 const bw=Math.min(76,w-8);
 return `<svg viewBox="0 0 220 70" role="img" aria-label="${esc(label)}">${lines}${ids.map(x=>`<rect x="${pos[x.id].x-bw/2}" y="23" width="${bw}" height="24" rx="6"/><text x="${pos[x.id].x}" y="39" text-anchor="middle">${esc(x.name.length>11?x.name.slice(0,10)+'…':x.name)}</text>`).join('')}</svg>`;
}
function home(){
 const f=(O().q||'').toLowerCase();
 const ids=searchIds(),list=allTypes().filter(x=>ids?ids.has(x.id):!f||`${x.id} ${x.name} ${x.plural} ${x.desc}`.toLowerCase().includes(f.trim()));
 const groups=groupList();
 const body=!allTypes().length?empty(t.noTypes,t.noTypesText,`<button class="btn primary" data-a="dxWizardOpen">${t.create}</button>`)
  :list.length?`<section><div class="dx-sec-h"><h2>${t.types}</h2><span class="dx-count">${list.length}</span></div><div class="dx-cards">${list.map(card).join('')}</div></section><section><div class="dx-sec-h"><h2>${t.groups}</h2><span class="dx-count">${groups.length}</span></div>${groups.length?`<div class="dx-cards">${groups.map(g=>{const ts=typesOfGroup(g.id);return `<a class="dx-card dx-graphcard" href="#/ontology?view=group&g=${encodeURIComponent(g.id)}"><strong>${esc(g.name)}</strong><small class="dx-mute">${t.typesN(ts.length)}</small>${groupGraph(ts,t.groupGraphLabel(g.name))}</a>`;}).join('')}</div>`:`<p class="dx-mute">${t.noGroups}</p>`}</section>`
  :empty(t.noneFound,t.noneFoundText,`<button class="btn primary" data-a="dxWizardOpen">${t.create}</button>`);
 return shell('home',`${head(t.title,{icon:'cube',sub:t.sub,actions:`${branchBar()}${suggestButton()}<button class="btn primary" data-a="dxWizardOpen">${dxi('plus')}${t.create}</button>`})}${branchBanner()}<div class="dx-bar-row">${searchBox(O().q,t.search,'dxOntQuery','ont-q')}</div>${body}${suggestModal()}`);
}

// ---------- type detail ----------
function typeMenu(x,tab){
 const items=[['overview',t.overview,'cube'],['properties',t.properties,'list',x.props.length],['interfaces',INTERFACES.title,'grid',x.raw?.interfaceImplementations?.length||0],['map',t.map,'map'],['sec',t.security,'shield'],['ds',t.dataSources,'table',x.ds.length],['cap',t.capabilities,'bolt'],['ov',t.objectViews,'doc',x.views.length],['auto',t.automations,'clock',autosOf(x)?.length],['use',t.usage,'chart'],['api',TD.dc.tabApi,'link']];
 return `<aside class="dx-side"><a class="dx-back" href="#/ontology">${dxi('back')}${t.types}</a><div class="dx-side-title"><span class="dx-tile"${tileStyle(x)}>${tIcon(x)}</span><div><strong>${esc(x.name)}</strong><small>${objectsText(x)}</small></div>${badge(x.status==='Active'?'OK':x.status,x.status==='Active'?'ok':'warn')}</div><div class="dx-side-g">${items.map(([k,l,i,n])=>`<button class="dx-side-i ${tab===k?'on':''}" data-a="dxOntTab" data-value="${k}">${dxi(i)}${l}${n?`<em>${n}</em>`:''}</button>`).join('')}</div></aside>`;
}
export const linkRows=(rows,showFrom)=>rows.map(l=>`<div class="dx-tr"><span><strong>${esc(l.name)}</strong>${l.real?`<small class="dx-mute">${MODELING.apiName}: <code>${esc(l.key)}</code></small>`:""}</span><span>${esc(DDname(l.from))} → ${esc(DDname(l.to))}</span><span>${badge(l.card,'gray')}</span><span>${l.real?(l.backing?`${badge(LINKS.byDataset,'info')} <code>${esc(l.fk[0])} ↔ ${esc(l.fk[1])}</code>`:l.byKey?`${badge(phrase('By key'),'info')} <code>${esc(l.fk[0])}</code>`:badge(phrase('By hand'),'gray')):`<code>${esc(l.fk[0])}</code> = <code>${esc(l.fk[1])}</code>`}</span><span class="dx-rowact">${ibtn('edit',t.editLink,'dxLinkEdit',`data-id="${esc(l.id)}"`)}${ibtn('trash',t.deleteLink,'dxLinkDel',`data-id="${esc(l.id)}"`)}</span></div>`).join('');
const DDname=id=>typeById(id)?.name||id;
function linksCard(x){
 const rows=linksOf(x.id);
 const view=O().linkView;
 const h=Math.max(150,rows.length*40+30),cy=h/2;
 const graph=`<svg class="dx-lgraph" viewBox="0 0 320 ${h}" role="img" aria-label="${esc(t.linkGraphLabel(x.name))}">${rows.map((l,i)=>{const other=DDname(otherEnd(l,x.id)),y=10+i*40;return `<line x1="160" y1="${cy}" x2="260" y2="${y+12}"/><rect x="215" y="${y}" width="96" height="24" rx="6"/><text x="263" y="${y+16}" text-anchor="middle">${esc(other.length>13?other.slice(0,12)+'…':other)}</text><text x="206" y="${(cy+y+12)/2}" class="m" text-anchor="end">${esc(l.card)}</text>`;}).join('')}<rect x="100" y="${cy-13}" width="120" height="26" rx="6" class="c"/><text x="160" y="${cy+4}" text-anchor="middle" class="c">${esc(x.name)}</text></svg>`;
 const list=`<div class="dx-table" style="--cols:minmax(120px,1.4fr) minmax(120px,1.4fr) 56px minmax(110px,1.2fr) 64px"><div class="dx-tr h"><span>${t.linkName}</span><span>${t.linkEnds}</span><span>${t.linkCard}</span><span>${t.linkKeys}</span><span></span></div>${linkRows(rows)||`<div class="dx-tr"><span class="dx-mute">${t.noLinks}</span></div>`}</div>`;
 return `<section class="dx-box"><header><h3>${t.linkTypes} <span class="dx-count">${rows.length}</span></h3><span class="dx-seg"><button class="${view==='graph'?'on':''}" data-a="dxLinkView" data-value="graph">${t.graph}</button><button class="${view==='list'?'on':''}" data-a="dxLinkView" data-value="list">${t.list}</button></span></header>${!rows.length?`<p class="dx-mute">${t.noLinks}</p>`:view==='graph'?graph:list}<button class="btn dx-sm" data-a="dxLinkNew" data-type="${esc(x.id)}">${dxi('plus')}${t.createLink}</button></section>`;
}
function projectionFailure(failure){
 if(!failure)return '';
 const messages={
  duplicate_key:phrase('The projection was not updated because duplicate keys were found across its sources. Review the source and key mappings; objects from the last successful projection remain available.'),
  schema_mismatch:phrase('The projection was not updated because the source schema changed. Review the source columns and mappings; objects from the last successful projection remain available.'),
  too_large:phrase`The projection was not updated because the source is over the limit of one object type: ${formatNumber(500000)} rows and 1 GB. Reduce the source table, or split it into more than one object type; objects from the last successful projection remain available.`,
  no_reader:phrase('The projection could not read its source. Check that the source is available, then refresh; objects from the last successful projection remain available.'),
 };
 const attempts=Number.isInteger(failure.attempts)&&failure.attempts>0?phrase` This is attempt ${failure.attempts}.`:'';
 const next=Number.isFinite(Date.parse(failure.nextAttemptAt))?phrase` It will retry after ${new Date(failure.nextAttemptAt).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'})}.`:'';
 return (messages[failure.code]||phrase('The projection could not be updated. Review the source and try again; objects from the last successful projection remain available.'))+attempts+next;
}
function overview(x){
 const props=x.props,m=M();
 const acts=m.actions.filter(a=>a.type===x.id);
 const nDeps=depsCount(x),useState=typeUse().graph;
 const cnt=objectsOf(x.id).length;
 return `<div class="dx-type-head"><span class="dx-tile big"${tileStyle(x)}>${tIcon(x)}</span><div><h1>${esc(x.name)} <button class="icon-btn" data-a="dxTypeFav" aria-pressed="${!!x.fav}" aria-label="${T.c.favorite}">${dxi('star')}</button></h1><small>${t.objectType} · ${objectsText(x)}</small></div><div class="dx-head-a">${branchBar()}<button class="btn" data-a="dxTypeEdit">${dxi('edit')}${t.editType}</button><button class="btn dx-danger" data-a="dxTypeDelete">${dxi('trash')}${t.deleteType}</button><a class="btn primary" href="#/explorer?t=${esc(x.id)}">${t.openInExplorer}</a>${openInMenu('type',x.id)}</div></div>
 ${branchBanner()}
 ${x.isNew?`<div class="dx-banner warn">${dxi('clock')}<span>${t.createdFrom} <strong>${esc(x.source)}</strong>. ${t.indexingNote(cnt)}</span></div>`:''}
 ${x.projection?.failure?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(projectionFailure(x.projection.failure))}</span></div>`:''}
 <div class="dx-metadata">${kv([[t.pluralName,esc(x.plural||x.name+'s')],[t.description,esc(x.desc)||'—'],[t.aliases,(x.aliases||[]).map(a=>badge(a,'gray')).join('')||'—'],[t.contact,esc(x.contact||'—')],[t.dataSource,x.ds.map(s=>sourceCell(x,s)).join(' ')||'—'],[t.apiName,`<code>${esc(x.id)}</code>`]])}${kv([[t.statusL,badge(x.status,x.status==='Active'?'ok':'warn')],[t.visibility,badge(phrase(x.visibility),'info')],[t.indexing,x.isNew||x.indexing?badge(t.inProgress,'warn'):badge(t.upToDate,'ok')],[t.edits,x.caps.edits?badge(t.enabled,'ok'):badge(t.disabled,'gray')],['ID',`<code>ri.obj.${esc(x.id)}</code>`]])}</div>
 <div class="dx-grid2"><section class="dx-box"><header><h3>${t.props} <span class="dx-count">${props.length}</span></h3><button class="btn dx-sm" data-a="dxOntTab" data-value="properties">${t.viewAll}</button></header>${props.length?`<ul class="dx-ul">${props.slice(0,6).map(p=>`<li>${dxi('list')}${esc(p.name)}${p.pk?' '+badge(t.pk,'info'):p.title?' '+badge(t.titleKey,'ok'):''}</li>`).join('')}</ul>`:`<p class="dx-mute">${t.noProps}</p>`}</section>
 <section class="dx-box"><header><h3>${t.actionsTitle} <span class="dx-count">${acts.length}</span></h3><a class="btn dx-sm" href="#/actions">${t.openActions}</a></header>${acts.length?`<ul class="dx-ul">${acts.map(a=>`<li>${dxi('bolt')}<a href="${actionTypeHref(a.id,'ontology')}">${esc(a.name)}</a></li>`).join('')}</ul>`:`<p class="dx-mute">${t.noActions}</p>`}</section></div>
 <div class="dx-grid2">${linksCard(x)}<section class="dx-box"><header><h3>${t.depsTitle} <span class="dx-count">${displayCount(nDeps)}</span></h3><button class="btn dx-sm" data-a="dxOntTab" data-value="map">${t.openMap}</button></header>${useState.status==='error'?`<p class="dx-mute">${esc(useState.error)}</p>`:nDeps==null?skeleton(tr('ontology.usageLoading')):nDeps?`<p class="dx-mute">${t.depsText(nDeps)}</p>`:`<p class="dx-mute">${t.nobodyUses}</p>`}</section></div>
 <div class="dx-grid2"><section class="dx-box"><header><h3>${t.dataT}</h3></header>${x.ds.length?syncedFrom(x):`<p class="dx-mute">${t.noDs}</p>`}</section>${usageBox(x)}</div>`;
}
// Real type: Applied Action executions that have changed objects of the type, from the server (services/type-usage.js). Others count the local example.
const usageBars=x=>{if(!x.real){const u=usageOf(x.id);return {months:u.months,bars:u.bars,status:'ready'};}const r=typeUsage(x.id);return {months:r?.months||usageWindow().months,bars:r?.bars||null,status:r?.status||'loading'};};
function usageBox(x){
 const u=usageBars(x);
 if(!u.bars)return `<section class="dx-box"><header><h3>${t.usage6}</h3></header>${u.status==='error'?`<p class="dx-mute" role="alert">${esc(tr('typeUsage.failed'))}</p>`:skeleton(tr('typeUsage.loading'))}</section>`;
 const mx=Math.max(1,...u.bars);
 return `<section class="dx-box"><header><h3>${t.usage6}</h3></header><div class="dx-minibars">${u.bars.map((v,i)=>`<span title="${v}"><i style="--bar:${Math.max(.04,v/mx)}"></i><em>${[phrase('Jan'),phrase('Feb'),phrase('Mar'),phrase('Apr'),phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct'),phrase('Nov'),phrase('Dec')][u.months[i]]}</em></span>`).join('')}</div></section>`;
}

/** Dependency Map: reusable graph in columns (object types, action types, functions and apps, automations). Selecting a node keeps it and its neighbors lit; the rest fades. */
const MAP_COL={type:'type',action:'action',function:'fn',app:'fn',auto:'fn'},MAP_ICON={type:'cube',action:'bolt',function:'flow',app:'grid',auto:'clock'},MAP_TONE={type:'type',action:'action',function:'neutral',app:'neutral',auto:'auto'};
// Functions, applications, analyses and automations that the server line graph links to the types and actions of the map.
const MAP_OF={function:'function',app:'app',dashboard:'app',analysis:'app',automation:'auto'};
function withConsumers(g){
 const lg=typeUse().graph;if(lg.status!=='ready')return g;
 const byId=new Map(lg.nodes.map(n=>[n.id,n])),have=new Set(g.nodes.map(n=>n.id)),nodes=[...g.nodes],edges=[...g.edges],seen=new Set();
 const mapId=n=>n.kind==='type'||n.kind==='action'?n.resourceId:`${n.kind}:${n.resourceId}`;
 // Two laps: a function connected to a type enters the first and what depends on it, on the second.
 for(let pass=0;pass<2;pass++)for(const e of lg.edges){
  const a=byId.get(e.from),b=byId.get(e.to);
  if(e.relation!=='dependency'||!a||!b||!MAP_OF[b.kind]||!['type','action','function'].includes(a.kind))continue;
  const from=mapId(a),to=mapId(b),key=to+'<'+from;
  if(!have.has(from)||seen.has(key))continue;
  if(!have.has(to)){have.add(to);nodes.push({id:to,kind:MAP_OF[b.kind],label:b.name,href:hrefOf(b)});}
  seen.add(key);edges.push([to,from]);
 }
 return {...g,nodes,edges};
}
function mapModel(){
 const g=withConsumers(mapGraph()),k=t.mapCnt,m=M(),issues={};
 const h=ontologyChecks().health;(h.status==='ready'?h.items:[]).forEach(i=>{issues[i.typeId]=(issues[i.typeId]||0)+1;});
 // edge = [consumer, dependency]; in the drawing the dependency sits on the left and the consumer on the right
 const kindOf=Object.fromEntries(g.nodes.map(n=>[n.id,n.kind]));
 const edges=g.edges.map(([a,b])=>kindOf[a]==='type'&&kindOf[b]==='type'?{from:a,to:b}:{from:b,to:a});
 const deg=id=>edges.filter(e=>e.from===id||e.to===id).length;
 const nodes=g.nodes.map(n=>{
  const base={id:n.id,type:n.kind,col:MAP_COL[n.kind],title:n.label,tone:MAP_TONE[n.kind],icon:MAP_ICON[n.kind],href:n.href,kind:n.kind,tip:`${n.label} · ${t.mapKindOf[n.kind]}`};
  if(n.kind==='type'){
   const x=typeById(n.id),acts=edges.filter(e=>e.from===n.id&&kindOf[e.to]==='action').length,users=edges.filter(e=>e.from===n.id&&kindOf[e.to]!=='action'&&kindOf[e.to]!=='type').length;
   return {...base,counters:[{icon:'list',n:x?.props.length||0,label:k.props},{icon:'bolt',n:acts,label:k.actions},{icon:'grid',n:users,label:k.users}],badge:issues[n.id]?String(issues[n.id]):''};
  }
  if(n.kind==='action'){
   const a=m.actions.find(y=>y.id===n.id);
   return {...base,counters:[{icon:'list',n:a?.params?.length||0,label:k.params},{icon:'grid',n:edges.filter(e=>e.from===n.id).length,label:k.users}]};
  }
  return {...base,counters:[{icon:'link',n:edges.filter(e=>e.to===n.id).length,label:k.uses},{icon:'grid',n:edges.filter(e=>e.from===n.id).length,label:k.users}]};
 });
 return {nodes,edges,deg};
}
function mapPanel(node,model){
 const k=t.mapCnt,byId=Object.fromEntries(model.nodes.map(n=>[n.id,n]));
 const near=model.edges.filter(e=>e.from===node.id||e.to===node.id).map(e=>byId[e.from===node.id?e.to:e.from]).filter(Boolean);
 let rows=[];
 if(node.kind==='type'){
  const x=typeById(node.id);
  rows=[[t.mapObjects,x?displayCount(typeCount(x)):'—'],[t.mapProps,String(x?.props.length||0)],[k.actions,String(node.counters[1].n)]];
 }else if(node.kind==='action'){
  const a=M().actions.find(y=>y.id===node.id);
  rows=[[t.mapAppliesTo,esc(typeById(a?.type)?.name||'—')],[t.mapStatus,a?esc(a.status||'—'):'—'],[t.mapOwner,esc(a?.owner||'—')],[t.mapRule,esc(a?.rule||'—')]];
 }else rows=[[k.uses,String(node.counters[0].n)],[k.users,String(node.counters[1].n)]];
 return `<p>${badge(t.mapKindOf[node.kind],'info')}${node.badge?' '+badge(`${node.badge} ${k.issues}`,'bad'):''}</p>${kv(rows)}<h4 class="dx-mute">${t.mapConnList} <span class="dx-count">${near.length}</span></h4>${near.length?`<ul class="dx-ul">${near.map(l=>`<li>${badge(t.mapKindOf[l.kind],'gray')}<a href="${l.href}">${esc(l.title)}</a></li>`).join('')}</ul>`:`<p class="dx-mute">${t.mapNoConn}</p>`}<a class="btn dx-sm" href="${node.href}">${t.mapOpen}</a>`;
}
function mapTab(x){
 const model=mapModel();
 if(!model.nodes.length)return `${head(t.mapTitle,{sub:t.mapSub})}${empty(t.noneFound,t.noTypesText)}`;
 const unused=!model.deg(x.id);
 const legend=Object.entries(t.legend).map(([key,label])=>({key,label,tone:MAP_TONE[key]}));
 const gr=graphHtml({
  id:'map-'+x.id,label:t.mapLabel,nodes:model.nodes,edges:model.edges,
  columns:[{key:'type',title:t.mapCols.type},{key:'action',title:t.mapCols.action},{key:'fn',title:t.mapCols.fn}],
  legend,legendTitle:t.legendTitle,defaultSel:x.id,mode:'neighbors',panel:n=>mapPanel(n,model),panelEmpty:t.mapPanelEmpty
 });
 return `${head(t.mapTitle,{sub:t.mapSub})}${unused?`<div class="dx-banner info">${dxi('cube')}<span><strong>${t.mapUnusedT}</strong> ${t.mapUnusedText} <a href="#/actions">${t.mapUnusedBtn}</a></span></div>`:''}${gr}`;
}

// "Users can edit through actions" of the actual type: the status that the server applies (proprietary type and "Actions" keys and
// "User edits" tab), no box to mark. As in Foundry, it is not a choice per property; The capabilities tab of the type is off.
// DAT-248 (ONT-07): "Users can edit through actions" is the choice of property (save in version); the note says the result with the type keys.
const editableState=(p,f)=>`<label class="dx-check"><input type="checkbox" name="editable" ${p.editableByActions&&p.canChooseEdit?'checked':''} ${p.canChooseEdit?'':'disabled'}> ${f.editable}</label><div class="dx-field"><span>${badge(tr(p.editable?'ontology.editableYes':'ontology.editableNo'),p.editable?'ok':'gray')}</span><small>${esc(tr('ontology.editableNote.'+p.editNote))}</small></div>`;
// DAT-248 (ONT-04): The operating agent changes the base type in a new version (the server only accepts while no object has value); the source chooses between the types
// that the column converts (the server converts into the projection). The primary key and link key follow the column.
const typeOptions=(labels,current)=>[...new Set([...labels,current])].map(b=>`<option ${b===current?'selected':''}>${esc(b)}</option>`).join('');
const fixedType=(p,why)=>`<select class="dx-input" name="type" disabled aria-disabled="true" title="${esc(tr(why))}"><option value="${esc(p.type)}" selected>${esc(phrase(p.type))}</option></select>`;
function baseTypeSelect(p,x){
 if(p.owner==='operational')return `<select class="dx-input" name="type" data-current="${esc(p.type)}">${typeOptions(Object.keys(OPERATIONAL_TYPES),p.type)}</select>`;
 if(p.owner!=='source'||p.sourceEncoding==='json')return fixedType(p,'ontology.baseTypeSource');
 if(p.pk||linkKeyOf(x.raw,p.key))return fixedType(p,'ontology.baseTypeKey');
 const column=(realState.sourceColumns?.[x.id]||[]).find(c=>c.name===p.key);
 if(!column)return fixedType(p,'ontology.baseTypeLoading');
 return `<select class="dx-input" name="type" data-current="${esc(p.type)}" title="${esc(tr('ontology.baseTypeConvert',{column:BASE_LABEL[column.type]||column.type}))}">${typeOptions(sourceBaseTypes(column.type),p.type)}</select>`;
}
// DAT-248 (ONT-05): The primary key is a property of the text source or integer; mark another one publishes a version that rebuilds ids (the server refuses
// while something saves current ids). The current key is marked: troca-se marking another.
function primaryKeyBox(p){
 const why=p.pk?'ontology.pkCurrent':p.owner!=='source'||!['string','integer'].includes(p.column?.type)?'ontology.pkOnlySource':p.sensitive?'ontology.pkSensitive':'';
 return `<label class="dx-check"><input type="checkbox" name="pk" ${p.pk?'checked':''}${why?` disabled aria-disabled="true" title="${esc(tr(why))}"`:''}> ${t.pk}</label>`;
}
// DAT-248 (ONT-08 to ONT-10): what the server accepts on each property (search text only; mandatory not derivative; sensitive is not key).
const settingOff=(ok,why)=>ok?'':` disabled aria-disabled="true" title="${esc(tr(why))}"`;
/** Properties: list + editor (name, description, base type, primary key, title key, display and interaction). */
function propsTab(x){
 const props=x.props;
 const sel=props.find(p=>p.id===O().propSel)||props[0];
 const keyTone=p=>p.pk?'info':'ok';
 const cols=x.real?x.props.map(p=>p.key):colsFor(x.ds[0]?.table||x.source||'');
 // Only source properties have a column; operational ones live in the workspace and are not counted.
 const sourceProps=x.real?props.filter(p=>p.owner!=='operational'):props,mapped=sourceProps.filter(p=>cols.includes(p.key)).length;
 const total=sourceProps.length+(x.real?(realState.sourceColumns?.[x.id]||[]).filter(c=>!props.some(p=>p.key===c.name)).length:0);
 const f=t.propForm;
 // DAT-111: the server keeps the name, the description and the title of a property; the rest is visible and disabled.
 const OFF=x.real?` disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`:'';
 // Columns of the source table that are not properties yet (loaded when the tab opens).
 const unmapped=x.real?(realState.sourceColumns?.[x.id]||[]).filter(c=>!props.some(p=>p.key===c.name)):[];
 const edit=sel?`<aside class="dx-prop-edit"><h3>${esc(sel.name)}</h3><form class="dx-form" data-submit="dxPropSave" novalidate>
 <h4>${f.general}</h4>${field(t.name,`<input class="dx-input" name="name" value="${esc(sel.name)}" data-focus="prop-name" required ${sel.sharedProperty?'disabled':''}>`,O().propErr||'')}${field(t.description,`<input class="dx-input" name="desc" ${sel.sharedProperty?'disabled':''} value="${esc(sel.desc||'')}" placeholder="${esc(t.propDesc(x.name))}">`)}${field(t.baseType,x.real?baseTypeSelect(sel,x):`<select class="dx-input" name="type"${OFF}>${[...new Set([...BASE_TYPES,sel.type])].map(b=>`<option ${b===sel.type?'selected':''}>${b}</option>`).join('')}</select>`)}
 ${x.real?primaryKeyBox(sel):`<label class="dx-check"><input type="checkbox" name="pk" ${sel.pk?'checked':''}${OFF}> ${t.pk}</label>`}<label class="dx-check"><input type="checkbox" name="title" ${sel.title?'checked':''} ${isRich(sel.column?.type)?'disabled':''}> ${t.titleKey}</label>${x.real?propertyDefinitionFields(sel):''}
 <h4>${f.display}</h4>${field(t.visibility,`<select class="dx-input" name="vis">${f.visOpts.map(v=>`<option value="${v}" ${v===sel.vis?'selected':''}>${v==='Normal'?T.c.normal:phrase(v)}</option>`).join('')}</select>`)}${x.real?valueFormatFields(sel):field(f.hint,`<select class="dx-input" name="hint"${OFF}>${f.hints.map(v=>`<option ${v===sel.hint?'selected':''}>${v}</option>`).join('')}</select>`)}
 <h4>${f.interaction}</h4>${x.real?editableState(sel,f):`<label class="dx-check"><input type="checkbox" name="editable" ${sel.editable?'checked':''}${OFF}> ${f.editable}</label>`}<label class="dx-check"><input type="checkbox" name="searchable" ${sel.searchable?'checked':''}${x.real?settingOff(sel.type==='String','ontology.searchableText'):OFF}> ${f.searchable}</label>
 <h4>${f.advanced}</h4><label class="dx-check"><input type="checkbox" name="required" ${sel.required?'checked':''}${x.real?settingOff(sel.owner!=='derived'&&sel.column?.nullable!==false,sel.owner==='derived'?'ontology.requiredDerived':'ontology.requiredSource'):OFF}> ${f.required}</label><label class="dx-check"><input type="checkbox" name="sensitive" ${sel.sensitive?'checked':''}${x.real?settingOff(!sel.pk,'ontology.sensitiveKey'):OFF}> ${f.sensitive}</label><p class="dx-mute">${f.column}: <code>${esc(sel.key)}</code> · ${f.api}: <code>${esc(sel.key)}</code></p>
 <div class="dx-btnrow"><button class="btn primary" type="submit">${T.c.save}</button><button class="btn dx-danger" type="button" data-a="dxPropDel" data-id="${esc(sel.id)}"${x.real&&sel.owner!=='operational'?` disabled aria-disabled="true" title="${phrase`Only operational properties can be deleted here. Source properties follow the data source.`}"`:''}>${dxi('trash')}${t.deleteProp}</button></div></form></aside>`:`<aside class="dx-prop-edit"><p class="dx-mute">${t.noProps}</p></aside>`;
 return `<div class="dx-prop-wrap"><div class="dx-prop-main">${head(t.props,{sub:t.mapped(mapped,total),actions:`${branchBar()}<button class="btn primary" data-a="dxPropNew">${dxi('plus')}${t.createProp}</button>`})}${branchBanner()}${props.length?`<div class="dx-table" style="--cols:minmax(150px,2fr) minmax(90px,1fr) 100px 120px"><div class="dx-tr h"><span>${t.propName}</span><span>${t.baseType}</span><span>${t.visibility}</span><span>${t.column}</span></div>${props.map(p=>`<button class="dx-tr ${sel&&p.id===sel.id?'on':''}" data-a="dxPropSel" data-value="${esc(p.id)}"><span>${esc(p.name)} ${p.pk?badge(t.pk,keyTone(p)):p.title?badge(t.titleKey,'ok'):''}</span><span>${esc(phrase(p.type))}</span><span>${badge(phrase(p.vis),'info')}</span><span>${x.real&&p.owner==='operational'?'—':`<code>${esc(p.key)}</code>`}</span></button>`).join('')}${unmapped.map(c=>`<div class="dx-tr"><span class="dx-mute">${esc(c.name)} ${badge(phrase('Not mapped'),'warn')}</span><span class="dx-mute">${esc(BASE_LABEL[c.type]||c.type)}</span><span>—</span><span><code>${esc(c.name)}</code></span></div>`).join('')}</div>`:empty(t.noProps,t.noPropsText,`<button class="btn primary" data-a="dxPropNew">${t.createProp}</button>`)}${x.real?timeSeriesProperties(x):''}<div class="dx-src"><strong>${t.sourceTable}</strong> <code>${esc(x.ds[0]?.table||x.source||'—')}</code> <button class="btn dx-sm" data-a="dxPropMapAll">${t.mapAll}</button> <button class="btn dx-sm" data-a="dxPropPreview">${t.preview}</button></div></div>${edit}</div>`;
}

// ---------- security, data sources, capabilities, views, automations, usage ----------
function secTab(x){
 if(x.real)return realSecurityTab(x,t.security);
 const s=x.security,k=t.sec;
 const free=KNOWN_GROUPS.filter(g=>!s.groups.some(r=>r.group===g));
 return `${head(t.security,{sub:k.sub,actions:branchBar()})}${branchBanner()}<section class="dx-box"><header><h3>${k.policy}</h3></header><div class="dx-radios">${k.policies.map(([v,l,dsc])=>`<label class="dx-check dx-radio"><input type="radio" name="policy" data-in="dxSecPolicy" value="${v}" ${s.policy===v?'checked':''}> <span><strong>${l}</strong><small class="dx-mute">${dsc}</small></span></label>`).join('')}</div></section>
 <section class="dx-box"><header><h3>${k.groups} <span class="dx-count">${s.groups.length}</span></h3>${free.length?`<span class="dx-addgrp"><select class="dx-input sm" data-in="dxSecGroupPick" aria-label="${k.pick}">${free.map(g=>`<option ${g===DX.ontology.secPick?'selected':''}>${g}</option>`).join('')}</select><button class="btn dx-sm" data-a="dxSecAdd">${dxi('plus')}${k.add}</button></span>`:''}</header>${s.groups.length?`<div class="dx-table" style="--cols:minmax(140px,2fr) minmax(120px,1.5fr) 44px"><div class="dx-tr h"><span>${k.group}</span><span>${k.role}</span><span></span></div>${s.groups.map(r=>`<div class="dx-tr"><span>${dxi('user')} ${esc(r.group)}</span><span><select class="dx-input sm" data-in="dxSecRole" data-group="${esc(r.group)}" aria-label="${k.role}: ${esc(r.group)}">${GROUP_ROLES.map(o=>`<option ${o===r.role?'selected':''}>${o}</option>`).join('')}</select></span><span>${ibtn('trash',k.remove,'dxSecDel',`data-group="${esc(r.group)}"`)}</span></div>`).join('')}</div>`:`<p class="dx-mute">${k.none}</p>`}<p class="dx-mute">${k.effect(s.policy)}</p></section>`;
}
// Type of source table (opens in the Catalog by full name) and job, pipeline or source of ingestion that writes it, read from the lineage graph.
// Without those who write, there is no "View sync job"; without the table name, it is left as text.
const sourceTableOf=(x,s)=>x.real?realState.datasets?.[s.id]||'':'';
function syncedFrom(x){
 const s=x.ds[0],{table,producer}=x.real?typeSourceNodes(typeUse().graph,x.id):{table:null,producer:null},full=sourceTableOf(x,s)||nodeTableName(table),href=tableHref(full);
 const name=href?`<a href="${esc(href)}">${esc(full)}</a>`:esc(s.table),job=producer&&hrefOf(producer)?` <a href="${esc(hrefOf(producer))}">${t.viewSyncJob}</a>`:'';
 return `<p class="dx-mute">${t.syncedFrom} ${name} ${esc(s.synced)}.${job}</p>`;
}
const sourceCell=(x,s)=>{const href=tableHref(sourceTableOf(x,s));return href?`<a href="${esc(href)}"><code>${esc(s.table)}</code></a>`:`<code>${esc(s.table)}</code>`;};
function dsTab(x){
 const k=t.dsx;
 return `${head(t.dataSources,{sub:x.real?SOURCES.note:k.sub,actions:`${branchBar()}<button class="btn primary" data-a="dxDsAdd">${dxi('plus')}${k.add}</button>`})}${branchBanner()}${x.ds.length?`<div class="dx-table" style="--cols:minmax(180px,2.4fr) minmax(110px,1fr) 90px minmax(100px,1fr) 96px"><div class="dx-tr h"><span>${k.table}</span><span>${k.mode}</span><span>${t.statusL}</span><span>${k.synced}</span><span></span></div>${x.ds.map(s=>`<div class="dx-tr"><span>${sourceCell(x,s)}${x.real?`<small class="dx-mute">${SOURCES.snapshot}: ${esc(s.snapshot||'—')}</small>`:`<small class="dx-mute">${k.mapped(x.props.filter(p=>colsFor(s.table).includes(p.key)).length,colsFor(s.table).length)}</small>`}</span><span>${s.mode==='Virtual'?badge(t.wizard.virtual,'info'):badge(k.synced1,'gray')}</span><span>${statusBadge(s.status)}</span><span>${esc(s.synced)}</span><span class="dx-rowact"><a class="icon-btn dx-ibtn" href="#/lineage?focus=${encodeURIComponent('tbl:'+s.table)}" aria-label="${T.ln.viewLineage}" title="${T.ln.viewLineage}">${dxi('flow')}</a>${ibtn('clock',x.real?(x.sourceSync==='manual'?tr('ontology.syncManual'):SOURCES.automatic):k.resync,'dxDsSync',`data-id="${esc(s.id)}"`)}${ibtn('trash',k.remove,'dxDsDel',`data-id="${esc(s.id)}" ${x.real&&x.ds.length<=1?'disabled':''}`)}</span></div>`).join('')}</div>`:empty(k.noneT,k.noneText,`<button class="btn primary" data-a="dxDsAdd">${k.add}</button>`)}${x.real?writebackPanel(x):''}`;
}
// Real types: each switch is saved in the type version (DAT-248: Search and indexing, Object views, Time series and Geospatial too); Agents stays read only.
const CAP_SWITCHES=new Set(['edits','actions','search','views','series','geo']);
// DAT-248 (ONT-15): latitude and map longitude between numerical properties of the type (saved in the version when the two are chosen).
function geoChoice(x){
 const nums=x.props.filter(p=>['Integer','Decimal','Double','Float'].includes(p.type)),g=x.geoProperties||{};
 if(!x.caps.geo)return '';
 if(nums.length<2)return `<p class="dx-mute">${esc(tr('ontology.geoNeedsNumbers'))}</p>`;
 const pick=(axis,label)=>field(label,`<select class="dx-input" data-in="otGeoProp" data-axis="${axis}">${g[axis]?'':`<option value="">${esc(tr('ontology.geoAuto'))}</option>`}${nums.map(p=>`<option value="${esc(p.key)}" ${g[axis]===p.key?'selected':''}>${esc(p.name)}</option>`).join('')}</select>`);
 return `<section class="dx-box"><header><h3>${esc(tr('ontology.geoTitle'))}</h3></header><div class="dx-two">${pick('latitude',tr('ontology.geoLatitude'))}${pick('longitude',tr('ontology.geoLongitude'))}</div><p class="dx-mute">${esc(tr('ontology.geoHint'))}</p></section>`;
}
function capTab(x){
 const k=t.capx;
 return `${head(t.capabilities,{sub:k.sub,actions:branchBar()})}${branchBanner()}<div class="dx-table" style="--cols:minmax(180px,1.4fr) minmax(200px,3fr) 70px"><div class="dx-tr h"><span>${k.cap}</span><span>${k.what}</span><span>${k.on}</span></div>${k.list.map(([key,l,dsc])=>`<div class="dx-tr"><span><strong>${l}</strong></span><span class="dx-mute">${dsc}</span><span>${toggle(!!x.caps[key],l,x.real&&CAP_SWITCHES.has(key)?'otCapToggle':'dxCapTog',`data-key="${key}"`)}</span></div>`).join('')}</div>${!x.caps.edits||!x.caps.actions?`<div class="dx-banner warn">${dxi('warn')}<span>${k.warn}</span></div>`:''}${x.real?geoChoice(x):''}`;
}
function viewsTab(x){
 if(x.real)return `${head(t.objectViews,{sub:OBJECT_VIEW.openObject,actions:`<button class="btn primary" data-a="ovConfigureType">${OBJECT_VIEW.configure}</button>`})}<section class="dx-box"><header><h3>${OBJECT_VIEW.fullView}</h3></header><p>${OBJECT_VIEW.openObject}</p><button class="btn" data-a="ovConfigureType">${OBJECT_VIEW.configure}</button></section><section class="dx-box"><header><h3>${OBJECT_VIEW.panelView}</h3></header><p class="dx-mute">${esc(tr('ontology.panelViewNote'))}</p><button class="btn" data-a="ovConfigureType" data-view="panel" ${x.caps.views?'':`disabled aria-disabled="true" title="${esc(tr('ontology.viewsOff'))}"`}>${OBJECT_VIEW.configure}</button></section>${x.caps.views?'':`<div class="dx-banner warn">${dxi('warn')}<span>${esc(tr('ontology.viewsOff'))}</span></div>`}`;
 const k=t.ovx;
 return `${head(t.objectViews,{sub:k.sub,actions:`${branchBar()}<button class="btn primary" data-a="dxViewNew">${dxi('plus')}${k.add}</button>`})}${branchBanner()}${x.views.length?`<div class="dx-table" style="--cols:minmax(140px,1.4fr) 80px minmax(160px,2fr) 170px"><div class="dx-tr h"><span>${k.name}</span><span>${k.kind}</span><span>${k.tabs}</span><span></span></div>${x.views.map(v=>`<div class="dx-tr"><span><strong>${esc(v.name)}</strong> ${v.def?badge(k.def,'ok'):''}</span><span>${esc(v.kind)}</span><span>${v.tabs.map(a=>`<span class="dx-grp">${esc(k.tabNames[a]||a)}</span>`).join('')}</span><span class="dx-rowact">${v.def?'':`<button class="btn dx-sm" data-a="dxViewDef" data-id="${esc(v.id)}">${k.makeDef}</button>`}${ibtn('edit',k.edit,'dxViewEdit',`data-id="${esc(v.id)}"`)}${ibtn('trash',k.remove,'dxViewDel',`data-id="${esc(v.id)}"`)}</span></div>`).join('')}</div>`:empty(k.noneT,k.noneText,`<button class="btn primary" data-a="dxViewNew">${k.add}</button>`)}${x.views.some(v=>v.def)?`<p class="dx-mute">${k.note} <a href="#/explorer?t=${esc(x.id)}">${t.openInExplorer}</a></p>`:''}`;
}
function autoTab(x){
 const k=t.aux,u=typeUse(),list=autosOf(x),add=label=>`<button class="btn primary" data-a="dxAutoNew" data-type="${esc(x.id)}">${label}</button>`;
 const body=u.autos.status==='error'?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(u.autos.error)}</span><button class="btn dx-sm" data-a="otRetry">${tr('lineage.retry')}</button></div>`
  :list==null?skeleton(tr('ontology.automationsLoading'))
  :list.length?`<div class="dx-table" style="--cols:minmax(160px,2fr) minmax(180px,3fr) 90px 100px"><div class="dx-tr h"><span>${k.name}</span><span>${k.cond}</span><span>${t.statusL}</span><span></span></div>${list.map(a=>`<div class="dx-tr"><span><a href="#/automate?id=${encodeURIComponent(a.id)}"><strong>${esc(a.name)}</strong></a></span><span class="dx-mute">${esc(conditionText(a.condition,id=>typeById(id)?.name||id))}</span><span>${a.state==='paused'?badge(AUTO.state.paused,'gray'):a.status==='error'?badge(AUTO.status.error,'bad'):badge(AUTO.state.enabled,'ok')}</span><span><button class="btn dx-sm" data-a="dxAutoToggle" data-id="${esc(a.id)}" ${u.busy?'disabled':''}>${a.state==='paused'?k.resume:k.pause}</button></span></div>`).join('')}</div>`
  :empty(k.noneT,k.noneText,add(k.add));
 return `${head(t.automations,{sub:k.sub,actions:add(`${dxi('plus')}${k.add}`)})}${body}`;
}
const USE_KIND={action:'action',automation:'auto',app:'module',analysis:'analysis'};
function useTab(x){
 const u=usageOf(x.id),k=t.usex,g=typeUse().graph,consumers=consumersOf(x)||[];
 const rows=[...linksOf(x.id).map(l=>[k.link,l.name,'#/ontology?view=res&k=links']),...consumers.map(n=>[USE_KIND[n.kind]?k[USE_KIND[n.kind]]:tr('lineage.kind.'+n.kind),n.name,hrefOf(n)])];
 const list=g.status==='error'?`<p class="dx-mute">${esc(g.error)}</p>`:g.status!=='ready'?skeleton(tr('ontology.usageLoading')):rows.length?`<ul class="dx-ul">${rows.map(r=>`<li>${badge(r[0],'gray')}<a href="${r[2]}">${esc(r[1])}</a></li>`).join('')}</ul>`:`<p class="dx-mute">${t.nobodyUses}</p>`;
 return `${head(t.usage,{sub:k.sub})}<div class="dx-kpis"><div class="dx-kpi"><strong>${displayCount(u.objects)}</strong><small>${t.objectsLabel}</small></div><div class="dx-kpi"><strong>${g.status==='ready'?rows.length:'—'}</strong><small>${k.refs}</small></div><div class="dx-kpi"><strong>${(b=>b?b.reduce((a,c)=>a+c,0):'—')(usageBars(x).bars)}</strong><small>${k.events}</small></div></div>
 <div class="dx-grid2"><section class="dx-box"><header><h3>${k.refsT} <span class="dx-count">${g.status==='ready'?rows.length:'—'}</span></h3></header>${list}</section>${usageBox(x)}</div>`;
}

// ---------- resource lists ----------
function resPage(k){
 const m=M(),d=D(),r=t.resx;
 const q=(O().resQ||'').toLowerCase();
 const bar=ph=>`<div class="dx-bar-row">${searchBox(O().resQ,ph,'dxResQuery','res-q')}</div>`;
 // List of object types, such as properties: the "Object types" entry from the menu opens here (Discover is the home page).
 if(k==='types'){
  const rows=allTypes().filter(x=>!q||`${x.id} ${x.name} ${x.plural||''} ${x.desc||''}`.toLowerCase().includes(q));
  return shell('types',`${head(t.res[0],{icon:'cube',sub:tr('ontology.typesSub'),actions:`${branchBar()}<button class="btn primary" data-a="dxWizardOpen">${dxi('plus')}${t.create}</button>`})}${branchBanner()}${bar(tr('ontology.searchTypes'))}${rows.length?`<div class="dx-table" style="--cols:minmax(160px,1.6fr) minmax(120px,1.2fr) minmax(110px,1fr) 110px 90px"><div class="dx-tr h"><span>${t.objectType}</span><span>${t.apiName}</span><span>${t.props}</span><span>${t.depsTitle}</span><span>${t.statusL}</span></div>${rows.map(x=>`<a class="dx-tr" href="${typeLink(x.id)}"><span><strong>${esc(x.name)}</strong><small class="dx-mute">${objectsText(x)}</small></span><span><code>${esc(x.id)}</code></span><span>${x.props.length}</span><span>${displayCount(depsCount(x))}</span><span>${badge(x.status,x.status==='Active'?'ok':'warn')}</span></a>`).join('')}</div>`:allTypes().length?empty(t.noneFound,t.noneFoundText):empty(t.noTypes,t.noTypesText,`<button class="btn primary" data-a="dxWizardOpen">${t.create}</button>`)}`);
 }
 if(k==='props'){
  const rows=m.types.flatMap(x=>x.props.map(p=>({x,p}))).filter(({x,p})=>!q||`${x.name} ${p.name} ${p.type}`.toLowerCase().includes(q));
  return shell('props',`${head(t.res[1],{icon:'list',sub:r.propsSub})}${bar(r.searchProps)}${rows.length?`<div class="dx-table" style="--cols:minmax(140px,1.5fr) minmax(120px,1.5fr) 90px minmax(120px,1.2fr)"><div class="dx-tr h"><span>${t.propName}</span><span>${t.objectType}</span><span>${t.baseType}</span><span>${t.column}</span></div>${rows.map(({x,p})=>`<a class="dx-tr" href="${typeLink(x.id)}" data-a="dxPropGo" data-type="${esc(x.id)}" data-id="${esc(p.id)}"><span>${esc(p.name)} ${p.pk?badge(t.pk,'info'):p.title?badge(t.titleKey,'ok'):''}</span><span>${esc(x.name)}</span><span>${esc(phrase(p.type))}</span><span><code>${esc(p.key)}</code></span></a>`).join('')}</div>`:empty(t.noneFound,r.noProps)}`);
 }
 // Types of action within the Ontology Manager (like in Foundry): The list is here and each line opens the Action editor.
 if(k==='actions'){
  const rows=m.actions.filter(a=>!q||`${a.id} ${a.name} ${a.type}`.toLowerCase().includes(q));
  return shell('actions',`${head(t.res[3],{icon:'bolt',sub:tr('ontology.actionTypesSub')})}${bar(tr('ontology.searchActionTypes'))}${rows.length?`<div class="dx-table" style="--cols:minmax(160px,1.6fr) minmax(120px,1.2fr) 110px"><div class="dx-tr h"><span>${esc(tr('ontology.actionTypeColumn'))}</span><span>${t.objectType}</span><span>${t.statusL}</span></div>${rows.map(a=>`<a class="dx-tr" href="${actionTypeHref(a.id,'ontology')}"><span><strong>${esc(a.name)}</strong></span><span>${esc(typeById(a.type)?.name||a.type||'—')}</span><span>${badge(tr(a.archived?'ontology.archived':'ontology.active'),a.archived?'gray':'ok')}</span></a>`).join('')}</div>`:`<p class="dx-mute">${esc(tr('ontology.noActionTypes'))}</p>`}`);
 }
 if(k==='links'){
  const rows=m.links.filter(l=>!q||l.name.toLowerCase().includes(q));
  return shell('links',`${head(t.res[2],{icon:'link',sub:r.linksSub,actions:`${branchBar()}<button class="btn primary" data-a="dxLinkNew">${dxi('plus')}${t.createLink}</button>`})}${branchBanner()}${bar(r.searchLinks)}${rows.length?`<div class="dx-table" style="--cols:minmax(120px,1.4fr) minmax(120px,1.4fr) 56px minmax(110px,1.2fr) 64px"><div class="dx-tr h"><span>${t.linkName}</span><span>${t.linkEnds}</span><span>${t.linkCard}</span><span>${t.linkKeys}</span><span></span></div>${linkRows(rows)}</div>`:empty(t.noLinks,r.noLinks,`<button class="btn primary" data-a="dxLinkNew">${t.createLink}</button>`)}`);
 }
 const gs=groupList().filter(g=>!q||`${g.name} ${g.description}`.toLowerCase().includes(q));
 return shell('groups',`${head(t.res[4],{icon:'grid',sub:r.groupsSub,actions:`<button class="btn primary" data-a="dxGroupNew">${dxi('plus')}${phrase`Create group`}</button>`})}${bar(r.searchGroups)}${gs.length?`<div class="dx-cards">${gs.map(g=>{const ts=typesOfGroup(g.id);return `<a class="dx-card dx-graphcard" href="#/ontology?view=group&g=${encodeURIComponent(g.id)}"><strong>${esc(g.name)}</strong><small class="dx-mute">${t.typesN(ts.length)}</small>${g.description?`<p class="dx-mute">${esc(g.description)}</p>`:''}${groupGraph(ts,t.groupGraphLabel(g.name))}</a>`;}).join('')}</div>`:empty(t.noGroups,r.noGroupsText,`<button class="btn primary" data-a="dxGroupNew">${phrase`Create group`}</button>`)}`);
}
function groupPage(id){
 const grp=groupList().find(x=>x.id===id),g=grp?.name||id,ts=typesOfGroup(id);
 if(!ts.length&&!grp)return shell('groups',empty(t.groupNone,t.groupNoneText,`<a class="btn" href="#/ontology">${T.c.back}</a>`));
 const ids=new Set(ts.map(x=>x.id)),ls=M().links.filter(l=>ids.has(l.from)&&ids.has(l.to));
 return shell('groups',`<a class="dx-back" href="#/ontology">${dxi('back')}${t.types}</a>${head(g,{icon:'grid',sub:grp?.description||t.groupSub(ts.length,ls.length)})}<section class="dx-box dx-graphcard">${groupGraph(ts,t.groupGraphLabel(g))}</section><div class="dx-cards">${ts.map(card).join('')}</div>`);
}
// DAT-111: versions of every type, with who, when and what changed, from the versions the server keeps.
const when=at=>at&&Number.isFinite(Date.parse(at))?new Date(at).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}):'—';
function historyPage(){
 const k=t.hist,h=realState.history;
 const f=(O().resQ||'').toLowerCase(),rows=(h?.rows||[]).filter(r=>!f||`${r.typeName} ${r.changes.join(' ')}`.toLowerCase().includes(f));
 const body=!h||h.status==='loading'?skeleton(phrase('Loading history')):h.status==='error'?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(h.error)}</span><button class="btn dx-sm" data-a="otRetry">${phrase`Try again`}</button></div>`
  :rows.length?`<div class="dx-table" style="--cols:minmax(140px,1.4fr) 70px minmax(160px,1.4fr) minmax(220px,3fr)"><div class="dx-tr h"><span>${t.objectType}</span><span>${phrase`Version`}</span><span>${k.who} · ${k.when}</span><span>${k.what}</span></div>${rows.map(r=>`<div class="dx-tr"><span><a href="${typeLink(r.typeId)}">${esc(r.typeName)}</a></span><span>${r.version}</span><span>${esc(r.who)} · ${esc(when(r.at))}</span><span>${r.changes.map(esc).join(' · ')}</span></div>`).join('')}</div>`:empty(k.none,k.noneText);
 return shell('history',`${head(t.history,{icon:'clock',sub:k.sub})}<div class="dx-bar-row">${searchBox(O().resQ,phrase('Search history'),'dxResQuery','res-q')}</div>${body}`);
}
// DAT-248 (ONT-01, ONT-02): Health issues and Cleanup come from the server (GET /v1/ontology-health and /v1/ontology-cleanup), calculated on the types that the person reads.
const SEVERITY={error:'bad',warning:'warn',info:'info'};
const typeName=id=>typeById(id)?.name||id;
const propName=(typeId,key)=>typeById(typeId)?.props.find(p=>p.key===key)?.name||key;
const checkBody=(entry,label,draw)=>entry.status==='error'?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(entry.error)}</span><button class="btn dx-sm" data-a="otChecksRetry">${esc(tr('ontology.retry'))}</button></div>`:entry.status!=='ready'?skeleton(label):draw(entry.items);
function healthPage(){
 const k=t.hlt,entry=ontologyChecks().health;
 const message=i=>tr('ontology.health.'+i.code,{type:typeName(i.typeId),property:i.property?propName(i.typeId,i.property):'',relation:i.relation||'',count:i.count??0});
 return shell('health',`${head(t.healthIssues,{icon:'warn',sub:k.sub})}${checkBody(entry,tr('ontology.healthLoading'),issues=>issues.length?`<div class="dx-table" style="--cols:80px minmax(240px,3fr) 130px"><div class="dx-tr h"><span>${k.sev}</span><span>${k.issue}</span><span></span></div>${issues.map(i=>`<div class="dx-tr"><span>${badge(k.sevs[SEVERITY[i.severity]],SEVERITY[i.severity])}</span><span>${esc(message(i))}</span><span><a class="btn dx-sm" href="${typeLink(i.typeId)}">${k.fix}</a></span></div>`).join('')}</div>`:`<div class="dx-banner ok">${dxi('check')}<span>${k.allGood}</span></div>`)}`);
}
function cleanupPage(){
 const k=t.cln,entry=ontologyChecks().cleanup;
 const label=c=>c.kind==='property'?`${typeName(c.typeId)} › ${propName(c.typeId,c.property)}`:typeName(c.typeId);
 return shell('cleanup',`${head(t.cleanup,{icon:'check',sub:k.sub})}${checkBody(entry,tr('ontology.cleanupLoading'),list=>list.length?`<div class="dx-table" style="--cols:100px minmax(140px,1.5fr) minmax(200px,2fr) 80px"><div class="dx-tr h"><span>${k.kind}</span><span>${k.name}</span><span>${k.why}</span><span></span></div>${list.map(c=>`<div class="dx-tr"><span>${badge(c.kind==='property'?tr('ontology.cleanupPropertyKind'):k.kinds.type,'gray')}</span><span><strong>${esc(label(c))}</strong></span><span class="dx-mute">${esc(tr('ontology.cleanup.'+c.reason))}</span><span>${ibtn('trash',k.remove,'dxCleanDel',`data-k="${c.kind}" data-id="${esc(c.typeId)}" data-prop="${esc(c.property||'')}" data-version="${esc(c.version)}"`)}</span></div>`).join('')}</div>`:`<div class="dx-banner ok">${dxi('check')}<span>${k.allClean}</span></div>`)}`);
}

// ---------- wizard --------
function wizard(){
 const w=O().wizard,step=O().wizardStep,k=t.wizard;if(!w)return '';
 const cols=w.cols||[];
 const tables=realState.tables,NA=`disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
 const groups=groupList(),virtual=false,validId=TYPE_API_NAME.test((w.apiName||'').trim());
 const nameTaken=allTypes().some(x=>x.id.toLowerCase()===(w.apiName||'').trim().toLowerCase());
 let body='';
 if(step===1)body=`<h2>${k.s1}</h2><p class="dx-mute">${k.s1t}</p>${field(k.table,`<select class="dx-input" data-in="dxWizTable"><option value="" ${w.table?'':'selected'}>${phrase`Select a table`}</option>${tables.map(x=>`<option value="${esc(x)}" ${x===w.table?'selected':''}>${esc(x)}</option>`).join('')}</select>`,w.fromCatalog?k.fromCatalog:'')}${virtual?`<div class="dx-banner info">${dxi('link')}<span>${badge(k.virtual,'info')} ${k.virtualNote}</span></div>`:''}<div class="dx-box"><header><h3>${k.columns}</h3><span class="dx-count">${cols.length}</span></header><ul class="dx-chips">${cols.map(c=>`<li>${esc(c)}</li>`).join('')}</ul></div>`;
 else if(step===2)body=`<h2>${k.s2}</h2>${field(MODELING.displayName+' *',`<input class="dx-input" data-in="dxWizName" data-focus="wiz-name" maxlength="256" value="${esc(w.name)}">`)}${field(MODELING.pluralName,`<input class="dx-input" data-in="dxWizPlural" data-focus="wiz-plural" maxlength="256" value="${esc(w.plural)}">`)}${field(MODELING.apiName+' *',`<input class="dx-input" data-in="dxWizApiName" data-focus="wiz-api" maxlength="32" value="${esc(w.apiName||'')}">`,nameTaken?k.nameTaken:!validId&&(w.apiName||'').trim()?MODELING.typeApiInvalid:MODELING.apiHint)}${field(k.descL,`<input class="dx-input" data-in="dxWizDesc" data-focus="wiz-desc" maxlength="2000" value="${esc(w.desc??'')}">`)}${field(k.group,`<select class="dx-input" data-in="dxWizGroup"><option value="" ${w.group?'':'selected'}>${phrase`None`}</option>${groups.map(g=>`<option value="${esc(g.id)}" ${g.id===w.group?'selected':''}>${esc(g.name)}</option>`).join('')}<option value="__new" ${w.group==='__new'?'selected':''}>${phrase`Create new group…`}</option></select>`)}${w.group==='__new'?field(phrase('New group name *'),`<input class="dx-input" data-in="dxWizNewGroup" data-focus="wiz-newgroup" maxlength="256" value="${esc(w.newGroup||'')}">`):''}`;
 else if(step===3){
  // DAT-111: choose which columns become properties, their names, the primary key (text or integer) and the title.
  const info=w.colInfo||[],typeOf=c=>info.find(i=>i.name===c),keys=cols.filter(c=>{const i=typeOf(c);return !i||i.type==='string'||i.type==='integer';});
  const titles=cols.filter(c=>!["array","struct","media","attachment","geometry"].includes(typeOf(c)?.type));
  const kept=c=>c===w.pk||c===w.title||(w.include?.[c]??true);
  body=`<h2>${k.s3}</h2><p class="dx-mute">${phrase`Table`} <code>${esc(w.table)}</code> · ${phrase`type`} <strong>${esc(w.name)}</strong></p><div class="dx-two">${field(t.pk,`<select class="dx-input" data-in="dxWizPk">${keys.map(c=>`<option ${c===w.pk?'selected':''}>${esc(c)}</option>`).join('')}</select>`)}${field(k.titleL,`<select class="dx-input" data-in="dxWizTitle">${titles.map(c=>`<option ${c===w.title?'selected':''}>${esc(c)}</option>`).join('')}</select>`)}</div><div class="dx-table" style="--cols:minmax(110px,1fr) minmax(140px,1.4fr) 90px 100px 64px"><div class="dx-tr h"><span>${k.srcCol}</span><span>${k.prop}</span><span>${t.baseType}</span><span>${phrase`Role`}</span><span>${phrase`Include`}</span></div>${cols.map(c=>`<div class="dx-tr"><span><code>${esc(c)}</code></span><span><input class="dx-input sm" data-in="dxWizPropName" data-col="${esc(c)}" data-focus="wiz-prop-${esc(c)}" aria-label="${esc(k.prop)}: ${esc(c)}" maxlength="256" value="${esc(w.names?.[c]??c)}" ${kept(c)?'':'disabled'}></span><span>${esc(BASE_LABEL[typeOf(c)?.type]||'—')}</span><span>${c===w.pk?badge(t.pk,'info'):c===w.title?badge(k.titleL,'ok'):'—'}</span><span><input type="checkbox" data-in="dxWizInclude" data-col="${esc(c)}" aria-label="${phrase`Include ${esc(c)}`}" ${kept(c)?'checked':''} ${c===w.pk||c===w.title?'disabled':''}></span></div>`).join('')}</div>`;
  body+=`<p class="dx-mute">${MODELING.titleHint}</p>`;
 }
 else if(step===4)body=`<h2>${k.s4}</h2><p class="dx-mute">${k.s4t}</p><label class="dx-check"><input type="checkbox" data-in="dxWizGen" ${w.gen?'checked':''}> ${esc(k.gen(w.name))}</label>`;
 else body=`<h2>${k.s5}</h2>${field(k.project,`<select class="dx-input" ${NA}><option>${phrase`Not available yet`}</option></select>`)}<div class="dx-banner info">${dxi('check')}<span>${k.done}</span></div>`;
 const blocked=step===1&&!w.table||step===2&&(!(w.name||'').trim()||nameTaken||!validId||w.group==='__new'&&!(w.newGroup||'').trim())||step===3&&(!w.pk||!w.title);
 return `<div class="dx-wiz"><header><h2>${k.title}</h2><a class="icon-btn" href="${w.from?'#/catalog?table='+encodeURIComponent(w.from):'#/ontology'}" aria-label="${T.c.close}">${dxi('close')}</a></header><div class="dx-wiz-b"><ol class="dx-steps">${k.steps.map((s,i)=>`<li class="${i+1===step?'on':i+1<step?'done':''}"><span>${i+1<step?dxi('check'):i+1}</span>${s}</li>`).join('')}</ol><div class="dx-wiz-c">${body}${w.error?`<div class="dx-banner bad" role="alert">${esc(w.error)}</div>`:''}</div></div><footer><button class="btn" data-a="dxWizBack" ${step===1?'disabled':''}>${T.c.back}</button>${step<5?`<button class="btn primary" data-a="dxWizNext" ${blocked?'disabled':''}>${T.c.next}</button>`:`<button class="btn primary" data-a="dxWizFinish" ${w.saving?'disabled':''}>${w.saving?phrase('Creating…'):t.create}</button>`}</footer></div>`;
}

export function pageOntology(){
 const p=S.ui.params||{};
 if(p.view==='interfaces')return shell('interfaces',interfaceList());
 if(p.view==='interface')return shell('interfaces',interfacePage());
 if(p.view==='definitions')return shell(p.kind==='shared'?'shared':'values',definitionPage(p.kind==='shared'?'shared':'values'));
 if(p.view==='functions'||p.view==='res'&&p.k==='functions')return shell('functions',functionList());
 if(p.view==='function')return functionPage();
 if(p.view==='wizard')return `<div class="dx-page">${wizard()}</div>`;
 if(p.view==='proposals')return shell('proposals',proposalsList());
 if(p.view==='proposal')return shell('proposals',proposalPage());
 if(p.view==='suggestion')return shell('proposals',suggestionPage());
 if(p.view==='history')return historyPage();
 if(p.view==='health')return healthPage();
 if(p.view==='cleanup')return cleanupPage();
 if(p.view==='res')return resPage(p.k);
 if(p.view==='group')return groupPage(p.g);
 if(p.view==='type'){
  const x=typeById(p.t);
  if(!x)return `<div class="dx-page">${empty(t.typeNotFound,t.backToList,`<a class="btn" href="#/ontology">${T.c.back}</a>`)}</div>`;
  const tab=O().tab;
  const body=tab==='properties'?propsTab(x):tab==='interfaces'?typeInterfaces(x):tab==='map'?mapTab(x):tab==='sec'?secTab(x):tab==='ds'?dsTab(x):tab==='cap'?capTab(x):tab==='ov'?viewsTab(x):tab==='auto'?autoTab(x):tab==='use'?useTab(x):tab==='api'?objectTypeApiTab(x):overview(x);
  return `<div class="dx-split">${typeMenu(x,tab)}<div class="dx-pane">${body}</div></div>`;
 }
 return home();
}
