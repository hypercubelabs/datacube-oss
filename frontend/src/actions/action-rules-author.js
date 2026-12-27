import {ACTION_VALUE as av} from '../core/action-value-strings.js';
// DAT-112: edition of a volatile copy; publish uses only POST version of DAT-108.
import {realState} from '../services/dx-real.js';
import {actionsApi} from '../services/actions-api.js';
import {parametersFor, definitionError, rulesDefinitionBody, conditionError, OPERATORS, RULE_NAMES, actionWritableProperties, OPTION_TYPES, optionText, sameOption, optionIndex, optionValue, visibilityControls, isInterfaceParameter, interfaceMapping, parameterTypes, inlineEditing, writebackTypes} from '../services/action-rules.js';
import {loadWritebackStatus, writebackState} from '../services/ontology-sources-api.js';
import {workspaceApi} from '../services/workspace-api.js';
import {richDefinitions, loadRichDefinitions} from '../services/ontology-rich-api.js';
import {interfaceApi, interfaceState, loadInterfaceList} from '../services/ontology-interfaces-api.js';
import {phrase, t as tr} from '../core/i18n.js';
import {PARAMETER_TYPES, typedValue} from '../services/actions-bodies.js';
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {openForm, openConfirm, openInfo, closeDialog} from './dx-dialog.js';
import {esc} from '../core/utils.js';
import {reloadDefinitions,AQA} from './action-queue.js';
import {toast} from '../ui/toast.js';
import {AFX} from '../core/action-function-strings.js';
import {functionApi} from '../services/ontology-functions.js';
import {notificationsApi} from '../services/notifications-api.js';
import {RICH} from '../core/ontology-rich-strings.js';
import {actionApiName,parameterApiName,parameterLabel} from '../services/action-labels.js';
import {ACTION_ID,PARAMETER_NAME,LIMITS} from '../services/actions-bodies.js';
import {shapeValues,shapeFields,readShape,isRich} from '../services/ontology-rich-fields.js';
import {richInputValues,richValueFields,readRichValue,loadMediaFiles} from '../services/ontology-rich-values.js';
import {actionTypeHref} from '../services/ontology-action-links.js';

let draft;
// Deadlines in seconds in the contract; on screen, in the largest unit dividing the value (7 days, not 604800 seconds).
const UNITS = Object.freeze({days: 86400, hours: 3600, minutes: 60, seconds: 1});
const unitOptions = () => Object.keys(UNITS).map(u => [u, tr('actionRules.unit' + u[0].toUpperCase() + u.slice(1))]);
export const durationParts = seconds => { const s = Number(seconds) || 0; const unit = Object.keys(UNITS).find(u => s >= UNITS[u] && s % UNITS[u] === 0) || 'seconds'; return {value: s / UNITS[unit], unit}; };
export const durationText = seconds => { const {value, unit} = durationParts(seconds); return tr('actionRules.duration.' + unit, {count: value}); };
const wizardTabs = ['overview', 'rules', 'form', 'criteria', 'location'];
const fresh = d => ({id: d?.id || '', version: d?.version, actionId: d?.id || '', displayName: d?.displayName || '', parameters: structuredClone(d?.parameters || []), rules: structuredClone(d?.rules || []), submissionCriteria: structuredClone(d?.submissionCriteria || []), effects: structuredClone(d?.effects || []), sections: structuredClone(d?.sections || []), writeback: d?.writeback === true, inlineEdits: d?.inlineEdits === true, separationOfDuties: d?.separationOfDuties || false, proposalTtlSeconds: d?.proposalTtlSeconds || LIMITS.proposalTtl.def, approvalTtlSeconds: d?.approvalTtlSeconds || LIMITS.approvalTtl.def, timeoutSeconds: d?.timeoutSeconds || 30, tab: 'overview', dirty: !d, wizard: !d, step: 0, error: '', busy: false});
export function actionDraft(definition) {
  if (!draft || draft.id !== (definition?.id || '') || draft.version !== definition?.version) draft = fresh(definition);
  return draft;
}
export function clearActionDraft(id) { if (id === undefined || draft?.id === id) draft = undefined; }
const current = () => draft && S.ui.route === 'actions' && (S.ui.params?.draft || S.ui.params?.a === draft.id) ? draft : null;
const change = fn => { const d = current(); if (!d || d.busy) return; fn(d); d.dirty = true; d.error = ''; render(); };
const type = id => realState.types.find(t => t.id === id);
const typeOptions = () => realState.types.map(t => [t.id, t.displayName || t.id]);
// Actions on interfaces (like in Palantir Foundry): the parameter receives objects of any kind that implements the interface in the fixed version.
// The interface read (list or fixed version) gives the properties of the rules; each type connects the interface property to its own.
const faces = new Map(), faceKey = p => `${p.interfaceId}@${p.interfaceVersion}`;
const faceOf = p => isInterfaceParameter(p) ? faces.get(faceKey(p)) || interfaceState.items.find(i => i.ref.id === p.interfaceId && i.ref.version === p.interfaceVersion) : undefined;
export const draftInterfaces = d => (d?.parameters || []).filter(isInterfaceParameter).map(faceOf).filter(Boolean);
async function loadFaces(d) {
  if (interfaceState.status !== 'ready') await loadInterfaceList();
  await Promise.allSettled(d.parameters.filter(p => isInterfaceParameter(p) && !faceOf(p)).map(async p => faces.set(faceKey(p), await interfaceApi.get(p.interfaceId, p.interfaceVersion))));
}
const interfaceOptions = () => interfaceState.items.filter(i => !i.archived).map(i => [i.ref.id, i.displayName || i.ref.id]);
const latestFace = id => interfaceState.items.find(i => i.ref.id === id);
const implementers = p => parameterTypes(p, {}, realState.types).map(id => type(id)).filter(Boolean);
const implementersHint = p => { const ts = implementers(p); return ts.length ? tr('actionRules.interfaceImplementers', {types: ts.map(t => t.displayName || t.id).join(', ')}) : tr('actionRules.interfaceNoImplementers'); };
// Columns that a source "object property" can read: those of the interface or those of the type.
const columnsOf = p => isInterfaceParameter(p) ? (faceOf(p)?.properties || []).map(x => x.column) : type(p?.typeId)?.properties || [];
const objects = d => d.parameters.filter(p => p.kind !== 'value');
// Parameters in dialog lists by display name (the value continues the API name).
const options = ps => ps.map(p => [p.name, parameterLabel(p)]);
const pick = (v, key, values) => { if (!values.some(o => (Array.isArray(o) ? o[0] : o) === v[key])) v[key] = (Array.isArray(values[0]) ? values[0][0] : values[0]) || ''; };
const select = (key, label, values, extra = {}) => ({key, label, type: 'select', options: values, ...extra});
const sourceValues = (s, prefix = '') => ({[prefix + 'source']: s?.parameter ? s.property ? 'property' : 'parameter' : s?.user ? 'user' : s?.static?.type==='null'?'clear':'static', [prefix + 'parameter']: s?.parameter || '', [prefix + 'property']: s?.property || '', [prefix + 'user']: s?.user || 'id', [prefix + 'value']: s?.static?.value ?? '', [prefix + 'valueType']: s?.static?.type || 'string'});
function sourceFields(d, v, prefix = '', {column, defaults = false, before = d.parameters.length, list = false} = {}) {
  const key = x => prefix + x;
  const kinds = defaults ? [['static', phrase('Static value')], ['property', phrase('Property of an earlier object')]] : [['parameter', phrase('Parameter')], ['property', phrase('Property of an object')], ['static', phrase('Static value')], ['user', phrase('Current user')]];
  if(column?.nullable===true)kinds.push(['clear',av.clear]);
  pick(v, key('source'), kinds);
  const fields = [select(key('source'), phrase('Value from'), kinds)];
  if(v[key('source')]==='clear')return fields;
  if (v[key('source')] === 'parameter' || v[key('source')] === 'property') {
    const ps = d.parameters.filter((p, i) => defaults ? i < before && p.kind === 'object' : v[key('source')] === 'property' ? (list ? p.kind !== 'value' : p.kind === 'object') : (list || p.kind !== 'objectList'));
    const choices = column && v[key('source')] === 'parameter' ? parametersFor(ps, column) : options(ps);
    pick(v, key('parameter'), choices);
    fields.push(select(key('parameter'), phrase('Parameter'), choices, {req: true, ...(choices.length ? {} : {hint: tr('actionRules.noParameterOfType')})}));
    if (v[key('source')] === 'property') {
      const p = ps.find(p => p.name === v[key('parameter')]), columns = columnsOf(p).filter(c => !column || c.type === column.type);
      const opts = columns.map(c => [c.name, c.displayName || c.name]); pick(v, key('property'), opts);
      fields.push(select(key('property'), phrase('Object property'), opts, {req: true}));
    }
  } else if (v[key('source')] === 'user') fields.push(select(key('user'), phrase('Current user'), list ? [['id', 'ID'], ['groups', phrase('Groups')]] : [['id', 'ID']]));
  else {
    if (!column) fields.push(select(key('valueType'), phrase('Value type'), PARAMETER_TYPES));
    const t = column?.type || v[key('valueType')];
    if (column && isRich(t)) {
      const signature=JSON.stringify(column);
      if(v[key('richShape')]!==signature){Object.assign(v,richInputValues(column,{type:t,value:v[key('value')]},key('rich_')));v[key('richShape')]=signature;}
      return [...fields,...richValueFields(column,v,key('rich_'))];
    }
    if(t==='boolean')pick(v,key('value'),[['true',phrase('True')],['false',phrase('False')]]);
    fields.push(t === 'boolean' ? select(key('value'), phrase('Value'), [['true', phrase('True')], ['false', phrase('False')]]) : {key: key('value'), label: phrase('Value'), req: true, type: t === 'date' ? 'date' : t === 'timestamp' ? 'datetime-local' : 'text'});
  }
  fields.push({key: key('time'), label: phrase('Current time'), lock: phrase('The DAT-108 contract has no current-time source.')});
  return fields;
}
function readSource(v, prefix = '', column) {
  const get = k => v[prefix + k];
  if(get('source')==='clear'){if(column?.nullable!==true)throw new Error(av.notNullable);return {static:{type:'null',value:null}};}
  if (get('source') === 'parameter') return {parameter: get('parameter')};
  if (get('source') === 'property') return {parameter: get('parameter'), property: get('property')};
  if (get('source') === 'user') return {user: get('user')};
  if(column&&isRich(column.type))return {static:readRichValue(column,v,prefix+'rich_')};
  const result = typedValue({...column, type: column?.type || get('valueType'), nullable: false}, get('value'), 'UTC');
  if (result.error || !result.value) throw new Error(result.error || phrase('Enter a value.'));
  return {static: result.value};
}
function sourceDialog(title, source, column, save) {
  const d = current(); if (!d) return;
  openForm({title, wide: true, vals: sourceValues(source), fields: v => sourceFields(d, v, '', {column}), run(v) { try { const s = readSource(v, '', column); change(() => save(s)); } catch (e) { return e.message; } }});
}

