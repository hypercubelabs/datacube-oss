// DAT-248 (slice 5b): Account Console workspaces linked to /v1/account/workspaces (list, create, rename, enter, assign admin, delete).
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText as T} from '../src/components/account-demo-strings.js';

const tick=()=>new Promise(r=>setImmediate(r));
const item=(id,name,member,revision=1)=>({workspaceId:id,name,state:'active',revision,createdBy:'s',createdAt:'2026-11-01T10:00:00Z',updatedAt:'2026-11-01T10:00:00Z',member});
const refuse=(status,code=null,details=[])=>Object.assign(new Error('refused'),{status,code,details,serverMessage:'server says no'});

async function setup({roles=['account_admin'],fail={},listStatus=0}={}){
 const S={ui:{route:'home',overlay:{type:'accountDemo'}}},toasts=[],calls=[],menu=[],switched=[],opened=[],fields={};
 let painted='';
 const items=[item('ws-1','Main',true,3),item('ws-2','Sales',false,1)];
 const context=vm.createContext({console,CSS:{escape:v=>String(v)},location:{origin:'http://x',hash:'',pathname:'/'},history:{pushState(){},replaceState(){}},window:{addEventListener(){},open:(...a)=>opened.push(a)},
  document:{querySelector:sel=>{const m=/\[name="(\w+)"\]/.exec(sel);return m&&Object.hasOwn(fields,m[1])?fields[m[1]]:null;},addEventListener(){}},navigator:{clipboard:{writeText:async()=>{}}},Promise});
 const deps={
  '../core/store.js':{S},'../core/utils.js':{focus(){}},'../shell/render.js':{render(){},renderOverlay(){painted=renderAccountDemo(S.ui.accountDemo);}},'../overlays/layer.js':{openOverlay(){},closeOverlay:()=>null},
  '../core/session-info.js':{sessionInfo:{get:()=>({email:'a@example.invalid',subjectId:'sub-1',workspaceId:'ws-1'}),workspaceLabel:()=>'Main',isAdmin:()=>false,workspaces:()=>[{workspaceId:'ws-1',name:'Main'}],rememberWorkspace:x=>{menu.push(['+',x.workspaceId,x.name]);},forgetWorkspace:id=>{menu.push(['-',id]);},switchWorkspace:async id=>{switched.push(id);}}},
  '../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},'../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText:T},'../core/i18n.js':{phrase,t:key=>key},
  '../ui/toast.js':{toast:(m,err)=>toasts.push([m,!!err])},
  '../services/identity-api.js':{identityApi:{isAdmin:()=>false}},'../services/console-api.js':{consoleApi:{}},'../services/preferences-api.js':{workspaceSettingsApi:{get:async()=>null}},
  '../real/api.js':{segment:v=>encodeURIComponent(v),
   request:async path=>{
    if(path==='/v1/account/workspaces'){if(listStatus)throw refuse(listStatus);return {body:{items:items.map(x=>({...x}))}};}
    const found=items.find(x=>path==='/v1/account/workspaces/'+x.workspaceId);
    if(found)return {body:{...found},etag:`"${found.revision}"`};
    throw new Error('off');},
   change:async(path,opt)=>{calls.push({path,...opt});if(fail[opt.method])throw fail[opt.method];
    if(opt.method==='POST'){const x=item('ws-9',opt.body.name,false);items.push(x);return {body:x,etag:'"1"'};}
    if(opt.method==='PATCH'){const x=items.find(y=>path.endsWith('/'+y.workspaceId));x.name=opt.body.name;x.revision++;return {body:{...x}};}
    if(opt.method==='DELETE'){const i=items.findIndex(y=>path.endsWith('/'+y.workspaceId));items.splice(i,1);return {body:null};}
    return {body:{}};}},
 };
 const cache=new Map();
 const load=async name=>{
  if(cache.has(name))return cache.get(name);
  const synthetic=deps[name];
  const module=synthetic?new vm.SyntheticModule(Object.keys(synthetic),function(){for(const [k,v] of Object.entries(synthetic))this.setExport(k,v);},{context})
   :new vm.SourceTextModule(await readFile(new URL(name,import.meta.url),'utf8'),{context,importModuleDynamically:spec=>load(spec)});
  cache.set(name,module);await module.link(spec=>load(spec));if(module.status!=='evaluated')await module.evaluate();return module;
 };
 const subject=new vm.SourceTextModule(await readFile(new URL('../src/actions/account-demo.js',import.meta.url),'utf8'),{context,importModuleDynamically:spec=>load(spec)});
 await subject.link(spec=>load(spec));await subject.evaluate();
 S.ui.accountDemo={...newAccountDemoState(),workspace:{id:'ws-1',name:'Main',url:'http://x/'},account:{accountId:'a',roles}};
 const go=async view=>{subject.namespace.ACA.acNavigate({dataset:{value:view}});for(let i=0;i<5;i++)await tick();};
 return {ACA:subject.namespace.ACA,workspaceError:subject.namespace.workspaceError,toasts,calls,menu,switched,opened,fields,items,go,u:()=>S.ui.accountDemo,html:()=>renderAccountDemo(S.ui.accountDemo),painted:()=>painted};
}
const field=value=>({value,checked:false});
const settle=async()=>{for(let i=0;i<5;i++)await tick();};

