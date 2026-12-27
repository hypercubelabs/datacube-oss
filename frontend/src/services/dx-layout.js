// DAT-9 part 2: configurable Object View. Each object type has a layout (tabs with widgets) saved in the workspace; without one, a default is derived.
import {T} from '../core/foundry-strings.js';
import {typeById,layoutSaved,saveLayout,resetLayout,M} from './dx-data.js';
import {savedObjectLayout,changeViewDraft} from './object-view-state.js';

/** Widget kinds a person can add. only: object type the kind needs. */
export const KINDS=['properties','links','history','timeline','stack','tabs','kpis','banner','combo','series','map','image','source','comments','items','deliveries','queue'];
export const ONLY={items:'order',deliveries:'order',queue:'order'};
export const CONTAINERS=['stack','tabs'];
let n=0;
export const newId=p=>`${p}${Date.now().toString(36)}${n++}`;
const W=(kind,o={})=>({id:'w-'+kind+(o.n||''),kind,w:'full',...o});
export function defaultLayout(typeId){
 const k=T.ov;
 if(typeId==='order'&&!typeById(typeId)?.real){
  const o=T.obj;
  return {tabs:[
   {id:'overview',name:o.overview,widgets:[W('banner'),W('kpis'),W('properties',{w:'half'}),W('series',{w:'half',cfg:{m:'supplier'}}),W('combo'),W('series',{w:'half',n:2,cfg:{m:'avg'}}),W('series',{w:'half',n:3,cfg:{m:'open'}}),W('map',{w:'half'}),W('image',{w:'half'}),W('timeline'),W('links'),W('history',{title:o.lastEdits})]},
   {id:'items',name:o.items,widgets:[W('items')]},
   {id:'deliveries',name:o.deliveries,widgets:[W('deliveries')]},
   {id:'history',name:o.history,widgets:[W('history')]},
   {id:'source',name:o.source,widgets:[W('source')]},
   {id:'comments',name:k.commentsTab,widgets:[W('comments')]},
   {id:'queue',name:o.queueTab,widgets:[W('queue')]}
  ]};
 }
 const x=typeById(typeId),view=x?.views?.find(v=>v.def)||x?.views?.[0],names=T.ont.ovx.tabNames;
 const body={overview:[W('properties',{w:'half'}),W('links',{w:'half'})],links:[W('links')],history:[W('history')],source:[W('source')]};
 if(x?.real&&x.timeSeries?.length)body.overview.unshift(W('series'));
 const tabs=(view?view.tabs:x?.real?['overview','source']:['overview']).map(t=>({id:t,name:names[t]||t,widgets:body[t]||[W('properties')]}));
 tabs.push({id:'comments',name:k.commentsTab,widgets:[W('comments')]});
 return {tabs};
}
export const layoutFor=typeId=>structuredClone(typeById(typeId)?.real?savedObjectLayout(typeId)||defaultLayout(typeId):layoutSaved(typeId)||defaultLayout(typeId));
export const isCustom=typeId=>!!layoutSaved(typeId);
/** Edits a copy of the layout and saves it for the type. */
export function editLayout(typeId,fn){if(typeById(typeId)?.real){changeViewDraft(typeId,fn);return;}const l=layoutFor(typeId);fn(l);saveLayout(typeId,l);}
export const resetLayoutOf=typeId=>resetLayout(typeId);
export const flat=w=>[w,...(w.children||[]).flatMap(flat)];
/** Widget by id anywhere in the layout, with the list that holds it. */
export function findWidget(layout,id){
 for(const tab of layout.tabs){
  const hit=(list)=>{for(let i=0;i<list.length;i++){if(list[i].id===id)return {list,i,w:list[i],tab};const c=list[i].children&&hit(list[i].children);if(c)return c;}return null;};
  const r=hit(tab.widgets);if(r)return r;
 }
 return null;
}
export const kindsFor=typeId=>KINDS.filter(k=>!ONLY[k]||ONLY[k]===typeId);
export const modelHas=()=>!!M();
