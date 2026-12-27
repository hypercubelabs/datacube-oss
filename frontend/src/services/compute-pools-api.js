// Compute pools and engines through the real API (/v1/compute-pools, /v1/engines, /v1/permissions/compute_pool/{id}).
// The approved Compute / SQL Warehouses screens show each pool of a SQL engine as one warehouse. Nothing is simulated:
// the pool carries its owner, tags and channel, the sizes come from GET /v1/engines/{id}/sizes, and every write goes to the
// server, which decides.
import {request, change, pagePath, segment} from '../real/api.js';
import {loadPeople, personLabel} from './people.js';
import {sessionInfo} from '../core/session-info.js';
import {permissionsApi} from './permissions-api.js';
import {WAREHOUSE_SIZES, memoryText, sizeOfProfile, profileForSize, DEFAULT_QUEUE} from './compute-sizes.js';
import {phrase, intlLocale, t} from '../core/i18n.js';

const MAX_PAGES = 20, PAGE = 200, STARTING_SECONDS = 180;
const POOL_STATE = {starting: 'Starting', draining: 'Stopping', stopped: 'Stopped', failed: 'Stopped'};
const LIVE = {ready: 'Ready', busy: 'Busy', unavailable: 'Unavailable'};
const POOL_LABEL = {starting: 'Starting', ready: 'Ready', draining: 'Draining', stopped: 'Stopped', failed: 'Failed'};
const RUNTIME = {idle: 'Idle', starting: 'Starting', ready: 'Ready', busy: 'Busy', stopping: 'Stopping', unavailable: 'Unavailable'};
const STOPPED_REASON = {manual: phrase('Stopped manually'), auto_stop: phrase('Stopped by auto stop')};

const count = value => Number.isInteger(value) ? String(value) : '—';
const seconds = value => {
  if (!Number.isFinite(value)) return '—';
  if (value % 3600 === 0) return `${value / 3600} h`;
  if (value % 60 === 0) return `${value / 60} min`;
  return `${value} s`;
};
const cpuSeconds = ms => seconds(ms / 1000);
const when = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString(intlLocale()) : '—'; };

// Service accounts are not people: the installation's own pools were created by one.
const creatorName = id => !id ? '—' : /^(installation|system)-/.test(id) ? phrase('Datacube installation') : personLabel(id);

// The Databricks-equivalent status of a pool. A ready pool that reports itself ready or busy is Running. A pool the server
// admitted who engine has not answered yet shows Starting for a few minutes after it started, then Stopped: no engine, no Running.
export const poolStatus = pool => {
  if (pool.state === 'ready') {
    // runtimeState is the physical observation (DAT-101): idle/ready/busy are running (Serverless may be admitted with zero processes), starting and stopping are transitions.
    if (['idle', 'ready', 'busy'].includes(pool.runtimeState)) return 'Running';
    if (pool.runtimeState === 'starting') return 'Starting';
    if (pool.runtimeState === 'stopping') return 'Stopping';
    if (pool.liveState === 'ready' || pool.liveState === 'busy') return 'Running';
    const started = Date.parse(pool.startedAt || '');
    return Number.isFinite(started) && Date.now() - started < STARTING_SECONDS * 1000 ? phrase('Starting') : phrase('Stopped');
  }
  return POOL_STATE[pool.state] || phrase('Stopped');
};
// Start and Stop follow what the server admitted, not what the engine reports.
export const poolAdmitted = pool => pool.state === 'ready' || pool.state === 'starting';

