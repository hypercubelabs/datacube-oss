// DAT-132. Automate on objects (owner Actions). An automation connects a condition (time or change in objects of a type) to effects: PROPOR an Action (continuous human
// approval in the normal flow of Actions), run a fixed version Function or notify a notification destination. The evaluation runs on the common scheduler
// (`tick`), always with the ATUAL identity of the owner (permit revoked = execution refused). Each event has a unique key: the same event never generates
// two executions or two proposals. No effect writes in object: only the invocation of an approved Action writes.
import { randomUUID } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ActionDefinition, AutomationEffectResult, AutomationRun, AutomationRunPage, ObjectAutomation, ObjectAutomationPage, ObjectAutomationRequest, ObjectRecord, ObjectRef, Principal, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { nextOccurrence } from '@datacube/jobs/cron';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { collectPage, decodeCursor, executionIdentity } from '@datacube/runs';
import { indexAutomation } from './search.ts';
import type { ActionsService, ActionFunctionsPort } from '@datacube/actions';
import type { OntologyService } from '@datacube/ontology';

interface Context { requestId: string }
type Source = { object: true } | { objectId: true } | { property: string } | { static: TypedValue };
type Effect = ObjectAutomationRequest['effects'][number];
type Condition = ObjectAutomationRequest['condition'];

/** Notification gateway port (DAT-82): the only outgoing of the automations out. */
export interface AutomateNotificationsPort {
  destinationType(s: TenantSession, who: ResolvedIdentity, destinationId: string, ctx: Context): Promise<'email' | 'slack' | 'webhook' | 'teams' | 'pagerduty' | null>;
  /** Line the execution notice; Launch Refusal when you cannot. Return the delivery id. */
  enqueue(s: TenantSession, who: ResolvedIdentity, destinationId: string, runId: string, key: string, ctx: Context): Promise<string>;
  status(s: TenantSession, workspaceId: string, deliveryIds: string[]): Promise<Map<string, { state: 'queued' | 'sending' | 'delivered' | 'failed'; attempts: number; lastError: string | null }>>;
}
export interface AutomateOptions {
  policy: DecideOptions;
  ontology: Pick<OntologyService, 'queryObjects' | 'getType'>;
  actions: Pick<ActionsService, 'admitActions' | 'getDefinition' | 'canPropose' | 'createProposal' | 'startFunctionRuns' | 'functionRunsState'>;
  functions: ActionFunctionsPort;
  notifications: AutomateNotificationsPort;
  now?: () => Date;
  /** Current identity of the owner to execute. null = no (repeated) access. Default: current membership (executionIdentity). */
  resolveIdentity?: (s: TenantSession, principal: Principal) => Promise<ResolvedIdentity | null>;
}

interface Row {
  archived_at:Date|null;archived_by:string|null;
  tenant_id: string; workspace_id: string; automation_id: string; owner_subject_id: string; owner_kind: Principal['subjectKind']; owner_purpose: string;
  spec: ObjectAutomationRequest; state: ObjectAutomation['state']; status: ObjectAutomation['status']; revision: number; next_at: Date; last_run_at: Date | null; created_at: Date;
}
interface RunRow {
  run_id: string; automation_id: string; event_key: string; scheduled_at: Date; started_at: Date; finished_at: Date | null; trigger: AutomationRun['trigger'];
  status: AutomationRun['status']; error_code: AutomationRun['errorCode']; effects: AutomationEffectResult[]; pending: { items: Pending[] } | null;
}
type Pending = { index: number; kind: 'function'; executionId: string; version: string } | { index: number; kind: 'proposal'; request: Record<string, unknown>; runs: Record<string, string> };

const maxDefaultPerDay = 100;
const eventsPerPass = 50;
const readCap = 1000;
const dayMs = 86_400_000;
const invalid = (field: string, message: string): Refusal => new Refusal(422, 'invalid_schema', [{ field, reason: 'invalid' }], { message });
const ref = (row: Row) => ({ tenantId: row.tenant_id, workspaceId: row.workspace_id, kind: 'automation', id: row.automation_id, version: String(row.revision) });
const dto = (row: Row): ObjectAutomation => assertValid<ObjectAutomation>('ObjectAutomation', {
  ref: ref(row), name: row.spec.name, ...(row.spec.description === undefined ? {} : { description: row.spec.description }), condition: row.spec.condition, effects: row.spec.effects,
  maxExecutionsPerDay: row.spec.maxExecutionsPerDay ?? maxDefaultPerDay, ownerSubjectId: row.owner_subject_id, state: row.state, status: row.status, revision: row.revision,
  nextEvaluationAt: row.state === 'enabled' ? row.next_at.toISOString() : null, lastRunAt: row.last_run_at?.toISOString() ?? null, createdAt: row.created_at.toISOString(),archived:!!row.archived_at,
});
function limitOf(limit = 20): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return limit;
}
/** Next due date of a schedule, no replacement of missed occurrences. */
export function nextDue(schedule: Extract<Condition, { kind: 'time' }>['schedule'], now: Date): Date {
  if ('cron' in schedule) return nextOccurrence(schedule.cron, now);
  const start = Date.parse(schedule.startAt), interval = schedule.intervalSeconds * 1000;
  return new Date(start + Math.max(0, Math.floor((now.getTime() - start) / interval) + 1) * interval);
}

