// Direct Object Storage Reading on the server (DAT-147). The person chooses multiple files or a prefix; the isolated host reads each file from the buffer (by output gateway)
// and the server saves it in the intake staging without going through the browser. Each file becomes a normal upload (validation, quarantine, publication, receipt). Files
// from the same read are only loaded when all have been validated and have the same schema; if any differ, the entire reading is refused with the list of files.
//
//   reading --enumerate (prefix)--> --um pull plan per file, in line--> validated --todos checking, same schema-->
//   publishing --> too large, unreadable --arquivo checking or different schema--> refused temporary leave)
//
// Who advances reading: the result of each execution (acceptResult, before her commit), the reconciliation of the worker and the reading of the receipt by the owner.
import { createHash, randomUUID } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { ExecutionSpec, ObjectStorageIngestion, ObjectStorageSchedule, Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideSnapshotWrite } from '@datacube/policy';
import { selectAttempts, selectRun, terminalRunStates, contentDigest, databaseRuntimeRef } from '@datacube/runs';
import { liveConnector } from './connectors.ts';
import type { ConnectorRow, ImportRow } from './model.ts';
import { patchImport, loadImport, insertImport, importColumns, loadConnector,lockConnectorAdmission } from './store.ts';
import { discardStaged, settle, stagingScope, submitValidate, tryStartLoad } from './pipeline.ts';
import { authorize, connectorKind, executionIdentity, resourceOf } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { matchesFormat, sniffFile } from './sniff.ts';
import { earlierSameFile } from './upload.ts';
import { databaseRef } from './database-service.ts';
import { objectStorageDefinition, ensureObjectStorageDefinition } from './object-storage-definition.ts';
import { functionConfig, objectStorageConnectionRow, objectStorageOperationOfRun } from './object-storage-service.ts';
import type { ObjectStorageConnectionRow, ObjectStorageOperationRow, ObjectStorageService } from './object-storage-service.ts';

type ItemState = 'pending' | 'reading' | 'read' | 'skipped' | 'failed' | 'refused';
export interface PlanItem { key: string; size: number | null; etag: string | null; lastModified: string | null; state: ItemState; detail: string | null; importId: string | null; runId: string | null }
interface BatchSource { kind: 'keys' | 'prefix'; prefix: string | null; watermark: boolean; enumerated: boolean; enumRunId: string | null }
type Refusal_ = { reason: 'schema_mismatch' | 'file_too_large' | 'too_many_files' | 'file_failed' | 'format_mismatch'; message: string; files: Array<{ key: string; detail: string }> };
export interface BatchRow {
    ingestion_id: string; connection_id: string; connection_revision: number; connector_id: string; principal: Principal; source: BatchSource; schedule_id: string | null;
    state: 'reading' | 'checking' | 'publishing' | 'done' | 'refused' | 'failed'; plan: PlanItem[]; refusal: Refusal_ | null; released: boolean; revision: number; created_at: Date; updated_at: Date; swept_at: Date | null;
}
interface ScheduleRow { schedule_id: string; connection_id: string; connector_id: string; prefix: string; every: '15m' | 'hourly' | 'daily' | 'weekly'; principal: Principal; state: 'active' | 'paused'; next_run_at: Date; last_run_at: Date | null; last_ingestion_id: string | null; failures: number; revision: number; created_at: Date }

const everyMs = { '15m': 900_000, hourly: 3_600_000, daily: 86_400_000, weekly: 604_800_000 } as const;
/** File format by name (the same rule as the function of the isolated host): the file upload, with TSV as tabular CSV. */
export type ObjectFileFormat = 'csv' | 'json' | 'parquet' | 'xlsx' | 'text' | 'xml' | 'avro';
const objectFormats: ReadonlyArray<readonly [ObjectFileFormat, RegExp]> = [['csv', /\.(csv|tsv|tab)$/], ['parquet', /\.parquet$/], ['json', /\.(json|jsonl|ndjson)$/], ['xlsx', /\.(xlsx|xlsm)$/], ['text', /\.txt$/], ['xml', /\.xml$/], ['avro', /\.avro$/]];
const formatName: Record<ObjectFileFormat, string> = { csv: 'CSV or TSV', json: 'JSON', parquet: 'Parquet', xlsx: 'Excel', text: 'text', xml: 'XML', avro: 'Avro' };
export function formatOfKey(key: string): ObjectFileFormat | null {
    const lower = key.toLowerCase();
    return objectFormats.find(([, suffix]) => suffix.test(lower))?.[0] ?? null;
}
const reasonText: Record<string, string> = {
    arquivo_invalido: 'is not a valid file of this format', codificacao_invalida: 'uses a text encoding that is not supported', cabecalho_invalido: 'has missing, repeated or unreadable column names',
    linhas_demais: 'has more rows than the limit', saida_grande_demais: 'is too large to be converted', nenhuma_linha_valida: 'has no valid rows', schema_recusado: 'was refused', execucao_falhou: 'could not be checked',
};
const driftText = (change: { column: string; kind: string; before: string | null; after: string | null }) =>
    change.kind === 'coluna_nova' ? `new column "${change.column}"` : change.kind === 'coluna_ausente' ? `missing column "${change.column}"` : `column "${change.column}" changed from ${change.before} to ${change.after}`;
/** Full queue or dependency off-air: wait. Budget limit (429 in body.budget) is installation configuration, does not pass alone. */
const budgetRefusal = (r: Refusal) => r.status === 429 && (r.details ?? []).some((d: { field?: string }) => d.field?.startsWith('body.budget'));
const transientRefusal = (r: Refusal) => (r.status === 429 && !budgetRefusal(r)) || r.status === 503;
const limitsRefusal = (r: Refusal): Refusal_ => ({ reason: 'file_failed', message: budgetRefusal(r) ? 'The execution limits are too low for files this size. An administrator must raise the output and time limits of the compute pools.' : 'The read could not be started.', files: [] });
const importTerminal = new Set(['published', 'duplicate', 'discarded', 'rejected', 'failed']);
const columns = `ingestion_id, connection_id, connection_revision, connector_id, principal, source, schedule_id, state, plan, refusal, released, revision, created_at, updated_at, swept_at`;

