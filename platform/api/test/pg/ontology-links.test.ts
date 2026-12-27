// DAT-111 Return: Key link post post objects, by HTTP and actual PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '@datacube/catalog';
import type { ObjectTypeRequest, TypedValue } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { registerRowFilter } from '@datacube/catalog';
import { A, B, WS1, WS2, buildWorld, digestRow, installer } from './world.ts';

const str = (value: string): TypedValue => ({ type: 'string', value });
const nil: TypedValue = { type: 'null', value: null };

test('link published after objects backfill; new snapshot connects new objects; voids and prohibited tips do not leak', async () => {
  const w = await buildWorld();
  try {
    const seed = { actor: installer(A), requestId: 'links-policy' };
    const identity = { principal: { ...installer(A), subjectId: 'carol', subjectKind: 'human' as const, groups: ['admins'], purpose: 'interactive' }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } };
    const columns = [{ name: 'id', type: 'string' as const, nullable: false }, { name: 'origem_id', type: 'string' as const, nullable: true }];
    const schema = { schemaVersion: 'v1', columns };
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, seed, { policyId: 'links-dataset', workspaceId: WS1, subject: { kind: 'human', id: 'carol' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'origem_id'] });
      await publishPolicy(s, seed, { policyId: 'links-type', workspaceId: WS1, subject: { kind: 'human', id: 'carol' }, resource: { kind: 'object-type' }, operations: ['create', 'read', 'write'], allowedColumns: ['id', 'origem_id'] });
    });
    const asset = unwrap(await w.app.withTenant(A, s => w.catalog.createAsset(s, identity, { parent: null, kind: 'dataset', name: 'Locais de teste', classification: 'internal' }, 'links-dataset', seed)));
    const dataset = { ...asset.ref, version: 'current' };
    const rows = [[str('EU05'), nil], [str('EU06'), str('EU05')], [str('VAZIO'), str('')], [str('NULO'), nil], [str('AUSENTE'), str('EU07')]];
    async function commit(version: number, values: TypedValue[][]) {
      await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, identity, {
        commit: { dataset, expectedSnapshotId: version === 1 ? null : `s${version - 1}`, newSnapshotId: `s${version}`, metadataDigest: digestRow(String(version)), runId: `links-run-${version}`, attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `links-s${version}`, validatedOutputDigest: digestRow('a') },
        schema, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS1, kind: 'iceberg-binding', id: 'links-binding', version: 'v1' },
      }, seed).then(unwrap));
      w.reader.seed({ tenantId: A, workspaceId: WS1 }, dataset.id, `s${version}`, values);
    }
    await commit(1, rows);
    const base: ObjectTypeRequest = { typeId: 'locais_teste', identifierProperty: 'id', interfaces: [], relations: [], properties: columns.map(column => ({ column, owner: 'source', derivation: null })), projection: { dataset, strategy: 'materialized' } };
    const address = await w.fastify.listen({ host: '127.0.0.1', port: 0 });
    const token = await w.token({ sub: 'carol' });
    async function call(path: string, body?: unknown, headers: Record<string, string> = {}, bearer = token) {
      const response = await fetch(`${address}/v1/${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${bearer}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json() as any;
      assert.equal(response.status, body ? 201 : 200, JSON.stringify(result));
      return result;
    }
    const relations = (id: string, bearer = token) => call(`objects/locais_teste:${id}/relations`, undefined, {}, bearer).then(result => result.items);
    await call('object-types', base, { 'idempotency-key': 'links-v1' });
    await w.app.withTenant(A, s => w.ontology.projectType(s, WS1, base.typeId, { requestId: 'links-project' }));
    assert.deepEqual(await relations('EU06'), []);
    const linked = { ...base, relations: [{ name: 'origem_id', displayName: 'origem', inverseDisplayName: 'destinos', targetType: { tenantId: A, workspaceId: WS1, kind: 'object-type', id: base.typeId, version: 'current' }, cardinality: 'one', onDelete: 'unlink' }] };
    const publishHeaders = { 'idempotency-key': 'links-v2', 'if-match': '"1"' };
    const published = await call('object-types/locais_teste/versions', linked, publishHeaders);
    const existing = await relations('EU06');
    assert.equal(existing.length, 1, 'publication should materialize EU06 -> EU05 without reprojecting');
    assert.equal(existing[0].target.objectId, 'locais_teste:EU05');
    assert.deepEqual(await call('object-types/locais_teste/versions', linked, publishHeaders), published);
    assert.deepEqual(await relations('EU06'), existing, 'retry does not duplicate or change revision');
    for (const id of ['VAZIO', 'NULO', 'AUSENTE']) assert.deepEqual(await relations(id), []);
    await commit(2, [...rows, [str('EU07'), str('EU06')]]);
    await w.app.withTenant(A, s => w.ontology.projectType(s, WS1, base.typeId, { requestId: 'links-new-objects' }));
    assert.equal((await relations('EU07')).filter((r: any) => r.source.objectId === 'locais_teste:EU07' && r.target.objectId === 'locais_teste:EU06').length, 1);
    assert.equal((await relations('AUSENTE'))[0].target.objectId, 'locais_teste:EU07', 'Target arriving later also calls');
    for (const id of ['VAZIO', 'NULO']) assert.deepEqual(await relations(id), []);
    // Filter on both ends: read EU06 does not grant EU05; coluna-chave hides the relationship as well.
    await w.app.withTenant(A, async s => {
      const filter = await registerRowFilter(s, seed, { column: 'id', operator: 'in', values: [str('EU06')] });
      await publishPolicy(s, seed, { policyId: 'links-ana', workspaceId: WS1, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'object-type', id: base.typeId }, operations: ['read'], allowedColumns: ['id', 'origem_id'], rowFilterDigest: filter.digest });
      await publishPolicy(s, seed, { policyId: 'links-bob', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'object-type', id: base.typeId }, operations: ['read'], allowedColumns: ['id'] });
    });
    for (const subject of ['ana', 'bob']) assert.deepEqual(await relations('EU06', await w.token({ sub: subject })), []);
    // The role of the application remains subject to the tenant and backfill only records in the publication workspace.
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT 1 FROM ontologia.relations'))).rowCount, 0);
    assert.equal((await w.testDb.admin.query('SELECT 1 FROM ontologia.relations WHERE workspace_id = $1', [WS2])).rowCount, 0);
    assert.deepEqual(w.unexpected, []);
  } finally {
    await w.close();
  }
});
