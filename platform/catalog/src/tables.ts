// Catalog tables (DAT-55). Map each tabular dataset to one unique catalog.schema.table name in dados.table_names.
// Datasets remain in fundacao.assets and dados.datasets. Use the same read, column and row filter policies as datasetAccess.
// List only published tables, excluding names reserved by connectors before upload. Treat denied and missing tables identically.
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import { record } from '@datacube/audit';
import { Refusal, assertValid } from '@datacube/contracts-ts';
import type { LogicalColumn, TableDetail, TablePage, TableSummary } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { extendCatalogOwnershipColumns,preserveTableGovernance } from './ownership.ts';
import { certificationsOf } from './certification.ts';
import { datasetAccess } from './access.ts';
import { loadAsset } from './assets.ts';
import type { DatasetAccess } from './access.ts';
import { datasetRef, runRef, snapshotRefOf } from './model.ts';
import type { DatasetRow } from './model.ts';
import { datasetColumns } from './model.ts';
import { defaultCatalog, defaultSchema, normalizeTableName, schemaResourceId, uniqueTableName } from './names.ts';
import { collectNamed, decodeNameCursor, loadSchema, namePageLimit } from './namespaces.ts';
import { Denied, hidden } from './outcome.ts';
import { droppedTableRefusalByName } from './dropped-tables.ts';
import { authorize, resourceRef, catalogWorkspace } from './runtime.ts';
import { decideSnapshotWrite } from '@datacube/policy';
import type { CatalogContext, Runtime } from './runtime.ts';
import { indexRemove, indexUpsert } from '@datacube/search';
import { datasetContext } from './catalog-context.ts';
import { canUseCatalog, canUseSchema, namespaceUseRefusal } from './namespace-use.ts';
import { touchTableMetadata } from './table-details.ts';
import { PublisherUnavailable } from './publisher.ts';

export interface TableName { catalog: string; schema: string; table: string }

interface NameRow { catalog_name: string; schema_name: string; table_name: string; dataset_id: string }

const liveAsset = `EXISTS (SELECT 1 FROM fundacao.assets a WHERE a.tenant_id = t.tenant_id AND a.workspace_id = t.workspace_id AND a.asset_id = t.dataset_id AND a.kind = 'dataset' AND a.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = a.tenant_id AND l.workspace_id = a.workspace_id AND l.resource_kind = a.kind AND l.resource_id = a.asset_id))`;

/** The dataset that has this name, or null. */
export async function datasetOfTable(session: TenantSession, workspaceId: string, name: TableName): Promise<string | null> {
  const { rows } = await session.query<{ dataset_id: string }>(
    'SELECT dataset_id FROM dados.table_names t WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND schema_name = $4 AND table_name = $5', [session.tenantId, workspaceId, name.catalog, name.schema, name.table]);
  return rows[0]?.dataset_id ?? null;
}

/** The name of the dataset, or null (dataset without name, such as those created before the catalog and still without bootstrap). */
export async function tableOfDataset(session: TenantSession, workspaceId: string, datasetId: string): Promise<TableName | null> {
  const { rows } = await session.query<NameRow>(
    'SELECT catalog_name, schema_name, table_name, dataset_id FROM dados.table_names WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3', [session.tenantId, workspaceId, datasetId]);
  return rows[0] ? { catalog: rows[0].catalog_name, schema: rows[0].schema_name, table: rows[0].table_name } : null;
}

const nameConflict = (): Refusal => new Refusal(409, 'revision_conflict', [{ field: 'body.destination.table', reason: 'conflict' }]);

