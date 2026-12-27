import {phrase} from '../core/i18n.js';
import {RICH as t} from '../core/ontology-rich-strings.js';
import {shapeValues, shapeFields, readShape,sameRichShape,isRich} from '../services/ontology-rich-fields.js';
import {richApi, richDefinitions, loadRichDefinitions, richError} from '../services/ontology-rich-api.js';
import {addRichPropertyRequest} from '../services/ontology-bodies.js';
import {toTyped} from '../services/typed-values.js';
import {volumesApi} from '../services/volumes-api.js';
import {openForm} from './dx-dialog.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {S} from '../core/store.js';

const namePattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const definitionPattern=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const options = items => [[ '', t.noDefinition], ...items.map(item => [item.ref.id, item.name || item.displayName || item.ref.id])];
export const definitionOptions = kind => options(richDefinitions[kind]);
export const selectedDefinition = (kind, id) => richDefinitions[kind].find(item => item.ref.id === id);
const compatible = (column, entry) => sameRichShape(column,entry.column);

function constraintsFields(v) {
  const type = v.base === 'array' ? 'array' : v.base;
  const allowed=[{key:'allowedMode',label:t.acceptedValues,type:'select',options:[['any',t.anyValue],['list',t.listedValues]]},...(v.allowedMode==='list'?[{key:'allowed',label:t.allowedValues,type:'textarea',hint:t.emptyAllowed}]:[])];
  if (type === 'string') return [{key:'minLength',label:t.minimumLength,type:'number'}, {key:'maxLength',label:t.maximumLength,type:'number'}, {key:'pattern',label:t.pattern,hint:t.patternHint}, ...allowed];
  if (type === 'array') return [{key:'minItems',label:t.minimumItems,type:'number'}, {key:'maxItems',label:t.maximumItems,type:'number'}];
  if (['integer','decimal'].includes(type)) return [{key:'minimum',label:t.minimum}, {key:'maximum',label:t.maximum}, ...allowed];
  return [];
}
function constraints(v,previous={},originalType) {
  const out = originalType===v.base?structuredClone(previous):{};
  const active=new Set(constraintsFields(v).map(field=>field.key));
  for (const key of ['minLength','maxLength','minItems','maxItems']) if(active.has(key)){delete out[key];if(String(v[key]??'').trim())out[key]=Number(v[key]);}
  for (const key of ['minimum','maximum','pattern']) if(active.has(key)){delete out[key];if(String(v[key]??'').trim())out[key]=String(v[key]).trim();}
  if(active.has('allowedMode')){delete out.allowedValues;if(v.allowedMode==='list')out.allowedValues=String(v.allowed||'').split(/\r?\n/).filter(Boolean).map(value=>toTyped(v.base,value));}
  return out;
}
async function definitionDialog(kind, item) {
  const shared = kind === 'shared', constraint = item?.constraints || {};
  const vals = {id:item?.ref.id || '', name:item?.name || item?.displayName || '', description:item?.description || '', ...shapeValues(item?.column), ...constraint, allowedMode:constraint.allowedValues===undefined?'any':'list',allowed:(constraint.allowedValues || []).map(value => value.value).join('\n'),valueType:item?.valueType?JSON.stringify(item.valueType):''};
  const choices=()=>{const list=richDefinitions.values.map(value=>[JSON.stringify(value.ref),`${value.name} · ${value.ref.version}`]);if(item?.valueType&&!list.some(([key])=>key===JSON.stringify(item.valueType)))list.unshift([JSON.stringify(item.valueType),`${item.valueType.id} · ${item.valueType.version}`]);return [['',t.noDefinition],...list];};
  openForm({title:item ? t.edit : shared ? t.sharedNew : t.valueTypeNew, wide:true, vals, label:item?t.save:t.create,note:item?t.pinnedHint:undefined,
    fields:v=>[{key:'id',label:t.apiName,req:true,disabled:!!item},{key:'name',label:t.name,req:true},{key:'description',label:t.description,type:'textarea'},...shapeFields(v),...(shared?[{key:'valueType',label:t.valueType,type:'select',options:choices()}]:[]),{type:'heading',label:t.constraints},...constraintsFields(v)],
    onChange(v,key){if(key==='valueType'&&v.valueType){const ref=JSON.parse(v.valueType),value=richDefinitions.values.find(item=>item.ref.id===ref.id&&item.ref.version===ref.version);if(value)Object.assign(v,shapeValues(value.column));}},
    async run(v) {
      if (!definitionPattern.test(v.id)) return t.invalidDefinitionName;
      let column, rules;
      try { column=readShape(v,v.id,item?.column.nullable??true); rules=constraints(v,constraint,item?.column.type); } catch(error) { return error.message; }
      const body={id:v.id,column,constraints:rules,description:String(v.description||'').trim(),...(shared?{displayName:v.name.trim(),valueType:v.valueType?JSON.parse(v.valueType):null}:{name:v.name.trim()})};
      try {
        if (item) await richApi.version(kind,item.ref.id,body,item.revision); else await richApi.create(kind,body);
        await loadRichDefinitions(); render(); toast(t.saved);
      } catch(error) { return richError(error); }
    },
  });
}

