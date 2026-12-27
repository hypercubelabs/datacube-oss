// Create, read and list file connectors (dados.connectors). Creating a connector also creates its destination dataset.
// Use the server-resolved principal and keep authorization, changes and auditing in one tenant transaction.
// Return 404 for both inaccessible and missing IDs.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, defaultCatalog, defaultSchema, finishIdempotent, hidden, normalizeTableName, schemaResourceId } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import { terminalImportStates,validatedRequest } from './model.ts';
import type { ConnectorPage, ConnectorRequest, ConnectorSpec, ResourceRef, TableDestination } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { normalizeConnectorRequest } from './model.ts';
import type { ConnectorRow, StoredSpec } from './model.ts';
import { collectPage, decodeCursor, pageLimit } from './pagination.ts';
import { authorize, connectorKind, resourceOf } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { connectorColumns, loadConnector,lockConnectorAdmission } from './store.ts';
import {connectorCandidates,tabularConnector} from './tabular-connectors.ts';
import type {ConnectorCandidate} from './tabular-connectors.ts';

const datasetRef = (session: TenantSession, workspaceId: string, id: string): ResourceRef => resourceOf(session, workspaceId, 'dataset', id);

/** ConnectorSpec of the v1 contract from the line. `offset` and `watermark` come from the last posted upload (the latest file the connector accepted). */
export async function toConnectorSpec(rt: Runtime, session: TenantSession, workspaceId: string, row: ConnectorRow,identity?:ResolvedIdentity): Promise<ConnectorSpec> {
  const { rows } = await session.query<{ file_sha256: string; updated_at: Date }>(
    "SELECT file_sha256, updated_at FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 AND state = 'published' ORDER BY updated_at DESC, import_id DESC LIMIT 1",
    [session.tenantId, workspaceId, row.connector_id]);
  const last = rows[0];
  const table = await rt.catalog.tableOfDataset(session, workspaceId, row.dataset_id);
  return assertValid<ConnectorSpec>('ConnectorSpec', {
    ref: resourceOf(session, workspaceId, connectorKind, row.connector_id, String(row.revision)),
    adapter: 'file',archived:!!row.archived_at,canArchive:identity?await ownsConnector(session,identity,row):false,
    mode: row.spec.mode,
    source: 'upload:file',
    secret: null,
    cursor: null,
    offset: last ? `sha256:${last.file_sha256}` : null,
    watermark: last ? last.updated_at.toISOString() : null,
    deletePolicy: 'ignore',
    dedupeKeys: row.spec.dedupeKeys,
    schemaDrift: row.spec.schemaDrift,
    delivery: 'at_least_once',
    stableOffsets: false,
    permissions: ['read'],
    name: row.name,
    dataset: datasetRef(session, workspaceId, row.dataset_id),
    file: row.spec.file,
    ...(table ? { destination: { catalog: table.catalog, schema: table.schema, table: table.table, ...(row.spec.publication === 'replace_snapshot' ? { mode: 'replace' } : {}) } } : {}),
  });
}

/** File connector of this person who occupies the destination table without ever receiving data: the new request takes the place of his specification. */
async function reuseAbandonedConnector(
  rt: Runtime, session: TenantSession, workspaceId: string, subjectId: string, destination: TableDestination, body: ConnectorRequest, resolved: NonNullable<ReturnType<typeof normalizeConnectorRequest>>, context: IngestionContext,identity:ResolvedIdentity,
): Promise<ConnectorSpec | null> {
  const { rows } = await session.query<ConnectorRow>(
    `SELECT ${connectorColumns.split(',').map(column => `c.${column.trim()}`).join(', ')} FROM dados.table_names t JOIN dados.connectors c
       ON c.tenant_id = t.tenant_id AND c.workspace_id = t.workspace_id AND c.dataset_id = t.dataset_id
     WHERE t.tenant_id = $1 AND t.workspace_id = $2 AND t.catalog_name = $3 AND t.schema_name = $4 AND t.table_name = $5
       AND c.archived_at IS NULL AND c.owner_subject_id = $6 AND c.classification = $7
       AND NOT EXISTS (SELECT 1 FROM dados.imports i WHERE i.tenant_id = c.tenant_id AND i.workspace_id = c.workspace_id AND i.dataset_id = c.dataset_id
                         AND i.state NOT IN ('rejected', 'failed', 'discarded'))
     ORDER BY c.created_at DESC LIMIT 1 FOR UPDATE OF c`,
    [session.tenantId, workspaceId, destination.catalog, destination.schema, destination.table, subjectId, body.classification]);
  const found = rows[0];
  if (!found || found.spec.publication === 'replace_snapshot') return null;
  const spec: StoredSpec = { mode: 'incremental', schemaDrift: resolved.schemaDrift, dedupeKeys: resolved.dedupeKeys, file: resolved.params };
  const updated = await session.query<ConnectorRow>(
    `UPDATE dados.connectors SET spec = $4::jsonb, revision = revision + 1, updated_at = $5 WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 RETURNING ${connectorColumns}`,
    [session.tenantId, workspaceId, found.connector_id, JSON.stringify(spec), rt.now()]);
  return toConnectorSpec(rt, session, workspaceId, updated.rows[0]!,identity);
}

