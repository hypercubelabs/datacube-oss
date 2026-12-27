// Internal call capability: never serialized or received by HTTP.
// The durable authority of execution and results lies in the MetricDependency of the artifact.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { MetricViewDefinition, ParameterValues, PolicyDecision, ResourceRef } from '@datacube/contracts-ts';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { DraftMetricDependency } from './metric-guard.ts';
import { metricDraftQueryPrefix } from './model.ts';

declare const permitBrand: unique symbol;
export interface MetricDraftPermit { readonly [permitBrand]: true }
export interface MetricDraftGrant {
  session: TenantSession;
  identity: ResolvedIdentity;
  metricId: string;
  revision: number | null;
  definition: MetricViewDefinition;
  parameters?: ParameterValues;
  groupBy?: string[];
  decision: PolicyDecision;
}
const issued = new WeakMap<object, MetricDraftGrant>();

/** Quota retention: does not erase unchanging artifacts referenced by runs/auditoria. Up to
 * 64 definitions/person and 512/workspace; SQL+artefact up to 16/128 MiB. Call
 * under lockWorkspace, only for a new ID: reuse does not consume another slot.
 */
export async function assertMetricDraftCapacity(session:TenantSession,identity:ResolvedIdentity,extraBytes:number):Promise<void>{
 const row=(await session.query<{items:number;mine:number;bytes:string;my_bytes:string}>(`SELECT count(*)::int AS items,
   count(*) FILTER(WHERE q.created_by=$3)::int AS mine,
   COALESCE(sum(octet_length(q.sql_text)+octet_length(COALESCE(a.content,''))),0)::text AS bytes,
   COALESCE(sum(octet_length(q.sql_text)+octet_length(COALESCE(a.content,''))) FILTER(WHERE q.created_by=$3),0)::text AS my_bytes
   FROM transformacao.queries q LEFT JOIN fundacao.artifacts a ON a.tenant_id=q.tenant_id AND a.workspace_id=q.workspace_id AND a.artifact_id=q.query_id AND a.version=q.version_no::text AND a.kind='query'
   WHERE q.tenant_id=$1 AND q.workspace_id=$2 AND left(q.query_id,$4)=$5`,
   [session.tenantId,identity.principal.workspaceId,identity.principal.subjectId,metricDraftQueryPrefix.length,metricDraftQueryPrefix])).rows[0]!;
 if(row.items>=512||row.mine>=64||Number(row.bytes)+extraBytes>128*1024**2||Number(row.my_bytes)+extraBytes>16*1024**2)
   throw new Refusal(429,'quota_exceeded',[],{message:'The storage quota for draft previews is full. Existing previews can still be reused. Save the metric view and query it in the SQL editor.'});
}

/** Only MetricViewsService issues after authorization, revision and reading of the sources in the same transaction. */
export function issueMetricDraft(grant: MetricDraftGrant): MetricDraftPermit {
  const permit = Object.freeze({}) as MetricDraftPermit;
  issued.set(permit, {...grant, definition: structuredClone(grant.definition), parameters:structuredClone(grant.parameters??{}), ...(grant.groupBy===undefined?{}:{groupBy:[...grant.groupBy]})});
  return permit;
}
export function getMetricDraft(session: TenantSession, identity: ResolvedIdentity, permit: MetricDraftPermit | undefined): MetricDraftGrant | null {
  const grant = permit ? issued.get(permit) : undefined;
  if (!grant || grant.session !== session || grant.identity !== identity || !grant.decision.allow
    || identity.delegate || identity.principal.delegatedSubjectId) return null;
  return grant;
}
export function metricDraftQueryId(grant: MetricDraftGrant, compiled: {sql: string; datasets: ResourceRef[]}): string {
  return metricDraftId({tenantId: grant.session.tenantId, workspaceId: grant.identity.principal.workspaceId,
    subjectId: grant.identity.principal.subjectId, metricId: grant.metricId, revision: grant.revision, definition: grant.definition}, compiled);
}
export function metricDraftId(scope: {tenantId: string; workspaceId: string; subjectId: string; metricId: string; revision: number | null; definition: MetricViewDefinition}, compiled: {sql: string; datasets: ResourceRef[]}): string {
  return metricDraftQueryPrefix + digest({tenant: scope.tenantId, workspace: scope.workspaceId,
    subject: scope.subjectId, metric: scope.metricId, revision: scope.revision,
    definition: scope.definition, sql: compiled.sql, datasets: compiled.datasets}).slice(7, 55);
}
export function metricDraftDependency(grant: MetricDraftGrant, requiredColumns: string[]): DraftMetricDependency {
  return {mode: 'draft', subjectId: grant.identity.principal.subjectId, revision: grant.revision,
    definition: grant.definition, digest: digest(grant.definition), requiredColumns: [...requiredColumns],
    resource: {tenantId: grant.session.tenantId, workspaceId: grant.identity.principal.workspaceId, kind: 'metric_view',
      id: grant.metricId, version: grant.revision === null ? 'draft:new' : 'draft:' + grant.revision}};
}
