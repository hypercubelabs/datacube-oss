import { Denied, assetNames, ownQueryRowCounts } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { QueryHistoryItem, QueryHistoryPage, QueryProfile, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { alertQueryPrefix, editorStatementPrefix, isInternalQuery } from '@datacube/queries';
import type { QueriesService } from '@datacube/queries';
import { ownQueryProfile, ownQueryProfiles, pageLimit } from '@datacube/runs';
import type { RequestContext, RunsService } from '@datacube/runs';
import { cursorCodec } from './cursor.ts';
import { queryHistorySources, queryHistoryStatementTypes, statementType } from './statement.ts';
import type { QueryHistorySource, QueryHistoryStatementType } from './statement.ts';

export const queryHistoryStates = ['accepted', 'queued', 'preparing', 'running', 'committing', 'succeeded', 'cancel_requested', 'failed', 'canceled', 'expired'] as const;
/**
 * * List filters (DAT-63, DAT-263). Reference filters enter here and are applied to the server before the page: status (one or several), minimum
 * duration, computer (pool), command type (Statement), source (Source), Status ID (run ID), order by duration. Lists come in separated by comma.
 */
export interface QueryHistoryFilter {
  status?: string; statuses?: string | readonly string[]; user?: string; from?: string; to?: string; limit?: number; cursor?: string;
  durationMin?: string | number; compute?: string | readonly string[]; statementTypes?: string | readonly string[]; sources?: string | readonly string[];
  statementId?: string; sort?: string; direction?: string;
}
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
function list<T extends string>(value: string | readonly string[] | undefined, field: string, allowed: (v: string) => boolean, max: number): T[] {
  if (value === undefined) return [];
  const items = typeof value === 'string' ? value.split(',') : [...value];
  if (!items.length || items.length > max || items.some(item => typeof item !== 'string' || !allowed(item))) throw invalid(field);
  return [...new Set(items)].sort() as T[];
}

function instant(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  // Same UTC format as the contract; Date alone would normalize impossible days.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) throw invalid(field);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) throw invalid(field);
  return date.toISOString();
}

export function normalizeFilter(query: QueryHistoryFilter) {
  if (query.status !== undefined && !(queryHistoryStates as readonly string[]).includes(query.status)) throw invalid('status');
  if (query.user !== undefined && query.user !== 'me' && query.user !== 'all') throw invalid('user');
  const from = instant(query.from, 'from');
  const to = instant(query.to, 'to');
  if (from !== undefined && to !== undefined && from >= to) throw invalid('to');
  const isState = (v: string) => (queryHistoryStates as readonly string[]).includes(v);
  const statuses = list<QueryHistoryItem['status']>(query.statuses, 'statuses', isState, queryHistoryStates.length);
  let durationMin: number | undefined;
  if (query.durationMin !== undefined) {
    durationMin = typeof query.durationMin === 'number' ? query.durationMin : /^[0-9]{1,12}$/.test(query.durationMin) ? Number(query.durationMin) : NaN;
    if (!Number.isSafeInteger(durationMin) || durationMin < 0 || durationMin > 31_536_000_000) throw invalid('durationMin');
  }
  const compute = list<string>(query.compute, 'compute', v => ID.test(v), 50);
  const statementTypes = list<QueryHistoryStatementType>(query.statementTypes, 'statementTypes', v => (queryHistoryStatementTypes as readonly string[]).includes(v), queryHistoryStatementTypes.length);
  const sources = list<QueryHistorySource>(query.sources, 'sources', v => (queryHistorySources as readonly string[]).includes(v), queryHistorySources.length);
  if (query.statementId !== undefined && !ID.test(query.statementId)) throw invalid('statementId');
  if (query.sort !== undefined && query.sort !== 'created' && query.sort !== 'duration') throw invalid('sort');
  if (query.direction !== undefined && query.direction !== 'desc' && query.direction !== 'asc') throw invalid('direction');
  // The direction only applies in order by duration; the standard order is always from the newest request to the oldest.
  const sort = query.sort === 'duration' ? 'duration' as const : 'created' as const, direction = sort === 'duration' && query.direction === 'asc' ? 'asc' as const : 'desc' as const;
  return {
    status: query.status as QueryHistoryItem['status'] | undefined, statuses, user: query.user ?? 'me', from, to, limit: pageLimit(query.limit),
    durationMin, compute, statementTypes, sources, statementId: query.statementId, sort, direction,
  };
}

export type QueryHistoryDetailedPage = { items: Array<QueryHistoryPage['items'][number] & { datasets: ReadonlyArray<ResourceRef> }>; nextCursor: string | null };

export function createQueryHistoryService(options: { runs: Pick<RunsService, 'listQueryRuns'>; queries: Pick<QueriesService, 'get' | 'statementOrigin'>; cursorKey: Uint8Array }) {
  const codec = cursorCodec(options.cursorKey);
  return {
    list: (session: TenantSession, identity: ResolvedIdentity, query: QueryHistoryFilter, context: RequestContext): Promise<QueryHistoryPage> =>
      run(session, identity, query, context, false) as Promise<QueryHistoryPage>,
    // Internal usage (insights): same list revalidation, but also returns the already read dataset declaration without new queries.get.
    listWithDatasets: (session: TenantSession, identity: ResolvedIdentity, query: QueryHistoryFilter, context: RequestContext): Promise<QueryHistoryDetailedPage> =>
      run(session, identity, query, context, true) as Promise<QueryHistoryDetailedPage>,
    /**
     * * Query profile (DAT-275, SQL-24) of a history run: the same reading from the list (run and version of the query that the person reads now) and, like rowCount, only for those who
     * requested the run. Run that does not appear to the person, to another person or without profile (roding, from cache, failed or old) answers 404.
     */
    async profile(session: TenantSession, identity: ResolvedIdentity, runId: string, context: RequestContext): Promise<QueryProfile> {
      if (!ID.test(runId)) throw new Refusal(404, 'not_found');
      const page = await run(session, identity, { user: 'all', statementId: runId, limit: 1 }, context, false) as QueryHistoryPage;
      const found = page.items.find(item => item.run.id === runId) ? await ownQueryProfile(session, identity.principal.workspaceId, identity.principal.subjectId, runId) : null;
      if (!found) throw new Refusal(404, 'not_found');
      return found;
    },
  };
  async function run(session: TenantSession, identity: ResolvedIdentity, query: QueryHistoryFilter, context: RequestContext, detailed: boolean): Promise<QueryHistoryPage | QueryHistoryDetailedPage> {
      const filter = normalizeFilter(query);
      const { principal } = identity;
      const binding = digest({ tenantId: session.tenantId, workspaceId: principal.workspaceId, subjectId: principal.subjectId, delegate: identity.delegate?.subjectId ?? null, filter });
      let cursor = query.cursor === undefined ? undefined : codec.decode(query.cursor, binding);
      const items: Array<QueryHistoryItem & { datasets?: ReadonlyArray<ResourceRef> }> = [];
      const done = async (next: string | null) => {
        // File name (Source column) and returned lines (Rows), one reading of each per page, only of the items that have already passed through the query reading.
        // The lines are those of the result recorded in the commit and come out only for those who ordered the run; someone else's run is left unmeasured (null).
        // The SQL Editor snippet takes the name of the saved query from where it came out.
        const names = await assetNames(session, principal.workspaceId, 'query', items.map(item => item.originQuery?.id ?? item.query.id));
        const counts = await ownQueryRowCounts(session, principal.workspaceId, principal.subjectId, items.map(item => item.run.id));
        // Query profile (DAT-275, SQL-24): the same cut of the lines, only in the person's own runs.
        const profiles = await ownQueryProfiles(session, principal.workspaceId, principal.subjectId, items.map(item => item.run.id));
        for (const item of items) { item.queryName = names.get(item.originQuery?.id ?? item.query.id) ?? null; item.rowCount = counts.get(item.run.id) ?? item.rowCount; item.hasProfile = profiles.has(item.run.id); }
        return detailed ? { items, nextCursor: next } as QueryHistoryDetailedPage : assertValid<QueryHistoryPage>('QueryHistoryPage', { items: items.map(({ datasets: _d, ...item }) => item), nextCursor: next });
      };
      // Work limited by request. Empty page with cursor can occur if there are only refusals.
      for (let block = 0; block < 10; block += 1) {
        const page = await options.runs.listQueryRuns(session, identity, {
          ...(filter.status !== undefined ? { status: filter.status } : {}), ...(filter.statuses.length ? { statuses: filter.statuses } : {}),
          ...(filter.user === 'me' ? { subjectId: principal.subjectId } : {}),
          ...(filter.from !== undefined ? { from: filter.from } : {}), ...(filter.to !== undefined ? { to: filter.to } : {}),
          ...(filter.durationMin !== undefined ? { durationMin: filter.durationMin } : {}), ...(filter.compute.length ? { poolIds: filter.compute } : {}),
          ...(filter.statementId !== undefined ? { runId: filter.statementId } : {}), sort: filter.sort, direction: filter.direction,
          limit: filter.limit, ...(cursor !== undefined ? { cursor } : {}),
        }, context);
        for (let index = 0; index < page.items.length; index += 1) {
          const { position, ...candidate } = page.items[index]!;
          // Internal queries are left out, except SQL of alerts (evaluations and previews of the alert editor) and SQL Editor (Run selected, Run all states,
          // DAT-275 SQL-04): run in the warehouse and appear here, as in the reference. The excerpt is private: only those who have rotated it read it (queries.get).
          const editorStatement = candidate.query.id.startsWith(editorStatementPrefix);
          if (isInternalQuery(candidate.query.id) && !candidate.query.id.startsWith(alertQueryPrefix) && !editorStatement) continue;
          const source: QueryHistorySource = candidate.query.id.startsWith(alertQueryPrefix) ? 'alert' : 'query';
          if (filter.sources.length && !filter.sources.includes(source)) continue;
          const saved = await options.queries.get(session, identity, candidate.query.id, candidate.query.version, context);
          if (saved instanceof Denied) continue;
          // Never accept reply from another query, version, tenant or workspace.
          if (saved.ref.kind !== 'query' || saved.ref.id !== candidate.query.id || saved.ref.version !== candidate.query.version || saved.ref.tenantId !== session.tenantId || saved.ref.workspaceId !== principal.workspaceId) continue;
          // Statement: The type leaves the SQL that the person can read after authorization; filtering would first reveal the type of query denied.
          const type = statementType(saved.sql);
          if (filter.statementTypes.length && !filter.statementTypes.includes(type)) continue;
          // Excerpt: the query saved from where it came from (name and link in Source), if the person still reads it.
          const originQuery = editorStatement ? await options.queries.statementOrigin(session, identity, candidate.query.id, context) : undefined;
          items.push({ ...candidate, query: saved.ref, sql: saved.sql, statementType: type, source, ...(originQuery !== undefined ? { originQuery } : {}), ...(detailed ? { datasets: saved.datasets } : {}) });
          if (items.length === filter.limit) {
            const next = index < page.items.length - 1 ? position : page.nextCursor;
            return done(next === null ? null : codec.encode(next, binding));
          }
        }
        if (page.nextCursor === null) return done(null);
        cursor = page.nextCursor;
      }
      // Policy is always reassessed on the next page, even with cursor issued before revocation.
      return done(cursor === undefined ? null : codec.encode(cursor, binding));
  }
}
export type QueryHistoryService = ReturnType<typeof createQueryHistoryService>;
