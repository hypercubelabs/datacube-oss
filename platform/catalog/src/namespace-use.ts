// USE CATALOG and USE SCHEMA, as in Datacube Catalog: prerequisites for those using a table by the name catalog.schema.table.
// Read a table asks USE CATALOG in the catalog, USE SCHEMA in the schema and SELECT in the table. With SELECT and without one of the two, the refusal is 403 and says which
// is missing ([INSUFFICIENT_PERMISSIONS], errorClass catalog); without SELECT, nothing changes (negade and nonexistent remain equal, 404).
// They count as use, in addition to the privilege itself: USE SCHEMA granted in the catalogue (valuable for all his schemes), SELECT or ALL PRIVILEGES in the
// catalog itself (they already read everything below before these privileges exist) and, where the binding of the catalog leaves
// use it in this workspace, be catalog or scheme owner or metastore administrator.
// It applies to people; service accounts (pipelines, jobs) follow only with dataset policy. With delegation, the person counts: the prerequisite is hers, and the
// reading itself remains the intersection of the person with the service.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { catalogBindingAccess, ownsPermissionTargetAt } from '@datacube/policy';
import { Denied } from './outcome.ts';
import { authorize, resourceRef, catalogWorkspace } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { isMetastoreAdmin } from './governed-tags.ts';
import { datasetContext } from './catalog-context.ts';
import { schemaResourceId } from './names.ts';

interface OwnerRow { owner_subject_id: string; owner_kind: 'human' | 'service' | 'group' | null }

const personOf = (identity: ResolvedIdentity): ResolvedIdentity => identity.delegate ? { ...identity, delegate: null } : identity;

async function owns(s: TenantSession, identity: ResolvedIdentity, workspaceId: string, row: OwnerRow | undefined): Promise<boolean> {
  return !!row && ownsPermissionTargetAt(s, identity, { ownerSubjectId: row.owner_subject_id, ownerKind: row.owner_kind ?? identity.principal.subjectKind, workspaceId });
}

/** Owner and administrator are only worth where the catalog can be used from this workspace: binding (isolated, read-only) is also valid for them. */
async function bound(s: TenantSession, identity: ResolvedIdentity, workspaceId: string, catalog: string): Promise<boolean> {
  return catalogBindingAccess(s, identity, { tenantId: s.tenantId, workspaceId, kind: 'catalog', id: catalog, version: 'current' }, 'read');
}

async function allowed(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, workspaceId: string, kind: 'catalog' | 'schema', id: string, operation: string, context: CatalogContext): Promise<boolean> {
  return !((await authorize(rt, s, identity, resourceRef(s, workspaceId, kind, id, 'v1'), operation, context)) instanceof Denied);
}

/** Can the person use the catalog (USE CATALOG, SELECT/ALL PRIVILEGES on it, owner or metastore administrator)? */
export async function canUseCatalog(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, workspaceId: string, catalog: string, context: CatalogContext): Promise<boolean> {
  const person = personOf(identity);
  const row = (await s.query<OwnerRow>('SELECT owner_subject_id, owner_kind FROM dados.catalogs WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3', [s.tenantId, workspaceId, catalog])).rows[0];
  if (!row) return false;
  if ((await isMetastoreAdmin(s, person) || await owns(s, person, workspaceId, row)) && await bound(s, person, workspaceId, catalog)) return true;
  return await allowed(rt, s, person, workspaceId, 'catalog', catalog, 'use_catalog', context) || await allowed(rt, s, person, workspaceId, 'catalog', catalog, 'read', context);
}

