// Monitoring of a pool: the live counters of the pool (GET /v1/compute-pools/{id}) and the real query history
// (GET /v1/query-history) of the chosen range. Cluster history does not exist, so the clusters chart stays empty.
import {phrase} from '../core/i18n.js';
import {computeWarehouses} from './compute-warehouses.js';
import {queryHistory} from './query-history.js';

export const warehouseMonitoringService = {async get(id, {from, to, hours = 8, sort, direction, signal} = {}) {
  const end = to ? Date.parse(to) : Date.now(), start = from ? Date.parse(from) : end - ([1, 8, 24, 168, 336].includes(Number(hours)) ? Number(hours) : 8) * 3600000;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error(phrase('Choose a start time before the end time'));
  const warehouse = await computeWarehouses.get(id, {signal});
  if (!warehouse) throw new Error(phrase('SQL warehouse not found'));
  const {rows} = await queryHistory.list({from: new Date(start).toISOString(), to: new Date(end).toISOString(), sort, direction, signal});
  const history = rows.filter(r => Date.parse(r.startedAt) >= start && Date.parse(r.startedAt) <= end);
  const step = (end - start) / 48;
  const series = Array.from({length: 48}, (_, i) => {
    const at = start + i * step, until = at + step;
    const inside = history.filter(r => { const began = Date.parse(r.startedAt); return began >= at && began < until; });
    return {at: new Date(at).toISOString(), running: inside.length, queued: 0, completed: inside.filter(r => r.status === 'Succeeded').length, clusters: null};
  });
  signal?.throwIfAborted();
  return {warehouseId: id, summary: {running: warehouse.runningRuns, queued: warehouse.queuedRuns, clusters: null}, series, clusterSeries: [], history, range: {from: new Date(start).toISOString(), to: new Date(end).toISOString()}, local: false};
}};
