// Teradata no Foreign Catalog (DAT-248, CON-03), no network: dialect (TOP, bind ?, boolean 1/0, double quotes), destination (TLS mandatory, list or public
// IP), worker configuration (without secret, with the SHA-256 of each driver file) and the administrator driver folder conference (without driver, with motive).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Refusal } from '../../../contracts-ts/src/index.ts';
import type { LogicalColumn } from '../../../contracts-ts/src/index.ts';
import { FEDERATED_MAX_ROWS, parseFederatedSelect, quoteIdentifier, renderFederatedSql } from '../../src/federated-sql.ts';
import { isPooledDriver } from '../../src/database-egress.ts';
import { connectionDestination, databaseWorkerConfigFor, normalizeConnectionRequest } from '../../src/database-service.ts';
import type { StoredConnectionSpec } from '../../src/database-service.ts';
import { overrideVendorPins, pinnedVendorDriver, vendorDriverStatus, vendorWorkerConfig, VENDOR_MARKER } from '../../src/database-vendor-drivers.ts';

const columns: LogicalColumn[] = [{ name: 'id', type: 'integer', nullable: false }, { name: 'Value', type: 'string', nullable: true }, { name: 'active', type: 'boolean', nullable: true }];
const table = { parts: ['sales_td', 'sales', 'orders'], columns };
const spec = (extra: Partial<StoredConnectionSpec> = {}): StoredConnectionSpec => ({ name: 'Vendas', driver: 'teradata', host: 'td.example.com', port: 443, database: 'sales', username: 'reader', password: { provider: 'local', id: 'dbconn-1', revision: '1' }, ...extra } as StoredConnectionSpec);
const listed = [{ host: 'td.example.com', port: 443, addresses: ['8.8.8.8'], tls: true }, { host: 'td.internal', port: 443, addresses: ['10.0.0.5'], tls: false }];
const sha = (data: string) => createHash('sha256').update(data).digest('hex');

test('Teradata dialect: TOP n in place of LIMIT, bind ?, boolean 1/0, always cited and escaped identifiers', () => {
  const plan = parseFederatedSelect("SELECT id, value AS label FROM sales_td.sales.orders WHERE id > 1 AND (value = 'x' OR value LIKE 'd%') AND active = true ORDER BY id DESC LIMIT 10", table);
  const out = renderFederatedSql(plan, { schema: 'sales', table: 'Orders' }, 'teradata');
  assert.equal(out.sql, 'SELECT TOP 10 "id", "Value" AS "label" FROM "sales"."Orders" WHERE ("id" > 1 AND ("Value" = ? OR "Value" LIKE ?) AND "active" = 1) ORDER BY "id" DESC');
  assert.deepEqual(out.args, ['x', 'd%']);
  const star = renderFederatedSql(parseFederatedSelect('select * from orders', table), { schema: 'sales', table: 'orders' }, 'teradata');
  assert.ok(star.sql.startsWith(`SELECT TOP ${FEDERATED_MAX_ROWS + 1} `) && !star.sql.includes('LIMIT'));
  for (const name of ['a"b', "a'b", 'a;b', 'a--b', 'a?b', 'SELECT', 'ação']) assert.equal(quoteIdentifier(name, 'teradata'), '"' + name.replaceAll('"', '""') + '"');
  for (const hostile of ["x' OR 1=1 --", "'; DROP TABLE t; --", '?', '%']) {
    const r = renderFederatedSql(parseFederatedSelect("SELECT id FROM orders WHERE value = '" + hostile.replaceAll("'", "''") + "'", table), { schema: 's', table: 't' }, 'teradata');
    assert.equal(r.sql, 'SELECT TOP 100001 "id" FROM "s"."t" WHERE "Value" = ?');
    assert.deepEqual(r.args, [hostile]);
  }
  assert.throws(() => parseFederatedSelect('DELETE FROM orders', table), (e: unknown) => e instanceof Refusal && e.status === 422);
});

