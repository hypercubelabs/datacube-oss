// GET /v1/search: only returns (and only counts, for continuation) what the subject can read today. See @datacube/search.
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
const repeated=(items:Record<string,unknown>,maxItems=20)=>({anyOf:[items,{type:'array',minItems:1,maxItems,items}]});
type SelectionQuery={owners?:string|string[];certifications?:string|string[];domains?:string|string[];locations?:string|string[];tagAny?:string|string[]};

const querystring = {
  type: 'object',
  properties: {
    // Without byte NUL: PostgreSQL refuses text with NUL and this would turn error 503 instead of 400.
    q: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^\u0000]+$' },
    cursor: { type: 'string', minLength: 1, maxLength: 2048 },
    types: { type: 'string', maxLength: 4096, pattern: '^[A-Za-z0-9_.:-]+(?:,[A-Za-z0-9_.:-]+){0,31}$' },
    type:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'},
    tag:{anyOf:[{type:'string',minLength:1,maxLength:513},{type:'array',minItems:1,maxItems:50,items:{type:'string',minLength:1,maxLength:513}}]},
    certification:{type:'string',enum:['certified','deprecated']},
    queryableOnly:{type:'string',enum:['true','false']},
    catalog:{type:'string',minLength:1,maxLength:120},schema:{type:'string',minLength:1,maxLength:241},
    // DAT-248 (CAT-18): Add filter › Domain and Location of Catalog.
    domain:{type:'string',minLength:1,maxLength:256},location:{type:'string',minLength:1,maxLength:241},
    owner: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' },
    owners:repeated({type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}),
    certifications:repeated({type:'string',enum:['certified','deprecated']}),
    domains:repeated({type:'string',minLength:1,maxLength:256}),
    locations:repeated({type:'string',minLength:1,maxLength:241,pattern:'^[A-Za-z_][A-Za-z0-9_]{0,119}(\\.[A-Za-z_][A-Za-z0-9_]{0,119})?$'}),
    tagAny:repeated({type:'string',minLength:1,maxLength:1025},50),
    updatedAfter: { type: 'string', format: 'date-time' },
    updatedBefore: { type: 'string', format: 'date-time' },
    mode: { type: 'string', enum: ['prefix','fulltext'] },
    sort: { type: 'string', enum: ['relevance','title','popularity'] },
    // DAT-248 (GOV-06): enum closed; no workspace comes from the client.
    scope: { type: 'string', enum: ['current','all'] },
    // No coercion of types in the API: the whole arrives as text and is converted below.
    limit: { type: 'string', pattern: '^[0-9]{1,4}$' },
  },
  // No parameter other than these (tenantId, subject etc. are never read or tolerate "ignorate").
  additionalProperties: false,
} as const;

const search: ApiModule = {
  name: 'search',
  register(app, context) {
    app.get<{ Querystring: { q?: string; cursor?: string; limit?: string; types?: string;type?:string;tag?:string|string[];certification?:'certified'|'deprecated';queryableOnly?:'true'|'false';catalog?:string;schema?:string;domain?:string;location?:string; owner?: string; updatedAfter?: string; updatedBefore?: string; mode?: 'prefix'|'fulltext'; sort?: 'relevance'|'title'|'popularity';scope?:'current'|'all' }&SelectionQuery }>('/v1/search', { onRequest: authenticate(context), schema: { querystring } }, async request =>
      withIdentity(context, request, sessionRequirement, ({ security, session, identity }) =>
        security.search.query(session, identity, {
          ...(request.query.q !== undefined ? { q: request.query.q } : {}),
          ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          ...(request.query.limit !== undefined ? { limit: Number(request.query.limit) } : {}),
          ...(request.query.types!==undefined||request.query.type!==undefined?{types:[...(request.query.types?.split(',')??[]),...(request.query.type?[request.query.type]:[])]}:{}),
          ...(request.query.tag!==undefined?{tag:request.query.tag}:{}),
          ...(request.query.certification?{certification:request.query.certification}:{}),
          ...(request.query.queryableOnly!==undefined?{queryableOnly:request.query.queryableOnly==='true'}:{}),
          ...(request.query.catalog?{catalog:request.query.catalog}:{}),...(request.query.schema?{schema:request.query.schema}:{}),
          ...(request.query.domain!==undefined?{domain:request.query.domain}:{}),...(request.query.location!==undefined?{location:request.query.location}:{}),
          ...(request.query.owner !== undefined ? { owner: request.query.owner } : {}),
          ...(request.query.owners!==undefined?{owners:request.query.owners}:{}),
          ...(request.query.certifications!==undefined?{certifications:request.query.certifications}:{}),
          ...(request.query.domains!==undefined?{domains:request.query.domains}:{}),
          ...(request.query.locations!==undefined?{locations:request.query.locations}:{}),
          ...(request.query.tagAny!==undefined?{tagAny:request.query.tagAny}:{}),
          ...(request.query.updatedAfter !== undefined ? { updatedAfter: request.query.updatedAfter } : {}),
          ...(request.query.updatedBefore !== undefined ? { updatedBefore: request.query.updatedBefore } : {}),
          ...(request.query.mode !== undefined ? { mode: request.query.mode } : {}),
          ...(request.query.sort !== undefined ? { sort: request.query.sort } : {}),
          ...(request.query.scope !== undefined ? { scope: request.query.scope } : {}),
        }, { requestId: request.id })));
  },
};

export default search;
