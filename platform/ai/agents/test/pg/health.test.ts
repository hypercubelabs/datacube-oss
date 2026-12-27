// DAT-178 T6: Agent monitor and Benchmark. Real metrics from what is already recorded, management permission, detail ACL, cases only per person and
// execution of benchmarks with simulated provider (no paid call) always with the identity of the one who clicked.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, digest } from '@datacube/contracts-ts';
import { publishPolicy, createPermissionsService, PermissionDenied } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { adminContext } from '@datacube/runs/testing';
import { buildWorld, A, B, WS, identityOf, ordersSchema } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import { createTessAgentsService, tessAgentPermissionTarget } from '../../src/index.ts';
import type { Options } from '../../src/index.ts';
import { createAgentHealthService } from '../../src/health.ts';

let w: QueriesWorld, datasetId: string;
const ctx = { requestId: 'agent-health' }, ana = () => identityOf(A, 'ana'), bob = () => identityOf(A, 'bob');
const status = (code: number) => (e: unknown) => e instanceof Refusal && e.status === code;
const dayAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
let counter = 0;
const generatedBy: string[] = [];
const sqls = new Map<string, string>(), sqlByRun = new Map<string, string>();
const definition = (name: string) => ({ name, description: 'Pedidos', instructions: 'Use somente as tabelas selecionadas', sqlExamples: [{ question: 'Pedidos', sql: 'SELECT id FROM orders' }], datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: '1' }], modelPolicy: 'fake-policy' });
// Simulated provider: the question decides SQL (no call to model). The receipt is a new id by answer.
const options = (): Options => ({
  policy: { versionKey: w.policyKey }, assistant: {} as never,
  queries: { save: async (...args: Parameters<typeof w.queries.save>) => { const saved = await w.queries.save(...args); const input = args[2] as unknown as { queryId: string; sql: string }; sqls.set(input.queryId, input.sql); return saved; }, run: async (...args: Parameters<typeof w.queries.run>) => { const result = await w.queries.run(...args); if (result.ok) sqlByRun.set(result.value.run.ref.id, sqls.get((args[2] as unknown as { query: { id: string } }).query.id) ?? ''); return result; } } as never,
  runs: { getRun: async () => ({ ok: true, value: { state: 'succeeded' } }) } as never,
  catalog: { ...w.catalog, datasetAccess: (...args: Parameters<typeof w.catalog.datasetAccess>) => w.catalog.datasetAccess(...args), readResult: async (_s: unknown, _i: unknown, runId: string) => {
    const sql = sqlByRun.get(runId) ?? '';
    const rows = sql.includes('AS same') ? [1, 2] : sql.includes('AS other') ? [3] : [];
    return { schema: { columns: [{ name: 'c' }] }, rows: rows.map(value => [{ type: 'integer', value }]), page: { nextCursor: null } };
  } } as never,
  verifyAssistant: async () => {},
  generate: async (_s, i, request) => {
    generatedBy.push(i.principal.subjectId);
    const prompt = JSON.parse((request as { prompt: string }).prompt).question as string;
    return { ref: { id: `resp-${++counter}` }, answer: 'Consulta preparada para ' + prompt, payload: { sql: sqls.get(prompt) ?? `SELECT id AS same FROM "${datasetId}"` } };
  },
});
const agents = () => createTessAgentsService(options()), health = () => createAgentHealthService({ ...options(), pollMs: 5 });

