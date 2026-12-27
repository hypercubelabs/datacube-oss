import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {lineageRunName,listLineage} from '../../src/lineage.ts';
import type {LineagePorts} from '../../src/lineage.ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {Deps} from '../../src/deps.ts';
import type {ResourceRef,SnapshotRef} from '@datacube/contracts-ts';
test('Run name complies with the public contract even with job name at Unicode limit',()=>{
 const at=new Date('2026-11-01T12:00:00Z');
 const page=(name:string)=>({items:[{kind:'run',id:'run',name,direction:'upstream',lastActivityAt:at.toISOString()}]});
 assert.match(lineageRunName('Example preparation',at),/^Example preparation · /);
 for(const name of ['x'.repeat(4096),'😀'.repeat(4096)]){
  assert.equal(isValid('LineagePage',page(name+' · '+at.toISOString())),false);
  const label=lineageRunName(name,at);assert.equal([...label].length,4096);assert.equal(isValid('LineagePage',page(label)),true);assert.ok(label.endsWith(at.toISOString()));
 }
});

test('internal run label never resurrects input resetted or hidden by politics',async()=>{
 const resource=(id:string):ResourceRef=>({tenantId:'tenant',workspaceId:'workspace',kind:'dataset',id,version:'v1'});
 const snapshot=(id:string):SnapshotRef=>({resource:resource(id),snapshotId:'snapshot-'+id,digest:'sha256:'+'a'.repeat(64)});
 const row={run_id:'run',workspace_id:'workspace',subject_id:'owner',definition_ref:null,receipt:null,read_at:new Date(),spec:{inputs:[snapshot('historic'),snapshot('live')]}};
 const session={tenantId:'tenant',query:async()=>({rows:[row]})} as unknown as TenantSession;
 const identity={principal:{workspaceId:'workspace',subjectId:'owner'}} as ResolvedIdentity;
 for(const hidden of ['reset','policy']){
  const ports:LineagePorts={rootRunIds:async()=>null,bindings:async()=>[],columns:async()=>[],retained:async ref=>hidden!=='reset'||ref.resource.id!=='historic',describe:async ref=>ref.id==='historic'&&hidden==='policy'?null:{kind:'dataset',id:ref.id,name:ref.id==='historic'?'Private relationship':'Current table'}};
  const result=await listLineage({} as Deps,session,identity,resource('live'),{},ports,{requestId:'privacy'});
  assert.ok(result.ok);if(!result.ok)return;
  assert.ok(result.value.items.some(item=>!('masked' in item)&&item.kind==='run'&&item.name.startsWith('Current table · ')));
  assert.ok(!JSON.stringify(result.value).includes('Private relationship'));
 }
});

test('read the sample of the table (Sample Data) does not turn Downstream run on the line; other readings continue',async()=>{
 const resource=(id:string,kind='dataset'):ResourceRef=>({tenantId:'tenant',workspaceId:'workspace',kind,id,version:'v1'});
 const snapshot:SnapshotRef={resource:resource('acervo'),snapshotId:'snapshot-acervo',digest:'sha256:'+'a'.repeat(64)};
 const row=(run:string,query:string)=>({run_id:run,workspace_id:'workspace',subject_id:'owner',definition_ref:resource(query,'query'),receipt:null,read_at:new Date(),spec:{inputs:[snapshot]}});
 const session={tenantId:'tenant',query:async()=>({rows:[row('run-amostra','sample-'+'0'.repeat(32)+'-r3'),row('run-consulta','query-20261102-053758')]})} as unknown as TenantSession;
 const identity={principal:{workspaceId:'workspace',subjectId:'owner'}} as ResolvedIdentity;
 const ports:LineagePorts={rootRunIds:async()=>null,bindings:async()=>[],columns:async()=>[],retained:async()=>true,
  describe:async ref=>ref.kind==='query'?(ref.id.startsWith('sample-')?undefined:{kind:'query',id:ref.id,name:'Consulta'}):{kind:'dataset',id:ref.id,name:'workspace.default.acervo'},
  preview:ref=>ref.kind==='query'&&ref.id.startsWith('sample-')};
 const result=await listLineage({policy:{versionKey:Buffer.alloc(32)}} as unknown as Deps,session,identity,resource('acervo'),{},ports,{requestId:'amostra'});
 assert.ok(result.ok);if(!result.ok)return;
 const runs=result.value.items.filter(item=>!('masked' in item)&&item.kind==='run');
 assert.equal(runs.length,1);
 assert.ok(result.value.items.some(item=>!('masked' in item)&&item.kind==='query'&&item.id==='query-20261102-053758'&&item.direction==='downstream'));
});
