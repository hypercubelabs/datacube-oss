// DAT-286: Custom Connector schedule uses the same manual fire intake.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, finishIdempotent, hidden, Denied } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { CustomSchedule, CustomScheduleRequest, CustomIngestionRequest, Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, currentPolicyVersion } from '@datacube/policy';
import { isKafkaPreset } from './kafka-preset.ts';
import { customRef } from './custom-service.ts';
import type { CustomConnectorService } from './custom-service.ts';
import { customConnectionRow, customConnectorRow, customOperationOfRun } from './custom-store.ts';
import type { CustomRunService } from './custom-run.ts';
import { executionIdentity } from './runtime.ts';
import type { IngestionContext } from './runtime.ts';
import { validatedRequest } from './model.ts';

const intervals = { continuous: 30000, '15m': 900000, hourly: 3600000, daily: 86400000, weekly: 604800000 };
interface Row {
  workspace_id: string; schedule_id: string; connection_id: string; name: string; ingestion: CustomIngestionRequest; cadence: keyof typeof intervals;
  principal: Principal; state: 'active' | 'paused'; next_run_at: Date; last_operation_id: string | null; settled_operation_id: string | null; failures: number; revision: number; created_at: Date;
}
/** Next failures pause the schedule (design DAT-248, risk 3): the fifth consecutive break failure; a success resets the account. */
export const PAUSE_AFTER_FAILURES = 5;
export const scheduleStateAfter = (failures: number): 'active' | 'paused' => failures >= PAUSE_AFTER_FAILURES ? 'paused' : 'active';

