// Authorized search (DAT-30, A04). The index (fundacao.search_index) is DERIVADO: you can delay, advance or stay with
// item already deleted or deleted. That's why the authorization takes place in CONSULTA, in the same SQL that filters,
// pages and decides the continuation: what the subject cannot read today (current rule, workspace, exclusion ledger) never
// It's returned, it's not counted, it's not shown as "there are more pages."
import type { TenantSession } from '@datacube/db';
import { withAccountScope, withWorkspaceScope } from '@datacube/db';
import { record } from '@datacube/audit';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { SearchPage } from '@datacube/contracts-ts';
import { currentPolicyVersion, subjectClause } from '@datacube/policy';
import type { ResolvedIdentity } from '@datacube/identity';
import { signCursor, verifyCursor } from './cursor.ts';
import {searchSelections} from './selection-filters.ts';
import type {SearchSelectionRequest,SearchSelections} from './selection-filters.ts';

export const searchOrder = 'title:asc';
export const relevanceOrder = 'relevance:desc';
export const defaultLimit = 100;
export const maxLimit = 1000;
export const maxQueryLength = 256;

/**
 * * "Live" conference that the owner of a concept records: it receives the ids from the page (of the type of item that requested the conference) and returns those that
 * still exist and were not deleted. It is the door of the owner (function of his package called in the API composition), never SQL of the Foundation in the schema of others.
 */
export type LiveCheck = (session: TenantSession, workspaceId: string, ids: string[]) => Promise<ReadonlySet<string>>;
/** Owner port for permissions that cannot be demonstrated by the index (e.g. USE CATALOG/SCHEMA). */
export interface SearchMetadata { name?: string; path?: string | null; kind?: string; ownerSubjectId?:string|null; }
export type Revalidation = ReadonlySet<string> | ReadonlyMap<string, SearchMetadata>;
export type RevalidateCheck = (session: TenantSession, identity: ResolvedIdentity, items: readonly SearchIndexItem[], context: SearchContext) => Promise<Revalidation>;
export interface SearchIndexItem { kind: string; id: string; workspaceId?:string }
export const searchItemKey=(item:SearchIndexItem)=>`${item.workspaceId?item.workspaceId+'\u0000':''}${item.kind}\u0000${item.id}`;
export interface SearchFilters extends Partial<Omit<SearchSelections,'owners'>> { tags:Array<{key:string;value?:string}>;certification?:'certified'|'deprecated';queryableOnly:boolean;catalog?:string;schema?:string;
  /** DAT-248 (CAT-18): domain by domain tag (as in Discover) and site in Catalog (catalogue or catalog.schema containing object). */
  domain?:string;location?:string }
/** Current filters by the owner, applied only to items already authorized and before contar/paginar. */
export type SearchFilterCheck=(s:TenantSession,i:ResolvedIdentity,items:readonly SearchIndexItem[],filters:SearchFilters,ctx:SearchContext)=>Promise<ReadonlySet<string>>;

/**
 * * INTERNO limit of rough lines blocks that a page examines to fill the limit after the live conference. It exists only to limit the cost; the caller does not
 * see it: when arriving in it the page comes out short with cursor, equal to any short page, without signal that tells how many items were refused.
 */
export const maxLiveRounds = 100;

export interface SearchServiceOptions {
  /** HMAC key of cursors (minimum 32 bytes) from the installation's secret. */
  cursorKey: Uint8Array;
  /** HMAC key of the policy version (the same as the decision and session for the versions to match). */
  policyVersionKey: Uint8Array;
  /** Cursor and page validity in seconds (30 to 3600). Standard 600. */
  cursorTtlSeconds?: number;
  /** Live Conferences by name (`IndexAuthorization.liveCheck`). Item that asks for an unregistered conference does not appear (closed failure). */
  live?: Record<string, LiveCheck>;
  /** Items that ask for this door will go away if it is not installed (closed failure). */
  revalidate?: Record<string, RevalidateCheck>;
  filters?:SearchFilterCheck;
  /** Markings (DAT-117): owner port; returns `searchKey` of items that the subject cannot see due to lack of marking. Applied before counting and paginate. */
  hidden?:(s:TenantSession,i:ResolvedIdentity,items:ReadonlyArray<{kind:string;id:string;workspaceId:string;searchKey:string}>)=>Promise<ReadonlySet<string>>;
  popularity?:(s:TenantSession,i:ResolvedIdentity,ctx:SearchContext)=>Promise<ReadonlyMap<string,number>>;
  /** Catalog internal port; never accept workspace informed by the client. */
  catalogScope?:(s:TenantSession,i:ResolvedIdentity)=>Promise<{workspaceIds:string[];policyVersion:string}>;
  now?: () => Date;
}

export interface SearchRequest extends SearchSelectionRequest {
  q?: string;
  cursor?: string;
  limit?: number;
  /** Accepted types from the client closed list; index does not translate them. */
  types?: string[];
  owner?: string;
  updatedAfter?: string;
  updatedBefore?: string;
  mode?: 'prefix' | 'fulltext';
  sort?: 'relevance' | 'title'|'popularity';
  catalog?:string;
  schema?:string;
  tag?:string|string[];
  certification?:'certified'|'deprecated';
  queryableOnly?:boolean;
  domain?:string;
  location?:string;
  /** DAT-248 (GOV-06): current = only the session workspace; all (default) = also linked catalogs in which the subject is a member. */
  scope?:'current'|'all';
}

export interface SearchContext {
  requestId: string;
  traceId?: string;
}

export interface SearchService {
  query(session: TenantSession, identity: ResolvedIdentity, request: SearchRequest, context: SearchContext): Promise<SearchPage>;
}

interface Row {
  workspace_id:string;
  resource_kind: string;
  resource_id: string;
  resource_version: string;
  title: string;
  snippet: string;
  live_check: string | null;
  revalidate_check: string | null;
  owner_subject_id: string | null;
  resource_path: string | null;
  source_updated_at: Date | null;
  metadata?: SearchMetadata;
}

