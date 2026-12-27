// DAT-124: Checkpoints (access with justification) with actual PostgreSQL. Lock without justification, release by
// validity, maturity, export with the very justification, audit and isolation among tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { createCheckpointsService, createMarkingsService, unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, refusalOf, salesSchema } from './world.ts';
import type { World } from './world.ts';

let w: World;
const admin = human('admin', A, ['admins', 'admin']);
const ana = human('ana'), bob = human('bob'), eve = human('eve');
const cols = salesSchema.columns.map(c => c.name);
const clock = { current: new Date('2026-10-30T12:00:00Z') };
const advance = (minutes: number) => { clock.current = new Date(clock.current.getTime() + minutes * 60_000); };
let policy: { versionKey: Buffer; now: () => Date };
let checkpoints: ReturnType<typeof createCheckpointsService>;
let markings: ReturnType<typeof createMarkingsService>;
let docs: string, plain: string, tagged: string;

const canRead = async (who: ReturnType<typeof human>, id: string) =>
  (await w.run(A, s => decide(s, who, { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'current' }, operation: 'read', purpose: 'interactive' }, policy))).allow;
const requirement = async (who: ReturnType<typeof human>, id: string, action = 'view') => unwrap(await w.run(A, s => checkpoints.requirement(s, who, 'dataset', id, action, ctx)));
const justify = (who: ReturnType<typeof human>, id: string, action: string, extra: Record<string, unknown> = {}) => w.run(A, s => checkpoints.justify(s, who, { kind: 'dataset', id, action, ...extra }, ctx));
const mkDataset = async (name: string, key: string) => {
  const id = (await w.asset(A, 'dataset', name)).ref.id;
  await w.commit(A, id, { expected: null, next: key + '-1', key: 'k-' + key });
  return id;
};

before(async () => {
  w = await buildWorld();
  policy = { versionKey: w.policyKey, now: () => clock.current };
  checkpoints = createCheckpointsService(policy);
  markings = createMarkingsService(policy);
  await w.run(A, s => grantMembership(s, { actor: admin.principal, requestId: ctx.requestId }, { workspaceId: 'default', subjectId: 'admin', subjectKind: 'human', groups: ['admin'] }));
  for (const who of ['ana', 'bob']) await w.rule(A, { policyId: `${who}-ds`, subject: { kind: 'human', id: who }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: cols });
  docs = await mkDataset('Documentos restritos', 'docs');
  plain = await mkDataset('Documentos abertos', 'plain');
  tagged = await mkDataset('Contratos marcados', 'tagged');
});
after(async () => { await w.close(); });

test('admin only creates rule; nonexistent target and invalid validity are refused', async () => {
  const body = { scopeKind: 'dataset', scopeId: docs, action: 'view', promptType: 'text', validityMinutes: 60 };
  assert.equal((await refusalOf(w.run(A, s => checkpoints.saveRule(s, ana, body, ctx)))).status, 403);
  assert.equal((await refusalOf(w.run(A, s => checkpoints.saveRule(s, admin, { ...body, scopeId: 'nao-existe' }, ctx)))).status, 404);
  await assert.rejects(w.run(A, s => checkpoints.saveRule(s, admin, { ...body, validityMinutes: 0 }, ctx)));
  await assert.rejects(w.run(A, s => checkpoints.saveRule(s, admin, { ...body, promptType: 'reasons' }, ctx)));
  assert.equal(await canRead(ana, docs), true, 'without a rule, read');
  unwrap(await w.run(A, s => checkpoints.saveRule(s, admin, body, ctx)));
});

