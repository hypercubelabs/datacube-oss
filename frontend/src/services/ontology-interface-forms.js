import {INTERFACES as t} from '../core/ontology-interface-strings.js';
import {shapeValues,shapeFields,readShape,sameRichShape} from './ontology-rich-fields.js';
import {versionRequest,metaOf} from './ontology-bodies.js';

const memberName=/^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const interfaceNameError=value=>memberName.test(String(value??'').trim())?'':t.invalidInterfaceId;
const counts=(key,label,max,value)=>({key,label,type:'select',options:[...Array.from({length:max+1},(_,i)=>String(i)),...(Number(value)>max?[String(value)]:[])]});
const unique=entries=>{const names=new Set();for(const name of entries){if(!memberName.test(name))throw Error(t.invalidName);if(names.has(name))throw Error(t.duplicate);names.add(name);}};
const count=(v,key,max)=>{const n=Number(v[key]||0);if(!Number.isInteger(n)||n<0||n>max)throw Error(t.tooLarge);return n;};
export function interfaceValues(item){
  const v={id:item?.id||'',displayName:item?.displayName||'',description:item?.description||'',properties:String(item?.properties.length??1),links:String(item?.links.length??0),actions:String(item?.actions.length??0)};
  for(const [i,p] of (item?.properties||[]).entries())Object.assign(v,{[`p${i}_name`]:p.column.name,[`p${i}_required`]:p.required,[`p${i}_nullable`]:p.column.nullable},shapeValues(p.column,`p${i}_`));
  if(!item)Object.assign(v,shapeValues(undefined,'p0_'),{p0_name:'title',p0_required:true,p0_nullable:false});
  for(const [i,l] of (item?.links||[]).entries())Object.assign(v,{[`l${i}_name`]:l.name,[`l${i}_target`]:JSON.stringify(l.target),[`l${i}_card`]:l.cardinality,[`l${i}_required`]:l.required});
  for(const [i,a] of (item?.actions||[]).entries()){
    Object.assign(v,{[`a${i}_name`]:a.name,[`a${i}_required`]:a.required,[`a${i}_parameters`]:String(a.parameters.length)});
    for(const [j,p] of a.parameters.entries())Object.assign(v,{[`a${i}_p${j}_name`]:p.column.name,[`a${i}_p${j}_required`]:p.required,[`a${i}_p${j}_nullable`]:p.column.nullable},shapeValues(p.column,`a${i}_p${j}_`));
  }return v;
}
const propertyFields=(v,prefix,label)=>[{type:'heading',label},{key:prefix+'name',label:t.apiName,req:true},...shapeFields(v,prefix),{key:prefix+'required',label:t.required,type:'check',hint:t.requiredHint},{key:prefix+'nullable',label:t.nullable,type:'check',hint:t.nullableHint}];
export function interfaceFields(v,targets,item){
  const refs=targets.map(x=>[JSON.stringify(x.ref),`${x.displayName||x.id} · ${x.ref.kind==='object-interface'?t.title:t.type} · ${x.ref.version}`]);
  for(let i=0;i<Math.min(Number(v.links),8);i++){const raw=v[`l${i}_target`];if(raw&&!refs.some(([ref])=>ref===raw)){const r=JSON.parse(raw);refs.push([raw,`${r.id} · ${r.version}`]);}}
  return [{key:'id',label:t.apiName,req:true,validate:interfaceNameError,...(item?{lock:t.versionHint}:{})},{key:'displayName',label:t.name,req:true},{key:'description',label:t.description,type:'textarea'},
    counts('properties',t.propertyCount,16,v.properties),...Array.from({length:Math.min(16,Number(v.properties)||0)},(_,i)=>propertyFields(v,`p${i}_`,t.propertyHeading(i+1))).flat(),
    counts('links',t.linkCount,8,v.links),...Array.from({length:Math.min(8,Number(v.links)||0)},(_,i)=>[{type:'heading',label:t.link(i+1)},{key:`l${i}_name`,label:t.apiName,req:true},{key:`l${i}_target`,label:t.target,type:'select',options:[['',t.choose],...refs],req:true},{key:`l${i}_card`,label:t.cardinality,type:'select',options:[['many',t.many],['one',t.one]]},{key:`l${i}_required`,label:t.required,type:'check'}]).flat(),
    counts('actions',t.actionCount,8,v.actions),...Array.from({length:Math.min(8,Number(v.actions)||0)},(_,i)=>[{type:'heading',label:t.action(i+1)},{key:`a${i}_name`,label:t.apiName,req:true},{key:`a${i}_required`,label:t.required,type:'check'},counts(`a${i}_parameters`,t.parameterCount,8,v[`a${i}_parameters`]),...Array.from({length:Math.min(8,Number(v[`a${i}_parameters`])||0)},(_,j)=>propertyFields(v,`a${i}_p${j}_`,t.parameter(j+1))).flat()]).flat(),
  ];
}
export function readInterface(v){
  const property=(prefix)=>({column:readShape({...shapeValues(undefined,prefix),...v},String(v[prefix+'name']||'').trim(),!!v[prefix+'nullable'],prefix),required:!!v[prefix+'required']});
  const properties=Array.from({length:count(v,'properties',16)},(_,i)=>property(`p${i}_`));
  const links=Array.from({length:count(v,'links',8)},(_,i)=>({name:String(v[`l${i}_name`]||'').trim(),target:JSON.parse(v[`l${i}_target`]||'null'),cardinality:v[`l${i}_card`]||'many',required:!!v[`l${i}_required`]}));
  const actions=Array.from({length:count(v,'actions',8)},(_,i)=>({name:String(v[`a${i}_name`]||'').trim(),parameters:Array.from({length:count(v,`a${i}_parameters`,8)},(_,j)=>property(`a${i}_p${j}_`)),required:!!v[`a${i}_required`]}));
  unique(properties.map(p=>p.column.name));unique(links.map(l=>l.name));unique(actions.map(a=>a.name));for(const a of actions)unique(a.parameters.map(p=>p.column.name));
  if(links.some(l=>!l.target))throw Error(t.incompatible);
  const id=String(v.id).trim();
  if(interfaceNameError(id))throw Error(t.invalidInterfaceId);
  return {id,displayName:String(v.displayName).trim(),description:String(v.description||'').trim(),properties,links,actions};
}
export const compatibleProperty=(abstract,concrete)=>sameRichShape(abstract,concrete)&&(abstract.nullable||!concrete.nullable);
export function interfaceBinding(row,definition,types){
  const type=types.find(x=>x.id===row.object.typeId&&x.ref.version===row.implementation.version);
  return type?.raw.interfaceImplementations?.find(x=>x.interface.id===definition.ref.id&&x.interface.version===definition.ref.version);
}
export function implementationRequest(type,definition,v){
  const body=versionRequest(type.raw,metaOf(type.raw));if(!body)throw Error(t.noDerived);
  const properties={},links={},actions={};
  for(const [i,p] of definition.properties.entries()){const local=v[`p${i}`];if(local)properties[p.column.name]=local;else if(p.required)throw Error(t.incompatible);}
  for(const [i,l] of definition.links.entries()){const local=v[`l${i}`];if(local)links[l.name]=local;else if(l.required)throw Error(t.incompatible);}
  for(const [i,a] of definition.actions.entries()){
    const raw=v[`a${i}`];if(!raw){if(a.required)throw Error(t.incompatible);continue;}
    if(!v[`a${i}_receiver`])throw Error(t.incompatible);
    const parameters={};for(const [j,p] of a.parameters.entries()){const local=v[`a${i}_p${j}`];if(local)parameters[p.column.name]=local;else if(p.required)throw Error(t.incompatible);}
    actions[a.name]={definition:JSON.parse(raw),receiverParameter:v[`a${i}_receiver`],parameters};
  }
  const entry={interface:definition.ref,properties,links,actions};
  body.interfaceImplementations=[...(body.interfaceImplementations||[]).filter(x=>x.interface.id!==definition.ref.id),entry];return body;
}
