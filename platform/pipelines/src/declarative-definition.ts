import { readFileSync } from 'node:fs';
import { Denied } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { ArtifactManifest, DeclarativePipelineRequest, DeclarativeSource, LogicalSchema, Principal, ResourceRef, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { contentDigest, getArtifact, registerArtifact } from '@datacube/runs';
import type { Runtime, Context } from './runtime.ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { invalid, assertScope } from './dag.ts';
import { executableSql, typeText } from './declarative-sql-check.ts';
const source = readFileSync(new URL('./declarative-sql.py', import.meta.url), 'utf8');
export const sqlImplementationDigest = contentDigest(source);
// Pipeline Python file (DAT-248, JOB-19): fixed runner running the file code in the same sandbox (declarative-python.py).
const pythonRunner = readFileSync(new URL('./declarative-python.py', import.meta.url), 'utf8');
export const pythonImplementationDigest = contentDigest(pythonRunner);
export const isPython = (s: Pick<DeclarativeSource, 'language'>): boolean => s.language === 'python';
/** File name as the screen shows: table with language extension. */
export const fileName = (s: Pick<DeclarativeSource, 'name' | 'language'>): string => `${s.name}.${isPython(s) ? 'py' : 'sql'}`;
export const implementationDigest = (s: Pick<DeclarativeSource, 'language'>): string => isPython(s) ? pythonImplementationDigest : sqlImplementationDigest;
// Decimal enters and exits by SQLite as real, exactly up to 15 significant digits (declarative-sql.py); in Parquet is INT64, then accuracy up to 18.
const certified = new Set(['integer', 'boolean', 'string', 'date', 'timestamp', 'binary', 'decimal']);
export const certifiedTypes = [...certified];
/** Refuse 422 with the English phrase that the screen shows (Problem.message). */
export const refuseWith = (status: 409 | 422, code: 'invalid_schema' | 'capability_unsupported' | 'revision_conflict' | 'snapshot_conflict', field: string, message: string): Refusal => new Refusal(status, code, [{ field, reason: status === 409 ? 'conflict' : 'unsupported' }], { message: message.slice(0, 500) });
export function ordered(definition: DeclarativePipelineRequest): DeclarativeSource[] {
  const result: DeclarativeSource[] = [];
  const seen = new Set<string>();
  while (result.length < definition.sources.length) {
    const next = definition.sources.find(s => !seen.has(s.name) && s.dependsOn.every(d => seen.has(d)));
    if (!next) throw invalid('sources.dependsOn');
    result.push(next); seen.add(next.name);
  }
  return result;
}
export function validateDefinition(value: unknown, tenant: string, workspace: string): DeclarativePipelineRequest {
  if (!isValid('DeclarativePipelineRequest', value)) throw invalid('body');
  const body = value as DeclarativePipelineRequest;
  assertScope(body.runtime, tenant, workspace);
  if (body.runtime.kind !== 'runtime' || ['latest', 'current'].includes(body.runtime.version)) throw invalid('runtime');
  if (body.budget.egressHosts.length || body.budget.maxCalls) throw invalid('budget.egressHosts');
  if (new Set(body.sources.map(s => s.name.toLowerCase())).size !== body.sources.length) throw invalid('sources.name');
  for (const s of body.sources) {
    if (['__proto__', 'constructor', 'prototype'].includes(s.name.toLowerCase())) throw invalid('sources.name');
    if (isPython(s)) {
      if (!s.python!.trim() || s.python!.includes('\0')) throw refuseWith(422, 'invalid_schema', 'sources.python', `${s.name}.py is empty. Define the table ${s.name} with @dp.table on a function that returns its rows.`);
    } else if (!/^\s*(SELECT|WITH)\b/i.test(s.sql!.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*/, '')) || s.sql!.includes('\0')) throw refuseWith(422, 'invalid_schema', 'sources.sql', `${s.name}.sql must be one SELECT (or WITH ... SELECT) statement. The file name is the table it creates, so write only the query, without CREATE TABLE or INSERT.`);
    const aliases = [...s.dependsOn, ...s.inputs.map(i => i.alias)];
    if (new Set(aliases.map(a => a.toLowerCase())).size !== aliases.length) throw invalid('sources.inputs');
    if (s.outputSchema.columns.length > 256 || new Set(s.outputSchema.columns.map(c => c.name.toLowerCase())).size !== s.outputSchema.columns.length) throw invalid('sources.outputSchema');
    for (const c of s.outputSchema.columns) {
      if (!certified.has(c.type)) throw refuseWith(422, 'capability_unsupported', 'sources.outputSchema', `Column ${c.name} of ${fileName(s)} is declared ${c.type}, which ETL pipelines cannot write. Use one of: ${certifiedTypes.join(', ')}.`);
      if (c.type === 'timestamp' && c.timezone !== 'UTC') throw refuseWith(422, 'capability_unsupported', 'sources.outputSchema', `Column ${c.name} of ${fileName(s)} must be a UTC timestamp.`);
      if (c.type === 'decimal' && !(Number.isInteger(c.precision) && Number.isInteger(c.scale) && c.precision! >= 1 && c.precision! <= 18 && c.scale! >= 0 && c.scale! <= c.precision!)) throw refuseWith(422, 'capability_unsupported', 'sources.outputSchema', `Column ${c.name} of ${fileName(s)} is declared ${typeText(c)}: ETL pipelines write decimal(p,s) with p from 1 to 18 and s from 0 to p.`);
    }
    for (const i of s.inputs) { assertScope(i.snapshot.resource, tenant, workspace); if (i.snapshot.resource.kind !== 'dataset') throw invalid('sources.inputs'); }
  }
  ordered(body); return body;
}
export interface SqlInput { alias: string; dataset: string; schema: LogicalSchema; snapshot: SnapshotRef }
/** Fixed function of a file: SQL running (qualified names exchanged by alias), output, entries and the query time limit. */
export function sqlDefinition(file: Pick<DeclarativeSource, 'name' | 'sql'>, catalog: string, dataset: string, schema: LogicalSchema, inputs: SqlInput[], timeoutSeconds: number): string {
  const config = JSON.stringify({ table: file.name, sql: executableSql(file.sql!, catalog), dataset, schema, timeoutSeconds, inputs: inputs.map(({ snapshot: _s, ...i }) => i) });
  // JSON is a valid Python literal string after escaping U+2028/U+2029; never interpolar SQL in code.
  const generated = `CONFIG = ${JSON.stringify(config)}\n${source}`;
  return JSON.stringify({ language: 'python', entrypoint: 'main', source: generated, secrets: [], outputs: [{ dataset, schema, operation: 'replace_snapshot' }] });
}
/** Fixed function of a Python file: the file code is given (JSON) within the runner, never text interpolated in code. */
export function pythonDefinition(file: Pick<DeclarativeSource, 'name' | 'python'>, dataset: string, schema: LogicalSchema, inputs: SqlInput[], timeoutSeconds: number): string {
  const config = JSON.stringify({ table: file.name, code: file.python, dataset, schema, timeoutSeconds, inputs: inputs.map(({ snapshot: _s, ...i }) => i) });
  const generated = `CONFIG = ${JSON.stringify(config)}\n${pythonRunner}`;
  return JSON.stringify({ language: 'python', entrypoint: 'main', source: generated, secrets: [], outputs: [{ dataset, schema, operation: 'replace_snapshot' }] });
}
export async function ensureSql(session: TenantSession, principal: Principal, ctx: Context, id: string, content: string): Promise<ResourceRef> {
  const hash = contentDigest(content);
  const ref: ResourceRef = { tenantId: session.tenantId, workspaceId: principal.workspaceId, kind: 'pipeline', id, version: hash.slice(7) };
  const existing = await getArtifact(session, principal.workspaceId, 'pipeline', id, ref.version);
  if (!existing) {
    const manifest: ArtifactManifest = { ref: { ...ref, kind: 'artifact' }, kind: 'pipeline', semver: '1.0.0', state: 'published', digest: hash, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: hash, provenanceDigest: hash, signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' } };
    await registerArtifact(session, { actor: principal, requestId: ctx.requestId }, { manifest, content });
  } else if (existing.content !== content) throw new Refusal(409, 'revision_conflict');
  return ref;
}
export async function resolveSqlInputs(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, inputs: Array<{ alias: string; snapshot: SnapshotRef }>, ctx: Context): Promise<SqlInput[]> {
  const result: SqlInput[] = [];
  for (const input of inputs) {
    const dataset = await rt.catalog.getDatasetVersion(session, identity, input.snapshot.resource.id, input.snapshot.resource.version, ctx);
    if (dataset instanceof Denied) throw new Refusal(dataset.refusal.status, dataset.refusal.code, dataset.refusal.details, { message: `Table ${input.alias} was not found, or the pipeline owner cannot read it. If it was dropped and created again, open the pipeline and save it to use the new table.` });
    if (digest(dataset.snapshot) !== digest(input.snapshot)) throw refuseWith(409, 'snapshot_conflict', 'sources.inputs', `Table ${input.alias} changed while the pipeline was reading it. Try again.`);
    const unsupported = dataset.schema.columns.filter(c => !certified.has(c.type));
    if (unsupported.length) throw refuseWith(422, 'capability_unsupported', 'sources.inputs', `Table ${input.alias} has columns of a type ETL pipeline SQL cannot read: ${unsupported.map(c => `${c.name} (${typeText(c)})`).join(', ')}. Supported types: ${certifiedTypes.join(', ')}.`);
    result.push({ alias: input.alias, dataset: input.snapshot.resource.id, schema: dataset.schema, snapshot: input.snapshot });
  }
  return result;
}
