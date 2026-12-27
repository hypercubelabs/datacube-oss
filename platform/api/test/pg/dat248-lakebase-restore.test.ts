// DAT-248 (CMP-05): Time restoration (PITR) of the Datacube Database in API, against a real Postgres and with simulated job transport (the engine runs
// on sidecar; the motor test is in the distribution tests and in the disposable PostgreSQL test). Copper: window, `at` validation
// (format, future, out of window, nonexistent parent in the instant), Can use 403, state CREATING and 202, new and empty destination database, job with
// the right names, reconciliation ok and failure (message), DELETE of FAILED and CREATING, 10 limit and the load role without any leftovers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { lakebaseHost, RESTORE_LOADER_ROLE } from '../../src/lakebase/host.ts';
import { sweepRestores } from '../../src/lakebase/restore.ts';
import type { LakebaseRestoreJobs, RestoreJob, RestoreResult, RestoreWindow } from '../../src/lakebase/restore-jobs.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('Datacube Database: Time restoration (DAT-248, CMP-05)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  // Simulated transport: guard the jobs, returns the result that the test sets and notes what was collected.
  let window: RestoreWindow | null = null;
  const jobs = new Map<string, RestoreJob>(), results = new Map<string, RestoreResult>(), removed: string[] = [];
  const fake: LakebaseRestoreJobs = {
    window: async () => window,
    submit: async job => { jobs.set(job.jobId, job); },
    result: async id => results.get(id) ?? null,
    remove: async id => { removed.push(id); jobs.delete(id); results.delete(id); },
  };
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host, lakebaseRestore: fake };
  const w = await dat100World(extra);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const physicals: string[] = [];
  try {
    // The load role comes from the Datacube Database bootstrap; here the test PostgreSQL wins it.
    await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${RESTORE_LOADER_ROLE}') THEN CREATE ROLE ${RESTORE_LOADER_ROLE} NOLOGIN; END IF; END $$`);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    let n = 0;
    const key = (what: string) => `rs-${what}-${++n}`;
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'rs-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': key('project') });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json();
    const physical = project.connection.database as string;
    physicals.push(physical);
    const base = `/v1/lakebase/projects/${project.id}`;
    type Branch = { id: string; name: string; parent: string | null; database: string; revision: number; state: string; message: string | null; origin: string | null; compute: { state: string } };
    const revision = async () => (await w.call('GET', base, undefined, 'ana')).json().revision as number;
    const branches = async () => (await w.call('GET', `${base}/branches`, undefined, 'ana')).json().items as Branch[];
    const get = async (id: string) => w.call('GET', `${base}/branches/${id}`, undefined, 'ana');
    const restore = async (name: string, at: string | undefined, parent = 'production', user = 'ana') =>
      w.call('POST', `${base}/branches`, { name, parent, ...(at === undefined ? {} : { at }) }, user, { 'if-match': `"${await revision()}"`, 'idempotency-key': key('restore') });
    const databases = async (prefix: string) => (await admin.query<{ datname: string }>('SELECT datname FROM pg_database WHERE starts_with(datname, $1) ORDER BY 1', [prefix])).rows.map(x => x.datname);
    const loaderMembers = async () => (await admin.query('SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles l ON l.oid = m.member WHERE l.rolname = $1 AND r.rolname = $2', [RESTORE_LOADER_ROLE, `${physical}_owner`])).rowCount;

    await sleep(400); // production only exists from the creation of the project
    const instant = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
    const at = instant(-100);
    const open = (): RestoreWindow => ({ restorableFrom: instant(-3600_000), restorableTo: instant(3600_000), retentionDays: 7 });

    // Window: without the sidecar publishing, null moments; with it, the values of window.json.
    r = await w.call('GET', `${base}/restore-window`, undefined, 'ana');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { restorableFrom: null, restorableTo: null, retentionDays: 7 });
    window = open();
    r = await w.call('GET', `${base}/restore-window`, undefined, 'ana');
    assert.deepEqual(r.json(), window);
    assert.equal((await w.call('GET', `${base}/restore-window`, undefined, 'bob')).statusCode, 404, 'no access = 404');

    // Can use reads the window but does not restore (403); without anything changes (201, copy).
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    assert.equal((await w.call('GET', `${base}/restore-window`, undefined, 'bob')).statusCode, 200);
    assert.equal((await restore('por-bob', at, 'production', 'bob')).statusCode, 403, 'Can use does not restore');
    r = await restore('copia', undefined);
    assert.equal(r.statusCode, 201, r.body);
    assert.equal(r.json().state, 'ACTIVE'); assert.equal(r.json().origin, null);
    const copy = r.json() as Branch;

    // Validation of at.
    r = await restore('ruim', '2026-11-08T12:00:00-03:00');
    assert.equal(r.statusCode, 400, r.body);
    assert.equal((await restore('ruim', 'ontem')).statusCode, 400);
    r = await restore('futuro', instant(60_000));
    assert.equal(r.statusCode, 400, r.body); assert.match(r.json().message, /in the future/);
    r = await restore('antes', new Date(Date.parse(window.restorableFrom!) - 1000).toISOString());
    assert.equal(r.statusCode, 400, r.body); assert.match(r.json().message, /before the start of the restore window/);
    window = { ...open(), restorableTo: instant(-5000) };
    r = await restore('alem', at);
    assert.equal(r.statusCode, 400, r.body); assert.match(r.json().message, /not archived yet; the latest restorable instant/);
    window = { restorableFrom: null, restorableTo: null, retentionDays: 7 };
    r = await restore('sem-historico', at);
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /no restorable history yet/);
    window = null;
    r = await restore('sem-sidecar', at);
    assert.equal(r.statusCode, 503, r.body);
    window = open();
    // Parent who did not yet exist at the moment: 409 with the clear message.
    window = { ...open(), restorableFrom: instant(-4 * 3600_000) };
    r = await restore('anterior-ao-pai', instant(-3600_000), 'copia');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /did not exist at that instant/);
    r = await restore('anterior-ao-projeto', instant(-3600_000));
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /branch "production" did not exist/);
    assert.equal((await restore('sem-pai', at, 'nao-existe')).statusCode, 404);
    assert.equal(jobs.size, 0, 'no refusal generated job');
    window = open();

    // Success: 202, CREATING, origin, new and empty seat, job with project names, load role connected to the owner only until the end.
    const dbsBefore = await databases(`${physical}_b_`);
    r = await restore('no-tempo', at);
    assert.equal(r.statusCode, 202, r.body);
    const created = r.json() as Branch;
    assert.equal(created.state, 'CREATING'); assert.equal(created.origin, `restore@${at}`); assert.equal(created.parent, 'production'); assert.equal(created.message, null);
    assert.match(r.headers.location as string, new RegExp(`/branches/${created.id}$`));
    const job = jobs.get(created.id)!;
    assert.deepEqual(job, { jobId: created.id, source: physical, target: created.database, owner: `${physical}_owner`, at });
    assert.ok(!dbsBefore.includes(created.database) && (await databases(`${physical}_b_`)).includes(created.database), 'new bank');
    const probe = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/?]*(\?|$)/, `/${created.database}$1`) });
    await probe.connect();
    try { assert.equal((await probe.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'")).rows[0].n, 0, 'empty destination'); } finally { await probe.end(); }
    assert.equal(await loaderMembers(), 1, 'the load paper is an owner member during the job');
    // The common copy does not turn CREATING; reset/start/suspend/statements refuse while CREATING.
    assert.equal((await branches()).find(b => b.name === 'no-tempo')!.state, 'CREATING');
    r = await w.call('POST', `${base}/branches/${created.id}/reset`, {}, 'ana', { 'if-match': `"${created.revision}"`, 'idempotency-key': key('reset') });
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /still being restored from history/);
    r = await w.call('POST', `${base}/statements`, { sql: 'SELECT 1', branch: 'no-tempo' }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key('sql') });
    assert.equal(r.statusCode, 409, r.body);
    r = await restore('filho-do-criando', at, 'no-tempo');
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /still being restored/);

    // Reconciliation ok: the engine result arrives, the GET of the branch turns ACTIVE, the job is collected and the load role comes out of the owner.
    results.set(created.id, { state: 'ok', message: 'restaurado' });
    r = await get(created.id);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().state, 'ACTIVE'); assert.equal(r.json().message, null); assert.equal(r.json().origin, `restore@${at}`); assert.ok(r.json().revision > created.revision);
    assert.ok(removed.includes(created.id)); assert.equal(await loaderMembers(), 0, 'load paper out of the owner');
    r = await w.call('POST', `${base}/statements`, { sql: 'SELECT 1 AS um', branch: 'no-tempo' }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key('sql') });
    assert.equal(r.statusCode, 200, r.body);

    // Failure reconciliation: FAILED with message, deleted database, DELETE allowed; the list also reconciles.
    r = await restore('vai-falhar', at);
    assert.equal(r.statusCode, 202, r.body);
    const failing = r.json() as Branch;
    results.set(failing.id, { state: 'failed', message: 'o WAL arquivado tem uma lacuna: falta o segmento 000000010000000000000004' });
    const listed = (await branches()).find(b => b.id === failing.id)!;
    assert.equal(listed.state, 'FAILED'); assert.match(listed.message!, /lacuna/);
    assert.ok(!(await databases(`${physical}_b_`)).includes(failing.database), 'FAILED database deleted');
    assert.equal((await w.call('POST', `${base}/statements`, { sql: 'SELECT 1', branch: 'vai-falhar' }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key('sql') })).statusCode, 409);
    r = await w.call('DELETE', `${base}/branches/${failing.id}`, undefined, 'ana', { 'if-match': `"${listed.revision}"` });
    assert.equal(r.statusCode, 204, r.body);
    assert.equal((await get(failing.id)).statusCode, 404);

    // DELETE from a branch still CREATING: remove the job from the queue, delete the database and leave the load role unbound.
    r = await restore('apagado-criando', at);
    assert.equal(r.statusCode, 202, r.body);
    const doomed = r.json() as Branch;
    assert.ok(jobs.has(doomed.id));
    r = await w.call('DELETE', `${base}/branches/${doomed.id}`, undefined, 'ana', { 'if-match': `"${doomed.revision}"` });
    assert.equal(r.statusCode, 204, r.body);
    assert.ok(!jobs.has(doomed.id) && !(await databases(`${physical}_b_`)).includes(doomed.database));
    assert.equal(await loaderMembers(), 0);

    // Two restorations in line: finishing one does not remove the bond of the other; the last to finish closes everything.
    const first = (await restore('fila-1', at)).json() as Branch, second = (await restore('fila-2', at)).json() as Branch;
    assert.equal(first.state, 'CREATING'); assert.equal(second.state, 'CREATING');
    results.set(first.id, { state: 'ok', message: 'restaurado' });
    assert.equal((await get(first.id)).json().state, 'ACTIVE');
    assert.equal(await loaderMembers(), 1, 'the second still needs the bond');
    results.set(second.id, { state: 'ok', message: 'restaurado' });
    assert.equal((await get(second.id)).json().state, 'ACTIVE');
    assert.equal(await loaderMembers(), 0);

    // Delete one CREATING restore with another in the queue: the load role link continues and the other ends ACTIVE.
    const gone = (await restore('fila-apagada', at)).json() as Branch, stays = (await restore('fila-fica', at)).json() as Branch;
    assert.equal(await loaderMembers(), 1);
    r = await w.call('DELETE', `${base}/branches/${gone.id}`, undefined, 'ana', { 'if-match': `"${gone.revision}"` });
    assert.equal(r.statusCode, 204, r.body);
    assert.equal(await loaderMembers(), 1, 'the other restoration still needs the bond');
    results.set(stays.id, { state: 'ok', message: 'restaurado' });
    assert.equal((await get(stays.id)).json().state, 'ACTIVE');
    assert.equal(await loaderMembers(), 0);
    // Scheduler security network: link remaining in project without pending restoration is taken out.
    await host.createRestoreTarget(physical, `${physical}_b_${'a'.repeat(12)}`);
    await host.dropBranch(physical, `${physical}_b_${'a'.repeat(12)}`);
    assert.equal(await loaderMembers(), 1, 'sobra simulada');
    await w.app.withTenant(A, s => sweepRestores(s, host, fake));
    assert.equal(await loaderMembers(), 0, 'scan closed the link');

    // Limit of 10 in total: the restorare also counts (including CREATING).
    const present = (await branches()).length - 1;
    for (let k = present; k < 10; k++) assert.equal((await restore(`teto-${k}`, at)).statusCode, 202, `teto-${k}`);
    r = await restore('teto-extra', at);
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /limit of 10 branches/);
    r = await w.call('POST', `${base}/branches`, { name: 'teto-copia', parent: 'production' }, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key('copy') });
    assert.equal(r.statusCode, 409, r.body);
  } finally {
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
    await admin.end();
  }
});
