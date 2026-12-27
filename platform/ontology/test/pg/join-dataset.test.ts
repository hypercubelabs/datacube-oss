import test from 'node:test';
import assert from 'node:assert/strict';
import { registerRowFilter } from '@datacube/catalog';
import { graphObjects } from '../../src/analysis.ts';
import { Denied, unwrap, relationIdOf } from '../../src/index.ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { A, B, WS, buildWorld, ctx, datasetIdsOf, human, int, modeler, principal, str } from './world.ts';
import type { LogicalSchema } from '@datacube/contracts-ts';

test('N:N merge projects attributes, filters current access and rejects atomicly duplicated pairs', async () => {
  const w=await buildWorld();
  try {
    await w.seedDatasets(A); await w.seedTypes(A); await w.project(A);
    const join=await w.dataset(A,'join-example');
    const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'src',type:'string',nullable:false},{name:'dst',type:'string',nullable:false},{name:'role',type:'string',nullable:false},{name:'secret',type:'string',nullable:false}]};
    await w.commit(A,join,{expected:null,next:'s1',schema,rows:[[str('PED-1001'),str('S-01'),str('buyer'),str('hidden')],[str('PED-1001'),str('S-02'),str('seller'),str('private')],[str('PED-1003'),str('S-01'),str('other'),str('secret')]]});
    await w.rule(A,{policyId:'join-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['src','dst','role','secret']});
    const request=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A)).order;
    request.relations.push({name:'partners',targetType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'supplier',version:'current'},cardinality:'many',onDelete:'unlink',backing:{kind:'dataset',dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:join,version:'current'},sourceColumn:'src',targetColumn:'dst',properties:[schema.columns[2]!,schema.columns[3]!]}});
    const foreign=structuredClone(request); foreign.relations.at(-1)!.backing!.dataset.tenantId=B;
    await assert.rejects(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',foreign,1,'foreign-join',ctx)));
    unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',request,1,'join-version',ctx)));
    await w.project(A);
    const id=relationIdOf('partners','order:PED-1001','supplier:S-01');
    const relation=unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)));
    assert.deepEqual(relation.properties,{role:str('buyer'),secret:str('hidden')});
    assert.equal(relation.backingSnapshot?.snapshotId,'s1');
    const readsBeforeMetadata=w.reader.reads.length;
    const metadataOnly={...request,displayName:'Orders with partners',relations:request.relations.map(relation=>relation.name==='partners'?{...relation,displayName:'Partner suppliers',inverseDisplayName:'Partner orders'}:relation)};
    const metadataSaved=unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',metadataOnly,2,'join-metadata-only',ctx)));
    assert.equal(metadataSaved.ref.version,'v3');
    assert.equal(w.reader.reads.length,readsBeforeMetadata,'metadata do not reread N:N backing already reconciled');
    await assert.rejects(w.run(A,s=>s.query('UPDATE ontologia.relations SET backing_properties=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND relation_id=$3',[A,WS,id])),{code:'23514'});
    const inverse=unwrap(await w.run(A,s=>w.ontology.listRelations(s,modeler(),'supplier:S-01',{},ctx)));
    assert.equal(inverse.items.filter(r=>r.relationType==='partners').length,2);
    assert.ok(await w.run(B,s=>w.ontology.getRelation(s,human('modeler',B,['modelers']),id,ctx)) instanceof Denied);
    assert.ok(await w.run(A,s=>w.ontology.linkObjects(s,modeler(),{source:'order:PED-1001',target:'supplier:S-01',relation:'partners'},ctx)).then(()=>false,()=>true));
    await w.rule(A,{policyId:'join-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['src','dst','role']});
    const limited=unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)));
    assert.deepEqual(limited.properties,{role:str('buyer')});
    await w.rule(A,{policyId:'join-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['role']});
    assert.ok(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)) instanceof Denied);
    const replay=unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',request,1,'join-version',ctx)));
    assert.ok(!replay.relations.some(r=>r.name==='partners'));
    const list=unwrap(await w.run(A,s=>w.ontology.listRelations(s,modeler(),'order:PED-1001',{},ctx)));
    assert.ok(!list.items.some(r=>r.relationType==='partners'));
    const inverseHidden=unwrap(await w.run(A,s=>w.ontology.listRelations(s,modeler(),'supplier:S-01',{limit:1},ctx)));
    assert.ok(!inverseHidden.items.some(r=>r.relationType==='partners'));
    const rt={policy:{versionKey:w.policyKey},catalog:w.catalog,cursorKey:w.cursorKey,reader:w.reader,cursorTtlSeconds:600,now:()=>w.clock.current};
    const graph=unwrap(await w.run(A,s=>graphObjects(rt,s,modeler(),{startObjectId:'supplier:S-01',maxHops:1,maxNodes:100,relationTypes:['partners']},ctx)));
    assert.deepEqual(graph.edges,[]);
    const filter=(await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:'join-filter'},{column:'src',operator:'in',values:[str('PED-1001')]}))).digest;
    await w.rule(A,{policyId:'join-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['src','dst','role'],rowFilterDigest:filter});
    assert.ok(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)) instanceof Denied);
    await w.rule(A,{policyId:'join-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['src','dst','role','secret']});
    await w.commit(A,join,{expected:'s1',next:'s2',schema,rows:[[str('PED-1001'),str('S-01'),str('updated'),str('hidden')]]});
    await w.project(A);
    const updated=unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)));
    assert.equal(updated.properties?.role?.value,'updated');assert.equal(updated.revision,relation.revision+1);
    assert.ok(await w.run(A,s=>w.ontology.getRelation(s,modeler(),relationIdOf('partners','order:PED-1001','supplier:S-02'),ctx)) instanceof Denied);
    await w.commit(A,join,{expected:'s2',next:'s3',schema,rows:[[str('PED-1001'),str('S-01'),str('x'),str('a')],[str('PED-1001'),str('S-01'),str('y'),str('b')]]});
    await assert.rejects(w.run(A,s=>w.ontology.projectDataset(s,WS,join,ctx)),{code:'duplicate_key'});
    assert.deepEqual(unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx))),updated);
    // Controlled operational state: the same failure can come from outgoing junction
    // or from the incoming cascade. Code never reveals revoked backup.
    await w.run(A,s=>s.query(`INSERT INTO ontologia.projection_failures
      (tenant_id,workspace_id,type_id,attempts,last_code,last_failed_at,next_attempt_at)
      SELECT $1,$2,type_id,1,'duplicate_key',$3,$3 FROM unnest(ARRAY['order','supplier']) AS type_id`,[A,WS,w.clock.current]));
    for(const type of ['order','supplier'])assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),type,'current',ctx))).projection.failure?.code,'duplicate_key');
    const withoutJoin=structuredClone(request);withoutJoin.relations=withoutJoin.relations.filter(r=>r.name!=='partners');
    await w.rule(A,{policyId:'join-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['role']});
    for(const type of ['order','supplier'])assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),type,'current',ctx))).projection.failure,undefined,'private junction does not reveal diagnosis outgoing/incoming');
    assert.ok(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',withoutJoin,3,'hidden-join-remove',ctx)) instanceof Denied);
    assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'order','current',ctx))).ref.version,'v3');
    await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'dataset',$3,'administrative')",[A,WS,join]);
    const removed=unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',withoutJoin,3,'deleted-join-remove',ctx)));
    assert.equal(removed.ref.version,'v4');assert.ok(!removed.relations.some(r=>r.name==='partners'));
    assert.equal((await w.testDb.admin.query('SELECT count(*)::int AS n FROM ontologia.projection_failures WHERE tenant_id=$1 AND workspace_id=$2',[A,WS])).rows[0]!.n,0,'new topology invalidates old failures including incoming');
    assert.ok(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)) instanceof Denied);

  } finally { await w.close(); }
});

