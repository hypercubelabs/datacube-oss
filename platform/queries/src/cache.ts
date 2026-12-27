// Authorized SQL result cache (DAT-92). The key is never an authorization: every read
// gets access to Catalog before the lookup and the clone revalidates again in Catalog.
import type { TenantSession } from '@datacube/db';
import { digest } from '@datacube/contracts-ts';
import type { ExecutionSpec, ResourceRef } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships } from '@datacube/identity';
import type { CatalogService, DatasetAccess } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';
import type { QueriesContext } from './service.ts';
import { tokenize } from './sqlnames.ts';

/** Governance digest without any applicable rules (even Catalog `emptyDataPolicyDigest` value). */
const noGovernanceRules = digest([]);

export interface CacheCandidate {
  fingerprint: string;
  runId: string;
  originRunId: string;
  expiresAt: string;
  outputBytes: number;
}

const maxEntries = 1000;
const maxBytes = 100 * 1024 * 1024;
const pendingMaxAgeMs = 60 * 60 * 1000;

/**
 * * Tokeniza only SQL code. Comments and literals do not activate bypass; quote
 * identifiers are treated as identifiers, but not as functions by themselves.
 */
export function deterministicSql(sql: string): boolean {
  // Reuse the executor's lecher: E'...' with escapes, dollar
  // quotes and nested comments cannot hide a real volatile call.
  const tokens = tokenize(sql);
  const words = tokens.filter(token => token.type === 'word').map(token => token.value.toLowerCase());
  if (!['select', 'with'].includes(words[0] ?? '')) return false;
  const prohibited = new Set(['now', 'current_timestamp', 'current_date', 'current_time', 'localtimestamp', 'localtime', 'current_user', 'session_user', 'user', 'random', 'rand', 'uuid', 'uuidv4', 'gen_random_uuid', 'read_csv', 'read_parquet', 'read_json', 'httpfs', 'postgres_scan', 'sqlite_scan', 'range', 'generate_series', 'unnest']);
  const deterministicFunctions = new Set(['count', 'sum', 'avg', 'min', 'max', 'coalesce', 'nullif', 'lower', 'upper', 'trim', 'ltrim', 'rtrim', 'length', 'substr', 'substring', 'replace', 'concat', 'round', 'abs', 'floor', 'ceil', 'cast', 'try_cast', 'date_trunc', 'extract', 'decimal', 'numeric', 'varchar']);
  const parenthesizedSyntax = new Set(['as', 'in', 'over', 'filter', 'exists']);
  if (words.some(word => prohibited.has(word) || ['sample', 'tablesample', 'reservoir', 'bernoulli'].includes(word))) return false;
  let end = 0;
  for (let at = 0; at <= tokens.length; at++) {
    const token = tokens[at];
    const gap = sql.slice(end, token?.start ?? sql.length);
    let depth = 0;
    for (let p = 0; p < gap.length; p++) {
      if (!depth && gap[p] === '-' && gap[p + 1] === '-') { while (p < gap.length && gap[p] !== '\n') p++; }
      else if (gap[p] === '/' && gap[p + 1] === '*') { depth++; p++; }
      else if (depth && gap[p] === '*' && gap[p + 1] === '/') { depth--; p++; }
    }
    if (depth) return false;
    if (!token) break;
    end = token.end;
    if (tokens[at + 1]?.type !== 'p' || tokens[at + 1]?.value !== '(') continue;
    if (token.type === 'str') return false;
    if (token.type !== 'word' && token.type !== 'id') continue;
    // A qualified function can be UDF with the same name as a pure buildin.
    if (tokens[at - 1]?.type === 'p' && tokens[at - 1]?.value === '.') return false;
    const name = token.value.toLowerCase();
    if (!deterministicFunctions.has(name) && !(token.type === 'word' && parenthesizedSyntax.has(name))) return false;
  }
  return true;
}

function sourceShape(input: ExecutionSpec, access: DatasetAccess[]) {
  return input.inputs.map((snapshot, index) => {
    const entry = access[index]!;
    return {
      resource: snapshot.resource, snapshotId: snapshot.snapshotId, digest: snapshot.digest,
      allowedColumns: [...entry.decision.allowedColumns].sort(), rowFilterDigest: entry.decision.rowFilterDigest,
      governanceDigest: entry.governance?.digest ?? 'none', policyVersion: entry.decision.policyVersion,
    };
  });
}

