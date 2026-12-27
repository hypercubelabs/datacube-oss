// Workshop applications and Quiver analyses through the real API, and the object analyses (aggregate, graph, path, geo).
// GET/POST /v1/apps, GET/POST /v1/apps/{id}/draft (If-Match), POST .../publish (If-Match), GET .../published,
// POST .../widgets/{widgetId}:read, POST .../widgets/{widgetId}/proposals and .../executions (If-Match); /v1/analyses likewise (PUT draft);
// POST /v1/objects:aggregate|:graph|:path|:geo|:query. Cost limits answer 429: the message of the server is shown by the screens.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';

const version = body => {
  if (!body?.application?.ref?.id || !Array.isArray(body.widgets)) throw new Error(phrase('The server returned an incompatible application.'));
  return body;
};
const row = item => {
  if (!item?.ref?.id || typeof item.title !== 'string') throw new Error(phrase('The server returned an incompatible application.'));
  return item;
};
async function pages(path, signal) {
  const items = []; let cursor = null;
  for (let n = 0; n < 10; n++) {
    const body = (await request(pagePath(path, cursor, 100), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
    items.push(...body.items.map(row));
    cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
    if (!cursor) break;
  }
  return items;
}
const read = async (path, signal) => { const r = await request(path, {signal}); return {doc: version(r.body), etag: r.etag}; };
const write = async (path, method, body, etag, signal) => { const r = await change(path, {method, body, etag, signal}); return {doc: version(r.body), etag: r.etag}; };

export const appsApi = {
  trash: (id,etag)=>change(`/v1/apps/${segment(id)}`,{method:'DELETE',etag}),
  // GET /v1/apps does not filter by kind on this server; the kind is chosen here.
  async list(kind, {signal} = {}) { return (await pages('/v1/apps', signal)).filter(item => item.kind === kind); },
  draft: (id, {signal} = {}) => read(`/v1/apps/${segment(id)}/draft`, signal),
  async published(id, {signal} = {}) { return read(`/v1/apps/${segment(id)}/published`, signal); },
  create: (body, {signal} = {}) => write('/v1/apps', 'POST', body, undefined, signal),
  saveDraft: (id, body, etag, {signal} = {}) => write(`/v1/apps/${segment(id)}/draft`, 'POST', body, etag, signal),
  publish: (id, etag, {signal} = {}) => write(`/v1/apps/${segment(id)}/publish`, 'POST', undefined, etag, signal),
  async readWidget(id, widgetId, body, {signal} = {}) { return (await request(`/v1/apps/${segment(id)}/widgets/${segment(widgetId)}:read`, {method: 'POST', body, signal})).body; },
  async propose(id, widgetId, body, etag, {signal} = {}) { return (await change(`/v1/apps/${segment(id)}/widgets/${segment(widgetId)}/proposals`, {method: 'POST', body, etag, signal})).body; },
  // DAT-266 (ONT-18): runs the Function of a Function widget as the viewer (202 with the execution; read it back with :read and resultId).
  async runFunction(id, widgetId, body, etag, {signal} = {}) { return (await change(`/v1/apps/${segment(id)}/widgets/${segment(widgetId)}/executions`, {method: 'POST', body, etag, signal})).body; },
  analyses: ({signal} = {}) => pages('/v1/analyses', signal),
  analysis: (id, {signal} = {}) => read(`/v1/analyses/${segment(id)}`, signal),
  createAnalysis: (body, {signal} = {}) => write('/v1/analyses', 'POST', body, undefined, signal),
  saveAnalysis: (id, body, etag, {signal} = {}) => write(`/v1/analyses/${segment(id)}/draft`, 'PUT', body, etag, signal),
  publishAnalysis: (id, etag, {signal} = {}) => write(`/v1/analyses/${segment(id)}/publish`, 'POST', undefined, etag, signal),
  analysisVersion: (id, version, {signal} = {}) => read(`/v1/analyses/${segment(id)}/versions/${segment(version)}`, signal),
  // Analysis of objects are reads (POST only because of the body): plain requests, no idempotency key.
  async run(kind, body, {signal} = {}) { return (await request('/v1/objects:' + kind, {method: 'POST', body, signal})).body; },
};
