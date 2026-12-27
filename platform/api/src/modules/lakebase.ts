// Datacube Database Postgres (DAT-279, CMP-05; the reference product /lakebase/projects "Database Projects").True projects on a Postgres server that the
// operator connects to Datacube (DATACUBE_LAKEBASE_ADMIN_URL or _FILE). Without it, the list answers host.configured=false and the shares 503.
// Each person enters with their own one hour role and token, which only returns in Connect's response. The role owner has no password (DAT-320).
// The vault is only used to erase, with the design, the password that the old projects kept.
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { lakebaseVault } from '@datacube/secrets';
import type { ApiModule, ApiContext } from '../module.ts';
import type { FastifyRequest } from 'fastify';
import type { IdentityScope, SecurityRuntime } from '../auth.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { lakebaseHostFromEnv, ownerRole } from '../lakebase/host.ts';
import { createLakebaseProjects, sweepLakebaseAccess } from '../lakebase/projects.ts';
import { cdfStatusPublisher, lakebaseCdfFromEnv } from '../lakebase/cdf.ts';
import { lakebaseRestoreJobsFromEnv } from '../lakebase/restore-jobs.ts';
import { sweepRestores } from '../lakebase/restore.ts';
import { createSyncedTables, engineSource } from '../lakebase/synced.ts';
import { createCdfFeeds } from '../lakebase/cdf-feeds.ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { activityWindows, sampleLakebaseActivity, type ActivityWindow } from '../lakebase/activity-history.ts';

