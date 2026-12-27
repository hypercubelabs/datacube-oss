// DAT-286: Schedule uses the same database admission (discovery, ACL, safe, destination, watermark and commit).
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, finishIdempotent, hidden, Denied } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { DatabaseSchedule, DatabaseScheduleRequest, DatabaseIngestionRequest, Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, currentPolicyVersion } from '@datacube/policy';
import { signCursor, verifyCursor } from '../../search/src/index.ts';
import { databaseRef, databaseConnectionRow, databaseOperationOfRun } from './database-service.ts';
import type { DatabaseService } from './database-service.ts';
import { executionIdentity } from './runtime.ts';
import type { IngestionContext } from './runtime.ts';
import { validatedRequest } from './model.ts';

const intervals = { '15m': 900000, hourly: 3600000, daily: 86400000, weekly: 604800000 };
interface Row {
  workspace_id: string; schedule_id: string; connection_id: string; ingestion: DatabaseIngestionRequest; every: keyof typeof intervals;
  principal: Principal; state: 'active' | 'paused'; next_run_at: Date; last_operation_id: string | null; settled_operation_id: string | null; failures: number; revision: number; created_at: Date;
}
export function createDatabaseSchedules(service: DatabaseService) {
  const { policy } = service.options, now = service.options.now ?? (() => new Date());
  const load = async (s: TenantSession, w: string, id: string, lock = false) => (await s.query<Row>(`SELECT * FROM dados.database_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, w, id])).rows[0];
  const view = (s: TenantSession, row: Row): DatabaseSchedule => assertValid('DatabaseSchedule', {
    ref: databaseRef(s, row.workspace_id, 'database-schedule', row.schedule_id), connection: databaseRef(s, row.workspace_id, 'database-connection', row.connection_id),
    ingestion: row.ingestion, every: row.every, state: row.state, nextRunAt: row.next_run_at.toISOString(),
    lastIngestion: row.last_operation_id ? databaseRef(s, row.workspace_id, 'database-ingestion', row.last_operation_id) : null,
    failures: row.failures, revision: row.revision, createdAt: row.created_at.toISOString(),
  });
  async function access(s: TenantSession, i: ResolvedIdentity, row: Row, ctx: IngestionContext, execute = false) {
    if (row.principal.subjectId !== i.principal.subjectId || row.principal.subjectKind !== i.principal.subjectKind) return false;
    if (await service.get(s, i, row.connection_id, ctx) instanceof Denied) return false;
    if (execute) return (await decideAndAudit(s, i, { resource: databaseRef(s, i.principal.workspaceId, 'connector', row.connection_id), operation: 'execute', purpose: i.principal.purpose }, ctx, policy)).decision.allow;
    return true;
  }
  const api = {
    async create(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
      const body = validatedRequest<DatabaseScheduleRequest>('DatabaseScheduleRequest', request), p = i.principal, w = p.workspaceId;
      const connection = await service.get(s, i, body.connection, ctx);
      if (connection instanceof Denied) return connection;
      const operation = 'database.schedule.create', d = digest({ w, body }), started = await beginIdempotent<{ id: string }>(s, p.subjectId, operation, key, d);
      if (started.replay) return api.get(s, i, started.replay.id, ctx);
      const first = await service.submit(s, i, body.connection, 'ingestion', body.ingestion, `schedule-first-${randomUUID()}`, connection.revision, ctx);
      if (first instanceof Denied) return first;
      const id = randomUUID();
      await s.query('INSERT INTO dados.database_schedules(tenant_id,workspace_id,schedule_id,connection_id,ingestion,every,principal,next_run_at,last_operation_id,created_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9,$10)', [s.tenantId, w, id, body.connection, JSON.stringify(body.ingestion), body.every, JSON.stringify(p), new Date(now().getTime() + intervals[body.every]), first.ref.id, now()]);
      await record(s, { principal: p, operation, resource: { kind: 'database-schedule', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { connection: body.connection, every: body.every } });
      await finishIdempotent(s, p.subjectId, operation, key, d, { id });
      return view(s, (await load(s, w, id))!);
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
      const row = await load(s, i.principal.workspaceId, id);
      return row && await access(s, i, row, ctx) ? view(s, row) : hidden();
    },
    async list(s: TenantSession, i: ResolvedIdentity, query: { limit?: number; cursor?: string }, ctx: IngestionContext) {
      const w = i.principal.workspaceId, limit = query.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema');
      const binding = { t: s.tenantId, w, u: i.principal.subjectId, p: await currentPolicyVersion(s, w, policy.versionKey), r: 'database-schedules' };
      const offset = query.cursor ? verifyCursor(policy.versionKey, 'workspace-cursor', query.cursor, binding, now().getTime()) : 0;
      const rows = (await s.query<Row>("SELECT * FROM dados.database_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND principal->>'subjectId'=$3 ORDER BY schedule_id LIMIT 10001", [s.tenantId, w, i.principal.subjectId])).rows;
      if (rows.length > 10000) throw new Refusal(422, 'quota_exceeded');
      const allowed: DatabaseSchedule[] = [];
      for (const row of rows) if (await access(s, i, row, ctx)) allowed.push(view(s, row));
      return { items: allowed.slice(offset, offset + limit), nextCursor: allowed.length > offset + limit ? signCursor(policy.versionKey, 'workspace-cursor', binding, offset + limit, now().getTime() + 600000) : null };
    },
    async setState(s: TenantSession, i: ResolvedIdentity, id: string, state: Row['state'], revision: number, key: string, ctx: IngestionContext) {
      const w = i.principal.workspaceId, row = await load(s, w, id, true);
      if (!row || !await access(s, i, row, ctx, true)) return hidden();
      const operation = `database.schedule.${state}`, d = digest({ w, id, state, revision }), started = await beginIdempotent(s, i.principal.subjectId, operation, key, d);
      if (started.replay) return view(s, row);
      if (revision !== row.revision) throw new Refusal(409, 'revision_conflict');
      await s.query("UPDATE dados.database_schedules SET state=$4,revision=revision+1,failures=0,next_run_at=CASE WHEN $4='active' THEN $5 ELSE next_run_at END WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3", [s.tenantId, w, id, state, new Date(now().getTime() + intervals[row.every])]);
      const result = view(s, (await load(s, w, id))!);
      await record(s, { principal: i.principal, operation, resource: { kind: 'database-schedule', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, w, policy.versionKey), requestId: ctx.requestId, payload: { revision: result.revision } });
      await finishIdempotent(s, i.principal.subjectId, operation, key, d, result);
      return result;
    },
    async tick(s: TenantSession) {
      if (!service.options.enabled) return { deferred: false };
      const due = (await s.query<Row>("SELECT * FROM dados.database_schedules WHERE tenant_id=$1 AND state='active' AND next_run_at<=$2 ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED", [s.tenantId, now()])).rows;
      for (const row of due) {
        const w = row.workspace_id, at = new Date(now().getTime() + intervals[row.every]);
        const last = row.last_operation_id ? (await s.query<{run_id:string}>('SELECT run_id FROM dados.database_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3', [s.tenantId,w,row.last_operation_id])).rows[0] : null;
        const operation = last ? await databaseOperationOfRun(s,w,last.run_id) : null;
        const status = operation ? await service.operationView(s,w,operation) : null;
        if (status && ['queued','running'].includes(status.state)) {
          await s.query('UPDATE dados.database_schedules SET next_run_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3', [s.tenantId,w,row.schedule_id,at]);
          continue;
        }
        const identity = await executionIdentity(s,row.principal,now());
        const connection = await databaseConnectionRow(s,w,row.connection_id);
        let failures = row.failures, settled = row.settled_operation_id, made: string | null = null;
        // Each terminal result is counted once. A new admission is not yet successful execution.
        if (status && row.last_operation_id !== settled) {
          failures = status.state === 'succeeded' ? 0 : failures + 1;
          settled = row.last_operation_id;
        }
        if (identity && connection && failures < 5) {
          await s.query('SAVEPOINT database_schedule');
          try {
            const next = await service.submit(s,identity,row.connection_id,'ingestion',row.ingestion,`schedule-${row.schedule_id}-${row.next_run_at.getTime()}`,connection.revision,{requestId:`database-schedule-${row.schedule_id}`});
            if (next instanceof Denied) throw new Refusal(403,'forbidden');
            made = next.ref.id;
            await s.query('RELEASE SAVEPOINT database_schedule');
          } catch {
            await s.query('ROLLBACK TO SAVEPOINT database_schedule');
            await s.query('RELEASE SAVEPOINT database_schedule');
            failures++;
          }
        }
        const state = !identity || !connection || failures >= 5 ? 'paused' : 'active';
        await s.query('UPDATE dados.database_schedules SET next_run_at=$4,last_operation_id=COALESCE($5,last_operation_id),failures=$6,state=$7,settled_operation_id=$8,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND schedule_id=$3', [s.tenantId,w,row.schedule_id,at,made,failures,state,settled]);
        await record(s, { principal: row.principal, operation: 'database.schedule.tick', resource: { kind:'database-schedule',id:row.schedule_id },decision: made?'allowed':'denied',policyVersion:await currentPolicyVersion(s,w,policy.versionKey),requestId:`database-schedule-${row.schedule_id}`,payload:{state,failures} });
      }
      return { deferred: false };
    },
  };
  return api;
}
