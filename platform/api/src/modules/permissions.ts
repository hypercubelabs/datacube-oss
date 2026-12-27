import {snippetPermissionTarget,metricViewPermissionTarget,searchMetricView} from '@datacube/queries';
import { tessAgentPermissionTarget } from '@datacube/ai-agents';
import { mcpServicePermissionTarget } from '@datacube/ai-tess';
import { modelPermissionTarget } from '@datacube/ai-router';
import { computePermissionTarget, serverlessPermissionTarget } from '@datacube/runs';
import { jobPermissionTarget } from '@datacube/jobs';
import { Refusal } from '@datacube/contracts-ts';
import { catalogPermissionTarget, assertIdempotencyKey, createGovernedTagPermissions, discoverPermissionTarget, functionPermissionTarget,secretScopePermissionTarget,cleanRoomPermissionTarget,skillPermissionTarget } from '@datacube/catalog';
import { volumePermissionTarget } from '@datacube/volumes';
import { alertPermissionTarget } from '@datacube/alerts';
import { notificationDestinationPermissionTarget } from '@datacube/notifications';
import { searchWorkspacePrincipals, servicePrincipalPermissionTarget } from '@datacube/identity';
import { createPermissionsService, PermissionDenied } from '@datacube/policy';
import { explorationPermissionTarget, objectTypePermissionTarget } from '@datacube/ontology';
import type { PermissionKind } from '@datacube/policy';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { hostedAppPermissionTarget } from '../hosted-apps/service.ts';
import { createLakebaseProjects, lakebaseProjectPermissionTarget } from '../lakebase/projects.ts';

const params = { type: 'object', required: ['kind','id'], additionalProperties: false, properties: {
  kind: { type: 'string', enum: ['metric_view','file','notebook','query','query_snippet','hosted_app','lakebase_project','secret_scope','clean_room','app','alert','folder','dataset','schema','catalog','volume','compute_pool','tess_agent','notification_destination','job','pipeline','service_principal','function','governed_tag','governed_tags','object-type','exploration','discover','skill','mcp_service','model_service'] },
  id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' },
} };
const target: Parameters<typeof createPermissionsService>[1]['target'] = (s,ws,kind,id) => kind === 'compute_pool' && ['default-interactive-compute','default-automated-compute'].includes(id) ? serverlessPermissionTarget(s,ws,id) : kind === 'secret_scope' ? secretScopePermissionTarget(s,ws,id) : kind === 'mcp_service' ? mcpServicePermissionTarget(s,ws,id) : kind === 'model_service' ? modelPermissionTarget(s,ws,id) : kind === 'skill' ? skillPermissionTarget(s,ws,id) : kind === 'clean_room' ? cleanRoomPermissionTarget(s,ws,id) : kind === 'hosted_app' ? hostedAppPermissionTarget(s,ws,kind,id) : kind === 'lakebase_project' ? lakebaseProjectPermissionTarget(s,ws,kind,id) : kind === 'metric_view' ? metricViewPermissionTarget(s,ws,id) : kind === 'query_snippet' ? snippetPermissionTarget(s,ws,id) : kind === 'discover' ? discoverPermissionTarget(s,ws,id) : kind === 'object-type' ? objectTypePermissionTarget(s,ws,id) : kind === 'exploration' ? explorationPermissionTarget(s,ws,id) : kind === 'function' ? functionPermissionTarget(s,ws,id) : kind === 'service_principal' ? servicePrincipalPermissionTarget(s,ws,id) : kind === 'job' ? jobPermissionTarget(s,ws,id) : kind === 'tess_agent' ? tessAgentPermissionTarget(s,ws,id) : kind === 'compute_pool' ? computePermissionTarget(s,ws,id) : kind === 'notification_destination' ? notificationDestinationPermissionTarget(s,ws,id) : kind === 'volume' ? volumePermissionTarget(s,ws,id) : kind === 'alert' ? alertPermissionTarget(s,ws,id) : catalogPermissionTarget(s,ws,kind,id);
const permissions: ApiModule = {
  name: 'permissions',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    app.get('/v1/principals', { ...auth, schema: { querystring: { type: 'object', additionalProperties: false, properties: { q: { type: 'string', maxLength: 256 } } } } }, async request =>
      withIdentity(context,request,sessionRequirement,({session,identity}) => searchWorkspacePrincipals(session,identity.principal.workspaceId,(request.query as {q?: string}).q)));
    app.get<{Params: {kind: PermissionKind; id: string}}>('/v1/permissions/:kind/:id',{...auth,schema:{params}},async (request,reply) => {
      const result = await withIdentity(context,request,sessionRequirement,({security,session,identity}) => ['governed_tag','governed_tags'].includes(request.params.kind) ? createGovernedTagPermissions(security.policy).get(session,identity,request.params.kind,request.params.id,{requestId:request.id}) : createPermissionsService(security.policy,{target: async (s,ws,kind,id) => kind === 'metric_view' && (!security.catalog || !await searchMetricView(s,identity,id,{requestId:request.id},{policy:security.policy,catalog:security.catalog})) ? null : target(s,ws,kind,id)}).get(session,identity,request.params.kind,request.params.id,{requestId:request.id}));
      if (result instanceof PermissionDenied) throw new Refusal(result.status,'not_found');
      return reply.header('etag',result.etag).send(result);
    });
    app.put<{Params: {kind: PermissionKind; id: string}}>('/v1/permissions/:kind/:id',{...auth,schema:{params}},async (request,reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      const match = request.headers['if-match'];
      if (typeof match !== 'string' || !/^"[a-f0-9]{64}"$/.test(match)) throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:match === undefined ? 'required' : 'invalid'}]);
      const result = await withIdentity(context,request,sessionRequirement,async ({security,session,identity}) => {
        // Datacube Database (CMP-05): What changes in access needs to reach Postgres in the same operation; server failure undoes change.
        const lakebase = request.params.kind === 'lakebase_project' ? createLakebaseProjects({host:context.lakebase??null,vault:null,policy:security.policy}) : null;
        const before = lakebase ? await lakebase.accessLevels(session,identity,request.params.id).catch(() => null) : null;
        const out = await (['governed_tag','governed_tags'].includes(request.params.kind) ? createGovernedTagPermissions(security.policy).put(session,identity,request.params.kind,request.params.id,request.body,match,key,{requestId:request.id}) : createPermissionsService(security.policy,{target: async (s,ws,kind,id) => kind === 'metric_view' && (!security.catalog || !await searchMetricView(s,identity,id,{requestId:request.id},{policy:security.policy,catalog:security.catalog})) ? null : target(s,ws,kind,id)}).put(session,identity,request.params.kind,request.params.id,request.body,match,key,{requestId:request.id}));
        if (lakebase && before && !(out instanceof PermissionDenied)) await lakebase.reconcileAccess(session,identity,request.params.id,before,{requestId:request.id});
        return out;
      });
      if (result instanceof PermissionDenied) throw new Refusal(result.status,result.status === 404 ? 'not_found' : 'forbidden',[],result.reason === 'restricted_sharing' ? {message:'Sharing is restricted for your group in this workspace. Only people who can manage this item on their own can share it.'} : undefined);
      return reply.header('etag',result.etag).send(result);
    });
  },
};
export default permissions;