export function createAutomateService(options: AutomateOptions) {
  const now = options.now ?? (() => new Date());
  const identityOf = options.resolveIdentity ?? ((s, p) => executionIdentity(s, p, { refreshPrincipal: true }));

  async function load(session: TenantSession, workspace: string, id: string, lock = false,includeArchived=false): Promise<Row | undefined> {
    return (await session.query<Row>(`SELECT * FROM acoes.automate_automations WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3${includeArchived?'':' AND archived_at IS NULL'}${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspace, id])).rows[0];
  }
  async function canArchive(s:TenantSession,i:ResolvedIdentity,row:Row){return !i.delegate&&!i.principal.delegatedSubjectId&&(row.owner_subject_id===i.principal.subjectId&&row.owner_kind===i.principal.subjectKind||!!await workspaceAdminIdentity(s,i,row.workspace_id));}
  async function permitted(session: TenantSession, identity: ResolvedIdentity, row: Row, operation: 'read' | 'write', ctx: Context): Promise<boolean> {
    if (row.owner_subject_id === identity.principal.subjectId && row.owner_kind === identity.principal.subjectKind && !identity.delegate) return true;
    return (await decideAndAudit(session, identity, { resource: ref(row), operation, purpose: identity.principal.purpose }, ctx, options.policy)).decision.allow;
  }
  async function audit(session: TenantSession, row: Row, principal: Principal, operation: string, ctx: Context, payload: unknown = {}) {
    await record(session, { principal, operation: `automate.${operation}`, resource: { kind: 'automation', id: row.automation_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, payload: { revision: row.revision, state: row.state, ...(payload as object) } });
  }

  // --- reading of objects by the identity of the owner ---
  function selectOf(spec: ObjectAutomationRequest, identifier: string): string[] {
    const names = new Set<string>();
    if (spec.condition.kind === 'objects') for (const f of spec.condition.filters) names.add(f.property);
    for (const e of spec.effects) {
      const map = e.kind === 'action' ? e.parameters : e.kind === 'function' ? e.arguments : {};
      for (const s of Object.values(map) as Source[]) if ('property' in s) names.add(s.property);
    }
    if (!names.size) names.add(identifier);
    return [...names];
  }
  async function matching(session: TenantSession, identity: ResolvedIdentity, spec: ObjectAutomationRequest, ctx: Context, cap = readCap): Promise<{ items: ObjectRecord[]; truncated: boolean }> {
    if (spec.condition.kind !== 'objects') return { items: [], truncated: false };
    const { typeId, filters } = spec.condition;
    const detail = await options.ontology.getType(session, identity, typeId, {}, ctx);
    if (detail instanceof Denied) throw detail.refusal;
    const identifier = detail.publishedVersion.identifierProperty;
    const select = selectOf(spec, identifier);
    const items: ObjectRecord[] = [];
    let cursor: string | null = null;
    for (;;) {
      const request = { type: { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind: 'object-type', id: typeId, version: 'current' }, filters, select, orderBy: [{ property: select[0]!, direction: 'asc' }], cursor, limit: 200 };
      const page = await options.ontology.queryObjects(session, identity, request, ctx);
      if (page instanceof Denied) throw page.refusal;
      items.push(...page.items.filter(item => item.state !== 'tombstone'));
      cursor = page.page.nextCursor ?? null;
      if (!cursor) return { items: items.slice(0, cap), truncated: false };
      if (items.length >= cap) return { items: items.slice(0, cap), truncated: true };
    }
  }

  // --- validation in creation ---
  const sourceKinds = (map: Record<string, Source>) => Object.values(map);
  async function validate(session: TenantSession, identity: ResolvedIdentity, spec: ObjectAutomationRequest, ctx: Context): Promise<void> {
    await options.actions.admitActions(session,identity.principal.workspaceId,spec.effects.flatMap(e=>e.kind==='action'?[e.actionId]:[]));
    const objects = spec.condition.kind === 'objects';
    if (spec.condition.kind === 'time') {
      if ('cron' in spec.condition.schedule) nextOccurrence(spec.condition.schedule.cron, now());
      else if (Date.parse(spec.condition.schedule.startAt) > now().getTime() + 365 * dayMs) throw invalid('condition.schedule', 'The schedule starts too far in the future.');
    } else {
      const detail = await options.ontology.getType(session, identity, spec.condition.typeId, {}, ctx);
      if (detail instanceof Denied) throw detail.refusal;
      try { await matching(session, identity, spec, ctx, 1); }
      catch (error) { if (error instanceof Refusal && error.status !== 404) throw invalid('condition.filters', 'The filters do not fit this object type.'); throw error; }
    }
    for (const [index, effect] of spec.effects.entries()) {
      const field = `effects.${index}`;
      const map = effect.kind === 'action' ? effect.parameters : effect.kind === 'function' ? effect.arguments : {};
      if (!objects && sourceKinds(map).some(s => !('static' in s))) throw invalid(field, 'A time condition has no object, so only fixed values can be passed.');
      if (effect.kind === 'action') {
        if (!await options.actions.canPropose(session, identity, effect.actionId, ctx)) throw hidden().refusal;
        const definition = await options.actions.getDefinition(session, identity, effect.actionId, ctx);
        if (definition instanceof Denied) throw definition.refusal;
        const names = parameterNames(definition.value);
        for (const key of Object.keys(effect.parameters)) if (!names.all.includes(key)) throw invalid(`${field}.parameters.${key}`, 'This Action has no such parameter.');
        for (const key of names.required) if (!(key in effect.parameters)) throw invalid(`${field}.parameters.${key}`, 'This Action needs a value for this parameter.');
        if (!names.rules && sourceKinds(effect.parameters).some(s => 'object' in s)) throw invalid(field, 'This Action takes the object id as text, not as an object.');
      } else if (effect.kind === 'function') {
        const signature = await options.functions.inspect(session, identity, effect.functionId, effect.version, ctx);
        if (!signature) throw hidden().refusal;
        const names = signature.parameters.map(p => p.name);
        for (const key of Object.keys(effect.arguments)) if (!names.includes(key)) throw invalid(`${field}.arguments.${key}`, 'This Function has no such parameter.');
        for (const key of names) if (!(key in effect.arguments)) throw invalid(`${field}.arguments.${key}`, 'This Function needs a value for this parameter.');
      } else if (!await options.notifications.destinationType(session, identity, effect.destinationId, ctx)) throw hidden().refusal;
    }
  }
  function parameterNames(definition: ActionDefinition): { all: string[]; required: string[]; rules: boolean } {
    const input = definition.input as unknown as { parameters?: Array<{ name: string; required?: boolean; kind?: string }>; columns?: Array<{ name: string; nullable?: boolean }>;schema?:{columns?:Array<{name:string;nullable?:boolean}>} };
    if (input.parameters) return { all: input.parameters.map(p => p.name), required: input.parameters.filter(p => p.required).map(p => p.name), rules: true };
    const columns=input.schema?.columns??input.columns??[];
    return { all: columns.map(c => c.name), required: columns.filter(c => !c.nullable).map(c => c.name), rules: false };
  }

  // --- effects ---
  const value = (source: Source, object: ObjectRecord | null, forFunction: boolean): unknown => {
    if ('static' in source) return source.static;
    if (!object) throw invalid('source', 'There is no object for this value.');
    if ('property' in source) { const found = object.properties[source.property]; if (!found) throw invalid('source', 'The object does not expose this property.'); return found; }
    if ('objectId' in source) return { type: 'string', value: object.object.objectId };
    return forFunction ? { type: 'object', objectId: object.object.objectId } : { object: object.object };
  };
  const done = (index: number, kind: AutomationEffectResult['kind'], state: AutomationEffectResult['state'], summary: string, extra: Partial<AutomationEffectResult> = {}): AutomationEffectResult =>
    ({ index, kind, state, summary, proposalId: null, executionId: null, deliveryId: null, ...extra });

  async function runEffect(session: TenantSession, row: Row, identity: ResolvedIdentity, effect: Effect, index: number, runId: string, object: ObjectRecord | null, ctx: Context): Promise<{ result: AutomationEffectResult; pending?: Pending; code?: AutomationRun['errorCode'] }> {
    const key = `automate-${runId}-${index}`;
    try {
      if (effect.kind === 'notification') {
        const id = await options.notifications.enqueue(session, identity, effect.destinationId, runId, key, ctx);
        return { result: done(index, 'notification', 'queued', `Notification "${effect.label}" queued.`, { deliveryId: id }) };
      }
      if (effect.kind === 'function') {
        const args: Record<string, unknown> = {};
        for (const [name, source] of Object.entries(effect.arguments)) args[name] = value(source, object, true);
        const executionId = await options.functions.start(session, identity, effect.functionId, effect.version, args, key, ctx);
        return { result: done(index, 'function', 'running', `Function ${effect.functionId} v${effect.version} is running.`, { executionId }), pending: { index, kind: 'function', executionId, version: effect.version } };
      }
      const definition = await options.actions.getDefinition(session, identity, effect.actionId, ctx);
      if (definition instanceof Denied) return { result: done(index, 'action', 'failed', 'The Action is no longer available to the automation owner.'), code: 'action_unavailable' };
      const names = parameterNames(definition.value);
      const map: Record<string, unknown> = {};
      for (const [name, source] of Object.entries(effect.parameters)) map[name] = value(source, object, false);
      const usesObject = Object.values(effect.parameters).some(s => 'object' in s || 'objectId' in s);
      const request: Record<string, unknown> = {
        definition: { tenantId: session.tenantId, workspaceId: row.workspace_id, kind: 'action', id: effect.actionId, version: 'current' },
        input: names.rules ? {} : map, ...(names.rules ? { inputs: [map] } : {}), readSet: object && usesObject ? [object.object] : [],
      };
      const runs = await options.actions.startFunctionRuns(session, identity, request, key, ctx);
      if (runs instanceof Denied) return { result: done(index, 'action', 'failed', 'The automation owner can no longer propose this Action.'), code: 'access_denied' };
      if (Object.keys(runs).length) return { result: done(index, 'action', 'running', `Waiting for a Function that calculates "${effect.actionId}".`), pending: { index, kind: 'proposal', request, runs } };
      const proposal = await options.actions.createProposal(session, identity, request, key, ctx);
      if (proposal instanceof Denied) return { result: done(index, 'action', 'failed', 'The Action refused the proposal.'), code: 'access_denied' };
      return { result: done(index, 'action', 'proposed', `Proposed Action "${effect.actionId}". It waits for human approval.`, { proposalId: proposal.value.ref.id }) };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const code: AutomationRun['errorCode'] = error.status === 403 || error.status === 404 ? 'access_denied' : error.status === 422 ? 'invalid_input' : 'dependency_unavailable';
      const why = error.status === 404 || error.status === 403 ? 'the owner has no access to it' : error.status === 429 ? 'too many were sent in the last minute' : error.status === 422 ? 'the values do not fit' : 'it is unavailable';
      return { result: done(index, effect.kind, 'failed', `The ${effect.kind} effect failed because ${why}.`), code };
    }
  }
  const finalStatus = (effects: AutomationEffectResult[]): AutomationRun['status'] => {
    if (effects.some(e => e.state === 'running')) return 'running';
    const failed = effects.filter(e => e.state === 'failed').length;
    return failed === 0 ? 'succeeded' : failed === effects.length ? 'failed' : 'partial';
  };

  /** Creates the execution of the event (dempotent by key) and fires the effects. null = the event already had execution. */
  async function execute(session: TenantSession, row: Row, identity: ResolvedIdentity, trigger: AutomationRun['trigger'], eventKey: string, scheduledAt: Date, object: ObjectRecord | null, ctx: Context): Promise<RunRow | null> {
    const at = now();
    const spec = row.spec;
    const used = Number((await session.query<{ n: string }>("SELECT count(*) AS n FROM acoes.automate_runs WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND status<>'skipped' AND started_at > $4", [session.tenantId, row.workspace_id, row.automation_id, new Date(at.getTime() - dayMs)])).rows[0]!.n);
    const limited = used >= (spec.maxExecutionsPerDay ?? maxDefaultPerDay);
    const runId = `run-${randomUUID()}`;
    const inserted = (await session.query<RunRow>(`INSERT INTO acoes.automate_runs (tenant_id,workspace_id,automation_id,run_id,event_key,scheduled_at,started_at,finished_at,trigger,status,error_code,effects)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,'[]'::jsonb) ON CONFLICT (tenant_id,workspace_id,automation_id,event_key) DO NOTHING RETURNING *`,
    [session.tenantId, row.workspace_id, row.automation_id, runId, eventKey, scheduledAt, at, limited ? at : null, JSON.stringify(trigger), limited ? 'skipped' : 'running', limited ? 'limit_reached' : null])).rows[0];
    if (!inserted) return null;
    if (limited) return inserted;
    const effects: AutomationEffectResult[] = [], pending: Pending[] = [];
    let code: AutomationRun['errorCode'] = null;
    for (const [index, effect] of spec.effects.entries()) {
      await session.query('SAVEPOINT automate_effect');
      let out: Awaited<ReturnType<typeof runEffect>>;
      try { out = await runEffect(session, row, identity, effect, index, runId, object, ctx); }
      catch (error) { await session.query('ROLLBACK TO SAVEPOINT automate_effect'); await session.query('RELEASE SAVEPOINT automate_effect'); throw error; }
      // Failure does not leave half written; the reason remains in the result.
      if (out.result.state === 'failed') { await session.query('ROLLBACK TO SAVEPOINT automate_effect'); code ??= out.code ?? null; }
      await session.query('RELEASE SAVEPOINT automate_effect');
      effects.push(out.result);
      if (out.pending) pending.push(out.pending);
    }
    const status = finalStatus(effects);
    const updated = (await session.query<RunRow>('UPDATE acoes.automate_runs SET status=$4, finished_at=$5, error_code=$6, effects=$7::jsonb, pending=$8::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 RETURNING *',
      [session.tenantId, row.workspace_id, runId, status, status === 'running' ? null : at, status === 'failed' || status === 'partial' ? code : null, JSON.stringify(effects), pending.length ? JSON.stringify({ items: pending }) : null])).rows[0]!;
    await audit(session, row, identity.principal, 'run', ctx, { runId, eventKey: digest(eventKey), status, effects: effects.map(e => `${e.kind}:${e.state}`) });
    return updated;
  }

  /** The executions continue with asynchronous effect (Function). */
  async function poll(session: TenantSession, row: Row, identity: ResolvedIdentity | null, ctx: Context): Promise<void> {
    const runs = (await session.query<RunRow>("SELECT * FROM acoes.automate_runs WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND status='running' ORDER BY started_at LIMIT 20", [session.tenantId, row.workspace_id, row.automation_id])).rows;
    for (const run of runs) {
      const effects = [...run.effects];
      const remaining: Pending[] = [];
      for (const item of run.pending?.items ?? []) {
        const set = (state: AutomationEffectResult['state'], summary: string, extra: Partial<AutomationEffectResult> = {}) => { effects[item.index] = { ...effects[item.index]!, state, summary, ...extra }; };
        if (!identity) { set('failed', 'The automation owner lost access, so this effect was stopped.'); continue; }
        try {
          if (item.kind === 'function') {
            const found = await options.functions.result(session, identity, item.executionId, ctx);
            if (!found) set('failed', 'The Function run could not be found.');
            else if (found.execution.state === 'running') remaining.push(item);
            else if (found.execution.state === 'failed') set('failed', 'The Function stopped with an error.');
            else set('succeeded', `Function ran (v${item.version}).`);
          } else {
            const state = await options.actions.functionRunsState(session, identity, item.runs, ctx);
            if (state.state === 'running') remaining.push(item);
            else if (state.state === 'failed') set('failed', 'The Function that calculates the Action failed, so nothing was proposed.');
            else {
              const proposal = await options.actions.createProposal(session, identity, { ...item.request, functionRuns: item.runs }, `automate-${run.run_id}-${item.index}`, ctx);
              if (proposal instanceof Denied) set('failed', 'The Action refused the proposal.');
              else set('proposed', 'Proposed the Action. It waits for human approval.', { proposalId: proposal.value.ref.id });
            }
          }
        } catch (error) { if (!(error instanceof Refusal)) throw error; set('failed', 'The effect could not finish.'); }
      }
      const status = remaining.length ? 'running' : finalStatus(effects);
      await session.query('UPDATE acoes.automate_runs SET status=$4, finished_at=$5, effects=$6::jsonb, pending=$7::jsonb, error_code=$8 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',
        [session.tenantId, row.workspace_id, run.run_id, status, status === 'running' ? null : now(), JSON.stringify(effects), remaining.length ? JSON.stringify({ items: remaining }) : null, status === 'failed' || status === 'partial' ? 'function_failed' : null]);
    }
  }

  /** First photograph of the set: whoever already satisfies the condition does not fire (only what enters or changes afterwards). */
  async function baseline(session: TenantSession, row: Row, identity: ResolvedIdentity, ctx: Context): Promise<void> {
    await session.query('DELETE FROM acoes.automate_members WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, row.automation_id]);
    if (row.spec.condition.kind !== 'objects') return;
    const { items } = await matching(session, identity, row.spec, ctx);
    for (const item of items) await session.query('INSERT INTO acoes.automate_members (tenant_id,workspace_id,automation_id,object_id,last_revision) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [session.tenantId, row.workspace_id, row.automation_id, item.object.objectId, item.object.revision]);
  }

  const runDto = async (session: TenantSession, workspace: string, run: RunRow): Promise<AutomationRun> => {
    const ids = run.effects.flatMap(e => e.deliveryId ? [e.deliveryId] : []);
    const status = ids.length ? await options.notifications.status(session, workspace, ids) : new Map();
    const effects = run.effects.map(e => {
      const delivery = e.deliveryId ? status.get(e.deliveryId) : undefined;
      if (!delivery) return e;
      if (delivery.state === 'delivered') return { ...e, state: 'delivered' as const, summary: `Delivered on attempt ${delivery.attempts}.` };
      if (delivery.state === 'failed') return { ...e, state: 'failed' as const, summary: `Delivery failed after ${delivery.attempts} attempts.` };
      return { ...e, state: 'queued' as const };
    });
    return assertValid<AutomationRun>('AutomationRun', { id: run.run_id, automationId: run.automation_id, scheduledAt: run.scheduled_at.toISOString(), startedAt: run.started_at.toISOString(), finishedAt: run.finished_at?.toISOString() ?? null, trigger: run.trigger, status: run.status, errorCode: run.error_code, effects });
  };

  return {
    async create(session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, ctx: Context): Promise<ObjectAutomation | Denied> {
      if (!isValid('ObjectAutomationRequest', body)) throw new Refusal(400, 'invalid_schema');
      if (identity.delegate) throw new Refusal(403, 'forbidden');
      const spec = body as ObjectAutomationRequest;
      await validate(session, identity, spec, ctx);
      const operation = `automate.create.${identity.principal.workspaceId}`, sum = digest(spec);
      const receipt = await beginIdempotent<ObjectAutomation>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) {const current=await load(session,identity.principal.workspaceId,receipt.replay.ref.id);return current&&await permitted(session,identity,current,'read',ctx)?dto(current):hidden();}
      const at = now();
      const next = spec.condition.kind === 'time' ? nextDue(spec.condition.schedule, at) : new Date(at.getTime() + spec.condition.evaluateEverySeconds * 1000);
      const row = (await session.query<Row>(`INSERT INTO acoes.automate_automations (tenant_id,workspace_id,automation_id,owner_subject_id,owner_kind,owner_purpose,spec,state,next_at,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'enabled',$8,$9) RETURNING *`, [session.tenantId, identity.principal.workspaceId, `auto-${randomUUID()}`, identity.principal.subjectId, identity.principal.subjectKind, identity.principal.purpose, JSON.stringify(spec), next, at])).rows[0]!;
      await baseline(session, row, identity, ctx);
      const result = dto(row);
      await audit(session, row, identity.principal, 'created', ctx);
      await indexAutomation(session, row);
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    async get(session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<ObjectAutomation | Denied> {
      const row = await load(session, identity.principal.workspaceId, id);
      if (!row || !await permitted(session, identity, row, 'read', ctx)) return hidden();
      return dto(row);
    },
    async list(session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string;archived?:boolean }, ctx: Context): Promise<ObjectAutomationPage> {
      const page = await collectPage<Row>(limitOf(query.limit), query.cursor ? decodeCursor(query.cursor) : null,
        async (after, size) => (await session.query<Row>(`SELECT * FROM acoes.automate_automations WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::timestamptz IS NULL OR (created_at,automation_id)<($3,$4)) AND (archived_at IS NOT NULL)=$6 ORDER BY created_at DESC,automation_id DESC LIMIT $5`,
          [session.tenantId, identity.principal.workspaceId, after?.createdAt ?? null, after?.id ?? null, size,query.archived===true])).rows,
        row => ({ createdAt: row.created_at, id: row.automation_id }), async row => await permitted(session, identity, row, 'read', ctx)&&(!query.archived||await canArchive(session,identity,row)));
      return assertValid('ObjectAutomationPage', { items: page.accepted.map(dto), nextCursor: page.next });
    },
    /** Execution history (when, what fired, effect, result). Warnings show the current state of delivery. */
    async runs(session: TenantSession, identity: ResolvedIdentity, id: string, query: { limit?: number; cursor?: string }, ctx: Context): Promise<AutomationRunPage | Denied> {
      const row = await load(session, identity.principal.workspaceId, id);
      if (!row || !await permitted(session, identity, row, 'read', ctx)) return hidden();
      const page = await collectPage<RunRow>(limitOf(query.limit), query.cursor ? decodeCursor(query.cursor) : null,
        async (after, size) => (await session.query<RunRow>(`SELECT * FROM acoes.automate_runs WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND ($4::timestamptz IS NULL OR (started_at,run_id)<($4,$5)) ORDER BY started_at DESC,run_id DESC LIMIT $6`,
          [session.tenantId, row.workspace_id, id, after?.createdAt ?? null, after?.id ?? null, size])).rows,
        r => ({ createdAt: r.started_at, id: r.run_id }), async () => true);
      const items: AutomationRun[] = [];
      for (const r of page.accepted) items.push(await runDto(session, row.workspace_id, r));
      return assertValid('AutomationRunPage', { items, nextCursor: page.next });
    },
    /** Pause and resume. Pause does not evaluate or fire; when resuming, what happened during the pause does not fire afterwards. */
    async setArchived(session:TenantSession,identity:ResolvedIdentity,id:string,archive:boolean,expected:number,key:string,ctx:Context):Promise<ObjectAutomation|Denied>{
      const row=await load(session,identity.principal.workspaceId,id,true,true);
      if(!row||!await permitted(session,identity,row,'read',ctx))return hidden();
      if(!await canArchive(session,identity,row))return new Denied(403,'forbidden');
      const operation=`automate.${archive?'archive':'restore'}.${row.workspace_id}`,sum=digest({id,archive,expected});
      const receipt=await beginIdempotent<ObjectAutomation>(session,identity.principal.subjectId,operation,assertIdempotencyKey(key),sum);
      if(receipt.replay){if(row.revision!==receipt.replay.revision||!!row.archived_at!==archive)throw new Refusal(409,'revision_conflict');return dto(row);}
      if(row.revision!==expected||!!row.archived_at===archive)throw new Refusal(409,'revision_conflict');
      if((await session.query("SELECT 1 FROM acoes.automate_runs WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND status='running' LIMIT 1",[session.tenantId,row.workspace_id,id])).rows.length)throw new Refusal(409,'invalid_transition',[{field:'runs',reason:'conflict'}]);
      if(!archive)await validate(session,identity,row.spec,ctx);
      row.state='paused';row.revision++;row.archived_at=archive?now():null;row.archived_by=archive?identity.principal.subjectId:null;
      await session.query('UPDATE acoes.automate_automations SET state=$4,revision=$5,archived_at=$6,archived_by=$7 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3',[session.tenantId,row.workspace_id,id,row.state,row.revision,row.archived_at,row.archived_by]);
      await audit(session,row,identity.principal,archive?'archived':'restored',ctx);await indexAutomation(session,row);const result=dto(row);await finishIdempotent(session,identity.principal.subjectId,operation,key,sum,result);return result;
    },
    async setState(session: TenantSession, identity: ResolvedIdentity, id: string, state: ObjectAutomation['state'], expected: number, key: string, ctx: Context): Promise<ObjectAutomation | Denied> {
      const row = await load(session, identity.principal.workspaceId, id, true);
      if (!row || !await permitted(session, identity, row, 'read', ctx)) return hidden();
      if (!await permitted(session, identity, row, 'write', ctx)) return new Denied(403, 'forbidden');
      const operation = `automate.${state}.${row.workspace_id}`, sum = digest({ id, state, expected });
      const receipt = await beginIdempotent<ObjectAutomation>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) {if(row.revision!==receipt.replay.revision)throw new Refusal(409,'revision_conflict');return dto(row);}
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      row.state = state; row.revision++;
      if (state === 'enabled') {
        const owner = await identityOf(session, { tenantId: row.tenant_id, workspaceId: row.workspace_id, subjectId: row.owner_subject_id, subjectKind: row.owner_kind, groups: [], purpose: row.owner_purpose, sessionExpiresAt: new Date(now().getTime() + 300_000).toISOString() });
        if (owner) await baseline(session, row, owner, ctx);
        row.next_at = row.spec.condition.kind === 'time' ? nextDue(row.spec.condition.schedule, now()) : new Date(now().getTime() + row.spec.condition.evaluateEverySeconds * 1000);
      }
      await session.query('UPDATE acoes.automate_automations SET state=$4, revision=$5, next_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, id, state, row.revision, row.next_at]);
      const result = dto(row);
      await audit(session, row, identity.principal, state === 'paused' ? 'paused' : 'resumed', ctx);
      // The entry of the search follows the review (pause and resume also change automation).
      await indexAutomation(session, row);
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    /** What the notification gateway can tell the destination about execution: automation only name and state. null = no reading. */
    async runEvent(session: TenantSession, identity: ResolvedIdentity, runId: string, ctx: Context): Promise<{ name: string; state: string; automationId: string } | null> {
      const run = (await session.query<RunRow>('SELECT * FROM acoes.automate_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3', [session.tenantId, identity.principal.workspaceId, runId])).rows[0];
      const row = run ? await load(session, identity.principal.workspaceId, run.automation_id) : undefined;
      if (!run || !row || !await permitted(session, identity, row, 'read', ctx)) return null;
      return { name: row.spec.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) || 'Automation', state: 'triggered', automationId: row.automation_id };
    },
    /** A serial and limited step. The lock of the definition serializes evaluation, collection and pause: two instances do not duplicate execution. */
    async tick(session: TenantSession, ctx: Context): Promise<number> {
      const at = now();
      const { rows } = await session.query<Row>(`SELECT a.* FROM acoes.automate_automations a WHERE a.tenant_id=$1 AND a.archived_at IS NULL AND
        ((a.state='enabled' AND a.next_at<=$2) OR EXISTS (SELECT 1 FROM acoes.automate_runs r WHERE r.tenant_id=a.tenant_id AND r.workspace_id=a.workspace_id AND r.automation_id=a.automation_id AND r.status='running'))
        ORDER BY a.next_at,a.automation_id LIMIT 10 FOR UPDATE OF a SKIP LOCKED`, [session.tenantId, at]);
      // The entire transaction (including poll) takes a single set by workspace before the effects.
      const admissions=new Map<string,Set<string>>();
      for(const row of rows){const ids=admissions.get(row.workspace_id)??new Set<string>();for(const e of row.spec.effects)if(e.kind==='action')ids.add(e.actionId);admissions.set(row.workspace_id,ids);}
      for(const [ws,ids] of [...admissions].sort(([a],[b])=>a.localeCompare(b))){
        const pending=(await session.query<{pending:{items:Pending[]}|null}>("SELECT r.pending FROM acoes.automate_runs r WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND r.automation_id=ANY($3::text[]) AND r.status='running'",[session.tenantId,ws,rows.filter(r=>r.workspace_id===ws).map(r=>r.automation_id)])).rows;
        for(const run of pending)for(const item of run.pending?.items??[])if(item.kind==='proposal'){const ref=item.request.definition;if(ref&&typeof ref==='object'&&'id'in ref&&typeof ref.id==='string')ids.add(ref.id);}
        await options.actions.admitActions(session,ws,[...ids].sort());
      }
      for (const row of rows) {
        const principal: Principal = { tenantId: row.tenant_id, workspaceId: row.workspace_id, subjectId: row.owner_subject_id, subjectKind: row.owner_kind, groups: [], purpose: row.owner_purpose, sessionExpiresAt: new Date(at.getTime() + 300_000).toISOString() };
        const identity = await identityOf(session, principal);
        let allowed = identity !== null;
        if (identity) { try { allowed = await permitted(session, identity, row, 'read', ctx); } catch (error) { if (!(error instanceof Refusal)) throw error; allowed = false; } }
        await poll(session, row, allowed ? identity : null, ctx);
        if (row.state !== 'enabled' || row.next_at > at) continue;
        const every = row.spec.condition.kind === 'objects' ? row.spec.condition.evaluateEverySeconds * 1000 : 0;
        const scheduled = row.next_at;
        let next = row.spec.condition.kind === 'time' ? nextDue(row.spec.condition.schedule, at) : new Date(at.getTime() + every);
        let status: Row['status'] = 'ok';
        if (!identity || !allowed) {
          await session.query(`INSERT INTO acoes.automate_runs (tenant_id,workspace_id,automation_id,run_id,event_key,scheduled_at,started_at,finished_at,trigger,status,error_code,effects)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8::jsonb,'failed','access_denied','[]'::jsonb) ON CONFLICT DO NOTHING`, [session.tenantId, row.workspace_id, row.automation_id, `run-${randomUUID()}`, `denied:${scheduled.toISOString()}`, scheduled, at, JSON.stringify({ kind: row.spec.condition.kind === 'time' ? 'time' : 'object', object: null })]);
          status = 'error';
        } else {
          await session.query('SAVEPOINT automate_eval');
          try {
            if (row.spec.condition.kind === 'time') {
              const made = await execute(session, row, identity, { kind: 'time', object: null }, `time:${scheduled.toISOString()}`, scheduled, null, ctx);
              if (made) status = made.status === 'failed' ? 'error' : 'triggered';
            } else {
              const mode = row.spec.condition.trigger;
              const { items, truncated } = await matching(session, identity, row.spec, ctx);
              const members = new Map((await session.query<{ object_id: string; last_revision: number }>('SELECT object_id,last_revision FROM acoes.automate_members WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, row.automation_id])).rows.map(m => [m.object_id, m.last_revision]));
              const events = items.filter(item => { const seen = members.get(item.object.objectId); return seen === undefined || (mode === 'modified' && item.object.revision > seen); });
              const batch = events.slice(0, eventsPerPass), leftover = new Set(events.slice(eventsPerPass).map(e => e.object.objectId));
              for (const item of batch) {
                const made = await execute(session, row, identity, { kind: 'object', object: { typeId: item.object.typeId, objectId: item.object.objectId, revision: item.object.revision } }, `obj:${item.object.objectId}:${item.object.revision}`, scheduled, item, ctx);
                if (made) status = made.status === 'failed' ? 'error' : 'triggered';
              }
              for (const item of items) if (!leftover.has(item.object.objectId)) await session.query('INSERT INTO acoes.automate_members (tenant_id,workspace_id,automation_id,object_id,last_revision) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,workspace_id,automation_id,object_id) DO UPDATE SET last_revision=EXCLUDED.last_revision', [session.tenantId, row.workspace_id, row.automation_id, item.object.objectId, item.object.revision]);
              if (!truncated) await session.query('DELETE FROM acoes.automate_members WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND NOT (object_id = ANY($4::text[]))', [session.tenantId, row.workspace_id, row.automation_id, items.map(i => i.object.objectId)]);
              if (leftover.size) next = at;
              if (truncated) status = 'error';
            }
            await session.query('RELEASE SAVEPOINT automate_eval');
          } catch (error) {
            await session.query('ROLLBACK TO SAVEPOINT automate_eval'); await session.query('RELEASE SAVEPOINT automate_eval');
            if (!(error instanceof Refusal)) throw error;
            status = 'error';
          }
        }
        await session.query('UPDATE acoes.automate_automations SET next_at=$4, status=$5, last_run_at=CASE WHEN $5=\'triggered\' THEN $6 ELSE last_run_at END WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, row.automation_id, next, status, at]);
      }
      return rows.length;
    },
  };
}
export type AutomateService = ReturnType<typeof createAutomateService>;
export type { ObjectRef };

export async function beforeArchiveAutomationAction(s:TenantSession,workspaceId:string,id:string){
 const used=(await s.query("SELECT 1 FROM acoes.automate_automations WHERE tenant_id=$1 AND workspace_id=$2 AND archived_at IS NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(spec->'effects') e WHERE e->>'kind'='action' AND e->>'actionId'=$3) LIMIT 1",[s.tenantId,workspaceId,id])).rows.length;
 if(used)throw new Refusal(409,'invalid_transition',[{field:'dependents',reason:'conflict'}]);
}
