// Agent Studio: request bodies and checks that need no network (tested against the v1 contract).
/** Request body of an agent from the editor's draft (only what the contract accepts). */
import {phrase} from '../core/i18n.js';
export function definitionBody(draft) {
  return {
    name: String(draft.name || '').trim(), ...(String(draft.description || '').trim() ? {description: String(draft.description).trim()} : {}), instructions: String(draft.instructions || '').trim(),
    modelPolicy: String(draft.modelPolicy || 'default').trim() || 'default',
    tools: draft.tools.map(t => ({...t})), variables: draft.variables.filter(v => v.name.trim()).map(v => ({name: v.name.trim(), description: v.description.trim() || v.name.trim()})),
  };
}
/** What the editor must have before it saves. */
export function draftError(draft) {
  if (!String(draft.name || '').trim()) return phrase('Give the agent a name.');
  if (!String(draft.instructions || '').trim()) return phrase('Write the instructions.');
  const names = draft.variables.map(v => v.name.trim()).filter(Boolean);
  if (names.some(n => !/^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(n))) return phrase('Variable names use letters, numbers and underscores.');
  if (new Set(names).size !== names.length) return phrase('Variable names must be different.');
  return '';
}
export function toolBody(kind, target, extra = {}) {
  const name = String(extra.name || '').trim() || target.label;
  if (kind === 'objects') return {kind, name, objectTypes: [target.id]};
  if (kind === 'semantic') return {kind, name, indexIds: [target.id]};
  if (kind === 'function') return {kind, name, functionId: target.id, version: target.version};
  return {kind: 'action', name, actionIds: [target.id]};
}
/** Selection text typed in the test box -> the values of the `selection` variable. */
export const idsOf = text => [...new Set(String(text || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean))].slice(0, 32);