/** Reserves the name for the dataset. Name already used is 409; nonexistent scheme is 404. Trust code (intake) in the transaction of the dataset maker. */
export async function registerTable(session: TenantSession, workspaceId: string, input: TableName & { datasetId: string; createdBy: string; now: Date; ownershipActor?:ResolvedIdentity['principal'];requestId?:string }): Promise<void> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${workspaceId}`]);
  if (!(await loadSchema(session, workspaceId, input.catalog, input.schema))) throw new Refusal(404, 'not_found', [{ field: 'body.destination', reason: 'invalid' }]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`table-name\n${session.tenantId}\n${workspaceId}\n${input.catalog}.${input.schema}.${input.table}`]);
  if (await datasetOfTable(session, workspaceId, input)) throw nameConflict();
  await session.query(
    'INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [session.tenantId, workspaceId, input.catalog, input.schema, input.table, input.datasetId, input.createdBy, input.now]);
  if(input.ownershipActor)await extendCatalogOwnershipColumns(session,workspaceId,input.datasetId,input.ownershipActor,{requestId:input.requestId??'catalog-register-ownership'});
  const asset = await loadAsset(session, workspaceId, input.datasetId);
  if (asset) await indexUpsert(session, { workspaceId, kind: 'table', id: `${input.catalog}.${input.schema}.${input.table}`, version: `r${asset.revision}`, title: input.table, snippet: 'table', ownerSubjectId: asset.owner_subject_id, path: `${input.catalog}.${input.schema}`, updatedAt: asset.updated_at, sourceRevision: asset.revision, authorization: { revalidateCheck: 'catalog-table' } });
}

/** The name goes on to point to the new dataset (new version of schema by ingestion). Without name in the old dataset, it does nothing. */
export async function moveTable(session: TenantSession, workspaceId: string, fromDatasetId: string, toDatasetId: string, ownership:{actor:ResolvedIdentity['principal'];requestId:string;now?:Date}): Promise<boolean> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${workspaceId}`]);
  if(fromDatasetId===toDatasetId)return false;
  const previous = await tableOfDataset(session, workspaceId, fromDatasetId);
  if(!previous)return false;
  if(await tableOfDataset(session,workspaceId,toDatasetId))throw nameConflict();
  await preserveTableGovernance(session,workspaceId,fromDatasetId,toDatasetId,ownership);
  await session.query('UPDATE dados.datasets SET superseded_by=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[session.tenantId,workspaceId,fromDatasetId,toDatasetId]);
  const result = await session.query('UPDATE dados.table_names SET dataset_id = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3', [session.tenantId, workspaceId, fromDatasetId, toDatasetId]);
  await touchTableMetadata(session,workspaceId,toDatasetId,ownership.actor.subjectId,ownership.now??new Date());
  if (previous && (result.rowCount ?? 0) > 0) {
    // new_version keeps the table and its tags, including values. Recreation after DROP does not pass here.
    await session.query(`INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by,updated_at)
      SELECT tenant_id,workspace_id,resource_kind,
        CASE WHEN resource_kind='dataset' THEN $4 ELSE $4||substring(resource_id FROM length($3)+1) END,
        section,value,revision,updated_by,updated_at
      FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND section='tags'
        AND ((resource_kind='dataset' AND resource_id=$3) OR (resource_kind='column' AND starts_with(resource_id,$3||'#')
          AND EXISTS(SELECT 1 FROM dados.datasets d CROSS JOIN LATERAL jsonb_array_elements(d.schema_def->'columns') c
            WHERE d.tenant_id=$1 AND d.workspace_id=$2 AND d.dataset_id=$4 AND c->>'name'=split_part(resource_id,'#',2))))
      ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET value=EXCLUDED.value,
        revision=greatest(fundacao.object_metadata.revision,EXCLUDED.revision)+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,[session.tenantId,workspaceId,fromDatasetId,toDatasetId]);
    // Also, the absence of tags in origin is authoritative: a temporary does not reclassify the table.
    await session.query(`WITH missing(resource_kind,resource_id) AS (
      SELECT 'dataset'::text,$4::text WHERE NOT EXISTS(SELECT 1 FROM fundacao.object_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 AND section='tags')
      UNION ALL SELECT 'column',m.resource_id FROM fundacao.object_metadata m
        WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.resource_kind='column' AND m.section='tags' AND starts_with(m.resource_id,$4||'#')
          AND EXISTS(SELECT 1 FROM dados.datasets d CROSS JOIN LATERAL jsonb_array_elements(d.schema_def->'columns') col WHERE d.tenant_id=$1 AND d.workspace_id=$2 AND d.dataset_id=$3 AND col->>'name'=split_part(m.resource_id,'#',2))
          AND NOT EXISTS(SELECT 1 FROM fundacao.object_metadata old WHERE old.tenant_id=$1 AND old.workspace_id=$2 AND old.resource_kind='column' AND old.resource_id=$3||'#'||split_part(m.resource_id,'#',2) AND old.section='tags')
    ) INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by)
      SELECT $1,$2,resource_kind,resource_id,'tags',jsonb_build_object('tags','[]'::jsonb),2,$5 FROM missing
      ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET value=EXCLUDED.value,revision=fundacao.object_metadata.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,[session.tenantId,workspaceId,fromDatasetId,toDatasetId,ownership.actor.subjectId]);
    await indexRemove(session, { workspaceId, kind: 'table', id: `${previous.catalog}.${previous.schema}.${previous.table}` });
    if(ownership)await extendCatalogOwnershipColumns(session,workspaceId,toDatasetId,ownership.actor,ownership);
    const asset = await loadAsset(session, workspaceId, toDatasetId);
    if (asset) await indexUpsert(session, { workspaceId, kind: 'table', id: `${previous.catalog}.${previous.schema}.${previous.table}`, version: `r${asset.revision}`, title: previous.table, snippet: 'table', ownerSubjectId: asset.owner_subject_id, path: `${previous.catalog}.${previous.schema}`, updatedAt: asset.updated_at, sourceRevision: asset.revision, authorization: { revalidateCheck: 'catalog-table' } });
  }
  return (result.rowCount ?? 0) > 0;
}

