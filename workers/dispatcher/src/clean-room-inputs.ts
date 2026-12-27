// Clean Room Run Input Reader (DAT-248, CAT-08 3b slice). Data are OUTROS tenants and the executable never gets credential or SELECT in them: each asset is
// read here, in the session of the tenant DONO (`db.withTenant(dono)`, the role of the app with the RLS of the owner), by the same reading per page of the storage, with the policy of the
// owner revalidated to each page (the person who registered the asset; if you lose access, reading is denied and the run fails closed).
// What the reader accepts: Only the pairs (dataset, snapshot) that are in clean_room_run_assets DESTE run (recorded on admission, immutable). Nothing comes from the spec or notebook
// code. Read only the columns and partition fixed. Before reading and again later, it checks that the run remains valid (approved and current version, still active in the room).
// The key to each entry in the job is `colaborador.alias`, as the SQL of the notebook writes it.
import type { Database, TenantSession } from '../../../platform/db/src/index.ts';
import { Denied } from '../../../platform/catalog/src/index.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { findMemberships } from '../../../platform/identity/src/index.ts';
import type { ResolvedIdentity } from '../../../platform/identity/src/index.ts';
import { Refusal } from '../../../platform/contracts-ts/src/index.ts';
import type { ExecutionSpec, LogicalColumn, LogicalSchema, ResultPage, SnapshotRef, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import type { PageReader } from '../../../platform/storage/src/index.ts';
import { compactRows, createTableMemory, INPUT_MAX_BYTES, INPUT_MAX_ROWS, InputRefused, TABLE_MAX_ROWS } from './inputs.ts';
import type { InputReader, InputScope, MaterializedTable, MaterializeFn, MaterializeTableFn, TableMemory } from './inputs.ts';
import type { SandboxInput, SandboxTable, SandboxTables } from './sandbox.ts';

export const CLEAN_ROOM_SERVICE = 'system-clean-room';

export interface CleanRoomInputReaderOptions {
  db: Database;
  reader: Pick<PageReader, 'readPage'>;
  materialize: MaterializeFn;
  /** With it the reader offers `readTables` (DAT-336); `memory` is the one he divides with the common reader of the same dispatcher. */
  materializeTable?: MaterializeTableFn;
  memory?: TableMemory;
  catalog: Pick<CatalogService, 'getDatasetMaterializationVersion'>;
  subject: string;
  pageLimit?: number;
  maxRows?: number;
  /** With each of the pages read, run is re-recorded (default 10). */
  recheckEveryPages?: number;
  now?: () => Date;
}

interface Pinned {
  asset_id: string; owner_tenant_id: string; workspace_id: string; dataset_id: string; snapshot_id: string; alias: string; collaborator_alias: string;
  columns: Array<{ name: string; type: string }>; partition_column: string | null; partition_value: string | null; created_by: string | null;
}

const cellText = (cell: TypedValue): string | null => (cell.type === 'null' ? null : String((cell as { value: unknown }).value));

export function createCleanRoomInputReader(options: CleanRoomInputReaderOptions): InputReader {
  const limit = options.pageLimit ?? 500;
  const maxRows = options.maxRows ?? INPUT_MAX_ROWS;
  const memory = options.memory ?? createTableMemory();
  const now = options.now ?? (() => new Date());
  const subject = { subject: options.subject };
  const recheckEveryPages = options.recheckEveryPages ?? 10;

  /** Run is active and valid? (approved and current version, executable and owner of assets still in the room). Returns fixed assets in fixed order. */
  async function plan(scope: InputScope): Promise<{ cleanRunId: string; roomId: string; assets: Pinned[] }> {
    return options.db.withTenant(scope.tenantId, async s => {
      const run = (await s.query<{ run_id: string; room_id: string }>('SELECT run_id,room_id FROM dados.clean_room_runs WHERE executor_tenant_id=$1 AND executor_workspace_id=$3 AND fundacao_run_id=$2', [scope.tenantId, scope.runId, scope.workspaceId])).rows[0];
      if (!run) throw new InputRefused('denied');
      if (!(await s.query<{ ok: boolean }>('SELECT dados.clean_room_run_valid($1::uuid) AS ok', [run.run_id])).rows[0]!.ok) throw new InputRefused('denied');
      const assets = (await s.query<Pinned>(
        `SELECT ra.asset_id,ra.owner_tenant_id,ra.workspace_id,ra.dataset_id,ra.snapshot_id,ra.alias,c.alias AS collaborator_alias,ra.columns,ra.partition_column,ra.partition_value,a.created_by
         FROM dados.clean_room_run_assets ra
         JOIN dados.clean_room_collaborators c ON c.room_id=ra.room_id AND c.tenant_id=ra.owner_tenant_id AND c.workspace_id=ra.workspace_id
         JOIN dados.clean_room_assets a ON a.room_id=ra.room_id AND a.asset_id=ra.asset_id AND a.tenant_id=ra.owner_tenant_id AND a.workspace_id=ra.workspace_id
         WHERE ra.run_id=$1 ORDER BY ra.owner_tenant_id,ra.workspace_id,ra.alias`, [run.run_id])).rows;
      if (assets.length === 0 || assets.some(a => a.created_by === null)) throw new InputRefused('denied');
      return { cleanRunId: run.run_id, roomId: run.room_id, assets };
    }, subject);
  }

  /** Prepares an asset in the owner session: `materialize` decides with the policy and records the copy that pages read. */
  async function openAsset<T>(scope: InputScope, asset: Pinned, index: number, materialize: (session: TenantSession, who: { scope: InputScope; identity: ResolvedIdentity }, ref: SnapshotRef) => Promise<T>) {
    const owner = asset.owner_tenant_id;
    const ownerScope: InputScope = { tenantId: owner, workspaceId: asset.workspace_id, runId: scope.runId, attemptId: `${scope.attemptId}-cr${index}` };
    // The person of the owner who registered the asset, with the bond and the AGORA groups; without active link, denied.
    const identityOf = async (s: Parameters<Parameters<Database['withTenant']>[1]>[0]): Promise<ResolvedIdentity> => {
      const member = (await findMemberships(s, asset.created_by!, asset.workspace_id)).find(m => m.state === 'active');
      if (!member) throw new InputRefused('denied');
      return {
        principal: { tenantId: owner, workspaceId: asset.workspace_id, subjectId: member.subjectId, subjectKind: member.subjectKind, groups: member.groups, purpose: 'clean-room', sessionExpiresAt: new Date(now().getTime() + 600_000).toISOString() },
        delegate: null, token: { jti: null, sid: null, fingerprint: '0'.repeat(64), expiresAt: 0 },
      };
    };
    const prepared = await options.db.withTenant(owner, async s => {
      const identity = await identityOf(s);
      // The version of the dataset whose snapshot is EXATAMENTE is fixed on admission (even if the dataset has already advanced): no other snapshot is read.
      const version = (await s.query<{ version_no: number }>('SELECT version_no FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND snapshot_id=$4 ORDER BY version_no DESC LIMIT 1', [owner, asset.workspace_id, asset.dataset_id, asset.snapshot_id])).rows[0];
      if (!version) throw new InputRefused('not_found');
      const head = await options.catalog.getDatasetMaterializationVersion(s, identity, asset.dataset_id, `v${version.version_no}`, { requestId: `cr-${scope.attemptId}-${index}`, datasetWorkspaceId: asset.workspace_id });
      if (head instanceof Denied || 'refusal' in head) throw new InputRefused('denied');
      if (head.snapshot.snapshotId !== asset.snapshot_id) throw new InputRefused('invalid');
      const ref: SnapshotRef = { resource: { tenantId: owner, workspaceId: asset.workspace_id, kind: 'dataset', id: asset.dataset_id, version: `v${version.version_no}` }, snapshotId: head.snapshot.snapshotId, digest: head.snapshot.digest };
      return materialize(s, { scope: ownerScope, identity }, ref);
    }, subject);
    return { owner, identityOf, prepared };
  }

  /** All pages of an asset, only with columns and partition fixed. Returns the schema delivered. */
  async function readAsset(scope: InputScope, asset: Pinned, index: number, opened: Pick<Awaited<ReturnType<typeof openAsset>>, 'owner' | 'identityOf'>, resultIds: string[], pageRows: number, take: (rows: TypedValue[][]) => void): Promise<LogicalSchema> {
    const { owner, identityOf } = opened;
    const wanted = asset.columns.map(c => c.name);
    let schema: ResultPage['schema'] | null = null;
    let positions: number[] = [];
    let part = -1;
    let page = 0;
    for (const resultId of resultIds) for (let cursor: string | undefined; ;) {
      page += 1;
      // Each N pages the run is re-recorded (who left or withdrew the asset in the middle of a long reading knocks down the run without waiting for the end).
      if (page > 1 && (page - 1) % recheckEveryPages === 0) await plan(scope);
      const outcome = await options.db.withTenant(owner, async s => {
        const identity = await identityOf(s);
        return options.reader.readPage(s, identity, { datasetId: asset.dataset_id, resultId, datasetWorkspaceId: asset.workspace_id }, { ...(cursor ? { cursor } : {}), limit: pageRows, acrossPolicies: true }, { requestId: `cr-${scope.attemptId}-${index}-${page}` });
      }, subject).catch((error: unknown) => {
        if (error instanceof Refusal && error.status < 500) throw new InputRefused(error.details.some(d => d.field === 'cursor' && d.reason === 'expired') ? 'denied' : 'invalid');
        throw error;
      });
      if ('refusal' in outcome) throw new InputRefused(outcome.refusal.status === 404 ? 'not_found' : 'denied');
      const result: ResultPage = outcome;
      if (schema === null) {
        schema = result.schema;
        const names = schema.columns.map(c => c.name);
        positions = wanted.map(name => names.indexOf(name));
        // Column fixed that the policy of the owner no longer lets see: denied (never delivers more or less).
        if (positions.some(p => p < 0)) throw new InputRefused('denied');
        if (asset.partition_column !== null) { part = names.indexOf(asset.partition_column); if (part < 0) throw new InputRefused('denied'); }
      } else if (JSON.stringify(schema.columns) !== JSON.stringify(result.schema.columns)) throw new InputRefused('invalid');
      take(result.rows.filter(row => part < 0 || cellText(row[part]!) === asset.partition_value).map(row => positions.map(p => row[p]!)));
      cursor = result.page.nextCursor ?? undefined;
      if (cursor === undefined) break;
    }
    const columns: LogicalColumn[] = positions.map(p => schema!.columns[p]!);
    return { columns, schemaVersion: schema!.schemaVersion };
  }

  /** The same compact NDJSON assets outside the heat, with the limits and the common reader memory reserve (createPageInputReader). */
  async function readTables(scope: InputScope, materializeTable: MaterializeTableFn): Promise<SandboxTables> {
    const first = await plan(scope);
    const stored: Array<{ asset: Pinned; table: MaterializedTable; opened: Pick<Awaited<ReturnType<typeof openAsset>>, 'owner' | 'identityOf'> }> = [];
    let release = (): void => {};
    try {
      let left = memory.maxBytes;
      for (const [index, asset] of first.assets.entries()) {
        const opened = await openAsset(scope, asset, index, (s, who, ref) => materializeTable(s, { ...who, limits: { maxRows: options.maxRows ?? TABLE_MAX_ROWS, maxBytes: left } }, ref, index));
        const table = await memory.scan(opened.prepared);
        stored.push({ asset, table, opened });
        left -= table.bytes;
      }
      release = await memory.reserve(memory.maxBytes - left);
      const tables: SandboxTable[] = [];
      let total = 0;
      for (const [index, { asset, table, opened }] of stored.entries()) {
        const chunks: Buffer[] = [];
        let size = 0;
        const schema = await readAsset(scope, asset, index, opened, table.resultIds, options.pageLimit ?? 1000, rows => {
          if (rows.length === 0) return;
          const chunk = compactRows(rows);
          chunks.push(chunk);
          size += chunk.length;
          total += chunk.length;
          if (total > memory.maxBytes) throw new InputRefused('too_large');
        });
        tables.push({ name: `${asset.collaborator_alias}.${asset.alias}`, schema, size, chunks });
      }
      await plan(scope);
      return { tables, release };
    } catch (error) {
      release();
      throw error;
    } finally {
      for (const { table } of stored) await table.discard();
    }
  }

  const { materializeTable } = options;
  return {
    ...(materializeTable ? { readTables: (scope: InputScope) => readTables(scope, materializeTable) } : {}),
    async read(scope: InputScope, _spec: ExecutionSpec): Promise<Record<string, SandboxInput>> {
      const first = await plan(scope);
      const inputs: Record<string, SandboxInput> = {};
      for (const [index, asset] of first.assets.entries()) {
        const opened = await openAsset(scope, asset, index, (s, who, ref) => options.materialize(s, { ...who, limits: { maxRows, maxBytes: INPUT_MAX_BYTES } }, ref, index));
        const { resultId } = typeof opened.prepared === 'function' ? await opened.prepared() : opened.prepared;
        const rows: TypedValue[][] = [];
        const schema = await readAsset(scope, asset, index, opened, [resultId], limit, found => {
          rows.push(...found);
          if (rows.length > maxRows) throw new InputRefused('too_large');
        });
        inputs[`${asset.collaborator_alias}.${asset.alias}`] = { schema, rows };
      }
      // After reading: nothing changed in the middle (the collaborator left, the asset was removed, the version was rejected).
      await plan(scope);
      return inputs;
    },
    /** Reconference immediately before recording the result: launches InputRefused('denied') if run is no longer valid. */
    async verify(scope: InputScope): Promise<void> { await plan(scope); },
  };
}
