import { ref, str, en, arr, int, bool, literal, obj, id, digest, time, nullable, resource, uri } from './common.mjs';
const objectBinding = { ...ref('ObjectQuery'), allOf: [{ type: 'object', properties: { type: { type: 'object', properties: { kind: literal('object-type'), version: { type: 'string', pattern: '^(current|v[1-9][0-9]{0,8})$' } } }, cursor: literal(null), limit: int(1, 100) } }] };
const queryBinding = { ...ref('ResourceRef'), allOf: [{ type: 'object', properties: { kind: literal('query'), version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$' } } }] };
const appSelector = { type: 'string', pattern: '^(draft|published|v[1-9][0-9]{0,8})$' };
export const apps = {
  // DAT-45: DTThe additives; Application of F0 remains compatible.
  AppWidget: { oneOf: [
    obj({ id, title: str(120), kind: literal('object_list'), query: objectBinding }),
    obj({ id, title: str(120), kind: literal('freshness'), query: objectBinding }),
    obj({ id, title: str(120), kind: literal('saved_query_result'), query: queryBinding }),
  ] },
  // widgets can be empty: dashboard only with text blocks has no binding; the module requires at least 1 in operation.
  AppDraftRequest: obj({ kind: en('dashboard', 'operational'), title: str(), widgets: arr(ref('AppWidget'), 0, 20) }),
  ApplicationVersion: obj({ application: ref('Application'), widgets: arr(ref('AppWidget'), 0, 20) }),
  ApplicationPage: obj({ items: arr(ref('Application'), 0, 100), nextCursor: nullable(str(2048)) }),
  AppWidgetReadRequest: obj({ version: appSelector, cursor: nullable(str(2048)), limit: int(1, 100), resultId: nullable(id) }),
  // `inputs` is optional (empty or missing = the server uses the current snapshot of the datasets declared in the query, as in POST /v1/queries).
  AppWidgetRunRequest: obj({ version: appSelector, parameters: ref('ParameterValues'), filterValues: ref('ParameterValues'), inputs: arr(ref('SnapshotRef')), budget: ref('Budget') }, ['filterValues', 'inputs']),
  AppWidgetRun: obj({ application: ref('ResourceRef'), widgetId: id, query: ref('ResourceRef'), run: ref('Run') }),
  AppWidgetPage: { oneOf: [
    obj({ kind: en('object_list', 'freshness'), widgetId: id, items: arr(ref('ObjectRecord'), 0, 100), nextCursor: nullable(str(2048)), count: int(), policyVersion: id }),
    obj({ kind: literal('saved_query_result'), widgetId: id, items: arr(arr(ref('TypedValue'), 1, 10000), 0, 100), nextCursor: nullable(str(2048)), schema: ref('LogicalSchema'), snapshot: ref('SnapshotRef'), expiresAt: time, policyVersion: id }),
  ] },
  Application: resource({ kind: en('dashboard', 'operational', 'analysis'), title: str(), documentDigest: digest, bindings: arr(ref('ResourceRef')), release: nullable(ref('ResourceRef')), state: en('draft', 'published', 'retired'), revision: int(1) }),
  GraphView: resource({ application: ref('ResourceRef'), query: ref('GraphQuery'), layout: en('force', 'hierarchical', 'map'), positions: arr(obj({ objectId: id, x: { type: 'number' }, y: { type: 'number' } })), revision: int(1) }),
  SemanticMetric: resource({ dataset: ref('SnapshotRef'), grain: arr(id, 1), aggregation: en('sum', 'count', 'min', 'max', 'avg'), measure: id, unit: str(64), timezone: str(64), calendar: id, filterDigest: digest, policyVersion: id }),
  OAuthClient: resource({ clientId: id, redirectUris: arr({ type: 'string', format: 'uri', pattern: '^https://' }, 1, 20), scopes: arr(id, 1), consent: en('required', 'granted', 'revoked'), pkce: literal('S256'), expiresAt: time, state: en('active', 'revoked') }),
  ApiCredential: resource({ client: ref('ResourceRef'), subjectId: id, scopes: arr(id, 1), secret: ref('SecretRef'), expiresAt: time, state: en('active', 'revoked', 'expired'), displayOnce: literal(true), auditEventId: id }),
  Webhook: resource({ destination: { type: 'string', format: 'uri', pattern: '^https://' }, eventTypes: arr(id, 1), signingSecret: ref('SecretRef'), previousSigningSecret: nullable(ref('SecretRef')), algorithm: literal('hmac-sha256'), replayWindowSeconds: int(1, 300), delivery: literal('at_least_once'), state: en('active', 'paused', 'revoked'), retention: ref('Retention') }),
  WebhookDelivery: obj({ id, webhook: ref('ResourceRef'), event: ref('DomainEvent'), timestamp: time, signature: digest, idempotencyKey: str(128), state: en('pending', 'delivered', 'failed', 'dead_letter'), attempts: int(), reason: en('queued', 'accepted', 'timeout', 'signature_invalid', 'expired', 'endpoint_failure') }),
  ReplayRequest: obj({ deliveryId: id, approval: ref('ResourceRef'), reason: str(300), expectedRevision: int(1) }),
};
