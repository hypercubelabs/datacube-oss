// DAT-345: to change the key or the base type in a type with many objects. The source is given when publishing and the worker rewrites the objects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, int, modeler, str } from './world.ts';
import type { LogicalSchema, ObjectTypeRequest } from '@datacube/contracts-ts';

test('big type: publishes without reprojecting in the request, holds the edition of old id and the worker swaps ids', async () => {
  const w = await buildWorld({ publishObjects: 1 });
  try {
    const source = await w.dataset(A, 'large-key');
    const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string', nullable: false }, { name: 'code', type: 'string', nullable: true }, { name: 'dup', type: 'string', nullable: true }, { name: 'qty', type: 'integer', nullable: true }] };
    const names = [...schema.columns.map(column => column.name), 'note'];
    await w.rule(A, { policyId: 'large-source', subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'dataset', id: source }, operations: ['read'], allowedColumns: names });
    await w.rule(A, { policyId: 'large-type', subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'object-type', id: 'photo' }, operations: ['create', 'read', 'write'], allowedColumns: names });
    const committed = await w.commit(A, source, { expected: null, next: 'large-1', schema, rows: [[str('1'), str('a'), str('x'), int(10)], [str('2'), str('b'), str('x'), int(20)], [str('3'), str('c'), str('y'), int(30)]] });
    const definition: ObjectTypeRequest = { typeId: 'photo', identifierProperty: 'id', properties: [...schema.columns.map(column => ({ column, owner: 'source' as const, derivation: null })), { column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null }], interfaces: [], relations: [], projection: { dataset: committed.outputs[0]!.resource, strategy: 'materialized' } };
    await w.createType(A, definition, 'large-create');
    await w.project(A);
    const publish = (body: ObjectTypeRequest, from: number, key: string) => w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'photo', body, from, key, ctx));
    const read = (id: string) => w.run(A, async s => unwrap(await w.ontology.getObject(s, modeler(), id, ctx)));
    const edit = async (id: string) => { const current = await read(id); return w.run(A, s => w.ontology.writeOperational(s, modeler(), id, { note: str('capa') }, current.object.revision, ctx)); };

    // Repeated key in source: refused before publishing, reading only the key column.
    await assert.rejects(publish({ ...definition, identifierProperty: 'dup' }, 1, 'large-dup'), (error: { status?: number; extras?: { message?: string } }) => error.status === 422 && /dup is not unique/.test(error.extras?.message ?? ''));
    assert.deepEqual(w.reader.reads.at(-1)!.columns, ['dup']);

    const reads = w.reader.reads.length;
    unwrap(await publish({ ...definition, identifierProperty: 'code' }, 1, 'large-key'));
    assert.equal(w.reader.reads.length, reads + 1, 'only the conference reads the source; the projection remains for the worker');
    assert.equal((await read('photo:1')).state === 'tombstone', false);
    await assert.rejects(edit('photo:1'), (error: { status?: number; extras?: { message?: string } }) => error.status === 503 && /still getting their new IDs/.test(error.extras?.message ?? ''));
    await w.project(A);
    assert.equal((await read('photo:1')).state, 'tombstone');
    unwrap(await edit('photo:a'));

    // Base type: converted values arrive with the worker; editing another property continues to be valid in this meio-tempo.
    const converted = { ...definition, identifierProperty: 'code', properties: definition.properties.map(property => property.column.name === 'qty' ? { ...property, column: { name: 'qty', type: 'string' as const, nullable: true } } : property) };
    unwrap(await publish(converted, 2, 'large-type'));
    unwrap(await edit('photo:b'));
    await w.project(A);
    const after = await read('photo:b');
    assert.deepEqual([after.properties.qty, after.properties.note], [str('20'), str('capa')]);
    assert.deepEqual((await read('photo:c')).properties.qty, str('30'));
  } finally { await w.close(); }
});
