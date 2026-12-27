import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { SpanStatusCode } from '@opentelemetry/api';
import type { Database } from '@datacube/db';
import { createTelemetry, currentCorrelation, instrumentApp, instrumentDatabase, installStdioRedaction, withCorrelation, REDACTED, registerSecret, clearRegisteredSecrets } from '../../src/index.ts';

function setup() {
  const exporter = new InMemorySpanExporter();
  const lines: string[] = [];
  const telemetry = createTelemetry({ serviceName: 'datacube-test', serviceVersion: '0.0.0', exporter, processor: 'simple', logger: { sink: line => lines.push(line) } });
  const app = Fastify({ logger: false, genReqId: request => String(request.headers['x-request-id'] ?? 'req-generated') });
  instrumentApp(app, telemetry);
  return { exporter, lines, telemetry, app };
}

const traceId = '0af7651916cd43dd8448eb211c80319c';
const parentSpanId = 'b7ad6b7169203331';

test('correlation request → run → attempt reaches the server span, the children spans and the log', async () => {
  const { exporter, lines, telemetry, app } = setup();
  app.get('/v1/work/:id', async () => {
    const seen = currentCorrelation();
    await telemetry.withSpan('trabalho interno', { 'work.kind': 'x' }, async () => {
      telemetry.logger.info('dentro do trabalho');
    });
    return { requestId: seen.requestId, runId: seen.runId, attemptId: seen.attemptId, traceId: seen.traceId };
  });
  const response = await app.inject({
    url: '/v1/work/abc',
    headers: { 'x-request-id': 'req-1', 'x-datacube-run-id': 'run-7', 'x-datacube-attempt-id': 'att-2', traceparent: `00-${traceId}-${parentSpanId}-01` },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { requestId: 'req-1', runId: 'run-7', attemptId: 'att-2', traceId });

  const spans = exporter.getFinishedSpans();
  const server = spans.find(span => span.name === 'GET /v1/work/:id')!;
  const child = spans.find(span => span.name === 'trabalho interno')!;
  assert.ok(server && child);
  assert.equal(server.spanContext().traceId, traceId, 'continues the trace received in traceparent');
  assert.equal(server.parentSpanContext?.spanId, parentSpanId);
  assert.equal(child.spanContext().traceId, traceId);
  assert.equal(child.parentSpanContext?.spanId, server.spanContext().spanId);
  for (const span of [server, child]) {
    assert.equal(span.attributes['datacube.request_id'], 'req-1');
    assert.equal(span.attributes['datacube.run_id'], 'run-7');
    assert.equal(span.attributes['datacube.attempt_id'], 'att-2');
  }
  assert.equal(server.attributes['http.route'], '/v1/work/:id');
  assert.equal(server.attributes['http.response.status_code'], 200);

  const inner = lines.map(line => JSON.parse(line) as Record<string, unknown>).find(record => record.msg === 'dentro do trabalho')!;
  assert.equal(inner.requestId, 'req-1');
  assert.equal(inner.runId, 'run-7');
  assert.equal(inner.attemptId, 'att-2');
  assert.equal(inner.traceId, traceId);
});

test('Invalid internal identifiers are discarded and missing traceparent generates a new trace', async () => {
  const { exporter, app } = setup();
  app.get('/x', async () => currentCorrelation());
  const response = await app.inject({ url: '/x', headers: { 'x-request-id': 'req-2', 'x-datacube-run-id': 'run id inválido <x>', 'x-datacube-attempt-id': 'x'.repeat(200) } });
  const body = response.json() as Record<string, unknown>;
  assert.equal(body.requestId, 'req-2');
  assert.equal(body.runId, undefined);
  assert.equal(body.attemptId, undefined);
  assert.match(String(body.traceId), /^[0-9a-f]{32}$/);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span!.attributes['datacube.run_id'], undefined);
});

test('withCorrelation out of fixed request run and attempt for spans and logs', async () => {
  const { exporter, lines, telemetry } = setup();
  await withCorrelation({ runId: 'run-9', attemptId: 'att-1' }, async () => {
    await telemetry.withSpan('tarefa de worker', {}, () => telemetry.logger.info('processando'));
  });
  const [span] = exporter.getFinishedSpans();
  assert.equal(span!.attributes['datacube.run_id'], 'run-9');
  assert.equal(span!.attributes['datacube.attempt_id'], 'att-1');
  assert.equal(JSON.parse(lines[0]!).runId, 'run-9');
  assert.equal(currentCorrelation().runId, undefined, 'does not leak out of scope');
});

