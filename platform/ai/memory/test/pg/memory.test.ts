import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createTestDb } from '@datacube/db/pg-helpers';
import { reapplyLedger } from '@datacube/backup';
import type { LedgerEntry } from '@datacube/backup';
import { Denied, unwrap } from '@datacube/catalog';
import type { Memory, MemoryRequest, ResourceRef } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import { createMemoryService } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, service, modeler, principal } from '../../../../ontology/test/pg/world.ts';
import type { World } from '../../../../ontology/test/pg/world.ts';
import { seedAccess, REGIONS } from '../../../../ontology/test/pg/access.ts';
let w: World;
let memory: ReturnType<typeof createMemoryService>;
const admin = () => human('modeler', A, ['modelers', 'admins']);
const ref = (kind: string, id: string, tenant = A): ResourceRef => ({ tenantId: tenant, workspaceId: WS, kind, id, version: 'r1' });
const body = (text: string, scope: Memory['scope'] = 'personal', binding: ResourceRef | null = null): MemoryRequest => ({ text, scope, binding, reason: 'Combinado durável informado pela pessoa', kind: 'fact', sources: [ref('workspace', WS)], explicitRequest: true });
const remember = async (request: MemoryRequest, key = randomBytes(6).toString('hex'), who = admin()) => w.run(A, async (s) => unwrap(await memory.remember(s, who, request, key, ctx)));
const recall = (query: string, scope: Memory['scope'], who = admin(), binding: ResourceRef | null = null) => w.run(who.principal.tenantId, s => memory.recall(s, who, { query, scope, binding, limit: 100 }, ctx));
before(async () => {
    w = await buildWorld();
    memory = createMemoryService({ policy: { versionKey: w.policyKey }, ontology: w.ontology, catalog: w.catalog });
    await w.seedDatasets(A);
    await w.seedTypes(A);
    await w.project(A);
    await seedAccess(w, A);
});
after(async () => { if (w)
    await w.close(); });
