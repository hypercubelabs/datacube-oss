import {workspaceFolder} from '../workspace-folder.ts';
import {withPipelineType,withPipelineTypes} from '../workspace-entry-metadata.ts';
import { syncWorkspaceAlertName } from '@datacube/alerts';
import { syncWorkspaceAgentName } from '@datacube/ai-agents';
import { importWorkspace, importMultipart, importUrl } from '../workspace-import.ts';
import { decideAndAudit } from '@datacube/policy';
import { isValid } from '@datacube/contracts-ts';
import { exportWorkspaceFolder } from '../workspace-export.ts';
import { cloneWorkspaceAsset } from '../workspace-clone.ts';
import { workspaceServices } from '../workspace-services.ts';
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap, tickTrashRetention } from '@datacube/catalog';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';

const catalogOf = (s: SecurityRuntime) => { if (!s.catalog) throw new Refusal(503, 'dependency_unavailable'); return s.catalog; };
const params = { type: 'object', properties: { id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' } }, required: ['id'], additionalProperties: false } as const;
const revision = (value: unknown) => {
  if (typeof value !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(value)) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return Number(value.slice(1, -1));
};

const workspace: ApiModule = {
  name: 'workspace',
  register(app, context) {
    if (context.security?.catalog) (context.schedulables ??= []).push({ kind: 'workspace-trash', tick: (session, ctx) => tickTrashRetention(session, ctx) });
    app.get('/v1/workspace', { onRequest: authenticate(context) }, async request => unwrap(await withIdentity(context, request, sessionRequirement,
      ({ security, session, identity }) => catalogOf(security).workspaceTree(session, identity, { requestId: request.id }))));
    app.get<{ Params: { id: string }; Querystring: { limit?: string; cursor?: string } }>('/v1/folders/:id/items', {
      onRequest: authenticate(context), schema: { params, querystring: { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false } },
    }, async request => withIdentity(context, request, sessionRequirement, async ({ security, session, identity }) => {
      const page = await workspaceFolder(context, security, session, identity, request.params.id,
        { ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}), ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}) }, { requestId: request.id });
      return {...page, items: await withPipelineTypes(session, identity.principal.workspaceId, page.items)};
    }));
    app.post('/v1/folders', { onRequest: authenticate(context) }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const entry = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).createFolder(session, identity, request.body, key, { requestId: request.id })));
      return reply.code(201).header('etag', `"${entry.revision}"`).header('location', `/v1/assets/${entry.ref.id}`).send(entry);
    });
    app.addContentTypeParser(/^multipart\/form-data(?:;|$)/i,{parseAs:'buffer',bodyLimit:10493952},(_request,body,done)=>done(null,body));
    app.post<{Params:{id:string}}>('/v1/folders/:id/import',{onRequest:authenticate(context),schema:{params},bodyLimit:10493952},async(request,reply)=>{
      const key=assertIdempotencyKey(request.headers['idempotency-key']);
      const type=request.headers['content-type']??'';
      const result=await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
        const target=unwrap(await catalogOf(security).getAsset(session,identity,request.params.id,{requestId:request.id}));
        if(target.kind!=='folder')throw new Refusal(404,'not_found');
        if(!(await decideAndAudit(session,identity,{resource:target.ref,operation:'write',purpose:identity.principal.purpose},{requestId:request.id},security.policy)).decision.allow)throw new Refusal(404,'not_found');
        let upload;
        if(Buffer.isBuffer(request.body))upload=importMultipart(type,request.body);
        else {if(!isValid('WorkspaceImportRequest',request.body))throw new Refusal(400,'invalid_schema');upload=await importUrl((request.body as {url:string}).url);}
        return importWorkspace(context,security,session,identity,request.params.id,upload,key,{requestId:request.id});
      });
      return reply.code(201).send(result);
    });
    app.get<{Params:{id:string};Querystring:{format:'dbc'|'source-zip'|'html-zip'}}>('/v1/folders/:id/export',{onRequest:authenticate(context),schema:{params,querystring:{type:'object',required:['format'],additionalProperties:false,properties:{format:{type:'string',enum:['dbc','source-zip','html-zip']}}}}},async(request,reply)=>{
      const file=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>exportWorkspaceFolder(context,security,session,identity,request.params.id,request.query.format,{requestId:request.id}));
      return reply.header('cache-control','no-store').header('x-content-type-options','nosniff').header('content-disposition',`attachment; filename="${file.filename}"`).type('application/zip').send(file.content);
    });
    app.post<{Params:{id:string}}>('/v1/assets/:id/clone',{onRequest:authenticate(context),schema:{params}},async(request,reply)=>{
      const key=assertIdempotencyKey(request.headers['idempotency-key']);
      const result=await withIdentity(context,request,sessionRequirement,({security,session,identity})=>cloneWorkspaceAsset(context,security,session,identity,request.params.id,request.body,key,{requestId:request.id}));
      return reply.code(201).header('etag',`"${result.revision}"`).send(result);
    });
    app.patch<{ Params: { id: string } }>('/v1/assets/:id', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      const entry = unwrap(await withIdentity(context, request, sessionRequirement, async ({ security, session, identity }) => {
        const catalog = catalogOf(security), ctx = { requestId: request.id };
        const changed = unwrap(await catalog.changeWorkspaceEntry(session, identity, request.params.id, request.body, expected, ctx));
        const body = request.body as {name?: string};
        if (body.name !== undefined && changed.kind === 'alert') await syncWorkspaceAlertName(session,identity.principal.workspaceId,changed.ref.id,body.name);
        if (body.name !== undefined && changed.kind === 'tess_agent') await syncWorkspaceAgentName(session,identity.principal.workspaceId,changed.ref.id,body.name);
        if (changed.kind === 'app' && changed.appKind === 'dashboard' && body.name !== undefined) {
          const { dashboards } = workspaceServices(context, security);
          const current = unwrap(await dashboards.get(session, identity, changed.ref.id, 'draft', ctx));
          unwrap(await dashboards.rename(session, identity, changed.ref.id, {title:body.name}, current.application.revision, ctx));
          return catalog.getWorkspaceEntry(session, identity, changed.ref.id, ctx);
        }
        return withPipelineType(session, identity.principal.workspaceId, changed);
      }));
      return reply.header('etag', `"${entry.revision}"`).send(entry);
    });
    const pageQuery = { type: 'object', properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } }, additionalProperties: false } as const;
    const page = (query: { limit?: string; cursor?: string }) => ({ ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}), ...(query.cursor !== undefined ? { cursor: query.cursor } : {}) });
    // Trash (DAT-55): what the person himself has deleted; restore returns to the original parent (if it exists and it can record) or Home.
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/trash', { onRequest: authenticate(context), schema: { querystring: pageQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).listTrash(session, identity, page(request.query), { requestId: request.id })));
    app.post<{ Params: { id: string } }>('/v1/trash/:id/restore', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = request.headers['if-match'] === undefined ? undefined : revision(request.headers['if-match']);
      const entry = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).restoreFromTrash(session, identity, request.params.id, expected, { requestId: request.id })));
      return reply.header('etag', `"${entry.revision}"`).send(entry);
    });
    // Move to Trash query or dashboard (DAT-55): Go to the person's trash, back by /restore. Delete API (DELETE /v1/dashboards/{id}) goes straight ahead without trash.
    app.post<{ Params: { id: string } }>('/v1/assets/:id/trash', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      assertIdempotencyKey(request.headers['idempotency-key']);
      const expected = request.headers['if-match'] === undefined ? undefined : revision(request.headers['if-match']);
      const entry = unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).trashEntry(session, identity, request.params.id, expected, { requestId: request.id })));
      return reply.header('etag', `"${entry.revision}"`).send(entry);
    });
    // Definitive deletion (DAT-55): one item from the trash bin or the whole trash. Repeat is 404 (item) or 204 (empty).
    app.delete<{ Params: { id: string } }>('/v1/trash/:id', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).purgeTrashItem(session, identity, request.params.id, { requestId: request.id })));
      return reply.code(204).send();
    });
    app.delete('/v1/trash', { onRequest: authenticate(context) }, async (request, reply) => {
      await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).emptyTrash(session, identity, { requestId: request.id }));
      return reply.code(204).send();
    });
    // Shared with me: policy rules with exact id that give reading to the person (direct or per group), 90 days.
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/shared-with-me', { onRequest: authenticate(context), schema: { querystring: pageQuery } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).listSharedWithMe(session, identity, page(request.query), { requestId: request.id })));
    app.delete<{ Params: { id: string } }>('/v1/folders/:id', { onRequest: authenticate(context), schema: { params } }, async (request, reply) => {
      const expected = revision(request.headers['if-match']);
      unwrap(await withIdentity(context, request, sessionRequirement, ({ security, session, identity }) => catalogOf(security).deleteFolder(session, identity, request.params.id, expected, { requestId: request.id })));
      return reply.code(204).send();
    });
  },
};
export default workspace;
