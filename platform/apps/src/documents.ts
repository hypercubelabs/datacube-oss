import {admitAppActions} from './action-lifecycle.ts';
import { createHmac } from 'node:crypto';
import { Denied, beginIdempotent, finishIdempotent, freeSiblingName, hidden, touchAsset } from '@datacube/catalog';
import { certificationOf } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { ApplicationPage, ApplicationVersion } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, publishPolicy } from '@datacube/policy';
import { signCursor, verifyCursor } from '@datacube/search';
import { columns, invalid, isPublished, load, requireRevision, validateDraft, versionView } from './model.ts';
import type { AppRow } from './model.ts';
import { access, audit } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { admitAppFunctions, bindAppFunctions, functionUses } from './workshop-functions.ts';

/** Functions that the published version uses (DAT-266, ONT-18): remain consumed while this version is published. */
async function publishedUses(s: TenantSession, ws: string, id: string, version: number): Promise<Map<string, string>> {
  if (!version) return new Map();
  const { rows } = await s.query<{ document: unknown }>('SELECT document FROM aplicacoes.application_versions WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND version_no=$4', [s.tenantId, ws, id, version]);
  return functionUses(rows[0]?.document);
}

export async function create(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, ctx: Context, placement?: { parentId: string; uniqueName?: boolean }): Promise<ApplicationVersion | Denied> {
  const ws = identity.principal.workspaceId;
  const draft = validateDraft(body, s.tenantId, ws);
  await admitAppActions(rt,s,identity,[draft],ctx);
  await admitAppFunctions(rt, s, identity, draft, new Map(), ctx);
  // Workspace folder (optional). With uniqueName, busy name wins suffix instead of refusing.
  const parent = placement ? { tenantId: s.tenantId, workspaceId: ws, kind: 'folder', id: placement.parentId, version: 'r1' } : null;
  const name = placement?.uniqueName ? await freeSiblingName(s, ws, placement.parentId, draft.title) : draft.title;
  // Creation of the asset by the owner, including politics, index and idempotence.
  const asset = await rt.catalog.createAsset(s, identity, { parent, kind: 'app', name, classification: 'internal' }, digest({ operation: 'app.asset', key, ws, draft, parent: placement?.parentId ?? null }), ctx);
  if (asset instanceof Denied) return asset;
  const existing = await load(s, ws, asset.ref.id);
  const payload = digest({ ws, draft });
  const replay = await beginIdempotent<ApplicationVersion>(s, identity.principal.subjectId, 'apps.create', key, payload);
  if (replay.replay) {
    const allowed = await access(rt, s, identity, replay.replay.application.ref.id, 'read', ctx);
    return allowed instanceof Denied ? allowed : replay.replay;
  }
  if (existing) throw invalid('app');
  await publishPolicy(s, { actor: identity.principal, requestId: ctx.requestId }, { policyId: `owner-read-app-${asset.ref.id}`, workspaceId: ws,
    subject: { kind: identity.principal.subjectKind, id: identity.principal.subjectId }, resource: { kind: 'app', id: asset.ref.id }, operations: ['read'] });
  const row: AppRow = { app_id: asset.ref.id, revision: 1, draft, published_version: 0 };
  await s.query('INSERT INTO aplicacoes.applications (tenant_id,workspace_id,app_id,revision,draft) VALUES ($1,$2,$3,1,$4)', [s.tenantId, ws, row.app_id, JSON.stringify(draft)]);
  await bindAppFunctions(rt, s, ws, row.app_id, draft.title, new Map(), functionUses(draft));
  const result = versionView(s, ws, row);
  await finishIdempotent(s, identity.principal.subjectId, 'apps.create', key, payload, result);
  return result;
}

