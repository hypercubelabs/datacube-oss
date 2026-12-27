// DAT-360: connection by large junction table in a small type. Publish does not wait for the junction: the worker creates the links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, modeler, str } from './world.ts';
import type { LogicalSchema, ObjectTypeRequest } from '@datacube/contracts-ts';

test('merge above the request limit, or that API does not read: publish, and worker creates links', async () => {
  const w = await buildWorld({ publishObjects: 5 });
  try {
    const column = (name: string) => ({ name, type: 'string' as const, nullable: false });
    const table = async (name: string, columns: string[], rows: string[][]) => {
      const id = await w.dataset(A, name), schema: LogicalSchema = { schemaVersion: 'v1', columns: columns.map(column) };
      await w.rule(A, { policyId: `${name}-source`, subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'dataset', id }, operations: ['read'], allowedColumns: columns });
      return (await w.commit(A, id, { expected: null, next: `${name}-1`, schema, rows: rows.map(row => row.map(value => str(value))) })).outputs[0]!.resource;
    };
    const people = await table('jl-people', ['id'], [['1'], ['2']]);
    const pairs = await table('jl-pairs', ['src', 'dst'], [['1', '1'], ['1', '2'], ['2', '1'], ['2', '2'], ['1', 'x'], ['2', 'x']]);
    const few = await table('jl-few', ['src', 'dst'], [['1', '2']]);
    await w.rule(A, { policyId: 'jl-type', subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'object-type', id: 'jlPerson' }, operations: ['create', 'read', 'write'], allowedColumns: ['id'] });
    const definition: ObjectTypeRequest = { typeId: 'jlPerson', identifierProperty: 'id', properties: [{ column: column('id'), owner: 'source', derivation: null }], interfaces: [], relations: [], projection: { dataset: people, strategy: 'materialized' } };
    await w.createType(A, definition, 'jl-create');
    await w.project(A);
    const link = (name: string, dataset: typeof pairs): ObjectTypeRequest['relations'][number] => ({ name, targetType: { tenantId: A, workspaceId: WS, kind: 'object-type', id: 'jlPerson', version: 'current' }, cardinality: 'many', onDelete: 'unlink', backing: { kind: 'dataset', dataset, sourceColumn: 'src', targetColumn: 'dst', properties: [] } });
    const publish = async (relations: ObjectTypeRequest['relations'], from: number) => unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'jlPerson', { ...definition, relations }, from, `jl-${from}`, ctx)));
    const links = async (name: string) => (await w.testDb.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM ontologia.relations WHERE tenant_id = $1 AND relation_type = $2 AND NOT tombstone", [A, name])).rows[0]!.n;

    await publish([link('few', few)], 1);
    assert.equal(await links('few'), 1, 'small merge appears when publishing');

    await publish([link('few', few), link('pairs', pairs)], 2);
    assert.equal(await links('pairs'), 0);
    assert.equal(await links('few'), 1, 'the links that already existed continue');
    await w.project(A);
    assert.equal(await links('pairs'), 4, 'only the tips that exist have seen connection');

    w.reader.failNext(new Error('snapshot_read_unavailable'));
    await publish([link('few', few), link('again', few)], 3);
    assert.equal(await links('again'), 0);
    await w.project(A);
    assert.equal(await links('again'), 1);
  } finally { await w.close(); }
});
