import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeAuth,clearAuth} from '../src/real/auth.js';
import {beginObjectView,clearObjectView} from '../src/services/object-view-state.js';
import {mediaState,startExtraction,readExtraction} from '../src/services/media-extraction.js';

const record={id:'document:EX-D001',revision:7,properties:{file:{volume:{id:'archive'},path:'note.pdf',digest:'sha256:'+'1'.repeat(64)}}};
const type={id:'document'},job={id:'extraction-1',state:'succeeded'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
test('extraction command sends only the file digest/options, revision and idempotency key',async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async()=>json({authenticated:false,setupRequired:false,recoveryRequired:false,csrfToken:'c'.repeat(32)});await initializeAuth();
  beginObjectView(type,record);let captured;
  globalThis.fetch=async(url,options)=>{captured={url,options};return json({...job,state:'queued'},202);};
  await startExtraction('file');assert.equal(mediaState('file').job.state,'queued');
  assert.equal(captured.url,'/v1/objects/document%3AEX-D001/properties/file/extractions');
  assert.deepEqual(JSON.parse(captured.options.body),{expectedDigest:record.properties.file.digest,mode:'auto',language:'auto'});
  assert.equal(captured.options.headers['If-Match'],'"7"');assert.match(captured.options.headers['Idempotency-Key'],/^[a-f0-9-]{36}$/);
  const keys=[];globalThis.fetch=async(url,options)=>{keys.push(options.headers['Idempotency-Key']);throw Error('transport interrupted');};
  await startExtraction('file');await startExtraction('file');assert.equal(keys[0],keys[1]);
  mediaState('file').language='en';await startExtraction('file');assert.notEqual(keys[1],keys[2]);
 }finally{globalThis.fetch=original;clearObjectView();clearAuth();}
});
test('revocation clears extracted text/cursor; a late response cannot populate another object',async()=>{
 const original=globalThis.fetch;
 try{
  beginObjectView(type,record);Object.assign(mediaState('file'),{job,items:[{text:'private archive text'}],cursor:'private-cursor'});
  globalThis.fetch=async()=>json({code:'not_found'},404);await readExtraction('file');
  assert.deepEqual(mediaState('file').items,[]);assert.equal(mediaState('file').cursor,null);assert.equal(mediaState('file').job,null);
  let finish;globalThis.fetch=()=>new Promise(resolve=>{finish=resolve;});const pending=readExtraction('file');
  beginObjectView(type,{...record,id:'document:other'});finish(json({items:[job],nextCursor:null}));await pending;
  assert.deepEqual(mediaState('file').items,[]);assert.equal(mediaState('file').job,null);
 }finally{globalThis.fetch=original;clearObjectView();}
});