test('Teradata destination: administrative list or public IP with TLS; no TLS, name off list, internal network and loopback refused', () => {
  const opts = { destinations: listed };
  assert.equal(connectionDestination(opts, spec())?.tls, true);
  assert.equal(connectionDestination(opts, spec({ host: 'td.internal' })), undefined, 'TLS-free destination does not fit the HTTPS driver');
  assert.equal(connectionDestination(opts, spec({ host: 'td.other.com' })), undefined);
  assert.equal(connectionDestination(opts, spec({ host: '10.0.0.9' })), undefined);
  assert.equal(connectionDestination(opts, spec({ host: '127.0.0.1' })), undefined);
  assert.equal(connectionDestination(opts, spec({ host: '169.254.169.254' })), undefined);
  assert.equal(connectionDestination(opts, spec({ host: '8.8.4.4' }))?.tls, true, 'literal public IP always with TLS');
  assert.equal(isPooledDriver('teradata'), true);
  assert.equal(isPooledDriver('postgresql'), false);
  const input = { name: 'x', driver: 'teradata', host: 'td.example.com', port: 443, database: 'sales', username: 'reader', password: 'p' } as never;
  assert.deepEqual([normalizeConnectionRequest(input).host, normalizeConnectionRequest(input).port], ['td.example.com', 443]);
  assert.throws(() => normalizeConnectionRequest({ ...(input as object), host: undefined } as never), (e: unknown) => e instanceof Refusal && e.status === 400);
});

test('administrator driver folder: no folder, no bookmark, unknown version and changed file = unavailable with the reason; installed only with SHA-256 fixed', () => {
  const real = pinnedVendorDriver('teradata');
  assert.equal(real.wheels[0]!.sha256.length, 64);
  assert.match(real.license.clause, /without Teradata's prior written consent/);
  assert.deepEqual([vendorDriverStatus(undefined).state, vendorDriverStatus(undefined).reason], ['not_installed', 'not_configured']);
  const dir = mkdtempSync(join(tmpdir(), 'tera-vendor-'));
  try {
    assert.equal(vendorDriverStatus(dir).reason, 'not_installed');
    writeFileSync(join(dir, VENDOR_MARKER.teradata), JSON.stringify({ version: '1.0.0' }));
    assert.deepEqual([vendorDriverStatus(dir).state, vendorDriverStatus(dir).reason], ['invalid', 'unknown_version']);
    writeFileSync(join(dir, VENDOR_MARKER.teradata), JSON.stringify({ version: real.wheels[0]!.version }));
    assert.deepEqual([vendorDriverStatus(dir).state, vendorDriverStatus(dir).reason], ['invalid', 'files_modified'], 'bookmark without files');
    assert.equal(vendorDriverStatus(dir).accepted[0]!.wheelSha256, real.wheels[0]!.sha256);
    // Synthetic list: folder with the right files = installed; a changed byte = changed.
    const files = { 'teradatasql/__init__.py': '# sintetico', 'teradatasql/teradatasql.so': 'ELF-sintetico' };
    overrideVendorPins({ teradata: { ...real, wheels: [{ ...real.wheels[0]!, version: '9.9.9', files: Object.entries(files).map(([to, data]) => ({ from: to, to, sha256: sha(data) })) }] } });
    mkdirSync(join(dir, 'teradatasql'), { recursive: true });
    for (const [to, data] of Object.entries(files)) writeFileSync(join(dir, to), data);
    writeFileSync(join(dir, VENDOR_MARKER.teradata), JSON.stringify({ version: '9.9.9' }));
    const ok = vendorDriverStatus(dir);
    assert.deepEqual([ok.state, ok.version, ok.reason], ['installed', '9.9.9', null]);
    const config = databaseWorkerConfigFor({ vendorDriversDir: dir }, spec(), listed[0]!);
    assert.deepEqual(config.vendor, vendorWorkerConfig('teradata', '9.9.9'));
    assert.equal(config.passwordId, 'dbconn-1');
    writeFileSync(join(dir, 'teradatasql/teradatasql.so'), 'ELF-trocado!!');
    assert.deepEqual([vendorDriverStatus(dir).state, vendorDriverStatus(dir).reason], ['invalid', 'files_modified']);
    assert.throws(() => databaseWorkerConfigFor({ vendorDriversDir: dir }, spec(), listed[0]!), (e: unknown) => e instanceof Refusal && e.status === 422 && /DRIVER_NOT_INSTALLED/.test(e.extras?.message ?? '') && !JSON.stringify(e).includes(dir));
    assert.throws(() => databaseWorkerConfigFor({}, spec(), listed[0]!), (e: unknown) => e instanceof Refusal && e.status === 422);
    // Classic driver never depends on the folder.
    assert.equal(databaseWorkerConfigFor({}, spec({ driver: 'postgresql', port: 5432 }), listed[0]!).vendor, undefined);
  } finally { overrideVendorPins(undefined); rmSync(dir, { recursive: true, force: true }); }
});
