import {openResourceMenu} from './resource-lifecycle-menu.js';
import {openConfirm} from './dx-dialog.js';
import {toast} from '../ui/toast.js';
import {CONNECTOR_LIFECYCLE as lifecycle} from '../core/ingestion-lifecycle-strings.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {S} from '../core/store.js';
import {activityApi} from '../services/activity-api.js';
import {loadVolumeSource,openVolumeUploadFromIngestion} from './volumes.js';
import {activeCard,sourceMatches} from '../components/ingestion-index.js';
import {cancelObjectStorage,loadObjectStorage,hasObjectSelection,startObjectIngestion,loadObjectBatch} from './ingestion-object-storage.js';
import {cancelCustomConnector,loadCustomConnector,customConnectorActions,customConnectorInputs} from './custom-connector.js';
import {CUSTOM_SOURCE,FHIR_SOURCE,HL7_SOURCE,DICOMWEB_SOURCE,KAFKA_SOURCE,customConnectorsApi} from '../services/custom-connectors-api.js';
import {managedConnectorsApi,managedState,isRestSpec,oauthReturnText,stripOAuthParams} from '../services/managed-connectors-api.js';
import {loadDbConnector} from './db-connector.js';
import {aiUsageActions,loadAiUsage} from './ai-usage.js';
import {AI_USAGE_SOURCES,aiUsageApi} from '../services/ai-usage-api.js';
import {SOURCE_IDS} from '../services/database-connections.js';
import {ingestionApi,refuseTooManyRows,UPLOAD_LIMIT_BYTES,UPLOAD_LIMIT_TEXT,textScale,API_TYPES,FILE_FORMATS,OTHER_FORMATS,FORMAT_NAMES} from '../services/ingestion-api.js';
import {WorkbookError} from '../services/xlsx-preview.js';
import {FormatError} from '../services/file-formats-preview.js';
import {phrase, t} from '../core/i18n.js';
import {catalogApi} from '../services/catalog-api.js';
import {canCreate} from '../components/ingestion.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {invalidateRealObjects} from '../services/dx-real.js';
import {runsApi} from '../services/runs-api.js';
import {friendlyError} from '../real/friendly.js';
const TABLE_SOURCE='files-create-or-modify-table',VOLUME_SOURCE='files-upload-files-to-a-volume',S3_SOURCE='datacube-amazon-s3';
// "Search data sources" (ING-01): the list opens and closes by arrow or typing; arrow keys choose between active sources, Enter opens, Esc closes.
const closeSources=u=>{u.menuOpen=false;u.activeOption=null;};
function focusSearch(at){const input=typeof document!=='undefined'?document.querySelector('[data-ingestion-combo]'):null;if(!input)return;input.focus();if(at!=null)try{input.setSelectionRange(at,at);}catch{/* no cursor */}}
export function ingestionComboKey(event){
 if(!(event.target instanceof Element)||!event.target.matches('[data-ingestion-combo]'))return false;
 const u=ingestionState(),options=sourceMatches(u.query,u).flatMap(g=>g.items).filter(c=>c.active===true).map(c=>c.id);
 if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();const at=options.indexOf(u.activeOption),step=event.key==='ArrowDown'?1:-1;u.menuOpen=true;u.activeOption=options.length?options[(at<0?(step>0?0:options.length-1):(at+step+options.length)%options.length)]:null;render();focusSearch();return true;}
 if(event.key==='Enter'&&u.menuOpen&&u.activeOption){event.preventDefault();IGA.ingestionChoose({dataset:{id:u.activeOption}});return true;}
 if(event.key==='Escape'&&u.menuOpen){event.preventDefault();closeSources(u);render();focusSearch();return true;}
 return false;
}
if(typeof document!=='undefined'){
 document.addEventListener('keydown',event=>{if(S.ui.route==='data-ingestion')ingestionComboKey(event);});
 // Click outside the search closes the list (as in the reference).
 document.addEventListener('click',event=>{const u=S.ui.ingestion;if(!u?.menuOpen||S.ui.route!=='data-ingestion'||event.target instanceof Element&&event.target.closest('[data-ingestion-combo-root]'))return;closeSources(u);render();});
}
let epoch=0,lifecycleIntent=0,managerRequest=0,previewRequest,receiptTimer;
const describe=error=>friendlyError(error);
const blank=()=>({view:'index',fileSource:'upload',files:[],format:'csv',options:{inferTypes:true,delimiter:',',decimal:'.'},target:{name:'',mode:'create',tableId:'',catalog:'',schema:'',classification:'internal',drift:'reject'},catalogs:[],schemas:[],schemaTables:[],catalogsStatus:'idle',catalogsError:null,typeMenu:null,advancedOpen:false,advancedError:null,destinations:{tables:[],next:null},destinationsStatus:'idle',destinationsError:null,preview:null,previewStatus:'idle',previewError:null,columns:[],previewMode:'grid',receipts:[],receiptsStatus:'idle',receiptsError:null,receiptsNext:null,receipt:null,receiptTag:null,pendingReceipt:null,error:null,writing:false});
export const ingestionState=()=>S.ui.ingestion||=blank();
const active=()=>S.ui.route==='data-ingestion';
function stop(){previewRequest?.abort();previewRequest=null;clearTimeout(receiptTimer);}
// Follow the receipt alone to a final state (published, failed, discarded...); to get there or when leaving the screen.
// Passing reading failure does not interrupt: try again, with a longer interval, and only shows the error if it persists.
let receiptFailures=0;
// A reading that never answered stopped the follow-up forever (DAT-146): each reading has a deadline and, when bursting, counts as a passing failure.
const POLL_TIMEOUT_MS=10000;
if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{if(!document.hidden&&active())watchReceipt();});
function watchReceipt(){
 clearTimeout(receiptTimer);
 if(!active()||!['validating','publishing'].includes(ingestionState().receipt?.state))return;
 const version=epoch,id=ingestionState().receipt.ref.id;
 receiptTimer=setTimeout(async()=>{
  try{await refreshReceipt();receiptFailures=0;}
  catch(e){
   if(!active()||version!==epoch||ingestionState().receipt?.ref.id!==id)return;
   if(++receiptFailures>=5){ingestionState().error=describe(e);render();return;}
   receiptTimer=setTimeout(()=>watchReceipt(),Math.min(10000,1500*receiptFailures));
  }
 },1500);
}
async function receiptDestination(){const u=ingestionState();if(u.receipt?.state!=='published')return null;const connector=await ingestionApi.connector(u.receipt.connector.id);if(!connector.destination?.table)throw Error(phrase('This upload has no table name yet.'));return connector.destination;}
export function cancelIngestion(){epoch++;lifecycleIntent++;stop();cancelObjectStorage();cancelCustomConnector();const u=ingestionState();Object.assign(u,{files:[],preview:null,previewStatus:'idle',columns:[],writing:false,error:null});}
function sourceRoute(id){location.hash='#/data-ingestion'+(id?'?source='+id:'');}
const fileBase=name=>name.replace(/\.[^.]+$/,'').toLowerCase().replace(/[^a-z0-9_]/g,'_').replace(/^_+/,'').slice(0,63)||'uploaded_table';
async function loadConnectors({more=false}={}){
 const u=ingestionState(),version=epoch;u.destinationsStatus='loading';u.destinationsError=null;
 try{const page=await ingestionApi.connectors(more?u.destinations.next:undefined);if(version!==epoch)return;u.destinations={tables:[...(more?u.destinations.tables:[]),...page.items.map(c=>({id:c.ref.id,name:c.name??c.ref.id,connector:c}))],next:page.nextCursor};u.destinationsStatus='success';}
 catch(e){if(version!==epoch)return;u.destinationsStatus='error';u.destinationsError=describe(e);}
}
async function loadCatalogs(){
 const u=ingestionState(),version=epoch;u.catalogsStatus='loading';u.catalogsError=null;
 try{const items=await catalogApi.listCatalogs();if(version!==epoch)return;u.catalogs=items;u.catalogsStatus='success';if(!items.some(c=>c.id===u.target.catalog))u.target.catalog=items.length===1?items[0].id:'';await loadSchemas(version);}
 catch(e){if(version!==epoch)return;u.catalogsStatus='error';u.catalogsError=describe(e);}
}
async function loadSchemas(version=epoch){
 const u=ingestionState(),c=u.target.catalog;u.schemas=[];if(!c){u.target.schema='';return;}
 try{const items=await catalogApi.listSchemas(c);if(version!==epoch||u.target.catalog!==c)return;u.schemas=items;if(!items.some(x=>x.name===u.target.schema))u.target.schema=items.length===1?items[0].name:'';}
 catch(e){if(version!==epoch)return;u.catalogsStatus='error';u.catalogsError=describe(e);}
}
// Overwrite: the target schema is the one of the existing table. Declared columns take its types, precision, scale and
// nullability, so the file only drifts when it really differs (new or missing column, incompatible type).
function applyTarget(u){
 if(!u.targetColumns||!u.preview?.columns)return;
 const keys=u.targetKeys||[];
 u.columns=u.preview.columns.map((column,index)=>{
  const base={...column,key:u.columns[index]?.key||false},found=u.targetColumns.find(target=>target.name===column.name);
  if(!found||!API_TYPES.includes(found.type))return base;
  const next={...base,type:found.type,required:found.nullable===false,key:keys.includes(column.name)||base.key};
  if(found.type==='decimal'){next.precision=found.precision;next.scale=found.scale;}
  return next;
 });
}
async function loadTargetSchema(){
 const u=ingestionState(),{catalog,schema,name}=u.target,version=epoch;u.targetColumns=null;u.targetKeys=null;
 if(u.target.mode!=='overwrite'||!catalog||!schema||!name){if(u.preview?.columns)u.columns=u.preview.columns.map((column,index)=>({...column,key:u.columns[index]?.key||false}));return;}
 try{const table=await catalogApi.getTable(`${catalog}.${schema}.${name}`);if(version!==epoch||u.target.name!==name)return;u.targetColumns=table.raw?.columns||null;u.targetKeys=table.raw?.dedupeKeys||table.raw?.keys||null;applyTarget(u);}
 catch(e){if(version!==epoch)return;u.error=describe(e);}
}
async function loadSchemaTables(){
 const u=ingestionState(),{catalog,schema}=u.target,version=epoch;u.schemaTables=[];
 if(!catalog||!schema||u.target.mode!=='overwrite'){await loadTargetSchema();return;}
 try{const tables=await catalogApi.listTables(catalog,schema);if(version!==epoch||u.target.schema!==schema)return;u.schemaTables=tables.map(t=>t.name);if(!u.schemaTables.includes(u.target.name))u.target.name='';await loadTargetSchema();}
 catch(e){if(version!==epoch)return;u.error=describe(e);}
}
async function loadReceipts({more=false}={}){
 const u=ingestionState(),version=epoch;u.receiptsStatus='loading';u.receiptsError=null;if(!more)render();
 try{const page=await ingestionApi.receipts(more?u.receiptsNext:undefined);if(version!==epoch)return;u.receipts=[...(more?u.receipts:[]),...page.items];u.receiptsNext=page.nextCursor;u.receiptsStatus='success';}
 catch(e){if(version!==epoch)return;u.receiptsStatus='error';u.receiptsError=describe(e);}
}
async function managedSourceOf(id){
 if(!id||SOURCE_IDS[id]||[TABLE_SOURCE,S3_SOURCE,'datacube-zerobus-ingest-rest'].includes(id)||AI_USAGE_SOURCES[id])return null;
 try{const body=await managedConnectorsApi.registry();const item=(body.items||[]).find(x=>x.spec.id===id);return item&&item.enabled&&isRestSpec(item.spec)?item.spec:null;}catch{return null;}
}
export async function loadIngestion({enter=false}={}){
 if(enter){cancelIngestion();Object.assign(ingestionState(),{...blank(),pendingReceipt:ingestionState().pendingReceipt});}
 const u=ingestionState(),version=epoch;
 if([CUSTOM_SOURCE,FHIR_SOURCE,HL7_SOURCE,DICOMWEB_SOURCE,KAFKA_SOURCE].includes(S.ui.params.source)){u.view='custom';await loadCustomConnector(S.ui.params.definition,S.ui.params.source);return;}
 // DAT-248 (CON, slices 3 and 4): card with runtime spec rest/oauth-rest opens the connection flow of the managed connector (definition prepared by spec).
 const managedSpec=await managedSourceOf(S.ui.params.source);
 if(version!==epoch)return;
 if(managedSpec){u.view='custom';await loadCustomConnector(undefined,S.ui.params.source,managedSpec);return;}
 // Return OAuth without known connection (state refused before swap): warns here and clears the URL.
 if(S.ui.params.oauth){const text=oauthReturnText(S.ui.params.oauth,S.ui.params.reason);delete S.ui.params.oauth;delete S.ui.params.reason;history.replaceState(null,'',stripOAuthParams(location.hash));if(text)toast(text,S.ui.params.oauth!=='connected');}
 if(AI_USAGE_SOURCES[S.ui.params.source]){u.view='aiusage';await loadAiUsage(S.ui.params.source);return;}
 if(S.ui.params.source==='datacube-zerobus-ingest-rest'){u.view='zerobus';u.status='ready';render();return;}
 if(S.ui.params.connectors==='true'){u.view='connectors';await loadManagedConnectors();return;}
 u.view=[TABLE_SOURCE,S3_SOURCE].includes(S.ui.params.source)?'table':SOURCE_IDS[S.ui.params.source]?'database':'index';
 if(enter&&S.ui.params.source===S3_SOURCE)u.fileSource='object';
 if(u.view==='database'){u.status='ready';render();void loadDbConnector(SOURCE_IDS[S.ui.params.source]);return;}
 // Catalog › schema › Create › Table: the destination already comes with the catalog and the schema open.
 if(u.view==='table'&&enter&&typeof S.ui.params.catalog==='string'){u.target.catalog=S.ui.params.catalog;u.target.schema=typeof S.ui.params.schema==='string'?S.ui.params.schema:'';}
 if(u.view==='index')u.receiptsStatus='loading';else u.destinationsStatus='loading';
 render();
 const work=[];
 if(u.view==='table'){work.push(loadConnectors(),loadCatalogs());if(enter&&u.fileSource==='object')work.push(loadObjectStorage());}else {
  // The specs record tells which cards have connector and if the module is connected; only with the module on do the user settings.
  // CON-12: Anthropic/OpenAI card calls who can read the gateway table (admin); others see the card off.
  work.push(loadReceipts(),aiUsageApi.tables().then(items=>{if(version===epoch)u.aiUsage={available:items.length>0};},()=>{}),managedConnectorsApi.registry().then(async body=>{
   const managed=managedState(body);
   if(version===epoch)u.managed=managed;
   if(!managed.enabled)return;
   const definitions=await customConnectorsApi.definitions();
   if(version===epoch)Object.assign(u,{customAvailable:true,customDefinitions:definitions});
  }).catch(()=>{}));
 }
 if(u.pendingReceipt){const id=u.pendingReceipt;u.pendingReceipt=null;work.push(ingestionApi.receipt(id).then(r=>{if(version!==epoch)return;u.receipt=r.value;u.receiptTag=r.etag;},e=>{if(version!==epoch)return;u.error=describe(e);}));}
 await Promise.all(work);
 watchReceipt();
 if(active()&&version===epoch)render();
}
export async function prepareFiles(list,opts={}){
 const u=ingestionState(),previous=u.files[0];stop();Object.assign(u,{files:[],preview:null,columns:[],previewStatus:'idle',previewError:null,receipt:null,receiptCanceled:false,error:null,typeMenu:null,sheets:[],sheet:null});
 const files=Array.from(list||[]);if(!files.length){render();return;}
 if(files.length!==1){u.error=phrase('Choose one file per upload.');render();return;}
 let file=files[0];const ext=file.name.split('.').at(-1).toLowerCase();
 if(ext==='xls'){u.error=t('ingestion.xlsNotSupported');render();return;}
 const format=FILE_FORMATS[ext];
 if(!format){u.error=t('ingestion.formatNotSupported');render();return;}
 if(format==='xlsx'&&!opts.manual){if(file.size>UPLOAD_LIMIT_BYTES){u.error=t('ingestion.fileTooLarge',{limit:UPLOAD_LIMIT_TEXT});render();return;}u.files=[file];u.format='xlsx';if(!u.target.name)u.target.name=fileBase(file.name);return previewWorkbook(null);}
 if(ext==='ndjson')file=new File([file],file.name.replace(/\.ndjson$/i,'.jsonl'));
 if(file.size>UPLOAD_LIMIT_BYTES){u.error=t('ingestion.fileTooLarge',{limit:UPLOAD_LIMIT_TEXT});render();return;}
 const choice=epoch;try{await refuseTooManyRows(file,format);}catch(e){if(active()&&choice===epoch){u.error=e.message;render();}return;}
 if(!active()||choice!==epoch)return;
 u.files=[file];u.format=format;if(!u.target.name)u.target.name=fileBase(file.name);
 // TSV is the tabulated CSV (as in reference); another CSV file after a TSV returns to comma. In the same previous one is worth what the person chose.
 if(file!==previous){if(ext==='tsv'||ext==='tab')u.options.delimiter='\t';else if(format==='csv'&&u.options.delimiter==='\t')u.options.delimiter=',';}
 if(OTHER_FORMATS.has(format)&&!opts.manual)return previewFormat();
 if(ext==='parquet'||opts.manual){u.preview={manual:true,columns:[],rows:[],totalRows:0};u.columns=[];u.previewStatus='success';render();return;}
 const ctl=previewRequest=new AbortController(),version=epoch;u.previewStatus='loading';render();
 try{const p=await ingestionApi.preview(file,u.options,ctl.signal);if(!active()||version!==epoch||previewRequest!==ctl||ctl.signal.aborted)return;u.preview=p;u.columns=p.columns.map(c=>({...c}));applyTarget(u);u.previewStatus='success';}
 catch(e){if(!active()||version!==epoch||previewRequest!==ctl||ctl.signal.aborted)return;u.previewStatus='error';u.previewError=e.message;}
 if(active())render();
}
// Text, XML and Avro: the preview reads the beginning of the file in the browser (services/file-formats-preview.js); the server reads it all again in the sandbox.
async function previewFormat(){
 const u=ingestionState(),file=u.files[0];if(!file)return;
 const ctl=previewRequest=new AbortController(),version=epoch;u.previewStatus='loading';u.preview=null;u.columns=[];render();
 try{const p=await ingestionApi.previewFormat(file,u.format,u.options,ctl.signal);if(!active()||version!==epoch||previewRequest!==ctl||ctl.signal.aborted)return;u.preview=p;u.columns=p.columns.map(c=>({...c}));applyTarget(u);u.previewStatus='success';}
 catch(e){if(!active()||version!==epoch||previewRequest!==ctl||ctl.signal.aborted)return;u.previewStatus='error';u.previewError=e instanceof FormatError?t('ingestion.formatUnreadable',{format:FORMAT_NAMES[u.format]}):e.message;}
 if(active())render();
}
// Excel: the preview is from the chosen tab (no choice, the first one); changing tab reads the preview again and the tab goes on the connector.
async function previewWorkbook(sheet){
 const u=ingestionState(),file=u.files[0];if(!file)return;
 const ctl=previewRequest=new AbortController(),version=epoch;u.previewStatus='loading';u.preview=null;u.columns=[];render();
 try{const p=await ingestionApi.previewWorkbook(file,sheet,u.options,ctl.signal);if(!active()||version!==epoch||previewRequest!==ctl||ctl.signal.aborted)return;u.sheets=p.sheets;u.sheet=p.sheet;if(p.empty){u.previewStatus='error';u.previewError=t('ingestion.sheetEmpty');}else{u.preview=p;u.columns=p.columns.map(c=>({...c}));applyTarget(u);u.previewStatus='success';}}
 catch(e){if(!active()||version!==epoch||previewRequest!==ctl||ctl.signal.aborted)return;u.previewStatus='error';u.previewError=e instanceof WorkbookError?t('ingestion.workbookUnreadable'):e.message;}
 if(active())render();
}
async function submit(){
 const u=ingestionState();if(u.writing)return;
 if(!u.files.length)throw Error(phrase('Choose a file.'));
 u.writing=true;u.error=null;render();const version=epoch;let left=false;
 try{
  const overwrite=u.target.mode==='overwrite';if(overwrite&&!u.target.name)throw Error(phrase('Choose the table to overwrite.'));
  // DAT-149: When overwriting, the table is read again now (columns and keys in effect) before mounting the request, and a state conflict (409) is attempted once again with the fresh state.
  // Whoever changed the real table continues to be treated by the server (different scheme becomes schema change decision); here nothing passes over anyone.
  if(overwrite){try{const table=await catalogApi.getTable(`${u.target.catalog}.${u.target.schema}.${u.target.name}`);if(version===epoch){u.targetColumns=table.raw?.columns||null;u.targetKeys=table.raw?.dedupeKeys||table.raw?.keys||null;applyTarget(u);}}catch{/* without new reading the status of the screen; the server decides */}}
  const makeSpec=()=>ingestionApi.connectorSpec({mode:overwrite?'replace':'create',name:u.target.name,classification:u.target.classification,drift:u.target.drift,format:u.format,delimiter:u.options.delimiter,decimal:u.options.decimal,columns:u.columns,catalog:u.target.catalog,schema:u.target.schema,sheet:u.sheet});
  let connector;
  try{connector=await ingestionApi.createConnector(makeSpec());}
  catch(e){if(!overwrite||e?.status!==409)throw e;connector=await ingestionApi.createConnector(makeSpec(),{fresh:true});}
  // Files from a bucket are read by the server itself (in the upload browser); the screen follows the batch progress.
  if(hasObjectSelection()){await startObjectIngestion(connector);if(version!==epoch)return;Object.assign(u,{files:[],preview:null,columns:[],previewStatus:'idle'});await Promise.all([loadConnectors(),]).catch(()=>{});return;}
  const result=await ingestionApi.upload(connector,u.files[0]);
  if(version!==epoch)return;
  // As in the reference, Create table ends in the created table, in Catalog: while the file is validated and published, the table page shows the sending progress
  // and opens the table when the snapshot is ready (actions/catalog.js, watchPublication). Dismissed or duplicated shipment stays here, with motive.
  const d=connector.destination,receipt=result.value;
  if(d?.table&&['validating','publishing','published'].includes(receipt.state)){
   Object.assign(u,{files:[],preview:null,columns:[],previewStatus:'idle'});left=true;
   S.ui.catalogPending={id:`${d.catalog}.${d.schema}.${d.table}`,receiptId:receipt.ref.id};
   location.hash='#/catalog?table='+encodeURIComponent(S.ui.catalogPending.id)+'&tab=Overview&upload='+encodeURIComponent(receipt.ref.id);
   return;
  }
  Object.assign(u,{receipt,receiptTag:result.etag,files:[],preview:null,columns:[],previewStatus:'idle'});
  await Promise.all([loadConnectors(),]).catch(()=>{});
 }catch(e){if(version===epoch)u.error=e.status?describe(e):e.message;}
 finally{if(version===epoch){u.writing=false;watchReceipt();if(active()&&!left){render();if(u.receipt){document.querySelector('.ingestion-result')?.scrollIntoView?.({block:'nearest'});focus('[data-a="ingestionReceiptRefresh"]');}}}}
}
async function refreshReceipt(){const u=ingestionState(),id=u.receipt?.ref.id,version=epoch;if(!id||!active())return;clearTimeout(receiptTimer);const ctl=new AbortController(),cut=setTimeout(()=>ctl.abort(),POLL_TIMEOUT_MS);let r;try{r=await ingestionApi.receipt(id,ctl.signal);}catch(e){if(ctl.signal.aborted)throw Error(phrase('The upload status took too long to load. Trying again.'));throw e;}finally{clearTimeout(cut);}if(version!==epoch||!active()||u.receipt?.ref.id!==id)return;const was=u.receipt.state;u.receipt=r.value;u.receiptTag=r.etag;u.error=null;if(was!=='published'&&r.value.state==='published')invalidateRealObjects();render();watchReceipt();}
const guard=fn=>async(...args)=>{const u=ingestionState();try{await fn(...args);}catch(e){u.error=e.status?describe(e):e.message;}if(active())render();};
const decimalDefaults=c=>{if(c.type==='decimal'){c.precision??=18;c.scale??=2;}};
const managed=()=>ingestionState().connectorManager||=( {status:'idle',items:[],next:null,detail:null,archived:false,error:null,busy:false} );
async function loadManagedConnectors(more=false){const m=managed(),version=epoch,view=location.hash,request=++managerRequest;m.status='loading';m.error=null;m.archived=S.ui.params.archived==='true';m.start=S.ui.params.start==='true';m.batchId=S.ui.params.batch||null;m.startError=null;m.startReceipt=null;if(!more){m.items=[];m.next=null;m.detail=null;}render();try{
 if(S.ui.params.id){const detail=await ingestionApi.connector(S.ui.params.id);if(version!==epoch||location.hash!==view||request!==managerRequest)return;m.detail=detail;void activityApi.record('connector',detail.ref.id);if(S.ui.params.batch)await loadObjectBatch(S.ui.params.batch,detail.ref.id);}
 else{const page=await ingestionApi.connectors(more?m.next:undefined,{archived:m.archived});if(version!==epoch||location.hash!==view||request!==managerRequest)return;m.items.push(...page.items);m.next=page.nextCursor;}
 if(version!==epoch||location.hash!==view||request!==managerRequest)return;m.status='ready';
 }catch(e){if(version!==epoch||location.hash!==view||request!==managerRequest)return;m.status='error';m.error=describe(e);}if(active())render();}
