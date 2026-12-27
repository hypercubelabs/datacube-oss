export function computeFixtures(e, reject) {
  e.ComputePoolPage = { items: [{ ...e.ComputePool, name: e.ComputePool.ref.id, profile: { memoryBytes: e.Budget.memoryBytes, cpuMillis: e.Budget.cpuMillis, timeoutSeconds: e.Budget.timeoutSeconds }, liveState: 'unavailable', runningRuns: 0, queuedRuns: 0, lastHeartbeatAt: null, observedAt: '2026-10-23T12:00:00Z' }], nextCursor: null };
  e.EngineRegistration = { engine: e.EngineAdapter, state: 'enabled', revision: 1 };
  e.EnginePage = { items: [e.EngineRegistration], nextCursor: null };
  for (const schema of ['ComputePoolPage', 'EngineRegistration', 'EnginePage']) reject(schema, 'Compute recusa campo interno: ' + schema, v => v.internal = true);
  reject('ComputePoolPage', 'Estado vivo não é estado administrativo', v => v.items[0].liveState = 'starting');
  reject('ComputePoolPage', 'Contagem negativa recusada', v => v.items[0].queuedRuns = -1);
}
