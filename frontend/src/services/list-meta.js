import {personLabel} from './people.js';
// Metadata the server now sends with every item of the Queries and Dashboards lists (owner, update time, tags, favorite),
// the list filters it accepts and the tags operation. Pure helpers are exported so a test can validate the bodies.
import {request, segment} from '../real/api.js';
import {phrase, intlLocale, agoText} from '../core/i18n.js';

const unit = agoText;
// Same wording as the reference list: "47 minutes ago", then the date once it is older than a month.
export const ago = (value, now = Date.now()) => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return '—';
  const s = Math.max(0, Math.floor((now - Date.parse(value)) / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return s < 60 ? phrase('just now') : m < 60 ? unit(m, 'minute') : h < 24 ? unit(h, 'hour') : d < 30 ? unit(d, 'day') : new Date(value).toLocaleDateString(intlLocale());
};
// Query string of the list filters. sort: name | modified | created | relevance; owner: only "me"; modifiedSince: ISO UTC;
// q: part of the name; favorite / shared: Status › Favorited and Shared with me; popular: opened by someone in the last 30 days,
// most viewed first; parentId: Location (a Workspace folder and its subfolders).
export const filterParams = ({owner, tag, modifiedSince, sort, q, favorite, shared, popular, parentId} = {}) => {
  const p = new URLSearchParams();
  if (owner === 'me') p.set('owner', 'me');
  if (tag) p.set('tag', String(tag).slice(0, 64));
  if (modifiedSince) p.set('modifiedSince', modifiedSince);
  if (sort) p.set('sort', sort);
  const search = String(q ?? '').trim();
  if (search) p.set('q', [...search].slice(0, 128).join(''));
  if (favorite) p.set('favorite', 'true');
  if (shared) p.set('shared', 'true');
  if (popular) p.set('popular', 'true');
  if (parentId) p.set('parentId', String(parentId));
  const text = p.toString();
  return text ? '&' + text : '';
};
export const sinceDays = (days, now = Date.now()) => new Date(now - days * 86400000).toISOString().replace(/\.\d+Z$/, 'Z');
export const metaOf = item => ({
  ownerId: item.ownerSubjectId ?? null, owner: item.ownerDisplay ?? (item.ownerSubjectId ? personLabel(item.ownerSubjectId) : null), modifiedAt: item.updatedAt ?? null,
  tags: Array.isArray(item.tags) ? item.tags : [], favorite: item.favorite === true, tagsRevision: item.tagsRevision ?? null,
});
// "a, b ,a" -> ["a", "b"]; at most 20 tags of up to 64 characters. Throws a readable message otherwise.
export const parseTags = text => {
  const tags = [...new Set(String(text ?? '').split(',').map(t => t.trim()).filter(Boolean))];
  if (tags.length > 20) throw new Error(phrase('Use at most 20 tags.'));
  if (tags.some(t => t.length > 64)) throw new Error(phrase('Each tag has at most 64 characters.'));
  return tags;
};
export const tagsRequest = tags => ({tags});
// kind: 'queries' | 'dashboards'. Returns {tags, revision, updatedAt}; the revision goes in the next If-Match.
export async function putTags(kind, id, tags, revision) {
  const result = await request(`/v1/${kind}/${segment(id)}/tags`, {method: 'PUT', body: tagsRequest(tags), etag: `"${revision}"`, key: crypto.randomUUID()});
  const body = result.body;
  if (!body || !Array.isArray(body.tags) || !Number.isInteger(body.revision)) throw new Error(phrase('The server returned an incompatible tags answer.'));
  return body;
}