test('W01 lists the real workspaces: name, status, created in and member; Open member only',async()=>{
 const {go,html}=await setup();await go('W01');
 const page=html();
 for(const v of ['Main','Sales','Active','Nov 1, 2026'])assert.ok(page.includes(v),v);
 assert.ok(page.includes('>Member<'));
 assert.ok(/data-a="acWsOpen" data-value="ws-1"[^>]*>Open/.test(page));
 assert.ok(/data-a="acWsOpen" data-value="ws-2"[^>]*>Assign me as admin/.test(page));
});

test('Open member exchange workspace; from whom non-member assigns admin and then opens',async()=>{
 const {go,ACA,calls,switched,opened,u}=await setup();await go('W01');
 await ACA.acWsOpen({dataset:{value:'ws-1'}});
 assert.equal(opened.length,1);assert.equal(switched.length,0);// already active workspace: only opens tab
 await ACA.acWsOpen({dataset:{value:'ws-2'}});
 assert.equal(calls[0].method,'PUT');assert.equal(calls[0].path,'/v1/account/workspaces/ws-2/admins/sub-1');
 assert.equal(JSON.stringify(switched),'["ws-2"]');assert.equal(u().ws.items[1].member,true);
});

test('who is not Account admin sees everything for reading, with the reason',async()=>{
 const {go,ACA,calls,html,u}=await setup({roles:[]});await go('W01');
 const page=html();
 assert.ok(/<button[^>]*disabled title="Only an account admin[^"]*"[^>]*>Create workspace<\/button>/.test(page));
 assert.ok(/<button[^>]*disabled[^>]*>Assign me as admin<\/button>/.test(page));
 assert.ok(page.includes(T.wsReadOnly));
 await ACA.acWsOpen({dataset:{value:'ws-2'}});u().modal='W02';await ACA.acWsCreate();
 assert.equal(calls.length,0);
 await go('W03');
 for(const label of ['Rename','Delete'])assert.ok(new RegExp(`<button[^>]*disabled[^>]*>${label}</button>`).test(html()),label);
});

test('account list refused with 403: shows session workspaces, read only',async()=>{
 const {go,html}=await setup({listStatus:403});await go('W01');
 assert.ok(html().includes(T.wsFallback));assert.ok(html().includes('Main'));assert.ok(!html().includes('Sales'));
});

test('create sends only the name, goes to detail and offers Assign me as admin',async()=>{
 const {go,ACA,calls,fields,u,html,painted,menu}=await setup();await go('W01');
 ACA.acForm({dataset:{value:'W02'}});
 const form=html();
 assert.ok(form.includes(T.wsFormNote)&&!form.includes(T.naWorkspaceCloud),'The warning can\'t seem to create is not worth here');
 assert.ok(/<select[^>]*disabled[^>]*>/.test(form)&&/<input type="radio"[^>]*disabled/.test(form));
 fields.name=field('  Finance ');await ACA.acWsCreate();await settle();
 assert.equal(JSON.stringify(calls[0].body),'{"name":"Finance"}');assert.equal(calls[0].path,'/v1/account/workspaces');assert.equal(calls[0].method,'POST');
 assert.equal(u().view,'W03');assert.equal(u().modal,null);
 const page=html();assert.ok(page.includes('Finance')&&page.includes(T.wsCreated));
 assert.ok(/data-a="acWsAssign" data-value="ws-9"/.test(page));
 await ACA.acWsAssign({dataset:{value:'ws-9'}});
 assert.equal(calls[1].path,'/v1/account/workspaces/ws-9/admins/sub-1');assert.ok(/data-a="acWsOpen" data-value="ws-9"/.test(html()));
 assert.ok(painted().includes('data-a="acWsOpen"')&&!painted().includes(T.wsCreated),'warning that the person is not admin yet exits screen');
 assert.equal(JSON.stringify(menu),'[["+","ws-9","Finance"]]');
});

test('create with error: duplicate, limit and 403 show the right phrase',async()=>{
 for(const [error,expected,readOnly] of [[refuse(409,'workspace_name_taken'),T.wsDuplicate],[refuse(422,'workspace_limit'),T.wsLimit],[refuse(409,'workspace_limit_reached'),T.wsLimit],[refuse(403),T.wsReadOnly,true]]){
  const {go,ACA,fields,u}=await setup({fail:{POST:error}});await go('W01');
  ACA.acForm({dataset:{value:'W02'}});fields.name=field('Dup');await ACA.acWsCreate();await settle();
  assert.equal(u().modal,'W02');assert.equal(u().modalError,expected);assert.equal(!!u().ws.readOnly,!!readOnly);
 }
 const {go,ACA,fields,calls,u}=await setup();await go('W01');ACA.acForm({dataset:{value:'W02'}});fields.name=field('  ');await ACA.acWsCreate();
 assert.equal(u().modalError,T.wsNameEmpty);assert.equal(calls.length,0);
});

