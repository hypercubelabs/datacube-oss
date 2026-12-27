// DAT-248 (ACC-21, local part): Copy takes Workspace ID and URL to clipboard; More details shows only fields with source.
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText} from '../src/components/account-demo-strings.js';

async function setup(workspace){
 const S={ui:{route:'home',overlay:{type:'accountDemo'}}},toasts=[],written=[];
 const context=vm.createContext({console,location:{origin:'http://x',hash:'',pathname:'/'},history:{pushState(){},replaceState(){}},window:{addEventListener(){},open(){}},document:{querySelector:()=>null,addEventListener(){}},navigator:{clipboard:{writeText:async v=>{written.push(v);}}},setTimeout,clearTimeout,Promise});
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'a@example.invalid',subjectId:'s',workspaceId:'ws-1'}),workspaceLabel:()=>'W',isAdmin:()=>true}},'../core/utils.js':{focus(){}},'../shell/render.js':{render(){},renderOverlay(){}},
  '../overlays/layer.js':{openOverlay(){},closeOverlay:()=>null},'../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},
  '../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
  '../real/api.js':{request:async()=>{throw new Error('off');}},'../services/console-api.js':{consoleApi:{}},'../ui/toast.js':{toast:m=>toasts.push(m)},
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
 S.ui.accountDemo={...newAccountDemoState(),view:'W03',workspace};
 return {ACA:subject.namespace.ACA,toasts,written,u:()=>S.ui.accountDemo};
}

test('Copy saves Workspace ID and URL and warns with toast',async()=>{
 const {ACA,toasts,written,u}=await setup({id:'ws-1',name:'W',url:'http://x/'});
 assert.ok(renderAccountDemo(u()).includes('data-a="acWorkspaceCopy"'));
 await ACA.acWorkspaceCopy();
 assert.deepEqual(written,['Workspace ID: ws-1\nURL: http://x/']);assert.deepEqual(toasts,['acc.copied']);
});

test('More details shows only fields with font and Edit is still disabled with hint',async()=>{
 const {ACA,u}=await setup({id:'ws-1',name:'W',url:'http://x/',install:{installedAt:'2026-10-01T10:00:00Z',state:'ready',storage:{catalog:'main'}}});
 const page=renderAccountDemo(u());
 assert.ok(page.includes('data-a="acWorkspaceDetails"'));
 assert.ok(/disabled title="Not applicable to this installation: compute, networking and storage are those of the Datacube server."[^>]*aria-label="Edit/.test(page));
 ACA.acWorkspaceDetails({dataset:{}});
 const all=renderAccountDemo(u()),html=all.slice(all.indexOf('data-ac-dialog'));
 for(const v of ['Workspace details','Workspace ID','ws-1','http://x/','Local installation','Created','Metastore','main'])assert.ok(html.includes(v),v);
 assert.ok(!html.includes('Account ID'),'without accountId, the field does not appear');
 const bare=await setup({name:'W'});bare.ACA.acWorkspaceDetails({dataset:{}});
 const out=renderAccountDemo(bare.u()),empty=out.slice(out.indexOf('data-ac-dialog'));
 assert.ok(!empty.includes('Created')&&!empty.includes('Metastore')&&!empty.includes('Workspace ID'));
});