test('health probes do not generate span or log when responding well', async () => {
  const { exporter, lines, app } = setup();
  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_request, reply) => reply.status(503).send({}));
  assert.equal((await app.inject('/healthz')).statusCode, 200);
  assert.equal(exporter.getFinishedSpans().length, 0);
  assert.equal(lines.length, 0);
  await app.inject('/readyz');
  assert.equal(lines.length, 1, 'readinss failure appears in log');
  assert.equal(exporter.getFinishedSpans().length, 0);
});

test('error 5xx marks span as error and records the exception written', async () => {
  const { exporter, app } = setup();
  app.setErrorHandler((error, _request, reply) => reply.status(503).send({ message: 'x', e: String((error as Error).message).length }));
  app.get('/boom', async () => { throw new Error('connection failed password=hunter2'); });
  await app.inject('/boom');
  const [span] = exporter.getFinishedSpans();
  assert.equal(span!.status.code, SpanStatusCode.ERROR);
  const event = span!.events.find(item => item.name === 'exception')!;
  assert.equal(event.attributes!['exception.message'], `conexão falhou password=${REDACTED}`);
});

test('nonexistent route generates span with generic name (do not save raw URL in name)', async () => {
  const { exporter, app } = setup();
  await app.inject('/qualquer/coisa?token=abc');
  const [span] = exporter.getFinishedSpans();
  assert.equal(span!.name, 'GET rota desconhecida');
  // Never the raw path or query values: only the names of the parameters.
  assert.equal(span!.attributes['url.path'], undefined);
  assert.deepEqual(span!.attributes['url.query_names'], ['token']);
  assert.ok(!JSON.stringify(span!.attributes).includes('qualquer') && !JSON.stringify(span!.attributes).includes('abc'));
});

test('instrumentDatabase: transaction spans and query with SQL without literal and without parameters', async () => {
  const { exporter, telemetry } = setup();
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const fake: Database = {
    ping: async () => {},
    close: async () => {},
    withTenant: async (tenantId, fn) => fn({ tenantId, subject: null, query: (async (text: string, values?: unknown[]) => { calls.push({ text, values }); return { rows: [], rowCount: 0 }; }) as never }),
  };
  const db = instrumentDatabase(fake, telemetry);
  await db.withTenant('tenant-a', async session => {
    await session.query("SELECT * FROM fundacao.audit WHERE subject_id = 'ana@x.com' AND audit_id = $1", ['valor-do-parametro-123']);
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.text.includes('ana@x.com'), true, 'the actual query is not changed');
  const query = exporter.getFinishedSpans().find(span => span.name === 'db.query SELECT')!;
  assert.equal(query.attributes['db.query.text'], 'SELECT * FROM fundacao.audit WHERE subject_id = ? AND audit_id = $1');
  assert.ok(!JSON.stringify(exporter.getFinishedSpans().map(span => span.attributes)).includes('valor-do-parametro-123'));
  const tx = exporter.getFinishedSpans().find(span => span.name === 'db.transaction')!;
  assert.equal(query.parentSpanContext?.spanId, tx.spanContext().spanId);
});

test('stdout/stderr filter installation writes string and Buffer and restores the originals', () => {
  clearRegisteredSecrets();
  registerSecret('segredo-do-processo-123');
  const out: string[] = [];
  const err: string[] = [];
  const stdout = { write: (chunk: unknown) => { out.push(String(chunk)); return true; } } as unknown as NodeJS.WriteStream;
  const stderr = { write: (chunk: unknown) => { err.push(String(chunk)); return true; } } as unknown as NodeJS.WriteStream;
  const originalOut = stdout.write;
  const restore = installStdioRedaction({ stdout, stderr });
  stdout.write('valor segredo-do-processo-123 impresso\n');
  stderr.write(Buffer.from('Authorization: Bearer abcdefgh12345\n'));
  assert.equal(out[0], `valor ${REDACTED} impresso\n`);
  assert.equal(err[0], `Authorization: ${REDACTED}\n`);
  restore();
  assert.equal(stdout.write, originalOut);
  clearRegisteredSecrets();
});
