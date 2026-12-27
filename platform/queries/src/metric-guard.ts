// Durable guard of semantic dependencies; shared by admission, publication and reading of results.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { digest, isValid } from '@datacube/contracts-ts';
import type { MetricViewDefinition, ResourceRef } from '@datacube/contracts-ts';
import { metricDefinitionReadable } from './metric-readability.ts';

interface MetricDependencyBase { resource: ResourceRef; digest: string; requiredColumns: string[] }
export interface PublishedMetricDependency extends MetricDependencyBase { mode?: never }
export interface DraftMetricDependency extends MetricDependencyBase { mode: 'draft'; subjectId: string; revision: number | null; definition: MetricViewDefinition }
export type MetricDependency = PublishedMetricDependency | DraftMetricDependency;

/** A single structural validation for executable artifacts and already recorded results. Old publications keep the three original keys. */
export function isMetricDependency(entry: unknown): entry is MetricDependency {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const value = entry as Record<string, unknown>;
  const keys = Object.keys(value).sort().join();
  if (!isValid('ResourceRef', value.resource) || (value.resource as ResourceRef).kind !== 'metric_view'
      || !/^sha256:[a-f0-9]{64}$/.test(String(value.digest)) || !Array.isArray(value.requiredColumns)
      || !value.requiredColumns.every(column => typeof column === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(column))) return false;
  if (value.mode === undefined) return keys === 'digest,requiredColumns,resource';
  return value.mode === 'draft' && keys === 'definition,digest,mode,requiredColumns,resource,revision,subjectId'
    && typeof value.subjectId === 'string' && value.subjectId.length > 0 && value.subjectId.length <= 128
    && (value.revision === null || Number.isSafeInteger(value.revision) && Number(value.revision) > 0 && Number(value.revision) <= 999999999)
    && (value.resource as ResourceRef).version === (value.revision === null ? 'draft:new' : 'draft:' + value.revision)
    && isValid('MetricViewDefinition', value.definition) && digest(value.definition) === value.digest;
}

async function sourceColumns(session: TenantSession, identity: ResolvedIdentity, source: string, policy: DecideOptions, context: { requestId: string; traceId?: string }): Promise<ReadonlySet<string> | null> {
  // Late import preserves the Catalog -> Results -> Guard boot cycle.
  const { metricSourceAccess } = await import('@datacube/catalog/metric-access');
  const access = await metricSourceAccess(session, identity, source, policy, context);
  return access ? new Set(access.allowedColumns) : null;
}
async function sourceGrants(session: TenantSession, identity: ResolvedIdentity, definition: { source?: unknown; joins?: unknown }, policy: DecideOptions, context: { requestId: string; traceId?: string }): Promise<Map<string, ReadonlySet<string>> | null> {
  if (typeof definition.source !== 'string' || definition.joins !== undefined && !Array.isArray(definition.joins)) return null;
  const aliases = new Map<string, string>([['source', definition.source]]);
  for (const join of definition.joins ?? []) {
    if (typeof join !== 'object' || join === null) return null;
    const value = join as { name?: unknown; source?: unknown };
    if (typeof value.name !== 'string' || typeof value.source !== 'string' || aliases.has(value.name)) return null;
    aliases.set(value.name, value.source);
  }
  const grants = new Map<string, ReadonlySet<string>>();
  for (const [alias, source] of aliases) {
    const columns = await sourceColumns(session, identity, source, policy, context);
    if (columns === null) return null;
    grants.set(alias, columns);
  }
  return grants;
}

export async function validateMetricDependencies(session: TenantSession, identity: ResolvedIdentity, dependencies: MetricDependency[] | undefined, policy: DecideOptions, context: {requestId:string;traceId?:string}): Promise<boolean> {
  for (const dependency of dependencies ?? []) {
    if (!isMetricDependency(dependency) || dependency.resource.tenantId !== session.tenantId || dependency.resource.workspaceId !== identity.principal.workspaceId) return false;
    let definition: { source?: unknown; joins?: unknown };
    if (dependency.mode === 'draft') {
      if (identity.delegate || identity.principal.delegatedSubjectId || dependency.subjectId !== identity.principal.subjectId) return false;
      const row = (await session.query<{ definition: MetricViewDefinition; state: string; revision: number; owner_subject_id: string }>('SELECT definition,state,revision,owner_subject_id FROM transformacao.metric_views WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3', [session.tenantId, identity.principal.workspaceId, dependency.resource.id])).rows[0];
      if (dependency.revision === null) {
        if (row) return false;
      } else {
        if (!row || row.state === 'retired' || row.revision !== dependency.revision || row.owner_subject_id !== identity.principal.subjectId || !isValid('MetricViewDefinition', row.definition)) return false;
        const savedGrants = await sourceGrants(session, identity, row.definition, policy, context);
        if (!savedGrants || !metricDefinitionReadable(row.definition, savedGrants)) return false;
      }
      const { decision } = await decideAndAudit(session, identity, { resource: {...dependency.resource, version:'current'}, operation: dependency.revision === null ? 'create' : 'write', purpose: identity.principal.purpose }, context, policy);
      if (!decision.allow) return false;
      definition = dependency.definition;
    } else {
      if (!/^[1-9][0-9]{0,8}$/.test(dependency.resource.version)) return false;
      const row = (await session.query<{definition:unknown;state:string;published_version:number|null}>(        'SELECT versioned.definition,current.state,current.published_version FROM transformacao.metric_views current JOIN transformacao.metric_view_versions versioned ON versioned.tenant_id=current.tenant_id AND versioned.workspace_id=current.workspace_id AND versioned.metric_id=current.metric_id AND versioned.version_no=$4 WHERE current.tenant_id=$1 AND current.workspace_id=$2 AND current.metric_id=$3', [session.tenantId, identity.principal.workspaceId, dependency.resource.id, Number(dependency.resource.version)])).rows[0];
      if (!row || row.state === 'retired' || row.published_version !== Number(dependency.resource.version) || digest(row.definition) !== dependency.digest) return false;
      const { decision } = await decideAndAudit(session, identity, { resource: dependency.resource, operation: 'read', purpose: identity.principal.purpose }, context, policy);
      if (!decision.allow) return false;
      definition = row.definition as { source?: unknown; joins?: unknown };
    }
    const grants = await sourceGrants(session, identity, definition, policy, context);
    if (!grants || dependency.mode === 'draft' && !metricDefinitionReadable(dependency.definition, grants)) return false;
    // Columns qualified by alias avoid confusing joins with the main source.
    for (const requested of dependency.requiredColumns) {
      const dot = requested.indexOf('.');
      const alias = dot < 0 ? 'source' : requested.slice(0, dot);
      const column = dot < 0 ? requested : requested.slice(dot + 1);
      if (!column || column.includes('.') || !grants.get(alias)?.has(column)) return false;
    }
  }
  return true;
}
