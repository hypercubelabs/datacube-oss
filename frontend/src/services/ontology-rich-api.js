import {request, mutate, pagePath, segment} from '../real/api.js';
import {RICH as t} from '../core/ontology-rich-strings.js';

export const richDefinitions = {status: 'idle', error: '', values: [], shared: [], query: ''};
const pathOf = kind => kind === 'shared' ? '/v1/shared-properties' : '/v1/value-types';
export const richApi = {
  async list(kind, {cursor, signal} = {}) {
    const body = (await request(pagePath(pathOf(kind), cursor, 100), {signal})).body;
    if (!Array.isArray(body?.items)) throw new Error(t.notConfirmed);
    return body;
  },
  async get(kind, id, signal) { return (await request(`${pathOf(kind)}/${segment(id)}`, {signal})).body; },
  async create(kind, body) { return (await mutate(pathOf(kind), body)).body; },
  async version(kind, id, body, revision) { return (await mutate(`${pathOf(kind)}/${segment(id)}/versions`, body, {etag: `"${revision}"`})).body; },
};
export const richError = error => [403, 404].includes(error?.status) ? t.noAccess : error?.status === 409 ? t.definitionChanged : t.notConfirmed;
export async function loadRichDefinitions(signal) {
  richDefinitions.status = 'loading'; richDefinitions.error = '';
  try {
    for (const [kind, key] of [['values', 'values'], ['shared', 'shared']]) {
      const items = []; let cursor;
      for (let page = 0; page < 20; page++) {
        const result = await richApi.list(kind, {cursor, signal}); items.push(...result.items);
        cursor = result.nextCursor; if (!cursor) break;
      }
      if (signal?.aborted) return;
      richDefinitions[key] = items;
    }
    richDefinitions.status = 'ready';
  } catch (error) { if (!signal?.aborted) { richDefinitions.status = 'error'; richDefinitions.error = richError(error); richDefinitions.values = []; richDefinitions.shared = []; } }
}
