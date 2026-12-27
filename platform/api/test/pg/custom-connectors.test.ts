import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {A,B,WS,dat100World} from './dat100-world.ts';
import {managedSpecs} from '../../../ingestion/src/managed-specs.ts';

test('Custom Connector registers an actual definition and scopes connection metadata',async()=>{
  const flags=['DATACUBE_DATABASE_CONNECTORS','DATACUBE_CUSTOM_CONNECTORS'] as const;
  const original=flags.map(key=>process.env[key]);
  for(const key of flags)process.env[key]='on';
  const w=await dat100World();
  try{
    const request={
      sourceName:'orders',
      connectionSpec:'display_name: Orders\nconnection:\n  parameters:\n    - name: token\n      type: string\n      required: true\n      secret: true\nexternal_options_allowlist: table_limit',
      source:'class LakeflowConnect:\n    def list_tables(self):\n        return ["orders"]\n',
    };
    const registered=await w.call('POST','/v1/custom-connectors',request);
    assert.equal(registered.statusCode,201,registered.body);
    assert.ok(isValid('CustomConnector',registered.json()));
    assert.ok(!registered.body.includes('class LakeflowConnect'));
    const connector=registered.json().ref.id;
    assert.equal((await w.call('GET','/v1/custom-connectors/'+connector,undefined,'ana',{},B,WS)).statusCode,404);
    const secret={provider:'local',id:'orders-test-secret',revision:'1'};
    const create={connector,name:'Orders test',destination:null,options:{},secrets:{token:secret}};
    assert.equal((await w.call('POST','/v1/custom-connections',{...create,options:{token:'should-not-be-plain'}})).statusCode,400);
    assert.equal((await w.call('POST','/v1/custom-connections',{...create,destination:{host:'unapproved.test',port:443,tls:true}})).statusCode,403);
    const connected=await w.call('POST','/v1/custom-connections',create);
    assert.equal(connected.statusCode,201,connected.body);
    assert.ok(isValid('CustomConnection',connected.json()));
    assert.deepEqual(connected.json().secretNames,['token']);
    assert.ok(!connected.body.includes(secret.id));
    const id=connected.json().ref.id;
    assert.equal((await w.call('GET','/v1/custom-connections/'+id,undefined,'bob',{},A,WS)).statusCode,404);
    assert.equal((await w.call('GET','/v1/custom-connections/'+id,undefined,'ana',{},B,WS)).statusCode,404);
  }finally{
    await w.close();
    flags.forEach((key,index)=>{const value=original[index];if(value===undefined)delete process.env[key];else process.env[key]=value;});
  }
});

test('managed connector registry lists specs for any session, enabled only with the module on, and never carries secrets',async()=>{
  const flags=['DATACUBE_DATABASE_CONNECTORS','DATACUBE_CUSTOM_CONNECTORS'] as const;
  const original=flags.map(key=>process.env[key]);
  const run=async(value:'on'|undefined)=>{
    for(const key of flags)if(value)process.env[key]=value;else delete process.env[key];
    const w=await dat100World();
    try{
      const listed=await w.call('GET','/v1/managed-connectors');
      assert.equal(listed.statusCode,200,listed.body);
      const body=listed.json();
      assert.ok(isValid('ManagedConnectorRegistry',body));
      assert.deepEqual(body.items.map((item:{spec:{id:string}})=>item.spec.id),managedSpecs().map(spec=>spec.id));
      assert.equal(body.enabled,value==='on');
      for(const item of body.items){const gone=typeof item.spec.unavailable==='string';assert.equal(item.enabled,!gone&&value==='on');assert.equal(item.reason,gone?'runtime_unavailable':value==='on'?null:'module_disabled');}
      assert.ok(!/credential|password":"|bearer_token":"/.test(listed.body.replace(/client_credentials/g,"")));
      // Spec cannot load value: schema refuses default/value in field (unitary); here, no field comes out with value.
      for(const item of body.items)for(const f of item.spec.auth.fields)assert.deepEqual(Object.keys(f).sort(),['label','name','pattern','required','secret']);
      return body;
    }finally{await w.close();}
  };
  try{
    await run('on');
    await run(undefined);
  }finally{
    flags.forEach((key,index)=>{const value=original[index];if(value===undefined)delete process.env[key];else process.env[key]=value;});
  }
});