export async function openRichProperty(type, columns, save) {
  await loadRichDefinitions();
  const sources=columns.filter(column=>column.type==='string'&&!type.properties.some(property=>property.name===column.name));
  const vals={name:'',description:'',displayName:'',storage:'operational',sourceColumn:sources[0]?.name||'',valueType:'',sharedProperty:'',...shapeValues()};
  openForm({title:t.createProperty,wide:true,note:`${t.createHint} ${t.exclusiveDefinitions}`,vals,label:t.create,
    fields:v=>[{key:'name',label:t.apiName,req:v.storage!=='source',disabled:v.storage==='source'},{key:'displayName',label:t.name,disabled:!!v.sharedProperty},{key:'description',label:t.description,type:'textarea',disabled:!!v.sharedProperty},
      {key:'storage',label:t.source,type:'select',options:[['operational',t.operational],...(sources.length&&isRich(v.base)?[['source',t.sourceValues]]:[])]},
      ...(v.storage==='source'?[{key:'sourceColumn',label:t.sourceColumn,type:'select',options:sources.map(column=>column.name),hint:t.sourceHint}]:[]),
      ...shapeFields(v),{key:'sharedProperty',label:t.sharedProperty,type:'select',options:definitionOptions('shared')},{key:'valueType',label:t.valueType,type:'select',options:definitionOptions('values'),disabled:!!v.sharedProperty,hint:selectedDefinition('shared',v.sharedProperty)?.valueType?t.inheritedValueType(selectedDefinition('shared',v.sharedProperty).valueType):t.exclusiveDefinitions}],
    onChange(v,key) {
      const item=key==='sharedProperty'?selectedDefinition('shared',v.sharedProperty):key==='valueType'?selectedDefinition('values',v.valueType):null;
      if(item)Object.assign(v,shapeValues(item.column));
      if(item&&key==='sharedProperty'){v.displayName=item.displayName;v.description=item.description||'';}
      if(key==='sharedProperty'&&v.sharedProperty)v.valueType='';
      if(v.storage==='source'&&!isRich(v.base))v.storage='operational';
      if(v.storage==='source')v.name=v.sourceColumn;
    },
    run(v) {
      const name=v.storage==='source'?v.sourceColumn:v.name.trim();
      if(!(v.storage==='source'?definitionPattern:namePattern).test(name))return t.invalidName;
      if(type.properties.some(property=>property.name.toLowerCase()===name.toLowerCase()))return phrase('A property with this name already exists.');
      let column;try{column=readShape(v,name,true);}catch(error){return error.message;}
      const shared=selectedDefinition('shared',v.sharedProperty),value=selectedDefinition('values',v.valueType);
      if(v.sharedProperty&&v.valueType)return t.exclusiveDefinitions;
      if(v.sharedProperty&&!shared||v.valueType&&!value)return t.notConfirmed;
      if((shared&&!compatible(column,shared))||(value&&!compatible(column,value)))return t.incompatible;
      const property={column,owner:v.storage,derivation:null,displayName:v.displayName.trim()||v.name.trim()||name,description:v.description.trim(),...(shared?{sharedProperty:shared.ref}:value?{valueType:value.ref}:{}),...(v.storage==='source'?{sourceEncoding:'json'}:{})};
      const body=addRichPropertyRequest(type.raw,property);
      return body?save(body,t.propertyCreated):phrase('This type has derived properties; its properties cannot be edited here.');
    },
  });
}

export const ORA={
  async dxRichNew(el){await loadRichDefinitions();return definitionDialog(el.dataset.kind==='shared'?'shared':'values');},
  async dxRichEdit(el){try{const kind=el.dataset.kind==='shared'?'shared':'values';const item=await richApi.get(kind,el.dataset.id);return definitionDialog(kind,item);}catch(error){toast(richError(error),true);}},
  async dxRichRefresh(){await loadRichDefinitions();render();},
  async dxRichOpenFile(el){
    try{const volume=await volumesApi.get(el.dataset.volume);location.hash=`#/catalog?${new URLSearchParams({volume:volume.id,path:el.dataset.path.split('/').slice(0,-1).join('/')})}`;}
    catch{toast(t.noAccess,true);}
  },
};
export const ORI={dxRichQuery(el){richDefinitions.query=el.value;render();}};
