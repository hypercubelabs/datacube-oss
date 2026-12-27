// File connector types, limits and normalization. Validate requests before inserting rows in dados.connectors.
// The sandbox configuration must use the same keys as connectors/file/ingest.py. This module performs no database operations.
import { Refusal, canonical, isValid } from '@datacube/contracts-ts';
import type { ContractName } from '@datacube/contracts-ts';
import { isPortablePattern } from './pattern.ts';
import type { ConnectorRequest, FileColumnRule, FileConnectorParams, IngestionReceipt, LogicalColumn, Principal } from '@datacube/contracts-ts';

/**
 * * Ingestion limits. A file passes INTEIRO by an execution of python-sandbox (Python pure, networkless): bytes enter by the default worker input (teto 16
 * MiB, `MAX_FILES` of workers/python/worker.py) and the Parquet of the load is recorded in the container tmpfs (16 MiB, `tmpfsBytes` of the adapter) and needs
 * to fit in `budget.outputBytes`. Therefore the file and output stop at 16 MiB. Measured with the actual connector (CSV catalog with 11 columns, ~500 bytes
 * per line): 16 MB / 32 thousand lines validate in ~1,5 CPU s with peak of ~135 MB and load in ~3 s with peak of ~170 MB, within the 256 MiB of the budget.
 * Memory grows with the number of CELLS (~200 bytes per cell in analysis), not only with the bytes: `maxRows` protects budget. Going beyond 16 MiB requires
 * changing architecture (README, "Limits and configuration").
 */
export interface IngestionLimits {
  /** Maximum size of the file sent in bytes. Default and limit: 16 MiB (worker input file). By screen, the file arrives in parts of 512 KiB (chunked.ts). The Parquet of the load (without compression) is close to the size of the text CSV and can pass it in numerical columns; it needs to fit in `budget.outputBytes`: validation refuses what does not fit (`saida_grande_demais`). */
  maxFileBytes: number;
  /** Lines per file (the function above refuses). Default 100 000. */
  maxRows: number;
  /** Characters per line of CSV; the larger line goes into quarantine. Standard 65 536. */
  maxLineChars: number;
  /** Quarantine lines that the guard receipt (the count is always accurate). Standard 50, up to 200. */
  quarantineSample: number;
  /** Object storage (DAT-147): Largest file read directly from the buffer in the server reading, bytes. Pattern and limit: 16 MiB (the worker input file limit), the same as the screen upload. The interactive operation `fetch` of the screen (OBJECT_STORAGE_MAX_BYTES, 512 KiB) only brings the beginning of the file to propose the columns. */
  objectStorageMaxBytes: number;
  /** Object storage (DAT-147): files per read (various files or prefix). Default 50, up to 500. */
  objectStorageMaxFiles: number;
  /** Budget of each execution (validation and load). It fits in the smallest limit between the configuration of the execution service and the pool (both 16 MiB output, 256 MiB memory in the compact pool). */
  budget: { cpuMillis: number; memoryBytes: number; timeoutSeconds: number; outputBytes: number };
}

export const defaultLimits: IngestionLimits = {
  maxFileBytes: 16 * 1024 ** 2,
  maxRows: 100_000,
  maxLineChars: 65_536,
  quarantineSample: 50,
  objectStorageMaxBytes: 16 * 1024 ** 2,
  objectStorageMaxFiles: 50,
  budget: { cpuMillis: 30_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 120, outputBytes: 16 * 1024 ** 2 },
};

