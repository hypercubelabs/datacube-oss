import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Denied, unwrap} from '@datacube/catalog';
import type {ResolvedIdentity} from '@datacube/identity';
import type {MediaSource} from '@datacube/ontology';
import pg from 'pg';
import {createMediaExtractionService,processMediaExtraction,MediaExtractionError,scanMediaExtractionTenants} from '../../src/index.ts';
import {A,B,WS1,buildWorld} from '../../../../api/test/pg/world.ts';

test('media extraction: fenced publication, current source access, replay and RLS',async()=>{
 const w=await buildWorld();try{
  const bytes=Buffer.from('fictional bytes'),sha=`sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const identity:ResolvedIdentity={principal:{tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
  const src:MediaSource={revision:1,typeId:'item',typeVersion:'v1',policyVersion:'v1',value:{type:'media',value:{volume:{tenantId:A,workspaceId:WS1,kind:'volume',id:'test-volume',version:'1'},path:'fixture.pdf',revision:1,digest:sha}}};
  let visible=true;
  const source={async resolve(){return visible?src:new Denied(404,'not_found');},async read(){return {bytes,mimeType:'application/pdf'};}};
  const service=createMediaExtractionService({source,cursorKey:Buffer.alloc(32,1)}),ctx={requestId:'media-test'},body={expectedDigest:sha,mode:'auto',language:'pt'};
  const create=()=>w.app.withTenant(A,s=>service.create(s,identity,'item:one','document',body,1,'request-1',ctx));
  const created=unwrap(await create());assert.equal(created.state,'queued');assert.equal(unwrap(await create()).id,created.id);
  let started!:()=>void,release!:()=>void;const running=new Promise<void>(r=>started=r),gate=new Promise<void>(r=>release=r);
  let calls=0;const extractor={async extract(){if(++calls===1){started();await gate;return {segments:[{index:0,text:'obsolete',method:'embedded' as const}],extractorVersion:'engine-v1'};}return {segments:[{index:0,text:'fictional archive',method:'embedded' as const,page:1}],extractorVersion:'engine-v1'};}};
  const opts={db:w.app,tenantId:A,subject:'worker',identityFor:async()=>identity,source,extractor};
  const old=processMediaExtraction(opts);await running;
  await w.app.withTenant(A,s=>s.query(`UPDATE tess.media_extractions SET lease_until=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND extraction_id=$2`,[A,created.id]));
  assert.equal(await processMediaExtraction(opts),'succeeded');release();assert.equal(await old,'stale');
  const segments=unwrap(await w.app.withTenant(A,s=>service.segments(s,identity,'item:one','document',created.id,{q:'archive'},ctx)));assert.equal(segments.items[0]?.text,'fictional archive');
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT * FROM tess.media_extractions'))).rowCount,0);
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT * FROM tess.media_extraction_segments'))).rowCount,0);
  const unsupported=unwrap(await w.app.withTenant(A,s=>service.create(s,identity,'item:one','document',body,1,'request-2',ctx)));
  assert.equal(await processMediaExtraction({...opts,extractor:{async extract(){throw new MediaExtractionError('unsupported');}}}),'failed');
  const failed=unwrap(await w.app.withTenant(A,s=>service.get(s,identity,'item:one','document',unsupported.id,ctx)));assert.equal(failed.state,'failed');assert.equal(failed.error,'unsupported');
  const first=unwrap(await w.app.withTenant(A,s=>service.list(s,identity,'item:one','document',{limit:1},ctx)));assert(first.nextCursor);
  const third=unwrap(await w.app.withTenant(A,s=>service.create(s,identity,'item:one','document',body,1,'request-3',ctx)));
  const scanner=new pg.Pool({connectionString:w.testDb.systemUrl,max:1});
  try{assert.deepEqual(await scanMediaExtractionTenants((sql,values)=>scanner.query(sql,values)),[A]);await assert.rejects(scanner.query('SELECT source FROM tess.media_extractions'));await assert.rejects(scanner.query('SELECT body FROM tess.media_extraction_segments'));}finally{await scanner.end();}
  await assert.rejects(w.app.withTenant(A,s=>service.list(s,identity,'item:one','document',{limit:1,cursor:first.nextCursor!},ctx)));
  const delegated={...identity,delegate:{subjectId:'service',groups:[]}};assert(await w.app.withTenant(A,s=>service.create(s,delegated,'item:one','document',body,1,'delegated',ctx)) instanceof Denied);
  let open=false;const restoreGate={async check(){return {open};}};
  await assert.rejects(processMediaExtraction({...opts,gate:restoreGate}));
  const queued=await w.app.withTenant(A,s=>s.query<{attempts:number}>('SELECT attempts FROM tess.media_extractions WHERE tenant_id=$1 AND extraction_id=$2',[A,third.id]));assert.equal(queued.rows[0]?.attempts,0);
  open=true;
  await assert.rejects(processMediaExtraction({...opts,gate:restoreGate,extractor:{async extract(){open=false;return {segments:[{index:0,text:'must not publish',method:'embedded' as const}],extractorVersion:'engine-v1'};}}}));
  const unpublished=await w.app.withTenant(A,s=>s.query('SELECT 1 FROM tess.media_extraction_segments WHERE tenant_id=$1 AND extraction_id=$2',[A,third.id]));assert.equal(unpublished.rowCount,0);
  visible=false;assert(await w.app.withTenant(A,s=>service.get(s,identity,'item:one','document',created.id,ctx)) instanceof Denied);assert(await create() instanceof Denied);
  const noSession=await w.fastify.inject({method:'GET',url:'/v1/objects/item:one/properties/document/extractions'});assert.equal(noSession.statusCode,401);
 }finally{await w.close();}
});