test('without justification access is blocked on the server; who does not access the resource nor see the requirement', async () => {
  assert.equal(await canRead(ana, docs), false);
  assert.equal(await canRead(ana, plain), true, 'other dataset is not affected');
  const req = await requirement(ana, docs);
  assert.deepEqual([req.required, req.satisfied, req.promptType, req.validityMinutes], [true, false, 'text', 60]);
  assert.equal((await refusalOf(w.run(A, s => checkpoints.requirement(s, eve, 'dataset', docs, 'view', ctx)))).status, 404);
  assert.equal((await refusalOf(w.run(A, s => checkpoints.justify(s, eve, { kind: 'dataset', id: docs, action: 'view', text: 'quero ver mesmo assim' }, ctx)))).status, 404);
});

test('valid justification releases by validity; expired asks again', async () => {
  await assert.rejects(justify(ana, docs, 'view', { text: 'curto' }));
  assert.equal(await canRead(ana, docs), false);
  const j = unwrap(await justify(ana, docs, 'view', { text: 'Revisão do contrato 42 pedida pelo jurídico.' }));
  assert.equal(j.active, true);
  assert.equal(await canRead(ana, docs), true);
  assert.equal(await canRead(bob, docs), false, 'the justification is personal.');
  advance(59);
  assert.equal(await canRead(ana, docs), true);
  const decision = await w.run(A, s => decide(s, ana, { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id: docs, version: 'current' }, operation: 'read', purpose: 'interactive' }, policy));
  assert.ok(Date.parse(decision.expiresAt) <= clock.current.getTime() + 60_000, 'the decision is not worth beyond the justification of the');
  advance(2);
  assert.equal(await canRead(ana, docs), false);
  assert.equal((await requirement(ana, docs)).satisfied, false);
  unwrap(await justify(ana, docs, 'view', { text: 'Nova revisão, mesmo contrato.' }));
  assert.equal(await canRead(ana, docs), true);
});

test('export requires the justification itself, and seeing is not good', async () => {
  unwrap(await w.run(A, s => checkpoints.saveRule(s, admin, { scopeKind: 'dataset', scopeId: docs, action: 'export', promptType: 'text', validityMinutes: 30 }, ctx)));
  assert.equal((await refusalOf(w.run(A, s => checkpoints.access(s, ana, { kind: 'dataset', id: docs, action: 'export' }, ctx)))).status, 403);
  assert.equal(await canRead(ana, docs), true, 'ver continua liberado');
  unwrap(await justify(ana, docs, 'export', { text: 'Enviar cópia ao escritório externo.' }));
  const ok = unwrap(await w.run(A, s => checkpoints.access(s, ana, { kind: 'dataset', id: docs, action: 'export' }, ctx)));
  assert.equal(ok.satisfied, true);
  advance(31);
  assert.equal((await refusalOf(w.run(A, s => checkpoints.access(s, ana, { kind: 'dataset', id: docs, action: 'export' }, ctx)))).status, 403);
});

test('rule by marking with list of reasons is valid for everything that carries the marking', async () => {
  const cat = unwrap(await w.run(A, s => markings.createCategory(s, admin, { name: 'Acesso' }, ctx)));
  const mk = unwrap(await w.run(A, s => markings.createMarking(s, admin, { categoryId: cat.id, name: 'Restrito' }, ctx))).id;
  await w.run(A, s => grantMembership(s, { actor: admin.principal, requestId: ctx.requestId }, { workspaceId: ana.principal.workspaceId, subjectId: 'ana', subjectKind: 'human', groups: [] }));
  for (const role of ['member', 'applier']) unwrap(await w.run(A, s => markings.setMember(s, admin, mk, { principalKind: 'human', principalId: 'ana', role }, true, ctx)));
  unwrap(await w.run(A, s => markings.apply(s, ana, tagged, mk, ctx)));
  unwrap(await w.run(A, s => checkpoints.saveRule(s, admin, { scopeKind: 'marking', scopeId: mk, action: 'view', promptType: 'reasons', reasons: ['Auditoria', 'Contrato'], validityMinutes: 480 }, ctx)));
  assert.equal(await canRead(ana, tagged), false);
  const req = await requirement(ana, tagged);
  assert.deepEqual([req.promptType, req.reasons, req.validityMinutes], ['reasons', ['Auditoria', 'Contrato'], 480]);
  await assert.rejects(justify(ana, tagged, 'view', { reason: 'Curiosidade' }));
  unwrap(await justify(ana, tagged, 'view', { reason: 'Auditoria', text: 'Trimestre 3' }));
  assert.equal(await canRead(ana, tagged), true);
  advance(479);
  assert.equal(await canRead(ana, tagged), true);
  advance(2);
  assert.equal(await canRead(ana, tagged), false);
  assert.equal(await canRead(ana, plain), true);
});

