import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap, relationIdOf } from '../../src/index.ts';
import { fixtureTypes,fixtureSchemas,fixtureRows } from '../../src/fixture.ts';
import { A, WS, buildWorld, ctx, datasetIdsOf, modeler, str } from './world.ts';
import type {LogicalSchema} from '@datacube/contracts-ts';

async function prepare(onDelete:'restrict'|'tombstone') {
  const w=await buildWorld();
  await w.seedDatasets(A); await w.seedTypes(A); await w.project(A);
  const join=await w.dataset(A,`lifecycle-${onDelete}`);
  const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'src',type:'string',nullable:false},{name:'dst',type:'string',nullable:false},{name:'tag',type:'string',nullable:false}]};
  const rows=[[str('PED-1001'),str('S-01'),str('one')],[str('PED-1002'),str('S-02'),str('two')]];
  await w.commit(A,join,{expected:null,next:'j1',schema,rows});
  await w.rule(A,{policyId:'join-lifecycle-read',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:join},operations:['read'],allowedColumns:['src','dst','tag']});
  const request=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A)).order;
  request.relations.push({name:'lifecycle',targetType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'supplier',version:'current'},cardinality:'many',onDelete,backing:{kind:'dataset',dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:join,version:'current'},sourceColumn:'src',targetColumn:'dst',properties:[schema.columns[2]!]}});
  unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',request,1,'lifecycle-define',ctx)));
  await w.project(A);
  return {w,join,schema,request};
}

test('remove par or definition releases restricted object without new snapshot from source',async()=>{
  const {w,join,schema,request}=await prepare('restrict');
  try {
    const suppliers=datasetIdsOf(A).suppliers;
    await w.commit(A,suppliers,{expected:'s1',next:'s2',schema:fixtureSchemas.suppliers,rows:[]});
    await w.run(A,s=>w.ontology.projectDataset(s,WS,suppliers,ctx));
    const state=async(id:string)=>(await w.run(A,s=>s.query<{lifecycle:string}>('SELECT lifecycle FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3',[A,WS,id]))).rows[0]!.lifecycle;
    assert.equal(await state('supplier:S-01'),'inconsistent'); assert.equal(await state('supplier:S-02'),'inconsistent');
    await w.commit(A,join,{expected:'j1',next:'j2',schema,rows:[[str('PED-1002'),str('S-02'),str('two')]]});
    await w.run(A,s=>w.ontology.projectDataset(s,WS,join,ctx));
    assert.equal(await state('supplier:S-01'),'tombstone'); assert.equal(await state('supplier:S-02'),'inconsistent');
    request.relations=request.relations.filter(r=>r.name!=='lifecycle');
    unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',request,2,'lifecycle-remove',ctx)));
    assert.equal(await state('supplier:S-02'),'tombstone');
  } finally {await w.close();}
});

test('onDelete tombstone preserves history and attributes in repeated reprojections',async()=>{
  const {w,join}=await prepare('tombstone');
  try {
    const id=relationIdOf('lifecycle','order:PED-1001','supplier:S-01');
    const initial=unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)));
    await w.commit(A,datasetIdsOf(A).suppliers,{expected:'s1',next:'s2',schema:fixtureSchemas.suppliers,rows:fixtureRows().suppliers.slice(1)});
    await w.run(A,s=>w.ontology.projectDataset(s,WS,datasetIdsOf(A).suppliers,ctx));
    const history=unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx)));
    assert.equal(history.tombstone,true); assert.equal(history.revision,initial.revision+1);
    assert.deepEqual(history.properties,initial.properties); assert.deepEqual(history.backingSnapshot,initial.backingSnapshot);
    await w.run(A,s=>w.ontology.projectDataset(s,WS,join,ctx));
    assert.deepEqual(unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),id,ctx))),history);
  } finally {await w.close();}
});

test('concurrent removal awaits projection and does not recreate join or enter deadlock with inconsistent target',async()=>{
  const {w,request}=await prepare('restrict');
  try {
    const suppliers=datasetIdsOf(A).suppliers;
    await w.commit(A,suppliers,{expected:'s1',next:'s2',schema:fixtureSchemas.suppliers,rows:[]});
    await w.run(A,s=>w.ontology.projectDataset(s,WS,suppliers,ctx));
    const initial=(await w.run(A,s=>s.query<{lifecycle:string}>("SELECT lifecycle FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='supplier:S-01'",[A,WS]))).rows[0];
    assert.equal(initial?.lifecycle,'inconsistent');
    let reached!:()=>void,requested!:()=>void,release!:()=>void;
    const holding=new Promise<void>(resolve=>reached=resolve), attempting=new Promise<void>(resolve=>requested=resolve), gate=new Promise<void>(resolve=>release=resolve);
    const target=w.run(A,async s=>{
      let once=false;
      const wrapped=new Proxy(s,{get(original,key){
        if(key==='query')return async (sql:string,values?:unknown[])=>{
          const result=await original.query(sql,values);
          if(!once && sql.includes('pg_advisory_xact_lock') && String(values?.[0]).startsWith('ontology-join-workspace\n')) {
            once=true;
            await original.query("UPDATE ontologia.objects SET updated_at=updated_at WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='supplier:S-01'",[A,WS]);
            reached();await gate;
          }
          return result;
        };
        return Reflect.get(original,key);
      }});
      return w.ontology.projectType(wrapped,WS,'supplier',ctx);
    });
    await holding;
    request.relations=request.relations.filter(r=>r.name!=='lifecycle');
    const publication=w.run(A,async s=>{
      const wrapped=new Proxy(s,{get(original,key){
        if(key==='query')return async (sql:string,values?:unknown[])=>{
          if(sql.includes('pg_advisory_xact_lock') && String(values?.[0]).startsWith('ontology-join-workspace\n')) requested();
          return original.query(sql,values);
        };
        return Reflect.get(original,key);
      }});
      return unwrap(await w.ontology.createTypeVersion(wrapped,modeler(),'order',request,2,'lifecycle-race-remove',ctx));
    });
    try {await attempting;} finally {release();}
    await Promise.all([target,publication]);
    const remaining=(await w.run(A,s=>s.query("SELECT relation_id FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND relation_type='lifecycle'",[A,WS]))).rows;
    assert.deepEqual(remaining,[]);
    const final=(await w.run(A,s=>s.query<{lifecycle:string}>("SELECT lifecycle FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='supplier:S-01'",[A,WS]))).rows[0];
    assert.equal(final?.lifecycle,'tombstone');
  } finally {await w.close();}
});
