// Bundles (DAT-248, WSP-02; the reference product Asset Bundles on the workspace screen): Create › Bundle by templates, Validate and Deploy from a folder
// with datacube.yml, Target Destroy, Bundle resources › Add (New job definition, Add existing job) and, on the job page, the link with the
// bundle (notice, Disconnect from source and the development edition that returns to YAML). Jobs change by Jobs service;
// permissions of YAML, by job permissions service; files, folders and notebooks, by each one's owners.
import { createHmac } from 'node:crypto';
import { assertIdempotencyKey, catalogPermissionTarget, Denied } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { idPattern } from '@datacube/db';
import { jobPermissionTarget } from '@datacube/jobs';
import { createNotebooksService } from '@datacube/notebooks';
import { createPipelinesService } from '@datacube/pipelines';
import type { DeclarativePipeline } from '@datacube/contracts-ts';
import { readSecret } from '@datacube/installation';
import { createObjectMetadataService, createPermissionsService, decideAndAudit, isItemAdmin, ownsPermissionTarget, PermissionDenied } from '@datacube/policy';
import { objectTarget } from '../object-target.ts';
import { createQueriesService } from '@datacube/queries';
import type { ApiModule, ApiContext } from '../module.ts';
import type { SecurityRuntime } from '../auth.ts';
import { authenticate, isApiAuthenticated, sessionRequirement, withIdentity } from '../auth.ts';
import { createBundles, type BundlePrecondition } from '../bundles/deploy.ts';
import { dashboardsServiceFor } from './dashboards.ts';
import { apiJobsService } from './jobs.ts';

const params = { params: { type: 'object', properties: { id: { type: 'string', pattern: idPattern.source } }, required: ['id'], additionalProperties: false } };
function revision(value: unknown, required: boolean): number | null {
  if (value === undefined && !required) return null;
  if (typeof value !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(value)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: value === undefined ? 'required' : 'invalid' }]);
  return Number(value.slice(1, -1));
}

function bundlePrecondition(value: unknown): BundlePrecondition | null {
  const tag = typeof value === 'string' ? /^"([^/"]+)\/([1-9][0-9]{0,8})"$/.exec(value) : null;
  if (tag && idPattern.test(tag[1]!)) return { fileId: tag[1]!, revision: Number(tag[2]) };
  const legacy = revision(value, false);
  return legacy === null ? null : { revision: legacy };
}

