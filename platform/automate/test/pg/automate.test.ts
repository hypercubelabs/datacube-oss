// DAT-132: Automate sobre objetos em PostgreSQL real (ontologia, Actions, destinos de notificação com cofre e fila reais; só a Function é simulada, o sandbox é do dono
// Functions). Prova: a condição por objeto dispara uma vez por evento; a agenda dispara no horário (relógio controlado); a Action é PROPOSTA e entra na fila normal de
// aprovação, sem executar sozinha; Function e aviso deixam recibo; pausar impede; permissões, acesso revogado e isolamento entre tenants.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { ObjectAutomationRequest, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import type { ResolvedIdentity } from '@datacube/identity';
import {createSearchService} from '@datacube/search';
import {buildApp} from '../../../api/src/index.ts';
import {lazyActionPorts} from '../../../api/src/action-ports.ts';
import { publishPolicy, operationsFor } from '@datacube/policy';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { createNotificationsService } from '@datacube/notifications';
import { notificationVault } from '@datacube/notifications/vault';
import { createNotificationTransport } from '@datacube/notifications/transport';
import { A, B, WS, buildWorld, ctx, modeler, human, refusalOf, rows } from '../../../actions/test/pg/world.ts';
import type { World } from '../../../actions/test/pg/world.ts';
import { unwrap } from '@datacube/catalog';
import type { ActionFunctionsPort } from '@datacube/actions';
import { createAutomateService, searchAutomation } from '../../src/index.ts';
import type { AutomateService } from '../../src/index.ts';