// What this person may do with a pool, from the catches the server returned for it (or from the admin group).
export function capabilitiesFrom(grants) {
  const me = sessionInfo.get();
  const mine = grant => grant.principal?.kind === 'human' ? grant.principal.id === me.subjectId : me.groups.includes(grant.principal?.id);
  const mineGrants = Array.isArray(grants) ? grants.filter(mine) : [];
  const manage = mineGrants.some(grant => grant.level === 'manage' || grant.operations?.includes('write'));
  return {canEdit: manage, canStart: manage, canStop: manage, canMonitor: true, canConnect: false, canManagePermissions: manage,
    canUse: manage || mineGrants.some(grant => grant.level === 'run' || grant.level === 'edit' || grant.operations?.includes('execute'))};
}
const ADMIN = () => ({canEdit: true, canStart: true, canStop: true, canMonitor: true, canConnect: false, canManagePermissions: true, canUse: true});
const READ_ONLY = () => ({canEdit: false, canStart: false, canStop: false, canMonitor: true, canConnect: false, canManagePermissions: false, canUse: false});
export const CAPABILITIES = Object.freeze(READ_ONLY());

export function poolProjection(pool, capabilities = READ_ONLY()) {
  if (!pool?.ref?.id) throw new Error(phrase('The server returned an incompatible compute pool.'));
  const status = poolStatus(pool), profile = pool.profile, running = pool.runningRuns, queued = pool.queuedRuns;
  const size = profile ? (sizeOfProfile(profile) || memoryText(profile.memoryBytes)) : '—';
  const minutes = pool.autoStopMinutes;
  // Scaling: Min is the warm process floor (minProcesses), Max is maxConcurrentRuns; Active is the processes in use (activeProcesses), else the running runs.
  const minP = Number.isInteger(pool.minProcesses) ? pool.minProcesses : null, active = Number.isInteger(pool.activeProcesses) ? pool.activeProcesses : Number.isInteger(running) ? running : null;
  return {
    id: pool.ref.id, name: pool.name || pool.ref.id, status, createdBy: pool.createdBy ?? null,
    creator: creatorName(pool.createdBy),
    size, clusters: `${count(active)} / ${count(pool.maxConcurrentRuns)}`,
    // Every pool starts on demand and stops when idle: Serverless is its type. The engine is in the engine details of the Monitoring tab.
    type: 'Serverless',
    autoStop: Number.isInteger(minutes) ? (minutes === 0 ? phrase('Disabled') : phrase`After ${minutes} minute${minutes === 1 ? '' : 's'} of inactivity`) : '—',
    scaling: phrase`Cluster count: Active ${count(active)} Min ${count(minP)} Max ${count(pool.maxConcurrentRuns)}`,
    channel: pool.channel === 'CHANNEL_NAME_PREVIEW' ? t('compute.channel.preview') : pool.channel === 'CHANNEL_NAME_CURRENT' ? t('compute.channel.current') : '—',
    channelName: pool.channel || null, tags: Array.isArray(pool.tags) ? pool.tags.map(tag => ({key: String(tag?.key ?? ''), value: String(tag?.value ?? '')})) : [],
    // Owner (Assign new owner): who owns the pool now; the creator stays in createdBy ("Created by").
    owner: pool.owner?.id ? {kind: pool.owner.kind, id: pool.owner.id} : null,
    engineId: pool.engine?.id || null,
    activeClusters: active, minClusters: minP ?? 1, maxClusters: pool.maxConcurrentRuns,
    minProcesses: minP, activeProcesses: active, readyProcesses: Number.isInteger(pool.readyProcesses) ? pool.readyProcesses : null,
    runtimeState: pool.runtimeState || null, runtimeLabel: pool.runtimeState ? phrase(RUNTIME[pool.runtimeState] || pool.runtimeState) : '—',
    poolState: pool.state, liveState: pool.liveState || null, admitted: poolAdmitted(pool),
    revision: pool.revision ?? null, autoStopMinutes: Number.isInteger(minutes) ? minutes : null,
    startedAt: pool.startedAt || null, stoppedReason: pool.stoppedReason || null, profile: profile ? {...profile} : null,
    runningRuns: Number.isInteger(running) ? running : null, queuedRuns: Number.isInteger(queued) ? queued : null,
    maxConcurrentRuns: pool.maxConcurrentRuns, maxQueuedRuns: pool.maxQueuedRuns,
    // Extra rows of the Overview tab: only what the pool really reports.
    facts: [
      [phrase('Pool state'), phrase(POOL_LABEL[pool.state] || pool.state)],
      [phrase('Live state'), pool.liveState ? phrase(LIVE[pool.liveState]) : phrase('Unavailable')],
      [phrase('Runtime state'), pool.runtimeState ? phrase(RUNTIME[pool.runtimeState] || pool.runtimeState) : '—'],
      [phrase('Processes ready / active / min'), `${count(pool.readyProcesses)} / ${count(active)} / ${count(minP)}`],
      [phrase('Engine'), pool.engine?.id || '—'],
      [phrase('Started at'), pool.startedAt ? when(pool.startedAt) : '—'],
      [phrase('Last stop'), pool.stoppedReason ? STOPPED_REASON[pool.stoppedReason] || pool.stoppedReason : '—'],
      [phrase('Running / queued runs'), `${count(running)} / ${count(queued)}`],
      [phrase('Max concurrent / queued runs'), `${count(pool.maxConcurrentRuns)} / ${count(pool.maxQueuedRuns)}`],
      [phrase('Memory per run'), profile ? memoryText(profile.memoryBytes) : '—'],
      [phrase('CPU budget per run'), profile ? cpuSeconds(profile.cpuMillis) : '—'],
      [phrase('Run timeout'), profile ? seconds(profile.timeoutSeconds) : '—'],
      [phrase('Last heartbeat'), pool.lastHeartbeatAt ? when(pool.lastHeartbeatAt) : '—'],
      [phrase('Observed at'), pool.observedAt ? when(pool.observedAt) : '—'],
    ],
    recentRuns: Array.isArray(pool.recentRuns?.items) ? pool.recentRuns.items : [],
    local: false, capabilities: {...capabilities},
  };
}

