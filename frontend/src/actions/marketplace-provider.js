import {S} from '../core/store.js';
import {t} from '../core/i18n.js';
import {focus} from '../core/utils.js';
import {marketplace,marketplaceScope} from '../services/marketplace.js';
import {marketplaceAccess} from '../services/marketplace-access.js';
import {catalogApi} from '../services/catalog-api.js';
import {loadPeople} from '../services/people.js';
import {openOverlay} from '../overlays/layer.js';
import {render,renderOverlay} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {marketplaceState,loadMarketplace,closeMarketplaceOverlay} from './marketplace.js';

const current=f=>S.ui.overlay?.type==='marketplaceAccess'&&S.ui.route==='marketplace'&&marketplaceState().view==='provider-console'&&(marketplaceState().providerForm===f||marketplaceState().listingForm===f)&&f.scope===marketplaceScope();
export async function loadProviderConsole(u,signal){
 const [providers,listings,requests]=await Promise.all([marketplace.providerPage({manage:true,signal}),marketplace.listingPage({manage:true,signal}),marketplaceAccess.page({manage:true,signal}),loadPeople(signal)]);
 signal.throwIfAborted();u.consoleData={providers:providers.items,listings:listings.items,requests:requests.items,providerCursor:providers.nextCursor,listingCursor:listings.nextCursor,accessCursor:requests.nextCursor};
 u.consoleTab=['listings','requests','profiles'].includes(S.ui.params.tab)?S.ui.params.tab:'listings';
}
async function metadata(f){
 f.metadataController?.abort();const controller=f.metadataController=new AbortController(),catalog=f.source.catalog,schema=f.source.schema,active=()=>current(f)&&f.metadataController===controller&&!controller.signal.aborted;
 try{const catalogs=await catalogApi.listCatalogs({signal:controller.signal});if(!active())return;f.catalogs=catalogs.map(x=>x.name);
  if(catalog){const schemas=await catalogApi.listSchemas(catalog,controller.signal);if(!active()||f.source.catalog!==catalog)return;f.schemas=schemas.map(x=>x.name);}
  if(catalog&&schema){const tables=await catalogApi.listTables(catalog,schema,controller.signal);if(!active()||f.source.catalog!==catalog||f.source.schema!==schema)return;f.tables=tables.map(x=>x.name);}
 }catch(error){if(active())throw error;}
}

