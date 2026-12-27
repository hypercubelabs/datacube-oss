// Publication of the Clear Room run exit tables (DAT-248, CAT-08 3c slice), made by the dispatcher before the run commit, in the session of the tenant EXECUTOR.
// Python notebook records with write_output(nome, linhas) (the worker delivers `<nome>.parquet` and the schema returns to `__outputs__` in the result). Here each file becomes a table
// from the Catalogue in catalogue `<sala>_output`, schema `run_<id>`, along the same path as the other publishers: `stage` of the adapter (confers Parquet against the stated scheme) and
// snapshot commit in logical catalog. Only new tables (append): no volumes, views or replace. Reading is only from the executable (`read` policy in dataset). System service
// Create and write under short-lived rules, revoking write and delete rules on deletion. A single transaction prevents partial changes to the Catalog.
import { createHash } from 'node:crypto';
import type { Database } from '../../../platform/db/src/index.ts';
import type { TenantSession } from '../../../platform/db/src/index.ts';
import { unwrap } from '../../../platform/catalog/src/index.ts';
import type { CatalogService, CleanRoomOutputs } from '../../../platform/catalog/src/index.ts';
import { cleanRoomServiceIdentity, maxOutputTables, outputNamesOf, outputPolicyIds } from '../../../platform/catalog/src/index.ts';
import { publishPolicy } from '../../../platform/policy/src/index.ts';
import { FileRefused } from './files.ts';
import type { ExecutionSpec, LogicalSchema, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import type { StorageGateway } from '../../../platform/storage/src/index.ts';
import type { SandboxFile } from './sandbox.ts';
import type { StageFn } from './staging.ts';

export type OutputsRefusal = 'invalid' | 'too_many' | 'too_large' | 'denied';
export class OutputsRefused extends Error {
  readonly reason: OutputsRefusal;
  constructor(reason: OutputsRefusal) { super(`clean room exit refused: ${reason}`); this.name = 'OutputsRefused'; this.reason = reason; }
}

export interface OutputScope { tenantId: string; workspaceId: string; runId: string; attemptId: string; fencingToken: number }

export interface CleanRoomOutputPublisher {
  /** Posts the run output tables (worker + `__outputs__` files of result). Launches OutputsRefused or infrastructure error; without exception, the Catalog has all. */
  publish(scope: OutputScope, spec: ExecutionSpec, files: SandboxFile[], value: unknown): Promise<void>;
  /** Deletes the outputs that this run has already published (previous attempt or run that will no longer complete). Impotent. */
  discard(scope: { tenantId: string; runId: string }): Promise<void>;
}

export interface CleanRoomOutputPublisherOptions {
  db: Database;
  catalog: Pick<CatalogService, 'createAsset' | 'commitSnapshot' | 'tombstoneAsset' | 'registerTable'>;
  gateway: Pick<StorageGateway, 'discardAttempt'>;
  stage: StageFn;
  /**
   * * Reads the Parquet that the worker wrote (in production, the `rows` of the adapter with PyArrow, outside the sandbox): NDJSON with the row of columns and one line per record. This is where the actual
   * line count (refused differs from that declared by the notebook) and the copy of the first lines that the room owner reads. `hint` brings the columns declared (only test stunts need it).
   */
  rows: (bytes: Buffer, limits: { maxRows: number; maxBytes: number }, hint: { columns: Array<{ name: string; type: string; nullable: boolean }> }) => Promise<Buffer>;
  purger: CleanRoomOutputs;
  subject: string;
  /** Line limit per table (standard 100 thousand). */
  maxRows?: number;
  now?: () => Date;
}

const columnTypes = new Set(['string', 'integer', 'boolean', 'binary']);
const previewRows = 1000;
const previewBytes = 256 * 1024;
const readBytes = 64 * 1024 ** 2;

/** Compact value of the adapter (integrated as text, binary on base64, empty as null) -> TypedValue of the contract. */
function typedOf(type: string, value: unknown): TypedValue {
  if (value === null) return { type: 'null', value: null };
  if (type === 'integer' && typeof value === 'string') return { type: 'integer', value };
  if (type === 'string' && typeof value === 'string') return { type: 'string', value };
  if (type === 'boolean' && typeof value === 'boolean') return { type: 'boolean', value };
  if (type === 'binary' && typeof value === 'string') return { type: 'binary', encoding: 'base64', value };
  throw new OutputsRefused('invalid');
}

/** Read the NDJSON of the adapter: columns (conferred to as declared), actual line count and first typed lines (line and byte teat). */
function readRows(ndjson: Buffer, declared: Declared): { rows: number; preview: TypedValue[][]; truncated: boolean; columns: Array<{ name: string; type: string; nullable: boolean }> } {
  const lines = ndjson.toString('utf8').split('\n').filter(line => line.length > 0);
  let header: { columns?: Array<{ name?: unknown; type?: unknown }> };
  try { header = JSON.parse(lines[0] ?? ''); } catch { throw new OutputsRefused('invalid'); }
  const cols = header.columns;
  if (!Array.isArray(cols) || cols.length !== declared.columns.length || cols.some((c, i) => c.name !== declared.columns[i]!.name || c.type !== declared.columns[i]!.type)) throw new OutputsRefused('invalid');
  const preview: TypedValue[][] = [];
  let size = 0;
  for (let i = 1; i < lines.length; i++) {
    if (preview.length >= previewRows) continue;
    let cells: unknown;
    try { cells = JSON.parse(lines[i]!); } catch { throw new OutputsRefused('invalid'); }
    if (!Array.isArray(cells) || cells.length !== cols.length) throw new OutputsRefused('invalid');
    const typed = cells.map((cell, c) => typedOf(declared.columns[c]!.type, cell));
    // The byte limit is for the already typed line (which the database guard), not for the raw text.
    size += Buffer.byteLength(JSON.stringify(typed));
    if (size > previewBytes) { size = Infinity; continue; }
    preview.push(typed);
  }
  return { rows: lines.length - 1, preview, truncated: preview.length < lines.length - 1, columns: declared.columns };
}
interface Declared { columns: Array<{ name: string; type: string; nullable: boolean }>; rows: number }

/** `__outputs__` of result: name -> { columns, rows }. Any way outside of this refuses. */
function declaredOf(value: unknown, maxRows: number): Map<string, Declared> {
  const raw = (value as { __outputs__?: unknown } | null)?.__outputs__;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new OutputsRefused('invalid');
  const out = new Map<string, Declared>();
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    const e = entry as { columns?: unknown; rows?: unknown };
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name) || !Array.isArray(e?.columns) || e.columns.length === 0 || e.columns.length > 200 || !Number.isSafeInteger(e.rows) || (e.rows as number) < 1) throw new OutputsRefused('invalid');
    if ((e.rows as number) > maxRows) throw new OutputsRefused('too_large');
    const columns = e.columns.map((c: { name?: unknown; type?: unknown; nullable?: unknown }) => {
      if (typeof c?.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(c.name) || typeof c.type !== 'string' || !columnTypes.has(c.type) || typeof c.nullable !== 'boolean') throw new OutputsRefused('invalid');
      return { name: c.name, type: c.type, nullable: c.nullable };
    });
    if (new Set(columns.map((c: { name: string }) => c.name)).size !== columns.length) throw new OutputsRefused('invalid');
    out.set(name, { columns, rows: e.rows as number });
  }
  return out;
}

