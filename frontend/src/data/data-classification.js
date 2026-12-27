// Pure data and body builders of Data Classification (no imports, so Node tests can load them).
export const FRAMEWORKS = Object.freeze([
  ['PII', 'PII'], ['PCI DSS', 'PCI DSS'], ['GDPR', 'GDPR'], ['HIPAA', 'HIPAA'], ['GLBA', 'GLBA'], ['FCRA', 'FCRA'],
  ['DPDPA', 'India DPDPA'], ['PIPEDA', 'Canada PIPEDA'], ['LFPDPPP', 'Mexico LFPDPPP'], ['FADP', 'Swiss FADP'], ['PPL', 'Israel PPL'], ['PDPL', 'UAE PDPL'],
]);
export const frameworkLabel = key => FRAMEWORKS.find(([value]) => value === key)?.[1] ?? String(key);
export const SCHEMAS_TO_SCAN = Object.freeze({all: 'All selected and future schemas', selected: 'Only selected schemas'});
export const MAX_SAMPLE_COLUMNS = 10;

// Body of PUT /v1/catalogs/{catalog}/data-classification from the dialog draft ({enabled, scope, checked:Set, schemas:[names]}).
export function configBody(draft) {
  if (!draft.enabled) return {enabled: false};
  const checked = new Set(draft.checked), names = draft.schemas;
  if (draft.scope === 'selected') return {enabled: true, scope: 'selected', schemas: names.filter(name => checked.has(name))};
  return {enabled: true, scope: 'all', schemas: [], excludedSchemas: names.filter(name => !checked.has(name))};
}
// Save is off when nothing is ticked in "Only selected schemas".
export const canSaveConfig = draft => !draft.enabled || draft.scope !== 'selected' || draft.schemas.some(name => new Set(draft.checked).has(name));
export function classifierBody({tagKey, tagValue, description, columns, createTag, runFullScan}) {
  return {tagKey, ...(tagValue ? {tagValue} : {}), description: description || '', columns: columns.slice(0, MAX_SAMPLE_COLUMNS), createTag: createTag === true, runFullScan: runFullScan === true};
}
export const classKeyName = key => String(key).replace(/^class\./, '');
export const policyPrefill = (classKey, catalog) => {
  const name = classKeyName(classKey);
  return {name: 'mask_' + name, securable: 'catalog:' + catalog, type: 'column_mask', matchColumns: [{alias: 'm', condition: `has_tag('class.${name}')`}], functionName: 'system.data_classification.mask_value', using: [{param: 'value', alias: 'm'}], toPrincipals: ['all']};
};
