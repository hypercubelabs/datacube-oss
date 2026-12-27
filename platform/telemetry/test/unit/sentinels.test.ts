// SEC-11: Sentinel secrets injected by header, query, body, SQL, error and default output can NOT appear in logs
// or trace. Traces are captured in a real OTLP/HTTP receiver (the bytes that would come out for the collector).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { Database } from '@datacube/db';
import { clearRegisteredSecrets, createTelemetry, instrumentApp, instrumentDatabase, registerSecret } from '../../src/index.ts';

const sentinel = (name: string) => `SENT-${name}-${randomBytes(9).toString('hex')}`;

async function startReceiver() {
  const bodies: Buffer[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk as Buffer));
    request.on('end', () => {
      const raw = Buffer.concat(chunks);
      bodies.push(request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    endpoint,
    text: () => Buffer.concat(bodies).toString('utf8'),
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

test('SEC-11: Sentinels in header, path, query, body, SQL and error do not appear in logs or in OTLP bytes', async () => {
  clearRegisteredSecrets();
  const s = {
    bearer: sentinel('bearer'), cookie: sentinel('cookie'), apiKey: sentinel('apikey'), query: sentinel('query'), body: sentinel('body'),
    nested: sentinel('nested'), customHeader: sentinel('customheader'), sqlEmail: sentinel('sqlemail'), sqlPassword: sentinel('sqlpass'),
    error: sentinel('error'), url: sentinel('url'), registered: sentinel('registered'), userAgent: sentinel('ua'),
    // Query with name outside the list of sensitive and path segments (known and unknown route).
    code: sentinel('code'), key: sentinel('key'), pathSegment: sentinel('pathseg'), unknownPath: sentinel('unknownpath'), unknownQuery: sentinel('unknownquery'),
  };
  registerSecret(s.registered);
  const receiver = await startReceiver();
  const lines: string[] = [];
  const telemetry = createTelemetry({ serviceName: 'datacube-test', serviceVersion: '0.0.0', otlpEndpoint: receiver.endpoint, processor: 'simple', logger: { sink: line => lines.push(line) } });
  const queries: string[] = [];
  const fakeDb: Database = {
    ping: async () => {},
    close: async () => {},
    withTenant: async (tenantId, fn) => fn({ tenantId, subject: null, query: (async (text: string) => { queries.push(text); return { rows: [], rowCount: 0 }; }) as never }),
  };
  const db = instrumentDatabase(fakeDb, telemetry);
  const app = Fastify({ logger: false, genReqId: request => String(request.headers['x-request-id'] ?? 'req-gerado') });
  instrumentApp(app, telemetry);
  app.setErrorHandler((error, request, reply) => {
    telemetry.logger.error('erro inesperado', { requestId: request.id, error });
    return reply.status(503).send({ ok: false });
  });
  app.post('/v1/probe/:id', async request => {
    telemetry.logger.info('probe recebido', { headers: request.headers, body: request.body, query: request.query, nota: `valor ${s.registered} no meio do texto` });
    await db.withTenant('tenant-a', async session => {
      await session.query(`SELECT * FROM users WHERE email = '${s.sqlEmail}@x.com' AND id = 42`);
      await session.query(`ALTER ROLE datacube_app WITH LOGIN PASSWORD '${s.sqlPassword}'`);
    });
    throw new Error(`connection denied postgres://app:${s.url}@postgres:5432/db password=${s.error}`);
  });
  const response = await app.inject({
    method: 'POST',
    url: `/v1/probe/${s.pathSegment}?token=${s.query}&code=${s.code}&key=${s.key}&page=2`,
    headers: {
      authorization: `Bearer ${s.bearer}`,
      cookie: `sid=${s.cookie}`,
      'x-api-key': s.apiKey,
      'x-nao-listado': s.customHeader,
      'user-agent': `curl/8 api_key=${s.userAgent}`,
      'x-request-id': 'req-sec11',
    },
    payload: { user: 'ana', password: s.body, profile: { apiKey: s.nested } },
  });
  assert.equal(response.statusCode, 503);
  // Unknown route with secret path and query: only the method and name of parameters can be recorded.
  assert.equal((await app.inject({ url: `/reset/${s.unknownPath}?otp=${s.unknownQuery}` })).statusCode, 404);
  await telemetry.forceFlush();
  await telemetry.shutdown();

  const exported = receiver.text();
  const logged = lines.join('\n');
  await receiver.close();

  // Positive controls: the channel worked and loads what it should carry, only without the secrets.
  assert.ok(exported.includes('POST /v1/probe/:id'), 'server span reached the OTLP receiver, with route template');
  assert.ok(exported.includes('url.query_names') && exported.includes('"code"') && exported.includes('"key"') && exported.includes('"otp"'), 'the NOMES of the query parameters are recorded');
  assert.ok(exported.includes('GET rota desconhecida'), 'unknown route without path');
  assert.ok(logged.includes('"route":"/v1/probe/:id"') && logged.includes('"queryNames":["token","code","key","page"]'), 'log brings template and names');
  assert.ok(exported.includes('db.query SELECT'), 'consultation span has arrived');
  assert.ok(exported.includes('SELECT * FROM users WHERE email = ? AND id = ?'), 'SQL arrived without literal');
  assert.ok(exported.includes('[REDACTED]'), 'The writing happened');
  assert.ok(exported.includes('req-sec11'), 'correlation has arrived');
  assert.ok(logged.includes('probe recebido') && logged.includes('"requestId":"req-sec11"'), 'Probe and Correlation log');
  assert.ok(queries.some(text => text.includes(s.sqlEmail)), 'SQL actually executed has not been changed');

  for (const [name, value] of Object.entries(s)) {
    assert.ok(!exported.includes(value), `sentry ${name} leaked to the dashes`);
    assert.ok(!logged.includes(value), `sentry ${name} leaked to the logs`);
  }
});

test('SEC-11 negative control: without writing the same receiver sees the secret (test is not void)', async () => {
  const leak = sentinel('control');
  const receiver = await startReceiver();
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': 'controle' }),
    spanProcessors: [new SimpleSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${receiver.endpoint}/v1/traces` }) })],
  });
  const span = provider.getTracer('controle').startSpan('sem redação', { attributes: { 'http.request.header.authorization': `Bearer ${leak}` } });
  span.end();
  await provider.forceFlush();
  await provider.shutdown();
  const exported = receiver.text();
  await receiver.close();
  assert.ok(exported.includes(leak));
});

test('SEC-11: stdout and stderr of a real process do not bring the secrets of the environment', () => {
  const env = {
    PATH: process.env.PATH ?? '',
    DATACUBE_API_TOKEN: sentinel('stdouttoken'),
    DATACUBE_DATABASE_URL: `postgres://datacube_app:${sentinel('dburl')}@postgres:5432/datacube`,
    SENTINEL_BEARER: sentinel('stdoutbearer'),
  };
  const fixture = new URL('../fixtures/stdout-child.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const run = (extra: Record<string, string>) => spawnSync(process.execPath, [fixture], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 20_000 });

  const unprotected = run({ NO_REDACTION: '1' });
  const leaked = unprotected.stdout + unprotected.stderr;
  assert.equal(unprotected.status, 0, unprotected.stderr);
  for (const value of [env.DATACUBE_API_TOKEN, env.SENTINEL_BEARER]) assert.ok(leaked.includes(value), 'control: without writing the secret appears');

  const protectedRun = run({});
  assert.equal(protectedRun.status, 0, protectedRun.stderr);
  const output = protectedRun.stdout + protectedRun.stderr;
  assert.ok(output.includes('[REDACTED]'));
  const dbPassword = env.DATACUBE_DATABASE_URL.split(':')[2]!.split('@')[0]!;
  for (const value of [env.DATACUBE_API_TOKEN, env.SENTINEL_BEARER, dbPassword]) assert.ok(!output.includes(value), `secret leaked at default output: ${value.slice(0, 12)}`);
});