/** Search bar operators use the same filters as HTTP parameters. */
function queryOperators(request:SearchRequest,subjectId:string):SearchRequest {
  if(request.q===undefined)return request;
  if(request.q.length>maxQueryLength||request.q.includes('\u0000'))throw new Refusal(400,'invalid_schema',[{field:'q',reason:'invalid'}]);
  const next={...request},types=[...(request.types??[])],tags=request.tag===undefined?[]:Array.isArray(request.tag)?[...request.tag]:[request.tag];
  next.q=request.q.replace(/(^|\s)(type|owner|tag|certificationStatus):("[^"\n]*"|[^\s"]+)/g,(_all,space:string,operator:string,raw:string)=>{
    const value=raw.startsWith('"')?raw.slice(1,-1):raw;
    if(operator==='type')types.push(value);
    else if(operator==='tag')tags.push(value);
    else if(operator==='owner'){
      const resolveOwner=(id:string)=>id==='me'?subjectId:id;
      if(next.owner!==undefined&&resolveOwner(next.owner)!==resolveOwner(value))throw new Refusal(400,'invalid_schema',[{field:'owner',reason:'conflict'}]);next.owner=resolveOwner(value);
    }else{
      if(!['certified','deprecated'].includes(value)||next.certification!==undefined&&next.certification!==value)throw new Refusal(400,'invalid_schema',[{field:'certification',reason:'invalid'}]);next.certification=value as 'certified'|'deprecated';
    }
    return space;
  }).trim();
  if(types.length)next.types=[...new Set(types)];if(tags.length)next.tag=[...new Set(tags)];return next;
}

// ---- Search text ($7 = q, $8 = mode) ----
// Box and accent do not count: `fundacao.search_fold` (fundacao/0065) is the only fold used in the saved vector and here. "fulltext" (result page)
// requires every word whole; "prefix" (popup) houses every word with the beginning of any word of the title, or the title that begins with the whole text.
const textQuery = `(CASE WHEN $8='prefix' THEN fundacao.search_prefix_query($7) ELSE plainto_tsquery('simple'::regconfig, fundacao.search_fold($7)) END)`;
// Properties of the object that the subject can read: only the text of the property enters that some current rule of it about the type releases (the same rules that
// authorize the item, in `rules`). Property outside the rule does not house, does not weigh in order and never leaves in the answer (the search returns only title and snippet).
const readableText = `(CASE WHEN i.search_fields IS NULL THEN '' ELSE coalesce((SELECT string_agg(f.value, ' ') FROM jsonb_each_text(i.search_fields) AS f
    WHERE EXISTS (SELECT 1 FROM rules x WHERE x.resource_kind = i.auth_kind AND (x.resource_id IS NULL OR x.resource_id = i.auth_id) AND f.key = ANY(x.allowed_columns))), '') END)`;
// The text in which the request must be married. Popup looks at the title (and, in the object, the readable properties); the result page, also the snippet.
const readableVector = `(CASE WHEN $8='prefix' THEN to_tsvector('simple'::regconfig, fundacao.search_fold(i.title || ' ' || ${readableText}))
    WHEN i.search_fields IS NULL THEN i.search_vector
    ELSE to_tsvector('simple'::regconfig, fundacao.search_fold(i.title || ' ' || i.snippet || ' ' || ${readableText})) END)`;
// `search_vector` guard title, snippet and all properties: serves only as prefilter by the GIN index (is a superset); the decision is on the readable text.
const textMatchSql = `($7::text IS NULL
    OR ($8='prefix' AND starts_with(fundacao.search_fold(i.title), fundacao.search_fold($7)))
    OR (i.search_vector @@ ${textQuery} AND ${readableVector} @@ ${textQuery}))`;

