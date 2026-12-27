// DAT-117: Markings with real PostgreSQL. Dataset -> derivative -> object propagation, denial for those who do not have the marking,
// removal only with role and audited, isolation between tenants.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { decide, hiddenByMarkings, liveSourcesByType, liveSourcesSql } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import type { SnapshotRef } from '@datacube/contracts-ts';
import { createMarkingsService, unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, digestOf, human, refusalOf, salesSchema } from './world.ts';
import type { World } from './world.ts';

let w: World;
const admin = human('admin', A, ['admins', 'admin']);
const ana = human('ana'), bob = human('bob'), cy = human('cy');
const cols = salesSchema.columns.map(c => c.name);
let markings: ReturnType<typeof createMarkingsService>;
let raw: string, mid: string, leaf: string, rawRef: SnapshotRef, markingId: string;

const lineageFrom = (ref: SnapshotRef) => ({ transformationDigest: digestOf('7'), inputs: [ref], columns: [{ input: 'id', output: 'id' }] });
const canRead = async (who: ReturnType<typeof human>, kind: string, id: string) => (await w.run(A, s => decide(s, who, { resource: { tenantId: A, workspaceId: WS, kind, id, version: 'current' }, operation: 'read', purpose: 'interactive' }, { versionKey: w.policyKey }))).allow;
const marks = async (id: string) => (await w.testDb.admin.query("SELECT marking_id,origin FROM dados.resource_markings WHERE tenant_id=$1 AND resource_id=$2", [A, id])).rows;