/** Saves what Tess actually records by response: assistant response, durable invocation, called to the model (prompt version, model, cost, attempts). */
async function seed(agentId: string, responseId: string, conversationId: string, over: { cost?: string | null; attempts?: number; failed?: boolean; hoursAgo?: number; seconds?: number } = {}) {
  const at = dayAgo(over.hoursAgo ?? 1), end = new Date(at.getTime() + (over.seconds ?? 3) * 1000), failed = over.failed ?? false;
  await w.app.withTenant(A, async s => {
    await s.query('INSERT INTO tess.conversations(tenant_id,workspace_id,conversation_id,subject_id,body,revision) VALUES($1,$2,$3,$4,$5,1) ON CONFLICT DO NOTHING', [A, WS, conversationId, 'ana', {}]);
    await s.query("INSERT INTO tess.assistant_responses(tenant_id,workspace_id,response_id,subject_id,operation,input_digest,idempotency_key,state,request,evidence_digest,agent,conversation,invocation_id,created_at) VALUES($1,$2,$3,'ana','sql.generate',$4,$9,$5,'{}','x',$6,'{}',$7,$8)", [A, WS, responseId, digest(responseId), failed ? 'failed' : 'succeeded', { id: `genie-${agentId}-r1` }, 'inv-' + responseId, at, 'key-' + responseId]);
    await s.query("INSERT INTO tess.agent_invocations(tenant_id,workspace_id,invocation_id,subject_id,conversation_id,idempotency_key,input_digest,state,body,queued_at,started_at,finished_at,error) VALUES($1,$2,$3,'ana',$4,$11,$5,$6,$7,$8,$8,$9,$10)",
      [A, WS, 'inv-' + responseId, conversationId, digest(responseId), failed ? 'failed' : 'succeeded', { modelInvocations: over.cost === null ? [] : [{ id: 'mi-' + responseId }] }, at, end, failed ? { code: 'attempts_exhausted' } : null, 'key-' + responseId]);
    if (over.cost !== null) {
      await s.query(`INSERT INTO tess.invocations(tenant_id,workspace_id,invocation_id,mode,requester_id,request_id,agent,conversation,prompt_template,prompt_digest,parameters,sources,memory_ids,policy_version,budget,provider,model,reproducibility,routing,attempts,usage,state,answer,prompt_provenance)
        VALUES($1,$2,$3,'ask','ana','r','{}','{}','{}',$4,'{}','[]','[]','p','{}','{}',$5,'pinned','{}',$6,$7,'succeeded','x',$8)`,
      [A, WS, 'mi-' + responseId, digest('p'), { id: 'gpt-6.1-terra' }, JSON.stringify(Array.from({ length: over.attempts ?? 1 }, () => ({}))), { inputTokens: 10, outputTokens: 10, costUsd: over.cost ?? '0.04', costKind: 'observed' }, JSON.stringify([{ id: 'tess.sql.generate', version: 14, digest: digest('prompt') }])]);
    }
  });
}
/** Real question (the message stays in the person's conversation) with the receipt that the simulated provider returned. */
async function ask(agentId: string, prompt: string, rating: 'good' | 'bad' | null, who = ana) {
  const svc = agents(), conversation = await w.app.withTenant(A, s => svc.createConversation(s, who(), agentId, { title: prompt }, '"1"', 'c-' + prompt, ctx));
  const message = await w.app.withTenant(A, s => svc.message(s, who(), agentId, conversation.id, { prompt }, '"1"', 'm-' + prompt, ctx));
  if (rating) await w.app.withTenant(A, s => svc.feedback(s, who(), agentId, conversation.id, message.id, { rating }, '"2"', 'f-' + prompt, ctx));
  return { conversation, message };
}
async function makeAgent(name: string, shareWithBob = true) {
  const svc = agents(), agent = await w.app.withTenant(A, s => svc.create(s, ana(), definition(name), 'create-' + name, ctx));
  if (shareWithBob) {
    const permissions = createPermissionsService({ versionKey: w.policyKey }, { target: (s, ws, _k, id) => tessAgentPermissionTarget(s, ws, id) });
    const before = await w.app.withTenant(A, s => permissions.get(s, ana(), 'tess_agent', agent.ref.id, ctx));
    assert.ok(!(before instanceof PermissionDenied));
    const shared = await w.app.withTenant(A, s => permissions.put(s, ana(), 'tess_agent', agent.ref.id, { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'run' }] }, before.etag, 'share-' + name, ctx));
    assert.ok(!(shared instanceof PermissionDenied));
  }
  return agent;
}