export function resolveLimits(overrides: Partial<IngestionLimits> = {}): IngestionLimits {
  const limits: IngestionLimits = { ...defaultLimits, ...overrides, budget: { ...defaultLimits.budget, ...overrides.budget } };
  const positive: Array<[string, number]> = [['maxFileBytes', limits.maxFileBytes], ['maxRows', limits.maxRows], ['maxLineChars', limits.maxLineChars], ['objectStorageMaxBytes', limits.objectStorageMaxBytes], ['objectStorageMaxFiles', limits.objectStorageMaxFiles], ['cpuMillis', limits.budget.cpuMillis], ['memoryBytes', limits.budget.memoryBytes], ['timeoutSeconds', limits.budget.timeoutSeconds], ['outputBytes', limits.budget.outputBytes]];
  for (const [name, value] of positive) if (!Number.isInteger(value) || value < 1) throw new RangeError(`${name} needs to be positive integer`);
  if (limits.maxFileBytes > 16 * 1024 ** 2) throw new RangeError('maxFileBytes above the worker ceiling (16 MiB)');
  if (limits.budget.outputBytes > 16 * 1024 ** 2) throw new RangeError('outputBytes above worker tmpfs (16 MiB)');
  if (limits.objectStorageMaxBytes > 16 * 1024 ** 2) throw new RangeError('objectStorageMaxBytes above the worker ceiling (16 MiB)');
  if (limits.objectStorageMaxFiles > 500) throw new RangeError('objectStorageMaxFiles up to 500');
  if (limits.maxRows > 200_000 || limits.maxLineChars > 1_048_576) throw new RangeError('maxRows until 200000 and maxLineChars until 1048576');
  if (!Number.isInteger(limits.quarantineSample) || limits.quarantineSample < 0 || limits.quarantineSample > 200) throw new RangeError('quarantineSample from 0 to 200');
  return limits;
}

const envLimits: Array<[string, (limits: Partial<IngestionLimits>, value: number) => void]> = [
  ['DATACUBE_INGEST_MAX_FILE_BYTES', (limits, value) => { limits.maxFileBytes = value; }],
  ['DATACUBE_OBJECT_STORAGE_MAX_BYTES', (limits, value) => { limits.objectStorageMaxBytes = value; }],
  ['DATACUBE_OBJECT_STORAGE_MAX_FILES', (limits, value) => { limits.objectStorageMaxFiles = value; }],
  ['DATACUBE_INGEST_MAX_ROWS', (limits, value) => { limits.maxRows = value; }],
  ['DATACUBE_INGEST_MAX_LINE_CHARS', (limits, value) => { limits.maxLineChars = value; }],
  ['DATACUBE_INGEST_QUARANTINE_SAMPLE', (limits, value) => { limits.quarantineSample = value; }],
  ['DATACUBE_INGEST_OUTPUT_BYTES', (limits, value) => { limits.budget = { ...limits.budget, outputBytes: value } as IngestionLimits['budget']; }],
  ['DATACUBE_INGEST_MEMORY_BYTES', (limits, value) => { limits.budget = { ...limits.budget, memoryBytes: value } as IngestionLimits['budget']; }],
  ['DATACUBE_INGEST_TIMEOUT_SECONDS', (limits, value) => { limits.budget = { ...limits.budget, timeoutSeconds: value } as IngestionLimits['budget']; }],
];

/**
 * * Limits by environment (the API and the dispatcher read the MESMAS variables: the load repeats the reading of the validation with the same configuration). Value that is not
 * positive integer is ascent error. The budget (output, memory, time) still needs to fit into the limits of the execution service and pool, or admission refusal.
 */
export function limitsFromEnv(env: Record<string, string | undefined>): Partial<IngestionLimits> {
  const limits: Partial<IngestionLimits> = {};
  for (const [name, apply] of envLimits) {
    const text = env[name];
    if (text === undefined || text === '') continue;
    if (!/^[1-9][0-9]{0,15}$/.test(text)) throw new RangeError(`${name} needs to be a positive integer`);
    apply(limits, Number(text));
  }
  resolveLimits(limits);
  return limits;
}

export type FileFormat = 'csv' | 'json' | 'parquet' | 'xlsx' | 'text' | 'xml' | 'avro';

