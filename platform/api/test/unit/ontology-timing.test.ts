import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { ObjectTypeVersion } from '@datacube/contracts-ts';
import type { Database } from '@datacube/db';
import type { OntologyService } from '@datacube/ontology';
import { createTelemetry, instrumentApp } from '@datacube/telemetry';
import { buildApp } from '../../src/app.ts';
import type { SecurityRuntime } from '../../src/auth.ts';
import ontologyModule from '../../src/modules/ontology.ts';

test('publication issues times by the real logger with Fastify logger:false, correlation and no private data', async () => {
  const lines: string[] = [];
  let loggerFails = false;
  let operationFails = false;
  let cleaned = false;
  let totalAfterCleanup = false;
  const telemetry = createTelemetry({ serviceName: 'datacube-api', serviceVersion: 'test', logger: { sink(line) {
    lines.push(line);
    if (loggerFails && JSON.parse(line).msg === 'ontology.version.timing') throw new Error('Fate failure');
  } } });
  const db: Database = {
    async withTenant(tenantId, fn) {
      cleaned = false;
      try { return await fn({ tenantId, subject: 'private-subject', async query() { throw new Error('SQL inesperado'); } }); }
      finally { cleaned = true; }
    },
    async ping() {}, async close() {},
  };
  const ontology: Pick<OntologyService, 'createTypeVersion'> = {
    async createTypeVersion(_session, _identity, typeId, _request, _expected, _key, context) {
      context.onTiming?.('version.insert', 7);
      if (operationFails) throw new Refusal(409, 'revision_conflict');
      return { ref: { tenantId: 'private-tenant', workspaceId: 'private-workspace', kind: 'object-type', id: typeId, version: 'v2' } } as ObjectTypeVersion;
    },
  };
  const security = {
    identity: {
      async verify() { return { subject: 'private-subject' }; },
      tenantFor() { return 'private-tenant'; },
      async resolve() { return { principal: { subjectId: 'private-subject' } }; },
    },
    ontology,
  } as unknown as SecurityRuntime;
  // Same server.ts composition: port connected to telemetry before registration,
  // buildApp maintains logger:false and instrumentApp adds correlation hooks.
  const app = buildApp({ modules: [ontologyModule], context: { readiness: [], db, security,
    onOntologyTiming: ({ stage, durationMs, requestId }) => {
      if (stage === 'version.request') totalAfterCleanup = cleaned;
      telemetry.logger.info('ontology.version.timing', { stage, durationMs, requestId });
    },
  } });
  instrumentApp(app, telemetry);
  try {
    for (const [failsLogging, failsOperation] of [[false, false], [true, false], [true, true]]) {
      loggerFails = failsLogging!; operationFails = failsOperation!;
      lines.length = 0; totalAfterCleanup = false;
      const response = await app.inject({ method: 'POST', url: '/v1/object-types/private-type/versions',
        headers: { authorization: 'Bearer private-bearer', 'x-request-id': 'req-ontology-timing', 'idempotency-key': 'private-idempotency', 'if-match': '"1"' },
        payload: { privateField: 'private-body-value' },
      });
      assert.equal(response.statusCode, operationFails ? 409 : 201);
      assert.equal(totalAfterCleanup, true, 'Total is issued after withTenant is finished');
      const events = lines.map(line => JSON.parse(line)).filter(event => event.msg === 'ontology.version.timing');
      assert.deepEqual(events.map(event => event.stage), ['version.insert', 'version.request']);
      assert.equal(events[0].durationMs, 7, 'writing preserves step and duration');
      for (const event of events) {
        assert.equal(event.requestId, response.headers['x-request-id']);
        assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
        assert.ok(Object.keys(event).every(key => ['time', 'level', 'service', 'msg', 'requestId', 'traceId', 'spanId', 'stage', 'durationMs'].includes(key)));
      }
      assert.ok(!lines.join('\n').includes('private-'), 'like, body, credentials, subject and tenant don\'t get to log');
    }
  } finally { await app.close(); await telemetry.shutdown(); }
});
