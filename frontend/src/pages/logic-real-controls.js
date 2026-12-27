import {LOGIC as L} from '../core/logic-strings.js';
import {esc} from '../core/utils.js';
import {logicState as st,definitionOf} from '../services/logic-real.js';
import {actionFields,actionFor,references,referencePaths,bindingKey,literalSupported} from '../services/logic-fields.js';

export const option = (value,label,current) => `<option value="${esc(value)}" ${value===current?'selected':''}>${esc(label)}</option>`;
export const label = (title,control) => `<label class="dx-sect"><h5>${esc(title)}</h5>${control}</label>`;
const note = text => `<p class="dx-mute">${esc(text)}</p>`;
const properties = (source,index,input=false) => {
  const type=st.pickers.types.find(t=>t.id===source.objectType?.id);
  return `<h5>${esc(L.selectedProperties)}</h5>${(type?.properties||[]).map(p=>`<label class="dx-check"><input type="checkbox" data-in="${input?'dxLogicRealInputProp':'dxLogicRealProp'}" data-index="${index}" data-value="${esc(p.name)}" ${source.select.includes(p.name)?'checked':''}> ${esc(p.displayName||p.name)} <small>${esc(p.name)}</small></label>`).join('')||note(L.selectTypeHint)}`;
};
function typeControl(source,index,input=false) {
  return label(L.objectType,`<select class="dx-input" data-in="${input?'dxLogicRealInputType':'dxLogicRealType'}" data-index="${index}">${option('',L.selectType,source.objectType?.id)}${st.pickers.types.map(t=>option(t.id,L.namedId(t.displayName,t.id),source.objectType?.id)).join('')}</select>`)+properties(source,index,input);
}
export function inputControls(input,index) {
  return `<div class="dx-block"><h4>${esc(input.name)} <small>${esc(L.inputMeta(input.id,input.kind))}</small><button class="icon-btn" data-a="dxLogicRealInputRemove" data-index="${index}" aria-label="${esc(L.removeInput)}">×</button></h4>
    ${label(L.label,`<input class="dx-input" maxlength="200" data-in="dxLogicRealInputField" data-index="${index}" data-key="name" value="${esc(input.name)}">`)}
    <label class="dx-check"><input type="checkbox" data-in="dxLogicRealInputField" data-index="${index}" data-key="required" ${input.required?'checked':''}> ${esc(L.required)}</label>
    ${input.kind==='object'?typeControl(input,index,true):''}</div>`;
}
function promptControl(b,index,key,title) {
  return label(title,`<textarea class="dx-input" rows="5" maxlength="${key==='instruction'?16000:4000}" data-logic-prompt="${esc(b.id)}" data-in="dxLogicRealBlockField" data-index="${index}" data-key="${key}">${esc(b[key])}</textarea>`)
    +label(L.insertReference,`<select class="dx-input" data-in="dxLogicRealInsert" data-index="${index}" data-key="${key}">${option('',L.selectReference,'')}${references(index).map(r=>option(r.key,r.label,'')).join('')}</select>`);
}
export function literalControl(column,value,attrs) {
  if(!literalSupported(column))return note(L.typedBindingHint);
  if(column.type==='boolean')return `<select class="dx-input" ${attrs}>${option('false',L.false,String(value?.value))}${option('true',L.true,String(value?.value))}</select>`;
  const type=column.type==='date'?'date':column.type==='timestamp'?'datetime-local':column.type==='double'?'number':'text';
  const content=column.type==='timestamp'&&value?.value?String(value.value).replace(/Z$/,''):value?.value??'';
  return `<input class="dx-input" type="${type}" ${type==='number'?'step="any"':''} ${['date','timestamp','geometry','integer','decimal','double'].includes(column.type)?'required':''} ${['integer','decimal'].includes(column.type)?'inputmode="decimal"':''} ${attrs} value="${esc(content)}" aria-label="${esc(column.name||column.type)}" placeholder="${esc(column.type==='binary'?L.base64:column.type==='geometry'?L.wkt(column.crs):column.type)}">${column.type==='timestamp'?`<small class="dx-mute">${esc(L.utcDateTime)}</small>`:''}`;
}
function filtersControl(b,index) {
  const props=st.pickers.types.find(t=>t.id===b.objectType?.id)?.properties||[];
  return `<h5>${esc(L.filters)} <button class="btn dx-sm" data-a="dxLogicRealFilterAdd" data-index="${index}" ${!props.length||b.filters.length>=8?'disabled':''}>${esc(L.addFilter)}</button></h5>${b.filters.map((f,i)=>{
    const column=props.find(p=>p.name===f.property),attrs=`data-in="dxLogicRealFilter" data-index="${index}" data-filter="${i}"`;
    return `<div class="dx-box">${label(L.property,`<select class="dx-input" ${attrs} data-key="property">${props.filter(literalSupported).map(p=>option(p.name,p.displayName||p.name,f.property)).join('')}</select>`)}
      ${label(L.operator,`<select class="dx-input" ${attrs} data-key="operator">${Object.entries(L.operators).map(([v,l])=>option(v,l,f.operator)).join('')}</select>`)}
      ${column?label(L.value,literalControl(column,f.value,`${attrs} data-key="value"`)):''}<button class="btn dx-sm" data-a="dxLogicRealFilterRemove" data-index="${index}" data-filter="${i}">${esc(L.removeFilter)}</button></div>`;
  }).join('')}`;
}
function actionControls(b,index) {
  const definition=actionFor(b);
  return label(L.actionDefinition,`<select class="dx-input" data-in="dxLogicRealAction" data-index="${index}">${option('',L.selectAction,b.definition?.id)}${st.pickers.actions.map(a=>option(a.id,L.actionVersion(a.name||a.displayName||a.id.replace(/[-_]/g,' '),a.version,a.id),b.definition?.id)).join('')}</select>`)
    +actionFields(definition).map(c=>{
      const binding=b.parameters[c.name],attrs=`data-index="${index}" data-key="${esc(c.name)}"`;
      return label(L.parameter(c.name,c.type,c.nullable),`<select class="dx-input" data-in="dxLogicRealBinding" ${attrs}>${option('',L.noBinding,bindingKey(binding))}${literalSupported(c)?option('literal',L.literal(c.type),bindingKey(binding)):''}${c.nullable?option('null',L.null,bindingKey(binding)):''}${references(index).map(r=>option(r.key,r.label,bindingKey(binding))).join('')}</select>`)
        +(binding?.literal&&binding.literal.type!=='null'?literalControl(c,binding.literal,`data-in="dxLogicRealLiteral" ${attrs}`):'');
    }).join('')+note(L.stageHint);
}
export function blockControls(b,index) {
  if(b.kind==='llm')return promptControl(b,index,'instruction',L.instruction)+note(L.modelHint);
  if(b.kind==='object-query')return typeControl(b,index)+label(L.maximumObjects,`<input class="dx-input" type="number" min="1" max="50" data-in="dxLogicRealBlockField" data-index="${index}" data-key="limit" value="${b.limit}">`)+filtersControl(b,index);
  if(b.kind==='semantic-search')return `<h5>${esc(L.authorizedIndexes)}</h5>${st.pickers.indexes.map(x=>`<label class="dx-check"><input type="checkbox" data-in="dxLogicRealIndex" data-index="${index}" data-value="${esc(x.ref.id)}" ${b.indexIds.some(i=>i.id===x.ref.id)?'checked':''}> ${esc(x.name||x.ref.id)} <small>${esc(x.ref.id)}</small></label>`).join('')||note(L.noIndexes)}`
    +promptControl(b,index,'query',L.query)+label(L.maximumChunks,`<input class="dx-input" type="number" min="1" max="10" data-in="dxLogicRealBlockField" data-index="${index}" data-key="maxChunks" value="${b.maxChunks}">`);
  return actionControls(b,index);
}
export function outputControls() {
  const d=definitionOf(),source=d.blocks.find(b=>b.id===d.output.blockId);
  return `<div class="dx-block"><h4>${esc(L.output)}</h4>${label(L.block,`<select class="dx-input" data-in="dxLogicRealOutput">${option('',L.selectBlock,d.output.blockId||'')}${d.blocks.map(b=>option(b.id,L.namedId(b.name||b.kind,b.id),d.output.blockId)).join('')}</select>`)}
    ${source?label(L.valueProperty,`<select class="dx-input" data-in="dxLogicRealOutputPath">${referencePaths(source).map(p=>option(p.path.join('.'),p.label,(d.output.path||[]).join('.'))).join('')}</select>`):''}</div>`;
}
