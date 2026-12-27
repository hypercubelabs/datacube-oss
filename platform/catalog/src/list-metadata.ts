// Metadata belong to the Foundation. Consumers also give the reading of the document in their domain.
import { createHmac } from 'node:crypto';
import { record } from '@datacube/audit';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { AssetTags, AssetTagsRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { signCursor, verifyCursor } from '@datacube/search';
import { loadAsset, syncAssetIndex } from './assets.ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { invalid, isUtcTimestamp, validated } from './util.ts';
import { getWorkspaceEntry, lockWorkspace } from './workspace.ts';
import { checkLegacyTagAssignments } from './governed-tags.ts';

// q: part of the name, without differentiating box (search field from the list). favorite: only the person's favorites. shared: only what
// another person shared with him by a policy rule with exact id (direct or by a group). popular: only what someone from workspace opened in
// last 30 days (recent activity), most viewed first. parentId: only what is in the Workspace folder, counting subfolders (Location filter from the list).
export interface AssetListQuery { limit?: number; cursor?: string; owner?: 'me'; tag?: string; modifiedSince?: string; sort?: 'name' | 'modified' | 'created' | 'relevance'; q?: string; favorite?: boolean; shared?: boolean; popular?: boolean; parentId?: string }
export const POPULAR_WINDOW_DAYS = 30;
export interface ListMetadata { ownerSubjectId: string; ownerDisplay: string | null; updatedAt: string; tags: string[]; favorite: boolean; tagsRevision: number }
interface Row { asset_id: string; name: string; owner_subject_id: string; email: string | null; updated_at: Date; tags: string[]; favorite: boolean; revision: number }

export function validateListQuery(query: AssetListQuery): void {
  if (query.owner !== undefined && query.owner !== 'me') throw invalid('owner');
  if (query.sort !== undefined && !['name', 'modified', 'created', 'relevance'].includes(query.sort)) throw invalid('sort');
  if (query.tag !== undefined && (!query.tag.trim() || [...query.tag].length > 64 || /[\u0000-\u001f\u007f]/u.test(query.tag))) throw invalid('tag');
  if (query.modifiedSince !== undefined && !isUtcTimestamp(query.modifiedSince)) throw invalid('modifiedSince');
  if (query.q !== undefined && (typeof query.q !== 'string' || !query.q.trim() || [...query.q].length > 128 || /[\u0000-\u001f\u007f]/u.test(query.q))) throw invalid('q');
  if (query.favorite !== undefined && typeof query.favorite !== 'boolean') throw invalid('favorite');
  if (query.shared !== undefined && typeof query.shared !== 'boolean') throw invalid('shared');
  if (query.popular !== undefined && typeof query.popular !== 'boolean') throw invalid('popular');
  if (query.parentId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(query.parentId)) throw invalid('parentId');
}

/** Candidates' page: SQL limits before authorization; the consumer follows the cursor even if his domain hides a candidate. */
export async function listAssetMetadata(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: 'query' | 'app', query: AssetListQuery, ctx: CatalogContext): Promise<{ items: Array<{ id: string; name: string } & ListMetadata>; nextCursor: string | null }> {
  validateListQuery(query);
  const limit = query.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid('limit');
  const p = i.principal;
  const key = createHmac('sha256', rt.policy.versionKey).update('datacube/asset-lists/v1').digest();
  const binding = { t: s.tenantId, w: p.workspaceId, s: p.subjectId, p: await currentPolicyVersion(s, p.workspaceId, rt.policy.versionKey),
    f: digest({ kind, limit, owner: query.owner ?? null, tag: query.tag ?? null, since: query.modifiedSince ?? null, sort: query.sort ?? 'modified', q: query.q?.trim().toLowerCase() ?? null, favorite: query.favorite === true, shared: query.shared === true, popular: query.popular === true, parent: query.parentId ?? null, groups: [...p.groups].sort(), purpose: p.purpose, subjectKind: p.subjectKind, delegate: i.delegate }) };
  // Location: the folder must be readable by the person (as in GET /v1/assets/{id}); which is not given an empty list, without saying if it exists.
  if (query.parentId !== undefined && await getWorkspaceEntry(rt, s, i, query.parentId, ctx) instanceof Denied) return { items: [], nextCursor: null };
  const now = rt.now().getTime();
  let offset = query.cursor === undefined ? 0 : verifyCursor(key, 'result-cursor', query.cursor, binding, now, { staleKeys: ['p'] });
  const items: Array<{ id: string; name: string } & ListMetadata> = [];
  const order = query.sort === 'name' ? 'lower(a.name) COLLATE "C", a.asset_id COLLATE "C" DESC'
    : query.sort === 'relevance' ? 'favorite DESC, recent.at DESC NULLS LAST, a.updated_at DESC, a.asset_id COLLATE "C" DESC'
    // Created at (the reference product): created last first.
    : query.sort === 'created' ? 'a.created_at DESC, a.asset_id COLLATE "C" DESC'
    : 'a.updated_at DESC, a.asset_id COLLATE "C" DESC';
  // Popular counts people (a recent line per person and active) who opened the asset in the window; the count does not come out in the answer.
  const popular = query.popular === true;
  const views = popular ? `JOIN LATERAL (SELECT count(*) AS views FROM fundacao.user_activity v WHERE v.tenant_id=a.tenant_id AND v.workspace_id=a.workspace_id
        AND v.activity='recent' AND v.resource_kind=a.kind AND v.resource_id=a.asset_id AND v.at >= $15) pop ON pop.views > 0` : '';
  const since = new Date(rt.now().getTime() - POPULAR_WINDOW_DAYS * 86_400_000);
  for (let scanned = 0; scanned < 10_000;) {
    const { rows } = await s.query<Row>(`WITH RECURSIVE tree AS (
        SELECT f.asset_id FROM fundacao.assets f WHERE f.tenant_id=$1 AND f.workspace_id=$2 AND f.asset_id=$9::text AND f.deleted_at IS NULL
        UNION SELECT c.asset_id FROM fundacao.assets c JOIN tree ON c.tenant_id=$1 AND c.workspace_id=$2 AND c.parent_id=tree.asset_id AND c.deleted_at IS NULL)
      SELECT a.asset_id,a.name,a.owner_subject_id,a.updated_at,a.tags,a.revision,l.email,
        EXISTS (SELECT 1 FROM fundacao.user_activity f WHERE f.tenant_id=a.tenant_id AND f.workspace_id=a.workspace_id
          AND f.subject_id=$3 AND f.activity='favorite' AND f.resource_kind=$4 AND f.resource_id=a.asset_id) AS favorite
      FROM fundacao.assets a
      LEFT JOIN fundacao.local_accounts l ON l.tenant_id=a.tenant_id AND l.subject_id=a.owner_subject_id
      LEFT JOIN fundacao.user_activity recent ON recent.tenant_id=a.tenant_id AND recent.workspace_id=a.workspace_id
        AND recent.subject_id=$3 AND recent.activity='recent' AND recent.resource_kind=$4 AND recent.resource_id=a.asset_id
      ${views}
      WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.kind=$4 AND a.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger d WHERE d.tenant_id=a.tenant_id AND d.workspace_id=a.workspace_id AND d.resource_kind=a.kind AND d.resource_id=a.asset_id)
        AND ($5::boolean=false OR a.owner_subject_id=$3) AND ($6::text IS NULL OR $6=ANY(a.tags))
        AND ($7::timestamptz IS NULL OR a.updated_at >= $7)
        AND ($9::text IS NULL OR a.parent_id IN (SELECT asset_id FROM tree))
        AND ($10::text IS NULL OR strpos(lower(a.name), lower($10)) > 0)
        AND ($11::boolean=false OR EXISTS (SELECT 1 FROM fundacao.user_activity f WHERE f.tenant_id=a.tenant_id AND f.workspace_id=a.workspace_id
          AND f.subject_id=$3 AND f.activity='favorite' AND f.resource_kind=$4 AND f.resource_id=a.asset_id))
        AND ($12::boolean=false OR (a.owner_subject_id<>$3 AND EXISTS (SELECT 1 FROM fundacao.effective_policies g
          WHERE g.tenant_id=a.tenant_id AND g.workspace_id=a.workspace_id AND g.resource_kind=a.kind AND g.resource_id=a.asset_id AND 'read'=ANY(g.operations)
            AND g.policy_id NOT LIKE 'owner-read-%' AND (g.expires_at IS NULL OR g.expires_at>$13)
            AND ((g.subject_kind='human' AND g.subject_id=$3) OR (g.subject_kind='group' AND g.subject_id=ANY($14::text[]))))))
      ORDER BY ${popular ? 'pop.views DESC, ' : ''}${order} LIMIT 100 OFFSET $8`, [s.tenantId,p.workspaceId,p.subjectId,kind,query.owner === 'me',query.tag ?? null,query.modifiedSince ?? null,offset,
        query.parentId ?? null,query.q?.trim() || null,query.favorite === true,query.shared === true,rt.now(),[...p.groups],...(popular ? [since] : [])]);
    for (const row of rows) {
      scanned++;
      const decision = await authorize(rt, s, i, resourceRef(s,p.workspaceId,kind,row.asset_id), 'read', ctx);
      if (!(decision instanceof Denied) && decision.rowFilterDigest === null) {
        if (items.length === limit) return { items, nextCursor: signCursor(key,'result-cursor',binding,offset,now+600_000) };
        // Third party E-mail requires explicit rule identity/read. Access to document does not publish directory.
        const own = row.owner_subject_id === p.subjectId && p.subjectKind === 'human' && i.delegate === null;
        let display = own ? row.email : null;
        if (row.email && !own) {
          const access = await authorize(rt,s,i,resourceRef(s,p.workspaceId,'identity',row.owner_subject_id),'read',ctx);
          if (!(access instanceof Denied) && access.rowFilterDigest === null && !access.obligations.includes('redact')
            && (access.allowedColumns.length === 0 || access.allowedColumns.includes('email'))) display = row.email;
        }
        items.push({ id: row.asset_id, name: row.name, ownerSubjectId: row.owner_subject_id, ownerDisplay: display,
          updatedAt: row.updated_at.toISOString(), tags: row.tags, favorite: row.favorite, tagsRevision: row.revision });
      }
      offset++;
    }
    if (rows.length < 100) return { items, nextCursor: null };
  }
  throw new Refusal(429, 'quota_exceeded');
}

export function tagsFrom(body: unknown): string[] {
  const { tags } = validated<AssetTagsRequest>('AssetTagsRequest', body, 'body');
  if (tags.some(tag => tag.startsWith('system.') || tag !== tag.trim() || /[\u0000-\u001f\u007f]/u.test(tag))) throw invalid('body.tags');
  return tags;
}

export async function setAssetTags(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, kind: 'query' | 'app', body: unknown, expected: number, key: string, ctx: CatalogContext): Promise<AssetTags | Denied> {
  const tags = tagsFrom(body);
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  assertIdempotencyKey(key);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${i.principal.workspaceId}`]);
  await lockWorkspace(s,i.principal.workspaceId);
  const row = await loadAsset(s,i.principal.workspaceId,id,true);
  if (!row || row.kind !== kind) return hidden();
  const decision = await authorize(rt,s,i,resourceRef(s,i.principal.workspaceId,kind,id),'write',ctx);
  if (decision instanceof Denied || decision.rowFilterDigest !== null) return hidden();
  await checkLegacyTagAssignments(s,i,rt.policy,kind,id,tags,ctx);
  const op = 'catalog.asset.tags';
  const payload = digest({ ws: i.principal.workspaceId,id,kind,tags,expected });
  const started = await beginIdempotent<AssetTags>(s,i.principal.subjectId,op,key,payload);
  if (started.replay) return started.replay;
  if (row.revision !== expected) throw new Refusal(409,'revision_conflict',[{ field: 'if-match', reason: 'conflict' }]);
  const { rows } = await s.query<{ revision: number; updated_at: Date }>('UPDATE fundacao.assets SET tags=$4,revision=revision+1,updated_at=GREATEST(updated_at,$5) WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING revision,updated_at',[s.tenantId,i.principal.workspaceId,id,tags,rt.now()]);
  const revision = rows[0]!.revision;
  await syncAssetIndex(s,i.principal.workspaceId,{ ...row, revision, updated_at: rows[0]!.updated_at });
  const result = { tags, revision, updatedAt: rows[0]!.updated_at.toISOString() };
  await record(s,{ principal: i.principal,operation: op,resource: { kind,id },decision: 'allowed',policyVersion: decision.policyVersion,...ctx,payload: { revision, count: tags.length } });
  await finishIdempotent(s,i.principal.subjectId,op,key,payload,result);
  return result;
}

/**
 * * File name of each Workspace asset (fundacao.assets, the unique font), in a single read. Deleted active (tombstone or ledger) is left out. It does not
 * authorize: caller has already checked the reading of each item by its domain (the same `read` rule of the resource) before showing the name.
 */
export async function assetNames(s: TenantSession, workspaceId: string, kind: 'query', ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await s.query<{ asset_id: string; name: string }>(`SELECT a.asset_id, a.name FROM fundacao.assets a
    WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.kind=$3 AND a.asset_id=ANY($4::text[]) AND a.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger d WHERE d.tenant_id=a.tenant_id AND d.workspace_id=a.workspace_id AND d.resource_kind=a.kind AND d.resource_id=a.asset_id)`,
  [s.tenantId, workspaceId, kind, [...new Set(ids)]]);
  return new Map(rows.map(row => [row.asset_id, row.name]));
}

/** Called by the owner after modifying content; does not create version or change the tags/ativo revision. */
export async function touchAsset(s: TenantSession, workspaceId: string, id: string, now: Date): Promise<void> {
  await s.query('UPDATE fundacao.assets SET updated_at=GREATEST(updated_at,$4) WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND deleted_at IS NULL',[s.tenantId,workspaceId,id,now]);
  const row=await loadAsset(s,workspaceId,id);
  if(row)await syncAssetIndex(s,workspaceId,row);
}
