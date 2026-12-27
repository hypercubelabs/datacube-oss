import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,WS} from './dat100-world.ts';
test('common editor preserves system tags and refuses to replace your keys',async()=>{
 const w=await dat100World();try{
  const doc=await w.notebook('Tag integrity'),id=doc.ref.id,url=`/v1/tags/notebook/${id}`;
  const system=[{key:'ai.model_family',value:'Example family'},{key:'class.email_address'},{key:'system.certification_status',value:'certified'}];
  await w.db.admin.query("INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by) VALUES($1,$2,'notebook',$3,'tags',$4,1,'fixture')",[A,WS,id,JSON.stringify({tags:system})]);
  const before=await w.call('GET',url);assert.equal(before.statusCode,200,before.body);
  const saved=await w.call('PUT',url,{tags:[{key:'team',value:'Operations'}]},'ana',{'if-match':String(before.headers.etag),'idempotency-key':'preserve-system'});assert.equal(saved.statusCode,200,saved.body);
  assert.deepEqual(saved.json().tags.filter((t:{system:boolean})=>t.system).map(({key,value}:{key:string;value?:string})=>({key,...(value?{value}:{})})),system);
  assert.equal(saved.json().tags.find((t:{key:string})=>t.key==='team').value,'Operations');
  const refused=await w.call('PUT',url,{tags:[{key:'ai.model_family',value:'Changed'}]},'ana',{'if-match':String(saved.headers.etag),'idempotency-key':'refuse-system'});assert.equal(refused.statusCode,400,refused.body);
  assert.deepEqual((await w.call('GET',url)).json(),saved.json());
 }finally{await w.close();}
});
