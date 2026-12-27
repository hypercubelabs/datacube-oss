// Recent and user favorites (DAT-55, Foundation group, favorites-recents concept, fundacao.user_activity table):
//   GET /v1/favorites-recents contract summary FavoritesRecents: bookmarks (up to 200) and recent (up to 50) that the person
//   can still read GET /v1/recents ?limit&cursor ActivityPage, opening latest first
//   POST /v1/recents {resource } records the opening (dempotent per minute: open again in the same minute does not change anything); 201
//   ActivityItem GET /v1/favorites ?limit&cursor ActivityPage, most recent favorite first
//   PUT /v1/favorites/{kind}/{id} favourite (dempotent); 200 ActivityItem
//   DELETE /v1/favorites/{kind}/{id} unfavorite (dempotant); 204
// Accepted items: dataset (table), query (saved query), run and others in the kind list (include function, catalog.schema.fn). The guard database only the subject and reference (type and id). At each reading, and also when registering, the item passes through the policy
// Owner ATUAL (table catalog, queries, executions): whoever lost access fails to see the item and the title never comes without access. Title: full table name `catalog.schema.table`,
// query id, execution id. Only the subject himself sees and changes his own activity (the subject comes from the Main, never from the body or URL).
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { ActivityItem, ActivityPage, ActivityRequest, FavoritesRecents, ResourceRef } from '@datacube/contracts-ts';
import { createIngestionService } from '@datacube/ingestion';
import type { IngestionService } from '@datacube/ingestion';
import { searchVolume } from '@datacube/volumes';
import { describePipeline, isVisualPrep } from '@datacube/pipelines';
import { createFilesService } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { collectPage, createRunsService, decodeCursor, pageLimit } from '@datacube/runs';
import type { RunListingSource, RunsService } from '@datacube/runs';
import { createQueriesService, searchMetricView, isInternalQuery } from '@datacube/queries';
import type { QueriesService } from '@datacube/queries';
import { searchAppKind } from '@datacube/apps';
import { createAlertsService } from '@datacube/alerts';
import { searchJob } from '@datacube/jobs';
import { describeTessAgent } from '@datacube/ai-agents';
import { createNotebooksService } from '@datacube/notebooks';
import type { DecideOptions } from '@datacube/policy';
import type { OntologyService } from '@datacube/ontology';
import type { ExperimentsService, RegisteredModelsService } from '@datacube/ml';
import type { ModelRouter } from '@datacube/ai-router';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { describeMigrationProject, migrationProjectKind } from '../migration/projection.ts';
import { hostedAppsFor } from '../hosted-apps/service.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

// DAT-248: Catalog function (CAT-27), object type (ONT-03) and object (OBJ-05) enter the same kind of resource reference.
// DAT-248 (SRH-03): MLflow experiment and registered model enter the recent and Type filter, read by the owner himself.
const kinds = ['metric_view', 'dataset', 'query', 'run', 'catalog', 'schema', 'folder', 'notebook', 'app', 'hosted_app', 'alert', 'job', 'genie_agent', 'volume', 'pipeline', 'file', 'function', 'object-type', 'object', 'experiment', 'model', 'connector', 'serving_endpoint', migrationProjectKind] as const;
type Kind = (typeof kinds)[number];
const itemKind: Record<Kind, ActivityItem['kind']> = { metric_view: 'metric_view', dataset: 'table', query: 'query', run: 'run', catalog: 'catalog', schema: 'schema', folder: 'folder', notebook: 'notebook', app: 'dashboard', hosted_app: 'hosted_app', alert: 'alert', job: 'job', genie_agent: 'genie_agent', volume: 'volume', pipeline: 'pipeline', file: 'file', function: 'function', 'object-type': 'object_type', object: 'object', experiment: 'experiment', model: 'model', connector: 'connector', serving_endpoint: 'serving_endpoint', [migrationProjectKind]: migrationProjectKind };
// DAT-281 (VDP-05): pipeline that is visual preparation turns the type visual_preparation (opens in Visual data prep).
const resourceKindOf = { ...Object.fromEntries(Object.entries(itemKind).map(([resource, item]) => [item, resource])), app: 'app', analysis: 'app', visual_preparation: 'pipeline' } as Record<ActivityItem['kind'], Kind>;
// Types of the item that the filter accepts: the ones on the map and the two other types of app (Screen module and Quiver analysis).
const itemKinds = [...new Set([...Object.values(itemKind), 'app', 'analysis', 'visual_preparation'])] as ActivityItem['kind'][];
const idPattern = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const listQuery = {
  type: 'object',
  properties: {
    limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 },
    // Filters "Type" and "Last viewed" (since): optional.
    kind: { anyOf: [{ type: 'string', enum: itemKinds }, { type: 'array', maxItems: itemKinds.length, items: { type: 'string', enum: itemKinds } }] }, since: { type: 'string', minLength: 10, maxLength: 40 },
  },
  additionalProperties: false,
} as const;
const favoriteParams = { type: 'object', properties: { kind: { type: 'string', enum: kinds }, id: { type: 'string', pattern: idPattern } }, required: ['kind', 'id'], additionalProperties: false } as const;
const maxRecents = 200;

