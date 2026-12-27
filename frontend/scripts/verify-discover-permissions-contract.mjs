// Manage Discover on the server (DAT-248, GOV-05): discover/page feature policy in GET/PUT /v1/permissions/discover/page.
// It confers reading, concession and revocation with If-Match and Idempotency-Key, 404 as "without permission to manage" and cancellation.
import assert from 'node:assert/strict';

const ROLE='Manage Discover',sent=[];
let grants=[],etag=1,status=200;
globalThis.window={addEventListener(){},dispatchEvent(){}};
globalThis.fetch=async(path,init={})=>{
 if(path==='/auth/state')return {ok:true,status:200,headers:new Headers(),json:async()=>({authenticated:false,setupRequired:false,recoveryRequired:false,csrfToken:'c'.repeat(40)})};
 init.signal?.throwIfAborted();
 const method=init.method||'GET',body=init.body?JSON.parse(init.body):undefined;sent.push({path,method,headers:new Headers(init.headers),body});
 if(path==='/v1/principals')return {ok:true,status:200,headers:new Headers(),json:async()=>({items:[{kind:'human',id:'ana',displayName:'Ana'},{kind:'group',id:'admins',displayName:'admins'},{kind:'tess_agent',id:'x'}],truncated:false})};
 assert.equal(path,'/v1/permissions/discover/page');
 if(status!==200)return {ok:false,status,headers:new Headers(),json:async()=>({error:'not_found'})};
 if(method==='PUT'){assert.equal(new Headers(init.headers).get('if-match'),`"${etag}"`);for(const c of body.changes)grants=c.level?[...grants,{policyId:'pol-'+c.principal.id,principal:{...c.principal,displayName:c.principal.id},level:'manage',owner:false,editable:true}]:grants.filter(g=>g.policyId!==c.policyId);etag++;}
 return {ok:true,status:200,headers:new Headers({etag:`"${etag}"`}),json:async()=>({grants:[{policyId:'owner',principal:{kind:'human',id:'root'},level:'manage',owner:true},...grants]})};
};
await (await import('../src/real/auth.js')).initializeAuth();
const {discoverPermissions}=await import('../src/services/discover-permissions.js');

assert.deepEqual(await discoverPermissions.get(),{rows:[],canManage:true},'owner does not appear as a concession');
assert.deepEqual((await discoverPermissions.principals()).map(p=>p.id),['human:ana','group:admins'],'only main people, groups and services');
const granted=await discoverPermissions.grant({kind:'human',id:'ana'});
const put=sent.findLast(c=>c.method==='PUT');
assert.ok(put.headers.get('idempotency-key'));assert.deepEqual(put.body,{changes:[{principal:{kind:'human',id:'ana'},level:'manage'}]});
assert.deepEqual(granted.rows.map(r=>[r.principalId,r.role]),[['human:ana',ROLE]]);
const revoked=await discoverPermissions.revoke(granted.rows[0]);
assert.deepEqual(sent.findLast(c=>c.method==='PUT').body,{changes:[{principal:{kind:'human',id:'ana'},level:null,policyId:'pol-ana'}]});
assert.deepEqual(revoked.rows,[]);
await assert.rejects(discoverPermissions.grant({}),/Select a principal/);
await assert.rejects(discoverPermissions.revoke({principal:{kind:'human',id:'ana'}}),/cannot be revoked/);
status=404;assert.deepEqual(await discoverPermissions.get(),{rows:[],canManage:false},'404: anyone who does not manage does not see the list');
status=200;const controller=new AbortController();controller.abort();
await assert.rejects(discoverPermissions.get({signal:controller.signal}));
console.log('Discover permissions contract passed: server policy read, grant/revoke with If-Match and Idempotency-Key, 404 as no access, abort.');