test('migration: FORCE RLS, owner without BYPASSRLS and history isolated by the tenant', async () => {
    const created = await remember(body('Prefiro respostas em tabelas'));
    const tables = await w.testDb.admin.query("SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,r.rolbypassrls FROM pg_class c JOIN pg_roles r ON c.relowner=r.oid WHERE c.oid IN ('tess.memories'::regclass,'tess.memory_approvals'::regclass)");
    assert.equal(tables.rows.length, 2);
    for (const row of tables.rows)
        assert.deepEqual([row.relrowsecurity, row.relforcerowsecurity, row.rolbypassrls], [true, true, false]);
    assert.equal((await w.run(B, s => s.query('SELECT 1 FROM tess.memories'))).rows.length, 0);
    assert(await w.run(B, s => memory.get(s, human('modeler', B), created.ref.id, ctx)) instanceof Denied);
    assert(await w.run(A, s => memory.get(s, human('ana'), created.ref.id, ctx)) instanceof Denied);
});
test('active personnel, textless idempotence and change with history; limit and living state refused', async () => {
    const request = body('Prefiro explicações curtas em português');
    const first = await remember(request, 'idem-personal');
    assert.equal(first.state, 'active');
    assert.deepEqual((await remember(request, 'idem-personal')).ref, first.ref);
    const updated = await remember({ ...request, text: 'Prefiro explicações detalhadas em português', target: first.ref });
    assert.equal(updated.ref.id, first.ref.id);
    assert.equal(updated.ref.version, 'r2');
    const history = unwrap(await w.run(A, s => memory.history(s, admin(), first.ref.id, ctx)));
    assert.deepEqual(history.items.map(item => item.state), ['superseded', 'active']);
    await assert.rejects(() => remember({ ...request, target: first.ref }), { code: 'revision_conflict' });
    await assert.rejects(() => remember({ ...request, text: 'O status é concluído' }), { code: 'invalid_schema' });
    const receipts = await w.testDb.admin.query("SELECT receipt FROM fundacao.idempotency WHERE operation='memory.remember'");
    assert(!JSON.stringify(receipts.rows).includes('Prefiro'));
    const capped = createMemoryService({ policy: { versionKey: w.policyKey }, maxPersonal: 1 });
    const another = human('limited');
    await w.run(A, async (s) => unwrap(await capped.remember(s, another, body('Prefiro tabelas pequenas'), 'cap1', ctx)));
    await assert.rejects(() => w.run(A, s => capped.remember(s, another, body('Nunca use abreviações desconhecidas'), 'cap2', ctx)), { code: 'quota_exceeded' });
});
test('shared wait Approve human; update keeps active, reject and competition do not activate text', async () => {
    const proposed = await remember(body('Sempre explicar o fechamento mensal', 'workspace'));
    assert.equal(proposed.state, 'pending');
    assert.equal((await recall('fechamento', 'workspace')).items.length, 0);
    const denied = await w.run(A, s => memory.approve(s, service('svc-admin'), proposed.ref.id, 1, 'svc-approval', ctx));
    assert(denied instanceof Denied);
    const active = unwrap(await w.run(A, s => memory.approve(s, admin(), proposed.ref.id, 1, 'approve-one', ctx)));
    assert.equal(active.state, 'active');
    assert(active.approval);
    assert.equal((await recall('fechamentos', 'workspace')).items[0]?.ref.id, proposed.ref.id, 'Portuguese tsvector recognizes flexion');
    const next = await remember({ ...body('Sempre explicar o fechamento mensal com cuidado', 'workspace'), target: active.ref });
    assert.equal(next.state, 'pending');
    assert.equal((await recall('fechamento', 'workspace')).items[0]?.ref.version, 'r1');
    const reader = unwrap(await w.run(A, s => memory.get(s, human('ana'), next.ref.id, ctx)));
    assert.equal(reader.ref.version, 'r1', 'reader opens approved version while new one awaits approval');
    const rejected = unwrap(await w.run(A, s => memory.reject(s, admin(), next.ref.id, 2, 'reject-two', ctx)));
    assert.equal(rejected.state, 'superseded');
    assert.equal((await recall('fechamento', 'workspace')).items[0]?.ref.version, 'r1');
    const third = await remember({ ...body('Sempre explicar o fechamento mensal em português', 'workspace'), target: rejected.ref });
    const results = await Promise.all([w.run(A, s => memory.approve(s, admin(), third.ref.id, 3, 'approve-three', ctx)), w.run(A, s => memory.reject(s, admin(), third.ref.id, 3, 'reject-three', ctx))].map(p => p.then(value => value, error => error)));
    assert.equal(results.filter(value => value instanceof Error).length, 1);
    const history = unwrap(await w.run(A, s => memory.history(s, admin(), third.ref.id, ctx)));
    assert.equal(history.decisions.length, 3);
    assert.equal(history.items.filter(item => item.state === 'active').length, 1);
    const readerHistory = unwrap(await w.run(A, s => memory.history(s, human('ana'), third.ref.id, ctx)));
    assert(!readerHistory.items.some(item => item.ref.version === 'r2'), 'rejected review is out of reader history');
    const listed = await w.run(A, s => memory.list(s, human('ana'), { scope: 'workspace' }, ctx));
    assert.equal(listed.items.find(item => item.ref.id === third.ref.id)?.state, 'active');
});
test('30 questions denied: same authorization of the object with line filter, no recall memory, list, profile and history', async () => {
    const binding = ref('object', `order:${REGIONS.AR[0]}`);
    const proposed = await remember(body('Sempre embalar cuidadosamente o pedido com proteção reforçada', 'object', binding));
    await w.run(A, s => memory.approve(s, admin(), proposed.ref.id, 1, 'approve-object', ctx));
    await assert.rejects(() => w.run(A, s => s.query("UPDATE tess.memories SET state='active',approval_id='inventada' WHERE memory_id=$1", [proposed.ref.id])), { code: '23514' });
    const queries = Array.from({length:30},(_,index)=>['embalar','cuidadosamente','pedido','proteção','reforçada'].filter((_,bit)=>(index+1)&(1<<bit)).join(' '));
    assert.equal(new Set(queries).size,30);
    for (const query of queries) {
        // Positive control at each query: empty result cannot be just failure of the index or the query.
        assert.equal((await recall(query,'object',admin(),binding)).items[0]?.ref.id,proposed.ref.id,query);
        const found = await recall(query, 'object', human('ana'), binding);
        assert.deepEqual(found.items, []);
    }
    const forbidden = await w.run(A, s => memory.list(s, human('ana'), { scope: 'object' }, ctx));
    assert.deepEqual(forbidden.items, []);
    assert(await w.run(A, s => memory.history(s, human('ana'), proposed.ref.id, ctx)) instanceof Denied);
    assert(!JSON.stringify(await w.run(A, s => memory.profile(s, human('ana'), ctx))).includes(proposed.ref.id));
    assert.equal((await recall('embalar', 'object', human('eva'), binding)).items[0]?.ref.id, proposed.ref.id);
    await w.rule(A, { policyId: 'eva-order-read', subject: { kind: 'human', id: 'eva' }, resource: { kind: 'object-type', id: 'order' }, operations: ['read'], expiresAt: new Date(0) });
    assert.deepEqual((await recall('embalar', 'object', human('eva'), binding)).items, [], 'repeal is valid on next call');
    assert.deepEqual((await recall('embalar', 'object', human('modeler', B), ref('object', binding.id, B))).items, []);
});
test('project uses project policy; private origin does not gain visibility by workspace memory', async () => {
    const project = ref('project', 'compras');
    await w.rule(A, { policyId: 'modeler-project', subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'project', id: 'compras' }, operations: ['read'] });
    const proposed = await remember(body('Nunca abreviar nomes de fornecedores', 'project', project));
    await w.run(A, s => memory.approve(s, admin(), proposed.ref.id, 1, 'approve-project', ctx));
    assert.deepEqual((await recall('fornecedores', 'project', human('ana'), project)).items, []);
    assert.equal((await recall('fornecedores', 'project', admin(), project)).items.length, 1);
    const secretObject = ref('object', `order:${REGIONS.AR[1]}`);
    const sourceProtected = await remember({ ...body('Sempre usar embalagem especial para o fornecedor', 'workspace'), sources: [secretObject] });
    await w.run(A, s => memory.approve(s, admin(), sourceProtected.ref.id, 1, 'approve-source', ctx));
    assert.deepEqual((await recall('embalagem', 'workspace', human('ana'))).items, []);
});
test('DAT-303 memory with token requires direct origin, current family and ACL before listing or recording', async () => {
    const who = admin(), object = ref('object', `order:${REGIONS.AR[1]}`);
    let aclRevoked = false, sourceReads = 0;
    const service = createMemoryService({
        policy: { versionKey: w.policyKey },
        ontology: { getObject: (...args) => {
            sourceReads++;
            return aclRevoked ? Promise.resolve(new Denied(404, 'not_found')) : w.ontology.getObject(...args);
        } },
        originAccess: async () => true,
    });
    const tessOnly = { ...ctx, tokenScopes: [{ family: 'tess', access: 'write' }] as const };
    const withObjects = { ...ctx, tokenScopes: [...tessOnly.tokenScopes, { family: 'ontologia', access: 'read' }] as const };
    const direct = { ...body('Revisar embalagem oliva'), sources: [object] };
    const derived = { ...body('Memória de conversa sem prova das fontes'), sourceKind: 'conversation' as const, sources: [ref('conversation', 'synthetic-history')] };
    const saved = await w.run(A, async s => unwrap(await service.remember(s, who, direct, 'scope-memory-direct', withObjects)));
    const legacy = await w.run(A, async s => unwrap(await service.remember(s, who, derived, 'scope-memory-derived-session', ctx)));
    const unbound = await w.run(A, async s => unwrap(await service.remember(s, who, body('Memória manual sem origem de um recurso'), 'scope-memory-no-origin-session', ctx)));
    sourceReads = 0;

    assert(await w.run(A, s => service.get(s, who, saved.ref.id, tessOnly)) instanceof Denied);
    assert(await w.run(A, s => service.remember(s, who, direct, 'scope-memory-refused', tessOnly)) instanceof Denied);
    assert.equal(sourceReads, 0);
    assert(await w.run(A, s => service.get(s, who, legacy.ref.id, withObjects)) instanceof Denied);
    assert(await w.run(A, s => service.get(s, who, unbound.ref.id, withObjects)) instanceof Denied);

    const recalled = await w.run(A, s => service.recall(s, who, { query: 'oliva', scope: 'personal', binding: null, limit: 10 }, withObjects));
    assert.deepEqual(recalled.items.map(item => item.ref.id), [saved.ref.id]);
    const listed = await w.run(A, s => service.list(s, who, { scope: 'personal', limit: 100 }, withObjects));
    assert(listed.items.some(item => item.ref.id === saved.ref.id));
    assert(!listed.items.some(item => item.ref.id === legacy.ref.id || item.ref.id === unbound.ref.id));
    aclRevoked = true;
    assert(await w.run(A, s => service.get(s, who, saved.ref.id, withObjects)) instanceof Denied);
    assert(await w.run(A, s => service.history(s, who, saved.ref.id, withObjects)) instanceof Denied);
});

