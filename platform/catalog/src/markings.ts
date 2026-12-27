// Markings (DAT-117): categories, markings, role members and dataset application/removal, audited.
// Access itself is decided in policy/markings.ts (within `decide`). Here only the administration.
//   metastore admin: creates categories and markings and manages members (does not gain access to data for that);
//   appointment manager: manages its members;
//   applier + written in the dataset: apply; remove + written in the dataset: remove (unmark), always with motive and audit.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { workspacePrincipalExists } from '@datacube/identity';
import { currentPolicyVersion, decide, decideAndAudit, heldMarkings, markingsAllow, requiredMarkings, markingKey } from '@datacube/policy';
import type { DecideOptions, MarkingRole } from '@datacube/policy';
import { isMetastoreAdmin } from './governed-tags.ts';
import { recomputeMarkings } from './markings-lineage.ts';
import { Denied, hidden } from './outcome.ts';

export interface MarkingView { id: string; name: string; description: string | null; categoryId: string; categoryName: string; roles: MarkingRole[]; canManage: boolean; members: MemberView[] | null; resources: number }
export interface MemberView { principalKind: 'human' | 'service' | 'group'; principalId: string; role: MarkingRole }
export interface CategoryView { id: string; name: string; description: string | null; markings: MarkingView[] }
export interface ResourceMarking { markingId: string; name: string; categoryName: string; origin: 'direct' | 'inherited' | 'object-type'; inheritedFrom: string | null; canRemove: boolean }
export interface MarkingsCtx { requestId: string }

const roles: readonly string[] = ['member', 'applier', 'remover', 'manager'];
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const text = (v: unknown, field: string, max: number, required = true): string | null => {
  if (v === undefined || v === null || v === '') { if (required) throw invalid(field); return null; }
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > max || v.includes('\u0000')) throw invalid(field);
  return v.trim();
};