/** States stored in dados.imports. Receipts show validated uploads awaiting publication (ready) as publishing. */
export type ImportState = 'validating' | 'drift_pending' | 'ready' | 'publishing' | 'published' | 'duplicate' | 'discarded' | 'rejected' | 'failed';
export type ImportReason = NonNullable<IngestionReceipt['reason']>;
export type DriftDecision = 'evolve' | 'new_version' | 'reject';

export const terminalImportStates: readonly ImportState[] = ['published', 'duplicate', 'discarded', 'rejected', 'failed'];

/** Connector parameters with all fields filled (which the server saves and returns). */
/** All parameters filled; `sheet` (Excel tab) only exists when the format is xlsx and someone has chosen a tab. */
export type FullFileParams = Required<Omit<FileConnectorParams, 'sheet'>> & Pick<FileConnectorParams, 'sheet'>;

export const fileDefaults = { encoding: 'utf-8', separator: ',', decimalSeparator: '.', thousandsSeparator: '', dateFormat: 'yyyy-mm-dd', multilineFields: false } as const;

/** What the `spec` (jsonb) guard connector: the rest of ConnectorSpec (reference, source, delivery...) the server mounts in reading. */
export interface StoredSpec {
  mode: 'incremental';
  /** Fixed on connector; absent on legacy connectors = append. */
  publication?: 'replace_snapshot';
  schemaDrift: ConnectorRequest['schemaDrift'];
  dedupeKeys: string[];
  file: FullFileParams;
}

export interface ConnectorRow {
  connector_id: string;
  name: string;
  adapter: 'file';
  archived_at: Date|null;
  archived_by: string|null;
  dataset_id: string;
  schema_version: string;
  classification: ConnectorRequest['classification'];
  spec: StoredSpec;
  revision: number;
  owner_subject_id: string;
  created_at: Date;
  updated_at: Date;
}

