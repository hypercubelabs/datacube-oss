import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {appProfileFromAdapter} from '../../src/app-profiles.ts';
import {buildAppCreateBody,validateAppCreateBody} from '../../src/docker-policy.ts';
test('Apps Node: fixed profile accepts isolated body and refuse network, host mount, root or extra env',()=>{
 const root=fileURLToPath(new URL('../../../../',import.meta.url));
 const profile=appProfileFromAdapter(JSON.parse(readFileSync(new URL('../../../../adapters/apps/apps-node/adapter.json',import.meta.url),'utf8')),root);
 const limits={memoryBytes:268435456,nanoCpus:1_000_000_000};
 const body=buildAppCreateBody(profile,limits,'node-proof','a'.repeat(32)+'.'+'b'.repeat(32));
 assert.equal(profile.runtime,'node');assert.equal(profile.libs,null);assert.equal(validateAppCreateBody(body,[profile],limits).ok,true);
 for(const mutate of [(b:any)=>b.HostConfig.NetworkMode='bridge',(b:any)=>b.HostConfig.Binds.push('/:/host:ro'),(b:any)=>b.User='0:0',(b:any)=>b.Env.push('NODE_OPTIONS=--inspect')]){
  const changed=structuredClone(body);mutate(changed);assert.equal(validateAppCreateBody(changed,[profile],limits).ok,false);
 }
});