/**
 * * Replace the same table (Add data › Overwrite existing table) does not create another connector: as in the reference, sending a file to a table is an
 * operation over the table. The file connector of this person who already publishes it is worth the new request (file configuration, keys, schema policy
 * and publication by replacement). Only one connector stopped: no upload in progress, no upload in open parts, no reading of Object Storage in progress or
 * active scheduling. The trail does not change: each upload keeps the configuration it was worth, the file, the receipt and the table version.
 */
async function reuseTableConnector(
  rt: Runtime, session: TenantSession, workspaceId: string, identity: ResolvedIdentity, datasetId: string, schemaVersion: string, body: ConnectorRequest,
  resolved: NonNullable<ReturnType<typeof normalizeConnectorRequest>>, decision: { policyVersion: string }, context: IngestionContext,
): Promise<ConnectorSpec | null> {
  const { principal } = identity;
  if (identity.delegate || principal.delegatedSubjectId || principal.subjectKind !== 'human') return null;
  const candidates = (await session.query<{ connector_id: string }>(
    `SELECT connector_id FROM dados.connectors WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND owner_subject_id = $4 AND classification = $5
       AND adapter = 'file' AND archived_at IS NULL ORDER BY updated_at DESC, connector_id DESC LIMIT 5`,
    [session.tenantId, workspaceId, datasetId, principal.subjectId, body.classification])).rows;
  for (const { connector_id: connectorId } of candidates) {
    // Same order of shipping and life cycle locks: connector admission first, then line.
    await lockConnectorAdmission(session, workspaceId, connectorId);
    const row = await loadConnector(session, workspaceId, connectorId, true);
    if (!row || row.archived_at || row.dataset_id !== datasetId || row.owner_subject_id !== principal.subjectId || row.classification !== body.classification) continue;
    const busy = (await session.query(
      `SELECT 1 FROM dados.imports WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 AND NOT (state = ANY($4::text[]))
       UNION ALL SELECT 1 FROM dados.ingestion_uploads WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 AND state = 'open'
       UNION ALL SELECT 1 FROM dados.object_storage_ingestions WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 AND state IN ('reading', 'checking', 'publishing')
       UNION ALL SELECT 1 FROM dados.object_storage_schedules WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 AND state = 'active' LIMIT 1`,
      [session.tenantId, workspaceId, connectorId, terminalImportStates])).rows.length;
    if (busy) continue;
    const spec: StoredSpec = { mode: 'incremental', publication: 'replace_snapshot', schemaDrift: resolved.schemaDrift, dedupeKeys: resolved.dedupeKeys, file: resolved.params };
    const updated = (await session.query<ConnectorRow>(
      `UPDATE dados.connectors SET spec = $4::jsonb, schema_version = $5, revision = revision + 1, updated_at = $6 WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = $3 RETURNING ${connectorColumns}`,
      [session.tenantId, workspaceId, connectorId, JSON.stringify(spec), schemaVersion, rt.now()])).rows[0]!;
    await record(session, {
      principal, operation: 'ingestion.connector.reuse', resource: { kind: connectorKind, id: connectorId, version: String(updated.revision) }, decision: 'allowed', policyVersion: decision.policyVersion,
      requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}),
      payload: { format: resolved.params.format, columns: resolved.params.columns.length, dedupeKeys: resolved.dedupeKeys.length, schemaDrift: resolved.schemaDrift, dataset: datasetId, mode: 'replace' },
    });
    return toConnectorSpec(rt, session, workspaceId, updated, identity);
  }
  return null;
}

