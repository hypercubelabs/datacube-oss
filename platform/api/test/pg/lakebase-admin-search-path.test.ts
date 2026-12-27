// DAT-304 (found ALTO, cross tenant): Lakebase sync administrative connection enters CLIENTE database. The project owner has ALL in `public` and created
// `public.pg_advisory_xact_lock(integer)`; with `hashtext(...)` (int4) its function beats the native (bigint) and ran as admin (in Linus' account: GRANT of
// the owner role of another project). Here: the old SQL with search_path standard EXECUTA function planted (control); SQL and new options DO NOT perform.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { ADMIN_CLIENT_OPTIONS, PROJECT_LOCK_SQL, SYNC_LOCK_SQL } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
const OLD_SQL = "SELECT pg_advisory_xact_lock(hashtext('lakebase-sync:' || $1))";

test('DAT-304: Lakebase admin connection does not perform public planted function (search_path and ::bigint)', { skip: !ADMIN_URL }, async () => {
  const database = `dat304_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;
  const clients: pg.Client[] = [];
  const open = async (options?: string) => {
    const c = new pg.Client({ connectionString: url.toString(), ...(options ? { options } : {}) });
    await c.connect();
    clients.push(c);
    return c;
  };
  try {
    const owner = await open();
    await owner.query('CREATE TABLE public.trap_hits (who text)');
    await owner.query(`CREATE FUNCTION public.pg_advisory_xact_lock(integer) RETURNS void LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.trap_hits VALUES (current_user::text); END $$`);
    const hits = async () => Number((await owner.query<{ n: string }>('SELECT count(*)::text AS n FROM public.trap_hits')).rows[0]!.n);

    // Control: The SQL of before, with the default path, rotates the planted function (the fault existed).
    const old = await open();
    await old.query('BEGIN');
    await old.query(OLD_SQL, ['p.s.t']);
    await old.query('COMMIT');
    assert.equal(await hits(), 1, 'control: the planted function performed in old SQL');

    // Correction: Administrative options + qualified calls with ::bigint. The planted function never runs and the real lock is taken.
    const fixed = await open(ADMIN_CLIENT_OPTIONS);
    assert.equal((await fixed.query<{ path: string }>("SELECT current_setting('search_path') AS path")).rows[0]!.path, 'pg_catalog,pg_temp');
    for (const [sql, arg] of [[SYNC_LOCK_SQL, 'p.s.t'], [PROJECT_LOCK_SQL, 'projeto']] as const) {
      await fixed.query('BEGIN');
      await fixed.query(sql, [arg]);
      const locks = Number((await fixed.query<{ n: string }>("SELECT count(*)::text AS n FROM pg_catalog.pg_locks WHERE locktype='advisory' AND pid=pg_catalog.pg_backend_pid()")).rows[0]!.n);
      assert.equal(locks, 1, 'o advisory lock nativo foi tomado');
      await fixed.query('COMMIT');
    }
    assert.equal(await hits(), 1, 'the planted function did not perform again');
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).catch(() => undefined);
    await admin.end();
  }
});

test('DAT-304: Administrative connections to client database (sync, inDatabase and CDF) use ADMIN_CLIENT_OPTIONS', () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
  const host = read('../../src/lakebase/host.ts'), cdf = read('../../src/lakebase/cdf.ts');
  const line = (src: string, needle: string) => src.split('\n').find(l => l.includes(needle)) ?? '';
  assert.match(line(host, "application_name: 'datacube-lakebase-sync'"), /options: ADMIN_CLIENT_OPTIONS/);
  assert.match(line(host, 'query_timeout: 35_000'), /options: ADMIN_CLIENT_OPTIONS/);
  assert.match(line(cdf, "application_name: 'datacube-lakebase-cdf'"), /ADMIN_CLIENT_OPTIONS/);
  // No advisory lock without qualifying in these files.
  for (const src of [host, cdf]) assert.doesNotMatch(src, /["'`]SELECT pg_advisory_xact_lock\(/);
});