const lifecycleError=e=>e?.status===403?lifecycle.permission:e?.details?.some(d=>d.field==='schedules')?lifecycle.schedule:e?.details?.some(d=>d.field==='ingestions')?lifecycle.busy:e?.details?.some(d=>d.field==='destination')?lifecycle.missingDestination:e?.status===409?lifecycle.changed:describe(e);
export const IGA={
 ...customConnectorActions,
 ...aiUsageActions,
 ingestionManagedRefresh:guard(()=>loadManagedConnectors()),ingestionManagedMore:guard(()=>loadManagedConnectors(true)),
 ingestionManagedArchived(){location.hash=managed().archived?'#/data-ingestion?connectors=true':'#/data-ingestion?connectors=true&archived=true';},
 ingestionConnectorMenu(el){const c=managed().items.find(x=>x.ref.id===el.dataset.id);if(c)openResourceMenu(el,()=>IGA.ingestionConnectorLifecycle(el),c.archived?lt.restore:lt.delete);},
 async ingestionConnectorLifecycle(el){const m=managed(),id=el.dataset.id||m.detail?.ref.id,view=location.hash,version=epoch,intent=++lifecycleIntent;let item=m.detail?.ref.id===id?m.detail:m.items.find(x=>x.ref.id===id);if(!item||m.busy)return;const archive=!item.archived;
  try{item=await ingestionApi.connector(id);}catch(e){toast(lifecycleError(e),true);return;}
  if(version!==epoch||intent!==lifecycleIntent||location.hash!==view)return;
  if(!!item.archived===archive){toast(lifecycle.changed,true);return;}
  openConfirm({title:archive?lifecycle.deleteTitle:lifecycle.restoreTitle,text:archive?lifecycle.deleteText(item.name):lifecycle.restoreText(item.name),label:archive?lt.delete:lt.restore,danger:archive,async run(){if(version!==epoch||intent!==lifecycleIntent||location.hash!==view)return;m.busy=true;render();try{await ingestionApi.lifecycle(item,archive);toast(archive?lifecycle.deleted:lifecycle.restored);if(location.hash===view){if(S.ui.params.id)location.hash='#/data-ingestion?connectors=true'+(archive?'&archived=true':'');else await loadManagedConnectors();}}catch(e){return lifecycleError(e);}finally{m.busy=false;if(active())render();}}});
 },
 ingestionRetry:guard(()=>loadIngestion({enter:true})),
 ingestionHome(){sourceRoute();},
 // Search card or option: Only the assets (core/ingestion-data.json) open; "Upload files to a volume" opens the upload to a volume.
 ingestionChoose(el){const u=ingestionState(),id=el.dataset.id;closeSources(u);if(!activeCard(id,u)){render();return;}if(id.startsWith('custom:')){location.hash='#/data-ingestion?source='+CUSTOM_SOURCE+'&definition='+encodeURIComponent(id.slice(7));return;}if(id===VOLUME_SOURCE)return openVolumeUploadFromIngestion(el);sourceRoute(id);},
 ingestionMenuToggle(){const u=ingestionState();u.menuOpen=!u.menuOpen;u.activeOption=null;render();focusSearch();},
 ingestionUseLocalFile(){sourceRoute(TABLE_SOURCE);},
 ingestionFileSource(el){const u=ingestionState();if(!['upload','volume','object'].includes(el.dataset.value)||u.fileSource===el.dataset.value)return;cancelObjectStorage();u.fileSource=el.dataset.value;u.error=null;render();if(u.fileSource==='volume')void loadVolumeSource();if(u.fileSource==='object')void loadObjectStorage();},
 ingestionBrowse(){document.querySelector('.ingestion-form input[type="file"]')?.click();},
  ingestionClearFiles(){stop();if(ingestionState().os)ingestionState().os.sel=null;Object.assign(ingestionState(),{files:[],preview:null,columns:[],previewStatus:'idle',error:null});render();focus('[data-a="ingestionBrowse"]');},
 ingestionPreviewRetry(){const u=ingestionState();return u.format==='xlsx'&&u.files.length?previewWorkbook(u.sheet):OTHER_FORMATS.has(u.format)&&u.files.length?previewFormat():prepareFiles(u.files);},
 ingestionAdvanced(){const u=ingestionState();u.advancedOpen=true;u.advancedError=null;u.typeMenu=null;render();focus('.ingestion-adv-dialog select:not([disabled])');},
 ingestionAdvancedClose(){const u=ingestionState();u.advancedOpen=false;u.advancedError=null;render();focus('[data-a="ingestionAdvanced"]');},
 ingestionPreviewMode(el){if(!['grid','list'].includes(el.dataset.value))return;ingestionState().previewMode=el.dataset.value;render();},
 ingestionTypeMenu(el){const u=ingestionState(),i=Number(el.dataset.index);if(u.typeMenu?.kind==='type'&&u.typeMenu.index===i){u.typeMenu=null;render();return;}const r=el.getBoundingClientRect();u.typeMenu={kind:'type',index:i,x:r.left,y:r.bottom+4,edit:false};render();},
 ingestionColMenu(el){const u=ingestionState(),i=Number(el.dataset.index);if(u.typeMenu?.kind==='column'&&u.typeMenu.index===i){u.typeMenu=null;render();return;}const r=el.getBoundingClientRect();u.typeMenu={kind:'column',index:i,x:Math.max(8,r.right-180),y:r.bottom+4};render();},
 ingestionPickType(el){const u=ingestionState(),c=u.columns[Number(el.dataset.index)],type=el.dataset.value;if(!c||!['integer','boolean','date','decimal','string'].includes(type))return;c.type=type;if(type==='decimal'){c.precision=c.precision||18;c.scale=c.scale??textScale(u.preview?.rows||[],c.name);}u.typeMenu=null;render();},
 ingestionDecimalEdit(el){const u=ingestionState(),c=u.columns[Number(el.dataset.index)];if(!c||!u.typeMenu)return;Object.assign(u.typeMenu,{edit:!u.typeMenu.edit,precision:c.precision||18,scale:c.scale??textScale(u.preview?.rows||[],c.name),error:null});render();},
 ingestionDecimalApply(el){const u=ingestionState(),c=u.columns[Number(el.dataset.index)],m=u.typeMenu;if(!c||!m)return;const p=Number(m.precision),sc=Number(m.scale);if(!Number.isInteger(p)||!Number.isInteger(sc)||p<1||p>38||sc<0||sc>p){m.error=phrase('Precision is 1 to 38 and scale is 0 up to the precision.');render();return;}Object.assign(c,{type:'decimal',precision:p,scale:sc});u.typeMenu=null;render();},
 ingestionColReset(el){const u=ingestionState(),i=Number(el.dataset.index),o=u.preview?.columns?.[i];if(!o)return;u.columns[i]={...o,key:u.columns[i].key,required:u.columns[i].required};u.typeMenu=null;render();},
 ingestionAddColumn(){ingestionState().columns.push({name:'',type:'string',key:false});render();},
 ingestionRefreshDestinations:guard(()=>loadConnectors()),
 ingestionTablesMore:guard(()=>loadConnectors({more:true})),
 ingestionCreateTable:()=>submit().catch(e=>{ingestionState().error=e.status?describe(e):e.message;render();}),
 ingestionReceiptRefresh:guard(refreshReceipt),
 ingestionReceiptCancel:guard(async()=>{const u=ingestionState(),r=u.receipt,run=r?.state==='publishing'?r.publishRun:r?.validationRun;if(!run)return;const found=await runsApi.get(run.id);await runsApi.cancel(found.run,found.etag);u.receiptCanceled=true;await refreshReceipt();}),
 ingestionDrift:guard(async el=>{const u=ingestionState(),r=await ingestionApi.decide(u.receipt,u.receiptTag,el.dataset.value);u.receipt=r.value;u.receiptTag=r.etag;watchReceipt();}),
 ingestionOpenTable:guard(async()=>{const d=await receiptDestination();if(d)location.hash='#/catalog?table='+encodeURIComponent(`${d.catalog}.${d.schema}.${d.table}`)+'&tab=Overview';}),
 ingestionOpenRun(el){location.hash='#/runs?id='+encodeURIComponent(el.dataset.id);},
 ingestionQuery:guard(async()=>{const d=await receiptDestination();if(d)location.hash='#/sql-editor?new=1&catalog='+encodeURIComponent(d.catalog)+'&schema='+encodeURIComponent(d.schema)+'&sql='+encodeURIComponent(`SELECT * FROM ${d.catalog}.${d.schema}.${d.table} LIMIT 100`);}),
 ingestionReceiptsRefresh:guard(()=>loadReceipts()),
 ingestionReceiptsMore:guard(()=>loadReceipts({more:true})),
 ingestionOpenReceipt(el){ingestionState().pendingReceipt=el.dataset.id;sourceRoute(TABLE_SOURCE);},
};
export const IGI={
 ...customConnectorInputs,
 async ingestionStartFile(el){
  const file=el.files?.[0],m=managed(),connector=m.detail,version=epoch,view=location.hash;
  el.value='';
  if(!file||m.busy||!m.start||!connector?.file||connector.archived)return;
  m.busy=true;m.startError=null;m.startReceipt=null;render();
  try{
   const current=await ingestionApi.connector(connector.ref.id);
   if(version!==epoch||location.hash!==view)return;
   if(current.archived||current.ref.version!==connector.ref.version)throw Error(lifecycle.changed);
   const {value:receipt}=await ingestionApi.upload(current,file);
   if(version!==epoch||location.hash!==view)return;
   m.startReceipt=receipt;
   const d=current.destination;
   if(d?.table&&['validating','publishing','published'].includes(receipt.state)){
    S.ui.catalogPending={id:`${d.catalog}.${d.schema}.${d.table}`,receiptId:receipt.ref.id};
    location.hash='#/catalog?table='+encodeURIComponent(S.ui.catalogPending.id)+'&tab=Overview&upload='+encodeURIComponent(receipt.ref.id);
   }
  }catch(error){if(version===epoch&&location.hash===view)m.startError=describe(error);}
  finally{m.busy=false;if(version===epoch&&location.hash===view)render();}
 },
 ingestionSearch(el){const u=ingestionState();u.query=el.value;u.menuOpen=true;u.activeOption=null;render();focusSearch(el.selectionStart);},
 ingestionFiles(el){return prepareFiles(el.files);},
 ingestionPreviewMode(el){if(!['grid','list'].includes(el.value))return;ingestionState().previewMode=el.value;render();},
 ingestionDecimal(el){const m=ingestionState().typeMenu;if(m&&['precision','scale'].includes(el.dataset.field))m[el.dataset.field]=el.value;},
 ingestionOption(el){const u=ingestionState(),k=el.dataset.field;if(!['inferTypes','delimiter','decimal'].includes(k))return;u.options[k]=el.type==='checkbox'?el.checked:el.value;return u.format==='xlsx'?previewWorkbook(u.sheet):prepareFiles(u.files);},
 ingestionSheet(el){const u=ingestionState();if(u.format!=='xlsx'||!u.sheets.includes(el.value)||el.value===u.sheet)return;return previewWorkbook(el.value);},
 ingestionColumnName(el){const c=ingestionState().columns[Number(el.dataset.index)];if(c)c.name=el.value;},
 ingestionColumnType(el){const c=ingestionState().columns[Number(el.dataset.index)];if(c){c.type=el.value;decimalDefaults(c);render();}},
 ingestionColumnKey(el){const u=ingestionState(),c=u.columns[Number(el.dataset.index)];if(c){c.key=el.checked;if(c.key)c.required=true;u.advancedError=null;}},
 ingestionTarget(el){const u=ingestionState(),k=el.dataset.field;if(!['name','mode','catalog','schema','classification','drift'].includes(k))return;u.target[k]=el.value;u.error=null;if(k==='name'){if(u.target.mode==='overwrite')return loadTargetSchema().then(()=>{if(active())render();});const button=document.querySelector('[data-a="ingestionCreateTable"]');if(button)button.disabled=!canCreate(u);return;}if(k==='mode'){u.target.name=el.value==='overwrite'?'':u.target.name||'';return loadSchemaTables().then(()=>{if(active())render();});}if(k==='catalog'){u.target.schema='';return loadSchemas().then(()=>loadSchemaTables()).then(()=>{if(active())render();});}if(k==='schema')return loadSchemaTables().then(()=>{if(active())render();});},
};
document.addEventListener('dragover',e=>{if(!active())return;const drop=e.target.closest('[data-ingestion-drop]');if(!drop)return;e.preventDefault();drop.classList.add('drag-over');});
document.addEventListener('dragleave',e=>e.target.closest('[data-ingestion-drop]')?.classList.remove('drag-over'));
document.addEventListener('drop',e=>{if(!active())return;const drop=e.target.closest('[data-ingestion-drop]');if(!drop)return;e.preventDefault();drop.classList.remove('drag-over');prepareFiles(e.dataTransfer?.files).catch(err=>{ingestionState().error=err.message;render();});});
document.addEventListener('keydown',e=>{if(!active())return;if(e.target.matches('[data-ingestion-drop]')&&['Enter',' '].includes(e.key)){e.preventDefault();IGA.ingestionBrowse();}});
document.addEventListener('click',e=>{if(!active())return;const u=ingestionState();if(u.typeMenu&&!e.target.closest('.ingestion-menu,[data-a="ingestionTypeMenu"],[data-a="ingestionColMenu"]')){u.typeMenu=null;render();}});
document.addEventListener('keydown',e=>{if(!active()||e.key!=='Escape')return;const u=ingestionState();if(u.typeMenu){u.typeMenu=null;render();}else if(u.advancedOpen){IGA.ingestionAdvancedClose();}});
window.addEventListener('resize',()=>{const u=ingestionState();if(active()&&u.typeMenu){u.typeMenu=null;render();}});
