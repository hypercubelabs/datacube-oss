// Engine dialect definition profile: What types of artifact the engine performs and how to read the body published.
// Validate the request body strictly at registration or admission and again in the dispatcher with the same function.
// Invalid requests never reach the worker.
import { digest, isValid } from '@datacube/contracts-ts';
import { isMetricDependency } from '@datacube/queries/metric-guard';
import type { MetricDependency } from '@datacube/queries/metric-guard';
import type { InputContract, LogicalColumn, LogicalSchema, ParameterValues, SecretRef, TypedValue,ResourceRef, RuntimeSelection } from '@datacube/contracts-ts';

/** Dataset that the function declares writing: id (also the name of the `<id>.parquet` file) and logical schema of output. */
export interface DeclaredOutput {
  dataset: string;
  /** Canon address in new settings; the old string form is local to run. */
  resource?:ResourceRef;
  schema: LogicalSchema;
  /** Absent in old settings = append. Only immutable definition chooses. */
  operation?: 'append' | 'replace_snapshot';
}

export interface FunctionDefinition {
  /** `typescript` (DAT-110): JavaScript already compiled from TypeScript when publishing, runtime node-22. */
  language: 'python' | 'typescript';
  runtime?: RuntimeSelection;
  /** Name of function called `entrypoint(parameters, secrets)`. */
  entrypoint: string;
  source: string;
  /** SecretRefs that the function declares; they have seen `ExecutionSpec.secrets` and only these can be solved. */
  secrets: SecretRef[];
  /** Output datasets that the function declares; they have seen `ExecutionSpec.outputs` (commit publishing scope). */
  outputs: DeclaredOutput[];
}

/**
 * Published SQL query artifact (query, DAT-39) containing SQL, readable datasets and the parameter contract.
 * It contains no secrets and declares no output table. Store the temporary result in dados.results at run commit.
 * The engine worker uses entrypoint only as a label.
 */
export interface QueryDefinition {
  language: 'sql';
  runtime?: RuntimeSelection;
  entrypoint: 'query';
  source: string;
  secrets: SecretRef[];
  outputs: DeclaredOutput[];
  /** Ids of datasets that the query declares to read. Every run entry needs to be here ("read only on declared assets"). */
  datasets: string[];
  datasetRefs?:ResourceRef[];
  parameters: InputContract;
  parameterDefaults?: ParameterValues;
  /** Metric views compiled in the artifact. Admission, commit and reading of
   * the result revalidate these dependencies under effective identity. */
  metricDependencies?: MetricDependency[];
}

/** What the engine can run: a Python function or an SQL query. */
export type ExecutableDefinition = FunctionDefinition | QueryDefinition;

export interface DefinitionProfile {
  definitionKinds: readonly string[];
  parse(content: string | null): ExecutableDefinition | null;
  /** Budget memory floor for this engine (DuckDB does not go up with less). Pattern: the general floor of the configuration. */
  minMemoryBytes?: number;
  /** Budget memory limit for this engine: Runtime profile in the dispatcher (`sandbox.maxMemoryBytes` of adapter.json; a test checks that are equal). */
  maxMemoryBytes?: number;
}

const entrypointPattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const maxSourceChars = 262_144;
export const maxDeclaredSecrets = 32;
/** In F1 a run publishes a dataset at most: the commit route (`SnapshotCommit`) takes one, and the run ends `succeeded` in the first commit. */
export const maxDeclaredOutputs = 1;
/** The output dataset id is also the filename of the function that saves in tmpfs; so the default is narrower than the contract. */
export const outputDatasetPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Types that the worker's Parquet writer and Iceberg adapter certify (without `geometry`; timestamp only in UTC; decimal up to 18 digits). */
const outputTypes: ReadonlySet<string> = new Set(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp', 'binary']);

function parseOutputs(value: unknown): DeclaredOutput[] | null {
  if (!Array.isArray(value) || value.length > maxDeclaredOutputs) return null;
  const outputs: DeclaredOutput[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const { dataset, schema, operation, ...rest } = item as Record<string, unknown>;
    if (operation !== undefined && operation !== 'append' && operation !== 'replace_snapshot') return null;
    const resource=isValid('ResourceRef',dataset)?dataset as ResourceRef:null;
    const datasetId=resource?.id??dataset;
    if (Object.keys(rest).length > 0 || typeof datasetId !== 'string' || !outputDatasetPattern.test(datasetId) || !isValid('LogicalSchema', schema)||resource&&(resource.kind!=='dataset'||resource.version!=='current')) return null;
    const columns = (schema as LogicalSchema).columns;
    if (new Set(columns.map(column => column.name)).size !== columns.length) return null;
    for (const column of columns) {
      if (!outputTypes.has(column.type)) return null;
      if (column.type === 'timestamp' && column.timezone !== 'UTC') return null;
      if (column.type === 'decimal' && ((column.precision ?? 0) > 18 || (column.scale ?? 0) > (column.precision ?? 0))) return null;
    }
    outputs.push({ dataset:datasetId, ...(resource?{resource}:{}),schema: schema as LogicalSchema, ...(operation ? { operation } : {}) });
  }
  if (new Set(outputs.map(output => output.dataset)).size !== outputs.length) return null;
  return outputs;
}

/**
 * *`{"language":"python","entrypoint":"main","source":"...","secrets":[SecretRef...],"outputs":[{"dataset":"id","schema":LogicalSchema}]}`
 * body; any wrong or more key refuses. `secrets` and `outputs` are optional.
 */
export function parsePythonFunction(content: string | null): FunctionDefinition | null {
  if (content === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some(key => !['language', 'entrypoint', 'source', 'secrets', 'outputs', 'runtime'].includes(key))) return null;
  if (record.runtime !== undefined && !isValid('RuntimeSelection', record.runtime)) return null;
  const { language, entrypoint, source } = record;
  if (language !== 'python' || typeof entrypoint !== 'string' || !entrypointPattern.test(entrypoint)) return null;
  if (typeof source !== 'string' || source.length === 0 || source.length > maxSourceChars) return null;
  const secrets = record.secrets ?? [];
  if (!Array.isArray(secrets) || secrets.length > maxDeclaredSecrets || !secrets.every(item => isValid('SecretRef', item))) return null;
  // Secrets reach the worker by id (an id-> value dictionary): two SecretRefs with the same id would overwrite.
  const declared = secrets as SecretRef[];
  if (new Set(declared.map(item => item.id)).size !== declared.length) return null;
  const outputs = parseOutputs(record.outputs ?? []);
  if (outputs === null) return null;
  return { language, entrypoint, source, secrets: declared, outputs, ...(record.runtime === undefined ? {} : { runtime: record.runtime as RuntimeSelection }) };
}

/** Query without parameters: `InputContract` requires at least one column, so it declares this (boolean, annulable) and the request does not take any parameter. */
export const noParametersColumn = 'sem_parametros';
export const maxQuerySourceChars = 100_000;
export const maxQueryDatasets = 1000;
/** SQL parameter is `$nome`: the name needs to be a simple SQL identifier (the one in the contract accepts more). */
export const queryParameterPattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const queryDatasetPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const queryParameterTypes: ReadonlySet<string> = new Set(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp']);
/** DuckDB needs more memory than a small Python function: mapped library, interpreter, input tables and engine limit itself (40% of the limit). */
export const duckdbMinMemoryBytes = 256 * 1024 ** 2;
/** Memory limits of runtime profiles (`sandbox.maxMemoryBytes` of python-sandbox and duckdb adapters). */
export const pythonMaxMemoryBytes = 2 * 1024 ** 3;
export const duckdbMaxMemoryBytes = 512 * 1024 ** 2;

/** The parameter contract is well formed: the digest confers, and the names and types serve for SQL `$nome` (or is the "no parameters" contract). */
export function parametersContractIsValid(contract: unknown): contract is InputContract {
  if (!isValid('InputContract', contract)) return false;
  const { schema, schemaDigest } = contract as InputContract;
  if (digest(schema) !== schemaDigest) return false;
  const columns = schema.columns;
  // The "no parameters" contract is exactly an annulable boolean column with that name; the same name with another type (or mandatory) is not the contract, it is invalid parameter.
  if (columns.length === 1 && columns[0]!.name === noParametersColumn) return columns[0]!.type === 'boolean' && columns[0]!.nullable === true;
  return new Set(columns.map(column => column.name)).size === columns.length
    && columns.every(column => queryParameterPattern.test(column.name) && queryParameterTypes.has(column.type) && column.name !== noParametersColumn);
}

/** The values of the application are in agreement with the contract: exactly the parameters declared, each of the type of the column (no column only annuable). */
/** Same rule for values sent and defaults persisted: type, nullity and limits declared in column. */
export function parameterValueMatches(column: LogicalColumn, value: TypedValue): boolean {
  if (value.type === 'null') return column.nullable;
  if (value.type !== column.type) return false;
  if (value.type === 'decimal') {
    const match = /^-?((?:0|[1-9][0-9]*))(?:\.([0-9]+))?$/.exec(value.value);
    const precision = column.precision ?? 0;
    const scale = column.scale ?? 0;
    const integer = (match?.[1] ?? '0').replace(/^0+/, '') || '0';
    return match !== null && integer.length <= precision - scale && (match[2]?.length ?? 0) <= scale;
  }
  if (value.type === 'timestamp') return value.timezone === column.timezone;
  return true;
}

export function parametersMatch(contract: InputContract, values: Record<string, { type: string; value?: unknown }>): boolean {
  const columns = contract.schema.columns;
  if (columns.length === 1 && columns[0]!.name === noParametersColumn) return Object.keys(values).length === 0;
  const names = new Set(columns.map(column => column.name));
  if (Object.keys(values).some(name => !names.has(name))) return false;
  return columns.every(column => {
    const value = values[column.name];
    if (value === undefined) return false;
    return isValid('TypedValue', value) && parameterValueMatches(column, value as TypedValue);
  });
}

/**
 * * `{"language":"sql","dialect":"duckdb","sql":"...","datasets":["id",...],"parameters":InputContract}` body; any wrong key or more refuses. The dialect is
 * that of the engine (the `duckdb` profile); the SQL text is validated by the engine itself, which only accepts a SELECT.
 */
export function parseSqlQuery(content: string | null): QueryDefinition | null {
  if (content === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['language', 'dialect', 'sql', 'datasets', 'datasetRefs', 'parameters', 'parameterDefaults', 'metricDependencies', 'runtime'].includes(key))) return null;
  if (record.runtime !== undefined && !isValid('RuntimeSelection', record.runtime)) return null;
  const { language, dialect, sql, datasets, datasetRefs, parameters, parameterDefaults, metricDependencies } = record;
  if (language !== 'sql' || dialect !== 'duckdb' || typeof sql !== 'string' || sql.trim().length === 0 || sql.length > maxQuerySourceChars || sql.includes('\u0000')) return null;
  if (!Array.isArray(datasets) || datasets.length > maxQueryDatasets || !datasets.every(id => typeof id === 'string' && queryDatasetPattern.test(id)) || new Set(datasets).size !== datasets.length) return null;
  if(datasetRefs!==undefined&&(!Array.isArray(datasetRefs)||datasetRefs.length!==datasets.length||datasetRefs.some((r,n)=>!isValid('ResourceRef',r)||r.kind!=='dataset'||r.id!==datasets[n]||r.version!=='current')))return null;
  if (!parametersContractIsValid(parameters)) return null;
  if (parameterDefaults !== undefined && !isValid('ParameterValues', parameterDefaults)) return null;
  if (metricDependencies !== undefined && (!Array.isArray(metricDependencies) || !metricDependencies.every(isMetricDependency))) return null;
  return { ...(record.runtime === undefined ? {} : { runtime: record.runtime as RuntimeSelection }), language: 'sql', entrypoint: 'query', source: sql, secrets: [], outputs: [], datasets: datasets as string[], ...(datasetRefs===undefined?{}:{datasetRefs:datasetRefs as ResourceRef[]}),parameters, ...(parameterDefaults === undefined ? {} : { parameterDefaults: parameterDefaults as ParameterValues }), ...(metricDependencies === undefined ? {} : { metricDependencies: metricDependencies as MetricDependency[] }) };
}

/** The limit and memory floor of the runtime node-22 (adapter node-22: two processes of V8, supervisor and son). */
export const nodeMaxMemoryBytes = 1024 ** 3;
export const nodeMinMemoryBytes = 128 * 1024 ** 2;
const jsEntrypointPattern = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

/**
 * * `{"language":"typescript","entrypoint":"main","source":"<módulo ES em JavaScript>"}` Body (DAT-110/DAT-120): The server compiled TypeScript when publishing
 * the version; sandbox only runs JavaScript. No secrets and no output in table; any more key refuses.
 */
export function parseTypeScriptFunction(content: string | null): FunctionDefinition | null {
  if (content === null) return null;
  let value: unknown;
  try { value = JSON.parse(content); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['language', 'entrypoint', 'source', 'runtime'].includes(key))) return null;
  if (record.runtime !== undefined && !isValid('RuntimeSelection', record.runtime)) return null;
  const { language, entrypoint, source } = record;
  if (language !== 'typescript' || typeof entrypoint !== 'string' || !jsEntrypointPattern.test(entrypoint)) return null;
  if (typeof source !== 'string' || source.length === 0 || source.length > maxSourceChars) return null;
  return { language, entrypoint, source, secrets: [], outputs: [], ...(record.runtime === undefined ? {} : { runtime: record.runtime as RuntimeSelection }) };
}

export const profiles: Readonly<Record<string, DefinitionProfile>> = {
  // `function` (DAT-120): version of a Function on ontology, runtime python-3.12 or python-3.12-data (the two engines have the `python` dialect).
  python: { definitionKinds: ['action', 'notebook', 'pipeline', 'function', 'file'], parse: parsePythonFunction, maxMemoryBytes: pythonMaxMemoryBytes },
  typescript: { definitionKinds: ['function'], parse: parseTypeScriptFunction, minMemoryBytes: nodeMinMemoryBytes, maxMemoryBytes: nodeMaxMemoryBytes },
  duckdb: { definitionKinds: ['query'], parse: parseSqlQuery, minMemoryBytes: duckdbMinMemoryBytes, maxMemoryBytes: duckdbMaxMemoryBytes },
};
