import {ACTION_VALUE as av} from '../core/action-value-strings.js';
// DAT-112: Public format of DAT-108. The client prepares the entry; authorization and criteria are from the server.
import {typedValue, ACTION_ID, PARAMETER_NAME, LIMITS} from './actions-bodies.js';
import {ACTION_VALIDATION as validation} from '../core/action-validation-strings.js';
import {phrase, t as tr} from '../core/i18n.js';
import {knownRefusal, serverRefusal} from './server-refusal.js';

export const RULE_NAMES = Object.freeze({createObject: phrase('Create object'), modifyObject: phrase('Modify object(s)'), deleteObject: phrase('Delete object(s)'), createLink: phrase('Create link(s)'), deleteLink: phrase('Delete link')});
export const OPERATORS = Object.freeze(['is', 'is not', 'is less than', 'is greater than or equals', 'includes', 'includes any', 'is included in', 'each is', 'each is not']);
export const BATCH_LIMITS = Object.freeze({entries: 100, edits: 1000});
// names (optional): display names of parameter, property, type and link (services/action-labels.js); without them, technical names.
const technical = Object.freeze({parameter: name => name, property: (parameter, property) => property, type: id => id, relation: (typeId, relation) => relation});
export const sourceText = (s, names = technical) => !s ? phrase('Choose a value') : 'parameter' in s ? phrase`Parameter ${names.parameter(s.parameter)}${s.property ? ' › ' + names.property(s.parameter, s.property) : ''}` : s.static?.type==='null'?av.clear:'static' in s ? phrase`Static value · ${s.static.value ?? 'null'}` : phrase`Current user › ${s.user}`;
export const parameterType = p => p.kind === 'value' ? p.column.type : p.kind;
// List of options for the parameter (Foundry: multiple choice), stored in `allowedValues`. Simple types only; the server refuses value outside of it.
export const OPTION_TYPES = Object.freeze(['string', 'integer', 'decimal', 'date', 'timestamp']);
export const optionText = value => String(value?.value ?? '');
export const sameOption = (a, b) => !!a && !!b && a.type === b.type && JSON.stringify(a.value) === JSON.stringify(b.value) && (a.timezone ?? null) === (b.timezone ?? null);
// The form chooses by the position in the list; the proposal takes the exact value of the definition (even spindle, same scale).
export const optionIndex = (p, value) => { const i = (p?.allowedValues || []).findIndex(o => sameOption(o, value) || optionText(o) === String(value?.value ?? value ?? '')); return i < 0 ? '' : String(i); };
export const optionValue = (p, index) => index === '' || index === undefined || index === null ? undefined : p?.allowedValues?.[Number(index)];
// "Show when" (Foundry: conditional field visibility), stored in `visibleWhen`. Controls a parameter of previous value, simple and with fixed
// standard (or no default); the same server rule (platform/actions/src/rules.ts: visible).
export const VISIBILITY_TYPES = Object.freeze([...OPTION_TYPES, 'boolean']);
export const visibilityControls = (parameters, before) => parameters.slice(0, before).filter(p => p.kind === 'value' && VISIBILITY_TYPES.includes(p.column?.type) && (!p.default || 'static' in p.default));
const scaled = (x, scale) => { const [i, f = ''] = String(x).split('.'); return BigInt(i + f.padEnd(scale, '0')); };
/** Server equality (compare): same type; number by value (1.50 = 1.5); time and date by instant. */
export function sameValue(a, b) {
  if (!a || !b || a.type !== b.type || a.type === 'null') return false;
  if (a.type === 'integer' || a.type === 'decimal') { const scale = Math.max(...[a.value, b.value].map(x => (String(x).split('.')[1] || '').length)); try { return scaled(a.value, scale) === scaled(b.value, scale); } catch { return false; } }
  if (a.type === 'timestamp') return Date.parse(a.value) === Date.parse(b.value);
  return JSON.stringify(a.value) === JSON.stringify(b.value);
}
export const visibilityText = (p, parameters) => { const w = p?.visibleWhen; if (!w) return ''; const c = parameters.find(x => x.name === w.parameter); return `${c?.displayName || w.parameter} ${w.operator} ${optionText(w.value)}`; };
/**
 * * Parameters that the form shows. It is worth the value the previous parameter has in the proposal: the filled or, empty or hidden, the fixed
 * pattern. No value, "is" is false and "is not" is true. Hidden field is neither sent nor required; The server applies his pattern.
 */