export function createMarkingsService(policy: DecideOptions) {
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const audit = async (s: TenantSession, i: ResolvedIdentity, ctx: MarkingsCtx, operation: string, kind: string, id: string, decision: 'allowed' | 'denied', payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind, id }, decision, policyVersion: await currentPolicyVersion(s, ws(i), policy.versionKey), requestId: ctx.requestId, payload });

  async function markingRow(s: TenantSession, w: string, id: string) {
    return (await s.query<{ marking_id: string; name: string; category_id: string; description: string | null }>('SELECT marking_id,name,category_id,description FROM dados.markings WHERE tenant_id=$1 AND workspace_id=$2 AND marking_id=$3 AND deleted_at IS NULL', [s.tenantId, w, id])).rows[0];
  }
  async function canManage(s: TenantSession, i: ResolvedIdentity, markingId: string): Promise<boolean> {
    return await isMetastoreAdmin(s, i) || (await heldMarkings(s, i, ws(i), 'manager')).has(markingId);
  }
  /** Dataset by id or catalog.schema.table name. */
  async function resolveDataset(s: TenantSession, w: string, ref: string): Promise<string | null> {
    if (/^[^.\s]+\.[^.\s]+\.[^.\s]+$/.test(ref)) {
      const r = (await s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [s.tenantId, w, ...ref.split('.')])).rows[0];
      if (r) return r.dataset_id;
    }
    return (await s.query('SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 LIMIT 1', [s.tenantId, w, ref])).rows.length ? ref : null;
  }
  async function datasetWrite(s: TenantSession, i: ResolvedIdentity, datasetId: string, ctx: MarkingsCtx): Promise<boolean> {
    const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'dataset', id: datasetId, version: 'current' }, operation: 'write', purpose: i.principal.purpose }, { requestId: ctx.requestId }, policy);
    return decision.allow;
  }

  return {
    /** Categories and markings, anyone who doesn't manage or have role on a mark won't see it. */
    async list(s: TenantSession, i: ResolvedIdentity, ctx: MarkingsCtx): Promise<{ items: CategoryView[]; canCreate: boolean }> {
      const w = ws(i), admin = await isMetastoreAdmin(s, i);
      const [cats, marks, members, counts] = await Promise.all([
        s.query<{ category_id: string; name: string; description: string | null }>('SELECT category_id,name,description FROM dados.marking_categories WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY lower(name)', [s.tenantId, w]),
        s.query<{ marking_id: string; category_id: string; name: string; description: string | null }>('SELECT marking_id,category_id,name,description FROM dados.markings WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY lower(name)', [s.tenantId, w]),
        s.query<{ marking_id: string; principal_kind: MemberView['principalKind']; principal_id: string; role: MarkingRole }>('SELECT marking_id,principal_kind,principal_id,role FROM dados.marking_members WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY principal_kind,principal_id,role', [s.tenantId, w]),
        s.query<{ marking_id: string; n: string }>("SELECT marking_id,count(*)::text AS n FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 GROUP BY marking_id", [s.tenantId, w]),
      ]);
      const mine = new Map<string, Set<MarkingRole>>();
      for (const role of roles) for (const id of await heldMarkings(s, i, w, role as MarkingRole)) { if (!mine.has(id)) mine.set(id, new Set()); mine.get(id)!.add(role as MarkingRole); }
      const count = new Map(counts.rows.map(r => [r.marking_id, Number(r.n)]));
      const items: CategoryView[] = cats.rows.map(c => ({ id: c.category_id, name: c.name, description: c.description, markings: [] }));
      for (const m of marks.rows) {
        const manage = admin || (mine.get(m.marking_id)?.has('manager') ?? false);
        if (!manage && !mine.has(m.marking_id)) continue;
        const cat = items.find(c => c.id === m.category_id);
        cat?.markings.push({ id: m.marking_id, name: m.name, description: m.description, categoryId: m.category_id, categoryName: cat.name, roles: [...(mine.get(m.marking_id) ?? [])], canManage: manage,
          members: manage ? members.rows.filter(x => x.marking_id === m.marking_id).map(x => ({ principalKind: x.principal_kind, principalId: x.principal_id, role: x.role })) : null, resources: manage ? count.get(m.marking_id) ?? 0 : 0 });
      }
      return { items: admin ? items : items.filter(c => c.markings.length), canCreate: admin };
    },

    async createCategory(s: TenantSession, i: ResolvedIdentity, input: { name: unknown; description?: unknown }, ctx: MarkingsCtx): Promise<CategoryView | Denied> {
      const name = text(input.name, 'name', 128)!, description = text(input.description, 'description', 1000, false);
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'marking-category.create', 'marking-category', 'new', 'denied', {}); return new Denied(403, 'forbidden'); }
      const id = 'cat-' + randomUUID().slice(0, 8);
      try { await s.query('INSERT INTO dados.marking_categories(tenant_id,workspace_id,category_id,name,description,created_by) VALUES($1,$2,$3,$4,$5,$6)', [s.tenantId, ws(i), id, name, description, i.principal.subjectId]); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]); throw e; }
      await audit(s, i, ctx, 'marking-category.create', 'marking-category', id, 'allowed', { name });
      return { id, name, description, markings: [] };
    },

    async deleteCategory(s: TenantSession, i: ResolvedIdentity, categoryId: string, ctx: MarkingsCtx): Promise<{ ok: true } | Denied> {
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'marking-category.delete', 'marking-category', categoryId, 'denied', {}); return new Denied(403, 'forbidden'); }
      const category = (await s.query('SELECT 1 FROM dados.marking_categories WHERE tenant_id=$1 AND workspace_id=$2 AND category_id=$3 AND deleted_at IS NULL FOR UPDATE', [s.tenantId, ws(i), categoryId])).rows[0];
      if (!category) return hidden();
      if ((await s.query('SELECT 1 FROM dados.markings WHERE tenant_id=$1 AND workspace_id=$2 AND category_id=$3 AND deleted_at IS NULL LIMIT 1', [s.tenantId, ws(i), categoryId])).rows.length) throw new Refusal(409, 'invalid_transition', [{ field: 'category.markings', reason: 'conflict' }]);
      await s.query('UPDATE dados.marking_categories SET deleted_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND category_id=$3', [s.tenantId, ws(i), categoryId]);
      await audit(s, i, ctx, 'marking-category.delete', 'marking-category', categoryId, 'allowed', {});
      return { ok: true };
    },

    async createMarking(s: TenantSession, i: ResolvedIdentity, input: { categoryId: unknown; name: unknown; description?: unknown }, ctx: MarkingsCtx): Promise<{ id: string } | Denied> {
      const categoryId = text(input.categoryId, 'categoryId', 128)!, name = text(input.name, 'name', 128)!, description = text(input.description, 'description', 1000, false);
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'marking.create', 'marking', 'new', 'denied', {}); return new Denied(403, 'forbidden'); }
      const cat = (await s.query('SELECT 1 FROM dados.marking_categories WHERE tenant_id=$1 AND workspace_id=$2 AND category_id=$3 AND deleted_at IS NULL FOR UPDATE', [s.tenantId, ws(i), categoryId])).rows.length;
      if (!cat) return hidden();
      const id = 'mk-' + randomUUID().slice(0, 8);
      try { await s.query('INSERT INTO dados.markings(tenant_id,workspace_id,marking_id,category_id,name,description,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)', [s.tenantId, ws(i), id, categoryId, name, description, i.principal.subjectId]); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]); throw e; }
      await audit(s, i, ctx, 'marking.create', 'marking', id, 'allowed', { name, categoryId });
      return { id };
    },

    async deleteMarking(s: TenantSession, i: ResolvedIdentity, markingId: string, ctx: MarkingsCtx): Promise<{ ok: true } | Denied> {
      if (!await isMetastoreAdmin(s, i)) { await audit(s, i, ctx, 'marking.delete', 'marking', markingId, 'denied', {}); return new Denied(403, 'forbidden'); }
      if (!await markingRow(s, ws(i), markingId)) return hidden();
      const used = (await s.query("SELECT 1 FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND marking_id=$3 LIMIT 1", [s.tenantId, ws(i), markingId])).rows.length;
      if (used) throw new Refusal(409, 'invalid_transition', [{ field: 'marking', reason: 'conflict' }]);
      await s.query('UPDATE dados.markings SET deleted_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND marking_id=$3', [s.tenantId, ws(i), markingId]);
      await audit(s, i, ctx, 'marking.delete', 'marking', markingId, 'allowed', {});
      return { ok: true };
    },

    async setMember(s: TenantSession, i: ResolvedIdentity, markingId: string, input: { principalKind: unknown; principalId: unknown; role: unknown }, add: boolean, ctx: MarkingsCtx): Promise<{ ok: true } | Denied> {
      const kind = input.principalKind, role = input.role, pid = text(input.principalId, 'principalId', 256)!;
      if (!['human', 'service', 'group'].includes(kind as string)) throw invalid('principalKind');
      if (!roles.includes(role as string)) throw invalid('role');
      if (!await markingRow(s, ws(i), markingId)) return hidden();
      if (!await canManage(s, i, markingId)) { await audit(s, i, ctx, 'marking.member', 'marking', markingId, 'denied', {}); return new Denied(404, 'not_found'); }
      // D6 (DAT-184): Only those who exist in the workspace, by internal id, entered. A e-mail or typed name created a dead line, which the list showed as a second copy of the person.
      if (add) {
        const known = kind === 'service'
          ? (await s.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND state='active' AND subject_kind='service' AND subject_id=$3 LIMIT 1", [s.tenantId, ws(i), pid])).rows.length > 0
          : await workspacePrincipalExists(s, ws(i), kind as 'human' | 'group', pid);
        if (!known) throw invalid('principalId');
      }
      if (add) await s.query('INSERT INTO dados.marking_members(tenant_id,workspace_id,marking_id,principal_kind,principal_id,role,added_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', [s.tenantId, ws(i), markingId, kind, pid, role, i.principal.subjectId]);
      else await s.query('DELETE FROM dados.marking_members WHERE tenant_id=$1 AND workspace_id=$2 AND marking_id=$3 AND principal_kind=$4 AND principal_id=$5 AND role=$6', [s.tenantId, ws(i), markingId, kind, pid, role]);
      await audit(s, i, ctx, add ? 'marking.member.add' : 'marking.member.remove', 'marking', markingId, 'allowed', { principalKind: kind, principalId: pid, role });
      return { ok: true };
    },

    /** Marks of a resource (dataset or object type). Those who do not access the resource receive 404. */
    async ofResource(s: TenantSession, i: ResolvedIdentity, kind: 'dataset' | 'object-type', ref: string, _ctx: MarkingsCtx): Promise<{ items: ResourceMarking[] } | Denied> {
      const w = ws(i);
      const id = kind === 'dataset' ? await resolveDataset(s, w, ref) : ref;
      if (!id) return hidden();
      if (!await markingsAllow(s, i, w, kind, id)) return hidden();
      // DAT-298: without reading, the answer is equal to that of a resource that does not exist. Lack of justification does not hide (the person can still give it).
      const { allow } = await decide(s, i, { resource: { tenantId: s.tenantId, workspaceId: w, kind, id, version: 'current' }, operation: 'read', purpose: i.principal.purpose }, { ...policy, ignoreCheckpoints: true });
      if (!allow) return hidden();
      const need = (await requiredMarkings(s, w, [{ kind, id }])).get(markingKey(kind, id)) ?? [];
      if (!need.length) return { items: [] };
      const names = (await s.query<{ marking_id: string; name: string; cname: string }>('SELECT m.marking_id,m.name,c.name AS cname FROM dados.markings m JOIN dados.marking_categories c ON c.tenant_id=m.tenant_id AND c.workspace_id=m.workspace_id AND c.category_id=m.category_id WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.marking_id=ANY($3::text[])', [s.tenantId, w, need])).rows;
      const own = kind === 'dataset' ? (await s.query<{ marking_id: string; origin: 'direct' | 'inherited'; inherited_from: string | null }>("SELECT marking_id,origin,inherited_from FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3", [s.tenantId, w, id])).rows : [];
      const removers = await heldMarkings(s, i, w, 'remover');
      return { items: names.map(n => {
        const o = own.find(x => x.marking_id === n.marking_id);
        return { markingId: n.marking_id, name: n.name, categoryName: n.cname, origin: o ? o.origin : 'object-type', inheritedFrom: o?.inherited_from ?? null, canRemove: kind === 'dataset' && removers.has(n.marking_id) } as ResourceMarking;
      }).sort((a, b) => a.name.localeCompare(b.name)) };
    },

    async apply(s: TenantSession, i: ResolvedIdentity, ref: string, markingId: string, ctx: MarkingsCtx): Promise<{ affected: number } | Denied> {
      const w = ws(i), id = await resolveDataset(s, w, ref);
      if (!id || !await markingRow(s, w, markingId)) return hidden();
      if (!await markingsAllow(s, i, w, 'dataset', id)) return hidden();
      if (!(await heldMarkings(s, i, w, 'applier')).has(markingId) || !await datasetWrite(s, i, id, ctx)) { await audit(s, i, ctx, 'marking.apply', 'dataset', id, 'denied', { markingId }); return new Denied(403, 'forbidden'); }
      await s.query("INSERT INTO dados.resource_markings(tenant_id,workspace_id,resource_kind,resource_id,marking_id,origin,applied_by) VALUES($1,$2,'dataset',$3,$4,'direct',$5) ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,marking_id) DO UPDATE SET origin='direct',inherited_from=NULL,applied_by=EXCLUDED.applied_by,applied_at=clock_timestamp()", [s.tenantId, w, id, markingId, i.principal.subjectId]);
      await s.query("DELETE FROM dados.resource_marking_removals WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 AND marking_id=$4", [s.tenantId, w, id, markingId]);
      const affected = await recomputeMarkings(s, w, [id], i.principal.subjectId);
      await audit(s, i, ctx, 'marking.apply', 'dataset', id, 'allowed', { markingId, derivedAffected: affected });
      return { affected };
    },

    /** Unmark/declassify: Only with the role remove and write in the dataset, always with reason. It goes for the dataset and its derivatives. */
    async remove(s: TenantSession, i: ResolvedIdentity, ref: string, markingId: string, reasonInput: unknown, ctx: MarkingsCtx): Promise<{ affected: number } | Denied> {
      const reason = text(reasonInput, 'reason', 500)!;
      const w = ws(i), id = await resolveDataset(s, w, ref);
      if (!id || !await markingRow(s, w, markingId)) return hidden();
      if (!await markingsAllow(s, i, w, 'dataset', id)) return hidden();
      if (!(await heldMarkings(s, i, w, 'remover')).has(markingId) || !await datasetWrite(s, i, id, ctx)) { await audit(s, i, ctx, 'marking.remove', 'dataset', id, 'denied', { markingId }); return new Denied(403, 'forbidden'); }
      const has = (await s.query("SELECT 1 FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 AND marking_id=$4", [s.tenantId, w, id, markingId])).rows.length;
      if (!has) throw new Refusal(409, 'invalid_transition', [{ field: 'marking', reason: 'invalid' }]);
      await s.query("DELETE FROM dados.resource_markings WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 AND marking_id=$4", [s.tenantId, w, id, markingId]);
      await s.query("INSERT INTO dados.resource_marking_removals(tenant_id,workspace_id,resource_kind,resource_id,marking_id,removed_by,reason) VALUES($1,$2,'dataset',$3,$4,$5,$6) ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,marking_id) DO UPDATE SET removed_by=EXCLUDED.removed_by,removed_at=clock_timestamp(),reason=EXCLUDED.reason", [s.tenantId, w, id, markingId, i.principal.subjectId, reason]);
      const affected = await recomputeMarkings(s, w, [id], i.principal.subjectId);
      await audit(s, i, ctx, 'marking.remove', 'dataset', id, 'allowed', { markingId, reason, derivedAffected: affected });
      return { affected };
    },
  };
}
export type MarkingsService = ReturnType<typeof createMarkingsService>;
