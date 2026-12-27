import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createObjectMetadataService } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { createDataClassificationService, createDataPoliciesService, createFunctionsService, catalogMetadataTarget, Denied, unwrap } from '../../src/index.ts';
import type { SampleReader } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, identityOf, refusalOf } from './world.ts';

const table = {
  id: ['1', '2', '3'],
  cpf: ['529.982.247-25', '111.444.777-35', '52998224725'],
  email: ['ana@exemplo.com.br', 'b.c@x.org', 'zz@y.io'],
  nome: ['Ana Souza', 'João da Silva', 'Maria Lima'],
  obs: ['EMP-1042', 'EMP-2210', 'EMP-9981'],
};
const columns = [{ name: 'id', type: 'integer', nullable: false }, ...['cpf', 'email', 'nome', 'obs'].map(name => ({ name, type: 'string', nullable: true })), { name: 'criado', type: 'date', nullable: true }];

test('DAT-104: enable, scan, auto-tagging, delete, disable, privileges and classifiers', async () => {
  const w = await buildWorld();
  const owner = human('admin', A, ['admins', 'admin']);
  const policy = { versionKey: w.policyKey };
  const tags = createObjectMetadataService(policy, catalogMetadataTarget);
  let calls = 0;
  const sample: SampleReader = async (_s, _actor, req) => {
    calls++;
    // The first reading of the table is pending (asynchronous reading between ticks); the following delivery.
    if (req.table === 'customers' && !req.ref && calls === 1) return { status: 'pending', ref: 'run-1' };
    const rows: Record<string, string[]> = {};
    for (const c of req.columns) rows[c.name] = table[c.name as keyof typeof table] ?? [];
    return { status: 'ready', rows };
  };
  const svc = createDataClassificationService({ policy, actor: async (_s, principal) => identityOf(principal), sample, now: () => w.clock.current,
    readers: async () => [{ subjectId: 'analyst', subjectKind: 'human', lastReadAt: w.clock.current, reads: 3 }] });
  const run = <T>(fn: (s: Parameters<Parameters<typeof w.run>[1]>[0]) => Promise<T>) => w.run(A, fn);
  const tick = () => run(s => svc.tick(s, ctx));
  const columnTags = async (column: string, datasetId: string) => (await run(s => tags.get(s, owner, 'tags', 'column', `${datasetId}#${column}`, { tags: [] }, ctx)) as unknown as { tags: Array<{ key: string; value?: string }> }).tags;
  try {
    await run(s => grantMembership(s, { actor: owner.principal, requestId: ctx.requestId }, { workspaceId: 'default', subjectId: 'admin', subjectKind: 'human', groups: ['admin'] }));
    const asset = await w.asset(A, 'dataset', 'Clientes');
    await w.commit(A, asset.ref.id, { expected: null, next: 'c1', schema: { schemaVersion: 'v1', columns: columns as never } });
    await run(async s => { await w.catalog.ensureDefaultNamespaces(s, WS, { principal: owner.principal, requestId: ctx.requestId }); await w.catalog.registerTable(s, WS, { catalog: 'workspace', schema: 'default', table: 'customers', datasetId: asset.ref.id, createdBy: 'admin', now: w.clock.current }); });
    const dataset = asset.ref.id;

    // Refusal: those who have no privilege do not enable and do not find out if the catalogue exists; audit guard denial.
    const stranger = human('stranger');
    const denied = await run(s => svc.putConfig(s, stranger, 'workspace', { enabled: true }, 0, 'k-stranger', ctx));
    assert.ok(denied instanceof Denied && denied.refusal.status === 404);
    assert.ok(await run(s => svc.getConfig(s, stranger, 'workspace', ctx)) instanceof Denied);
    assert.ok((await run(s => s.query("SELECT 1 FROM fundacao.audit WHERE subject_id='stranger' AND operation='data_classification.configure' AND decision='denied'"))).rowCount! > 0);
    // READ METADATA sees, but does not set.
    await w.rule(A, { policyId: 'viewer-meta', subject: { kind: 'human', id: 'viewer' }, resource: { kind: 'catalog', id: 'workspace' }, operations: ['read_metadata'] });
    const viewer = human('viewer');
    assert.equal(unwrap(await run(s => svc.getConfig(s, viewer, 'workspace', ctx))).enabled, false);
    assert.ok(await run(s => svc.putConfig(s, viewer, 'workspace', { enabled: true }, 0, 'k-viewer', ctx)) instanceof Denied);
    assert.ok(await run(s => svc.triggerScan(s, viewer, 'workspace', ctx)) instanceof Denied);

    // Enable (owner): revision 0 -> 1, full scan in progress; idempotent replay; CAS.
    const enabled = unwrap(await run(s => svc.putConfig(s, owner, 'workspace', { enabled: true }, 0, 'k-enable', ctx)));
    assert.deepEqual([enabled.enabled, enabled.revision, enabled.scope, enabled.scanInProgress], [true, 1, 'all', true]);
    assert.deepEqual(unwrap(await run(s => svc.putConfig(s, owner, 'workspace', { enabled: true }, 0, 'k-enable', ctx))), enabled);
    assert.equal((await refusalOf(run(s => svc.putConfig(s, owner, 'workspace', { enabled: true }, 0, 'k-other', ctx)))).status, 409);
    assert.equal((await refusalOf(run(s => svc.putConfig(s, owner, 'workspace', { enabled: true, scope: 'selected', schemas: [] }, 1, 'k-sel', ctx)))).status, 400);
    assert.equal((await refusalOf(run(s => svc.putConfig(s, owner, 'workspace', { enabled: true, scope: 'selected', schemas: ['nao_existe'] }, 1, 'k-sel2', ctx)))).status, 400);

    // Scan: pending on the first tick, ready on the second. CPF and e-mail appear; auto-tagging inactive does not record tag.
    await tick();
    assert.equal(unwrap(await run(s => svc.getConfig(s, owner, 'workspace', ctx))).scanInProgress, true);
    await tick();
    const config = unwrap(await run(s => svc.getConfig(s, owner, 'workspace', ctx)));
    assert.equal(config.scanInProgress, false);
    assert.ok(config.lastScanAt);
    const first = unwrap(await run(s => svc.results(s, owner, {}, ctx)));
    const row = (key: string) => first.items.find(i => i.classKey === key);
    assert.equal(row('class.br_cpf')?.detectedColumns, 1);
    assert.equal(row('class.email_address')?.detectedColumns, 1);
    assert.equal(row('class.name')?.detectedColumns, 1);
    assert.equal(row('class.br_cpf')?.autoTagging, 'inactive');
    assert.deepEqual(row('class.br_cpf')?.frameworks, ['PII']);
    assert.deepEqual(await columnTags('cpf', dataset), []);
    assert.equal(unwrap(await run(s => svc.results(s, owner, { framework: 'PII' }, ctx))).items.every(i => i.frameworks.includes('PII')), true);
    // Sample values: the real values (as in reference), only for those who can read the table; the metadata reader does not see them.
    const detail = unwrap(await run(s => svc.classDetail(s, owner, 'class.br_cpf', {}, ctx)));
    assert.equal(detail.columns.length, 1);
    assert.equal(detail.columns[0]!.samples?.includes('529.982.247-25'), true);
    assert.equal(unwrap(await run(s => svc.classDetail(s, viewer, 'class.br_cpf', {}, ctx))).columns[0]!.samples, null);
    assert.equal(unwrap(await run(s => svc.classDetail(s, viewer, 'class.br_cpf', {}, ctx))).userAccess, null);

    // Access without mask (7 days): the analyst read and no policies mask; then a mask in CPF removes him from the class.
    assert.equal(row('class.br_cpf')?.unmaskedUsers, 1);
    assert.equal(detail.userAccess?.[0]?.unmasked, true);
    // Auto-tagging active in the catalog: the next full scan saves class.br_cpf in the column.
    assert.ok(await run(s => svc.setAutoTagging(s, viewer, 'class.br_cpf', { catalog: 'workspace', state: 'active' }, ctx)) instanceof Denied);
    const activated = unwrap(await run(s => svc.setAutoTagging(s, owner, 'class.br_cpf', { catalog: 'workspace', state: 'active' }, ctx)));
    assert.deepEqual([activated.effective, activated.applied, activated.failed], ['active', 1, 0]);
    assert.equal((await refusalOf(run(s => svc.setAutoTagging(s, owner, 'class.br_cpf', { catalog: null, state: 'default' }, ctx)))).status, 400);
    assert.equal(unwrap(await run(s => svc.results(s, owner, {}, ctx))).items.find(i => i.classKey === 'class.br_cpf')?.autoTagging, 'active');
    // Enable applies tag to current detections at the time; the next scan does not duplicate.
    assert.deepEqual(await columnTags('cpf', dataset), [{ key: 'class.br_cpf' }]);
    unwrap(await run(s => svc.triggerScan(s, owner, 'workspace', ctx)));
    await tick();
    assert.deepEqual(await columnTags('cpf', dataset), [{ key: 'class.br_cpf' }]);
    const afterScan = unwrap(await run(s => svc.results(s, owner, {}, ctx)));
    assert.deepEqual([afterScan.tablesScanned, afterScan.scanState, afterScan.tablesScannedByDay.length], [1, 'complete', 1]);
    // Tag mask policy (system.data_classification.mask_value): the analyst stops seeing CPF without a mask.
    const policies = createDataPoliciesService({ policy });
    await run(s => policies.save(s, owner, null, { name: 'mask_br_cpf', type: 'column_mask', securable: 'catalog:workspace', functionName: 'system.data_classification.mask_value', matchColumns: [{ alias: 'm', condition: "has_tag('class.br_cpf')" }], using: [{ param: 'value', alias: 'm' }], toPrincipals: ['analyst'] }, null, 'mask-cpf', ctx));
    const masked = unwrap(await run(s => svc.results(s, owner, {}, ctx)));
    assert.equal(masked.items.find(i => i.classKey === 'class.br_cpf')?.unmaskedUsers, 0);
    assert.equal(masked.items.find(i => i.classKey === 'class.email_address')?.unmaskedUsers, 1);
    assert.equal(unwrap(await run(s => svc.classDetail(s, owner, 'class.br_cpf', {}, ctx))).policies[0]?.name, 'mask_br_cpf');
    assert.equal(unwrap(await run(s => svc.classDetail(s, owner, 'class.br_cpf', {}, ctx))).userAccess?.[0]?.unmasked, false);
    // Detection review: tagged applies tag even with auto-tagging inactive; none undoes.
    const emailId = unwrap(await run(s => svc.classDetail(s, owner, 'class.email_address', {}, ctx))).columns[0]!.id;
    assert.ok(await run(s => svc.review(s, stranger, emailId, 'tagged', ctx)) instanceof Denied);
    assert.equal(unwrap(await run(s => svc.review(s, owner, emailId, 'tagged', ctx))).reviewStatus, 'tagged');
    assert.deepEqual(await columnTags('email', dataset), [{ key: 'class.email_address' }]);
    // Classification "New policy": column mask with has_tag('class.email_address') and system function. The value comes out as sha256 in text; the date turns 1970-01-01.
    for (const [kind, id, ops] of [['dataset', dataset, ['read']], ['catalog', 'workspace', ['read', 'use_catalog']], ['schema', 'workspace.default', ['read', 'use_schema']]] as const) await w.rule(A, { policyId: 'analyst-' + kind, subject: { kind: 'human', id: 'analyst' }, resource: { kind, id }, operations: [...ops], allowedColumns: columns.map(c => c.name) });
    await run(s => policies.save(s, owner, null, { name: 'mask_email_address', type: 'column_mask', securable: 'catalog:workspace', functionName: 'system.data_classification.mask_value', matchColumns: [{ alias: 'm', condition: "has_tag('class.email_address')" }], using: [{ param: 'value', alias: 'm' }], toPrincipals: ['analyst'] }, null, 'mask-email', ctx));
    await run(s => policies.save(s, owner, null, { name: 'mask_dates', type: 'column_mask', securable: 'catalog:workspace', functionName: 'system.data_classification.mask_value', matchColumns: [{ alias: 'd', condition: "type = 'date'" }], using: [{ param: 'value', alias: 'd' }], toPrincipals: ['analyst'] }, null, 'mask-date', ctx));
    const analyst = unwrap(await run(s => w.catalog.datasetAccess(s, human('analyst'), dataset, ctx)));
    const sample0 = [{ type: 'integer', value: '1' }, { type: 'string', value: '529.982.247-25' }, { type: 'string', value: 'ana@exemplo.com.br' }, { type: 'string', value: 'Ana' }, { type: 'string', value: 'EMP-1' }, { type: 'date', value: '2026-03-04' }] as never[];
    const shown = analyst.governance!.mask(sample0) as Array<{ type: string; value: string }>;
    assert.equal(shown[2]!.value, createHash('sha256').update('ana@exemplo.com.br').digest('hex'));
    assert.deepEqual(shown[5], { type: 'date', value: '1970-01-01' });
    assert.equal(shown[3]!.value, 'Ana');
    // The policy function selector sees the system function (GET /v1/functions?catalog=system&schema=data_classification).
    const fns = createFunctionsService({ policy, register: async () => undefined });
    assert.deepEqual((await run(s => fns.list(s, human('analyst'), 'system', 'data_classification', ctx))).items.map(f => f.name), ['system.data_classification.mask_value']);
    assert.equal(unwrap(await run(s => svc.classDetail(s, owner, 'class.email_address', {}, ctx))).policies.some(p => p.name === 'mask_email_address'), true);
    assert.equal(unwrap(await run(s => svc.review(s, owner, emailId, null, ctx))).reviewStatus, null);
    assert.deepEqual(await columnTags('email', dataset), []);
    assert.equal(unwrap(await run(s => svc.classDetail(s, owner, 'class.email_address', {}, ctx))).columns[0]!.tagApplied, false);
    assert.equal(unwrap(await run(s => svc.classDetail(s, owner, 'class.br_cpf', {}, ctx))).columns[0]!.tagApplied, true);

    // The user does not write free class.* keys (the contract refuses) and the user's PUT preserves the server tag (see ObjectTagsRequest).
    // Delete removes the column tag and prevents reapplying.
    const detectionId = detail.columns[0]!.id;
    assert.ok(await run(s => svc.exclude(s, stranger, detectionId, ctx)) instanceof Denied);
    const excluded = unwrap(await run(s => svc.exclude(s, owner, detectionId, ctx)));
    assert.deepEqual([excluded.excluded, excluded.reviewStatus], [true, 'excluded']);
    // The deleted line remains listed in the review (and exits the count).
    assert.equal(unwrap(await run(s => svc.classDetail(s, owner, 'class.br_cpf', {}, ctx))).columns[0]!.reviewStatus, 'excluded');
    assert.deepEqual(await columnTags('cpf', dataset), []);
    unwrap(await run(s => svc.triggerScan(s, owner, 'workspace', ctx)));
    await tick();
    assert.deepEqual(await columnTags('cpf', dataset), []);
    assert.equal(unwrap(await run(s => svc.results(s, owner, {}, ctx))).items.find(i => i.classKey === 'class.br_cpf'), undefined);

    // Scans: list and bug filter.
    const scans = unwrap(await run(s => svc.listScans(s, owner, {}, ctx)));
    assert.ok(scans.items.length >= 3 && scans.items.every(i => i.state === 'succeeded'));
    assert.deepEqual(unwrap(await run(s => svc.listScans(s, owner, { status: 'error' }, ctx))).items, []);

    // Custom sorters: rule generated from the example column; tag created on time; complete scan after creating.
    const draft = { tagKey: 'department', tagValue: 'employee', description: 'Matrícula de funcionário', columns: [{ catalog: 'workspace', schema: 'default', table: 'customers', column: 'obs' }], createTag: true, runFullScan: true };
    assert.ok(await run(s => svc.previewClassifier(s, viewer, draft, ctx)) instanceof Denied);
    const preview = unwrap(await run(s => svc.previewClassifier(s, owner, draft, ctx))) as { pending: boolean; ruleValid: boolean; previewColumns: Array<{ name: string; values: string[] }> };
    assert.equal(preview.ruleValid, true);
    assert.equal(preview.previewColumns.length, 2);
    assert.ok(preview.previewColumns.every(c => c.values.length === 3));
    assert.ok(preview.previewColumns[0]!.values.every(v => /^EMP-\d{4}$/.test(v) && !table.obs.includes(v)));
    const created = unwrap(await run(s => svc.createClassifier(s, owner, draft, 'k-clf', ctx))) as { id: string; state: string; revision: number; createdBy: string; updatedByName: string };
    assert.equal(created.state, 'active');
    assert.equal(created.createdBy, 'admin');
    const open = unwrap(await run(s => svc.getConfig(s, owner, 'workspace', ctx)));
    assert.equal(open.scanInProgress, true);
    await tick();
    assert.deepEqual(await columnTags('obs', dataset), [{ key: 'department', value: 'employee' }]);
    const custom = unwrap(await run(s => svc.results(s, owner, {}, ctx))).items.find(i => i.kind === 'custom');
    assert.equal(custom?.detectedColumns, 1);
    assert.equal(unwrap(await run(s => svc.listClassifiers(s, owner, { tag: 'depart' }))).items[0]!.detectedColumns, 1);
    assert.equal(unwrap(await run(s => svc.listClassifiers(s, owner, { tag: 'zzz' }))).items.length, 0);
    assert.ok(await run(s => svc.getClassifier(s, stranger, created.id, ctx)) instanceof Denied === false);
    // Immutable Tag/valor and CAS; columns without SELECT are refused.
    assert.equal((await refusalOf(run(s => svc.updateClassifier(s, owner, created.id, { ...draft, tagValue: 'outro' }, created.revision, 'k-u1', ctx)))).status, 400);
    assert.equal((await refusalOf(run(s => svc.updateClassifier(s, owner, created.id, draft, 99, 'k-u2', ctx)))).status, 409);
    assert.ok(await run(s => svc.createClassifier(s, human('viewer'), { ...draft, createTag: false, columns: [] }, 'k-v', ctx)) instanceof Denied);
    const updated = unwrap(await run(s => svc.updateClassifier(s, owner, created.id, { ...draft, description: 'Código do funcionário', createTag: false }, created.revision, 'k-u3', ctx))) as { revision: number };
    assert.equal(updated.revision, 2);
    // Suspended when the rule cannot be generated.
    const empty = unwrap(await run(s => svc.createClassifier(s, owner, { tagKey: 'department', tagValue: 'vazio', description: 'a b', columns: [] }, 'k-empty', ctx))) as { state: string; suspendedReason: string };
    assert.deepEqual([empty.state, empty.suspendedReason], ['suspended', 'rule_generation_failed']);
    assert.equal(unwrap(await run(s => svc.results(s, owner, {}, ctx))).suspended.length, 1);
    // 50 per workspace limit.
    for (let n = 0; n < 48; n++) unwrap(await run(s => svc.createClassifier(s, owner, { tagKey: 'department', tagValue: 'v' + n, description: 'Código do funcionário ' + n, columns: [] }, 'k-n' + n, ctx)));
    assert.equal((await refusalOf(run(s => svc.createClassifier(s, owner, { tagKey: 'department', tagValue: 'extra', description: 'Código do funcionário', columns: [] }, 'k-extra', ctx)))).status, 429);
    // Delete: Removes the results detections and keeps the tag applied.
    unwrap(await run(s => svc.deleteClassifier(s, owner, created.id, 2, 'k-del', ctx)));
    assert.equal(unwrap(await run(s => svc.results(s, owner, {}, ctx))).items.find(i => i.kind === 'custom'), undefined);
    assert.deepEqual(await columnTags('obs', dataset), [{ key: 'department', value: 'employee' }]);

    // Disable: Deletes settings and detections for scans and leaves tags.
    const disabled = unwrap(await run(s => svc.putConfig(s, owner, 'workspace', { enabled: false }, 1, 'k-off', ctx)));
    assert.deepEqual([disabled.enabled, disabled.revision], [false, 0]);
    assert.equal((await run(s => s.query('SELECT 1 FROM dados.data_classification_configs'))).rowCount, 0);
    assert.equal((await run(s => s.query('SELECT 1 FROM dados.data_classification_detections'))).rowCount, 0);
    assert.ok(await run(s => svc.results(s, owner, { catalog: 'workspace' }, ctx)) instanceof Denied);
    assert.deepEqual(await columnTags('obs', dataset), [{ key: 'department', value: 'employee' }]);
    // Re-enable requires If-Match 0 (review starts again).
    assert.equal(unwrap(await run(s => svc.putConfig(s, owner, 'workspace', { enabled: true }, 0, 'k-on2', ctx))).revision, 1);

    // Tenants isolation (RLS).
    assert.equal((await w.run(B, s => s.query('SELECT 1 FROM dados.data_classification_configs'))).rowCount, 0);
    assert.equal((await w.run(B, s => s.query('SELECT 1 FROM dados.data_classifiers'))).rowCount, 0);
  } finally { await w.close(); }
});