let w: World, automate: AutomateService, seq = 0, destinationId: string;
const next = () => String(++seq);
const groupsOf: Record<string, string[]> = { ana: ['planners'], bia: ['planners'], lia: ['readers'], zoe: ['planners'], admin: ['admin'] };
const person = (name: string, tenant = A): ResolvedIdentity => human(name, tenant, groupsOf[name] ?? []);
const revoked = new Set<string>();
const T0 = new Date('2026-10-30T12:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const setClock = (minutes: number) => { w.clock.current = at(minutes); };
const num = (value: string) => ({ type: 'integer' as const, value });

// --- Function simulada ---
const started: Array<{ functionId: string; version: string; args: Record<string, unknown> }> = [];
const finished = new Set<string>();
const fakeFunctions: ActionFunctionsPort = {
  async inspect(_s, _who, functionId, version) { return functionId === 'ofn-score' && version === '1.0.0' ? ({ parameters: [{ name: 'delivery', type: 'object', objectType: 'delivery' }], output: { type: 'string' }, deprecated: false } as never) : null; },
  async start(_s, _who, functionId, version, args) { started.push({ functionId, version, args }); return `ofx-${next()}`; },
  async result(_s, _who, id) { return { arguments: {}, execution: { id, functionId: 'ofn-score', mode: 'call', version: '1.0.0', state: finished.has(id) ? 'succeeded' : 'running', createdAt: T0.toISOString() } as never }; },
  bind: async () => {}, unbind: async () => {},
};

before(async () => {
  w = await buildWorld();
  await w.seed(A); await w.seed(B);
  w.clock.current = T0;
  await w.rule(A, { policyId: 'workspace-admin', subject: { kind: 'group', id: 'admin' }, resource: { kind: 'project' }, operations: ['read', 'create', 'write', 'delete'] });
  const policy = { versionKey: w.policyKey };
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const source = { read: async (s: any, i: ResolvedIdentity, ref: { kind: string; id: string }) => {
    if (ref.kind !== 'automation') return null;
    const e = await automate.runEvent(s, i, ref.id, ctx);
    return e && { name: e.name, state: e.state, link: 'https://datacube.example.test/#/automate' };
  } };
  const notifications = createNotificationsService({ policy, vault: notificationVault(secrets), transport: createNotificationTransport({ proxy: 'http://localhost:8080', hosts: ['notify.example.test:443'] }), source: source as never });
  automate = createAutomateService({
    policy, ontology: w.ontology, actions: w.actions, functions: fakeFunctions, now: () => w.clock.current,
    resolveIdentity: async (_s, p) => revoked.has(p.subjectId) ? null : person(p.subjectId, p.tenantId),
    notifications: {
      destinationType: (s, who, id, c) => notifications.destinationType(s, who, id, c),
      enqueue: (s, who, d, runId, key, c) => notifications.enqueueAutomation(s, who, { destinationId: d, runId }, key, c),
      status: (s, ws, ids) => notifications.deliveryStatus(s, ws, ids),
    },
  });
  const created = await w.run(A, s => notifications.create(s, person('admin'), { name: 'Operations', type: 'webhook', config: { type: 'webhook', url: 'https://notify.example.test/secret-sentinel-token' } }, 'dest', ctx));
  destinationId = created.id;
  await w.run(A, s => publishPolicy(s, { actor: person('admin').principal, requestId: 'grant' }, { policyId: 'planners-use-destination', workspaceId: WS, subject: { kind: 'group', id: 'planners' }, resource: { kind: 'notification_destination', id: destinationId }, operations: operationsFor('notification_destination', 'run') }));
  const action: RulesActionDefinitionRequest = {
    actionId: 'reschedule-late', parameters: [{ name: 'delivery', kind: 'object', typeId: 'delivery', required: true }],
    rules: [{ kind: 'modifyObject', target: 'delivery', properties: { operationalDate: { static: { type: 'date', value: '2026-12-01' } } } }],
    submissionCriteria: [], separationOfDuties: false, proposalTtlSeconds: 3600, approvalTtlSeconds: 300, timeoutSeconds: 10,
  };
  await w.run(A, async s => unwrap(await w.actions.registerDefinition(s, modeler(), action, ctx)));
});
after(async () => { await w?.close(); });

const lateOnly = (trigger: 'entered' | 'modified') => ({ kind: 'objects' as const, typeId: 'delivery', filters: [{ property: 'delayDays', operator: 'gt' as const, value: num('3') }], trigger, evaluateEverySeconds: 60 });
const proposeEffect = { kind: 'action' as const, actionId: 'reschedule-late', parameters: { delivery: { object: true as const } } };
const make = (who: string, request: Partial<ObjectAutomationRequest> & { name: string; condition: ObjectAutomationRequest['condition']; effects: ObjectAutomationRequest['effects'] }, tenant = A) =>
  w.run(tenant, async s => unwrap(await automate.create(s, person(who, tenant), request, `create-${next()}`, ctx)));
const tick = () => w.run(A, s => automate.tick(s, ctx));
const runsOf = (id: string, who = 'ana') => w.run(A, async s => unwrap(await automate.runs(s, person(who), id, {}, ctx))).then(page => page.items);
const delay = async (objectId: string, date: string) => {
  const current = unwrap(await w.run(A, s => w.ontology.getObject(s, modeler(), objectId, ctx)));
  unwrap(await w.run(A, s => w.ontology.writeOperational(s, modeler(), objectId, { operationalDate: { type: 'date', value: date } }, current.object.revision, ctx)));
};
const proposals = () => rows(w, "SELECT count(*)::int AS n FROM acoes.proposals WHERE tenant_id=$1 AND action_id='reschedule-late'", [A]).then(r => r[0].n as number);
const invocations = () => rows(w, 'SELECT count(*)::int AS n FROM acoes.invocations WHERE tenant_id=$1', [A]).then(r => r[0].n as number);

test('condition per object: the event fires once, proposes Action in the approval queue and does not run alone', async () => {
  const entered = await make('ana', { name: 'Late delivery → propose reschedule', condition: lateOnly('entered'), effects: [proposeEffect] });
  assert.equal(entered.state, 'enabled');
  setClock(2);
  assert.equal((await runsOf(entered.ref.id)).length, 0);
  await tick();
  assert.equal((await runsOf(entered.ref.id)).length, 0, 'nothing has changed: the initial photograph does not shoot');
  await delay('delivery:ENT-01', '2026-09-30');
  setClock(4);
  await tick();
  const first = await runsOf(entered.ref.id);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.status, 'succeeded');
  assert.deepEqual(first[0]!.trigger.object?.objectId, 'delivery:ENT-01');
  assert.equal(first[0]!.effects[0]!.state, 'proposed');
  const proposalId = first[0]!.effects[0]!.proposalId!;
  await tick(); setClock(6); await tick();
  assert.equal((await runsOf(entered.ref.id)).length, 1, 'the same event does not generate second execution');
  assert.equal(await proposals(), 1, 'nem segunda proposta');
  // fila normal de aprovação: a colega aprova pendente; nada foi aplicado ainda
  const queue = await w.run(A, s => w.actions.listProposals(s, person('bia'), { state: 'pending' }, ctx));
  assert.ok(queue.items.some(p => p.ref.id === proposalId), 'the proposal is in line for approval');
  assert.equal(await invocations(), 0, 'automation does not invoke Action');
  const object = unwrap(await w.run(A, s => w.ontology.getObject(s, modeler(), 'delivery:ENT-01', ctx)));
  assert.equal((object.properties.operationalDate as { value: string }).value, '2026-09-30', 'object did not change');
  // nova revisão que continua atrasada: "entered" não repete
  await delay('delivery:ENT-01', '2026-10-05');
  setClock(8); await tick();
  assert.equal((await runsOf(entered.ref.id)).length, 1);
  // "modified" repete a cada nova revisão do objeto
  const modified = await make('ana', { name: 'Late delivery modified', condition: lateOnly('modified'), effects: [{ kind: 'notification', destinationId, label: 'Tell operations' }] });
  await delay('delivery:ENT-01', '2026-10-06');
  setClock(10); await tick();
  assert.equal((await runsOf(modified.ref.id)).length, 1);
  await delay('delivery:ENT-01', '2026-10-07');
  setClock(12); await tick(); await tick();
  assert.equal((await runsOf(modified.ref.id)).length, 2);
  // aviso com recibo: entrou na fila do porteiro, com a origem "automation", sem URL nem segredo
  const run = (await runsOf(modified.ref.id))[0]!;
  assert.equal(run.effects[0]!.state, 'queued');
  const delivery = (await rows(w, "SELECT delivery_id, source, state FROM acoes.notification_deliveries WHERE delivery_id=$1", [run.effects[0]!.deliveryId]))[0];
  assert.equal(delivery.source.kind, 'automation');
  assert.equal(JSON.stringify(run).includes('secret-sentinel-token'), false);
  await w.testDb.admin.query("UPDATE acoes.notification_deliveries SET state='delivered', attempts=1 WHERE delivery_id=$1", [delivery.delivery_id]);
  assert.equal((await runsOf(modified.ref.id))[0]!.effects[0]!.state, 'delivered');
});

