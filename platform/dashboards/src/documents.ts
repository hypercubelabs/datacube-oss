import { Denied, beginIdempotent, finishIdempotent, hidden, homeFolderOf, lockWorkspace } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { DashboardDraftRequest, DashboardVersion, DashboardRenameRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { applicationDraft, conflict, document, invalid, layoutOf, normalizedLayout, validateDraft } from './model.ts';
import type { Layout, LayoutPage } from './model.ts';
import type { Runtime, Context } from './runtime.ts';
import { pauseForUnpublish } from './schedules.ts';

export interface LayoutRow { app_id: string; revision: number; layout: Layout | LayoutPage[]; deleted_at: Date | null }
export async function load(s: TenantSession, ws: string, id: string, lock = false): Promise<LayoutRow | null> {
  const { rows } = await s.query<LayoutRow>(`SELECT app_id,revision,layout,deleted_at FROM aplicacoes_dashboards.dashboard_layouts WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id]);
  return rows[0] ? { ...rows[0], layout: normalizedLayout(rows[0].layout as never) } : null;
}
export async function get(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, selector: string, ctx: Context): Promise<DashboardVersion | Denied> {
  const row = await load(s, i.principal.workspaceId, id);
  if (!row) return hidden();
  const app = await rt.apps.get(s, i, id, selector, ctx);
  if (app instanceof Denied) return app;
  if (selector === 'draft') {
    if (row.revision !== app.application.revision) throw conflict();
    return document(app, normalizedLayout(row.layout));
  }
  const { rows } = await s.query<{ layout: Layout; revision: number }>('SELECT layout,revision FROM aplicacoes_dashboards.dashboard_layout_versions WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND version=$4', [s.tenantId, i.principal.workspaceId, id, app.application.ref.version]);
  if (!rows[0]) return hidden();
  if (rows[0].revision !== app.application.revision) throw conflict();
  return document(app, normalizedLayout(rows[0].layout));
}
export async function create(rt: Runtime, s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Context): Promise<DashboardVersion | Denied> {
  const ws = i.principal.workspaceId;
  const draft = validateDraft(body, s.tenantId, ws, true);
  await lockWorkspace(s, ws);
  const payload = digest({ ws, draft });
  const replay = await beginIdempotent<DashboardVersion>(s, i.principal.subjectId, 'dashboards.create', key, payload);
  if (replay.replay) {
    const access = await get(rt, s, i, replay.replay.application.ref.id, 'draft', ctx);
    return access instanceof Denied ? access : replay.replay;
  }
  // The specified folder, or the home of the owner (without Home, it is loose as before). parentId is only from creation and does not enter the document.
  const { parentId, ...content } = draft;
  const parent = parentId ?? await homeFolderOf(s, ws, i.principal.subjectId);
  const app = await rt.apps.create(s, i, applicationDraft(content), digest({ operation: 'dashboards.create', key, payload }), ctx, parent ? { parentId: parent, uniqueName: parentId === undefined } : undefined);
  if (app instanceof Denied) return app;
  const layout = layoutOf(content);
  await s.query('INSERT INTO aplicacoes_dashboards.dashboard_layouts (tenant_id,workspace_id,app_id,revision,layout) VALUES ($1,$2,$3,$4,$5)', [s.tenantId, ws, app.application.ref.id, app.application.revision, JSON.stringify(layout)]);
  const result = document(app, layout);
  await finishIdempotent(s, i.principal.subjectId, 'dashboards.create', key, payload, result);
  return result;
}
export async function change(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, operation: 'edit' | 'publish' | 'rename' | 'discard', ctx: Context): Promise<DashboardVersion | Denied> {
  const ws = i.principal.workspaceId;
  if (!await load(s, ws, id, true)) return hidden();
  const current = await get(rt, s, i, id, 'draft', ctx);
  if (current instanceof Denied) return current;
  const payload = digest({ ws, id, body, expected, operation });
  const op = `dashboards.${operation}`;
  const replay = await beginIdempotent<DashboardVersion>(s, i.principal.subjectId, op, key, payload);
  if (replay.replay) {
    // It also revalidates the mutation permission in repetition, through the public API of the owner.
    const prior = operation === 'publish' ? await rt.apps.publish(s, i, id, expected, digest({ op, key, payload }), ctx)
      : await rt.apps.edit(s, i, id, applicationDraft({ title: replay.replay.application.title, pages: replay.replay.pages }), expected, digest({ op, key, payload }), ctx);
    return prior instanceof Denied ? prior : replay.replay;
  }
  if (current.application.revision !== expected) throw conflict();
  let draft: DashboardDraftRequest = { title: current.application.title, pages: current.pages, filters: current.filters ?? [], ...(current.datasets?.length ? { datasets: current.datasets } : {}) };
  if (operation === 'edit') draft = validateDraft(body, s.tenantId, ws);
  // Discard changes (DSH-16): The draft goes back to the title and content of the version published on air.
  if (operation === 'discard') {
    // Those who cannot edit receive the same refusal of edit (404), before knowing if there is published version.
    const allowed = await rt.apps.authorize(s, i, id, 'write', ctx);
    if (allowed instanceof Denied) return allowed;
    const published = await get(rt, s, i, id, 'published', ctx);
    if (published instanceof Denied) throw new Refusal(409, 'invalid_transition', [{ field: 'id', reason: 'conflict' }]);
    draft = validateDraft({ title: published.application.title, pages: published.pages, filters: published.filters ?? [], ...(published.datasets?.length ? { datasets: published.datasets } : {}) }, s.tenantId, ws);
  }
  if (operation === 'rename') {
    if (!isValid('DashboardRenameRequest', body)) throw invalid('body');
    draft = validateDraft({ ...draft, title: (body as DashboardRenameRequest).title }, s.tenantId, ws);
  }
  const app = operation === 'publish' ? await rt.apps.publish(s, i, id, expected, digest({ op, key, payload }), ctx)
    : await rt.apps.edit(s, i, id, applicationDraft(draft), expected, digest({ op, key, payload }), ctx);
  if (app instanceof Denied) return app;
  const layout = layoutOf(draft);
  await s.query('UPDATE aplicacoes_dashboards.dashboard_layouts SET revision=$4,layout=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, ws, id, app.application.revision, JSON.stringify(layout)]);
  if (operation === 'publish') await s.query('INSERT INTO aplicacoes_dashboards.dashboard_layout_versions (tenant_id,workspace_id,app_id,version,revision,layout) VALUES ($1,$2,$3,$4,$5,$6)', [s.tenantId, ws, id, app.application.ref.version, app.application.revision, JSON.stringify(layout)]);
  const result = document(app, layout);
  await finishIdempotent(s, i.principal.subjectId, op, key, payload, result);
  return result;
}
/**
 * * Unpublish (DSH-17): removes the published version and keeps the draft. The active agenda is paused (it runs the published version,
 * which is no longer served); publish again does not resume it alone.
 */
export async function unpublish(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, ctx: Context): Promise<DashboardVersion | Denied> {
  const ws = i.principal.workspaceId;
  const row = await load(s, ws, id, true);
  if (!row) return hidden();
  const current = await get(rt, s, i, id, 'draft', ctx);
  if (current instanceof Denied) return current;
  const op = 'dashboards.unpublish';
  const payload = digest({ ws, id, expected, operation: 'unpublish' });
  const replay = await beginIdempotent<DashboardVersion>(s, i.principal.subjectId, op, key, payload);
  if (replay.replay) {
    const allowed = await rt.apps.authorize(s, i, id, 'publish', ctx);
    return allowed instanceof Denied ? allowed : replay.replay;
  }
  if (current.application.revision !== expected) throw conflict();
  const app = await rt.apps.unpublish(s, i, id, expected, digest({ op, key, payload }), ctx);
  if (app instanceof Denied) return app;
  await s.query('UPDATE aplicacoes_dashboards.dashboard_layouts SET revision=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, ws, id, app.application.revision]);
  await pauseForUnpublish(s, i, id, ctx);
  const result = document(app, row.layout as Layout);
  await finishIdempotent(s, i.principal.subjectId, op, key, payload, result);
  return result;
}
export async function remove(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, expected: number, ctx: Context): Promise<void | Denied> {
  if (!await load(s, i.principal.workspaceId, id, true)) return hidden();
  const locked = await rt.apps.lockDocument(s, i, id, ctx);
  if (locked instanceof Denied) return locked;
  const current = await get(rt, s, i, id, 'draft', ctx);
  if (current instanceof Denied) return current;
  if (current.application.revision !== expected) throw conflict();
  const deleted = await rt.catalog.tombstoneAsset(s, i, id, 'user_request', ctx);
  if (deleted instanceof Denied) return deleted;
  await s.query('UPDATE aplicacoes_dashboards.dashboard_layouts SET deleted_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, i.principal.workspaceId, id, rt.now()]);
}
