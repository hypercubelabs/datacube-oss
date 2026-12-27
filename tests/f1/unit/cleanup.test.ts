// The gate cleaning never erases from only-upmost table. The exclusion ledger (fundacao.deletion_ledger) is exported byte a byte to the installation ledger volume, which
// only grows: if a gate dies, a real backup export the lines of the f1gate-* tenants and the next wipe them from the database, the file ceases to be prefixed from the database
// and all backup is refused. Here the SQL that the cleaning emits is captured (no database): no DELETE/UPDATE/TRUNCATE reaches the ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendOnlyTables, deleteTenants, tenantPrefix } from '../support/database.ts';

interface Recorded {
  sql: string;
  params: unknown[] | undefined;
}

/** A lie Pool: information_schema returns the tables with tenant_id (including ledger) and the other queries are noted. */
function fakeAdmin(tables: string[]) {
  const recorded: Recorded[] = [];
  const client = {
    async query(sql: string, params?: unknown[]) {
      recorded.push({ sql, params });
      return { rows: [], rowCount: /^DELETE/.test(sql) ? 2 : 0 };
    },
    release() {},
  };
  const admin = {
    async query(sql: string) {
      assert.match(sql, /information_schema/);
      return { rows: tables.map(name => ({ table_schema: name.split('.')[0]!, table_name: name.split('.')[1]! })) };
    },
    async connect() { return client; },
  };
  return { admin: admin as never, recorded };
}

const tables = ['fundacao.assets', 'fundacao.deletion_ledger', 'fundacao.memberships', 'fundacao.runs', 'dados.datasets', 'operacao.restore_plans'];

test('cleaning test tenants deletes tables with tenant_id, minus the exclusion ledger (só-acrescimo)', async () => {
  const { admin, recorded } = fakeAdmin(tables);
  const removed = await deleteTenants(admin, [`${tenantPrefix}a-abc123`, `${tenantPrefix}b-abc123`]);
  const deletes = recorded.filter(entry => /^DELETE/.test(entry.sql)).map(entry => /^DELETE FROM (\S+)/.exec(entry.sql)![1]);
  assert.deepEqual(deletes, ['fundacao.assets', 'fundacao.memberships', 'fundacao.runs', 'dados.datasets', 'operacao.restore_plans']);
  assert.equal(removed, 2 * deletes.length);
  // No writing instruction touches the ledger, or otherwise.
  for (const entry of recorded) assert.doesNotMatch(entry.sql, /deletion_ledger/, entry.sql);
  assert.ok(appendOnlyTables.has('fundacao.deletion_ledger'));
  // All in a transaction with the triggers off, like before.
  assert.equal(recorded[0]!.sql, 'BEGIN');
  assert.match(recorded[1]!.sql, /session_replication_role = replica/);
  assert.equal(recorded.at(-1)!.sql, 'COMMIT');
});

test('cleaning tenant refuses that is not from the gate and does nothing without tenants', async () => {
  const { admin, recorded } = fakeAdmin(tables);
  await assert.rejects(deleteTenants(admin, ['cliente-real']), /só tenants de teste do portão/);
  assert.equal(await deleteTenants(admin, []), 0);
  assert.equal(recorded.length, 0);
});
