// Fictional, portable sample. CSV files are ordinary inputs to the ingestion API.
const column = (name, type = 'string', extra = {}) => ({ name, type, nullable: false, ...extra });
// Operational properties start empty and are the only ones an Action or Function may change (the source columns come from the CSV and stay read-only).
const operational = (name, displayName) => ({ column: { name, type: 'string', nullable: true }, owner: 'operational', derivation: null, displayName });
const sample = [column('is_example', 'boolean'), column('sample_label')];
export const packageId = 'foundation-example-v1';
export const humiditySeries=dataset=>({name:'humidity',displayName:'Relative humidity (example)',description:'Fictional foundation sample.',unit:'%',seriesIdProperty:'unit_id',dataset:{...dataset,version:'current'},seriesIdColumn:'unit_id',timestampColumn:'observed_at',valueColumn:'relative_humidity',valueType:{type:'decimal',precision:6,scale:2}});
export const datasets = [
  {
    key: 'units', file: 'units.csv', rows: 3, primaryKey: 'unit_id', title: 'name', typeId: 'example-unit', displayName: 'Unit (example)', pluralName: 'Units (example)', icon: 'building',
    columns: [column('unit_id'), column('name'), column('city'), column('latitude', 'decimal', { precision: 9, scale: 6 }), column('longitude', 'decimal', { precision: 9, scale: 6 }), ...sample],
  },
  {
    key: 'collection', file: 'collection.csv', rows: 6, primaryKey: 'item_id', title: 'title', typeId: 'example-collection-item', displayName: 'Collection item (example)', pluralName: 'Collection items (example)', icon: 'box',
    columns: [column('item_id'), column('title'), column('category'), column('unit_id'), column('condition'), column('insured_value', 'decimal', { precision: 12, scale: 2 }), column('image_release', 'string', { nullable: true }), ...sample],
    operational: [operational('image_release_decision', 'Image release decision')],
  },
  {
    key: 'loans', file: 'loans.csv', rows: 3, primaryKey: 'loan_id', title: 'reference', typeId: 'example-loan', displayName: 'Loan (example)', pluralName: 'Loans (example)', icon: 'calendar',
    columns: [column('loan_id'), column('reference'), column('item_id'), column('unit_id'), column('borrower'), column('due_date', 'date'), column('status'), ...sample],
    operational: [operational('loan_status', 'Loan status')],
  },
  {
    key: 'climate', file: 'climate.csv', rows: 8, primaryKey: 'reading_id', title: 'reading_id', typeId: 'example-climate-reading', displayName: 'Climate reading (example)', pluralName: 'Climate readings (example)', icon: 'clock',
    // Each reading points to the unit that holds the sensor (the unit type is created first), so a reading can be followed to its unit.
    relations: [{ name: 'unit', sourceProperty: 'unit_id', target: 'units', displayName: 'Unit', inverseDisplayName: 'Climate readings' }],
    operational: [operational('inspection_status', 'Inspection status')],
    columns: [column('reading_id'), column('unit_id'), column('observed_at', 'timestamp', { timezone: 'UTC' }), column('temperature_c', 'decimal', { precision: 6, scale: 2 }), column('relative_humidity', 'decimal', { precision: 6, scale: 2 }), ...sample],
  },
];

export function connectorRequest(dataset) {
  return {
    name: `Foundation example — ${dataset.key}`, adapter: 'file', classification: 'internal',
    dedupeKeys: [dataset.primaryKey], schemaDrift: 'nullable_addition',
    file: { format: 'csv', encoding: 'utf-8', separator: ',', decimalSeparator: '.', thousandsSeparator: '', dateFormat: 'yyyy-mm-dd', columns: dataset.columns.map(column => ({ column })) },
  };
}

/** `targets` maps a dataset key to the reference of the object type already created for it (needed by the relations). */
export function objectTypeRequest(dataset, datasetRef, targets = {}) {
  return {
    typeId: dataset.typeId, displayName: dataset.displayName, pluralName: dataset.pluralName,
    description: 'Fictional foundation sample. Every record is explicitly marked as an example.',
    icon: dataset.icon, identifierProperty: dataset.primaryKey, titleProperty: dataset.title,
    properties: [...dataset.columns.map(column => ({ column, owner: 'source', derivation: null })), ...(dataset.operational ?? [])],
    interfaces: [],
    relations: (dataset.relations ?? []).map(({ name, sourceProperty, target, displayName, inverseDisplayName }) => ({ name, targetType: { ...targets[target], version: 'current' }, cardinality: 'one', onDelete: 'unlink', sourceProperty, displayName, inverseDisplayName })), projection: { dataset: datasetRef, strategy: 'materialized' },
  };
}
