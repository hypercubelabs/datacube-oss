// DAT-126: Function calculated rule (fixed version) and external effects after Approve, in actual PostgreSQL. Function is simulated by the port (the sandbox is from owner
// Functions and has proof of it); the rest is real: ontology, Actions, notification destinations with safe, queue and gateway worker (only the final transport is false).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ActionInputs, ObjectRef, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { assertValid, isValid } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy, operationsFor } from '@datacube/policy';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { bindFunctionConsumer, functionConsumerNotices } from '@datacube/functions';
import { createNotificationsService } from '@datacube/notifications';
import { notificationVault } from '@datacube/notifications/vault';
import { createNotificationTransport, NotificationTransportError } from '@datacube/notifications/transport';
import type { NotificationEvent } from '@datacube/notifications/transport';
import { createNotificationScanner, createNotificationWorker } from '@datacube/notifications/worker';
import { A, B, WS, buildWorld, ctx, modeler, human, readRef, refusalOf, rows } from './world.ts';
import type { World } from './world.ts';
import { createActionsService, unwrap } from '../../src/index.ts';
import type { ActionFunctionsPort, ActionsService, FunctionEdit } from '../../src/index.ts';

let w: World, actions: ActionsService, seq = 0;
const next = () => String(++seq);
const ana = () => human('ana', A, ['planners']);
const bia = () => human('bia', A, ['planners']);
const admin = () => human('admin', A, ['admin']);
const date = (value: string) => ({ type: 'date' as const, value });

// --- Simulated function: each published version is a pure function of arguments ---
const published = new Map<string, (args: Record<string, any>) => FunctionEdit[]>();
const executions = new Map<string, { subject: string; functionId: string; version: string; args: Record<string, unknown>; edits: FunctionEdit[]; createdAt: Date }>();
const requestedVersions: string[] = [];
published.set('ofn-shipRule@1.0.0', args => [{ op: 'modifyObject', typeId: 'delivery', objectId: args.delivery.objectId, properties: { operationalDate: date('2026-11-01') } }]);
published.set('ofn-shipRule@1.1.0', args => [{ op: 'modifyObject', typeId: 'delivery', objectId: args.delivery.objectId, properties: { operationalDate: date('2026-12-01') } }]);
published.set('ofn-badRule@1.0.0', () => [{ op: 'modifyObject', typeId: 'delivery', objectId: 'delivery:ENT-03', properties: { operationalDate: date('2026-12-01') } }]);
const signature = { parameters: [{ name: 'delivery', type: 'object', objectType: 'delivery' }], output: { type: 'ontologyEdits' }, deprecated: false } as const;
const fakeFunctions: ActionFunctionsPort = {
  async inspect(_s, _who, functionId, version) { return published.has(`${functionId}@${version}`) ? (signature as never) : null; },
  async start(_s, who, functionId, version, args) {
    requestedVersions.push(`${functionId}@${version}`);
    const id = `ofx-${next()}`;
    executions.set(id, { subject: who.principal.subjectId, functionId, version, args, edits: published.get(`${functionId}@${version}`)!(args as never), createdAt: new Date() });
    return id;
  },
  async result(_s, who, id) {
    const e = executions.get(id);
    if (!e || e.subject !== who.principal.subjectId) return null;
    return { arguments: e.args, execution: { id, functionId: e.functionId, mode: 'call', version: e.version, state: 'succeeded', createdAt: e.createdAt.toISOString(), result: { type: 'ontologyEdits', edits: e.edits } } as never };
  },
  bind: (s, workspaceId, functionId, b) => bindFunctionConsumer(s, workspaceId, functionId, { kind: 'action', id: b.id, name: b.name, version: b.version, resourceKind: 'action' }),
  unbind: async () => {},
};

// --- Real notifications with false final transport ---
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
const vault = notificationVault(secrets);
const transport = createNotificationTransport({ proxy: 'http://localhost:8080', hosts: ['notify.example.test:443'] });
let notifications: ReturnType<typeof createNotificationsService>;
let destinationId: string;
const sent: Array<{ type: string; event: NotificationEvent }> = [];
let failWith: NotificationTransportError | null = null;
let worker: ReturnType<typeof createNotificationWorker>, scanner: ReturnType<typeof createNotificationScanner>;

