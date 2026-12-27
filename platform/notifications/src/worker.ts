import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Database, TenantSession } from '@datacube/db';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { SecretRef } from '@datacube/contracts-ts';
import { NotificationTransportError } from './transport.ts';
import type { NotificationConfig, NotificationEvent, NotificationTransport } from './transport.ts';
import type { NotificationSourceRef } from './service.ts';

export interface NotificationClaim {
  tenantId: string; workspaceId: string; deliveryId: string; destinationId: string;
  source: Omit<NotificationSourceRef, 'kind'> & { kind: NotificationSourceRef['kind'] | 'test' };
  createdBy: string; createdKind: 'human' | 'service'; purpose: string;
  secretRef: SecretRef; type: NotificationConfig['type']; attempt: number; token: string;
}
interface Row {
  tenant_id: string; workspace_id: string; delivery_id: string; destination_id: string;
  source: NotificationClaim['source']; created_by: string; created_kind: NotificationClaim['createdKind']; purpose: string;
  secret_ref: SecretRef; type: NotificationClaim['type']; attempts: number; claim_token: string | null;
}
export function createNotificationScanner(config: pg.PoolConfig) {
  const pool = new pg.Pool({ ...config, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  pool.on('error', () => {});
  return {
    async tenants(): Promise<string[]> {
      const rows = await pool.query<{ tenant_id: string }>(`SELECT DISTINCT tenant_id FROM acoes.notification_deliveries
        WHERE (state='queued' AND next_at<=clock_timestamp()) OR (state='sending' AND lease_until<=clock_timestamp()) ORDER BY tenant_id`);
      return rows.rows.map(row => row.tenant_id);
    },
    close: () => pool.end(),
  };
}
export interface NotificationWorkerOptions {
  db: Database;
  scanner: { tenants(): Promise<string[]> };
  prepare(session: TenantSession, claim: NotificationClaim, ctx: { requestId: string }): Promise<{ config: NotificationConfig; event: NotificationEvent; snapshotHtml?: string; snapshotPending?: boolean }>;
  transport: Pick<NotificationTransport, 'send'>;
  renderSnapshot?(html: string): Promise<Buffer>;
  enabled?(): Promise<boolean>;
  intervalMs?: number;
  ratePerMinute?: number;
  /** Time frame for each shipment (preparation + transport). It burst: the failure attempt as `timeout` and back to the queue with indentation. Standard 30 s; it needs to stay below the lease of 60 s. */
  sendTimeoutMs?: number;
  /** How many tenants are served at the same time; a locked destination occupies a slot only until the deadline of shipment. 4 Standard. */
  concurrency?: number;
  onError?(): void;
}
const maxAttempts = 5;
export const retrySeconds = (attempt: number) => Math.min(3600, 5 * 2 ** Math.max(0, attempt - 1));

export function createNotificationWorker(options: NotificationWorkerOptions) {
  const intervalMs = options.intervalMs ?? 1000, rate = options.ratePerMinute ?? 10, sendTimeoutMs = options.sendTimeoutMs ?? 30_000, concurrency = options.concurrency ?? 4;
  if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 60_000 || !Number.isInteger(rate) || rate < 1 || rate > 60
    || !Number.isInteger(sendTimeoutMs) || sendTimeoutMs < 100 || sendTimeoutMs > 55_000 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new RangeError('invalid notification limit');
  let timer: ReturnType<typeof setTimeout> | undefined, closed = false, cursor = 0;
  // A tenant at a time maximum (inflight) and at a maximum `concurrency` at the same time: a locked destination delays only the tenant himself, and only until the deadline of shipment.
  const inflight = new Map<string, Promise<void>>(), scans = new Set<Promise<void>>();
  const deadline = <T>(work: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new NotificationTransportError('timeout')), sendTimeoutMs);
    work.then(value => { clearTimeout(timeout); resolve(value); }, error => { clearTimeout(timeout); reject(error); });
  });
  async function claim(s: TenantSession): Promise<NotificationClaim | null> {
    const row = (await s.query<Row>(`SELECT q.*,d.secret_ref,d.type FROM acoes.notification_deliveries q
      JOIN acoes.notification_destinations d USING(tenant_id,workspace_id,destination_id)
      WHERE q.tenant_id=$1 AND ((q.state='queued' AND q.next_at<=clock_timestamp()) OR (q.state='sending' AND q.lease_until<=clock_timestamp()))
      ORDER BY q.next_at,q.delivery_id FOR UPDATE OF q SKIP LOCKED LIMIT 1`, [s.tenantId])).rows[0];
    if (!row) return null;
    // Serializes the window per destination between all processes without maintaining network lock.
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`notifications-rate/${s.tenantId}/${row.workspace_id}/${row.destination_id}`]);
    if (row.claim_token) await s.query(`UPDATE acoes.notification_attempts SET state='interrupted',finished_at=clock_timestamp(),error_code='interrupted'
      WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3 AND state='sending'`, [s.tenantId, row.workspace_id, row.delivery_id]);
    if (row.attempts >= maxAttempts) {
      await s.query(`UPDATE acoes.notification_deliveries SET state='failed',lease_until=NULL,claim_token=NULL,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3`, [s.tenantId, row.workspace_id, row.delivery_id]); return null;
    }
    const recent = (await s.query<{ count: string }>(`SELECT count(*) AS count FROM acoes.notification_attempts a
      JOIN acoes.notification_deliveries q USING(tenant_id,workspace_id,delivery_id)
      WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND q.destination_id=$3 AND a.occurred_at>clock_timestamp()-interval '1 minute'`, [s.tenantId, row.workspace_id, row.destination_id])).rows[0]!;
    if (Number(recent.count) >= rate) {
      await s.query(`UPDATE acoes.notification_deliveries SET state='queued',next_at=clock_timestamp()+interval '60 seconds',lease_until=NULL,claim_token=NULL
        WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3`, [s.tenantId, row.workspace_id, row.delivery_id]); return null;
    }
    const token = randomUUID(), attempt = row.attempts + 1;
    await s.query(`UPDATE acoes.notification_deliveries SET state='sending',attempts=$4,claim_token=$5,lease_until=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3`, [s.tenantId, row.workspace_id, row.delivery_id, attempt, token]);
    await s.query(`INSERT INTO acoes.notification_attempts(tenant_id,workspace_id,attempt_id,delivery_id,attempt_no,state)
      VALUES($1,$2,$3,$4,$5,'sending')`, [s.tenantId, row.workspace_id, randomUUID(), row.delivery_id, attempt]);
    return { tenantId: s.tenantId, workspaceId: row.workspace_id, deliveryId: row.delivery_id, destinationId: row.destination_id, source: row.source,
      createdBy: row.created_by, createdKind: row.created_kind, purpose: row.purpose, secretRef: row.secret_ref, type: row.type, attempt, token };
  }
  async function fresh(s: TenantSession, c: NotificationClaim) {
    const alive = await s.query(`SELECT 1 FROM acoes.notification_deliveries q JOIN acoes.notification_destinations d USING(tenant_id,workspace_id,destination_id)
      WHERE q.tenant_id=$1 AND q.workspace_id=$2 AND q.delivery_id=$3 AND q.claim_token=$4 AND q.state='sending'
      AND q.lease_until>clock_timestamp() AND d.deleted_at IS NULL AND (q.destination_revision IS NULL OR q.destination_revision=d.revision) AND d.secret_ref=$5::jsonb`, [s.tenantId, c.workspaceId, c.deliveryId, c.token, JSON.stringify(c.secretRef)]);
    if (!alive.rowCount) throw new Refusal(404, 'not_found');
    return options.prepare(s, c, { requestId: `notification-${c.deliveryId}` });
  }
  async function perform(c: NotificationClaim) {
    let code: string | null = null, permanent = false;
    try {
      await deadline((async () => {
      const initial = await options.db.withTenant(c.tenantId, s => fresh(s, c));
      if (initial.config.type !== c.type) throw new Refusal(404, 'not_found');
        if (initial.snapshotPending) throw new NotificationTransportError('unavailable');
        const screenshot = initial.snapshotHtml === undefined ? null : await options.renderSnapshot?.(initial.snapshotHtml);
        if (initial.snapshotHtml !== undefined && !screenshot) throw new NotificationTransportError('unavailable');
      const configDigest = digest(initial.config);
        const event = screenshot ? { ...initial.event, dashboardPng: screenshot } : initial.event;
        await options.transport.send(initial.config, event, { deliveryId: c.deliveryId, beforeSend: async () => {
        if (closed || options.enabled && !await options.enabled()) throw new Refusal(503, 'dependency_unavailable');
        const current = await options.db.withTenant(c.tenantId, s => fresh(s, c));
          if (digest(current.config) !== configDigest || current.snapshotPending || current.snapshotHtml !== initial.snapshotHtml) throw new Refusal(404, 'not_found');
      } });
      })());
    } catch (error) {
      if (error instanceof Refusal && [401,403,404].includes(error.status)) { code = 'authorization'; permanent = true; }
      else if (error instanceof NotificationTransportError) { code = error.code; permanent = error.code === 'destination_denied'; }
      else code = 'unavailable';
    }
    await options.db.withTenant(c.tenantId, async s => {
      const finalState = code === null ? 'delivered' : permanent || c.attempt >= maxAttempts ? 'failed' : 'queued';
      const updated = await s.query(`UPDATE acoes.notification_deliveries SET state=$5,next_at=clock_timestamp()+make_interval(secs=>$6),lease_until=NULL,claim_token=NULL,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3 AND claim_token=$4 AND state='sending' RETURNING 1`, [s.tenantId,c.workspaceId,c.deliveryId,c.token,finalState,retrySeconds(c.attempt)]);
      if (updated.rowCount) await s.query(`UPDATE acoes.notification_attempts SET state=$5,finished_at=clock_timestamp(),error_code=$6
        WHERE tenant_id=$1 AND workspace_id=$2 AND delivery_id=$3 AND attempt_no=$4 AND state='sending'`, [s.tenantId,c.workspaceId,c.deliveryId,c.attempt,code === null ? 'delivered' : 'failed',code]);
    });
  }
  const tick = async (): Promise<void> => {
    if (closed || options.enabled && !await options.enabled()) return;
    const tenants = await options.scanner.tenants();
    const launched: Promise<void>[] = [];
    // It starts with a point that rotates at each scan, so no tenant will always be behind the others when the vacancies are over.
    const start = tenants.length ? cursor++ % tenants.length : 0;
    for (let n = 0; n < tenants.length && !closed; n++) {
      const tenant = tenants[(start + n) % tenants.length]!;
      if (inflight.has(tenant)) continue;
      if (inflight.size >= concurrency) break;
      const work = (async () => { const next = await options.db.withTenant(tenant, claim); if (next) await perform(next); })()
        .catch(() => { options.onError?.(); }).finally(() => { inflight.delete(tenant); });
      inflight.set(tenant, work); launched.push(work);
    }
    await Promise.all(launched);
  };
  const scan = (): Promise<void> => { const run = tick().finally(() => { scans.delete(run); }); scans.add(run); return run; };
  // The following scan does not expect slow sending of the previous one: what is in progress is `inflight`.
  const loop = () => { scan().catch(() => { options.onError?.(); }); if (!closed) { timer = setTimeout(loop, intervalMs); timer.unref(); } };
  return { tick: scan, start() { if (!timer && !closed) { timer = setTimeout(loop, 0); timer.unref(); } }, async close() { closed = true; clearTimeout(timer); await Promise.allSettled([...scans, ...inflight.values()]); } };
}
