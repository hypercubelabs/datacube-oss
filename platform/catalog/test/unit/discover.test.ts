import test from 'node:test';
import assert from 'node:assert/strict';
import type {CatalogService} from '../../src/index.ts';
import type {TenantSession} from '@datacube/db';
import {Denied} from '../../src/outcome.ts';
import {Refusal} from '@datacube/contracts-ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {discoverOverview} from '../../src/discover.ts';
// DAT-248 (GOV-03): The Finance domain is the one stored in Manage Discover; the tables enter it by the domain:Finance tag.
const who=identityOf('tenant-a','ana'),s={tenantId:'tenant-a',query:async()=>({rows:[{id:'dom-1',name:'Finance',tagKey:'Finance'}]})} as unknown as TenantSession,c={requestId:'discover-contract'};
function port(count:number){let pages=0;const catalog={
 listCatalogs:async()=>({items:[{name:'workspace'}],nextCursor:null}),listSchemas:async()=>({items:[{name:'default'}],nextCursor:null}),
 listTables:async(_s:unknown,_i:unknown,_ca:unknown,_sc:unknown,q:{cursor?:string})=>{pages++;const offset=Number(q.cursor??0),end=Math.min(offset+100,count);return {items:Array.from({length:end-offset},(_,n)=>({name:'table_'+String(offset+n).padStart(4,'0'),certification:offset+n===0?'certified':null})),nextCursor:end<count?String(end):null};},
 getTable:async(_s:unknown,_i:unknown,name:{table:string})=>name.table==='table_0100'?new Denied(404,'not_found'):{ownerSubjectId:'ana',description:'',tags:['domain:Finance'],updatedAt:name.table==='table_0101'?'2026-11-01T01:00:00Z':'2026-11-01T00:00:00Z'},
 } as unknown as CatalogService;return {catalog,pages:()=>pages};}
test('overview runs pages, orders certification/update and does not add a revoked table',async()=>{
 const source=port(102),result=await discoverOverview(source.catalog,s,who,c);
 assert.equal(source.pages(),2);assert.equal(result.assets.length,101);assert.deepEqual(result.domains,[{id:'dom-1',name:'Finance',tag:'Finance',namespace:'',assetCount:101,source:'domain'}]);assert.deepEqual(result.assets[0]!.domains,['dom-1']);assert.equal(result.assets[0]!.name,'table_0000');assert.equal(result.assets[1]!.name,'table_0101');assert.ok(!JSON.stringify(result).includes('table_0100'));
});
test('quota refuses the entire overview instead of exposing truncated count',async()=>{
 await assert.rejects(discoverOverview(port(2002).catalog,s,who,c),(e:unknown)=>e instanceof Refusal&&e.status===429);
});
