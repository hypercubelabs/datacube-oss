// OBO of end-to-end Apps by the actual API: the owner declares scopes, each person accepts, the runtime gets a short token and attached to the App, and every call with it goes
// through the scope E by the normal authorization of the person. Retreat, shut down, remove the person, win and delete the App cut out instantly; none of this saves a secret.
import test from 'node:test';
import assert from 'node:assert/strict';
import {revokeMembership} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {A,WS,dat100World} from './dat100-world.ts';

const info={runtimes:[{id:'apps-python',runtime:'python' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0};

test('Apps OBO: consent, short token, scope more normal authorization, and immediate cuts',async t=>{
 const w=await dat100World();t.after(()=>w.close());
 const who=(subjectId:string,extra:Partial<ResolvedIdentity>={}):ResolvedIdentity=>({principal:{tenantId:A,workspaceId:WS,subjectId,subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'0'.repeat(64),expiresAt:0},...extra});
 const apps=(s:any,identity:ResolvedIdentity)=>hostedAppsFor({session:s,identity,security:{policy:w.policy}},'obo-test',info);
 const admin=adminContext(A,WS);
 await w.app.withTenant(A,s=>publishPolicy(s,admin,{policyId:'ana-create-apps',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']}));
 const hosted=await w.app.withTenant(A,s=>apps(s,who('ana')).create({name:'obo-app'},'obo-app-1'));
 const base='/v1/hosted-apps/obo-app/user-authorization';
 const etag=async(who='ana')=>(await w.call('GET',base,undefined,who)).headers.etag as string;
 const configure=async(enabled:boolean,scopes:string[])=>w.call('PUT',base,{enabled,scopes},'ana',{'if-match':await etag()});
 const issue=async(subject:string,name='obo-app',id=hosted.id)=>w.app.withTenant(A,s=>apps(s,who(subject)).userToken(name,id)).then(r=>r?.token??null);
 const bearer=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,token:string,body?:object)=>w.api.inject({method,url,headers:{authorization:'Bearer '+token},...(body?{payload:body}:{})});
 // Bob only uses the app (Can use); without the catalog rule, what he sees is less than Ana sees.
 await w.app.withTenant(A,s=>publishPolicy(s,admin,{policyId:'bob-obo-use',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'hosted_app',id:hosted.id},operations:['read','execute']}));

 await t.test('the owner only declares scopes of the closed list; those who only use it do not configure',async()=>{
  assert.equal((await w.call('GET',base)).json().enabled,false);
  const stale=await w.call('PUT',base,{enabled:true,scopes:['sql']},'ana',{'if-match':'"999"'});assert.equal(stale.statusCode,409);
  for(const scopes of [['admin'],['files.write'],[]])assert.ok([400].includes((await w.call('PUT',base,{enabled:true,scopes},'ana',{'if-match':await etag()})).statusCode),JSON.stringify(scopes));
  assert.equal((await w.call('PUT',base,{enabled:true,scopes:['sql']},'bob',{'if-match':await etag('bob')})).statusCode,403);
  const ok=await configure(true,['catalog.read','sql']);assert.equal(ok.statusCode,200,ok.body);
  assert.deepEqual(ok.json().scopes,['sql','catalog.read']);assert.equal(ok.json().consent,null);
 });
 await t.test('without acceptance there is no token; the acceptance is exactly of the stated scopes and only of the person himself',async()=>{
  assert.equal(await issue('ana'),null);
  assert.equal((await w.call('PUT',base+'/consent',{scopes:['sql']})).statusCode,409,'aceite parcial');
  assert.equal((await w.call('PUT',base+'/consent',{scopes:['sql','catalog.read','files.read']})).statusCode,409,'accept greater than declared');
  assert.equal((await w.call('PUT',base+'/consent',{scopes:['sql','catalog.read'],subjectId:'bob'})).statusCode,400);
  await assert.rejects(w.app.withTenant(A,s=>apps(s,who('ana',{delegate:{subjectId:'tess'} as any})).acceptUserConsent('obo-app',{scopes:['sql','catalog.read']})),(e:any)=>e.status===403);
  await assert.rejects(w.app.withTenant(A,s=>apps(s,{...who('svc'),principal:{...who('svc').principal,subjectKind:'service'}}).acceptUserConsent('obo-app',{scopes:['sql','catalog.read']})),(e:any)=>e.status===403||e.status===404);
  const accepted=await w.call('PUT',base+'/consent',{scopes:['sql','catalog.read']});assert.equal(accepted.statusCode,200,accepted.body);
  assert.equal(accepted.json().consent.current,true);
  assert.equal((await w.call('GET',base,undefined,'bob')).json().consent,null,'the accepted is per person');
  assert.equal(await issue('bob'),null);
 });
 let token='';
 await t.test('runtime gets a short token, attached to the App and not the session; on the database is only the hash',async()=>{
  token=(await issue('ana'))!;assert.match(token,/^dcpat\./);
  const row=(await w.app.withTenant(A,s=>s.query<{verifier:string;scopes:string[];life:number}>(`SELECT verifier,scopes,extract(epoch FROM expires_at-created_at)::int AS life FROM aplicacoes.hosted_app_user_tokens WHERE app_id=$1`,[hosted.id]))).rows[0]!;
  assert.ok(row.life<=300);assert.deepEqual(row.scopes,['sql','catalog.read']);
  const secret=token.split('.')[3]!;
  const dump=await w.app.withTenant(A,async s=>JSON.stringify([(await s.query('SELECT * FROM aplicacoes.hosted_app_user_tokens')).rows,(await s.query('SELECT * FROM fundacao.audit')).rows,(await s.query('SELECT * FROM aplicacoes.hosted_app_user_consents')).rows]));
  assert.ok(!dump.includes(secret)&&!dump.includes(token));assert.notEqual(row.verifier,secret);
  assert.match(dump,/hosted-app\.user-consent/);
 });
 await t.test('with the token: only the scope routes, and Ana sees exactly what her session would see',async()=>{
  const own=await w.call('GET','/v1/catalogs');assert.equal(own.statusCode,200,own.body);
  const viaToken=await bearer('GET','/v1/catalogs',token);assert.equal(viaToken.statusCode,200,viaToken.body);assert.equal(viaToken.body,own.body);
  assert.notEqual((await bearer('POST','/v1/queries',token,{})).statusCode,403,'sql reaches the handler (400 body, not 403 scope)');
  for(const [method,url] of [['GET','/v1/volumes/x/entries'],['GET','/v1/hosted-apps'],['GET',base],['PUT',base+'/consent'],['DELETE',base+'/consent'],['GET','/v1/access-tokens'],['POST','/v1/access-tokens'],['GET','/v1/files/x'],['POST','/v1/sql-commands']] as const)
   assert.equal((await bearer(method,url,token,method==='PUT'||method==='POST'?{}:undefined)).statusCode,403,method+' '+url);
  assert.equal((await w.api.inject({method:'GET',url:'/v1/catalogs',headers:{authorization:'Bearer '+token.slice(0,-2)+'xx'}})).statusCode,401);
 });
 await t.test('Never more than the person can: Bob\'s token sees what Bob\'s session sees, not what Ana sees',async()=>{
  await configure(true,['sql','catalog.read']);
  assert.equal((await w.call('PUT',base+'/consent',{scopes:['sql','catalog.read']},'bob')).statusCode,200);
  const bobToken=(await issue('bob'))!;assert.ok(bobToken);
  const own=await w.call('GET','/v1/catalogs/workspace',undefined,'bob'),viaToken=await bearer('GET','/v1/catalogs/workspace',bobToken);
  assert.equal(viaToken.statusCode,own.statusCode);assert.equal(viaToken.body.replace(/"requestId":"[^"]*"/,''),own.body.replace(/"requestId":"[^"]*"/,''));
  const ana=await w.call('GET','/v1/catalogs/workspace');assert.ok(ana.statusCode!==own.statusCode||ana.body!==own.body,'Ana e Bob não têm o mesmo acesso: '+ana.statusCode+' '+own.statusCode);
  // Bob's token only goes to Bob: identity comes from the database, not what the App says.
  const mine=await w.app.withTenant(A,s=>s.query<{subject_id:string}>('SELECT subject_id FROM aplicacoes.hosted_app_user_tokens WHERE token_id=$1',[bobToken.split('.')[2]]));
  assert.equal(mine.rows[0]!.subject_id,'bob');
  // Retreat cuts right off; accept again does not resurrect the old token.
  assert.equal(await bearer('GET','/v1/catalogs',bobToken).then(r=>r.statusCode),200);
  assert.equal((await w.call('DELETE',base+'/consent',undefined,'bob')).statusCode,200);
  assert.equal((await bearer('GET','/v1/catalogs',bobToken)).statusCode,401);
  assert.equal((await w.call('PUT',base+'/consent',{scopes:['sql','catalog.read']},'bob')).statusCode,200);
  assert.equal((await bearer('GET','/v1/catalogs',bobToken)).statusCode,401);
  assert.equal(await w.app.withTenant(A,s=>apps(s,who('bob')).userToken('obo-app',hosted.id)).then(r=>Boolean(r?.token)),true,'a new token valley');
 });
 await t.test('Remove the person cuts her token on time',async()=>{
  const bobToken=(await issue('bob'))!;
  assert.equal((await bearer('GET','/v1/catalogs',bobToken)).statusCode,200);
  await w.app.withTenant(A,s=>revokeMembership(s,admin,{workspaceId:WS,subjectId:'bob'}));
  const cut=await bearer('GET','/v1/catalogs',bobToken);assert.ok([401,403].includes(cut.statusCode),String(cut.statusCode));
  assert.equal(await w.app.withTenant(A,s=>s.query('SELECT 1 FROM aplicacoes.hosted_app_user_tokens WHERE token_id=$1',[bobToken.split('.')[2]])).then(r=>r.rowCount),1);
 });
 await t.test('Shut down OBO cuts the token on time; reconnect without new accepted does not emit more than was accepted',async()=>{
  assert.equal((await bearer('GET','/v1/catalogs',token)).statusCode,200);
  assert.equal((await configure(false,[])).statusCode,200);
  assert.equal((await bearer('GET','/v1/catalogs',token)).statusCode,401);
  assert.equal(await issue('ana'),null);
  assert.equal((await configure(true,['sql','catalog.read'])).statusCode,200);
  const fresh=(await issue('ana'))!;assert.ok(fresh,'the previous accepted covers the same scopes');
  // Zoom in: no one gets new token until they accept it again, and the old token does not gain the new scope.
  assert.equal((await configure(true,['sql','catalog.read','files.read'])).statusCode,200);
  assert.equal(await issue('ana'),null);
  assert.equal((await w.call('GET',base)).json().consent.current,false);
  assert.equal((await bearer('GET','/v1/volumes/x/entries',fresh)).statusCode,403);
  assert.equal((await bearer('GET','/v1/catalogs',fresh)).statusCode,200,'What I already had is still');
  // Taking a scope overturns the emitted tokens (the person gets a new one, already with the smaller scope).
  assert.equal((await configure(true,['catalog.read'])).statusCode,200);
  assert.equal((await bearer('GET','/v1/catalogs',fresh)).statusCode,401);
 });
 await t.test('expired token is not valid; delete App deletes consent and tokens',async()=>{
  assert.equal((await configure(true,['sql','catalog.read'])).statusCode,200);
  const short=(await issue('ana'))!;assert.equal((await bearer('GET','/v1/catalogs',short)).statusCode,200);
  await w.app.withTenant(A,s=>s.query(`UPDATE aplicacoes.hosted_app_user_tokens SET created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '5 minutes' WHERE token_id=$1`,[short.split('.')[2]]));
  assert.equal((await bearer('GET','/v1/catalogs',short)).statusCode,401);
  const live=(await issue('ana'))!;
  await w.app.withTenant(A,async s=>{const current=await hostedAppsFor({session:s,identity:who('ana'),security:{policy:w.policy}},'obo-del',info).get('obo-app');await hostedAppsFor({session:s,identity:who('ana'),security:{policy:w.policy}},'obo-del',info).remove('obo-app',current.revision);});
  assert.equal((await bearer('GET','/v1/catalogs',live)).statusCode,401);
  const left=await w.app.withTenant(A,s=>s.query('SELECT (SELECT count(*) FROM aplicacoes.hosted_app_user_tokens)::int AS t,(SELECT count(*) FROM aplicacoes.hosted_app_user_consents)::int AS c'));
  assert.deepEqual(left.rows[0],{t:0,c:0});
 });
});