before(async () => {
  w = await buildWorld();
  await w.seed(A); await w.seed(B);
  await w.rule(A, { policyId: 'modelers-actions-all', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'action' }, operations: ['create', 'read', 'propose', 'approve', 'invoke'] });
  await w.rule(A, { policyId: 'workspace-admin', subject: { kind: 'group', id: 'admin' }, resource: { kind: 'project' }, operations: ['read', 'create', 'write', 'delete'] });
  const policy = { versionKey: w.policyKey };
  const source = { read: async (s: any, i: ResolvedIdentity, ref: { kind: string; id: string }) => {
    if (ref.kind !== 'action') return null;
    const e = await actions.invocationEvent(s, i, ref.id, ctx);
    return e && { name: e.name, state: e.state, link: `https://datacube.example.test/#/actions/${e.actionId}` };
  } };
  notifications = createNotificationsService({ policy, vault, transport, source: source as never });
  actions = createActionsService({
    ontology: w.ontology, policy, functions: fakeFunctions,
    notifications: {
      destinationType: (s, who, id, c) => notifications.destinationType(s, who, id, c),
      enqueue: (s, who, d, inv, key, c) => notifications.enqueueAction(s, who, { destinationId: d, invocationId: inv }, key, c),
      status: (s, ws, ids) => notifications.deliveryStatus(s, ws, ids),
    },
  });
  await w.testDb.admin.query("INSERT INTO ontologia.functions (tenant_id, workspace_id, function_id, api_name, display_name, language, owner_subject_id) VALUES ($1,$2,'ofn-shipRule','shipRule','Ship rule','typescript','modeler'),($1,$2,'ofn-badRule','badRule','Bad rule','typescript','modeler')", [A, WS]);
  for (const [id, versions] of [['ofn-shipRule', ['1.0.0', '1.1.0']], ['ofn-badRule', ['1.0.0']]] as const) for (const v of versions) await w.testDb.admin.query("INSERT INTO ontologia.function_versions (tenant_id, workspace_id, function_id, version, artifact_version, document) VALUES ($1,$2,$3,$4,$5,'{}')", [A, WS, id, v, 'v' + v]);
  const created = await w.run(A, s => notifications.create(s, admin(), { name: 'Operations', type: 'webhook', config: { type: 'webhook', url: 'https://notify.example.test/secret-sentinel-token' } }, 'dest', ctx));
  destinationId = created.id;
  await w.run(A, s => publishPolicy(s, { actor: admin().principal, requestId: 'grant' }, { policyId: 'ana-uses-destination', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'notification_destination', id: destinationId }, operations: operationsFor('notification_destination', 'run') }));
  await w.run(A, s => publishPolicy(s, { actor: admin().principal, requestId: 'grant2' }, { policyId: 'modelers-use-destination', workspaceId: WS, subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'notification_destination', id: destinationId }, operations: operationsFor('notification_destination', 'run') }));
  scanner = createNotificationScanner({ connectionString: w.testDb.systemUrl });
  worker = createNotificationWorker({ db: w.app, scanner, ratePerMinute: 60,
    prepare: async (s, c, context) => {
      const who = human(c.createdBy, A, ['planners']);
      const event = await source.read(s, who, c.source);
      return { config: await vault.open(s, who.principal, context.requestId, c.secretRef), event: event! };
    },
    transport: { send: async (config, event, hooks) => { await hooks.beforeSend(); if (failWith) throw failWith; sent.push({ type: config.type, event: { ...event } }); } } });
});
after(async () => { await worker?.close(); await scanner?.close(); await w?.close(); });

const tick = async () => { await w.testDb.admin.query("UPDATE acoes.notification_deliveries SET next_at=clock_timestamp()-interval '1 second' WHERE state='queued'"); await worker.tick(); };
const spec = (version = '1.0.0', functionId = 'ofn-shipRule', effects = true): RulesActionDefinitionRequest => ({
  actionId: `ship-${next()}`, parameters: [{ name: 'delivery', kind: 'object', typeId: 'delivery', required: true }],
  rules: [{ kind: 'function', functionId, version, arguments: { delivery: { parameter: 'delivery' } } }],
  ...(effects ? { effects: [{ kind: 'notification' as const, destinationId, label: 'Notify operations' }] } : {}),
});
const register = (s: RulesActionDefinitionRequest) => w.run(A, async c => unwrap(await actions.registerDefinition(c, modeler(), s, ctx)));
const proposeWith = async (who: ResolvedIdentity, actionId: string, objectId = 'delivery:ENT-01', key = `p-${next()}`) => {
  const ref = await readRef(w, who, objectId);
  const request = { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: actionId, version: 'current' }, input: {}, inputs: [{ delivery: { object: ref } }] as ActionInputs[], readSet: [ref] };
  const runs = await w.run(A, async s => unwrap(await actions.startFunctionRuns(s, who, request, key, ctx)));
  return { runs, request, key, who };
};
const propose = async (p: Awaited<ReturnType<typeof proposeWith>>, runs = p.runs, key = p.key) => w.run(A, async s => unwrap(await actions.createProposal(s, p.who, { ...p.request, functionRuns: runs }, key, ctx)));
async function apply(who: ResolvedIdentity, proposal: Awaited<ReturnType<typeof propose>>) {
  const approval = await w.run(A, async s => unwrap(await actions.decideProposal(s, who, proposal.value.ref.id, { previewDigest: proposal.value.previewDigest, inputDigest: proposal.value.inputDigest, decision: 'approve' }, proposal.revision, `ap-${next()}`, ctx)));
  return w.run(A, async s => unwrap(await actions.invoke(s, who, { proposal: proposal.value.ref, approval: approval.value.ref, expectedPreviewDigest: proposal.value.previewDigest }, `inv-${next()}`, ctx)));
}
const operationalDate = async (id: string) => unwrap(await w.run(A, s => w.ontology.getObject(s, modeler(), id, ctx))).properties.operationalDate;