/** Canon form without requestId, idempotency key or session maturity. */
export async function cacheFingerprint(session: TenantSession, identity: ResolvedIdentity, query: ResourceRef, spec: ExecutionSpec, access: DatasetAccess[]): Promise<string> {
  const workspaces = [...new Set([identity.principal.workspaceId, ...spec.inputs.map(input => input.resource.workspaceId)])].sort();
  const members = await Promise.all([identity.principal.subjectId, identity.delegate?.subjectId].filter((id): id is string => id !== undefined).map(async subjectId =>
    (await findMemberships(session, subjectId)).filter(member => member.state === 'active' && workspaces.includes(member.workspaceId)).map(member => ({
      subjectId: member.subjectId, subjectKind: member.subjectKind, workspaceId: member.workspaceId,
      groups: [...member.groups].sort(), revision: member.revision,
    }))));
  return digest({ format: 'query-result-cache-v1', tenantId: session.tenantId, workspaceId: identity.principal.workspaceId,
    query, executableDigest: spec.definitionDigest, runtime: spec.runtime, runtimeDigest: spec.runtimeDigest,
    dialect: spec.engineCapability, parameters: spec.parameters, budget: spec.budget, snapshots: sourceShape(spec, access),
    catalogExecutionPolicyVersion: spec.policyVersion,
    identity: { subjectId: spec.principal.subjectId, subjectKind: spec.principal.subjectKind, workspaceId: spec.principal.workspaceId,
      groups: [...(spec.principal.groups ?? [])].sort(), purpose: spec.principal.purpose ?? null,
      delegatedSubjectId: spec.principal.delegatedSubjectId ?? null,
      delegateGroups: identity.delegate ? [...identity.delegate.groups].sort() : [] },
    memberships: members.flat().sort((a, b) => a.workspaceId.localeCompare(b.workspaceId) || a.subjectId.localeCompare(b.subjectId)),
  });
}

export async function authorizeCacheSources(catalog: Pick<CatalogService, 'datasetAccess'>, session: TenantSession, identity: ResolvedIdentity, spec: ExecutionSpec, context: QueriesContext): Promise<DatasetAccess[] | Denied> {
  const access: DatasetAccess[] = [];
  for (const input of spec.inputs) {
    const current = await catalog.datasetAccess(session, identity, input.resource.id, { ...context, datasetWorkspaceId: input.resource.workspaceId });
    if (current instanceof Denied) return current;
    // Only the snapshot that admission arrested is eligible. New heads do not replace the entry.
    if (current.snapshot.snapshotId !== input.snapshotId || current.snapshot.digest !== input.digest) return new Denied(403, 'policy_revoked');
    // The current Catalog contract exposes only a governance digest, not
    // the deterministic of mask/filter functions. Until this capacity exists,
    // any rule governed is safe bypass; we never freeze UDF/relogio.
    // `restricted` connects with any policy in the scope (e.g. one from the catalog that does
    // not contain any column of this table); there is only UDF/mascara to freeze when some
    // rule applies, and then the digest ceases to be the void.
    if (current.governance?.restricted && current.governance.digest !== noGovernanceRules) return new Denied(403, 'forbidden');
    access.push(current);
  }
  return access;
}

/** Removes dead candidates and limits the desktop without touching Catalog results. */
async function lockQueryCache(session: TenantSession, workspaceId: string): Promise<void> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`query-result-cache\n${session.tenantId}\n${workspaceId}`]);
}

export async function pruneQueryCache(session: TenantSession, workspaceId: string, now: Date): Promise<void> {
  await lockQueryCache(session, workspaceId);
  await session.query(`DELETE FROM transformacao.query_result_cache WHERE tenant_id=$1 AND workspace_id=$2 AND (expires_at <= $3 OR (state <> 'ready' AND created_at < $4))`, [session.tenantId, workspaceId, now, new Date(now.getTime() - pendingMaxAgeMs)]);
  await session.query(`WITH excess AS (SELECT fingerprint FROM transformacao.query_result_cache WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at DESC OFFSET $3)
    DELETE FROM transformacao.query_result_cache c USING excess WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.fingerprint=excess.fingerprint`, [session.tenantId, workspaceId, maxEntries]);
  // Pending already counts on the entrance limit; without result it does not occupy cache bytes.
  await session.query(`WITH ordered AS (SELECT fingerprint, sum(CASE WHEN state='ready' THEN output_bytes ELSE 0 END) OVER (ORDER BY created_at DESC) total FROM transformacao.query_result_cache WHERE tenant_id=$1 AND workspace_id=$2), excess AS (SELECT fingerprint FROM ordered WHERE total > $3)
    DELETE FROM transformacao.query_result_cache c USING excess WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.fingerprint=excess.fingerprint`, [session.tenantId, workspaceId, maxBytes]);
}