export function createSearchService(options: SearchServiceOptions): SearchService {
  if (options.cursorKey.length < 32) throw new RangeError('cursorKey needs to have at least 32 bytes');
  if (options.policyVersionKey.length < 32) throw new RangeError('policyVersionKey needs to have at least 32 bytes');
  const ttl = options.cursorTtlSeconds ?? 600;
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 3600) throw new RangeError('cursorTtlSeconds out of 30..3600');
  const now = options.now ?? (() => new Date());

  return {
    async query(session, identity, request, context) {
      const { principal } = identity;
      // The session route does not accept delegation (the main of the search is the subject himself); defense in depth.
      if (identity.delegate) throw new Refusal(403, 'forbidden');
      request=queryOperators(request,principal.subjectId);
      const limit = request.limit ?? defaultLimit;
      if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
      const q = request.q?.trim() ?? '';
      // NUL does not exist in PostgreSQL text: invalid (400) entry, server failure not (503).
      if (q.length > maxQueryLength || q.includes('\u0000')) throw new Refusal(400, 'invalid_schema', [{ field: 'q', reason: 'invalid' }]);
      const types = request.types ?? [];
      if (!Array.isArray(types) || types.length > 32 || types.some(type => !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(type))) throw new Refusal(400, 'invalid_schema', [{ field: 'types', reason: 'invalid' }]);
      const indexTypes = [...new Set(types.flatMap(type => type === 'table' ? ['table','dataset'] : type === 'dashboard' ? ['app'] : type === 'action-type' ? ['action'] : type === 'visual-prep' ? ['pipeline'] : type === 'git-folder' ? ['folder'] : [type]))];
      if (request.owner !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(request.owner)) throw new Refusal(400, 'invalid_schema', [{ field: 'owner', reason: 'invalid' }]);
      const owner=request.owner==='me'?principal.subjectId:request.owner;
      const selections=searchSelections(request,principal.subjectId);
      const selectionFilters={...(selections.certifications.length?{certifications:selections.certifications}:{}),...(selections.domains.length?{domains:selections.domains}:{}),...(selections.locations.length?{locations:selections.locations}:{}),...(selections.tagAny.length?{tagAny:selections.tagAny}:{})};
      for(const field of ['catalog','schema'] as const)if(request[field]!==undefined&&!/^[A-Za-z_][A-Za-z0-9_]{0,119}(?:\.[A-Za-z_][A-Za-z0-9_]{0,119})?$/.test(request[field]!))throw new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
      const rawTags=request.tag===undefined?[]:Array.isArray(request.tag)?request.tag:[request.tag];
      if(rawTags.length>50||rawTags.some(tag=>typeof tag!=='string'||tag.length>513||tag.includes('\u0000')))throw new Refusal(400,'invalid_schema',[{field:'tag',reason:'invalid'}]);
      const tags=rawTags.map(tag=>{const split=tag.indexOf(':');return split<0?{key:tag}:{key:tag.slice(0,split),value:tag.slice(split+1)};});
      if(tags.some(tag=>!tag.key||tag.key.length>256||tag.key.trim()!==tag.key||tag.value!==undefined&&tag.value.length>256))throw new Refusal(400,'invalid_schema',[{field:'tag',reason:'invalid'}]);
      if(request.certification!==undefined&&!['certified','deprecated'].includes(request.certification)||request.queryableOnly!==undefined&&typeof request.queryableOnly!=='boolean')throw new Refusal(400,'invalid_schema');
      if(request.domain!==undefined&&(typeof request.domain!=='string'||!request.domain.trim()||request.domain.length>256||request.domain.includes('\u0000')))throw new Refusal(400,'invalid_schema',[{field:'domain',reason:'invalid'}]);
      if(request.location!==undefined&&!/^[A-Za-z_][A-Za-z0-9_]{0,119}(?:\.[A-Za-z_][A-Za-z0-9_]{0,119})?$/.test(request.location))throw new Refusal(400,'invalid_schema',[{field:'location',reason:'invalid'}]);
      const filters:SearchFilters={tags,...selectionFilters,...(request.certification?{certification:request.certification}:{}),...(request.catalog?{catalog:request.catalog}:{}),...(request.schema?{schema:request.schema}:{}),...(request.domain!==undefined?{domain:request.domain.trim()}:{}),...(request.location!==undefined?{location:request.location}:{}),queryableOnly:request.queryableOnly===true};
      const filtered=Object.keys(selectionFilters).length>0||tags.length>0||filters.certification!==undefined||filters.queryableOnly||filters.catalog!==undefined||filters.schema!==undefined||filters.domain!==undefined||filters.location!==undefined;
      if(filtered&&!options.filters)throw new Refusal(503,'dependency_unavailable');
      const updatedAfter = request.updatedAfter === undefined ? null : new Date(request.updatedAfter);
      const updatedBefore = request.updatedBefore === undefined ? null : new Date(request.updatedBefore);
      if ((updatedAfter && Number.isNaN(updatedAfter.getTime())) || (updatedBefore && Number.isNaN(updatedBefore.getTime())) || (updatedAfter && updatedBefore && updatedAfter >= updatedBefore)) throw new Refusal(400, 'invalid_schema', [{ field: 'updatedAt', reason: 'invalid' }]);
      if(request.scope!==undefined&&!['current','all'].includes(request.scope))throw new Refusal(400,'invalid_schema',[{field:'scope',reason:'invalid'}]);
      const searchScope=request.scope??'all';
      const mode = request.mode ?? 'fulltext';
      const sort = request.sort ?? 'title';
      if (!['prefix', 'fulltext'].includes(mode) || !['relevance', 'title','popularity'].includes(sort)) throw new Refusal(400, 'invalid_schema', [{ field: !['prefix', 'fulltext'].includes(mode) ? 'mode' : 'sort', reason: 'invalid' }]);
      if(sort==='popularity'&&!options.popularity)throw new Refusal(503,'dependency_unavailable');
      const popularity=sort==='popularity'?await options.popularity!(session,identity,context):new Map<string,number>();
      const scores=[...popularity].map(([key,score])=>{const parts=key.split('\u0000'),[workspaceId,kind,id]=parts.length===2?[principal.workspaceId,...parts]:parts;if(!workspaceId||!kind||!id||!Number.isSafeInteger(score)||score<0)throw new Refusal(503,'dependency_unavailable');return {workspaceId,kind,id,score};});
      const current = now();
      // The version is read before the rules: if a post falls in the middle, the page uses newer rules than the stamped
      // version, and its cursor (prey to the old version) is rejected on the next page. This is the vault side.
      const scope=await options.catalogScope?.(session,identity);
      const policyVersion = scope?.policyVersion??await currentPolicyVersion(session, principal.workspaceId, options.policyVersionKey);
      const itemOf=(row:Row):SearchIndexItem=>({kind:row.resource_kind,id:row.resource_id,...(row.workspace_id!==principal.workspaceId?{workspaceId:row.workspace_id}:{})});
      // Maintains the cursor link of the previous contract when the call only uses q/cursor/limit.
      const legacyFilter = types.length === 0 && owner === undefined && !selections.owners.length && updatedAfter === null && updatedBefore === null && mode === 'fulltext' && sort === 'title'&&!filtered&&searchScope==='all';
      const filterDigest = legacyFilter ? digest({ q: q === '' ? null : q }) : digest({ q: q === '' ? null : q, types: [...types].sort(), owner: owner ?? null,...(selections.owners.length?{owners:selections.owners}:{}), updatedAfter: updatedAfter?.toISOString() ?? null, updatedBefore: updatedBefore?.toISOString() ?? null, mode, sort,...(searchScope==='current'?{scope:searchScope}:{}),...(filtered?{tags:[...tags].sort((a,b)=>a.key.localeCompare(b.key)||(a.value??'').localeCompare(b.value??'')),certification:filters.certification??null,queryableOnly:filters.queryableOnly,...selectionFilters,...(filters.catalog?{catalog:filters.catalog}:{}),...(filters.schema?{schema:filters.schema}:{}),...(filters.domain!==undefined?{domain:filters.domain}:{}),...(filters.location!==undefined?{location:filters.location}:{})}:{}) });
      const order = sort === 'relevance' ? relevanceOrder : sort==='popularity'?'popularity:desc':searchOrder;
      const binding = { t: session.tenantId, w: principal.workspaceId, s: principal.subjectId, d: null, p: policyVersion, f: filterDigest, o: order,...(sort==='popularity'?{u:digest(scores.sort((a,b)=>a.workspaceId.localeCompare(b.workspaceId)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id)))}:{}) };
      const offset = request.cursor === undefined ? 0 : verifyCursor(options.cursorKey, 'search-cursor', request.cursor, binding, current.getTime(), { staleKeys: ['p','u'] });
      // Same combination of rules that policy.decide(): the active rules that marry the item (all type or id) need to have a
      // single distinct line filter (no filter counts as a value); different filters deny it, so the item does not appear.
      // The rules of the subject are calculated once (materialized TECs) and enter by hash junction: the form "EXISTS
      // correlated with OR" made 20 s with 20 thousand items.
      // Items can inherit another resource's policy through auth_kind and auth_id recorded by the index owner.
      // Ontology objects follow their type's policy. Require access to the identifier property (auth_column) because it appears
      // in the title. Require unfiltered access (auth_unfiltered) because the index lacks the values needed to evaluate row filters.
      // DAT-57 Foundation assets inherit folder permissions and tombstones. Other owners perform live checks below.
      // Text: `textMatchSql` (above) houses the request in the title, in the snippet and, in the object, only in the properties that the subject's rules release.
      // DAT-248 (JOB-07): The hidden folder with the notebooks that jobs seek from Git (job_checkouts) stays out of the search, as it is outside the tree.
      // Scope beyond the current workspace: catalogues, schemas and linked tables of other workspaces (bindings) live in the index of the original workspace (DAT-248 3b: exits RLS by workspace).
      const across = <T>(run: () => Promise<T>): Promise<T> => searchScope === 'current' ? run() : withAccountScope(session, run);
      const fetchBlock = async (from: number, count: number): Promise<Row[]> => (await across(() => session.query<Row>(
        `WITH RECURSIVE base_rules AS MATERIALIZED (
           SELECT r.resource_kind, r.resource_id, r.allowed_columns, coalesce(r.row_filter_digest, '') AS filter
             FROM fundacao.effective_policies r
            WHERE r.tenant_id = $1 AND r.workspace_id = $2
              AND ${subjectClause(3)}
              AND 'read' = ANY(r.operations)
              AND (r.purpose IS NULL OR r.purpose = $6)
              AND (r.expires_at IS NULL OR r.expires_at > clock_timestamp())),
         live_assets AS MATERIALIZED (
           SELECT a.asset_id,a.kind,a.parent_id,a.workspace_role,0 AS depth FROM fundacao.assets a
            WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.parent_id IS NULL AND a.deleted_at IS NULL AND a.workspace_role IS DISTINCT FROM 'job_checkouts'
              AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.resource_kind=a.kind AND l.resource_id=a.asset_id)
           UNION ALL
           SELECT a.asset_id,a.kind,a.parent_id,a.workspace_role,p.depth+1 FROM fundacao.assets a JOIN live_assets p ON a.parent_id=p.asset_id
            WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL AND p.depth<127
              AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.resource_kind=a.kind AND l.resource_id=a.asset_id)),
         inherited AS (
           SELECT a.asset_id,a.kind,r.allowed_columns,r.filter FROM live_assets a JOIN base_rules r
             ON r.resource_kind='folder' AND (r.resource_id IS NULL OR r.resource_id=a.asset_id)
            WHERE a.kind='folder' AND coalesce(a.workspace_role,'') NOT IN ('root','users')
           UNION
           SELECT a.asset_id,a.kind,p.allowed_columns,p.filter FROM live_assets a JOIN inherited p ON a.parent_id=p.asset_id),
         rules AS MATERIALIZED (
           SELECT * FROM base_rules UNION SELECT kind,asset_id::text,allowed_columns,filter FROM inherited),
         kind_rules AS MATERIALIZED (
           SELECT resource_kind, array_agg(DISTINCT filter) AS filters FROM rules WHERE resource_id IS NULL GROUP BY resource_kind),
         id_rules AS MATERIALIZED (
           SELECT resource_kind, resource_id, array_agg(DISTINCT filter) AS filters FROM rules WHERE resource_id IS NOT NULL GROUP BY resource_kind, resource_id)
         SELECT i.workspace_id,i.resource_kind, i.resource_id, i.resource_version, i.title, i.snippet, i.live_check, checks.revalidate_check, coalesce(a.owner_subject_id,i.owner_subject_id) AS owner_subject_id, i.resource_path, i.source_updated_at
           FROM fundacao.search_index i
           CROSS JOIN LATERAL (SELECT coalesce(i.revalidate_check,$19::jsonb->>i.resource_kind) AS revalidate_check) checks
           LEFT JOIN fundacao.user_activity ua ON ua.tenant_id=i.tenant_id AND ua.workspace_id=i.workspace_id AND ua.subject_id=$4 AND ua.activity='recent' AND ua.resource_kind=i.resource_kind AND ua.resource_id=i.resource_id
           LEFT JOIN kind_rules k ON k.resource_kind = coalesce(i.auth_kind, i.resource_kind)
           LEFT JOIN id_rules d ON d.resource_kind = coalesce(i.auth_kind, i.resource_kind) AND d.resource_id = coalesce(i.auth_id, i.resource_id)
           LEFT JOIN fundacao.assets a ON a.tenant_id=$1 AND a.workspace_id=i.workspace_id AND a.kind=coalesce(i.auth_kind,i.resource_kind) AND a.asset_id=coalesce(i.auth_id,i.resource_id)
           LEFT JOIN live_assets alive ON alive.asset_id=a.asset_id
           LEFT JOIN (SELECT * FROM unnest($16::text[],$17::text[],$18::bigint[],$21::text[]) AS score(kind,id,queries,workspace_id)) pop ON pop.workspace_id=i.workspace_id AND pop.kind=i.resource_kind AND pop.id=i.resource_id
          WHERE i.tenant_id = $1 AND (i.workspace_id = $2 OR (i.workspace_id=ANY($20::text[]) AND i.resource_kind IN ('catalog','schema','table','dataset') AND checks.revalidate_check IS NOT NULL))
            AND ${textMatchSql}
            AND (cardinality($9::text[]) = 0 OR i.resource_kind = ANY($9::text[]))
            AND ($10::text IS NULL OR (a.asset_id IS NULL AND checks.revalidate_check IS NOT NULL) OR coalesce(a.owner_subject_id,i.owner_subject_id) = $10)
            AND ($22::text[] IS NULL OR (a.asset_id IS NULL AND checks.revalidate_check IS NOT NULL) OR coalesce(a.owner_subject_id,i.owner_subject_id) = ANY($22::text[]))
            AND ($11::timestamptz IS NULL OR i.source_updated_at >= $11)
            AND ($12::timestamptz IS NULL OR i.source_updated_at < $12)
            AND (a.asset_id IS NULL OR i.workspace_id<>$2 AND checks.revalidate_check IS NOT NULL OR alive.asset_id IS NOT NULL)
            AND (k.filters IS NOT NULL OR d.filters IS NOT NULL OR checks.revalidate_check IS NOT NULL)
            AND (checks.revalidate_check IS NOT NULL OR (SELECT count(DISTINCT f) FROM unnest(coalesce(k.filters, '{}'::text[]) || coalesce(d.filters, '{}'::text[])) AS f) = 1)
            AND NOT EXISTS (
              SELECT 1 FROM fundacao.deletion_ledger l
               WHERE l.tenant_id = i.tenant_id AND l.workspace_id = i.workspace_id
                 AND ((l.resource_kind = i.resource_kind AND l.resource_id = i.resource_id) OR (l.resource_kind = i.auth_kind AND l.resource_id = i.auth_id)))
            AND (checks.revalidate_check IS NOT NULL OR NOT i.auth_unfiltered OR '' = ALL (coalesce(k.filters, '{}'::text[]) || coalesce(d.filters, '{}'::text[])))
            AND (i.auth_column IS NULL OR EXISTS (
              SELECT 1 FROM rules x
               WHERE x.resource_kind = coalesce(i.auth_kind, i.resource_kind) AND (x.resource_id IS NULL OR x.resource_id = coalesce(i.auth_id, i.resource_id))
                 AND i.auth_column = ANY(x.allowed_columns)))
          ORDER BY CASE WHEN $13='popularity' THEN coalesce(pop.queries,0) ELSE 0 END DESC,
                   CASE WHEN $13='relevance' THEN (ua.resource_id IS NOT NULL)::int ELSE 0 END DESC,
                   CASE WHEN $13='relevance' THEN ua.at ELSE NULL END DESC,
                   CASE WHEN $13='relevance' AND $7::text IS NOT NULL THEN coalesce(ts_rank(${readableVector}, ${textQuery}), 0) ELSE 0 END DESC,
                   i.title COLLATE "C", i.resource_kind COLLATE "C", i.resource_id COLLATE "C",i.workspace_id COLLATE "C"
          LIMIT $14 OFFSET $15`,
        [session.tenantId, principal.workspaceId, principal.subjectKind, principal.subjectId, principal.groups, principal.purpose, q === '' ? null : q, mode, indexTypes, owner ?? null, updatedAfter?.toISOString() ?? null, updatedBefore?.toISOString() ?? null, sort, count, from,scores.map(s=>s.kind),scores.map(s=>s.id),scores.map(s=>s.score),JSON.stringify(indexRevalidators),searchScope==='current'?[principal.workspaceId]:scope?.workspaceIds??[principal.workspaceId],scores.map(s=>s.workspaceId),selections.owners.length?selections.owners:null],
      ))).rows;
      // "Live" Conference: only for items that the owner has marked. Discard items moves the page, then the loop searches for more blocks until it fills the limit (or
      // runs out). `next` is the gross position just after the item, where the next page starts again. Without a marked item, it's a one-block, as it always was.
      const chunk = limit + 1;
      const kept: Array<{ row: Row; next: number }> = [];
      let raw = offset;
      let exhausted = false;
      for (let round = 0; round < maxLiveRounds && kept.length <= limit; round++) {
        const block = await fetchBlock(raw, chunk);
        const wanted = new Map<string, string[]>();
        for (const row of block) if (row.live_check !== null) wanted.set(row.live_check, [...(wanted.get(row.live_check) ?? []), row.resource_id]);
        const alive = new Map<string, ReadonlySet<string>>();
        for (const [name, ids] of wanted) {
          const check = options.live?.[name];
          alive.set(name, check ? await check(session, principal.workspaceId, ids) : new Set<string>());
        }
        const revalidated = new Map<string, Revalidation>();
        const requested = new Map<string, SearchIndexItem[]>();
        for (const row of block) if (row.revalidate_check !== null) requested.set(row.revalidate_check, [...(requested.get(row.revalidate_check) ?? []), itemOf(row)]);
        for (const [name, items] of requested) {
          const check = options.revalidate?.[name];
          revalidated.set(name, check ? await check(session, identity, items, context) : new Set<string>());
        }
        const candidates=block.filter(row=>{
          const isAlive = row.live_check === null || alive.get(row.live_check)!.has(row.resource_id);
          const check = row.revalidate_check === null ? undefined : revalidated.get(row.revalidate_check);
          const key = searchItemKey(itemOf(row));
          const permitted = row.revalidate_check === null || check!.has(key);
          if (check && 'get' in check) row.metadata = check.get(key);
          const dashboardMatches = row.resource_kind !== 'app' || !types.includes('dashboard') || types.includes('app') || row.metadata?.kind === 'dashboard';
          // Pipeline: the owner marks the visual preparation (metadata.kind 'visual-prep'); the filter "Pipelines" and the Visual data prep separate the two.
          const visualPrep = row.metadata?.kind === 'visual-prep', pipelineMatches = row.resource_kind !== 'pipeline' || types.length === 0 || (visualPrep ? types.includes('visual-prep') : types.includes('pipeline'));
          // Folder: Git folder (metadata.kind 'git-folder') responds to the "Git folders" filter; the common folder, to "Folders".
          const gitFolder = row.metadata?.kind === 'git-folder', folderMatches = row.resource_kind !== 'folder' || types.length === 0 || (gitFolder ? types.includes('git-folder') : types.includes('folder'));
          const currentOwner=row.metadata&&Object.hasOwn(row.metadata,'ownerSubjectId')?row.metadata.ownerSubjectId:row.owner_subject_id;
          return isAlive&&permitted&&dashboardMatches&&pipelineMatches&&folderMatches&&(owner===undefined||currentOwner===owner)&&(!selections.owners.length||currentOwner!=null&&selections.owners.includes(currentOwner));
        });
        if(options.hidden){
          const masked=await options.hidden(session,identity,candidates.map(row=>({kind:row.resource_kind,id:row.resource_id,workspaceId:row.workspace_id,searchKey:searchItemKey(itemOf(row))})));
          for(let n=candidates.length-1;n>=0;n--)if(masked.has(searchItemKey(itemOf(candidates[n]!))))candidates.splice(n,1);
        }
        const matches=filtered?await options.filters!(session,identity,candidates.map(itemOf),filters,context):null;
        block.forEach((row,index)=>{if(candidates.includes(row)&&(!matches||matches.has(searchItemKey(itemOf(row)))))kept.push({row,next:raw+index+1});});
        raw += block.length;
        if (block.length < chunk) {
          exhausted = true;
          break;
        }
      }
      const hasMore = kept.length > limit;
      const page = kept.slice(0, limit).map(entry => entry.row);
      // No sign of "partial": the loop only to fill the page, exhaust the lines or hit the internal cost limit. In the last case the cursor continues where it
      // left off, and the short page is indistinguishable from the others: there is no way to count items rejected (hidden) by this path.
      const partial = false;
      const resumable = !hasMore && !exhausted;
      const nextOffset = hasMore ? kept[limit - 1]!.next : raw;
      const expiresAt = new Date(current.getTime() + ttl * 1000);
      const nextCursor = hasMore || resumable ? signCursor(options.cursorKey, 'search-cursor', binding, nextOffset, expiresAt.getTime()) : null;
      const result = assertValid<SearchPage>('SearchPage', {
        items: page.map(row => ({
          resource: { tenantId: session.tenantId, workspaceId: row.workspace_id, kind: row.resource_kind, id: row.resource_id, version: row.resource_version },
          title: row.title, snippet: row.snippet,
          kind: row.metadata?.kind ?? row.resource_kind, name: row.metadata?.name ?? row.title,
          path: row.metadata && 'path' in row.metadata ? row.metadata.path : row.resource_path,
          ...((row.metadata&&Object.hasOwn(row.metadata,'ownerSubjectId')?row.metadata.ownerSubjectId:row.owner_subject_id)?{ownerSubjectId:(row.metadata?.ownerSubjectId??row.owner_subject_id)!}:{}),
          ...(row.source_updated_at === null ? {} : { updatedAt: row.source_updated_at.toISOString() }),
        })),
        page: { nextCursor, filterDigest, order, expiresAt: expiresAt.toISOString(), limit, partial },
        policyVersion,
      });
      // Audit on the same transaction: if failed, no results come out. Only the query digest and how many items were delivered.
      await record(session, {
        principal,
        operation: 'search.query',
        resource: { kind: 'search', id: principal.workspaceId },
        decision: 'allowed',
        policyVersion,
        requestId: context.requestId,
        ...(context.traceId ? { traceId: context.traceId } : {}),
        payload: { filterDigest, returned: result.items.length, offset, limit, mode, sort },
      });
      return result;
    },
  };
}

