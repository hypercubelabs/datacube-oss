// Request bodies of the approval and invocation calls, pure so a test can validate them against the v1 schemas.
// Apply, how to accept a proposal in the Foundry and how the Approvals box already does (DAT-187).
export const approvalBody = (proposal, decision) => ({previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision, ...(decision === 'approve' ? {apply: true} : {})});
export const invocationBody = (proposal, approval) => ({proposal: proposal.ref, approval: approval.ref, expectedPreviewDigest: proposal.previewDigest});

import {phrase} from '../core/i18n.js';
import {toTyped} from './typed-values.js';
// ---- Action types (POST /v1/action-definitions) ----
// Legacy input/step definitions: set one operational property of one object to the value of a parameter. Full DAT-108 rules use action-rules.js. The first
// column is the id of the target object (a required string); the other columns are the values the person fills in.
export const PARAMETER_TYPES = Object.freeze(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']);
// Time limits (ADR-23, pilot validation): proposed from 1 min to 30 days (standard 7 days); approval from 30 s to 7 days.
export const LIMITS = Object.freeze({proposalTtl: {min: 60, max: 2592000, def: 604800}, approvalTtl: {min: 30, max: 604800, def: 600}, timeout: {min: 1, max: 30, def: 30}});
export const ACTION_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// Properties a person may point an action at: operational ones (the only ones an action writes) of a type the parameters can carry.
export const operationalProperties = raw => (raw?.properties ?? []).filter(p => p.owner === 'operational' && PARAMETER_TYPES.includes(p.column.type) && p.column.name !== raw.identifierProperty).map(p => p.column);
// The target column of an existing definition: the first required string. The value columns are the rest.
export const targetColumnOf = columns => columns.find(c => c.type === 'string' && c.nullable === false) ?? null;
const shapeOf = c => ({type: c.type, ...(c.precision !== undefined ? {precision: c.precision} : {}), ...(c.scale !== undefined ? {scale: c.scale} : {}), ...(c.timezone !== undefined ? {timezone: c.timezone} : {})});
export const definitionBody = ({actionId, typeId, property, targetParameter = 'target', valueParameter, required = true, separationOfDuties = false, proposalTtlSeconds, approvalTtlSeconds, timeoutSeconds, extraColumns = []}) => ({
  actionId: actionId.trim(),
  input: {schemaVersion: 'v1', columns: [{name: targetParameter, type: 'string', nullable: false}, {name: valueParameter, ...shapeOf(property), nullable: !required}, ...extraColumns]},
  step: {kind: 'set', target: {parameter: targetParameter, typeId}, property: property.name, value: {parameter: valueParameter}},
  separationOfDuties: !!separationOfDuties, proposalTtlSeconds, approvalTtlSeconds, timeoutSeconds,
});
// The If-Match of an edit is the version being replaced; a new action type has none.
export const definitionVersionNumber = version => Number(String(version).replace(/^v/, ''));

// ---- Proposals (POST /v1/action-proposals) ----
const INTEGER = /^-?(0|[1-9][0-9]*)$/, DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
// Text typed in a form -> TypedValue of the column, or {error}. Empty is {empty:true} so the caller can leave a nullable value out.
export function typedValue(column, raw, timezone = 'UTC') {
  if(raw&&typeof raw==='object'&&raw.type==='null')return column.nullable===true?{value:{type:'null',value:null}}:{error:phrase('Required')};
  if (raw && typeof raw === 'object' && (raw.type === column.type || raw.type==='null'&&column.nullable)) return {value: raw};
  if (column.type === 'boolean') return {value: {type: 'boolean', value: raw === true || raw === 'true'}};
  const text = String(raw ?? '').trim();
  if (!text) return column.nullable ? {empty: true} : {error: phrase('Required')};
  if (column.type === 'string') return {value: {type: 'string', value: String(raw)}};
  if (column.type === 'integer') return INTEGER.test(text) ? {value: {type: 'integer', value: text}} : {error: phrase('Enter a whole number')};
  if (column.type === 'decimal') return DECIMAL.test(text) ? {value: {type: 'decimal', value: text}} : {error: phrase('Enter a number')};
  if(column.type==='double'){try{return {value:toTyped('double',text)};}catch{return {error:phrase('Enter a finite number')};}}
  if (column.type === 'date') return DATE.test(text) && Number.isFinite(Date.parse(text)) ? {value: {type: 'date', value: text}} : {error: phrase('Enter a date')};
  if (column.type === 'timestamp') { const at = Date.parse(text); return Number.isFinite(at) ? {value: {type: 'timestamp', value: new Date(at).toISOString(), timezone}} : {error: phrase('Enter a date and time')}; }
  return {error: phrase('This type is not supported')};
}
// definition: the row of actions-api; target: {parameter, ref} with the ObjectRef read; values: parameter name -> raw form value.
export function proposalBody(definition, targetParameter, objectRef, values, timezone) {
  const input = {[targetParameter]: {type: 'string', value: objectRef.objectId}}, errors = {};
  for (const column of definition.inputs) {
    if (column.name === targetParameter) continue;
    const typed = typedValue(column, values[column.name], timezone);
    if (typed.error) errors[column.name] = typed.error; else if (!typed.empty) input[column.name] = typed.value;
  }
  if (Object.keys(errors).length) return {errors};
  return {body: {definition: definition.ref, input, readSet: [objectRef]}};
}
