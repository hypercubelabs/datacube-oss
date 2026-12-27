import { cleanupZerobus } from './zerobus.ts';
// Package Facade: Connects the catalog, execution service, staging and policy to operations. Each method rotates DENTRO from a tenant transaction opened by caller
// (withTenant/withIdentity). The refusal by policy (or "does not exist for those who ask") returns as `Denied` and the route the spear after the commit, to the
// The path of decision to survive.
import type { CatalogService, Denied } from '@datacube/catalog';
import type { ConnectorPage, ConnectorSpec, IngestionPage, IngestionReceipt, IngestionUpload } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import type { RunsService } from '@datacube/runs';
import type { StorageGateway } from '@datacube/storage';
import { createConnector, getConnector, lastPublishedFiles, listConnectors,setConnectorArchived } from './connectors.ts';
import { decideDrift } from './decide.ts';
import { createHooks } from './hooks.ts';
import type { HookOptions, IngestionHooks } from './hooks.ts';
import { resolveLimits } from './model.ts';
import type { DriftDecision, IngestionLimits } from './model.ts';
import { settle, stagingScope } from './pipeline.ts';
import { getReceipt, listReceipts } from './receipts.ts';
import { loadImport } from './store.ts';
import type { ImportRow } from './model.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { upload } from './upload.ts';
import { abortUpload, completeUpload, createUpload, getUpload, putChunk, sweepUploads } from './chunked.ts';
import { createObjectStorageBatch } from './object-storage-batch.ts';
import { createObjectStorageService } from './object-storage-service.ts';
import type { UploadInput } from './upload.ts';

export interface IngestionServiceOptions {
  catalog: CatalogService;
  runs: RunsService;
  /** Storage Staging (DAT-33). Without it, the upload answers 503 and nothing is accepted. */
  gateway?: StorageGateway;
  policy: DecideOptions;
  limits?: Partial<IngestionLimits>;
  now?: () => Date;
  /** Reference to python-sandbox runtime in workspace. Default: `runtime/python-3.12`. */
  runtimeRef?: Runtime['runtimeRef'];
}

export interface IngestionService {
  readonly limits: IngestionLimits;
  /** Service dependencies (direct reading of Object Storage, DAT-147). */
  readonly runtime: Runtime;
  createConnector(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: IngestionContext): Promise<ConnectorSpec | Denied>;
  setConnectorArchived(session:TenantSession,identity:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,context:IngestionContext):Promise<ConnectorSpec|Denied>;
  getConnector(session: TenantSession, identity: ResolvedIdentity, connectorId: string, context: IngestionContext): Promise<{ spec: ConnectorSpec; revision: number } | Denied>;
  listConnectors(session: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string;archived?:boolean }, context: IngestionContext): Promise<ConnectorPage>;
  /** Name of the last published file of each connector that the person reads (the source in the lineage graph). */
  lastPublishedFiles(session: TenantSession, identity: ResolvedIdentity, connectorIds: readonly string[], context: IngestionContext): Promise<Map<string, string>>;
  upload(session: TenantSession, identity: ResolvedIdentity, input: UploadInput, context: IngestionContext): Promise<{ receipt: IngestionReceipt; created: boolean } | Denied>;
  getReceipt(session: TenantSession, identity: ResolvedIdentity, importId: string, context: IngestionContext): Promise<IngestionReceipt | Denied>;
  listReceipts(session: TenantSession, identity: ResolvedIdentity, query: { connector?: string; limit?: number; cursor?: string }, context: IngestionContext): Promise<IngestionPage>;
  decideDrift(session: TenantSession, identity: ResolvedIdentity, importId: string, decision: DriftDecision, idempotencyKey: string, expectedRevision: number | undefined, context: IngestionContext): Promise<IngestionReceipt | Denied>;
  /** Parted submission (Add data › Create table): session, parts in order, completion (come a shipment by the path of `upload`) and withdrawal. See chunked.ts. */
  createUpload(session: TenantSession, identity: ResolvedIdentity, body: unknown, idempotencyKey: string, context: IngestionContext): Promise<IngestionUpload | Denied>;
  getUpload(session: TenantSession, identity: ResolvedIdentity, uploadId: string): Promise<IngestionUpload | Denied>;
  putChunk(session: TenantSession, identity: ResolvedIdentity, uploadId: string, offset: number, bytes: Buffer, expectedRevision: number | undefined): Promise<IngestionUpload | Denied>;
  completeUpload(session: TenantSession, identity: ResolvedIdentity, uploadId: string, expectedRevision: number | undefined, context: IngestionContext, onStaged?: (importId: string) => void): Promise<{ receipt: IngestionReceipt; created: boolean } | Denied>;
  abortUpload(session: TenantSession, identity: ResolvedIdentity, uploadId: string): Promise<IngestionUpload | Denied>;
  /** The tips of the dispatcher (input file and report). Confidence code: caller is the process of dispatcher, never a route. */
  hooks(options: HookOptions): IngestionHooks;
  /** System reconciliation in the tenant transaction. It does not depend on reading receipts. */
  reconcile(session: TenantSession, context: IngestionContext): Promise<number>;
  /**
   * * Deletes from the staging the file of a shipment whose line does NOT exist (COMMIT failed after the object is saved). If the line exists, it does not touch anything: upload goes and the
   * file is its source. Returns deleted.
   */
  discardOrphan(db: Database, orphan: { tenantId: string; workspaceId: string; importId: string }): Promise<boolean>;
}

