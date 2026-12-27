// Checkpoints (DAT-124): rules of justification, registration of justifications and consultation for administrators.
// The collection of the access itself is in `decide` (policy/checkpoints.ts); here only the administration and registration.
//   metastore admin: creates and removes rules and query the record;
//   who could already access the resource (without justification) sees the requirement and records the justification; the others receive 404.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { checkpointStatus, currentPolicyVersion, decide, decideAndAudit } from '@datacube/policy';
import type { CheckpointAction, CheckpointPrompt, DecideOptions } from '@datacube/policy';
import { isMetastoreAdmin } from './governed-tags.ts';
import { Denied, hidden } from './outcome.ts';

type ScopeKind = 'marking' | 'dataset' | 'object-type';
type ResKind = 'dataset' | 'object-type';
export interface CheckpointRuleView { id: string; scopeKind: ScopeKind; scopeId: string; scopeLabel: string; action: CheckpointAction; promptType: CheckpointPrompt; reasons: string[]; validityMinutes: number; createdBy: string; createdAt: string }
export interface CheckpointRequirement { required: boolean; satisfied: boolean; action: CheckpointAction; ruleId: string | null; promptType: CheckpointPrompt | null; reasons: string[]; validityMinutes: number | null; validUntil: string | null }
export interface JustificationView { id: string; subjectKind: string; subjectId: string; resourceKind: ResKind; resourceId: string; resourceLabel: string; action: CheckpointAction; ruleId: string; reason: string; grantedAt: string; expiresAt: string; active: boolean }
export interface CheckpointCtx { requestId: string }

const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const oneOf = <T extends string>(v: unknown, list: readonly T[], field: string): T => { if (typeof v !== 'string' || !list.includes(v as T)) throw invalid(field); return v as T; };
const clean = (v: unknown, field: string, min: number, max: number): string => {
  if (typeof v !== 'string' || v.includes('\u0000')) throw invalid(field);
  const t = v.trim();
  if (t.length < min || t.length > max) throw invalid(field);
  return t;
};
const actions = ['view', 'export'] as const;