interface Row { resource_kind: Kind; resource_id: string; at: Date; seq: string; favorite: boolean }
type Described = { title: string; name: string; path: string | null; kind: ActivityItem['kind'] };
interface Filter { kinds: Kind[] | null; itemKinds: Set<string> | null; since: Date | null }
interface Scope { session: TenantSession; identity: ResolvedIdentity; catalog: CatalogService; queries: QueriesService; ingestion: IngestionService; runs: RunsService; runSources: RunListingSource[]; policy: DecideOptions; requestId: string; ontology?: OntologyService | undefined; experiments?: ExperimentsService | undefined; models?: RegisteredModelsService | undefined; gateway?: ModelRouter | undefined }

/** Title, short name, path and type of item coming from the owner, or null if the person cannot read it (negade, nonexistent or excluded respond equal). */
async function describe(scope: Scope, kind: Kind, id: string): Promise<Described | null> {
  const ctx = { requestId: scope.requestId };
  const { session, identity, catalog } = scope;
  if (kind === 'hosted_app') {
    const found = await hostedAppsFor({session, identity, security:{policy:scope.policy}},ctx.requestId,null).describe(id);
    return found ? {title:found.name,name:found.name,path:null,kind} : null;
  }
  if (kind === migrationProjectKind) {
    const found = await describeMigrationProject(catalog, session, identity, id, ctx);
    return found ? { title: found.name, name: found.name, path: found.path, kind } : null;
  }
  if (kind === 'serving_endpoint') {
    // Server endpoint = AI Gateway model; reading is the record itself (negade, nonexistent and without gateway responds equal).
    const found = await scope.gateway?.getModel(session, identity, id, ctx);
    if (!found || found instanceof Denied) return null;
    return { title: found.ref.id, name: found.ref.id, path: null, kind };
  }
  if (kind === 'connector') {
    const found = await scope.ingestion.getConnector(session, identity, id, ctx);
    if (found instanceof Denied || found.spec.archived) return null;
    const title = found.spec.name ?? id;
    return {title, name: title, path: null, kind};
  }
  if (kind === 'metric_view') {
    const found = await searchMetricView(session, identity, id, ctx, {policy: scope.policy, catalog});
    if (!found) return null;
    const parts = found.name.split('.');
    return {title: found.name, name: parts.at(-1)!, path: parts.slice(0, -1).join('.'), kind};
  }
  if (kind === 'function') {
    // Catalog function (catalog.schema.fn): same reading as schema list (owner, READ/EXECUTE inherited or administrator).
    const found = await catalog.functionVisible(session, identity, id, ctx);
    if (!found) return null;
    const [c, sch, name] = found.name.split('.');
    return { title: found.name, name: name!, path: `${c}.${sch}`, kind: 'function' };
  }
  if (kind === 'object-type') {
    // Reading of the type by the current policy of the owner (ontology); without configured ontology, the item does not appear.
    const found = scope.ontology ? await scope.ontology.getTypeVersion(session, identity, id, 'current', ctx) : null;
    if (!found || found instanceof Denied) return null;
    const title = found.displayName ?? id;
    return { title, name: title, path: null, kind: 'object_type' };
  }
  if (kind === 'experiment' || kind === 'model') {
    // Tracking owner reading (ML); in the trash or without the configured service, the item does not appear.
    const found = kind === 'experiment' ? await scope.experiments?.getExperiment(session, identity, id, ctx) : await scope.models?.getMetadata(session, identity, id, ctx);
    if (!found || found instanceof Denied || found.deletedAt !== null) return null;
    return { title: found.name, name: found.name, path: found.location, kind };
  }
  if (kind === 'volume') {
    const found = await searchVolume(session,identity,id,ctx,scope.policy);
    return found ? {title:found.title,name:found.title,path:found.path,kind} : null;
  }
  if (kind === 'pipeline') {
    const found = await describePipeline(session,identity,id,ctx,catalog);
    return found ? {title:found.name,...found,kind:await isVisualPrep(session,identity.principal.workspaceId,id)?'visual_preparation':kind} : null;
  }
  if (kind === 'file') {
    const found = await createFilesService(catalog).get(session,identity,id,ctx);
    if (found instanceof Denied) return null;
    const placed = await catalog.describeWorkspaceEntry(session,identity,id,'file',ctx);
    return placed && !(placed instanceof Denied) ? {title:found.name,...placed,kind} : null;
  }
  if (kind === 'notebook' || kind === 'app') {
    if (kind === 'notebook') {
      const notebooks = createNotebooksService({ catalog, queries: scope.queries, runs: scope.runs, policy: scope.policy, cursorKey: scope.policy.versionKey });
      if (await notebooks.get(session, identity, id, null, ctx) instanceof Denied) return null;
    }
    // App: Dashboard, Workshop module (operational -> app) or Quiver analysis (analysis), each with its screen.
    const appKind = kind === 'app' ? await searchAppKind(session, identity, id, ctx, catalog) : null;
    if (kind === 'app' && appKind === null) return null;
    const placed = await catalog.describeWorkspaceEntry(session, identity, id, kind, ctx);
    return !placed || placed instanceof Denied ? null : { title: placed.name, ...placed, kind: appKind === 'operational' ? 'app' : appKind === 'analysis' ? 'analysis' : itemKind[kind] };
  }
  if (kind === 'alert' || kind === 'job' || kind === 'genie_agent') {
    if (kind === 'alert') {
      const alert = await createAlertsService({ policy: scope.policy, catalog, queries: scope.queries, runs: scope.runs }).get(session, identity, id, ctx);
      if (alert instanceof Denied) return null;
      const placed = await catalog.describeWorkspaceEntry(session,identity,id,'alert',ctx);
      return {title:placed && !(placed instanceof Denied)?placed.name:alert.name,name:placed && !(placed instanceof Denied)?placed.name:alert.name,path:placed && !(placed instanceof Denied)?placed.path:null,kind:'alert'};
    }
    const found = kind === 'job' ? await searchJob(session, identity, id,scope.policy)
      : await describeTessAgent(session, identity, id, ctx, scope.policy);
    return found ? { title: found.title, name: found.title, path: null, kind: itemKind[kind] } : null;
  }
  if (kind === 'object') {
    // DAT-248 (OBJ-05): Favorite object on the object page. Reading of object and type by ontology (the current policy of the owner); those who do
    // not read, deleted object or missing ontology: the item does not appear. Title: title property of type (or key); path: the name of the guy.
    const object = scope.ontology ? await scope.ontology.getObject(session, identity, id, ctx) : null;
    if (!object || object instanceof Denied || object.state === 'tombstone') return null;
    const type = await scope.ontology!.getTypeVersion(session, identity, object.object.typeId, 'current', ctx);
    if (type instanceof Denied) return null;
    const value = object.properties[type.titleProperty ?? type.identifierProperty] ?? object.properties[type.identifierProperty];
    const key = id.slice(object.object.typeId.length + 1);
    const title = value && (typeof value.value === 'string' || typeof value.value === 'boolean') && String(value.value).trim() ? String(value.value) : key;
    return { title, name: title, path: type.displayName ?? object.object.typeId, kind: 'object' };
  }
  if (kind === 'dataset') {
    const found = await catalog.describeDataset(session, identity, id, ctx);
    return found instanceof Denied ? null : { ...found, kind: 'table' };
  }
  if (kind === 'catalog' || kind === 'schema') {
    const found = await catalog.describeNamespace(session, identity, kind, id, ctx);
    return found instanceof Denied ? null : { title: id, ...found, kind };
  }
  if (kind === 'folder') {
    const found = await catalog.describeWorkspaceEntry(session, identity, id, 'folder', ctx);
    return found === null || found instanceof Denied ? null : { title: found.name, ...found, kind: 'folder' };
  }
  if (kind === 'query') {
    // Internal query (catalog sample) is never user's item.
    if (isInternalQuery(id)) return null;
    const found = await scope.queries.get(session, identity, id, null, ctx);
    if (found instanceof Denied) return null;
    const placed = await catalog.describeWorkspaceEntry(session, identity, id, 'query', ctx);
    return { title: found.ref.id, name: placed && !(placed instanceof Denied) ? placed.name : found.ref.id, path: placed && !(placed instanceof Denied) ? placed.path : null, kind: 'query' };
  }
  const run = await scope.runs.getRun(session, identity, id, ctx);
  if (run.ok) return { title: run.value.ref.id, name: run.value.ref.id, path: null, kind: 'run' };
  // Job or pipeline execution: same sources as GET /v1/runs/{id} (Runs screen), each with the reading of its owner.
  for (const source of scope.runSources) {
    const item = await source.get(session, identity, id, ctx);
    if (item) return { title: item.ref.id, name: item.ref.id, path: null, kind: 'run' };
  }
  return null;
}

