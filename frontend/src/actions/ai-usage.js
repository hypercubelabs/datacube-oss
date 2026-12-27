import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {AI_USAGE_SOURCES, GATEWAY_USAGE_SQL, aiUsageApi} from '../services/ai-usage-api.js';
import {friendlyError} from '../real/friendly.js';
import {render} from '../shell/render.js';

const scope = () => { const {tenantId, workspaceId, subjectId} = sessionInfo.get(); return JSON.stringify([tenantId, workspaceId, subjectId]); };
const state = () => S.ui.aiUsage;
const active = u => state() === u && u.scope === scope() && !u.signal.aborted && S.ui.route === 'data-ingestion';
const paint = u => { if (active(u)) render(); };
let read;
export function cancelAiUsage() { read?.abort(); read = null; S.ui.aiUsage = null; }
export async function loadAiUsage(source) {
  cancelAiUsage();
  const controller = read = new AbortController();
  const u = S.ui.aiUsage = {status: 'loading', scope: scope(), signal: controller.signal, provider: AI_USAGE_SOURCES[source], source, connections: [], tests: {}, busy: false, error: null};
  paint(u);
  try { const connections = await aiUsageApi.connections(u.signal); if (!active(u)) return; Object.assign(u, {status: 'ready', connections}); }
  catch (error) { if (active(u)) { u.status = 'error'; u.error = friendlyError(error); } }
  paint(u);
}
async function busy(work) {
  const u = state();
  if (!u || u.busy || !active(u)) return;
  u.busy = true; u.error = null; paint(u);
  try { await work(u); } catch (error) { if (active(u)) u.error = friendlyError(error); } finally { if (active(u)) { u.busy = false; paint(u); } }
}
export const aiUsageActions = {
  aiUsageRetry() { return loadAiUsage(S.ui.params.source); },
  aiUsageTest(el) { const id = el.dataset.id; return busy(async u => { u.tests[id] = await aiUsageApi.test(id); }); },
  aiUsageQuery() { location.hash = '#/sql-editor?new=1&catalog=system&schema=ai&sql=' + encodeURIComponent(GATEWAY_USAGE_SQL); },
  aiUsageConnect(el) {
    const form = el.closest('form');
    if (!form?.reportValidity()) return;
    const data = new FormData(form);
    return busy(async u => {
      const made = await aiUsageApi.connect({provider: u.provider, name: String(data.get('name') || ''), adminApiKey: String(data.get('adminApiKey') || '')});
      u.connections = [made, ...u.connections];
      form.reset();
    });
  },
};
export const aiUsageSubmits = {aiUsageConnect: aiUsageActions.aiUsageConnect};
