// Catalogs and schemas in Catalog Explorer's catalog.schema.table hierarchy (DAT-55).
// Use the server-resolved principal. Audit the decision and apply changes in the same tenant transaction.
// Creation requires create on the new catalog or schema name (`<catalog>.<schema>` for schemas).
// Read requires read or USE CATALOG/USE SCHEMA (namespace-use.ts). Hide inaccessible names from lists and return 404 on lookup.
// List names alphabetically as {items, nextCursor}. A cursor records position only. Recheck access on each page.
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { Catalog, CatalogPage, CatalogRequest, CatalogSchema, CatalogSchemaPage, CatalogSchemaRequest } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import { defaultCatalog, defaultSchema, schemaResourceId } from './names.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef, catalogWorkspace } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { validated } from './util.ts';
import { certificationsOf } from './certification.ts';
import { lockNamespace } from './namespace-lock.ts';
import { indexUpsert } from '@datacube/search';
import { findMemberships } from '@datacube/identity';
import { isMetastoreAdmin } from './governed-tags.ts';
import { canUseCatalog, canUseSchema } from './namespace-use.ts';
import { resolveExternalPath } from './external-paths.ts';
import {openSharingReadState} from '@datacube/policy';

export const defaultNamePageLimit = 50;
export const maxNamePageLimit = 200;

export function namePageLimit(limit: number | undefined): number {
  const value = limit ?? defaultNamePageLimit;
  if (!Number.isInteger(value) || value < 1 || value > maxNamePageLimit) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return value;
}

export const encodeNameCursor = (name: string): string => Buffer.from(JSON.stringify([name]), 'utf8').toString('base64url');

export function decodeNameCursor(cursor: string): string {
  const invalid = new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 1 || typeof parsed[0] !== 'string' || !/^[a-z0-9][a-z0-9_]{0,62}$/.test(parsed[0])) throw invalid;
    return parsed[0];
  } catch (error) {
    throw error instanceof Refusal ? error : invalid;
  }
}

/** Add a page of visible items in blocks after position (name). Same `collectPage` rule of the other lists, with position by name. */
export async function collectNamed<T>(limit: number, after: string | null, fetch: (after: string | null, size: number) => Promise<T[]>, nameOf: (row: T) => string, visible: (row: T) => Promise<boolean>): Promise<{ accepted: T[]; next: string | null }> {
  const accepted: T[] = [];
  let cursor = after;
  let exhausted = false;
  let consumed = true;
  for (let block = 0; block < 10 && accepted.length < limit && !exhausted; block += 1) {
    const rows = await fetch(cursor, limit);
    if (rows.length < limit) exhausted = true;
    consumed = true;
    for (const row of rows) {
      if (accepted.length >= limit) {
        consumed = false;
        break;
      }
      cursor = nameOf(row);
      if (await visible(row)) accepted.push(row);
    }
  }
  return { accepted, next: (!consumed || !exhausted) && cursor ? encodeNameCursor(cursor) : null };
}

interface CatalogRow { catalog_name: string; owner_subject_id: string; owner_kind?:'human'|'service'|'group'|null; created_at: Date; description: string | null; metadata_revision: number;workspace_id?:string;catalog_id?:string;public_name?:string;display_name?:string;isolation_mode?:'open'|'isolated';access?:'read_write'|'read_only'|null }
interface SchemaRow { catalog_name: string; schema_name: string; owner_subject_id: string; owner_kind?:'human'|'service'|'group'|null; created_at: Date; description: string | null; metadata_revision: number; namespace_generation:string; storage_root?: string | null }

const catalogRef = (session: TenantSession, workspaceId: string, name: string) => resourceRef(session, workspaceId, 'catalog', name, 'v1');
const schemaRef = (session: TenantSession, workspaceId: string, catalog: string, schema: string) => resourceRef(session, workspaceId, 'schema', schemaResourceId(catalog, schema), 'v1');

const toCatalog = (session: TenantSession, workspaceId: string, row: CatalogRow): Catalog =>
  assertValid<Catalog>('Catalog', { ref: catalogRef(session, workspaceId, row.catalog_name), name: row.display_name??row.catalog_name, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(), description: row.description, metadataRevision: row.metadata_revision,...(row.catalog_id?{catalogId:row.catalog_id,publicName:row.public_name,storageWorkspaceId:workspaceId,workspaceAccess:row.access??(row.isolation_mode==='open'?'read_write':'none')}:{}) });
