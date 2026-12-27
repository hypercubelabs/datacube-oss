// DAT-131: Ontology branches (owner Ontology). Drafts of types, interfaces and Action types; proposed with diff, revision and atomic blending.
//   GET/POST /v1/ontology-branches, GET /v1/ontology-branches/{id}, GET .../diff, GET .../object-types[/{typeId}] (types like branch sees them)
//   GET/PUT/DELETE .../resources/{kind}/{resourceId}, POST .../preview, .../rebase, .../proposite, .../reviews, .../merge, .../discard, GET/POST .../activity
// The main one reads none of these drafts. Denied and nonexistent respond equal (404).
import { Refusal } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import type { OntologyService } from '@datacube/ontology';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { SecurityRuntime } from '../auth.ts';

const identifier = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$';
const idParam = { type: 'string', pattern: identifier } as const;
const pageProperties = { limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' }, cursor: { type: 'string', minLength: 1, maxLength: 2048 } } as const;
const pageOf = (q: { limit?: string; cursor?: string }) => ({ ...(q.limit === undefined ? {} : { limit: Number(q.limit) }), ...(q.cursor === undefined ? {} : { cursor: q.cursor }) });
const ontologyOf = (security: SecurityRuntime): OntologyService => { if (!security.ontology) throw new Refusal(503, 'dependency_unavailable'); return security.ontology; };
const branchParams = { type: 'object', properties: { id: idParam } } as const;
const resourceParams = { type: 'object', properties: { id: idParam, kind: { type: 'string', enum: ['object-type', 'interface', 'action-type'] }, resourceId: idParam } } as const;
type P = { id: string };
type R = { id: string; kind: string; resourceId: string };
type Call = Parameters<Parameters<typeof withIdentity>[3]>[0];

const ontologyBranches: ApiModule = {
  name: 'ontology-branches',
  register(app, context) {
    const run = (request: Parameters<typeof withIdentity>[1], fn: (o: OntologyService, a: Call) => Promise<unknown>): Promise<any> =>
      withIdentity(context, request, sessionRequirement, (a: Call) => fn(ontologyOf(a.security), a) as Promise<never>);
    const ctx = (request: { id: string }) => ({ requestId: request.id });

    app.get<{ Querystring: { limit?: string; cursor?: string; state?: string } }>('/v1/ontology-branches', { onRequest: authenticate(context), schema: { querystring: { type: 'object', additionalProperties: false, properties: { ...pageProperties, state: { type: 'string', maxLength: 32 } } } } }, async request =>
      run(request, (o, { session, identity }) => o.listBranches(session, identity, { ...pageOf(request.query), ...(request.query.state ? { state: request.query.state } : {}) }, ctx(request))));
    app.post('/v1/ontology-branches', { onRequest: authenticate(context) }, async (request, reply) => {
      const created = unwrap(await run(request, (o, { session, identity }) => o.createBranch(session, identity, request.body, ctx(request))));
      return reply.code(201).header('location', `/v1/ontology-branches/${created.ref.id}`).send(created);
    });
    app.get<{ Params: P }>('/v1/ontology-branches/:id', { onRequest: authenticate(context), schema: { params: branchParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.getBranch(session, identity, request.params.id, ctx(request)))));
    app.put<{ Params: P }>('/v1/ontology-branches/:id/settings', { onRequest: authenticate(context), schema: { params: branchParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.setBranchSettings(session, identity, request.params.id, request.body, ctx(request)))));
    app.get<{ Params: P }>('/v1/ontology-branches/:id/diff', { onRequest: authenticate(context), schema: { params: branchParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.branchDiff(session, identity, request.params.id, ctx(request)))));
    app.get<{ Params: P }>('/v1/ontology-branches/:id/object-types', { onRequest: authenticate(context), schema: { params: branchParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.branchTypes(session, identity, request.params.id, ctx(request)))));
    app.get<{ Params: P & { typeId: string }; Querystring: { limit?: string; cursor?: string } }>('/v1/ontology-branches/:id/object-types/:typeId', { onRequest: authenticate(context), schema: { params: { type: 'object', properties: { id: idParam, typeId: idParam } }, querystring: { type: 'object', additionalProperties: false, properties: pageProperties } } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.branchType(session, identity, request.params.id, request.params.typeId, pageOf(request.query), ctx(request)))));
    app.get<{ Params: R }>('/v1/ontology-branches/:id/resources/:kind/:resourceId', { onRequest: authenticate(context), schema: { params: resourceParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.branchResource(session, identity, request.params.id, request.params.kind, request.params.resourceId, ctx(request)))));
    app.put<{ Params: R }>('/v1/ontology-branches/:id/resources/:kind/:resourceId', { onRequest: authenticate(context), schema: { params: resourceParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.putBranchResource(session, identity, request.params.id, request.params.kind, request.params.resourceId, request.body, ctx(request)))));
    app.delete<{ Params: R }>('/v1/ontology-branches/:id/resources/:kind/:resourceId', { onRequest: authenticate(context), schema: { params: resourceParams } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.deleteBranchResource(session, identity, request.params.id, request.params.kind, request.params.resourceId, ctx(request)))));
    const post = (suffix: string, call: (o: OntologyService, a: Call, id: string, body: unknown, c: { requestId: string }) => Promise<unknown>) =>
      app.post<{ Params: P }>(`/v1/ontology-branches/:id/${suffix}`, { onRequest: authenticate(context), schema: { params: branchParams } }, async request =>
        unwrap(await run(request, (o, a) => call(o, a, request.params.id, request.body, ctx(request)))));
    post('preview', (o, a, id, body, c) => o.previewBranch(a.session, a.identity, id, body, c));
    post('rebase', (o, a, id, body, c) => o.rebaseBranch(a.session, a.identity, id, body, c));
    post('proposal', (o, a, id, body, c) => o.openBranchProposal(a.session, a.identity, id, body, c));
    post('reviews', (o, a, id, body, c) => o.reviewBranch(a.session, a.identity, id, body, c));
    post('merge', (o, a, id, _body, c) => o.mergeBranch(a.session, a.identity, id, c));
    post('discard', (o, a, id, _body, c) => o.discardBranch(a.session, a.identity, id, c));
    app.get<{ Params: P; Querystring: { limit?: string; cursor?: string } }>('/v1/ontology-branches/:id/activity', { onRequest: authenticate(context), schema: { params: branchParams, querystring: { type: 'object', additionalProperties: false, properties: pageProperties } } }, async request =>
      unwrap(await run(request, (o, { session, identity }) => o.listBranchActivity(session, identity, request.params.id, pageOf(request.query), ctx(request)))));
    app.post<{ Params: P }>('/v1/ontology-branches/:id/activity', { onRequest: authenticate(context), schema: { params: branchParams } }, async (request, reply) =>
      reply.code(201).send(unwrap(await run(request, (o, { session, identity }) => o.commentBranch(session, identity, request.params.id, request.body, ctx(request))))));
  },
};
export default ontologyBranches;
