import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

async function services(api){
 let subject='ana';const context=vm.createContext({URLSearchParams}),cache=new Map();
 const deps={'../real/api.js':{mutate:async()=>{throw new Error('not used');},...api,segment:encodeURIComponent,pagePath:(path,cursor,limit)=>path+'?limit='+limit+(cursor?'&cursor='+encodeURIComponent(cursor):'')},'../core/session-info.js':{sessionInfo:{get:()=>({tenantId:'tenant',workspaceId:'workspace',subjectId:subject,groups:[]})}},'../core/i18n.js':{phrase,intlLocale:()=>'en',t:key=>key}};
 async function load(name){
  if(cache.has(name))return cache.get(name);
  let module;
  if(deps[name]){const values=deps[name];module=new vm.SyntheticModule(Object.keys(values),function(){for(const[key,value]of Object.entries(values))this.setExport(key,value);},{context});cache.set(name,module);await module.link(()=>{});}
  else{module=new vm.SourceTextModule(await readFile(new URL('../src/services/'+name.replace(/^\.\//,''),import.meta.url),'utf8'),{context});cache.set(name,module);await module.link(load);}
  return module;
 }
 const wire=await load('./marketplace.js');await wire.evaluate();const access=await load('./marketplace-access.js');await access.evaluate();
 return {wire:wire.namespace,access:access.namespace.marketplaceAccess,changeSubject:value=>subject=value};
}

test('Marketplace does not deliver reading or writing receipt after switching persons',async()=>{
 let release;const api={request:()=>new Promise(resolve=>release=resolve),change:()=>new Promise(resolve=>release=resolve)},s=await services(api);
 for(const operation of [()=>s.wire.marketplaceRead('/v1/marketplace/listings'),()=>s.wire.marketplaceWrite('/v1/marketplace/providers',{body:{name:'Private'}})]){
  s.changeSubject('ana');const pending=operation();s.changeSubject('bob');release({body:{private:'must not cross session'}});await assert.rejects(pending,/marketplace.unavailable/);
 }
});

test('accepted is linked to the revision displayed and only sends public fields; server error does not turn fallback',async()=>{
 const calls=[],s=await services({request:async()=>{throw new Error('denied');},change:async(path,options)=>{calls.push({path,options});return {body:{id:'access-1'}};}});
 await s.access.submit({id:'listing-1',revision:7},{acceptedTerms:true,company:'Acme',intendedUse:'Analysis',additionalComments:'',tenantId:'forged',subjectId:'forged'});
 assert.equal(calls[0].path,'/v1/marketplace/listings/listing-1/access');
 assert.equal(JSON.stringify(calls[0].options.body),JSON.stringify({listingRevision:7,acceptedTerms:true,company:'Acme',intendedUse:'Analysis',additionalComments:''}));
 await s.access.transition('access-1','uninstall',2);assert.equal(calls[1].options.etag,'"2"');
 await assert.rejects(s.access.list(),/denied/);
});

test('refusal with reason written by the server appears as it came; no reason remains the phrase of the status',async()=>{
 const refuse=(status,serverMessage)=>async()=>{throw Object.assign(new Error('You don\'t have permission to do this.'),{status,serverMessage});};
 const written=await services({request:refuse(403,'Only a Marketplace admin can manage providers and listings.'),change:refuse(403,'You cannot approve your own request. Ask another Marketplace admin.')});
 await assert.rejects(written.access.list(),/Only a Marketplace admin/);
 await assert.rejects(written.access.transition('access-1','approve',1),/cannot approve your own request/);
 const silent=await services({request:refuse(403,''),change:refuse(503,'internal detail')});
 await assert.rejects(silent.access.list(),/You do not have permission/);
 await assert.rejects(silent.access.transition('access-1','approve',1),/You do not have permission/);
});