export function visibleParameters(definition, values = {}, timezone = 'UTC') {
  const typed = {}, shown = new Set();
  for (const p of definition.parameters || []) {
    const w = p.visibleWhen, same = !!w && sameValue(typed[w.parameter], w.value), visible = !w || (w.operator === 'is' ? same : !same);
    if (visible) shown.add(p.name);
    if (p.kind !== 'value') continue;
    const raw = visible ? values[p.name] : undefined;
    if (raw === undefined || raw === '') { if (p.default && 'static' in p.default) typed[p.name] = p.default.static; continue; }
    const parsed = typedValue(p.column, raw, timezone);
    if (!parsed.error && !parsed.empty) typed[p.name] = parsed.value;
  }
  return shown;
}
// Form sections (Foundry: form sections): first the fields out of section, then each section with yours, in its order.
export function formGroups(definition, shown) {
  const params = definition.parameters || [], placed = new Set((definition.sections || []).flatMap(s => s.parameters));
  const pick = names => names.map(n => params.find(p => p.name === n)).filter(p => p && (!shown || shown.has(p.name)));
  return [{section: null, parameters: pick(params.filter(p => !placed.has(p.name)).map(p => p.name))}, ...(definition.sections || []).map(section => ({section, parameters: pick(section.parameters)}))];
}
// Collected section opens when it has mandatory field without default value (or the shipment would be stuck in a hidden field).
export const sectionOpens = (section, parameters) => !section.collapsed || parameters.some(p => p.required && !p.default);
// Online Editing (Foundry: inline edits): the object parameter and, per property, the value parameter that gives the new value. Error when it does not serve.
export function inlineEditing(definition) {
  const params = definition.parameters || [], rules = definition.rules || [], targets = params.filter(p => p.kind !== 'value'), target = targets[0];
  if (targets.length !== 1 || target.kind !== 'object' || isInterfaceParameter(target)) return {error: tr('actionRules.inlineOneObject')};
  if (rules.some(r => r.kind !== 'modifyObject' || r.target !== target.name)) return {error: tr('actionRules.inlineModifyOnly')};
  const properties = {};
  for (const r of rules) for (const [name, src] of Object.entries(r.properties || {})) if (src?.parameter && !src.property && params.find(p => p.name === src.parameter)?.kind === 'value') properties[name] = src.parameter;
  if (!Object.keys(properties).length) return {error: tr('actionRules.inlineNeedsValue')};
  return {target: target.name, typeId: target.typeId, properties};
}
// Writeback: Modify rules only; each type that Action changes needs to have the writeback dataset (the server checks when publishing).
export const writebackTypes = (d, types = []) => [...new Set((d.rules || []).filter(r => r.kind === 'modifyObject').flatMap(r => parameterTypes((d.parameters || []).find(p => p.name === r.target), d, types)))];
// Actions on interfaces (like in Palantir Foundry): object parameter of any type that implements the interface in the fixed version.
export const isInterfaceParameter = p => !!p && p.kind !== 'value' && !!p.interfaceId;
const implementationOf = (t, p) => (t?.interfaceImplementations || t?.raw?.interfaceImplementations || []).find(i => i.interface?.id === p.interfaceId && i.interface?.version === p.interfaceVersion);
/** Link interface property → property of type, as type read shows (empty when person does not read the interface). */
export const interfaceMapping = (t, p) => implementationOf(t, p)?.properties || {};
/**
 * * Types whose objects the parameter accepts. Interface: the definition types (affectedTypes, the server list) that implement the interface in the fixed version; those
 * who do not read the interface do not see the implementation in the type, and there is the list of the definition.
 */
