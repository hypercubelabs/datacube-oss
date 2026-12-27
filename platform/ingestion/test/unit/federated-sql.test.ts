// Pushdown of the federated query (DAT-248, CON-05): the text of the person turns a SELECT in the driver dialect, with quoted identifiers, bind text values,
// filtro/projetion/ordem/limite pushed and line limit; everything outside the subset is refused (never executed in part).Egress rule of connections.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '../../../contracts-ts/src/index.ts';
import type { LogicalColumn } from '../../../contracts-ts/src/index.ts';
import { FEDERATED_MAX_ROWS, parseFederatedSelect, renderFederatedSql, statementVerb, WRITE_VERBS } from '../../src/federated-sql.ts';
import { resolveDestination } from '../../src/database-egress.ts';

const columns: LogicalColumn[] = [{ name: 'id', type: 'integer', nullable: false }, { name: 'Value', type: 'string', nullable: true }, { name: 'amount', type: 'decimal', nullable: true, precision: 10, scale: 2 }, { name: 'active', type: 'boolean', nullable: true }];
const table = { parts: ['sales_pg', 'public', 'sales'], columns };
const source = { schema: 'public', table: 'Sales' };
const refused = (sql: string, pattern: RegExp) => assert.throws(() => parseFederatedSelect(sql, table), (error: unknown) => error instanceof Refusal && error.status === 422 && error.code === 'capability_unsupported' && pattern.test(error.extras?.message ?? ''));

test('SELECT com filtro, ordem e limite vira o SELECT do driver com bind e LIMIT; * projeta as colunas descobertas', () => {
  const plan = parseFederatedSelect("SELECT id, value AS label FROM sales_pg.public.sales s WHERE s.id > 1 AND (value = 'tie' OR value LIKE 't%') AND active = true AND amount IS NOT NULL ORDER BY id DESC LIMIT 10", table);
  assert.deepEqual(plan.columns.map(c => [c.name, c.type]), [['id', 'integer'], ['label', 'string']]);
  assert.equal(plan.limit, 10);
  const pg = renderFederatedSql(plan, source, 'postgresql');
  assert.equal(pg.sql, 'SELECT "id", "Value" AS "label" FROM "public"."Sales" WHERE ("id" > 1 AND ("Value" = %s OR "Value" LIKE %s) AND "active" = TRUE AND "amount" IS NOT NULL) ORDER BY "id" DESC LIMIT 10');
  assert.deepEqual(pg.args, ['tie', 't%']);
  assert.equal(renderFederatedSql(plan, source, 'redshift').sql, pg.sql, 'Redshift uses PostgreSQL dialect');
  const my = renderFederatedSql(plan, source, 'mysql');
  assert.equal(my.sql, 'SELECT `id`, `Value` AS `label` FROM `public`.`Sales` WHERE (`id` > 1 AND (`Value` = %s OR `Value` LIKE %s) AND `active` = TRUE AND `amount` IS NOT NULL) ORDER BY `id` DESC LIMIT 10');
  const ms = renderFederatedSql(plan, source, 'sqlserver');
  assert.equal(ms.sql, 'SELECT TOP (10) "id", "Value" AS "label" FROM "public"."Sales" WHERE ("id" > 1 AND ("Value" = %s OR "Value" LIKE %s) AND "active" = 1 AND "amount" IS NOT NULL) ORDER BY "id" DESC');
  assert.equal(renderFederatedSql(plan, source, 'synapse').sql, ms.sql, 'Synapse uses SQL Server TDS');
  const ora = renderFederatedSql(plan, source, 'oracle');
  assert.equal(ora.sql, 'SELECT "id", "Value" AS "label" FROM "public"."Sales" WHERE ("id" > 1 AND ("Value" = :1 OR "Value" LIKE :2) AND "active" = 1 AND "amount" IS NOT NULL) ORDER BY "id" DESC FETCH FIRST 10 ROWS ONLY');
  assert.deepEqual(ora.args, ['tie', 't%']);
  const star = parseFederatedSelect('select * from public.sales', table);
  assert.deepEqual(star.columns.map(c => c.name), ['id', 'Value', 'amount', 'active']);
  assert.equal(star.limit, null);
  assert.ok(renderFederatedSql(star, source, 'postgresql').sql.endsWith(`LIMIT ${FEDERATED_MAX_ROWS + 1}`), 'without LIMIT in text, the ceiling + 1 detects excess');
  assert.equal(parseFederatedSelect('SELECT id FROM sales LIMIT 999999999', table).limit, FEDERATED_MAX_ROWS);
  // Double quote identifier in text turns double quotes into destination; text value never enters SQL.
  const injected = parseFederatedSelect(`SELECT id FROM sales WHERE value = 'x'' OR 1=1 --'`, table);
  const sql = renderFederatedSql(injected, { schema: 'pu"blic', table: 'sales' }, 'postgresql');
  assert.equal(sql.sql, 'SELECT "id" FROM "pu""blic"."sales" WHERE "Value" = %s LIMIT 100001');
  assert.deepEqual(sql.args, ["x' OR 1=1 --"]);
  // IN, NOT IN, NOT LIKE, literal left, IS NULL, NOT ...
  const ops = renderFederatedSql(parseFederatedSelect("SELECT id FROM sales WHERE id IN (1, 2) AND value NOT IN ('a') AND value NOT LIKE 'z%' AND 5 < id AND NOT (active = false) AND value IS NULL", table), source, 'postgresql');
  assert.equal(ops.sql, 'SELECT "id" FROM "public"."Sales" WHERE ("id" IN (1, 2) AND "Value" NOT IN (%s) AND "Value" NOT LIKE %s AND "id" > 5 AND (NOT "active" = FALSE) AND "Value" IS NULL) LIMIT 100001');
});