export function createCleanRoomOutputPublisher(options: CleanRoomOutputPublisherOptions): CleanRoomOutputPublisher {
  const { db, catalog, stage } = options;
  const maxRows = options.maxRows ?? 100_000;
  const now = options.now ?? (() => new Date());
  const inTenant = <T>(tenantId: string, fn: (s: TenantSession) => Promise<T>) => db.withTenant(tenantId, fn, { subject: options.subject });
  const requestOf = (scope: { runId: string; attemptId?: string }) => `cr-out-${scope.runId}${scope.attemptId ? '-' + scope.attemptId : ''}`;

  async function purgeOf(tenantId: string, fundacaoRunId: string): Promise<void> {
    await inTenant(tenantId, async s => {
      const run = (await s.query<{ run_id: string }>('SELECT run_id FROM dados.clean_room_runs WHERE executor_tenant_id=$1 AND fundacao_run_id=$2', [tenantId, fundacaoRunId])).rows[0];
      if (run) await options.purger.purge(s, run.run_id, requestOf({ runId: fundacaoRunId }));
    });
  }

  return {
    discard: scope => purgeOf(scope.tenantId, scope.runId),

    async publish(scope, spec, files, value) {
      const declared = declaredOf(value, maxRows);
      if (declared.size > maxOutputTables) throw new OutputsRefused('too_many');
      const byName = new Map(files.map(f => [f.name, f]));
      // The files delivered and the tables declared are the same set: nothing more, nothing less.
      if (byName.size !== files.length || files.length !== declared.size || [...declared.keys()].some(n => !byName.has(n + '.parquet'))) throw new OutputsRefused('invalid');
      if (declared.size === 0) return;
      // Previous attempt of the same run that had already been published: it leaves before (the transaction below is atomic, but the commit of the run may have failed after it).
      await purgeOf(scope.tenantId, scope.runId);
      const executor = spec.principal;
      const created: Array<{ id: string }> = [];
      try {
        await inTenant(scope.tenantId, async s => {
          const clock = now();
          const svc = cleanRoomServiceIdentity(s.tenantId, scope.workspaceId, clock);
          const actor = { actor: svc.principal, requestId: requestOf(scope) };
          const run = (await s.query<{ run_id: string; room_id: string; notebook_name: string }>('SELECT run_id,room_id,notebook_name FROM dados.clean_room_runs WHERE executor_tenant_id=$1 AND executor_workspace_id=$3 AND fundacao_run_id=$2', [s.tenantId, scope.runId, scope.workspaceId])).rows[0];
          if (!run) throw new OutputsRefused('denied');
          const room = (await s.query<{ name: string }>('SELECT name FROM dados.clean_rooms WHERE room_id=$1', [run.room_id])).rows[0];
          if (!room) throw new OutputsRefused('denied');
          // Outgoing catalogue of the room: the simple name serves whether it is new or already in this room; if the name is another owner in this workspace, it goes with a section of the id of the room (the delete only removes our catalog).
          let names = outputNamesOf(room.name, run.run_id);
          const ours = async (catalogName: string): Promise<boolean> => (await s.query('SELECT 1 FROM dados.clean_room_run_outputs o JOIN dados.clean_room_runs u ON u.run_id=o.run_id WHERE o.executor_tenant_id=$1 AND o.workspace_id=$2 AND o.catalog_name=$3 AND o.purged_at IS NULL AND u.room_id=$4 LIMIT 1', [s.tenantId, scope.workspaceId, catalogName, run.room_id])).rowCount! > 0;
          const taken = async (catalogName: string): Promise<boolean> => (await s.query('SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, scope.workspaceId, catalogName])).rowCount! > 0;
          await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`clean-room-output-ns\n${s.tenantId}\n${scope.workspaceId}\n${names.catalog}`]);
          if (await taken(names.catalog) && !await ours(names.catalog)) {
            names = outputNamesOf(room.name, run.run_id, run.room_id);
            await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`clean-room-output-ns\n${s.tenantId}\n${scope.workspaceId}\n${names.catalog}`]);
            if (await taken(names.catalog) && !await ours(names.catalog)) throw new OutputsRefused('denied');
          }
          const expires = new Date(Date.now() + 10 * 60_000);
          // Namespaces: Room catalog (once) and new run schema. The executable can use them (USE CATALOG / USE SCHEMA), only during retention.
          await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`clean-room-output-ns\n${s.tenantId}\n${scope.workspaceId}\n${names.catalog}`]);
          await s.query('INSERT INTO dados.catalogs (tenant_id, workspace_id, catalog_name, owner_subject_id, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [s.tenantId, scope.workspaceId, names.catalog, executor.subjectId, clock]);
          await s.query('INSERT INTO dados.schemas (tenant_id, workspace_id, catalog_name, schema_name, owner_subject_id, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [s.tenantId, scope.workspaceId, names.catalog, names.schema, executor.subjectId, clock]);
          const subject = { kind: executor.subjectKind as 'human' | 'service', id: executor.subjectId };
          await publishPolicy(s, actor, { policyId: outputPolicyIds.catalog(run.run_id), workspaceId: scope.workspaceId, subject, resource: { kind: 'catalog', id: names.catalog }, operations: ['use_catalog'] });
          await publishPolicy(s, actor, { policyId: outputPolicyIds.schema(run.run_id), workspaceId: scope.workspaceId, subject, resource: { kind: 'schema', id: `${names.catalog}.${names.schema}` }, operations: ['use_schema'] });
          await publishPolicy(s, actor, { policyId: outputPolicyIds.create(run.run_id), workspaceId: scope.workspaceId, subject: { kind: 'service', id: svc.principal.subjectId }, resource: { kind: 'dataset' }, operations: ['create'], expiresAt: expires });
          for (const [table, info] of [...declared].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const file = byName.get(table + '.parquet')!;
            const schema: LogicalSchema = { schemaVersion: 'v1', columns: info.columns } as LogicalSchema;
            const asset = unwrap(await catalog.createAsset(s, svc, { parent: null, kind: 'dataset', name: `${names.schema}_${table}`, classification: 'internal' }, `cr-out-asset-${run.run_id}-${table}`, { requestId: actor.requestId }));
            const id = asset.ref.id;
            created.push({ id });
            const cols = info.columns.map(c => c.name);
            await publishPolicy(s, actor, { policyId: outputPolicyIds.read(id), workspaceId: scope.workspaceId, subject, resource: { kind: 'dataset', id }, operations: ['read'], allowedColumns: cols });
            await publishPolicy(s, actor, { policyId: outputPolicyIds.write(id), workspaceId: scope.workspaceId, subject: { kind: 'service', id: svc.principal.subjectId }, resource: { kind: 'dataset', id }, operations: ['write', 'delete'], allowedColumns: cols });
            const dataset = { tenantId: s.tenantId, workspaceId: scope.workspaceId, kind: 'dataset', id, version: 'current' };
            const snapshotId = `snapshot-${scope.attemptId}-${table}`;
            const staging = await stage({ dataset, runId: scope.runId, attemptId: scope.attemptId, snapshotId, expectedSnapshotId: null, schema: schema as ExecutionSpec['outputs'][number]['schema'], parquet: file.bytes.toString('base64') });
            if (!staging.ok) throw new OutputsRefused(staging.error === 'too_large' ? 'too_large' : 'invalid');
            // Real count (read from Parquet, not the one the notebook stated) and copy of the first lines to the owner of the room.
            let read: ReturnType<typeof readRows>;
            try { read = readRows(await options.rows(file.bytes, { maxRows: Math.max(info.rows, maxRows) + 1, maxBytes: readBytes }, { columns: info.columns }), info); } catch (error) {
              if (error instanceof FileRefused) throw new OutputsRefused(error.reason === 'too_large' ? 'too_large' : 'invalid');
              throw error;
            }
            if (read.rows !== info.rows) throw new OutputsRefused('invalid');
            const sha = 'sha256:' + createHash('sha256').update(file.bytes).digest('hex');
            unwrap(await catalog.commitSnapshot(s, svc, {
              commit: { dataset, expectedSnapshotId: null, newSnapshotId: snapshotId, metadataDigest: staging.metadataDigest, runId: scope.runId, attemptId: scope.attemptId, fencingToken: scope.fencingToken, idempotencyKey: `cr-out-${scope.runId}-${scope.attemptId}-${table}`, validatedOutputDigest: sha },
              schema, format: 'iceberg', physicalBinding: { tenantId: s.tenantId, workspaceId: scope.workspaceId, kind: 'iceberg-binding', id: `binding-${id}`, version: 'v1' },
              quality: 'passed', lineage: { transformationDigest: spec.definitionDigest, inputs: [], columns: [] },
            } as never, { requestId: actor.requestId }));
            await catalog.registerTable(s, scope.workspaceId, { catalog: names.catalog, schema: names.schema, table, datasetId: id, createdBy: executor.subjectId, now: clock });
            await s.query('SELECT dados.clean_room_output_record($1,$2,$3,$4,$5,$6,$7::bigint,$8::bigint,$9,$10::jsonb,$11::jsonb,$12::boolean)', [scope.runId, scope.workspaceId, table, names.catalog, names.schema, id, read.rows, file.bytes.length, sha, JSON.stringify(read.columns), JSON.stringify(read.preview), read.truncated]);
          }
        });
      } catch (error) {
        // The transaction has undone the Catalog; the physical files that `stage` left out come out here (best effort).
        for (const c of created) await options.gateway.discardAttempt({ tenantId: scope.tenantId, workspaceId: scope.workspaceId, id: c.id }, scope.runId, scope.attemptId).catch(() => undefined);
        const code = (error as { code?: string }).code;
        if (code === '54000') throw new OutputsRefused('too_many');
        if (code === '42501') throw new OutputsRefused('denied');
        throw error;
      }
    },
  };
}
