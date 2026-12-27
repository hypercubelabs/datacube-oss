// Menus, balloons and new Catalog screen dialogues (feedback, create schema, bookmarks, tree line menu).
import {S} from '../core/store.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {catalogApi} from '../services/catalog-api.js';
import {activityApi} from '../services/activity-api.js';
import {feedbackApi} from '../services/feedback-api.js';
import {C} from './catalog.js';
import {phrase, t} from '../core/i18n.js';
import {locationsApi} from '../services/external-data-api.js';
import {notificationsApi} from '../services/notifications-api.js';
import {destinationsApi} from '../services/catalog-meta-api.js';
import {externalUrl} from '../services/volumes-api.js';
// Refusals of Create schema with a storage location, in the words of the form.
const schemaError=error=>error?.details?.[0]?.field==='body.storageRoot'?t(error.status===409?'externalStorage.overlap':'externalStorage.notCovered'):error?.status===403?t('externalStorage.forbidden'):error.message;

const FAVORITE_KIND={Catalog:'catalog',Schema:'schema',Table:'dataset',Function:'function',Volume:'volume','Metric view':'metric_view'};
// Find the item (catalogue, schema, table) already loaded into the tree.
function findItem(id,type){const state=S.ui.catalog,matches=item=>item?.id===id&&(!type||item.type===type);return state.catalogs.find(matches)||Object.values(state.children).flat().find(matches)||(matches(state.object)?state.object:null)||(matches(state.table)?state.table:null);}
const resourceId=item=>item.type==='Table'?item.datasetId:item.type==='Volume'?item.volumeId:item.id;
const isFavorite=item=>{const kind=item.type;return S.ui.catalog.activity.favorites.some(entry=>entry.id===item.id&&entry.type===kind);};
function rememberFavorite(item,on,saved){const state=S.ui.catalog,others=state.activity.favorites.filter(entry=>!(entry.id===item.id&&entry.type===item.type));state.activity.favorites=on?[...others,{id:item.id,name:item.name,type:item.type,catalog:item.catalog||'',schema:item.schema||'',at:saved?.at||null}]:others;if(state.table?.id===item.id)state.table.favorite=on;if(state.object?.id===item.id)state.object.favorite=on;const page=S.ui.gov?.fn?.page;if(item.type==='Function'&&page?.fn?.id===item.id)page.favorite=on;}
function closeAndFocus(){const opener=closeOverlay();renderOverlay();focus(opener);}

