// Metric views by the server (/v1/metric-views, DAT-248 R6A): a source only for editor, Catalog, search and queries.
// The editor saves the YAML of the reference; the server guards the text, derives the definition that the engine consults with MEASURE()
// and refuses, with the reason, what the Datacube engine does not run. Save publishes, like the Save of the reference: the query goes to
// use new definition. Nothing stays in browser: the old local storage (metricViewsLocal) is not read or imported.
// Here are also the editor's pure YAML functions (read, check the structure and edit a field without losing comments).
import {isSeq,parseAllDocuments,stringify} from 'yaml';
import {request,change,segment} from '../real/api.js';
import {personLabel,loadPeople} from './people.js';
import {sessionInfo} from '../core/session-info.js';
import {runsApi,FINAL_STATES} from './runs-api.js';
import {runFailureText} from '../real/run-errors.js';
import {phrase, t} from '../core/i18n.js';

const BASE='/v1/metric-views',MAX_PAGES=20;
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype,copy=v=>structuredClone(v),own=(v,k)=>Object.hasOwn(v,k),fold=v=>String(v).toLowerCase();
const text=(v,max=16000)=>typeof v==='string'&&v.length<=max&&!v.includes('\0');
const LIMITS={yaml:200000,record:524288};
// Datacube Catalog object name (the same as the table) and campo/medida name that the engine solves (low; label goes in display_name).
export const METRIC_VIEW_NAME=/^[a-z0-9][a-z0-9_]{0,62}$/;
const FIELD_NAME=/^[a-z_][a-z0-9_]{0,127}$/;
function fail(message){throw Error(message);}
function json(value,max){let count=0;const seen=new Set();function visit(v,depth){if(depth>24||++count>30000)fail(phrase('The metric view definition is too deep or too large.'));if(v===null||['string','boolean'].includes(typeof v))return;if(typeof v==='number'){if(!Number.isFinite(v))fail(phrase('Use finite numbers in the YAML.'));return;}if(!Array.isArray(v)&&!plain(v)||seen.has(v))fail(phrase('Use finite JSON-compatible YAML values.'));seen.add(v);for(const key of Reflect.ownKeys(v)){if(Array.isArray(v)&&key==='length')continue;if(typeof key!=='string'||['__proto__','constructor','prototype'].includes(key))fail(phrase('Unsupported metric definition key.'));const d=Object.getOwnPropertyDescriptor(v,key);if(!d?.enumerable||!own(d,'value'))fail(phrase('Unsupported metric definition key.'));visit(d.value,depth+1);}if(Array.isArray(v)&&Object.keys(v).length!==v.length)fail(phrase('Use plain YAML lists.'));seen.delete(v);}visit(value,0);if(new TextEncoder().encode(JSON.stringify(value)).length>max)fail(phrase('The metric view definition is too large.'));return value;}
function syntax(yaml){if(!text(yaml,LIMITS.yaml))fail(phrase('Use a YAML definition of at most 200000 characters.'));const documents=parseAllDocuments(yaml,{version:'1.2',schema:'core',strict:true,uniqueKeys:true,prettyErrors:false,logLevel:'silent'});if(documents.length!==1)fail(phrase('Use one YAML mapping document.'));const doc=documents[0];if(doc.errors.length||doc.warnings.length)fail(phrase('Invalid YAML: ')+(doc.errors[0]||doc.warnings[0]).message);let value;try{value=doc.toJS({maxAliasCount:0});}catch{fail(phrase('YAML aliases and recursive structures are not supported.'));}json(value,LIMITS.record);if(!plain(value))fail(phrase('Use one YAML mapping document.'));return {doc,value};}
export function inspectMetricYaml(yaml){return copy(syntax(yaml).value);}
// Structure of YAML (the reference specification). The server rechecks and refuses, with the reason, what the engine does not run.
export function validateMetricYaml(yaml){const value=syntax(yaml).value;if(!['0.1','1.1'].includes(String(value.version))||!text(value.source,64000)||!value.source.trim())fail(phrase('A supported version (0.1 or 1.1) and a source table are required.'));if(value.fields!==undefined&&value.dimensions!==undefined)fail(phrase('Use fields or dimensions, rather than both.'));for(const key of ['comment','filter'])if(value[key]!==undefined&&!text(value[key]))fail(phrase('Use text for ')+key+'.');const names=new Set();for(const key of ['fields','dimensions','measures'])if(value[key]!==undefined){if(!Array.isArray(value[key])||value[key].length>100)fail(phrase('Use up to 100 ')+key+'.');for(const row of value[key]){if(!plain(row)||!text(row.expr)||!row.expr.trim()||row.name!==undefined&&(!text(row.name,128)||!row.name.trim()))fail(phrase('Each field or measure needs an expression and a valid optional name.'));if(row.name){if(names.has(fold(row.name)))fail(phrase('Use distinct field and measure names.'));names.add(fold(row.name));}for(const prop of ['comment','display_name'])if(row[prop]!==undefined&&!text(row[prop]))fail(phrase('Use text for ')+prop+'.');if(row.synonyms!==undefined&&(!Array.isArray(row.synonyms)||row.synonyms.some(v=>!text(v,256))))fail(phrase('Synonyms must be a list of text values.'));}}
 if(value.parameters!==undefined&&String(value.version)!=='1.1')fail(t('metricView.parametersVersion'));if(value.parameters!==undefined&&(!Array.isArray(value.parameters)||value.parameters.length>50||value.parameters.some(row=>!plain(row)||!FIELD_NAME.test(String(row.name))||!text(row.data_type,128))))fail(phrase('Use named parameters with data types.'));if(value.parameters?.length&&value.materialization!==undefined)fail(phrase('Parameterized metric views cannot be materialized.'));if(value.materialization!==undefined&&!plain(value.materialization))fail(phrase('Materialization must be a mapping.'));function joins(rows,depth=0){if(!Array.isArray(rows)||rows.length>50||depth>8)fail(phrase('Use a bounded join tree.'));const names=new Set();for(const row of rows){if(!plain(row)||!text(row.name,128)||!row.name.trim()||names.has(fold(row.name))||!text(row.source,64000)||!row.source.trim()||row.on!==undefined&&!text(row.on)||row.using!==undefined&&(!Array.isArray(row.using)||row.using.some(v=>!text(v,128))))fail(phrase('Use named joins and source expressions.'));names.add(fold(row.name));if(row.joins!==undefined)joins(row.joins,depth+1);}}if(value.joins!==undefined)joins(value.joins);return copy(value);}
