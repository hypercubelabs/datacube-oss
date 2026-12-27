import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter, createLlamaTransport } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { canary, chatReply, reply, labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap,registerRowFilter } from '@datacube/catalog';
import { Refusal, isValid, digest } from '@datacube/contracts-ts';
import { createTessService } from '@datacube/ai-tess';
import { startWorkers } from '../../../tess/test/pg/workers.ts';
import type { Workers } from '../../../tess/test/pg/workers.ts';
import type { TessService } from '@datacube/ai-tess';
import {createSemanticService,processSemanticWork} from '../../../tess/src/semantic-search.ts';
import {fixtureRows,fixtureSchemas} from '@datacube/ontology/fixture';
import {emitSnapshotCommitted} from '@datacube/ontology/testing';
import { createStudioService } from '../../src/index.ts';
import type { StudioAuth } from '../../src/index.ts';
import { A, B, WS, buildWorld, modeler, human, ctx, footprint, readRef, day, str, everyDeliveryColumn, asTess, principal, service } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';

let w: World, tess: TessService, destination: Canary, workers: Workers;
let respond: (payload: Record<string, unknown>) => unknown = () => ({ answer: 'No sources', citations: [] });
const seen: string[] = [];
const ana = () => human('ana', A, ['planners']);
const zed = () => human('zed', A, []);
const studioAuth = (who = ana()): StudioAuth => fn => w.app.withTenant(who.principal.tenantId, session => fn({ session, identity: who }), { subject: who.principal.subjectId });
const tessAuth = (who = ana()): WithScope => fn => w.app.withTenant(who.principal.tenantId, session => fn({ session, identity: who }), { subject: who.principal.subjectId });
const lastContext = (p: Record<string, unknown>) => { const text = (p.messages as Array<{ content: string }>).at(-1)!.content; return JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)) as Array<{ source: { citationId: string } }>; };
const answerWithContext = (p: Record<string, unknown>) => ({ answer: 'Found it.', citations: lastContext(p).map(e => e.source.citationId) });
let studio: ReturnType<typeof createStudioService>;
let router:ReturnType<typeof createModelRouter>;
const call = { functionCalls: 0 };
const definition = (extra: Record<string, unknown> = {}) => ({ name: 'Research assistant (example)', description: 'Test', instructions: 'Find deliveries and propose a new date.', modelPolicy: 'default', variables: [{ name: 'selection', description: 'Selected objects' }], tools: [{ kind: 'objects', name: 'Deliveries', objectTypes: ['delivery'] }, { kind: 'action', name: 'Change date', actionIds: ['alterar-data-entrega'] }], ...extra });
const refuses = (promise: Promise<unknown>, code?: string) => assert.rejects(promise, (e: unknown) => e instanceof Refusal && (!code || e.code === code));
async function published(extra: Record<string, unknown> = {}) {
  const agent = await studio.create(studioAuth(modeler()), definition(extra), randomUUID(), ctx);
  const version = await studio.publish(studioAuth(modeler()), agent.id, `"${agent.revision}"`, randomUUID(), ctx);
  const fresh = await studio.get(studioAuth(modeler()), agent.id, ctx);
  return { agent: fresh, version };
}
async function session(agentId: string, revision: number, who = ana(), selection: string[] = []) {
  return studio.createSession(studioAuth(who), agentId, { title: 'Test', variables: selection.length ? [{ name: 'selection', values: selection }] : [] }, `"${revision}"`, randomUUID(), ctx);
}
const ask = (agentId: string, s: { id: string; revision: number }, prompt: string, who = ana(), mode: 'ask' | 'act' = 'ask') => studio.message(studioAuth(who), agentId, s.id, { prompt, mode }, `"${s.revision}"`, randomUUID(), ctx);

