import {LOGIC as L} from '../core/logic-strings.js';
import {logicApi,clearLogicRequests} from './logic-api.js';
import {ontologyApi} from './ontology-api.js';
import {semanticApi} from './semantic-search.js';
import {actionsApi} from './actions-api.js';
import {sessionInfo} from '../core/session-info.js';

const emptyPickers = () => ({types:[], indexes:[], actions:[], objects:{}});
export const logicState = {context:null, generation:0, controller:null, status:'idle', error:'', busy:'',
  items:[], current:null, saved:'', run:null, runs:[], versions:[], version:'', values:{}, proposals:{},
  pickerStatus:'idle', pickerError:'', pickers:emptyPickers()};
const identity = () => {const s=sessionInfo.get();return [s.tenantId,s.workspaceId,s.subjectId].join(':');};
const contextKey = () => `${identity()}|${location.hash}`;
export const logicId = f => f?.ref?.id || '';
export const blankDefinition = name => ({name,description:'',inputs:[],blocks:[],output:{blockId:null}});
export const definitionOf = (current=logicState.current) => current?.definition || blankDefinition('');
export const dirtyLogic = () => JSON.stringify(definitionOf()) !== logicState.saved;
export function setLogicCurrent(current) {
  logicState.current=current;logicState.saved=JSON.stringify(definitionOf(current));
}
export function clearLogic() {
  logicState.controller?.abort();
  clearLogicRequests();
  Object.assign(logicState,{context:null,generation:logicState.generation+1,controller:null,status:'idle',error:'',busy:'',
    items:[],current:null,saved:'',run:null,runs:[],versions:[],version:'',values:{},proposals:{},
    pickerStatus:'idle',pickerError:'',pickers:emptyPickers()});
}
export function ensureLogicContext() {
  if(logicState.context!==contextKey()) {clearLogic();logicState.context=contextKey();logicState.controller=new AbortController();}
}
export function logicToken() {
  ensureLogicContext();return {context:logicState.context,generation:logicState.generation,signal:logicState.controller.signal};
}
export const acceptsLogic = t => t.context===contextKey() && t.context===logicState.context && t.generation===logicState.generation && !t.signal.aborted;
export function logicFailure(error,token) {
  if(!acceptsLogic(token))return false;
  if([401,403,404].includes(error?.status)) {
    const context=logicState.context;clearLogic();logicState.context=context;logicState.controller=new AbortController();
    logicState.status='error';
  }
  logicState.error=error?.message || L.loadError;return true;
}
if(typeof window!=='undefined') {
  window.addEventListener('hashchange',()=>{if(logicState.context!==contextKey())clearLogic();});
  window.addEventListener('datacube-session-expired',()=>{
    clearLogic();logicState.context=contextKey();logicState.controller=new AbortController();
    logicState.status='error';logicState.error=L.sessionExpired;
  });
  window.addEventListener('pagehide',clearLogic);
}
export async function loadLogic(id='') {
  clearLogic();const token=logicToken();logicState.status='loading';
  try {
    if(id) {
      const [current,runs,versions]=await Promise.all([logicApi.get(id,token.signal),logicApi.runs(id,token.signal),logicApi.versions(id,token.signal)]);
      if(!acceptsLogic(token))return;
      setLogicCurrent(current);logicState.runs=runs.items;logicState.versions=versions.items;
    } else {
      const list=await logicApi.list(token.signal);if(!acceptsLogic(token))return;logicState.items=list.items;
    }
    logicState.status='ready';
  } catch(error) {if(logicFailure(error,token))logicState.status='error';}
}
export async function loadLogicPickers() {
  const token=logicToken();logicState.pickerStatus='loading';logicState.pickerError='';
  try {
    const [types,indexes,actions]=await Promise.all([ontologyApi.types({limit:100,signal:token.signal}),semanticApi.indexes(token.signal),actionsApi.definitions({signal:token.signal})]);
    if(!acceptsLogic(token))return;
    logicState.pickers={types:types.items,indexes:indexes.items,actions:actions.items,objects:{}};
    logicState.pickerStatus='ready';
  } catch(error) {
    if(!acceptsLogic(token))return;
    logicState.pickers=emptyPickers();logicState.pickerStatus='error';logicState.pickerError=error.message;
    if([401,403,404].includes(error?.status))logicFailure(error,token);
  }
}
export async function loadLogicObjects(typeId) {
  const token=logicToken(),entry={status:'loading',items:[],error:''};logicState.pickers.objects[typeId]=entry;
  try {
    const page=await ontologyApi.objects({type:typeId,limit:50,signal:token.signal});
    if(acceptsLogic(token)&&logicState.pickers.objects[typeId]===entry)logicState.pickers.objects[typeId]={status:'ready',items:page.items,error:''};
  } catch(error) {
    if(!acceptsLogic(token)||logicState.pickers.objects[typeId]!==entry)return;
    logicState.pickers.objects[typeId]={status:'error',items:[],error:error.message};
    if([401,403,404].includes(error?.status))logicFailure(error,token);
  }
}
export function runDefinition() {
  return logicState.version ? logicState.versions.find(v=>`v${v.version}`===logicState.version)?.definition : definitionOf();
}
export function receiveLogicRun(run) {
  logicState.run=run;
  if(['permission_changed','source_changed'].includes(run.error)) {
    logicState.pickers=emptyPickers();logicState.values={};logicState.pickerStatus='error';
    logicState.pickerError=L.sourcesChanged;
  }
}
export function newLogicId(prefix) {
  return `${prefix}_${crypto.randomUUID().replaceAll('-','')}`;
}
export function logicDependents(id) {
  return definitionOf().blocks.filter(block=>{
    const text=block.kind==='llm'?block.instruction:block.kind==='semantic-search'?block.query:'';
    const templateReferences=[...text.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)/g)];
    return templateReferences.some(match=>match[1]===id)||Object.values(block.parameters||{}).some(binding=>binding.input===id||binding.blockId===id);
  });
}
export function logicDefinitionError(d,{forRun=false}={}) {
  if(!d.name?.trim())return L.nameRequired;
  for(const input of d.inputs)if(input.kind==='object'&&(!input.objectType?.id||!input.select?.length))return L.inputConfiguration(input.name);
  for(const b of d.blocks) {
    if(b.kind==='object-query'&&(!b.objectType?.id||!b.select.length||!Number.isInteger(b.limit)||b.limit<1||b.limit>50))return L.queryConfiguration(b.name);
    if(b.kind==='semantic-search'&&(!b.indexIds.length||!b.query.trim()||!Number.isInteger(b.maxChunks)||b.maxChunks<1||b.maxChunks>10))return L.searchConfiguration(b.name);
    if(b.kind==='action-proposal'&&!b.definition?.id)return L.actionConfiguration(b.name);
    if(forRun&&b.kind==='llm'&&!b.instruction.trim())return L.instructionRequired(b.name);
  }
  if(forRun&&!d.blocks.some(b=>b.id===d.output.blockId))return L.outputRequired;
  return '';
}
