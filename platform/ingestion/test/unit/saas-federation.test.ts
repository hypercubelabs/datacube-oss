// Snowflake and BigQuery in Foreign Catalog (DAT-248, slice 6): translator in both dialects (identifiers and hostile literals, column policy in WHERE,
// rejected writing), egress rule by driver domain (internal host, IP and foreign domain refused, including in gateway), form of the credential
// Checked without echoing the value, and the worker's fault map. Nothing here touches net.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseGate } from '../../../../connectors/database/egress.ts';
import { Refusal } from '../../../contracts-ts/src/index.ts';
import type { LogicalColumn } from '../../../contracts-ts/src/index.ts';
import { FEDERATED_MAX_ROWS, parseFederatedSelect, quoteIdentifier, renderFederatedSql, statementVerb, WRITE_VERBS } from '../../src/federated-sql.ts';
import { SAAS_DRIVERS, saasAuthorities, saasDestination, saasHostAllowed, signDatabaseCapability, snowflakeHost } from '../../src/database-egress.ts';
import type { DatabaseCapability } from '../../src/database-egress.ts';
import { assertCredentialShape, databaseFailureCode, databaseWorkerConfig, connectionDestination, normalizeConnectionRequest } from '../../src/database-service.ts';
import type { StoredConnectionSpec } from '../../src/database-service.ts';

const columns: LogicalColumn[] = [{ name: 'id', type: 'integer', nullable: false }, { name: 'Value', type: 'string', nullable: true }, { name: 'amount', type: 'decimal', nullable: true, precision: 10, scale: 2 }, { name: 'active', type: 'boolean', nullable: true }];
const table = { parts: ['sales_sf', 'public', 'sales'], columns };
const source = { schema: 'PUBLIC', table: 'Sales' };
const refused = (sql: string, pattern: RegExp, cols: LogicalColumn[] = columns) => assert.throws(() => parseFederatedSelect(sql, { ...table, columns: cols }), (error: unknown) => error instanceof Refusal && error.status === 422 && error.code === 'capability_unsupported' && pattern.test(error.extras?.message ?? ''), sql);

test('dialects: Snowflake quotes with double quotation marks and bind ?, BigQuery quotes with crack and bind %s; filter, order and limit pushed; limit without LIMIT', () => {
  const plan = parseFederatedSelect("SELECT id, value AS label FROM sales_sf.public.sales s WHERE s.id > 1 AND (value = 'tie' OR value LIKE 't%') AND active = true AND amount IS NOT NULL ORDER BY id DESC LIMIT 10", table);
  const sf = renderFederatedSql(plan, source, 'snowflake');
  assert.equal(sf.sql, 'SELECT "id", "Value" AS "label" FROM "PUBLIC"."Sales" WHERE ("id" > 1 AND ("Value" = ? OR "Value" LIKE ?) AND "active" = TRUE AND "amount" IS NOT NULL) ORDER BY "id" DESC LIMIT 10');
  assert.deepEqual(sf.args, ['tie', 't%']);
  const bq = renderFederatedSql(plan, { schema: 'sales', table: 'orders' }, 'bigquery');
  assert.equal(bq.sql, 'SELECT `id`, `Value` AS `label` FROM `sales`.`orders` WHERE (`id` > 1 AND (`Value` = %s OR `Value` LIKE %s) AND `active` = TRUE AND `amount` IS NOT NULL) ORDER BY `id` DESC LIMIT 10');
  assert.deepEqual(bq.args, ['tie', 't%']);
  const star = parseFederatedSelect('select * from sales', table);
  for (const driver of ['snowflake', 'bigquery'] as const) assert.ok(renderFederatedSql(star, source, driver).sql.endsWith(`LIMIT ${FEDERATED_MAX_ROWS + 1}`), driver);
  assert.equal(parseFederatedSelect('SELECT id FROM sales LIMIT 999999999', table).limit, FEDERATED_MAX_ROWS);
});