export interface BatchOptions { now?: () => Date; enabled?: () => boolean; service: Pick<ObjectStorageService, 'requireConnection' | 'access'> }

export function createObjectStorageBatch(rt: Runtime, options: BatchOptions) {
    const now = options.now ?? rt.now, enabled = options.enabled ?? (() => process.env.DATACUBE_DATABASE_CONNECTORS === 'on');
    const maxBytes = rt.limits.objectStorageMaxBytes;
    const load = async (s: TenantSession, w: string, id: string, lock = false) => (await s.query<BatchRow>(`SELECT ${columns} FROM dados.object_storage_ingestions WHERE tenant_id=$1 AND workspace_id=$2 AND ingestion_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, w, id])).rows[0] ?? null;
    async function save(s: TenantSession, w: string, row: BatchRow, patch: Partial<Pick<BatchRow, 'state' | 'plan' | 'refusal' | 'released' | 'swept_at'>>) {
        Object.assign(row, patch);
        const r = await s.query<{ revision: number }>('UPDATE dados.object_storage_ingestions SET state=$4, plan=$5::jsonb, refusal=$6::jsonb, released=$7, swept_at=$8, revision=revision+1, updated_at=$9 WHERE tenant_id=$1 AND workspace_id=$2 AND ingestion_id=$3 RETURNING revision',
            [s.tenantId, w, row.ingestion_id, row.state, JSON.stringify(row.plan), row.refusal === null ? null : JSON.stringify(row.refusal), row.released, row.swept_at, now()]);
        row.revision = r.rows[0]!.revision;
        return row;
    }
    const importsOf = async (s: TenantSession, w: string, id: string) => (await s.query<ImportRow>(`SELECT ${importColumns} FROM dados.imports WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3 ORDER BY created_at, import_id FOR UPDATE`, [s.tenantId, w, id])).rows;

    /** Admits an execution of the function (enumerate or pull) on behalf of the reader owner. */
    async function submitOp(s: TenantSession, identity: ResolvedIdentity, batch: BatchRow, connection: ObjectStorageConnectionRow, kind: 'enumerate' | 'pull', opId: string, extra: Record<string, unknown>, index: number) {
        const w = identity.principal.workspaceId;
        const config = functionConfig(connection.spec, kind, extra), content = objectStorageDefinition(connection.spec.secretAccessKey);
        const definition = await ensureObjectStorageDefinition(s, identity.principal, `os-batch-${batch.ingestion_id}`, content);
        const outputBytes = kind === 'pull' ? Math.ceil(maxBytes * 4 / 3) + 16384 : 1048576;
        let result;
        try {
            result = await rt.runs.submit(s, identity, { definition, runtime: await databaseRuntimeRef(s,w), inputs: [], parameters: { config: { type: 'string', value: JSON.stringify(config) } },
            budget: { cpuMillis: 60000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: kind === 'pull' ? 120 : 60, inputBytes: 1048576, outputBytes, egressHosts: [], maxCalls: 0 } }, { key: `os-batch-${opId}`, requestId: `os-batch-${batch.ingestion_id}` });
        } catch (error) {
            if (error instanceof Refusal)
                return { ok: false as const, refusal: error };
            throw error;
        }
        if (!result.ok) return result;
        await s.query('INSERT INTO dados.object_storage_operations(tenant_id,workspace_id,operation_id,connection_id,connection_revision,kind,request,principal,run_id,definition_digest,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11) ON CONFLICT DO NOTHING',
            [s.tenantId, w, opId, connection.connection_id, connection.revision, kind, JSON.stringify({ batch: batch.ingestion_id, index, config }), JSON.stringify(identity.principal), result.value.run.ref.id, contentDigest(content), now()]);
        return result;
    }

    const failBatch = (s: TenantSession, w: string, batch: BatchRow, refusal: Refusal_, state: 'failed' | 'refused' = 'failed') => close(s, w, batch, state, refusal);
    /** Closes without loading anything: the unloaded shipments leave the way and the temporarys are erased. */
    async function close(s: TenantSession, w: string, batch: BatchRow, state: 'failed' | 'refused', refusal: Refusal_) {
        for (const row of await importsOf(s, w, batch.ingestion_id)) {
            if (!['validating', 'ready', 'drift_pending'].includes(row.state)) continue;
            const stopped = await patchImport(s, w, row.import_id, { state: 'discarded', reason: 'schema_recusado' }, now());
            await discardStaged(rt, s, stopped);
        }
        await record(s, { principal: batch.principal, operation: 'object-storage.ingest.close', resource: { kind: 'object-storage-ingestion', id: batch.ingestion_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: `os-batch-${batch.ingestion_id}`, payload: { state, reason: refusal.reason, files: refusal.files.length } });
        return save(s, w, batch, { state, refusal });
    }

    async function view(s: TenantSession, w: string, batch: BatchRow): Promise<ObjectStorageIngestion> {
        const imports = new Map((await s.query<ImportRow>(`SELECT ${importColumns} FROM dados.imports WHERE tenant_id=$1 AND workspace_id=$2 AND batch_id=$3`, [s.tenantId, w, batch.ingestion_id])).rows.map(r => [r.import_id, r]));
        const files = batch.plan.map(item => {
            const imp = item.importId ? imports.get(item.importId) : undefined;
            const st = imp ? (imp.state === 'ready' ? 'publishing' : imp.state) : null;
            return { key: item.key, size: item.size, state: item.state, detail: item.detail, ingestion: imp ? databaseRef(s, w, 'ingestion', imp.import_id) : null, ingestionState: st };
        });
        const sum = (f: (i: PlanItem) => boolean) => batch.plan.filter(f).reduce((n, i) => n + (i.size ?? 0), 0);
        return assertValid<ObjectStorageIngestion>('ObjectStorageIngestion', {
            ref: databaseRef(s, w, 'object-storage-ingestion', batch.ingestion_id), connection: databaseRef(s, w, 'object-storage-connection', batch.connection_id, String(batch.connection_revision)), connector: databaseRef(s, w, connectorKind, batch.connector_id),
            schedule: batch.schedule_id ? databaseRef(s, w, 'object-storage-schedule', batch.schedule_id) : null, state: batch.state, source: { kind: batch.source.kind, prefix: batch.source.prefix },
            progress: { filesTotal: batch.plan.length, filesRead: batch.plan.filter(i => i.state === 'read').length, filesSkipped: batch.plan.filter(i => i.state === 'skipped').length, filesFailed: batch.plan.filter(i => ['failed', 'refused'].includes(i.state)).length, bytesTotal: sum(i => i.state !== 'skipped'), bytesRead: sum(i => i.state === 'read'), maxFileBytes: maxBytes },
            files, refusal: batch.refusal, revision: batch.revision, createdAt: batch.created_at.toISOString(), updatedAt: batch.updated_at.toISOString() });
    }

    // -----
    // Advance
    // -----------------------------------------------------------------------------------------------------------------------------------------
    const runEnded = async (s: TenantSession, w: string, runId: string | null) => { if (!runId) return false; const run = await selectRun(s, w, runId); return !!run && terminalRunStates.has(run.state); };

    async function advance(s: TenantSession, w: string, batchId: string): Promise<BatchRow | null> {
        const batch = await load(s, w, batchId, true);
        if (!batch || ['done', 'refused', 'failed'].includes(batch.state)) return batch;
        const identity = await executionIdentity(s, batch.principal, now());
        if (!identity) return failBatch(s, w, batch, { reason: 'file_failed', message: 'The permission that started this read was revoked.', files: [] });
        if (batch.state === 'reading') return reading(s, w, batch, identity);
        if (batch.state === 'checking') return checking(s, w, batch);
        const rows = await importsOf(s, w, batch.ingestion_id);
        const settled: ImportRow[] = [];
        for (const row of rows) settled.push(importTerminal.has(row.state) ? row : await settle(rt, s, null, row, { requestId: `os-batch-${batch.ingestion_id}` }));
        if (!settled.every(r => importTerminal.has(r.state))) return batch;
        const bad = settled.filter(r => ['failed', 'rejected', 'discarded'].includes(r.state));
        if (bad.length) return save(s, w, batch, { state: 'failed', refusal: { reason: 'file_failed', message: 'Some files could not be published.', files: bad.map(r => ({ key: r.source_key ?? r.file_name, detail: 'could not be published' })) } });
        return save(s, w, batch, { state: 'done' });
    }

    async function reading(s: TenantSession, w: string, batch: BatchRow, identity: ResolvedIdentity) {
        const connection = await objectStorageConnectionRow(s, w, batch.connection_id);
        if (!connection) return failBatch(s, w, batch, { reason: 'file_failed', message: 'The connection no longer exists.', files: [] });
        if (batch.source.kind === 'prefix' && !batch.source.enumerated) {
            if (!batch.source.enumRunId) {
                const out = await submitOp(s, identity, batch, connection, 'enumerate', `${batch.ingestion_id}-e`, { prefix: batch.source.prefix ?? '', maxFiles: rt.limits.objectStorageMaxFiles }, -1);
                if (!out.ok) return transientRefusal(out.refusal) ? batch : failBatch(s, w, batch, limitsRefusal(out.refusal));
                batch.source.enumRunId = out.value.run.ref.id;
                await s.query('UPDATE dados.object_storage_ingestions SET source=$4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND ingestion_id=$3', [s.tenantId, w, batch.ingestion_id, JSON.stringify(batch.source)]);
                return batch;
            }
            if (await runEnded(s, w, batch.source.enumRunId)) return failBatch(s, w, batch, { reason: 'file_failed', message: 'Datacube could not list this folder in the bucket.', files: [] });
            return batch;
        }
        const inFlight = batch.plan.find(i => i.state === 'reading');
        if (inFlight) {
            if (!(await runEnded(s, w, inFlight.runId))) return batch;
            inFlight.state = 'failed'; inFlight.detail = 'could not be read from the bucket';
            return failBatch(s, w, batch, { reason: 'file_failed', message: 'A file could not be read from the bucket.', files: [{ key: inFlight.key, detail: inFlight.detail }] });
        }
        const next = batch.plan.findIndex(i => i.state === 'pending');
        if (next < 0) {
            if (!batch.plan.some(i => i.state === 'read')) return save(s, w, batch, { state: 'done' });
            return save(s, w, batch, { state: 'checking' });
        }
        const item = batch.plan[next]!;
        item.importId ??= randomUUID();
        const out = await submitOp(s, identity, batch, connection, 'pull', `${batch.ingestion_id}-p${next}`, { key: item.key, maxBytes }, next);
        if (!out.ok) {
            if (transientRefusal(out.refusal)) return batch;
            return failBatch(s, w, batch, { ...limitsRefusal(out.refusal), files: [{ key: item.key, detail: 'the read was refused' }] });
        }
        item.state = 'reading'; item.runId = out.value.run.ref.id;
        return save(s, w, batch, {});
    }

    async function checking(s: TenantSession, w: string, batch: BatchRow) {
        const rows = await importsOf(s, w, batch.ingestion_id);
        const settled: ImportRow[] = [];
        for (const row of rows) settled.push(row.state === 'validating' || row.state === 'ready' ? await settle(rt, s, null, row, { requestId: `os-batch-${batch.ingestion_id}` }) : row);
        if (settled.some(r => r.state === 'validating')) return batch;
        const bad = settled.filter(r => ['rejected', 'failed', 'discarded'].includes(r.state));
        if (bad.length) return close(s, w, batch, 'refused', { reason: 'file_failed', message: 'Some files could not be read as this table\'s format, so nothing was loaded.', files: bad.map(r => ({ key: r.source_key ?? r.file_name, detail: reasonText[r.reason ?? ''] ? reasonText[r.reason!] ?? 'was refused' : 'was refused' })) });
        const drifted = settled.filter(r => r.state === 'drift_pending' || (r.report?.drift ?? null) !== null);
        if (drifted.length) return close(s, w, batch, 'refused', { reason: 'schema_mismatch', message: 'These files do not have the same columns as the table, so nothing was loaded. Fix or remove them and read again.', files: drifted.map(r => ({ key: r.source_key ?? r.file_name, detail: (r.report?.drift?.changes ?? []).slice(0, 3).map(driftText).join('; ') || 'has different columns' })) });
        await save(s, w, batch, { state: 'publishing', released: true });
        for (const row of settled) if (row.state === 'ready') await tryStartLoad(rt, s, (await loadImport(s, w, row.import_id, true))!, { requestId: `os-batch-${batch.ingestion_id}` });
        return batch;
    }

    // ----------------------------------------------------------------------------------------------------------------------------------------
    // Results of executions (called by the dispatcher before their commit)
    // -----------------------------------------------------------------------------------------------------------------------------------------
    async function seenKeys(s: TenantSession, w: string, connectorId: string, keys: string[]) {
        const { rows } = await s.query<{ source_key: string; source_etag: string | null }>("SELECT source_key, source_etag FROM dados.imports WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3 AND source_key = ANY($4::text[]) AND state NOT IN ('failed','rejected','discarded')", [s.tenantId, w, connectorId, keys]);
        return rows;
    }
    async function fence(s: TenantSession, w: string, runId: string, attemptId: string) {
        const run = await selectRun(s, w, runId);
        if (!run || run.state !== 'running' || !(await selectAttempts(s, w, runId)).some(a => a.attempt_id === attemptId && a.fencing_token === run.fencing_counter && a.state === 'running')) throw new Refusal(409, 'fence_stale');
    }

    /** Returns true if the execution was from a direct reading (enumerate or pull). */
    async function acceptResult(s: TenantSession, w: string, runId: string, attemptId: string, spec: ExecutionSpec, value: unknown): Promise<boolean> {
        const op = await objectStorageOperationOfRun(s, w, runId);
        if (!op || (op.kind !== 'enumerate' && op.kind !== 'pull')) return false;
        if (op.definition_digest !== spec.definitionDigest) throw new Refusal(403, 'forbidden');
        const report = value as Record<string, any>;
        if (!report || typeof report !== 'object' || typeof report.outcome !== 'string') throw new Refusal(400, 'invalid_schema');
        await fence(s, w, runId, attemptId);
        const batch = await load(s, w, op.request.batch, true);
        if (!batch) throw new Refusal(403, 'forbidden');
        if (op.kind === 'enumerate') await acceptEnumerate(s, w, batch, op, attemptId, report);
        else await acceptPull(s, w, batch, op, attemptId, report);
        return true;
    }
    const stamp = (s: TenantSession, w: string, op: ObjectStorageOperationRow, attemptId: string, stored: unknown) => s.query('UPDATE dados.object_storage_operations SET report=$4::jsonb,report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId, w, op.operation_id, JSON.stringify(stored), attemptId]);

    async function acceptEnumerate(s: TenantSession, w: string, batch: BatchRow, op: ObjectStorageOperationRow, attemptId: string, report: Record<string, any>) {
        if (batch.source.enumerated) return;
        if (report.outcome !== 'ok') {
            await stamp(s, w, op, attemptId, { outcome: report.outcome });
            batch.source.enumerated = true;
            await failBatch(s, w, batch, { reason: 'file_failed', message: 'Datacube could not list this folder in the bucket.', files: [] });
            return;
        }
        const listed = report.enumerated as { files: Array<{ key: string; size: number; etag: string | null; lastModified: string | null }>; complete: boolean };
        if (!listed || !Array.isArray(listed.files) || listed.files.length > rt.limits.objectStorageMaxFiles + 1 || listed.files.some(f => typeof f.key !== 'string' || !Number.isSafeInteger(f.size))) throw new Refusal(400, 'invalid_schema');
        await stamp(s, w, op, attemptId, { outcome: 'ok', count: listed.files.length });
        batch.source.enumerated = true;
        const connector = await loadConnector(s, w, batch.connector_id);
        const wanted = connector?.spec.file.format;
        let files = listed.files.filter(f => formatOfKey(f.key) === wanted).sort((a, b) => a.key.localeCompare(b.key));
        if (!listed.complete || files.length > rt.limits.objectStorageMaxFiles) {
            await s.query('UPDATE dados.object_storage_ingestions SET source=$4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND ingestion_id=$3', [s.tenantId, w, batch.ingestion_id, JSON.stringify(batch.source)]);
            await failBatch(s, w, batch, { reason: 'too_many_files', message: `This folder has more than ${rt.limits.objectStorageMaxFiles} files. Choose a smaller folder or pick the files one by one.`, files: [] }, 'refused');
            return;
        }
        const seen = batch.source.watermark ? await seenKeys(s, w, batch.connector_id, files.map(f => f.key)) : [];
        const isSeen = (f: { key: string; etag: string | null }) => seen.some(x => x.source_key === f.key && (f.etag === null || x.source_etag === f.etag));
        batch.plan = files.map(f => ({ key: f.key, size: f.size, etag: f.etag, lastModified: f.lastModified, state: batch.source.watermark && isSeen(f) ? 'skipped' : f.size > maxBytes ? 'refused' : 'pending', detail: f.size > maxBytes ? `is larger than the ${Math.floor(maxBytes / 1048576)} MiB limit` : batch.source.watermark && isSeen(f) ? 'already read' : null, importId: null, runId: null } as PlanItem));
        await s.query('UPDATE dados.object_storage_ingestions SET source=$4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND ingestion_id=$3', [s.tenantId, w, batch.ingestion_id, JSON.stringify(batch.source)]);
        const big = batch.plan.filter(i => i.state === 'refused');
        if (big.length) { await failBatch(s, w, batch, { reason: 'file_too_large', message: 'Some files are larger than the limit, so nothing was read.', files: big.map(i => ({ key: i.key, detail: i.detail! })) }, 'refused'); return; }
        if (!batch.plan.length) { await failBatch(s, w, batch, { reason: 'format_mismatch', message: `No ${wanted ? formatName[wanted] : ''} files were found in this folder.`, files: [] }, 'refused'); return; }
        await save(s, w, batch, {});
    }

    async function acceptPull(s: TenantSession, w: string, batch: BatchRow, op: ObjectStorageOperationRow, attemptId: string, report: Record<string, any>) {
        const item = batch.plan[op.request.index];
        if (!item || item.key !== op.request.config.key) throw new Refusal(403, 'forbidden');
        if (item.state !== 'reading') return; // another attempt of the same execution has already settled the file
        const gateway = rt.gateway;
        if (!gateway) throw new Refusal(503, 'dependency_unavailable');
        const refuse = async (state: 'failed' | 'refused', detail: string, reason: Refusal_['reason']) => {
            await stamp(s, w, op, attemptId, { outcome: report.outcome });
            item.state = state; item.detail = detail;
            await failBatch(s, w, batch, { reason, message: reason === 'file_too_large' ? 'A file is larger than the limit, so nothing was loaded.' : 'A file could not be read, so nothing was loaded.', files: [{ key: item.key, detail }] }, state === 'refused' ? 'refused' : 'failed');
        };
        if (report.outcome !== 'ok') {
            await refuse(report.outcome === 'too_large' ? 'refused' : 'failed', report.outcome === 'too_large' ? `is larger than the ${Math.floor(maxBytes / 1048576)} MiB limit` : report.outcome === 'not_found' ? 'is no longer in the bucket' : report.outcome === 'access_denied' ? 'was refused by the bucket' : 'could not be read from the bucket', report.outcome === 'too_large' ? 'file_too_large' : 'file_failed');
            return;
        }
        const p = report.pulled as { key: string; size: number; sha256: string; format: string; etag: string | null; lastModified: string | null };
        if (!p || p.key !== item.key || typeof report.content !== 'string' || !/^[a-f0-9]{64}$/.test(p.sha256) || formatOfKey(p.key) !== p.format) throw new Refusal(400, 'invalid_schema');
        const bytes = Buffer.from(report.content, 'base64');
        if (bytes.length === 0 || bytes.length > maxBytes || bytes.length !== p.size || createHash('sha256').update(bytes).digest('hex') !== p.sha256) throw new Refusal(400, 'invalid_schema');
        const connector = await loadConnector(s, w, batch.connector_id);
        const identity = await executionIdentity(s, batch.principal, now());
        if (!connector || !identity) { await refuse('failed', 'could not be read because the permission was revoked', 'file_failed'); return; }
        if (p.format !== connector.spec.file.format || !matchesFormat(sniffFile(bytes), connector.spec.file.format)) { await refuse('failed', `is not a valid ${formatName[connector.spec.file.format]} file`, 'file_failed'); return; }
        const importId = item.importId ?? randomUUID(), context = { requestId: `os-batch-${batch.ingestion_id}` };
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ingestion-file\n${s.tenantId}\n${w}\n${connector.connector_id}\n${p.sha256}`]);
        const base = { importId, connectorId: connector.connector_id, datasetId: connector.dataset_id, fileName: (item.key.split('/').pop() ?? item.key).slice(0, 255), fileSize: bytes.length, fileFormat: connector.spec.file.format, fileSha256: p.sha256, subjectId: batch.principal.subjectId, principal: batch.principal, config: connector.spec.file, schemaVersion: connector.schema_version, now: now(), batchId: batch.ingestion_id, sourceKey: item.key, sourceEtag: p.etag ?? item.etag };
        const earlier = await earlierSameFile(rt, s, identity, connector.connector_id, p.sha256, context);
        const scope = stagingScope(s.tenantId, w, importId);
        let imported: ImportRow;
        if (earlier) imported = await insertImport(s, w, { ...base, stagedKey: null, state: 'duplicate', duplicateOf: earlier.import_id, validateRunId: null });
        else {
            try {
                const staged = await gateway.putStaged(scope, 'file', bytes, p.sha256);
                const outcome = await submitValidate(rt, s, identity, { importId, params: connector.spec.file, dedupeKeys: connector.spec.dedupeKeys, sha256: p.sha256, objectSize: bytes.length }, context);
                if (!outcome.ok) { await gateway.discardStaging(scope).catch(() => 0); await refuse('failed', 'could not be checked right now', 'file_failed'); return; }
                imported = await insertImport(s, w, { ...base, stagedKey: staged.key, state: 'validating', duplicateOf: null, validateRunId: outcome.value.run.ref.id });
            } catch (error) { await gateway.discardStaging(scope).catch(() => 0); throw error; }
        }
        await record(s, { principal: batch.principal, operation: 'ingestion.upload', resource: { kind: 'ingestion', id: imported.import_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: context.requestId, payload: { connector: connector.connector_id, size: bytes.length, format: connector.spec.file.format, digest: p.sha256, source: 'object-storage', batch: batch.ingestion_id } });
        await stamp(s, w, op, attemptId, { outcome: 'ok', pulled: p, imported: imported.import_id });
        item.state = 'read'; item.size = bytes.length; item.etag = p.etag ?? item.etag; item.lastModified = p.lastModified ?? item.lastModified; item.importId = imported.import_id;
        await save(s, w, batch, {});
    }

    // --------------------------------------------------------------------------------------------------------------------------------------------------------
    // Start, read, schedule, scan
    // -----------------------------------------------------------------------------------------------------------------------------------------
    async function begin(s: TenantSession, identity: ResolvedIdentity, connection: ObjectStorageConnectionRow, input: { connectorId: string; keys?: string[]; prefix?: string }, extra: { scheduleId?: string; watermark: boolean }, ctx: IngestionContext) {
        const p = identity.principal, w = p.workspaceId;
        await lockConnectorAdmission(s,w,input.connectorId);
        const connector = await liveConnector(rt, s, w, input.connectorId);
        if (!connector) return hidden();
        const decision = await authorize(rt, s, identity, resourceOf(s, w, connectorKind, connector.connector_id), 'ingest', ctx);
        if (decision instanceof Denied) return decision;
        if (connector.spec.publication === 'replace_snapshot' && !(await decideSnapshotWrite(s, identity, resourceOf(s, w, 'dataset', connector.dataset_id), 'replace_snapshot', ctx, { ...rt.policy, now })).allow) return hidden();
        if (!rt.gateway) throw new Refusal(503, 'dependency_unavailable');
        const keys = input.keys ?? [];
        if ((input.keys === undefined) === (input.prefix === undefined)) throw new Refusal(400, 'invalid_schema', [{ field: 'prefix', reason: 'invalid' }]);
        if (keys.length > rt.limits.objectStorageMaxFiles || new Set(keys).size !== keys.length) throw new Refusal(422, 'quota_exceeded', [{ field: 'keys', reason: 'invalid' }]);
        if (keys.some(k => formatOfKey(k) !== connector.spec.file.format)) throw new Refusal(422, 'invalid_schema', [{ field: 'keys', reason: 'invalid' }]);
        const id = randomUUID(), source: BatchSource = { kind: input.keys ? 'keys' : 'prefix', prefix: input.prefix ?? null, watermark: extra.watermark, enumerated: !!input.keys, enumRunId: null };
        const plan: PlanItem[] = keys.map(key => ({ key, size: null, etag: null, lastModified: null, state: 'pending', detail: null, importId: null, runId: null }));
        await s.query('INSERT INTO dados.object_storage_ingestions(tenant_id,workspace_id,ingestion_id,connection_id,connection_revision,connector_id,principal,source,schedule_id,state,plan,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11::jsonb,$12,$12)',
            [s.tenantId, w, id, connection.connection_id, connection.revision, connector.connector_id, JSON.stringify(p), JSON.stringify(source), extra.scheduleId ?? null, 'reading', JSON.stringify(plan), now()]);
        await record(s, { principal: p, operation: 'object-storage.ingest.start', resource: { kind: 'object-storage-ingestion', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { connection: connection.connection_id, connector: connector.connector_id, kind: source.kind, files: keys.length, scheduled: !!extra.scheduleId } });
        return id;
    }

    const api = {
        advance, acceptResult, view,
        async start(s: TenantSession, i: ResolvedIdentity, connectionId: string, request: unknown, key: string, revision: number, ctx: IngestionContext) {
            if (!enabled()) throw new Refusal(503, 'dependency_unavailable');
            const connection = await options.service.requireConnection(s, i, connectionId, ctx, 'execute');
            if (connection instanceof Denied) return connection;
            if (connection.revision !== revision) throw new Refusal(409, 'revision_conflict');
            const body = request as { connector?: unknown; keys?: unknown; prefix?: unknown };
            if (typeof body !== 'object' || body === null || typeof body.connector !== 'string' || (body.keys !== undefined && (!Array.isArray(body.keys) || body.keys.length < 1 || body.keys.some(k => typeof k !== 'string' || k.length < 1 || k.length > 1024))) || (body.prefix !== undefined && (typeof body.prefix !== 'string' || body.prefix.length > 1024)) || Object.keys(body).some(k => !['connector', 'keys', 'prefix'].includes(k))) throw new Refusal(400, 'invalid_schema');
            await lockConnectorAdmission(s,i.principal.workspaceId,body.connector);
            const available=await liveConnector(rt,s,i.principal.workspaceId,body.connector);if(!available)return hidden();
            const access=await authorize(rt,s,i,resourceOf(s,i.principal.workspaceId,connectorKind,body.connector),'ingest',ctx);if(access instanceof Denied)return access;
            const w = i.principal.workspaceId, op = 'object-storage.ingest.submit', d = digest({ w, connectionId, revision, body }), started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, op, key, d);
            if (started.replay) { const again = await load(s, w, started.replay.id); return again ? view(s, w, again) : hidden(); }
            const created = await begin(s, i, connection, { connectorId: body.connector as string, ...(body.keys ? { keys: body.keys as string[] } : {}), ...(body.prefix !== undefined ? { prefix: body.prefix as string } : {}) }, { watermark: false }, ctx);
            if (created instanceof Denied) return created;
            const row = (await advance(s, w, created))!;
            const result = await view(s, w, row);
            await finishIdempotent(s, i.principal.subjectId, op, key, d, { id: created });
            return result;
        },
        async restartConnector(s: TenantSession, i: ResolvedIdentity, connectorId: string, key: string, expected: number, ctx: IngestionContext): Promise<ObjectStorageIngestion|Denied|null> {
            const p=i.principal, w=p.workspaceId;
            await lockConnectorAdmission(s,w,connectorId);
            const connector=await liveConnector(rt,s,w,connectorId);
            if(!connector)return hidden();
            const ref=resourceOf(s,w,connectorKind,connectorId);
            if(await authorize(rt,s,i,ref,'read',ctx) instanceof Denied)return hidden();
            // Only the selection saved by this subject can be repeated. Keys and prefixes do not leave in the request.
            const history=(await s.query<BatchRow>(`SELECT ${columns} FROM dados.object_storage_ingestions
                WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3 AND principal->>'subjectId'=$4
                ORDER BY created_at DESC,ingestion_id DESC LIMIT 1`,[s.tenantId,w,connectorId,p.subjectId])).rows[0];
            if(!history)return null;
            if(!enabled())throw new Refusal(503,'dependency_unavailable');
            const connection=await options.service.requireConnection(s,i,history.connection_id,ctx,'execute');
            if(connection instanceof Denied)return connection;
            const access=await authorize(rt,s,i,ref,'ingest',ctx);
            if(access instanceof Denied)return access;
            const op='object-storage.ingest.restart',d=digest({w,connectorId,expected});
            const started=await beginIdempotent<{id:string}>(s,p.subjectId,op,key,d);
            if(started.replay)return api.get(s,i,started.replay.id,ctx);
            if(connector.revision!==expected)throw new Refusal(409,'revision_conflict');
            if(['reading','checking','publishing'].includes(history.state))throw new Refusal(409,'invalid_transition');
            const {kind,prefix,watermark}=history.source;
            if(kind==='prefix'&&prefix===null||kind==='keys'&&!history.plan.length)throw new Refusal(409,'invalid_transition');
            const selection=kind==='keys'?{keys:history.plan.map(item=>item.key)}:{prefix:prefix!};
            const id=await begin(s,i,connection,{connectorId,...selection},{watermark},ctx);
            if(id instanceof Denied)throw id.refusal;
            const row=(await advance(s,w,id))!;
            const result=await view(s,w,row);
            await finishIdempotent(s,p.subjectId,op,key,d,{id});
            return result;
        },
        async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
            const w = i.principal.workspaceId, row = await load(s, w, id);
            if (!row || row.principal.subjectId !== i.principal.subjectId) return hidden();
            const connection = await options.service.requireConnection(s, i, row.connection_id, ctx);
            if (connection instanceof Denied) return connection;
            const fresh = i.principal.subjectId === row.principal.subjectId ? (await advance(s, w, id)) ?? row : row;
            return view(s, w, fresh);
        },
        /** Called by the worker's reconciliation: advances open readings and sweeps the temporarys that remain. */
        async reconcile(s: TenantSession) {
            const open = (await s.query<{ ingestion_id: string; workspace_id: string }>("SELECT ingestion_id, workspace_id FROM dados.object_storage_ingestions WHERE tenant_id=$1 AND state IN ('reading','checking','publishing') ORDER BY created_at LIMIT 50", [s.tenantId])).rows;
            for (const r of open) await advance(s, r.workspace_id, r.ingestion_id);
            return open.length + (await api.sweep(s));
        },
        /** Temporary orphans: archive saved for a upload that did not exist (read failed or refused) and preview never downloaded. */
        async sweep(s: TenantSession) {
            const gateway = rt.gateway;
            if (!gateway) return 0;
            let swept = 0;
            const done = (await s.query<{ ingestion_id: string; workspace_id: string }>("SELECT ingestion_id, workspace_id FROM dados.object_storage_ingestions WHERE tenant_id=$1 AND state IN ('done','refused','failed') AND swept_at IS NULL AND updated_at < $2 ORDER BY updated_at LIMIT 20", [s.tenantId, new Date(now().getTime() - 600_000)])).rows;
            for (const r of done) {
                const batch = await load(s, r.workspace_id, r.ingestion_id, true);
                if (!batch) continue;
                const existing = new Set((await importsOf(s, r.workspace_id, batch.ingestion_id)).map(x => x.import_id));
                for (const item of batch.plan) if (item.importId && !existing.has(item.importId)) { await gateway.discardStaging(stagingScope(s.tenantId, r.workspace_id, item.importId)).catch(() => 0); swept++; }
                await save(s, r.workspace_id, batch, { swept_at: now() });
            }
            const previews = (await s.query<ObjectStorageOperationRow>("SELECT * FROM dados.object_storage_operations WHERE tenant_id=$1 AND kind='fetch' AND report->'staged' IS NOT NULL AND report->>'staged' <> 'null' AND created_at < $2 LIMIT 50 FOR UPDATE", [s.tenantId, new Date(now().getTime() - 3_600_000)])).rows;
            for (const op of previews) {
                await gateway.discardStaging({ tenantId: s.tenantId, workspaceId: op.principal.workspaceId, runId: `objfetch-${op.operation_id}`, attemptId: 'fetch' }).catch(() => 0);
                await s.query("UPDATE dados.object_storage_operations SET report=jsonb_set(report,'{staged}','null'::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3", [s.tenantId, op.principal.workspaceId, op.operation_id]);
                swept++;
            }
            return swept;
        },
        // _Other Organiser
        scheduleView(s: TenantSession, w: string, row: ScheduleRow): ObjectStorageSchedule {
            return assertValid<ObjectStorageSchedule>('ObjectStorageSchedule', { ref: databaseRef(s, w, 'object-storage-schedule', row.schedule_id), connection: databaseRef(s, w, 'object-storage-connection', row.connection_id), connector: databaseRef(s, w, connectorKind, row.connector_id), prefix: row.prefix, every: row.every, state: row.state, nextRunAt: row.next_run_at.toISOString(), lastRunAt: row.last_run_at?.toISOString() ?? null, lastIngestion: row.last_ingestion_id ? databaseRef(s, w, 'object-storage-ingestion', row.last_ingestion_id) : null, revision: row.revision, createdAt: row.created_at.toISOString() });
        },
        async createSchedule(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
            const body = request as { connection: string; connector: string; prefix: string; every: ScheduleRow['every'] };
            if (!body || typeof body.connection !== 'string' || typeof body.connector !== 'string' || typeof body.prefix !== 'string' || !(body.every in everyMs)) throw new Refusal(400, 'invalid_schema');
            const connection = await options.service.requireConnection(s, i, body.connection, ctx, 'execute');
            if (connection instanceof Denied) return connection;
            await lockConnectorAdmission(s,i.principal.workspaceId,body.connector);
            const connector=await liveConnector(rt,s,i.principal.workspaceId,body.connector);if(!connector)return hidden();
            const decision=await authorize(rt,s,i,resourceOf(s,i.principal.workspaceId,connectorKind,connector.connector_id),'ingest',ctx);if(decision instanceof Denied)return decision;
            const w = i.principal.workspaceId, op = 'object-storage.schedule.create', d = digest({ w, body }), started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, op, key, d);
            if (started.replay) { const again = await api.scheduleRow(s, w, started.replay.id); return again ? api.scheduleView(s, w, again) : hidden(); }
            const id = randomUUID(), at = new Date(now().getTime() + everyMs[body.every]);
            await s.query('INSERT INTO dados.object_storage_schedules(tenant_id,workspace_id,schedule_id,connection_id,connector_id,prefix,every,principal,state,next_run_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)', [s.tenantId, w, id, connection.connection_id, connector.connector_id, body.prefix, body.every, JSON.stringify(i.principal), 'active', at, now()]);
            await record(s, { principal: i.principal, operation: op, resource: { kind: 'object-storage-schedule', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { connection: connection.connection_id, connector: connector.connector_id, every: body.every } });
            const result = api.scheduleView(s, w, (await api.scheduleRow(s, w, id))!);
            await finishIdempotent(s, i.principal.subjectId, op, key, d, { id });
            return result;
        },
        async scheduleRow(s: TenantSession, w: string, id: string,lock=false) { return (await s.query<ScheduleRow>('SELECT * FROM dados.object_storage_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3'+(lock?' FOR UPDATE':''), [s.tenantId, w, id])).rows[0] ?? null; },
        async listSchedules(s: TenantSession, i: ResolvedIdentity, ctx: IngestionContext) {
            const w = i.principal.workspaceId, items: ObjectStorageSchedule[] = [];
            for (const row of (await s.query<ScheduleRow>('SELECT * FROM dados.object_storage_schedules WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at DESC LIMIT 100', [s.tenantId, w])).rows)
                if (!(await options.service.requireConnection(s, i, row.connection_id, ctx) instanceof Denied)) items.push(api.scheduleView(s, w, row));
            return { items, nextCursor: null };
        },
        async setScheduleState(s: TenantSession, i: ResolvedIdentity, id: string, state: 'active' | 'paused', ctx: IngestionContext) {
            const w = i.principal.workspaceId, row = await api.scheduleRow(s, w, id,true);
            if (!row) return hidden();
            if(state==='active'){await lockConnectorAdmission(s,w,row.connector_id);if(!await liveConnector(rt,s,w,row.connector_id))return hidden();}
            const connection = await options.service.requireConnection(s, i, row.connection_id, ctx, 'execute');
            if (connection instanceof Denied) return connection;
            await s.query('UPDATE dados.object_storage_schedules SET state=$4, revision=revision+1, failures=0, next_run_at=CASE WHEN $4=\'active\' THEN $5 ELSE next_run_at END WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3', [s.tenantId, w, id, state, new Date(now().getTime() + everyMs[row.every])]);
            await record(s, { principal: i.principal, operation: `object-storage.schedule.${state === 'active' ? 'resume' : 'pause'}`, resource: { kind: 'object-storage-schedule', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, payload: {} });
            return api.scheduleView(s, w, (await api.scheduleRow(s, w, id))!);
        },
        /** Job scheduler adjunct: reread the expired prefixes with the watermark (new files only). */
        async tick(s: TenantSession) {
            if (!enabled()) return { deferred: false };
            const due = (await s.query<ScheduleRow & { workspace_id: string }>("SELECT * FROM dados.object_storage_schedules WHERE tenant_id=$1 AND state='active' AND next_run_at <= $2 ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED", [s.tenantId, now()])).rows;
            for (const row of due) {
                const w = row.workspace_id, at = new Date(now().getTime() + everyMs[row.every]);
                const open = row.last_ingestion_id ? await load(s, w, row.last_ingestion_id) : null;
                if (open && ['reading', 'checking', 'publishing'].includes(open.state)) { await s.query('UPDATE dados.object_storage_schedules SET next_run_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3', [s.tenantId, w, row.schedule_id, at]); continue; }
                const identity = await executionIdentity(s, row.principal, now());
                const connection = await objectStorageConnectionRow(s, w, row.connection_id);
                let started: string | null = null;
                if (identity && connection) {
                    try {
                        await s.query('SAVEPOINT os_schedule');
                        const made = await begin(s, identity, connection, { connectorId: row.connector_id, prefix: row.prefix }, { scheduleId: row.schedule_id, watermark: true }, { requestId: `os-schedule-${row.schedule_id}` });
                        if (typeof made === 'string') { await advance(s, w, made); started = made; }
                        await s.query('RELEASE SAVEPOINT os_schedule');
                    } catch { await s.query('ROLLBACK TO SAVEPOINT os_schedule'); }
                }
                const failures = started ? 0 : row.failures + 1;
                await s.query("UPDATE dados.object_storage_schedules SET next_run_at=$4, last_run_at=$5, last_ingestion_id=COALESCE($6,last_ingestion_id), failures=$7, state=CASE WHEN $7>=5 OR $8 THEN 'paused' ELSE state END, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3", [s.tenantId, w, row.schedule_id, at, now(), started, failures, !identity]);
            }
            return { ran: due.length };
        },
    };
    return api;
}
export type ObjectStorageBatch = ReturnType<typeof createObjectStorageBatch>;