const toSchema = (session: TenantSession, workspaceId: string, row: SchemaRow): CatalogSchema =>
  assertValid<CatalogSchema>('CatalogSchema', { ref: schemaRef(session, workspaceId, row.catalog_name, row.schema_name), catalog: row.catalog_name, name: row.schema_name, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(), description: row.description, metadataRevision: row.metadata_revision, ...(row.storage_root ? { storageRoot: row.storage_root } : {}) });

export async function loadCatalog(session: TenantSession, workspaceId: string, catalog: string): Promise<CatalogRow | null> {
  return (await session.query<CatalogRow>('SELECT catalog_name, owner_subject_id, owner_kind, created_at, description, metadata_revision FROM dados.catalogs WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3', [session.tenantId, workspaceId, catalog])).rows[0] ?? null;
}

export async function loadSchema(session: TenantSession, workspaceId: string, catalog: string, schema: string): Promise<SchemaRow | null> {
  return (await session.query<SchemaRow>('SELECT catalog_name, schema_name, owner_subject_id, owner_kind, created_at, description, metadata_revision,namespace_generation, storage_root FROM dados.schemas WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND schema_name = $4', [session.tenantId, workspaceId, catalog, schema])).rows[0] ?? null;
}

/** Internal door: Immutable identity and canonical container authorization. */
export async function schemaAccess(rt:Runtime,s:TenantSession,i:ResolvedIdentity,catalog:string,schema:string,operation:string,ctx:CatalogContext){
 const ws=catalogWorkspace(i,ctx),row=await loadSchema(s,ws,catalog,schema);if(!row)return hidden();
 const ref=schemaRef(s,ws,catalog,schema),decision=await authorize(rt,s,i,ref,operation,ctx);if(decision instanceof Denied)return decision;
 return {ref,generation:row.namespace_generation,ownerSubjectId:row.owner_subject_id,policyVersion:decision.policyVersion};
}

const nameConflict = (field: string): Refusal => new Refusal(409, 'revision_conflict', [{ field, reason: 'conflict' }]);