// Foreign table (DAT-248, CON-05): dataset without published version; the list shows revision 1 and dateset creation date, with tableType `foreign`.
interface SummaryRow extends NameRow { owner_subject_id: string; version_no: number | null; committed_at: Date | null; asset_created_at: Date; foreign: boolean }

const toSummary = (session: TenantSession, workspaceId: string, row: SummaryRow): TableSummary => assertValid<TableSummary>('TableSummary', {
  catalog: row.catalog_name, schema: row.schema_name, name: row.table_name, dataset: datasetRef(session, workspaceId, { dataset_id: row.dataset_id, version_no: row.version_no ?? 1 }),
  version: row.version_no ?? 1, ownerSubjectId: row.owner_subject_id, updatedAt: (row.committed_at ?? row.asset_created_at).toISOString(), ...(row.foreign ? { tableType: 'foreign' as const } : {}),
});

export async function listTables(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, catalog: string, schema: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<TablePage | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  const limit = namePageLimit(query.limit);
  const after = query.cursor === undefined ? null : decodeNameCursor(query.cursor);
  if (!(await loadSchema(session, workspaceId, catalog, schema))) return hidden();
  const parent = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'schema', schemaResourceId(catalog, schema), 'v1'), 'read', context);
  // USE CATALOG + USE SCHEMA also open the list; each table keeps appearing only for those who read it.
  if (parent instanceof Denied && !(await canUseCatalog(rt, session, identity, workspaceId, catalog, context) && await canUseSchema(rt, session, identity, workspaceId, catalog, schema, context))) return parent;
  // Other workspace (DAT-248 6a): fundacao.assets and deletion_ledger are from the ORIGEM (RLS by workspace) workspace; reading is only
  // the list of names, and each table still goes through the policy below.
  const { accepted, next } = await collectNamed<SummaryRow>(
    limit, after,
    async (cursor, size) => (await withWorkspaceScope(session, workspaceId, () => session.query<SummaryRow>(
      `SELECT t.catalog_name, t.schema_name, t.table_name, t.dataset_id, a.owner_subject_id, h.version_no, h.committed_at, a.created_at AS asset_created_at, (ft.table_name IS NOT NULL OR st.table_name IS NOT NULL) AS foreign
         FROM dados.table_names t
         JOIN fundacao.assets a ON a.tenant_id = t.tenant_id AND a.workspace_id = t.workspace_id AND a.asset_id = t.dataset_id
         LEFT JOIN LATERAL (SELECT version_no, committed_at FROM dados.datasets d WHERE d.tenant_id = t.tenant_id AND d.workspace_id = t.workspace_id AND d.dataset_id = t.dataset_id ORDER BY version_no DESC LIMIT 1) h ON true
         LEFT JOIN dados.foreign_tables ft ON ft.tenant_id = t.tenant_id AND ft.workspace_id = t.workspace_id AND ft.dataset_id = t.dataset_id
         LEFT JOIN dados.open_sharing_tables st ON st.tenant_id = t.tenant_id AND st.workspace_id = t.workspace_id AND st.dataset_id = t.dataset_id
        WHERE t.tenant_id = $1 AND t.workspace_id = $2 AND t.catalog_name = $3 AND t.schema_name = $4 AND ($5::text IS NULL OR t.table_name > $5) AND ${liveAsset}
          AND (h.version_no IS NOT NULL OR ft.table_name IS NOT NULL OR st.table_name IS NOT NULL)
        ORDER BY t.table_name LIMIT $6`,
      [session.tenantId, workspaceId, catalog, schema, cursor, size]))).rows,
    row => row.table_name,
    async row => !((await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', row.dataset_id), 'read', context)) instanceof Denied),
  );
  const certifications=await certificationsOf(session,workspaceId,'dataset',accepted.map(row=>row.dataset_id));
  return assertValid<TablePage>('TablePage', { items: accepted.map(row => ({...toSummary(session, workspaceId, row),certification:certifications.get(row.dataset_id)??null})), nextCursor: next });
}

/** Reading access to the table dataset (policy, columns, line filter, current snapshot), or Denied (404 equal to denied and nonexistent). */
export async function tableAccess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<{ datasetId: string; access: DatasetAccess } | Denied> {
  const datasetId = await datasetOfTable(session, catalogWorkspace(identity,context), name);
  if (!datasetId) return (await droppedTableRefusalByName(session, catalogWorkspace(identity,context), name, identity.principal.subjectId)) ?? hidden();
  const access = await datasetAccess(rt, session, identity, datasetId, context);
  if (access instanceof Denied) return access;
  // Those who read by name also need USE CATALOG and USE SCHEMA (namespace-use.ts); without SELECT the above refusal remains the same.
  const use = await namespaceUseRefusal(rt, session, identity, name, context);
  return use ?? { datasetId, access };
}

export async function getTable(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext): Promise<TableDetail | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  const found = await tableAccess(rt, session, identity, name, {...context,metadataOnly:true});
  if (found instanceof Denied) return found;
  const { datasetId, access } = found;
  let projection=access;
  const head = (await session.query<DatasetRow>(`SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1`, [session.tenantId, workspaceId, datasetId])).rows[0];
  if (!head) return hidden();
  const logical = (await session.query<{table_id:string;created_by:string;created_at:Date;metadata_updated_by:string|null;metadata_updated_at:Date|null;metadata_revision:number;has_column_edits:boolean}>(`SELECT table_id,created_by,created_at,metadata_updated_by,metadata_updated_at,metadata_revision,EXISTS(SELECT 1 FROM dados.table_column_metadata c WHERE c.tenant_id=t.tenant_id AND c.workspace_id=t.workspace_id AND c.catalog_name=t.catalog_name AND c.schema_name=t.schema_name AND c.table_name=t.table_name) AS has_column_edits FROM dados.table_names t WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3`,[session.tenantId,workspaceId,datasetId])).rows[0];
  if(!logical)return hidden();
  const metadataNewer=logical.metadata_updated_at!==null&&logical.metadata_updated_at>=head.committed_at;
  let physical:{storageLocation:string;properties:Record<string,string>}|null=null;
  if(context.includeStorageDetails&&rt.tableDetails){
    try {
      physical=await rt.tableDetails.describe(snapshotRefOf(session,workspaceId,head));
    } catch (error) {
      // The availability of the logical catalogue does not depend on the physical provider.
      if (!(error instanceof PublisherUnavailable)) throw error;
    }
    // Repeal and exchange of generation during external consultation do not release old metadata.
    const current=await tableAccess(rt,session,identity,name,{...context,metadataOnly:true});
    if(current instanceof Denied||current.datasetId!==datasetId)return hidden();
    if(current.access.decision.policyVersion!==access.decision.policyVersion)return hidden();
    projection=current.access;
    if(current.access.snapshot.snapshotId!==head.snapshot_id)throw new Refusal(409,'revision_conflict');
  }
  const allowed = new Set(projection.decision.allowedColumns);
  // Table connector deduplication key: coluna-chave is never unencumberable (the connector validation already requires), and the returned schema reflects this.
  const dedupeKeys = await dedupeKeysOfDataset(session, workspaceId, datasetId);
  const columns: LogicalColumn[] = head.schema_def.columns.filter(column => allowed.has(column.name)).map(column => (dedupeKeys.includes(column.name) && column.nullable ? { ...column, nullable: false } : column));
  return assertValid<TableDetail>('TableDetail', {
    catalog: name.catalog, schema: name.schema, name: name.table, dataset: datasetRef(session, workspaceId, head), version: head.version_no, columns, schemaVersion: head.schema_def.schemaVersion,
    format: head.format, classification: head.classification, quality: head.quality, ownerSubjectId: (await loadAsset(session,workspaceId,found.datasetId))?.owner_subject_id??head.owner_subject_id,
    tableId:logical.table_id,createdBy:logical.created_by,createdAt:logical.created_at.toISOString(),
    updatedBy:logical.metadata_updated_at===null&&(logical.metadata_revision>1||logical.has_column_edits)?null:metadataNewer?logical.metadata_updated_by:head.committed_by,updatedAt:(metadataNewer?logical.metadata_updated_at!:head.committed_at).toISOString(),
    ...(context.includeStorageDetails?{storageLocation:physical?.storageLocation??null,properties:physical?.properties??null,physicalMetadataStatus:physical?'available':'unavailable'}:{}),
    snapshot: snapshotRefOf(session, workspaceId, head), producerRun: runRef(session, head.producer_workspace_id??workspaceId, head.producer_run_id),
    dedupeKeys: dedupeKeys.filter(key => allowed.has(key)),
  });
}