test('hostile identifiers (20 per dialect): always cited and escaped, never interpolated; control and void refused', () => {
  const hostile = ['a"b', 'a""b', 'a`b', 'a``b', 'a\\b', 'a\\`b', "a'b", 'a;b', 'a--b', 'a/*b*/', 'a b', 'a.b', 'a%s', 'a?b', 'a:1', 'a$b', 'ação', '☃', 'a(b)', 'SELECT'];
  assert.equal(hostile.length, 20);
  for (const name of hostile) {
    const sf = quoteIdentifier(name, 'snowflake'), bq = quoteIdentifier(name, 'bigquery');
    assert.equal(sf, '"' + name.replaceAll('"', '""') + '"', name);
    assert.ok(sf.startsWith('"') && sf.endsWith('"') && !/[^"]"[^"]/.test(sf.slice(1, -1)), `Snowflake: aspas internas dobradas em ${name}`);
    assert.equal(bq, '`' + name.replaceAll('\\', '\\\\').replaceAll('`', '\\`') + '`', name);
    assert.ok(bq.startsWith('`') && bq.endsWith('`') && !/[^\\]`/.test(bq.slice(1, -1)), `BigQuery: crase interna escapada em ${name}`);
    // The hostile name turns only the text quoted in the mounted SELECT: no loose word, no semicolon outside the quotation marks.
    const plan = parseFederatedSelect('SELECT id FROM sales WHERE id = 1', table);
    for (const driver of ['snowflake', 'bigquery'] as const) {
      const rendered = renderFederatedSql(plan, { schema: name, table: name }, driver).sql;
      assert.ok(rendered.includes(`${quoteIdentifier(name, driver)}.${quoteIdentifier(name, driver)}`), `${driver}: ${name}`);
      assert.equal(rendered.replaceAll(quoteIdentifier(name, driver), 'X'), driver === 'snowflake' ? 'SELECT "id" FROM X.X WHERE "id" = 1 LIMIT 100001' : 'SELECT `id` FROM X.X WHERE `id` = 1 LIMIT 100001');
    }
  }
  for (const bad of ['', 'a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u007fb', 'x'.repeat(129)]) for (const driver of ['snowflake', 'bigquery'] as const) assert.throws(() => quoteIdentifier(bad, driver), (e: unknown) => e instanceof Refusal && e.status === 422 && /Invalid identifier/.test(e.extras?.message ?? ''), `${driver}: ${JSON.stringify(bad)}`);
});

test('literal hostile (20 per dialect): text always goes in bind, never in SQL; number and boolean only in validated form', () => {
  const hostile = ["x' OR 1=1 --", "'; DROP TABLE sales; --", 'a"b', 'a`b', 'a\\b', '%', '_', '%s', '?', ':1', '$$', '\u0000', '\n', 'ação ☃', '{"json": true}', '--', '/* c */', 'SELECT', '1; SELECT 1', "''"];
  assert.equal(hostile.length, 20);
  for (const value of hostile) {
    const literal = "'" + value.replaceAll("'", "''") + "'";
    const plan = parseFederatedSelect(`SELECT id FROM sales WHERE value = ${literal} AND value NOT IN (${literal}, 'b') AND value LIKE ${literal}`, table);
    const sf = renderFederatedSql(plan, source, 'snowflake'), bq = renderFederatedSql(plan, source, 'bigquery');
    assert.equal(sf.sql, 'SELECT "id" FROM "PUBLIC"."Sales" WHERE ("Value" = ? AND "Value" NOT IN (?, ?) AND "Value" LIKE ?) LIMIT 100001', JSON.stringify(value));
    assert.equal(bq.sql, 'SELECT `id` FROM `PUBLIC`.`Sales` WHERE (`Value` = %s AND `Value` NOT IN (%s, %s) AND `Value` LIKE %s) LIMIT 100001', JSON.stringify(value));
    assert.deepEqual(sf.args, [value, value, 'b', value]);
    assert.deepEqual(bq.args, sf.args);
    if (!['%s', '?', '%', '_', 'SELECT', '--', "''"].includes(value) && value.trim()) assert.ok(!sf.sql.includes(value) && !bq.sql.includes(value), 'o valor nunca entra no SQL: ' + JSON.stringify(value));
  }
  // Numbers and booleans: only the closed form; the rest is refused before any SELECT.
  for (const bad of ['1e999', '0x1F', '1_000', '1.', '--1', '1/0', 'TRUE OR TRUE', 'null', '1 UNION SELECT 1']) assert.throws(() => renderFederatedSql(parseFederatedSelect(`SELECT id FROM sales WHERE id = ${bad}`, table), source, 'snowflake'), bad);
  const numbers = renderFederatedSql(parseFederatedSelect('SELECT id FROM sales WHERE id IN (1, 2.5) AND active = false', table), source, 'bigquery');
  assert.equal(numbers.sql, 'SELECT `id` FROM `PUBLIC`.`Sales` WHERE (`id` IN (1, 2.5) AND `active` = FALSE) LIMIT 100001');
  assert.deepEqual(numbers.args, []);
});

test('column policy is valid in WHERE, ORDER BY and *: hidden column does not exist for the person; written rejected by verb in both dialects', () => {
  const visible = columns.filter(c => c.name === 'id');
  for (const sql of ["SELECT id FROM sales WHERE value = 'x'", 'SELECT id FROM sales WHERE id > 1 AND (value IS NULL OR id = 2)', 'SELECT id FROM sales ORDER BY value', 'SELECT value FROM sales', 'SELECT id FROM sales WHERE active = true']) refused(sql, /does not exist/, visible);
  const star = parseFederatedSelect('SELECT * FROM sales WHERE id > 1', { ...table, columns: visible });
  assert.deepEqual(star.columns.map(c => c.name), ['id']);
  assert.equal(renderFederatedSql(star, source, 'snowflake').sql, 'SELECT "id" FROM "PUBLIC"."Sales" WHERE "id" > 1 LIMIT 100001');
  assert.equal(renderFederatedSql(star, { schema: 'ds', table: 't' }, 'bigquery').sql, 'SELECT `id` FROM `ds`.`t` WHERE `id` > 1 LIMIT 100001');
  for (const sql of ['INSERT INTO sales_sf.public.sales VALUES (1)', 'UPDATE sales_sf.public.sales SET id = 1', 'DELETE FROM sales_sf.public.sales', 'MERGE INTO sales_sf.public.sales USING x ON 1=1', 'CREATE TABLE sales_sf.public.sales2 AS SELECT 1', 'DROP TABLE sales_sf.public.sales', 'TRUNCATE TABLE sales_sf.public.sales', 'COPY INTO sales_sf.public.sales FROM (SELECT 1)', 'WITH x AS (SELECT 1) DELETE FROM sales_sf.public.sales', 'ALTER TABLE sales_sf.public.sales ADD COLUMN y INT'])
    assert.ok(WRITE_VERBS.has(statementVerb(sql)), sql);
  refused('SELECT id FROM sales_sf.public.sales; DELETE FROM sales_sf.public.sales', /Unexpected/);
  refused('SELECT id FROM sales_sf.public.sales QUALIFY ROW_NUMBER() OVER (ORDER BY id) = 1', /Unexpected/);
});

test('egress per driver domain: account-derived host, only fixed domains, never IP, internal network or foreign name; BigQuery authorities include token issuer', () => {
  assert.equal(snowflakeHost('myorg-myaccount'), 'myorg-myaccount.snowflakecomputing.com');
  assert.equal(snowflakeHost('XY12345.us-east-1'), 'xy12345.us-east-1.snowflakecomputing.com');
  assert.equal(snowflakeHost('my_org-my_account'), 'my-org-my-account.snowflakecomputing.com', 'Underscore turns hyphen on host');
  for (const bad of ['', 'evil.com/', 'a b', '-x', 'x.', '..', 'a'.repeat(64), 'x\u0000y', 'myorg;drop', 'my org', 'a.b.c.d.e']) assert.equal(snowflakeHost(bad), null, JSON.stringify(bad));
  assert.equal(saasHostAllowed('snowflake', 'acme.snowflakecomputing.com'), true);
  assert.equal(saasHostAllowed('snowflake', 'ACME.SNOWFLAKECOMPUTING.COM'), true);
  for (const host of ['snowflakecomputing.com', 'acme.snowflakecomputing.com.evil.test', 'evilsnowflakecomputing.com', 'bigquery.googleapis.com', '10.0.0.5', '127.0.0.1', '::1', 'localhost', 'db.internal', '169.254.169.254', '[::1]'])
    assert.equal(saasHostAllowed('snowflake', host), false, host);
  assert.equal(saasHostAllowed('bigquery', 'bigquery.googleapis.com'), true);
  assert.equal(saasHostAllowed('bigquery', 'oauth2.googleapis.com'), true);
  for (const host of ['googleapis.com', 'x.bigquery.googleapis.com', 'storage.googleapis.com', 'acme.snowflakecomputing.com', '8.8.8.8', 'bigquery.googleapis.com.evil.test']) assert.equal(saasHostAllowed('bigquery', host), false, host);
  assert.deepEqual(saasAuthorities('snowflake', 'acme.snowflakecomputing.com'), [{ host: 'acme.snowflakecomputing.com', port: 443 }]);
  assert.deepEqual(saasAuthorities('bigquery', 'bigquery.googleapis.com'), [{ host: 'bigquery.googleapis.com', port: 443 }, { host: 'oauth2.googleapis.com', port: 443 }]);
  assert.deepEqual(saasAuthorities('snowflake', '10.0.0.5'), []);
  assert.deepEqual(saasDestination('snowflake', 'acme.snowflakecomputing.com'), { host: 'acme.snowflakecomputing.com', port: 443, addresses: [], tls: true });
  assert.equal(saasDestination('snowflake', 'db.internal'), undefined);
  assert.equal(saasDestination('postgresql', 'acme.snowflakecomputing.com'), undefined, 'Classic driver does not win destination per domain');
  assert.deepEqual(Object.keys(SAAS_DRIVERS), ['snowflake', 'bigquery']);
  // The saved connection: the SaaS destination never depends on the administrative list; the classic one continues in the rule of slice 5.
  const options = { destinations: [] };
  assert.equal(connectionDestination(options, { driver: 'snowflake', host: 'acme.snowflakecomputing.com', port: 443 })?.tls, true);
  assert.equal(connectionDestination(options, { driver: 'snowflake', host: 'db.internal', port: 443 }), undefined);
  assert.equal(connectionDestination(options, { driver: 'postgresql', host: 'db.internal', port: 5432 }), undefined);
});

test('connection request: host and derivative port (never typed), validated BigQuery project; form of the credential checked without echoing the value', () => {
  const sf = normalizeConnectionRequest({ name: 'x', driver: 'snowflake', account: 'MyOrg-MyAccount', database: 'SALES', username: 'reader', auth: 'password', password: 'p' });
  assert.deepEqual([sf.host, sf.port], ['myorg-myaccount.snowflakecomputing.com', 443]);
  assert.throws(() => normalizeConnectionRequest({ name: 'x', driver: 'snowflake', account: 'bad account', database: 'SALES', username: 'reader', auth: 'password', password: 'p' }), (e: unknown) => e instanceof Refusal && e.status === 400 && e.details?.[0]?.field === 'account');
  const bq = normalizeConnectionRequest({ name: 'x', driver: 'bigquery', database: 'my-project-123', auth: 'service_account_json', password: '{}' });
  assert.deepEqual([bq.host, bq.port, bq.username], ['bigquery.googleapis.com', 443, undefined]);
  for (const project of ['My Project', 'x', '-abc123', 'abc123-', 'a'.repeat(40)]) assert.throws(() => normalizeConnectionRequest({ name: 'x', driver: 'bigquery', database: project, auth: 'service_account_json', password: '{}' }), (e: unknown) => e instanceof Refusal && e.details?.[0]?.field === 'database', project);
  assert.throws(() => normalizeConnectionRequest({ name: 'x', driver: 'postgresql', database: 'd', username: 'u', password: 'p' } as never), (e: unknown) => e instanceof Refusal && e.status === 400, 'clássico sem host');
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----\n';
  assertCredentialShape('key_pair', pem);
  assertCredentialShape('key_pair', pem.replace('BEGIN PRIVATE', 'BEGIN RSA PRIVATE').replace('END PRIVATE', 'END RSA PRIVATE'));
  for (const bad of ['senha-comum', '-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----', '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----', 'segredo-sintetico-9f1c']) {
    assert.throws(() => assertCredentialShape('key_pair', bad), (e: unknown) => e instanceof Refusal && e.status === 400 && e.details?.[0]?.field === 'password' && !JSON.stringify(e).includes('sintetico-9f1c'), bad);
  }
  const sa = { type: 'service_account', client_email: 'svc@proj.iam.gserviceaccount.com', private_key: pem, token_uri: 'https://oauth2.googleapis.com/token', project_id: 'proj' };
  assertCredentialShape('service_account_json', JSON.stringify(sa));
  for (const [label, bad] of [['não é JSON', 'segredo-sintetico-9f1c'], ['tipo errado', JSON.stringify({ ...sa, type: 'authorized_user' })], ['sem chave', JSON.stringify({ ...sa, private_key: undefined })], ['emissor de token estranho', JSON.stringify({ ...sa, token_uri: 'https://evil.test/token' })], ['sem e-mail', JSON.stringify({ ...sa, client_email: 'x' })]] as const)
    assert.throws(() => assertCredentialShape('service_account_json', bad), (e: unknown) => e instanceof Refusal && e.status === 400 && !JSON.stringify(e).includes('sintetico-9f1c') && !JSON.stringify(e).includes('evil.test'), label);
  assertCredentialShape('password', 'qualquer coisa');
  assertCredentialShape(undefined, 'qualquer coisa');
  // Worker configuration: only the secret id, never the value; account, warehouse, scroll and type of credentials in SaaS.
  const spec: StoredConnectionSpec = { name: 'x', driver: 'snowflake', host: 'acme.snowflakecomputing.com', port: 443, database: 'SALES', username: 'reader', account: 'acme', warehouse: 'WH', role: 'R', auth: 'key_pair', password: { provider: 'local', id: 'dbconn-1', revision: '1' } };
  assert.deepEqual(databaseWorkerConfig(spec, { host: spec.host, port: 443, addresses: [], tls: true }), { driver: 'snowflake', host: 'acme.snowflakecomputing.com', port: 443, database: 'SALES', username: 'reader', passwordId: 'dbconn-1', tls: true, auth: 'key_pair', account: 'acme', warehouse: 'WH', role: 'R' });
  const classic = databaseWorkerConfig({ ...spec, driver: 'postgresql', host: '8.8.8.8', port: 5432 }, { host: '8.8.8.8', port: 5432, addresses: ['8.8.8.8'], tls: true });
  assert.ok(!('auth' in classic) && !('account' in classic));
});

test('Worker failure → Closed code: only class name; provider message or unknown class have seen execution_failed', () => {
  const problem = (message: string) => ({ type: 'about:blank', title: 'x', status: 500 as const, code: 'function_error' as const, requestId: 'r', retryable: false, details: [], errorClass: 'function' as const, message });
  for (const [name, code] of [['CredentialMissing', 'credential_missing'], ['CredentialRejected', 'credential_rejected'], ['AccountNotFound', 'account_not_found'], ['EgressDenied', 'egress_denied'], ['ProviderUnreachable', 'provider_unreachable'], ['DatabaseNotFound', 'database_not_found'], ['TlsFailed', 'tls_failed'], ['TlsRequired', 'tls_required'], ['DriverUnavailable', 'driver_unavailable'], ['ValueError', 'execution_failed'], ['Exception', 'execution_failed']] as const)
    assert.equal(databaseFailureCode(problem(`The function raised ${name}.`)), code, name);
  assert.equal(databaseFailureCode(problem('Incorrect username or password was specified.')), 'execution_failed');
  assert.equal(databaseFailureCode(null), 'execution_failed');
});

const key = randomBytes(32);
const socketPath = () => process.platform === 'win32' ? `\\\\.\\pipe\\dc-saas-${randomUUID()}` : join(tmpdir(), `dc-saas-${randomUUID()}.sock`);
async function connect(path: string, authority: string, token: string) {
  return new Promise<string>((resolve) => {
    const socket = net.connect(path); let text = '';
    const timer = setTimeout(() => { socket.destroy(); resolve(text); }, 3000);
    socket.on('connect', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`));
    socket.on('data', d => { text += d.toString(); if (text.includes('\r\n\r\n')) { clearTimeout(timer); socket.destroy(); resolve(text); } });
    socket.on('close', () => { clearTimeout(timer); resolve(text); });
    socket.on('error', () => { });
  });
}

test('gateway: Snowflake managed capacity whose name resolves for internal network, loopback or metadata is refused before calling; without TLS or with literal IP as well', { timeout: 15000 }, async () => {
  let resolved: string[] = ['10.0.0.5'];
  const lookups: string[] = [];
  const gate = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup: async host => { lookups.push(host); return resolved; }, managed: { proxy: null, testLoopback: false } });
  const path = socketPath();
  await gate.listen(path);
  try {
    const cap = (patch: Partial<DatabaseCapability> = {}): DatabaseCapability => ({ v: 1, tenantId: 't', workspaceId: 'w', connectionId: 'c', runId: 'r', attemptId: 'a', fencingToken: 1, host: 'acme.snowflakecomputing.com', port: 443, expiresAt: Date.now() + 10000, nonce: randomUUID(), kind: 'managed', tls: true, ...patch });
    for (const ips of [['10.0.0.5'], ['127.0.0.1'], ['169.254.169.254'], ['::1'], ['fd00::1'], ['8.8.8.8', '192.168.0.1']]) {
      resolved = ips;
      assert.match(await connect(path, 'acme.snowflakecomputing.com:443', signDatabaseCapability(key, cap())), /403/, ips.join());
    }
    assert.ok(lookups.length >= 6, 'name was solved at admission');
    assert.match(await connect(path, 'acme.snowflakecomputing.com:443', signDatabaseCapability(key, cap({ tls: false }))), /403/, 'without TLS');
    assert.match(await connect(path, '8.8.8.8:443', signDatabaseCapability(key, cap({ host: '8.8.8.8' }))), /403/, 'IP literal');
    const { kind: _kind, tls: _tls, ...plain } = cap();
    assert.match(await connect(path, 'acme.snowflakecomputing.com:443', signDatabaseCapability(key, plain)), /403/, 'Bank capacity (without type) does not become destination by name');
  } finally { await gate.close(); }
});