test('rule by Function: correct editions in previous, fixed version respected, registered consumer, nothing recorded before Approv', async () => {
  const s = spec();
  const def = await register(s);
  assert.deepEqual(def.value.rules?.[0]?.kind, 'function');
  assert.equal(def.value.effects?.length, 1);
  assert.deepEqual((await w.run(A, c => functionConsumerNotices(c, WS, 'action', s.actionId))).map(n => [n.functionId, n.version]), [['ofn-shipRule', '1.0.0']]);
  // The 1.1.0 version exists and calculates another value, but the 1.0.0 fixed rule.
  const p = await proposeWith(ana(), s.actionId);
  assert.deepEqual(requestedVersions.at(-1), 'ofn-shipRule@1.0.0');
  const proposal = await propose(p);
  assert.ok(isValid('ActionProposal', proposal.value));
  assert.deepEqual(proposal.value.edits?.map(e => [e.kind, e.objectId, e.properties.operationalDate, e.entry, e.rule]), [['modifyObject', 'delivery:ENT-01', date('2026-11-01'), 0, 0]]);
  assert.deepEqual(proposal.value.functionRuns?.map(r => [r.functionId, r.version, r.edits]), [['ofn-shipRule', '1.0.0', 1]]);
  assert.notDeepEqual(await operationalDate('delivery:ENT-01'), date('2026-11-01'));
  // Execution of another version, of another person or other arguments is not valid.
  const other = executions.size + 1000;
  executions.set(`ofx-v11-${other}`, { subject: 'ana', functionId: 'ofn-shipRule', version: '1.1.0', args: p.runs['0:0'] ? executions.get(p.runs['0:0']!)!.args : {}, edits: published.get('ofn-shipRule@1.1.0')!(executions.get(p.runs['0:0']!)!.args as never), createdAt: new Date() });
  assert.equal((await refusalOf(propose(p, { '0:0': `ofx-v11-${other}` }, 'k-ver'))).status, 422, 'different version of the fix');
  const foreign = await proposeWith(bia(), s.actionId, 'delivery:ENT-01');
  assert.equal((await refusalOf(propose(p, foreign.runs, 'k-foreign'))).status, 404, 'execution of another person does not appear');
  const differentArgs = await proposeWith(ana(), s.actionId, 'delivery:ENT-02');
  assert.equal((await refusalOf(propose(p, differentArgs.runs, 'k-args'))).status, 422, 'arguments different from those of the rule');
  assert.equal((await refusalOf(propose(p, {}, 'k-empty'))).status, 422, 'no result of Function no proposal');
});

test('Function that moves object outside Action is rejected with friendly phrase; definition only accepts Published Function and usable destination', async () => {
  const bad = await register(spec('1.0.0', 'ofn-badRule', false));
  const p = await proposeWith(ana(), bad.value.ref.id);
  const refusal = await refusalOf(propose(p));
  assert.equal(refusal.status, 422);
  assert.match(String(refusal.extras?.message), /not passed to the Action/);
  assert.equal((await refusalOf(register(spec('9.9.9')))).status, 404, 'non-existent version');
  const noDestination = { ...spec(), effects: [{ kind: 'notification' as const, destinationId: 'nope', label: 'x' }] };
  assert.equal((await refusalOf(register(noDestination))).status, 422);
  const mismatch = { ...spec(), parameters: [{ name: 'delivery', kind: 'object' as const, typeId: 'order', required: true }] };
  assert.equal((await refusalOf(register(mismatch))).status, 422, 'parameter type other than Function');
});

