import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
test('authorised names do not leak between ator/workspace or by old response',async()=>{
 let session={tenantId:'t',workspaceId:'a',subjectId:'me',email:'me@example.invalid'},resolve;
 const context=vm.createContext({Date,Map,Promise,JSON,AbortSignal}),mod=new vm.SourceTextModule(await readFile(new URL('../src/services/people.js',import.meta.url),'utf8'),{context});
 await mod.link(async name=>{const values=name.includes('session-info')?{sessionInfo:{get:()=>session}}:name.includes('i18n')?{phrase}:{request:async()=>await new Promise(r=>resolve=r)};const child=new vm.SyntheticModule(Object.keys(values),function(){for(const[k,v]of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});await mod.evaluate();const m=mod.namespace;
 assert.equal(m.personLabel('me'),'me@example.invalid');let pending=m.loadPeople();resolve({body:{items:[{id:'other',displayName:'Allowed name'}]}});await pending;assert.equal(m.personLabel('other'),'Allowed name');
 m.forgetPeople();pending=m.loadPeople();session={...session,workspaceId:'b'};assert.equal(m.personLabel('other'),m.UNKNOWN_USER);resolve({body:{items:[{id:'other',displayName:'Old scope secret'}]}});await pending;assert.equal(m.personLabel('other'),m.UNKNOWN_USER);
 pending=m.loadPeople();resolve({body:{items:[{id:'opaque-id',displayName:'opaque-id'}]}});await pending;assert.equal(m.personLabel('opaque-id'),m.UNKNOWN_USER);
});