before(async () => {
  w = await buildWorld();
  datasetId = (await w.dataset(A, 'HealthOrders', ordersSchema)).id;
  await w.allow(A, [{ id: datasetId, columns: ['id', 'region', 'amount'] }]);
  await w.app.withTenant(A, async s => {
    await publishPolicy(s, adminContext(A, WS), { policyId: 'health-project', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'project' }, operations: ['read', 'create'] });
    await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'bob', subjectKind: 'human', groups: ['analysts'] });
  });
});
after(async () => { await w?.close(); });

test('real metrics of the week, filters, bad grade with prompt version and model, cold start', async () => {
  const agent = await makeAgent('Metrics'), id = agent.ref.id;
  const one = await ask(id, 'q-good', 'good'), two = await ask(id, 'q-bad', 'bad');
  await seed(id, one.message.assistantResponseId!, one.conversation.id, { cost: '0.04', seconds: 3 });
  await seed(id, two.message.assistantResponseId!, two.conversation.id, { cost: '0.06', attempts: 2, seconds: 9 });
  await seed(id, 'resp-failed', 'conversation-failed', { failed: true, cost: null, seconds: 1 });
  await seed(id, 'resp-old', 'conversation-old', { cost: '9', hoursAgo: 24 * 20 }); // outside the period
  // Wait for compute: the run attempt only begins 148 seconds after the run exists (cold break).
  await w.app.withTenant(A, async s => {
    const run = (await s.query<{ created_at: Date }>('SELECT created_at FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3', [A, WS, two.message.run!.id])).rows[0]!;
    await s.query("INSERT INTO fundacao.run_attempts(tenant_id,workspace_id,run_id,attempt_id,number,fencing_token,state,issued_at,heartbeat_at,expires_at,deadline_at,started_at) VALUES($1,$2,$3,'att-1',1,1,'running',$4,$4,$4,$4,$5)", [A, WS, two.message.run!.id, run.created_at, new Date(run.created_at.getTime() + 148_000)]);
  });
  const view = await w.app.withTenant(A, s => health().health(s, ana(), id, { range: '7d' }, ctx));
  assert.equal(view.metrics.questions, 3);
  assert.equal(view.metrics.users, 1);
  assert.equal(view.metrics.errors, 1);
  assert.equal(view.metrics.errorRate, 33.3);
  assert.equal(view.metrics.fallbacks, 1);
  assert.equal(view.metrics.fallbackRate, 33.3);
  assert.deepEqual([view.metrics.rated, view.metrics.good, view.metrics.bad, view.metrics.goodShare], [2, 1, 1, 50]);
  assert.equal(view.metrics.costPerQuestionUsd, '0.05');
  assert.equal(view.metrics.costTotalUsd, '0.1');
  assert.equal(view.metrics.latencyP50Ms, 3000);
  assert.equal(view.metrics.latencyP95Ms, 9000);
  assert.equal(view.metrics.coldStarts, 1);
  assert.equal(view.metrics.lastColdStartMs, 148000);
  assert.equal(view.metrics.computeWaitP95Ms, 148000);
  assert.equal(view.daily.reduce((sum, d) => sum + d.questions, 0), 3);
  // Monitor Filters (Rating and Status) and the bad row of notes.
  assert.deepEqual((await w.app.withTenant(A, s => health().health(s, ana(), id, { rating: 'bad' }, ctx))).questions.map(q => q.question), ['q-bad']);
  assert.deepEqual((await w.app.withTenant(A, s => health().health(s, ana(), id, { status: 'error' }, ctx))).questions.map(q => q.id), ['resp-failed']);
  assert.equal((await w.app.withTenant(A, s => health().health(s, ana(), id, { range: '1d', rating: 'none', status: 'ok' }, ctx))).questionsTotal, 0);
  assert.equal(view.badRatings.length, 1);
  assert.deepEqual([view.badRatings[0]!.question, view.badRatings[0]!.promptVersion, view.badRatings[0]!.model, view.badRatings[0]!.inBenchmarks], ['q-bad', 'tess.sql.generate:14', 'gpt-6.1-terra', false]);
  await assert.rejects(w.app.withTenant(A, s => health().health(s, ana(), id, { rating: 'x' as never }, ctx)), status(400));
});

