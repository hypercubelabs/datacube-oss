// DAT-92: Limits and Expiration of the cache index over actual PostgreSQL.
// They are index/quotas tests; the calculation and API have separate DuckDB proof.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { A, WS, buildWorld } from './world.ts';
import type { QueriesWorld } from './world.ts';
import { activateCacheCandidate, findCacheCandidate, pruneQueryCache, registerCacheCandidate } from '../../src/cache.ts';

let world: QueriesWorld;
const query = { tenantId: A, workspaceId: WS, kind: 'query', id: 'cache-bounds', version: '1' };
const MiB = 1024 * 1024;
before(async () => { world = await buildWorld(); });
after(async () => { await world.close(); });
beforeEach(async () => { await world.app.withTenant(A, s => s.query('DELETE FROM transformacao.query_result_cache WHERE workspace_id=$1', [WS])); });

test('TTL never exceeds 24 h and does not accept origin with less than 30 seconds remaining', async () => {
  const now = world.clock.current;
  const fingerprint = digest('ttl-origin');
  await world.app.withTenant(A, async s => {
    await registerCacheCandidate(s, WS, fingerprint, query, 'origin-ttl', now);
    await activateCacheCandidate(s, WS, 'origin-ttl', digest('output'), 12, new Date(now.getTime() + 48 * 3600000).toISOString(), now);
    const ready = await findCacheCandidate(s, WS, fingerprint, now);
    assert.ok(ready);
    assert.equal(Date.parse(ready.expiresAt), now.getTime() + 24 * 3600000);
    assert.equal(await findCacheCandidate(s, WS, fingerprint, new Date(now.getTime() + 24 * 3600000 - 20000)), null);
    await registerCacheCandidate(s, WS, fingerprint, query, 'origin-renewed', new Date(now.getTime() + 24 * 3600000));
    const rows = (await s.query<{ run_id: string; state: string }>('SELECT run_id,state FROM transformacao.query_result_cache WHERE workspace_id=$1 AND fingerprint=$2', [WS, fingerprint])).rows;
    assert.deepEqual(rows, [{ run_id: 'origin-renewed', state: 'pending' }]);
  });
});

test('pending candidate can be replaced; large entry is not available', async () => {
  const now = world.clock.current;
  const fingerprint = digest('pending');
  await world.app.withTenant(A, async s => {
    await registerCacheCandidate(s, WS, fingerprint, query, 'failed-computation', now);
    await registerCacheCandidate(s, WS, fingerprint, query, 'next-computation', new Date(now.getTime() + 1000));
    await activateCacheCandidate(s, WS, 'next-computation', digest('oversized'), 100 * MiB + 1, new Date(now.getTime() + 3600000).toISOString(), now);
    assert.equal(await findCacheCandidate(s, WS, fingerprint, now), null);
    assert.equal((await s.query('SELECT run_id FROM transformacao.query_result_cache WHERE fingerprint=$1', [fingerprint])).rows[0]!.run_id, 'next-computation');
  });
});

test('quota limits ready bytes and 1000 entries without booking 100 MiB per hanging', async () => {
  const now = world.clock.current;
  await world.app.withTenant(A, async s => {
    for (let index = 0; index < 2; index++) {
      const at = new Date(now.getTime() + index);
      await registerCacheCandidate(s, WS, digest(`ready-${index}`), query, `origin-${index}`, at);
      await activateCacheCandidate(s, WS, `origin-${index}`, digest('output'), 64 * MiB, new Date(now.getTime() + 3600000).toISOString(), at);
    }
    const bytes = (await s.query('SELECT sum(output_bytes)::text AS bytes FROM transformacao.query_result_cache WHERE state=\'ready\' AND workspace_id=$1', [WS])).rows[0]!.bytes;
    assert.equal(Number(bytes), 64 * MiB);
    await registerCacheCandidate(s, WS, digest('one-pending'), query, 'pending-small', new Date(now.getTime() + 10));
    assert.equal((await s.query('SELECT count(*)::int AS n FROM transformacao.query_result_cache WHERE state=\'ready\' AND workspace_id=$1', [WS])).rows[0]!.n, 1);
    // Fixture metadata, without allocating giant results or simulating Catalog data.
    await s.query(`INSERT INTO transformacao.query_result_cache (tenant_id,workspace_id,fingerprint,query_ref,run_id,origin_run_id,state,created_at)
      SELECT $1,$2,'sha256:'||lpad(to_hex(n),64,'0'),$3::jsonb,'pending-'||n,'pending-'||n,'pending',$4::timestamptz + n * interval '1 millisecond'
      FROM generate_series(100,1104) n`, [A, WS, JSON.stringify(query), now]);
    await pruneQueryCache(s, WS, new Date(now.getTime() + 2000));
    assert.equal((await s.query('SELECT count(*)::int AS n FROM transformacao.query_result_cache WHERE workspace_id=$1', [WS])).rows[0]!.n, 1000);
  });
});
