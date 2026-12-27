// DAT-248 (ACC-02): Admin & Sharing of the metastore alloy GET/PATCH /v1/metastore (If-Match, confirmation when connecting OpenSharing, 403 read only).
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText} from '../src/components/account-demo-strings.js';

const ms=()=>({owner:{kind:'human',id:'ana'},admins:[{kind:'human',id:'ana'}],externalSharingEnabled:false,recipientTokenLifetimeSeconds:3600,revision:3});
async function setup(workspace,{fail,fresh}={}){
 const S={ui:{route:'home',overlay:{type:'accountDemo'}}},toasts=[],written=[],calls=[];
 const context=vm.createContext({console,location:{origin:'http://x',hash:'',pathname:'/'},history:{pushState(){},replaceState(){}},window:{addEventListener(){},open(){}},document:{querySelector:()=>null,addEventListener(){}},navigator:{clipboard:{writeText:async v=>{written.push(v);}}},setTimeout,clearTimeout,Promise});
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'a@example.invalid',subjectId:'s',workspaceId:'ws-1'}),workspaceLabel:()=>'W',isAdmin:()=>true}},'../core/utils.js':{focus(){}},'../shell/render.js':{render(){},renderOverlay(){}},
  '../overlays/layer.js':{openOverlay(){},closeOverlay:()=>null},'../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},
  '../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
  '../real/api.js':{request:async()=>{throw new Error('off');},change:async(path,opt)=>{calls.push({path,...opt});if(fail)throw Object.assign(new Error('x'),{status:fail});return {body:{...ms(),...opt.body,revision:4},etag:'"4"'};}},'../services/metastore-api.js':{metastoreApi:{get:async()=>({...ms(),revision:5,etag:'"5"'})},metastoreError:e=>e.message},'../services/console-api.js':{consoleApi:{}},'../ui/toast.js':{toast:m=>toasts.push(m)},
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
 S.ui.accountDemo={...newAccountDemoState(),view:'C02',workspace,users:[{id:'ana',displayName:'Ana'},{id:'bia',displayName:'Bia'}],groups:[],principals:[],ms:{item:{...ms(),etag:'"3"'}}};
 return {ACA:subject.namespace.ACA,toasts,calls,u:()=>S.ui.accountDemo};
}


const WS={id:'ws-1',name:'W',url:'http://x/',install:{storage:{catalog:'main',root:'s3://datacube',provider:'local'}}};
const html=u=>renderAccountDemo(u);

test('Panel shows owner, admins, deadline, read-only storage and auto-assign off with hint',async()=>{
 const {u}=await setup(WS),page=html(u());
 for(const v of ['Ana','data-a="acMsOwner"','data-a="acMsSharing"','value="3600"','Only one metastore in this installation','Storage belongs to the installation'])assert.ok(page.includes(v),v);
 assert.ok(/<input type="checkbox" disabled title="Only one metastore/.test(page));
});

test('Connect OpenSharing asks for confirmation and only then does PATCH with If-Match',async()=>{
 const {ACA,calls,u}=await setup(WS);
 ACA.acMsSharing();
 assert.equal(calls.length,0);assert.ok(html(u()).includes('Turn on OpenSharing'));assert.ok(html(u()).includes('outside your organization'));
 await ACA.acMsSharingConfirm();
 assert.equal(calls.length,1);assert.equal(calls[0].path,'/v1/metastore');assert.equal(calls[0].method,'PATCH');assert.equal(calls[0].etag,'"3"');assert.equal(JSON.stringify(calls[0].body),JSON.stringify({externalSharingEnabled:true}));
 assert.equal(u().ms.item.externalSharingEnabled,true);assert.equal(u().ms.item.etag,'"4"');assert.equal(u().modal,null);
 await ACA.acMsSharing();assert.equal(calls.length,2);assert.equal(JSON.stringify(calls[1].body),JSON.stringify({externalSharingEnabled:false}));
});

test('Token time limits validate the contract before sending',async()=>{
 const {ACA,calls,u}=await setup(WS);
 for(const bad of ['0','31536001','1.5','abc','']){u().msLifetime=bad;await ACA.acMsLifetimeSave();assert.equal(calls.length,0,bad);assert.ok(html(u()).includes('whole number of seconds'));}
 u().msLifetime='7200';await ACA.acMsLifetimeSave();assert.equal(JSON.stringify(calls[0].body),JSON.stringify({recipientTokenLifetimeSeconds:7200}));
});

test('Switch owner sends the main chosen',async()=>{
 const {ACA,calls,u}=await setup(WS);
 ACA.acMsOwner();assert.ok(html(u()).includes('Change metastore owner'));
 u().msOwnerPick='human:bia';await ACA.acMsOwnerSave();
 assert.equal(JSON.stringify(calls[0].body),JSON.stringify({owner:{kind:'human',id:'bia'}}));
});

test('403 turns read-only with warning; 409 recharges and warns',async()=>{
 const forbidden=await setup(WS,{fail:403});
 forbidden.ACA.acMsSharing();await forbidden.ACA.acMsSharingConfirm();
 const page=html(forbidden.u());assert.ok(page.includes('Only a metastore admin can change these settings'));assert.ok(!page.includes('data-a="acMsSharing"')&&!page.includes('data-a="acMsOwner"'));
 const stale=await setup(WS,{fail:409});
 stale.ACA.acMsSharing();await stale.ACA.acMsSharingConfirm();
 assert.equal(stale.u().ms.item.etag,'"5"');assert.ok(html(stale.u()).includes('changed since you opened it'));
});