test('managed rest connector: internal definition prepared once, destination derived from the spec, connection parked until the credential (422 credential_missing)',async()=>{
  const flags=['DATACUBE_DATABASE_CONNECTORS','DATACUBE_CUSTOM_CONNECTORS'] as const;
  const original=flags.map(key=>process.env[key]);
  for(const key of flags)process.env[key]='on';
  const w=await dat100World();
  // Safe deposit box outside this test world: the secret enters by reference (as in the Custom Connector test); the value never comes out in the answer.
  const secret={provider:'local',id:'zendesk-test-secret',revision:'1'};
  try{
    assert.equal((await w.call('POST','/v1/managed-connectors/community-fhir-r4/prepare',{})).statusCode,404,'preset custom is not runtime rest');
    assert.equal((await w.call('POST','/v1/managed-connectors/nope/prepare',{})).statusCode,404);
    const prepared=await w.call('POST','/v1/managed-connectors/databricks-zendesk-support/prepare',{});
    assert.equal(prepared.statusCode,201,prepared.body);
    assert.ok(isValid('CustomConnector',prepared.json()));
    assert.ok(!prepared.body.includes('class LakeflowConnect')&&!prepared.body.includes('http.client'),'the source of runtime does not exit in the answer');
    assert.equal(prepared.json().sourceName,'datacube_managed_databricks_zendesk_support');
    assert.deepEqual(prepared.json().spec.parameters.map((p:{name:string;secret:boolean;required:boolean})=>[p.name,p.secret,p.required]),[['base_url',false,true],['username',false,true],['password',true,false]]);
    const again=await w.call('POST','/v1/managed-connectors/databricks-zendesk-support/prepare',{});
    assert.equal(again.statusCode,201,again.body);
    assert.equal(again.json().ref.id,prepared.json().ref.id,'re-preparing returns the same definition');
    const connector=prepared.json().ref.id;
    const create={connector,name:'Zendesk',destination:null,options:{base_url:'https://acme.zendesk.com',username:'ana@acme.test/token'},secrets:{}};
    assert.equal((await w.call('POST','/v1/custom-connections',{...create,destination:{host:'acme.zendesk.com',port:443,tls:true}})).statusCode,400,'destination is not chosen in the request');
    for(const base of ['http://acme.zendesk.com','https://zendesk.com','https://acme.zendesk.com.evil.test','https://127.0.0.1','https://acme.zendesk.com:8443','https://u:p@acme.zendesk.com'])
      assert.equal((await w.call('POST','/v1/custom-connections',{...create,options:{...create.options,base_url:base}})).statusCode,400,base);
    const parked=await w.call('POST','/v1/custom-connections',create);
    assert.equal(parked.statusCode,201,parked.body);
    assert.ok(isValid('CustomConnection',parked.json()));
    assert.deepEqual(parked.json().destination,{host:'acme.zendesk.com',port:443,tls:true},'destination derived from spec: https only, declared domain, 443');
    assert.deepEqual(parked.json().secretNames,[]);
    const parkedId=parked.json().ref.id;
    const test=await w.call('POST','/v1/custom-connections/'+parkedId+'/test',{},'ana',{'if-match':'"1"'});
    assert.equal(test.statusCode,422,test.body);
    assert.equal(test.json().code,'credential_missing');
    assert.deepEqual(test.json().details,[{field:'secrets',reason:'required'}]);
    assert.equal((await w.call('GET','/v1/custom-connections/'+parkedId,undefined,'ana',{},B,WS)).statusCode,404,'another tenant doesn\'t see');
    const armed=await w.call('POST','/v1/custom-connections',{...create,name:'Zendesk com credencial',secrets:{password:secret}});
    assert.equal(armed.statusCode,201,armed.body);
    assert.ok(!armed.body.includes(secret.id));
    assert.deepEqual(armed.json().secretNames,['password']);
    const run=await w.call('POST','/v1/custom-connections/'+armed.json().ref.id+'/test',{},'ana',{'if-match':'"1"'});
    assert.notEqual(run.statusCode,422,'com a credencial o teste segue para a execução: '+run.body);
    assert.ok(!run.body.includes(secret.id));
  }finally{
    await w.close();
    flags.forEach((key,index)=>{const value=original[index];if(value===undefined)delete process.env[key];else process.env[key]=value;});
  }
});
