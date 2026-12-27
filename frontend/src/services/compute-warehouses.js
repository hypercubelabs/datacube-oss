// SQL warehouses of the approved Compute screens, backed by the real compute pools (see compute-pools-api.js).
// Same interface as the original screens use; reads and writes go to the server, which decides what each person may do.
import {computePools, computeError} from './compute-pools-api.js';
import {sessionInfo} from '../core/session-info.js';
import {sizeOfProfile, profileForSize, DEFAULT_QUEUE} from './compute-sizes.js';
import {phrase, t} from '../core/i18n.js';

const KEYS = ['status', 'name', 'creator', 'size', 'clusters', 'type'];
const text = value => typeof value === 'string' ? value : '';
const CHANNELS = ['CHANNEL_NAME_CURRENT', 'CHANNEL_NAME_PREVIEW'];
// Tags of the form: rows with neither key nor value are the empty row the reference product keeps at the end, never sent.
// The server refuses a key repeated, with spaces at the ends or longer than 127, a value longer than 255 and more than 45 tags.
export function tagsOf(rows) {
  const tags = (Array.isArray(rows) ? rows : []).map(row => ({key: text(row?.key).trim(), value: text(row?.value).trim()})).filter(row => row.key || row.value);
  if (tags.some(tag => !tag.key || tag.key.length > 127 || tag.value.length > 255)) throw new Error(t('compute.tags.invalid'));
  if (new Set(tags.map(tag => tag.key)).size !== tags.length) throw new Error(t('compute.tags.duplicate'));
  if (tags.length > 45) throw new Error(t('compute.tags.tooMany'));
  return tags;
}
const sameTags = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The PATCH /v1/compute-pools/{id} body for a changed form: only what differs from the pool as it was read.
export function updateBody(fields, pool, sizes) {
  const body = {};
  const name = text(fields.name).trim();
  if (name !== pool.name) body.name = name;
  if (fields.size !== sizeOfProfile(pool.profile)) body.profile = profileForSize(fields.size, pool.profile, sizes);
  const max = Number(fields.maxClusters);
  if (max !== pool.maxConcurrentRuns) body.maxConcurrentRuns = max;
  const min = Number(fields.minClusters);
  if (Number.isInteger(min) && min !== pool.minProcesses) body.minProcesses = min;
  const stop = fields.autoStopEnabled === false ? 0 : Number(fields.autoStopMinutes);
  if (stop !== pool.autoStopMinutes) body.autoStopMinutes = stop;
  if (fields.tags !== undefined) { const tags = tagsOf(fields.tags); if (!sameTags(tags, pool.tags || [])) body.tags = tags; }
  if (CHANNELS.includes(fields.channel) && fields.channel !== (pool.channelName || 'CHANNEL_NAME_CURRENT')) body.channel = fields.channel;
  return body;
}
// sizes: the sizeOptions of the engine when its table was read (GET /v1/engines/{id}/sizes).
export function validate(fields, sizes) {
  const name = text(fields.name).trim();
  if (!name) throw new Error(phrase('Enter a warehouse name'));
  if (name.length > 256) throw new Error(phrase('The warehouse name can have at most 256 characters'));
  const max = Number(fields.maxClusters), minutes = Number(fields.autoStopMinutes), min = fields.minClusters === undefined || fields.minClusters === '' ? 1 : Number(fields.minClusters);
  if (!Number.isInteger(max) || max < 1 || max > 40) throw new Error(phrase('Maximum clusters must be between 1 and 40'));
  if (!Number.isInteger(min) || min < 0 || min > max) throw new Error(phrase('Minimum clusters must be between 0 and the maximum'));
  if (fields.autoStopEnabled !== false && (!Number.isInteger(minutes) || minutes < 5 || minutes > 10080)) throw new Error(phrase('Auto stop must be between 5 and 10080 minutes'));
  profileForSize(fields.size, null, sizes);
  if (fields.channel !== undefined && !CHANNELS.includes(fields.channel)) throw new Error(t('compute.channel.invalid'));
  return {name, minClusters: min, maxClusters: max, autoStopMinutes: fields.autoStopEnabled === false ? 0 : minutes, tags: tagsOf(fields.tags), channel: CHANNELS.includes(fields.channel) ? fields.channel : 'CHANNEL_NAME_CURRENT'};
}

export const computeWarehouses = {
  getCurrent: id => computePools.cached(id),
  async list({query = '', owned = false, creator = '', size = '', status = '', sort = 'name', direction = 'ascending', signal} = {}) {
    const rows = await computePools.list({signal});
    signal?.throwIfAborted();
    const text = String(query).trim().toLowerCase(), me = sessionInfo.get().subjectId;
    const filtered = rows.filter(r => (!text || r.name.toLowerCase().includes(text)) && (!owned || (r.owner ? r.owner.kind === 'human' && r.owner.id === me : r.createdBy === me)) && (!creator || r.creator === creator) && (!size || r.size === size) && (!status || r.status === status));
    const key = KEYS.includes(sort) ? sort : 'name';
    return filtered.sort((a, b) => String(a[key]).localeCompare(String(b[key]), undefined, {numeric: true}) * (direction === 'descending' ? -1 : 1));
  },
  async get(id, {signal} = {}) { return computePools.get(id, {signal}); },
  filterOptions(field) {
    if (!['creator', 'size', 'status'].includes(field)) return [];
    return [...new Set(computePools.cachedList().map(r => r[field]).filter(v => v && v !== '—'))].sort();
  },
  stateTimeline: () => [],
  // Connection details from GET /v1/compute-pools/{id}/connection. A 404 or 501 means the installation has no external endpoint.
  async connection(id, {signal} = {}) {
    try { return await computePools.connection(id, {signal}); }
    catch (error) {
      if (error?.status === 404 || error?.status === 501) throw Object.assign(new Error(phrase('This installation does not expose an external connection endpoint for this warehouse yet.')), {unavailable: true});
      throw error;
    }
  },
  // The values of the Edit form, from the pool as the server has it now.
  async config(id, {signal} = {}) {
    const pool = await computePools.get(id, {signal});
    if (!pool) return null;
    return {
      id: pool.id, name: pool.name, size: sizeOfProfile(pool.profile) || '', autoStopEnabled: pool.autoStopMinutes !== 0,
      autoStopMinutes: pool.autoStopMinutes || 10, minClusters: pool.minProcesses ?? 1, maxClusters: pool.maxConcurrentRuns,
      tags: [...(pool.tags || []).map(tag => ({...tag})), {key: '', value: ''}], channel: pool.channelName || 'CHANNEL_NAME_CURRENT',
      engineId: pool.engineId, revision: pool.revision, capabilities: {...pool.capabilities},
    };
  },
  async setRunning(id, running, options) { return computePools.setRunning(id, running, options); },
  async save(fields, {id, signal, sizes, engineId} = {}) {
    const valid = validate(fields, sizes);
    if (!id) return computePools.create({name: valid.name, size: fields.size, autoStopMinutes: valid.autoStopMinutes, maxConcurrentRuns: valid.maxClusters, minProcesses: valid.minClusters, maxQueuedRuns: DEFAULT_QUEUE, tags: valid.tags, channel: valid.channel, sizes, engineId}, {signal});
    const pool = await computePools.get(id, {signal});
    if (!pool) throw computeError({status: 404});
    const body = updateBody({...fields, ...valid}, pool, sizes);
    if (!Object.keys(body).length) return pool;
    return computePools.update(id, body, {signal});
  },
  async trash(id, options) { return computePools.remove(id, options); },
};