const refOf = (scope: Scope, kind: string, id: string): ResourceRef => ({ tenantId: scope.session.tenantId, workspaceId: scope.identity.principal.workspaceId, kind, id, version: 'current' });

const rowsSql = (activity: 'favorite' | 'recent') => `
  SELECT a.resource_kind, a.resource_id, a.at, a.seq::text AS seq,
         ${activity === 'favorite' ? 'true' : "EXISTS (SELECT 1 FROM fundacao.user_activity f WHERE f.tenant_id = a.tenant_id AND f.workspace_id = a.workspace_id AND f.subject_id = a.subject_id AND f.activity = 'favorite' AND f.resource_kind = a.resource_kind AND f.resource_id = a.resource_id)"} AS favorite
    FROM fundacao.user_activity a
   WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.subject_id = $3 AND a.activity = '${activity}'
     AND ($4::timestamptz IS NULL OR (a.at, a.seq) < ($4, $5::bigint))
     AND ($7::text[] IS NULL OR a.resource_kind = ANY($7)) AND ($8::timestamptz IS NULL OR a.at >= $8)
   ORDER BY a.at DESC, a.seq DESC LIMIT $6`;

/** List filters: item types (contract names) -> resource types, and minimum instant (ISO). Wrong value is 400. */
function filterOf(query: { kind?: string[]; since?: string }): Filter {
  const kinds = query.kind === undefined ? null : [...new Set(query.kind.map(item => resourceKindOf[item as ActivityItem['kind']]))];
  if (kinds?.some(kind => kind === undefined)) throw new Refusal(400, 'invalid_schema', [{ field: 'kind', reason: 'invalid' }]);
  let since: Date | null = null;
  if (query.since !== undefined) {
    since = /^\d{4}-\d{2}-\d{2}(T[0-9:.+-]+Z?)?$/.test(query.since) ? new Date(query.since) : null;
    if (since === null || Number.isNaN(since.getTime())) throw new Refusal(400, 'invalid_schema', [{ field: 'since', reason: 'invalid' }]);
  }
  return { kinds, itemKinds: query.kind === undefined ? null : new Set(query.kind), since };
}