before(async () => {
  w = await buildWorld();
  markings = createMarkingsService({ versionKey: w.policyKey });
  await w.run(A, s => grantMembership(s, { actor: admin.principal, requestId: ctx.requestId }, { workspaceId: 'default', subjectId: 'admin', subjectKind: 'human', groups: ['admin'] }));
  for (const who of ['ana', 'bob', 'cy']) {
    await w.run(A, s => grantMembership(s, { actor: admin.principal, requestId: ctx.requestId }, { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: [] }));
    await w.rule(A, { policyId: `${who}-ds`, subject: { kind: 'human', id: who }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: cols });
    await w.rule(A, { policyId: `${who}-type`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type' }, operations: ['read'], allowedColumns: ['id'] });
  }
  raw = (await w.asset(A, 'dataset', 'Contratos')).ref.id;
  rawRef = (await w.commit(A, raw, { expected: null, next: 'raw-1', key: 'k-raw' })).outputs[0]!;
  mid = (await w.asset(A, 'dataset', 'Contratos limpos')).ref.id;
  const midRef = (await w.commit(A, mid, { expected: null, next: 'mid-1', key: 'k-mid', lineage: lineageFrom(rawRef) })).outputs[0]!;
  leaf = (await w.asset(A, 'dataset', 'Contratos agregados')).ref.id;
  await w.commit(A, leaf, { expected: null, next: 'leaf-1', key: 'k-leaf', lineage: lineageFrom(midRef) });
  await w.testDb.admin.query(`INSERT INTO ontologia.object_type_versions (tenant_id,workspace_id,type_id,version_no,definition,definition_digest,source_dataset_id,source_snapshot,strategy,policy_version,created_by)
    VALUES ($1,$2,'Doc',1,'{}'::jsonb,$3,$4,'{}'::jsonb,'virtual','p1','x')`, [A, WS, digestOf('a'), leaf]);
});
after(async () => { await w.close(); });

test('admin only creates category and marking; members and roles are administered by manager or admin', async () => {
  assert.equal((await refusalOf(w.run(A, s => markings.createCategory(s, ana, { name: 'Acesso' }, ctx)))).status, 403);
  const cat = unwrap(await w.run(A, s => markings.createCategory(s, admin, { name: 'Acesso' }, ctx)));
  markingId = unwrap(await w.run(A, s => markings.createMarking(s, admin, { categoryId: cat.id, name: 'Restrito' }, ctx))).id;
  assert.equal((await refusalOf(w.run(A, s => markings.createMarking(s, admin, { categoryId: cat.id, name: 'restrito' }, ctx)))).status, 409);
  for (const role of ['member', 'applier', 'remover']) unwrap(await w.run(A, s => markings.setMember(s, admin, markingId, { principalKind: 'human', principalId: 'ana', role }, true, ctx)));
  assert.equal((await refusalOf(w.run(A, s => markings.setMember(s, bob, markingId, { principalKind: 'human', principalId: 'bob', role: 'member' }, true, ctx)))).status, 404);
  const asBob = await w.run(A, s => markings.list(s, bob, ctx));
  assert.deepEqual(asBob.items, []);
  const asAna = await w.run(A, s => markings.list(s, ana, ctx));
  assert.deepEqual(asAna.items[0]!.markings[0]!.roles.sort(), ['applier', 'member', 'remover']);
  assert.equal(asAna.items[0]!.markings[0]!.members, null);
});

test('empty category is archived by admin with audit; dependents and other identity refuse', async () => {
  const cat=unwrap(await w.run(A,s=>markings.createCategory(s,admin,{name:'Disposable category'},ctx)));
  assert.equal((await refusalOf(w.run(A,s=>markings.deleteCategory(s,ana,cat.id,ctx)))).status,403);
  assert.equal((await refusalOf(w.run(B,s=>markings.deleteCategory(s,{...admin,principal:{...admin.principal,tenantId:B}},cat.id,ctx)))).status,403);
  const mark=unwrap(await w.run(A,s=>markings.createMarking(s,admin,{categoryId:cat.id,name:'Dependency'},ctx)));
  assert.equal((await refusalOf(w.run(A,s=>markings.deleteCategory(s,admin,cat.id,ctx)))).status,409);
  unwrap(await w.run(A,s=>markings.deleteMarking(s,admin,mark.id,ctx)));
  unwrap(await w.run(A,s=>markings.deleteCategory(s,admin,cat.id,ctx)));
  assert.equal((await w.run(A,s=>markings.list(s,admin,ctx))).items.some(c=>c.id===cat.id),false);
  assert.equal((await refusalOf(w.run(A,s=>markings.createMarking(s,admin,{categoryId:cat.id,name:'Too late'},ctx)))).status,404);
  const archived=await w.testDb.admin.query('SELECT deleted_at FROM dados.marking_categories WHERE tenant_id=$1 AND category_id=$2',[A,cat.id]);assert.ok(archived.rows[0].deleted_at);
  const audit=await w.testDb.admin.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='marking-category.delete' AND decision='allowed'",[A]);assert.ok(audit.rowCount);
});

test('apply in the dataset requires applet role; marking propagates to the derivative and designed object', async () => {
  assert.equal((await refusalOf(w.run(A, s => markings.apply(s, bob, raw, markingId, ctx)))).status, 403);
  const result = unwrap(await w.run(A, s => markings.apply(s, ana, raw, markingId, ctx)));
  assert.equal(result.affected, 2);
  assert.deepEqual((await marks(raw)).map(r => r.origin), ['direct']);
  assert.deepEqual((await marks(mid)).map(r => r.origin), ['inherited']);
  assert.deepEqual((await marks(leaf)).map(r => r.origin), ['inherited']);
  const typeMarks = unwrap(await w.run(A, s => markings.ofResource(s, ana, 'object-type', 'Doc', ctx)));
  assert.deepEqual(typeMarks.items.map(i => [i.name, i.origin]), [['Restrito', 'object-type']]);
});

test('who does not have the mark does not access dataset, derivative or object; who has access', async () => {
  for (const [kind, id] of [['dataset', raw], ['dataset', mid], ['dataset', leaf], ['object-type', 'Doc']] as const) {
    assert.equal(await canRead(bob, kind, id), false, `bob ${kind} ${id}`);
    assert.equal(await canRead(ana, kind, id), true, `ana ${kind} ${id}`);
  }
  assert.equal((await refusalOf(w.run(A, s => markings.ofResource(s, bob, 'dataset', mid, ctx)))).status, 404);
  // DAT-298: feature without marking that the person cannot read responds equal to that which does not exist.
  const dan = human('dan'), secret = (await w.asset(A, 'dataset', 'Sem leitura')).ref.id;
  await w.run(A, s => grantMembership(s, { actor: admin.principal, requestId: ctx.requestId }, { workspaceId: WS, subjectId: 'dan', subjectKind: 'human', groups: [] }));
  assert.equal(await canRead(dan, 'dataset', secret), false);
  const closed = await refusalOf(w.run(A, s => markings.ofResource(s, dan, 'dataset', secret, ctx))), missing = await refusalOf(w.run(A, s => markings.ofResource(s, dan, 'dataset', 'nao-existe', ctx)));
  assert.deepEqual([closed.status, closed.code], [missing.status, missing.code]); assert.equal(closed.status, 404);
  const items = [{ kind: 'dataset', id: raw, workspaceId: WS, searchKey: 'k-raw' }, { kind: 'object-type', id: 'Doc', workspaceId: WS, searchKey: 'k-doc' }, { kind: 'dataset', id: 'sem-marca', workspaceId: WS, searchKey: 'k-free' }];
  assert.deepEqual([...await w.run(A, s => hiddenByMarkings(s, bob, items))].sort(), ['k-doc', 'k-raw']);
  assert.deepEqual([...await w.run(A, s => hiddenByMarkings(s, ana, items))], []);
});

test('new derivative of the marked font is already born marked (line registered after)', async () => {
  const late = (await w.asset(A, 'dataset', 'Derivado tardio')).ref.id;
  await w.commit(A, late, { expected: null, next: 'late-1', key: 'k-late', lineage: lineageFrom(rawRef) });
  assert.deepEqual((await marks(late)).map(r => r.origin), ['inherited']);
  assert.equal(await canRead(bob, 'dataset', late), false);
});

test('DAT-297: switching the font from the type to a dataset without marking does not release the still-living objects from the marked font', async () => {
  const free = (await w.asset(A, 'dataset', 'Fonte nova sem marcação')).ref.id;
  const q = (sql: string, p: unknown[]) => w.testDb.admin.query(sql, p);
  for (const [no, src] of [[1, raw], [2, free]] as const) await q(`INSERT INTO ontologia.object_type_versions (tenant_id,workspace_id,type_id,version_no,definition,definition_digest,source_dataset_id,source_snapshot,strategy,policy_version,created_by)
    VALUES ($1,$2,'Doc2',$3,'{}'::jsonb,$4,$5,'{}'::jsonb,'virtual','p1','x')`, [A, WS, no, digestOf(String(no + 2)), src]);
  const hex = `sha256:${'a'.repeat(64)}`;
  await q(`INSERT INTO ontologia.objects (tenant_id,workspace_id,object_id,type_id,type_version_no,key_text,properties,source_digest,source_dataset_id,source_version_no,source_snapshot_id,source_snapshot_digest,lifecycle,last_seen_run)
    VALUES ($1,$2,'Doc2:old','Doc2',1,'old','{}'::jsonb,$3,$4,1,'snap-old',$3,'live',gen_random_uuid()),
           ($1,$2,'Doc2:new','Doc2',2,'new','{}'::jsonb,$3,$5,1,'snap-new',$3,'live',gen_random_uuid())`, [A, WS, hex, raw, free]);
  // The newer version points to a dataset without marking, but a live object still comes from the marked dataset.
  assert.equal(await canRead(bob, 'object-type', 'Doc2'), false);
  assert.equal(await canRead(ana, 'object-type', 'Doc2'), true);
  assert.deepEqual([...await w.run(A, s => hiddenByMarkings(s, bob, [{ kind: 'object-type', id: 'Doc2', workspaceId: WS, searchKey: 'k-doc2' }]))], ['k-doc2']);
  // Without a live object from the marked source (tombstone), the marking is no longer valid for the type.
  await q("UPDATE ontologia.objects SET lifecycle='tombstone' WHERE tenant_id=$1 AND object_id='Doc2:old'", [A]);
  assert.equal(await canRead(bob, 'object-type', 'Doc2'), true);
});

test('DAT-297: the sources of living objects by type come out equal to DISTINCT and the query uses the partial index', async () => {
  const q = (sql: string, p: unknown[] = []) => w.testDb.admin.query(sql, p);
  const srcs = [] as string[];
  for (const name of ['Fonte S1', 'Fonte S2', 'Fonte S3']) srcs.push((await w.asset(A, 'dataset', name)).ref.id);
  for (const [n, type] of ['LvA', 'LvB', 'LvC'].entries()) await q(`INSERT INTO ontologia.object_type_versions (tenant_id,workspace_id,type_id,version_no,definition,definition_digest,source_dataset_id,source_snapshot,strategy,policy_version,created_by)
    VALUES ($1,$2,$3,1,'{}'::jsonb,$4,$5,'{}'::jsonb,'virtual','p1','x')`, [A, WS, type, digestOf(String(n + 5)), srcs[0]]);
  const hex = `sha256:${'b'.repeat(64)}`;
  // LvA: Three live sources (several lines per font) + one source only with tombstone; LvB: one source; LvC: no object.
  const rows: Array<[string, string, string, string]> = [['LvA:1', 'LvA', srcs[0]!, 'live'], ['LvA:2', 'LvA', srcs[0]!, 'live'], ['LvA:3', 'LvA', srcs[1]!, 'live'], ['LvA:4', 'LvA', srcs[2]!, 'live'],
    ['LvA:5', 'LvA', 'fonte-so-tombstone', 'tombstone'], ['LvB:1', 'LvB', srcs[1]!, 'live']];
  for (const [id, type, src, life] of rows) await q(`INSERT INTO ontologia.objects (tenant_id,workspace_id,object_id,type_id,type_version_no,key_text,properties,source_digest,source_dataset_id,source_version_no,source_snapshot_id,source_snapshot_digest,lifecycle,last_seen_run)
    VALUES ($1,$2,$3,$4,1,$8,'{}'::jsonb,$5,$6,1,'snap',$5,$7,gen_random_uuid())`, [A, WS, id, type, hex, src, life, id]);
  const types = ['LvA', 'LvB', 'LvC', 'TipoQueNaoExiste'];
  const key = (r: { type_id: string; source_dataset_id: string }) => `${r.type_id}|${r.source_dataset_id}`;
  const distinct = (await q("SELECT DISTINCT type_id,source_dataset_id FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=ANY($3::text[]) AND lifecycle<>'tombstone'", [A, WS, types])).rows;
  const jumped = await w.run(A, s => liveSourcesByType(s, WS, types));
  assert.deepEqual(jumped.map(key).sort(), distinct.map(key).sort());
  assert.equal(jumped.length, 4, 'LvA has 3 live sources and LvB 1; the source only with tombstone and the empty type do not enter');
  assert.deepEqual(await w.run(A, s => liveSourcesByType(s, WS, [])), []);
  // The plan uses the partial index (without forced sequential scan the planner may prefer the table in small volume).
  const plan = await w.run(A, async s => { await s.query('SET LOCAL enable_seqscan = off'); return (await s.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${liveSourcesSql}`, [A, WS, types])).rows.map(r => r['QUERY PLAN']).join('\n'); });
  assert.match(plan, /objects_live_sources/, plan);
});

test('member that does not exist in workspace is refused (no duplicate line by e-mail)', async () => {
  const refused = await refusalOf(w.run(A, s => markings.setMember(s, admin, markingId, { principalKind: 'human', principalId: 'ana@exemplo.com', role: 'member' }, true, ctx)));
  assert.equal(refused.status, 400);
  assert.equal((await w.testDb.admin.query("SELECT 1 FROM dados.marking_members WHERE principal_id='ana@exemplo.com'")).rowCount, 0);
});

test('removing requires the role remove, motive and stays in audit; it goes for the derivative and what descends from it', async () => {
  assert.equal((await refusalOf(w.run(A, s => markings.remove(s, bob, mid, markingId, 'tentativa', ctx)))).status, 404);
  unwrap(await w.run(A, s => markings.setMember(s, admin, markingId, { principalKind: 'human', principalId: 'cy', role: 'member' }, true, ctx)));
  assert.equal((await refusalOf(w.run(A, s => markings.remove(s, cy, mid, markingId, 'sem papel', ctx)))).status, 403);
  await assert.rejects(w.run(A, s => markings.remove(s, ana, mid, markingId, '   ', ctx)));
  const done = unwrap(await w.run(A, s => markings.remove(s, ana, mid, markingId, 'Dados agregados, sem identificação.', ctx)));
  assert.equal(done.affected, 1);
  assert.deepEqual(await marks(mid), []);
  assert.deepEqual(await marks(leaf), []);
  assert.equal(await canRead(bob, 'dataset', mid), true);
  assert.equal(await canRead(bob, 'object-type', 'Doc'), true);
  assert.equal(await canRead(bob, 'dataset', raw), false);
  // The font remains marked; recalculate the derivative does not return the mark removed.
  const { recomputeMarkings } = await import('../../src/index.ts');
  await w.run(A, s => recomputeMarkings(s, WS, [raw], 'ana'));
  assert.deepEqual(await marks(mid), []);
  const audit = (await w.testDb.admin.query("SELECT operation,decision,resource_id FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'marking.%' AND operation NOT LIKE 'marking.member%' AND operation NOT LIKE 'marking.create' ORDER BY audit_id", [A])).rows;
  assert.ok(audit.some(r => r.operation === 'marking.remove' && r.decision === 'allowed' && r.resource_id === mid));
  assert.ok(audit.some(r => r.operation === 'marking.remove' && r.decision === 'denied'));
  assert.ok(audit.some(r => r.operation === 'marking.apply' && r.decision === 'allowed' && r.resource_id === raw));
});

test('isolation: another tenant sees no definitions or effect, and the marking of one tenant does not block the other', async () => {
  const other = human('ana', B);
  assert.deepEqual((await w.run(B, s => markings.list(s, other, ctx))).items, []);
  assert.equal((await w.app.withTenant(B, async s => (await s.query('SELECT count(*)::int AS n FROM dados.resource_markings')).rows[0]!.n)), 0);
  assert.equal((await w.app.withTenant(B, async s => (await s.query('SELECT count(*)::int AS n FROM dados.markings')).rows[0]!.n)), 0);
});