/** The table dataset with an authorized operation on it (e.g. `write` to add lines). Denied and nonexistent respond equal. */
export async function tableDataset(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, operation: string, context: CatalogContext): Promise<{ datasetId: string; schemaVersion: string | null } | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  const datasetId = await datasetOfTable(session, workspaceId, name);
  if (!datasetId) return hidden();
  const resource = resourceRef(session, workspaceId, 'dataset', datasetId);
  if (operation === 'replace_snapshot') {
    const decision = await decideSnapshotWrite(session, identity, resource, operation, context, { ...rt.policy, now: rt.now });
    if (!decision.allow) return hidden();
  } else {
    const decision = await authorize(rt, session, identity, resource, operation, context);
    if (decision instanceof Denied) return decision;
  }
  const head = (await session.query<{ schema_def: DatasetRow['schema_def'] }>('SELECT schema_def FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1', [session.tenantId, workspaceId, datasetId])).rows[0];
  return { datasetId, schemaVersion: head?.schema_def.schemaVersion ?? null };
}

/**
 * * Gives the name `workspace.default.<nome normalizado>` to nameless datasets (installations created before the catalog). The name comes from the connector pointing to the dataset
 * (the first connector) or the name of the asset; collision wins suffix `_2`, `_3`. Impotent, nothing is erased. Trust code (bootstrap), with path by named dataset.
 */
