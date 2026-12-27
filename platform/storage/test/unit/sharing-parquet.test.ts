import test from 'node:test';
import assert from 'node:assert/strict';
import type {LogicalColumn,TypedValue} from '@datacube/contracts-ts';
import {sharingParquet,sharingMaxRows} from '../../src/sharing-parquet.ts';
import {decodeSnapshotParquet} from '../../src/snapshot-parquet.ts';
import {materializeSharing} from '../../src/sharing-read.ts';
import type {DatasetAccess} from '@datacube/catalog';

test('Parquet sharing saves types and cents; corruption and excess refuse before delivering bytes',async()=>{
 const columns:LogicalColumn[]=[{name:'text',type:'string',nullable:false},{name:'n',type:'integer',nullable:false},{name:'money',type:'decimal',precision:38,scale:6,nullable:false},{name:'small',type:'decimal',precision:18,scale:2,nullable:true},{name:'flag',type:'boolean',nullable:true},{name:'day',type:'date',nullable:false},{name:'instant',type:'timestamp',timezone:'UTC',nullable:false},{name:'raw',type:'binary',nullable:false},{name:'x',type:'double',nullable:false}];
 const row:TypedValue[]=[{type:'string',value:'ação'},{type:'integer',value:'9007199254740993'},{type:'decimal',value:'4503599627370506.515000'},{type:'decimal',value:'-0.01'},{type:'boolean',value:true},{type:'date',value:'1969-12-31'},{type:'timestamp',value:'1969-12-31T23:59:59.123456Z',timezone:'UTC'},{type:'binary',value:'AAH/',encoding:'base64'},{type:'double',value:'1.25'}];
 const second=row.map(c=>structuredClone(c));second[3]={type:'null',value:null};second[4]={type:'null',value:null};
 const bytes=sharingParquet(columns,[row,second]),actual:TypedValue[][]=[];
 for await(const event of decodeSnapshotParquet(bytes,columns))if(event.kind==='batch')actual.push(...event.batch);
 assert.deepEqual(actual,[row,second]);
 const empty:TypedValue[][]=[];for await(const e of decodeSnapshotParquet(sharingParquet(columns,[]),columns))if(e.kind==='batch')empty.push(...e.batch);assert.deepEqual(empty,[]);
 assert.throws(()=>sharingParquet(columns,[row.map((v,i)=>i===2?{...v,type:'decimal',value:'0.0000001',precision:38,scale:6}:v) as TypedValue[]]),(e:any)=>e.status===503);
 assert.throws(()=>sharingParquet(columns,[row.map((v,i)=>i===0?{type:'null',value:null}:v)]),(e:any)=>e.status===503);
 assert.throws(()=>sharingParquet([{name:'n',type:'integer',nullable:false}],Array.from({length:sharingMaxRows+1},()=>[{type:'integer' as const,value:'1'}])),(e:any)=>e.status===429);
});

test('materialization filters and masks before projecting; decision column never leaves in file',async()=>{
 const schema={schemaVersion:'v1',columns:[{name:'private',type:'string' as const,nullable:false},{name:'amount',type:'decimal' as const,precision:18,scale:2,nullable:true}]};
 const source:TypedValue[][]=[[{type:'string',value:'hidden_keep'},{type:'decimal',value:'999.99'}],[{type:'string',value:'hidden_drop'},{type:'decimal',value:'100.00'}]];
 const access:DatasetAccess={schema,snapshot:{resource:{tenantId:'fixture',workspaceId:'publisher',kind:'dataset',id:'orders',version:'v1'},snapshotId:'snapshot-one',digest:'sha256:'+'1'.repeat(64)},unrestricted:false,
  decision:{allow:true,policyVersion:'sha256:'+'2'.repeat(64),evaluatedAt:'2026-11-04T00:00:00.000Z',expiresAt:'2026-11-04T01:00:00.000Z',rowFilterDigest:'sha256:'+'3'.repeat(64),allowedColumns:['amount'],purpose:'interactive',obligations:['audit'],reason:'allowed'},
  rowFilter:{column:'private',operator:'in',values:[{type:'string',value:'hidden_keep'}]},
  governance:{digest:'fixture-governance',restricted:true,maskedColumns:new Set(['amount']),applied:[],allows:()=>true,mask:row=>[row[0]!,{type:'decimal',value:'0.00'}],sql:()=>({predicate:'TRUE',cells:'NULL'})}};
 const result=await materializeSharing({async *read(){yield source;}},access,['amount'],'consumer');
 assert.equal(result.rows,1);assert.ok(!result.bytes.includes(Buffer.from('hidden')));
 const rows:TypedValue[][]=[];for await(const e of decodeSnapshotParquet(result.bytes,result.columns))if(e.kind==='batch')rows.push(...e.batch);assert.deepEqual(rows,[[{type:'decimal',value:'0.00'}]]);
 await assert.rejects(()=>materializeSharing({async *read(){yield source;}},access,['private'],'consumer'),(e:any)=>e.status===403);
 await assert.rejects(()=>materializeSharing({async *read(){throw Error('can\'t read after deadline');}},access,['amount'],'consumer',Date.now()-1),(e:any)=>e.status===429);
});
