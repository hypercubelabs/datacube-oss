import {LOGIC as L} from '../core/logic-strings.js';
import {render} from '../shell/render.js';
import {openForm,toast} from './dx-dialog.js';
import {logicApi} from '../services/logic-api.js';
import {logicState as st,logicId,loadLogic,loadLogicPickers,loadLogicObjects,definitionOf,blankDefinition,
  dirtyLogic,setLogicCurrent,logicToken,acceptsLogic,logicFailure,newLogicId,runDefinition,logicDefinitionError,receiveLogicRun,logicDependents} from '../services/logic-real.js';
import {actionFields,actionFor,references,referencePaths,defaultLiteral,literalValue,literalSupported} from '../services/logic-fields.js';

const editable = () => st.current && !st.busy;
const blockOf = el => editable() ? definitionOf().blocks[Number(el.dataset.index)] : null;
const inputOf = el => editable() ? definitionOf().inputs[Number(el.dataset.index)] : null;
function canRemove(source) {
  const dependents=logicDependents(source.id);
  if(!dependents.length)return true;
  st.error=L.removeReferences(source.name||source.id,dependents.map(block=>block.name||block.id));render();return false;
}
const changed = () => {
  st.error='';const dirty=dirtyLogic();
  const status=document.querySelector('[data-logic-dirty]');if(status)status.textContent=dirty?L.unsaved:L.saved;
  const hint=document.querySelector('[data-logic-save-hint]');if(hint)hint.hidden=!dirty;
  for(const action of ['dxLogicRealPublish','dxLogicRealRun']){const button=document.querySelector(`[data-a="${action}"]`);if(button)button.disabled=dirty||!!st.busy;}
};
async function perform(label,work,{validateDraft=false}={}) {
  if(st.busy)return;
  const invalid=validateDraft&&document.querySelector('.dx-lg input:invalid,.dx-lg textarea:invalid');if(invalid){invalid.reportValidity();return;}
  const token=logicToken();st.busy=label;st.error='';render();
  try {await work(token);} catch(error) {logicFailure(error,token);}
  finally {if(acceptsLogic(token)){st.busy='';render();}else if(st.status==='error')render();}
}
const requireSaved = () => {if(dirtyLogic())throw new Error(L.saveRequired);};
const checkDefinition = (d,forRun=false) => {const error=logicDefinitionError(d,{forRun});if(error)throw new Error(error);};
export const logicActions = {
  async dxLogicRealRefresh(){await loadLogic(logicId(st.current)||new URLSearchParams(location.hash.split('?')[1]||'').get('fn')||'');render();},
  async dxLogicRealPickers(){await loadLogicPickers();render();},
  async dxLogicRealObjects(el){await loadLogicObjects(el.dataset.type);render();},
  dxLogicRealNew(){
    const token=logicToken();
    openForm({title:L.createTitle,vals:{name:''},fields:[{key:'name',label:L.name,req:true}],label:L.create,async run(v){
      if(!acceptsLogic(token))return;
      try {const created=await logicApi.create(blankDefinition(v.name.trim()),token.signal);if(acceptsLogic(token))location.hash='/aip-logic?fn='+encodeURIComponent(logicId(created));}
      catch(error){if(logicFailure(error,token)){render();return error.message;}}
    }});
  },
  dxLogicRealSave(){return perform(L.saving,async token=>{
    const f=st.current;if(!f)return;const d=structuredClone(definitionOf());checkDefinition(d);
    const saved=await logicApi.save(logicId(f),d,f.etag,token.signal);
    if(acceptsLogic(token)){setLogicCurrent(saved);toast(L.draftSaved);}
  },{validateDraft:true});},
  dxLogicRealPublish(){return perform(L.publishing,async token=>{
    requireSaved();const f=st.current;if(!f)return;checkDefinition(definitionOf(),true);
    const version=await logicApi.publish(logicId(f),f.etag,token.signal);
    if(acceptsLogic(token)){st.versions=[version,...st.versions.filter(x=>x.version!==version.version)];toast(L.published(version.version));}
  },{validateDraft:true});},
  dxLogicRealInput(){
    if(!editable()||definitionOf().inputs.length>=16)return;const token=logicToken();
    openForm({title:L.addInput,vals:{name:'',kind:'text'},fields:[{key:'name',label:L.name,req:true},{key:'kind',label:L.type,type:'select',options:[['text',L.text],['object',L.object]]}],label:L.add,run(v){
      if(!acceptsLogic(token)||!editable())return;
      definitionOf().inputs.push({id:newLogicId('input'),name:v.name.trim(),kind:v.kind,required:false,...v.kind==='object'?{select:[]}:{}});changed();render();
    }});
  },
  dxLogicRealInputRemove(el){
    const input=inputOf(el);if(!input||!canRemove(input))return;
    definitionOf().inputs.splice(Number(el.dataset.index),1);delete st.values[input.id];
    if(input.objectType)delete st.pickers.objects[input.objectType.id];changed();render();
  },
  dxLogicRealBlock(el){
    if(!editable())return;const d=definitionOf(),kind=el.dataset.kind;
    if(d.blocks.length>=12||kind==='llm'&&d.blocks.filter(b=>b.kind==='llm').length>=3)return;
    const fields={'llm':{instruction:''},'semantic-search':{indexIds:[],query:'',maxChunks:3},'object-query':{select:[],limit:10,filters:[]},'action-proposal':{parameters:{}}};
    if(!fields[kind])return;d.blocks.push({id:newLogicId('block'),name:L.blockNames[kind],kind,...fields[kind]});changed();render();
  },
  dxLogicRealBlockRemove(el){const block=blockOf(el);if(!block||!canRemove(block))return;const d=definitionOf();d.blocks.splice(Number(el.dataset.index),1);if(!d.blocks.some(b=>b.id===d.output.blockId))d.output={blockId:null};changed();render();},
  dxLogicRealFilterAdd(el){const b=blockOf(el);if(!b||b.filters.length>=8)return;const p=st.pickers.types.find(t=>t.id===b.objectType?.id)?.properties.find(literalSupported);if(!p)return;b.filters.push({property:p.name,operator:'eq',value:defaultLiteral(p)});changed();render();},
  dxLogicRealFilterRemove(el){const b=blockOf(el);if(b){b.filters.splice(Number(el.dataset.filter),1);changed();render();}},
  dxLogicRealRun(){return perform(L.running,async token=>{
    requireSaved();const f=st.current,d=runDefinition();if(!f||!d)return;checkDefinition(d,true);const inputs={};
    for(const input of d.inputs){const value=st.values[input.id]||'';if(input.required&&!value.trim())throw new Error(L.inputRequired(input.name));if(value!=='')inputs[input.id]=input.kind==='object'?{objectId:value}:{text:value};}
    st.run=null;st.proposals={};
    const run=await logicApi.run(logicId(f),f.revision,inputs,st.version,token.signal);
    if(!acceptsLogic(token))return;receiveLogicRun(run);
    const runs=await logicApi.runs(logicId(f),token.signal);if(acceptsLogic(token))st.runs=runs.items;
  },{validateDraft:true});},
  dxLogicRealHistory(el){return perform(L.loadingRun,async token=>{
    st.run=null;st.proposals={};render();const run=await logicApi.runById(el.dataset.run,token.signal);
    if(acceptsLogic(token))receiveLogicRun(run);
  });},
  dxLogicRealProposal(el){return perform(L.creatingProposal,async token=>{
    const run=st.run;if(!run?.proposalReady||run.state!=='succeeded'||!run.debug.blocks.some(b=>b.id===el.dataset.block&&b.kind==='action-proposal'&&b.state==='succeeded'))return;
    const result=await logicApi.propose(logicId(run),el.dataset.block,run.updatedAt,token.signal);
    if(!acceptsLogic(token))return;
    st.proposals[el.dataset.block]=result.proposal;
    const updated=await logicApi.runById(logicId(run),token.signal);
    if(acceptsLogic(token)){receiveLogicRun(updated);toast(L.proposalCreated);}
  });},
};
export const logicInputs = {
  dxLogicRealName(el){if(editable()){definitionOf()[el.dataset.key]=el.value;changed();}},
  dxLogicRealInputField(el){const i=inputOf(el);if(i){i[el.dataset.key]=el.type==='checkbox'?el.checked:el.value;changed();}},
  dxLogicRealInputType(el){const i=inputOf(el),type=st.pickers.types.find(t=>t.id===el.value);if(i){i.objectType=type?.ref;i.select=[];changed();render();}},
  dxLogicRealInputProp(el){const i=inputOf(el);if(i){selectProperty(i,el);changed();}},
  dxLogicRealBlockField(el){const b=blockOf(el);if(b){b[el.dataset.key]=['maxChunks','limit'].includes(el.dataset.key)?Number(el.value):el.value;changed();}},
  dxLogicRealOutput(el){if(editable()){definitionOf().output={blockId:el.value||null};changed();render();}},
  dxLogicRealOutputPath(el){if(editable()){const d=definitionOf(),source=d.blocks.find(b=>b.id===d.output.blockId),path=referencePaths(source||{}).find(p=>p.path.join('.')===el.value)?.path;if(path)d.output={blockId:d.output.blockId,...path.length?{path}:{}};changed();}},
  dxLogicRealType(el){const b=blockOf(el),type=st.pickers.types.find(t=>t.id===el.value);if(b){b.objectType=type?.ref;b.select=[];b.filters=[];changed();render();}},
  dxLogicRealProp(el){const b=blockOf(el);if(b){selectProperty(b,el);changed();}},
  dxLogicRealIndex(el){const b=blockOf(el),index=st.pickers.indexes.find(x=>x.ref.id===el.dataset.value);if(!b||!index)return;const values=new Map(b.indexIds.map(x=>[x.id,x]));el.checked?values.set(index.ref.id,index.ref):values.delete(index.ref.id);b.indexIds=[...values.values()].slice(0,8);el.checked=b.indexIds.some(x=>x.id===index.ref.id);changed();},
  dxLogicRealAction(el){const b=blockOf(el),action=st.pickers.actions.find(x=>x.id===el.value);if(b){b.definition=action?.ref;b.parameters={};changed();render();}},
  dxLogicRealBinding(el){
    const b=blockOf(el);if(!b)return;const column=actionFields(actionFor(b)).find(p=>p.name===el.dataset.key);
    if(!el.value)delete b.parameters[el.dataset.key];
    else if(el.value==='null'&&column?.nullable)b.parameters[el.dataset.key]={literal:{type:'null',value:null}};
    else if(el.value==='literal'&&column)b.parameters[el.dataset.key]={literal:defaultLiteral(column)};
    else {const ref=references(Number(el.dataset.index)).find(r=>r.key===el.value);if(ref)b.parameters[el.dataset.key]=ref.binding;}
    changed();render();
  },
  dxLogicRealLiteral(el){
    const b=blockOf(el);if(!b)return;const column=actionFields(actionFor(b)).find(p=>p.name===el.dataset.key);if(!column)return;
    try {b.parameters[el.dataset.key]={literal:el.dataset.null==='true'?{type:'null',value:null}:literalValue(column,el.value)};el.setCustomValidity('');changed();}
    catch(error){el.setCustomValidity(error.message);el.reportValidity();}
  },
  dxLogicRealFilter(el){
    const b=blockOf(el),filter=b?.filters[Number(el.dataset.filter)];if(!filter)return;
    const properties=st.pickers.types.find(t=>t.id===b.objectType?.id)?.properties||[];
    if(el.dataset.key==='property'){const p=properties.find(x=>x.name===el.value);if(p){filter.property=p.name;filter.value=defaultLiteral(p);}render();}
    else if(el.dataset.key==='operator')filter.operator=el.value;
    else try {filter.value=literalValue(properties.find(x=>x.name===filter.property),el.value);el.setCustomValidity('');}catch(error){el.setCustomValidity(error.message);el.reportValidity();}
    changed();
  },
  dxLogicRealInsert(el){const b=blockOf(el),ref=references(Number(el.dataset.index)).find(r=>r.key===el.value);if(!b||!ref)return;const key=el.dataset.key,field=document.querySelector(`[data-logic-prompt="${b.id}"]`);const text=b[key]||'',pos=field?.selectionStart??text.length;b[key]=text.slice(0,pos)+`{{${ref.template}}}`+text.slice(field?.selectionEnd??pos);changed();render();},
  dxLogicRealVersion(el){if(st.busy)return;st.version=el.value;st.values={};st.run=null;st.proposals={};render();},
  dxLogicRealRunInput(el){if(!st.busy)st.values[el.dataset.id]=el.value;},
};
function selectProperty(target,el) {const values=new Set(target.select);el.checked?values.add(el.dataset.value):values.delete(el.dataset.value);target.select=[...values].slice(0,32);el.checked=target.select.includes(el.dataset.value);}
