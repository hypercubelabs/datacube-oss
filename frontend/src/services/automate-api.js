// Automate through the real API: automations (create, list, read, pause, resume) and their execution history.
import {phrase} from '../core/i18n.js';
import {request, mutate, pagePath, segment} from '../real/api.js';
const base = '/v1/automate/automations';
const page = body => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items, nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null};
};
export const automationRow = a => ({...a, id: a.ref.id, etag: `"${a.revision}"`});
export async function allPages(read, signal) {
  const items = [], seen = new Set(); let cursor;
  do {
    const p = await read({cursor, signal}); items.push(...p.items); cursor = p.nextCursor || undefined;
    if (cursor && seen.has(cursor)) throw new Error(phrase('The server repeated a page cursor. Reload the list.'));
    if (cursor) seen.add(cursor);
    if (signal?.aborted) return [];
  } while (cursor);
  return items;
}
export const automateApi = {
  async list({cursor, signal,archived=false} = {}) { const path=pagePath(base,cursor,100)+(archived?'&archived=true':'');const p = page((await request(path, {signal})).body); return {...p, items: p.items.map(automationRow)}; },
  async get(id, signal) { return automationRow((await request(`${base}/${segment(id)}`, {signal})).body); },
  async runs(id, {cursor, signal} = {}) { return page((await request(pagePath(`${base}/${segment(id)}/runs`, cursor, 50), {signal})).body); },
  async create(body) { return automationRow((await mutate(base, body)).body); },
  // The server wants If-Match with the revision the person saw.
  async setState(item, state) { return automationRow((await mutate(`${base}/${segment(item.id)}/${state === 'paused' ? 'pause' : 'resume'}`, {}, {etag: item.etag})).body); },
  async setArchived(item,archive){return automationRow((await mutate(`${base}/${segment(item.id)}/${archive?'archive':'restore'}`,{},{etag:item.etag})).body);},
};
