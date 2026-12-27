// DAT-10: registry of the "Open in..." menu (button and right click). Each target registers itself once with the kinds of item it can open;
// DAT-11 adds Vertex and Map by calling registerOpenIn() from its own module. Kinds: table, type, object, app, action, fn, analysis, auto.
//   registerOpenIn({id, label, icon, kinds:[...], href:(kind,id)=>'#/route?...' | null, order})
// `id` of the item: table = full name (lumina.sales.orders); type/app/action/fn/analysis/auto = id in the ontology; object = "<type>/<object id>".
const REG=[];
export function registerOpenIn(entry){
 const i=REG.findIndex(x=>x.id===entry.id);
 if(i>=0)REG[i]=entry;else REG.push(entry);
 REG.sort((a,b)=>(a.order??50)-(b.order??50));
}
/** Entries that can open this kind of item: [{id,label,icon,href}] (entries whose href() returns nothing are left out). */
export function openInItems(kind,id){
 return REG.filter(e=>e.kinds.includes(kind)).map(e=>({id:e.id,label:e.label,icon:e.icon||'next',href:e.href(kind,id)})).filter(i=>i.href);
}
/** Reads the item behind a link or a marked element (used by the right-click menu); returns {kind,id} or null. */
export function itemFromElement(el){
 const mark=el.closest?.('[data-openin]');
 if(mark){const v=mark.dataset.openin,i=v.indexOf(':');return {kind:v.slice(0,i),id:v.slice(i+1)};}
 const n=el.closest?.('.dxg-n[data-ctx]');
 if(n){const v=n.dataset.ctx,i=v.indexOf(':');return {kind:v.slice(0,i),id:v.slice(i+1)};}
 const a=el.closest?.('a[href]');
 if(!a)return null;
 const h=a.getAttribute('href')||'';let m;
 if((m=/^#\/object\/([^/?]+)\/([^?]+)/.exec(h)))return {kind:'object',id:`${m[1]}/${decodeURIComponent(m[2])}`};
 if((m=/^#\/ontology\?(?:.*&)?t=([^&]+)/.exec(h)))return {kind:'type',id:decodeURIComponent(m[1])};
 if((m=/^#\/explorer\?(?:.*&)?t=([^&]+)/.exec(h)))return {kind:'type',id:decodeURIComponent(m[1])};
 if((m=/^#\/catalog\?(?:.*&)?table=([^&]+)/.exec(h)))return {kind:'table',id:decodeURIComponent(m[1])};
 if((m=/^#\/workshop\?(?:.*&)?id=([^&]+)/.exec(h)))return {kind:'app',id:decodeURIComponent(m[1])};
 if((m=/^#\/actions\?(?:.*&)?a=([^&]+)/.exec(h)))return {kind:'action',id:decodeURIComponent(m[1])};
 return null;
}
