// When the uploaded schema differs, pause publication until an authorized user chooses a supported action.
// evolve adds nullable columns to the same dataset and increments the minor version (1.0 to 1.1).
// new_version creates a dataset with the new schema (1.0 to 2.0) and redirects the connector. The previous dataset remains readable.
// reject discards the file without publishing or changing the schema.
// The connector's schemaDrift setting controls the available choices (reject, nullable_addition or new_version).
// The decision maker needs ingestion and dataset write access. Admit the load under that principal.
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { IngestionReceipt } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { liveConnector } from './connectors.ts';
import { bumpSchemaVersion } from './model.ts';
import type { DriftDecision } from './model.ts';
import { discardStaged, settle, tryStartLoad } from './pipeline.ts';
import { receiptFor } from './receipts.ts';
import { authorize, connectorKind, resourceOf } from './runtime.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { loadImport, patchImport } from './store.ts';

export async function decideDrift(
  rt: Runtime, session: TenantSession, identity: ResolvedIdentity, importId: string, decision: DriftDecision, idempotencyKey: string, expectedRevision: number | undefined, context: IngestionContext,
): Promise<IngestionReceipt | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const row = await loadImport(session, workspaceId, importId, true);
  if (!row) return hidden();
  const connector = await liveConnector(rt, session, workspaceId, row.connector_id, true);
  if (!connector) return hidden();
  const allowed = await authorize(rt, session, identity, resourceOf(session, workspaceId, connectorKind, connector.connector_id), 'ingest', context);
  if (allowed instanceof Denied) return allowed;
  // The same key with the same decision returns the current receipt (the decision has already been made); the same key with another decision is conflict.
  const payloadDigest = digest({ workspaceId, importId, decision });
  const started = await beginIdempotent<{ importId: string }>(session, principal.subjectId, 'ingestion.drift.decide', idempotencyKey, payloadDigest);
  if (started.replay) return receiptFor(rt, session, identity, await settle(rt, session, identity, row, context), connector, context);
  if (expectedRevision !== undefined && expectedRevision !== row.revision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  if (row.state !== 'drift_pending' || row.report?.drift == null) throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'conflict' }]);
  // The connector has changed destination since upload (another upload published a new version): the comparison of this file was with the previous dataset.
  if (connector.dataset_id !== row.dataset_id) throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'conflict' }]);
  const compatible = row.report.drift.changes.every(change => change.compatible);
  const policy = connector.spec.schemaDrift;
  const permitted = decision === 'reject' || (decision === 'evolve' && compatible && policy !== 'reject') || (decision === 'new_version' && policy === 'new_version');
  if (!permitted) throw new Refusal(422, 'capability_unsupported', [{ field: 'decision', reason: 'unsupported' }]);

  const now = rt.now();
  if (decision === 'reject') {
    const discarded = await patchImport(session, workspaceId, row.import_id, { state: 'discarded', reason: 'descartado_pela_pessoa', decision, decidedBy: principal.subjectId }, now);
    await discardStaged(rt, session, discarded);
    await audit(session, identity, row.import_id, decision, allowed.policyVersion, context);
    await finishIdempotent(session, principal.subjectId, 'ingestion.drift.decide', idempotencyKey, payloadDigest, { importId });
    return receiptFor(rt, session, identity, discarded, connector, context);
  }
  const schemaVersion = bumpSchemaVersion(connector.schema_version, decision === 'evolve' ? 'minor' : 'major');
  let target = connector.dataset_id;
  if (decision === 'new_version') {
    const major = schemaVersion.split('.')[0];
    const asset = await rt.catalog.createAsset(session, identity, { parent: null, kind: 'dataset', name: `${connector.name} v${major}`, classification: connector.classification }, `ingest-newds-${row.import_id}`, context);
    if (asset instanceof Denied) return asset;
    target = asset.ref.id;
  }
  // From now on, the cargo is the one that decided: his principal becomes the shipping.
  const ready = await patchImport(session, workspaceId, row.import_id, { state: 'ready', decision, decidedBy: principal.subjectId, principal, targetDatasetId: target, schemaVersion }, now);
  await audit(session, identity, row.import_id, decision, allowed.policyVersion, context);
  const launched = await tryStartLoad(rt, session, ready, context);
  await finishIdempotent(session, principal.subjectId, 'ingestion.drift.decide', idempotencyKey, payloadDigest, { importId });
  return receiptFor(rt, session, identity, launched, connector, context);
}

const audit = (session: TenantSession, identity: ResolvedIdentity, importId: string, decision: DriftDecision, policyVersion: string, context: IngestionContext) =>
  record(session, {
    principal: identity.principal, operation: 'ingestion.drift.decide', resource: { kind: 'ingestion', id: importId }, decision: 'allowed', policyVersion, requestId: context.requestId,
    ...(context.traceId ? { traceId: context.traceId } : {}), payload: { decision },
  });
