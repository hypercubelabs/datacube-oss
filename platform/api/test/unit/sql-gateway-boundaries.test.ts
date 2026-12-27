import test from 'node:test';
import assert from 'node:assert/strict';
import { metadataPattern, metadataRequest } from '../../src/sql-gateway/metadata-request.ts';
import { createGateway } from '../../src/sql-gateway/gateway.ts';
import { encodeRows, encodeReply, errorResponse, errorStatus, hiveTimestamp, WireRefusal, i64 } from '../../src/sql-gateway/wire.ts';

test('LIKE filters limit work and retained orders contain only small filters',()=>{
  assert.equal(metadataPattern('%a'.repeat(100)+'%b')('a'.repeat(200)),false);
  assert.equal(metadataPattern('a\\%_')('a%x'),true);
  assert.equal(metadataPattern('a\\%_')('abc'),false);
  assert.throws(()=>metadataRequest({tableTypes:['x'.repeat(1024)]}));
  assert.throws(()=>metadataRequest({tableTypes:Array(17).fill('TABLE')}));
  assert.deepEqual(metadataRequest({sessionHandle:{secret:'private'},tableTypes:['TABLE','TABLE'],schemaName:'%'}),{tableTypes:['TABLE'],schemaName:'%'});
});

test('timestamp UTC preserves nanos and limits have HS2 response codeable',()=>{
  assert.equal(hiveTimestamp('2026-10-26T10:00:00.123456789-03:00'),'2026-10-26 13:00:00.123456789');
  assert.equal(hiveTimestamp('2026-10-26T00:00:00+02:00'),'2026-10-25 22:00:00');
  assert.throws(()=>encodeRows([{name:'x',type:'double'}],[[{type:'double',value:'Infinity'}]]),WireRefusal);
  for(const value of ['9223372036854775808','-9223372036854775809'])assert.throws(()=>i64(value),e=>e instanceof WireRefusal && e.sqlState==='22003');
  for(const method of ['OpenSession','GetInfo','FetchResults'])assert.ok(encodeReply(method,1,errorResponse(method,errorStatus('Budget exceeded','HY001'))).length);
});

test('Tenant quota reserves pending operations and size refusal does not consume cursor',async()=>{
  let oversized=true;
  const ports={execute:async()=>({id:'run',state:'succeeded'}),status:async()=>({state:'succeeded'}),cancel:async()=>{},checkSchema:async()=>{},metadata:async()=>({columns:[],rows:[]}),result:async(_id:string,cursor?:string)=>{
    assert.equal(cursor,undefined);return {schema:{columns:[{name:'x',type:'string'}]},rows:[[{type:'string',value:oversized?'x'.repeat(1048576):'ok'}]],page:{nextCursor:null}};
  }};
  const c={tenantId:'tenant',subject:'person',binding:'a',poolId:'p',ports},g=createGateway({limits:{tenantOperations:1}});
  const other={...c,tenantId:'other-tenant'};
  const open=await g.handle({method:'OpenSession',sequenceId:1,request:{client_protocol:5}},c);open.commit();
  const second=await g.handle({method:'OpenSession',sequenceId:2,request:{client_protocol:5}},c);second.commit();
  const independent=await g.handle({method:'OpenSession',sequenceId:3,request:{client_protocol:5}},other);independent.commit();
  const call={method:'ExecuteStatement',sequenceId:3,request:{sessionHandle:open.response.sessionHandle,statement:'select x from t',runAsync:true}};
  const op=await g.handle(call,c);
  const denied=await g.handle({...call,request:{...call.request,sessionHandle:second.response.sessionHandle}},c);
  assert.equal(denied.response.status.sqlState,'HY001');
  const allowed=await g.handle({...call,request:{...call.request,sessionHandle:independent.response.sessionHandle}},other);
  assert.equal(allowed.response.status.statusCode,0);allowed.commit();op.commit();
  const fetch={method:'FetchResults',sequenceId:4,request:{operationHandle:op.response.operationHandle,orientation:0,maxRows:100}};
  const large=await g.handle(fetch,c);assert.equal(large.response.status.sqlState,'HY001');large.commit();
  oversized=false;const retry=await g.handle(fetch,c);assert.equal(retry.response.results.startRowOffset.toString(),'0');assert.equal(retry.response.results.columns[0].stringVal.values[0],'ok');retry.commit();
});
