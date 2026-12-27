import { createHash, randomUUID } from 'node:crypto';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Volume, VolumeUpload, VolumeEntry, VolumeRequest, VolumeUpdateRequest, UploadRequest, UploadCompleteRequest, DirectoryRequest, Principal, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { workspaceActorExists } from '@datacube/identity';
import { record } from '@datacube/audit';
import { beginIdempotent, finishIdempotent, assertIdempotencyKey, Denied, hidden, checkTagAssignments, resolveExternalPath, lockNamespace } from '@datacube/catalog';
import type { CatalogService,DescriptionContext } from '@datacube/catalog';
import { catalogBindingAllows, currentPolicyVersion, decideAndAudit, decideCatalogAndAudit, publishPolicy, operationsFor, resolveCanonicalCatalog } from '@datacube/policy';
import type { CanonicalCatalog, DecideOptions, MetadataTarget } from '@datacube/policy';
import { indexRemove, indexUpsert, signCursor, verifyCursor } from '@datacube/search';
import type { S3Client } from '@datacube/storage';
import { assertVolumePath, hostedUploadKey, hostedUploadObject, hostedUploadPrefix, maxFileBytes, maxPartBytes, maxParts, uploadPartKey, volumeObjectKey } from './paths.ts';
import { deleteCatalogVolume } from './volume-delete.ts';
import { requireVolumeManager } from './namespaces.ts';

export type Context = { requestId: string };
export type Mutation = Context & { key: string; revision: number };
export interface HostedVolumeCapture {volumeId:string;catalog:string;schema:string;name:string}
export interface HostedUploadAttempt {id:string;part:number|null}
export interface PreparedHostedUpload extends HostedUploadAttempt {
  deadline:number;
  authorizePublication():Promise<boolean>;
}
type PageQuery = { cursor?: string; limit?: number };
type VolumeRow = { workspace_id: string; volume_id: string; catalog_name: string|null; schema_name: string|null; name: string; comment: string | null; owner_subject_id: string; owner_kind: 'human' | 'service' | 'group'; revision: number; created_at: Date; updated_at: Date; deleted_at: Date | null; volume_type?: 'MANAGED' | 'EXTERNAL'; storage_location?: string | null };
type VolumeOwner = { kind: 'human' | 'service' | 'group'; id: string };
type EntryRow = { path: string; entry_kind: 'file' | 'directory'; object_key: string | null; size_bytes: string | null; content_type: string | null; sha256: string | null; revision: number; updated_at: Date; volume_revision: number };
type UploadRow = { workspace_id: string; upload_id: string; volume_id: string; path: string; size_bytes: string; content_type: string | null; revision: number; volume_revision: number; state: VolumeUpload['state']; created_by: string; created_kind: string; expires_at: Date; created_at: Date };
type PartRow = { part_number: number; object_key: string; size_bytes: number; sha256: string };
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const conflict = () => new Refusal(409, 'revision_conflict');
const quota = () => new Refusal(422, 'quota_exceeded');
const scope = (s: TenantSession, i: ResolvedIdentity) => [s.tenantId, i.principal.workspaceId];
const ref = (s: TenantSession, i: ResolvedIdentity, kind: string, id: string, version: number | string) => ({ tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind, id, version: String(version) });
const refAt = (s: TenantSession, ws: string, kind: string, id: string, version: number | string) => ({ tenantId: s.tenantId, workspaceId: ws, kind, id, version: String(version) });
// DAT-248 6a-2b: the volume belongs to the ORIGEM workspace of the catalog (the line), not to that of the one who asks.
const volumeDto = (s: TenantSession, r: VolumeRow): Volume => {
 if(r.catalog_name===null||r.schema_name===null||r.deleted_at!==null)throw new Refusal(404,'not_found');
 return assertValid('Volume', {
  ref: refAt(s, r.workspace_id, 'volume', r.volume_id, r.revision), catalog: r.catalog_name, schema: r.schema_name, name: r.name, comment: r.comment,
  ownerSubjectId: r.owner_subject_id, revision: r.revision, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
  volumeType: r.volume_type ?? 'MANAGED', storageLocation: r.storage_location ?? null,
});};
const entryDto = (r: EntryRow): VolumeEntry => assertValid('VolumeEntry', { path: r.path, kind: r.entry_kind, sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes), contentType: r.content_type, updatedAt: r.updated_at.toISOString(), ...(r.entry_kind==='file'&&r.sha256?{digest:`sha256:${r.sha256}`}:{}) });
const uploadDto = (s: TenantSession, r: UploadRow): VolumeUpload => assertValid('VolumeUpload', {
  ref: refAt(s, r.workspace_id, 'volume-upload', r.upload_id, r.revision), volumeId: r.volume_id, path: r.path, sizeBytes: Number(r.size_bytes), contentType: r.content_type,
  revision: r.revision, state: r.state, expiresAt: r.expires_at.toISOString(), createdAt: r.created_at.toISOString(),
});
function valid<T>(schema: Parameters<typeof isValid>[0], body: unknown): T {
  if (!isValid(schema, body)) throw new Refusal(400, 'invalid_schema');
  return body as T;
}
function cas(actual: number, expected: number) {
  if (!Number.isSafeInteger(expected) || expected < 1) throw new Refusal(400, 'invalid_schema');
  if (actual !== expected) throw conflict();
}