async function openListing(el,row){
 const u=marketplaceState();if(u.view!=='provider-console'||u.status!=='success')return;
 if(!u.consoleData?.providers.length)return openProfile(el,null,true);
 if(row?.state==='published')return;
 const source=row?.source??{catalog:S.ui.params.catalog||'',schema:S.ui.params.schema||null,table:S.ui.params.table||null};
 u.providerForm=null;const f=u.listingForm={providerId:u.consoleData.providers[0].id,name:'',description:'',category:'',access:'instant',terms:'',licenseUrl:'',...row,source:{...source},step:0,busy:false,error:null,scope:marketplaceScope(),catalogs:[],schemas:[],tables:[]};
 openOverlay('marketplaceAccess',el);renderOverlay();focus('[name="name"]');
 try{await metadata(f);if(current(f))renderOverlay();}catch(error){if(current(f)){f.error=error.message;renderOverlay();}}
}
function openProfile(el,row,afterListing=false){
 const u=marketplaceState();if(u.view!=='provider-console'||u.status!=='success')return;
 u.listingForm=null;u.providerForm={name:'',description:'',website:'',...row,busy:false,error:null,afterListing,scope:marketplaceScope()};openOverlay('marketplaceAccess',el);renderOverlay();focus('[name="name"]');
}
export function maybeCreateListing(){const u=marketplaceState();if(u.view==='provider-console'&&u.status==='success'&&S.ui.params.create==='listing'&&u.autoCreateFor!==location.hash){u.autoCreateFor=location.hash;void openListing(null,null);}}
async function submit(publish=false,saveDraft=false){
 const u=marketplaceState(),profile=!!u.providerForm,f=u.providerForm||u.listingForm;if(!f||f.busy||!current(f))return;
 if(!profile&&!saveDraft&&f.step<3){
  if(f.step===0&&(!f.name.trim()||!f.providerId)||f.step===1&&!f.source.catalog||f.step===2&&!f.category){f.error=t('marketplace.required');renderOverlay();return;}
  f.step++;f.error=null;renderOverlay();return;
 }
 if(!f.name.trim()||!profile&&(!f.providerId||publish&&(!f.source.catalog||!f.category||!f.terms.trim()))){f.error=t('marketplace.required');renderOverlay();return;}
 f.busy=true;f.error=null;renderOverlay();
 try{
  let saved=await (profile?marketplace.saveProvider(f,{id:f.id,revision:f.revision}):marketplace.saveListing(f,{id:f.id,revision:f.revision}));
  if(!current(f))return;
  // If publish fails, keep the review persisted to resume without creating another draft.
  Object.assign(f,{id:saved.id,revision:saved.revision});
  if(publish&&!profile)saved=await marketplace.transition(saved.id,'publish',saved.revision);
  if(!current(f))return;f.busy=false;const afterListing=f.afterListing;closeMarketplaceOverlay();toast(t(publish?'marketplace.published':'marketplace.saved'));
  const reloaded=await loadMarketplace();if(reloaded&&afterListing&&S.ui.route==='marketplace'&&marketplaceState().view==='provider-console')await openListing(null,null);
 }catch(error){if(current(f)){f.busy=false;f.error=error.message;renderOverlay();}}
}
async function act(el,access=false){
 const u=marketplaceState(),scope=marketplaceScope(),origin=location.hash;if(u.consoleBusy||u.view!=='provider-console')return;
 const row=(access?u.consoleData?.requests:u.consoleData?.listings)?.find(r=>r.id===el.dataset.id);if(!row)return;
 const action=el.dataset.action;if(!(access?['approve','reject','revoke']:['publish','unpublish','archive']).includes(action))return;
 const operation={id:row.id};u.consoleBusy=operation;render();
 try{if(access)await marketplaceAccess.transition(row.id,action,row.revision);else await marketplace.transition(row.id,action,row.revision);if(scope===marketplaceScope()&&origin===location.hash){toast(t('marketplace.changed'));await loadMarketplace();}}
 catch(error){if(scope===marketplaceScope()&&origin===location.hash)toast(error.message,true);}
 finally{if(u===marketplaceState()&&u.consoleBusy===operation){u.consoleBusy=null;if(scope===marketplaceScope()&&origin===location.hash)render();}}
}
export const MPC={
 marketplaceConsoleTab(el){if(['listings','requests','profiles'].includes(el.dataset.value))location.hash='#/marketplace?view=provider-console&tab='+el.dataset.value;},
 marketplaceProfileCreate(el){openProfile(el);},
 marketplaceProfileEdit(el){const row=marketplaceState().consoleData?.providers.find(r=>r.id===el.dataset.id);if(row)openProfile(el,row);},
 marketplaceListingCreate(el){return openListing(el,null);},
 marketplaceListingEdit(el){const row=marketplaceState().consoleData?.listings.find(r=>r.id===el.dataset.id);if(row)return openListing(el,row);},
 marketplaceListingBack(){const f=marketplaceState().listingForm;if(f&&!f.busy&&f.step>0){f.step--;f.error=null;renderOverlay();}},
 marketplaceListingSavePublish(){return submit(true);},
 marketplaceListingSaveDraft(){return submit(false,true);},
 marketplaceListingAction(el){return act(el);},
 marketplaceProviderAccess(el){return act(el,true);},
 async marketplaceConsoleMore(){
  const u=marketplaceState(),data=u.consoleData,tab=u.consoleTab,origin=location.hash,scope=marketplaceScope();if(!data||u.consoleBusy)return;u.consoleBusy='page';render();
  try{const result=tab==='profiles'?await marketplace.providerPage({manage:true,cursor:data.providerCursor}):tab==='requests'?await marketplaceAccess.page({manage:true,cursor:data.accessCursor}):await marketplace.listingPage({manage:true,cursor:data.listingCursor});if(origin!==location.hash||scope!==marketplaceScope())return;
   const field=tab==='profiles'?'providers':tab==='requests'?'requests':'listings',cursor=tab==='profiles'?'providerCursor':tab==='requests'?'accessCursor':'listingCursor';data[field]=[...new Map([...data[field],...result.items].map(r=>[r.id,r])).values()];data[cursor]=result.nextCursor;
  }catch(error){if(origin===location.hash&&scope===marketplaceScope())toast(error.message,true);}finally{u.consoleBusy=null;if(origin===location.hash&&scope===marketplaceScope())render();}
 },
 marketplacePublishTable(){const table=S.ui.catalog?.table;if(!table?.datasetId)return;const p=new URLSearchParams({view:'provider-console',create:'listing',catalog:table.catalogName||table.catalog||S.ui.catalog.catalog||'',schema:table.schemaName||table.schema||S.ui.catalog.schema||'',table:table.name});marketplaceState().autoCreateFor=null;location.hash='#/marketplace?'+p;},
};
export const MPCI={async marketplaceProviderField(el){
 const u=marketplaceState(),f=u.providerForm||u.listingForm;if(!f||f.busy||!current(f))return;
 if(el.name.startsWith('source.')&&u.listingForm){const name=el.name.slice(7);if(!['catalog','schema','table'].includes(name))return;f.source[name]=name==='catalog'?el.value||'':el.value||null;if(name==='catalog'){f.source.schema=null;f.source.table=null;f.schemas=[];f.tables=[];}else if(name==='schema'){f.source.table=null;f.tables=[];}f.error=null;renderOverlay();try{await metadata(f);if(current(f))renderOverlay();}catch(error){if(current(f)){f.error=error.message;renderOverlay();}}}
 else if(['name','description','website','providerId','category','terms','licenseUrl'].includes(el.name)||el.name==='access'&&!f.id){f[el.name]=el.value;f.error=null;}
}};
export const MPCS={marketplaceProviderSubmit(){return submit();}};