// --- index maintenance (made by the owner of each concept; not public route) ---

/**
 * * Index entry. `title` and `snippet` are the catalog METADADOS (name, description), never row values or column contents:
 * column permission (`allowedColumns`) is valid for data reading, not for search, which shows title and
 * snippet of every resource the subject can read. Who index content derived from data in them breaks this rule. Data
 * value only enters `fields` per property, and only in the item governed by rule with columns (closed list `indexAuthorizers`).
 */
export interface IndexEntry {
  workspaceId: string;
  kind: string;
  id: string;
  version: string;
  title: string;
  snippet: string;
  /** Metadata shown in global search. Absent from sources that do not yet provide them. */
  ownerSubjectId?: string;
  path?: string;
  updatedAt?: Date;
  /** Monotonous font review: an older revision never overwrites a younger one. */
  sourceRevision: number;
  /** When the item is NOT governed by the rule of its own type of resource (see IndexAuthorization). */
  authorization?: IndexAuthorization;
  /**
   * * Searchable text derived from the item, by property (the object: text properties such as "searchable" Palantir Foundry). The query only matches
   * the text of a property that the current rules of the subject release in `allowedColumns`; the text never returns in the answer. Only for the
   * closed list feature type `indexAuthorizers` (in database: `search_index_fields`). No fields, omit.
   */
  fields?: Readonly<Record<string, string>>;
}

