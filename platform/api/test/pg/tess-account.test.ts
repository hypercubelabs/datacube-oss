// Only external consent is simulated. Session, policies, catalog, safe and transactions are those of the product.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {createTestDb} from '@datacube/db/pg-helpers';
import type {Principal} from '@datacube/contracts-ts';
import {createIdentityService, grantMembership} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {publishPolicy} from '@datacube/policy';
import {createSearchService} from '@datacube/search';
import {createSecrets, keyEntryOf, providerVault} from '@datacube/secrets';
import {createCloudTransport, createModelRouter, publicHttpsEgress} from '@datacube/ai-router';
import {buildApp} from '../../src/index.ts';
import {tessAccountModule} from '../../src/modules/tess-account.ts';
import {tessOrigin} from '../../src/tess-account.ts';

test('Tess consent by admin, safe, reconnection, refusal and disconnection', async t => {
  const hostname = new URL(tessOrigin).hostname;
  process.env.DATACUBE_MODEL_CLOUD_HOSTS = hostname;
  process.env.DATACUBE_MODEL_EGRESS_PROXY = 'http://egress.test:8888';
  process.env.DATACUBE_BROWSER_ORIGIN = 'https://datacube.test:8471';
  const testDb = await createTestDb();
  t.after(() => testDb.drop());
  const db = testDb.openApp(4);
  const idp = await TestIdp.start();
  t.after(() => idp.stop());
  const policy = {versionKey:randomBytes(32)};
  const secrets = createSecrets({keyring:{current:keyEntryOf(randomBytes(32)), previous:[]}});
  const models = createModelRouter({policy, db, secrets:providerVault(secrets), transports:{hosted:createCloudTransport({egress:publicHttpsEgress({hosts:[hostname]})})}});
  let exchanges = 0, challenge = '';
  const mockKey = 'tess_test_account_synthetic_012345';
  const module = tessAccountModule(async (flow, code) => {
    assert.equal(code, 'tcc_synthetic_0123456789');
    assert.equal(new URL(flow.redirectUri).origin, process.env.DATACUBE_BROWSER_ORIGIN);
    assert.equal(createHash('sha256').update(flow.verifier).digest('base64url'), challenge);
    exchanges++;
    return mockKey + exchanges;
  });
  const app = buildApp({modules:[module], context:{readiness:[], db, models,
    security:{identity:createIdentityService({config:idp.config()}), search:createSearchService({cursorKey:randomBytes(32), policyVersionKey:policy.versionKey}), policy}}});
  t.after(() => app.close());
  const tenantId = 'tess-account-test', workspaceId = 'ws-1';
  const actor:Principal = {tenantId, workspaceId, subjectId:'installer', subjectKind:'service', groups:[], purpose:'bootstrap', sessionExpiresAt:new Date(Date.now()+600_000).toISOString()};
  await db.withTenant(tenantId, async s => {
    const ctx = {actor,requestId:'seed'};
    for (const [username, groups] of [['admin',['admin']],['reader',[]]] as const) {
      await grantMembership(s,ctx,{workspaceId,subjectId:username,subjectKind:'human',groups:[...groups]});
    }
    for (const kind of ['project','provider','model','routing-policy']) {
      await publishPolicy(s,ctx,{workspaceId,policyId:'admin-'+kind,subject:{kind:'group',id:'admin'},resource:{kind},operations:['create','write','read']});
    }
  });
  const root = '/v1/tess/connection';
  const bearer = async (sub:string) => 'Bearer ' + await idp.token({sub,tenant:tenantId,scope:'datacube.read'});
  const headers = {authorization:await bearer('admin')};
  const status = async () => (await app.inject({method:'GET',url:root,headers})).json();
  const start = async () => {
    const response = await app.inject({method:'POST',url:root+'/start',headers,payload:{returnTo:'settings'}});
    assert.equal(response.statusCode,200,response.body);
    const url = new URL(response.json().url);
    assert.equal(url.origin,tessOrigin);
    assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    challenge = url.searchParams.get('code_challenge')!;
    const cookie = String(response.headers['set-cookie']);
    assert.match(cookie,/HttpOnly.*SameSite=Strict.*Secure/);
    return {cookie:cookie.split(';')[0]!, state:url.searchParams.get('state')!, callback:new URL(url.searchParams.get('redirect_uri')!).pathname};
  };
  const finish = (flow:Awaited<ReturnType<typeof start>>, denied=false) => app.inject({method:'POST',url:root+'/finish',headers:{...headers,cookie:flow.cookie},
    payload:{state:flow.state,callback:flow.callback,...(denied ? {error:'access_denied'} : {code:'tcc_synthetic_0123456789'})}});
  assert.equal((await app.inject({method:'GET',url:root})).statusCode,401);
  assert.equal((await app.inject({method:'POST',url:root+'/start',headers:{authorization:await bearer('reader')},payload:{returnTo:'settings'}})).statusCode,403);
  assert.deepEqual(await status(),{connected:false});
  const canceled = await finish(await start(), true);
  assert.deepEqual(canceled.json(),{connected:false,returnTo:'settings'});
  const approved = await start();
  assert.equal((await finish({...approved,cookie:'dc_tess_connect=another-browser'})).statusCode,403);
  const done = await finish(approved);
  assert.equal(done.statusCode,200,done.body);
  assert.deepEqual(done.json(),{connected:true,returnTo:'settings'});
  assert.equal((await finish(approved)).statusCode,403);
  assert.deepEqual(await status(),{connected:true});
  assert.equal((await finish(await start())).statusCode,200);
  assert.equal(exchanges,2);
  const account = await testDb.admin.query('SELECT model_id, price FROM tess.models WHERE tenant_id=$1',[tenantId]);
  assert.equal(account.rowCount,1);
  assert.equal(account.rows[0].price.inputPerMillion,null);
  const policies = await testDb.admin.query('SELECT rules FROM tess.routing_policies WHERE tenant_id=$1',[tenantId]);
  assert.equal(policies.rowCount,1);
  assert.equal(policies.rows[0].rules.providerManagedModel,'tess-account');
  const pending = await start();
  assert.deepEqual((await app.inject({method:'DELETE',url:root,headers})).json(),{connected:false});
  assert.equal((await finish(pending)).statusCode,403);
  assert.deepEqual(await status(),{connected:false});
  const provider = await testDb.admin.query('SELECT credential, allowed FROM tess.providers WHERE tenant_id=$1 ORDER BY revision DESC LIMIT 1',[tenantId]);
  assert.deepEqual(provider.rows[0],{credential:null,allowed:false});
});
