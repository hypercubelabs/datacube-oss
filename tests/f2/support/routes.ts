import type { Method } from '../../f1/support/http.ts';

/** New routes from F2 (contract v1): connectors and shipments, queries, pipelines, objects, actions, applications, Tess, router and memories. */
export const routes: Array<[Method, string]> = [
  ['GET', '/v1/connectors'], ['GET', '/v1/ingestions'], ['POST', '/v1/ingestions?connector=x&name=a.csv'], ['GET', '/v1/queries'], ['POST', '/v1/queries:save'], ['POST', '/v1/queries'],
  ['GET', '/v1/declarative-pipelines'], ['POST', '/v1/declarative-pipelines'], ['GET', '/v1/object-types'], ['POST', '/v1/object-types'], ['POST', '/v1/objects:query'], ['GET', '/v1/objects/order:PED-1001'],
  ['GET', '/v1/action-definitions'], ['POST', '/v1/action-proposals'], ['GET', '/v1/approvals'], ['POST', '/v1/action-invocations'], ['GET', '/v1/apps'], ['POST', '/v1/apps'],
  ['POST', '/v1/agents'], ['POST', '/v1/conversations'], ['POST', '/v1/providers'], ['POST', '/v1/models'], ['POST', '/v1/routing-policies'], ['POST', '/v1/memories'], ['GET', '/v1/memories'], ['POST', '/v1/memories:recall'],
];

/** Routes that flow and suite use (path model: variable segments like `{id}`), so the list does not rot in relation to the v1 contract. */
export const used: Array<[Method, string]> = [
  ['POST', '/v1/connectors'], ['GET', '/v1/connectors'], ['POST', '/v1/ingestions'], ['GET', '/v1/ingestions/{id}'], ['GET', '/v1/ingestions'], ['POST', '/v1/queries:save'], ['GET', '/v1/queries/{id}'], ['POST', '/v1/queries'],
  ['GET', '/v1/runs/{id}'], ['GET', '/v1/results/{id}'], ['POST', '/v1/declarative-pipelines'], ['GET', '/v1/declarative-pipelines'], ['PATCH', '/v1/declarative-pipelines/{id}'], ['POST', '/v1/declarative-pipelines/{id}/updates'],
  ['GET', '/v1/declarative-pipelines/{id}'], ['GET', '/v1/declarative-pipelines/{id}/updates/{updateId}'],
  ['POST', '/v1/object-types'], ['GET', '/v1/object-types/{id}/versions/{version}'], ['POST', '/v1/objects:query'], ['POST', '/v1/objects:aggregate'], ['GET', '/v1/objects/{id}'], ['GET', '/v1/objects/{id}/relations'],
  ['POST', '/v1/action-definitions'], ['POST', '/v1/action-proposals'], ['GET', '/v1/action-proposals/{id}'], ['POST', '/v1/action-proposals/{id}/approval'], ['POST', '/v1/action-invocations'], ['GET', '/v1/action-invocations/{id}'],
  ['POST', '/v1/apps'], ['GET', '/v1/apps'], ['GET', '/v1/apps/{id}'], ['POST', '/v1/apps/{id}/draft'], ['POST', '/v1/apps/{id}/publish'], ['POST', '/v1/apps/{id}/widgets/{widgetId}:read'],
  ['POST', '/v1/providers'], ['GET', '/v1/providers/{id}'], ['POST', '/v1/models'], ['GET', '/v1/models/{id}'], ['POST', '/v1/routing-policies'], ['GET', '/v1/model-invocations/{id}'],
  ['POST', '/v1/agents'], ['POST', '/v1/agents/{id}/invocations'], ['POST', '/v1/conversations'], ['GET', '/v1/conversations/{id}'], ['POST', '/v1/conversations/{id}/forget'], ['POST', '/v1/tess-documents'],
  ['POST', '/v1/memories'], ['GET', '/v1/memories/{id}'], ['POST', '/v1/memories:recall'], ['POST', '/v1/memories/{id}/forget'], ['GET', '/v1/search'], ['GET', '/v1/session'],
];
