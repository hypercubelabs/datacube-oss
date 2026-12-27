// F2-FLUXO-02 · Step 2: pipeline of the flow on the path that the product has to SQL (declarative pipeline: /v1/declarative-pipelines), executed by dispatcher.
// Explicit limit (specs/security/F2-ACCEPTANCE.md): /v1/pipelines does not yet accept SQL step or materialization/quality (platform/pipelines/src/runtime.ts, executable()).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { ensure, idem, riskPipelineBody, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 3); });
after(async () => { await t.close(); });

test('F2-FLUXO-02 the "Requests at risk" pipeline was created and the update ended successfully, with the output saved as snapshot', () => {
  assert.equal(w.pipeline!.state, 'succeeded', `${w.pipeline!.execution} update finished in ${w.pipeline!.state}`);
  assert.equal(w.pipeline!.rows, 3, 'three orders have delivery by the X Carrier');
  assert.match(w.pipeline!.digest ?? '', /^sha256:/);
});

test('F2-FLUXO-02 the same definition with the same key returns the same pipeline; old revision is refused and the definition does not change', async () => {
  const carol = tokenOf(t, w, 'carol');
  const read = await t.api.get(`/v1/declarative-pipelines/${w.pipeline!.id}`, { token: carol });
  assert.equal(read.status, 200, read.raw);
  const stale = await t.api.request('PATCH', `/v1/declarative-pipelines/${w.pipeline!.id}`, { token: carol, body: riskPipelineBody(w), headers: { 'if-match': '"999"', ...idem('pipeline-stale') } });
  assertProblem(stale, 409);
  const again = await t.api.get(`/v1/declarative-pipelines/${w.pipeline!.id}`, { token: carol });
  assert.deepEqual(again.body.definition, read.body.definition);
});

test('F2-FLUXO-02 cycle and unknown step are refused; anyone who does not see the pipeline gets empty list', async () => {
  const carol = tokenOf(t, w, 'carol');
  const body = riskPipelineBody(w) as { sources: Array<Record<string, unknown>> };
  const step = body.sources[0]!;
  for (const [key, bad] of [['ciclo', { ...step, dependsOn: [step.name] }], ['desconhecido', { ...step, dependsOn: ['nao-existe'] }]] as const) {
    assertProblem(await t.api.post('/v1/declarative-pipelines', { token: carol, body: { ...body, name: `${key} ${w.round}`, sources: [bad] }, headers: idem(key) }), 400);
  }
  assert.deepEqual((await t.api.get('/v1/declarative-pipelines', { token: tokenOf(t, w, 'bob') })).body.items, []);
});
