// Account Console › Usage › Budgets, as in the reference: budget with name and up to four monthly limits in dollar, each
// with e-mails warned when the month's spending passes it. Just warns; it doesn't block anything.
// Spend = cost of Tess informed by the provider in the current month (UTC), read from tess.invocations at the time;
// never recorded here (project rule: no duplication of data). Queries, computing and jobs are priceless in Datacube.
// Warning: the common scheduler checks every turn; each limit warns once a month, by the e-mail (SMTP) destination of the
// workspace and on behalf of the one who created the budget (who needs to remain administrator).
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { UsageBudget, UsageBudgetRequest } from '@datacube/contracts-ts';
import { record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { executionIdentity } from '@datacube/runs';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ApiContext, ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { workspaceAdminGate } from '../admin-gate.ts';
import { notificationsRuntime } from '../notifications-runtime.ts';
import { TESS_COST_SQL } from './usage.ts';

type Threshold = { amountUsd: string; emails: string[] };
type Alerted = { month?: string; sent?: string[]; tried?: Record<string, string> };
type Row = { workspace_id: string; budget_id: string; name: string; thresholds: Threshold[]; alerted: Alerted; created_by: string; created_kind: 'human' | 'service'; created_purpose: string; revision: number; created_at: Date; updated_at: Date };
export type MonthSpend = { month: string; spentUsd: number; measured: boolean; daily: { date: string; spentUsd: number }[] };

const RETRY_MS = 3_600_000;
const hidden = (): never => { throw new Refusal(404, 'not_found'); };
const invalid = (field: string): never => { throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]); };
const cents = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => '$' + cents(value).toFixed(2);

/** Spend of the current month (UTC) in workspace, per day to this day: sum of the measured cost of Tess calls. */
export async function monthSpend(session: TenantSession, workspaceId: string, now = new Date()): Promise<MonthSpend> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const rows = (await session.query<{ date: string; cost: number | null }>(
    `SELECT to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS date,
            sum(${TESS_COST_SQL})::float8 AS cost
       FROM tess.invocations WHERE tenant_id = $1 AND workspace_id = $2 AND created_at >= $3 AND created_at < $4 GROUP BY 1`,
    [session.tenantId, workspaceId, start, end])).rows;
  const byDay = new Map(rows.map(r => [r.date, r.cost]));
  const daily: MonthSpend['daily'] = [];
  for (let d = new Date(start); d <= now && d < end; d = new Date(d.getTime() + 86_400_000)) {
    const date = d.toISOString().slice(0, 10);
    daily.push({ date, spentUsd: Math.round((byDay.get(date) ?? 0) * 1e6) / 1e6 });
  }
  return { month: start.toISOString().slice(0, 7), spentUsd: Math.round(daily.reduce((a, d) => a + d.spentUsd, 0) * 1e6) / 1e6, measured: rows.some(r => r.cost !== null), daily };
}

const etagOf = (r: Row) => '"' + createHash('sha256').update(`${r.budget_id}\n${r.revision}\n${r.updated_at.toISOString()}`).digest('hex') + '"';
const view = (r: Row, spend: MonthSpend): UsageBudget => assertValid<UsageBudget>('UsageBudget', {
  id: r.budget_id, name: r.name, thresholds: r.thresholds, month: spend.month, spentUsd: spend.spentUsd, measured: spend.measured, daily: spend.daily,
  createdBy: r.created_by, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision, etag: etagOf(r),
});

/** Contract format and reference rules: name, 1 to 4 limits greater than zero and different. Standardizes values and e-mails. */
export function parseBudget(body: unknown): UsageBudgetRequest {
  if (!isValid('UsageBudgetRequest', body)) invalid('body');
  const b = body as UsageBudgetRequest, name = b.name.trim();
  if (!name) invalid('name');
  const thresholds = b.thresholds.map((t, i) => {
    const amount = cents(Number(t.amountUsd));
    if (!(amount > 0)) invalid(`thresholds[${i}].amountUsd`);
    const emails = [...new Set(t.emails.map(e => e.trim().toLowerCase()))];
    if (emails.some(e => !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(e))) invalid(`thresholds[${i}].emails`);
    return { amountUsd: amount.toFixed(2), emails };
  }).sort((a, b) => Number(a.amountUsd) - Number(b.amountUsd));
  if (new Set(thresholds.map(t => t.amountUsd)).size !== thresholds.length) invalid('thresholds');
  return { name, thresholds };
}