/** Call after access: published solves a fixed publication, never draft. */
export async function document(s: TenantSession, ws: string, id: string, selector: string): Promise<ApplicationVersion | Denied> {
  const row = await load(s, ws, id);
  if (!row) return hidden();
  if (selector === 'draft') return versionView(s, ws, row);
  // No air publication (never published or withdrawn with Unpublish), no version is served.
  if (!isPublished(row)) return hidden();
  const version = selector === 'published' ? row.published_version : /^v[1-9][0-9]{0,8}$/.test(selector) ? Number(selector.slice(1)) : 0;
  if (!version) return hidden();
  const { rows } = await s.query<{ document: ApplicationVersion }>('SELECT document FROM aplicacoes.application_versions WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND version_no=$4', [s.tenantId, ws, id, version]);
  const document=rows[0]?.document;
  return document?{...document,application:{...document.application,certification:row.certification??null}}:hidden();
}

export async function get(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, selector: string, ctx: Context): Promise<ApplicationVersion | Denied> {
  const decision = await access(rt, s, identity, id, 'read', ctx);
  return decision instanceof Denied ? decision : document(s, identity.principal.workspaceId, id, selector);
}
export async function trash(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,expected:number,ctx:Context){
 const decision=await access(rt,s,i,id,'write',ctx);if(decision instanceof Denied)return decision;
 const row=await load(s,i.principal.workspaceId,id,true);if(!row)return hidden();requireRevision(row.revision,expected);
 if(!rt.catalog.trashEntry)throw new Refusal(503,'dependency_unavailable');
 const asset=await rt.catalog.getAsset(s,i,id,ctx);if(asset instanceof Denied)return asset;
 return rt.catalog.trashEntry(s,i,id,asset.revision,ctx);
}

