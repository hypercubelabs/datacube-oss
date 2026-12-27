import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { apiRouteAccess, assertApiRoute } from '../../src/api-token-policy.ts';
import { parseApiToken } from '../../../identity/src/api-tokens.ts';
import type { ApiCredential } from '../../../identity/src/api-tokens.ts';
const credential:ApiCredential={id:randomUUID(),workspaceId:'ws',subjectId:'ana',subjectKind:'human',scopes:[{family:'ontologia',access:'read'}],issuedAt:1,expiresAt:9999999999};

test('PAT Open only reaches the eight operations of the protocol, even with all scopes',()=>{
 const c:ApiCredential={...credential,accessMode:'open-sharing',subjectKind:'service',scopes:['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'].map(family=>({family,access:'write'}))};
 const base='/v1/open-sharing/protocol/ws/shares',table=base+'/share/schemas/default/tables/orders';
 for(const url of [base,base+'/share',base+'/share/schemas',base+'/share/all-tables',base+'/share/schemas/default/tables',table+'/version',table+'/metadata'])assert.doesNotThrow(()=>assertApiRoute(c,'GET',url));
 assert.doesNotThrow(()=>assertApiRoute(c,'POST',table+'/query'));
 for(const url of ['/v1/metastore','/v1/open-sharing/received','/v1/open-sharing/recipients','/v1/access-tokens','/v1/objects:query','/v1/open-sharing/protocol/ws/files'])assert.throws(()=>assertApiRoute(c,'GET',url));
 assert.throws(()=>assertApiRoute(c,'POST','/v1/open-sharing/recipients/open'));
});
test('256-bit canonical secret and validated tenant; malformed token does not reach the database',()=>{
 const token=`Bearer dcpat.${Buffer.from('tenant-a').toString('base64url')}.${credential.id}.${randomBytes(32).toString('base64url')}`;
 const parsed=parseApiToken(token);assert.equal(parsed?.tenantId,'tenant-a');assert.equal(Buffer.from(parsed!.secret,'base64url').length,32);
 assert.equal(parseApiToken(token+'='),null);assert.equal(parseApiToken('Bearer dcpat.invalid'),null);
});
test('Allowlist closed; query/aggregate/graph/path/geo are read, effects are write',()=>{
 for(const action of ['query','aggregate','graph','path','geo']){assert.deepEqual(apiRouteAccess('POST',`/v1/objects:${action}`),{family:'ontologia',access:'read'});assert.doesNotThrow(()=>assertApiRoute(credential,'POST',`/v1/objects:${action}`));}
 assert.deepEqual(apiRouteAccess('POST','/v1/objects/unit:1/time-series/humidity/query'),{family:'ontologia',access:'read'});
 assert.doesNotThrow(()=>assertApiRoute(credential,'POST','/v1/objects/unit:1/time-series/humidity/query'));
 assert.deepEqual(apiRouteAccess('POST','/v1/queries'),{family:'transformacao',access:'read'});
 assert.deepEqual(apiRouteAccess('POST','/v1/action-proposals'),{family:'acoes',access:'write'});
 assert.equal(apiRouteAccess('GET','/v1/unknown'),null);
 assert.throws(()=>assertApiRoute(credential,'POST','/v1/objects:unknown'));
 assert.throws(()=>assertApiRoute(credential,'POST','/v1/action-proposals'));
});
test('token of person never approves, invokes approval, delegate or issue another credentials',()=>{
 const all={...credential,scopes:['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'].map(family=>({family,access:'write' as const}))};
 for(const url of ['/v1/action-proposals/p/approval','/v1/action-proposals/p/%61pproval','/v1/action-invocations','/v1/workspace-invitations','/v1/access-tokens','/v1/service-principals','/v1/api-credentials','/v1/oauth-clients','/v1/internal/policy/check'])assert.throws(()=>assertApiRoute(all,'POST',url));
});
test('Published workshop requires read; widget proposal requires write of Applications',()=>{
 const read={...credential,scopes:[{family:'aplicacoes',access:'read' as const}]};
 const write={...credential,scopes:[{family:'aplicacoes',access:'write' as const}]};
 const published='/v1/apps/app:one/published',proposals='/v1/apps/app:one/widgets/widget:one/proposals';
 assert.deepEqual(apiRouteAccess('GET',published),{family:'aplicacoes',access:'read'});
 assert.deepEqual(apiRouteAccess('POST',proposals),{family:'aplicacoes',access:'write'});
 assert.doesNotThrow(()=>assertApiRoute(read,'GET',published));
 assert.throws(()=>assertApiRoute(read,'POST',proposals));
 assert.doesNotThrow(()=>assertApiRoute(write,'POST',proposals));
});

