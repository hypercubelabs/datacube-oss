import test from 'node:test';
import assert from 'node:assert/strict';
import { findTableReferences, rewriteReferences } from '../../src/sqlnames.ts';

const names = (sql: string) => findTableReferences(sql).map(reference => reference.parts.join('.'));

test('references by name: 1, 2 and 3 parts, quotes, aliases, comma, JOIN and subconsultation', () => {
  assert.deepEqual(names('SELECT * FROM Pedidos p, workspace.default.clientes c JOIN "Lake"."bronze"."Vendas" v ON v.id = c.id'), ['pedidos', 'workspace.default.clientes', 'Lake.bronze.Vendas']);
  assert.deepEqual(names('select * from (select id from default.pedidos) t where id in (select id from outra)'), ['default.pedidos', 'outra']);
  assert.deepEqual(names('SELECT * FROM a AS x LEFT JOIN b y USING (id) CROSS JOIN c'), ['a', 'b', 'c']);
});

test('are not tables: CTE, table function, EXTRACT/SUBSTRING, literal and comments', () => {
  assert.deepEqual(names("WITH base AS (SELECT 1 AS id) SELECT * FROM base"), []);
  assert.deepEqual(names('SELECT * FROM read_csv(\'x.csv\') AS r(a, b), generate_series(1, 3)'), []);
  assert.deepEqual(names("SELECT extract(year FROM d), substring(s FROM 2) FROM t"), ['t']);
  assert.deepEqual(names("SELECT 'FROM nada.nada' AS s -- FROM comentario\n /* FROM bloco */ FROM real"), ['real']);
});

test('rewriting only changes the name snippet by the internal identifier', () => {
  const sql = 'SELECT * FROM lake.bronze.vendas v JOIN pedidos p ON p.id = v.id';
  const found = findTableReferences(sql);
  assert.equal(rewriteReferences(sql, [{ ...found[0]!, datasetId: 'ds-1' }, { ...found[1]!, datasetId: 'ds-2' }]), 'SELECT * FROM "ds-1" v JOIN "ds-2" p ON p.id = v.id');
});
