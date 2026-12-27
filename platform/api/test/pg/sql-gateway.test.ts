// Public procurement HS2, scopes PAT, handles and revocation with actual PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { publishPolicy } from '@datacube/policy';
import { seedDuckdbEngine, adminContext } from '@datacube/runs/testing';
import { buildWorld, A, WS1 } from './world.ts';
import { hs2, generated } from '../../src/sql-gateway/wire.ts';
const thrift=createRequire(import.meta.url)('thrift');

test('HS2 uses CAN USE, scopes and current identity; handle secret does not download session',async t=>{
  const w=await buildWorld({extraModules:[{name:'sql-proof-config',register(_app,context){context.sqlGateway={origin:'http://127.0.0.1:8470'};}}]});
  t.after(()=>w.close());
  await w.app.withTenant(A,async s=>{
    const ctx=adminContext(A,WS1);await seedDuckdbEngine(s,ctx,WS1,{usersCanUse:false});
    for(const kind of ['compute_pool','catalog','schema','query'])await publishPolicy(s,ctx,{policyId:'sql-ana-'+kind,workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind},operations:['read','execute','create','write']});
    await publishPolicy(s,ctx,{policyId:'sql-bob-view',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'compute_pool'},operations:['read']});
  });
  const human=await w.token(),bob=await w.token({sub:'bob'});
  const json=(method:any,url:string,token:string,payload?:any,headers={})=>w.fastify.inject({method,url,headers:{authorization:'Bearer '+token,...headers},...(payload?{payload}:{})});
  for(const [path,body] of [['/v1/catalogs',{name:'workspace'}],['/v1/catalogs/workspace/schemas',{name:'default'}]] as const){
    const r=await json('POST',path,human,body,{'idempotency-key':randomUUID()});assert.equal(r.statusCode,201,r.body);
  }
  const connection='/v1/compute-pools/pool-duckdb/connection';
  const details=await json('GET',connection,human);assert.equal(details.statusCode,200,details.body);assert.equal(details.json().protocol,'hive-server2-http');assert.equal(details.json().odbcUrl,null);
  assert.equal((await json('GET',connection,bob)).statusCode,403);
  assert.equal((await json('GET',connection,await w.token({tenant:'tenant-b',sub:'zed'}))).statusCode,404);
  const issue=async(scopes:any[])=>{
    const r=await json('POST','/v1/access-tokens',human,{name:'HS2 proof',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes},{'idempotency-key':randomUUID()});assert.equal(r.statusCode,201,r.body);return r.json();
  };
  const full=[{family:'fundacao',access:'write'},{family:'transformacao',access:'write'},{family:'dados',access:'read'}];
  const pat=await issue(full),other=await issue(full),limited=await issue(full.filter(s=>s.family!=='dados'));
  let sequence=0;
  const rpc=async(method:string,request:any,token=pat.secret)=>{
    let body:Buffer|undefined;
    const transport=new thrift.TBufferedTransport(undefined,(chunk:Buffer)=>{body=chunk;});
    const client=new hs2.service.Client(transport,thrift.TBinaryProtocol);
    client[method](generated('T'+method+'Req',request));
    const response=await w.fastify.inject({method:'POST',url:'/v1/compute-pools/pool-duckdb/sql',headers:{authorization:'Basic '+Buffer.from('token:'+token).toString('base64'),'content-type':'application/x-thrift'},payload:body});
    if(response.statusCode!==200)return {status:response.statusCode,value:response.json()};
    let input:any;thrift.TBufferedTransport.receiver((v:any)=>input=v)(response.rawPayload);
    const protocol=new thrift.TBinaryProtocol(input),header=protocol.readMessageBegin();let result:any;
    client._reqs[header.rseqid]=(error:any,value:any)=>{assert.equal(error,null);result=value;};client['recv_'+method](protocol,header.mtype,header.rseqid);
    sequence++;return {status:200,value:result};
  };
  const openRequest={client_protocol:9,username:'bob',configuration:{'use:database':'default'}};
  assert.equal((await rpc('OpenSession',openRequest,limited.secret)).status,403,'OpenSession precisa dados:read');
  const opened=await rpc('OpenSession',openRequest);assert.equal(opened.status,200);assert.equal(opened.value.status.statusCode,0);const sessionHandle=opened.value.sessionHandle;
  const schemas=await rpc('GetSchemas',{sessionHandle,schemaName:'%'});assert.equal(schemas.value.status.statusCode,0);
  const page=await rpc('FetchResults',{operationHandle:schemas.value.operationHandle,orientation:0,maxRows:100});assert.equal(page.value.status.statusCode,0);assert.ok(page.value.results.columns[0].stringVal.values.includes('default'));
  const stolen=await rpc('GetInfo',{sessionHandle,infoType:17},other.secret);assert.equal(stolen.value.status.statusCode,3);
  const malformed=await rpc('GetTables',{sessionHandle,tableTypes:['x'.repeat(1024)]});assert.equal(malformed.value.status.statusCode,3);
  // DAT-279 (CMP-02 and CMP-03): GetTypeInfo of JDBC/ODBC, method outside the gateway, operation log and query open by comment (dbt).
  const typeInfo=await rpc('GetTypeInfo',{sessionHandle});assert.equal(typeInfo.value.status.statusCode,0);
  const typePage=await rpc('FetchResults',{operationHandle:typeInfo.value.operationHandle,orientation:0,maxRows:100});assert.equal(typePage.value.status.statusCode,0);
  assert.equal(typePage.value.results.columns.length,18);for(const name of ['STRING','BIGINT','DOUBLE','BOOLEAN','DECIMAL','DATE','TIMESTAMP'])assert.ok(typePage.value.results.columns[0].stringVal.values.includes(name),name);
  const functions=await rpc('GetFunctions',{sessionHandle,functionName:'%'});assert.equal(functions.status,200);assert.equal(functions.value.status.statusCode,3);assert.equal(functions.value.status.sqlState,'HYC00');
  const getLog=(token:string)=>{
    let body:Buffer|undefined;const transport=new thrift.TBufferedTransport(undefined,(chunk:Buffer)=>{body=chunk;});const out=new thrift.TBinaryProtocol(transport);
    out.writeMessageBegin('GetLog',thrift.Thrift.MessageType.CALL,77);out.writeStructBegin('args');out.writeFieldBegin('req',thrift.Thrift.Type.STRUCT,1);out.writeStructBegin('req');out.writeFieldStop();out.writeStructEnd();out.writeFieldEnd();out.writeFieldStop();out.writeStructEnd();out.writeMessageEnd();out.flush();
    return w.fastify.inject({method:'POST',url:'/v1/compute-pools/pool-duckdb/sql',headers:{authorization:'Basic '+Buffer.from('token:'+token).toString('base64'),'content-type':'application/x-thrift'},payload:body});
  };
  const unknown=await getLog(pat.secret);assert.equal(unknown.statusCode,200,unknown.body);
  let unknownInput:any;thrift.TBufferedTransport.receiver((v:any)=>unknownInput=v)(unknown.rawPayload);
  const unknownProtocol=new thrift.TBinaryProtocol(unknownInput);assert.equal(unknownProtocol.readMessageBegin().mtype,thrift.Thrift.MessageType.EXCEPTION);
  const unknownError=new thrift.Thrift.TApplicationException();unknownError.read(unknownProtocol);assert.equal(unknownError.type,thrift.Thrift.TApplicationExceptionType.UNKNOWN_METHOD);
  const bobPat=await json('POST','/v1/access-tokens',bob,{name:'HS2 bob',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:full},{'idempotency-key':randomUUID()});assert.equal(bobPat.statusCode,201,bobPat.body);
  assert.equal((await getLog(bobPat.json().secret)).statusCode,403,'without CAN USE in the warehouse, nor method response outside the gateway');
  const refused=await rpc('ExecuteStatement',{sessionHandle,runAsync:true,statement:'/* x */ show tables'});assert.equal(refused.value.status.statusCode,3);
  const executed=await rpc('ExecuteStatement',{sessionHandle,runAsync:true,statement:'/* {"app": "dbt", "node_id": "sql_operation.proof"} */\nselect 1 as id'});assert.equal(executed.value.status.statusCode,0,executed.value.status.errorMessage);
  const logPage=await rpc('FetchResults',{operationHandle:executed.value.operationHandle,orientation:0,maxRows:100,fetchType:1});assert.equal(logPage.value.status.statusCode,0,logPage.value.status.errorMessage);
  assert.match(logPage.value.results.columns[0].stringVal.values[0],/^Run [a-z0-9-]+: [a-z_]+/);
  assert.equal((await rpc('FetchResults',{operationHandle:executed.value.operationHandle,orientation:0,maxRows:100,fetchType:1},bobPat.json().secret)).status,403);
  const revoked=await json('DELETE','/v1/access-tokens/'+pat.token.id,human,undefined,{'if-match':pat.token.etag,'idempotency-key':randomUUID()});assert.equal(revoked.statusCode,200,revoked.body);
  assert.equal((await rpc('GetSchemas',{sessionHandle})).status,401);
  assert.ok(sequence>=5);assert.deepEqual(w.unexpected,[]);
});