test('Schedule by schedule triggers on time, once per maturity; daily limit and Function with receipt', async () => {
  setClock(100);
  const scheduled = await make('ana', { name: 'Hourly check', condition: { kind: 'time', schedule: { intervalSeconds: 3600, startAt: at(160).toISOString() } }, effects: [{ kind: 'function', functionId: 'ofn-score', version: '1.0.0', arguments: { delivery: { static: { type: 'string', value: 'delivery:ENT-02' } } } }], maxExecutionsPerDay: 2 });
  assert.equal(scheduled.nextEvaluationAt, at(160).toISOString());
  setClock(159); await tick();
  assert.equal((await runsOf(scheduled.ref.id)).length, 0, 'Before the time doesn\'t fire');
  setClock(161); await tick(); await tick();
  const one = await runsOf(scheduled.ref.id);
  assert.equal(one.length, 1);
  assert.equal(one[0]!.trigger.kind, 'time');
  assert.equal(one[0]!.status, 'running');
  assert.equal(one[0]!.effects[0]!.state, 'running');
  assert.deepEqual(started.at(-1), { functionId: 'ofn-score', version: '1.0.0', args: { delivery: { type: 'string', value: 'delivery:ENT-02' } } });
  finished.add(one[0]!.effects[0]!.executionId!);
  await tick();
  const done = (await runsOf(scheduled.ref.id))[0]!;
  assert.equal(done.status, 'succeeded');
  assert.equal(done.effects[0]!.state, 'succeeded');
  setClock(222); await tick(); setClock(283); await tick(); await tick();
  const all = await runsOf(scheduled.ref.id);
  assert.equal(all.length, 3);
  assert.equal(all.filter(r => r.status === 'skipped').length, 1, 'the daily limit skips the surplus execution');
  assert.equal(all.find(r => r.status === 'skipped')!.errorCode, 'limit_reached');
  // cron
  const cron = await make('ana', { name: 'Daily', condition: { kind: 'time', schedule: { cron: '0 13 * * *' } }, effects: [{ kind: 'notification', destinationId, label: 'Daily' }] });
  assert.equal(cron.nextEvaluationAt, '2026-10-31T13:00:00.000Z');
});

