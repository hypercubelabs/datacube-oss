import {LOGIC as L} from '../core/logic-strings.js';
// DAT-134: AIP Logic is private server state.  This module deliberately keeps
// drafts and run receipts out of localStorage and gives callers the ETag needed
// for compare-and-swap writes.
import {request as apiRequest, segment} from '../real/api.js';
const pending=new Map();
export const clearLogicRequests = () => pending.clear();
const request = (path,options={}) => apiRequest(path,{...options,signal:options.signal ? AbortSignal.any([options.signal,AbortSignal.timeout(options.timeout||60000)]) : AbortSignal.timeout(options.timeout||60000)});
async function change(path,options={}) {
  const fingerprint=JSON.stringify([path,options.method||'POST',options.etag,options.body]);
  if(!pending.has(fingerprint))pending.set(fingerprint,crypto.randomUUID());
  const result=await request(path,{...options,method:options.method||'POST',key:pending.get(fingerprint)});
  pending.delete(fingerprint);return result;
}
const functionOf = result => {
  const body=result.body;
  if(!body?.ref?.id || !Number.isInteger(body.revision) || !Array.isArray(body.definition?.blocks) || !Array.isArray(body.definition?.inputs)) throw new Error(L.functionResponseError);
  return {...body,definition:structuredClone(body.definition),etag:result.etag};
};

const page = body => {
  if (!body || !Array.isArray(body.items)) throw new Error(L.pageResponseError);
  return {items: body.items, nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
const path = (base, cursor) => `${base}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;

export const logicApi = {
  async list(signal, cursor) { return page((await request(path('/v1/logic-functions', cursor), {signal})).body); },
  async get(id, signal) { return functionOf(await request(`/v1/logic-functions/${segment(id)}`, {signal})); },
  async create(definition, signal) { return functionOf(await change('/v1/logic-functions', {body: definition, signal})); },
  async save(id, definition, etag, signal) {
    if (!etag) throw new Error(L.reloadBeforeSave);
    const result = await change(`/v1/logic-functions/${segment(id)}`, {method:'PUT', body:definition, etag, signal});
    return functionOf(result);
  },
  async publish(id, etag, signal) { return (await change(`/v1/logic-functions/${segment(id)}/versions`, {body:{}, etag, signal})).body; },
  async versions(id, signal) { return page((await request(path(`/v1/logic-functions/${segment(id)}/versions`), {signal})).body); },
  // A browser timeout only stops waiting; it is not presented as server cancellation.
  async run(id, expectedRevision, inputs, version, signal) { return (await change(`/v1/logic-functions/${segment(id)}/runs`, {body:{expectedRevision, inputs, ...(version ? {version} : {})}, etag:`"${expectedRevision}"`, signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(150000)]) : AbortSignal.timeout(150000), timeout:150000})).body; },
  async runs(id, signal, cursor) { return page((await request(path(`/v1/logic-functions/${segment(id)}/runs`, cursor), {signal})).body); },
  async runById(id, signal) { return (await request(`/v1/logic-runs/${segment(id)}`, {signal})).body; },
  async propose(runId, blockId, updatedAt, signal) { return (await change(`/v1/logic-runs/${segment(runId)}/proposals`, {body:{blockId}, etag:`"${updatedAt}"`, signal})).body; },
};
