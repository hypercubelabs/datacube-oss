// DAT-248 / DAT-279 (CMP-05): editing lines of Datacube Database tables against a real Postgres. Insert, update and delete in a table with primary
// key; table without refused key; nonexistent line = 409 without recording; hostile value does not turn SQL; Can use without Can manage = 403;
// audit without line values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { lakebaseHost } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';

test('Datacube Database: edit table lines with primary key (DAT-248)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host };
  const w = await dat100World(extra);
  const physicals: string[] = [];
  try {
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'rows-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': 'rows-create' });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json();
    physicals.push(project.connection.database);
    const base = `/v1/lakebase/projects/${project.id}`;
    const match = () => ({ 'if-match': `"${project.revision}"` });
    let n = 0;
    const write = (table: string, body: unknown, user = 'ana', schema = 'public') =>
      w.call('POST', `${base}/tables/${encodeURIComponent(schema)}/${encodeURIComponent(table)}/rows`, body, user, { 'idempotency-key': `rows-${++n}` });
    const sql = async (text: string) => {
      const out = await w.call('POST', `${base}/statements`, { sql: text }, 'ana', { ...match(), 'idempotency-key': `rows-sql-${++n}` });
      assert.equal(out.statusCode, 200, out.body);
      return out.json().results.at(-1) as { rows: (string | null)[][] };
    };
    await sql("CREATE TABLE pedidos (id int PRIMARY KEY, nome text, total numeric, ativo boolean DEFAULT true, criado timestamptz); CREATE TABLE sem_chave (a int); CREATE TABLE composta (a int, b int, v text, PRIMARY KEY (a, b)); CREATE TABLE vitima (id int)");
    const rows = async () => (await sql('SELECT id, nome, total, ativo FROM pedidos ORDER BY id')).rows;

    // The catalogue gives you the primary key.
    r = await w.call('GET', `${base}/tables`, undefined, 'ana');
    assert.equal(r.statusCode, 200, r.body);
    const keys = Object.fromEntries(r.json().items.map((t: { name: string; primaryKey: string[] }) => [t.name, t.primaryKey]));
    assert.deepEqual([keys.pedidos, keys.sem_chave, keys.composta], [['id'], [], ['a', 'b']]);

    // Insert, update, delete: values like text, converted by column type; NULL explicit.
    r = await write('pedidos', { op: 'insert', values: { id: '1', nome: 'Ana', total: '10.50', criado: '2026-11-07T10:00:00Z' } });
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), { op: 'insert', rowCount: 1 });
    assert.equal((await write('pedidos', { op: 'insert', values: { id: '2', nome: null, total: '3' } })).statusCode, 200);
    assert.deepEqual(await rows(), [['1', 'Ana', '10.50', 't'], ['2', null, '3', 't']]);
    r = await write('pedidos', { op: 'update', key: { id: '1' }, values: { nome: 'Ana Maria', total: null, ativo: 'false' } });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(await rows(), [['1', 'Ana Maria', null, 'f'], ['2', null, '3', 't']]);
    r = await write('pedidos', { op: 'delete', key: { id: '2' } });
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.headers['cache-control'], 'no-store');
    assert.deepEqual(await rows(), [['1', 'Ana Maria', null, 'f']]);
    assert.equal((await write('composta', { op: 'insert', values: { a: '1', b: '2', v: 'x' } })).statusCode, 200);
    assert.equal((await write('composta', { op: 'update', key: { a: '1', b: '2' }, values: { v: 'y' } })).statusCode, 200);
    assert.equal((await write('composta', { op: 'update', key: { a: '1' }, values: { v: 'z' } })).statusCode, 422, 'incomplete key');

    // Refusal: no primary key, no line (nothing is saved), unknown column or table, invalid type, restriction.
    r = await write('sem_chave', { op: 'insert', values: { a: '1' } });
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /no primary key/);
    assert.deepEqual((await sql('SELECT count(*) FROM sem_chave')).rows, [['0']]);
    r = await write('pedidos', { op: 'update', key: { id: '99' }, values: { nome: 'x' } });
    assert.equal(r.statusCode, 409, r.body);
    assert.equal((await write('pedidos', { op: 'delete', key: { id: '99' } })).statusCode, 409);
    assert.equal((await write('pedidos', { op: 'update', key: { id: '1' }, values: { fantasma: 'x' } })).statusCode, 422);
    assert.equal((await write('nao_existe', { op: 'insert', values: { a: '1' } })).statusCode, 404);
    assert.equal((await write('pedidos', { op: 'insert', values: { id: 'abc' } })).statusCode, 422, 'invalid type');
    assert.equal((await write('pedidos', { op: 'insert', values: { id: '1' } })).statusCode, 422, 'duplicate key');
    assert.equal((await write('pedidos', { op: 'update', key: { id: '1' }, values: {} })).statusCode, 422, 'nada a atualizar');
    assert.equal((await write('pedidos', { op: 'truncate' })).statusCode, 400);
    assert.equal((await write('pedidos', { op: 'insert', values: { id: 3 } })).statusCode, 400, 'non-textual value');
    assert.equal((await write('pedidos', { op: 'delete', key: { id: null } })).statusCode, 422, 'nil key');
    assert.equal((await write('pedidos', { op: 'delete', key: { id: '1' }, extra: 1 })).statusCode, 400);
    assert.equal((await write('pg_class', { op: 'delete', key: { oid: '1' } }, 'ana', 'pg_catalog')).statusCode, 404, 'system catalog outside');
    assert.deepEqual(await rows(), [['1', 'Ana Maria', null, 'f']], 'Rejections don\'t record anything');

    // Injection: value with quotation marks, semicolon and DROP is given only; column name or hostile table does not turn SQL.
    const hostile = "x'); DROP TABLE vitima; --\"; DELETE FROM pedidos; \\";
    assert.equal((await write('pedidos', { op: 'insert', values: { id: '5', nome: hostile } })).statusCode, 200);
    assert.equal((await write('pedidos', { op: 'update', key: { id: '1' }, values: { nome: "O'Brien; DROP TABLE vitima" } })).statusCode, 200);
    assert.deepEqual((await rows()).map(x => x[1]), ["O'Brien; DROP TABLE vitima", hostile]);
    assert.equal((await write('pedidos', { op: 'update', key: { id: '1' }, values: { 'nome = (SELECT 1); DROP TABLE vitima; --': 'x' } })).statusCode, 422);
    assert.equal((await write('pedidos; DROP TABLE vitima', { op: 'delete', key: { id: '1' } })).statusCode, 404);
    assert.equal((await write('pedidos', { op: 'delete', key: { 'id = id OR true; --': '1' } })).statusCode, 422);
    assert.equal((await write('pedidos', { op: 'delete', key: { id: "1' OR '1'='1" } })).statusCode, 422, 'text does not become condition');
    assert.deepEqual((await sql("SELECT count(*) FROM pg_tables WHERE tablename='vitima'")).rows, [['1']], 'DROP não foi executado');
    assert.deepEqual((await sql('SELECT count(*) FROM pedidos')).rows, [['2']]);

    // Idepotence: the same key does not write twice. Idempotency-Key is mandatory.
    const same = { 'idempotency-key': 'rows-fixed' };
    const put = () => w.call('POST', `${base}/tables/public/pedidos/rows`, { op: 'insert', values: { id: '7' } }, 'ana', same);
    assert.equal((await put()).statusCode, 200); assert.equal((await put()).statusCode, 409);

    // Can use without Can management: 403; no access: 404.
    assert.equal((await write('pedidos', { op: 'delete', key: { id: '1' } }, 'bob')).statusCode, 404, 'without access to the project');
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    assert.equal((await write('pedidos', { op: 'delete', key: { id: '1' } }, 'bob')).statusCode, 403);
    assert.deepEqual((await sql('SELECT count(*) FROM pedidos')).rows, [['3']]);

    // Computing suspended: 409.
    r = await w.call('POST', `${base}/suspend`, {}, 'ana', { ...match(), 'idempotency-key': 'rows-suspend' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await write('pedidos', { op: 'delete', key: { id: '1' } })).statusCode, 409);

    // Audit: operation is listed; no line value appears in audit or receipt.
    const found = await w.app.withTenant(A, async s => {
      const ops = (await s.query<{ operation: string }>("SELECT DISTINCT operation FROM fundacao.audit WHERE operation='lakebase.rows.write'")).rows.length;
      let leaks = 0;
      for (const value of ['Ana Maria', 'Brien', 'DROP TABLE vitima', '10.50', hostile])
        for (const table of ['fundacao.audit', 'fundacao.idempotency'])
          leaks += (await s.query(`SELECT 1 FROM ${table} t WHERE row_to_json(t)::text LIKE '%'||$1||'%'`, [value])).rowCount ?? 0;
      return { ops, leaks };
    });
    assert.deepEqual(found, { ops: 1, leaks: 0 });
  } finally {
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
  }
});