test('outside the subset is refused with 422: junction, aggregation, subconsultation, function, nonexistent column, other table, DISTINCT, writing', () => {
  refused('SELECT id FROM sales_pg.public.sales JOIN workspace.default.other o ON o.id = id', /Joins/);
  refused('SELECT count(*) FROM sales_pg.public.sales', /does not exist|plain column references/);
  refused('SELECT id FROM sales_pg.public.sales WHERE id IN (SELECT 1)', /Expected a literal/);
  refused('SELECT id FROM sales_pg.public.sales WHERE lower(value) = \'a\'', /Expected|pushed down/);
  refused('SELECT nope FROM sales_pg.public.sales', /does not exist/);
  refused('SELECT id FROM workspace.default.sales', /exactly the resolved foreign table/);
  refused('SELECT DISTINCT id FROM sales_pg.public.sales', /DISTINCT/);
  refused('SELECT id FROM sales_pg.public.sales; SELECT 1', /Unexpected/);
  refused('SELECT id FROM sales_pg.public.sales GROUP BY id', /Unexpected "GROUP"/);
  refused('SELECT id FROM sales_pg.public.sales WHERE id = NULL', /IS NULL/);
  refused('SELECT id, id FROM sales_pg.public.sales', /distinct name/);
  refused('SELECT "VALUE" FROM sales_pg.public.sales', /does not exist/);
  for (const verb of ['INSERT INTO sales_pg.public.sales VALUES (1)', 'UPDATE sales_pg.public.sales SET id = 1', 'DELETE FROM sales_pg.public.sales', 'DROP TABLE sales_pg.public.sales', 'MERGE INTO sales_pg.public.sales USING x ON 1=1', 'TRUNCATE TABLE sales_pg.public.sales'])
    assert.ok(WRITE_VERBS.has(statementVerb(verb)), verb);
  assert.equal(statementVerb('  -- comentário\n select 1'), 'select');
});

test('output aliases outside LogicalColumn pattern, undeclared table aliases and verb after WITH are rejected before any SELECT', () => {
  refused('SELECT id AS "bad;name" FROM sales_pg.public.sales', /not valid/);
  refused('SELECT id AS "x%y" FROM sales_pg.public.sales', /not valid/);
  refused('SELECT id AS "a b" FROM sales_pg.public.sales', /not valid/);
  refused('SELECT id AS "_underscore" FROM sales_pg.public.sales', /not valid/);
  refused('SELECT s.id FROM sales_pg.public.sales', /Qualifier "s"/);
  refused('SELECT t.id FROM sales_pg.public.sales s', /Qualifier "t"/);
  refused('SELECT id FROM sales_pg.public.sales s WHERE t.id = 1', /Qualifier "t"/);
  assert.deepEqual(parseFederatedSelect('SELECT s.id, sales.value FROM sales_pg.public.sales AS s WHERE s.id > 1 ORDER BY s.id', table).projection.map(p => p.source), ['id', 'Value']);
  assert.equal(statementVerb('WITH x AS (SELECT 1) DELETE FROM sales_pg.public.sales'), 'delete');
  assert.equal(statementVerb('WITH x AS (SELECT 1), y AS (SELECT 2) SELECT * FROM x'), 'select');
  assert.ok(WRITE_VERBS.has(statementVerb('with x as (select 1) insert into t select 1')));
  refused('WITH x AS (SELECT 1) SELECT id FROM sales_pg.public.sales', /Expected SELECT/);
});

test('egress rule of connections: administrative list, public IP with TLS; internal network, loopback, link-local and name outside the list are refused', () => {
  const listed = [{ host: 'db.internal', port: 5432, addresses: ['10.1.2.3'], tls: false }];
  assert.equal(resolveDestination(listed, 'db.internal', 5432), listed[0]);
  assert.deepEqual(resolveDestination(listed, '8.8.8.8', 5439), { host: '8.8.8.8', port: 5439, addresses: ['8.8.8.8'], tls: true });
  for (const host of ['10.0.0.5', '192.168.1.9', '172.16.0.1', '169.254.169.254', '127.0.0.1', '::1', '0.0.0.0', 'db.example.com', 'localhost'])
    assert.equal(resolveDestination(listed, host, 5432), undefined, host);
  assert.equal(resolveDestination(listed, '127.0.0.1', 5432, { testLoopback: false }), undefined);
  assert.deepEqual(resolveDestination(listed, '127.0.0.1', 5432, { testLoopback: true }), { host: '127.0.0.1', port: 5432, addresses: ['127.0.0.1'], tls: false, allowLoopback: true });
  assert.equal(resolveDestination(listed, '10.0.0.5', 5432, { testLoopback: true }), undefined, 'test mode only opens the literal loopback');
  assert.equal(resolveDestination(listed, '169.254.169.254', 80, { testLoopback: true }), undefined);
});