/** Page of the activity of the person himself, only with what he can still read (the policy is checked item by item, on time). */
async function list(scope: Scope, activity: 'favorite' | 'recent', query: { limit?: number; cursor?: string; kind?: string[]; since?: string }): Promise<ActivityPage> {
  const filter = filterOf(query);
  const { principal } = scope.identity;
  const described = new Map<Row, Described>();
  const { accepted, next } = await collectPage<Row>(
    pageLimit(query.limit), query.cursor === undefined ? null : decodeCursor(query.cursor),
    async (after, size) => (await scope.session.query<Row>(rowsSql(activity), [scope.session.tenantId, principal.workspaceId, principal.subjectId, after?.createdAt ?? null, after?.id ?? null, size, filter.kinds, filter.since])).rows,
    row => ({ createdAt: row.at, id: row.seq }),
    async row => {
      const found = await describe(scope, row.resource_kind, row.resource_id);
      // A feature type can turn more than one item type (app: panel, module, analysis): the filter is worth over the type described.
      if (!found || (filter.itemKinds && !filter.itemKinds.has(found.kind))) return false;
      described.set(row, found);
      return true;
    },
  );
  const items: ActivityItem[] = accepted.map(row => {
    const found = described.get(row)!;
    return { resource: refOf(scope, row.resource_kind, row.resource_id), kind: found.kind, title: found.title, name: found.name, path: found.path, favorite: row.favorite, at: row.at.toISOString() };
  });
  return { items, nextCursor: next } as ActivityPage;
}

