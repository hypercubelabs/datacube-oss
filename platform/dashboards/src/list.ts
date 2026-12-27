import { Denied } from '@datacube/catalog';
import type { AssetListQuery } from '@datacube/catalog';
import type { DashboardPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { invalid } from './model.ts';
import { load } from './documents.ts';
import type { Runtime, Context } from './runtime.ts';

export async function list(rt: Runtime, s: TenantSession, i: ResolvedIdentity, request: AssetListQuery, ctx: Context): Promise<DashboardPage> {
  const limit = request.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
  const page = await rt.catalog.listAssetMetadata(s, i, 'app', { ...request, limit }, ctx);
  const items: DashboardPage['items'] = [];
  for (const { id, name: _name, ...metadata } of page.items) {
    if (!await load(s, i.principal.workspaceId, id)) continue;
    const app = await rt.apps.get(s, i, id, 'draft', ctx);
    if (!(app instanceof Denied) && app.application.kind === 'dashboard') items.push({ ...app.application, ...metadata });
  }
  return { items, nextCursor: page.nextCursor };
}
