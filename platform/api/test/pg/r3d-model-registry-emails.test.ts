// DAT-272 (SET-26) "MLflow model registry email notifications": with the workspace option on (default), the new version registered
// by another person queues a e-mail to the model owner by the e-mail (SMTP) destination that the logger can use. Off, or when who
// The test goes to the queue (the delivery that the worker sends through the output gateway); Disposable PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { grantMembership, createIdentityService } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import { registerArtifact, contentDigest } from '@datacube/runs';
import { operationsFor } from '@datacube/policy';
import { manifestFor, refOf } from '../../../runs/src/testing.ts';
import { buildWorld, A, WS, human, ctx } from '../../../catalog/test/pg/world.ts';
import { buildApp } from '../../src/app.ts';
import type { ApiContext } from '../../src/module.ts';
import registeredModels from '../../src/modules/registered-models.ts';

test('SET-26: New version of someone else warns the owner by e-mail; Off option and the owner does not warn itself', async () => {
  const previous = process.env.DATACUBE_NOTIFICATION_BASE_URL;
  process.env.DATACUBE_NOTIFICATION_BASE_URL = 'https://datacube.example.invalid/';
  const w = await buildWorld(), idp = await TestIdp.start(), errors: unknown[] = [];
  const context: ApiContext = { readiness: [], db: w.app, security: { catalog: w.catalog, search: w.search, policy: { versionKey: w.policyKey }, identity: createIdentityService({ config: idp.config() }) } };
  const api = buildApp({ context, modules: [registeredModels], onError: e => errors.push(e) });
  try {
    const admin = human('admin', A, ['admins']);
    await w.run(A, async s => {
      for (const sub of ['ana', 'bia']) await grantMembership(s, { actor: human('system-installer').principal, requestId: 'member' }, { workspaceId: WS, subjectId: sub, subjectKind: 'human', groups: [] });
      await ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: human('ana').principal, requestId: 'home' });
    });
    for (const sub of ['ana', 'bia']) await w.testDb.admin.query('INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id) VALUES($1,$2,$3,$4)', [A, `${sub}@example.invalid`, sub, sub]);
    // e-mail destination that the ana can use (Can use). SMTP secret is in the vault; the queue only keeps the reference.
    const destination = randomUUID();
    await w.testDb.admin.query("INSERT INTO acoes.notification_destinations(tenant_id,workspace_id,destination_id,name,type,secret_ref,owner_subject_id) VALUES($1,$2,$3,'SMTP','email',$4,'admin')",
      [A, WS, destination, JSON.stringify({ tenantId: A, workspaceId: WS, kind: 'secret', id: `notification.${destination}`, version: '1' })]);
    await w.rule(A, { policyId: 'ana-mail', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'notification_destination', id: destination }, operations: operationsFor('notification_destination', 'run') });

    // Local account: the token brings iat and auth_time (the identity refuses token from local account without them).
    const token = await idp.token({ sub: 'ana', tenant: A, workspace: WS, scope: 'datacube.read', issuedAt: -5, claims: { auth_time: Math.floor(Date.now() / 1000) - 5 } });
    let keys = 0;
    const call = (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
      api.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'idempotency-key': `set26-${++keys}`, ...headers }, ...(payload ? { payload } : {}) });
    // DAT-248 (E6-23): the model lives in Catalog; the ana writes in the Schema lab.ml.
    for (const kind of ['catalog', 'schema']) await w.rule(A, { policyId: 'admin-' + kind, subject: { kind: 'group', id: 'admins' }, resource: { kind }, operations: ['create', 'read', 'write', 'delete', 'use_catalog', 'use_schema', 'create_schema'] });
    await w.run(A, async s => { unwrap(await w.catalog.createCatalog(s, admin, { name: 'lab' }, 'catalog', ctx)); unwrap(await w.catalog.createSchema(s, admin, 'lab', { name: 'ml' }, 'schema-ml', ctx)); });
    await w.rule(A, { policyId: 'ana-catalog', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'catalog', id: 'lab' }, operations: ['use_catalog'] });
    await w.rule(A, { policyId: 'ana-schema', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'schema', id: 'lab.ml' }, operations: ['read', 'write', 'use_schema'] });
    const created = await call('POST', '/v1/registered-models', { registry: 'catalog', name: 'lab.ml.vazao' });
    assert.equal(created.statusCode, 201, created.body);
    const id = created.json().ref.id as string, path = `/v1/registered-models/${id}`;
    // The version points to a published model artifact that the ana reads.
    const source = await w.asset(A, 'pipeline', 'treino');
    await w.rule(A, { policyId: 'ana-source', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'pipeline', id: source.ref.id }, operations: ['read'] });
    const bytes = 'example model bytes', hash = contentDigest(bytes), artifact = refOf(A, WS, 'model', source.ref.id, '1');
    await w.run(A, s => registerArtifact(s, { actor: admin.principal, requestId: 'artifact' }, { manifest: manifestFor(artifact, 'model', hash), content: bytes }));
    const published = await w.run(A, async s => unwrap(await w.catalog.createVersion(s, admin, source.ref.id, { branch: 'main', parent: null, manifestDigest: hash, publish: true }, source.revision, 'publish-source', ctx)));
    const version = { source: published.ref, artifact };
    const revision = async () => (await call('GET', path)).json().model.revision as number;
    const register = async (key: string) => { const r = await call('POST', `${path}/versions`, version, { 'if-match': `"${await revision()}"`, 'idempotency-key': key }); assert.equal(r.statusCode, 201, r.body); return r.json().number as number; };
    const deliveries = async () => (await w.testDb.admin.query("SELECT source, state, created_by FROM acoes.notification_deliveries WHERE source->>'kind'='model' ORDER BY created_at")).rows as Array<{ source: { kind: string; id: string; runId: string; to: string[] }; state: string; created_by: string }>;

    // The model owner is the bia (other person); the ana registers version 1 and the bia receives the e-mail.
    await w.testDb.admin.query('UPDATE tess.registered_models SET owner_subject_id=$2 WHERE model_id=$1', [id, 'bia']);
    const first = await register('v1');
    assert.equal(first, 1);
    assert.deepEqual((await deliveries()).map(d => [d.source.id, d.source.runId, d.source.to, d.state, d.created_by]), [[id, '1', ['bia@example.invalid'], 'queued', 'ana']]);
    // Same order again doesn't send another e-mail.
    const replay = await call('POST', `${path}/versions`, version, { 'if-match': '"1"', 'idempotency-key': 'v1' });
    assert.equal(replay.statusCode, 201, replay.body);
    assert.equal((await deliveries()).length, 1);

    // Option off in workspace: version 2 enters, no e-mail exits.
    await w.testDb.admin.query(`INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits,trash_retention_days,creation_permissions,options,revision)
      VALUES($1,$2,$2,'UTC','{"timeoutSeconds":300,"maxRows":10000}',30,'{}','{"modelRegistryEmails":false}',2)`, [A, WS]);
    assert.equal(await register('v2'), 2);
    assert.equal((await deliveries()).length, 1, 'Off option: nothing in line');

    // Connected again, but the one who records it is the own owner: no one to warn.
    await w.testDb.admin.query(`UPDATE fundacao.workspace_settings SET options='{"modelRegistryEmails":true}' WHERE tenant_id=$1 AND workspace_id=$2`, [A, WS]);
    await w.testDb.admin.query('UPDATE tess.registered_models SET owner_subject_id=$2 WHERE model_id=$1', [id, 'ana']);
    assert.equal(await register('v3'), 3);
    assert.equal((await deliveries()).length, 1, 'the owner you register does not receive e-mail from yourself');

    // DAT-248 (SET-05): the bia has turned off "New model versions" in Settings › User › Notifications; the version enters and nothing leaves. By reconnecting, e-mail returns.
    await w.testDb.admin.query('UPDATE tess.registered_models SET owner_subject_id=$2 WHERE model_id=$1', [id, 'bia']);
    await w.testDb.admin.query(`INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,notifications) VALUES($1,$2,'bia','system','en','UTC','locale','{"dashboardSubscriptions":true,"modelVersions":false}')`, [A, WS]);
    assert.equal(await register('v3b'), 4);
    assert.equal((await deliveries()).length, 1, 'owner preference off: nothing in line');
    await w.testDb.admin.query(`UPDATE fundacao.preferences SET notifications='{"dashboardSubscriptions":false,"modelVersions":true}' WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id='bia'`, [A, WS]);
    assert.equal(await register('v3c'), 5);
    assert.equal((await deliveries()).length, 2, 'only modelVersions matters for this warning');

    // Without e-mail destination that anyone who registers can use, the version enters in the same way and nothing is lined up.
    await w.testDb.admin.query('UPDATE tess.registered_models SET owner_subject_id=$2 WHERE model_id=$1', [id, 'bia']);
    await w.testDb.admin.query('UPDATE acoes.notification_destinations SET deleted_at=clock_timestamp() WHERE destination_id=$1', [destination]);
    assert.equal(await register('v4'), 6);
    assert.equal((await deliveries()).length, 2);
    assert.deepEqual(errors, []);
  } finally {
    await api.close(); await idp.stop(); await w.close();
    if (previous === undefined) delete process.env.DATACUBE_NOTIFICATION_BASE_URL; else process.env.DATACUBE_NOTIFICATION_BASE_URL = previous;
  }
});
