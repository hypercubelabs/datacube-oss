import test from 'node:test';
import assert from 'node:assert/strict';
import type {ResolvedIdentity} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {digest} from '@datacube/contracts-ts';
import {createSemanticService,processSemanticWork} from '../../src/index.ts';
import type {SemanticChunk,SemanticSourcePort} from '../../src/index.ts';
import {A,WS1,buildWorld,installer} from '../../../../api/test/pg/world.ts';

// DAT-177 T5: Hybrid search (vector HNSW + lexical, RRF), ACL before any exposure, limited expansion and sufficiency states.
const DIM=384;
const unit=(angle:number)=>Array.from({length:DIM},(_,i)=>i===0?Math.cos(angle):i===1?Math.sin(angle):0);
/** The `registro N` stretch is at the angle N*0.004 of the query (pointing to 0): the smaller N, the closer. `longe` is at 90 degrees. */
const vectorOf=(text:string)=>{const m=/registro (\d+)/.exec(text);return m?unit(Number(m[1])*0.004):/longe/.test(text)?unit(Math.PI/2):unit(0);};

async function setup(chunkCount:number,extra:Array<{key:string;text:string}>=[]) {
  const w=await buildWorld();
  const identity:ResolvedIdentity={principal:{tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
  await w.app.withTenant(A,s=>publishPolicy(s,{actor:installer(A),requestId:'hybrid'},{policyId:'hybrid-create',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index'},operations:['create']}));
  const src={kind:'object' as const,objectId:'item:hybrid',properties:['description']};
  const forbidden=new Set<string>();let version='r1';const exposed:string[]=[];
  const all:SemanticChunk[]=[...Array.from({length:chunkCount},(_,n)=>({key:`k-${n}`,text:`registro ${n}`})),...extra].map((c,n)=>({key:digest(c.key),origin:{tenantId:A,workspaceId:WS1,kind:'object',id:`item:${n}`,version:'r1'},title:'Item fictício',text:c.text,location:{property:'description'},classification:'restricted' as const,digest:digest('d-'+c.text),provenance:{source:src,objectId:`item:${n}`,part:0}}));
  const source:SemanticSourcePort={async expand(){return all;},async revalidate(_s,_i,body){const c=all.find(x=>x.key===body.key)!;if(forbidden.has(c.text))return null;exposed.push(c.text);return {...c,origin:{...c.origin,version}};}};
  const modelDigest=digest('fixture-model'),options={source,policy:{versionKey:w.cursorKey},cursorKey:w.cursorKey,modelDigest},service=createSemanticService(options),ctx={requestId:'hybrid-test'};
  const embedder={async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(vectorOf),modelDigest:input.modelDigest,truncated:input.texts.map(()=>false)};}};
  const worker={db:w.app,tenantId:A,subject:'worker',identityFor:async()=>identity,source,embedder,policy:options.policy,cursorKey:w.cursorKey,modelDigest};
  const build=async(name:string)=>{const idx=await w.app.withTenant(A,s=>service.createIndex(s,identity,{name,sources:[src]},`idx-${name}`,ctx));assert.equal(await processSemanticWork(worker),true);return idx.ref.id;};
  let seq=0;const search=async(query:string,indexIds:string[],limit=5)=>{const created=await w.app.withTenant(A,s=>service.createSearch(s,identity,{query,indexIds,limit},`q-${++seq}-${query}`,ctx));assert.equal(await processSemanticWork(worker),true);return w.app.withTenant(A,s=>service.getSearch(s,identity,created.id,ctx));};
  return {w,forbidden,exposed,build,search,setVersion:(v:string)=>{version=v;},service,identity,ctx};
}

test('hybrid: the lexical side finds what the vector leaves away, and the HNSW exists and is used',async()=>{
  const t=await setup(100,[{key:'far',text:'longe transportadora atrasada'}]);
  try{
    const id=await t.build('hybrid');
    const result=await t.search('transportadora',[id]);
    assert.equal(result.state,'succeeded');assert.equal(result.sufficiency,'sufficient');
    assert(result.results.some(r=>r.text.includes('transportadora')),'the lexical brings the passage that the vector does not reach');
    assert(result.results.every(r=>r.score>=-1&&r.score<=1));
    const def=(await t.w.testDb.admin.query("SELECT indexdef FROM pg_indexes WHERE indexname='semantic_chunks_embedding_hnsw_v1'")).rows[0]?.indexdef as string;
    assert(def.includes("USING hnsw (embedding vector_cosine_ops)"));
    // Separate vector spaces: a stretch of another model never enters the candidates.
    await t.w.testDb.admin.query("UPDATE tess.semantic_chunks SET embedding_space='outro-modelo' WHERE chunk_id=(SELECT chunk_id FROM tess.semantic_chunks WHERE body->>'text'='registro 0' LIMIT 1)");
    const other=await t.search('consulta',[id],3);
    assert(!other.results.some(r=>r.text==='registro 0'));
  }finally{await t.w.close();}
});

test('almost all prohibited neighbors: only authorized exit, 100% authorized recall and no prohibited text is revalidated as exposed',async()=>{
  const t=await setup(120);
  try{
    const id=await t.build('acl');
    // The nearest 112 are forbidden to Ana; the most distant 8 are hers.
    for(let n=0;n<112;n++)t.forbidden.add(`registro ${n}`);
    const result=await t.search('consulta',[id],5);
    assert.equal(result.state,'succeeded');assert.equal(result.sufficiency,'sufficient');
    // Authorized recall: the 5 best among authorized (gross force = record 112.116) were all found, without prohibited.
    const wanted=[112,113,114,115,116].map(n=>`registro ${n}`),got=result.results.map(r=>r.text);
    assert.deepEqual([...got].sort(),[...wanted].sort());
    assert.equal(result.results.length/wanted.length,1);
    assert(!JSON.stringify(result).includes('registro 0"')&&got.every(g=>!t.forbidden.has(g)));
    assert(t.exposed.every(e=>!t.forbidden.has(e)),'the prohibited text never passed the revalidation');
    assert(result.candidatesChecked>=112,'expansion in rounds swept the forbidden neighbors before finding the authorized');
  }finally{await t.w.close();}
});

test('limited expansion: with the limit reached without enough authorized evidence, the state is insufficient (never guess)',async()=>{
  const t=await setup(240);
  try{
    const a=await t.build('um');
    // 240 excerpts in a single index (the 256-per-index area); only the 2 most distant parts are allowed, in addition to the 128-candidate limit.
    for(let n=0;n<238;n++)t.forbidden.add(`registro ${n}`);
    const result=await t.search('consulta',[a],5);
    assert.equal(result.state,'succeeded');assert.equal(result.sufficiency,'insufficient');
    assert.equal(result.results.length,0);assert(result.candidatesChecked<=128+0);
    // Without any authorization the result is empty and insufficient; releasing everything, sufficient.
    t.forbidden.clear();
    const open=await t.search('consulta',[a],5);assert.equal(open.sufficiency,'sufficient');assert.equal(open.results.length,5);
  }finally{await t.w.close();}
});


test('forget the source takes the stretch and embedding (ledger), and the search does not return them',async()=>{
  const t=await setup(10);
  try{
    const id=await t.build('forget');
    const before=await t.search('consulta',[id],3);assert(before.results.length>0);
    const origin=(await t.w.testDb.admin.query("SELECT body->'origin'->>'id' AS id FROM tess.semantic_chunks WHERE body->>'text'='registro 0'")).rows[0].id as string;
    await t.w.app.withTenant(A,s=>s.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'object',$3,'user_request')",[A,WS1,origin]));
    assert.equal((await t.w.testDb.admin.query("SELECT 1 FROM tess.semantic_chunks WHERE body->>'text'='registro 0'")).rowCount,0);
    const after=await t.search('consulta',[id],3);assert(!after.results.some(r=>r.text==='registro 0'));
  }finally{await t.w.close();}
});