export function editMetricYaml(yaml,{kind,index,key,value,op,slot}={}){const {doc,value:definition}=syntax(yaml);if(kind==='parameters'){
 const rows=definition.parameters??[];if(!Array.isArray(rows))fail(t('metricView.parameterInvalid'));
 if(op==='delete'){if(!Number.isInteger(index)||!rows[index])fail(t('metricView.parameterInvalid'));doc.deleteIn(['parameters',index]);if(rows.length===1)doc.delete('parameters');}
 else{if(!plain(value)||!FIELD_NAME.test(value.name)||!text(value.data_type,64)||rows.some((row,i)=>i!==index&&row?.name===value.name))fail(t('metricView.parameterInvalid'));
 if(index===undefined){if(rows.length>=50)fail(t('metricView.parameterInvalid'));if(definition.parameters===undefined)doc.set('parameters',doc.createNode([]));doc.addIn(['parameters'],value);}
 else{if(!Number.isInteger(index)||!rows[index])fail(t('metricView.parameterInvalid'));for(const field of ['name','data_type'])doc.setIn(['parameters',index,field],value[field]);if(Object.hasOwn(value,'default'))doc.setIn(['parameters',index,'default'],value.default);else doc.deleteIn(['parameters',index,'default']);}
 }
}else if(kind==='window'){
 const rows=definition.measures?.[index]?.window??[];
 if(!Number.isInteger(index)||!Array.isArray(definition.measures)||!definition.measures[index]||!Array.isArray(rows)||!Number.isInteger(slot)||slot<0||slot>rows.length)fail(t('metricView.definitionChanged'));
 if(op==='delete'){if(!rows[slot])fail(t('metricView.definitionChanged'));doc.deleteIn(['measures',index,'window',slot]);if(rows.length===1)doc.deleteIn(['measures',index,'window']);}
 else{
  if(!plain(value)||!text(value.order,128)||!text(value.range,256))fail(t('metricWindow.invalid'));
  if(slot===rows.length){if(rows.length>=8)fail(t('metricWindow.invalid'));if(!rows.length)doc.setIn(['measures',index,'window'],doc.createNode([]));doc.addIn(['measures',index,'window'],value);}
  else for(const field of ['order','range','semiadditive','offset']){if(Object.hasOwn(value,field))doc.setIn(['measures',index,'window',slot,field],value[field]);else doc.deleteIn(['measures',index,'window',slot,field]);}
  const node=doc.getIn(['measures',index,'window'],true);if(isSeq(node))node.flow=false;
 }
}else if(kind==='format'){
 const collection=key==='fields'&&definition.dimensions!==undefined?'dimensions':key;
 if(!['fields','measures'].includes(key)||!Number.isInteger(index)||!Array.isArray(definition[collection])||!definition[collection][index])fail(t('metricView.definitionChanged'));
 if(op==='delete')doc.deleteIn([collection,index,'format']);else{if(!plain(value))fail(t('metricFormat.invalid'));doc.setIn([collection,index,'format'],value);}
}else if(kind==='partition'){
 if(!Number.isInteger(index)||!Array.isArray(definition.measures)||!definition.measures[index])fail(t('metricView.definitionChanged'));
 if(op==='delete')doc.deleteIn(['measures',index,'partition']);
 else{if(!plain(value)||!Array.isArray(value.include)||!value.include.length||value.include.some(name=>!text(name,128))||!['SUM','AVG','MIN','MAX','COUNT','COUNT_DISTINCT','MEDIAN','STDDEV_SAMP'].includes(value.outer_aggregate))fail(t('metricView.lodInvalid'));doc.setIn(['measures',index,'partition'],value);}
}else if(kind==='joins'){
 const rows=definition.joins??[];if(!Array.isArray(rows))fail(phrase('Use a list of joins.'));
 if(op==='delete'){if(!Number.isInteger(index)||!rows[index])fail(phrase('Select a current join.'));doc.deleteIn(['joins',index]);if(rows.length===1)doc.delete('joins');}
 else{if(!plain(value)||!text(value.name,128)||! /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value.name)||!text(value.source,64000)||!value.source.trim()||(value.on===undefined?(!Array.isArray(value.using)||!value.using.length||value.using.some(column=>!text(column,128)||!column.trim())):(!text(value.on,4096)||!value.on.trim()||value.using!==undefined)))fail(t('metricView.joinInvalid'));
 if(rows.some((row,i)=>i!==index&&fold(row?.name)===fold(value.name)))fail(t('metricView.joinNameTaken'));
 if(index===undefined){if(rows.length>=10)fail(t('metricView.joinLimit'));if(definition.joins===undefined)doc.set('joins',doc.createNode([]));doc.addIn(['joins'],value);}
 else{if(!Number.isInteger(index)||!rows[index])fail(phrase('Select a current join.'));for(const key of ['name','source'])doc.setIn(['joins',index,key],value[key]);if(value.using){if(JSON.stringify(value.using)!==JSON.stringify(rows[index].using))doc.setIn(['joins',index,'using'],value.using);doc.deleteIn(['joins',index,'on']);}else{doc.setIn(['joins',index,'on'],value.on);doc.deleteIn(['joins',index,'using']);}}
 }
}else if(kind==='definition'){if(!['source','comment','filter'].includes(key)||!text(value,64000))fail(phrase('Unsupported definition field.'));if(!value.trim()&&key!=='source')doc.delete(key);else doc.set(key,value);}else{if(!['fields','measures'].includes(kind))fail(phrase('Unsupported metric view section.'));const collection=kind==='fields'&&definition.dimensions!==undefined?'dimensions':kind;const rows=definition[collection]??[];if(!Array.isArray(rows))fail(phrase('Use a list of ')+collection+'.');if(op==='add'){if(definition[collection]===undefined)doc.set(collection,doc.createNode([]));const taken=new Set(rows.map(row=>fold(row?.name??'')));let n=1,base=kind==='measures'?'new_measure':'new_field',name=base;while(taken.has(name))name=base+'_'+(++n);doc.addIn([collection],{name,expr:kind==='measures'?'COUNT(*)':'source.column'});}else{if(!Number.isInteger(index)||index<0||index>=rows.length)fail(phrase('Select a current field or measure.'));if(op==='duplicate'){const taken=new Set(rows.map(row=>fold(row?.name??''))),base=(rows[index].name||'field').slice(0,116)+'_copy';let name=base,n=1;while(taken.has(name))name=base+'_'+(++n);const duplicate={...copy(rows[index]),name};if(duplicate.display_name)duplicate.display_name=name;doc.addIn([collection],duplicate);}else if(op==='delete'){doc.deleteIn([collection,index]);}else{if(!['name','expr','comment','display_name','synonyms'].includes(key)||!text(value))fail(phrase('Unsupported field property.'));if(['comment','display_name'].includes(key)&&!value.trim())doc.deleteIn([collection,index,key]);else doc.setIn([collection,index,key],key==='synonyms'?value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean):value);}}}
 // An empty sequence saves flow=true in AST; when winning maps you need to
 // return to the block that the server's YAML reader admits; empty stays inline.
 if(['parameters','joins','fields','measures','partition','format','window'].includes(kind)){const section=kind==='format'?key:kind,collection=['partition','window'].includes(section)?'measures':section==='fields'&&definition.dimensions!==undefined?'dimensions':section,node=doc.get(collection,true);if(isSeq(node))node.flow=node.items.length===0;}return String(doc);}