/** Owner's exclusive port, used by the permissions composition. */
export async function volumePermissionTarget(s: TenantSession, ws: string, id: string): Promise<MetadataTarget | null> {
  const r = (await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL', [s.tenantId, ws, id])).rows[0];
  return r?.catalog_name&&r.schema_name ? { ownerSubjectId: r.owner_subject_id, ownerKind: r.owner_kind, resourceKind: 'volume', revision: String(r.revision), columns: [],tagParents:[{kind:'catalog',id:r.catalog_name},{kind:'schema',id:`${r.catalog_name}.${r.schema_name}`}],
    validateTags:(i,tags,p,c)=>checkTagAssignments(s,i,p,'volume',id,tags,c),
    lockTags:async()=>{await s.query('SELECT 1 FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 FOR UPDATE',[s.tenantId,ws,id]);}} : null;
}

/** Solves the name in the volume owner before the concession. The client only provides the ID. */
export async function hostedVolumeResourceTarget(s:TenantSession,workspace:string,volumeId:string):Promise<HostedVolumeCapture|null>{
  await lockNamespace(s,workspace);
  const row=(await s.query<{catalog_name:string;schema_name:string;name:string}>(`SELECT catalog_name,schema_name,name
    FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL
    AND volume_type='MANAGED' AND catalog_name IS NOT NULL AND schema_name IS NOT NULL`,
  [s.tenantId,workspace,volumeId])).rows[0];
  return row?{volumeId,catalog:row.catalog_name,schema:row.schema_name,name:row.name}:null;
}

/** The volume owner revalidates a referenced file without reading private bytes.
 * Content digest pins the file; unrelated uploads in the volume of not invalidate a reference.
 */
export async function propertyMediaReadable(s:TenantSession,i:ResolvedIdentity,value:TypedValue,ctx:Context,policy:DecideOptions):Promise<boolean>{
  if(value.type==='struct'){for(const field of Object.values(value.value))if(!await propertyMediaReadable(s,i,field,ctx,policy))return false;return true;}
  if(value.type==='array'){for(const item of value.value)if(!await propertyMediaReadable(s,i,item,ctx,policy))return false;return true;}
  if(value.type!=='media'&&value.type!=='attachment')return true;
  const file=value.value,r=file.volume;
  if(r.tenantId!==s.tenantId||r.workspaceId!==i.principal.workspaceId||r.kind!=='volume')return false;
  try{assertVolumePath(file.path);}catch{return false;}
  const volume=(await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL',[...scope(s,i),r.id])).rows[0];
  if(!volume||!volume.catalog_name||!volume.schema_name||file.revision>volume.revision)return false;
  const decision=await decideAndAudit(s,i,{resource:ref(s,i,'volume',r.id,volume.revision),operation:'read',purpose:i.principal.purpose},ctx,policy);
  if(!decision.decision.allow)return false;
  const entry=(await s.query<EntryRow>('SELECT * FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND path=$4',[...scope(s,i),r.id,file.path])).rows[0];
  return !!entry&&entry.entry_kind==='file'&&!!entry.object_key&&!!entry.sha256&&file.digest===`sha256:${entry.sha256}`;
}
/**
 * * DAT-264 (CAT-26): owner port for external volume files. Same rule of file routes: without READ VOLUME the volume does not exist (404); write without
 * WRITE VOLUME, 403; rule with line filter does not apply. Returns the path in the buffer and external location of the volume, or null if it is not external.
 */
export async function externalVolumeAccess(s: TenantSession, i: ResolvedIdentity, id: string, write: boolean, ctx: Context, policy: DecideOptions): Promise<{ volumeId: string; revision: number; storageLocation: string; locationId: string } | Denied | null> {
  const can = async (operation: 'read' | 'write') => { const { decision } = await decideAndAudit(s, i, { resource: ref(s, i, 'volume', id, 'current'), operation, purpose: i.principal.purpose }, ctx, policy); return decision.allow && decision.rowFilterDigest === null; };
  if (!await can('read')) return hidden();
  if (write && !await can('write')) return new Denied(403, 'forbidden');
  const r = (await s.query<VolumeRow & { external_location_id: string | null }>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL', [...scope(s, i), id])).rows[0];
  if (!r || !r.catalog_name || !r.schema_name) return hidden();
  if (r.volume_type !== 'EXTERNAL' || !r.storage_location || !r.external_location_id) return null;
  return { volumeId: r.volume_id, revision: r.revision, storageLocation: r.storage_location, locationId: r.external_location_id };
}
/** Owner's public door for the search; confirms volume policy and returns current metadata. */
export async function searchVolume(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context, policy: DecideOptions) {
  const r = (await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL', [...scope(s, i), id])).rows[0];
  if (!r || !(await decideAndAudit(s, i, { resource: ref(s, i, 'volume', id, r.revision), operation: 'read', purpose: i.principal.purpose }, ctx, policy)).decision.allow) return null;
  return { ownerSubjectId: r.owner_subject_id, updatedAt: r.updated_at, title: r.name, path: `${r.catalog_name}.${r.schema_name}` };
}

/** Metadata for Tess suggestion; file reading and credentials remains outside this port. */
export async function volumeDescriptionContext(s:TenantSession,i:ResolvedIdentity,id:string,ctx:Context,policy:DecideOptions):Promise<DescriptionContext|Denied>{
 const r=(await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL',[...scope(s,i),id])).rows[0];
 if(!r||!r.catalog_name||!r.schema_name)return hidden();
 const {decision}=await decideAndAudit(s,i,{resource:ref(s,i,'volume',id,r.revision),operation:'read',purpose:i.principal.purpose},ctx,policy);
 if(!decision.allow)return hidden();
 return {resource:ref(s,i,'volume',id,'r'+r.revision),content:{kind:'volume',catalog:r.catalog_name,schema:r.schema_name,name:r.name,description:r.comment,createdAt:r.created_at.toISOString(),revision:r.revision},classification:'internal',columns:[],policyVersion:decision.policyVersion,locator:'/v1/volumes/'+id};
}

/** Owner ordered in PATCH: {kind,id} must exist in workspace; an id alone must marry a single type (person, service or group). */
async function volumeOwner(s: TenantSession, ws: string, raw: string | VolumeOwner): Promise<VolumeOwner> {
  const invalid = () => new Refusal(400, 'invalid_schema', [{ field: 'owner', reason: 'invalid' }]);
  if (typeof raw !== 'string') { if (!await workspaceActorExists(s, ws, raw.kind, raw.id)) throw invalid(); return raw; }
  const matches: VolumeOwner[] = [];
  for (const kind of ['human', 'service', 'group'] as const) if (await workspaceActorExists(s, ws, kind, raw)) matches.push({ kind, id: raw });
  if (matches.length !== 1) throw invalid();
  return matches[0]!;
}

type Canon = CanonicalCatalog;
/** Where the volume lives: `ws` is the ORIGEM workspace of the catalog; `remote` when asking is from another workspace of the account. */
type Located = { ws: string; remote: boolean; scope: Canon | null };
type Space = { ws: string; catalog: string; remote: boolean; scope: Canon };

export function createVolumesService(options: { policy: DecideOptions; s3: S3Client; catalog: CatalogService }) {
  const { policy, s3, catalog } = options;
  async function allowed(s: TenantSession, i: ResolvedIdentity, ws: string, kind: string, id: string, operation: string, ctx: Context) {
    const check = { resource: refAt(s, ws, kind, id, 'current'), operation, purpose: i.principal.purpose };
    // Other workspace appeal only enters the decision by the solved catalog port (link + grants recorded at source).
    const { decision } = ws === i.principal.workspaceId ? await decideAndAudit(s, i, check, ctx, policy) : await decideCatalogAndAudit(s, i, check, ctx, policy);
    return decision.allow && decision.rowFilterDigest === null;
  }
  // DAT-248 6a-2b: locators. The origin is resolved where the name (or id) is solved; the bond and the grants recorded in the source
  // are worth before any path or byte. No remote volume is written in the workspace of the person asking.
  /** By name (list and create): schema visible to those who ask and canonical catalog with the link letting pass the reading. */
  async function spaceOf(s: TenantSession, i: ResolvedIdentity, cat: string, schema: string, ctx: Context): Promise<Space | Denied> {
    const scope = await resolveCanonicalCatalog(s, i.principal.workspaceId, cat);
    if (!scope) return hidden();
    // The scheme is read at the origin of the catalog (catalogScope), with the grants recorded there; the groups you ask for are not worth it.
    const ns = await catalog.describeNamespace(s, i, 'schema', `${scope.catalogName}.${schema}`, { ...ctx, catalogScope: scope });
    if (ns instanceof Denied) return ns;
    const remote = scope.storageWorkspaceId !== i.principal.workspaceId;
    if (remote && !await catalogBindingAllows(s, scope, i.principal.workspaceId, 'read', i, refAt(s, scope.storageWorkspaceId, 'volume', `${scope.catalogName}.${schema}`, 'current'))) return hidden();
    return { ws: scope.storageWorkspaceId, catalog: scope.catalogName, remote, scope };
  }
  /** By id: find the volume without workspace filter. Isolated without binding (or catalog that does not resolve) does not exist for those who ask. */
  async function locate(s: TenantSession, i: ResolvedIdentity, id: string, deleted = false): Promise<Located | Denied> {
    const rows = (await s.query<{ workspace_id: string; catalog_id: string | null }>(`SELECT v.workspace_id, c.catalog_id FROM dados.volumes v
      LEFT JOIN dados.catalogs c ON c.tenant_id=v.tenant_id AND c.workspace_id=v.workspace_id AND c.catalog_name=v.catalog_name
      WHERE v.tenant_id=$1 AND v.volume_id=$2${deleted ? '' : ' AND v.deleted_at IS NULL'} LIMIT 2`, [s.tenantId, id])).rows;
    if (rows.length !== 1) return hidden();
    const { workspace_id: ws, catalog_id } = rows[0]!;
    if (ws === i.principal.workspaceId) return { ws, remote: false, scope: null };
    const scope = catalog_id ? await resolveCanonicalCatalog(s, i.principal.workspaceId, catalog_id) : null;
    if (!scope || !await catalogBindingAllows(s, scope, i.principal.workspaceId, 'read', i, refAt(s, ws, 'volume', id, 'current'))) return hidden();
    return { ws, remote: true, scope };
  }
  /** All writing in remote volume passes through here before the policy: read_only refuses (403), even with privilege, owner or administrator of the metastore. */
  async function writable(s: TenantSession, i: ResolvedIdentity, at: { remote: boolean; scope: Canon | null }, resource: ReturnType<typeof refAt>): Promise<Denied | null> {
    if (!at.remote) return null;
    return await catalogBindingAllows(s, at.scope!, i.principal.workspaceId, 'write', i, resource) ? null : new Denied(403, 'forbidden');
  }
  /** Written by id: locates, without reading in the source the volume does not exist (404) and then the bond decides (read_only is 403, before writing policy). */
  async function locateForWrite(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<Located | Denied> {
    const at = await locate(s, i, id);
    if (at instanceof Denied) return at;
    if (at.remote && !await allowed(s, i, at.ws, 'volume', id, 'read', ctx)) return hidden();
    return await writable(s, i, at, refAt(s, at.ws, 'volume', id, 'current')) ?? at;
  }
  // Writing and policy changes use the same order of locks. Replay reevaluates the current policy.
  async function lock(s: TenantSession, ws: string, id: string) {
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${s.tenantId}\n${ws}`]);
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`volume\n${s.tenantId}\n${ws}\n${id}`]);
  }
  async function row(s: TenantSession, i: ResolvedIdentity, ws: string, id: string, ctx: Context, write = false, deleted = false): Promise<VolumeRow | Denied> {
    if (!await allowed(s, i, ws, 'volume', id, 'read', ctx)) return hidden();
    if (write && !await allowed(s, i, ws, 'volume', id, 'write', ctx)) return new Denied(403, 'forbidden');
    const r = (await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3', [s.tenantId, ws, id])).rows[0];
    return r && (deleted || !r.deleted_at) ? r : hidden();
  }
  // CAT-26: files from an external volume stay in the external location buffer; read and write there is the call to third party storage,
  // which this installation does not do. The volume exists (name, owner, permissions, path), but file operations respond 422 with motive.
  async function fileRow(s: TenantSession, i: ResolvedIdentity, ws: string, id: string, ctx: Context, write = false): Promise<VolumeRow | Denied> {
    const v = await row(s, i, ws, id, ctx, write);
    if (!(v instanceof Denied) && v.volume_type === 'EXTERNAL') throw new Refusal(422, 'capability_unsupported', [{ field: 'volume', reason: 'unsupported' }], { message: 'The files of an external volume live in the bucket of its external location. Use /v1/volumes/{id}/external-operations to list, read, write and delete them.' });
    return v;
  }
  /** Reading files by id: locates and reads at source with the policy of those who ask. */
  async function visible(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<{ at: Located; v: VolumeRow } | Denied> {
    const at = await locate(s, i, id);
    if (at instanceof Denied) return at;
    const v = await fileRow(s, i, at.ws, id, ctx);
    return v instanceof Denied ? v : { at, v };
  }
  async function receipt<T>(s: TenantSession, i: ResolvedIdentity, operation: string, body: unknown, ctx: Context & { key: string }, action: () => Promise<T>) {
    const key = assertIdempotencyKey(ctx.key);
    const op = `volumes.${operation}.${digest({ ws: i.principal.workspaceId, kind: i.principal.subjectKind, delegate: i.delegate ?? null }).slice(7)}`;
    const payload = digest(body);
    const started = await beginIdempotent<T>(s, i.principal.subjectId, op, key, payload);
    if (started.replay !== null) return started.replay;
    const result = await action();
    if (!(result instanceof Denied)) await finishIdempotent(s, i.principal.subjectId, op, key, payload, result);
    return result;
  }
  // Revision (P3): Writing takes place in ORIGEM (`ws`), so the track takes the version of the policy from there, not the workspace from whom it asks.
  async function audit(s: TenantSession, i: ResolvedIdentity, ws: string, id: string, operation: string, ctx: Context) {
    await record(s, { principal: i.principal, operation: `volume.${operation}`, resource: { kind: 'volume', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, policy.versionKey), requestId: ctx.requestId, payload: {} });
  }
  async function index(s: TenantSession, ws: string, r: VolumeRow) {
    await indexUpsert(s, { workspaceId: ws, kind: 'volume', id: r.volume_id, version: String(r.revision), title: r.name, snippet: r.comment ?? 'volume', ownerSubjectId: r.owner_subject_id, path: `${r.catalog_name}.${r.schema_name}`, updatedAt: r.updated_at, sourceRevision: r.revision, authorization: { revalidateCheck: 'volume' } });
  }
  async function touch(s: TenantSession, ws: string, id: string) {
    const r = (await s.query<VolumeRow>('UPDATE dados.volumes SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 RETURNING *', [s.tenantId, ws, id])).rows[0]!;
    await index(s, ws, r);
    return r;
  }
  async function entry(s: TenantSession, ws: string, id: string, path: string) {
    return (await s.query<EntryRow>('SELECT * FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND path=$4', [s.tenantId, ws, id, path])).rows[0];
  }
  async function parent(s: TenantSession, ws: string, id: string, path: string) {
    const slash = path.lastIndexOf('/');
    if (slash >= 0 && (await entry(s, ws, id, path.slice(0, slash)))?.entry_kind !== 'directory') throw conflict();
  }
  async function upload(s: TenantSession, i: ResolvedIdentity, ws: string, id: string, uploadId: string): Promise<UploadRow | Denied> {
    const r = (await s.query<UploadRow>('SELECT * FROM dados.volume_uploads WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND upload_id=$4', [s.tenantId, ws, id, uploadId])).rows[0];
    return r && r.created_by === i.principal.subjectId && r.created_kind === i.principal.subjectKind ? r : hidden();
  }
  function open(u: UploadRow, expected: number) {
    cas(u.revision, expected);
    if (u.state !== 'open' || u.expires_at.getTime() <= Date.now()) throw conflict();
  }
  async function page(s: TenantSession, i: ResolvedIdentity, ws: string, query: PageQuery, filters: unknown) {
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Refusal(400, 'invalid_schema');
    const binding = { t: s.tenantId, w: i.principal.workspaceId, v: ws, s: i.principal.subjectId, k: i.principal.subjectKind, d: digest(i.delegate ?? null), p: await currentPolicyVersion(s, i.principal.workspaceId, policy.versionKey), f: digest(filters), purpose: i.principal.purpose, use: 'volumes' };
    const offset = query.cursor ? verifyCursor(policy.versionKey, 'workspace-cursor', query.cursor, binding, Date.now(), { staleKeys: ['p'] }) : 0;
    return { limit, offset, next: (n: number) => signCursor(policy.versionKey, 'workspace-cursor', binding, n, Math.min(Date.now() + 300_000, Date.parse(i.principal.sessionExpiresAt))) };
  }
  async function checkQuota(s: TenantSession, ws: string, id: string, size = 0) {
    const r = (await s.query<{ n: number; bytes: string }>('SELECT count(*)::int n,coalesce(sum(size_bytes),0)::text bytes FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3', [s.tenantId, ws, id])).rows[0]!;
    if (r.n >= 10000 || Number(r.bytes) + size > 256 * 1024 * 1024) throw quota();
  }
  async function enqueue(s: TenantSession, workspace: string, id: string, keys: string[]) {
    if (!keys.length) return;
    await s.query('INSERT INTO dados.volume_cleanup(tenant_id,workspace_id,volume_id,object_key) SELECT $1,$2,$3,k FROM unnest($4::text[]) k ON CONFLICT DO NOTHING', [s.tenantId,workspace,id,keys]);
  }
  async function discardUpload(s:TenantSession,workspace:string,id:string,uploadId:string,attemptKeys:string[]=[]){
    const params=[s.tenantId,workspace,uploadId];
    const parts=(await s.query<PartRow>('SELECT * FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3',params)).rows;
    await enqueue(s,workspace,id,[...attemptKeys,...parts.map(p=>p.object_key)]);
    await s.query('DELETE FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3',params);
    return (await s.query<UploadRow>("UPDATE dados.volume_uploads SET state='aborted',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3 RETURNING *",params)).rows[0]!;
  }
  return {
    async hostedResourceAccess(s:TenantSession,i:ResolvedIdentity,capture:HostedVolumeCapture,ctx:Context,write=false){
      if(i.principal.tenantId!==s.tenantId)return null;
      const own=i.principal.workspaceId;
      const current=await hostedVolumeResourceTarget(s,own,capture.volumeId);
      if(!current||current.catalog!==capture.catalog||current.schema!==capture.schema||current.name!==capture.name)return null;
      if(!await catalog.hostedNamespaceAccess(s,i,current,ctx)||!await allowed(s,i,own,'volume',current.volumeId,'read',ctx))return null;
      if(write&&!await allowed(s,i,own,'volume',current.volumeId,'write',ctx))return null;
      return '/Volumes/'+[current.catalog,current.schema,current.name].join('/');
    },
    async hostedFileCurrent(s:TenantSession,i:ResolvedIdentity,id:string,path:string,version:number,ctx:Context){
      assertVolumePath(path);
      const own=i.principal.workspaceId;
      if(await fileRow(s,i,own,id,ctx) instanceof Denied)return false;
      const found=await entry(s,own,id,path);
      return found?.entry_kind==='file'&&found.volume_revision===version;
    },
    async create(s: TenantSession, i: ResolvedIdentity, cat: string, schema: string, body: unknown, ctx: Context & { key: string }): Promise<Volume | Denied> {
      const b = valid<VolumeRequest>('VolumeRequest', body);
      const space = await spaceOf(s, i, cat, schema, ctx);
      if (space instanceof Denied) return space;
      const { ws, catalog: canon } = space;
      await lock(s, ws, `${canon}.${schema}`);
      const denied = await writable(s, i, space, refAt(s, ws, 'schema', `${canon}.${schema}`, 'current'));
      if (denied) return denied;
      if (!await allowed(s, i, ws, 'schema', `${canon}.${schema}`, 'create_volume', ctx)) return new Denied(403, 'forbidden');
      // CAT-26: External volume asks for the path (and only it has it); managed volume does not accept path.
      const external = b.volumeType === 'EXTERNAL';
      if (external !== (b.storageLocation !== undefined)) throw new Refusal(400, 'invalid_schema', [{ field: 'body.storageLocation', reason: external ? 'required' : 'invalid' }]);
      if (space.remote && external) throw new Refusal(422, 'capability_unsupported', [{ field: 'volumeType', reason: 'unsupported' }], { message: 'An external volume cannot be created in a catalog of another workspace yet; create it from the workspace that owns the catalog.' });
      const result = await receipt<Volume | Denied>(s, i, 'create', { cat, schema, b }, ctx, async () => {
        if ((await s.query('SELECT 1 FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND name=$5 AND deleted_at IS NULL', [s.tenantId, ws, canon, schema, b.name])).rows.length) throw conflict();
        // CREATE EXTERNAL VOLUME in external location covering the path (its `use` operation); other volume path or schema is 409.
        const storage = external ? await resolveExternalPath(s, i, i.principal.workspaceId, b.storageLocation!, 'volume', 'body.storageLocation', ctx, policy) : null;
        if (storage instanceof Denied) return storage;
        const id = `vol-${randomUUID()}`;
        const r = (await s.query<VolumeRow>('INSERT INTO dados.volumes(tenant_id,workspace_id,volume_id,catalog_name,schema_name,name,comment,owner_subject_id,owner_kind,volume_type,storage_location,external_location_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *', [s.tenantId, ws, id, canon, schema, b.name, b.comment ?? null, i.principal.subjectId, i.principal.subjectKind, external ? 'EXTERNAL' : 'MANAGED', storage?.url ?? null, storage?.locationId ?? null])).rows[0]!;
        await index(s, ws, r);
        await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-read-${id}`, workspaceId: ws, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'volume', id }, operations: operationsFor('volume', 'manage') });
        await audit(s, i, ws, id, 'create', ctx);
        return volumeDto(s, r);
      });
      if (result instanceof Denied) return result;
      const live = await row(s, i, ws, result.ref.id, ctx);
      return live instanceof Denied ? live : result;
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
      const at = await locate(s, i, id);
      if (at instanceof Denied) return at;
      const r = await row(s, i, at.ws, id, ctx);
      return r instanceof Denied ? r : volumeDto(s, r);
    },
    async list(s: TenantSession, i: ResolvedIdentity, cat: string, schema: string, query: PageQuery, ctx: Context) {
      const space = await spaceOf(s, i, cat, schema, ctx);
      if (space instanceof Denied) return space;
      const { ws, catalog: canon } = space;
      const p = await page(s, i, ws, query, { cat, schema });
      const items: Volume[] = [];
      let offset = p.offset, lastVisible = p.offset, hasMore = false;
      // A cursor only exists if we find one more authorized item. Private at the end do not create empty pages.
      for (;;) {
        const rows = (await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND deleted_at IS NULL ORDER BY name,volume_id OFFSET $5 LIMIT 200', [s.tenantId, ws, canon, schema, offset])).rows;
        for (const r of rows) {
          offset++;
          if (!await allowed(s, i, ws, 'volume', r.volume_id, 'read', ctx)) continue;
          if (items.length === p.limit) { hasMore = true; break; }
          items.push(volumeDto(s, r)); lastVisible = offset;
        }
        if (hasMore || rows.length < 200) break;
      }
      return assertValid('VolumePage', { items, nextCursor: hasMore ? p.next(lastVisible) : null });
    },
    // DELETE volume of another workspace: the writing of the link is valid before (read_only is 403); then the catalogue owner or those who manage the volume in the source excludes
    // (deleteCatalogVolume saves only in the source and returns the workspace for cleaning objects).
    async remove(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Mutation) {
      const at = await locate(s, i, id, true);
      if (at instanceof Denied) return at;
      // Revision (P2): Those who do not read the volume do not find that it exists (404, like the nonexistent); only after the bond (403) and writing.
      // Volume already excluded follows the idempotent replay of deleteCatalogVolume (the policy of an excluded volume always denies).
      const alive = (await s.query('SELECT 1 FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND deleted_at IS NULL', [s.tenantId, at.ws, id])).rows.length > 0;
      if (at.remote && alive && !await allowed(s, i, at.ws, 'volume', id, 'read', ctx)) return hidden();
      const denied = await writable(s, i, at, refAt(s, at.ws, 'volume', id, 'current'));
      if (denied) return denied;
      return deleteCatalogVolume(s,i,id,ctx,policy);
    },
    // Rename and Change owner (PATCH /v1/volumes/{id}): volume owner or MANAGE, revision If-Match and Idempotency-Key.
    // The new owner receives the volume owner rule (the one from the previous subject exchange); the search starts to show the new name and owner.
    async update(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, ctx: Mutation): Promise<Volume | Denied> {
      const b = valid<VolumeUpdateRequest>('VolumeUpdateRequest', body);
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const seen = await row(s, i, ws, id, ctx);
      if (seen instanceof Denied) return seen;
      const current = (await s.query<VolumeRow>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 FOR UPDATE', [s.tenantId, ws, id])).rows[0];
      if (!current?.catalog_name || current.deleted_at) return hidden();
      await requireVolumeManager(s, i, ws, current, ctx, policy);
      return receipt(s, i, 'update', { id, b, revision: ctx.revision }, ctx, async () => {
        cas(current.revision, ctx.revision);
        const owner = b.owner === undefined ? null : await volumeOwner(s, ws, b.owner);
        const name = b.name ?? current.name;
        if (name !== current.name && (await s.query('SELECT 1 FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND name=$5 AND deleted_at IS NULL', [s.tenantId, ws, current.catalog_name, current.schema_name, name])).rows.length) throw conflict();
        const next = owner ?? { kind: current.owner_kind, id: current.owner_subject_id };
        const ownerChanged = next.kind !== current.owner_kind || next.id !== current.owner_subject_id;
        if (name === current.name && !ownerChanged) return volumeDto(s, current);
        const r = (await s.query<VolumeRow>('UPDATE dados.volumes SET name=$4,owner_subject_id=$5,owner_kind=$6,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 RETURNING *', [s.tenantId, ws, id, name, next.id, next.kind])).rows[0]!;
        if (ownerChanged) await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-read-${id}`, workspaceId: ws, subject: next, resource: { kind: 'volume', id }, operations: operationsFor('volume', 'manage') });
        await index(s, ws, r);
        await record(s, { principal: i.principal, operation: 'volume.update', resource: { kind: 'volume', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, policy.versionKey), requestId: ctx.requestId, payload: { before: { name: current.name, owner: { kind: current.owner_kind, id: current.owner_subject_id } }, after: { name: r.name, owner: next } } });
        return volumeDto(s, r);
      });
    },
    async listEntries(s: TenantSession, i: ResolvedIdentity, id: string, path: string, query: PageQuery, ctx: Context) {
      const f = await visible(s, i, id, ctx);
      if (f instanceof Denied) return f;
      const { at: { ws }, v } = f;
      if (path) { assertVolumePath(path); if ((await entry(s, ws, id, path))?.entry_kind !== 'directory') return hidden(); }
      const p = await page(s, i, ws, query, { id, path, revision: v.revision });
      const prefix = path ? `${path}/` : '';
      const rows = (await s.query<EntryRow>("SELECT * FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND starts_with(path,$4) AND strpos(substring(path FROM length($4)+1),'/')=0 AND path<>$4 ORDER BY path OFFSET $5 LIMIT $6", [s.tenantId, ws, id, prefix, p.offset, p.limit + 1])).rows;
      return assertValid('VolumeEntryPage', { items: rows.slice(0, p.limit).map(entryDto), nextCursor: rows.length > p.limit ? p.next(p.offset + p.limit) : null });
    },
    async directory(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, ctx: Mutation) {
      const path = assertVolumePath(valid<DirectoryRequest>('DirectoryRequest', body).path);
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const v = await fileRow(s, i, ws, id, ctx, true);
      if (v instanceof Denied) return v;
      return receipt(s, i, 'directory', { id, path, revision: ctx.revision }, ctx, async () => {
        cas(v.revision, ctx.revision); await parent(s, ws, id, path); await checkQuota(s, ws, id);
        if (await entry(s, ws, id, path)) throw conflict();
        const r = (await s.query<EntryRow>("INSERT INTO dados.volume_entries(tenant_id,workspace_id,volume_id,path,entry_kind) VALUES($1,$2,$3,$4,'directory') RETURNING *", [s.tenantId, ws, id, path])).rows[0]!;
        await touch(s, ws, id); await audit(s, i, ws, id, 'directory.create', ctx);
        return entryDto(r);
      });
    },
    async deleteEntry(s: TenantSession, i: ResolvedIdentity, id: string, path: string, ctx: Mutation) {
      assertVolumePath(path);
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const v = await fileRow(s, i, ws, id, ctx, true);
      if (v instanceof Denied) return v;
      return receipt(s, i, 'entry.delete', { id, path, revision: ctx.revision }, ctx, async () => {
        cas(v.revision, ctx.revision);
        const old = await entry(s, ws, id, path);
        if (!old) return hidden();
        if (old.object_key) await enqueue(s, ws, id, [old.object_key]);
        if ((await s.query("SELECT 1 FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND starts_with(path,$4) UNION ALL SELECT 1 FROM dados.volume_uploads WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND state='open' AND expires_at>clock_timestamp() AND (path=$5 OR starts_with(path,$4)) LIMIT 1", [s.tenantId, ws, id, `${path}/`, path])).rows.length) throw conflict();
        await s.query('DELETE FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND path=$4', [s.tenantId, ws, id, path]);
        await touch(s, ws, id); await audit(s, i, ws, id, 'entry.delete', ctx);
        return { deleted: true };
      });
    },
    async createUpload(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, ctx: Mutation) {
      const b = valid<UploadRequest>('UploadRequest', body), path = assertVolumePath(b.path);
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const v = await fileRow(s, i, ws, id, ctx, true);
      if (v instanceof Denied) return v;
      return receipt(s, i, 'upload.create', { id, b, revision: ctx.revision }, ctx, async () => {
        cas(v.revision, ctx.revision); await parent(s, ws, id, path); await checkQuota(s, ws, id, b.sizeBytes);
        if ((await entry(s, ws, id, path))?.entry_kind === 'directory') throw conflict();
        const active = (await s.query<{ n: number }>("SELECT count(*)::int n FROM dados.volume_uploads WHERE tenant_id=$1 AND workspace_id=$2 AND state='open' AND expires_at>clock_timestamp()", [s.tenantId, ws])).rows[0]!.n;
        if (active >= 16) throw quota();
        const updated = await touch(s, ws, id);
        const u = (await s.query<UploadRow>("INSERT INTO dados.volume_uploads(tenant_id,workspace_id,upload_id,volume_id,path,size_bytes,content_type,state,created_by,created_kind,volume_revision,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,clock_timestamp()+interval '1 hour') RETURNING *", [s.tenantId, ws, `upl-${randomUUID()}`, id, path, b.sizeBytes, b.contentType ?? null, i.principal.subjectId, i.principal.subjectKind, updated.revision])).rows[0]!;
        await audit(s, i, ws, id, 'upload.create', ctx);
        return uploadDto(s, u);
      });
    },
    async getUpload(s: TenantSession, i: ResolvedIdentity, id: string, uploadId: string, ctx: Context) {
      const f = await visible(s, i, id, ctx);
      if (f instanceof Denied) return f;
      const u = await upload(s, i, f.at.ws, id, uploadId);
      return u instanceof Denied ? u : uploadDto(s, u);
    },
    async putPart(s: TenantSession, i: ResolvedIdentity, id: string, uploadId: string, part: number, bytes: Uint8Array, ctx: Mutation, prepared?:PreparedHostedUpload) {
      if (bytes.byteLength > maxPartBytes || !Number.isInteger(part) || part < 1 || part > maxParts) throw new Refusal(400, 'invalid_schema');
      if(prepared&&prepared.part!==part)throw new Refusal(400,'invalid_schema');
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const v = await fileRow(s, i, ws, id, ctx, true);
      if (v instanceof Denied) return v;
      const u = await upload(s, i, ws, id, uploadId);
      if (u instanceof Denied) return u;
      return receipt(s, i, 'upload.part', { id, uploadId, part, hash: hash(bytes), revision: ctx.revision }, ctx, async () => {
        open(u, ctx.revision);
        const count = Math.max(1, Math.ceil(Number(u.size_bytes) / maxPartBytes));
        const expectedSize = part === count ? Number(u.size_bytes) - (count - 1) * maxPartBytes : maxPartBytes;
        if (part > count || bytes.byteLength !== expectedSize) throw new Refusal(400, 'invalid_schema');
        const key = prepared?hostedUploadKey(s.tenantId,ws,id,uploadId,prepared.id,part):
          uploadPartKey(s.tenantId,ws,id,uploadId,part,randomUUID());
        const previous = (await s.query<PartRow>('SELECT * FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3 AND part_number=$4', [s.tenantId, ws, uploadId, part])).rows[0];
        if (previous) await enqueue(s, ws, id, [previous.object_key]);
        const put = await s3.putObject(key, bytes, prepared?{deadline:prepared.deadline}:{});
        if(prepared&&!await prepared.authorizePublication())throw new Refusal(403,'forbidden');
        await s.query('INSERT INTO dados.volume_upload_parts(tenant_id,workspace_id,upload_id,part_number,object_key,size_bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,workspace_id,upload_id,part_number) DO UPDATE SET object_key=excluded.object_key,size_bytes=excluded.size_bytes,sha256=excluded.sha256', [s.tenantId, ws, uploadId, part, key, bytes.byteLength, put.sha256]);
        const updated = (await s.query<UploadRow>('UPDATE dados.volume_uploads SET revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3 RETURNING *', [s.tenantId, ws, uploadId])).rows[0]!;
        await audit(s, i, ws, id, 'upload.part', ctx);
        return uploadDto(s, updated);
      });
    },
    async complete(s: TenantSession, i: ResolvedIdentity, id: string, uploadId: string, body: unknown, ctx: Mutation, prepared?:PreparedHostedUpload) {
      const b = valid<UploadCompleteRequest>('UploadCompleteRequest', body);
      if(prepared&&prepared.part!==null)throw new Refusal(400,'invalid_schema');
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const v = await fileRow(s, i, ws, id, ctx, true);
      if (v instanceof Denied) return v;
      const u = await upload(s, i, ws, id, uploadId);
      if (u instanceof Denied) return u;
      return receipt(s, i, 'upload.complete', { id, uploadId, b, revision: ctx.revision }, ctx, async () => {
        open(u, ctx.revision); cas(v.revision, u.volume_revision);
        await parent(s, ws, id, u.path); await checkQuota(s, ws, id, Number(u.size_bytes));
        const stored = (await s.query<PartRow>('SELECT * FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3 ORDER BY part_number', [s.tenantId, ws, uploadId])).rows;
        if (stored.length !== b.parts.length || stored.some((p, n) => p.part_number !== n + 1 || b.parts[n]!.partNumber !== p.part_number || b.parts[n]!.sha256 !== p.sha256)) throw conflict();
        const chunks: Uint8Array[] = [];
        for (const p of stored) {
          const data = await s3.getObject(p.object_key, { maxBytes: maxPartBytes, ...(prepared?{deadline:prepared.deadline}:{}) });
          if (data.byteLength !== p.size_bytes || hash(data) !== p.sha256) throw conflict();
          chunks.push(data);
        }
        const bytes = Buffer.concat(chunks);
        if (bytes.byteLength !== Number(u.size_bytes) || bytes.byteLength > maxFileBytes) throw conflict();
        const key = prepared?hostedUploadKey(s.tenantId,ws,id,uploadId,prepared.id,null):
          volumeObjectKey(s.tenantId,ws,id,uploadId,randomUUID());
        const previous = await entry(s, ws, id, u.path);
        await enqueue(s, ws, id, [...stored.map(p => p.object_key), ...(previous?.object_key ? [previous.object_key] : [])]);
        const put = await s3.putObject(key, bytes, { contentType: u.content_type ?? 'application/octet-stream', ...(prepared?{deadline:prepared.deadline}:{}) });
        if(prepared&&!await prepared.authorizePublication())throw new Refusal(403,'forbidden');
        const r = (await s.query<EntryRow>("INSERT INTO dados.volume_entries(tenant_id,workspace_id,volume_id,path,entry_kind,object_key,size_bytes,content_type,sha256,volume_revision) VALUES($1,$2,$3,$4,'file',$5,$6,$7,$8,$9) ON CONFLICT(tenant_id,workspace_id,volume_id,path) DO UPDATE SET object_key=excluded.object_key,size_bytes=excluded.size_bytes,content_type=excluded.content_type,sha256=excluded.sha256,volume_revision=excluded.volume_revision,revision=dados.volume_entries.revision+1,updated_at=clock_timestamp() RETURNING *", [s.tenantId, ws, id, u.path, key, bytes.byteLength, u.content_type, put.sha256, v.revision + 1])).rows[0]!;
        await s.query("UPDATE dados.volume_uploads SET state='completed',completed_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3", [s.tenantId, ws, uploadId]);
        await s.query('DELETE FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND upload_id=$3', [s.tenantId, ws, uploadId]);
        await touch(s, ws, id); await audit(s, i, ws, id, 'upload.complete', ctx);
        // No S3 deletion within transaction: rollback preserves all objects referenced previously.
        return entryDto(r);
      });
    },
    async abort(s: TenantSession, i: ResolvedIdentity, id: string, uploadId: string, ctx: Mutation) {
      const at = await locateForWrite(s, i, id, ctx);
      if (at instanceof Denied) return at;
      const { ws } = at;
      await lock(s, ws, id);
      const v = await fileRow(s, i, ws, id, ctx, true);
      if (v instanceof Denied) return v;
      const u = await upload(s, i, ws, id, uploadId);
      if (u instanceof Denied) return u;
      return receipt(s, i, 'upload.abort', { id, uploadId, revision: ctx.revision }, ctx, async () => {
        cas(u.revision, ctx.revision);
        if (u.state !== 'open') throw conflict();
        const r = await discardUpload(s,ws,id,uploadId);
        await touch(s, ws, id); await audit(s, i, ws, id, 'upload.abort', ctx);
        return uploadDto(s, r);
      });
    },
    /** Downtime cleaning of an upload already connected to SP by owner Apps. */
    async abortHostedUpload(s:TenantSession,actor:Principal,id:string,uploadId:string,attempt:HostedUploadAttempt|null,ctx:Context){
      if(actor.tenantId!==s.tenantId||actor.subjectKind!=='service'||!/^app-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(actor.subjectId))return false;
      const ws=actor.workspaceId;
      await lockNamespace(s,ws);
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`volume\n${s.tenantId}\n${ws}\n${id}`]);
      const u=(await s.query<UploadRow>(`SELECT * FROM dados.volume_uploads WHERE tenant_id=$1 AND workspace_id=$2
        AND volume_id=$3 AND upload_id=$4 AND created_by=$5 AND created_kind='service' FOR UPDATE`,
      [s.tenantId,ws,id,uploadId,actor.subjectId])).rows[0];
      if(!u)return false;
      const keys=attempt?[hostedUploadKey(s.tenantId,ws,id,uploadId,attempt.id,attempt.part)]:[];
      if(u.state==='open'){
        await discardUpload(s,ws,id,uploadId,keys);
        await record(s,{principal:actor,operation:'volume.upload.abort',resource:{kind:'volume',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{uploadId}});
      }else await enqueue(s,ws,id,keys);
      return true;
    },
    /** Post-COMMIT internal port. No keys return to client; failure keeps queue for retry. */
    async drainCleanup(s: TenantSession, workspace: string, id: string, allowed?:()=>Promise<boolean>): Promise<void> {
      const deadline = Date.now() + 2000;
      const rows = (await s.query<{ object_key: string }>('SELECT object_key FROM dados.volume_cleanup WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 ORDER BY created_at LIMIT 16 FOR UPDATE SKIP LOCKED', [s.tenantId, workspace, id])).rows;
      for (const r of rows) {
        if (Date.now() >= deadline) break;
        const referenced = await s.query('SELECT 1 FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND object_key=$3 UNION ALL SELECT 1 FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND object_key=$3 LIMIT 1', [s.tenantId, workspace, r.object_key]);
        if (referenced.rows.length) continue;
        if(allowed&&!await allowed())break;
        await s3.deleteObject(r.object_key, { deadline });
        await s.query('DELETE FROM dados.volume_cleanup WHERE tenant_id=$1 AND workspace_id=$2 AND object_key=$3', [s.tenantId, workspace, r.object_key]);
      }
    },
    async hasCleanup(s: TenantSession, workspace: string, id: string): Promise<boolean> {
      return (await s.query('SELECT 1 FROM dados.volume_cleanup WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 LIMIT 1', [s.tenantId, workspace, id])).rows.length > 0;
    },
    async *hostedUploadObjects() {
      for await(const object of s3.listObjects(hostedUploadPrefix)){
        const parsed=hostedUploadObject(object.key);
        if(parsed)yield parsed;
      }
    },
    async queueUnreferencedHostedObject(s:TenantSession,key:string){
      const object=hostedUploadObject(key);
      if(!object||object.tenant!==s.tenantId)return false;
      const {workspace,volumeId,uploadId}=object;
      await lockNamespace(s,workspace);
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`volume\n${s.tenantId}\n${workspace}\n${volumeId}`]);
      const upload=await s.query(`SELECT 1 FROM dados.volume_uploads WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3
        AND upload_id=$4 AND created_kind='service' AND starts_with(created_by,'app-')`,[s.tenantId,workspace,volumeId,uploadId]);
      if(!upload.rows.length)return false;
      const referenced=await s.query(`SELECT 1 FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND object_key=$4
        UNION ALL SELECT 1 FROM dados.volume_upload_parts WHERE tenant_id=$1 AND workspace_id=$2 AND object_key=$4 LIMIT 1`,
      [s.tenantId,workspace,volumeId,key]);
      if(referenced.rows.length)return false;
      await enqueue(s,workspace,volumeId,[key]);
      return true;
    },
    /** Next HL7 files by arrival review. Bytes are allowed again in readFile. */
    async listHl7Arrivals(s: TenantSession, i: ResolvedIdentity, id: string, path: string, after: { revision: number; path: string }, ctx: Context) {
      const f = await visible(s, i, id, ctx);
      if (f instanceof Denied) return f;
      const { ws } = f.at;
      if (path) {
        assertVolumePath(path);
        if ((await entry(s, ws, id, path))?.entry_kind !== 'directory') return hidden();
      }
      const prefix = path ? path + '/' : '';
      const rows = (await s.query<EntryRow>(
        `SELECT * FROM dados.volume_entries
         WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND entry_kind='file'
           AND starts_with(path,$4) AND strpos(substring(path FROM length($4)+1),'/')=0
           AND lower(right(path,4))='.hl7'
           AND (volume_revision,path)>($5,$6)
         ORDER BY volume_revision,path LIMIT 7`,
        [s.tenantId, ws, id, prefix, after.revision, after.path],
      )).rows;
      return rows.map(r => ({ path: r.path, revision: r.revision, arrival: r.volume_revision, sha256: r.sha256!, sizeBytes: Number(r.size_bytes) }));
    },
    async readFile(s: TenantSession, i: ResolvedIdentity, id: string, path: string, ctx: Context, deadline?:number) {
      assertVolumePath(path);
      const f = await visible(s, i, id, ctx);
      if (f instanceof Denied) return f;
      const { ws } = f.at;
      const e = await entry(s, ws, id, path);
      if (!e || e.entry_kind !== 'file' || !e.object_key) return hidden();
      const bytes = await s3.getObject(e.object_key, { maxBytes: maxFileBytes, ...(deadline===undefined?{}:{deadline}) });
      if (bytes.byteLength !== Number(e.size_bytes) || hash(bytes) !== e.sha256) throw new Refusal(503, 'dependency_unavailable');
      // After the bytes the origin and politics are reassessed: undone bond or revoked grant in the middle delivers nothing.
      const again = await visible(s, i, id, ctx);
      if (again instanceof Denied) return again;
      const currentEntry = await entry(s, ws, id, path);
      if (currentEntry?.object_key !== e.object_key) return hidden();
      await audit(s, i, ws, id, 'file.read', ctx);
      return { bytes, contentType: e.content_type ?? 'application/octet-stream', sha256: e.sha256!, revision: e.revision, volumeRevision:e.volume_revision };
    },
  };
}