export async function backfillTableNames(session: TenantSession, workspaceId: string, actor: { principal: ResolvedIdentity['principal']; requestId: string }, defaults: { catalog: string; schema: string } = { catalog: defaultCatalog, schema: defaultSchema }, now: Date = new Date()): Promise<string[]> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`table-name-backfill\n${session.tenantId}\n${workspaceId}`]);
  const repaired = await repairBackfilledNames(session, workspaceId, actor);
  const { rows } = await session.query<{ asset_id: string; asset_name: string; owner_subject_id: string; connector_name: string | null }>(
    `SELECT a.asset_id, a.name AS asset_name, a.owner_subject_id,
            (SELECT c.name FROM dados.connectors c WHERE c.tenant_id = a.tenant_id AND c.workspace_id = a.workspace_id AND c.dataset_id = a.asset_id ORDER BY c.created_at LIMIT 1) AS connector_name
       FROM fundacao.assets a
      WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.kind = 'dataset' AND a.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = a.tenant_id AND l.workspace_id = a.workspace_id AND l.resource_kind = a.kind AND l.resource_id = a.asset_id)
        AND NOT EXISTS (SELECT 1 FROM dados.table_names t WHERE t.tenant_id = a.tenant_id AND t.workspace_id = a.workspace_id AND t.dataset_id = a.asset_id)
      ORDER BY NOT EXISTS (SELECT 1 FROM dados.datasets d WHERE d.tenant_id = a.tenant_id AND d.workspace_id = a.workspace_id AND d.dataset_id = a.asset_id),
               (SELECT c.name FROM dados.connectors c WHERE c.tenant_id = a.tenant_id AND c.workspace_id = a.workspace_id AND c.dataset_id = a.asset_id LIMIT 1) IS NULL, a.created_at, a.asset_id`,
    [session.tenantId, workspaceId]);
  if (rows.length === 0) return repaired;
  const taken = new Set((await session.query<{ table_name: string }>('SELECT table_name FROM dados.table_names WHERE tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND schema_name = $4', [session.tenantId, workspaceId, defaults.catalog, defaults.schema])).rows.map(row => row.table_name));
  const named: string[] = [];
  for (const row of rows) {
    const table = uniqueTableName(normalizeTableName(row.connector_name ?? row.asset_name), taken);
    taken.add(table);
    await session.query(
      'INSERT INTO dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name, dataset_id, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [session.tenantId, workspaceId, defaults.catalog, defaults.schema, table, row.asset_id, row.owner_subject_id, now]);
    await record(session, { principal: actor.principal, operation: 'catalog.table.name', resource: { kind: 'dataset', id: row.asset_id, version: 'current' }, decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { catalog: defaults.catalog, schema: defaults.schema, table, backfill: true } });
    named.push(row.asset_id);
  }
  return [...named, ...repaired];
}

