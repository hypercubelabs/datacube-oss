import {phrase} from '../core/i18n.js';
import {QUERY_PARAMETER as qp} from '../core/query-parameter-strings.js';
// Parameters of a saved SQL query: found in the text ({{name}} or :name), declared to the server as an InputContract with the
// default values (SavedQueryRequest.parameters + parameterDefaults) and sent as TypedValues when the query runs. Pure, so a test can validate them.
import {toTyped, fromTyped} from './typed-values.js';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const NO_PARAMETERS = 'sem_parametros';
// The kinds of the parameter widget and the contract type each one declares. Numbers are decimals (38 digits, 10 after the point).
export const PARAMETER_TYPES = Object.freeze(qp.types);
export const DECIMAL = Object.freeze({precision: 38, scale: 10});
export const contractTypeOf = widgetType => PARAMETER_TYPES.find(([name]) => name === widgetType)?.[1] ?? ({Text:'string',Number:'decimal','Date and Time':'timestamp'}[widgetType]??'string');
export const widgetTypeOf = contractType => PARAMETER_TYPES.find(([,type])=>type===contractType)?.[0]??(contractType==='double'?'Number':contractType==='boolean'?'Boolean':'String');

function skipQuoted(sql, at, quote) { let i = at + 1; while (i < sql.length) { if (sql[i] === quote) { if (sql[i + 1] === quote) { i += 2; continue; } return i + 1; } i += 1; } return sql.length; }
function skipBlockComment(sql, at) { let i = at + 2, depth = 1; while (i < sql.length) { if (sql[i] === '/' && sql[i + 1] === '*') { depth += 1; i += 2; continue; } if (sql[i] === '*' && sql[i + 1] === '/') { depth -= 1; i += 2; if (!depth) return i; continue; } i += 1; } return sql.length; }
const nameAt = (sql, at) => /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(at))?.[0] ?? null;
// Names the server will bind, in order of first use; the same scan as the server (quotes, comments and :: casts are skipped).
export function scanParameters(sql) {
  const names = [], seen = new Set(), text = String(sql ?? '');
  const add = name => { if (name && IDENTIFIER.test(name) && !seen.has(name)) { seen.add(name); names.push(name); } };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"') { i = skipQuoted(text, i, c); continue; }
    if (c === '-' && text[i + 1] === '-') { const end = text.indexOf('\n', i + 2); i = end < 0 ? text.length : end; continue; }
    if (c === '/' && text[i + 1] === '*') { i = skipBlockComment(text, i); continue; }
    if (c === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]{0,63})?\$/.exec(text.slice(i))?.[0];
      if (tag) { const end = text.indexOf(tag, i + tag.length); i = end < 0 ? text.length : end + tag.length; continue; }
      const name = nameAt(text, i + 1); add(name); i += 1 + (name?.length ?? 0); continue;
    }
    if (c === '{' && text[i + 1] === '{') { const end = text.indexOf('}}', i + 2); if (end < 0) break; add(text.slice(i + 2, end)); i = end + 2; continue; }
    if (c === ':') { if (text[i + 1] === ':') { i += 2; continue; } const name = nameAt(text, i + 1); if (name) { add(name); i += 1 + name.length; continue; } }
    i += 1;
  }
  return names;
}

// Widget list of the editor kept in step with the text: one entry per name, existing entries keep their type and value.
export function syncParameters(sql, entries, newId) {
  const names = scanParameters(sql), current = Array.isArray(entries) ? entries : [];
  const next = names.map(name => current.find(entry => entry.name === name) ?? {id: newId(), name, title: name, type: 'String', value: ''});
  const same = next.length === current.length && next.every((entry, i) => entry === current[i]);
  return {entries: next, changed: !same};
}

