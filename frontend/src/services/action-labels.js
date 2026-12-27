// Pilot validation: the names that Actions screens show. The technical name (API name) is for rules, API and Tess;
// who uses sees the name of display of action, parameters, properties and bonds, and the title of objects (as in Foundry).
import {realState} from './dx-real.js';
import {objectLabel} from './object-label.js';
import {ontologyApi} from './ontology-api.js';
import {interfaceState} from './ontology-interfaces-api.js';
import {ruleSummary, sourceText} from './action-rules.js';
import {formatCurrency} from '../core/i18n.js';

const ascii = text => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
// "Register loan" → "registrar-emprestimo": API name of a type of action, made from the display name.
export const actionApiName = label => ascii(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 64).replace(/-+$/, '');
// "Exit date" → "dataDeSaida": API name of a parameter.
export const parameterApiName = label => ascii(label).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
  .map((word, i) => i ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word.toLowerCase()).join('').replace(/^[^A-Za-z]+/, '').slice(0, 64);

const typeOf = typeId => realState.types.find(t => t.id === typeId);
const propertyOf = (typeId, name) => typeOf(typeId)?.properties?.find(p => p.name === name);
export const definitionOf = id => realState.definitions.find(d => d.id === id);
/** Action display name (the definition this session reads); without it, the technical name. */
export const actionLabel = (id, definition = definitionOf(id)) => definition?.displayName || id;
export const parameterLabel = p => p?.displayName || p?.name || '';
/** Type by display name; in an interface parameter, the interface name. No read, id. */
export const typeLabel = typeId => typeOf(typeId)?.displayName || interfaceState.items.find(i => i.ref?.id === typeId)?.displayName || typeId;
export const propertyLabel = (typeId, name) => propertyOf(typeId, name)?.displayName || name;
/**
 * * Name of the link as the rest of the ontology shows: the display name seen from the source type and the inverse name seen from the other
 * side (inverse = true). No display name, the API name of the relation.
 */
export function relationLabel(typeId, relation, inverse = false) {
  const r = typeOf(typeId)?.relations?.find(x => x.name === relation);
  return (inverse ? r?.inverseDisplayName || r?.displayName : r?.displayName) || relation || '';
}
/** Object title by title property of type (already filtered by the API of objects); without it, key. */
export const recordTitle = record => record ? objectLabel(typeOf(record.typeId), record.properties, record.id) : '';

/** Display names for the rule summaries and value source (services/action-rules.js) from the action parameters. */
export function actionNames(parameters = []) {
  const param = name => parameters.find(p => p.name === name);
  return {
    parameter: name => parameterLabel(param(name)) || name,
    property: (name, property) => param(name)?.typeId ? propertyLabel(param(name).typeId, property) : property,
    type: typeLabel,
    relation: relationLabel,
  };
}
export const ruleLabel = (rule, parameters = []) => ruleSummary(rule, parameters, actionNames(parameters));
export const sourceLabel = (source, parameters = []) => sourceText(source, actionNames(parameters));

/**
 * * Value of a property as text, with the formatting that the modeler chose (Value formatting → Currency) and in the language of the interface.
 * No formatting, or empty value, the value returns as it came (who calls decides how to show void).
 */
export function valueText(typeId, property, value) {
  const f = propertyOf(typeId, property)?.valueFormatting;
  return f?.kind === 'currency' && value !== null && value !== undefined && value !== '' && typeof value !== 'object' ? formatCurrency(value, f) : value;
}

/**
 * * Object titles (id → title) read by the API of objects in the concrete type of each; what the person does not read, or has been deleted, is
 * empty (screen shows key). Read at most `limit` new objects at a time.
 */
export async function objectTitles(ids, known = {}, signal, limit = 100) {
  const titles = {...known}, wanted = [...new Set(ids)].filter(id => id && !(id in titles)).slice(0, limit);
  await Promise.all(wanted.map(async id => { try { titles[id] = recordTitle(await ontologyApi.object(id, signal)); } catch { titles[id] = ''; } }));
  return titles;
}
