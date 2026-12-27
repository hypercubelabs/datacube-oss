// DAT-248 (R6A): the definition of Metric view in YAML, as the reference records (CREATE VIEW ... WITH METRICS LANGUAGE YAML).
// The text is recorded as it came; from here comes the structured definition that the compiler query (metric-compiler.ts).
// What the Datacube engine does not run is refused with motive (422 capability_unsupported), never ignored silently;
// YAML malformed or field outside the specification is 400 with the reason. Reference: "Metric view YAML syntax reference".
import { assertValid, Refusal } from '@datacube/contracts-ts';
import type { MetricViewDefinition } from '@datacube/contracts-ts';
import {validateMetricParameters} from './metric-parameters.ts';
import { formatYaml, parseYaml, YamlError } from './yaml.ts';

export const maxMetricYamlChars = 200_000;
export interface ParsedMetricYaml { definition: MetricViewDefinition; comment: string | null }

// The compiler finds field and measured by the name in lowercases (SQL word); the screen label goes in display_name.
const FIELD_NAME = /^[a-z_][a-z0-9_]{0,127}$/;
const JOIN_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const TABLE_PART = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const TOP = new Set(['version', 'comment', 'source', 'filter', 'joins', 'fields', 'dimensions', 'measures', 'parameters', 'materialization']);
const FIELD = new Set(['name', 'expr', 'comment', 'display_name', 'format', 'synonyms']);
const MEASURE = new Set([...FIELD, 'window', 'partition']);
const JOIN = new Set(['name', 'source', 'on', 'using', 'joins', 'cardinality', 'rely']);

const invalid = (field: string, message: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], { errorClass: 'parse', message });
const unsupported = (field: string, message: string) => new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }], { errorClass: 'unsupported_statement', message });
const isMap = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const where = (path: string) => `body.yaml${path ? '.' + path : ''}`;