/** Limit of searchable properties by item and letters by value (owner cuts before; here is the last defense). */
export const maxSearchFields = 500;
export const maxSearchFieldLength = 1000;

/**
 * * What the generic search needs to know to authorize an item whose owner governs it by another resource. Owner saves this in the index; the query only uses these
 * columns. Nothing here grants access: it only restricts (the rule remains that of politics) or points out what resource it comes from.
 */
export interface IndexAuthorization {
  /** Appeal of the rules governing the item, both together, or neither. */
  policyKind?: string;
  policyId?: string;
  /** Property that the rule needs to release in allowedColumns (the object key goes in the title, for example). */
  requiredColumn?: string;
  /** It only shows the item if the rules that the match have no line filter. */
  unfiltered?: boolean;
  /** Name of the "live" conference registered in `SearchServiceOptions.live`; without it registered the item does not appear. */
  liveCheck?: string;
  /** Owner port confirming existence and current ACL before exposing the item. */
  revalidateCheck?: string;
}

const authColumns = (entry: IndexEntry) =>
  [entry.authorization?.policyKind ?? null, entry.authorization?.policyId ?? null, entry.authorization?.requiredColumn ?? null, entry.authorization?.unfiltered ?? false, entry.authorization?.liveCheck ?? null, entry.authorization?.revalidateCheck ?? indexRevalidators[entry.kind] ?? null] as const;

