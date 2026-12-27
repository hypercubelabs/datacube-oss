import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
// A GET /v1/discover reading per load (sign); Manage Discover domains with its count; nothing is saved after failure.
test('Discover uses a load-authorised response and does not store data after new identity or failure',async()=>{
 let calls=0,body={domains:[{id:'dom-fin',name:'Finance',source:'domain',assetCount:1,tag:'Finance',namespace:''}],assets:[{id:'workspace.default.orders',name:'orders',namespace:'workspace.default',domains:['dom-fin'],tags:['Finance'],owned:true,certified:true,deprecated:false,updatedAt:'2026-11-01T00:00:00Z',description:'Real metadata'}]},domains={items:[{id:'dom-fin',name:'Finance',tagKey:'Finance',canEdit:false,revision:1}],canManage:false},fail=false;
 const context=vm.createContext({structuredClone,Date,WeakMap,Map,Set,Error,URLSearchParams,Promise});
 const mod=new vm.SourceTextModule(await readFile(new URL('../src/services/discover-api.js',import.meta.url),'utf8'),{context});
 const searched=[];
 const request=async path=>{if(path==='/v1/discover/domains')return {body:structuredClone(domains)};if(path.startsWith('/v1/search?')){searched.push(path);return {body:{items:[]}};}assert.equal(path,'/v1/discover');calls++;if(fail)throw Error('Denied');return {body:structuredClone(body)};};
 const deps={'../real/api.js':{request,change:async()=>{throw Error('unwritten');},segment:encodeURIComponent},'../core/discover-strings.js':{DISCOVER_TEXT:{scope:'Scope unsupported'}},'../core/i18n.js':{phrase,intlLocale:()=>'en-US'},'../core/session-info.js':{sessionInfo:{get:()=>({subjectId:'ana'})}},'./search-api.js':{searchParams:()=>'',rowOf:x=>x,supportedType:()=>true}};
 await mod.link(async name=>{const values=deps[name];assert.ok(values,name);const child=new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v] of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});await mod.evaluate();const api=mod.namespace.discoverApi;
 const signal=new AbortController().signal;
 const [list,assets,tags]=await Promise.all([api.listDomains({signal}),api.listSuggestedAssets({signal}),api.listTags({signal})]);assert.equal(calls,1);
 assert.equal(list[0].name,'Finance');assert.equal(list[0].canEdit,false);assert.equal(list[0].readOnly,true);assert.equal(list[0].assetCount,1);assert.equal(list[0].suggested,false);assert.equal(assets[0].id,'workspace.default.orders');assert.deepEqual([...tags],['Finance']);
 assert.equal((await api.listDomainAssets('dom-fin',{signal})).length,1);assert.equal(calls,1);
 body={assets:[],domains:[]};domains={items:[],canManage:false};const fresh=new AbortController().signal;assert.equal((await api.listDomains({signal:fresh})).length,0);assert.equal((await api.listSuggestedAssets({signal:fresh})).length,0);
 fail=true;await assert.rejects(api.listSuggestedAssets({signal:new AbortController().signal}),/Denied/);
 await api.search({scope:'all'});assert.equal(searched.length,1);
});
