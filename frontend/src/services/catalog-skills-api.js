// Skills of the Catalog through the real API (contract: SkillRequest, Skill, SkillPage). A skill lives in a schema (catalog.schema.name) and is
// a folder of text files with a SKILL.md (name and description in the YAML header). The folder goes in the request itself, in one step.
import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';

export const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export const SKILL_CATALOG = /^[a-z0-9][a-z0-9_]{0,62}$/;
export const SKILL_LIMITS = {files: 50, bytes: 1024 * 1024};
const MAX_PAGES = 20;
const PATH = /^(?!\.{1,2}(\/|$))[A-Za-z0-9._@+-]+(\/(?!\.{1,2}(\/|$))[A-Za-z0-9._@+-]+){0,5}$/;

/** Files picked as a folder: the top folder name is dropped so SKILL.md sits at the root of the skill. */
export function skillFilesFromPicked(entries) {
  const list = [...entries].map(e => ({path: String(e.path ?? '').replace(/\\/g, '/'), content: e.content}));
  const roots = new Set(list.map(e => e.path.split('/')[0]));
  const strip = list.length > 0 && roots.size === 1 && list.every(e => e.path.includes('/'));
  return list.map(e => ({path: strip ? e.path.split('/').slice(1).join('/') : e.path, content: e.content}));
}
export function skillBody({catalog, schema, name, comment, files}) {
  if (!SKILL_CATALOG.test(String(catalog ?? '')) || !SKILL_CATALOG.test(String(schema ?? ''))) throw new Error(phrase('Choose the catalog and the schema of the skill.'));
  const title = String(name ?? '').trim();
  if (!SKILL_NAME.test(title)) throw new Error(phrase('Enter the skill name in lowercase letters, numbers, underscores and hyphens, starting with a letter or number (up to 63 characters).'));
  const items = Array.isArray(files) ? files : [];
  if (!items.length) throw new Error(phrase('Choose the skill folder: it must contain a SKILL.md file.'));
  if (items.length > SKILL_LIMITS.files) throw new Error(phrase('A skill can have up to 50 files.'));
  if (items.some(f => !PATH.test(f.path))) throw new Error(phrase('A file path is not valid: use relative paths without "..".'));
  if (!items.some(f => f.path === 'SKILL.md')) throw new Error(phrase('The folder needs a SKILL.md file at its root.'));
  const bytes = items.reduce((sum, f) => sum + new TextEncoder().encode(f.content).length, 0);
  if (bytes > SKILL_LIMITS.bytes) throw new Error(phrase('The skill folder can have up to 1 MB of text.'));
  const note = String(comment ?? '').trim();
  if (note.length > 1024) throw new Error(phrase('The comment can have up to 1024 characters.'));
  return {catalog, schema, name: title, comment: note || null, files: items.map(f => ({path: f.path, content: f.content}))};
}
export function skillError(error) {
  const field = error?.details?.[0]?.field;
  if (error?.status === 403) return phrase('You do not have permission to create skills in this schema.');
  if (error?.status === 404) return phrase('The schema or the skill no longer exists, or you do not have access to it.');
  if (error?.status === 409 && field === 'name') return phrase('A skill with this name already exists in this schema.');
  if (error?.status === 409) return phrase('It changed since you opened it. Reload and try again.');
  if (error?.status === 400 && field === 'files') return phrase('The skill folder is not valid: SKILL.md needs a header with name and description, and only text files are accepted.');
  return error?.message || phrase('The request failed.');
}
export function skillsListPath({catalog, schema, q, owner, cursor} = {}) {
  const query = new URLSearchParams({limit: '200'});
  if (catalog) query.set('catalog', catalog);
  if (schema) query.set('schema', schema);
  if (q) query.set('q', q);
  if (owner) query.set('owner', owner);
  if (cursor) query.set('cursor', cursor);
  return `/v1/skills?${query}`;
}
export const skillsApi = {
  async list(filter = {}) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const {body} = await request(skillsListPath({...filter, cursor}));
      items.push(...body.items);
      if (!body.nextCursor) return items;
      cursor = body.nextCursor;
    }
    return items;
  },
  // key: one Idempotency-Key per dialog, so a retry after an interrupted connection never creates twice.
  async create(body, key) { const {body: created, etag} = await request('/v1/skills', {method: 'POST', body, key}); return {...created, etag: etag || `"${created.revision}"`}; },
};