test('only the manager sees the Monitor and Benchmark; another tenant does not see the agent', async () => {
  const agent = await makeAgent('Permission'), id = agent.ref.id;
  assert.ok(await w.app.withTenant(A, s => health().health(s, ana(), id, {}, ctx)));
  // bob reads and runs the agent (run level), but does not manage.
  assert.equal((await w.app.withTenant(A, s => agents().get(s, bob(), id, ctx))).ref.id, id);
  await assert.rejects(w.app.withTenant(A, s => health().health(s, bob(), id, {}, ctx)), status(403));
  await assert.rejects(w.app.withTenant(A, s => health().detail(s, bob(), id, 'resp-x', ctx)), status(403));
  await assert.rejects(w.app.withTenant(A, s => health().benchmarks(s, bob(), id, ctx)), status(403));
  await assert.rejects(w.app.withTenant(A, s => health().addCase(s, bob(), id, { question: 'q' }, 'bob-add', ctx)), status(403));
  await assert.rejects(w.app.withTenant(A, s => health().startRun(s, bob(), id, { caseIds: null }, 'bob-run', ctx)), status(403));
  await assert.rejects(w.app.withTenant(B, s => health().health(s, identityOf(B, 'ana'), id, {}, ctx)), status(404));
});

test('ACL of detail: the answer and fonts only appear if those who see can read the sources now', async () => {
  const agent = await makeAgent('Detail', false), id = agent.ref.id;
  const asked = await ask(id, 'q-detail', 'bad');
  await seed(id, asked.message.assistantResponseId!, asked.conversation.id, { cost: '0.03' });
  const open = await w.app.withTenant(A, s => health().detail(s, ana(), id, asked.message.assistantResponseId!, ctx));
  assert.equal(open.sourcesHidden, false);
  assert.equal(open.answer, 'Consulta preparada para q-detail');
  assert.match(open.sql ?? '', /SELECT id/);
  assert.equal(open.sourceCount, 1);
  assert.equal(open.question.promptVersion, 'tess.sql.generate:14');
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-read-' + datasetId, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: datasetId }, operations: ['read'], allowedColumns: ['id'], expiresAt: new Date(0) }));
  const hidden = await w.app.withTenant(A, s => health().detail(s, ana(), id, asked.message.assistantResponseId!, ctx));
  assert.equal(hidden.sourcesHidden, true);
  assert.equal(hidden.answer, null);
  assert.equal(hidden.sql, null);
  assert.equal(hidden.sourceCount, 0);
  assert.ok(!JSON.stringify(hidden).includes('Consulta preparada'));
  assert.equal(hidden.question.question, 'q-detail');
  await w.allow(A, [{ id: datasetId, columns: ['id', 'region', 'amount'] }]);
  await assert.rejects(w.app.withTenant(A, s => health().detail(s, ana(), id, 'resp-unknown', ctx)), status(404));
});

