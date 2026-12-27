import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
test('open creation does not read list; double click and lost answer preserve an idempotent writing',async()=>{
 const S={ui:{route:'agents',params:{create:'ie'}}};let resolve,reject,calls=[];
 const context=vm.createContext({AbortController,URLSearchParams,crypto:globalThis.crypto,setTimeout,clearTimeout,structuredClone,document:{addEventListener(){}},location:{hash:''}});
 const dependencies={
  '../services/people.js':{loadPeople:async()=>{}},'../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({tenantId:'t',workspaceId:'w',subjectId:'u'})}},
  '../services/document-agents-api.js':{segment:encodeURIComponent,documentAgentRequest:async(path,options)=>{calls.push({path,...options});return await new Promise((yes,no)=>{resolve=yes;reject=no;});}},
  '../services/search-api.js':{searchApi:{}},'../services/catalog-api.js':{catalogApi:{}},'../shell/render.js':{render(){}},'../core/utils.js':{focus(){}},
  './document-parsing-live.js':{isParsing:()=>false,pageDocumentParsing(){},openParsing(){},cancelParsing(){}},
  '../components/document-agents-live.js':{renderDocumentAgents:s=>s},'../components/document-agent-strings.js':{documentAgentText:{unavailable:'unavailable',uncertain:'uncertain'}}
 };
 const source=await readFile(new URL('../src/actions/document-agents-live.js',import.meta.url),'utf8'),mod=new vm.SourceTextModule(source+'\nexport const proof={prepare:fields=>Object.assign(state,fields),save};',{context});
 await mod.link(async name=>{const values=dependencies[name];assert.ok(values,name);const child=new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});await mod.evaluate();const m=mod.namespace;
 await m.loadAgents();assert.equal(calls.length,0);assert.equal(m.pageDocumentAgents().status,'ready');
 m.proof.prepare({name:'Example',selectedSource:{tableId:'table',dataset:{id:'d'},snapshot:{snapshotId:'s'},column:{name:'text'}}});
 let pending=m.proof.save();assert.equal(m.pageDocumentAgents().busy,true);await m.proof.save();assert.equal(calls.length,1);const key=calls[0].key;reject(Error('response lost'));await pending;assert.equal(m.pageDocumentAgents().busy,false);assert.equal(m.pageDocumentAgents().pending.key,key);
 pending=m.proof.save();assert.equal(calls.length,2);assert.equal(calls[1].key,key);assert.equal(JSON.stringify(calls[1].body),JSON.stringify(calls[0].body));resolve({body:{ref:{id:'saved'}}});await pending;assert.equal(m.pageDocumentAgents().pending,null);assert.match(context.location.hash,/id=saved/);
});
