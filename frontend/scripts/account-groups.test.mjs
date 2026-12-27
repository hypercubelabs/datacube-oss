// DAT-248 (ACC-04): in Account Console the group line opens the detail; members come in and out and the group disappears with If-Match.
// The API is simulated; identity-api.js and account-demo.js are real.
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText} from '../src/components/account-demo-strings.js';

async function setup({failWith=null}={}){
 const server={calls:[],etag:1,members:[{id:'u1',displayName:'Ana',email:'ana@example.invalid'}],
  users:[{id:'u1',displayName:'Ana',email:'ana@example.invalid',active:true,workspaceAdmin:false,groups:['g2'],etag:'"u1"'},{id:'u2',displayName:'Bruno',email:'bruno@example.invalid',active:true,workspaceAdmin:false,groups:[],etag:'"u2"'}]};
 const group=()=>({id:'g2',name:'Analistas',reserved:false,memberCount:server.members.length,etag:`"e${server.etag}"`});
 const reserved={id:'admin',name:'admin',reserved:true,memberCount:1,etag:'"r1"'};
 const api={
  async request(url){
   if(url.startsWith('/v1/workspace-groups/'))return {body:{group:url.includes('/admin')?reserved:group(),members:server.members,nextCursor:null}};
   if(url.startsWith('/v1/workspace-groups'))return {body:{items:[group(),reserved],nextCursor:null}};
   if(url.startsWith('/v1/workspace-users'))return {body:{items:server.users,nextCursor:null}};
   throw Object.assign(new Error('forbidden'),{status:403});
  },
  async change(path,{method,etag}){
   server.calls.push({method,path,etag});
   if(failWith)throw Object.assign(new Error('server says no'),failWith);
   server.etag++;
   const member=/members\/([^/]+)$/.exec(path)?.[1];
   if(member&&method==='PUT')server.members.push({id:member,displayName:'Bruno',email:'bruno@example.invalid'});
   if(member&&method==='DELETE')server.members=server.members.filter(m=>m.id!==member);
   return {body:group()};
  },
  pagePath:path=>path,segment:encodeURIComponent,
 };
 const S={ui:{route:'home',overlay:{type:'accountDemo'}}};
 const toasts=[];
 const context=vm.createContext({console,location:{origin:'http://x',hash:'',pathname:'/'},history:{pushState(){},replaceState(){}},window:{addEventListener(){},open(){}},document:{querySelector:()=>null,addEventListener(){}},setTimeout,CSS:{escape:v=>v}});
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'a@example.invalid',subjectId:'s'}),workspaceLabel:()=>'W',isAdmin:()=>true}},'../core/utils.js':{focus(){}},'../shell/render.js':{render(){},renderOverlay(){}},
  '../overlays/layer.js':{openOverlay(){},closeOverlay:()=>null},'../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},
  '../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
  '../real/api.js':api,'../services/console-api.js':{consoleApi:{principals:async()=>[]}},'../ui/toast.js':{toast:message=>toasts.push(message)},
 };
 const cache=new Map();
 const load=async name=>{
  if(cache.has(name))return cache.get(name);
  const synthetic=deps[name];
  const module=synthetic?new vm.SyntheticModule(Object.keys(synthetic),function(){for(const [k,v] of Object.entries(synthetic))this.setExport(k,v);},{context})
   :new vm.SourceTextModule(await readFile(new URL(name==='../services/identity-api.js'?'../src/services/identity-api.js':name,import.meta.url),'utf8'),{context,importModuleDynamically:spec=>load(spec)});
  cache.set(name,module);await module.link(spec=>load(spec));if(module.status!=='evaluated')await module.evaluate();return module;
 };
 const subject=new vm.SourceTextModule(await readFile(new URL('../src/actions/account-demo.js',import.meta.url),'utf8'),{context,importModuleDynamically:spec=>load(spec)});
 await subject.link(spec=>load(spec));await subject.evaluate();
 const settle=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));};
 // Dynamic imports read disk file: time varies, so counting events loop rounds is not enough. Waits for the condition in fact (up to 5 s).
 const until=async(done)=>{const end=Date.now()+5000;while(!done()){if(Date.now()>end)throw new Error('timeout waiting for expected status');await new Promise(r=>setTimeout(r,2));}};
 await load('../services/identity-api.js');
 S.ui.accountDemo={...newAccountDemoState(),view:'I07',canManage:true,live:true,loaded:'identity',workspace:{name:'W'}};
 return {ACA:subject.namespace.ACA,ACI:subject.namespace.ACI,S,server,toasts,settle,until,u:()=>S.ui.accountDemo};
}