test('pause prevents; resume does not fire what happened during pause', async () => {
  const auto = await make('ana', { name: 'Pausable', condition: lateOnly('entered'), effects: [proposeEffect] });
  const refused = await refusalOf(w.run(A, s => automate.setState(s, person('lia'), auto.ref.id, 'paused', auto.revision, `pause-${next()}`, ctx)));
  assert.equal(refused.status, 404, 'those who do not read do not see automation');
  const paused = await w.run(A, async s => unwrap(await automate.setState(s, person('ana'), auto.ref.id, 'paused', auto.revision, `pause-${next()}`, ctx)));
  assert.equal(paused.state, 'paused');
  assert.equal(paused.nextEvaluationAt, null);
  await delay('delivery:ENT-02', '2026-09-30');
  setClock(300); await tick(); setClock(302); await tick();
  assert.equal((await runsOf(auto.ref.id)).length, 0, 'paused does not fire');
  const resumed = await w.run(A, async s => unwrap(await automate.setState(s, person('ana'), auto.ref.id, 'enabled', paused.revision, `resume-${next()}`, ctx)));
  assert.equal(resumed.state, 'enabled');
  setClock(304); await tick();
  assert.equal((await runsOf(auto.ref.id)).length, 0, 'What happened in the break doesn\'t go off after');
  await delay('delivery:ENT-03', '2026-09-30');
  setClock(306); await tick();
  assert.equal((await runsOf(auto.ref.id)).length, 1);
});

test('permissions to create, access revoked in execution and isolation between tenants', async () => {
  // quem não pode propor a Action, executar a Function ou usar o destino não cria
  assert.equal((await refusalOf(make('lia', { name: 'No rights', condition: lateOnly('entered'), effects: [proposeEffect] }))).status, 404);
  assert.equal((await refusalOf(make('ana', { name: 'Unknown action', condition: lateOnly('entered'), effects: [{ kind: 'action', actionId: 'does-not-exist', parameters: {} }] }))).status, 404);
  assert.equal((await refusalOf(make('ana', { name: 'Unknown fn', condition: lateOnly('entered'), effects: [{ kind: 'function', functionId: 'ofn-score', version: '9.9.9', arguments: { delivery: { objectId: true } } }] }))).status, 404);
  assert.equal((await refusalOf(make('lia', { name: 'Not usable', condition: { kind: 'time', schedule: { cron: '0 9 * * *' } }, effects: [{ kind: 'notification', destinationId, label: 'x' }] }))).status, 404);
  assert.equal((await refusalOf(make('ana', { name: 'Bad param', condition: lateOnly('entered'), effects: [{ kind: 'action', actionId: 'reschedule-late', parameters: { delivery: { object: true }, ghost: { static: { type: 'string', value: 'x' } } } }] }))).status, 422);
  assert.equal((await refusalOf(make('ana', { name: 'Object in time', condition: { kind: 'time', schedule: { cron: '0 9 * * *' } }, effects: [proposeEffect] }))).status, 422);
  // acesso do dono revogado: a execução falha fechada, sem proposta
  const owned = await make('bia', { name: 'Revocable', condition: lateOnly('entered'), effects: [proposeEffect] });
  revoked.add('bia');
  await delay('delivery:ENT-04', '2026-09-30');
  setClock(400); await tick();
  revoked.delete('bia');
  const seen = await runsOf(owned.ref.id, 'bia');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.status, 'failed');
  assert.equal(seen[0]!.errorCode, 'access_denied');
  assert.equal(seen[0]!.effects.length, 0, 'without access no wheel effect and no proposal is created by this automation');
  // isolamento entre tenants
  assert.equal((await refusalOf(w.run(B, s => automate.get(s, person('zoe', B), owned.ref.id, ctx)))).status, 404);
  assert.equal((await w.run(B, s => s.query('SELECT count(*)::int AS n FROM acoes.automate_runs'))).rows[0]!.n, 0);
  assert.equal((await w.run(B, s => s.query('SELECT count(*)::int AS n FROM acoes.automate_automations'))).rows[0]!.n, 0);
  const listed = await w.run(B, s => automate.list(s, person('zoe', B), {}, ctx));
  assert.equal(listed.items.length, 0);
  const forced = await rows(w, "SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('automate_automations','automate_members','automate_runs')");
  assert.ok(forced.length === 3 && forced.every(r => r.relforcerowsecurity));
});

