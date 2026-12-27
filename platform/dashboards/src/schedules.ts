import { beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import { NO_POLICY, record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { DashboardSchedule, DashboardSchedulePage, DashboardScheduleRequest, DashboardWidgetPage, Principal, Run } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide } from '@datacube/policy';
import { nextOccurrenceInZone, validTimeZone } from '@datacube/jobs';
import { executionIdentity } from '@datacube/runs';
import { findMemberships, workspacePrincipalEmail } from '@datacube/identity';
import { get } from './documents.ts';
import { read, run } from './widgets.ts';
import { snapshotHtml } from './snapshot-html.ts';
import type { Context, Runtime } from './runtime.ts';

type Subscriber = { kind: 'user' | 'destination'; id: string };
const refreshBudget = { cpuMillis: 1000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 65536, egressHosts: [], maxCalls: 0 };
type Row = { tenant_id: string; workspace_id: string; app_id: string; owner_subject_id: string; owner_kind: 'human' | 'service'; owner_purpose: string; cron: string; state: 'active' | 'paused'; published_version: number; published_revision: number; revision: number; next_run_at: Date; created_at: Date; timezone: string; subscribers?: Subscriber[]; subject?: string | null };
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
/** Custom email subject (R4A): no spaces in the tips; only spaces are refused. Absent = default subject (null). */
function subjectOf(request: DashboardScheduleRequest): string | null {
  if (request.subject === undefined) return null;
  const subject = request.subject.trim();
  if (!subject) throw invalid('subject');
  return subject;
}
const SUBSCRIBERS_MAX = 100;
const dashboardRef = (row: Row) => ({ tenantId: row.tenant_id, workspaceId: row.workspace_id, kind: 'app', id: row.app_id, version: `v${row.published_version}` });
const dto = (row: Row): DashboardSchedule => assertValid('DashboardSchedule', { dashboard: dashboardRef(row), cron: row.cron, timezone: row.timezone ?? 'UTC', state: row.state, publishedVersion: `v${row.published_version}`, revision: row.revision, nextRunAt: row.next_run_at.toISOString(), createdAt: row.created_at.toISOString(), ...(row.subscribers?.length ? { subscribers: row.subscribers } : {}), ...(row.subject ? { subject: row.subject } : {}) });
async function audit(s: TenantSession, principal: Principal, id: string, operation: string, ctx: Context, payload: object, allowed = true) {
  await record(s, { principal, operation: `dashboards.schedule.${operation}`, resource: { kind: 'app', id }, decision: allowed ? 'allowed' : 'denied', policyVersion: NO_POLICY, requestId: ctx.requestId, payload });
}
async function row(s: TenantSession, ws: string, id: string, lock = false): Promise<Row | null> {
  return (await s.query<Row>(`SELECT * FROM aplicacoes_dashboards.dashboard_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0] ?? null;
}
async function published(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
  const doc = await get(rt, s, i, id, 'published', ctx);
  if ('refusal' in doc) return doc;
  return doc;
}
async function writable(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
  const decision = await rt.apps.authorize(s, i, id, 'write', ctx);
  return 'refusal' in decision ? decision : null;
}
/**
 * * Subscribers (R3B, DSH-18), as in the reference: active people of workspace and notification destinations. Whoever schedule needs to be able to use each
 * destination (Can use); for people, it needs a destination of e-mail (SMTP) released, otherwise refusal tells the reason.
 */
// SET-25: With "Enable dashboard email subscriptions" turned off, no person enters as a subscriber by e-mail (not signing up alone);
// whoever was already on the list is saved and paused, so editing the agenda without adding person continues to be valid.
async function assertEmailSubscriptions(notifier: NonNullable<Runtime['notifier']>, s: TenantSession, workspaceId: string): Promise<void> {
  if (notifier.emailSubscriptions && !await notifier.emailSubscriptions(s, workspaceId))
    throw new Refusal(403, 'forbidden', [{ field: 'subscribers', reason: 'denied' }], { message: 'Dashboard email subscriptions are turned off for this workspace. A workspace admin can turn them on in Settings › Notifications.' });
}
async function checkSubscribers(rt: Runtime, s: TenantSession, i: ResolvedIdentity, subscribers: Subscriber[], ctx: Context, { newPeople = true }: { newPeople?: boolean } = {}): Promise<void> {
  if (!subscribers.length) return;
  if (subscribers.length > SUBSCRIBERS_MAX) throw invalid('subscribers');
  const notifier = rt.notifier;
  if (!notifier) throw new Refusal(503, 'dependency_unavailable', [{ field: 'subscribers', reason: 'unsupported' }], { message: 'Notifications are not configured in this installation, so a schedule cannot have subscribers.' });
  for (const item of subscribers) if (item.kind === 'destination') await notifier.check(s, i, item.id, ctx);
  const people = subscribers.filter(item => item.kind === 'user');
  if (people.length && newPeople) await assertEmailSubscriptions(notifier, s, i.principal.workspaceId);
  for (const person of people) if (!(await findMemberships(s, person.id, i.principal.workspaceId)).some(m => m.state === 'active' && m.subjectKind === 'human')) throw new Refusal(404, 'not_found', [{ field: 'subscribers', reason: 'invalid' }]);
  if (people.length) await notifier.checkMail(s, i, ctx);
}
/**
 * * Notice to subscribers after an update bem-sucedida, such as the agenda owner. Each shipment has a save point: refusal of a destination
 * does not undo the update or other warnings. The fixed key (schedule, schedule and subscriber) makes the cycle repeat not duplicate.
 */
async function notifySubscribers(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, item: Row, ctx: Context): Promise<{ queued: number; failed: number }> {
  const subscribers = item.subscribers ?? [], notifier = rt.notifier;
  if (!subscribers.length) return { queued: 0, failed: 0 };
  if (!notifier) return { queued: 0, failed: subscribers.length };
  const key = (who: string) => `dashboard-${digest({ tenantId: s.tenantId, workspaceId: item.workspace_id, app: item.app_id, at: item.next_run_at.toISOString(), who }).slice(7, 71)}`;
  let queued = 0, failed = 0;
  const attempt = async (send: () => Promise<string>, count: number) => {
    await s.query('SAVEPOINT dashboard_subscriber');
    try { await send(); await s.query('RELEASE SAVEPOINT dashboard_subscriber'); queued += count; }
    catch (error) { if (!(error instanceof Refusal)) throw error; await s.query('ROLLBACK TO SAVEPOINT dashboard_subscriber'); failed += count; }
  };
  for (const target of subscribers) if (target.kind === 'destination') await attempt(() => notifier.enqueue(s, identity, target.id, item.app_id, key(`destination:${target.id}`), ctx), 1);
  // SET-25: Off option pauses signatures by e-mail (the list is saved and goes back to true when reconnected).
  const paused = notifier.emailSubscriptions ? !await notifier.emailSubscriptions(s, item.workspace_id) : false;
  const people = paused ? [] : subscribers.filter(target => target.kind === 'user');
  const emails = new Map<string, string[]>();
  for (const person of people) {
    if (notifier.subscriberAcceptsEmail && !await notifier.subscriberAcceptsEmail(s, item.workspace_id, person.id)) continue;
    const email = await workspacePrincipalEmail(s, item.workspace_id, person.id);
    if (email) emails.set(email, [...(emails.get(email) ?? []), person.id]); else failed++;
  }
  if (emails.size && !notifier.mailSnapshot) await attempt(() => notifier.mail(s, identity, [...emails.keys()], item.app_id, key('users'), ctx), emails.size);
  if (notifier.mailSnapshot) for (const [email, subjects] of emails) {
    if (subjects.length !== 1) { failed += subjects.length; continue; }
    await attempt(() => notifier.mailSnapshot!(s, identity, email, subjects[0]!, item.app_id, `v${item.published_version}`, key(`user:${subjects[0]}`), ctx), 1);
  }
  return { queued, failed };
}
/** The identity of the agenda owner, with the association and groups of now: it is the one that runs the update and sends the warnings. */
async function ownerIdentity(rt: Runtime, s: TenantSession, row: Row): Promise<ResolvedIdentity | null> {
  const principal: Principal = { tenantId: row.tenant_id, workspaceId: row.workspace_id, subjectId: row.owner_subject_id, subjectKind: row.owner_kind, groups: [], purpose: row.owner_purpose, sessionExpiresAt: new Date(rt.now().getTime() + 180_000).toISOString() };
  return executionIdentity(s, principal, { refreshPrincipal: true });
}
/** The e-mail of people goes out by the SMTP that the agenda owner can use: without it, the refusal tells the reason (422) instead of accepting a warning that never leaves. */
async function checkOwnerMail(rt: Runtime, s: TenantSession, row: Row, ctx: Context): Promise<void> {
  const notifier = rt.notifier;
  if (!notifier) throw new Refusal(503, 'dependency_unavailable', [{ field: 'subscribers', reason: 'unsupported' }], { message: 'Notifications are not configured in this installation, so a schedule cannot have subscribers.' });
  const owner = await ownerIdentity(rt, s, row);
  if (!owner) throw new Refusal(409, 'policy_revoked', [{ field: 'subscribers', reason: 'conflict' }], { message: 'The owner of this schedule no longer has access to the workspace, so it cannot send email.' });
  await asOwner(notifier.checkMail(s, owner, ctx));
}
/** Refuses seen from the side of those who ask: the lack of SMTP is from the agenda owner, not the person. */
async function asOwner(check: Promise<void>): Promise<void> {
  try { await check; }
  catch (error) {
    if (error instanceof Refusal && error.status === 422) throw new Refusal(422, 'capability_unsupported', [{ field: 'subscribers', reason: 'unsupported' }], { message: 'The owner of this schedule has no email (SMTP) notification destination set up or shared with them, so this schedule cannot send email to people.' });
    if (error instanceof Refusal && error.status === 404) throw new Refusal(422, 'capability_unsupported', [{ field: 'subscribers', reason: 'denied' }], { message: 'The owner of this schedule cannot notify one of the subscribers: a person who is no longer in the workspace, or a notification destination the owner cannot use.' });
    throw error;
  }
}
/**
 * * Schedule Edit (R4A, DSH-18), as in the reference: cron, spindle, subscribers and Custom email subject from an existing agenda, with If-Match
 * from the schedule revision. Who edits needs to be able to edit the dashboard and use each destination that adds; the owner remains the same and needs to
 * be able to deliver to everyone (Can use in each destination and SMTP for people), because it is he who sends.
 */
export async function updateSchedule(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, ctx: Context): Promise<DashboardSchedule | ReturnType<typeof hidden>> {
  if (!isValid('DashboardScheduleRequest', body)) throw invalid('body');
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const denied = await writable(rt, s, i, id, ctx); if (denied) return denied;
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const request = body as DashboardScheduleRequest;
  if (!validTimeZone(request.timezone)) throw invalid('timezone');
  const subscribers = request.subscribers ?? [], subject = subjectOf(request);
  const payload = digest({ workspaceId: i.principal.workspaceId, id, request, expected });
  const replay = await beginIdempotent<DashboardSchedule>(s, i.principal.subjectId, 'dashboards.schedule.update', key, payload);
  if (replay.replay) return replay.replay;
  const found = await row(s, i.principal.workspaceId, id, true); if (!found) return hidden();
  if (found.revision !== expected) throw new Refusal(409, 'revision_conflict');
  const known = new Set((found.subscribers ?? []).map(x => `${x.kind}:${x.id}`));
  await checkSubscribers(rt, s, i, subscribers.filter(x => !known.has(`${x.kind}:${x.id}`)), ctx);
  if (found.owner_subject_id !== i.principal.subjectId || found.owner_kind !== i.principal.subjectKind) {
    const owner = await ownerIdentity(rt, s, found);
    if (!owner) throw new Refusal(409, 'policy_revoked', [{ field: 'subscribers', reason: 'conflict' }], { message: 'The owner of this schedule no longer has access to the workspace, so it cannot send its notifications.' });
    await asOwner(checkSubscribers(rt, s, owner, subscribers, ctx, { newPeople: false }));
  } else await checkSubscribers(rt, s, i, subscribers, ctx, { newPeople: false });
  const next = found.state === 'active' ? nextOccurrenceInZone(request.cron, rt.now(), request.timezone) : found.next_run_at;
  const updated = (await s.query<Row>('UPDATE aplicacoes_dashboards.dashboard_schedules SET cron=$4,timezone=$5,subscribers=$6::jsonb,subject=$7,next_run_at=$8,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 RETURNING *',
    [s.tenantId, i.principal.workspaceId, id, request.cron, request.timezone, JSON.stringify(subscribers), subject, next])).rows[0]!;
  const result = dto(updated);
  await audit(s, i.principal, id, 'update', ctx, { revision: updated.revision, cron: updated.cron, timezone: updated.timezone, subscribers: subscribers.length, subject: subject !== null });
  await finishIdempotent(s, i.principal.subjectId, 'dashboards.schedule.update', key, payload, result); return result;
}
/**
 * * Subscribe and Unsubscribe (R4A, DSH-18), as the Subscribe button of the reference: who can read the published dashboard (Can view) enters or exits
 * the subscriber list of a schedule that already exists, by e-mail of the registration itself. Only active workspace people. The schedule
 * continues from the owner, who sends e-mail by the SMTP that it can use; without this SMTP, the registration is refused with motive.
 */
export async function setSubscription(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, subscribed: boolean, expected: number, key: string, ctx: Context): Promise<DashboardSchedule | ReturnType<typeof hidden>> {
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const operation = `dashboards.schedule.${subscribed ? 'subscribe' : 'unsubscribe'}`, payload = digest({ workspaceId: i.principal.workspaceId, id, subscribed, expected });
  const replay = await beginIdempotent<DashboardSchedule>(s, i.principal.subjectId, operation, key, payload); if (replay.replay) return replay.replay;
  const found = await row(s, i.principal.workspaceId, id, true); if (!found) return hidden();
  if (found.revision !== expected) throw new Refusal(409, 'revision_conflict');
  const me: Subscriber = { kind: 'user', id: i.principal.subjectId }, current = found.subscribers ?? [];
  const already = current.some(x => x.kind === 'user' && x.id === me.id);
  let next = current;
  if (subscribed && !already) {
    if (i.delegate || i.principal.subjectKind !== 'human' || !(await findMemberships(s, me.id, i.principal.workspaceId)).some(m => m.state === 'active' && m.subjectKind === 'human')) throw new Refusal(404, 'not_found', [{ field: 'subscribers', reason: 'invalid' }]);
    if (rt.notifier) await assertEmailSubscriptions(rt.notifier, s, i.principal.workspaceId);
    if (current.length >= SUBSCRIBERS_MAX) throw new Refusal(422, 'capability_unsupported', [{ field: 'subscribers', reason: 'conflict' }], { message: `This schedule already has ${SUBSCRIBERS_MAX} subscribers, the most a schedule can have.` });
    await checkOwnerMail(rt, s, found, ctx);
    next = [...current, me];
  } else if (!subscribed && already) next = current.filter(x => !(x.kind === 'user' && x.id === me.id));
  let saved = found;
  if (next !== current) saved = (await s.query<Row>('UPDATE aplicacoes_dashboards.dashboard_schedules SET subscribers=$4::jsonb,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 RETURNING *', [s.tenantId, i.principal.workspaceId, id, JSON.stringify(next)])).rows[0]!;
  const result = dto(saved);
  await audit(s, i.principal, id, subscribed ? 'subscribe' : 'unsubscribe', ctx, { revision: saved.revision, changed: next !== current });
  await finishIdempotent(s, i.principal.subjectId, operation, key, payload, result); return result;
}
/** For the signature notice (notices owner): name of the published dashboard and Custom email subject of the agenda if any. */
export async function notificationEvent(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<{ title: string; subject: string | null } | ReturnType<typeof hidden>> {
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const found = await row(s, i.principal.workspaceId, id);
  return { title: doc.application.title, subject: found?.subject ?? null };
}

/** Uses only queries and results accessible to the current subscriber identity. */
export async function snapshotForSubscriber(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, version: string, deliveryId: string,
  getRunState: (runId: string) => Promise<Run['state']>, ctx: Context): Promise<{ snapshotHtml?: string; snapshotPending?: boolean }> {
  const schedule = await row(s, i.principal.workspaceId, id);
  if (schedule?.state !== 'active' || !schedule.subscribers?.some(item => item.kind === 'user' && item.id === i.principal.subjectId)) throw new Refusal(404, 'not_found');
  const doc = await get(rt, s, i, id, version, ctx);
  if (doc instanceof Denied) return {};
  const results = new Map<string, DashboardWidgetPage>();
  let pending = false;
  for (const widget of doc.pages[0]?.widgets ?? []) {
    if (widget.kind === 'text') continue;
    const receipt = await run(rt, s, i, id, widget.id, { version, parameters: {}, filterValues: {}, budget: refreshBudget },
      doc.application.revision, digest({ operation: 'dashboard.snapshot', deliveryId, widget: widget.id }), ctx);
    if (receipt instanceof Denied) return {};
    const runId = receipt.run.ref.id, state = await getRunState(runId);
    if (['failed', 'canceled', 'expired'].includes(state)) return {};
    if (state !== 'succeeded') { pending = true; continue; }
    const result = await read(rt, s, i, id, widget.id, { version, cursor: null, limit: 24, resultId: runId }, ctx);
    if (result instanceof Denied) return {};
    results.set(widget.id, result);
  }
  return pending ? { snapshotPending: true } : { snapshotHtml: snapshotHtml(doc, results) };
}
export async function schedule(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, ctx: Context): Promise<DashboardSchedule | ReturnType<typeof hidden>> {
  if (!isValid('DashboardScheduleRequest', body)) throw invalid('body');
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const denied = await writable(rt, s, i, id, ctx); if (denied) return denied;
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const request = body as DashboardScheduleRequest;
  if (!validTimeZone(request.timezone)) throw invalid('timezone');
  const subscribers = request.subscribers ?? [], subject = subjectOf(request);
  await checkSubscribers(rt, s, i, subscribers, ctx);
  const payload = digest({ workspaceId: i.principal.workspaceId, id, request, expected });
  const replay = await beginIdempotent<DashboardSchedule>(s, i.principal.subjectId, 'dashboards.schedule', key, payload);
  if (replay.replay) return replay.replay;
  if (doc.application.revision !== expected) throw new Refusal(409, 'revision_conflict');
  const next = nextOccurrenceInZone(request.cron, rt.now(), request.timezone);
  const current = await row(s, i.principal.workspaceId, id, true);
  if (current) throw new Refusal(409, 'revision_conflict');
  const values = [s.tenantId, i.principal.workspaceId, id, i.principal.subjectId, i.principal.subjectKind, i.principal.purpose, request.cron, Number(doc.application.ref.version.slice(1)), doc.application.revision, next, rt.now(), request.timezone, JSON.stringify(subscribers), subject];
  const saved = (await s.query<Row>(`INSERT INTO aplicacoes_dashboards.dashboard_schedules (tenant_id,workspace_id,app_id,owner_subject_id,owner_kind,owner_purpose,cron,state,published_version,published_revision,revision,next_run_at,created_at,timezone,subscribers,subject)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,1,$10,$11,$12,$13::jsonb,$14)
    ON CONFLICT (tenant_id,workspace_id,app_id) DO NOTHING
    RETURNING *`, values)).rows[0];
  if (!saved) throw new Refusal(409, 'revision_conflict');
  const result = dto(saved);
  await audit(s, i.principal, id, 'create', ctx, { revision: saved.revision, cron: saved.cron, timezone: saved.timezone, version: saved.published_version, subscribers: subscribers.length, subject: subject !== null });
  await finishIdempotent(s, i.principal.subjectId, 'dashboards.schedule', key, payload, result); return result;
}
/** Published dashboard schedules, such as the ListSchedules reference: no agenda is empty list (0 or 1 item), not 404. */
export async function getSchedule(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<DashboardSchedulePage | ReturnType<typeof hidden>> {
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const found = await row(s, i.principal.workspaceId, id);
  // canManage (R4A): The same rule of writing as the app that create, edit, pause and delete require. No effect reading: the decision is not audited here, only in use.
  const decision = await decide(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'app', id, version: 'current' }, operation: 'write', purpose: i.principal.purpose }, rt.policy);
  return assertValid<DashboardSchedulePage>('DashboardSchedulePage', { items: found ? [dto(found)] : [], canManage: decision.allow && decision.rowFilterDigest === null });
}
export async function setScheduleState(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, state: 'active' | 'paused', expected: number, key: string, ctx: Context) {
  const denied = await writable(rt, s, i, id, ctx); if (denied) return denied;
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const payload = digest({ workspaceId: i.principal.workspaceId, id, state, expected }); const operation = `dashboards.schedule.${state}`;
  const replay = await beginIdempotent<DashboardSchedule>(s, i.principal.subjectId, operation, key, payload); if (replay.replay) return replay.replay;
  const found = await row(s, i.principal.workspaceId, id, true); if (!found) return hidden();
  if (found.revision !== expected) throw new Refusal(409, 'revision_conflict');
  found.state = state; found.revision++; if (state === 'active') found.next_run_at = nextOccurrenceInZone(found.cron, rt.now(), found.timezone ?? 'UTC');
  const updated = (await s.query<Row>('UPDATE aplicacoes_dashboards.dashboard_schedules SET state=$4,revision=$5,next_run_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 RETURNING *', [s.tenantId, i.principal.workspaceId, id, found.state, found.revision, found.next_run_at])).rows[0]!;
  const result = dto(updated);
  await audit(s, i.principal, id, state, ctx, { revision: updated.revision });
  await finishIdempotent(s, i.principal.subjectId, operation, key, payload, result); return result;
}
export async function removeSchedule(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, ctx: Context) {
  const denied = await writable(rt, s, i, id, ctx); if (denied) return denied;
  const doc = await published(rt, s, i, id, ctx); if ('refusal' in doc) return doc;
  const payload = digest({ workspaceId: i.principal.workspaceId, id, expected }); const replay = await beginIdempotent<DashboardSchedule>(s, i.principal.subjectId, 'dashboards.schedule.delete', key, payload); if (replay.replay) return;
  const found = await row(s, i.principal.workspaceId, id, true); if (!found) return hidden();
  if (found.revision !== expected) throw new Refusal(409, 'revision_conflict');
  await s.query('DELETE FROM aplicacoes_dashboards.dashboard_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, i.principal.workspaceId, id]);
  await audit(s, i.principal, id, 'delete', ctx, { revision: found.revision });
  await finishIdempotent(s, i.principal.subjectId, 'dashboards.schedule.delete', key, payload, dto(found));
}
/** Unpublish (DSH-17): the active schedule to run, as the published version leaves the air. It is paused for the person to decide later. */
export async function pauseForUnpublish(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<void> {
  const paused = (await s.query<Row>("UPDATE aplicacoes_dashboards.dashboard_schedules SET state='paused',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND state='active' RETURNING *", [s.tenantId, i.principal.workspaceId, id])).rows[0];
  if (paused) await audit(s, i.principal, id, 'paused.unpublished', ctx, { revision: paused.revision, version: paused.published_version });
}
export async function tickSchedules(rt: Runtime, s: TenantSession, ctx: Context): Promise<number> {
  const now = rt.now(); const rows = (await s.query<Row>("SELECT * FROM aplicacoes_dashboards.dashboard_schedules WHERE tenant_id=$1 AND state='active' AND next_run_at <= $2 ORDER BY next_run_at,app_id LIMIT 10 FOR UPDATE SKIP LOCKED", [s.tenantId, now])).rows;
  for (const item of rows) {
    const principal: Principal = { tenantId: item.tenant_id, workspaceId: item.workspace_id, subjectId: item.owner_subject_id, subjectKind: item.owner_kind, groups: [], purpose: item.owner_purpose, sessionExpiresAt: new Date(now.getTime() + 180_000).toISOString() };
    const identity = await executionIdentity(s, principal, { refreshPrincipal: true });
    let failure: Refusal | null = null;
    let skipped: 'dashboard_in_trash' | 'query_in_trash' | null = null;
    // Trash (DAT-55): dashboard or query in the trash do not pause the schedule; the cycle is skipped until the restoration.
    if ((await s.query('SELECT 1 FROM aplicacoes_dashboards.dashboard_layouts WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND deleted_at IS NOT NULL', [s.tenantId, item.workspace_id, item.app_id])).rows.length > 0) skipped = 'dashboard_in_trash';
    await s.query('SAVEPOINT dashboard_refresh');
    try {
      if (skipped) { /* nothing to execute */ } else {
      if (!identity) throw new Refusal(404, 'policy_revoked');
      const doc = await get(rt, s, identity, item.app_id, `v${item.published_version}`, ctx);
      if (doc instanceof Denied) throw doc.refusal;
      for (const page of doc.pages) for (const widget of page.widgets) if (widget.kind !== 'text' && await rt.queries.inTrash(s, item.workspace_id, widget.query.id)) skipped = 'query_in_trash';
      if (!skipped)
      for (const page of doc.pages) for (const widget of page.widgets) if (widget.kind !== 'text') {
        const outcome = await run(rt, s, identity, item.app_id, widget.id, { version: `v${item.published_version}`, parameters: {}, filterValues: {}, budget: refreshBudget }, item.published_revision, digest({ tenantId: s.tenantId, workspaceId: item.workspace_id, schedule: item.app_id, version: item.published_version, widget: widget.id, at: item.next_run_at.toISOString() }), ctx);
        if (outcome instanceof Denied) throw outcome.refusal;
      }
      }
    } catch (error) {
      await s.query('ROLLBACK TO SAVEPOINT dashboard_refresh');
      // Infraestrutura/quota continues due to retry; deterministic pause failure without partial runs.
      if (!(error instanceof Refusal) || error.status === 503 || error.status === 429) throw error;
      failure = error;
    } finally { await s.query('RELEASE SAVEPOINT dashboard_refresh'); }
    if (failure) {
      await s.query("UPDATE aplicacoes_dashboards.dashboard_schedules SET state='paused',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3", [s.tenantId, item.workspace_id, item.app_id]);
      await audit(s, identity?.principal ?? principal, item.app_id, 'paused.automatic', ctx, { reason: failure.code, version: item.published_version }, false);
    } else {
      const notified = !skipped && identity ? await notifySubscribers(rt, s, identity, item, ctx) : null;
      await s.query('UPDATE aplicacoes_dashboards.dashboard_schedules SET next_run_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, item.workspace_id, item.app_id, nextOccurrenceInZone(item.cron, now, item.timezone ?? 'UTC')]);
      await audit(s, identity?.principal ?? principal, item.app_id, skipped ? 'refresh.skipped' : 'refresh', ctx, { version: item.published_version, scheduledAt: item.next_run_at.toISOString(), ...(skipped ? { reason: skipped } : {}), ...(notified && (notified.queued || notified.failed) ? { subscribers: notified } : {}) });
    }
  }
  return rows.length;
}