export async function createConnector(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: IngestionContext): Promise<ConnectorSpec | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const body = validatedRequest<ConnectorRequest>('ConnectorRequest', request);
  // Replace without `dedupeKeys` in the order inherits those from the destination table (do not invent): normalization waits for the destination to be resolved.
  let normalized = body.destination?.mode === 'replace' && body.dedupeKeys === undefined ? null : normalizeConnectorRequest(body);
  // Create has no id yet: the rule is valid by type, with workspace as "id" of the request (like asset creation).
  const decision = await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, workspaceId), 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, body });
  const started = await beginIdempotent<ConnectorSpec>(session, principal.subjectId, 'ingestion.connector.create', idempotencyKey, payloadDigest);
  if (started.replay) {
    const current=await liveConnector(rt,session,workspaceId,started.replay.ref.id);
    if(!current||await authorize(rt,session,identity,resourceOf(session,workspaceId,connectorKind,current.connector_id),'read',context) instanceof Denied)return hidden();
    return toConnectorSpec(rt,session,workspaceId,current,identity);
  }
  // Destination as in Catalog Explorer. Undesired is workspace.default.<standard connector name> (the catalog and default scheme are born here if not yet);
  // with explicit destination the scheme needs to exist; create table requires create it. use_existing adds; replace with own permission in dataset.
  const explicit = body.destination;
  let destination: TableDestination = explicit ?? { catalog: defaultCatalog, schema: defaultSchema, table: normalizeTableName(body.name), mode: 'create' };
  const mode = destination.mode ?? 'create';
  if (!explicit) {
    await rt.catalog.ensureDefaultNamespaces(session, workspaceId, { principal, requestId: context.requestId });
    // Undestined the person did not choose the name: already used name wins suffix (`pedidos_2`) instead of refusing the request.
    const wanted = destination.table;
    for (let n = 1; await rt.catalog.tableExists(session, workspaceId, { catalog: destination.catalog, schema: destination.schema, table: destination.table }); n += 1) {
      const suffix = `_${n + 1}`;
      destination = { ...destination, table: `${wanted.slice(0, 63 - suffix.length)}${suffix}` };
    }
  }
  else {
    if (!(await rt.catalog.schemaExists(session, workspaceId, destination.catalog, destination.schema))) throw new Refusal(404, 'not_found', [{ field: 'body.destination', reason: 'invalid' }]);
    if (mode === 'create') {
      const inSchema = await authorize(rt, session, identity, resourceOf(session, workspaceId, 'schema', schemaResourceId(destination.catalog, destination.schema), 'v1'), 'create', context, () => new Denied(403, 'forbidden'));
      if (inSchema instanceof Denied) return inSchema;
    }
  }
  let datasetId: string;
  let schemaVersion = '1.0';
  if (mode === 'use_existing' || mode === 'replace') {
    const existing = await rt.catalog.tableDataset(session, identity, { catalog: destination.catalog, schema: destination.schema, table: destination.table }, mode === 'replace' ? 'replace_snapshot' : 'write', context);
    if (existing instanceof Denied) return existing;
    datasetId = existing.datasetId;
    schemaVersion = existing.schemaVersion ?? schemaVersion;
    if (normalized === null) normalized = normalizeConnectorRequest({ ...body, dedupeKeys: await rt.catalog.dedupeKeysOfDataset(session, workspaceId, datasetId) });
    if (mode === 'replace') {
      const reused = await reuseTableConnector(rt, session, workspaceId, identity, datasetId, schemaVersion, body, normalized as NonNullable<typeof normalized>, decision, context);
      if (reused) {
        await finishIdempotent(session, principal.subjectId, 'ingestion.connector.create', idempotencyKey, payloadDigest, reused);
        return reused;
      }
    }
  } else {
    if (await rt.catalog.tableExists(session, workspaceId, { catalog: destination.catalog, schema: destination.schema, table: destination.table })) {
      // DAT-150: An attempt that failed does not burn the name. If the table only exists for a connector of this person who has never received data (every upload has been refused, failed
      // or discarded), try again to reuse that connector with the new order, instead of refusing with conflict.
      const reused = await reuseAbandonedConnector(rt, session, workspaceId, principal.subjectId, destination, body, normalized as NonNullable<typeof normalized>, context,identity);
      if (reused) {
        await finishIdempotent(session, principal.subjectId, 'ingestion.connector.create', idempotencyKey, payloadDigest, reused);
        return reused;
      }
      throw new Refusal(409, 'revision_conflict', [{ field: 'body.destination.table', reason: 'conflict' }]);
    }
    // The destination dataset is born together: the catalog decides whether this person can create dataset (`create` policy in the dataset type).
    const asset = await rt.catalog.createAsset(session, identity, { parent: null, kind: 'dataset', name: body.name, classification: body.classification }, `${idempotencyKey}:dataset`, context);
    if (asset instanceof Denied) return asset;
    datasetId = asset.ref.id;
    await rt.catalog.registerTable(session, workspaceId, { catalog: destination.catalog, schema: destination.schema, table: destination.table, datasetId, createdBy: principal.subjectId, now: rt.now(),ownershipActor:principal,requestId:context.requestId });
  }
  const resolved = normalized as NonNullable<typeof normalized>;
  const now = rt.now();
  const connectorId = randomUUID();
  const spec: StoredSpec = { mode: 'incremental', ...(mode === 'replace' ? { publication: 'replace_snapshot' as const } : {}), schemaDrift: resolved.schemaDrift, dedupeKeys: resolved.dedupeKeys, file: resolved.params };
  const { rows } = await session.query<ConnectorRow>(
    `INSERT INTO dados.connectors (tenant_id, workspace_id, connector_id, name, adapter, dataset_id, schema_version, classification, spec, owner_subject_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'file', $5, $10, $6, $7::jsonb, $8, $9, $9) RETURNING ${connectorColumns}`,
    [session.tenantId, workspaceId, connectorId, body.name, datasetId, body.classification, JSON.stringify(spec), principal.subjectId, now, schemaVersion]);
  await record(session, {
    principal, operation: 'ingestion.connector.create', resource: { kind: connectorKind, id: connectorId, version: '1' }, decision: 'allowed', policyVersion: decision.policyVersion,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}),
    payload: { format: resolved.params.format, columns: resolved.params.columns.length, dedupeKeys: resolved.dedupeKeys.length, schemaDrift: resolved.schemaDrift, dataset: datasetId, destination: `${destination.catalog}.${destination.schema}.${destination.table}`, mode },
  });
  const created = await toConnectorSpec(rt, session, workspaceId, rows[0]!,identity);
  await finishIdempotent(session, principal.subjectId, 'ingestion.connector.create', idempotencyKey, payloadDigest, created);
  return created;
}

