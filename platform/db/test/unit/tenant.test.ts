import test from 'node:test';
import assert from 'node:assert/strict';
import { TenantContextError, createDatabase } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';

// No PostgreSQL: context validation happens before any connection is requested.
test('withTenant refuses tenant or subject out of default without touching the database', async () => {
  const db = createDatabase({ host: '127.0.0.1', port: 1 });
  try {
    const hostile = ["x'; DROP TABLE fundacao.audit; --", '', ' tenant', 'a/b', '-inicio', 'a'.repeat(129), 'tenant\n2'];
    for (const tenant of hostile) {
      await assert.rejects(db.withTenant(tenant, async () => 1), (error: unknown) => error instanceof TenantContextError && !error.message.includes('DROP'), JSON.stringify(tenant));
    }
    await assert.rejects(db.withTenant('tenant-a', async () => 1, { subject: 'ana; --' }), TenantContextError);
    assert.equal(testPool(db).totalCount, 0);
  } finally {
    await db.close();
  }
});