test('archive blocks active and writer; preserved history, paused restare and replay reauthorizes admin',async()=>{
 setClock(500);
 const body:ObjectAutomationRequest={name:'Archive proof',condition:{kind:'time',schedule:{intervalSeconds:3600,startAt:at(501).toISOString()}},effects:[{kind:'function',functionId:'ofn-score',version:'1.0.0',arguments:{delivery:{static:{type:'string',value:'delivery:ENT-02'}}}}]};
 const item=unwrap(await w.run(A,s=>automate.create(s,person('ana'),body,'archive-create',ctx))),id=item.ref.id;
 await w.run(A,async s=>{await grantMembership(s,{actor:modeler().principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'archive-admin',subjectKind:'human',groups:['admin']});});
 for(const who of ['bia','archive-admin'])await w.rule(A,{policyId:'archive-'+who,subject:{kind:'human',id:who},resource:{kind:'automation',id},operations:['read','write']});
 assert.equal((await refusalOf(w.run(A,s=>automate.setArchived(s,person('bia'),id,true,item.revision,'writer-archive',ctx)))).status,403);
 setClock(502);await tick();const active=(await runsOf(id))[0]!;assert.equal(active.status,'running');
 assert.equal((await refusalOf(w.run(A,s=>automate.setArchived(s,person('ana'),id,true,item.revision,'active-archive',ctx)))).status,409);
 finished.add(active.effects[0]!.executionId!);await tick();assert.equal((await runsOf(id))[0]!.status,'succeeded');
 const archived=unwrap(await w.run(A,s=>automate.setArchived(s,person('ana'),id,true,item.revision,'archive',ctx)));assert.equal(archived.archived,true);assert.equal(archived.state,'paused');
 assert.deepEqual(unwrap(await w.run(A,s=>automate.setArchived(s,person('ana'),id,true,item.revision,'archive',ctx))),archived);
 assert.equal((await refusalOf(w.run(A,s=>automate.get(s,person('ana'),id,ctx)))).status,404);
 assert.equal((await refusalOf(w.run(A,s=>automate.create(s,person('ana'),body,'archive-create',ctx)))).status,404);
 assert.equal((await w.run(A,s=>automate.list(s,person('ana'),{},ctx))).items.some(v=>v.ref.id===id),false);
 assert.equal((await w.run(A,s=>automate.list(s,person('ana'),{archived:true},ctx))).items.some(v=>v.ref.id===id),true);
 assert.equal((await w.run(A,s=>automate.list(s,person('bia'),{archived:true},ctx))).items.some(v=>v.ref.id===id),false);
 assert.equal((await w.run(B,s=>automate.list(s,person('ana',B),{archived:true},ctx))).items.length,0);
 await assert.rejects(w.run(A,s=>s.query("UPDATE acoes.automate_automations SET state='enabled' WHERE tenant_id=$1 AND automation_id=$2",[A,id])),/check constraint/);
 const count=()=>rows(w,'SELECT count(*)::int AS n FROM acoes.automate_runs WHERE tenant_id=$1 AND automation_id=$2',[A,id]).then(v=>v[0].n);
 const before=await count();setClock(1000);await tick();assert.equal(await count(),before);
 const restored=unwrap(await w.run(A,s=>automate.setArchived(s,person('archive-admin'),id,false,archived.revision,'restore-admin',ctx)));assert.equal(restored.state,'paused');assert.equal(restored.archived,false);
 await tick();assert.equal(await count(),before);assert.equal((await runsOf(id)).length,before);
 assert.equal((await refusalOf(w.run(A,s=>automate.setArchived(s,person('ana'),id,true,item.revision,'archive',ctx)))).status,409);
 await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'archive-admin',subjectKind:'human',groups:[]}));
 assert.equal((await refusalOf(w.run(A,s=>automate.setArchived(s,person('archive-admin'),id,false,archived.revision,'restore-admin',ctx)))).status,403);
 const audit=await rows(w,"SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='automate.archived' AND resource_id=$2",[A,id]);assert.ok(audit.length);
});