/**
 * * FECHADA list of allowers that the index accepts, by resource type (the same restriction exists in the database: fundacao/0007, `search_index_authorizer`). What is here is the
 * floor: the object of ontology is governed by his type rule, the identifying property, without line filter and with live conference. Type of resource outside the list is
 * governed by the rule of the resource itself and does not record any authorization. Those who index cannot loosen this (item of another type, without the required column or
 * without the live conference would appear to those who cannot read it) nor point out the rule of a resource that the subject reads to show item that he does not read.
 */
export const indexAuthorizers: Readonly<Record<string, { readonly policyKind: string }>> = Object.freeze({ object: Object.freeze({ policyKind: 'object-type' }) });
/** Revalidation port is also closed: it can replace SQL rules, so it is never free for the indexer to choose. */
export const indexRevalidators: Readonly<Record<string, string>> = Object.freeze({
  tess_agent: 'catalog-resource', file: 'catalog-resource', dataset: 'catalog-resource', query: 'catalog-resource', app: 'catalog-resource', folder: 'catalog-resource', notebook: 'catalog-resource', pipeline: 'catalog-resource',
  catalog: 'catalog-namespace', schema: 'catalog-namespace', table: 'catalog-table', function: 'catalog-function',
  action: 'action-definition', automation: 'automation', alert: 'alert', job: 'job', volume: 'volume', metric_view: 'metric-view', model: 'model', 'migration-project': 'migration-project', hosted_app: 'hosted_app',
});