const revision = (value: unknown): number => {
  if (typeof value !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(value)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(value.slice(1, -1));
};

const lakebase: ApiModule = {
  name: 'lakebase',
  register(app, context: ApiContext) {
    const options = { onRequest: authenticate(context) };
    const owned = context.lakebase === undefined;
    const host = owned ? lakebaseHostFromEnv(process.env) : context.lakebase ?? null;
    if (owned) context.lakebase = host;
    if (owned && host) app.addHook('onClose', async () => { await host.close(); });
    // Time restoration (PITR): jobs exchanged with sidecar by volume lakebase_pitr_jobs. Tests inject context.lakebaseRestore.
    const restore = context.lakebaseRestore === undefined ? lakebaseRestoreJobsFromEnv(process.env) : context.lakebaseRestore;
    if (context.db) (context.schedulables ??= []).push({ kind: 'lakebase-activity', tick: session => sampleLakebaseActivity(session, host) });
    // Datacube Database CDF: Logic Replication Slots Alarm (bytes retained x limit), posted next to the PITR window. No role password, off.
    const cdf = context.lakebaseCdf !== undefined ? context.lakebaseCdf : lakebaseCdfFromEnv(process.env);
    const cdfDir = process.env.DATACUBE_LAKEBASE_PITR_JOBS_DIR?.trim();
    if (context.db && cdf && cdfDir?.startsWith('/')) { const publish = cdfStatusPublisher(cdf, cdfDir); (context.schedulables ??= []).push({ kind: 'lakebase-cdf-slots', tick: () => publish() }); }
    if (context.db && context.security && host) (context.schedulables ??= []).push({ kind: 'lakebase-access', tick: (session, c) => sweepLakebaseAccess(session, host, context.security!.policy, c) });
    if (context.db && restore) (context.schedulables ??= []).push({ kind: 'lakebase-restore', tick: session => sweepRestores(session, host, restore) });
    const projects = (security: SecurityRuntime) => createLakebaseProjects({ host, vault: context.secrets ? lakebaseVault(context.secrets) : null, policy: security.policy, restore });
    const syncedCache = new WeakMap<SecurityRuntime, ReturnType<typeof createSyncedTables>>();
    const synced = (security: SecurityRuntime) => {
      let found = syncedCache.get(security);
      if (!found) {
        const catalog = security.catalog ?? null;
        const runs = context.runs ?? createRunsService({ policy: security.policy });
        const source = context.syncedSource !== undefined ? context.syncedSource : catalog ? engineSource({ queries: createQueriesService({ runs, catalog, policy: security.policy }), runs }) : null;
        found = createSyncedTables({ host, catalog, source, db: context.db ?? null, policy: security.policy, ...(context.syncedOptions ?? {}) });
        syncedCache.set(security, found);
      }
      return found;
    };
    if (context.db && context.security?.catalog) (context.schedulables ??= []).push({ kind: 'lakebase-synced', tick: (session, c) => synced(context.security!).tick(session, c) });
    // Datacube Database CDF, feed by schema (slice 2): routes below; the executable walks on the scheduler, in its own track (kind lakebase-cdf), with batch cadence of ~15 s.
    const feedsCache = new WeakMap<SecurityRuntime, ReturnType<typeof createCdfFeeds>>();
    const feeds = (security: SecurityRuntime) => {
      let found = feedsCache.get(security);
      if (!found) {
        const runs = context.runs ?? createRunsService({ policy: security.policy });
        found = createCdfFeeds({ cdf, catalog: security.catalog ?? null, runs, host, policy: security.policy, ...(context.cdfFeedsOptions ?? {}) });
        feedsCache.set(security, found);
      }
      return found;
    };
    if (context.db && context.security?.catalog && cdf) (context.schedulables ??= []).push({ kind: 'lakebase-cdf', tick: (session, c) => feeds(context.security!).tick(session, c) });
    const runFeeds = <T>(request: FastifyRequest, fn: (p: ReturnType<typeof feeds>, scope: IdentityScope) => Promise<T>) =>
      withIdentity<T>(context, request, sessionRequirement, scope => fn(feeds(scope.security), scope));
    const ctx = (request: { id: string }) => ({ requestId: request.id });
    app.post('/v1/lakebase-cdf-feeds', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = await runFeeds(request, (p, { session, identity }) => p.start(session, identity, request.body ?? {}, key, ctx(request)));
      return reply.code(202).header('etag', `"${doc.revision}"`).header('location', `/v1/lakebase-cdf-feeds/${doc.id}`).send(doc);
    });
    app.get<{ Querystring: { projectId?: string; branch?: string } }>('/v1/lakebase-cdf-feeds', options, async (request, reply) => {
      const doc = await runFeeds(request, (p, { session, identity }) => p.list(session, identity, request.query, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/lakebase-cdf-feeds/:id', options, async (request, reply) => {
      const doc = await runFeeds(request, (p, { session, identity }) => p.get(session, identity, request.params.id, ctx(request)));
      return reply.header('cache-control', 'no-store').header('etag', `"${doc.revision}"`).send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/lakebase-cdf-feeds/:id/tables', options, async (request, reply) => {
      const doc = await runFeeds(request, (p, { session, identity }) => p.tables(session, identity, request.params.id, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.post<{ Params: { id: string } }>('/v1/lakebase-cdf-feeds/:id/disable', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
      const doc = await runFeeds(request, (p, { session, identity }) => p.disable(session, identity, request.params.id, expected, key, ctx(request)));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
    const run = <T>(request: FastifyRequest, fn: (p: ReturnType<typeof projects>, scope: IdentityScope) => Promise<T>) =>
      withIdentity<T>(context, request, sessionRequirement, scope => fn(projects(scope.security), scope));

    const runSynced = <T>(request: FastifyRequest, fn: (p: ReturnType<typeof synced>, scope: IdentityScope) => Promise<T>) =>
      withIdentity<T>(context, request, sessionRequirement, scope => fn(synced(scope.security), scope));
    app.post('/v1/synced-tables', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const doc = await runSynced(request, (p, { session, identity }) => p.create(session, identity, request.body ?? {}, key, ctx(request)));
      return reply.code(202).header('etag', `"${doc.revision}"`).header('location', `/v1/synced-tables/${doc.id}`).send(doc);
    });
    app.get<{ Querystring: { projectId?: string; catalog?: string; schema?: string; table?: string } }>('/v1/synced-tables', options, async (request, reply) => {
      const doc = await runSynced(request, (p, { session, identity }) => p.list(session, identity, request.query, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/synced-tables/:id', options, async (request, reply) => {
      const doc = await runSynced(request, (p, { session, identity }) => p.get(session, identity, request.params.id, ctx(request)));
      return reply.header('cache-control', 'no-store').header('etag', `"${doc.revision}"`).send(doc);
    });
    app.post<{ Params: { id: string } }>('/v1/synced-tables/:id/sync', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
      const doc = await runSynced(request, (p, { session, identity }) => p.syncNow(session, identity, request.params.id, expected, key, ctx(request)));
      return reply.code(202).header('etag', `"${doc.revision}"`).header('location', `/v1/synced-tables/${doc.id}`).send(doc);
    });
    app.delete<{ Params: { id: string } }>('/v1/synced-tables/:id', options, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      await runSynced(request, (p, { session, identity }) => p.remove(session, identity, request.params.id, expected, ctx(request)));
      return reply.code(204).send();
    });
    app.get('/v1/lakebase/projects', options, async request =>
      run(request, (p, { session, identity }) => p.list(session, identity, ctx(request))));
    app.post('/v1/lakebase/projects', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const created: { physical?: string } = {};
      try {
        const doc = await run(request, (p, { session, identity }) => p.create(session, identity, request.body, key, ctx(request), created));
        return reply.code(201).header('etag', `"${doc.revision}"`).header('location', `/v1/lakebase/projects/${doc.id}`).send(doc);
      } catch (error) {
        // The database was created on the server but the registry did not confirm: deletes what was orphaned (server only names, IF EXISTS).
        if (created.physical && host) await host.drop(created.physical, [ownerRole(created.physical)]).catch(() => undefined);
        throw error;
      }
    });
    app.get<{ Params: { id: string } }>('/v1/lakebase/projects/:id', options, async (request, reply) => {
      const doc = await run(request, (p, { session, identity }) => p.get(session, identity, request.params.id, ctx(request)));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
    app.get<{ Params: { id: string }; Querystring: { branch?: string } }>('/v1/lakebase/projects/:id/tables', options, async (request, reply) => {
      const doc=await run(request,(p,{session,identity})=>p.tables(session,identity,request.params.id,ctx(request),request.query.branch));
      return reply.header('cache-control','no-store').send(doc);
    });
    app.post<{ Params: { id: string; schema: string; name: string } }>('/v1/lakebase/projects/:id/tables/:schema/:name/rows', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const { id, schema, name } = request.params;
      const doc = await run(request, (p, { session, identity }) => p.writeRow(session, identity, id, schema, name, request.body ?? {}, key, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/lakebase/projects/:id/metrics', options, async (request, reply) => {
      const doc=await run(request,(p,{session,identity})=>p.metrics(session,identity,request.params.id,ctx(request)));
      return reply.header('cache-control','no-store').send(doc);
    });
    app.get<{ Params: { id: string }; Querystring: { window?: ActivityWindow } }>('/v1/lakebase/projects/:id/metrics/activity', {
      ...options, schema: { querystring: { type: 'object', properties: { window: { type: 'string', enum: Object.keys(activityWindows) } } } },
    }, async (request, reply) => {
      const window = request.query.window ?? 'hour';
      const doc = await run(request, (p, { session, identity }) => p.activityHistory(session, identity, request.params.id, window, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/lakebase/projects/:id/restore-window', options, async (request, reply) => {
      const doc = await run(request, (p, { session, identity }) => p.restoreWindow(session, identity, request.params.id, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.get<{ Params: { id: string } }>('/v1/lakebase/projects/:id/branches', options, async (request, reply) => {
      const doc = await run(request, (p, { session, identity }) => p.listBranches(session, identity, request.params.id, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.post<{ Params: { id: string } }>('/v1/lakebase/projects/:id/branches', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
      const doc = await run(request, (p, { session, identity }) => p.createBranch(session, identity, request.params.id, request.body ?? {}, expected, key, ctx(request)));
      // Restoration in time: branch is born CREATING and load ends later (202); common copy: 201.
      return reply.code(doc.state === 'CREATING' ? 202 : 201).header('etag', `"${doc.revision}"`).header('location', `/v1/lakebase/projects/${request.params.id}/branches/${doc.id}`).send(doc);
    });
    app.get<{ Params: { id: string; branchId: string } }>('/v1/lakebase/projects/:id/branches/:branchId', options, async (request, reply) => {
      const doc = await run(request, (p, { session, identity }) => p.getBranch(session, identity, request.params.id, request.params.branchId, ctx(request)));
      return reply.header('cache-control', 'no-store').header('etag', `"${doc.revision}"`).send(doc);
    });
    app.delete<{ Params: { id: string; branchId: string } }>('/v1/lakebase/projects/:id/branches/:branchId', options, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      await run(request, (p, { session, identity }) => p.removeBranch(session, identity, request.params.id, request.params.branchId, expected, ctx(request)));
      return reply.code(204).send();
    });
    app.post<{ Params: { id: string; branchId: string } }>('/v1/lakebase/projects/:id/branches/:branchId/reset', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
      const doc = await run(request, (p, { session, identity }) => p.resetBranch(session, identity, request.params.id, request.params.branchId, expected, key, ctx(request)));
      return reply.header('etag', `"${doc.revision}"`).send(doc);
    });
    for (const [action, state] of [['suspend', 'SUSPENDED'], ['start', 'ACTIVE']] as const) {
      app.post<{ Params: { id: string; branchId: string } }>(`/v1/lakebase/projects/:id/branches/:branchId/${action}`, options, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
        const doc = await run(request, (p, { session, identity }) => p.setBranchCompute(session, identity, request.params.id, request.params.branchId, state, expected, key, ctx(request)));
        return reply.header('etag', `"${doc.revision}"`).send(doc);
      });
    }
    app.delete<{ Params: { id: string } }>('/v1/lakebase/projects/:id', options, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      await run(request, (p, { session, identity }) => p.remove(session, identity, request.params.id, expected, ctx(request)));
      return reply.code(204).send();
    });
    for (const [action, state] of [['suspend', 'SUSPENDED'], ['start', 'ACTIVE']] as const) {
      app.post<{ Params: { id: string } }>(`/v1/lakebase/projects/:id/${action}`, options, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
        const doc = await run(request, (p, { session, identity }) => p.setCompute(session, identity, request.params.id, state, expected, key, ctx(request)));
        return reply.header('etag', `"${doc.revision}"`).send(doc);
      });
    }
    for (const [action, enabled] of [['enable', true], ['disable', false]] as const) {
      app.post<{ Params: { id: string } }>(`/v1/lakebase/projects/:id/data-api/${action}`, options, async (request, reply) => {
        const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
        const doc = await run(request, (p, { session, identity }) => p.setDataApi(session, identity, request.params.id, enabled, expected, key, ctx(request)));
        return reply.header('etag', `"${doc.revision}"`).send(doc);
      });
    }
    app.get<{ Params: { id: string; schema: string; table: string }; Querystring: Record<string, string | string[] | undefined> }>('/v1/lakebase/projects/:id/data-api/:schema/:table', options, async (request, reply) => {
      const { id, schema, table } = request.params;
      const page = await run(request, (p, { session, identity }) => p.dataApiRead(session, identity, id, schema, table, request.query, ctx(request)));
      // Like PostgREST: Content-Range "fim/total start"; the total is "*" as long as there are more pages.
      const range = page.items.length ? `${page.start}-${page.start + page.items.length - 1}` : '*';
      const total = page.hasMore || !page.items.length ? '*' : page.start + page.items.length;
      return reply.header('cache-control', 'no-store').header('content-range', `${range}/${total}`).send(page.items);
    });
    app.post<{ Params: { id: string } }>('/v1/lakebase/projects/:id/credentials', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
      const doc = await run(request, (p, { session, identity }) => p.credential(session, identity, request.params.id, request.body ?? {}, expected, key, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
    app.post<{ Params: { id: string } }>('/v1/lakebase/projects/:id/statements', options, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']), expected = revision(request.headers['if-match']);
      const doc = await run(request, (p, { session, identity }) => p.statements(session, identity, request.params.id, request.body ?? {}, expected, key, ctx(request)));
      return reply.header('cache-control', 'no-store').send(doc);
    });
  },
};
export default lakebase;