export const defaultRuntimeRef: Runtime['runtimeRef'] = (tenantId, workspaceId) => ({ tenantId, workspaceId, kind: 'runtime', id: 'python-3.12', version: '1' });

export function createIngestionService(options: IngestionServiceOptions): IngestionService {
  const rt: Runtime = {
    catalog: options.catalog, runs: options.runs, gateway: options.gateway ?? null, policy: options.policy, limits: resolveLimits(options.limits),
    now: options.now ?? (() => new Date()), runtimeRef: options.runtimeRef ?? defaultRuntimeRef,
  };
  const batches = createObjectStorageBatch(rt, { service: createObjectStorageService({ catalog: options.catalog, runs: options.runs, policy: options.policy, now: rt.now, enabled: false }) });
  return {
    limits: rt.limits, runtime: rt,
    createConnector: (session, identity, request, key, context) => createConnector(rt, session, identity, request, key, context),
    setConnectorArchived:(s,i,id,b,e,k,c)=>setConnectorArchived(rt,s,i,id,b,e,k,c),
    getConnector: (session, identity, id, context) => getConnector(rt, session, identity, id, context),
    listConnectors: (session, identity, query, context) => listConnectors(rt, session, identity, query, context),
    lastPublishedFiles: (session, identity, ids, context) => lastPublishedFiles(rt, session, identity, ids, context),
    upload: (session, identity, input, context) => upload(rt, session, identity, input, context),
    getReceipt: (session, identity, id, context) => getReceipt(rt, session, identity, id, context),
    listReceipts: (session, identity, query, context) => listReceipts(rt, session, identity, query, context),
    decideDrift: (session, identity, id, decision, key, revision, context) => decideDrift(rt, session, identity, id, decision, key, revision, context),
    createUpload: (session, identity, body, key, context) => createUpload(rt, session, identity, body, key, context),
    getUpload: (session, identity, id) => getUpload(rt, session, identity, id),
    putChunk: (session, identity, id, offset, bytes, revision) => putChunk(rt, session, identity, id, offset, bytes, revision),
    completeUpload: (session, identity, id, revision, context, onStaged) => completeUpload(rt, session, identity, id, revision, context, onStaged),
    abortUpload: (session, identity, id) => abortUpload(rt, session, identity, id),
    hooks: hookOptions => createHooks(rt, hookOptions),
    async reconcile(session, context) {
      // The pending import is the durable marker of work: queda/rollback does not consume the event.
      // The run and its terminal event are recorded together; ancient events also enter after restart.
      const { rows } = await session.query<ImportRow>(
        `SELECT i.* FROM dados.imports i
         WHERE i.tenant_id = $1 AND (i.state = 'ready' OR
           (i.state IN ('validating', 'publishing') AND EXISTS (
             SELECT 1 FROM fundacao.runs r WHERE r.tenant_id = i.tenant_id AND r.workspace_id = i.workspace_id
               AND r.run_id = CASE WHEN i.state = 'validating' THEN i.validate_run_id ELSE i.publish_run_id END
               AND r.state IN ('succeeded', 'failed', 'canceled', 'expired'))))
         ORDER BY i.created_at, i.import_id LIMIT 100 FOR UPDATE OF i SKIP LOCKED`, [session.tenantId]);
      for (const row of rows) await settle(rt, session, null, row, context);
      // Direct Object storage readings in progress and scanning of temporary orphans (DAT-147); shipping sessions in abandoned parts.
      return rows.length + await batches.reconcile(session) + await sweepUploads(rt, session) + await cleanupZerobus(rt, session);
    },
    async discardOrphan(db, orphan) {
      if (!rt.gateway) return false;
      const gateway = rt.gateway;
      return db.withTenant(orphan.tenantId, async session => {
        if (await loadImport(session, orphan.workspaceId, orphan.importId)) return false;
        await gateway.discardStaging(stagingScope(orphan.tenantId, orphan.workspaceId, orphan.importId));
        return true;
      });
    },
  };
}