test('notice only after the invocation confirmed, with receipt; failure recorded without undoing the edition; referral; no secret on receipt', async () => {
  const def = await register(spec());
  const deliveries = async () => Number((await rows(w, 'SELECT count(*)::int n FROM acoes.notification_deliveries'))[0].n);
  // Proposition and Approves send nothing.
  const p = await propose(await proposeWith(ana(), def.value.ref.id));
  const before = await deliveries();
  const approval = await w.run(A, async s => unwrap(await actions.decideProposal(s, ana(), p.value.ref.id, { previewDigest: p.value.previewDigest, inputDigest: p.value.inputDigest, decision: 'approve' }, p.revision, `ap-${next()}`, ctx)));
  assert.equal(await deliveries(), before);
  const invocation = await w.run(A, async s => unwrap(await actions.invoke(s, ana(), { proposal: p.value.ref, approval: approval.value.ref, expectedPreviewDigest: p.value.previewDigest }, `inv-${next()}`, ctx)));
  assert.deepEqual(await operationalDate('delivery:ENT-01'), date('2026-11-01'));
  assert.equal(await deliveries(), before + 1);
  let receipt = invocation.value.effects![0]!;
  assert.deepEqual([receipt.state, receipt.attempts, receipt.destinationType, receipt.canResend], ['queued', 0, 'webhook', false]);
  const currentProposal=unwrap(await w.run(A,s=>actions.getProposal(s,ana(),p.value.ref.id,ctx)));
  assert.equal((await refusalOf(w.run(A,s=>actions.setProposalArchived(s,ana(),p.value.ref.id,{archived:true,expectedProposalRevision:currentProposal.revision},1,'pending-delivery',ctx)))).status,409);
  assert.equal((await refusalOf(w.run(A,s=>actions.setActionArchived(s,modeler(),def.value.ref.id,{archived:true,expectedDefinitionVersion:def.revision},1,'action-pending-delivery',ctx)))).status,409);
  // First delivery fails for good (destiny denied by gateway): the edition continues, the receipt shows failure and can resend.
  failWith = new NotificationTransportError('destination_denied');
  await tick();
  const read = async () => w.run(A, async s => unwrap(await actions.getInvocation(s, ana(), invocation.value.ref.id, ctx)).value.effects![0]!);
  receipt = await read();
  assert.deepEqual([receipt.state, receipt.canResend], ['failed', true]);
  assert.match(receipt.summary, /change to the objects was kept/);
  assert.deepEqual(await operationalDate('delivery:ENT-01'), date('2026-11-01'));
  assert.equal(sent.length, 0);
  let release!:()=>void,locked!:()=>void,waiting!:()=>void;
  const hold=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>locked=r),attempt=new Promise<void>(r=>waiting=r);
  const deleting=w.run(A,async s=>{await s.query('SELECT proposal_id FROM acoes.proposals WHERE proposal_id=$1 FOR UPDATE',[p.value.ref.id]);locked();await hold;return unwrap(await actions.setProposalArchived(s,ana(),p.value.ref.id,{archived:true,expectedProposalRevision:currentProposal.revision},1,'archive-after-failure',ctx));});await ready;
  const resending=w.run(A,s=>actions.resendEffect({...s,query:(text,values)=>{if(text.includes('FROM acoes.proposals')&&text.includes('FOR UPDATE'))waiting();return s.query(text,values);}},ana(),receipt.id,ctx));await attempt;release();const archived=await deleting;
  assert.equal((await refusalOf(Promise.resolve(await resending))).status,404,'Resend competitor awaits archive and not queue');
  assert.equal((await read()).canResend,false);
  assert.equal((await refusalOf(w.run(A,s=>actions.resendEffect(s,ana(),receipt.id,ctx)))).status,404);
  unwrap(await w.run(A,s=>actions.setProposalArchived(s,ana(),p.value.ref.id,{archived:false,expectedProposalRevision:currentProposal.revision},archived.value.archiveRevision!,'restore-after-failure',ctx)));
  const archivedAction=unwrap(await w.run(A,s=>actions.setActionArchived(s,modeler(),def.value.ref.id,{archived:true,expectedDefinitionVersion:def.revision},1,'action-after-failure',ctx)));
  assert.equal((await read()).canResend,false);
  assert.equal((await refusalOf(w.run(A,s=>actions.resendEffect(s,ana(),receipt.id,ctx)))).status,404);
  unwrap(await w.run(A,s=>actions.setActionArchived(s,modeler(),def.value.ref.id,{archived:false,expectedDefinitionVersion:def.revision},archivedAction.value.lifecycleRevision!,'restore-action-after-failure',ctx)));
  failWith = null;
  assert.equal((await refusalOf(w.run(A, s => actions.resendEffect(s, human('lia', A, ['readers']), receipt.id, ctx)))).status, 404, 'who does not read/call the action does not resend');
  const queued = unwrap(await w.run(A, s => actions.resendEffect(s, ana(), receipt.id, ctx)));
  assert.deepEqual([queued.state, queued.sends], ['queued', 2]);
  assert.equal((await refusalOf(w.run(A, s => actions.resendEffect(s, ana(), receipt.id, ctx)))).status, 409, 'Just resend what failed');
  await tick();
  receipt = await read();
  assert.deepEqual([receipt.state, receipt.attempts, receipt.summary], ['delivered', 1, 'Delivered on attempt 1.']);
  assert.deepEqual(sent.map(x => [x.type, Object.keys(x.event).sort().join(',')]), [['webhook', 'link,name,state']]);
  assert.equal(sent[0]!.event.state, 'applied');
  assert.ok(isValid('ActionEffectReceipt', receipt));
  const dump = JSON.stringify([receipt, await rows(w, 'SELECT * FROM acoes.action_effects'), (await rows(w, 'SELECT * FROM acoes.notification_deliveries'))]);
  assert.ok(!dump.includes('secret-sentinel') && !dump.includes('notify.example.test'), 'receipt and queues do not carry URL or secret');
});

