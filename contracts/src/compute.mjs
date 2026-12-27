import { ref, str, en, arr, int, obj, time, nullable, id } from './common.mjs';

// DAT-279 (CMP-08): SQL warehouse tags and channel, as in the Advanced options form.
export const computePoolTags = arr(obj({ key: { ...str(127), pattern: '^\\S(.*\\S)?$' }, value: { type: 'string', maxLength: 255 } }), 0, 45);
export const computePoolChannel = en('CHANNEL_NAME_CURRENT', 'CHANNEL_NAME_PREVIEW');
// DAT-279 (CMP-07): reference form sizes names; each one's memory is from the server (GET /v1/engines/{id}/sizes).
export const computeSizeNames = ['2X-Small', 'X-Small', 'Small', 'Medium', 'Large', 'X-Large', '2X-Large', '3X-Large', '4X-Large', '5X-Large'];

// DAT-65: optional additions to the existing ComputePool; state remains the administrative
// state. The interface uses liveState, observed in the actual leases/heartbeats.
export const computePoolReadProperties = {
  minProcesses:int(0,10000),
  readyProcesses:int(0,10000),
  activeProcesses:int(0,10000),
  runtimeState:en('idle','starting','ready','busy','stopping','unavailable'),
  createdBy: nullable(id),
  // DAT-279 (CMP-09): Warehouse owner (Assign new owner); no owner swapped it.
  owner: nullable(obj({ kind: en('human', 'service'), id })),
  tags: computePoolTags,
  channel: computePoolChannel,
  revision: int(1),
  autoStopMinutes: int(0,10080),
  startedAt: nullable(time),
  stoppedReason: nullable(en('manual','auto_stop')),
  name: { ...str(), description: 'Pool name registered; old records use the identifier until they get a name.' },
  profile: obj({ memoryBytes: int(1, Number.MAX_SAFE_INTEGER), cpuMillis: int(1), timeoutSeconds: int(1, 86400) }),
  liveState: en('ready', 'busy', 'unavailable'),
  runningRuns: int(),
  queuedRuns: int(),
  lastHeartbeatAt: nullable(time),
  observedAt: time,
  recentRuns: ref('RunPage'),
};

export const compute = {
  ComputePoolPage: obj({ items: arr(ref('ComputePool'), 0, 200), nextCursor: nullable(str(512)) }),
  EngineRegistration: obj({ engine: ref('EngineAdapter'), state: en('enabled', 'disabled'), revision: int(1) }),
  EnginePage: obj({ items: arr(ref('EngineRegistration'), 0, 200), nextCursor: nullable(str(512)) }),
};

export const computeListParameters = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
  { name: 'cursor', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 512 }, description: 'Opaque position; revalidated permission on each page.' },
];

export function computeParameters(path) {
  if (path === '/v1/compute-pools' || path === '/v1/engines') return computeListParameters;
  if (path === '/v1/compute-pools/{id}') return computeListParameters.map(p => ({ ...p, description: 'recentRuns Page via Run API;' + (p.description ?? 'mais recentes primeiro.') }));
  return [];
}