/** Refuses the entry whose authorization escapes the closed list. Runs before any writing; it is indexer programming error, not user (RangeError). */
function assertAuthorizer(entry: IndexEntry): void {
  const [policyKind, policyId, requiredColumn, unfiltered, liveCheck, revalidateCheck] = authColumns(entry);
  const allowed = Object.hasOwn(indexAuthorizers, entry.kind) ? indexAuthorizers[entry.kind]! : null;
  const complete = allowed !== null && policyKind === allowed.policyKind && policyId !== null && !policyId.includes(':') && entry.id.startsWith(`${policyId}:`) && requiredColumn !== null && unfiltered === true && liveCheck !== null && revalidateCheck === null;
  const expectedRevalidator = indexRevalidators[entry.kind] ?? null;
  const none = policyKind === null && policyId === null && requiredColumn === null && !unfiltered && liveCheck === null && revalidateCheck === expectedRevalidator;
  if (allowed === null ? !none : !complete) throw new RangeError(`Index authorisation refused: outside the closed list of "${entry.kind}" resource type`);
  if (entry.fields === undefined) return;
  // Fields with data value only where the query can authorize column by column (the item governed by type rule, with columns).
  const fields = Object.entries(entry.fields);
  if (allowed === null || fields.length === 0 || fields.length > maxSearchFields
    || fields.some(([name, value]) => !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(name) || typeof value !== 'string' || value === '' || value.includes('\u0000') || [...value].length > maxSearchFieldLength))
    throw new RangeError(`searchable index text refused in "${entry.kind}" resource type`);
}

const fieldsColumn = (entry: IndexEntry): string | null => entry.fields === undefined ? null : JSON.stringify(entry.fields);

// DAT-248 3b: the index is derived and the item takes the source workspace (the linked catalog of another workspace indexes in it): the written and key queries enter the explicit scope of the key workspace.
/** Insert or update the item; false if the revision received is older than the already indexed one. */
export function indexUpsert(session: TenantSession, entry: IndexEntry): Promise<boolean> {
  return withWorkspaceScope(session, entry.workspaceId, () => indexUpsertIn(session, entry));
}
async function indexUpsertIn(session: TenantSession, entry: IndexEntry): Promise<boolean> {
  assertAuthorizer(entry);
  const { rows } = await session.query(
    `INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check, revalidate_check, owner_subject_id, resource_path, source_updated_at, search_fields)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb)
     ON CONFLICT (tenant_id, workspace_id, resource_kind, resource_id) DO UPDATE
       SET resource_version = EXCLUDED.resource_version, title = EXCLUDED.title, snippet = EXCLUDED.snippet,
           source_revision = EXCLUDED.source_revision, indexed_at = clock_timestamp(),
           auth_kind = EXCLUDED.auth_kind, auth_id = EXCLUDED.auth_id, auth_column = EXCLUDED.auth_column, auth_unfiltered = EXCLUDED.auth_unfiltered, live_check = EXCLUDED.live_check, revalidate_check = EXCLUDED.revalidate_check, owner_subject_id=EXCLUDED.owner_subject_id, resource_path=EXCLUDED.resource_path, source_updated_at=GREATEST(fundacao.search_index.source_updated_at,EXCLUDED.source_updated_at), search_fields=EXCLUDED.search_fields
       WHERE EXCLUDED.source_revision >= fundacao.search_index.source_revision
     RETURNING 1`,
    [session.tenantId, entry.workspaceId, entry.kind, entry.id, entry.version, entry.title, entry.snippet, entry.sourceRevision, ...authColumns(entry), entry.ownerSubjectId ?? null, entry.path ?? null, entry.updatedAt ?? null, fieldsColumn(entry)],
  );
  return rows.length === 1;
}