let pools = new Map(), listed = false, engines = [], enginesListed = false;
// Only pools of an engine with a SQL dialect are SQL warehouses (the Python sandbox pool is not).
const SQL_DIALECT = /duckdb|sql|trino|spark/i;
const isSql = pool => { const engine = engines.find(e => e.id === pool.engine?.id); return engine ? SQL_DIALECT.test(engine.dialect) : SQL_DIALECT.test(pool.engine?.id || ''); };

async function pages(path, signal) {
  const items = [];
  let cursor = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const body = (await request(pagePath(path, cursor, PAGE), {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
    items.push(...body.items);
    cursor = typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null;
    if (!cursor) break;
  }
  return items;
}

// What a person can do with each pool: admins can do everything, everybody else is judged by the larges of that pool.
const capabilitiesCache = new Map();
async function capabilitiesOf(id, signal) {
  if (sessionInfo.isAdmin()) return ADMIN();
  try {
    const result = await permissionsApi.get('compute_pool', id, signal);
    const value = capabilitiesFrom(result.grants);
    capabilitiesCache.set(id, value);
    return value;
  } catch (error) {
    if (signal?.aborted) throw error;
    return capabilitiesCache.get(id) || READ_ONLY();
  }
}

// The words of a refused write, as the reference warehouse screens would say them.
export function computeError(error, action = 'save') {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(phrase('The server did not confirm the action.'));
  const running = error.details?.some(item => item.field.includes('runningRuns'));
  const channel = error.details?.some(item => item.field === 'channel');
  const text = {
    403: phrase('You do not have permission to manage this SQL warehouse.'),
    404: phrase('This SQL warehouse was not found or is not available to you.'),
    409: channel ? t('compute.channel.stopFirst') : running ? phrase('Queries are still running on this SQL warehouse. Wait for them to finish or cancel them, then try again.')
      : error.code === 'invalid_transition' ? (action === 'delete' ? phrase('Stop this SQL warehouse before deleting it.') : action === 'start' ? phrase('This SQL warehouse cannot be started right now. Refresh and try again.') : phrase('This SQL warehouse is not in a state that allows this. Refresh and try again.'))
      : phrase('This SQL warehouse changed in the meantime. Refresh and try again.'),
    412: phrase('This SQL warehouse changed in the meantime. Refresh and try again.'),
    422: channel ? t('compute.channel.unavailable') : phrase('This installation cannot give a SQL warehouse that much memory or that many clusters. Choose a smaller size or fewer clusters.'),
    429: phrase('This installation does not have enough free capacity for this SQL warehouse. Stop or shrink another warehouse, or choose a smaller size or fewer clusters.'),
    503: phrase('Compute management is not available in this installation right now.'),
  }[error.status];
  return Object.assign(new Error(text || error.message), {status: error.status, code: error.code});
}

const poolPath = id => '/v1/compute-pools/' + segment(id);
const currentEtag = async (id, signal) => (await request(pagePath(poolPath(id), null, 1), {signal})).etag;

export const computePools = {
  async list({signal} = {}) {
    await loadPeople(signal);
    if (!enginesListed) { try { await computePools.engines({signal}); } catch (error) { if (signal?.aborted) throw error; } }
    const items = (await pages('/v1/compute-pools', signal)).filter(isSql);
    const caps = await Promise.all(items.map(pool => capabilitiesOf(pool.ref?.id, signal)));
    pools = new Map(items.map((pool, index) => { const row = poolProjection(pool, caps[index]); return [row.id, row]; }));
    listed = true;
    return [...pools.values()];
  },
  // Every pool that is not a SQL warehouse (the Serverless compute of notebooks, jobs and pipelines), with its on-demand runtimeState.
  async listServerless({signal} = {}) {
    await loadPeople(signal);
    if (!enginesListed) { try { await computePools.engines({signal}); } catch (error) { if (signal?.aborted) throw error; } }
    return (await pages('/v1/compute-pools', signal)).filter(pool => !isSql(pool)).map(pool => poolProjection(pool, READ_ONLY()));
  },
  // One pool with its recent runs (first page).
  async get(id, {signal} = {}) {
    let result;
    try { result = await request(pagePath(poolPath(id), null, 50), {signal}); }
    catch (error) { if (error?.status === 404) return null; throw error; }
    await loadPeople(signal);
    if (!enginesListed) { try { await computePools.engines({signal}); } catch (error) { if (signal?.aborted) throw error; } }
    if (!isSql(result.body)) return null;
    const row = poolProjection(result.body, await capabilitiesOf(id, signal));
    pools.set(row.id, row);
    return row;
  },
  // Connection details of a SQL warehouse (K-A). The server answers 404/501 when this installation does not expose an external endpoint.
  async connection(id, {signal} = {}) {
    const body = (await request(`${poolPath(id)}/connection`, {signal})).body;
    if (!body || typeof body.serverHostname !== 'string' || typeof body.httpPath !== 'string') throw new Error(phrase('The server returned incompatible connection details.'));
    return {hostname: body.serverHostname, port: String(body.port ?? 443), httpPath: body.httpPath, jdbcUrl: String(body.jdbcUrl ?? ''), odbcUrl: String(body.odbcUrl ?? ''), oauthUrl: String(body.oauthUrl ?? '')};
  },
  cached: id => pools.get(id) || null,
  cachedList: () => [...pools.values()],
  loaded: () => listed,
  async engines({signal} = {}) {
    engines = (await pages('/v1/engines', signal)).map(item => {
      const adapter = item.engine || {};
      return {id: adapter.ref?.id || '', dialect: adapter.dialect || '', state: item.state, revision: item.revision, isolation: adapter.isolation || ''};
    }).filter(item => item.id);
    enginesListed = true;
    return engines;
  },
  cachedEngines: () => engines,
  enginesLoaded: () => enginesListed,
  // The warehouse channel selects Preview on the server. The form starts from the standard SQL engine.
  sqlEngineId() {
    const sql = engines.filter(engine => engine.id !== 'duckdb-preview' && (SQL_DIALECT.test(engine.dialect) || SQL_DIALECT.test(engine.id)));
    return (sql.find(engine => engine.id === 'duckdb' && engine.state === 'enabled') || sql.find(engine => engine.state === 'ready') || sql[0])?.id || null;
  },
  // The POST /v1/compute-pools body of a new warehouse.
  createBody({name, size, autoStopMinutes, maxConcurrentRuns, maxQueuedRuns = DEFAULT_QUEUE, minProcesses, tags, channel, sizes}, engineId) {
    return {name, engineId, profile: profileForSize(size, null, sizes), maxConcurrentRuns, maxQueuedRuns, autoStopMinutes, ...(Number.isInteger(minProcesses) ? {minProcesses} : {}),
      ...(Array.isArray(tags) && tags.length ? {tags} : {}), ...(channel ? {channel} : {})};
  },
  // The sizes the engine and the installation accept (ComputeSizePage).
  async sizes(engineId, {signal} = {}) {
    const body = (await request('/v1/engines/' + segment(engineId) + '/sizes', {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned incompatible sizes.'));
    return body;
  },
  // Assign new owner: PUT /v1/compute-pools/{id}/owner with the pool's revision. Only the owner or a workspace admin may.
  async assignOwner(id, owner, {signal} = {}) {
    try { return poolProjection((await change(`${poolPath(id)}/owner`, {method: 'PUT', body: {owner: {kind: owner.kind, id: owner.id}}, etag: await currentEtag(id, signal), signal})).body, ADMIN()); }
    catch (error) {
      if (error?.status === 403) throw Object.assign(new Error(t('compute.owner.onlyOwner')), {status: 403});
      if (error?.status === 400) throw Object.assign(new Error(t('compute.owner.invalid')), {status: 400});
      throw computeError(error, 'owner');
    }
  },
  // Writes. Each one reads the pool's current revision first (If-Match) and repeats safely (Idempotency-Key).
  async create(fields, {signal} = {}) {
    if (!enginesListed) await computePools.engines({signal});
    const engineId = fields.engineId || computePools.sqlEngineId();
    if (!engineId) throw new Error(phrase('No SQL engine is available in this installation.'));
    try { return poolProjection((await change('/v1/compute-pools', {method: 'POST', body: computePools.createBody(fields, engineId), signal})).body, ADMIN()); }
    catch (error) { throw computeError(error, 'create'); }
  },
  async update(id, body, {signal} = {}) {
    try { return poolProjection((await change(poolPath(id), {method: 'PATCH', body, etag: await currentEtag(id, signal), signal})).body, ADMIN()); }
    catch (error) { throw computeError(error, 'update'); }
  },
  async remove(id, {signal} = {}) {
    try {
      await change(poolPath(id), {method: 'DELETE', etag: await currentEtag(id, signal), signal});
      pools.delete(id);
    } catch (error) { throw computeError(error, 'delete'); }
  },
  // Every stopped pool, SQL or not (a notebook runs Python cells on its own pool), started; returns how many.
  async startStopped({signal} = {}) {
    const stopped = (await pages('/v1/compute-pools', signal)).filter(pool => !poolAdmitted(pool));
    for (const pool of stopped) await computePools.setRunning(pool.ref?.id || pool.id, true, {signal});
    return stopped.length;
  },
  async setRunning(id, running, {signal} = {}) {
    const action = running ? 'start' : 'stop';
    try { return poolProjection((await change(`${poolPath(id)}/${action}`, {method: 'POST', etag: await currentEtag(id, signal), signal})).body, ADMIN()); }
    catch (error) { throw computeError(error, action); }
  },
};
export {WAREHOUSE_SIZES};