export async function listCatalogs(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<CatalogPage> {
  const workspaceId = catalogWorkspace(identity,context);
  const limit = namePageLimit(query.limit);
  const memberships=await findMemberships(session,identity.principal.subjectId);
  const admin=await isMetastoreAdmin(session,identity);
  // DAT-248 (proof of W01, ADR-28): `isolated` catalogue without link to the current workspace does not exist for those who are in it, nor does the
  // name (such as the Catalog Explorer of Datacube Catalog), the same rule as catalogBindingAllows, before the policy — it also applies to the
  // metastore administrator: it manages the links by the catalog's source workspace.
  const { accepted, next } = await collectNamed<CatalogRow>(
    limit, query.cursor === undefined ? null : decodeNameCursor(query.cursor),
    async (after, size) => (await session.query<CatalogRow>(
      `SELECT c.*,b.access,CASE WHEN c.workspace_id=$2 THEN c.catalog_name ELSE c.public_name END AS display_name
       FROM dados.catalogs c LEFT JOIN dados.catalog_workspace_bindings b ON b.tenant_id=c.tenant_id AND b.catalog_id=c.catalog_id AND b.consumer_workspace_id=$2
       WHERE c.tenant_id=$1 AND ($3::text IS NULL OR (CASE WHEN c.workspace_id=$2 THEN c.catalog_name ELSE c.public_name END)>$3)
         AND (c.isolation_mode='open' OR b.access IS NOT NULL OR EXISTS(
           SELECT 1 FROM dados.open_share_catalog_bindings sb WHERE sb.tenant_id=c.tenant_id AND sb.catalog_id=c.catalog_id AND sb.consumer_workspace_id=$2 AND sb.active))
       ORDER BY display_name LIMIT $4`,
      [session.tenantId, workspaceId, after, size])).rows,
    row => row.display_name!,
    async row => {
      if(!((await authorize(rt,session,identity,catalogRef(session,row.workspace_id!,row.catalog_name),'read',context)) instanceof Denied))return true;
      // USE CATALOG is enough to see the catalog in the tree (as in Datacube Catalog); what is inside follows the policy of each scheme and table.
      if(!((await authorize(rt,session,identity,catalogRef(session,row.workspace_id!,row.catalog_name),'use_catalog',context)) instanceof Denied))return true;
      const m=memberships.find(m=>m.workspaceId===row.workspace_id&&m.state==='active'&&m.subjectKind===identity.principal.subjectKind);
      return !identity.delegate&&(admin||!!m&&(row.owner_kind==='group'?m.groups.includes(row.owner_subject_id):row.owner_subject_id===identity.principal.subjectId&&(row.owner_kind??m.subjectKind)===identity.principal.subjectKind));
    },
  );
  const items:Catalog[]=[];
  for(const source of new Set(accepted.map(r=>r.workspace_id!))){
    const rows=accepted.filter(r=>r.workspace_id===source),certifications=await certificationsOf(session,source,'catalog',rows.map(r=>r.catalog_name));
    for(const row of rows){
      if(!row.access&&row.isolation_mode==='isolated'&&(await openSharingReadState(session,identity,source,{catalogId:row.catalog_id})).catalogs.has(row.catalog_id!))row.access='read_only';
      items.push({...toCatalog(session,source,row),certification:certifications.get(row.catalog_name)??null});
    }
  }
  items.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  return assertValid<CatalogPage>('CatalogPage', { items, nextCursor: next });
}

export async function createCatalog(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: CatalogContext): Promise<Catalog | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  await lockNamespace(session,workspaceId);
  const body = validated<CatalogRequest>('CatalogRequest', request, 'body');
  // `system` is the catalog of the Datacube (system.ai.gateway_usage) system tables: no user creates a catalog with that name.
  if (body.name === 'system') throw new Refusal(409, 'revision_conflict', [{ field: 'body.name', reason: 'conflict' }], { errorClass: 'catalog', message: 'The catalog name `system` is reserved for the Datacube system tables.' });
  const decision = await authorize(rt, session, identity, catalogRef(session, workspaceId, body.name), 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, body });
  const started = await beginIdempotent<Catalog>(session, principal.subjectId, 'catalog.catalog.create', idempotencyKey, payloadDigest);
  if (started.replay) return started.replay;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`catalog-name\n${session.tenantId}\n${body.name}`]);
  if (await loadCatalog(session, workspaceId, body.name)||body.name!=='workspace'&&(await session.query(`SELECT 1 FROM dados.catalogs WHERE tenant_id=$1 AND public_name=$2
    UNION ALL SELECT 1 FROM dados.catalog_aliases WHERE tenant_id=$1 AND alias=$2 LIMIT 1`,[session.tenantId,body.name])).rows.length) throw nameConflict('body.name');
  const { rows } = await session.query<CatalogRow>(
    'INSERT INTO dados.catalogs (tenant_id, workspace_id, catalog_name, owner_subject_id, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [session.tenantId, workspaceId, body.name, principal.subjectId, rt.now()]);
  await record(session, { principal, operation: 'catalog.catalog.create', resource: { kind: 'catalog', id: body.name, version: 'v1' }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { name: body.name } });
  const created = toCatalog(session, workspaceId, {...rows[0]!,access:'read_write'});
  await indexUpsert(session, { workspaceId, kind: 'catalog', id: created.name, version: `v${created.metadataRevision ?? 1}`, title: created.name, snippet: created.description ?? 'catalog', ownerSubjectId: created.ownerSubjectId, updatedAt: new Date(created.createdAt), sourceRevision: created.metadataRevision ?? 1, authorization: { revalidateCheck: 'catalog-namespace' } });
  await finishIdempotent(session, principal.subjectId, 'catalog.catalog.create', idempotencyKey, payloadDigest, created);
  return created;
}

export async function listSchemas(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, catalog: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<CatalogSchemaPage | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  const limit = namePageLimit(query.limit);
  const after = query.cursor === undefined ? null : decodeNameCursor(query.cursor);
  if (!(await loadCatalog(session, workspaceId, catalog))) return hidden();
  const parent = await authorize(rt, session, identity, catalogRef(session, workspaceId, catalog), 'read', context);
  if (parent instanceof Denied && !(await canUseCatalog(rt, session, identity, workspaceId, catalog, context))) return parent;
  const { accepted, next } = await collectNamed<SchemaRow>(
    limit, after,
    async (cursor, size) => (await session.query<SchemaRow>(
      'SELECT catalog_name, schema_name, owner_subject_id, owner_kind, created_at, description, metadata_revision, storage_root FROM dados.schemas WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND ($4::text IS NULL OR schema_name > $4) ORDER BY schema_name LIMIT $5',
      [session.tenantId, workspaceId, catalog, cursor, size])).rows,
    row => row.schema_name,
    // Scheme appears for those who read it or can use it (USE SCHEMA in it or in the catalog).
    async row => !((await authorize(rt, session, identity, schemaRef(session, workspaceId, row.catalog_name, row.schema_name), 'read', context)) instanceof Denied)
      || await canUseSchema(rt, session, identity, workspaceId, row.catalog_name, row.schema_name, context),
  );
  const certifications=await certificationsOf(session,workspaceId,'schema',accepted.map(row=>schemaResourceId(catalog,row.schema_name)));
  return assertValid<CatalogSchemaPage>('CatalogSchemaPage', { items: accepted.map(row => ({...toSchema(session, workspaceId, row),certification:certifications.get(schemaResourceId(catalog,row.schema_name))??null})), nextCursor: next });
}

