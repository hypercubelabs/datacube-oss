// Tags of a job on the shared tags route: GET/PUT /v1/tags/job/{id} ({tags: [{key, value?}]}, If-Match with the revision of the tags).
// A job tag is a free label of the job itself (it is not governed), up to 50 per object; keys and values up to 256 characters.
import {phrase} from '../core/i18n.js';
import {request, segment} from '../real/api.js';

export const MAX_TAGS = 50;
export const MAX_LENGTH = 256;
const path = (kind, id) => `/v1/tags/${kind}/${segment(id)}`;
const clean = tags => (Array.isArray(tags) ? tags : []).filter(tag => tag && typeof tag.key === 'string').map(tag => ({key: tag.key, value: tag.value ?? '', system: !!tag.system}));
// Rows of the Tags dialog -> body. An empty row is dropped; a key without value is allowed ("Value (optional)").
export function tagsBody(rows) {
  const out = [], seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = String(row?.key ?? '').trim(), value = String(row?.value ?? '').trim();
    if (!key && !value) continue;
    if (!key) throw new Error(phrase('Every tag needs a key.'));
    if (key.length > MAX_LENGTH || value.length > MAX_LENGTH) throw new Error(phrase`Keys and values have up to ${MAX_LENGTH} characters.`);
    if (/[.,\-=/:]/.test(key)) throw new Error(phrase('A tag key cannot contain . , - = / or :'));
    if (seen.has(key)) throw new Error(phrase('Duplicate tag key: ') + key);
    seen.add(key);
    out.push(value ? {key, value} : {key});
  }
  if (out.length > MAX_TAGS) throw new Error(phrase`A job has up to ${MAX_TAGS} tags.`);
  return {tags: out};
}
export const jobTags = {
  async get(id, signal) {
    const result = await request(path('job', id), {signal});
    return {tags: clean(result.body?.tags), etag: result.etag};
  },
  async put(id, rows, etag) {
    const result = await request(path('job', id), {method: 'PUT', body: tagsBody(rows), etag, key: crypto.randomUUID()});
    return {tags: clean(result.body?.tags), etag: result.etag};
  },
  async keys(prefix, signal) {
    const result = await request('/v1/tags/keys?prefix=' + encodeURIComponent(String(prefix ?? '').slice(0, 256)), {signal});
    return Array.isArray(result.body?.keys) ? result.body.keys : Array.isArray(result.body?.items) ? result.body.items.map(item => item.key ?? item) : [];
  },
};