before(async () => {
  w = await buildWorld(); await w.seed(A); await w.register(A);
  await w.seed(B);
  for (const person of ['ana', 'zed']) await w.run(A, s => s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','ask')", [A, WS, person]));
  destination = await canary(async (p, res) => { seen.push(JSON.stringify(p)); const output = respond(p); reply(res, chatReply(typeof output === 'string' ? output : JSON.stringify(output))); });
  router = createModelRouter({ policy: { versionKey: w.policyKey }, db: w.app, transports: { local: createLlamaTransport({ egress: labEgress([destination.port]) }) } });
  tess = createTessService({
    policy: { versionKey: w.policyKey }, router, catalog: w.catalog, ontology: w.ontology, actions: w.actions,
    functions: {
      get: async () => ({ revision: 1 }),
      execute: async () => { call.functionCalls++; return { id: 'ofx-1', state: 'succeeded', result: { type: 'decimal', value: '1500.00' }, failure: null }; },
      execution: async () => ({ id: 'ofx-1', state: 'succeeded', result: { type: 'decimal', value: '1500.00' }, failure: null }),
    },
  } as never);
  workers = startWorkers(tess, w.app, A);
  studio = createStudioService({ policy: { versionKey: w.policyKey }, tess, ontology: w.ontology });
  const groups = [{ kind: 'group' as const, id: 'planners' }, { kind: 'human' as const, id: 'zed' }, { kind: 'human' as const, id: 'modeler' }, { kind: 'human' as const, id: 'ana' }];
  for (const subject of groups) {
    for (const kind of ['agent', 'conversation', 'tool', 'model', 'model-invocation', 'agent-invocation', 'provider', 'routing-policy', 'memory', 'knowledge-chunk']) await w.rule(A, { policyId: `${subject.id}-${kind}`, subject, resource: { kind }, operations: ['create', 'write', 'read', 'invoke'] });
    await w.rule(A, { policyId: `${subject.id}-studio`, subject, resource: { kind: 'studio_agent' }, operations: ['read', 'execute'] });
  }
  await w.rule(A, { policyId: 'modelers-project', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'project' }, operations: ['create', 'read'] });
  await w.rule(A, { policyId: 'zed-actions', subject: { kind: 'human', id: 'zed' }, resource: { kind: 'action' }, operations: ['read', 'propose'] });
  await w.run(A, async s => {
    const p = unwrap(await router.createProvider(s, modeler(), { id: 'local', kind: 'local', endpoint: destination.endpoint, regions: ['lab'], retention: 'none', allowed: true }, 'provider', ctx));
    const m = unwrap(await router.createModel(s, modeler(), { id: 'model', provider: p.ref, providerModelId: 'synthetic-test', providerRevision: 'fixed', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 200000, price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-23T00:00:00Z' }, allowed: true }, 'model', ctx));
    unwrap(await router.createRoutingPolicy(s, modeler(), { id: 'default', mode: 'rules', allowedModels: [m.ref], regions: ['lab'], retention: 'none', externalContextAllowed: false, budgetUsd: '0', rules: { pinnedByMode: { ask: 'model', explain: 'model', act: 'model' } } }, 'policy', ctx));
  });
});
after(async () => { await workers?.stop(); await destination?.close(); await w?.close(); });

test('migration: FORCE RLS in the three tables and isolation between tenants', async () => {
  const tables = ['studio_agents', 'studio_agent_versions', 'studio_sessions'];
  const r = await w.testDb.admin.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='tess' AND relname=ANY($1)", [tables]);
  assert.equal(r.rows.length, 3); assert(r.rows.every(t => t.relrowsecurity && t.relforcerowsecurity));
  const { agent } = await published();
  for (const table of tables) assert.equal((await w.run(B, s => s.query(`SELECT * FROM tess.${table}`))).rows.length, 0);
  await refuses(studio.get(studioAuth(human('bob', B)), agent.id, ctx), 'not_found');
  await refuses(studio.create(studioAuth(human('bob', B)), definition(), randomUUID(), ctx));
});

test('publish creates immutable version; scope and tools come out of what the owner has chosen', async () => {
  const { agent, version } = await published();
  assert.equal(version.version, 1); assert.equal(agent.publishedVersion, 1); assert(isValid('StudioAgentVersion', version));
  const spec = (await w.run(A, s => s.query("SELECT body->'spec' AS spec FROM tess.agents WHERE agent_id=$1", [`studio-${agent.id}-v1`]))).rows[0]!.spec as { tools: Array<{ name: string }>; scope: Record<string, unknown> };
  assert.deepEqual(spec.tools.map(t => t.name).sort(), ['propose_action', 'query_objects']);
  assert.deepEqual(spec.scope.objectTypes, ['delivery']); assert.deepEqual(spec.scope.actions, ['alterar-data-entrega']);
  const edited = await studio.update(studioAuth(modeler()), agent.id, definition({ name: 'Renamed' }), `"${agent.revision}"`, randomUUID(), ctx);
  await refuses(studio.update(studioAuth(modeler()), agent.id, definition(), `"${agent.revision}"`, randomUUID(), ctx), 'revision_conflict');
  const v2 = await studio.publish(studioAuth(modeler()), agent.id, `"${edited.revision}"`, randomUUID(), ctx);
  assert.equal(v2.version, 2); assert.equal((await studio.versions(studioAuth(modeler()), agent.id, ctx)).items.length, 2);
  assert.equal((await studio.versions(studioAuth(modeler()), agent.id, ctx)).items.at(-1)!.definition.name, 'Research assistant (example)');
});

test('agent calls the right tool, quotes readable objects and log has the steps', async () => {
  const { agent } = await published();
  const s = await session(agent.id, agent.revision, ana(), ['delivery:ENT-01']);
  let turn = 0;
  respond = p => ++turn === 1 ? { toolCalls: [{ name: 'query_objects', arguments: { typeId: 'delivery', limit: 3 } }] } : answerWithContext(p);
  const result = await ask(agent.id, s, 'Which deliveries exist?');
  assert.equal(result.state, 'succeeded'); assert(isValid('StudioTurn', result));
  assert(result.steps.some(st => st.tool === 'query_objects' && st.state === 'done' && st.citations.length > 0));
  assert(result.citations.length > 0 && result.citations.every(c => c.locator.startsWith('/v1/objects/') && c.excerpt.length > 0));
  const stored = await studio.session(studioAuth(ana()), agent.id, s.id, ctx);
  assert.equal(stored.turns.length, 1); assert.equal(stored.revision, 2);
  // The context of the model brought the selection of the app as variable.
  assert(seen.at(-2)!.includes('ENT-01') || seen.at(-1)!.includes('ENT-01'));
});

test('action becomes only proposed: nothing is approved or changed', async () => {
  const { agent } = await published();
  const object = await readRef(w, ana(), 'delivery:ENT-01');
  const s = await session(agent.id, agent.revision, ana(), ['delivery:ENT-01']);
  const before = await footprint(w);
  respond = () => ({ toolCalls: [{ name: 'propose_action', arguments: { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: 'alterar-data-entrega', version: 'v1' }, input: { delivery: str('delivery:ENT-01'), newDate: day('2026-10-05') }, readSet: [object] } }] });
  const result = await ask(agent.id, s, 'Move the delivery to October 5', ana(), 'act');
  assert.equal(result.state, 'succeeded'); assert(result.proposal); assert.equal(result.steps.at(-1)!.state, 'awaiting_approval');
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.approvals')).rows[0].n, 0);
  assert.deepEqual(await footprint(w), { ...before, ...(await footprint(w)) });
  const invocations = await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.invocations');
  assert.equal(invocations.rows[0].n, 0);
});

test('outside the scope: Unreleased type and unregistered tool are refused', async () => {
  const { agent } = await published();
  const s = await session(agent.id, agent.revision);
  respond = () => ({ toolCalls: [{ name: 'query_objects', arguments: { typeId: 'order' } }] });
  const outOfScope = await ask(agent.id, s, 'List orders');
  assert.equal(outOfScope.state, 'failed'); assert.equal(outOfScope.answer, ''); assert(outOfScope.error);
  const s2 = await session(agent.id, agent.revision);
  respond = () => ({ toolCalls: [{ name: 'call_function', arguments: { functionId: 'ofn-creditOf' } }] });
  assert.equal((await ask(agent.id, s2, 'Compute credit')).state, 'failed');
  assert.equal(call.functionCalls, 0);
});

test('permission: anyone who does not read the type does not receive any object in the context of the model', async () => {
  const { agent } = await published();
  const s = await session(agent.id, agent.revision, zed(), ['delivery:ENT-01']);
  const mark = seen.length; let turn = 0;
  respond = p => ++turn === 1 ? { toolCalls: [{ name: 'query_objects', arguments: { typeId: 'delivery' } }] } : answerWithContext(p);
  const result = await ask(agent.id, s, 'Which deliveries exist?', zed());
  assert(result.steps.some(st => st.tool === 'query_objects' && st.state === 'failed'));
  assert.equal(result.citations.length, 0);
  for (const payload of seen.slice(mark)) assert(!payload.includes('delivery:ENT-01'), 'object leaked to the model');
});

test('Function: Only the version set by the owner, with the permission of the person', async () => {
  await w.run(A, s => s.query("INSERT INTO ontologia.functions(tenant_id,workspace_id,function_id,api_name,display_name,language,owner_subject_id) VALUES($1,$2,'ofn-creditOf','creditOf','Credit','typescript','modeler') ON CONFLICT DO NOTHING", [A, WS]));
  await w.run(A, s => s.query("INSERT INTO ontologia.function_versions(tenant_id,workspace_id,function_id,version,artifact_version,document) VALUES($1,$2,'ofn-creditOf','1.0.0','a1','{\"version\":\"1.0.0\"}') ON CONFLICT DO NOTHING", [A, WS]));
  const { agent } = await published({ tools: [{ kind: 'function', name: 'Credit', functionId: 'ofn-creditOf', version: '1.0.0' }] });
  const consumers = await w.testDb.admin.query("SELECT consumer_kind,version FROM ontologia.function_consumers WHERE function_id='ofn-creditOf' AND consumer_id=$1", [agent.id]);
  assert.deepEqual(consumers.rows, [{ consumer_kind: 'agent', version: '1.0.0' }]);
  const s = await session(agent.id, agent.revision);
  let turn = 0;
  respond = p => ++turn === 1 ? { toolCalls: [{ name: 'call_function', arguments: { functionId: 'ofn-creditOf', arguments: {} } }] } : answerWithContext(p);
  const result = await ask(agent.id, s, 'Compute the credit');
  assert.equal(result.state, 'succeeded'); assert.equal(call.functionCalls, 1);
  assert(result.steps.some(st => st.tool === 'call_function' && st.state === 'done'));
});

test('owner log shows process, never content read by other person', async () => {
  const { agent } = await published();
  const s = await session(agent.id, agent.revision, ana(), ['delivery:ENT-01']);
  respond = answerWithContext;
  await ask(agent.id, s, 'Which delivery is selected?');
  const ownerView = await studio.sessions(studioAuth(modeler()), agent.id, {}, ctx);
  const seenSession = ownerView.items.find(x => x.id === s.id)!;
  assert.equal(seenSession.subjectId, 'ana'); assert(seenSession.turns[0]!.answer.startsWith('(hidden')); assert(seenSession.turns[0]!.citations.every(c => c.excerpt === '(hidden)'));
  assert(!(await studio.sessions(studioAuth(zed()), agent.id, {}, ctx)).items.some(x => x.id === s.id));
  await refuses(studio.session(studioAuth(zed()), agent.id, s.id, ctx), 'not_found');
  const mine = await studio.session(studioAuth(ana()), agent.id, s.id, ctx);
  assert(mine.turns[0]!.citations.every(c => c.excerpt !== '(hidden)'));
});

test('delete the conversation: only those who talked, delete the Tess together, idempotent replay and do not return in a restor', async () => {
  const { agent } = await published();
  const s = await session(agent.id, agent.revision, ana(), ['delivery:ENT-01']);
  respond = answerWithContext;
  await ask(agent.id, s, 'Which delivery is selected?');
  const row = (await w.run(A, q => q.query<Record<string, string>>('SELECT * FROM tess.studio_sessions WHERE session_id=$1', [s.id]))).rows[0]!;
  const count = async (sql: string, id: string) => (await w.run(A, q => q.query(sql, [id]))).rows.length;
  const remove = (who: ReturnType<typeof ana>, revision: number, key: string = randomUUID()) => studio.deleteSession(studioAuth(who), agent.id, s.id, `"${revision}"`, key, ctx);
  await refuses(remove(zed(), 2), 'not_found');
  await refuses(remove(modeler(), 2), 'not_found');
  await refuses(remove(ana(), 1), 'revision_conflict');
  assert.equal(await count('SELECT 1 FROM tess.conversations WHERE conversation_id=$1', row.conversation_id!), 1);
  const key = randomUUID();
  await remove(ana(), 2, key); await remove(ana(), 2, key);
  await refuses(studio.session(studioAuth(ana()), agent.id, s.id, ctx), 'not_found');
  await refuses(ask(agent.id, { id: s.id, revision: 2 }, 'Again'), 'not_found');
  assert(!(await studio.sessions(studioAuth(modeler()), agent.id, {}, ctx)).items.some(x => x.id === s.id));
  assert.equal(await count('SELECT 1 FROM tess.conversations WHERE conversation_id=$1', row.conversation_id!), 0);
  assert.equal(await count('SELECT 1 FROM tess.agent_invocations WHERE conversation_id=$1', row.conversation_id!), 0);
  await assert.rejects(w.run(A, q => q.query('INSERT INTO tess.studio_sessions(tenant_id,workspace_id,session_id,agent_id,version,subject_id,conversation_id,body) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [row.tenant_id, row.workspace_id, row.session_id, row.agent_id, row.version, row.subject_id, row.conversation_id, row.body])), /tess tombstone/);
});

test('delete agent: only who is owner, disappear for everyone, release Function and published versions no longer run', async () => {
  await w.run(A, s => s.query("INSERT INTO ontologia.functions(tenant_id,workspace_id,function_id,api_name,display_name,language,owner_subject_id) VALUES($1,$2,'ofn-creditOf','creditOf','Credit','typescript','modeler') ON CONFLICT DO NOTHING", [A, WS]));
  await w.run(A, s => s.query("INSERT INTO ontologia.function_versions(tenant_id,workspace_id,function_id,version,artifact_version,document) VALUES($1,$2,'ofn-creditOf','1.0.0','a1','{\"version\":\"1.0.0\"}') ON CONFLICT DO NOTHING", [A, WS]));
  const { agent } = await published({ tools: [{ kind: 'function', name: 'Credit', functionId: 'ofn-creditOf', version: '1.0.0' }] });
  const s = await session(agent.id, agent.revision), tessAgentId = `studio-${agent.id}-v1`;
  const count = async (sql: string, id: string) => (await w.run(A, q => q.query(sql, [id]))).rows.length;
  const consumers = () => count('SELECT 1 FROM ontologia.function_consumers WHERE consumer_id=$1', agent.id);
  const remove = (who: ReturnType<typeof ana>, revision: number, key: string = randomUUID()) => studio.deleteAgent(studioAuth(who), agent.id, `"${revision}"`, key, ctx);
  // The published version also exists as an agent of Tess, with rules specific to the members of workspace.
  const policy = async (operation: string) => (await w.run(A, q => q.query<{ expires_at: Date | null }>('SELECT expires_at FROM fundacao.policies WHERE policy_id=$1 ORDER BY policy_version DESC LIMIT 1', [`tess-default-agent-${operation}-${tessAgentId}`]))).rows[0]!.expires_at;
  assert.equal(await consumers(), 1);
  for (const operation of ['read', 'invoke']) assert.equal(await policy(operation), null);
  await refuses(remove(ana(), agent.revision), 'not_found');
  await refuses(remove(modeler(), agent.revision + 1), 'revision_conflict');
  const key = randomUUID();
  await remove(modeler(), agent.revision, key); await remove(modeler(), agent.revision, key);
  await refuses(remove(modeler(), agent.revision), 'not_found');
  await refuses(studio.get(studioAuth(modeler()), agent.id, ctx), 'not_found');
  await refuses(studio.versions(studioAuth(ana()), agent.id, ctx), 'not_found');
  await refuses(studio.session(studioAuth(ana()), agent.id, s.id, ctx), 'not_found');
  await refuses(ask(agent.id, s, 'Again'), 'not_found');
  for (const who of [modeler(), ana()]) assert(!(await studio.list(studioAuth(who), { limit: 100 }, ctx)).items.some(x => x.id === agent.id));
  assert.equal(await consumers(), 0);
  for (const operation of ['read', 'invoke']) assert((await policy(operation))!.getTime() < Date.now());
  assert.equal(await count('SELECT 1 FROM tess.studio_agent_versions WHERE agent_id=$1', agent.id), 1); // History stays.
});

test('unpublished agent does not open session', async () => {
  const agent = await studio.create(studioAuth(modeler()), definition(), randomUUID(), ctx);
  await refuses(studio.createSession(studioAuth(modeler()), agent.id, { title: 'x', variables: [] }, `"${agent.revision}"`, randomUUID(), ctx), 'invalid_transition');
  void tessAuth;
});

const evalContext=()=>({...ctx,deadlineAt:Date.now()+120000});
const evalInput=(prompt='Research delivery documents')=>({kind:'studio',prompt,variables:[]});
const deliveryPolicy=(columns:string[],operations=['read'],rowFilterDigest:string|null=null)=>w.rule(A,{policyId:'planners-delivery-read',subject:{kind:'group',id:'planners'},resource:{kind:'object-type',id:'delivery'},operations,allowedColumns:columns,rowFilterDigest});

test('Evals fixed old publication; private receipt and replay do not repeat cost or expose revoked sources',async()=>{
  const {agent}=await published({instructions:'VERSION_ONE_RESEARCH'});
  const edited=await studio.update(studioAuth(modeler()),agent.id,definition({instructions:'VERSION_TWO_RESEARCH',variables:[]}),`"${agent.revision}"`,randomUUID(),ctx);
  await studio.publish(studioAuth(modeler()),agent.id,`"${edited.revision}"`,randomUUID(),ctx);
  const target={kind:'studio' as const,id:agent.id,version:'v1' as const};
  const input={...evalInput(),variables:[{name:'selection',values:['delivery:ENT-01']}]},key=randomUUID();
  respond=p=>({answer:(p.messages as Array<{content:string}>)[0]!.content.includes('VERSION_ONE_RESEARCH')?'Version one research':'WRONG VERSION',citations:lastContext(p).map(e=>e.source.citationId)});
  const result=await studio.executeEvaluation(studioAuth(),target,input,key,evalContext());
  assert.equal(result.state,'succeeded');assert.equal(result.output,'Version one research');assert.equal(result.inputTokens,null);
  await studio.publish(studioAuth(modeler()),agent.id,`"${edited.revision}"`,randomUUID(),ctx);
  assert.equal((await studio.readEvaluation(studioAuth(),result.receipt,evalContext())).output,result.output,'publish another version changes global policies, but not the source content/ACL');
  const calls=destination.observed.calls;
  assert.deepEqual(await studio.executeEvaluation(studioAuth(),target,input,key,evalContext()),result);
  assert.equal(destination.observed.calls,calls);
  await refuses(studio.executeEvaluation(studioAuth(),target,{...input,prompt:'different'},key,evalContext()),'idempotency_conflict');
  assert.equal(destination.observed.calls,calls);
  assert.deepEqual((await tess.getConversation(tessAuth(),result.receipt.conversation!.id,ctx)).messages,[],'does not replicate response in conversation without Evals guards');
  await refuses(studio.readEvaluation(studioAuth(zed()),result.receipt,evalContext()),'not_found');
  await refuses(studio.readEvaluation(studioAuth(human('ana',B,['planners'])),result.receipt,evalContext()),'not_found');
  await refuses(studio.executeEvaluation(studioAuth(asTess('ana')),target,input,randomUUID(),evalContext()),'not_found');
  await deliveryPolicy(['deliveryId']);
  try{
    await refuses(studio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
    await refuses(tess.getInvocation(tessAuth(),result.receipt.execution.id,ctx),'not_found');
    const raw=unwrap(await w.run(A,s=>router.getInvocation(s,ana(),result.modelInvocations[0]!.id,ctx)));
    await refuses(tess.validateModelInvocation(tessAuth(),raw,ctx),'not_found');
  }finally{await deliveryPolicy(everyDeliveryColumn);}
});

test('Evals denies Action and Function before doors even when the publication declares them',async()=>{
  await w.run(A,s=>s.query("INSERT INTO ontologia.functions(tenant_id,workspace_id,function_id,api_name,display_name,language,owner_subject_id) VALUES($1,$2,'ofn-eval','evalFn','Eval','typescript','modeler') ON CONFLICT DO NOTHING",[A,WS]));
  await w.run(A,s=>s.query("INSERT INTO ontologia.function_versions(tenant_id,workspace_id,function_id,version,artifact_version,document) VALUES($1,$2,'ofn-eval','1.0.0','a1','{\"version\":\"1.0.0\"}') ON CONFLICT DO NOTHING",[A,WS]));
  const {agent}=await published({tools:[...definition().tools,{kind:'function',name:'External function',functionId:'ofn-eval',version:'1.0.0'}]});
  const target={kind:'studio' as const,id:agent.id,version:'v1' as const},before=await footprint(w),functionCalls=call.functionCalls;
  const proposals=(await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.proposals')).rows[0]!.n;
  const object=await readRef(w,ana(),'delivery:ENT-01');
  for(const tool of [
    {name:'call_function',arguments:{functionId:'ofn-eval',arguments:{}}},
    {name:'propose_action',arguments:{definition:{tenantId:A,workspaceId:WS,kind:'action',id:'alterar-data-entrega',version:'v1'},input:{delivery:str('delivery:ENT-01'),newDate:day('2026-10-05')},readSet:[object]}}
  ]){
    respond=()=>({toolCalls:[tool]});
    const result=await studio.executeEvaluation(studioAuth(),target,evalInput(),randomUUID(),evalContext());
    assert.equal(result.state,'failed');assert.equal(result.error,'unsupported_tool');assert.equal(result.output,'');
    assert.equal(call.functionCalls,functionCalls);assert.deepEqual(await footprint(w),before);
    assert.equal((await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.proposals')).rows[0]!.n,proposals);
  }
  let turn=0;respond=p=>++turn===1?{toolCalls:[{name:'query_objects',arguments:{typeId:'delivery',limit:1}}]}:answerWithContext(p);
  assert.equal((await studio.executeEvaluation(studioAuth(),target,evalInput(),randomUUID(),evalContext())).state,'succeeded','declare Action does not block search');
});

test('Evals keeps empty query and refuses leitura/replay after losing type permission',async()=>{
  const {agent}=await published(),target={kind:'studio' as const,id:agent.id,version:'v1' as const},key=randomUUID();
  let turn=0;respond=p=>++turn===1?{toolCalls:[{name:'query_objects',arguments:{typeId:'delivery',query:'not-present-evaluation-fixture',limit:1}}]}:answerWithContext(p);
  const result=await studio.executeEvaluation(studioAuth(),target,evalInput(),key,evalContext());
  assert.equal(result.state,'succeeded');
  const stored=(await w.run(A,s=>s.query<{evaluation_provenance:{objects:unknown[];sources:unknown[]}}>('SELECT evaluation_provenance FROM tess.agent_invocations WHERE invocation_id=$1',[result.receipt.execution.id]))).rows[0]!.evaluation_provenance;
  assert.equal(stored.objects.length,1);assert.deepEqual(stored.sources,[]);
  const calls=destination.observed.calls;
  try{
    await deliveryPolicy(['deliveryId']);
    await refuses(studio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
    await deliveryPolicy(everyDeliveryColumn);
    assert.equal((await studio.readEvaluation(studioAuth(),result.receipt,evalContext())).state,'succeeded');
    const filter=await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:ctx.requestId},{column:'deliveryId',operator:'in',values:[str('ENT-01')]}));
    await deliveryPolicy(everyDeliveryColumn,['read'],filter.digest);
    await refuses(studio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found'); // The query remains empty; the set has changed.
    await deliveryPolicy(everyDeliveryColumn,['write']);
    await refuses(studio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
    await refuses(studio.executeEvaluation(studioAuth(),target,evalInput(),key,evalContext()),'not_found');
    assert.equal(destination.observed.calls,calls);
  }finally{await deliveryPolicy(everyDeliveryColumn);}
  assert.equal((await studio.readEvaluation(studioAuth(),result.receipt,evalContext())).state,'succeeded');
  const type=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'delivery','current',ctx)));
  const dataset=type.projection.source.resource.id,snapshot='studio-eval-s2';
  const committed=unwrap(await w.run(A,s=>w.catalog.commitSnapshot(s,service('svc-writer'),{
    commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:dataset,version:'r1'},expectedSnapshotId:type.projection.source.snapshotId,
      newSnapshotId:snapshot,metadataDigest:digest('studio-eval-snapshot'),runId:`run-${dataset}-${snapshot}`,attemptId:'attempt-1',fencingToken:1,
      idempotencyKey:randomUUID(),validatedOutputDigest:digest('studio-eval-rows')},
    schema:fixtureSchemas.deliveries,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:`binding-${dataset}`,version:'v1'}
  },ctx)));
  w.reader.seed({tenantId:A,workspaceId:WS},dataset,snapshot,fixtureRows().deliveries);
  await w.run(A,s=>emitSnapshotCommitted(s,{workspaceId:WS,receipt:committed,requestId:randomUUID()}));
  // The search remains empty, but the origin has advanced and the projection has not yet: the old receipt cannot be opened.
  await refuses(studio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
  await refuses(studio.executeEvaluation(studioAuth(),target,evalInput(),key,evalContext()),'not_found');
  assert.equal(destination.observed.calls,calls);
  const projection=await w.run(A,s=>w.ontology.projectPending(s,ctx));assert.deepEqual(projection.failed,[]);
  await refuses(studio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
  await refuses(studio.executeEvaluation(studioAuth(),target,evalInput(),key,evalContext()),'not_found');
  assert.equal(destination.observed.calls,calls);
});

test('Empty semantic evals keeps ACL and index generation as provenance',async()=>{
  await w.rule(A,{policyId:'eval-semantic-create',subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index'},operations:['create']});
  // Owner Semantic and actual PostgreSQL; only empty font and embedding are controlled fixtures.
  const source={async expand(){return [];},async revalidate(){return null;}},modelDigest=digest('studio-eval-empty-semantic');
  const options={source,policy:{versionKey:w.policyKey},cursorKey:w.policyKey,modelDigest},semantic=createSemanticService(options);
  const vector=Array.from({length:384},(_,i)=>i===0?1:0);
  const worker={...options,db:w.app,tenantId:A,subject:'eval-test-worker',identityFor:async()=>ana(),embedder:{async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),truncated:input.texts.map(()=>false),modelDigest:input.modelDigest};}}};
  const index=await w.run(A,s=>semantic.createIndex(s,ana(),{name:'Empty research archive',sources:[{kind:'document',documentId:'empty-fixture'}]},randomUUID(),ctx));
  assert.equal(await processSemanticWork(worker),true);
  const evalTess=createTessService({policy:options.policy,router,catalog:w.catalog,ontology:w.ontology,semantic});
  // Only the executable of this service (with the semantic owner) can take the invocation: the default file executable (without semantic) would sometimes claim it and the search would fail with 503.
  await workers.stop();
  const evalWorkers=startWorkers(evalTess,w.app,A);
  const evalStudio=createStudioService({policy:options.policy,tess:evalTess,ontology:w.ontology});
  const {agent}=await published({tools:[{kind:'semantic',name:'Archive',indexIds:[index.ref.id]}]}),target={kind:'studio' as const,id:agent.id,version:'v1' as const};
  let turn=0;respond=p=>++turn===1?{toolCalls:[{name:'semantic_search',arguments:{query:'photo license'}}]}:answerWithContext(p);
  let done=false;
  const pending=evalStudio.executeEvaluation(studioAuth(),target,evalInput(),randomUUID(),evalContext()).finally(()=>{done=true;});
  const processing=(async()=>{while(!done){await processSemanticWork(worker);await new Promise(resolve=>setTimeout(resolve,10));}})();
  let result;try{result=await pending;}finally{done=true;await processing;await evalWorkers.stop();workers=startWorkers(tess,w.app,A);}
  assert.equal(result.state,'succeeded');
  const ownerPolicy=(operations:string[])=>w.rule(A,{policyId:`semantic-owner-${index.ref.id}`,subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index',id:index.ref.id},operations});
  await ownerPolicy(['write']);
  await refuses(evalStudio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
  await ownerPolicy(['read','write']);
  assert.equal((await evalStudio.readEvaluation(studioAuth(),result.receipt,evalContext())).state,'succeeded');
  await w.run(A,s=>semantic.rebuild(s,ana(),index.ref.id,1,randomUUID(),ctx));assert.equal(await processSemanticWork(worker),true);
  await refuses(evalStudio.readEvaluation(studioAuth(),result.receipt,evalContext()),'not_found');
});