test('HTTP archive/restore requires headers, owner and contract; archived list does not allow you to resume directly',async()=>{
 const idp=await TestIdp.start(),policy={versionKey:w.policyKey};
 const api=buildApp({context:{readiness:[],db:w.app,automate,security:{identity:createIdentityService({config:idp.config()}),catalog:w.catalog,ontology:w.ontology,actions:w.actions,actionPorts:lazyActionPorts(),policy,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.policyKey})}}});
 try{
  await w.run(A,async s=>{for(const subjectId of ['ana','bia'])await grantMembership(s,{actor:modeler().principal,requestId:ctx.requestId},{workspaceId:WS,subjectId,subjectKind:'human',groups:['planners']});});
  const item=await make('ana',{name:'HTTP archive',condition:{kind:'time',schedule:{intervalSeconds:3600,startAt:at(2000).toISOString()}},effects:[{kind:'function',functionId:'ofn-score',version:'1.0.0',arguments:{delivery:{static:{type:'string',value:'delivery:ENT-02'}}}}]});
  await w.rule(A,{policyId:'http-archive-writer',subject:{kind:'human',id:'bia'},resource:{kind:'automation',id:item.ref.id},operations:['read','write']});
  const url='/v1/automate/automations/'+item.ref.id;
  async function call(method:'GET'|'POST',path:string,who='ana',headers:Record<string,string>={}){
   const token=await idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read'});
   return api.inject({method,url:path,headers:{authorization:`Bearer ${token}`,...(method==='POST'?{'content-type':'application/json'}:{}),...headers},...(method==='POST'?{payload:'{}'}:{})});
  }
  const head={'if-match':`"${item.revision}"`,'idempotency-key':'http-archive'};
  assert.equal((await call('POST',url+'/archive','ana',{'if-match':head['if-match']})).statusCode,400);
  assert.equal((await call('POST',url+'/archive','ana',{'idempotency-key':'missing-match'})).statusCode,400);
  assert.equal((await call('POST',url+'/archive','bia',head)).statusCode,403);
  const gone=await call('POST',url+'/archive','ana',head);assert.equal(gone.statusCode,201,gone.body);assert.equal(gone.json().archived,true);assert.equal(gone.headers.etag,`"${gone.json().revision}"`);
  assert.equal((await call('GET',url)).statusCode,404);
  assert.ok((await call('GET','/v1/automate/automations?archived=true')).json().items.some((v:any)=>v.ref.id===item.ref.id));
  assert.equal((await call('POST',url+'/resume','ana',{'if-match':String(gone.headers.etag),'idempotency-key':'resume-archived'})).statusCode,404);
  const restored=await call('POST',url+'/restore','ana',{'if-match':String(gone.headers.etag),'idempotency-key':'http-restore'});assert.equal(restored.statusCode,200,restored.body);assert.equal(restored.json().archived,false);assert.equal(restored.json().state,'paused');
 }finally{await api.close();await idp.stop();}
});

test('automation in search: create index by name, who reads by politics thinks, those who do not read does not see, archive takes and restore returns',async()=>{
 setClock(900);
 const search=createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.policyKey,now:()=>w.clock.current,revalidate:{automation:async(s,who,items,c)=>new Map((await Promise.all(items.map(async i=>{const f=await searchAutomation(s,who,i.id,c,{versionKey:w.policyKey});return f?[`${i.kind} ${i.id}`,{path:'/Automate',ownerSubjectId:f.ownerSubjectId}] as const:null;}))).filter(e=>e!==null))}});
 const body:ObjectAutomationRequest={name:'Aviso de pedido alterado',description:'Avisa quando o pedido muda',condition:{kind:'time',schedule:{intervalSeconds:3600,startAt:at(901).toISOString()}},effects:[{kind:'function',functionId:'ofn-score',version:'1.0.0',arguments:{delivery:{static:{type:'string',value:'delivery:ENT-02'}}}}]};
 const item=unwrap(await w.run(A,s=>automate.create(s,person('ana'),body,'search-create',ctx))),id=item.ref.id;
 await w.rule(A,{policyId:'search-reader',subject:{kind:'human',id:'lia'},resource:{kind:'automation',id},operations:['read']});
 const find=(who:string)=>w.run(A,s=>search.query(s,person(who),{q:'pedido alterado'},ctx)).then(page=>page.items.filter(x=>x.kind==='automation').map(x=>[x.resource.id,x.title]));
 assert.deepEqual(await find('lia'),[[id,'Aviso de pedido alterado']]);
 assert.deepEqual(await find('ana'),[[id,'Aviso de pedido alterado']],'the owner finds its own automation without extra rule');
 assert.deepEqual(await find('zoe'),[]);
 const gone=unwrap(await w.run(A,s=>automate.setArchived(s,person('ana'),id,true,item.revision,'search-archive',ctx)));
 assert.deepEqual(await find('lia'),[]);
 unwrap(await w.run(A,s=>automate.setArchived(s,person('ana'),id,false,gone.revision,'search-restore',ctx)));
 assert.deepEqual(await find('lia'),[[id,'Aviso de pedido alterado']]);
});