test('invocation that does not confirm sends anything; destination without the invocation\'s permission becomes receipt not_queued and the edition stays', async () => {
  const def = await register(spec());
  const count = async () => Number((await rows(w, 'SELECT count(*)::int n FROM acoes.notification_deliveries'))[0].n);
  // Object changes after Approv: invocation refused, no warning.
  const p = await propose(await proposeWith(ana(), def.value.ref.id, 'delivery:ENT-02'));
  const approval = await w.run(A, async s => unwrap(await actions.decideProposal(s, ana(), p.value.ref.id, { previewDigest: p.value.previewDigest, inputDigest: p.value.inputDigest, decision: 'approve' }, p.revision, `ap-${next()}`, ctx)));
  const other = await register({ ...spec('1.1.0'), effects: undefined });
  const q = await propose(await proposeWith(ana(), other.value.ref.id, 'delivery:ENT-02'));
  await apply(ana(), q);
  const n = await count();
  const refusal = await refusalOf(w.run(A, async s => actions.invoke(s, ana(), { proposal: p.value.ref, approval: approval.value.ref, expectedPreviewDigest: p.value.previewDigest }, `inv-${next()}`, ctx)));
  assert.equal(refusal.status, 409);
  assert.equal(await count(), n);
  // bia approves and invokes, but cannot use the destination: applied edition, not lined notice, receipt explains.
  const r = await propose(await proposeWith(bia(), def.value.ref.id, 'delivery:ENT-03'));
  const done = await apply(bia(), r);
  assert.deepEqual(await operationalDate('delivery:ENT-03'), date('2026-11-01'));
  const receipt = done.value.effects![0]!;
  assert.deepEqual([receipt.state, receipt.canResend, receipt.destinationType], ['not_queued', true, null]);
  assert.match(receipt.summary, /not available|not allowed/);
  assert.equal(await count(), n);
});

test('isolation between tenants and FORCE RLS on receipts of effect', async () => {
  const any = (await rows(w, 'SELECT effect_id FROM acoes.action_effects LIMIT 1'))[0].effect_id as string;
  assert.equal((await refusalOf(w.run(B, s => actions.resendEffect(s, human('zoe', B, ['planners']), any, ctx)))).status, 404);
  assert.equal((await w.run(B, s => s.query('SELECT 1 FROM acoes.action_effects'))).rowCount, 0);
  const flags = await rows(w, "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'action_effects'");
  assert.deepEqual([flags[0].relrowsecurity, flags[0].relforcerowsecurity], [true, true]);
});

test('no out-of-gateway output: Actions code does not open network on its own', () => {
  const dir = fileURLToPath(new URL('../../src/', import.meta.url));
  for (const file of readdirSync(dir)) {
    const text = readFileSync(dir + file, 'utf8');
    assert.ok(!/from 'node:(http|https|http2|net|tls|dns|dgram)'|\bfetch\(|XMLHttpRequest|WebSocket/.test(text), `${file} Opens Direct Network`);
  }
});