export function parameterTypes(p, definition = {}, types = []) {
  if (!p || p.kind === 'value') return [];
  if (!isInterfaceParameter(p)) return [p.typeId];
  const affected = (definition.affectedTypes || []).map(t => typeof t === 'string' ? t : t.id);
  const known = types.filter(t => implementationOf(t, p)).map(t => t.id);
  return known.length ? (affected.length ? affected.filter(id => known.includes(id)) : known) : affected;
}
export const ruleType = (r, parameters) => { const p = parameters.find(p => p.name === (r.source || r.target)); return r.typeId || p?.typeId || p?.interfaceId || ''; };
export const ruleSummary = (r, parameters, names = technical) => { if (r.kind === 'function') return phrase`Function ${r.functionId} v${r.version}`; const type = ruleType(r, parameters); return `${RULE_NAMES[r.kind] || r.kind} ${names.type(type)}${r.relation ? ' › ' + names.relation(type, r.relation) : ''}`; };
// Properties that a Modify/Create rule can write (same server rule, ontology/src/user-edits.ts): operational, or source (from
// table) when it is not the key, nor FK of a projected link, nor media/Annex. The source edition is on the object and is topped
// the table, including after a reference (patantir standard, "Apply user edits"); the table is not rewritten.
const hasMedia = v => !!v && typeof v === 'object' && (Array.isArray(v) ? v.some(hasMedia) : v.type === 'media' || v.type === 'attachment' || Object.values(v).some(hasMedia));
const linkKeys = t => { const names = new Set((t.properties || []).map(p => p.name)); return new Set((t.relations || []).filter(r => !r.backing).map(r => r.sourceProperty || (names.has(r.name) ? r.name : '')).filter(Boolean)); };
/** Why a rule does not write the property: '' when writing; 'key' (primary key), 'derived', 'link' (designed link FK) or 'media'. */
export function actionWriteBlock(t, p, keys = linkKeys(t)) {
  if (p.name === t.identifier) return 'key';
  // DAT-248 (ONT-07): "Users can edit through actions" turned off in the Properties tab (the server refuses rule and editing).
  if (p.editableByActions === false) return 'property';
  if (p.owner === 'operational') return '';
  if (p.owner !== 'source') return 'derived';
  return keys.has(p.name) ? 'link' : hasMedia(p.column) ? 'media' : '';
}
export function actionWritableProperties(t) {
  if (!t) return [];
  const keys = linkKeys(t);
  return (t.properties || []).filter(p => !actionWriteBlock(t, p, keys));
}
/**
 * * Parameters that can fill in a property: those of value of the same type and, in text property, those of object last, because the server
 * records the identifier of the object (not what the person typed).
 */
export function parametersFor(parameters, column) {
  const label = p => p.displayName || p.name;
  return [...parameters.filter(p => p.kind === 'value' && p.column.type === column.type).map(p => [p.name, label(p)]),
    ...(column.type === 'string' ? parameters.filter(p => p.kind === 'object').map(p => [p.name, tr('actionRules.objectIdOf', {name: label(p)})]) : [])];
}
/**
 * * Basic actions of a newly created type (assistant, step 4): create, edit and delete. Edit is born with the current values of the object; only the properties
 * that an Action can write enter, up to the limit of 50 parameters of the definition (the mandatory ones first).
 */
