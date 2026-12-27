import test from 'node:test';
import assert from 'node:assert/strict';
import {publishPolicy} from '@datacube/policy';
import {buildWorld,A,WS1,installer} from './world.ts';

test('HTTP Rich Registry: Identity, Creation/Replay, CAS and Shared Property by Public Contract',async()=>{
  const w=await buildWorld();
  try{
    for(const kind of ['value-type','shared-property'])await w.app.withTenant(A,s=>publishPolicy(s,{actor:installer(A),requestId:'registry-http'},{workspaceId:WS1,policyId:`registry-http-${kind}`,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create']}));
    const token=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1});
    const body={id:'example-code',name:'Example code',column:{name:'code',type:'string',nullable:true},constraints:{maxLength:32}};
    const send=(url:string,payload:unknown,key:string,bearer=token,revision?:number)=>w.fastify.inject({method:'POST',url,headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json','idempotency-key':key,...(revision?{'if-match':`"${revision}"`}:{})},payload:JSON.stringify(payload)});
    assert.equal((await send('/v1/value-types',body,'denied',bob)).statusCode,403);
    const created=await send('/v1/value-types',body,'create');assert.equal(created.statusCode,201,created.body);assert.equal(created.headers.etag,'"1"');
    assert.deepEqual((await send('/v1/value-types',body,'create')).json(),created.json());
    const changed=await send('/v1/value-types/example-code/versions',{...body,description:'Fictional example'},'version',token,1);assert.equal(changed.statusCode,201,changed.body);assert.equal(changed.headers.etag,'"2"');
    assert.equal((await send('/v1/value-types/example-code/versions',body,'stale',token,1)).statusCode,409);
    const shared={id:'example-shared-code',displayName:'Example shared code',column:body.column,constraints:{},valueType:changed.json().ref};
    const saved=await send('/v1/shared-properties',shared,'shared');assert.equal(saved.statusCode,201,saved.body);
    assert.equal((await w.get('/v1/shared-properties',token)).body.items[0].ref.id,shared.id);
    assert.deepEqual((await w.get('/v1/shared-properties',bob)).body.items,[]);
    assert.equal((await w.get('/v1/value-types',null)).status,401);
    assert.equal(w.unexpected.length,0);
  }finally{await w.close();}
});