test('Object View and comments distinguishes reading from publishing and mutation',()=>{
 const layout='/v1/object-types/asset/view-layout', comments='/v1/objects/asset:1/comment-threads';
 assert.deepEqual(apiRouteAccess('GET',layout),{family:'aplicacoes',access:'read'});
 assert.deepEqual(apiRouteAccess('POST',layout+'/versions'),{family:'aplicacoes',access:'write'});
 assert.deepEqual(apiRouteAccess('GET',comments),{family:'transformacao',access:'read'});
 assert.deepEqual(apiRouteAccess('POST',comments),{family:'transformacao',access:'write'});
});

test('Workspace files distinguish reading history and writing from unattainable comments', () => {
  const file = '/v1/files/file-1', comments = file + '/comment-threads';
  const read = { ...credential, scopes: [{ family: 'transformacao', access: 'read' as const }] };
  for (const path of [file + '/versions', file + '/versions/2']) {
    assert.deepEqual(apiRouteAccess('GET', path), { family: 'fundacao', access: 'read' });
    assert.throws(() => assertApiRoute(read, 'GET', path));
  }
  assert.doesNotThrow(() => assertApiRoute(read, 'GET', comments));
  assert.throws(() => assertApiRoute(read, 'POST', comments));
  assert.deepEqual(apiRouteAccess('POST', comments), { family: 'transformacao', access: 'write' });
  assert.deepEqual(apiRouteAccess('DELETE', comments + '/thread-1/comments/comment-1'), { family: 'transformacao', access: 'write' });
  for (const method of ['GET', 'POST']) assert.equal(apiRouteAccess(method, file + '/presence'), null);
});

test('Workspace Secrets and Apps Links require the scope of the family and preserve the Open Border',()=>{
 const read={...credential,scopes:[{family:'dados',access:'read' as const},{family:'aplicacoes',access:'read' as const}]};
 const write={...credential,scopes:[{family:'dados',access:'write' as const},{family:'aplicacoes',access:'write' as const}]};
 const keys='/v1/secret-scopes/scope/keys',binding='/v1/hosted-apps/proof-app/resources';
 for(const path of ['/v1/secret-scopes','/v1/secret-scopes/scope',keys,binding]){
  assert.doesNotThrow(()=>assertApiRoute(read,'GET',path));
  assert.throws(()=>assertApiRoute({...write,accessMode:'open-sharing'},'GET',path));
 }
 for(const [method,path] of [['POST','/v1/secret-scopes'],['DELETE','/v1/secret-scopes/scope'],['PUT',keys+'/token'],['DELETE',keys+'/token'],['PUT',binding]]){
  assert.throws(()=>assertApiRoute(read,method!,path!));
  assert.doesNotThrow(()=>assertApiRoute(write,method!,path!));
 }
 assert.equal(apiRouteAccess('GET',keys+'/token'),null,'no route to read value');
 assert.equal(apiRouteAccess('POST','/v1/hosted-apps/proof-app/tickets'),null);
});

test('API token (person or service account) never approves Tess MCP writing nor manages the account (DAT-293, DAT-294)',()=>{
 for(const subjectKind of ['human','service'] as const){
  const all={...credential,subjectKind,scopes:['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'].map(family=>({family,access:'write' as const}))};
  for(const [method,url] of [['POST','/v1/tess/mcp-calls/c1/approve'],['POST','/v1/tess/mcp-calls/c1/reconcile'],['PUT','/v1/account/roles/account_admin/members/ana'],['DELETE','/v1/account/roles/account_admin/members/ana'],['GET','/v1/account/roles']] as const)assert.throws(()=>assertApiRoute(all,method,url),/forbidden/,subjectKind+' '+method+' '+url);
  assert.doesNotThrow(()=>assertApiRoute(all,'GET','/v1/tess/mcp-calls'));
 }
});