export async function createSchema(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, catalog: string, request: unknown, idempotencyKey: string, context: CatalogContext): Promise<CatalogSchema | Denied> {
  const { principal } = identity;
  const workspaceId = catalogWorkspace(identity,context);
  await lockNamespace(session,workspaceId);
  const body = validated<CatalogSchemaRequest>('CatalogSchemaRequest', request, 'body');
  const parent = await loadCatalog(session, workspaceId, catalog);
  if (!parent) return hidden();
  const decision = await authorize(rt, session, identity, schemaRef(session, workspaceId, catalog, body.name), 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  if (body.name === 'information_schema') throw new Refusal(400, 'invalid_schema', [{ field: 'body.name', reason: 'invalid' }], { message: 'information_schema é um nome reservado.' });
  const payloadDigest = digest({ workspaceId, catalog, body,...(workspaceId!==principal.workspaceId?{consumerWorkspaceId:principal.workspaceId}:{}) });
  const started = await beginIdempotent<CatalogSchema>(session, principal.subjectId, 'catalog.schema.create', idempotencyKey, payloadDigest);
  if (started.replay) return started.replay;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`catalog-name\n${session.tenantId}\n${workspaceId}\n${catalog}.${body.name}`]);
  if (await loadSchema(session, workspaceId, catalog, body.name)) throw nameConflict('body.name');
  // CAT-19: managed location below an external location where the person has `use` (the reference CREATE MANAGED STORAGE).
  const storage = body.storageRoot != null ? await resolveExternalPath(session, identity, workspaceId, body.storageRoot, 'managed', 'body.storageRoot', context, rt.policy) : null;
  if (storage instanceof Denied) return storage;
  const { rows } = await session.query<SchemaRow>(
    'INSERT INTO dados.schemas (tenant_id, workspace_id, catalog_name, schema_name, owner_subject_id, created_at, description, storage_root, storage_location_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING catalog_name, schema_name, owner_subject_id, created_at, description, metadata_revision, storage_root',
    [session.tenantId, workspaceId, catalog, body.name, principal.subjectId, rt.now(), body.comment ?? null, storage?.url ?? null, storage?.locationId ?? null]);
  await record(session, { principal, operation: 'catalog.schema.create', resource: { kind: 'schema', id: schemaResourceId(catalog, body.name), version: 'v1' }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { catalog, name: body.name, ...(storage ? { storageRoot: storage.url, externalLocation: storage.locationId } : {}) } });
  const created = toSchema(session, workspaceId, rows[0]!);
  await indexUpsert(session, { workspaceId, kind: 'schema', id: `${created.catalog}.${created.name}`, version: `v${created.metadataRevision ?? 1}`, title: created.name, snippet: created.description ?? 'schema', ownerSubjectId: created.ownerSubjectId, path: created.catalog, updatedAt: new Date(created.createdAt), sourceRevision: created.metadataRevision ?? 1, authorization: { revalidateCheck: 'catalog-namespace' } });
  await finishIdempotent(session, principal.subjectId, 'catalog.schema.create', idempotencyKey, payloadDigest, created);
  return created;
}

/**
 * * Ensures the `workspace` catalog and the `default` schema in workspace (the installation is born with them). Impotent, without policy (trust code: bootstrap and creating a connector without
 * explicit destination), with track only when it creates. `actor` is the one who says he's an owner.
 */