async function stateOf(scope: Scope, kind: Kind, id: string): Promise<{ favorite: boolean; at: Date } | null> {
  const { principal } = scope.identity;
  const { rows } = await scope.session.query<{ activity: string; at: Date }>(
    'SELECT activity, at FROM fundacao.user_activity WHERE tenant_id = $1 AND workspace_id = $2 AND subject_id = $3 AND resource_kind = $4 AND resource_id = $5', [scope.session.tenantId, principal.workspaceId, principal.subjectId, kind, id]);
  if (rows.length === 0) return null;
  const recent = rows.find(row => row.activity === 'recent');
  return { favorite: rows.some(row => row.activity === 'favorite'), at: (recent ?? rows[0]!).at };
}

const activity: ApiModule = {
  name: 'activity',
  register(app, context) {
    let queries: QueriesService | undefined, ingestion: IngestionService | undefined;
    const scopeOf = (session: TenantSession, identity: ResolvedIdentity, requestId: string): Scope => {
      const security = context.security;
      if (!security?.catalog) throw new Refusal(503, 'dependency_unavailable');
      const runs: RunsService = context.runs ?? createRunsService({ policy: security.policy });
      queries ??= createQueriesService({ runs, catalog: security.catalog, policy: security.policy });
      ingestion ??= context.ingestion ?? createIngestionService({runs, catalog: security.catalog, policy: security.policy});
      return { session, identity, catalog: security.catalog, queries, ingestion, runs, runSources: context.runListingSources ?? [], policy: security.policy, requestId, ontology: security.ontology, experiments: context.experiments, models: context.registeredModels, gateway: context.models };
    };
    const auth = { onRequest: authenticate(context) };
    type ListQuery = { limit?: string; cursor?: string; kind?: string | string[]; since?: string };
    const page = (query: ListQuery) => ({ ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}), ...(query.cursor !== undefined ? { cursor: query.cursor } : {}), ...(query.kind !== undefined ? { kind: Array.isArray(query.kind) ? query.kind : [query.kind] } : {}), ...(query.since !== undefined ? { since: query.since } : {}) });

    /** Checks the feature (even tenant and workspace of the session, accepted type) and reading; returns the item described or null (turns 404 after track commit). */
    const target = async (scope: Scope, resource: ResourceRef): Promise<{ kind: Kind; id: string; found: Described } | null> => {
      const { principal } = scope.identity;
      if (resource.tenantId !== scope.session.tenantId || resource.workspaceId !== principal.workspaceId) return null;
      if (!(kinds as readonly string[]).includes(resource.kind)) throw new Refusal(400, 'invalid_schema', [{ field: 'body.resource.kind', reason: 'invalid' }]);
      const found = await describe(scope, resource.kind as Kind, resource.id);
      return found ? { kind: resource.kind as Kind, id: resource.id, found } : null;
    };

    app.get<{ Querystring: ListQuery }>('/v1/recents', { ...auth, schema: { querystring: listQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => list(scopeOf(session, identity, request.id), 'recent', page(request.query))));

    app.get<{ Querystring: ListQuery }>('/v1/favorites', { ...auth, schema: { querystring: listQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ session, identity }) => list(scopeOf(session, identity, request.id), 'favorite', page(request.query))));

    app.get('/v1/favorites-recents', auth, async request =>
      withIdentity(context, request, sessionRequirement, async ({ session, identity }): Promise<FavoritesRecents> => {
        const scope = scopeOf(session, identity, request.id);
        const favorites = await list(scope, 'favorite', { limit: 200 });
        const recents = await list(scope, 'recent', { limit: 50 });
        const { principal } = identity;
        const latest = (await session.query<{ epoch: string | null }>(
          'SELECT floor(extract(epoch FROM max(at)))::text AS epoch FROM fundacao.user_activity WHERE tenant_id = $1 AND workspace_id = $2 AND subject_id = $3', [session.tenantId, principal.workspaceId, principal.subjectId])).rows[0]!.epoch;
        return { subjectId: principal.subjectId, favorites: favorites.items.map(item => item.resource), recents: recents.items.map(item => ({ resource: item.resource, accessedAt: item.at })), revision: Math.max(1, Math.min(2_147_483_647, Number(latest ?? 1))) };
      }));

    app.post('/v1/recents', auth, async (request, reply) => {
      if (!isValid('ActivityRequest', request.body)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      const body = request.body as ActivityRequest;
      const item = await withIdentity(context, request, sessionRequirement, async ({ session, identity }): Promise<ActivityItem | null> => {
        const scope = scopeOf(session, identity, request.id);
        const found = await target(scope, body.resource);
        if (!found) return null;
        const { principal } = identity;
        // Impotent per minute: the instant is rounded to the minute and only advances (open again in the same minute does not change the line).
        await session.query(
          `INSERT INTO fundacao.user_activity (tenant_id, workspace_id, subject_id, activity, resource_kind, resource_id, at)
           VALUES ($1, $2, $3, 'recent', $4, $5, date_trunc('minute', clock_timestamp()))
           ON CONFLICT (tenant_id, workspace_id, subject_id, activity, resource_kind, resource_id) DO UPDATE SET at = EXCLUDED.at WHERE fundacao.user_activity.at < EXCLUDED.at`,
          [session.tenantId, principal.workspaceId, principal.subjectId, found.kind, found.id]);
        // Limit per person: the oldest ones come out.
        await session.query(
          `DELETE FROM fundacao.user_activity d USING (SELECT resource_kind, resource_id FROM fundacao.user_activity WHERE tenant_id = $1 AND workspace_id = $2 AND subject_id = $3 AND activity = 'recent'
              ORDER BY at DESC, seq DESC OFFSET $4) old
            WHERE d.tenant_id = $1 AND d.workspace_id = $2 AND d.subject_id = $3 AND d.activity = 'recent' AND d.resource_kind = old.resource_kind AND d.resource_id = old.resource_id`,
          [session.tenantId, principal.workspaceId, principal.subjectId, maxRecents]);
        const state = (await stateOf(scope, found.kind, found.id))!;
        return { resource: refOf(scope, found.kind, found.id), kind: found.found.kind, title: found.found.title, name: found.found.name, path: found.found.path, favorite: state.favorite, at: state.at.toISOString() };
      });
      // Item without access (or nonexistent) is 404 equal, after the decision trail commit.
      if (!item) throw new Refusal(404, 'not_found');
      return reply.code(201).send(item);
    });

    app.put<{ Params: { kind: Kind; id: string } }>('/v1/favorites/:kind/:id', { ...auth, schema: { params: favoriteParams } }, async request => {
      const item = await withIdentity(context, request, sessionRequirement, async ({ session, identity }): Promise<ActivityItem | null> => {
        const scope = scopeOf(session, identity, request.id);
        const found = await target(scope, refOf(scope, request.params.kind, request.params.id));
        if (!found) return null;
        const { principal } = identity;
        await session.query(
          `INSERT INTO fundacao.user_activity (tenant_id, workspace_id, subject_id, activity, resource_kind, resource_id) VALUES ($1, $2, $3, 'favorite', $4, $5) ON CONFLICT DO NOTHING`,
          [session.tenantId, principal.workspaceId, principal.subjectId, found.kind, found.id]);
        const at = (await session.query<{ at: Date }>(
          `SELECT at FROM fundacao.user_activity WHERE tenant_id = $1 AND workspace_id = $2 AND subject_id = $3 AND activity = 'favorite' AND resource_kind = $4 AND resource_id = $5`,
          [session.tenantId, principal.workspaceId, principal.subjectId, found.kind, found.id])).rows[0]!.at;
        return { resource: refOf(scope, found.kind, found.id), kind: found.found.kind, title: found.found.title, name: found.found.name, path: found.found.path, favorite: true, at: at.toISOString() };
      });
      if (!item) throw new Refusal(404, 'not_found');
      return item;
    });

    app.delete<{ Params: { kind: Kind; id: string } }>('/v1/favorites/:kind/:id', { ...auth, schema: { params: favoriteParams } }, async (request, reply) => {
      await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
        const { principal } = identity;
        await session.query(
          `DELETE FROM fundacao.user_activity WHERE tenant_id = $1 AND workspace_id = $2 AND subject_id = $3 AND activity = 'favorite' AND resource_kind = $4 AND resource_id = $5`,
          [session.tenantId, principal.workspaceId, principal.subjectId, request.params.kind, request.params.id]);
      });
      return reply.code(204).send();
    });
  },
};

export default activity;