test('secrets barred before router and recording; extractor only decides locally and revalidates sources', async () => {
    for (const text of ['senha: segredo-sintetico', 'chave de API: sk-sintetica123456789012345', 'CPF: 123.456.789-00'])
        await assert.rejects(() => remember(body(text)), { code: 'invalid_schema' });
    const fixtures = JSON.parse(readFileSync(new URL('../../../../../contracts/fixtures/valid.json', import.meta.url), 'utf8'));
    const invocation = { policy: 'extractor', classification: 'restricted' as const, agent: ref('agent', 'extractor'), conversation: ref('conversation', 'conv'), promptTemplate: ref('template', 'memory'), budget: fixtures.Budget, maxOutputTokens: 256 };
    const auth: WithScope = fn => w.run(A, s => fn({ session: s, identity: admin() }));
    let calls = 0;
    const router = { invoke: async (_auth: WithScope, input: any) => { calls++; assert(!JSON.stringify(input).includes('segredo-sintetico')); return { state: 'answer' as const, answer: 'Prefiro textos claros', sources: [] as [
            ], effects: 0 as const, invocationId: 'extract-1', decision: fixtures.RoutingDecision, usage: { inputTokens: 1, outputTokens: 1, costUsd: '0', costKind: 'observed' as const }, attempts: [], native: false, answeredBy: { id: 'extractor-model', providerModelId: 'extractor-model' } }; } };
    assert.equal(await memory.extract(auth, router, invocation, body('Prefiro textos claros'), [{ role: 'user', content: 'senha: segredo-sintetico' }], 'extract-secret', ctx), null);
    assert.equal(calls, 0);
    const proposed = await memory.extract(auth, router, invocation, body('Prefiro textos claros'), [{ role: 'user', content: 'Prefiro textos claros' }, { role: 'user', content: 'senha: segredo-sintetico' }], 'extract-safe', ctx);
    assert.equal(unwrap(proposed!).state, 'pending', 'implicit combination requires confirmation of the person');
    const found = await w.testDb.admin.query("SELECT text,reason,origins FROM tess.memories");
    assert(!JSON.stringify(found.rows).includes('segredo-sintetico'));
});
test('SEC-09: Previous backup restored + current ledger erase text, history and decisions; replay does not resurrect', async () => {
    const original = body('Prefiro explicações visuais com exemplos', 'workspace');
    const first = await remember(original, 'forget-remember');
    await w.run(A, s => memory.approve(s, admin(), first.ref.id, 1, 'forget-approve-one', ctx));
    const second = await remember({ ...body('Prefiro explicações visuais com exemplos práticos', 'workspace'), target: first.ref });
    await w.run(A, s => memory.approve(s, admin(), second.ref.id, 2, 'forget-approve-two', ctx));
    const saved = (await w.testDb.admin.query('SELECT * FROM tess.memories WHERE memory_id=$1 ORDER BY revision', [first.ref.id])).rows;
    const container = process.env.DATACUBE_MEMORY_TEST_CONTAINER;
    if (!container || !/^dat25-memory-proof[-a-z0-9]*$/.test(container))
        throw new Error('SEC-09 proof requires DATACUBE_MEMORY_TEST_CONTAINER pointing to PG disposable DAT-25');
    const dump = `/tmp/${w.testDb.name}-before-forget.dump`;
    execFileSync('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '-Fc', '-f', dump, w.testDb.name]);
    const forgotten = unwrap(await w.run(A, s => memory.forget(s, admin(), first.ref.id, { resources: [second.ref], reason: 'user_request' }, 2, 'forget-key', ctx)));
    assert.equal(forgotten.state, 'deleted');
    assert(await w.run(A, s => memory.get(s, admin(), first.ref.id, ctx)) instanceof Denied);
    assert(await w.run(A, s => memory.remember(s, admin(), original, 'forget-remember', ctx)) instanceof Denied);
    const ledger = (await w.testDb.admin.query("SELECT * FROM fundacao.deletion_ledger WHERE resource_kind='memory' AND resource_id=$1", [first.ref.id])).rows[0];
    const columns = Object.keys(saved[0]).filter(name => name !== 'search');
    const entries: LedgerEntry[] = [{ tenantId: A, workspaceId: WS, ledgerId: ledger.ledger_id, checkpoint: Number(ledger.checkpoint), resourceKind: 'memory', resourceId: first.ref.id, reason: 'user_request', deletionRequestId: null, recordedAt: ledger.recorded_at.toISOString() }];
    const restored = await createTestDb({ migrate: false });
    try {
        execFileSync('docker', ['exec', container, 'pg_restore', '-U', 'postgres', '--exit-on-error', '-d', restored.name, dump]);
        assert.equal((await restored.admin.query('SELECT 1 FROM tess.memories WHERE memory_id=$1', [first.ref.id])).rows.length, 2, 'Previous dump contains both revisions');
        assert.equal((await restored.admin.query('SELECT 1 FROM tess.memory_approvals WHERE memory_id=$1', [first.ref.id])).rows.length, 2, 'previous dump contains both human decisions');
        const client = await restored.admin.connect();
        try {
            await reapplyLedger(client, entries);
            await reapplyLedger(client, entries);
        }
        finally {
            client.release();
        }
        assert.equal((await restored.admin.query('SELECT 1 FROM tess.memories WHERE memory_id=$1', [first.ref.id])).rows.length, 0, 'ledger after backup purges all restored revisions');
        assert.equal((await restored.admin.query('SELECT 1 FROM tess.memory_approvals WHERE memory_id=$1', [first.ref.id])).rows.length, 0);
    }
    finally {
        await restored.drop();
    }
    assert.equal((await w.testDb.admin.query('SELECT 1 FROM tess.memories WHERE memory_id=$1', [first.ref.id])).rows.length, 0);
    assert.equal((await w.testDb.admin.query('SELECT 1 FROM tess.memory_approvals WHERE memory_id=$1', [first.ref.id])).rows.length, 0);
    assert.deepEqual((await recall('visuais', 'workspace')).items, []);
    await assert.rejects(() => w.run(A, s => s.query(`INSERT INTO tess.memories (${columns.join(',')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')})`, columns.map(name => ['binding', 'origins'].includes(name) && saved[0][name] !== null ? JSON.stringify(saved[0][name]) : saved[0][name]))), { code: '23514' });
});
test('explicitRequest only activates direct to human; nower forgets even without access to origin, third no', async () => {
    const viaAgent = await w.run(A, async (s) => unwrap(await memory.remember(s, service('svc-mem'), body('Prefiro respostas objetivas e curtas'), 'delegate-1', ctx)));
    assert.equal(viaAgent.state, 'pending');
    let open = true;
    const gated = createMemoryService({ policy: { versionKey: w.policyKey }, originAccess: async () => open });
    const owner = human('dona-origem');
    const conversation = ref('conversation', 'conv-1');
    const created = await w.run(A, async (s) => unwrap(await gated.remember(s, owner, { ...body('Prefiro relatórios semanais'), sourceKind: 'conversation', sources: [conversation] }, 'forget-origin-1', ctx)));
    open = false;
    assert(await w.run(A, s => gated.get(s, owner, created.ref.id, ctx)) instanceof Denied);
    const command = { resources: [{ ...created.ref }], reason: 'user_request' };
    assert(await w.run(A, s => gated.forget(s, human('terceiro'), created.ref.id, command, 1, 'forget-third', ctx)) instanceof Denied);
    const receipt = await w.run(A, async (s) => unwrap(await gated.forget(s, owner, created.ref.id, command, 1, 'forget-owner', ctx)));
    assert.equal(receipt.state, 'deleted');
    assert.equal((await w.testDb.admin.query('SELECT 1 FROM tess.memories WHERE memory_id=$1', [created.ref.id])).rows.length, 0);
});
