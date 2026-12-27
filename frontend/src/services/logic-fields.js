import {LOGIC as L} from '../core/logic-strings.js';
import {definitionOf,logicState} from './logic-real.js';

const safe = value => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) && !['constructor','prototype','__proto__'].includes(value);
export const actionFields = definition => definition?.inputs?.length ? definition.inputs : (definition?.parameters||[]).map(p=>({...(p.column||{type:'string'}),name:p.name,nullable:!p.required,objectTypeId:p.typeId,kind:p.kind}));
export const actionFor = block => logicState.pickers.actions.find(x=>x.id===block?.definition?.id);
export function referencePaths(source) {
  const rows=[{path:[],label:L.wholeValue}];
  if(source.kind==='object') {
    rows.push({path:['objectId'],label:L.objectIdentifier},{path:['properties'],label:L.selectedProperties});
    const type=logicState.pickers.types.find(x=>x.id===source.objectType?.id);
    for(const name of source.select||[])if(safe(name)) {
      const label=type?.properties.find(p=>p.name===name)?.displayName||name;
      rows.push({path:['properties',name],label:L.typed(label)},{path:['properties',name,'value'],label:L.plainValue(label)});
    }
  } else if(['object-query','semantic-search'].includes(source.kind)) rows.push({path:['items'],label:L.allResults});
  else if(source.kind==='action-proposal') {
    rows.push({path:['parameters'],label:L.proposedParameters});
    for(const p of actionFields(actionFor(source)))if(safe(p.name))rows.push({path:['parameters',p.name],label:L.typed(p.name)},{path:['parameters',p.name,'value'],label:L.plainValue(p.name)});
  }
  return rows;
}
export function references(index,d=definitionOf()) {
  return [...d.inputs.map(s=>({source:s,kind:'input'})),...d.blocks.slice(0,index).map(s=>({source:s,kind:'blockId'}))]
    .flatMap(({source,kind})=>referencePaths(source).map(p=>({key:[kind,source.id,...p.path].join(':'),
      label:L.reference(source.name||source.kind,p.label,[source.id,...p.path].join('.')),
      binding:{[kind]:source.id,...p.path.length?{path:p.path}:{}} ,template:[source.id,...p.path].join('.')})));
}
export const bindingKey = binding => binding?.input ? ['input',binding.input,...binding.path||[]].join(':') : binding?.blockId ? ['blockId',binding.blockId,...binding.path||[]].join(':') : binding?.literal?.type==='null'?'null':binding?.literal ? 'literal' : '';
export function defaultLiteral(column) {
  const type=column.type;
  return {type,value:type==='boolean'?false:['integer','decimal','double'].includes(type)?'0':'',
    ...(type==='timestamp'?{timezone:column.timezone||'UTC'}:{}),...(type==='binary'?{encoding:'base64'}:{}),
    ...(type==='geometry'?{encoding:'wkt',crs:column.crs}:{})};
}
export function literalValue(column,value) {
  const typed=defaultLiteral(column);
  if(column.type==='boolean')typed.value=value==='true';
  else if(column.type==='double') {if(value.trim()===''||!Number.isFinite(Number(value)))throw new Error(L.finiteNumber);typed.value=value.trim();}
  else if(column.type==='integer') {if(!/^-?(0|[1-9][0-9]*)$/.test(value))throw new Error(L.wholeNumber);typed.value=value;}
  else if(column.type==='decimal') {if(!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value))throw new Error(L.decimalNumber);typed.value=value;}
  else if(column.type==='timestamp') {const date=new Date(/Z$|[+-]\d\d:\d\d$/.test(value)?value:value+'Z');if(!Number.isFinite(date.valueOf()))throw new Error(L.dateTime);typed.value=date.toISOString();}
  else typed.value=value;
  return typed;
}
export const literalSupported = column => ['string','integer','decimal','double','boolean','timestamp','date','binary','geometry'].includes(column.type);
