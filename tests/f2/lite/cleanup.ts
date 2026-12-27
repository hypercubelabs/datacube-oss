// F2 NOVOS schema cleaning: F1 cleaning only knows foundation, data and operation. Here come the lines of test tenants (f1gate prefix-) in
// transformation, ontology, actions, applications and tess, with the triggers off, before the cleaning of F1 erases the tenants. Never plays only-up table.
import { gateTenants, tenantPrefix } from '../../f1/support/database.ts';
import type { Tools } from '../../f1/support/world.ts';

const schemas = ['transformacao', 'ontologia', 'acoes', 'aplicacoes', 'aplicacoes_dashboards', 'tess'];

export async function cleanupF2(t: Tools): Promise<number> {
  const tenants = await gateTenants(t.db.admin);
  if (tenants.length === 0) return 0;
  if (tenants.some(tenant => !tenant.startsWith(tenantPrefix))) throw new RangeError('only gate test tenants can be deleted');
  const { rows } = await t.db.admin.query<{ table_schema: string; table_name: string }>(
    `SELECT c.table_schema, c.table_name FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name
      WHERE c.column_name = 'tenant_id' AND c.table_schema = ANY($1::text[]) AND x.table_type = 'BASE TABLE' ORDER BY 1, 2`, [schemas]);
  let removed = 0;
  const client = await t.db.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    for (const { table_schema, table_name } of rows) {
      if (!/^[a-z_]+$/.test(table_schema) || !/^[a-z_0-9]+$/.test(table_name)) continue;
      removed += (await client.query(`DELETE FROM ${table_schema}.${table_name} WHERE tenant_id = ANY($1::text[])`, [tenants])).rowCount ?? 0;
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  return removed;
}