/**
 * * Insert or update several items at once (one instruction per batch). Same indexUpsert revision rule; repeated keys in the batch get the
 * biggest revision (PostgreSQL does not accept to affect the same line twice in an instruction). Give me back how many lines you've changed.
 */
export function indexUpsertMany(session: TenantSession, entries: IndexEntry[]): Promise<number> {
  return withAccountScope(session, () => indexUpsertManyIn(session, entries));
}
async function indexUpsertManyIn(session: TenantSession, entries: IndexEntry[]): Promise<number> {
  for (const entry of entries) assertAuthorizer(entry);
  const latest = new Map<string, IndexEntry>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.workspaceId, entry.kind, entry.id]);
    const previous = latest.get(key);
    if (!previous || entry.sourceRevision >= previous.sourceRevision) latest.set(key, entry);
  }
  let changed = 0;
  const unique = [...latest.values()];
  for (let at = 0; at < unique.length; at += 500) {
    const batch = unique.slice(at, at + 500);
    const { rowCount } = await session.query(
      `INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check, revalidate_check, owner_subject_id, resource_path, source_updated_at, search_fields)
       SELECT $1, u.workspace_id, u.resource_kind, u.resource_id, u.resource_version, u.title, u.snippet, u.source_revision, u.auth_kind, u.auth_id, u.auth_column, u.auth_unfiltered, u.live_check, u.revalidate_check, u.owner_subject_id, u.resource_path, u.source_updated_at, u.search_fields::jsonb
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::bigint[], $9::text[], $10::text[], $11::text[], $12::boolean[], $13::text[], $14::text[], $15::text[], $16::text[], $17::timestamptz[], $18::text[])
              AS u(workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision, auth_kind, auth_id, auth_column, auth_unfiltered, live_check, revalidate_check, owner_subject_id, resource_path, source_updated_at, search_fields)
       ON CONFLICT (tenant_id, workspace_id, resource_kind, resource_id) DO UPDATE
         SET resource_version = EXCLUDED.resource_version, title = EXCLUDED.title, snippet = EXCLUDED.snippet,
             source_revision = EXCLUDED.source_revision, indexed_at = clock_timestamp(),
           auth_kind = EXCLUDED.auth_kind, auth_id = EXCLUDED.auth_id, auth_column = EXCLUDED.auth_column, auth_unfiltered = EXCLUDED.auth_unfiltered, live_check = EXCLUDED.live_check, revalidate_check=EXCLUDED.revalidate_check, owner_subject_id=EXCLUDED.owner_subject_id, resource_path=EXCLUDED.resource_path, source_updated_at=GREATEST(fundacao.search_index.source_updated_at,EXCLUDED.source_updated_at), search_fields=EXCLUDED.search_fields
         WHERE EXCLUDED.source_revision >= fundacao.search_index.source_revision`,
      [session.tenantId, batch.map(e => e.workspaceId), batch.map(e => e.kind), batch.map(e => e.id), batch.map(e => e.version), batch.map(e => e.title), batch.map(e => e.snippet), batch.map(e => e.sourceRevision),
        batch.map(e => authColumns(e)[0]), batch.map(e => authColumns(e)[1]), batch.map(e => authColumns(e)[2]), batch.map(e => authColumns(e)[3]), batch.map(e => authColumns(e)[4]), batch.map(e => authColumns(e)[5]), batch.map(e => e.ownerSubjectId ?? null), batch.map(e => e.path ?? null), batch.map(e => e.updatedAt ?? null), batch.map(fieldsColumn)],
    );
    changed += rowCount ?? 0;
  }
  return changed;
}

export function indexRemove(session: TenantSession, key: { workspaceId: string; kind: string; id: string }): Promise<boolean> {
  return withWorkspaceScope(session, key.workspaceId, () => indexRemoveIn(session, key));
}
async function indexRemoveIn(session: TenantSession, key: { workspaceId: string; kind: string; id: string }): Promise<boolean> {
  const result = await session.query('DELETE FROM fundacao.search_index WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = $3 AND resource_id = $4', [session.tenantId, key.workspaceId, key.kind, key.id]);
  return (result.rowCount ?? 0) > 0;
}

/** Refer only to the projection, to avoid two representations of the same asset; does not grant reading. */
export function indexContains(session: TenantSession, key: { workspaceId: string; kind: string; id: string }): Promise<boolean> {
  return withWorkspaceScope(session, key.workspaceId, () => indexContainsIn(session, key));
}
async function indexContainsIn(session: TenantSession, key: { workspaceId: string; kind: string; id: string }): Promise<boolean> {
  return (await session.query('SELECT 1 FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4', [session.tenantId,key.workspaceId,key.kind,key.id])).rows.length > 0;
}

/** Removes several items from the index at once (a resource type, multiple ids). Returns as many items as there were. */
export function indexRemoveMany(session: TenantSession, key: { workspaceId: string; kind: string; ids: string[] }): Promise<number> {
  return withWorkspaceScope(session, key.workspaceId, () => indexRemoveManyIn(session, key));
}
async function indexRemoveManyIn(session: TenantSession, key: { workspaceId: string; kind: string; ids: string[] }): Promise<number> {
  if (key.ids.length === 0) return 0;
  const result = await session.query('DELETE FROM fundacao.search_index WHERE tenant_id = $1 AND workspace_id = $2 AND resource_kind = $3 AND resource_id = ANY($4::text[])', [session.tenantId, key.workspaceId, key.kind, key.ids]);
  return result.rowCount ?? 0;
}

export { signCursor, verifyCursor, signKeysetCursor, verifyKeysetCursor, validateCursorKeyset, invalidCursor, cursorMaxLength } from './cursor.ts';
export type { CursorBinding, CursorPurpose, VerifyOptions } from './cursor.ts';

export type { CursorKeyset } from './cursor.ts';