/**
 * * Idempotent repair of names given by backfill: published dataset that stayed with `<base>_N` while a dataset without published version, also named by backfill, secure `<base>` name swap
 * with it (published gets the base name). The origin comes from the track: only the backfill records `catalog.table.name`; name chosen by the person (explicit destination) never has this mark and
 * never changes. Each change is audited in both datasets. Returns published datasets that have earned the base name.
 */
async function repairBackfilledNames(session: TenantSession, workspaceId: string, actor: { principal: ResolvedIdentity['principal']; requestId: string }): Promise<string[]> {
  const fixed: string[] = [];
  for (let guard = 0; guard < 1000; guard += 1) {
    const { rows } = await session.query<{ cat: string; sch: string; published_name: string; published_id: string; base_name: string; holder_id: string }>(
      `SELECT p.catalog_name AS cat, p.schema_name AS sch, p.table_name AS published_name, p.dataset_id AS published_id, b.table_name AS base_name, b.dataset_id AS holder_id
         FROM dados.table_names p
         JOIN dados.table_names b ON b.tenant_id = p.tenant_id AND b.workspace_id = p.workspace_id AND b.catalog_name = p.catalog_name AND b.schema_name = p.schema_name
          AND p.table_name ~ '^.+_[0-9]+$' AND b.table_name = regexp_replace(p.table_name, '_[0-9]+$', '')
        WHERE p.tenant_id = $1 AND p.workspace_id = $2
          AND EXISTS (SELECT 1 FROM dados.datasets d WHERE d.tenant_id = p.tenant_id AND d.workspace_id = p.workspace_id AND d.dataset_id = p.dataset_id)
          AND NOT EXISTS (SELECT 1 FROM dados.datasets d WHERE d.tenant_id = b.tenant_id AND d.workspace_id = b.workspace_id AND d.dataset_id = b.dataset_id)
          AND EXISTS (SELECT 1 FROM fundacao.audit u WHERE u.tenant_id = p.tenant_id AND u.operation = 'catalog.table.name' AND u.resource_id = p.dataset_id)
          AND EXISTS (SELECT 1 FROM fundacao.audit u WHERE u.tenant_id = b.tenant_id AND u.operation = 'catalog.table.name' AND u.resource_id = b.dataset_id)
        ORDER BY p.table_name LIMIT 1`, [session.tenantId, workspaceId]);
    const swap = rows[0];
    if (!swap) break;
    const where = 'tenant_id = $1 AND workspace_id = $2 AND catalog_name = $3 AND schema_name = $4 AND table_name = $5';
    const key = [session.tenantId, workspaceId, swap.cat, swap.sch];
    // A dataset has only one name: the secondary name gets a provisional value while the two switch.
    await session.query(`UPDATE dados.table_names SET dataset_id = $6 WHERE ${where}`, [...key, swap.published_name, `swap:${swap.published_id}`]);
    await session.query(`UPDATE dados.table_names SET dataset_id = $6 WHERE ${where}`, [...key, swap.base_name, swap.published_id]);
    await session.query(`UPDATE dados.table_names SET dataset_id = $6 WHERE ${where}`, [...key, swap.published_name, swap.holder_id]);
    for (const [id, from, to] of [[swap.published_id, swap.published_name, swap.base_name], [swap.holder_id, swap.base_name, swap.published_name]] as const) {
      await record(session, { principal: actor.principal, operation: 'catalog.table.rename', resource: { kind: 'dataset', id, version: 'current' }, decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { catalog: swap.cat, schema: swap.sch, from, to, repair: true } });
    }
    fixed.push(swap.published_id);
  }
  return fixed;
}