export const CMA={
 catalogFeedbackOpen(el){closeOverlay();openOverlay('catalogFeedback',el);Object.assign(S.ui.overlay,{text:'',error:null,saving:false});renderOverlay();focus('[data-focus="catalog-feedback-text"]');},
 catalogSchemaCreateOpen(el){const object=S.ui.catalog.object;if(!object||object.type!=='Catalog')return;openOverlay('catalogSchemaForm',el);const o=S.ui.overlay;Object.assign(o,{catalog:object.id,draft:{name:'',comment:'',location:'',subpath:'',access:'',email:''},locations:{status:'loading',items:[]},destinations:{status:'loading',items:[]},error:null,saving:false});renderOverlay();focus('[data-focus="catalog-schema-name"]');
  // External locations the person can see, and the notification destinations the person can use (R3G), for Storage location and Access requests.
  const load=(key,fetch)=>fetch().then(items=>{if(S.ui.overlay!==o)return;o[key]={status:'ready',items};renderOverlay();},error=>{if(S.ui.overlay!==o)return;o[key]={status:'error',items:[],error:key==='locations'?t('externalStorage.locationsFailed'):error.message};renderOverlay();});
  void load('locations',()=>locationsApi.list());void load('destinations',()=>notificationsApi.usable());},
 // Menu . . from the tree line.
 catalogRowMenu(el){
  if(S.ui.overlay?.type==='catalogRowMenu'&&S.ui.overlay.rowId===el.dataset.id&&(!el.dataset.kind||S.ui.overlay.itemType===el.dataset.kind)){closeAndFocus();return;}
  const item=findItem(el.dataset.id,el.dataset.kind);if(!item)return;
  openOverlay('catalogRowMenu',el);
  Object.assign(S.ui.overlay,{rowId:item.id,itemType:item.type,copyPath:item.fullName||item.id,kind:item.type.toLowerCase(),favoritable:!!FAVORITE_KIND[item.type]&&!!resourceId(item),favorite:isFavorite(item)});
  renderOverlay();
 },
 async catalogRowCopy(el){closeOverlay();renderOverlay();try{await navigator.clipboard.writeText(el.dataset.value);toast(phrase('Copied to clipboard'));}catch{toast(phrase('Copy is unavailable in this browser'),true);}},
 async catalogRowFavorite(el){
  const item=findItem(el.dataset.value,el.dataset.kind);closeOverlay();renderOverlay();if(!item)return;const kind=FAVORITE_KIND[item.type],id=resourceId(item);if(!kind||!id)return;
  const on=!isFavorite(item);
  try{const saved=await activityApi.setFavorite(kind,id,on);rememberFavorite(item,on,saved);toast(on?phrase('Added to favorites'):phrase('Removed from favorites'));}catch(error){toast(error.message,true);}
  render();
 },
 // Focus of a line: the tree shows only her catalog; click back to normal.
 catalogRowFocus(el){const state=S.ui.catalog,item=findItem(el.dataset.id,el.dataset.kind);if(!item)return;const root=item.type==='Catalog'?item.id:item.catalog||item.id.split('.')[0];state.focusRoot=state.focusRoot===root?null:root;render();},
 // Open object bookmark (catalogue or schema).
 async catalogObjectFavorite(){const object=S.ui.catalog.object;if(!object||!FAVORITE_KIND[object.type]||!resourceId(object))return;const on=!isFavorite(object);try{const saved=await activityApi.setFavorite(FAVORITE_KIND[object.type],resourceId(object),on);rememberFavorite(object,on,saved);}catch(error){toast(error.message,true);}render();}
};
export const CMI={
 catalogSchemaDraft(el){const o=S.ui.overlay;if(o?.type!=='catalogSchemaForm'||o.saving)return;o.draft={...o.draft,[el.name]:el.value};if(el.name==='location'||el.name==='access')renderOverlay();},
 catalogFeedbackDraft(el){const o=S.ui.overlay;if(o?.type!=='catalogFeedback'||o.saving)return;o.text=el.value;}
};
export const CMS={
 async catalogSchemaCreate(){
  const o=S.ui.overlay;if(o?.type!=='catalogSchemaForm'||o.saving)return;
  const name=String(o.draft.name||'').trim();
  if(!name||/[.\\/\x00-\x1f\s]/.test(name)){o.error=phrase('Enter a schema name without dots, slashes or spaces.');renderOverlay();return;}
  const d=o.draft,place=d.location?o.locations?.items.find(l=>l.name===d.location):null,email=String(d.email||'').trim();
  let storageRoot=null;
  try{if(d.location&&!place)throw Error(t('externalStorage.chooseLocation'));storageRoot=place?externalUrl(place,d.subpath):null;}catch(error){o.error=error.message;renderOverlay();return;}
  if(d.access==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){o.error=phrase('Enter a valid email address.');renderOverlay();return;}
  const destinations=d.access==='email'?[{type:'email',value:email}]:d.access.startsWith('dest:')?[{type:'notification_destination',value:d.access.slice(5)}]:[];
  o.saving=true;o.error=null;renderOverlay();
  let created;
  try{created=await catalogApi.createSchema(o.catalog,name,String(o.draft.comment||'').trim(),{storageRoot});}
  catch(error){o.saving=false;o.error=schemaError(error);renderOverlay();return;}
  closeOverlay();
  // The schema exists; a refused destination keeps it and says so (the destination can be set again from the schema's menu).
  if(destinations.length&&created?.id){const target={type:'Schema',id:created.id};try{const now=await destinationsApi.get(target);await destinationsApi.put(target,destinations,now.etag);toast(phrase('Schema created'));}catch(error){toast(t('externalStorage.accessFailed',{reason:error.message}),true);}}
  else toast(phrase('Schema created'));
  await C.loadCatalog({refresh:true});if(created?.id)location.hash=`#/catalog?schema=${encodeURIComponent(created.id)}`;
 },
 async catalogFeedbackSend(){
  const o=S.ui.overlay;if(o?.type!=='catalogFeedback'||o.saving)return;
  o.saving=true;o.error=null;renderOverlay();
  try{await feedbackApi.send(o.text);closeOverlay();renderOverlay();toast(phrase('Thanks for your feedback'));}
  catch(error){o.saving=false;o.error=error.message;renderOverlay();}
 }
};