test('DAT-353: Full queue makes scanning wait vacant; only refusal of access turns permission error', async () => {
  const w = await buildWorld();
  const owner = human('admin', A, ['admins', 'admin']);
  const policy = { versionKey: w.policyKey };
  // Lie queue: accepts `room` readings at the same time and delivers each one on the next lap.
  let room = 3, peak = 0;
  const queue = new Set<string>();
  const sample: SampleReader = async (_s, _actor, req) => {
    if (req.ref) { queue.delete(req.ref); return { status: 'ready', rows: Object.fromEntries(req.columns.map(c => [c.name, table[c.name as keyof typeof table] ?? []])) }; }
    if (req.table === 't00') return { status: 'denied' };
    if (queue.size >= room) return { status: 'busy' };
    queue.add('run-' + req.table); peak = Math.max(peak, queue.size);
    return { status: 'pending', ref: 'run-' + req.table };
  };
  const svc = createDataClassificationService({ policy, actor: async (_s, principal) => identityOf(principal), sample, now: () => w.clock.current });
  const run = <T>(fn: (s: Parameters<Parameters<typeof w.run>[1]>[0]) => Promise<T>) => w.run(A, fn);
  const last = async () => (await run(s => s.query<{ state: string; tables_scanned: number; errors: number; error_messages: string[] }>('SELECT state,tables_scanned,errors,error_messages FROM dados.data_classification_scans ORDER BY created_at DESC, scan_id DESC LIMIT 1'))).rows[0]!;
  const ticks = async (n: number) => { for (let i = 0; i < n && ['queued', 'running'].includes((await last()).state); i++) await run(s => svc.tick(s, ctx)); };
  try {
    await run(s => grantMembership(s, { actor: owner.principal, requestId: ctx.requestId }, { workspaceId: 'default', subjectId: 'admin', subjectKind: 'human', groups: ['admin'] }));
    await run(s => w.catalog.ensureDefaultNamespaces(s, WS, { principal: owner.principal, requestId: ctx.requestId }));
    for (let n = 0; n < 12; n++) {
      const name = 't' + String(n).padStart(2, '0'), asset = await w.asset(A, 'dataset', name);
      await w.commit(A, asset.ref.id, { expected: null, next: 'c' + n, schema: { schemaVersion: 'v1', columns: columns as never } });
      await run(s => w.catalog.registerTable(s, WS, { catalog: 'workspace', schema: 'default', table: name, datasetId: asset.ref.id, createdBy: 'admin', now: w.clock.current, ownershipActor: owner.principal, requestId: ctx.requestId } as never));
    }
    unwrap(await run(s => svc.putConfig(s, owner, 'workspace', { enabled: true }, 0, 'k-353', ctx)));
    await ticks(20);
    assert.deepEqual(await last(), { state: 'succeeded', tables_scanned: 11, errors: 1, error_messages: ['t00: no permission to read'] });

    // With a queue left, the scan does not occupy more than 5 vacancies: the rest is from people's consultations.
    room = 100; peak = 0; w.clock.current = new Date(w.clock.current.getTime() + 60_000);
    unwrap(await run(s => svc.triggerScan(s, owner, 'workspace', ctx)));
    await ticks(20);
    assert.deepEqual([(await last()).tables_scanned, peak], [11, 5]);

    // No vacancy for more than half an hour: it ends with the right motive, without blaming permission.
    room = 0; w.clock.current = new Date(w.clock.current.getTime() + 60_000);
    unwrap(await run(s => svc.triggerScan(s, owner, 'workspace', ctx)));
    await ticks(2);
    assert.equal((await last()).state, 'running');
    w.clock.current = new Date(w.clock.current.getTime() + 31 * 60_000);
    await ticks(1);
    const stuck = await last();
    assert.equal(stuck.state, 'failed');
    assert.equal(stuck.error_messages.filter(m => m.endsWith(': no compute capacity')).length, 11);
  } finally { await w.close(); }
});
