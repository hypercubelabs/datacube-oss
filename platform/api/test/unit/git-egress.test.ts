// Git's CONNECT porter (DAT-248): Only DATACUBE_GIT_HOSTS hosts on 443 without private IP. Loopback only network; DNS and dial injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createGitEgressProxy, gitEgressDestinations } from '../../src/git/egress.ts';
import type { EgressEvent } from '../../../ai/router/src/egress-proxy.ts';

const host = 'github.com';
async function proxy(hosts: string | undefined, lookup: (h: string) => Promise<string[]> = async () => ['140.82.112.3']) {
  const events: EgressEvent[] = [];
  const dials: Array<[string, number]> = [];
  const p = createGitEgressProxy(hosts, { log: event => events.push(event), lookup, dial: (address, port) => { dials.push([address, port]); throw new Error('no network in the test'); } });
  await new Promise<void>(resolve => p.server.listen(0, '127.0.0.1', resolve));
  return { ...p, port: (p.server.address() as net.AddressInfo).port, events, dials };
}
const connect = (port: number, authority: string): Promise<number> => new Promise((resolve, reject) => {
  const req = http.request({ hostname: '127.0.0.1', port, method: 'CONNECT', path: authority, agent: false });
  req.on('error', reject);
  req.on('connect', (res, socket) => { socket.on('error', () => {}); socket.destroy(); resolve(res.statusCode!); });
  req.end();
});

test('operator list turns destinations in 443; invalid value does not turn wild', () => {
  assert.deepEqual(gitEgressDestinations('GitHub.com, gitlab.com'), [{ host: 'github.com', port: 443 }, { host: 'gitlab.com', port: 443 }]);
  assert.deepEqual(gitEgressDestinations(undefined), []);
  for (const invalid of ['*', '*.github.com', 'https://github.com', 'github.com:443', '10.0.0.1']) assert.throws(() => gitEgressDestinations(invalid), { message: 'invalid_cloud_hosts' });
});

test('empty list denies all (Git off)', async () => {
  const p = await proxy('');
  try { assert.equal(await connect(p.port, `${host}:443`), 403); assert.deepEqual(p.dials, []); } finally { await p.shutdown(); }
});

test('host released on 443 is accepted; host off list, subdomain, IP and port other than 443 are refused', async () => {
  let lookups = 0;
  const p = await proxy('github.com', async () => { lookups++; return ['140.82.112.3']; });
  try {
    assert.equal(await connect(p.port, `${host}:443`), 200);
    const after = lookups;
    for (const authority of ['gitlab.com:443', `evil.${host}:443`, `${host}.evil.invalid:443`, '140.82.112.3:443', `${host}:80`, `${host}:22`, `${host}:8443`]) assert.equal(await connect(p.port, authority), 403, authority);
    assert.equal(lookups, after, 'refusal without consulting DNS');
  } finally { await p.shutdown(); }
});

test('DNS that returns private IP, loopback or metadata is refused before opening connection', async () => {
  for (const addresses of [['10.0.0.5'], ['192.168.1.1'], ['127.0.0.1'], ['169.254.169.254'], ['140.82.112.3', '10.0.0.5'], ['::1']]) {
    const p = await proxy('github.com', async () => addresses);
    try { assert.equal(await connect(p.port, `${host}:443`), 403, addresses.join()); assert.deepEqual(p.dials, []); } finally { await p.shutdown(); }
  }
});