export function createCheckpointsService(policy: DecideOptions) {
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const clock = () => (policy.now ?? (() => new Date()))();
  const audit = async (s: TenantSession, i: ResolvedIdentity, ctx: CheckpointCtx, operation: string, kind: string, id: string, decision: 'allowed' | 'denied', payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind, id }, decision, policyVersion: await currentPolicyVersion(s, ws(i), policy.versionKey), requestId: ctx.requestId, payload });

  async function datasetId(s: TenantSession, w: string, ref: string): Promise<string | null> {
    if (/^[^.\s]+\.[^.\s]+\.[^.\s]+$/.test(ref)) {
      const r = (await s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [s.tenantId, w, ...ref.split('.')])).rows[0];
      if (r) return r.dataset_id;
    }
    return (await s.query('SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 LIMIT 1', [s.tenantId, w, ref])).rows.length ? ref : null;
  }
  /** Legible names (table and marking) for the administration screens. */
  async function labels(s: TenantSession, w: string, items: ReadonlyArray<{ kind: string; id: string }>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ds = [...new Set(items.filter(x => x.kind === 'dataset').map(x => x.id))];
    if (ds.length) for (const r of (await s.query<{ dataset_id: string; n: string }>("SELECT dataset_id,catalog_name||'.'||schema_name||'.'||table_name AS n FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=ANY($3::text[])", [s.tenantId, w, ds])).rows) out.set('dataset\u0000' + r.dataset_id, r.n);
    const mk = [...new Set(items.filter(x => x.kind === 'marking').map(x => x.id))];
    if (mk.length) for (const r of (await s.query<{ marking_id: string; n: string }>("SELECT k.marking_id,c.name||': '||k.name AS n FROM dados.markings k JOIN dados.marking_categories c ON c.tenant_id=k.tenant_id AND c.workspace_id=k.workspace_id AND c.category_id=k.category_id WHERE k.tenant_id=$1 AND k.workspace_id=$2 AND k.marking_id=ANY($3::text[])", [s.tenantId, w, mk])).rows) out.set('marking\u0000' + r.marking_id, r.n);
    return out;
  }
  const label = (m: Map<string, string>, kind: string, id: string) => m.get(kind + '\u0000' + id) ?? id;

  /** Would access be worth without justification? Only then does the requirement exist for the person. */
  async function baseAccess(s: TenantSession, i: ResolvedIdentity, kind: ResKind, id: string): Promise<boolean> {
    return (await decide(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind, id, version: 'current' }, operation: 'read', purpose: i.principal.purpose }, { ...policy, ignoreCheckpoints: true })).allow;
  }
  const toRequirement = (action: CheckpointAction, st: Awaited<ReturnType<typeof checkpointStatus>>): CheckpointRequirement => ({
    required: !!st.rule, satisfied: st.satisfied, action, ruleId: st.rule?.ruleId ?? null, promptType: st.rule?.promptType ?? null, reasons: st.rule?.reasons ?? [],
    validityMinutes: st.rule?.validityMinutes ?? null, validUntil: st.validUntil ? st.validUntil.toISOString() : null,
  });
  async function resolveTarget(s: TenantSession, i: ResolvedIdentity, kindIn: unknown, idIn: unknown): Promise<{ kind: ResKind; id: string } | null> {
    const kind = oneOf(kindIn, ['dataset', 'object-type'] as const, 'kind');
    const raw = clean(idIn, 'id', 1, 400);
    const id = kind === 'dataset' ? await datasetId(s, ws(i), raw) : raw;
    return id ? { kind, id } : null;
  }

  return {
    async listRules(s: TenantSession, i: ResolvedIdentity, ctx: CheckpointCtx): Promise<{ items: CheckpointRuleView[] } | Denied> {
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'checkpoint.rule.list', 'checkpoint-rule', 'all', 'denied', {}); return new Denied(403, 'forbidden'); }
      const rows = (await s.query<{ rule_id: string; scope_kind: ScopeKind; scope_id: string; action: CheckpointAction; prompt_type: CheckpointPrompt; reasons: string[]; validity_minutes: number; created_by: string; created_at: Date }>(
        'SELECT rule_id,scope_kind,scope_id,action,prompt_type,reasons,validity_minutes,created_by,created_at FROM dados.checkpoint_rules WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY created_at DESC,rule_id', [s.tenantId, ws(i)])).rows;
      const names = await labels(s, ws(i), rows.map(r => ({ kind: r.scope_kind, id: r.scope_id })));
      return { items: rows.map(r => ({ id: r.rule_id, scopeKind: r.scope_kind, scopeId: r.scope_id, scopeLabel: label(names, r.scope_kind, r.scope_id), action: r.action, promptType: r.prompt_type, reasons: r.reasons, validityMinutes: r.validity_minutes, createdBy: r.created_by, createdAt: r.created_at.toISOString() })) };
    },

    /** Creates the rule of the target and action; an earlier rule of the same target and action is retired. */
    async saveRule(s: TenantSession, i: ResolvedIdentity, input: Record<string, unknown>, ctx: CheckpointCtx): Promise<CheckpointRuleView | Denied> {
      const scopeKind = oneOf(input.scopeKind, ['marking', 'dataset', 'object-type'] as const, 'scopeKind');
      const rawScope = clean(input.scopeId, 'scopeId', 1, 400);
      const action = oneOf(input.action, actions, 'action');
      const promptType = oneOf(input.promptType, ['text', 'reasons'] as const, 'promptType');
      const validity = input.validityMinutes;
      if (typeof validity !== 'number' || !Number.isInteger(validity) || validity < 1 || validity > 10080) throw invalid('validityMinutes');
      let reasons: string[] = [];
      if (promptType === 'reasons') {
        if (!Array.isArray(input.reasons) || input.reasons.length < 1 || input.reasons.length > 20) throw invalid('reasons');
        reasons = [...new Set(input.reasons.map(r => clean(r, 'reasons', 1, 120)))];
      } else if (Array.isArray(input.reasons) && input.reasons.length) throw invalid('reasons');
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'checkpoint.rule.save', 'checkpoint-rule', 'new', 'denied', {}); return new Denied(403, 'forbidden'); }
      let scopeId: string | null = rawScope;
      if (scopeKind === 'marking') scopeId = (await s.query('SELECT 1 FROM dados.markings WHERE tenant_id=$1 AND workspace_id=$2 AND marking_id=$3 AND deleted_at IS NULL', [s.tenantId, ws(i), rawScope])).rows.length ? rawScope : null;
      else if (scopeKind === 'dataset') scopeId = await datasetId(s, ws(i), rawScope);
      else scopeId = (await s.query('SELECT 1 FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 LIMIT 1', [s.tenantId, ws(i), rawScope])).rows.length ? rawScope : null;
      if (!scopeId) return hidden();
      await s.query('UPDATE dados.checkpoint_rules SET deleted_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND scope_kind=$3 AND scope_id=$4 AND action=$5 AND deleted_at IS NULL', [s.tenantId, ws(i), scopeKind, scopeId, action]);
      const id = 'ckp-' + randomUUID().slice(0, 8);
      const created = (await s.query<{ created_at: Date }>('INSERT INTO dados.checkpoint_rules(tenant_id,workspace_id,rule_id,scope_kind,scope_id,action,prompt_type,reasons,validity_minutes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING created_at',
        [s.tenantId, ws(i), id, scopeKind, scopeId, action, promptType, reasons, validity, i.principal.subjectId])).rows[0]!;
      await audit(s, i, ctx, 'checkpoint.rule.save', 'checkpoint-rule', id, 'allowed', { scopeKind, scopeId, action, promptType, validityMinutes: validity });
      const names = await labels(s, ws(i), [{ kind: scopeKind, id: scopeId }]);
      return { id, scopeKind, scopeId, scopeLabel: label(names, scopeKind, scopeId), action, promptType, reasons, validityMinutes: validity, createdBy: i.principal.subjectId, createdAt: created.created_at.toISOString() };
    },

    async deleteRule(s: TenantSession, i: ResolvedIdentity, ruleId: string, ctx: CheckpointCtx): Promise<{ ok: true } | Denied> {
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'checkpoint.rule.delete', 'checkpoint-rule', ruleId, 'denied', {}); return new Denied(403, 'forbidden'); }
      const r = await s.query('UPDATE dados.checkpoint_rules SET deleted_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND rule_id=$3 AND deleted_at IS NULL', [s.tenantId, ws(i), ruleId]);
      if (!r.rowCount) return hidden();
      await audit(s, i, ctx, 'checkpoint.rule.delete', 'checkpoint-rule', ruleId, 'allowed', {});
      return { ok: true };
    },

    /** What the screen needs to know before it shows the data: one asks for justification, what kind, and if it is already worth one. */
    async requirement(s: TenantSession, i: ResolvedIdentity, kindIn: unknown, idIn: unknown, actionIn: unknown, _ctx: CheckpointCtx): Promise<CheckpointRequirement | Denied> {
      const action = oneOf(actionIn, actions, 'action');
      const target = await resolveTarget(s, i, kindIn, idIn);
      if (!target || !await baseAccess(s, i, target.kind, target.id)) return hidden();
      return toRequirement(action, await checkpointStatus(s, i, ws(i), target.kind, target.id, action, clock()));
    },

    /** It records the justification (immutable). It applies to the person, the appeal and the action, by the validity of the rule. */
    async justify(s: TenantSession, i: ResolvedIdentity, input: Record<string, unknown>, ctx: CheckpointCtx): Promise<JustificationView | Denied> {
      const action = oneOf(input.action, actions, 'action');
      if (i.principal.subjectKind !== 'human' && i.principal.subjectKind !== 'service') throw invalid('subject');
      const target = await resolveTarget(s, i, input.kind, input.id);
      if (!target || !await baseAccess(s, i, target.kind, target.id)) return hidden();
      const now = clock();
      const st = await checkpointStatus(s, i, ws(i), target.kind, target.id, action, now);
      if (!st.rule) throw new Refusal(409, 'invalid_transition', [{ field: 'action', reason: 'conflict' }]);
      let choice: string | null = null, text: string | null = null;
      if (st.rule.promptType === 'reasons') {
        choice = clean(input.reason, 'reason', 1, 120);
        if (!st.rule.reasons.includes(choice)) throw invalid('reason');
        if (input.text !== undefined && input.text !== null && input.text !== '') text = clean(input.text, 'text', 1, 1000);
      } else text = clean(input.text, 'text', 10, 1000);
      const id = 'jst-' + randomUUID();
      const expires = new Date(now.getTime() + st.rule.validityMinutes * 60_000);
      await s.query(`INSERT INTO dados.checkpoint_justifications(tenant_id,workspace_id,justification_id,subject_kind,subject_id,resource_kind,resource_id,action,rule_id,reason_choice,reason_text,granted_at,expires_at,request_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, [s.tenantId, ws(i), id, i.principal.subjectKind, i.principal.subjectId, target.kind, target.id, action, st.rule.ruleId, choice, text, now, expires, ctx.requestId]);
      await audit(s, i, ctx, 'checkpoint.justify', target.kind, target.id, 'allowed', { action, ruleId: st.rule.ruleId, reason: choice ?? text, note: choice ? text : null, expiresAt: expires.toISOString(), justificationId: id });
      const names = await labels(s, ws(i), [target]);
      return { id, subjectKind: i.principal.subjectKind, subjectId: i.principal.subjectId, resourceKind: target.kind, resourceId: target.id, resourceLabel: label(names, target.kind, target.id), action, ruleId: st.rule.ruleId,
        reason: [choice, text].filter(Boolean).join(' - '), grantedAt: now.toISOString(), expiresAt: expires.toISOString(), active: true };
    },

    /** Access port to export or download: pass through `decide` (with checkpoint action) and register the event. No justification, 403. */
    async access(s: TenantSession, i: ResolvedIdentity, input: Record<string, unknown>, ctx: CheckpointCtx): Promise<CheckpointRequirement | Denied> {
      const action = oneOf(input.action, actions, 'action');
      const target = await resolveTarget(s, i, input.kind, input.id);
      if (!target || !await baseAccess(s, i, target.kind, target.id)) return hidden();
      const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind: target.kind, id: target.id, version: 'current' }, operation: 'read', purpose: i.principal.purpose }, { requestId: ctx.requestId }, { ...policy, checkpointAction: action });
      const status = await checkpointStatus(s, i, ws(i), target.kind, target.id, action, clock());
      await audit(s, i, ctx, 'checkpoint.access', target.kind, target.id, decision.allow ? 'allowed' : 'denied', { action, ruleId: status.rule?.ruleId ?? null });
      if (!decision.allow) return new Denied(403, 'forbidden');
      return toRequirement(action, status);
    },

    /** Register for administrators, from the youngest to the oldest. */
    async listJustifications(s: TenantSession, i: ResolvedIdentity, q: { kind?: string; id?: string; subject?: string; action?: string; limit?: number; cursor?: string }, ctx: CheckpointCtx): Promise<{ items: JustificationView[]; nextCursor: string | null } | Denied> {
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'checkpoint.justification.list', 'checkpoint-justification', 'all', 'denied', {}); return new Denied(403, 'forbidden'); }
      const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
      const args: unknown[] = [s.tenantId, ws(i)];
      const where: string[] = ['tenant_id=$1', 'workspace_id=$2'];
      const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
      if (q.kind) add('resource_kind=?', oneOf(q.kind, ['dataset', 'object-type'] as const, 'kind'));
      if (q.id) { const t = await resolveTarget(s, i, q.kind ?? 'dataset', q.id); add('resource_id=?', t?.id ?? q.id); }
      if (q.subject) add('subject_id=?', clean(q.subject, 'subject', 1, 256));
      if (q.action) add('action=?', oneOf(q.action, actions, 'action'));
      if (q.cursor) {
        const m = /^(\d+)_(.+)$/.exec(q.cursor);
        if (!m) throw invalid('cursor');
        args.push(new Date(Number(m[1])), m[2]);
        where.push(`(granted_at,justification_id) < ($${args.length - 1},$${args.length})`);
      }
      args.push(clock(), limit + 1);
      const rows = (await s.query<{ justification_id: string; subject_kind: string; subject_id: string; resource_kind: ResKind; resource_id: string; action: CheckpointAction; rule_id: string; reason_choice: string | null; reason_text: string | null; granted_at: Date; expires_at: Date; active: boolean }>(
        `SELECT justification_id,subject_kind,subject_id,resource_kind,resource_id,action,rule_id,reason_choice,reason_text,granted_at,expires_at,(expires_at>$${args.length - 1}) AS active
           FROM dados.checkpoint_justifications WHERE ${where.join(' AND ')} ORDER BY granted_at DESC,justification_id DESC LIMIT $${args.length}`, args)).rows;
      const page = rows.slice(0, limit);
      const names = await labels(s, ws(i), page.map(r => ({ kind: r.resource_kind, id: r.resource_id })));
      const last = page[page.length - 1];
      return {
        items: page.map(r => ({ id: r.justification_id, subjectKind: r.subject_kind, subjectId: r.subject_id, resourceKind: r.resource_kind, resourceId: r.resource_id, resourceLabel: label(names, r.resource_kind, r.resource_id), action: r.action, ruleId: r.rule_id,
          reason: [r.reason_choice, r.reason_text].filter(Boolean).join(' - '), grantedAt: r.granted_at.toISOString(), expiresAt: r.expires_at.toISOString(), active: r.active })),
        nextCursor: rows.length > limit && last ? `${last.granted_at.getTime()}_${last.justification_id}` : null,
      };
    },
  };
}
export type CheckpointsService = ReturnType<typeof createCheckpointsService>;
