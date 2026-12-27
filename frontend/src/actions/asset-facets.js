import {ASSET_FACETS,assetFacetOptions} from '../services/asset-facets.js';
import {t} from '../core/i18n.js';

// Disposable popover model; options and results have separate cancellations.
export function createAssetFacets({signal,isActive,paint,onChange}){
 let request,timer,serial=0,disposed=false;
 const f={open:false,group:'',tagKey:'',query:'',items:[],cursor:'',loading:false,error:'',hint:'',values:Object.fromEntries(ASSET_FACETS.map(key=>[key,[]])),labels:new Map()};
 const active=()=>!disposed&&!signal.aborted&&isActive();
 const draw=()=>{if(active())paint();};
 const abort=()=>{clearTimeout(timer);request?.abort();serial++;};
 const focus=()=>document.querySelector('[data-focus="asset-facet-query"],.asset-facet [role^="menuitem"]')?.focus();
 const outside=event=>{if(active()&&f.open&&!event.target.closest('.asset-facet,[data-a="hostedBrowseFilters"],[data-a="hostedBrowseFilterChip"]'))f.close(false);};
 f.active=()=>ASSET_FACETS.some(key=>f.values[key].length);
 f.dispose=()=>{disposed=true;abort();document.removeEventListener('click',outside);signal.removeEventListener('abort',f.dispose);};
 signal.addEventListener('abort',f.dispose,{once:true});
 f.close=(restore=true)=>{if(!active())return;f.open=false;abort();document.removeEventListener('click',outside);draw();if(restore)document.querySelector('[data-focus="table-browser-filters"]')?.focus();};
 f.show=(group='',tagKey='')=>{
  if(!active()||group&&!ASSET_FACETS.includes(group))return;
  abort();Object.assign(f,{open:true,group,tagKey,query:'',items:[],cursor:'',loading:false,error:'',hint:''});
  document.addEventListener('click',outside);draw();
  if(group)void f.load();focus();
 };
 f.load=async(append=false)=>{
  if(!active()||!f.open||!f.group)return;
  const cursor=append?f.cursor:'';abort();request=new AbortController();const id=serial;
  f.loading=true;f.error='';if(!append){f.items=[];f.cursor='';}draw();
  const focusBefore=f.group==='certifications'?document.activeElement?.getAttribute('data-focus'):null;
  try{
   const page=await assetFacetOptions(f.group,{query:f.query,tagKey:f.tagKey,cursor,signal:request.signal});
   if(!active()||!f.open||id!==serial)return;
   const focusResult=focusBefore&&document.activeElement?.getAttribute('data-focus')===focusBefore;
   f.items=[...new Map([...(append?f.items:[]),...page.items].map(row=>[row.value,row])).values()];f.cursor=page.cursor||'';f.hint=page.hint||'';f.loading=false;draw();if(focusResult)focus();
  }catch(error){if(active()&&f.open&&id===serial){f.error=t('assetFilters.failed');f.loading=false;draw();}}
 };
 f.search=value=>{if(!active()||!f.open||f.query===value)return;abort();f.query=value;f.items=[];f.loading=true;f.error='';f.cursor='';draw();const id=serial;timer=setTimeout(()=>{if(active()&&f.open&&serial===id)void f.load();},200);};
 f.back=()=>f.show(f.tagKey?'tagAny':'');
 f.pick=index=>{
  if(!active()||!f.open||f.loading)return;
  const item=f.items[Number(index)];if(!item)return;
  const values=f.values[f.group],found=values.indexOf(item.value),limit=f.group==='tagAny'?50:20;
  if(found<0&&values.length>=limit){f.error=t('assetFilters.limit',{limit});draw();return;}
  if(found>=0)values.splice(found,1);else{values.push(item.value);f.labels.set(f.group+'\n'+item.value,item.chipLabel||item.label);}
  f.close();onChange();
 };
 f.child=index=>{const item=f.items[Number(index)];if(active()&&item?.childKey&&!f.loading)f.show('tagAny',item.childKey);};
 f.clear=group=>{
  if(!active()||group&&!ASSET_FACETS.includes(group))return;
  if(group)f.values[group]=[];else for(const key of ASSET_FACETS)f.values[key]=[];
  if(f.open)f.close();onChange();
 };
 return f;
}
