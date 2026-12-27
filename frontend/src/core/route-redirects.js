// Old addresses that have become a single address (DAT-248, step 6). Returns the new or null address; the change is done with
// history.replaceState before the route loads, so returning to the browser does not fall back into the old address.
//   E6-13: query opens only in #/editor?id=. #/sql-editor?id= redirect; #/sql-editor without id (the menu item, which reopens
//          the last query or creates a new already saved) and #/sql-editor?new=1 continue as they are.
//   E6-11: the list of executions only lives in #/runs. The old #/jobs-and-pipelines?tab=jobs-recent-runs redirects,
//          with the type of asset and the execution open.
//   E6-09: Ingestion connectors appear in Jobs & Pipelines as "Ingestion pipeline". "Manage intake connectors" opens this
//          Pipelines list; the old list (#/data-ingestion?connectors=true) redirects. The page of each connector (&id=) and the
//          list of deleted (&archived=true, where it is restored) continue in Data Ingestion.
//   E6-06: Approvals is the single box. Actions' "To Approv" and Actions' "Approvals" tabs have seen shortcuts for it, with the right filter.
const join = (route, params) => { const q = new URLSearchParams(params).toString(); return '#/' + route + (q ? '?' + q : ''); };
const RUN_ASSET_TYPES = new Set(['all', 'jobs', 'pipelines']);
/** Action Shortcuts to the Approvals box: what awaits the person's decision and decisions already recorded. */
export const ACTION_APPROVAL_SHORTCUTS = Object.freeze({pending: {origin: 'action'}, approvals: {tab: 'approved', origin: 'action'}});
export const MANAGE_CONNECTORS_HREF = '#/jobs-and-pipelines?asset_type=pipelines';
export const approvalsHref = tab => ACTION_APPROVAL_SHORTCUTS[tab] ? join('approvals', ACTION_APPROVAL_SHORTCUTS[tab]) : null;

export function routeRedirect(hash) {
 const [path = '', query = ''] = String(hash || '').replace(/^#\/?/, '').split('?'), p = Object.fromEntries(new URLSearchParams(query));
 // Endpoint and model creation use Gateway and Catalog streams.
 if (path === 'serving' && (p.mode === 'create' || (p.create === '1' && !p.id))) return '#/ai-gateway?create=model';
 if (path === 'serving') {
  delete p.create;
  delete p.tab;
  return join('ai-gateway', {tab: 'endpoints', ...p});
 }
 if (path === 'developer-console') return '#/settings?section=developer&view=access-tokens';
 if (path === 'sql-warehouses') return join('compute', p.warehouse ? p : {...p, tab: 'sql-warehouses'});
 if (path === 'ai-gateway' && p.tab === 'models' && p.create === '1' && !p.id) return '#/ai-gateway?create=model';
 if (path === 'models' && p.registry === 'workspace') {
  delete p.registry;
  return join('models', p);
 }
 if (path === 'sql-editor' && typeof p.id === 'string' && p.id && p.new !== '1') return join('editor', p);
 if (path === 'jobs-and-pipelines' && p.tab === 'jobs-recent-runs') {
  const next = {asset_type: RUN_ASSET_TYPES.has(p.asset_type) ? p.asset_type : 'jobs'};
  if (typeof p.run === 'string' && p.run) next.id = p.run;
  return join('runs', next);
 }
 if (path === 'actions' && !p.a && !p.p && ACTION_APPROVAL_SHORTCUTS[p.tab]) return approvalsHref(p.tab);
 // The transition tabs in Compute led to the apps, which have their own routes.
 if (path === 'compute' && !p.warehouse) {
  if (p.tab === 'apps') return '#/apps';
  if (p.tab === 'lakebase') return '#/lakebase';
 }
 if (path === 'data-ingestion' && p.connectors === 'true' && !p.id && p.archived !== 'true') return MANAGE_CONNECTORS_HREF;
 return null;
}
