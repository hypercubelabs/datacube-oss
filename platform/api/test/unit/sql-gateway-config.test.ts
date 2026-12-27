import test from 'node:test';
import assert from 'node:assert/strict';
import { sqlGatewayFromEnvironment } from '../../src/sql-gateway-config.ts';

test('SQL origin: HTTPS, loopback or public address chosen for installation; nothing more in HTTP', () => {
  assert.equal(sqlGatewayFromEnvironment({}), undefined);
  assert.deepEqual(sqlGatewayFromEnvironment({ DATACUBE_SQL_GATEWAY_ORIGIN: 'http://127.0.0.1:8470' }), { origin: 'http://127.0.0.1:8470' });
  assert.deepEqual(sqlGatewayFromEnvironment({ DATACUBE_SQL_GATEWAY_ORIGIN: 'https://dc.example.invalid' }), { origin: 'https://dc.example.invalid' });
  const lan = 'http://datacube.server.example.invalid:8470';
  assert.deepEqual(sqlGatewayFromEnvironment({ DATACUBE_SQL_GATEWAY_ORIGIN: lan, DATACUBE_BROWSER_ORIGIN: lan }), { origin: lan });
  assert.throws(() => sqlGatewayFromEnvironment({ DATACUBE_SQL_GATEWAY_ORIGIN: lan }));
  assert.throws(() => sqlGatewayFromEnvironment({ DATACUBE_SQL_GATEWAY_ORIGIN: lan, DATACUBE_BROWSER_ORIGIN: 'http://outro.example.invalid:8470' }));
  assert.throws(() => sqlGatewayFromEnvironment({ DATACUBE_SQL_GATEWAY_ORIGIN: lan + '/x', DATACUBE_BROWSER_ORIGIN: lan }));
});