/** Can the person use the scheme (USE SCHEMA in it or in the catalog, SELECT/ALL PRIVILEGES in the scheme or catalogue, either owner of one of the two or administrator)? */
export async function canUseSchema(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, workspaceId: string, catalog: string, schema: string, context: CatalogContext): Promise<boolean> {
  const person = personOf(identity);
  const row = (await s.query<OwnerRow>('SELECT owner_subject_id, owner_kind FROM dados.schemas WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND schema_name = $4', [s.tenantId, workspaceId, catalog, schema])).rows[0];
  if (!row) return false;
  // A link derived from Share only covers schemas with shared assets, including in the fallback USE SCHEMA of the catalog.
  if(!await catalogBindingAccess(s,person,{tenantId:s.tenantId,workspaceId,kind:'schema',id:schemaResourceId(catalog,schema),version:'current'},'read'))return false;
  const parent = (await s.query<OwnerRow>('SELECT owner_subject_id, owner_kind FROM dados.catalogs WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3', [s.tenantId, workspaceId, catalog])).rows[0];
  if ((await isMetastoreAdmin(s, person) || await owns(s, person, workspaceId, row) || await owns(s, person, workspaceId, parent)) && await bound(s, person, workspaceId, catalog)) return true;
  const id = schemaResourceId(catalog, schema);
  // `read` in the scheme already includes the SELECT of the catalog (fundacao.item_policy_targets); USE SCHEMA in the catalog is checked here because the database inheritance does not take it.
  return await allowed(rt, s, person, workspaceId, 'schema', id, 'use_schema', context) || await allowed(rt, s, person, workspaceId, 'catalog', catalog, 'use_schema', context)
    || await allowed(rt, s, person, workspaceId, 'schema', id, 'read', context);
}

const insufficient = (privilege: 'USE CATALOG' | 'USE SCHEMA', securable: 'Catalog' | 'Schema', name: string): Denied =>
  new Denied(403, 'forbidden', [], { errorClass: 'catalog', message: `[INSUFFICIENT_PERMISSIONS] Insufficient privileges: User does not have ${privilege} on ${securable} '${name}'. SQLSTATE: 42501` });

/** The refusal of prerequisite (403 which says the privilege that is missing), to those who pass refusals of the catalogue without exchanging them for 404. */
export const isNamespaceUseRefusal = (denied: Denied): boolean =>
  denied.refusal.status === 403 && denied.refusal.extras?.errorClass === 'catalog' && (denied.refusal.extras?.message ?? '').startsWith('[INSUFFICIENT_PERMISSIONS]');

/** Name of the catalog that the person sees: the location, or the public when the catalogue is from another workspace. */
const displayCatalog = (identity: ResolvedIdentity, context: CatalogContext, catalog: string): string =>
  context.catalogScope && context.catalogScope.storageWorkspaceId !== identity.principal.workspaceId ? context.catalogScope.publicName : catalog;

/** Checks USE CATALOG and USE SCHEMA for the `catalog.schema` scheme (storage workspace names). null = you can use. */
export async function namespaceUseRefusal(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, name: { catalog: string; schema: string }, context: CatalogContext): Promise<Denied | null> {
  if (identity.principal.subjectKind !== 'human') return null;
  const workspaceId = catalogWorkspace(identity, context);
  const shown = displayCatalog(identity, context, name.catalog);
  if (!(await canUseCatalog(rt, s, identity, workspaceId, name.catalog, context))) return insufficient('USE CATALOG', 'Catalog', shown);
  if (!(await canUseSchema(rt, s, identity, workspaceId, name.catalog, name.schema, context))) return insufficient('USE SCHEMA', 'Schema', `${shown}.${name.schema}`);
  return null;
}

/** The same prerequisite for a dataset referred to by id (saved query): unnamed dataset in the catalog has no schema to use. */
export async function datasetNamespaceUse(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<Denied | null> {
  if (identity.principal.subjectKind !== 'human') return null;
  const resolved = await datasetContext(s, identity, datasetId, context);
  // Address that does not resolve: the dataset reads already answers for it.
  if (resolved instanceof Denied) return null;
  const name = (await s.query<{ catalog_name: string; schema_name: string }>('SELECT catalog_name, schema_name FROM dados.table_names WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3', [s.tenantId, catalogWorkspace(identity, resolved), datasetId])).rows[0];
  return name ? namespaceUseRefusal(rt, s, identity, { catalog: name.catalog_name, schema: name.schema_name }, resolved) : null;
}