function text(value: unknown, path: string, label: string, max = 4096): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid(where(path), `${label} must be a non-empty text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(where(path), `${label} has more than ${max} characters.`);
  return trimmed;
}
function keys(value: Record<string, unknown>, allowed: Set<string>, path: string, label: string): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw invalid(where(path ? `${path}.${key}` : key), `Unknown key "${key}" in ${label}.`);
}
function table(value: unknown, path: string, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid(where(path), `${label} must be a table name.`);
  const name = value.trim();
  if (/\s/.test(name) || /^\(/.test(name)) throw unsupported(where(path), `The Datacube engine reads ${label} from a table: use the three-part name catalog.schema.table (SQL query sources are not supported).`);
  const parts = name.split('.');
  if (parts.length !== 3 || !parts.every(part => TABLE_PART.test(part))) throw invalid(where(path), `Use the three-part name catalog.schema.table as ${label}.`);
  return name;
}

/** Field (fields/dimensions) or measure: name, expression and metadata that the reference keeps (only in YAML). */
function entry(value: unknown, path: string, measure: boolean, v11: boolean): MetricViewDefinition['measures'][number] {
  const label = measure ? 'measure' : 'field';
  if (!isMap(value)) throw invalid(where(path), `Each ${label} must be a mapping with name and expr.`);
  keys(value, measure ? MEASURE : FIELD, path, `a ${label}`);
  if (value.name === undefined || value.name === null) throw unsupported(where(`${path}.name`), `Give each ${label} a name: the Datacube engine does not derive names from expressions.`);
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!FIELD_NAME.test(name)) throw unsupported(where(`${path}.name`), `Use lowercase letters, digits and underscores in ${label} names (the label shown to people goes in display_name).`);
  const expr = text(value.expr, `${path}.expr`, `The expr of ${label} "${name}"`);
  if (/\b[A-Za-z_][A-Za-z0-9_]*\.\*/.test(expr)) throw unsupported(where(`${path}.expr`), 'Wildcard fields (source.*) are not supported: list each field.');
  if(value.window!==undefined){
    if(!v11)throw invalid(where(`${path}.window`),'window requires version 1.1.');
    if(!Array.isArray(value.window)||!value.window.length||value.window.length>8)throw invalid(where(`${path}.window`),'window must list 1 to 8 specifications.');
    for(const [index,window] of value.window.entries()){if(!isMap(window))throw invalid(where(`${path}.window.${index}`),'Each window must be a mapping.');keys(window,new Set(['order','range','semiadditive','offset']),`${path}.window.${index}`,'a window');}
  }
  for (const key of ['display_name', 'format', 'synonyms']) if (value[key] !== undefined && !v11) throw invalid(where(`${path}.${key}`), 'display_name, format and synonyms require version 1.1.');
  if (value.comment !== undefined) text(value.comment, `${path}.comment`, `The comment of ${label} "${name}"`);
  if (value.display_name !== undefined) text(value.display_name, `${path}.display_name`, `The display_name of ${label} "${name}"`, 255);
  if (value.format !== undefined && !isMap(value.format)) throw invalid(where(`${path}.format`), 'format must be a mapping.');
  if (value.synonyms !== undefined && (!Array.isArray(value.synonyms) || value.synonyms.length > 10 || value.synonyms.some(item => typeof item !== 'string' || !item.trim() || item.length > 255))) throw invalid(where(`${path}.synonyms`), 'synonyms must be a list of up to 10 texts of up to 255 characters.');
  if(value.partition!==undefined){
    if(!v11)throw invalid(where(`${path}.partition`),'partition requires version 1.1.');
    if(!isMap(value.partition))throw invalid(where(`${path}.partition`),'partition must be a mapping.');
    keys(value.partition,new Set(['include','outer_aggregate']),`${path}.partition`,'a partition');
  }
  return { name, expr, ...(value.partition===undefined?{}:{partition:value.partition as NonNullable<MetricViewDefinition['measures'][number]['partition']>}), ...(value.window===undefined?{}:{window:value.window as NonNullable<MetricViewDefinition['measures'][number]['window']>}) };
}

function joins(value: unknown): NonNullable<MetricViewDefinition['joins']> {
  if (!Array.isArray(value)) throw invalid(where('joins'), 'joins must be a list.');
  if (value.length > 10) throw unsupported(where('joins'), 'The Datacube engine runs up to 10 joins.');
  return value.map((item, index) => {
    const path = `joins.${index}`;
    if (!isMap(item)) throw invalid(where(path), 'Each join must be a mapping with name, source and on (or using).');
    keys(item, JOIN, path, 'a join');
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!JOIN_NAME.test(name)) throw invalid(where(`${path}.name`), 'Each join needs a name made of letters, digits and underscores.');
    const source = table(item.source, `${path}.source`, `the source of join "${name}"`);
    if (item.joins !== undefined) throw unsupported(where(`${path}.joins`), 'The Datacube engine runs star joins only: nested joins (snowflake) are not supported.');
    if (item.cardinality !== undefined && item.cardinality !== 'many_to_one') throw unsupported(where(`${path}.cardinality`), 'The Datacube engine runs many_to_one joins only.');
    if (item.rely !== undefined && (!isMap(item.rely) || Object.keys(item.rely).some(key => key !== 'at_most_one_match') || (item.rely.at_most_one_match !== undefined && typeof item.rely.at_most_one_match !== 'boolean'))) throw invalid(where(`${path}.rely`), 'rely accepts only at_most_one_match: true or false.');
    if ((item.on === undefined) === (item.using === undefined)) throw invalid(where(path), `Join "${name}" needs on or using (one of them).`);
    let on: string;
    if (item.on !== undefined) on = text(item.on, `${path}.on`, `The on of join "${name}"`);
    else {
      // using: the columns of the same name in both tables saw the condition that the compiler already reads.
      if (!Array.isArray(item.using) || !item.using.length || item.using.some(column => typeof column !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(column))) throw invalid(where(`${path}.using`), 'using must list column names.');
      on = (item.using as string[]).map(column => `source.${column} = ${name}.${column}`).join(' AND ');
      if (on.length > 4096) throw invalid(where(`${path}.using`), 'using has too many columns.');
    }
    return { name, source, on };
  });
}

/** Reads the YAML of the metric view and returns the definition that the engine consults; refuses what the engine does not run, with motive. */
export function parseMetricViewYaml(source: string): ParsedMetricYaml {
  if (typeof source !== 'string' || !source.trim()) throw invalid(where(''), 'The metric view YAML is empty.');
  if (source.length > maxMetricYamlChars) throw invalid(where(''), `The metric view YAML has more than ${maxMetricYamlChars} characters.`);
  let value: unknown;
  try { value = parseYaml(source); }
  catch (error) {
    if (error instanceof YamlError) throw invalid(where(''), `Invalid YAML at line ${error.line}: ${error.message}`);
    throw invalid(where(''), 'Invalid YAML.');
  }
  if (!isMap(value)) throw invalid(where(''), 'The metric view YAML must be a mapping with version, source and measures.');
  keys(value, TOP, '', 'the metric view YAML');
  const version = typeof value.version === 'number' ? String(value.version) : value.version;
  if (version !== '0.1' && version !== '1.1') throw invalid(where('version'), 'version must be 0.1 or 1.1.');
  if(value.parameters!==undefined&&(!Array.isArray(value.parameters)||value.parameters.length>50))throw invalid(where('parameters'),'Use up to 50 parameters.');
  if (value.materialization !== undefined) throw unsupported(where('materialization'), 'The Datacube engine does not materialize metric views: queries always read the source tables.');
  const comment = value.comment === undefined || value.comment === null ? null : text(value.comment, 'comment', 'comment');
  const definition: MetricViewDefinition = { version, source: table(value.source, 'source', 'the source'), dimensions: [], measures: [] };
  if (value.filter !== undefined && value.filter !== null) definition.filter = text(value.filter, 'filter', 'filter');
  if (value.joins !== undefined && value.joins !== null) { const list = joins(value.joins); if (list.length) definition.joins = list; }
  if (value.fields !== undefined && value.dimensions !== undefined) throw invalid(where('fields'), 'Use fields or dimensions, not both.');
  const fieldsKey = value.fields !== undefined ? 'fields' : 'dimensions';
  const fields = value[fieldsKey] ?? [];
  if (!Array.isArray(fields)) throw invalid(where(fieldsKey), `${fieldsKey} must be a list.`);
  if (fields.length > 100) throw unsupported(where(fieldsKey), 'The Datacube engine runs up to 100 fields.');
  definition.dimensions = fields.map((item, index) => entry(item, `${fieldsKey}.${index}`, false, version === '1.1'));
  const measures = value.measures ?? [];
  if (!Array.isArray(measures)) throw invalid(where('measures'), 'measures must be a list.');
  if (!measures.length) throw unsupported(where('measures'), 'Add at least one measure: metric views are queried with MEASURE().');
  if (measures.length > 100) throw unsupported(where('measures'), 'The Datacube engine runs up to 100 measures.');
  definition.measures = measures.map((item, index) => entry(item, `measures.${index}`, true, version === '1.1'));
  if(value.parameters!==undefined){definition.parameters=value.parameters as NonNullable<MetricViewDefinition['parameters']>;for(const [index,parameter] of definition.parameters.entries()){if(!isMap(parameter))throw invalid(where('parameters'),'Each parameter must be a mapping.');keys(parameter,new Set(['name','data_type','default']),`parameters.${index}`,'a parameter');}try{assertValid<MetricViewDefinition>('MetricViewDefinition',definition);}catch{throw invalid(where('parameters'),'Use named parameters with data types and scalar defaults.');}validateMetricParameters(definition);}
  try { return { definition: assertValid<MetricViewDefinition>('MetricViewDefinition', definition), comment }; }
  catch { throw invalid(where(''), 'The metric view YAML does not fit the metric view definition.'); }
}

/** YAML of a definition that was born without text (POST with `definition`): the same format as the editor records. */
export function metricViewYaml(definition: MetricViewDefinition, comment: string | null = null): string {
  return formatYaml({
    version: definition.version,
    ...(comment ? { comment } : {}),
    source: definition.source,
    ...(definition.parameters?.length?{parameters:definition.parameters}:{}),
    ...(definition.filter !== undefined ? { filter: definition.filter } : {}),
    ...(definition.joins?.length ? { joins: definition.joins.map(join => ({ name: join.name, source: join.source, on: join.on })) } : {}),
    dimensions: definition.dimensions.map(field => ({ name: field.name, expr: field.expr })),
    measures: definition.measures.map(measure => ({ name: measure.name, expr: measure.expr, ...(measure.partition?{partition:measure.partition}:{}), ...(measure.window?{window:measure.window}:{}) })),
  }) + '\n';
}