export function createCustomSchedules(connectors: CustomConnectorService, runs: CustomRunService) {
  const { now, options } = connectors, { policy } = options;
  const load = async (s: TenantSession, w: string, id: string, lock = false) => (await s.query<Row>(`SELECT * FROM dados.custom_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, w, id])).rows[0];
  const view = (s: TenantSession, row: Row): CustomSchedule => assertValid('CustomSchedule', {
    ref: customRef(s, row.workspace_id, 'custom-schedule', row.schedule_id), connection: customRef(s, row.workspace_id, 'custom-connection', row.connection_id),
    name:row.name, ingestion: row.ingestion, every: row.cadence, state: row.state, nextRunAt: row.next_run_at.toISOString(),
    lastIngestion: row.last_operation_id ? customRef(s, row.workspace_id, 'custom-ingestion', row.last_operation_id) : null,
    failures: row.failures, revision: row.revision, createdAt: row.created_at.toISOString(),
  });
  async function access(s: TenantSession, i: ResolvedIdentity, row: Row, ctx: IngestionContext, execute = false) {
    if (row.principal.subjectId !== i.principal.subjectId || row.principal.subjectKind !== i.principal.subjectKind) return false;
    if (await connectors.getConnection(s, i, row.connection_id, ctx) instanceof Denied) return false;
    if (execute) return (await decideAndAudit(s, i, { resource: customRef(s, i.principal.workspaceId, 'connector', row.connection_id), operation: 'execute', purpose: i.principal.purpose }, ctx, policy)).decision.allow;
    return true;
  }
  const api = {
    async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
      connectors.requireEnabled();
      const body = validatedRequest<CustomScheduleRequest>('CustomScheduleRequest', request), p = i.principal, w = p.workspaceId;
      const name=body.name.trim();
      if(!name||/[\x00-\x1f\x7f]/.test(name))throw new Refusal(400,'invalid_schema');
      const connection = await connectors.getConnection(s, i, body.connection, ctx);
      if (connection instanceof Denied) return connection;
      if (body.every === 'continuous') {
        const definition = await customConnectorRow(s,w,connection.connector.id);
        if (!definition || !isKafkaPreset(definition)) throw new Refusal(422,'capability_unsupported');
      }
      const operation = 'custom.schedule.create', d = digest({ w, body }), started = await beginIdempotent<{ id: string }>(s, p.subjectId, operation, key, d);
      if (started.replay) return api.get(s, i, started.replay.id, ctx);
      const first = await runs.submit(s, i, body.connection, 'ingest', body.ingestion, `schedule-first-${randomUUID()}`, connection.revision, ctx);
      if (first instanceof Denied) return first;
      const id = randomUUID();
      await s.query('INSERT INTO dados.custom_schedules(tenant_id,workspace_id,schedule_id,connection_id,name,ingestion,cadence,principal,next_run_at,last_operation_id,created_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10,$11)', [s.tenantId, w, id, body.connection, name, JSON.stringify(body.ingestion), body.every, JSON.stringify(p), new Date(now().getTime() + intervals[body.every]), first.ref.id, now()]);
      await record(s, { principal: p, operation, resource: { kind: 'custom-schedule', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { connection: body.connection, every: body.every } });
      await finishIdempotent(s, p.subjectId, operation, key, d, { id });
      return view(s, (await load(s, w, id))!);
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
      const row = await load(s, i.principal.workspaceId, id);
      return row && await access(s, i, row, ctx) ? view(s, row) : hidden();
    },
    async list(s: TenantSession, i: ResolvedIdentity, query: { limit?: number; cursor?: string }, ctx: IngestionContext) {
      const w = i.principal.workspaceId;
      const rows = (await s.query<Row>("SELECT * FROM dados.custom_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND principal->>'subjectId'=$3 ORDER BY schedule_id LIMIT 10001", [s.tenantId, w, i.principal.subjectId])).rows;
      if (rows.length > 10000) throw new Refusal(422, 'quota_exceeded');
      const allowed: CustomSchedule[] = [];
      for (const row of rows) if (await access(s, i, row, ctx)) allowed.push(view(s, row));
      return connectors.page(s,i,allowed,query,'custom-schedules');
    },
    async setState(s: TenantSession, i: ResolvedIdentity, id: string, state: Row['state'], revision: number, key: string, ctx: IngestionContext) {
      const w = i.principal.workspaceId, row = await load(s, w, id, true);
      if (!row || !await access(s, i, row, ctx, true)) return hidden();
      const operation = `custom.schedule.${state}`, d = digest({ w, id, state, revision }), started = await beginIdempotent(s, i.principal.subjectId, operation, key, d);
      if (started.replay) return view(s, row);
      if (revision !== row.revision) throw new Refusal(409, 'revision_conflict');
      await s.query("UPDATE dados.custom_schedules SET state=$4,revision=revision+1,failures=0,next_run_at=CASE WHEN $4='active' THEN $5 ELSE next_run_at END WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3", [s.tenantId, w, id, state, new Date(now().getTime() + intervals[row.cadence])]);
      const result = view(s, (await load(s, w, id))!);
      await record(s, { principal: i.principal, operation, resource: { kind: 'custom-schedule', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { revision: result.revision } });
      await finishIdempotent(s, i.principal.subjectId, operation, key, d, result);
      return result;
    },
    async tick(s: TenantSession) {
      if (!options.enabled) return { deferred: false };
      const due = (await s.query<Row>("SELECT * FROM dados.custom_schedules WHERE tenant_id=$1 AND state='active' AND next_run_at<=$2 ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED", [s.tenantId, now()])).rows;
      for (const row of due) {
        const w = row.workspace_id, at = new Date(now().getTime() + intervals[row.cadence]);
        const last = row.last_operation_id ? (await s.query<{run_id:string}>('SELECT run_id FROM dados.custom_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId,w,row.last_operation_id])).rows[0] : null;
        const operation = last ? await customOperationOfRun(s,w,last.run_id) : null;
        const status = operation ? await runs.view(s,w,operation) : null;
        if (status && ['queued','running'].includes(status.state)) {
          await s.query('UPDATE dados.custom_schedules SET next_run_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3', [s.tenantId,w,row.schedule_id,at]);
          continue;
        }
        const identity = await executionIdentity(s,row.principal,now());
        const connection = await customConnectionRow(s,w,row.connection_id);
        let failures = row.failures, settled = row.settled_operation_id, made: string | null = null;
        // Each terminal result is counted once. A new admission is not yet successful execution.
        if (status && row.last_operation_id !== settled) {
          failures = status.state === 'succeeded' ? 0 : failures + 1;
          settled = row.last_operation_id;
        }
        // OAuth U2M (slice 4): the refresh comes before the savepoint to survive a failed submission; refresh refused counts as agenda failure.
        let ready = identity !== null && connection !== null && failures < PAUSE_AFTER_FAILURES;
        if (ready) { try { if ((await runs.refreshOAuth(s,identity!,row.connection_id,{requestId:`custom-schedule-${row.schedule_id}`})) instanceof Denied) { ready = false; failures++; } } catch { ready = false; failures++; } }
        if (ready && identity && connection) {
          await s.query('SAVEPOINT custom_schedule');
          try {
            const next = await runs.submit(s,identity,row.connection_id,'ingest',row.ingestion,`schedule-${row.schedule_id}-${row.next_run_at.getTime()}`,connection.revision,{requestId:`custom-schedule-${row.schedule_id}`});
            if (next instanceof Denied) throw new Refusal(403,'forbidden');
            made = next.ref.id;
            await s.query('RELEASE SAVEPOINT custom_schedule');
          } catch {
            await s.query('ROLLBACK TO SAVEPOINT custom_schedule');
            await s.query('RELEASE SAVEPOINT custom_schedule');
            failures++;
          }
        }
        const state = !identity || !connection ? 'paused' : scheduleStateAfter(failures);
        await s.query('UPDATE dados.custom_schedules SET next_run_at=$4,last_operation_id=COALESCE($5,last_operation_id),failures=$6,state=$7,settled_operation_id=$8,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3', [s.tenantId,w,row.schedule_id,at,made,failures,state,settled]);
        await record(s, { principal: row.principal, operation: 'custom.schedule.tick', resource: { kind:'custom-schedule',id:row.schedule_id },decision: made?'allowed':'denied',policyVersion:await currentPolicyVersion(s,w,policy.versionKey),requestId:`custom-schedule-${row.schedule_id}`,payload:{state,failures} });
      }
      return { deferred: false };
    },
  };
  return api;
}