/** Dataset title for those who read it (recent and favorite): full name `catalog.schema.table` or, without name, the name of the asset. Current `read` Policy (audited); denied and nonexistent respond equal. */
export async function describeDataset(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<{ title: string; name: string; path: string | null } | Denied> {
  const resolved=await datasetContext(session,identity,datasetId,context);if(resolved instanceof Denied)return resolved;context=resolved;
  const workspaceId = catalogWorkspace(identity,context);
  const asset = await loadAsset(session, workspaceId, datasetId);
  if (!asset || asset.kind !== 'dataset') return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', datasetId), 'read', context);
  if (decision instanceof Denied) return decision;
  const name = await tableOfDataset(session, workspaceId, datasetId);
  const display=workspaceId!==identity.principal.workspaceId?context.catalogScope?.publicName:name?.catalog;
  return name ? { title: `${display}.${name.schema}.${name.table}`, name: name.table, path: `${display}.${name.schema}` } : { title: asset.name, name: asset.name, path: null };
}

/** Connector deduplication keys that write in this dataset and changed last (empty if there is no connector or it has no key). A re-used connector when replacing
 * the table again (Overwrite) changes the keys without being born again: it is worth the latest configuration, not the newer connector. */
export async function dedupeKeysOfDataset(session: TenantSession, workspaceId: string, datasetId: string): Promise<string[]> {
  const { rows } = await withWorkspaceScope(session, workspaceId, () => session.query<{ keys: string[] | null }>(
    "SELECT spec->'dedupeKeys' AS keys FROM dados.connectors WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY (archived_at IS NULL) DESC, updated_at DESC, created_at DESC, connector_id DESC LIMIT 1", [session.tenantId, workspaceId, datasetId]));
  return Array.isArray(rows[0]?.keys) ? rows[0]!.keys : [];
}