export async function findCacheCandidate(session: TenantSession, workspaceId: string, fingerprint: string, now: Date): Promise<CacheCandidate | null> {
  const row = (await session.query<{ fingerprint:string; run_id:string; origin_run_id:string; expires_at:Date; output_bytes:number }>(
    `SELECT fingerprint, run_id, origin_run_id, expires_at, output_bytes FROM transformacao.query_result_cache WHERE tenant_id=$1 AND workspace_id=$2 AND fingerprint=$3 AND state='ready' AND expires_at > $4 ORDER BY ready_at DESC LIMIT 1`,
    [session.tenantId, workspaceId, fingerprint, new Date(now.getTime() + 30_000)])).rows[0];
  return row ? { fingerprint: row.fingerprint, runId: row.run_id, originRunId: row.origin_run_id, expiresAt: row.expires_at.toISOString(), outputBytes: row.output_bytes } : null;
}

export async function registerCacheCandidate(session: TenantSession, workspaceId: string, fingerprint: string, query: ResourceRef, runId: string, now: Date): Promise<void> {
  // Without ready source, the latest calculation can replace a candidate that
  // falhou/ficou pending; an old failure does not block the cache for an hour.
  await pruneQueryCache(session, workspaceId, now);
  await session.query(`INSERT INTO transformacao.query_result_cache (tenant_id,workspace_id,fingerprint,query_ref,run_id,origin_run_id,state,created_at) VALUES ($1,$2,$3,$4,$5,$5,'pending',$6)
    ON CONFLICT (tenant_id,workspace_id,fingerprint) DO UPDATE SET query_ref=EXCLUDED.query_ref,run_id=EXCLUDED.run_id,origin_run_id=EXCLUDED.origin_run_id,state='pending',created_at=EXCLUDED.created_at,output_digest=NULL,output_bytes=NULL,expires_at=NULL,ready_at=NULL
    WHERE query_result_cache.state <> 'ready' OR query_result_cache.expires_at <= $6 + interval '30 seconds'`, [session.tenantId, workspaceId, fingerprint, JSON.stringify(query), runId, now]);
  await pruneQueryCache(session, workspaceId, now);
}

/** Reconfigure the candidate envelope before the commit persists result. */
export async function candidateEnvelopeStillCurrent(catalog: Pick<CatalogService, 'datasetAccess'>, session: TenantSession, identity: ResolvedIdentity, workspaceId: string, runId: string, spec: ExecutionSpec, context: QueriesContext): Promise<boolean> {
  // The same order is valid on admission and no commit: workspace advisor
  // before any index line, including the candidate still pending.
  await lockQueryCache(session, workspaceId);
  const row = (await session.query<{ fingerprint:string; query_ref:ResourceRef }>('SELECT fingerprint, query_ref FROM transformacao.query_result_cache WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND state=\'pending\' FOR UPDATE', [session.tenantId, workspaceId, runId])).rows[0];
  if (!row) return true;
  const query = row.query_ref;
  if (!query || query.tenantId !== session.tenantId || query.workspaceId !== workspaceId || query.kind !== 'query') return false;
  const access = await authorizeCacheSources(catalog, session, identity, spec, context);
  if (access instanceof Denied) return false;
  return (await cacheFingerprint(session, identity, query, spec, access)) === row.fingerprint;
}

/** It is only called after storeDerivedResult has ended in the same commit transaction. */
export async function activateCacheCandidate(session: TenantSession, workspaceId: string, runId: string, outputDigest: string, outputBytes: number, expiresAt: string, now: Date): Promise<void> {
  await lockQueryCache(session, workspaceId);
  const until = new Date(Math.min(Date.parse(expiresAt), now.getTime() + 24 * 60 * 60 * 1000));
  if (!Number.isFinite(until.getTime()) || until.getTime() - now.getTime() < 30_000 || outputBytes < 0 || outputBytes > maxBytes) return;
  await session.query(`UPDATE transformacao.query_result_cache SET state='ready', output_digest=$4, output_bytes=$5, expires_at=$6, ready_at=$7 WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND state='pending'`, [session.tenantId, workspaceId, runId, outputDigest, outputBytes, until, now]);
  await pruneQueryCache(session, workspaceId, now);
}