const bundles: ApiModule = {
  name: 'bundles',
  register(app, context: ApiContext) {
    const jobs = () => { const service = context.jobs ?? apiJobsService(context); if (!service) throw new Refusal(503, 'dependency_unavailable'); return service; };
    // The same rule of job route: agenda and trigger only with the scheduler on (without it, never accepted silently).
    const scheduler = !!context.jobs || !!readSecret(process.env, 'DATACUBE_JOBS_SYSTEM_DATABASE_URL');
    const service = (security: SecurityRuntime) => {
      const catalog = security.catalog, runs = context.runs;
      if (!catalog) throw new Refusal(503, 'dependency_unavailable');
      const queries = () => { if (!runs) throw new Refusal(503, 'dependency_unavailable'); return createQueriesService({ catalog, policy: security.policy, runs }); };
      const permissions = createPermissionsService(security.policy, { target: (s, ws, _kind, id) => jobPermissionTarget(s, ws, id) });
      const metadata = createObjectMetadataService(security.policy, objectTarget);
      // resources.pipelines: the ETL pipelines (declarative) by pipeline service; permissions by the permission service (kind pipeline).
      const pipelineService = () => { const found = context.pipelines ?? (runs ? createPipelinesService({ policy: security.policy, catalog, runs }) : undefined); if (!found) throw new Refusal(503, 'dependency_unavailable'); return found.declarative; };
      const objectPermissions = createPermissionsService(security.policy, { target: (s, ws, kind, id) => catalogPermissionTarget(s, ws, kind, id) });
      return createBundles({ catalog, jobs, policy: security.policy, scheduler,
        dashboards: () => dashboardsServiceFor(context),
        dashboardPermissions: {
          get: async (s, i, id, ctx) => { const r = await objectPermissions.get(s, i, 'app', id, ctx); return r instanceof PermissionDenied ? null : r; },
          put: async (s, i, id, body, etag, key, ctx) => { const r = await objectPermissions.put(s, i, 'app', id, body, etag, key, ctx); return r instanceof PermissionDenied ? null : r; },
        },
        notebooks: () => { if (!runs) throw new Refusal(503, 'dependency_unavailable'); return createNotebooksService({ runs, catalog, policy: security.policy, queries: queries(), cursorKey: createHmac('sha256', security.policy.versionKey).update('datacube/notebook-cursors/v1').digest() }); },
        queryVersion: async (s, i, id, ctx) => { const q = await queries().get(s, i, id, null, ctx); return q instanceof Denied ? null : q.ref.version; },
        // Job tags: same as the /v1/tags/job/{id} route (the Job page tags section).
        tags: {
          get: async (s, i, id, ctx) => { const r = await metadata.get(s, i, 'tags', 'job', id, { tags: [] as { key: string; value?: string }[] }, ctx); return { tags: r.tags.map(t => ({ key: t.key, value: t.value ?? '' })), revision: r.revision }; },
          put: async (s, i, id, tags, revision, key, ctx) => { await metadata.put(s, i, 'tags', 'job', id, { tags: tags.map(t => t.value ? { key: t.key, value: t.value } : { key: t.key }) }, revision, key, ctx); },
        },
        pipelines: () => {
          const d = pipelineService();
          return {
            get: (s, i, id, ctx) => d.get(s, i, id, ctx),
            create: (s, i, body, key, ctx) => d.create(s, i, body, key, ctx),
            edit: async (s, i, id, body, expected, key, ctx) => (await d.edit(s, i, id, body, expected, key, ctx)) as DeclarativePipeline,
            remove: async (s, i, id, expected, key, ctx) => { await d.remove(s, i, id, expected, key, ctx); },
            // Edit pipeline: owner, pipeline administrator or policy-writing operation (the same verification as pipeline service).
            canWrite: async (s, i, id, ctx) => {
              const ws = i.principal.workspaceId, target = await catalogPermissionTarget(s, ws, 'pipeline', id);
              if (target && (ownsPermissionTarget(i, target) || await isItemAdmin(s, i, 'pipeline'))) return true;
              const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws, kind: 'pipeline', id, version: 'current' }, operation: 'write', purpose: i.principal.purpose }, { requestId: ctx.requestId }, security.policy);
              return decision.allow && decision.rowFilterDigest === null;
            },
          };
        },
        // Table reads by a pipeline (catalog.schema.tabela): the newest snapshot and columns, with permissions of those who deploy.
        tables: async (s, i, full, ctx) => {
          const [c, sc, t] = full.split('.');
          const found = await catalog.getTable(s, i, { catalog: c!, schema: sc!, table: t! }, { requestId: ctx.requestId });
          return found instanceof Denied ? null : { snapshot: found.snapshot, columns: found.columns };
        },
        pipelinePermissions: {
          get: async (s, i, id, ctx) => { const r = await objectPermissions.get(s, i, 'pipeline', id, ctx); return r instanceof PermissionDenied ? null : r; },
          put: async (s, i, id, body, etag, key, ctx) => { const r = await objectPermissions.put(s, i, 'pipeline', id, body, etag, key, ctx); return r instanceof PermissionDenied ? null : r; },
        },
        permissions: {
          get: async (s, i, id, ctx) => { const r = await permissions.get(s, i, 'job', id, ctx); return r instanceof PermissionDenied ? null : r; },
          put: async (s, i, id, body, etag, key, ctx) => { const r = await permissions.put(s, i, 'job', id, body, etag, key, ctx); return r instanceof PermissionDenied ? null : r; },
        } });
    };
    const ctx = (request: Parameters<typeof isApiAuthenticated>[0]) => ({ requestId: request.id, launchTrigger: isApiAuthenticated(request) ? 'api' as const : 'manual' as const });
    const optionalKey = (header: unknown) => header === undefined ? null : assertIdempotencyKey(header);
    const auth = { onRequest: authenticate(context) };

    app.post('/v1/bundles', auth, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).create(session, identity, request.body ?? {}, key, ctx(request)));
      return reply.code(201).send(created);
    });
    app.post<{ Params: { id: string } }>('/v1/bundles/:id/deploy', { ...auth, schema: params }, async (request, reply) => {
      const tag = request.headers['if-match'];
      const key = optionalKey(request.headers['idempotency-key']), expected = tag === '*' ? tag : bundlePrecondition(tag);
      const { value, etag } = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).deploy(session, identity, request.params.id, request.body ?? {}, key, expected, ctx(request)));
      if (etag) reply.header('ETag', etag);
      return value;
    });
    app.post<{ Params: { id: string } }>('/v1/bundles/:id/destroy', { ...auth, schema: params }, async request => {
      const key = optionalKey(request.headers['idempotency-key']), expected = bundlePrecondition(request.headers['if-match']);
      return withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).destroy(session, identity, request.params.id, request.body ?? {}, key, expected, ctx(request)));
    });
    app.post<{ Params: { id: string } }>('/v1/bundles/:id/resources', { ...auth, schema: params }, async (request, reply) => {
      const key = optionalKey(request.headers['idempotency-key']), expected = bundlePrecondition(request.headers['if-match']);
      const added = await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).addResource(session, identity, request.params.id, request.body ?? {}, key, expected, ctx(request)));
      return reply.code(201).send(added);
    });
    // Job page: the bundle that implanted it, Disconnect from source and the edition that returns to the YAML (person's own development).
    app.get<{ Params: { id: string } }>('/v1/bundles/jobs/:id', { ...auth, schema: params }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).jobLink(session, identity, request.params.id, ctx(request))));
    app.post<{ Params: { id: string } }>('/v1/bundles/jobs/:id/disconnect', { ...auth, schema: params }, async request => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match'], true)!;
      return withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).disconnect(session, identity, request.params.id, key, expected, ctx(request)));
    });
    app.post<{ Params: { id: string } }>('/v1/bundles/jobs/:id/yaml', { ...auth, schema: params }, async request => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match'], true)!;
      return withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => service(security).writeJobYaml(session, identity, request.params.id, key, expected, ctx(request)));
    });
  },
};
export default bundles;
