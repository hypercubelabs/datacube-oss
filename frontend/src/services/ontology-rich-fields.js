// Property configuration shared by Ontology Manager and Actions. No persistence.
import {RICH as t} from '../core/ontology-rich-strings.js';

export const SCALAR_TYPES = Object.freeze(['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp']);
export const RICH_TYPES = Object.freeze([...SCALAR_TYPES, 'geometry', 'struct', 'array', 'media', 'attachment']);
export const richLabel = type => ({geometry: t.geometry, struct: t.struct, array: t.array, media: t.media, attachment: t.attachment})[type] || type.charAt(0).toUpperCase() + type.slice(1);
export const isRich = type => ['struct', 'array', 'geometry', 'media', 'attachment'].includes(type);
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
export const sameRichShape=(a,b)=>{if(!a||!b)return false;const shape=column=>{const {name,nullable,...rest}=column;return rest;};return JSON.stringify(canonical(shape(a)))===JSON.stringify(canonical(shape(b)));};
const selector = (key, label, options) => ({key, label, type: 'select', options});
const validName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export function shapeValues(column = {type: 'string'}, prefix = '') {
  const effective=column.type==='array'?column.elementType:column;
  const values = {[prefix + 'base']: column.type, [prefix + 'precision']: effective?.precision ?? 18, [prefix + 'scale']: effective?.scale ?? 2, [prefix + 'crs']: effective?.crs ?? 'EPSG:4326',[prefix+'timezone']:effective?.timezone||'UTC'};
  values[prefix+'allowedVolumeIds']=column.allowedVolumeIds||[];
  const structure = column.type === 'array' ? column.elementType : column;
  values[prefix + 'element'] = column.elementType?.type ?? 'string';
  values[prefix + 'fieldCount'] = String(structure?.fields?.length || 1);
  for (let i = 0; i < 16; i++) {
    const field = structure?.fields?.[i];
    values[`${prefix}field${i}`] = field?.name || '';
    values[`${prefix}fieldType${i}`] = field?.type?.type || 'string';
    values[`${prefix}fieldNullable${i}`] = field?.nullable ?? true;
    values[`${prefix}field${i}precision`]=field?.type?.precision??18;
    values[`${prefix}field${i}scale`]=field?.type?.scale??2;
    values[`${prefix}field${i}timezone`]=field?.type?.timezone||'UTC';
    values[`${prefix}field${i}crs`]=field?.type?.crs||'EPSG:4326';
  }
  return values;
}

export function shapeFields(values, prefix = '', {includeBase = true} = {}) {
  const get = key => values[prefix + key], fields = [];
  if (includeBase) fields.push(selector(prefix + 'base', t.baseType, RICH_TYPES.map(type => [type, richLabel(type)])));
  let type = get('base');
  if (type === 'array') { fields.push(selector(prefix + 'element', t.elementType, [...SCALAR_TYPES, 'geometry', 'struct'].map(type => [type, richLabel(type)]))); type = get('element') || 'string'; }
  if (type === 'decimal') fields.push({key: prefix + 'precision', label: t.precision, type: 'number', req: true}, {key: prefix + 'scale', label: t.scale, type: 'number', req: true});
  if (type === 'geometry') fields.push({key:prefix+'crs',label:t.crs,req:true});
  if(type==='timestamp')fields.push({key:prefix+'timezone',label:t.timezone,req:true});
  if (type === 'struct') {
    fields.push(selector(prefix + 'fieldCount', t.fieldCount, [...Array.from({length: 16}, (_, i) => String(i + 1)),...(Number(get('fieldCount'))>16?[String(get('fieldCount'))]:[])]));
    for (let i = 0; i < Math.min(16, Number(get('fieldCount')) || 1); i++) fields.push(
      {key: `${prefix}field${i}`, label: t.fieldName(i + 1), req: true},
      selector(`${prefix}fieldType${i}`, t.fieldType(i + 1), [...SCALAR_TYPES,'geometry'].map(type => [type, richLabel(type)])),
      {key: `${prefix}fieldNullable${i}`, type: 'check', text: t.fieldNullable(i + 1)},
      ...(get(`fieldType${i}`)==='decimal'?[{key:`${prefix}field${i}precision`,label:t.precision,type:'number',req:true},{key:`${prefix}field${i}scale`,label:t.scale,type:'number',req:true}]:[]),
      ...(get(`fieldType${i}`)==='timestamp'?[{key:`${prefix}field${i}timezone`,label:t.timezone,req:true}]:[]),
      ...(get(`fieldType${i}`)==='geometry'?[{key:`${prefix}field${i}crs`,label:t.crs,req:true}]:[]),
    );
  }
  return fields;
}

const scalar = (type, values, prefix) => ({type, ...(type === 'decimal' ? {precision: Number(values[prefix + 'precision'] ?? 18), scale: Number(values[prefix + 'scale'] ?? 2)} : {}), ...(type === 'timestamp' ? {timezone: values[prefix+'timezone']||'UTC'} : {}), ...(type === 'geometry' ? {crs: values[prefix + 'crs'] || 'EPSG:4326'} : {})});
export function readShape(values, name, nullable = true, prefix = '') {
  const get = key => values[prefix + key], type = get('base');
  if (!RICH_TYPES.includes(type)) throw new Error(t.invalidShape);
  const structure = () => {
    if(Number(get('fieldCount'))>16)throw new Error(t.tooManyFields);
    const fields = [], names = new Set();
    for (let i = 0; i < Math.min(16, Number(get('fieldCount')) || 1); i++) {
      const fieldName = String(get(`field${i}`) || '').trim(), fieldType = get(`fieldType${i}`) || 'string';
      if (!validName.test(fieldName)) throw new Error(t.invalidName);
      if (names.has(fieldName)) throw new Error(t.duplicateField);
      names.add(fieldName);
      fields.push({name: fieldName, type: scalar(fieldType, values, `${prefix}field${i}`), nullable: !!get(`fieldNullable${i}`)});
    }
    return {type: 'struct', fields};
  };
  const shape = type === 'struct' ? structure() : type === 'array' ? {type, elementType: get('element') === 'struct' ? structure() : scalar(get('element') || 'string', values, prefix)} : scalar(type, values, prefix);
  return {name, ...shape, nullable, ...(['media', 'attachment'].includes(type) ? {allowedVolumeIds: get('allowedVolumeIds')||[]} : {})};
}
