// Database runtime update path (DAT-248, slice 6): an installation with registered database-python@2 (old digest) runs the
// `runtime-register` of the new revision (distribution/cli/datacube.ps1 `up`: runtime-init copies the wheels to volume worker_database_v3 and
// runtime-register performs workers/dispatcher/src/install.ts, which calls prepareDatabaseRuntimeUpgrade and records the artifact @3). Proof: @3 enters,
// @2 remains registered with the old digest, the classical connections run at @3 (nothing breaks) and with run active at @2 from another digest,
// the update is refused until run is finished. Repeating the record is idempotent.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { buildWorld, A, WS, identityOf } from '../../../runs/test/pg/world.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../runs/src/testing.ts';
import { createSnapshotCommitPublisher, databaseRuntimeRef, databaseRuntimeVersion, getArtifact, registerArtifact, registerEngine, registerComputePool, selectRun } from '../../../runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../secrets/src/index.ts';
import { createCatalogService, unwrap } from '../../../catalog/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { StorageGateway, PolarisSnapshotPublisher, commitPortsOf } from '../../../storage/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { prepareDatabaseRuntimeUpgrade } from '../../../../workers/dispatcher/src/database-runtime.ts';
import { createDatabaseService } from '../../src/database-service.ts';

const key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const ana = identityOf(A, 'ana'), ctx = { requestId: 'runtime-upgrade' };
const OLD_DIGEST = `sha256:${'2'.repeat(64)}`;
const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, database: ReturnType<typeof createDatabaseService>;
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>) => world.app.withTenant(A, fn);
const admin = adminContext(A, WS);

before(async () => {
  backend = await fakeBackend();
  const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
  const catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current, publisher: new PolarisSnapshotPublisher({ s3: backend.s3, polaris: backend.polaris }) });
  const ports = commitPortsOf({ gateway, polaris: backend.polaris }, catalog);
  world = await buildWorld({ clock, policyKey, secrets, outputs: ports.outputs, publisher: createSnapshotCommitPublisher(ports.publication) });
  database = createDatabaseService({ catalog, runs: world.runs, policy, now: () => clock.current, destinations: [], enabled: true, secrets });
  await call(async s => {
    await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
    // Existing installation: engine and runtime @2 with the digest ANTIGO (the previous image), as it was after the 5th slice.
    await registerEngine(s, admin, WS, { ...adapter.engine, runtimeDigest: OLD_DIGEST });
    await registerComputePool(s, admin, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: poolCeiling });
    await registerArtifact(s, admin, { manifest: manifestFor(refOf(A, WS, 'runtime', 'database-python', '2'), 'runtime', OLD_DIGEST) });
    for (const [kind, ops] of [['connector', ['create']], ['pipeline', ['execute']], ['secret', ['use']], ['compute_pool', ['read', 'execute']]] as const)
      await publishPolicy(s, admin, { policyId: `upgrade-${kind}`, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: [...ops] });
    await catalog.ensureDefaultNamespaces(s, WS, { principal: admin.actor, requestId: ctx.requestId });
  });
});
after(async () => { await world?.close(); await backend?.close(); });

test('before the update the admission uses @2; with run active at @2 and new digest on the engine, @3 log is refused until run is over', async () => {
  assert.equal(databaseRuntimeVersion, '3');
  assert.equal((await call(s => databaseRuntimeRef(s, WS))).version, '2', 'old installation: the registered engine digest revision');
  const connection = await call(async s => unwrap(await database.create(s, ana, { name: 'Vendas', driver: 'postgresql', host: '8.8.8.8', port: 5432, database: 'sales', username: 'reader', password: `p-${randomUUID()}` }, 'create-pg', ctx)));
  const op = await call(async s => unwrap(await database.submit(s, ana, connection.ref.id, 'test', {}, 'test-before', 1, ctx)));
  assert.equal((await call(s => selectRun(s, WS, op.run.id)))?.spec.runtime.version, '2');
  // `up` builds the new image and the log updates the engine with the new digest; while the run at @2 is alive, @3 does not enter.
  await call(s => registerEngine(s, admin, WS, adapter.engine));
  await assert.rejects(call(s => prepareDatabaseRuntimeUpgrade(s, A, WS, adapter.engine.runtimeDigest)), /Conclua os runs do runtime database-python@2 antes de instalar a versão 3/);
  // Run @2 ends (canceled) and update can follow.
  await call(s => s.query("UPDATE fundacao.runs SET state='canceled', finished_at=now() WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3", [A, WS, op.run.id]));
});

test('runtime-register of the new revision: @3 registered, @2 preserved with the old digest, classical connections follow (now at @3); repeat is idempotent', async () => {
  const first = await call(s => prepareDatabaseRuntimeUpgrade(s, A, WS, adapter.engine.runtimeDigest));
  assert.deepEqual(first, { version: '3', registered: false });
  await call(s => registerArtifact(s, admin, { manifest: manifestFor(refOf(A, WS, 'runtime', 'database-python', '3'), 'runtime', adapter.engine.runtimeDigest) }));
  assert.deepEqual(await call(s => prepareDatabaseRuntimeUpgrade(s, A, WS, adapter.engine.runtimeDigest)), { version: '3', registered: true }, 'second up: nothing to do');
  assert.equal((await call(s => getArtifact(s, WS, 'runtime', 'database-python', '2')))?.manifest.digest, OLD_DIGEST, '@2 remains registered for receipts');
  assert.equal((await call(s => getArtifact(s, WS, 'runtime', 'database-python', '3')))?.manifest.digest, adapter.engine.runtimeDigest);
  assert.equal((await call(s => databaseRuntimeRef(s, WS))).version, '3');
  // Classic connection created before the update: the next test runs at @3 without touching the connection.
  const listed = await call(s => database.list(s, ana, {}, ctx));
  const connection = listed.items[0]!;
  const op = await call(async s => unwrap(await database.submit(s, ana, connection.ref.id, 'test', {}, 'test-after', connection.revision, ctx)));
  assert.equal((await call(s => selectRun(s, WS, op.run.id)))?.spec.runtime.version, '3');
  // Different digest in a already registered revision is installer error, never silent overwrite.
  await assert.rejects(call(s => prepareDatabaseRuntimeUpgrade(s, A, WS, `sha256:${'9'.repeat(64)}`)), /diverge do digest aprovado/);
});
