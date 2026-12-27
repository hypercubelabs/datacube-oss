// AI Gateway › Govern › Create Usage Dashboard (DAT-248, AIM-04): a real dashboard (saved queries + widgets) over system.ai.gateway_usage.
// Same mechanism as the Account Console "Setup dashboard" (services/usage-dashboard.js), but the queries read the system table live,
// so the dashboard stays current without being rebuilt. The table is readable by workspace administrators only.
import {phrase} from '../core/i18n.js';
import {mutate} from '../real/api.js';
import {dashboardsApi} from './dashboards-api.js';
import {aiUsageApi, GATEWAY_USAGE_TABLE} from './ai-usage-api.js';

export const GATEWAY_DASHBOARD_TITLE = 'AI Gateway usage';

const T = GATEWAY_USAGE_TABLE;
export const gatewayUsagePlan = () => [
  {key: 'total_requests', title: phrase('Requests'), kind: 'counter', sql: `SELECT sum(requests) AS requests FROM ${T}`, mapping: {value: 'requests'}},
  {key: 'total_tokens', title: phrase('Tokens'), kind: 'counter', sql: `SELECT coalesce(sum(input_tokens), 0) + coalesce(sum(output_tokens), 0) AS tokens FROM ${T}`, mapping: {value: 'tokens'}},
  {key: 'total_cost', title: phrase('Cost reported by providers (USD)'), kind: 'counter', sql: `SELECT round(coalesce(sum(cost_usd), 0), 2) AS cost_usd FROM ${T}`, mapping: {value: 'cost_usd'}},
  {key: 'failed_requests', title: phrase('Failed requests'), kind: 'counter', sql: `SELECT count(*) AS failed FROM ${T} WHERE status = 'failed'`, mapping: {value: 'failed'}},
  {key: 'requests_by_day', title: phrase('Requests per day'), kind: 'line', sql: `SELECT CAST(event_time AS DATE) AS day, sum(requests) AS requests FROM ${T} GROUP BY 1 ORDER BY 1`, mapping: {x: 'day', y: ['requests']}},
  {key: 'tokens_by_day', title: phrase('Tokens per day'), kind: 'line', sql: `SELECT CAST(event_time AS DATE) AS day, coalesce(sum(input_tokens), 0) + coalesce(sum(output_tokens), 0) AS tokens FROM ${T} GROUP BY 1 ORDER BY 1`, mapping: {x: 'day', y: ['tokens']}},
  {key: 'requests_by_model', title: phrase('Requests by model'), kind: 'bar', sql: `SELECT model, sum(requests) AS requests FROM ${T} GROUP BY model ORDER BY requests DESC LIMIT 20`, mapping: {x: 'model', y: ['requests']}},
  {key: 'requests_by_status', title: phrase('Requests by status'), kind: 'bar', sql: `SELECT status, sum(requests) AS requests FROM ${T} GROUP BY status ORDER BY requests DESC`, mapping: {x: 'status', y: ['requests']}},
];

export function gatewayUsageDoc(plan, refs) {
  const note = phrase`Live view of ${T}: every request that goes through the AI Gateway is recorded there. Only workspace administrators can read the table; the numbers update each time the dashboard runs.`;
  const widgets = plan.map(q => ({id: 'widget-' + q.key.replace(/_/g, '-'), title: q.title, kind: q.kind, query: refs[q.key], mapping: q.mapping}));
  return {title: GATEWAY_DASHBOARD_TITLE, pages: [{id: 'page-gateway-usage', title: phrase('Usage'), widgets: [{id: 'widget-note', title: phrase('About this dashboard'), kind: 'text', markdown: note}, ...widgets]}]};
}

// Returns the id of the existing dashboard, or saves the queries, creates the dashboard and returns its id.
export async function ensureGatewayUsageDashboard({tables = () => aiUsageApi.tables(), dashboards = dashboardsApi, save = mutate} = {}) {
  // The table is readable by workspace administrators only (empty list = not an administrator): never create a dashboard that would show errors.
  if (!(await tables().catch(() => [])).length) throw new Error(phrase('Only workspace administrators can create the usage dashboard.'));
  const found = (await dashboards.list({limit: 100, filters: {q: GATEWAY_DASHBOARD_TITLE}})).items.find(x => x.name === GATEWAY_DASHBOARD_TITLE && x.state !== 'trashed');
  if (found) return found.id;
  const plan = gatewayUsagePlan(), refs = {}, suffix = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  for (const q of plan) {
    const queryId = `gateway-usage-${q.key.replace(/_/g, '-')}-${suffix}`;
    const saved = (await save('/v1/queries:save', {queryId, sql: q.sql, dialect: 'duckdb', parameters: null, context: {catalog: 'workspace', schema: 'default'}})).body;
    refs[q.key] = saved.ref;
    try { const {workspaceApi} = await import('./workspace-api.js'); await workspaceApi.renameAsset(queryId, `${GATEWAY_DASHBOARD_TITLE} - ${q.title}`); } catch { /* the identifier stays as the name */ }
  }
  const doc = gatewayUsageDoc(plan, refs);
  return (await dashboards.create(doc.title, doc.pages)).value.application.ref.id;
}