test('benchmark: cases only per person, reference compares results (Good/Bad), without reference is manual review, with the identity of the one who clicked', async () => {
  const agent = await makeAgent('Bench'), id = agent.ref.id;
  sqls.set('Q-same', `SELECT id AS same FROM "${datasetId}"`);
  sqls.set('Q-other', `SELECT id AS other FROM "${datasetId}"`);
  const reference = `SELECT id AS same FROM "${datasetId}"`;
  const empty = await w.app.withTenant(A, s => health().benchmarks(s, ana(), id, ctx));
  assert.deepEqual([empty.cases.length, empty.evaluations.length, empty.maxCasesPerRun], [0, 0, 20]);
  const good = await w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: 'Q-same', referenceSql: reference }, 'case-good', ctx));
  const bad = await w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: 'Q-other', referenceSql: reference }, 'case-bad', ctx));
  const manual = await w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: 'Q-same' }, 'case-manual', ctx));
  assert.deepEqual([good.source.kind, manual.referenceSql], ['manual', null]);
  assert.equal((await w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: 'Q-same', referenceSql: reference }, 'case-good', ctx))).id, good.id); // replay
  // "Add to benchmarks" from a note: the question comes from the message, never from the body; without note it does not become a case; the same note becomes a single case.
  const rated = await ask(id, 'Q-same', 'bad'), unrated = await ask(id, 'Q-unrated', null);
  const fromRating = await w.app.withTenant(A, s => health().addCase(s, ana(), id, { conversationId: rated.conversation.id, messageId: rated.message.id }, 'case-rating', ctx));
  assert.deepEqual([fromRating.question, fromRating.source.kind, fromRating.source.askedBy], ['Q-same', 'rating', 'ana']);
  assert.equal((await w.app.withTenant(A, s => health().addCase(s, ana(), id, { conversationId: rated.conversation.id, messageId: rated.message.id }, 'case-rating-2', ctx))).id, fromRating.id);
  await assert.rejects(w.app.withTenant(A, s => health().addCase(s, ana(), id, { conversationId: unrated.conversation.id, messageId: unrated.message.id }, 'case-unrated', ctx)), status(409));
  await assert.rejects(w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: 'x', conversationId: rated.conversation.id, messageId: rated.message.id } as never, 'case-both', ctx)), status(400));
  await assert.rejects(w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: '   ' }, 'case-empty', ctx)), status(400));

  generatedBy.length = 0;
  const caseIds = [good.id, bad.id, manual.id];
  const started = await w.app.withTenant(A, s => health().startRun(s, ana(), id, { caseIds }, 'run-1', ctx));
  assert.equal(started.evaluation.state, 'running');
  assert.equal(started.evaluation.caseCount, 3);
  // One execution at a time per agent.
  await assert.rejects(w.app.withTenant(A, s => health().startRun(s, ana(), id, { caseIds: [good.id] }, 'run-2', ctx)), status(409));
  await started.execute(fn => w.app.withTenant(A, s => fn(s, ana())));
  const done = await w.app.withTenant(A, s => health().benchmarks(s, ana(), id, ctx));
  const run = done.evaluations[0]!;
  assert.equal(run.state, 'finished');
  assert.deepEqual(run.results.map(r => [r.question, r.state]), [['Q-same', 'good'], ['Q-other', 'bad'], ['Q-same', 'manual']]);
  assert.deepEqual([run.good, run.bad, run.manual, run.errors, run.accuracy], [1, 1, 1, 0, 50]);
  assert.deepEqual(done.cases.map(c => c.lastResult), ['good', 'bad', 'manual', null]);
  assert.deepEqual(generatedBy, ['ana', 'ana', 'ana']); // the agent ran with the identity of the one who clicked
  assert.match(run.results[2]!.generatedSql ?? '', /SELECT id/);
  // Limit of 20 cases per execution.
  await assert.rejects(w.app.withTenant(A, s => health().startRun(s, ana(), id, { caseIds: Array.from({ length: 21 }, (_, n) => 'c' + n) }, 'run-21', ctx)), status(400));
  for (let n = 0; n < 20; n++) await w.app.withTenant(A, s => health().addCase(s, ana(), id, { question: 'Extra ' + n }, 'extra-' + n, ctx));
  const all = await w.app.withTenant(A, s => health().startRun(s, ana(), id, { caseIds: null }, 'run-all', ctx));
  assert.equal(all.evaluation.caseCount, 20);
  // The generated SQL only appears for those who can read the agent sources now.
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-read-' + datasetId, workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: datasetId }, operations: ['read'], allowedColumns: ['id'], expiresAt: new Date(0) }));
  const masked = await w.app.withTenant(A, s => health().benchmarks(s, ana(), id, ctx));
  assert.ok(masked.evaluations.every(e => e.results.every(r => r.generatedSql === null)));
  await w.allow(A, [{ id: datasetId, columns: ['id', 'region', 'amount'] }]);
});
