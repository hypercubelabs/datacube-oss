import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { createTelemetry, installStepTelemetry, startStepSpan } from '../../src/index.ts';

// DAT-178 T6: the stroke per step takes only ids and numbers; question text, SQL, result and error message never enter.
test('model and tool span: numbers and ids enter, free text and error message not', () => {
  const exporter = new InMemorySpanExporter();
  const telemetry = createTelemetry({ serviceName: 'datacube-test', serviceVersion: '0.0.0', exporter, processor: 'simple', logger: { sink: () => {} } });
  installStepTelemetry(telemetry);
  try {
    const model = startStepSpan('tess.model.call', { 'tess.invocation.id': 'inv-1', 'tess.prompt.versions': 'tess.protocol:1,tess.agent:3', 'tess.question': 'Quanto vale o pedido PED-1003 do cliente?', 'tess.sql': 'SELECT * FROM orders' });
    model.end({ 'tess.tokens.in': 120, 'tess.tokens.out': 20, 'tess.cost.usd': 0.012, 'tess.fallback': true });
    const tool = startStepSpan('tess.tool.call', { 'tess.tool.name': 'run_sql' });
    tool.fail(Object.assign(new Error('failed to read clientes_secretos table'), { code: 'quota_exceeded' }));
    const [a, b] = exporter.getFinishedSpans();
    assert.equal(a!.name, 'tess.model.call');
    assert.deepEqual(a!.attributes, { 'tess.invocation.id': 'inv-1', 'tess.prompt.versions': 'tess.protocol:1,tess.agent:3', 'tess.tokens.in': 120, 'tess.tokens.out': 20, 'tess.cost.usd': 0.012, 'tess.fallback': true });
    assert.equal(b!.attributes['tess.error.code'], 'quota_exceeded');
    assert.equal(b!.status.message, 'quota_exceeded');
    assert.ok(!JSON.stringify(exporter.getFinishedSpans().map(s => [s.attributes, s.events, s.status])).includes('clientes_secretos'));
  } finally { installStepTelemetry(undefined); }
});

test('without installed telemetry span is empty and does not fail', () => {
  installStepTelemetry(undefined);
  const span = startStepSpan('tess.tool.call', { 'tess.tool.name': 'x' });
  span.end(); span.fail(new Error('x'));
});
