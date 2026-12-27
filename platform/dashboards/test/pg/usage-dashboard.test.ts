// DAT-248 (ACC-20) "Setup dashboard": Saved queries and the dashboard that Account Console mounts from GET /v1/usage
// (frontend/src/services/usage-dashboard.js) are accepted by the server: queries with CTE + VALUES without dataset, dashboard created,
// published and with the widgets read from the contract. The execution of DuckDB gets the workers (here only acceptance and drawing).
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { createAppsService } from '@datacube/apps';
import { adminContext } from '@datacube/runs/testing';
import { createDashboardsService } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, identityOf } from '../../../queries/test/pg/world.ts';
// @ts-expect-error módulo JavaScript do front, sem tipos
import { usageDashboardPlan, usageDashboardDoc, USAGE_DASHBOARD_TITLE } from '../../../../frontend/src/services/usage-dashboard.js';

const report = { from: '2026-11-01', to: '2026-11-02', days: [
  { date: '2026-11-01', queries: 12, queryMillis: 3400, computeHours: 1.5, jobRuns: 2, tessCalls: 3, tessInputTokens: 100, tessOutputTokens: 50, tessCostUsd: 0.0123 },
  { date: '2026-11-02', queries: 0, queryMillis: 0, computeHours: 0, jobRuns: 0, tessCalls: 0, tessInputTokens: 0, tessOutputTokens: 0, tessCostUsd: null },
] };

test('ACC-20: user dashboard queries are saved, the dashboard is born and published; no dataset and no invented table', async () => {
  const w = await buildWorld();
  try {
    const owner = identityOf(A, 'ana');
    await w.allow(A, []);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'usage-dashboard', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const unsupported = async (): Promise<never> => { throw new Error('not used'); };
    const policy = { versionKey: w.policyKey, now: () => w.clock.current };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy, notifier: { check: unsupported, checkMail: async () => {}, enqueue: unsupported, mail: unsupported } });
    const plan = usageDashboardPlan(report) as Array<{ key: string; sql: string; title: string }>;
    const refs: Record<string, unknown> = {};
    for (const q of plan) {
      const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, owner, { queryId: `usage-${q.key.replace(/_/g, '-')}`, sql: q.sql, dialect: 'duckdb', datasets: [] }, `usage-${q.key}`, ctx)));
      refs[q.key] = saved.ref;
    }
    const doc = usageDashboardDoc(report, plan, refs, '2026-11-10T00:00:00Z');
    assert.equal(doc.title, USAGE_DASHBOARD_TITLE);
    const draft = unwrap(await w.app.withTenant(A, s => dashboards.create(s, owner, {
      title: doc.title, filters: [], pages: doc.pages.map((p: any) => ({ id: p.id, title: p.title, widgets: p.widgets.map((x: any) => x.kind === 'text' ? { id: x.id, title: x.title, kind: 'text', markdown: x.markdown } : { id: x.id, title: x.title, kind: x.kind, query: x.query, mapping: x.mapping }) })),
    }, 'usage-dashboard-create', ctx)));
    const id = draft.application.ref.id;
    assert.equal(draft.pages[0]!.widgets.length, plan.length + 1);
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, owner, id, 1, 'usage-dashboard-publish', ctx)));
    assert.equal(published.application.title, USAGE_DASHBOARD_TITLE);
  } finally { await w.close(); }
});
