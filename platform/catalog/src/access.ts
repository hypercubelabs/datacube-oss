// Check dataset access before the storage gateway reads physical data (DAT-33).
// Verify that the dataset exists and is active, audit the current read decision in the same transaction,
// and resolve allowed columns, the row filter and the current snapshot before reading any object.
// Return 404 for missing or denied datasets. Return 403 if no columns are allowed or the row filter
// has no registered definition, matching result reads.
import type { TenantSession } from '@datacube/db';
import type { LogicalSchema, PolicyDecision, RowFilter, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { loadAsset } from './assets.ts';
import { datasetColumns, snapshotRefOf } from './model.ts';
import type { DatasetRow } from './model.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef, catalogWorkspace } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { loadRowFilter } from './rowfilter.ts';
import { droppedTableRefusal } from './dropped-tables.ts';
import { dataPolicyGuard } from './data-policy-guard.ts';
import type { DataPolicyGuard } from './data-policy-guard.ts';
import { Refusal } from '@datacube/contracts-ts';
import { record } from '@datacube/audit';
import { datasetContext } from './catalog-context.ts';

export interface DatasetAccess {
  governance?:DataPolicyGuard;
  /** Allowed decision (`allow = true`), with columns and line filter. */
  decision: PolicyDecision;
  /** Logical schema of the current version. */
  schema: LogicalSchema;
  /** Dataset current snapshot. */
  snapshot: SnapshotRef;
  /** Definition of the decision line filter, or null when the decision has no filter. */
  rowFilter: RowFilter | null;
  /**
   * * Full reading: without line filter and with all columns of current schema. Only those who read like this can
   * receive raw access to files (temporary credentials): data file cannot design column or filter line.
   */
  unrestricted: boolean;
}

export async function datasetAccess(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<DatasetAccess | Denied> {
  const resolved=await datasetContext(session,identity,datasetId,context);
  if(resolved instanceof Denied)return resolved;
  context=resolved;
  const workspaceId = catalogWorkspace(identity,context);
  const asset = await loadAsset(session, workspaceId, datasetId);
  // Deleted table (DROP TABLE): who depends on it receives `table_not_found` (errorClass catalog); any other missing dataset follows 404 common.
  if (!asset || asset.kind !== 'dataset') return (await droppedTableRefusal(session, workspaceId, datasetId, identity.principal.subjectId)) ?? hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', datasetId), 'read', context);
  if (decision instanceof Denied) return decision;
  const head = (await session.query<DatasetRow>(`SELECT ${datasetColumns} FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1`, [session.tenantId, workspaceId, datasetId])).rows[0];
  if (!head) return hidden();
  const allowed = new Set(decision.allowedColumns);
  if (head.schema_def.columns.every(column => !allowed.has(column.name))) return new Denied(403, 'forbidden');
  let rowFilter: RowFilter | null = null;
  if (decision.rowFilterDigest !== null) {
    rowFilter = await loadRowFilter(session, workspaceId, decision.rowFilterDigest);
    if (!rowFilter) return new Denied(403, 'forbidden');
  }
  let governance:DataPolicyGuard;
  try{governance=await dataPolicyGuard({policy:rt.policy,functions:rt.sqlFunctions},session,identity,datasetId,head.schema_def,workspaceId);}
  catch(error){
    if(!(error instanceof Refusal)||error.status>=500||error.status===429)throw error;
    const conflict=context.metadataOnly&&/^(\[COLUMN_MASKS_FEATURE_NOT_SUPPORTED|\[ErrorClass=INVALID_PARAMETER_VALUE\.UC_ABAC|UC_ABAC_|UC_DEPENDENCY_DOES_NOT_EXIST)/.test(error.extras?.message??'');
    if(conflict)governance={digest:'conflict',restricted:true,maskedColumns:new Set(),applied:[],allows:()=>false,mask:row=>row.map(()=>({type:'null',value:null}) as TypedValue),sql:()=>({predicate:'FALSE',cells:'NULL'})};
    else{
    await record(session,{principal:identity.principal,operation:'data-policy.check',resource:{kind:'dataset',id:datasetId},decision:'denied',policyVersion:decision.policyVersion,requestId:context.requestId,payload:{}});
    return new Denied(403,'forbidden',[],error.extras);
    }
  }
  return {
    governance,
    decision,
    schema: {...head.schema_def,columns:head.schema_def.columns.map(c=>governance.maskedColumns.has(c.name)?{...c,nullable:true}:c)},
    snapshot: snapshotRefOf(session, workspaceId, head),
    rowFilter,
    unrestricted: !governance.restricted && rowFilter === null && head.schema_def.columns.every(column => allowed.has(column.name)),
  };
}
