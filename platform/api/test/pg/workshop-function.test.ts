// DAT-266 (ONT-18): Function widget in the Workshop ("Use this function" from Foundry), by the actual API and actual PostgreSQL.
// The widget fixes a published version; the admission checks the signature; anyone who sees Function rotates with their own identity (POST .../executions, 202)
// and reads the execution by widget (resultId). No application reading or no Function execution: 404. The application appears in Function's "Used by".
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { seedCatalogEngine, adminContext } from '@datacube/runs/testing';
import { A, WS1, buildWorld, installer } from './world.ts';

test('Workshop: Function widget admits by signature, runs as those who see, reads the execution and registers the consumer', async () => {
  const w = await buildWorld();
  try {
    const seed = { actor: installer(A), requestId: 'seed-workshop-function' };
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, seed, { policyId: 'admins-apps-fn', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] });
      await publishPolicy(s, seed, { policyId: 'admins-functions', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'function' }, operations: ['create', 'read', 'write', 'execute', 'publish'] });
      await seedCatalogEngine(s, adminContext(A, WS1), WS1, 'node-22');
    });
    const carol = await w.token({ sub: 'carol' }), bob = await w.token({ sub: 'bob' });
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, token: string, payload?: unknown, headers: Record<string, string> = {}) => {
      const r = await w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
      return { status: r.statusCode, body: r.body ? r.json() : null, headers: r.headers };
    };
    const head = (key: string, revision?: number) => ({ 'idempotency-key': key, ...(revision === undefined ? {} : { 'if-match': `"${revision}"` }) });

    // Two Published Functions: one returns a number (serve for widget), another returns ontology editions (actions).
    const created = await call('POST', '/v1/ontology-functions', carol, { apiName: 'scaled', displayName: 'Scaled', language: 'typescript' }, head('fn-scaled'));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const fn = created.body;
    const version = { version: '1.0.0', runtime: 'node-22@1', entrypoint: 'scaled', source: 'export function scaled(base: number, factor: number): number { return base * factor; }', parameters: [{ name: 'base', type: 'integer' }, { name: 'factor', type: 'integer' }], output: { type: 'integer' } };
    assert.equal((await call('POST', `/v1/ontology-functions/${fn.id}/versions`, carol, version, head('fn-scaled-1', 1))).status, 201);
    const edits = (await call('POST', '/v1/ontology-functions', carol, { apiName: 'touch', displayName: 'Touch', language: 'typescript' }, head('fn-touch'))).body;
    const editsVersion = { version: '1.0.0', runtime: 'node-22@1', entrypoint: 'touch', source: 'export function touch(): unknown[] { return []; }', parameters: [], output: { type: 'ontologyEdits' } };
    assert.equal((await call('POST', `/v1/ontology-functions/${edits.id}/versions`, carol, editsVersion, head('fn-touch-1', 1))).status, 201);

    const widget = { id: 'calc', title: 'Scaled value', kind: 'function', functionId: fn.id, version: '1.0.0', input: { factor: { type: 'integer', value: '3' } }, inputBindings: [{ parameter: 'base', variable: 'base' }] };
    const doc = (widgets: unknown[], variables: unknown[] = [{ name: 'base', kind: 'filter', valueType: 'integer' }]) => ({ title: 'Function module', kind: 'operational', variables, widgets,
      pages: [{ id: 'p1', title: 'Page 1', sections: [{ id: 's1', title: 'Main', widgets: (widgets as { id: string }[]).map(x => x.id) }] }] });

    // Admission: nonexistent version is 404; parameter without origin, variable of other type and Function of editions are 400 with the phrase.
    assert.equal((await call('POST', '/v1/apps', carol, doc([{ ...widget, version: '9.9.9' }]), head('app-missing-version'))).status, 404);
    const unbound = await call('POST', '/v1/apps', carol, doc([{ ...widget, inputBindings: [] }]), head('app-unbound'));
    assert.deepEqual([unbound.status, unbound.body.message], [400, 'Give the input base one value or one variable.']);
    const mistyped = await call('POST', '/v1/apps', carol, doc([widget], [{ name: 'base', kind: 'filter', valueType: 'string' }]), head('app-mistyped'));
    assert.deepEqual([mistyped.status, mistyped.body.message], [400, 'The variable for base does not match its type.']);
    const wrongValue = await call('POST', '/v1/apps', carol, doc([{ ...widget, input: { factor: { type: 'string', value: '3' } } }]), head('app-wrong-value'));
    assert.deepEqual([wrongValue.status, wrongValue.body.message], [400, 'The value of factor does not match its type.']);
    const forActions = await call('POST', '/v1/apps', carol, doc([{ id: 'touch', title: 'Touch', kind: 'function', functionId: edits.id, version: '1.0.0' }], []), head('app-edits'));
    assert.deepEqual([forActions.status, forActions.body.message], [400, 'This Function returns ontology edits. Use it in an Action instead.']);

    const app = await call('POST', '/v1/apps', carol, doc([widget]), head('app-fn'));
    assert.equal(app.status, 201, JSON.stringify(app.body));
    assert.ok(isValid('ApplicationVersion', app.body));
    const id = app.body.application.ref.id;
    assert.deepEqual(app.body.application.bindings, [{ tenantId: A, workspaceId: WS1, kind: 'ontology-function', id: fn.id, version: '1.0.0' }]);
    // "Used by" from Function: the module appears as a workshop consumer in the fixed version.
    const usedBy = async () => (await call('GET', `/v1/ontology-functions/${fn.id}/insights`, carol)).body.usedBy.map((c: { kind: string; id: string; version: string }) => [c.kind, c.id, c.version]);
    assert.deepEqual(await usedBy(), [['workshop', id, '1.0.0']]);

    // Unexecuted reading: signature and missing entries in the state.
    const read = (token: string, state: object, resultId: string | null = null) => call('POST', `/v1/apps/${id}/widgets/calc:read`, token, { version: 'draft', cursor: null, limit: 20, resultId, state });
    const empty = await read(carol, {});
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.ok(isValid('AppWidgetPage', empty.body));
    assert.deepEqual([empty.body.kind, empty.body.missing, empty.body.execution, empty.body.output, empty.body.deprecated], ['function', ['base'], null, { type: 'integer' }, false]);
    assert.deepEqual((await read(carol, { base: { type: 'integer', value: '2' } })).body.missing, []);

    // Rotate: empty entry is 422 with the phrase; old If-Match is 409; with the input, 202 with the execution of the fixed version; the same key returns the same.
    const run = (token: string, state: object, key: string, revision = 1) => call('POST', `/v1/apps/${id}/widgets/calc/executions`, token, { version: 'draft', state }, head(key, revision));
    const missing = await run(carol, {}, 'run-missing');
    assert.deepEqual([missing.status, missing.body.message], [422, 'Choose a value for base first.']);
    assert.equal((await run(carol, { base: { type: 'integer', value: '2' } }, 'run-stale', 9)).status, 409);
    assert.equal((await call('POST', `/v1/apps/${id}/widgets/calc/executions`, carol, { version: 'draft', state: {} }, { 'if-match': '"1"' })).status, 400);
    const started = await run(carol, { base: { type: 'integer', value: '2' } }, 'run-ok');
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.ok(isValid('OntologyFunctionExecution', started.body));
    assert.deepEqual([started.body.functionId, started.body.version, started.body.mode, started.body.subjectId], [fn.id, '1.0.0', 'call', 'carol']);
    assert.equal((await run(carol, { base: { type: 'integer', value: '2' } }, 'run-ok')).body.id, started.body.id);
    const args = await w.app.withTenant(A, s => s.query<{ arguments: unknown }>('SELECT arguments FROM ontologia.function_executions WHERE tenant_id=$1 AND execution_id=$2', [A, started.body.id]));
    assert.deepEqual(args.rows[0]!.arguments, { base: { type: 'integer', value: '2' }, factor: { type: 'integer', value: '3' } });
    const withResult = await read(carol, { base: { type: 'integer', value: '2' } }, started.body.id);
    assert.equal(withResult.status, 200, JSON.stringify(withResult.body));
    assert.equal(withResult.body.execution.id, started.body.id);
    assert.equal((await read(carol, {}, 'ofx-00000000-0000-4000-8000-000000000000')).status, 404);

    // Permission: without reading the application, 404 in reading and running (nothing is created). With reading of the application but without running the Function, also 404.
    assert.equal((await read(bob, {})).status, 404);
    assert.equal((await run(bob, { base: { type: 'integer', value: '2' } }, 'bob-run')).status, 404);
    await w.app.withTenant(A, s => publishPolicy(s, seed, { policyId: 'bob-read-app', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app', id }, operations: ['read'] }));
    assert.equal((await read(bob, {})).status, 404);
    assert.equal((await run(bob, { base: { type: 'integer', value: '2' } }, 'bob-run-2')).status, 404);
    // With running Function, bob runs the execution itself and does not read the one by carol.
    await w.app.withTenant(A, s => publishPolicy(s, seed, { policyId: 'bob-run-fn', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'function', id: fn.id }, operations: ['read', 'execute'] }));
    assert.equal((await read(bob, {}, started.body.id)).status, 404);
    const own = await run(bob, { base: { type: 'integer', value: '5' } }, 'bob-run-3');
    assert.equal(own.status, 202, JSON.stringify(own.body));
    assert.equal(own.body.subjectId, 'bob');
    // Reader does not edit the application.
    assert.equal((await call('POST', `/v1/apps/${id}/draft`, bob, doc([widget]), head('bob-edit', 1))).status, 404);
    const audit = await w.app.withTenant(A, s => s.query<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.audit WHERE resource_kind='app' AND operation='apps.widget.function' AND decision='allowed'"));
    assert.equal(audit.rows[0]!.n, 2);

    // Publish and remove widget from draft: the published version still uses Function. Publish without widget releases consumer.
    assert.equal((await call('POST', `/v1/apps/${id}/publish`, carol, undefined, head('publish-1', 1))).status, 201);
    const other = { id: 'calc2', title: 'Other', kind: 'function', functionId: fn.id, version: '1.0.0', input: { base: { type: 'integer', value: '1' }, factor: { type: 'integer', value: '1' } } };
    assert.equal((await call('POST', `/v1/apps/${id}/draft`, carol, doc([other], []), head('edit-without', 2))).status, 201);
    assert.deepEqual(await usedBy(), [['workshop', id, '1.0.0']]);
    const plain = { id: 'queue', title: 'Queue', kind: 'agent_chat', agentId: 'agent-1' };
    assert.equal((await call('POST', `/v1/apps/${id}/draft`, carol, doc([plain], []), head('edit-plain', 3))).status, 201);
    assert.deepEqual(await usedBy(), [['workshop', id, '1.0.0']]);
    assert.equal((await call('POST', `/v1/apps/${id}/publish`, carol, undefined, head('publish-2', 4))).status, 201);
    assert.deepEqual(await usedBy(), []);

    // Discontinued function: the module that already fixed it continues to save; a new module does not add it (409 with the phrase).
    const keeper = await call('POST', '/v1/apps', carol, doc([widget]), head('app-keeper'));
    assert.equal(keeper.status, 201);
    const current = await call('GET', `/v1/ontology-functions/${fn.id}`, carol);
    assert.equal((await call('PATCH', `/v1/ontology-functions/${fn.id}`, carol, { status: 'deprecated' }, { 'idempotency-key': 'fn-deprecate', 'if-match': String(current.headers.etag) })).status, 200);
    assert.equal((await call('POST', `/v1/apps/${keeper.body.application.ref.id}/draft`, carol, { ...doc([widget]), title: 'Kept module' }, head('keeper-edit', 1))).status, 201);
    const late = await call('POST', '/v1/apps', carol, doc([widget]), head('app-late'));
    assert.deepEqual([late.status, late.body.message], [409, 'This Function is deprecated. Choose another Function.']);
    const kept = await call('POST', `/v1/apps/${keeper.body.application.ref.id}/widgets/calc:read`, carol, { version: 'draft', cursor: null, limit: 20, resultId: null, state: {} });
    assert.deepEqual([kept.status, kept.body.deprecated], [200, true]);
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});
