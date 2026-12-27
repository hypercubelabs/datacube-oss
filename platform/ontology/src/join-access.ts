// The junction is a reading of the AGORA dataset: hidden, filtered or masked keys hide the whole relationship.
import { Denied } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { RelationInfo } from './model.ts';
import type { Runtime, OntologyContext } from './runtime.ts';

export async function joinAccess(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, relation: RelationInfo, context: OntologyContext): Promise<{ columns: ReadonlySet<string> } | null> {
  const backing = relation.backing;
  if (!backing) return {columns: new Set()};
  const access = await rt.catalog.datasetAccess(s, identity, backing.dataset.id, context);
  if (access instanceof Denied || access.rowFilter !== null || access.decision.rowFilterDigest !== null) return null;
  const allowed = new Set(access.decision.allowedColumns), mask = access.governance?.maskedColumns;
  if (access.governance && access.governance.sql(()=>'$1').predicate !== 'TRUE') return null;
  if (!allowed.has(backing.sourceColumn) || !allowed.has(backing.targetColumn) || mask?.has(backing.sourceColumn) || mask?.has(backing.targetColumn)) return null;
  return {columns:new Set(backing.properties.filter(p=>allowed.has(p.name) && !mask?.has(p.name)).map(p=>p.name))};
}