test('group line opens detail with name, origin and members',async()=>{
 const {ACA,settle,u}=await setup();
 const list=renderAccountDemo({...u(),groups:[{id:'g2',name:'Analistas',reserved:false,memberCount:1,etag:'"e1"'}]});
 assert.ok(list.includes('data-a="acGroup" data-value="g2"'));
 ACA.acGroup({dataset:{value:'g2'}});await settle();
 assert.equal(u().view,'I10');assert.equal(u().groupDetail.group.id,'g2');
 const html=renderAccountDemo(u());
 assert.ok(html.includes('Analistas')&&html.includes('Ana')&&html.includes('data-a="acGroupMemberRemove" data-value="u1"'));
 assert.ok(html.includes('data-value="I11"')&&html.includes('data-value="I12"'),'admin sees Add members and Delete group');
 ACA.acGroup({dataset:{value:'admin'}});await settle();
 const system=renderAccountDemo(u());assert.ok(system.includes('data-value="I11"')&&!system.includes('data-value="I12"'),'System group has no Delete');
 assert.ok(!renderAccountDemo({...u(),canManage:false}).includes('acGroupMemberRemove'),'without permission, only reading');
});

test('add and remove member and delete group send If-Match with read review',async()=>{
 const {ACA,ACI,server,toasts,settle,u}=await setup();
 ACA.acGroup({dataset:{value:'g2'}});await settle();
 ACA.acForm({dataset:{value:'I11'}});
 const dialog=renderAccountDemo(u());assert.ok(dialog.includes('Bruno')&&!dialog.includes('data-in="acMemberPick" data-value="u1"'),'who is already a member does not appear on the selector');
 ACI.acMemberPick({dataset:{value:'u2'},checked:true});
 await ACA.acGroupMembersAdd();await settle();
 assert.deepEqual(server.calls.at(-1),{method:'PUT',path:'/v1/workspace-groups/g2/members/u2',etag:'"e1"'});
 assert.equal(u().modal,null);assert.equal(u().groupDetail.members.length,2);assert.ok(toasts.includes('Member added'));
 await ACA.acGroupMemberRemove({dataset:{value:'u1'}});await settle();
 assert.deepEqual(server.calls.at(-1),{method:'DELETE',path:'/v1/workspace-groups/g2/members/u1',etag:'"e2"'});
 assert.deepEqual(Array.from(u().groupDetail.members,m=>m.id),['u2']);
 ACA.acForm({dataset:{value:'I12'}});assert.ok(renderAccountDemo(u()).includes('data-a="acGroupDeleteConfirm"'));
 await ACA.acGroupDeleteConfirm();await settle();
 assert.deepEqual(server.calls.at(-1),{method:'DELETE',path:'/v1/workspace-groups/g2',etag:'"e3"'});
 assert.equal(u().view,'I07');assert.equal(u().modal,null);assert.ok(toasts.includes('Group deleted'));
});

test('server refusal appears in the dialogue and the group continues',async()=>{
 const {ACA,server,settle,until,u}=await setup({failWith:{status:412}});
 ACA.acGroup({dataset:{value:'g2'}});await until(()=>u().view==='I10'&&u().groupDetail?.group);await settle();
 ACA.acForm({dataset:{value:'I12'}});await ACA.acGroupDeleteConfirm();await settle();
 assert.equal(server.calls.at(-1).etag,'"e1"');
 assert.equal(u().modal,'I12');assert.ok(/changed in the meantime/.test(u().modalError));assert.equal(u().view,'I10');
 assert.ok(renderAccountDemo(u()).includes('changed in the meantime'));
});
