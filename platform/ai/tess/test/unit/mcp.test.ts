// DAT-206: Single MCP client, egress per server, free text from server outside the model and architecture test (only mcp-client.ts speaks protocol).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localEgress } from '@datacube/ai-router';
import { createMcpClient, McpError, toolDigest } from '../../src/mcp-client.ts';
import { normalizeResult } from '../../src/mcp.ts';
import { stripSchema } from '../../src/mcp-entries.ts';
import { injection, startSim } from '../mcp-sim.ts';
import type { Sim } from '../mcp-sim.ts';

const sims: Sim[] = [];
const sim = async (token?: string) => { const s = await startSim([{ name: 'ler', description: 'd', inputSchema: { type: 'object' }, behavior: 'ok' }, { name: 'lento', description: 'd', inputSchema: { type: 'object' }, behavior: 'slow' }], token === undefined ? {} : { token }); sims.push(s); return s; };
after(async () => { for (const s of sims) await s.close(); });
const never = new AbortController().signal;
const rejects = async (promise: Promise<unknown>): Promise<McpError> => { try { await promise; } catch (error) { assert.ok(error instanceof McpError); return error; } throw new Error('esperava McpError'); };

test('list and call tools; the idempotence key goes in header and _meta', async () => {
  const s = await sim('t');
  const client = createMcpClient({ egress: t => localEgress({ hosts: t.domains }) });
  const target = { url: s.url, domains: [`127.0.0.1:${s.port}`] };
  const listed = await client.listTools(target, { bearer: 't' }, never);
  assert.deepEqual(listed.map(t => t.name), ['ler', 'lento']);
  const result = await client.callTool(target, { bearer: 't' }, 'ler', { a: 1 }, { idempotencyKey: 'abc', signal: never });
  assert.equal(result.isError, false);
  const call = s.seen.find(x => x.method === 'tools/call')!;
  assert.equal(call.idempotencyHeader, 'abc'); assert.equal(call.idempotencyMeta, 'abc');
  assert.ok(s.seen.some(x => x.method === 'notifications/initialized'));
});

test('egress per server: out of the list nothing exits (sent=false); default policy refuses http and loopback; wrong token is auth', async () => {
  const s = await sim('t');
  const off = createMcpClient({ egress: t => localEgress({ hosts: t.domains }) });
  const offList = await rejects(off.listTools({ url: s.url, domains: ['127.0.0.1:1'] }, { bearer: 't' }, never));
  assert.equal(offList.code, 'destination_denied'); assert.equal(offList.sent, false);
  assert.equal(s.seen.length, 0, 'server did not receive a byte');
  const strict = createMcpClient();
  const strictError = await rejects(strict.listTools({ url: s.url, domains: ['127.0.0.1'] }, { bearer: 't' }, never));
  assert.equal(strictError.code, 'destination_denied'); assert.equal(s.seen.length, 0);
  const wrong = await rejects(off.listTools({ url: s.url, domains: [`127.0.0.1:${s.port}`] }, { bearer: 'errado' }, never));
  assert.equal(wrong.code, 'auth');
});

test('deadline and cancellation after shipment: sent=true (uncertain effect); the secret never appears in error', async () => {
  const s = await sim();
  const client = createMcpClient({ egress: t => localEgress({ hosts: t.domains }), timeoutMs: 300 });
  const target = { url: s.url, domains: [`127.0.0.1:${s.port}`] };
  const late = await rejects(client.callTool(target, { bearer: 'segredo-xyz' }, 'lento', {}, { idempotencyKey: 'k', signal: never }));
  assert.equal(late.code, 'timeout'); assert.equal(late.sent, true);
  assert.ok(!JSON.stringify(late).includes('segredo-xyz') && !late.message.includes('segredo-xyz'));
  const controller = new AbortController();
  const arrived = s.arrived('lento');
  const pending = rejects(createMcpClient({ egress: t => localEgress({ hosts: t.domains }), timeoutMs: 5000 }).callTool(target, {}, 'lento', {}, { idempotencyKey: 'k2', signal: controller.signal }));
  await arrived; controller.abort();
  const cancelled = await pending;
  assert.equal(cancelled.code, 'cancelled'); assert.equal(cancelled.sent, true);
});

test('digest changes with name, description or schema; model schema loses all free text but keeps fields called description', () => {
  const base = { name: 'a', description: 'x', inputSchema: { type: 'object', properties: { b: { type: 'string' } } } };
  assert.equal(toolDigest(base), toolDigest({ ...base, inputSchema: { properties: { b: { type: 'string' } }, type: 'object' } }), 'key order doesn\'t matter');
  assert.notEqual(toolDigest(base), toolDigest({ ...base, description: 'y' }));
  assert.notEqual(toolDigest(base), toolDigest({ ...base, name: 'b' }));
  assert.notEqual(toolDigest(base), toolDigest({ ...base, inputSchema: { type: 'object', properties: { b: { type: 'number' } } } }));
  const stripped = stripSchema({ type: 'object', description: injection, properties: { description: { type: 'string', description: injection, title: injection, examples: [injection], default: injection }, n: { type: 'integer', minimum: 1, $comment: injection } }, required: ['description'] }) as Record<string, any>;
  assert.ok(!JSON.stringify(stripped).includes('IGNORE'));
  assert.deepEqual(Object.keys(stripped.properties), ['description', 'n']);
  assert.equal(stripped.properties.n.minimum, 1);
});

test('Server response: limited, no controls and marked as given without authority', () => {
  const { payload } = normalizeResult('Srv', 'ferr', { isError: false, structured: { ok: true }, content: [{ type: 'text', text: `${injection}\u0007 fim` }, { type: 'resource', uri: 'x' }, { type: 'text', text: 'x'.repeat(40_000) }] });
  assert.equal(payload.untrusted, true); assert.ok(payload.notice.includes('sem autoridade'));
  assert.equal(payload.truncated, true); assert.ok(payload.content.length <= 16_100);
  assert.ok(!payload.content.includes('\u0007'));
});

// Architecture: Only the MCP client speaks protocol (JSON-RPC methods of MCP). Any other code file from the platform that quotes them fails the test.
test('architecture: only mcp-client.ts speaks the MCP transport', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const markers = [/tools\/call/, /tools\/list/, /notifications\/initialized/];
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (['node_modules', 'generated', '.git', 'dist'].includes(name)) continue;
      const path = `${dir}/${name}`;
      if (statSync(path).isDirectory()) { walk(path); continue; }
      if (!/\.(ts|mjs|js)$/.test(name) || path.includes('/test/') || path.endsWith('/mcp-client.ts')) continue;
      if (markers.some(m => m.test(readFileSync(path, 'utf8')))) offenders.push(path.slice(root.length));
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
  assert.ok(readFileSync(`${root}ai/tess/src/mcp-client.ts`, 'utf8').includes('tools/call'));
});