test('two relationships reuse only complete physical reading and failure in the second undo version and relations with the other', async () => {
  const w = await buildWorld();
  try {
    await w.seedDatasets(A); await w.seedTypes(A); await w.project(A);
    const join = await w.dataset(A, 'join-shared-snapshot');
    const schema: LogicalSchema = { schemaVersion: 'v1', columns: [
      { name: 'src', type: 'string', nullable: false }, { name: 'dst', type: 'string', nullable: false },
      { name: 'role', type: 'string', nullable: false }, { name: 'score', type: 'integer', nullable: false },
    ] };
    await w.commit(A, join, { expected: null, next: 's1', schema, emit: false, rows: [
      [str('PED-1001'), str('S-01'), str('buyer'), int(7)],
      [str('PED-1003'), str('S-02'), str('seller'), int(8)],
    ] });
    await w.rule(A, { policyId: 'shared-join-modeler', subject: { kind: 'human', id: 'modeler' }, resource: { kind: 'dataset', id: join }, operations: ['read'], allowedColumns: ['src', 'dst', 'role', 'score'] });
    const request = fixtureTypes({ tenantId: A, workspaceId: WS }, datasetIdsOf(A)).order;
    request.relations.push({ name: 'partners', targetType: { tenantId: A, workspaceId: WS, kind: 'object-type', id: 'supplier', version: 'current' }, cardinality: 'many', onDelete: 'unlink',
      backing: { kind: 'dataset', dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: join, version: 'current' }, sourceColumn: 'src', targetColumn: 'dst', properties: [schema.columns[2]!] } });
    unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'order', request, 1, 'shared-first', ctx)));
    const second = structuredClone(request.relations.at(-1)!);
    second.name = 'ratings'; second.backing!.properties = [schema.columns[3]!];
    request.relations.push(second);
    const physicalReads = () => w.reader.reads.filter(read => read.dataset.id === join).length;
    const before = physicalReads();
    const saved = unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'order', request, 2, 'shared-second', ctx)));
    assert.equal(saved.ref.version, 'v3');
    assert.equal(physicalReads() - before, 1, 'existing and new relationship use a physical reading');
    for (const [source, target, role, score] of [['PED-1001', 'S-01', 'buyer', 7], ['PED-1003', 'S-02', 'seller', 8]] as const) {
      for (const [name, properties] of [['partners', { role: str(role) }], ['ratings', { score: int(score) }]] as const) {
        const relation = unwrap(await w.run(A, s => w.ontology.getRelation(s, modeler(), relationIdOf(name, `order:${source}`, `supplier:${target}`), ctx)));
        assert.deepEqual(relation.properties, properties);
        assert.equal(relation.backingSnapshot?.snapshotId, 's1');
      }
    }
    const next = structuredClone(request);
    next.relations.find(relation => relation.name === 'partners')!.onDelete = 'tombstone';
    unwrap(await w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'order', next, 3, 'shared-new-operation', ctx)));
    assert.equal(physicalReads() - before, 2, 'Next operation reloads same snapshot');
    const relationRows = () => w.run(A, async s => (await s.query('SELECT * FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY relation_id', [A, WS])).rows);
    const preserved = await relationRows();
    const versionCount = () => w.run(A, async s => (await s.query('SELECT count(*)::int AS n FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3', [A, WS, 'order'])).rows[0]!.n);
    const versionsBefore = await versionCount();
    // First relationship accepts role and writes; the second needs to refuse score
    // even using physical batches already verified in the memo of the first.
    await w.commit(A, join, { expected: 's1', next: 's2', schema, emit: false, rows: [
      [str('PED-1001'), str('S-01'), str('must rollback'), str('invalid integer')],
    ] });
    const readsBeforeFailure = physicalReads();
    await assert.rejects(w.run(A, s => w.ontology.createTypeVersion(s, modeler(), 'order', request, 4, 'shared-invalid-second', ctx)), { code: 'invalid_row' });
    assert.equal(physicalReads() - readsBeforeFailure, 1, 'second relationship revalidates hit data');
    assert.equal(unwrap(await w.run(A, s => w.ontology.getTypeVersion(s, modeler(), 'order', 'current', ctx))).ref.version, 'v4');
    assert.equal(await versionCount(), versionsBefore, 'no partial version');
    assert.deepEqual(await relationRows(), preserved, 'rollback restores all relationships, properties and revisions');
  } finally { await w.close(); }
});

