import {resourceMenuButton} from '../components/resource-lifecycle-menu.js';
import {activeBranch} from '../services/ontology-branches-api.js';
import {esc} from '../core/utils.js';
import {INTERFACES as t} from '../core/ontology-interface-strings.js';
import {interfaceState as state} from '../services/ontology-interfaces-api.js';
import {realState} from '../services/dx-real.js';
import {columnSummary} from './ontology-rich.js';
import {richValueHtml} from '../services/ontology-rich-values.js';
import {head,empty,badge,tabs,searchBox,dtFull,formatted} from './dx-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {interfaceBinding} from '../services/ontology-interface-forms.js';
import {implementersOf,interfaceColumnNames,localProperty} from '../services/interface-objects.js';
import {objectHref,objectKeyOf} from '../services/object-links.js';
import {t as tr} from '../core/i18n.js';

const refresh=`<button class="btn" data-a="dxInterfaceRefresh">${t.refresh}</button>`;
const typeName=id=>realState.types.find(x=>x.id===id)?.displayName||id;
const refLink=ref=>`#/ontology?view=interface&id=${encodeURIComponent(ref.id)}&version=${encodeURIComponent(ref.version)}`;
export function interfaceList(){
  const top=head(t.title,{icon:'grid',actions:refresh+(!activeBranch()?`<button class="btn" data-a="dxInterfaceArchived">${state.archived?t.showActive:t.showArchived}</button>`:'')+(!state.archived?`<button class="btn primary" data-a="dxInterfaceNew">${t.new}</button>`:'')});
  if(state.status==='loading')return top+skeleton(t.loading);
  if(state.status==='error')return top+empty(t.title,state.error);
  const query=state.query.toLowerCase(),items=state.items.filter(x=>`${x.displayName} ${x.ref.id} ${x.description||''}`.toLowerCase().includes(query));
  return top+searchBox(state.query,t.search,'dxInterfaceSearch','interface-search')+(items.length?`<div class="dx-table" style="--cols:minmax(200px,2fr) 90px 90px 90px 90px 48px"><div class="dx-tr h"><span>${t.name}</span><span>${t.version}</span><span>${t.properties}</span><span>${t.links}</span><span>${t.actions}</span><span></span></div>${items.map(x=>`<div class="dx-tr"><span>${x.archived?`<strong>${esc(x.displayName)}</strong>`:`<a href="${refLink(x.ref)}"><strong>${esc(x.displayName)}</strong></a>`}<small>${esc(x.description||x.ref.id)}</small></span><span>${badge(x.ref.version,'gray')}</span><span>${x.properties.length}</span><span>${x.links.length}</span><span>${x.actions.length}</span><span>${x.canArchive&&!activeBranch()?resourceMenuButton({action:'dxInterfaceMenu',id:x.ref.id,name:x.displayName}):''}</span></div>`).join('')}</div>`:empty(t.title,t.empty));
}
const required=p=>badge(p.required?t.requiredBadge:t.optional,p.required?'info':'gray');
function definition(item){
  return `<section class="dx-box"><header><h3>${t.properties}</h3></header>${item.properties.length?`<dl class="dx-kv">${item.properties.map(p=>`<dt>${esc(p.column.name)} ${required(p)}</dt><dd>${esc(columnSummary(p.column))}${p.column.nullable?` · ${t.nullable}`:''}</dd>`).join('')}</dl>`:''}</section>
    <section class="dx-box"><header><h3>${t.links}</h3></header><dl class="dx-kv">${item.links.map(l=>`<dt>${esc(l.name)} ${required(l)}</dt><dd>${esc(l.target.id)} · ${esc(l.target.version)} · ${l.cardinality==='many'?t.many:t.one}</dd>`).join('')}</dl></section>
    <section class="dx-box"><header><h3>${t.actions}</h3></header>${item.actions.map(a=>`<h4>${esc(a.name)} ${required(a)}</h4><p class="dx-mute">${a.parameters.map(p=>`${esc(p.column.name)} · ${esc(columnSummary(p.column))}`).join(', ')}</p>`).join('')}</section>`;
}
function implementations(item){
  const types=realState.types.filter(type=>(type.raw.interfaceImplementations||[]).some(x=>x.interface.id===item.ref.id&&x.interface.version===item.ref.version));
  return types.length?`<div class="dx-table" style="--cols:minmax(180px,2fr) 120px 150px"><div class="dx-tr h"><span>${t.type}</span><span>${t.implementationVersion}</span><span></span></div>${types.map(type=>`<div class="dx-tr"><a href="#/ontology?view=type&t=${encodeURIComponent(type.id)}">${esc(type.displayName)}</a><span>${badge(type.version,'gray')}</span><span><button class="btn dx-sm" data-a="dxInterfaceImplement" data-type="${esc(type.id)}" data-id="${esc(item.ref.id)}">${t.editImplementation}</button></span></div>`).join('')}</div>`:empty(t.implementations,t.noImplementations);
}
const select=(key,options,value)=>`<select class="dx-input" aria-label="${esc({filterProperty:t.property,operator:t.operator,order:t.order,direction:t.order}[key]||key)}" data-in="dxInterfaceFilter" data-key="${key}">${options.map(([id,label])=>`<option value="${esc(id)}" ${id===value?'selected':''}>${esc(label)}</option>`).join('')}</select>`;
const filterable=p=>['string','integer','decimal','boolean','date','timestamp'].includes(p.column.type);
// Value of an interface property with formatting of the property connected to the concrete type (date with year, currency), as in the type exploitation.
function valueCell(row,item,type,alias){
  const value=row.properties[alias],v=value?.type==='null'?null:value?.value;
  if(value===undefined||v==null||v==='')return '—';
  if(value.type==='date')return dtFull(v);
  return (['decimal','integer','double'].includes(value.type)&&formatted(localProperty(type,item,alias),v))||richValueHtml(value);
}
// Objects of the interface (Objects and Object Explorer tab): object title with concrete type below, interface properties by display name
// and total.
export function interfaceObjects(item){
  const data=state.objects,properties=item.properties.filter(filterable),column=properties.find(p=>p.column.name===data.filterProperty)?.column;
  const names=interfaceColumnNames(item,implementersOf(item,realState.types)),named=list=>list.map(p=>[p.column.name,names[p.column.name]]);
  const total=data.status==='ready'&&Number.isInteger(data.matchedCount)?`<span class="dx-badge info" role="status">${esc(tr('explorer.interfaceResults',{count:data.matchedCount}))}</span>`:'';
  const bar=`<div class="dx-toolbar">${select('filterProperty',[['',t.filter],...named(properties)],data.filterProperty)}${select('operator',[['eq',t.equals],['lt',t.less],['gt',t.greater],...(column?.type==='string'?[['contains',t.contains]]:[])],data.operator)}<input class="dx-input" aria-label="${t.value}" data-in="dxInterfaceFilter" data-key="value" value="${esc(data.value)}">${select('order',[['',t.identity],...named(properties)],data.order)}${select('direction',[['asc',t.ascending],['desc',t.descending]],data.direction)}<button class="btn primary" data-a="dxInterfaceApply">${t.apply}</button><button class="btn" data-a="dxInterfaceClear">${t.clear}</button>${total}</div>`;
  if(data.status==='loading')return bar+skeleton(t.loadingObjects);
  if(data.status==='error')return bar+empty(t.objects,data.error);
  if(!data.items.length)return bar+empty(t.objects,t.noObjects);
  return bar+`<div class="dx-table" style="--cols:minmax(200px,1.6fr) ${item.properties.map(()=>'minmax(120px,1fr)').join(' ')} minmax(200px,1.4fr)"><div class="dx-tr h"><span>${t.object}</span>${item.properties.map(p=>`<span>${esc(names[p.column.name])}</span>`).join('')}<span>${t.links} · ${t.actions}</span></div>${data.items.map((row,index)=>{
    const bound=interfaceBinding(row,item,realState.types),type=realState.types.find(x=>x.id===row.object.typeId),key=objectKeyOf(row.object.typeId,row.object.objectId);
    return `<div class="dx-tr"><a href="${objectHref(row.object.typeId,row.object.objectId)}" title="${esc(key)}"><strong>${esc(row.title||key)}</strong><small>${esc(typeName(row.object.typeId))}</small></a>${item.properties.map(p=>`<span>${valueCell(row,item,type,p.column.name)}</span>`).join('')}<span>${item.links.filter(l=>bound?.links[l.name]).map(l=>`<button class="btn dx-sm" data-a="dxInterfaceLinks" data-index="${index}" data-alias="${esc(l.name)}">${esc(l.name)}</button>`).join('')}${item.actions.filter(a=>bound?.actions[a.name]).map(a=>`<button class="btn dx-sm" data-a="dxInterfacePropose" data-index="${index}" data-alias="${esc(a.name)}">${esc(a.name)}</button>`).join('')}</span></div>`;
  }).join('')}</div>${data.nextCursor?`<button class="btn" data-a="dxInterfaceMore">${t.more}</button>`:''}`;
}
export function interfacePage(){
  if(state.selectedStatus==='loading')return skeleton(t.loading);
  const item=state.selected;if(!item)return empty(t.title,state.error||t.noAccess);
  const header=head(item.displayName,{icon:'grid',sub:`${esc(item.description||item.ref.id)} · ${badge(item.ref.version,'gray')}`,actions:refresh+`<button class="btn primary" data-a="dxInterfaceEdit">${t.edit}</button>`+(item.canArchive&&!activeBranch()?`<button class="btn" data-a="dxInterfaceLifecycle" data-id="${esc(item.ref.id)}">${t.delete}</button>`:'')});
  return `<a class="dx-back" href="#/ontology?view=interfaces">← ${t.title}</a>${header}${tabs([['overview',t.overview],['implementations',t.implementations],['objects',t.objects]],state.tab,'dxInterfaceTab')}${state.tab==='objects'?interfaceObjects(item):state.tab==='implementations'?implementations(item):definition(item)}`;
}
export function typeInterfaces(type){
  const entries=type.raw?.interfaceImplementations||[],title=head(t.title,{actions:`<button class="btn primary" data-a="dxInterfaceImplement" data-type="${esc(type.id)}">${t.implement}</button>`});
  return title+(entries.length?entries.map(entry=>`<section class="dx-box"><header><h3><a href="${refLink(entry.interface)}">${esc(state.items.find(i=>i.ref.id===entry.interface.id)?.displayName||entry.interface.id)}</a> ${badge(entry.interface.version,'gray')}</h3><span><button class="btn dx-sm" data-a="dxInterfaceImplement" data-type="${esc(type.id)}" data-id="${esc(entry.interface.id)}">${t.editImplementation}</button><button class="btn dx-sm dx-danger" data-a="dxInterfaceRemove" data-type="${esc(type.id)}" data-id="${esc(entry.interface.id)}">${t.removeImplementation}</button></span></header><dl class="dx-kv">${[['properties',t.properties],['links',t.links]].map(([key,label])=>`<dt>${label}</dt><dd>${Object.entries(entry[key]).map(([alias,local])=>`${esc(alias)} → ${esc(local)}`).join(', ')||'—'}</dd>`).join('')}<dt>${t.actions}</dt><dd>${Object.entries(entry.actions).map(([alias,binding])=>`${esc(alias)} → ${esc(binding.definition.id)} · ${esc(binding.definition.version)}`).join(', ')||'—'}</dd></dl></section>`).join(''):empty(t.title,t.noImplementations))+(type.interfaces?.length?`<p class="dx-mute">${t.legacy}</p>`:'');
}