/** The workspace connector, provided that the destination dataset has not been deleted (excluded = the connector goes missing, like the rest of the catalog). */
export async function liveConnector(rt: Runtime, session: TenantSession, workspaceId: string, connectorId: string, lock = false): Promise<ConnectorRow | null> {
  const row = await loadConnector(session, workspaceId, connectorId, lock);
  if (!row||row.archived_at) return null;
  return (await rt.catalog.datasetHead(session, workspaceId, row.dataset_id)) ? row : null;
}

export async function getConnector(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, connectorId: string, context: IngestionContext): Promise<{ spec: ConnectorSpec; revision: number } | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row=await loadConnector(session,workspaceId,connectorId);
  if(!row)return await tabularConnector(rt,session,identity,connectorId,context)??hidden();
  const owner=await ownsConnector(session,identity,row);
  if((row.archived_at||!await rt.catalog.datasetHead(session,workspaceId,row.dataset_id))&&!owner)return hidden();
  const decision = await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, connectorId), 'read', context);
  if (decision instanceof Denied) return decision;
  return { spec: await toConnectorSpec(rt, session, workspaceId, row,identity), revision: row.revision };
}

export async function listConnectors(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string;archived?:boolean }, context: IngestionContext): Promise<ConnectorPage> {
  const workspaceId = identity.principal.workspaceId;
  const limit = pageLimit(query.limit);
  const { accepted, next } = await collectPage<ConnectorCandidate>(
    limit, query.cursor === undefined ? null : decodeCursor(query.cursor),
    (after,size)=>connectorCandidates(session,workspaceId,after,size,query.archived===true),
    row => ({ createdAt: row.created_at, id: row.connector_id }),
    async candidate => {
      if(candidate.family!=='file'){const found=await tabularConnector(rt,session,identity,candidate.connector_id,context);return !!found&&!(found instanceof Denied);}
      const row=await loadConnector(session,workspaceId,candidate.connector_id);if(!row)return false;
      const owner=await ownsConnector(session,identity,row);
      if((query.archived||!await rt.catalog.datasetHead(session,workspaceId,row.dataset_id))&&!owner)return false;
      return !((await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, row.connector_id), 'read', context)) instanceof Denied);
    },
  );
  const items: ConnectorSpec[] = [];
  for (const candidate of accepted) {
    if(candidate.family==='file'){const row=await loadConnector(session,workspaceId,candidate.connector_id);if(row)items.push(await toConnectorSpec(rt,session,workspaceId,row,identity));}
    else {const found=await tabularConnector(rt,session,identity,candidate.connector_id,context);if(found&&!(found instanceof Denied))items.push(found.spec);}
  }
  return assertValid<ConnectorPage>('ConnectorPage', { items, nextCursor: next });
}