// Column of the source table as field: name that the engine solves and expression that points the column (between quotation marks if it has uppercase).
function fieldOf(column,taken){let name=fold(column).replace(/[^a-z0-9_]/g,'_');if(!/^[a-z_]/.test(name))name='_'+name;name=name.slice(0,128);let unique=name,n=1;while(taken.has(unique))unique=name+'_'+(++n);taken.add(unique);return {name:unique,expr:/^[a-z_][a-z0-9_]*$/.test(column)?'source.'+column:'source."'+column.replaceAll('"','""')+'"'};}
const sessionSubject=()=>{try{return sessionInfo.get().subjectId||'';}catch{return '';}};
// The view the screen uses. canEdit is what the screen offers (owner and outside the trash bin); the server decides.
function project(view,etag){
 const ref=view?.ref,full=typeof view?.name==='string'?view.name:'',parts=full.split('.');
 if(!ref||typeof ref.id!=='string'||!full||typeof view.yaml!=='string')throw Error(phrase('The server returned an incompatible metric view.'));
 const [catalog,schema,name]=parts.length===3?parts:['','',full],trash=view.state==='retired',mine=!!view.ownerSubjectId&&view.ownerSubjectId===sessionSubject();
 let definition=null;try{definition=inspectMetricYaml(view.yaml);}catch{definition=null;}
 return {id:ref.id,name,catalog,schema,schemaId:catalog&&schema?catalog+'.'+schema:'',fullName:full,type:'Metric view',owner:view.ownerSubjectId?personLabel(view.ownerSubjectId):'',ownerSubjectId:view.ownerSubjectId||'',description:view.comment||'',comment:view.comment||'',createdAt:view.createdAt||null,updatedAt:view.updatedAt||null,deletedAt:trash?view.updatedAt||null:null,state:view.state,publishedVersion:view.publishedVersion??null,revision:view.revision,etag:etag||`"${view.revision}"`,canEdit:mine&&!trash,canRestore:mine&&trash,readOnly:!mine||trash,config:{name,catalog,schema,yaml:view.yaml},definition};
}
// The server refusal comes with the reason (YAML line, feature that the engine does not run, name taken): this is what the screen shows.
function reason(error){if(error?.serverMessage)return Object.assign(Error(error.serverMessage),{status:error.status,code:error.code,details:error.details});return error;}
async function call(fn){try{return await fn();}catch(error){throw reason(error);}}
async function pages(trash,signal){const items=[];let cursor;for(let n=0;n<MAX_PAGES;n++){const q=new URLSearchParams({limit:'100'});if(trash)q.set('trashed','true');if(cursor)q.set('cursor',cursor);const body=(await request(`${BASE}?${q}`,{signal})).body;if(!body||!Array.isArray(body.items))throw Error(phrase('The server returned an incompatible metric view page.'));items.push(...body.items);cursor=typeof body.nextCursor==='string'?body.nextCursor:null;if(!cursor)break;}return items;}
function config(value){if(!plain(value)||!['name','catalog','schema','yaml'].every(key=>typeof value[key]==='string'))fail(phrase('Enter the name, catalog, schema and YAML of the metric view.'));const name=value.name.trim(),catalog=value.catalog.trim(),schema=value.schema.trim();if(!METRIC_VIEW_NAME.test(name))fail(phrase('Use lowercase letters, numbers and underscores in the metric view name.'));if(!catalog||!schema||catalog.includes('.')||schema.includes('.'))fail(phrase('Select a catalog and a schema.'));validateMetricYaml(value.yaml);return {name:`${catalog}.${schema}.${name}`,yaml:value.yaml};}
export const newMetricViewId=()=>'metric_'+crypto.randomUUID().replaceAll('-','');
const newId=newMetricViewId;