test('rename PATCH with If-Match; in conflict reloads and warns',async()=>{
 const {go,ACA,calls,fields,items,u,toasts,menu}=await setup();await go('W03');
 ACA.acForm({dataset:{value:'WR'}});fields.name=field('Main HQ');await ACA.acWsRename();await settle();
 assert.equal(calls[0].method,'PATCH');assert.equal(calls[0].path,'/v1/account/workspaces/ws-1');assert.equal(JSON.stringify(calls[0].body),'{"name":"Main HQ"}');assert.equal(calls[0].etag,'"3"');
 assert.equal(u().modal,null);assert.ok(toasts.some(([m])=>m===T.wsRenamed));assert.equal(u().ws.items[0].name,'Main HQ');assert.equal(JSON.stringify(menu),'[["+","ws-1","Main HQ"]]');
 // old revision: server is already in revision 9
 const second=await setup({fail:{PATCH:refuse(409,'revision_conflict')}});await second.go('W03');
 second.items[0].revision=9;second.ACA.acForm({dataset:{value:'WR'}});second.fields.name=field('Other');await second.ACA.acWsRename();await settle();
 assert.equal(second.u().modalError,T.wsChanged);assert.equal(second.u().ws.items[0].etag,'"9"');
});

test('delete asks for name and translates every 409; missing route (404/405) does not break',async()=>{
 const notEmpty=(...tables)=>refuse(409,'workspace_not_empty',tables.map(field=>({field,reason:'has_rows'})));
 const cases=[
  [refuse(409,'workspace_default'),T.wsDeleteDefault],
  [refuse(409,'workspace_last'),T.wsDeleteLast],
  [notEmpty('dados.catalogs','dados.schemas','fundacao.assets','nova.tabela'),'This workspace still has content: catalogs, tables and connections, files and folders, other content. Only an empty workspace can be deleted.'],
  [notEmpty('dados.results','fundacao.artifacts','fundacao.compute_processes','fundacao.runs'),T.wsDeleteUsed],
  [notEmpty('fundacao.runs','fundacao.compute_pools'),T.wsDeleteUsedWith.replace('{items}','compute')],
  [notEmpty(),'This workspace still has content: other content. Only an empty workspace can be deleted.'],
  [refuse(409,'revision_conflict'),T.wsChanged],
  [refuse(404),T.wsDeleteMissing],[refuse(405),T.wsDeleteMissing],[refuse(403),T.wsReadOnly],
 ];
 for(const [error,expected] of cases){
  const {go,ACA,fields,calls,u,html}=await setup({fail:{DELETE:error}});await go('W03');
  ACA.acForm({dataset:{value:'WX'}});assert.ok(html().includes('name="confirm"'));
  fields.confirm=field('wrong');await ACA.acWsDelete();assert.equal(calls.length,0);assert.equal(u().modalError,T.wsDeleteMismatch);
  fields.confirm=field('Main');await ACA.acWsDelete();await settle();
  assert.equal(calls[0].method,'DELETE');assert.equal(calls[0].etag,'"3"');
  assert.equal(u().modalError,expected);assert.equal(u().modal,'WX');
 }
});

test('successfully delete back to list and warn',async()=>{
 const {go,ACA,fields,u,toasts,items,menu}=await setup();await go('W03');
 ACA.acForm({dataset:{value:'WX'}});fields.confirm=field('Main');await ACA.acWsDelete();await settle();
 assert.equal(u().view,'W01');assert.equal(u().modal,null);assert.ok(toasts.some(([m])=>m===T.wsDeleted));assert.equal(items.length,1);assert.equal(JSON.stringify(menu),'[["-","ws-1"]]');
});

test('selector: enter, rename and exit are worth without reloading the page',async()=>{
 const {sessionInfo}=await import('../src/core/session-info.js'),{otherWorkspacesHtml}=await import('../src/shell/workspace-switcher.js');
 sessionInfo.set({email:'a@example.invalid',principal:{workspaceId:'ws-1',subjectId:'s',tenantId:'t'},workspaceName:'Main',workspaces:[{workspaceId:'ws-1',name:'Main'}]});
 const menu=()=>otherWorkspacesHtml(sessionInfo.workspaces(),'ws-1');assert.equal(menu(),'');
 sessionInfo.rememberWorkspace({workspaceId:'ws-9',name:'Finance'});assert.ok(menu().includes('Finance'));
 sessionInfo.rememberWorkspace({workspaceId:'ws-9',name:'Finance BR'});assert.ok(menu().includes('Finance BR'));assert.equal(sessionInfo.workspaces().length,2);
 sessionInfo.rememberWorkspace({workspaceId:'ws-1',name:'HQ'});assert.equal(sessionInfo.workspaceLabel(),'HQ');
 sessionInfo.forgetWorkspace('ws-9');assert.equal(menu(),'');
});
