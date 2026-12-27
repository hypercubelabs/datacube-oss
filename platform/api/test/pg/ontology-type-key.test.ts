// DAT-248 (front ONT, round 2): source property base type (ONT-04) and Primary key (ONT-05) swap, for type version route.
import test from 'node:test';
import assert from 'node:assert/strict';
import {unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {emitSnapshotCommitted} from '@datacube/ontology/testing';
import type {Principal,ResourceRef} from '@datacube/contracts-ts';
import {A,B,WS1,buildWorld,digestRow,installer} from './world.ts';

const identity=(subjectId:string,subjectKind:Principal['subjectKind']='human')=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const ref=(kind:string,id:string,version='current'):ResourceRef=>({tenantId:A,workspaceId:WS1,kind,id,version});
const s=(value:string)=>({type:'string' as const,value});
const n=(value:number)=>({type:'integer' as const,value:String(value)});
const ts=(value:string)=>({type:'timestamp' as const,value,timezone:'UTC'});
const b=(value:boolean)=>({type:'boolean' as const,value});
const none={type:'null' as const,value:null};

test('Object type (DAT-248): source base type with conversion and exchange of Primary key',async()=>{
 const w=await buildWorld();try{
  const actor=installer(A),ctx={requestId:'ont-key'};
  const columns=['code','qty','at','flag','alt','dup','ref'];
  await w.app.withTenant(A,async x=>{
   for(const [id,subject,kind,ops] of [
    ['ana-type','ana','object-type',['create','read','write','delete']],['ana-data','ana','dataset',['create','read']],
    ['worker','svc-worker','dataset',['write']],['bob-type','bob','object-type',['read']],
   ] as const)await publishPolicy(x,{actor,requestId:ctx.requestId},{workspaceId:WS1,policyId:`key-${id}`,subject:{kind:subject==='svc-worker'?'service':'human',id:subject},resource:{kind},operations:[...ops],allowedColumns:[...columns]});
  });
  const data=unwrap(await w.app.withTenant(A,x=>w.catalog.createAsset(x,identity('ana'),{parent:null,kind:'dataset',name:'ont-key',classification:'internal'},'key-asset',ctx)));
  const schema={schemaVersion:'v1',columns:[
   {name:'code',type:'string' as const,nullable:false},{name:'qty',type:'integer' as const,nullable:true},{name:'at',type:'timestamp' as const,timezone:'UTC',nullable:true},
   {name:'flag',type:'boolean' as const,nullable:true},{name:'alt',type:'string' as const,nullable:true},{name:'dup',type:'string' as const,nullable:true},{name:'ref',type:'string' as const,nullable:true}]};
  const receipt=await w.app.withTenant(A,async x=>{
   const r=unwrap(await w.catalog.commitSnapshot(x,identity('svc-worker','service'),{commit:{dataset:data.ref,expectedSnapshotId:null,newSnapshotId:'key-s1',metadataDigest:digestRow('1'),runId:'run-1',attemptId:'attempt-1',fencingToken:1,idempotencyKey:'commit-1',validatedOutputDigest:digestRow('5')},schema,format:'iceberg',physicalBinding:ref('iceberg-binding','binding-1','v1')},ctx));
   await emitSnapshotCommitted(x,{workspaceId:WS1,receipt:r,requestId:'emit-1'});return r;
  });
  w.reader.seed({tenantId:A,workspaceId:WS1},data.ref.id,'key-s1',[
   [s('one'),n(1),ts('2026-01-02T03:04:05Z'),b(true),s('a'),s('d'),s('one')],
   [s('two'),n(2),ts('2026-02-03T23:59:00Z'),b(false),none,s('d'),s('one')],
   [s('three'),n(12345),none,none,s('c'),s('e'),none],
  ] as never);
  const definition={typeId:'item',identifierProperty:'code',properties:schema.columns.map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[],projection:{dataset:receipt.outputs[0]!.resource,strategy:'materialized' as const}};
  let type=unwrap(await w.app.withTenant(A,x=>w.ontology.createType(x,identity('ana'),definition,'key-type',ctx)));
  await w.app.withTenant(A,x=>w.ontology.projectType(x,WS1,'item',ctx));
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1}),zed=await w.token({sub:'zed',tenant:B,workspace:WS1});
  const send=(method:'GET'|'POST'|'DELETE',url:string,token:string,payload?:unknown,headers:Record<string,string>={})=>w.fastify.inject({method,url,headers:{authorization:`Bearer ${token}`,...(payload===undefined?{}:{'content-type':'application/json'}),...headers},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});
  const base=definition as typeof definition&{identifierProperty:string};
  const version=async(body:object,key:string,token=ana)=>{const r=await send('POST','/v1/object-types/item/versions',token,body,{'if-match':`"${type.ref.version.slice(1)}"`,'idempotency-key':key});if(r.statusCode===201)type=r.json();return r;};
  const retype=(changes:Record<string,object>,from=base)=>({...from,properties:from.properties.map(p=>changes[p.column.name]?{...p,column:{name:p.column.name,nullable:p.column.nullable,...changes[p.column.name]}}:p)});
  const value=async(id:string,property:string)=>(await send('GET',`/v1/objects/${id}`,ana)).json().properties[property];

  // ONT-04: Only what converts safely; text does not turn number and boolean does not turn whole.
  assert.equal((await version(retype({flag:{type:'integer'}}),'bad-flag')).statusCode,400);
  assert.equal((await version(retype({alt:{type:'integer'}}),'bad-alt')).statusCode,400);
  // The key follows the column (the object id comes out of it).
  assert.equal((await version(retype({code:{type:'integer'}}),'bad-key')).statusCode,400);
  // Value that does not fit in the new type refuses the version before publishing, saying how many.
  const narrow=await version(retype({qty:{type:'decimal',precision:4,scale:2}}),'narrow');
  assert.equal(narrow.statusCode,422,narrow.body);assert.match(narrow.json().message,/1 value of qty in the source can't become Decimal/);
  assert.equal(type.ref.version,'v1');
  // Anyone who only reads the guy doesn't publish; another tenant doesn't see the guy.
  assert.equal((await version(retype({qty:{type:'decimal',precision:18,scale:2}}),'bob-qty',bob)).statusCode,404);
  assert.equal((await version(retype({qty:{type:'decimal',precision:18,scale:2}}),'zed-qty',zed)).statusCode,404);
  // Whole for decimal, date and time to date and integer to text: the new version comes out with the values already converted.
  const wide=await version(retype({qty:{type:'decimal',precision:18,scale:2},at:{type:'date'},flag:{type:'string'}}),'wide');
  assert.equal(wide.statusCode,201,wide.body);
  assert.deepEqual(await value('item:three','qty'),{type:'decimal',value:'12345'});
  assert.deepEqual(await value('item:two','at'),{type:'date',value:'2026-02-03'});
  assert.deepEqual(await value('item:one','flag'),{type:'string',value:'true'});
  // Back to the column type is also conversion (the same way).
  const back=await version(definition,'back');assert.equal(back.statusCode,201,back.body);
  assert.deepEqual(await value('item:three','qty'),{type:'integer',value:'12345'});
  // User editing on the property saves value in the old type: the exchange is refused as long as it exists.
  await w.app.withTenant(A,x=>x.query("UPDATE ontologia.objects SET edited_properties='{qty}' WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='item:one'",[A,WS1]));
  const edited=await version(retype({qty:{type:'string'}}),'edited');assert.equal(edited.statusCode,422,edited.body);assert.match(edited.json().message,/1 object has a user edit on qty/);
  await w.app.withTenant(A,x=>x.query("UPDATE ontologia.objects SET edited_properties='{}' WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='item:one'",[A,WS1]));

  // ONT-05: Primary key swap. New key is font and text or integer.
  const key=(name:string)=>({...base,identifierProperty:name});
  assert.equal((await version(key('flag'),'key-flag')).statusCode,400);
  assert.equal((await version(key('missing'),'key-missing')).statusCode,400);
  // Something keeping the current ids: 409 with what depends and how many.
  await w.app.withTenant(A,x=>x.query("UPDATE ontologia.objects SET action_origin='created' WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='item:two'",[A,WS1]));
  await w.app.withTenant(A,x=>x.query("INSERT INTO transformacao.comment_threads (tenant_id,workspace_id,thread_id,kind,resource_id,created_by) VALUES ($1,$2,'th-key','object','item:one','ana')",[A,WS1]));
  const otherType={typeId:'other',identifierProperty:'code',properties:[schema.columns[0]!,schema.columns[6]!].map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[{name:'ref',targetType:ref('object-type','item'),cardinality:'one' as const,onDelete:'unlink' as const}],projection:{dataset:receipt.outputs[0]!.resource,strategy:'materialized' as const}};
  unwrap(await w.app.withTenant(A,x=>w.ontology.createType(x,identity('ana'),otherType,'key-other',ctx)));
  const blocked=await version(key('qty'),'key-blocked');
  assert.equal(blocked.statusCode,409,blocked.body);
  assert.match(blocked.json().message,/The primary key of item can't change while 1 user edit, 1 link type, 1 comment thread use the current object IDs/);
  assert.equal(type.ref.version,back.json().ref.version);
  await w.app.withTenant(A,x=>x.query("UPDATE ontologia.objects SET action_origin='projection' WHERE tenant_id=$1 AND workspace_id=$2 AND object_id='item:two'",[A,WS1]));
  await w.app.withTenant(A,x=>x.query("UPDATE transformacao.comment_threads SET resource_id='elsewhere:1' WHERE tenant_id=$1 AND workspace_id=$2 AND thread_id='th-key'",[A,WS1]));
  // The link type exits in a new version of the other type.
  unwrap(await w.app.withTenant(A,x=>w.ontology.createTypeVersion(x,identity('ana'),'other',{...otherType,relations:[]},1,'key-other-2',ctx)));
  // New key empty or repeated in font: 422 with how many lines.
  const empty=await version(key('alt'),'key-empty');assert.equal(empty.statusCode,422,empty.body);assert.match(empty.json().message,/1 row of the source has no value for alt/);
  const repeated=await version(key('dup'),'key-dup');assert.equal(repeated.statusCode,422,repeated.body);assert.match(repeated.json().message,/dup is not unique in the source: 1 row repeats a value/);
  // You only read, you don't change the key.
  assert.equal((await version(key('qty'),'key-bob',bob)).statusCode,404);
  // No dependency and with single key: new version and objects with new ids; the old ones come out.
  const changed=await version(key('qty'),'key-ok');
  assert.equal(changed.statusCode,201,changed.body);assert.equal(changed.json().identifierProperty,'qty');
  assert.deepEqual(await value('item:12345','code'),s('three'));
  assert.equal((await send('GET','/v1/objects/item:1',ana)).statusCode,200);
  // The object of the ancient id is as historical (tombstone), off the lists.
  assert.equal((await send('GET','/v1/objects/item:one',ana)).json().state,'tombstone');
  const listed=await send('POST','/v1/objects:query',ana,{type:ref('object-type','item'),filters:[],select:['code'],orderBy:[{property:'code',direction:'asc'}],cursor:null,limit:10});
  assert.equal(listed.statusCode,200,listed.body);assert.deepEqual(listed.json().items.map((i:{object:{objectId:string}})=>i.object.objectId).sort(),['item:1','item:12345','item:2']);
 }finally{await w.close();}
});
