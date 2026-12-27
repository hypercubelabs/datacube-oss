// Compatible additive extension of the existing local adapter. Unknown fields survive writes.
export const STORAGE_KEY = 'databricks.local.v1';
const empty = () => ({version:1,resources:[],preferences:{theme:'dark',collapsed:false,groups:{}},favorites:[],recents:[],runs:[],queryHistory:[],catalogs:[],tables:[],folders:[],activity:[],homeFeedback:{},homePreferences:{}});
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
let data=empty(), storageError=null, observedRaw;
// Product state (resources, recents, runs...) lives only in memory and is filled from the API after sign-in.
// Only presentation preferences are persisted; anything else in the stored document is ignored, never imported.
function read() {
  try {observedRaw=undefined;const raw=localStorage.getItem(STORAGE_KEY);observedRaw=raw;const saved=raw===null?null:JSON.parse(raw);data.preferences={...empty().preferences,...(object(saved)&&object(saved.preferences)?saved.preferences:{})};}
  catch{data.preferences={...empty().preferences};}
  storageError=null;
}
read();
export const store = {
  get: () => structuredClone(data),
  refresh({notify=false}={}) {const previous=observedRaw;read();if(notify&&previous!==observedRaw)window.dispatchEvent(new CustomEvent('local:state'));return this.get();},
  error: () => storageError,
  update(fn,{fresh=false}={}) {if(fresh)this.refresh({notify:true});const next=structuredClone(data);fn(next);const serialized=JSON.stringify({version:1,preferences:next.preferences});localStorage.setItem(STORAGE_KEY,serialized);observedRaw=serialized;data=next;window.dispatchEvent(new CustomEvent('local:state'));return this.get();},
  preference(key,value){return this.update(s=>s.preferences[key]=value);},
  favorite(id){return this.update(s=>s.favorites=s.favorites.includes(id)?s.favorites.filter(x=>x!==id):[...s.favorites,id]);},
  visit(id){return this.update(s=>s.recents=[{...s.recents.find(x=>x.id===id),id,at:new Date().toISOString()},...s.recents.filter(x=>x.id!==id)].slice(0,100));}
};
export const uid=()=>crypto.randomUUID();
export const OWNER='Local user';
export const S={ui:{route:'home',params:{},mobileNav:false,overlay:null,homeMode:'Ask',homeCategory:'Suggested',homeQuery:'',homeStatus:'idle',homeItems:[],homeError:null,workspace:{folder:'Home',expanded:new Set(),treeLoads:{},selected:new Set(),query:'',sort:'name',direction:1,panel:true,items:[],status:'idle',types:[]},toast:null}};
window.addEventListener('storage',event=>{if(event.key===STORAGE_KEY){read();window.dispatchEvent(new CustomEvent('local:state'));}});