export function starterActions(t) {
  const name = t.displayName || t.id, max = 50, used = new Set(['target']);
  const parameterName = p => { let n = p.name, i = 2; while (used.has(n)) n = `${p.name}_${i++}`; used.add(n); return n; };
  const valueOf = (p, extra = {}) => { const n = parameterName(p), required = p.column.nullable === false || p.required === true; return {name: n, displayName: p.displayName || p.name, kind: 'value', column: {...p.column, name: n}, required, ...extra}; };
  const mandatoryFirst = list => [...list].sort((a, b) => Number(b.column.nullable === false || b.required === true) - Number(a.column.nullable === false || a.required === true));
  const target = {name: 'target', displayName: name, kind: 'object', typeId: t.id, required: true};
  const action = (verb, parameters, rules) => ({actionId: `${verb}-${t.id}`, displayName: tr(`actionRules.starter.${verb}`, {type: name}).slice(0, 256), parameters, rules, submissionCriteria: []});
  const out = [], key = (t.properties || []).find(p => p.name === t.identifier);
  if (key && ['string', 'integer'].includes(key.type)) {
    const rest = mandatoryFirst(t.properties.filter(p => p !== key && p.owner !== 'derived' && !hasMedia(p.column))).slice(0, max - 1);
    const keyParameter = {...valueOf(key), required: true}, made = rest.map(p => [p.name, valueOf(p)]);
    out.push(action('create', [keyParameter, ...made.map(([, p]) => p)], [{kind: 'createObject', typeId: t.id, primaryKey: {parameter: keyParameter.name}, properties: Object.fromEntries(made.map(([n, p]) => [n, {parameter: p.name}])), links: []}]));
  }
  used.clear(); used.add('target');
  const edited = mandatoryFirst(actionWritableProperties(t)).slice(0, max - 1).map(p => [p.name, valueOf(p, {default: {parameter: 'target', property: p.name}})]);
  if (edited.length) out.push(action('edit', [target, ...edited.map(([, p]) => p)], [{kind: 'modifyObject', target: 'target', properties: Object.fromEntries(edited.map(([n, p]) => [n, {parameter: p.name}]))}]));
  out.push(action('delete', [target], [{kind: 'deleteObject', target: 'target'}]));
  return out;
}
export const selectionParameters = (d, typeId, types = []) => (d.parameters || []).filter(p => p.kind !== 'value' && (!typeId || (isInterfaceParameter(p) ? parameterTypes(p, d, types).includes(typeId) : p.typeId === typeId)));
export const rulesDefinitionBody = draft => ({actionId: draft.actionId.trim(), ...(draft.displayName?.trim() ? {displayName: draft.displayName.trim()} : {}), parameters: structuredClone(draft.parameters), rules: structuredClone(draft.rules), submissionCriteria: structuredClone(draft.submissionCriteria), ...(draft.effects?.length ? {effects: structuredClone(draft.effects)} : {}), ...(draft.sections?.length ? {sections: structuredClone(draft.sections)} : {}), ...(draft.writeback ? {writeback: true} : {}), ...(draft.inlineEdits ? {inlineEdits: true} : {}), separationOfDuties: !!draft.separationOfDuties, proposalTtlSeconds: Number(draft.proposalTtlSeconds), approvalTtlSeconds: Number(draft.approvalTtlSeconds), timeoutSeconds: Number(draft.timeoutSeconds)});

// Presentation filter only. This never grants access: the server still authorizes the whole proposal, including writes.
export function actionReadRequirements(d) {
  // Interface: The rule properties are interface properties, not read record properties; the server checks each type.
  const required = new Map((d.parameters || []).filter(p=>p.kind!=='value'&&!isInterfaceParameter(p)).map(p=>[p.name,new Set()]));
  const source=s=>{if(s?.parameter&&s.property)required.get(s.parameter)?.add(s.property);};
  for(const p of d.parameters || [])source(p.default);
  for(const r of d.rules || []){source(r.primaryKey);for(const [property,s]of Object.entries(r.properties||{})){source(s);if(r.kind==='modifyObject')required.get(r.target)?.add(property);}}
  const walk=c=>c.conditions?c.conditions.forEach(walk):(source(c.left),source(c.right));
  for(const c of d.submissionCriteria||[])walk(c.condition);
  return required;
}
export const readableActionRecord=(requirements,parameter,record)=>!!record?.properties&&[...(requirements.get(parameter)||[])].every(p=>Object.hasOwn(record.properties,p));