test('the record is audited and only the admin the query', async () => {
  assert.equal((await refusalOf(w.run(A, s => checkpoints.listJustifications(s, ana, {}, ctx)))).status, 403);
  const all = unwrap(await w.run(A, s => checkpoints.listJustifications(s, admin, {}, ctx)));
  assert.equal(all.items.length, 4);
  assert.ok(all.items.every(i => i.subjectId === 'ana'));
  const exp = unwrap(await w.run(A, s => checkpoints.listJustifications(s, admin, { action: 'export' }, ctx)));
  assert.deepEqual(exp.items.map(i => [i.action, i.resourceId, i.active]), [['export', docs, false]]);
  const paged = unwrap(await w.run(A, s => checkpoints.listJustifications(s, admin, { limit: 2 }, ctx)));
  assert.equal(paged.items.length, 2);
  const next = unwrap(await w.run(A, s => checkpoints.listJustifications(s, admin, { limit: 10, cursor: paged.nextCursor! }, ctx)));
  assert.equal(next.items.length, 2);
  assert.equal(all.items[0]!.resourceLabel.length > 0, true);
  const audit = (await w.testDb.admin.query("SELECT operation,decision,resource_id FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'checkpoint.%'", [A])).rows;
  assert.equal(audit.filter(r => r.operation === 'checkpoint.justify' && r.decision === 'allowed').length, 4);
  assert.ok(audit.some(r => r.operation === 'checkpoint.access' && r.decision === 'denied' && r.resource_id === docs));
  assert.ok(audit.some(r => r.operation === 'checkpoint.rule.save' && r.decision === 'denied'));
});

test('the retired rule ceases to require; remove the rule releases', async () => {
  const rules = unwrap(await w.run(A, s => checkpoints.listRules(s, admin, ctx))).items;
  const view = rules.find(r => r.scopeId === docs && r.action === 'view')!;
  assert.equal(await canRead(ana, docs), false);
  unwrap(await w.run(A, s => checkpoints.deleteRule(s, admin, view.id, ctx)));
  assert.equal(await canRead(ana, docs), true);
  assert.equal((await refusalOf(w.run(A, s => checkpoints.deleteRule(s, ana, view.id, ctx)))).status, 403);
});

test('isolation: another tenant sees no rules or justifications, and the same person name does not inherit justification', async () => {
  const otherAdmin = human('admin', B, ['admins', 'admin']);
  await w.run(B, s => grantMembership(s, { actor: otherAdmin.principal, requestId: ctx.requestId }, { workspaceId: 'default', subjectId: 'admin', subjectKind: 'human', groups: ['admin'] }));
  assert.deepEqual(unwrap(await w.run(B, s => checkpoints.listRules(s, otherAdmin, ctx))).items, []);
  assert.deepEqual(unwrap(await w.run(B, s => checkpoints.listJustifications(s, otherAdmin, {}, ctx))).items, []);
  for (const t of ['checkpoint_rules', 'checkpoint_justifications']) assert.equal(await w.app.withTenant(B, async s => (await s.query(`SELECT count(*)::int AS n FROM dados.${t}`)).rows[0]!.n), 0);
  assert.equal((await refusalOf(w.run(B, s => checkpoints.requirement(s, human('ana', B), 'dataset', docs, 'view', ctx)))).status, 404);
});
