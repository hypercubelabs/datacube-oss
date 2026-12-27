import { createHmac } from 'node:crypto';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { DeclarativeGraph, DeclarativePipeline, DeclarativeUpdate } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { signCursor, verifyCursor } from '@datacube/search';
import type { Runtime, Context } from './runtime.ts';
import type { PageRequest } from './pages.ts';
import { access, readUpdate } from './declarative.ts';
import { pipelineColumns, pipelineView, updateColumns, updateView } from './declarative-store.ts';
import type { PipelineRow, UpdateRow } from './declarative-store.ts';
async function page(rt: Runtime, s: TenantSession, i: ResolvedIdentity, path: string, q: PageRequest) {
  const limit = q.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema');
  const key = createHmac('sha256', rt.policy.versionKey).update('declarative-pipelines-v1').digest();
  const p = i.principal;
  const binding = { t: s.tenantId, w: p.workspaceId, s: p.subjectId, p: await currentPolicyVersion(s, p.workspaceId, rt.policy.versionKey), f: digest({ path, limit, groups: p.groups, delegate: i.delegate, purpose: p.purpose }) };
  const now = rt.now().getTime();
  return { limit, offset: q.cursor ? verifyCursor(key, 'result-cursor', q.cursor, binding, now, { staleKeys: ['p'] }) : 0, cursor: (n: number) => signCursor(key, 'result-cursor', binding, n, now + 600000) };
}
export async function listDeclarative(rt: Runtime, s: TenantSession, i: ResolvedIdentity, q: PageRequest, c: Context) {
  const pg = await page(rt, s, i, 'pipelines', q); const items: DeclarativePipeline[] = []; let offset = pg.offset;
  for (let scanned = 0; scanned < 10000; scanned += 100) {
    const rows = (await s.query<PipelineRow>(`SELECT ${pipelineColumns} FROM transformacao.declarative_pipelines WHERE tenant_id=$1 AND workspace_id=$2 AND NOT deleted ORDER BY pipeline_id COLLATE "C" LIMIT 100 OFFSET $3`, [s.tenantId, i.principal.workspaceId, offset])).rows;
    for (const row of rows) {
      try { await access(rt, s, i, row.pipeline_id, 'read', c); } catch (e) { if (e instanceof Refusal && e.status === 404) { offset++; continue; } throw e; }
      if (items.length === pg.limit) return { items, nextCursor: pg.cursor(offset) };
      items.push(pipelineView(row)); offset++;
    }
    if (rows.length < 100) return { items, nextCursor: null };
  }
  throw new Refusal(429, 'quota_exceeded');
}
export async function listUpdates(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, q: PageRequest, c: Context) {
  await access(rt, s, i, id, 'read', c); const pg = await page(rt, s, i, `updates/${id}`, q);
  const items: DeclarativeUpdate[] = []; let offset = pg.offset;
  for (let scanned = 0; scanned < 10000; scanned += 100) {
    const rows = (await s.query<UpdateRow>(`SELECT ${updateColumns} FROM transformacao.declarative_updates WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 ORDER BY created_at DESC, update_id COLLATE "C" DESC LIMIT 100 OFFSET $4`, [s.tenantId, i.principal.workspaceId, id, offset])).rows;
    for (const row of rows) {
      try { await readUpdate(rt, s, i, id, row.update_id, c); } catch (e) { if (e instanceof Refusal && e.status === 404) { offset++; continue; } throw e; }
      if (items.length === pg.limit) return { items, nextCursor: pg.cursor(offset) };
      items.push(updateView(row)); offset++;
    }
    if (rows.length < 100) return { items, nextCursor: null };
  }
  throw new Refusal(429, 'quota_exceeded');
}
export async function listEvents(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, q: PageRequest, c: Context) {
  await access(rt, s, i, id, 'read', c); const pg = await page(rt, s, i, `events/${id}`, q);
  const items: UpdateRow['events'] = []; let offset = pg.offset; const permitted = new Map<string, boolean>();
  for (let scanned = 0; scanned < 10000; scanned += 100) {
    const rows = (await s.query<{ update_id: string; value: UpdateRow['events'][number] }>(`SELECT u.update_id,e.value FROM transformacao.declarative_updates u CROSS JOIN LATERAL jsonb_array_elements(u.events) WITH ORDINALITY e(value,n) WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 ORDER BY u.created_at DESC,u.update_id COLLATE "C" DESC,e.n DESC LIMIT 100 OFFSET $4`, [s.tenantId, i.principal.workspaceId, id, offset])).rows;
    for (const row of rows) {
      if (!permitted.has(row.update_id)) {
        try { await readUpdate(rt, s, i, id, row.update_id, c); permitted.set(row.update_id, true); } catch (e) { if (e instanceof Refusal && e.status === 404) permitted.set(row.update_id, false); else throw e; }
      }
      if (!permitted.get(row.update_id)) { offset++; continue; }
      if (items.length === pg.limit) return { items, nextCursor: pg.cursor(offset) };
      items.push(row.value); offset++;
    }
    if (rows.length < 100) return { items, nextCursor: null };
  }
  throw new Refusal(429, 'quota_exceeded');
}
export async function graph(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, updateId: string | undefined, c: Context): Promise<DeclarativeGraph> {
  const p = await access(rt, s, i, id, 'read', c);
  let update: DeclarativeUpdate | null = updateId ? updateView(await readUpdate(rt, s, i, id, updateId, c)) : null;
  if (!update && !updateId) update = (await listUpdates(rt, s, i, id, { limit: 1 }, c)).items[0] ?? null;
  const definition = update ? (await readUpdate(rt, s, i, id, update.id, c)).definition : p.definition;
  return { pipelineId: id, updateId: update?.id ?? null, nodes: definition.sources.map(source => {
    const node = update?.nodes.find(n => n.name === source.name);
    return { name: source.name, dependsOn: source.dependsOn, datasetId: node?.datasetId ?? p.datasets[source.name] ?? null, state: node?.state ?? 'defined', rowsWritten: node?.rowsWritten ?? null, durationMs: node?.durationMs ?? null };
  }) };
}