/**
 * * Name of the last file published by each connector that this person reads: is the source that the lineage graph shows (the file, not the connector),
 * as the path of the file read in the Lineage reference. Connector without published file, denied or other workspace does not enter.
 */
export async function lastPublishedFiles(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, connectorIds: readonly string[], context: IngestionContext): Promise<Map<string, string>> {
  const workspaceId = identity.principal.workspaceId, out = new Map<string, string>();
  const ids = [...new Set(connectorIds)].slice(0, 500);
  if (!ids.length) return out;
  const { rows } = await session.query<{ connector_id: string; file_name: string }>(
    `SELECT DISTINCT ON (connector_id) connector_id, file_name FROM dados.imports
      WHERE tenant_id = $1 AND workspace_id = $2 AND connector_id = ANY($3::text[]) AND state = 'published'
      ORDER BY connector_id, updated_at DESC, import_id DESC`, [session.tenantId, workspaceId, ids]);
  for (const row of rows) {
    if (await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, row.connector_id), 'read', context) instanceof Denied) continue;
    out.set(row.connector_id, row.file_name);
  }
  return out;
}

async function ownsConnector(s:TenantSession,i:ResolvedIdentity,row:ConnectorRow):Promise<boolean>{return !i.delegate&&!i.principal.delegatedSubjectId&&((i.principal.subjectKind==='human'&&row.owner_subject_id===i.principal.subjectId)||!!await workspaceAdminIdentity(s,i,i.principal.workspaceId));}
export async function setConnectorArchived(rt:Runtime,s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,expected:number,key:string,ctx:IngestionContext):Promise<ConnectorSpec|Denied>{
 if(!isValid('ConnectorLifecycleCommand',input)||!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');
 const body=input as {archived:boolean},ws=i.principal.workspaceId;
 await lockConnectorAdmission(s,ws,id);const row=await loadConnector(s,ws,id,true);if(!row)return hidden();
 const decision=await authorize(rt,s,i,resourceOf(s,ws,connectorKind,id),'read',ctx);if(decision instanceof Denied)return decision;
 if(!await ownsConnector(s,i,row))return new Denied(403,'forbidden');
 const op='ingestion.connector.lifecycle',hash=digest({ws,id,body,expected}),started=await beginIdempotent<ConnectorSpec>(s,i.principal.subjectId,op,key,hash);
 if(started.replay){if(Number(started.replay.ref.version)!==row.revision||!!row.archived_at!==body.archived)throw new Refusal(409,'revision_conflict');return toConnectorSpec(rt,s,ws,row,i);}
 if(row.revision!==expected||!!row.archived_at===body.archived)throw new Refusal(409,'revision_conflict');
 if(body.archived){
  const imports=(await s.query('SELECT 1 FROM dados.imports WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3 AND NOT(state=ANY($4::text[])) LIMIT 1',[s.tenantId,ws,id,terminalImportStates])).rows.length;
  const batches=(await s.query("SELECT 1 FROM dados.object_storage_ingestions WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3 AND state IN('reading','checking','publishing') LIMIT 1",[s.tenantId,ws,id])).rows.length;
  const schedules=(await s.query("SELECT 1 FROM dados.object_storage_schedules WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3 AND state='active' LIMIT 1",[s.tenantId,ws,id])).rows.length;
  if(imports||batches||schedules)throw new Refusal(409,'invalid_transition',[{field:schedules?'schedules':'ingestions',reason:'conflict'}]);
 }else if(!await rt.catalog.datasetHead(s,ws,row.dataset_id)||await authorize(rt,s,i,resourceOf(s,ws,'dataset',row.dataset_id),'read',ctx) instanceof Denied)throw new Refusal(409,'invalid_transition',[{field:'destination',reason:'expired'}]);
 const updated=(await s.query<ConnectorRow>(`UPDATE dados.connectors SET archived_at=$4,archived_by=$5,revision=revision+1,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3 RETURNING ${connectorColumns}`,[s.tenantId,ws,id,body.archived?rt.now():null,body.archived?i.principal.subjectId:null,rt.now()])).rows[0]!;
 await record(s,{principal:i.principal,operation:body.archived?'ingestion.connector.archived':'ingestion.connector.restored',resource:{kind:connectorKind,id,version:String(updated.revision)},decision:'allowed',policyVersion:decision.policyVersion,requestId:ctx.requestId,payload:{revision:updated.revision}});
 const result=await toConnectorSpec(rt,s,ws,updated,i);await finishIdempotent(s,i.principal.subjectId,op,key,hash,result);return result;
}
