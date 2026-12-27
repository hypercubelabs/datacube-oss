import { Refusal, isValid, digest } from '@datacube/contracts-ts';
import type { ArtifactManifest, Budget, RuntimeSelection, NotebookCell, NotebookAutologRecord, NotebookOutput, ParameterValues, ResourceRef, Run, SnapshotRef } from '@datacube/contracts-ts';
import { contentDigest } from '@datacube/runs';
import { pythonSource } from './python.ts';

export const invalid = (field = 'body') => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
export function validated<T>(schema: Parameters<typeof isValid>[0], body: unknown): T {
  if (!isValid(schema, body)) throw invalid();
  return body as T;
}
export function validateCells(cells: NotebookCell[]): void {
  if (new Set(cells.map(c => c.id)).size !== cells.length || Buffer.byteLength(JSON.stringify(cells)) > 512 * 1024 || cells.some(c => c.source.includes('\0'))) throw invalid('cells');
}
export function revisionFrom(header: unknown): number {
  if (typeof header !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(header)) throw invalid('if-match');
  return Number(header.slice(1, -1));
}
export const refOf = (tenantId: string, workspaceId: string, kind: string, id: string, version = '1'): ResourceRef => ({ tenantId, workspaceId, kind, id, version });
export const notebookBudget = (language: 'python' | 'sql'): Budget => ({ cpuMillis: 10000, memoryBytes: (language === 'sql' ? 256 : 128) * 1024 ** 2, timeoutSeconds: 30, inputBytes: 1048576, outputBytes: 131072, egressHosts: [], maxCalls: 0 });
/** Run text that did not end well, for cell or file error output. In English, like screen; no line value. */
export function failureText(run: Pick<Run, 'state' | 'failure'>, language: 'python' | 'sql', budget: Pick<Budget, 'memoryBytes' | 'cpuMillis'>): string {
  const { failure } = run;
  if (!failure) return run.state;
  if (failure.message) return failure.message;
  if (failure.code !== 'quota_exceeded') return failure.code;
  if (failure.details.some(d => d.field === 'run.inputs')) return 'quota_exceeded: an input table is too large. A run reads tables of up to 500,000 rows and 64 MiB in total.';
  if (language !== 'python' || failure.details.length > 0) return failure.code;
  return `quota_exceeded: the run used more than its ${budget.memoryBytes / 1024 ** 2} MiB of memory, ${budget.cpuMillis / 1000} seconds of CPU or its output limit. To read a large table, go row by row with iter_dataset("id") instead of read_dataset("id").`;
}
export function pythonArtifact(ref: ResourceRef, source: string, runtime?: RuntimeSelection, autolog = false): { manifest: ArtifactManifest; content: string } {
  const content = JSON.stringify({ language: 'python', entrypoint: 'main', source: pythonSource(source,autolog), secrets: [], outputs: [], ...(runtime ? { runtime } : {}) });
  const hash = contentDigest(content);
  return { content, manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'notebook', semver: '1.0.0', state: 'published', digest: hash, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: hash, provenanceDigest: hash, signature: { keyId: 'datacube-sem-assinatura', algorithm: 'ed25519', value: 'notebook-de-usuario-sem-assinatura' } } };
}
export interface SourceAccess { snapshot: SnapshotRef; columns: string[]; rowFilterDigest: string | null }
export interface PlanCell { autolog?: boolean; runtime?: RuntimeSelection; parameters?: ParameterValues; computePoolId?: string; cellId: string; language: 'python' | 'sql'; definition: ResourceRef; definitionDigest: string; principalContext: string; sources: SourceAccess[]; runId: string | null; specDigest: string | null }
export const artifactVersion = (version: string, cellId: string) => `${version}.${digest(cellId).slice(7, 39)}`;
export type OutputValue = Omit<NotebookOutput, 'cellId' | 'run' | 'attemptId'>;
export interface Envelope { format: 'datacube.notebook.v1'; failed: boolean; outputs: OutputValue[]; training?: NotebookAutologRecord[] }
/** `figures`: Only the notebook cell returns Plotly (E6-19) figure; the file run continues only with text, table and error. */
export function envelope(value: unknown, options: { figures?: boolean; autolog?: boolean } = {}): Envelope {
  if (Buffer.byteLength(JSON.stringify(value) ?? '') > 131072 || typeof value !== 'object' || !value || Array.isArray(value)) throw invalid('output');
  const v = value as Envelope;
  if (Object.keys(v).sort().join(',') !== ('training' in v?'failed,format,outputs,training':'failed,format,outputs') || v.format !== 'datacube.notebook.v1' || typeof v.failed !== 'boolean' || !Array.isArray(v.outputs) || v.outputs.length < 1 || v.outputs.length > 10) throw invalid('output');
  for (const o of v.outputs) {
    if (!isValid('NotebookOutput', { ...o, cellId: 'cell', run: refOf('t', 'w', 'run', 'r'), attemptId: 'a' })) throw invalid('output');
    if (o.kind === 'table' && o.rows!.some(r => r.length !== o.columns!.length)) throw invalid('output');
    if (o.kind === 'plotly' && !options.figures) throw invalid('output');
    if (Object.keys(o).some(k => !['kind', 'text', 'columns', 'rows', 'figure', 'truncated'].includes(k))) throw invalid('output');
  }
  if('training' in v&&(!options.autolog||v.failed||!Array.isArray(v.training)||v.training.length<1||v.training.length>8||v.training.some(entry=>!isValid('NotebookAutologRecord',entry))))throw invalid('output');
  if (v.failed !== v.outputs.some(o => o.kind === 'error')) throw invalid('output');
  return v;
}
export const sameSnapshot = (a: SnapshotRef, b: SnapshotRef): boolean => digest(a) === digest(b);