export async function ensureDefaultNamespaces(session: TenantSession, workspaceId: string, actor: { principal: ResolvedIdentity['principal']; requestId: string }, now: Date = new Date()): Promise<{ catalogCreated: boolean; schemaCreated: boolean }> {
  await lockNamespace(session,workspaceId);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`catalog-name\n${session.tenantId}\n${workspaceId}\n${defaultCatalog}.${defaultSchema}`]);
  const owner = actor.principal.subjectId;
  const catalog = await session.query('INSERT INTO dados.catalogs (tenant_id, workspace_id, catalog_name, owner_subject_id, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [session.tenantId, workspaceId, defaultCatalog, owner, now]);
  const schema = await session.query('INSERT INTO dados.schemas (tenant_id, workspace_id, catalog_name, schema_name, owner_subject_id, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING', [session.tenantId, workspaceId, defaultCatalog, defaultSchema, owner, now]);
  const base = { principal: actor.principal, decision: 'allowed' as const, policyVersion: 'none', requestId: actor.requestId };
  if (catalog.rowCount) await record(session, { ...base, operation: 'catalog.catalog.create', resource: { kind: 'catalog', id: defaultCatalog, version: 'v1' }, payload: { name: defaultCatalog, default: true } });
  if (schema.rowCount) await record(session, { ...base, operation: 'catalog.schema.create', resource: { kind: 'schema', id: schemaResourceId(defaultCatalog, defaultSchema), version: 'v1' }, payload: { catalog: defaultCatalog, name: defaultSchema, default: true } });
  // The catalog and the standard scheme enter the search as those created by the API (before only the index reconstruction put them there, and the search could not find `default`).
  // Impotent: the current line is reindexed with the revision itself.
  const catalogRow = (await session.query<{ owner_subject_id: string; created_at: Date; description: string | null; metadata_revision: number }>('SELECT owner_subject_id, created_at, description, metadata_revision FROM dados.catalogs WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3', [session.tenantId, workspaceId, defaultCatalog])).rows[0];
  if (catalogRow) await indexUpsert(session, { workspaceId, kind: 'catalog', id: defaultCatalog, version: `v${catalogRow.metadata_revision}`, title: defaultCatalog, snippet: catalogRow.description ?? 'catalog', ownerSubjectId: catalogRow.owner_subject_id, path: '/', updatedAt: catalogRow.created_at, sourceRevision: catalogRow.metadata_revision, authorization: { revalidateCheck: 'catalog-namespace' } });
  const schemaRow = (await session.query<{ owner_subject_id: string; created_at: Date; description: string | null; metadata_revision: number }>('SELECT owner_subject_id, created_at, description, metadata_revision FROM dados.schemas WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND schema_name = $4', [session.tenantId, workspaceId, defaultCatalog, defaultSchema])).rows[0];
  if (schemaRow) await indexUpsert(session, { workspaceId, kind: 'schema', id: schemaResourceId(defaultCatalog, defaultSchema), version: `v${schemaRow.metadata_revision}`, title: defaultSchema, snippet: schemaRow.description ?? 'schema', ownerSubjectId: schemaRow.owner_subject_id, path: defaultCatalog, updatedAt: schemaRow.created_at, sourceRevision: schemaRow.metadata_revision, authorization: { revalidateCheck: 'catalog-namespace' } });
  return { catalogCreated: (catalog.rowCount ?? 0) > 0, schemaCreated: (schema.rowCount ?? 0) > 0 };
}

/** Short name and catalog path or scheme for Recents: pathless catalog; `default` schema with `workspace`. Current `read` policy; denied and nonexistent respond equal. */
export async function describeNamespace(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, kind: 'catalog' | 'schema', id: string, context: CatalogContext): Promise<{ name: string; path: string | null } | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  if (kind === 'catalog') {
    if (!(await loadCatalog(session, workspaceId, id))) return hidden();
    const decision = await authorize(rt, session, identity, catalogRef(session, workspaceId, id), 'read', context);
    return decision instanceof Denied && !(await canUseCatalog(rt, session, identity, workspaceId, id, context)) ? decision : { name: id, path: null };
  }
  const [catalog, schema, ...rest] = id.split('.');
  if (!catalog || !schema || rest.length || !(await loadSchema(session, workspaceId, catalog, schema))) return hidden();
  const decision = await authorize(rt, session, identity, schemaRef(session, workspaceId, catalog, schema), 'read', context);
  return decision instanceof Denied && !(await canUseCatalog(rt, session, identity, workspaceId, catalog, context) && await canUseSchema(rt, session, identity, workspaceId, catalog, schema, context)) ? decision : { name: schema, path: catalog };
}
