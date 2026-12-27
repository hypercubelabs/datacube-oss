import test from 'node:test';
import assert from 'node:assert/strict';
import {newAlertEditors,attachAlertEditor,focusAlertEditor,splitAlertEditor,liveAlertEditor,saveAlertEditor,removeAlertEditor,visibleAlertEditors} from '../src/services/alert-editor-sessions.js';

test('a writing waiting saves alert and revision when switching aba/painel',async()=>{
 const w=newAlertEditors('tenant/workspace/ana'),a=attachAlertEditor(w,'a',{revision:3,sql:'SELECT 1'}),b=attachAlertEditor(w,'b',{revision:8,sql:'SELECT 2'});
 focusAlertEditor(w,'a');let release;const gate=new Promise(resolve=>{release=resolve;});a.saveChain=gate;
 const writes=[],pending=saveAlertEditor(a,async session=>writes.push({id:session.editorId,revision:session.revision,sql:session.sql}));
 splitAlertEditor(w,'b',true);assert.equal(w.activeId,'b');release();await pending;
 assert.deepEqual(writes,[{id:'a',revision:3,sql:'SELECT 1'}]);assert.equal(b.revision,8);
 assert.deepEqual(visibleAlertEditors(w).map(x=>x.editorId),['a','b']);
});

test('fechada/reaberta session and other identity do not receive response or pending writing',async()=>{
 const w=newAlertEditors('tenant/workspace/ana'),a=attachAlertEditor(w,'a',{});focusAlertEditor(w,'a');
 let release; a.saveChain=new Promise(resolve=>{release=resolve;});let writes=0;
 const pending=saveAlertEditor(a,async()=>{writes++;});removeAlertEditor(w,'a');
 const replacement=attachAlertEditor(w,'a',{});release();await pending;
 assert.equal(writes,0);assert.equal(liveAlertEditor(w,a,w.scope),false);
 assert.equal(liveAlertEditor(w,replacement,w.scope),true);assert.equal(liveAlertEditor(w,replacement,'tenant/workspace/bob'),false);
});