export interface ImportRow {
  import_id: string;
  connector_id: string;
  dataset_id: string;
  file_name: string;
  file_size: string | number;
  file_format: FileFormat;
  file_sha256: string;
  staged_key: string | null;
  subject_id: string;
  principal: Principal;
  config: FullFileParams;
  state: ImportState;
  reason: ImportReason | null;
  decision: DriftDecision | null;
  decided_by: string | null;
  duplicate_of: string | null;
  validate_run_id: string | null;
  publish_run_id: string | null;
  target_dataset_id: string | null;
  report: StoredReport | null;
  accepted_digest: string | null;
  applied: boolean;
  snapshot: IngestionReceipt['snapshot'];
  dataset_version: string | null;
  lineage_id: string | null;
  schema_version: string | null;
  /** How many times the load was resent because the workspace policy changed during execution (DAT-149). */
  publish_attempts: number;
  /** Direct Object Storage (DAT-147) reading to which the shipment belongs; null in the uploads made by the screen. */
  batch_id: string | null;
  source_key: string | null;
  source_etag: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

/** Validation report as the guard intake (already checked and drafted by the server). */
export interface StoredReport {
  fatal: string | null;
  rows: { total: number; accepted: number; quarantined: number };
  columns: LogicalColumn[];
  /** Candidate column name -> header text in the file (for the connector to recognize the column after evolving). */
  sources: Record<string, string>;
  drift: { changes: Array<{ column: string; kind: 'coluna_nova' | 'coluna_ausente' | 'tipo_alterado'; before: string | null; after: string | null; compatible: boolean }> } | null;
  quarantine: Array<{ line: number; reasons: Array<{ column: string; code: string }>; sample: Record<string, string | null> }>;
  acceptedDigest: string | null;
}

export const quarantineCodes = ['campo_obrigatorio_ausente', 'formato_invalido', 'data_invalida', 'valor_invalido', 'valor_fora_do_dominio', 'chave_duplicada', 'linha_grande_demais', 'aspas_invalidas'] as const;
export type QuarantineCode = (typeof quarantineCodes)[number];

/** Message that one reads for each reason (the same as the demonstration). */
export const quarantineMessages: Record<QuarantineCode, string> = {
  campo_obrigatorio_ausente: 'campo obrigatório vazio',
  formato_invalido: 'formato inválido',
  data_invalida: 'data inexistente ou fora do formato do arquivo',
  valor_invalido: 'número inválido',
  valor_fora_do_dominio: 'valor fora do domínio permitido',
  chave_duplicada: 'chave repetida no arquivo',
  linha_grande_demais: 'linha grande demais',
  aspas_invalidas: 'aspas que não fecham',
};

/** Validates the body against the contract v1; refuses with 400 `invalid_schema` pointing only the field, never the value. */
export function validatedRequest<T>(name: ContractName, value: unknown, field = 'body'): T {
  if (!isValid(name, value)) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
  return value as T;
}

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

/** Fills the patterns and checks what the JSON schema does not express (relationships between fields). Launch 400 with the field, never with the value. */
export function normalizeConnectorRequest(request: ConnectorRequest): { params: FullFileParams; dedupeKeys: string[]; schemaDrift: ConnectorRequest['schemaDrift'] } {
  const raw = request.file;
  const params: FullFileParams = {
    format: raw.format,
    encoding: raw.encoding ?? fileDefaults.encoding,
    separator: raw.separator ?? fileDefaults.separator,
    decimalSeparator: raw.decimalSeparator ?? fileDefaults.decimalSeparator,
    thousandsSeparator: raw.thousandsSeparator ?? fileDefaults.thousandsSeparator,
    dateFormat: raw.dateFormat ?? fileDefaults.dateFormat,
    multilineFields: raw.multilineFields ?? fileDefaults.multilineFields,
    ...(raw.sheet !== undefined ? { sheet: raw.sheet } : {}),
    columns: raw.columns,
  };
  // Excel: The cell already says the type (number with point, date as date); separators, encoding and CSV date format do not apply and stay in the patterns.
  // Text, XML and Avro (DAT-248) also: only text chooses encoding (XML declares its; Avro is binary with UTF-8 text).
  if (['text', 'xml', 'avro'].includes(params.format) && (params.separator !== fileDefaults.separator || params.decimalSeparator !== fileDefaults.decimalSeparator || params.thousandsSeparator !== fileDefaults.thousandsSeparator || params.dateFormat !== fileDefaults.dateFormat || params.multilineFields || (params.format !== 'text' && params.encoding !== fileDefaults.encoding))) throw invalid('body.file');
  if (params.format === 'xlsx' && (params.encoding !== fileDefaults.encoding || params.separator !== fileDefaults.separator || params.decimalSeparator !== fileDefaults.decimalSeparator || params.thousandsSeparator !== fileDefaults.thousandsSeparator || params.dateFormat !== fileDefaults.dateFormat || params.multilineFields)) throw invalid('body.file');
  if (params.sheet !== undefined && params.format !== 'xlsx') throw invalid('body.file.sheet');
  if (params.format !== 'json' && params.thousandsSeparator === params.decimalSeparator) throw invalid('body.file.thousandsSeparator');
  if (params.format === 'csv' && params.separator === params.decimalSeparator) throw invalid('body.file.separator');
  const names = params.columns.map(rule => rule.column.name);
  if (new Set(names).size !== names.length) throw invalid('body.file.columns');
  const sources = params.columns.map(rule => (rule.source ?? rule.column.name).toLowerCase());
  if (new Set(sources).size !== sources.length) throw invalid('body.file.columns');
  for (const [index, rule] of params.columns.entries()) assertRule(rule, params.format, `body.file.columns.${index}`);
  // The key is optional: without it there is no deduplication by key (the repeated file continues barred by digest).
  const keys = request.dedupeKeys ?? [];
  if (new Set(keys).size !== keys.length) throw invalid('body.dedupeKeys');
  for (const key of keys) {
    const rule = params.columns.find(candidate => candidate.column.name === key);
    // The key identifies the fact: column that does not exist or accepts void does not serve.
    if (!rule || rule.column.nullable) throw invalid('body.dedupeKeys');
  }
  if (Buffer.byteLength(canonical(workerConfig(params, keys, defaultLimits))) > 60_000) throw invalid('body.file');
  return { params, dedupeKeys: keys, schemaDrift: request.schemaDrift };
}

function assertRule(rule: FileColumnRule, format: FileFormat, field: string): void {
  const { column } = rule;
  // The file function (connectors/file/ingest.py) only understands string, integer, decimal, boolean, date, timestamp and binary: double and geometry would be accepted here and would fail to validate.
  // geometry is also not certified by the writer of Parquet or the adaptor; binary does not come from text.
  if (column.type === 'geometry' || column.type === 'double' || (column.type === 'binary' && format !== 'parquet')) throw invalid(`${field}.column.type`);
  if (column.type === 'timestamp' && column.timezone !== 'UTC') throw invalid(`${field}.column.timezone`);
  if (column.type === 'decimal' && ((column.precision ?? 0) > 18 || (column.scale ?? 0) > (column.precision ?? 0))) throw invalid(`${field}.column.precision`);
  // The default runs in Python and is checked here in JavaScript: only the common subset of the two, without catastrophic backtracking.
  if (rule.pattern !== undefined && !isPortablePattern(rule.pattern)) throw invalid(`${field}.pattern`);
  const numeric = column.type === 'integer' || column.type === 'decimal';
  if (!numeric && (rule.min !== undefined || rule.max !== undefined || rule.exclusiveMin !== undefined)) throw invalid(`${field}.min`);
}

/** Configuration that the function receives (`config` parameter, JSON). Keys are those of connectors/file/ingest.py. */
export function workerConfig(params: FullFileParams, dedupeKeys: string[], limits: IngestionLimits, maxOutputBytes: number = limits.budget.outputBytes): Record<string, unknown> {
  return {
    format: params.format,
    encoding: params.encoding,
    separator: params.separator,
    decimalSeparator: params.decimalSeparator,
    thousandsSeparator: params.thousandsSeparator,
    dateFormat: params.dateFormat,
    multilineFields: params.multilineFields,
    ...(params.sheet !== undefined ? { sheet: params.sheet } : {}),
    columns: params.columns,
    dedupeKeys,
    // maxOutputBytes: validation refuses the file whose Parquet would not fit on output of the load (the same budget as the load receives).
    limits: { maxRows: limits.maxRows, maxLineChars: limits.maxLineChars, quarantineSample: limits.quarantineSample, maxOutputBytes },
  };
}

/**
 * * Budget of executions of a shipment coming from Object Storage (DAT-147): the file can have several MiB, then output (Parquet without compression, 2-4 times the text) and time
 * follow its size, always inside the worker's limits (16 MiB output) and never below the standard budget. The limit of the execution service and pool continues to be valid on admission.
 */
export function objectBudget(limits: IngestionLimits, size: number): IngestionLimits['budget'] {
  const base = limits.budget;
  return { ...base, outputBytes: Math.max(base.outputBytes, Math.min(16 * 1024 ** 2, size * 4 + 262_144)), timeoutSeconds: Math.max(base.timeoutSeconds, Math.min(120, 60 + Math.ceil(size / 65_536))) };
}

/** Schema version labels: `1.0` -> evolve `1.1`; new version `2.0` (like demonstration). */
export function bumpSchemaVersion(version: string, kind: 'minor' | 'major'): string {
  const match = /^([0-9]+)\.([0-9]+)$/.exec(version);
  const [major, minor] = match ? [Number(match[1]), Number(match[2])] : [1, 0];
  return kind === 'major' ? `${major + 1}.0` : `${major}.${minor + 1}`;
}