const usesGroups = c => c.conditions ? c.conditions.some(usesGroups) : [c.left, c.right].some(s => s?.user === 'groups');
export function conditionError(c, depth = 0, allowEmpty = false) {
  if (depth > 8) return phrase('A condition can have at most eight nested groups.');
  if (c.conditions) {
    if (!['all', 'any', 'none'].includes(c.operator) || !allowEmpty && !c.conditions.length || c.conditions.length > 20) return phrase('Each group needs 1–20 conditions.');
    if (c.operator === 'none' && usesGroups(c)) return phrase('Negative conditions on current user groups are not allowed.');
    return c.conditions.map(x => conditionError(x, depth + 1, allowEmpty)).find(Boolean) || '';
  }
  if (!c.left || !c.right || !OPERATORS.includes(c.operator)) return phrase('Complete both values and choose an operator.');
  if (usesGroups(c) && !['includes', 'includes any', 'is included in'].includes(c.operator)) return phrase('Current user groups only support positive membership conditions.');
  return '';
}
// Validate references and obviously invalid ordering without pretending to know which object IDs inputs will resolve to.
export function definitionError(d, types = [], interfaces = []) {
  if (!ACTION_ID.test(d.actionId.trim())) return phrase('API name: start with a letter; use letters, digits, - or _ (up to 64).');
  if ((d.displayName || '').trim().length > 256 || d.parameters.some(p => (p.displayName || '').length > 256)) return phrase('A display name has up to 256 characters.');
  if (!d.rules.length || d.rules.length > 50 || d.parameters.length > 50) return phrase('Use 1–50 rules and at most 50 parameters.');
  const params = new Map(d.parameters.map(p => [p.name, p]));
  if (params.size !== d.parameters.length || d.parameters.some(p => !PARAMETER_NAME.test(p.name))) return phrase('Parameter names must be unique identifiers.');
  // Interface in the fixed version (when the screen read it); without it, the server checks the properties when publishing.
  const faceOf = p => interfaces.find(i => i.ref?.id === p.interfaceId && i.ref?.version === p.interfaceVersion);
  const propertyOf = (p, name) => isInterfaceParameter(p) ? faceOf(p) ? faceOf(p).properties.find(x => x.column.name === name)?.column || null : undefined : types.find(t => t.id === p.typeId)?.properties.find(c => c.name === name) || null;
  const sourceError = s => {
    if (!s) return phrase('Choose every value source.');
    if ('parameter' in s) {
      const p = params.get(s.parameter);
      if (!p) return phrase`Unknown parameter: ${s.parameter}.`;
      if (s.property && (p.kind === 'value' || propertyOf(p, s.property) === null)) return phrase('Choose a readable object property.');
    }
    return '';
  };
  for (let i = 0; i < d.parameters.length; i++) {
    const p = d.parameters[i];
    if (p.kind === 'value' && p.default) {
      const error = sourceError(p.default); if (error) return error;
      if ('parameter' in p.default && (!p.default.property || d.parameters.findIndex(x => x.name === p.default.parameter) >= i || params.get(p.default.parameter)?.kind !== 'object')) return phrase('A default must read a property of an object parameter placed before it.');
    }
    if (p.visibleWhen) {
      const c = visibilityControls(d.parameters, i).find(x => x.name === p.visibleWhen.parameter);
      if (!c || p.visibleWhen.value?.type !== c.column.type || c.allowedValues?.length && !c.allowedValues.some(o => sameValue(o, p.visibleWhen.value))) return tr('actionRules.showWhenInvalid', {name: p.displayName || p.name});
    }
  }
  const deleted = new Set(), createdKeys = new Set();
  for (const r of d.rules) {
    if (r.kind === 'function') {
      if (!r.functionId || !r.version) return phrase('Choose a Function and a version.');
      if (Object.values(r.arguments || {}).some(a => a.parameter && !params.has(a.parameter))) return phrase('A Function argument uses a parameter that no longer exists.');
      continue;
    }
    if ((r.kind.endsWith('Link') ? [r.source, r.target] : (r.links || []).map(l => l.target)).some(name => isInterfaceParameter(params.get(name)))) return phrase('Link rules cannot use an interface parameter. Use a parameter of an object type.');
    if (r.kind === 'modifyObject' && isInterfaceParameter(params.get(r.target)) && faceOf(params.get(r.target)) && Object.keys(r.properties).some(name => !propertyOf(params.get(r.target), name))) return phrase('A rule on an interface can only set properties of the interface.');
    const refs = r.kind === 'createObject' ? (r.links || []).map(l => l.target) : r.source ? [r.source, r.target] : [r.target];
    for (const name of refs) {
      if (!params.has(name) || params.get(name).kind === 'value') return phrase('Modify, delete and link rules must refer to existing object parameters; newly created objects cannot be targets.');
      if (deleted.has(name)) return phrase('Invalid order: a deleted object cannot be modified, deleted or linked again.');
    }
    if (r.kind === 'deleteObject') deleted.add(r.target);
    if (r.kind === 'createObject') {
      const error = sourceError(r.primaryKey); if (error) return error;
      if (r.primaryKey.static && !String(r.primaryKey.static.value ?? '').trim()) return phrase('A create rule requires an explicit primary key; generated IDs are not supported by this server.');
      const key = r.typeId + ':' + JSON.stringify(r.primaryKey);
      if (createdKeys.has(key)) return phrase('Two create rules cannot create the same object.');
      createdKeys.add(key);
    }
    if (r.kind === 'modifyObject' && !Object.keys(r.properties).length) return phrase('A modify rule needs at least one property.');
    for (const s of Object.values(r.properties || {})) { const error = sourceError(s); if (error) return error; }
  }
  if (d.parameters.some(isInterfaceParameter) && d.rules.some(r => r.kind === 'function')) return phrase('Actions on interfaces cannot be used with Functions.');
  // Sections: parameter that does not exist in two or more sections; empty title.
  const placed = new Set();
  for (const section of d.sections || []) {
    if (!String(section.displayName || '').trim()) return tr('actionRules.sectionNameRequired');
    for (const name of section.parameters) { if (!params.has(name) || placed.has(name)) return tr('actionRules.sectionInvalid', {name: section.displayName}); placed.add(name); }
  }
  if (d.inlineEdits) { const inline = inlineEditing(d); if (inline.error) return inline.error; }
  if (d.writeback && d.rules.some(r => r.kind !== 'modifyObject')) return tr('actionRules.writebackModifyOnly');
  const walk = c => c.conditions ? c.conditions.map(walk).find(Boolean) : sourceError(c.left) || sourceError(c.right);
  if (d.submissionCriteria.length > 20) return phrase('Use at most 20 root conditions.');
  const shape = s => {
    if (s.user) return {type:'string',list:s.user==='groups'};
    if (s.static) return {type:s.static.type,list:false};
    const p=params.get(s.parameter);return {type:s.property?(p&&propertyOf(p,s.property))?.type??(isInterfaceParameter(p)?'?':undefined):p?.kind==='value'?p.column.type:'string',list:p?.kind==='objectList'};
  };
  const typedCondition = c => {
    if(c.conditions)return c.conditions.map(typedCondition).find(Boolean);
    const a=shape(c.left),b=shape(c.right);
    if(a.type!==b.type&&a.type!=='?'&&b.type!=='?')return phrase('A condition must compare values of the same type.');
    if(['is','is not','is less than','is greater than or equals'].includes(c.operator)&&(a.list||b.list))return phrase('Use includes or each is for lists of values.');
    if(['each is','each is not'].includes(c.operator)&&(!a.list||b.list))return phrase('Each is compares a list against a single value.');
    return '';
  };
  for (const c of d.submissionCriteria) {
    const error = conditionError(c.condition) || walk(c.condition); if (error) return error;
    const typed=typedCondition(c.condition);if(typed)return typed;
    if (!c.failureMessage.trim() || c.failureMessage.length > 1000) return phrase('Each root needs an author-written failure message (up to 1,000 characters).');
  }
  for (const [key, range] of [['proposalTtlSeconds', LIMITS.proposalTtl], ['approvalTtlSeconds', LIMITS.approvalTtl], ['timeoutSeconds', LIMITS.timeout]]) if (!Number.isInteger(Number(d[key])) || Number(d[key]) < range.min || Number(d[key]) > range.max) return phrase`${key}: use a whole number from ${range.min} to ${range.max}.`;
  return '';
}