const load = async (s: TenantSession, ws: string, id: string, lock = false) =>
  (await s.query<Row>(`SELECT * FROM operacao.budgets WHERE tenant_id = $1 AND workspace_id = $2 AND budget_id = $3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0];

/** For e-mail: Budget name and past limit, read now. Workspace administrator only. */
export async function budgetEvent(s: TenantSession, i: ResolvedIdentity, id: string, threshold: string | undefined): Promise<{ name: string; state: string } | null> {
  if (i.delegate || !i.principal.groups.includes('admin')) return null;
  const r = await load(s, i.principal.workspaceId, id);
  if (!r) return null;
  const [month, amount] = String(threshold ?? '').split(':');
  if (!amount || !r.thresholds.some(t => t.amountUsd === amount)) return null;
  const spend = await monthSpend(s, i.principal.workspaceId);
  return { name: r.name.slice(0, 200), state: `${month}: spend ${money(spend.spentUsd)} passed ${money(Number(amount))}`.slice(0, 64) };
}

/** A round of the scheduler on this tenant: warns the past limits that they have not yet notified this month. */
export async function budgetsTick(context: ApiContext, s: TenantSession, ctx: { requestId: string }, now = new Date()): Promise<number> {
  const rows = (await s.query<Row>('SELECT * FROM operacao.budgets WHERE tenant_id = $1 ORDER BY workspace_id, budget_id LIMIT 200 FOR UPDATE SKIP LOCKED', [s.tenantId])).rows;
  const spends = new Map<string, MonthSpend>();
  let sent = 0;
  for (const r of rows) {
    const spend = spends.get(r.workspace_id) ?? await monthSpend(s, r.workspace_id, now);
    spends.set(r.workspace_id, spend);
    const prior = r.alerted?.month === spend.month ? r.alerted : {};
    const alerted = { month: spend.month, sent: [...(prior.sent ?? [])], tried: { ...(prior.tried ?? {}) } };
    const due = r.thresholds.filter(t => t.emails.length && Number(t.amountUsd) <= spend.spentUsd && !alerted.sent.includes(t.amountUsd)
      && !(alerted.tried[t.amountUsd] && now.getTime() - Date.parse(alerted.tried[t.amountUsd]!) < RETRY_MS));
    if (!due.length) {
      if (r.alerted?.month && r.alerted.month !== spend.month) await s.query("UPDATE operacao.budgets SET alerted = '{}' WHERE tenant_id = $1 AND workspace_id = $2 AND budget_id = $3", [s.tenantId, r.workspace_id, r.budget_id]);
      continue;
    }
    const who = await executionIdentity(s, { tenantId: s.tenantId, workspaceId: r.workspace_id, subjectId: r.created_by, subjectKind: r.created_kind, groups: [], purpose: r.created_purpose, sessionExpiresAt: new Date(now.getTime() + 600_000).toISOString() }, { refreshPrincipal: true });
    for (const t of due) {
      try {
        if (!who) hidden();
        const service = context.notifications ?? notificationsRuntime(context).service;
        await service.enqueueMail(s, who!, { to: t.emails, source: { kind: 'budget', id: r.budget_id, runId: `${spend.month}:${t.amountUsd}` } }, `budget-alert:${r.budget_id}:${spend.month}:${t.amountUsd}`, ctx);
        alerted.sent.push(t.amountUsd); delete alerted.tried[t.amountUsd]; sent++;
      } catch (error) {
        // Without SMTP released or creator without access: try again in 1 h, without filling the audit every lap.
        if (!(error instanceof Refusal)) throw error;
        alerted.tried[t.amountUsd] = now.toISOString();
      }
    }
    await s.query('UPDATE operacao.budgets SET alerted = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND budget_id = $3', [s.tenantId, r.workspace_id, r.budget_id, JSON.stringify(alerted)]);
  }
  return sent;
}

const params = { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } } };
function headers(r: FastifyRequest, match: boolean) {
  const key = r.headers['idempotency-key'], tag = r.headers['if-match'];
  if (typeof key !== 'string') invalid('idempotency-key');
  assertIdempotencyKey(key as string);
  if (match && (typeof tag !== 'string' || !/^"[a-f0-9]{64}"$/.test(tag))) invalid('if-match');
  return { key: key as string, match: tag as string };
}

const budgets: ApiModule = {
  name: 'budgets',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    // Opens the transaction, checks the administrator gate and returns 404 to those who are not.
    const admin = <T>(req: FastifyRequest, operation: 'read' | 'write', audited: string, work: (s: TenantSession, i: ResolvedIdentity, policyVersion: string) => Promise<T>) =>
      withIdentity(context, req, sessionRequirement, async ({ security, session, identity }) => {
        const policyVersion = await workspaceAdminGate(session, identity, security.policy, req.id, audited, operation);
        if (!policyVersion) hidden();
        return work(session, identity, policyVersion!);
      });
    // Idempotency-Key: Same key and same order return the same result, without second effect.
    const once = async <T>(s: TenantSession, i: ResolvedIdentity, op: string, key: string, payload: unknown, effect: () => Promise<T>): Promise<T> => {
      const operation = `operacao.budget.${op}`, sum = digest(payload);
      const prior = await beginIdempotent<T>(s, i.principal.subjectId, operation, key, sum);
      if (prior.replay !== null) return prior.replay;
      const result = await effect();
      await finishIdempotent(s, i.principal.subjectId, operation, key, sum, result);
      return result;
    };
    const audit = (s: TenantSession, i: ResolvedIdentity, op: string, id: string, policyVersion: string, requestId: string, payload: Record<string, unknown>) =>
      record(s, { principal: i.principal, operation: `operacao.budget.${op}`, resource: { kind: 'budget', id }, decision: 'allowed', policyVersion, requestId, payload });

    app.get('/v1/budgets', auth, async req => admin(req, 'read', 'operacao.budget.read', async (s, i) => {
      const rows = (await s.query<Row>('SELECT * FROM operacao.budgets WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY lower(name), budget_id LIMIT 1000', [s.tenantId, i.principal.workspaceId])).rows;
      const spend = await monthSpend(s, i.principal.workspaceId);
      return assertValid('UsageBudgetPage', { items: rows.map(r => view(r, spend)), nextCursor: null });
    }));

    app.get<{ Params: { id: string } }>('/v1/budgets/:id', { ...auth, schema: { params } }, async (req, reply) => {
      const value = await admin(req, 'read', 'operacao.budget.read', async (s, i) => view(await load(s, i.principal.workspaceId, req.params.id) ?? hidden(), await monthSpend(s, i.principal.workspaceId)));
      return reply.header('etag', value.etag).send(value);
    });

    app.post('/v1/budgets', auth, async (req, reply) => {
      const h = headers(req, false), body = parseBudget(req.body);
      const value = await admin(req, 'write', 'operacao.budget.create', (s, i, policyVersion) => once(s, i, 'create', h.key, body, async () => {
        const count = Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM operacao.budgets WHERE tenant_id = $1 AND workspace_id = $2', [s.tenantId, i.principal.workspaceId])).rows[0]!.n);
        if (count >= 1000) throw new Refusal(422, 'quota_exceeded', [{ field: 'budgets', reason: 'denied' }]);
        const id = randomUUID(), p = i.principal;
        const row = (await s.query<Row>(`INSERT INTO operacao.budgets (tenant_id, workspace_id, budget_id, name, thresholds, created_by, created_kind, created_purpose)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [s.tenantId, p.workspaceId, id, body.name, JSON.stringify(body.thresholds), p.subjectId, p.subjectKind, p.purpose])).rows[0]!;
        await audit(s, i, 'create', id, policyVersion, req.id, { name: body.name, thresholds: body.thresholds.map(t => t.amountUsd) });
        return view(row, await monthSpend(s, p.workspaceId));
      }));
      return reply.code(201).header('etag', value.etag).send(value);
    });

    app.put<{ Params: { id: string } }>('/v1/budgets/:id', { ...auth, schema: { params } }, async (req, reply) => {
      const h = headers(req, true), body = parseBudget(req.body);
      const value = await admin(req, 'write', 'operacao.budget.update', (s, i, policyVersion) => once(s, i, 'update', h.key, { id: req.params.id, match: h.match, body }, async () => {
        const current = await load(s, i.principal.workspaceId, req.params.id, true) ?? hidden();
        if (etagOf(current) !== h.match) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
        const row = (await s.query<Row>(`UPDATE operacao.budgets SET name = $4, thresholds = $5, revision = revision + 1, updated_at = clock_timestamp()
          WHERE tenant_id = $1 AND workspace_id = $2 AND budget_id = $3 RETURNING *`, [s.tenantId, i.principal.workspaceId, req.params.id, body.name, JSON.stringify(body.thresholds)])).rows[0]!;
        await audit(s, i, 'update', req.params.id, policyVersion, req.id, { name: body.name, thresholds: body.thresholds.map(t => t.amountUsd) });
        return view(row, await monthSpend(s, i.principal.workspaceId));
      }));
      return reply.header('etag', value.etag).send(value);
    });

    app.delete<{ Params: { id: string } }>('/v1/budgets/:id', { ...auth, schema: { params } }, async (req, reply) => {
      const h = headers(req, true);
      const value = await admin(req, 'write', 'operacao.budget.delete', (s, i, policyVersion) => once(s, i, 'delete', h.key, { id: req.params.id, match: h.match }, async () => {
        const current = await load(s, i.principal.workspaceId, req.params.id, true) ?? hidden();
        if (etagOf(current) !== h.match) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
        await s.query('DELETE FROM operacao.budgets WHERE tenant_id = $1 AND workspace_id = $2 AND budget_id = $3', [s.tenantId, i.principal.workspaceId, req.params.id]);
        await audit(s, i, 'delete', req.params.id, policyVersion, req.id, { name: current.name });
        return view(current, await monthSpend(s, i.principal.workspaceId));
      }));
      return reply.send(value);
    });

    if (context.db && context.security) (context.schedulables ??= []).push({ kind: 'budgets', tick: (session, ctx) => budgetsTick(context, session, ctx) });
  },
};

export default budgets;