// Free display name (with space and accent) and API name technical, as in Foundry. The empty API name exits the display name; published, does not change.
const nameFields = d => [{key: 'displayName', label: tr('actionRules.displayName'), req: true, hint: tr('actionRules.displayNameHint')}, {key: 'name', label: tr('actionRules.apiName'), hint: tr('actionRules.apiNameHint'), lock: d.id ? tr('actionRules.apiNameFixed') : ''}];
function readNames(v, fixed = '') {
  const displayName = String(v.displayName || '').trim(), actionId = fixed || String(v.name || '').trim() || actionApiName(displayName);
  if (displayName.length > 256) return {error: tr('actionRules.displayNameTooLong')};
  if (!ACTION_ID.test(actionId)) return {error: tr('actionRules.apiNameInvalid')};
  return {displayName, actionId};
}
async function setupAction() {
  const d=current();if(!d?.wizard)return;
  if(interfaceState.status!=='ready')await loadInterfaceList();
  openForm({title:phrase('Action'),wide:true,vals:{displayName:d.displayName,name:d.actionId,kind:'object',operation:'modifyObject',typeId:realState.types[0]?.id||'',interfaceId:interfaceOptions()[0]?.[0]||'',relation:'',many:true},fields:v=>{
    // Interface: Modify and Delete, such as the Foundry interface rules; Create and links ask for a concrete type.
    const ops=Object.entries(RULE_NAMES).filter(([key])=>v.kind==='link'?key.endsWith('Link'):v.kind==='interface'?['modifyObject','deleteObject'].includes(key):!key.endsWith('Link'));pick(v,'operation',ops);
    const t=type(v.typeId),links=(t?.relations||[]).filter(l=>!t.properties.some(p=>p.name===l.name));pick(v,'relation',links.map(l=>[l.name,l.displayName||l.name]));
    const face=latestFace(v.interfaceId);
    const target=v.kind==='interface'?[select('interfaceId',tr('actionRules.interface'),interfaceOptions(),{req:true,hint:face?implementersHint({interfaceId:face.ref.id,interfaceVersion:face.ref.version}):interfaceState.status==='error'?interfaceState.error:tr('actionRules.interfaceNone')})]:[select('typeId',v.kind==='link'?phrase('From object type'):phrase('Object type'),typeOptions(),{req:true})];
    return [...nameFields(d),select('kind',phrase('Kind'),[['object',phrase('Object')],['link',phrase('Link')],['interface',tr('actionRules.interface')]]),select('operation',phrase('Operation'),ops),...target,...(v.kind==='link'?[select('relation',phrase('Manual link'),links.map(l=>[l.name,l.displayName||l.name]),{req:true})]:[]),...(v.operation!=='createObject'?[{key:'many',type:'check',text:phrase('Accept a list of objects')}]:[])];
  },label:phrase('Configure mapping'),run(v){
    const names=readNames(v);if(names.error)return names.error;
    const unique=base=>{let name=base,n=1;while(d.parameters.some(p=>p.name===name))name=base+n++;return name;};
    if(v.kind==='interface'){
      const face=latestFace(v.interfaceId);if(!face)return tr('actionRules.interfaceChoose');
      const target=unique('target'),made={name:target,displayName:face.displayName||face.ref.id,kind:v.many?'objectList':'object',interfaceId:face.ref.id,interfaceVersion:face.ref.version,required:true};
      if(!implementers(made).length)return tr('actionRules.interfaceNoImplementers');
      faces.set(faceKey(made),face);
      change(x=>{x.displayName=names.displayName;x.actionId=names.actionId;x.parameters.push(made);x.rules.push({kind:v.operation,target,...(v.operation==='modifyObject'?{properties:{}}:{})});x.step=1;x.tab=wizardTabs[x.step];});
      return;
    }
    const t=type(v.typeId);if(!t)return phrase('Choose an object type.');
    const ps=[];let rule;
    if(v.operation==='createObject'){
      const pk=t.properties.find(p=>p.name===t.identifier);if(!pk||!['string','integer'].includes(pk.type))return phrase('The primary key must be text or an integer.');
      const name=unique('id');ps.push({name,displayName:pk.displayName||pk.name,kind:'value',column:{name,type:pk.type,nullable:false},required:true});rule={kind:'createObject',typeId:t.id,primaryKey:{parameter:name},properties:{},links:[]};
    }else if(v.kind==='link'){
      const relation=t.relations.find(l=>l.name===v.relation);if(!relation)return phrase('Choose a manual link.');
      const source=unique('source'),target=unique('target');ps.push({name:source,displayName:t.displayName||t.id,kind:'object',typeId:t.id,required:true},{name:target,displayName:type(relation.target)?.displayName||relation.target,kind:v.many?'objectList':'object',typeId:relation.target,required:true});rule={kind:v.operation,source,target,relation:relation.name};
    }else{
      const target=unique('target');ps.push({name:target,displayName:t.displayName||t.id,kind:v.many?'objectList':'object',typeId:t.id,required:true});rule={kind:v.operation,target,...(v.operation==='modifyObject'?{properties:{}}:{})};
    }
    change(x=>{x.displayName=names.displayName;x.actionId=names.actionId;x.parameters.push(...ps);x.rules.push(rule);x.step=1;x.tab=wizardTabs[x.step];});
  }});
}

