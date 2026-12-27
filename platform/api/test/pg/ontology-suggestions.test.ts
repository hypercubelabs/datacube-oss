// Suggest ontology with Tess: the service measures the tables, proves the links and records a branch that merges. Database, RLS, catalog (access to
// dataset) and ontology (branch) are real; only the execution of SQL is a fake engine that calculates the same queries on fixture lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { fixtureRows, fixtureSchemas } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { A, WS, buildWorld, ctx, datasetIdsOf, human, modeler } from '../../../ontology/test/pg/world.ts';
import { createSuggestionService } from '../../src/ontology-suggest.ts';
import type { SuggestPorts } from '../../src/ontology-suggest.ts';
import { parseNaming } from '../../src/ontology-suggest-tess.ts';

const tableOf: Record<string, FixtureDataset> = { customers: 'customers', suppliers: 'suppliers', orders: 'orders', deliveries: 'deliveries' };
const unq = (s: string) => s.replace(/^"|"$/g, '').replace(/""/g, '"');
const tableIn = (fqn: string) => tableOf[unq(fqn.split('.').at(-1)!)]!;

/** False engine: understands only the three forms of SQL that the service generates (counts, sample and test values) and calculates on fixture. */
function engine(sql: string): { names: string[]; rows: TypedValue[][] } {
  const data = fixtureRows(), int = (n: number): TypedValue => ({ type: 'integer', value: String(n) });
  const values = (t: FixtureDataset, column: string) => { const k = fixtureSchemas[t].columns.findIndex(c => c.name === column); return data[t].map(r => r[k]!).filter(v => v.value !== null).map(v => String(v.value)); };
  if (sql.startsWith('SELECT count(*) AS "rows"')) {
    const t = tableIn(sql.match(/ FROM (\S+)$/)![1]!);
    const names = ['rows'], row = [int(data[t].length)];
    for (const [, fn, col, alias] of sql.matchAll(/count\((DISTINCT )?"([^"]+)"\) AS "([nd]\d+)"/g)) { const v = values(t, col!); names.push(alias!); row.push(int(fn ? new Set(v).size : v.length)); }
    return { names, rows: [row] };
  }
  if (sql.includes(' AS "k"')) {
    const rows: TypedValue[][] = [];
    for (const part of sql.split(' UNION ALL ')) {
      const m = part.match(/^SELECT (\d+) AS "k", count\(DISTINCT c\."([^"]+)"\).* FROM (\S+) c LEFT JOIN \(SELECT DISTINCT "([^"]+)" FROM (\S+)\) p/)!;
      const child = new Set(values(tableIn(m[3]!), m[2]!)), parent = new Set(values(tableIn(m[5]!), m[4]!));
      rows.push([int(Number(m[1])), int(child.size), int([...child].filter(v => parent.has(v)).length)]);
    }
    return { names: ['k', 'child_distinct', 'matched'], rows };
  }
  const m = sql.match(/^SELECT (.+) FROM (\S+) LIMIT (\d+)$/)!;
  const t = tableIn(m[2]!), cols = m[1]!.split(', ').map(unq), idx = cols.map(c => fixtureSchemas[t].columns.findIndex(x => x.name === c));
  return { names: cols, rows: data[t].slice(0, Number(m[3])).map(r => idx.map(k => r[k]!)) };
}

test('suggestion: measure, test and record a branch that merges; only the owner sees the request; sample of e-mail marks the column as sensitive', async () => {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A);
    await w.rule(A, { policyId: 'modelers-branch', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'ontology-branch' }, operations: ['create'] });
    const ids = datasetIdsOf(A);
    const sqls: string[] = [], results = new Map<string, { names: string[]; rows: TypedValue[][] }>();
    const states = new Map<string, string>(), failures = new Map<string, string>();
    let n = 0, full = 0;
    const ports: SuggestPorts = {
      catalog: {
        listTables: async () => ({ items: (Object.keys(tableOf) as FixtureDataset[]).map(name => ({ catalog: 'main', schema: 'vendas', name, dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: ids[name], version: '1' }, version: 1, ownerSubjectId: 'admin', updatedAt: '2026-11-04T00:00:00Z' })), nextCursor: null }),
        datasetAccess: (s, i, id, c) => w.catalog.datasetAccess(s, i, id, c),
        readResult: async (_s, _i, runId) => { const r = results.get(runId)!; return { run: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, schema: { schemaVersion: 'v1', columns: r.names.map(name => ({ name, type: 'string', nullable: true })) }, rows: r.rows, page: { nextCursor: null, filterDigest: '', order: '', expiresAt: '', limit: 1000, partial: false }, policyVersion: 'p', snapshot: { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id: 'x', version: '1' }, snapshotId: 's', digest: 'd' }, expiresAt: '', byteLimit: 0 } as never; },
      },
      queries: {
        save: async (_s, _i, body) => { const b = body as { queryId: string; sql: string }; sqls.push(b.sql); return { ref: { tenantId: A, workspaceId: WS, kind: 'query', id: b.queryId, version: '1' }, sql: b.sql } as never; },
        run: async () => { if (full > 0) { full -= 1; return { ok: false, refusal: new Refusal(429, 'quota_exceeded') } as never; } const id = `run-${++n}`; results.set(id, engine(sqls.at(-1)!)); states.set(id, 'running'); return { ok: true, value: { run: { ref: { tenantId: A, workspaceId: WS, kind: 'run', id, version: '1' } } } } as never; },
      },
      runs: { getRun: async (_s, _i, id) => ({ ok: true, value: { state: states.get(id), ...(failures.has(id) ? { failure: { code: failures.get(id) } } : {}) } }) as never },
      ontology: w.ontology,
    };
    const svc = createSuggestionService(ports);
    const as = <T>(who: ResolvedIdentity, fn: (s: TenantSession) => Promise<T>) => w.run(A, async s => { await s.query("SELECT set_config('app.subject',$1,true)", [who.principal.subjectId]); return fn(s); });
    const me = modeler();
    const body = { catalog: 'main', schema: 'vendas', tables: ['customers', 'orders', 'suppliers', 'deliveries', 'missing'], sendSamples: true, useSavedQueries: false, branchName: 'tess-vendas' };

    const started = await as(me, s => svc.start(s, me, body, ctx));
    assert.equal(started.state, 'running');
    assert.deepEqual(started.steps.map(x => x.state), ['done', 'running', 'pending', 'pending', 'pending']);
    assert.equal(started.counts.tables, 4);
    assert.equal(n, 4, 'no more than 4 executions in queue per request; the others expect vacancy');
    // Executions still running: nothing advances or gets in line.
    assert.equal((await as(me, s => svc.get(s, me, started.id, ctx))).steps[1]!.state, 'running');
    assert.equal(n, 4);
    // Commit refused because workspace permissions changed in the middle (policy_revoked): the same query goes back to the queue and the request follows.
    states.set('run-1', 'failed'); failures.set('run-1', 'policy_revoked');
    const resent = await as(me, s => svc.get(s, me, started.id, ctx));
    assert.equal(resent.state, 'running', JSON.stringify(resent.error));
    assert.deepEqual([n, sqls.at(-1)], [5, sqls[0]], 'the same consultation was sent back to the');
    // Full queue (429) does not overturn the request: execution waits and enters a next reading.
    for (const k of states.keys()) states.set(k, 'succeeded');
    full = 1;
    assert.equal((await as(me, s => svc.get(s, me, started.id, ctx))).state, 'running');
    assert.equal(n, 5, 'refused by the queue, nothing new entered');
    let linking = await as(me, s => svc.get(s, me, started.id, ctx));
    for (let k = 0; k < 5 && linking.steps[1]!.state === 'running'; k++) { for (const id of states.keys()) states.set(id, 'succeeded'); linking = await as(me, s => svc.get(s, me, started.id, ctx)); }
    assert.equal(new Set(sqls.filter(q => !q.includes(' AS "k"'))).size, 8, 'count and sample of the 4 tables, in two levas');
    assert.equal(linking.state, 'running');
    assert.ok(linking.counts.probes >= 3, JSON.stringify(linking.counts));
    for (let k = 0; k < 5; k++) { for (const id of states.keys()) states.set(id, 'succeeded'); if ((await as(me, s => svc.get(s, me, started.id, ctx))).steps[3]!.state === 'running') break; }
    // Proven links: it's Tess time. Only one read asks for names at a time; the sensitive column sample won't go.
    const waiting = await as(me, s => svc.get(s, me, started.id, ctx));
    assert.equal(waiting.result, null);
    assert.deepEqual([waiting.state, waiting.steps.map(x => `${x.key}:${x.state}`)], ['running', ['read:done', 'measure:done', 'link:done', 'name:running', 'write:pending']]);
    const input = await as(me, s => svc.namingInput(s, me, started.id, ctx));
    assert.ok(input, 'first reading receives the request for Tess');
    assert.equal(await as(me, s => svc.namingInput(s, me, started.id, ctx)), null, 'another reading does not repeat the call');
    assert.ok(!JSON.stringify(input).includes('@exemplo.invalid'), 'e-mail sample does not go to Tess');
    const customer = input.types.find(t => t.typeId === 'customer')!;
    assert.ok(customer.columns.some(c => c.name === 'segment' && c.samples?.length), 'non-sensitive column takes few values');
    assert.ok(customer.columns.every(c => !['name', 'contactEmail'].includes(c.name) || !c.samples), JSON.stringify(customer.columns));
    // Tess response: only names for ids and columns offered enter; the rest is ignored.
    const answer = 'Here it is: ' + JSON.stringify({ types: [{ typeId: 'customer', displayName: 'Cliente', description: 'Quem compra.', properties: { segment: 'Segmento', bogus: 'X' } }, { typeId: 'intruder', displayName: 'X' }], choices: [{ column: 'nope', table: 'x', target: 'y' }] });
    const named = parseNaming(answer, input);
    assert.ok(named);
    const ready = await as(me, s => svc.finish(s, me, started.id, { outcome: 'tess', naming: named }, ctx));
    assert.equal(ready.state, 'ready', JSON.stringify(ready.error));
    assert.deepEqual(ready.steps.map(x => x.state), ['done', 'done', 'done', 'done', 'done']);
    assert.match(ready.steps.find(x => x.key === 'name')!.detail!, /^Tess named/);
    assert.equal((await as(me, s => svc.finish(s, me, started.id, { outcome: 'unavailable', naming: null }, ctx))).branchId, ready.branchId, 'Finish again do not record another branch');
    const draft = await as(me, s => w.ontology.branchResource(s, me, ready.branchId!, 'object-type', 'customer', ctx)) as unknown as { draft: { displayName: string; description: string; properties: Array<{ column: { name: string }; displayName: string }> } };
    assert.deepEqual([draft.draft.displayName, draft.draft.description, draft.draft.properties.find(p => p.column.name === 'segment')!.displayName], ['Cliente', 'Quem compra.', 'Segmento']);
    const r = ready.result!;
    assert.deepEqual(r.types.map(t => [t.typeId, t.key]).sort(), [['customer', 'customerId'], ['delivery', 'deliveryId'], ['order', 'orderId'], ['supplier', 'supplierId']]);
    assert.deepEqual(r.types.find(t => t.typeId === 'customer')!.sensitiveColumns, ['name', 'contactEmail'], 'the classifier recognized person name and e-mail in the sample');
    assert.deepEqual(r.links.map(l => `${l.from.typeId}.${l.from.column}->${l.to.typeId}:${l.confidence}:${l.evidence.matchedPct}`).sort(), ['delivery.orderId->order:high:100', 'order.customerId->customer:high:100', 'order.supplierId->supplier:high:100']);
    assert.deepEqual(r.skipped, [{ table: 'main.vendas.missing', reason: 'no_access' }]);
    assert.ok(!JSON.stringify(ready).includes('@exemplo.invalid'), 'no sample is in the report');
    const stored = await as(me, s => s.query<{ profiles: unknown }>('SELECT profiles FROM ontologia.ontology_suggestions'));
    assert.ok(!JSON.stringify(stored.rows).includes('@exemplo.invalid'), 'no sample is recorded');

    // The branch is normal: 4 drafts types, mesclable.
    const diff = await as(me, s => w.ontology.branchDiff(s, me, ready.branchId!, ctx));
    assert.ok(!(diff instanceof Denied));
    assert.equal((diff as { mergeable: boolean }).mergeable, true, JSON.stringify((diff as { resources: unknown[] }).resources));
    assert.equal((diff as { resources: unknown[] }).resources.length, 4);

    // Another person does not see the request (RLS per subject) and receives 404.
    const other = human('outsider', A, ['modelers']);
    await assert.rejects(as(other, s => svc.get(s, other, started.id, ctx)), (e: { status?: number }) => e.status === 404);
    // Canceling an order ready does not change anything; a new order can be cancelled.
    assert.equal((await as(me, s => svc.cancel(s, me, started.id))).state, 'ready');
    const second = await as(me, s => svc.start(s, me, { ...body, tables: ['customers'], branchName: 'other' }, ctx));
    assert.equal((await as(me, s => svc.cancel(s, me, second.id))).state, 'canceled');
    // Failure to execute is a failure, with motive.
    const third = await as(me, s => svc.start(s, me, { ...body, tables: ['customers'], branchName: 'third' }, ctx));
    for (const k of states.keys()) if (states.get(k) === 'running') states.set(k, 'failed');
    const failed = await as(me, s => svc.get(s, me, third.id, ctx));
    assert.deepEqual([failed.state, failed.error?.code, failed.steps[1]!.state], ['failed', 'run_failed', 'failed']);
    assert.match(failed.error!.message, /Query History/);
    // Permissions that change with each shipment: two resent and then the request fails by telling the true cause.
    const fourth = await as(me, s => svc.start(s, me, { ...body, tables: ['customers'], branchName: 'fourth' }, ctx));
    let last = fourth;
    for (let k = 0; k < 4 && last.state === 'running'; k++) {
      for (const [id, st] of states) if (st === 'running') { states.set(id, 'failed'); failures.set(id, 'policy_revoked'); }
      last = await as(me, s => svc.get(s, me, fourth.id, ctx));
    }
    assert.deepEqual([last.state, last.error?.code], ['failed', 'run_failed']);
    assert.match(last.error!.message, /^Permissions in this workspace changed/);
  } finally { await w.close(); }
});
