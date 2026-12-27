// DAT-303: The scope of the API token is also within Tess. Invoking a token carries its families (meta.tokenScopes) to the worker, and each tool and source
// requires the family of the data it touches. A `tess` family token only talks, but does not read the person's data. Person's session does not pass through here.
export interface TokenScope { readonly family: string; readonly access: 'read' | 'write' }
export interface ScopeNeed { readonly family: string; readonly access: 'read' | 'write' }

/** Default agent tool -> family and access that the token needs to have (write copper read). */
const toolNeeds: Readonly<Record<string, ScopeNeed>> = {
  object: { family: 'ontologia', access: 'read' }, relation: { family: 'ontologia', access: 'read' }, query_objects: { family: 'ontologia', access: 'read' },
  saved_query: { family: 'dados', access: 'read' }, dataset: { family: 'dados', access: 'read' }, find_tables: { family: 'dados', access: 'read' },
  run_sql: { family: 'dados', access: 'read' }, semantic_search: { family: 'dados', access: 'read' }, policy_search: { family: 'fundacao', access: 'read' },
  memory_recall: { family: 'tess', access: 'read' }, call_function: { family: 'ontologia', access: 'write' }, propose_action: { family: 'acoes', access: 'write' },
  discover_capabilities: { family: 'tess', access: 'read' },
};
/** Catalog capability (jobs, dashboards, connectors, MCP...): acts beyond data reading, then asks for writing in the Tess family. */
const capabilityNeed: ScopeNeed = { family: 'tess', access: 'write' };
/** The family follows the reference, including when the source comes from a recorded result. */
export function sourceNeed(kind: string): ScopeNeed {
  switch (kind) {
    case 'object':
    case 'object-type':
    case 'relation':
      return { family: 'ontologia', access: 'read' };
    case 'knowledge-chunk':
      return { family: 'fundacao', access: 'read' };
    case 'memory':
      return { family: 'tess', access: 'read' };
    case 'capability-result':
      return capabilityNeed; // Readings of runs and pipelines also confer the family of the source.
    default:
      return { family: 'dados', access: 'read' };
  }
}
const families: ReadonlySet<string> = new Set(['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao']);
/** The owner of the capacity in the catalogue ("Applications") -> family of the token ("apps"). Unknown owner does not correspond to any scope. */
function ownerFamily(owner: string): string {
  const family = owner.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return families.has(family) ? family : 'desconhecida';
}
/**
 * * What the token needs besides Tess for USAR a capacity. Proposal asks for writing in the family of those who will receive the order. MCP and connector
 * bring or take data from external system, which counts as Data: reading to consult, written to propose a change. Run and pipeline readings have their own rule.
 */
export function capabilityNeeds(entry: { owner: string; mode: string; mcp?: unknown; connector?: unknown }): readonly ScopeNeed[] {
  const access = entry.mode === 'read' ? 'read' : 'write';
  if (entry.mcp || entry.connector) return [capabilityNeed, { family: 'dados', access }];
  return access === 'write' ? [capabilityNeed, { family: ownerFamily(entry.owner), access }] : [];
}
/** What the token needs for RELER is an already recorded result of MCP or connector. */
export const externalEvidenceNeed: ScopeNeed = { family: 'dados', access: 'read' };
/** Reread a saved proposal: read in the owner family. */
export function proposalEvidenceNeed(owner: string): ScopeNeed {
  return { family: ownerFamily(owner), access: 'read' };
}
export const sqlExecutionNeeds: readonly ScopeNeed[] = [
  { family: 'transformacao', access: 'write' },
  { family: 'fundacao', access: 'write' },
];
export function toolNeed(name: string, isCapability: boolean): ScopeNeed {
  return toolNeeds[name] ?? (isCapability ? capabilityNeed : { family: 'tess', access: 'write' });
}
/** Without scopes (person's session): everything is valid; with scopes: the family with equal or greater access. */
export function tokenAllows(scopes: ReadonlyArray<TokenScope> | undefined, need: ScopeNeed): boolean {
  if (!scopes) return true;
  return scopes.some(s => s.family === need.family && (s.access === 'write' || need.access === 'read'));
}

export interface QueuedAuthorization {
  authorizationOrigin?: unknown;
  tokenScopes?: unknown;
}

/** A session is only valid when registered on admission. Valid recordings prove token origin. */
export function queuedAuthorization(meta: QueuedAuthorization | null): { tokenScopes?: readonly TokenScope[] } | null {
  if (!meta) return null;
  const { authorizationOrigin, tokenScopes } = meta;
  if (authorizationOrigin === 'session') return tokenScopes === undefined ? {} : null;
  if (authorizationOrigin !== 'token' && authorizationOrigin !== undefined) return null;
  if (!Array.isArray(tokenScopes) || !tokenScopes.every((scope): scope is TokenScope =>
    scope !== null && typeof scope === 'object' && typeof scope.family === 'string' && scope.family.length > 0 &&
    (scope.access === 'read' || scope.access === 'write'))) return null;
  return { tokenScopes };
}
