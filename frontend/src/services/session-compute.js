// Compute chosen for this browser session (DAT-248, CAT-30): one shared piece, service and state, for every screen that runs on a
// SQL warehouse (the Catalog now; the SQL Editor later). The list is the SQL warehouses the server shows to this person
// (GET /v1/compute-pools); the choice lives in the session store of this tab and only names a pool, so the server still checks
// read and run on it when something runs there. A pool that is no long-listed stops being the choice.
import {phrase} from '../core/i18n.js';
import {computePools} from './compute-pools-api.js';

const KEY = 'datacube.session-compute';
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** source: the pool list (cachedList and list); store: where the choice lives (sessionStorage of this tab by default). */
export function createSessionCompute(source = computePools, store = () => globalThis.sessionStorage) {
  const listeners = new Set();
  let chosen = null, loaded = false;
  function read() {
    if (loaded) return chosen; loaded = true;
    try { const value = store()?.getItem(KEY); chosen = value && ID.test(value) ? value : null; } catch { chosen = null; }
    return chosen;
  }
  function write(id) {
    chosen = id; loaded = true;
    try { if (id) store()?.setItem(KEY, id); else store()?.removeItem(KEY); } catch { /* the choice stays only in memory */ }
    for (const listener of listeners) try { listener(id); } catch { /* one screen failing does not stop the others */ }
  }
  return {
    /** Pools the person can see (last list read from the server). */
    pools: () => source.cachedList(),
    /** The chosen pool when it is still listed; otherwise the first running pool, then the first pool, then null. */
    current() {
      const all = source.cachedList(), id = read(), picked = id ? all.find(p => p.id === id) : null;
      return picked || all.find(p => p.status === 'Running') || all[0] || null;
    },
    /** Id of the pool chosen in this session, for a request that names its compute; null leaves the choice to the server. */
    poolId() { const id = read(); return id && source.cachedList().some(p => p.id === id) ? id : null; },
    select(id) {
      if (id !== null && !source.cachedList().some(p => p.id === id)) throw new Error(phrase('This compute is not available to you.'));
      write(id);
    },
    /** Called with the new pool id whenever the choice changes; returns the function that stops listening. */
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async refresh(options = {}) { const items = await source.list(options); if (read() && !items.some(p => p.id === chosen)) write(null); return items; },
  };
}
export const sessionCompute = createSessionCompute();