export const metricViews={
 inspect:inspectMetricYaml,edit:editMetricYaml,validate:validateMetricYaml,
 async startPreview({metricId,yaml,etag,computePoolId,parameters,groupBy}){validateMetricYaml(yaml);return call(async()=>{
  // Receive the receiver even after leaving the screen allows you to cancel the admitted execution.
  const {body}=await change(BASE+':preview',{body:{metricId,yaml,...(computePoolId?{computePoolId}:{}),...(parameters?{parameters}:{}),...(groupBy===undefined?{}:{groupBy})},etag,fresh:true});
  if(body?.ref?.kind!=='run'||!body.ref.id||!body.ref.tenantId||!body.ref.workspaceId||!FINAL_STATES.includes(body.state)&&!['accepted','queued','preparing','running','committing','cancel_requested'].includes(body.state))throw Error(t('metricView.previewIncompatible'));
  return body;
 });},
 async waitPreview(receipt,{signal,onRun}={}){
  const ctl=new AbortController(),forward=()=>ctl.abort(),timer=setTimeout(()=>ctl.abort(),75000);
  signal?.addEventListener('abort',forward,{once:true});if(signal?.aborted)ctl.abort();
  try{
   let run=receipt;
   while(!FINAL_STATES.includes(run.state)){
    await previewWait(1000,ctl.signal);run=(await runsApi.get(receipt.ref.id,ctl.signal)).run;onRun?.(run);
   }
   if(run.state!=='succeeded')throw Error(runFailureText(run));
   const page=(await request(`/v1/results/${segment(receipt.ref.id)}?limit=100`,{signal:ctl.signal})).body;
   if(page?.run?.kind!=='run'||!['tenantId','workspaceId','id'].every(k=>page.run[k]===receipt.ref[k])||!Array.isArray(page.schema?.columns)||page.schema.columns.length>200||!Array.isArray(page.rows)||page.rows.length>100||page.rows.some(row=>!Array.isArray(row)||row.length!==page.schema.columns.length||row.some(v=>!v||typeof v.type!=='string'||v.type!=='null'&&!Object.hasOwn(v,'value'))))throw Error(t('metricView.previewIncompatible'));
   return page;
  }catch(error){if(ctl.signal.aborted&&!signal?.aborted)throw Error(t('metricView.previewTimeout'));throw error;}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',forward);}
 },
 async cancelPreview(receipt){for(let n=0;n<2;n++){const {run,etag}=await runsApi.get(receipt.ref.id);if(FINAL_STATES.includes(run.state))return;try{await runsApi.cancel(run,etag);return;}catch(error){if(n||![409,412].includes(error.status))throw error;}}},
 // YAML initial editor (the reference product: fields are the columns of the source table and there is an COUNT(*) example measure).
 defaults(source='',columns=[]){const taken=new Set(['count']),fields=(Array.isArray(columns)?columns:[]).map(c=>typeof c==='string'?c:c?.name).filter(c=>typeof c==='string'&&c).slice(0,100).map(c=>fieldOf(c,taken));return stringify({version:'1.1',source:String(source||''),fields,measures:[{name:'count',expr:'COUNT(*)'}]});},
 async list({trash=false,signal}={}){const items=await pages(trash,signal);await loadPeople(signal).catch(error=>{if(error?.name==='AbortError')throw error;});return items.map(view=>project(view,null));},
 // Catalog lines for a schema: live metric views whose name is catalog.schema.nome.
 async listInSchema(catalog,schema,{signal}={}){const prefix=`${catalog}.${schema}.`;return (await this.list({signal})).filter(view=>view.fullName.startsWith(prefix)&&!view.fullName.slice(prefix.length).includes('.')).map(({config,definition,...row})=>({...row,readOnly:true}));},
 async get(id,{signal}={}){return call(async()=>{const r=await request(`${BASE}/${segment(id)}`,{signal});return project(r.body,r.etag);});},
 // Save = save and publish (in reference, Save changes the consulted definition). If the publication fails, the recording stays and the reason comes along.
 async create(value,{metricId=newId()}={}){const body=config(value);return call(async()=>{const created=await change(BASE,{method:'POST',body:{metricId,...body},fresh:true});return publish(created);});},
 async save(id,{value,etag}){const body=config(value);return call(async()=>{const saved=await change(`${BASE}/${segment(id)}`,{method:'PUT',body:{metricId:id,...body},etag,fresh:true});return publish(saved);});},
 async remove(id,{etag}){return call(async()=>{const r=await change(`${BASE}/${segment(id)}`,{method:'DELETE',etag,fresh:true});return project(r.body,r.etag);});},
 async restore(id,{etag}){return call(async()=>{const r=await change(`${BASE}/${segment(id)}/restore`,{method:'POST',etag,fresh:true});return project(r.body,r.etag);});},
};
function previewWait(ms,signal){return new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(new DOMException('Cancelled','AbortError'));},timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});}
async function publish(saved){const view=project(saved.body,saved.etag);try{const r=await change(`${BASE}/${segment(view.id)}/publish`,{method:'POST',etag:view.etag,fresh:true});return project(r.body,r.etag);}catch(error){return {...view,publishError:reason(error).message};}}