/** Transactional port for Application extensions: lock the document before any catalog lock. */
export async function lockDocument(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<ApplicationVersion | Denied> {
  const decision = await access(rt, s, identity, id, 'read', ctx);
  if (decision instanceof Denied) return decision;
  const row = await load(s, identity.principal.workspaceId, id, true);
  return row ? versionView(s, identity.principal.workspaceId, row) : hidden();
}

export async function change(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, publish: boolean, ctx: Context): Promise<ApplicationVersion | Denied> {
  const ws = identity.principal.workspaceId;
  const decision = await access(rt, s, identity, id, publish ? 'publish' : 'write', ctx);
  if (decision instanceof Denied) return decision;
  const draft = publish ? null : validateDraft(body, s.tenantId, ws);
  const operation = publish ? 'apps.publish' : 'apps.edit';
  const payload = digest({ ws, id, draft, expected });
  const replay = await beginIdempotent<ApplicationVersion>(s, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return replay.replay;
  const row = await load(s, ws, id, true);
  if (!row) return hidden();
  requireRevision(row.revision, expected);
  await admitAppActions(rt,s,identity,[draft??row.draft],ctx);
  const published = await publishedUses(s, ws, id, row.published_version);
  const before = new Map([...published, ...functionUses(row.draft)]);
  await admitAppFunctions(rt, s, identity, draft ?? row.draft, before, ctx);
  if (draft && draft.title !== row.draft.title) {
    const asset = await rt.catalog.getAsset(s, identity, id, ctx);
    if (asset instanceof Denied) return asset;
    const changed = await rt.catalog.updateAsset(s, identity, id, { name: draft.title }, asset.revision, ctx);
    if (changed instanceof Denied) return changed;
  }
  row.revision++;
  row.draft = draft ?? row.draft;
  if (publish) { row.published_version++; row.unpublished_at = null; }
  const result = versionView(s, ws, row, publish ? `v${row.published_version}` : 'draft');
  await s.query('UPDATE aplicacoes.applications SET revision=$4,draft=$5,published_version=$6,unpublished_at=$7 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, ws, id, row.revision, JSON.stringify(row.draft), row.published_version, row.unpublished_at ?? null]);
  await touchAsset(s, ws, id, rt.now());
  // Publish changes the published version by the draft; edit keeps the published version and changes the draft.
  await bindAppFunctions(rt, s, ws, id, row.draft.title, before, publish ? functionUses(row.draft) : new Map([...published, ...functionUses(row.draft)]));
  if (publish) await s.query('INSERT INTO aplicacoes.application_versions (tenant_id,workspace_id,app_id,version_no,document,published_by) VALUES ($1,$2,$3,$4,$5,$6)', [s.tenantId, ws, id, row.published_version, JSON.stringify(result), identity.principal.subjectId]);
  await audit(s, identity, id, operation, decision.policyVersion, ctx, { documentDigest: result.application.documentDigest, revision: row.revision });
  await finishIdempotent(s, identity.principal.subjectId, operation, key, payload, result);
  return result;
}

/**
 * * Unpublish (DSH-17): removes the published version and keeps the draft. Requires the same permission to publish and current revision
 * (If-Match); changes the revision, so that a reader with the old version in hand receives conflict instead of data.
 */
export async function unpublish(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, ctx: Context): Promise<ApplicationVersion | Denied> {
  const ws = identity.principal.workspaceId;
  const decision = await access(rt, s, identity, id, 'publish', ctx);
  if (decision instanceof Denied) return decision;
  const operation = 'apps.unpublish';
  const payload = digest({ ws, id, expected });
  const replay = await beginIdempotent<ApplicationVersion>(s, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return replay.replay;
  const row = await load(s, ws, id, true);
  if (!row) return hidden();
  requireRevision(row.revision, expected);
  if (!isPublished(row)) throw new Refusal(409, 'invalid_transition', [{ field: 'id', reason: 'conflict' }]);
  row.revision++;
  row.unpublished_at = rt.now();
  const result = versionView(s, ws, row);
  await s.query('UPDATE aplicacoes.applications SET revision=$4,unpublished_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3', [s.tenantId, ws, id, row.revision, row.unpublished_at]);
  await touchAsset(s, ws, id, rt.now());
  await audit(s, identity, id, operation, decision.policyVersion, ctx, { documentDigest: result.application.documentDigest, revision: row.revision, version: row.published_version });
  await finishIdempotent(s, identity.principal.subjectId, operation, key, payload, result);
  return result;
}

export async function list(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, request: { limit?: number; cursor?: string; kind?: 'dashboard' | 'operational' | 'analysis' }, ctx: Context): Promise<ApplicationPage> {
  const limit = request.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
  if (request.kind !== undefined && !['dashboard', 'operational', 'analysis'].includes(request.kind)) throw invalid('kind');
  const p = identity.principal;
  const policy = await currentPolicyVersion(s, p.workspaceId, rt.policy.versionKey);
  const key = createHmac('sha256', rt.policy.versionKey).update('datacube/apps/cursor/v1').digest();
  const binding = { t: s.tenantId, w: p.workspaceId, s: p.subjectId, p: policy, f: digest({ limit, groups: [...p.groups].sort(), purpose: p.purpose, kind: p.subjectKind, ...(request.kind === undefined ? {} : { applicationKind: request.kind }) }) };
  const now = rt.now().getTime();
  let offset = request.cursor === undefined ? 0 : verifyCursor(key, 'result-cursor', request.cursor, binding, now, { staleKeys: ['p'] });
  const items: ApplicationPage['items'] = [];
  for (let scanned = 0; scanned < 10_000;) {
    const { rows } = await s.query<AppRow>(`SELECT ${columns} FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND ($4::text IS NULL OR draft->>'kind'=$4) ORDER BY app_id COLLATE "C" LIMIT 100 OFFSET $3`, [s.tenantId, p.workspaceId, offset, request.kind ?? null]);
    for (const row of rows) {
      scanned++;
      if (!(await access(rt, s, identity, row.app_id, 'read', ctx) instanceof Denied)) {
        if (items.length === limit) return { items, nextCursor: signCursor(key, 'result-cursor', binding, offset, now + 600_000) };
        items.push(versionView(s, p.workspaceId, {...row,certification:await certificationOf(s,p.workspaceId,'app',row.app_id)}).application);
      }
      offset++;
    }
    if (rows.length < 100) return assertValid<ApplicationPage>('ApplicationPage', { items, nextCursor: null });
  }
  throw new Refusal(429, 'quota_exceeded');
}