export const columnOf = entry => {
  const type = contractTypeOf(entry.type);
  if(entry.column&&(entry.column.type===type||entry.type==='Number'&&['integer','decimal','double'].includes(entry.column.type)||entry.type==='Boolean'&&entry.column.type==='boolean'))return {...entry.column,name:entry.name};
  return {name: entry.name, type, nullable: true, ...(type === 'decimal' ? DECIMAL : {}), ...(type === 'timestamp' ? {timezone: 'UTC'} : {})};
};
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
export async function digestOf(value) {
  const bytes = new TextEncoder().encode(canonical(value));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function timestampValue(entry,column){
 const text=String(entry.value??'').trim(),match=/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(text);
 if(!match||Number(match[2])>23||Number(match[3])>59||Number(match[4]??0)>59)throw new Error(phrase('Enter a date and time.'));
 toTyped('date',match[1]);const value=`${match[1]}T${match[2]}:${match[3]}:${match[4]??'00'}${match[5]??''}${match[6]??'Z'}`;if(!Number.isFinite(Date.parse(value)))throw new Error(phrase('Enter a date and time.'));
 if(entry.timestampOriginal&&text===entry.timestampText&&entry.timestampOriginal.timezone===column.timezone)return structuredClone(entry.timestampOriginal);
 return {type:'timestamp',value,timezone:column.timezone??'UTC'};
}
function timestampText(value){const fraction=/\.([0-9]+)/.exec(value)?.[0]??'';const at=new Date(value);return Number.isFinite(at.getTime())?at.toISOString().slice(0,19).replace('T',' ')+fraction:String(value);}
// The text of an entry as a TypedValue of the contract type; empty values of Number, Date and Date and Time are refused.
export function valueOf(entry, column=columnOf(entry)) {
  const type = column.type, text = entry.value ?? '';
  if (type !== 'string' && !String(text).trim()) throw new Error(phrase`Enter a value for parameter ${entry.name}.`);
  let typed;
  try { typed = type==='timestamp'?timestampValue(entry,column):toTyped(type, text); } catch (error) { throw new Error(phrase`Parameter ${entry.name}: ${error.message}`); }
  if(type==='timestamp')typed={...typed,timezone:column.timezone??'UTC'};
  if (type === 'decimal') {
    const [whole, fraction = ''] = typed.value.replace('-', '').split('.');
    const precision=column.precision??DECIMAL.precision,scale=column.scale??DECIMAL.scale;
    if (whole.replace(/^0+/,'').length > precision-scale || fraction.length > scale) throw new Error(qp.digits(entry.name,precision,scale));
  }
  return typed;
}
// {parameters, parameterDefaults} of a SavedQueryRequest. Without names, `parameters` is null (the server declares "no parameters").
export async function saveFields(sql, entries) {
  const names = scanParameters(sql), list = names.map(name => (entries ?? []).find(entry => entry.name === name) ?? {name, type: 'String', value: ''});
  if (!list.length) return {parameters: null, parameterDefaults: undefined};
  const schema = {columns: list.map(columnOf), schemaVersion: 'v1'};
  const defaults = {};
  for (const entry of list) if (String(entry.value ?? '').trim() || contractTypeOf(entry.type) === 'string' && entry.value) Object.defineProperty(defaults,entry.name,{value:valueOf(entry),enumerable:true,configurable:true,writable:true});
  const labels=Object.fromEntries(list.filter(e=>e.title&&e.title!==e.name).map(e=>[e.name,e.title]));
  return {parameters: {schema, schemaDigest: await digestOf(schema)}, parameterDefaults: Object.keys(defaults).length ? defaults : undefined,...(Object.keys(labels).length?{parameterLabels:labels}:{})};
}
// ParameterValues for a run: exactly the parameters the saved version declares, typed by the saved contract.
export function runValues(declared, entries) {
  const out = {};
  for (const column of declared ?? []) {
    if (column.name === NO_PARAMETERS) continue;
    const entry = (entries ?? []).find(item => item.name === column.name);
    if (!entry) throw new Error(phrase`Enter a value for parameter ${column.name}.`);
    Object.defineProperty(out,column.name,{value:valueOf(entry,column),enumerable:true,configurable:true,writable:true});
  }
  return out;
}
// Entries of the widget list from a saved query (its declared columns and defaults).
export function entriesFromSaved(saved, newId) {
  const columns = (saved?.parameters?.schema?.columns ?? []).filter(column => column.name !== NO_PARAMETERS);
  return columns.map(column => {const initial=Object.hasOwn(saved.parameterDefaults??{},column.name)?saved.parameterDefaults[column.name]:undefined,label=Object.hasOwn(saved.parameterLabels??{},column.name)?saved.parameterLabels[column.name]:undefined,value=initial?.type==='timestamp'?timestampText(initial.value):fromTyped(initial);return {id:newId(),name:column.name,title:typeof label==='string'?label:column.name,type:widgetTypeOf(column.type),column:structuredClone(column),value,...(initial?.type==='timestamp'?{timestampOriginal:structuredClone(initial),timestampText:value}:{})};});
}