const safeColumn=v=>{try{return readShape(v,v.name||'value',!v.required);}catch{return {type:'string',nullable:true};}};
// Property that receives this direct parameter in a rule (Modify/Create) and has value type with allowed values: as in Foundry, the list
// of options of the parameter is already born with these values (the author confirms or chooses "Any value").
async function valueTypeOptions(d, p) {
  if (p?.kind !== 'value' || p.allowedValues?.length || !OPTION_TYPES.includes(p.column?.type)) return null;
  const targets = [];
  for (const r of d.rules) {
    const typeId = r.kind === 'createObject' ? r.typeId : r.kind === 'modifyObject' ? d.parameters.find(x => x.name === r.target)?.typeId : '';
    for (const [name, src] of Object.entries(r.properties || {})) if (src?.parameter === p.name && !src.property) { const prop = type(typeId)?.properties.find(x => x.name === name); if (prop?.valueType) targets.push(prop); }
  }
  if (!targets.length) return null;
  if (richDefinitions.status !== 'ready') await loadRichDefinitions();
  for (const prop of targets) {
    const ref = prop.valueType, def = richDefinitions.values.find(x => x.ref.id === ref.id && x.ref.version === ref.version), values = def?.constraints?.allowedValues;
    if (values?.length && values.length <= 100 && values.every(x => x.type === p.column.type)) return {property: prop.displayName || prop.name, values};
  }
  return null;
}
function readOptions(v, column, known) {
  const lines = String(v.options || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean), list = [];
  if (!lines.length) return {error: tr('actionRules.optionsEmpty')};
  if (lines.length > 100) return {error: tr('actionRules.optionsTooMany')};
  for (const line of lines) {
    // Value that was already on the list (or came from value type) goes back exactly as it was: same spindle, same scale.
    const same = known.find(x => x.type === column.type && optionText(x) === line), r = same ? {value: structuredClone(same)} : typedValue({...column, nullable: false}, line, 'UTC');
    if (r.error || !r.value) return {error: tr('actionRules.optionInvalid', {value: line, error: r.error || phrase('Required')})};
    if (list.some(x => sameOption(x, r.value))) return {error: tr('actionRules.optionsRepeated')};
    list.push(r.value);
  }
  return {list};
}
// "Show when": the value of the condition as the dialog edits it (position in the list of options, true/false or text).
const showValueText = (c, value) => !c || !value ? '' : c.allowedValues?.length ? optionIndex(c, value) : c.column.type === 'boolean' ? String(value.value) : optionText(value);
function readShowWhen(v, controls, previous) {
  if (!v.visibleParam) return {};
  const c = controls.find(x => x.name === v.visibleParam); if (!c) return {error: tr('actionRules.showWhenNoControl')};
  const text = String(v.visibleValue ?? '').trim(), kept = previous?.parameter === c.name && showValueText(c, previous.value) === text ? previous.value : null;
  const r = kept ? {value: structuredClone(kept)} : c.allowedValues?.length ? {value: optionValue(c, text)} : text ? typedValue({...c.column, nullable: false}, text, 'UTC') : {error: phrase('Required')};
  if (r.error || !r.value) return {error: `${tr('actionRules.showValue')}: ${r.error || phrase('Required')}`};
  return {visibleWhen: {parameter: c.name, operator: v.visibleOperator === 'is not' ? 'is not' : 'is', value: r.value}};
}
function showWhenFields(v, controls) {
  const c = controls.find(x => x.name === v.visibleParam), none = ['', '—'];
  return [select('visibleParam', tr('actionRules.showWhen'), [['', tr('actionRules.showAlways')], ...controls.map(x => [x.name, x.displayName || x.name])], {hint: controls.length ? tr('actionRules.showWhenHint') : tr('actionRules.showWhenNoControl')}),
    ...(c ? [select('visibleOperator', tr('actionRules.showOperator'), [['is', 'is'], ['is not', 'is not']]),
      c.allowedValues?.length ? select('visibleValue', tr('actionRules.showValue'), [none, ...c.allowedValues.map((o, i) => [String(i), optionText(o)])], {req: true})
        : c.column.type === 'boolean' ? select('visibleValue', tr('actionRules.showValue'), [none, ['true', phrase('True')], ['false', phrase('False')]], {req: true})
          : {key: 'visibleValue', label: tr('actionRules.showValue'), req: true, type: c.column.type === 'date' ? 'date' : 'text', hint: c.column.type}] : [])];
}
async function parameterDialog(index) {
  const d = current(); if (!d) return; const p = d.parameters[index];
  const controls = visibilityControls(d.parameters, p ? index : d.parameters.length), control = controls.find(x => x.name === p?.visibleWhen?.parameter);
  await loadMediaFiles(); await loadFaces(d);
  const inherited = await valueTypeOptions(d, p).catch(() => null), listed = p?.allowedValues || inherited?.values || [];
  const vals = {displayName: p?.displayName || p?.name || '', name: p?.name || '', kind: p?.kind || 'value', of: isInterfaceParameter(p) ? 'interface' : 'type', typeId: p?.typeId || realState.types[0]?.id || '', interfaceId: p?.interfaceId || interfaceOptions()[0]?.[0] || '', valueType: p?.column?.type || 'string', required: p?.required ?? true, defaultOn: !!p?.default, ...sourceValues(p?.default), ...shapeValues(p?.column), optionsMode: listed.length ? 'list' : 'any', options: listed.map(optionText).join('\n'), visibleParam: control?.name || '', visibleOperator: p?.visibleWhen?.operator || 'is', visibleValue: showValueText(control, p?.visibleWhen?.value), section: d.sections.find(x => x.parameters.includes(p?.name))?.id || ''};
  // Same interface: the fixed version is left; another interface: the current version of it.
  const versionOf = id => id === p?.interfaceId ? p.interfaceVersion : latestFace(id)?.ref.version;
  openForm({title: p ? phrase('Edit parameter') : phrase('Add parameter'), wide: true, vals, fields: v => [
    {key: 'displayName', label: tr('actionRules.displayName'), req: true}, {key: 'name', label: tr('actionRules.apiName'), hint: tr('actionRules.parameterApiNameHint')}, select('kind', phrase('Kind'), [['object', phrase('Object')], ['objectList', phrase('List of objects')], ['value', phrase('Value')]]),
    ...(v.kind === 'value' ? shapeFields(v) : [select('of', tr('actionRules.objectsOf'), [['type', phrase('Object type')], ['interface', tr('actionRules.interface')]]),
      v.of === 'interface' ? select('interfaceId', tr('actionRules.interface'), [...new Map([...(p?.interfaceId ? [[p.interfaceId, faceOf(p)?.displayName || p.interfaceId]] : []), ...interfaceOptions()])], {req: true, hint: v.interfaceId ? implementersHint({interfaceId: v.interfaceId, interfaceVersion: versionOf(v.interfaceId)}) : tr('actionRules.interfaceNone')}) : select('typeId', phrase('Object type'), typeOptions(), {req: true})]),
    {key: 'required', type: 'check', text: phrase('Required')},
    ...(v.kind === 'value' ? [{key: 'defaultOn', type: 'check', text: phrase('Default value')}, ...(v.defaultOn ? sourceFields(d, v, '', {column: safeColumn(v), defaults: true, before: p ? index : d.parameters.length}) : [])] : []),
    ...(d.sections.length ? [select('section', tr('actionRules.section'), [['', tr('actionRules.sectionNone')], ...d.sections.map(x => [x.id, x.displayName])], {hint: tr('actionRules.sectionHint')})] : []), ...showWhenFields(v, controls),
    ...(v.kind === 'value' && OPTION_TYPES.includes(v.base) ? [select('optionsMode', tr('actionRules.options'), [['any', tr('actionRules.optionsAny')], ['list', tr('actionRules.optionsListed')]], inherited ? {hint: tr('actionRules.optionsFromValueType', {property: inherited.property})} : {}), ...(v.optionsMode === 'list' ? [{key: 'options', label: tr('actionRules.optionsValues'), type: 'textarea', req: true, hint: tr('actionRules.optionsHint')}] : [])] : []),
  ], run(v) {
    const displayName = String(v.displayName || '').trim(), taken = n => d.parameters.some((p, i) => i !== index && p.name === n);
    if (displayName.length > 256) return tr('actionRules.displayNameTooLong');
    let name = String(v.name || '').trim();
    if (!name) { const base = parameterApiName(displayName) || 'parameter'; name = base; for (let n = 2; taken(name); n++) name = base + n; }
    if (!PARAMETER_NAME.test(name) || taken(name)) return tr('actionRules.parameterApiNameInvalid');
    let column;try{if(v.kind==='value')column=readShape(v,name,!v.required);}catch(error){return error.message;}
    const label = displayName && displayName !== name ? {displayName} : {};
    if (v.kind !== 'value' && v.of === 'interface' && !versionOf(v.interfaceId)) return tr('actionRules.interfaceChoose');
    const made = v.kind === 'value' ? {name, ...label, kind: 'value', column, required: !!v.required} : v.of === 'interface' ? {name, ...label, kind: v.kind, interfaceId: v.interfaceId, interfaceVersion: versionOf(v.interfaceId), required: !!v.required} : {name, ...label, kind: v.kind, typeId: v.typeId, required: !!v.required};
    if (isInterfaceParameter(made) && !faceOf(made) && latestFace(made.interfaceId)?.ref.version === made.interfaceVersion) faces.set(faceKey(made), latestFace(made.interfaceId));
    if (v.kind === 'value' && v.defaultOn) { try { made.default = readSource(v, '', made.column); } catch (e) { return e.message; } }
    if (v.kind === 'value' && OPTION_TYPES.includes(made.column.type) && v.optionsMode === 'list') {
      const options = readOptions(v, made.column, listed); if (options.error) return options.error;
      const fixed = made.default?.static; if (fixed && fixed.type !== 'null' && !options.list.some(x => sameOption(x, fixed))) return tr('actionRules.optionsDefault');
      made.allowedValues = options.list;
    }
    const shown = readShowWhen(v, controls, p?.visibleWhen); if (shown.error) return shown.error;
    if (shown.visibleWhen) made.visibleWhen = shown.visibleWhen;
    change(x => {
      if (p) x.parameters[index] = made; else x.parameters.push(made);
      // The section saves the name of the parameter: exits the old (or old name) and enters the chosen one in the order of the form.
      for (const section of x.sections) section.parameters = section.parameters.filter(n => n !== p?.name && n !== made.name);
      const chosen = x.sections.find(section => section.id === v.section);
      if (chosen) chosen.parameters = x.parameters.map(q => q.name).filter(n => n === made.name || chosen.parameters.includes(n));
    });
  }, onChange(v, key) { if (key === 'visibleParam') v.visibleValue = ''; }});
}
// DAT-126: rule calculated by Published Function; the version is set in the definition.
async function functionRuleDialog(index) {
  const d = current(); if (!d) return; const r = d.rules[index];
  let fns, signatures = {};
  try {
    fns = (await functionApi.list()).items.filter(f => f.latestVersion && f.status !== 'deprecated').slice(0, 30);
    for (const f of fns) signatures[f.id] = await functionApi.versions(f.id);
  } catch { return toast(phrase('Functions are not available right now.'), true); }
  if (!fns.length) return openInfo({title: AFX.ruleName, body: '<p>' + AFX.noFunctions + '</p>'});
  const versionsOf = id => signatures[id] || [];
  const argKey = name => 'arg_' + name;
  const fits = (p, fp) => fp.type === 'object' || fp.type === 'objectList' ? p.kind === fp.type && p.typeId === fp.objectType : p.kind === 'value' && p.column.type === fp.type;
  const vals = {functionId: r?.functionId || fns[0].id, version: r?.version || fns[0].latestVersion};
  for (const [name, a] of Object.entries(r?.arguments || {})) vals[argKey(name)] = a.parameter || '';
  openForm({title: r ? phrase('Edit Function rule') : phrase('Add Function rule'), wide: true, vals, fields: v => {
    const vs = versionsOf(v.functionId); pick(v, 'version', vs.map(x => [x.version, x.version]));
    const doc = vs.find(x => x.version === v.version);
    return [{type: 'heading', label: AFX.ruleHelp}, select('functionId', AFX.functionLabel, fns.map(f => [f.id, f.displayName || f.apiName]), {req: true}), select('version', AFX.versionLabel, vs.map(x => [x.version, x.version]), {req: true}),
      ...(doc?.parameters || []).map(fp => { const opts = options(d.parameters.filter(p => fits(p, fp))); pick(v, argKey(fp.name), opts); return select(argKey(fp.name), AFX.argumentLabel(fp.name), opts, {req: true}); })];
  }, run(v) {
    const doc = versionsOf(v.functionId).find(x => x.version === v.version); if (!doc) return AFX.chooseFunction;
    const args = {}; for (const fp of doc.parameters) { if (!v[argKey(fp.name)]) return phrase('Create an Action parameter of the type "') + fp.name + phrase('" needs first.'); args[fp.name] = {parameter: v[argKey(fp.name)]}; }
    change(x => { const made = {kind: 'function', functionId: v.functionId, version: v.version, arguments: args}; if (r) x.rules[index] = made; else x.rules.push(made); });
  }});
}
async function effectDialog(index) {
  const d = current(); if (!d) return; const e = d.effects[index];
  let items; try { items = await notificationsApi.usable(); } catch { return openInfo({title: AFX.effectsTitle, body: '<p>' + AFX.noDestinations + '</p>'}); }
  if (!items.length) return openInfo({title: AFX.effectsTitle, body: '<p>' + AFX.noDestinations + '</p>'});
  openForm({title: e ? phrase('Edit notification') : phrase('Add notification'), vals: {destinationId: e?.destinationId || items[0].id, label: e?.label || ''}, fields: [
    select('destinationId', AFX.effectDestination, items.map(i => [i.id, i.name + ' · ' + i.type]), {req: true}), {key: 'label', label: AFX.effectLabel, req: true, hint: phrase('Shown in the receipt, for example "Notify operations".')}],
  run(v) {
    const label = v.label.trim(); if (!label || label.length > 80) return phrase('Enter a label up to 80 characters.');
    if (d.effects.some((x, i) => i !== index && x.destinationId === v.destinationId)) return phrase('This destination is already used by another notification.');
    change(x => { const made = {kind: 'notification', destinationId: v.destinationId, label}; if (e) x.effects[index] = made; else x.effects.push(made); });
  }});
}
function ruleDialog(index) {
  const d0 = current(); if (d0 && d0.rules[index]?.kind === 'function') { return functionRuleDialog(index); }
  const d = current(); if (!d) return; const r = d.rules[index], ps = objects(d), typed = ps.filter(p => !isInterfaceParameter(p));
  const vals = {kind: r?.kind || 'modifyObject', typeId: r?.typeId || realState.types[0]?.id || '', target: r?.target || ps[0]?.name || '', source: r?.source || typed[0]?.name || '', relation: r?.relation || ''};
  openForm({title: r ? phrase('Edit rule') : phrase('Add rule'), wide: true, vals, fields: v => {
    // Links ask for a concrete type: interface parameter is outside the link rules.
    pick(v, 'source', options(typed));
    const source = typed.find(p => p.name === v.source), links = (type(source?.typeId)?.relations || []).filter(rel => !type(source?.typeId)?.properties.some(p => p.name === rel.name));
    pick(v, 'relation', links.map(l => [l.name, l.displayName || l.name]));
    const targetType = links.find(l => l.name === v.relation)?.target;
    const targets = v.kind.endsWith('Link') ? typed.filter(p => p.typeId === targetType) : ps;
    pick(v, 'target', options(targets));
    return [select('kind', phrase('Operation'), Object.entries(RULE_NAMES), {lock: r ? phrase('Add a different rule to change its operation.') : ''}),
      ...(v.kind === 'createObject' ? [select('typeId', phrase('Object type'), typeOptions(), {req: true})] : v.kind.endsWith('Link') ? [select('source', phrase('From parameter'), options(typed), {req: true}), select('relation', phrase('Manual link'), links.map(l => [l.name, l.displayName || l.name]), {req: true, hint: phrase('Links backed by a foreign key use Modify object.')}), select('target', phrase('To parameter'), options(targets), {req: true})] : [select('target', phrase('Object parameter'), options(targets), {req: true})]),
    ];
  }, run(v) {
    const made = v.kind === 'createObject' ? {kind: v.kind, typeId: v.typeId, primaryKey: r?.primaryKey || {static: {type: 'string', value: ''}}, properties: r?.typeId === v.typeId ? r.properties : {}, links: r?.typeId === v.typeId ? r.links || [] : []} : v.kind.endsWith('Link') ? {kind: v.kind, source: v.source, target: v.target, relation: v.relation} : {kind: v.kind, target: v.target, ...(v.kind === 'modifyObject' ? {properties: r?.target === v.target ? r.properties : {}} : {})};
    change(x => { if (r) x.rules[index] = made; else x.rules.push(made); });
  }});
}
async function propertyDialog(index, name) {
  await loadMediaFiles();
  const d0 = current(); if (d0) await loadFaces(d0);
  const d = current(), r = d?.rules[index]; if (!r) return;
  const target = d.parameters.find(p => p.name === r.target), t = type(r.typeId || target?.typeId);
  // Interface: Interface properties that at least one type that implements it connects to a property that Actions can change.
  const where = name => implementers(target).map(t => [t, interfaceMapping(t, target)[name]]).filter(([t, local]) => local && actionWritableProperties(t).some(p => p.name === local));
  if (isInterfaceParameter(target) && !faceOf(target)) return toast(tr('actionRules.interfaceUnavailable'), true);
  const ps = (isInterfaceParameter(target) ? faceOf(target).properties.map(x => x.column).filter(c => where(c.name).length) : actionWritableProperties(t)).filter(p => p.name === name || !(p.name in r.properties));
  if (!ps.length) return toast(tr('actionRules.noWritableProperty'), true);
  const hint = n => isInterfaceParameter(target) ? tr('actionRules.interfaceMappingHint', {mappings: where(n).map(([t, local]) => `${t.displayName || t.id} › ${t.properties.find(p => p.name === local)?.displayName || local}`).join('; ')}) : ps.find(p => p.name === n)?.owner === 'source' ? tr('actionRules.sourceEditHint') : '';
  const vals = {propertyName: name || ps[0].name, ...sourceValues(r.properties[name])};
  openForm({title: phrase('Set property'), wide: true, vals, fields: v => [select('propertyName', phrase('Property'), ps.map(p => [p.name, p.displayName || p.name]), {req: true, hint: hint(v.propertyName)}), ...sourceFields(d, v, '', {column: ps.find(p => p.name === v.propertyName)})], run(v) {
    try { const source = readSource(v, '', ps.find(p => p.name === v.propertyName)); change(() => { if (name) delete r.properties[name]; r.properties[v.propertyName] = source; }); } catch (e) { return e.message; }
  }});
}
function createLinkDialog(index, linkIndex) {
  const d = current(), r = d?.rules[index]; if (r?.kind !== 'createObject') return;
  const link = r.links?.[linkIndex], t = type(r.typeId), links = (t?.relations || []).filter(l => !t.properties.some(p => p.name === l.name));
  openForm({title: phrase('Link the new object'), vals: {relation: link?.relation || links[0]?.name || '', target: link?.target || ''}, fields: v => {
    const relation = links.find(l => l.name === v.relation), ps = objects(d).filter(p => p.typeId === relation?.target); pick(v, 'target', options(ps));
    return [select('relation', phrase('Manual link'), links.map(l => [l.name, l.displayName || l.name]), {req: true}), select('target', phrase('To parameter'), options(ps), {req: true})];
  }, run(v) { change(() => { r.links ||= []; const made = {relation: v.relation, target: v.target}; if (link) r.links[linkIndex] = made; else r.links.push(made); }); }});
}
const nodeAt = (d, path) => { const parts = path.split('.').map(Number); let c = d.submissionCriteria[parts.shift()]?.condition; for (const i of parts) c = c?.conditions?.[i]; return c; };
function conditionDialog(path, parent = '') {
  const d = current(); if (!d) return;
  const original = path !== '' ? nodeAt(d, path) : null, root = path !== '' && !path.includes('.');
  const rootIndex = Number((path || parent).split('.')[0]);
  const vals = {kind: original?.conditions ? original.operator : 'condition', operator: original?.operator || 'is', message: root ? d.submissionCriteria[rootIndex].failureMessage : '', ...sourceValues(original?.left, 'l_'), ...sourceValues(original?.right, 'r_')};
  openForm({title: original ? phrase('Edit condition') : parent ? phrase('Add child condition') : phrase('Add root condition'), wide: true, vals, fields: v => [select('kind', phrase('Condition or group'), [['condition', phrase('Condition')], ['all', phrase('All')], ['any', phrase('Any')], ['none', phrase('None')]]),
    ...(v.kind === 'condition' ? [{type: 'heading', label: phrase('Left value')}, ...sourceFields(d, v, 'l_', {list: true}), select('operator', phrase('Operator'), OPERATORS), {key: 'matches', label: 'matches', lock: phrase('The DAT-108 contract has no matches operator.')}, {type: 'heading', label: phrase('Right value')}, ...sourceFields(d, v, 'r_', {list: true})] : []),
    ...(!parent && (root || !original) ? [{key: 'message', label: phrase('Failure message'), req: true, type: 'textarea', hint: phrase('All roots must pass. This exact message appears if this root fails.')}] : []),
  ], run(v) {
    try {
      const made = v.kind === 'condition' ? {left: readSource(v, 'l_'), operator: v.operator, right: readSource(v, 'r_')} : {operator: v.kind, conditions: original?.conditions || []};
      const roots = structuredClone(d.submissionCriteria);
      const candidate = {...d, submissionCriteria: roots};
      if (original) { if (root) roots[rootIndex] = {condition: made, failureMessage: v.message.trim()}; else { const parts = path.split('.'); const at = Number(parts.pop()); nodeAt(candidate, parts.join('.')).conditions[at] = made; } }
      else if (parent) nodeAt(candidate, parent).conditions.push(made);
      else roots.push({condition: made, failureMessage: v.message.trim()});
      // Empty groups are editable drafts; all other membership refusals apply immediately through the whole root.
      for (const c of roots) { const error = conditionError(c.condition,0,true); if (error) return error; }
      change(x => { x.submissionCriteria = roots; });
    } catch (e) { return e.message; }
  }});
}
// Form sections (Foundry: form sections): title, description, collected when opening and its parameters (in the order of the form).
function sectionDialog(index) {
  const d = current(); if (!d) return; const section = d.sections[index];
  openForm({title: section ? tr('actionRules.sectionEdit') : tr('actionRules.sectionAdd'), wide: true, vals: {displayName: section?.displayName || '', description: section?.description || '', collapsed: !!section?.collapsed, parameters: [...(section?.parameters || [])]}, fields: [
    {key: 'displayName', label: tr('actionRules.sectionTitle'), req: true},
    {key: 'description', label: tr('actionRules.sectionDescription'), type: 'textarea'},
    {key: 'collapsed', type: 'check', text: tr('actionRules.sectionCollapsed')},
    {key: 'parameters', label: tr('actionRules.sectionParameters'), type: 'multiselect', options: d.parameters.map(p => [p.name, parameterLabel(p) + (d.sections.some((x, i) => i !== index && x.parameters.includes(p.name)) ? ' · ' + tr('actionRules.sectionMoves') : '')]), hint: tr('actionRules.sectionParametersHint')},
  ], run(v) {
    const displayName = String(v.displayName || '').trim(), description = String(v.description || '').trim();
    if (!displayName || displayName.length > 256) return tr('actionRules.sectionNameRequired');
    if (description.length > 1000) return tr('actionRules.sectionDescriptionLong');
    const chosen = new Set(Array.isArray(v.parameters) ? v.parameters : []);
    change(x => {
      const id = section?.id || (() => { let n = x.sections.length + 1; while (x.sections.some(s => s.id === 'section' + n)) n++; return 'section' + n; })();
      const made = {id, displayName, ...(description ? {description} : {}), ...(v.collapsed ? {collapsed: true} : {}), parameters: x.parameters.map(p => p.name).filter(n => chosen.has(n))};
      // One parameter is in one section only: choose here strip from the other.
      for (const other of x.sections) if (other.id !== id) other.parameters = other.parameters.filter(n => !chosen.has(n));
      if (section) x.sections[index] = made; else x.sections.push(made);
    });
  }});
}
// Writeback (Foundry: edits are in the writeback dataset of type): shows, by type that Action changes, the dataset and the status of the posted from
// the server; connecting requires dataset on all (the server checks again when publishing).
async function writebackDialog() {
  const d = current(); if (!d) return;
  const ids = writebackTypes(d, realState.types);
  await Promise.allSettled(ids.filter(id => type(id)?.projection?.writeback).map(id => loadWritebackStatus(id)));
  if (current() !== d) return;
  const line = id => { const t = type(id), name = t?.displayName || id, wb = t?.projection?.writeback, st = writebackState.get(id);
    if (!wb) return tr('actionRules.writebackMissing', {type: name});
    return st?.status === 'ready' ? tr('actionRules.writebackReady', {type: name, state: st.value.state, published: st.value.publishedSequence, edits: st.value.editSequence}) : tr('actionRules.writebackConfigured', {type: name}); };
  const missing = ids.filter(id => !type(id)?.projection?.writeback);
  openForm({title: tr('actionRules.writeback'), wide: true, note: tr('actionRules.writebackHelp'), vals: {writeback: d.writeback}, fields: [
    {key: 'writeback', type: 'check', text: tr('actionRules.writebackOn')},
    ...(ids.length ? ids.map(id => ({type: 'heading', label: line(id)})) : [{type: 'heading', label: tr('actionRules.writebackNoTypes')}]),
    ...missing.map(id => ({key: 'open_' + id, type: 'button', text: tr('actionRules.writebackOpenType', {type: type(id)?.displayName || id}), onClick() { closeDialog(); location.hash = '#/ontology?t=' + encodeURIComponent(id) + '&from=actions'; }})),
  ], run(v) {
    if (v.writeback && d.rules.some(r => r.kind !== 'modifyObject')) return tr('actionRules.writebackModifyOnly');
    if (v.writeback && missing.length) return tr('actionRules.writebackMissing', {type: missing.map(id => type(id)?.displayName || id).join(', ')});
    change(x => { x.writeback = !!v.writeback; });
  }});
}
// Online Editing (Foundry: inline edits): The property cell in Object Explorer opens this Action with the new object and value.
function inlineDialog() {
  const d = current(); if (!d) return;
  const inline = inlineEditing(d), t = type(inline.typeId);
  const props = inline.error ? '' : Object.keys(inline.properties).map(n => t?.properties.find(p => p.name === n)?.displayName || n).join(', ');
  openForm({title: tr('actionRules.inline'), wide: true, note: tr('actionRules.inlineHelp'), vals: {inlineEdits: d.inlineEdits}, fields: [
    {key: 'inlineEdits', type: 'check', text: tr('actionRules.inlineOn'), hint: inline.error || tr('actionRules.inlineProperties', {type: t?.displayName || inline.typeId, properties: props})},
  ], run(v) {
    if (v.inlineEdits && inline.error) return inline.error;
    change(x => { x.inlineEdits = !!v.inlineEdits; });
  }});
}
// Local (Foundry: the pasta/projeto of the resource): Action is in a Workspace folder. The Workspace guard tree; here you only choose the folder.
export const locationState = new Map();
export async function loadLocation(id) {
  if (!id) return;
  const entry = {status: 'loading', value: null, error: ''}; locationState.set(id, entry);
  try { entry.value = await actionsApi.location(id); entry.status = 'ready'; } catch (e) { entry.status = 'error'; entry.error = e.status === 404 ? tr('actionRules.locationUnavailable') : e.message; }
  if (locationState.get(id) === entry) render();
}
async function folderOptions() {
  const roots = await workspaceApi.roots(), found = [], queue = [roots.home, roots.shared].filter(Boolean).map(f => ({folder: f, depth: 0}));
  while (queue.length && found.length < 200) {
    const {folder, depth} = queue.shift(); found.push(folder);
    if (depth < 3) for (const child of await workspaceApi.list(folder.id).catch(() => [])) if (child.kind === 'folder' && !['users', 'groups'].includes(child.role)) queue.push({folder: child, depth: depth + 1});
  }
  return found;
}
async function locationDialog() {
  const d = current(); if (!d) return;
  let folders; try { folders = await folderOptions(); } catch (e) { return toast(e.message, true); }
  if (current() !== d) return;
  if (!folders.length) return openInfo({title: tr('actionRules.location'), body: '<p>' + esc(tr('actionRules.locationNoFolders')) + '</p>'});
  // Not yet published: the folder is in the draft and is saved shortly after publication (the location route needs the published id).
  const now = d.id ? locationState.get(d.id)?.value?.folder?.id : d.location?.folder?.id;
  openForm({title: tr('actionRules.locationChoose'), wide: true, vals: {folder: folders.some(f => f.id === now) ? now : folders[0].id}, fields: [
    select('folder', tr('actionRules.locationFolder'), folders.map(f => [f.id, f.path || f.name]), {req: true, hint: tr('actionRules.locationHint')}),
  ], label: tr('actionRules.locationSave'), async run(v) {
    const folder = folders.find(f => f.id === v.folder); if (!folder) return tr('actionRules.locationFolderUnavailable');
    if (!d.id) { change(x => { x.location = {folder: folder.ref, path: folder.path || folder.name}; }); return; }
    try { locationState.set(d.id, {status: 'ready', value: await actionsApi.setLocation(d.id, folder.ref), error: ''}); toast(tr('actionRules.locationSaved')); render(); }
    catch (e) { return locationError(e); }
  }});
}
const locationError = e => e.status === 403 ? tr('actionRules.locationForbidden') : e.status === 404 ? tr('actionRules.locationFolderUnavailable') : e.code === 'revision_conflict' ? tr('actionRules.locationNameTaken') : e.message;
// Folder chosen in the wizard before publishing: saves now; if the recording fails, Action remains published and the warning tells why.
async function placePublished(id, pending) {
  if (!pending?.folder) return;
  try { locationState.set(id, {status: 'ready', value: await actionsApi.setLocation(id, pending.folder), error: ''}); }
  catch (e) { toast(tr('actionRules.locationPendingFailed', {error: locationError(e)}), true); }
}
async function publish() {
  const d = current(); if (!d || d.busy) return;
  await loadFaces(d); if (current() !== d || d.busy) return;
  d.error = definitionError(d, realState.types, draftInterfaces(d)); if (d.error) { render(); return; }
  d.busy = true; render();
  try {
    const body = rulesDefinitionBody(d), saved = d.id ? await actionsApi.update(body, d.version) : await actionsApi.create(body);
    const pending = d.id ? null : d.location;
    draft = fresh(saved); await placePublished(saved.id, pending); await reloadDefinitions(); toast(tr('actionRules.published', {name: saved.displayName || saved.id, version: saved.version}));
    location.hash = actionTypeHref(saved.id, S.ui.params?.from);
  } catch (e) { d.error = e.status === 404 || e.status === 403 ? phrase('This action type is not available to you.') : e.code === 'revision_conflict' ? phrase('The action type changed. Discard this draft and reload before publishing again.') : e.status === 422 && e.serverMessage ? e.serverMessage : e.message; }
  d.busy = false; render();
}
export const AURA = {
  dxActNew() { draft = fresh(); location.hash = '#/actions?draft=1'; },
  dxActDelete(el) { return AQA.aqDefinitionLifecycle(el); },
  arTab(el) { const d = current(); if (d) { d.tab = el.dataset.value; if(d.wizard && d.tab!=='log')d.step=wizardTabs.indexOf(d.tab); render();if(d.tab==='log' && d.id)return AQA.aqReceipts({dataset:{id:d.id}}); } },
  arStep(el) { const d = current(); if (d) { d.step = Math.max(0, Math.min(4, d.step + Number(el.dataset.dir))); d.tab=wizardTabs[d.step]; render(); } },
  arBasics() { const d = current(); if (!d) return; openForm({title: phrase('Action type'), vals: {displayName: d.displayName || d.actionId, name: d.actionId}, fields: nameFields(d), run(v) { const names = readNames(v, d.id); if (names.error) return names.error; change(x => { x.displayName = names.displayName; x.actionId = names.actionId; }); }}); },
  arSetup(){return setupAction();},
  arPublish() { return publish(); },
  arDiscard() { openConfirm({title: phrase('Discard unpublished changes?'), text: phrase('This removes the working copy in this tab.'), label: phrase('Discard'), run() { draft = undefined; location.hash = '#/actions'; }}); },
  arParameter(el) { return parameterDialog(el.dataset.index === undefined ? -1 : Number(el.dataset.index)); },
  arFunctionRule(el) { return functionRuleDialog(el.dataset.index === undefined ? -1 : Number(el.dataset.index)); },
  arEffect(el) { return effectDialog(el.dataset.index === undefined ? -1 : Number(el.dataset.index)); },
  arRule(el) { return ruleDialog(el.dataset.index === undefined ? -1 : Number(el.dataset.index)); },
  arProperty(el) { return propertyDialog(Number(el.dataset.index), el.dataset.property); },
  arPrimaryKey(el) { const d = current(), r = d?.rules[Number(el.dataset.index)]; if (r) sourceDialog(phrase('Primary key'), r.primaryKey, type(r.typeId)?.properties.find(p => p.name === type(r.typeId)?.identifier), s => { r.primaryKey = s; }); },
  arCreateLink(el) { createLinkDialog(Number(el.dataset.index), Number(el.dataset.link)); },
  arRemoveProperty(el) { change(d => { delete d.rules[Number(el.dataset.index)].properties[el.dataset.property]; }); },
  arRemoveLink(el) { change(d => { d.rules[Number(el.dataset.index)].links.splice(Number(el.dataset.link), 1); }); },
  arMove(el) { change(d => { const list = d[el.dataset.list], at = Number(el.dataset.index), to = at + Number(el.dataset.dir); if (to >= 0 && to < list.length) [list[at], list[to]] = [list[to], list[at]]; if (el.dataset.list === 'parameters') for (const section of d.sections) section.parameters.sort((a, b) => d.parameters.findIndex(p => p.name === a) - d.parameters.findIndex(p => p.name === b)); }); },
  arRemove(el) { openConfirm({title: phrase('Remove from this draft?'), text: phrase('Rules and conditions using this item must be updated before publishing.'), label: phrase('Remove'), run() { change(d => { const [gone] = d[el.dataset.list].splice(Number(el.dataset.index), 1); if (el.dataset.list === 'parameters') for (const section of d.sections) section.parameters = section.parameters.filter(n => n !== gone?.name); }); }}); },
  arCondition(el) { conditionDialog(el.dataset.path ?? '', el.dataset.parent || ''); },
  arRemoveCondition(el) { change(d => { const parts = el.dataset.path.split('.'), at = Number(parts.pop()); if (parts.length) nodeAt(d, parts.join('.')).conditions.splice(at, 1); else d.submissionCriteria.splice(at, 1); }); },
  arSection(el) { return sectionDialog(el.dataset.index === undefined ? -1 : Number(el.dataset.index)); },
  arWriteback() { return writebackDialog(); },
  arInline() { return inlineDialog(); },
  arLocation() { return locationDialog(); },
  arSecurity() {
    const d = current(); if (!d) return;
    const proposal = durationParts(d.proposalTtlSeconds), approval = durationParts(d.approvalTtlSeconds);
    openForm({title: tr('actionRules.deadlinesTitle'), vals: {separationOfDuties: d.separationOfDuties, proposalValue: String(proposal.value), proposalUnit: proposal.unit, approvalValue: String(approval.value), approvalUnit: approval.unit, timeoutSeconds: d.timeoutSeconds}, fields: [
      {key: 'separationOfDuties', type: 'check', text: tr('actionRules.fourEyes')},
      {key: 'proposalValue', label: tr('actionRules.proposalValidity'), type: 'number', req: true, hint: tr('actionRules.proposalValidityHint')}, select('proposalUnit', tr('actionRules.unit'), unitOptions()),
      {key: 'approvalValue', label: tr('actionRules.approvalValidity'), type: 'number', req: true, hint: tr('actionRules.approvalValidityHint')}, select('approvalUnit', tr('actionRules.unit'), unitOptions()),
      {key: 'timeoutSeconds', label: tr('actionRules.timeout'), type: 'number', req: true}],
    run(v) {
      const proposalTtlSeconds = Number(v.proposalValue) * UNITS[v.proposalUnit], approvalTtlSeconds = Number(v.approvalValue) * UNITS[v.approvalUnit], timeoutSeconds = Number(v.timeoutSeconds);
      for (const [value, range, label] of [[proposalTtlSeconds, LIMITS.proposalTtl, tr('actionRules.proposalValidity')], [approvalTtlSeconds, LIMITS.approvalTtl, tr('actionRules.approvalValidity')], [timeoutSeconds, LIMITS.timeout, tr('actionRules.timeout')]])
        if (!Number.isInteger(value) || value < range.min || value > range.max) return tr('actionRules.validityRange', {label, min: durationText(range.min), max: durationText(range.max)});
      change(x => { x.separationOfDuties = !!v.separationOfDuties; x.proposalTtlSeconds = proposalTtlSeconds; x.approvalTtlSeconds = approvalTtlSeconds; x.timeoutSeconds = timeoutSeconds; });
    }});
  },
};