// values contains object records actually read by the picker, never IDs invented by the form.
export function rulesProposalBody(definition, entries, timezone = 'UTC') {
  if (!entries.length || entries.length > BATCH_LIMITS.entries) return {error: phrase('A batch accepts 1–100 entries.')};
  const readSet = new Map(), inputs = [];
  for (const values of entries) {
    const input = {}, shown = visibleParameters(definition, values, timezone);
    for (const p of definition.parameters) {
      if (!shown.has(p.name)) continue;
      const raw = values[p.name];
      if (p.kind !== 'value') {
        const records = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
        if (!records.length && !p.required) continue;
        if (!records.length || p.kind === 'object' && records.length !== 1) return {error: phrase`${p.displayName || p.name}: choose ${p.kind === 'object' ? phrase('one object') : phrase('objects')}.`};
        const accepted = parameterTypes(p, definition);
        for (const record of records) {
          if (!record?.ref || (isInterfaceParameter(p) ? accepted.length && !accepted.includes(record.ref.typeId) : record.ref.typeId !== p.typeId)) return {error: phrase`${p.displayName || p.name}: reload the selected objects.`};
          const previous = readSet.get(record.ref.objectId);
          if (previous && previous.revision !== record.ref.revision) return {error: phrase('An object changed during selection. Reload the form.')};
          readSet.set(record.ref.objectId, record.ref);
        }
        input[p.name] = p.kind === 'object' ? {object: records[0].ref} : {objects: records.map(r => r.ref)};
      } else {
        // The server resolves defaults under property permission and records the dependency in readSet.
        if ((raw === undefined || raw === '') && p.default) continue;
        if (raw === undefined || raw === '') { if (p.required) return {error: phrase`${p.displayName || p.name}: Required`}; continue; }
        const parsed = typedValue(p.column, raw, timezone);
        if (parsed.error) return {error: `${p.displayName || p.name}: ${parsed.error}`};
        if (!parsed.empty) input[p.name] = parsed.value;
      }
    }
    inputs.push(input);
  }
  if (readSet.size > 1000) return {error: phrase('A proposal can read at most 1,000 objects.')};
  return {body: {definition: definition.ref, input: {}, inputs, readSet: [...readSet.values()]}};
}
export function proposalError(error) {
  if (error.status === 404 || error.status === 403) {
    const argument=error.details?.find(d=>d.reason==='denied'&&/^arguments\.[A-Za-z][A-Za-z0-9_]{0,63}$/.test(d.field));
    return argument?validation.unavailableParameter(argument.field.slice(10)):validation.unavailable;
  }
  if ([422, 503].includes(error.status) && error.serverMessage) return serverRefusal(error.serverMessage);
  const known = error.status === 400 && knownRefusal(error.serverMessage);
  if (known) return known;
  if ([400,422].includes(error.status)) {
    const detail=error.details?.find(d=>['invalid','required'].includes(d.reason)&&/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(d.field)&&!['rules','body','inputs','readSet'].includes(d.field));
    if(detail)return validation[detail.reason](detail.field.replace(/^arguments\./,''));
    return validation.invalidRequest;
  }
  if (error.code === 'revision_conflict') return validation.changed;
  return error.message || validation.notConfirmed;
}
