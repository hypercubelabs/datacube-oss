// Pure preparation for the publisher: COMPLETA load, never append/upsert in scan order.
// The physical door still needs to adopt this contract; it is not called by the dispatcher F1.
import { canonical, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { LogicalSchema, PipelineMaterialization, PipelineQualityRule, TypedValue } from '@datacube/contracts-ts';

export interface MaterializationCandidate {
  schema: LogicalSchema;
  materialization: PipelineMaterialization;
  quality: PipelineQualityRule[];
  rows: TypedValue[][];
}
export interface PreparedMaterialization {
  operation: 'replace_snapshot';
  contentDigest: string;
  rows: TypedValue[][];
  decision: 'publish' | 'block' | 'quarantine';
  /** Rules only identifiers; no line value reaches the report. */
  violations: string[];
}
const invalid = (field: string) => new Refusal(422, 'capability_unsupported', [{ field, reason: 'invalid' }]);

/** Validates all bytes before calling any publisher. Physical order, run and Iceberg IDs do not enter the digest. */
export function prepareMaterialization(candidate: MaterializationCandidate): PreparedMaterialization {
  const { schema, materialization, quality, rows } = candidate;
  if (!isValid('LogicalSchema', schema) || !isValid('PipelineMaterialization', materialization)) throw invalid('materialization');
  if (!Array.isArray(quality) || quality.length > 100 || quality.some(rule => !isValid('PipelineQualityRule', rule))) throw invalid('quality');
  if (!Array.isArray(rows) || rows.length > 20_000) throw new Refusal(429, 'quota_exceeded');
  const names = schema.columns.map(column => column.name);
  if (names.length > 256) throw new Refusal(429, 'quota_exceeded');
  if (new Set(names).size !== names.length || new Set(quality.map(rule => rule.id)).size !== quality.length) throw invalid('schema');
  const keys = materialization.keyColumns.map(name => names.indexOf(name));
  if (keys.some(index => index < 0) || quality.some(rule => rule.column !== undefined && !names.includes(rule.column))) throw invalid('quality');
  const seen = new Set<string>();
  const sorted: Array<{ encoded: string; row: TypedValue[] }> = [];
  let bytes = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== names.length) throw invalid('rows');
    for (const [index, value] of row.entries()) {
      const column = schema.columns[index]!;
      if (!isValid('TypedValue', value) || (value.type === 'null' ? !column.nullable : value.type !== column.type)) throw invalid('rows');
      if (value.type === 'timestamp' && value.timezone !== column.timezone) throw invalid('rows');
      if (value.type === 'geometry' && value.crs !== column.crs) throw invalid('rows');
      bytes += Buffer.byteLength(canonical(value));
      if (bytes > 2 * 1024 * 1024) throw new Refusal(429, 'quota_exceeded');
    }
    // Null or repeated keys are an error of integrity even in warn mode.
    // A duplicate is never solved by the last line or removed silently.
    if (keys.some(index => row[index]!.type === 'null')) throw invalid('keys');
    const key = canonical(keys.map(index => row[index]!));
    if (seen.has(key)) throw new Refusal(409, 'snapshot_conflict', [{ field: 'keys', reason: 'conflict' }]);
    seen.add(key);
    const encoded = canonical(row);
    // Also count commas/line brackets without going through large values a second time.
    bytes += row.length + 2;
    if (bytes > 2 * 1024 * 1024) throw new Refusal(429, 'quota_exceeded');
    // Canon copy: Caller mutation does not change the prepared content during an asynchronous wait.
    sorted.push({ encoded, row: JSON.parse(encoded) as TypedValue[] });
  }
  sorted.sort((a, b) => Buffer.compare(Buffer.from(a.encoded), Buffer.from(b.encoded)));
  const ordered = sorted.map(item => item.row);
  let decision: PreparedMaterialization['decision'] = 'publish';
  const violations: string[] = [];
  for (const rule of quality) {
    const index = rule.column === undefined ? -1 : names.indexOf(rule.column);
    const failed = rule.check === 'min_rows' ? rows.length < rule.threshold!
      : rule.check === 'not_null' ? rows.some(row => row[index]!.type === 'null')
        : new Set(rows.map(row => canonical(row[index]!))).size !== rows.length;
    if (!failed) continue;
    violations.push(rule.id);
    if (rule.mode === 'block') decision = 'block';
    else if (rule.mode === 'quarantine' && decision !== 'block') decision = 'quarantine';
  }
  return { operation: 'replace_snapshot', contentDigest: digest({ version: materialization.digestVersion, schema, keyColumns: materialization.keyColumns, rows: ordered }), rows: ordered, decision, violations };
}

/** The sink only receives approved substitutions. Bloqueio/quarentena do not call the snapshot publisher. */
export async function publishMaterialization<T>(candidate: MaterializationCandidate, replace: (prepared: PreparedMaterialization) => Promise<T>): Promise<{ prepared: PreparedMaterialization; receipt: T | null }> {
  const prepared = prepareMaterialization(candidate);
  return { prepared, receipt: prepared.decision === 'publish' ? await replace(prepared) : null };
}
