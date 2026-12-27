// DAT-248 (Feature enablement): Switches come from the server, only Account admin turns on, and the server refusal appears.
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText} from '../src/components/account-demo-strings.js';

async function setup(workspace,{fail=null,roles=['account_admin']}={}){
 const calls=[];
 const features={revision:0,etag:'"0"',items:[['personal_compute',false],['web_terminal',false],['admin_protection',false],['partner_ai',false],['predictive_optimization',false],['volume_download',true],['tess',true]].map(([key,on])=>({key,enabled:on,available:on,reason:on?null:'Not available in this installation'}))};
 const S={ui:{route:'home',overlay:{type:'accountDemo'}}},toasts=[],written=[];
 const context=vm.createContext({console,location:{origin:'http://x',hash:'',pathname:'/'},history:{pushState(){},replaceState(){}},window:{addEventListener(){},open(){}},document:{querySelector:()=>null,addEventListener(){}},navigator:{clipboard:{writeText:async v=>{written.push(v);}}},setTimeout,clearTimeout,Promise});
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'a@example.invalid',subjectId:'s',workspaceId:'ws-1'}),workspaceLabel:()=>'W',isAdmin:()=>true}},'../core/utils.js':{focus(){}},'../shell/render.js':{render(){},renderOverlay(){}},
  '../overlays/layer.js':{openOverlay(){},closeOverlay:()=>null},'../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},
  '../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
  '../real/api.js':{request:async()=>{throw new Error('off');}},'../services/console-api.js':{consoleApi:{}},'../services/account-features-api.js':{accountFeatures:{get:async()=>features,set:async(key,enabled,etag)=>{calls.push([key,enabled,etag]);if(fail)throw fail;return {...features,revision:1,etag:'"1"',items:features.items.map(i=>i.key===key?{...i,enabled}:i)};}}},
  '../services/tess-status.js':{tessStatus:{refresh:async()=>'on'}},'../ui/toast.js':{toast:m=>toasts.push(m)},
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
 S.ui.accountDemo.account={accountId:'a',roles};
 return {features,calls,ACA:subject.namespace.ACA,ACI:subject.namespace.ACI,toasts,written,u:()=>S.ui.accountDemo};
}


const tag=(html,label)=>new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html)?.[0]||'';
const ready=async opts=>{const s=await setup({id:'ws-1',name:'W'},opts);Object.assign(s.u(),{view:'T05',features:s.features});return s;};

test('T05: features that exist have active switch; those that do not exist are disabled with note',async()=>{
 const {u}=await ready();const html=renderAccountDemo(u());
 for(const label of ['Tess','Download files from Catalog Volumes using the UI']){const b=tag(html,label);assert.ok(b.includes('data-a="acFeature"')&&!b.includes('disabled'),label);}
 for(const label of ['Personal Compute','Web Terminal','Predictive Optimization']){const b=tag(html,label);assert.ok(b.includes('disabled')&&!b.includes('data-a='),label);}
 assert.equal((html.match(/data-feature-unavailable/g)||[]).length,3);
 assert.doesNotMatch(html,/No Isolation Shared|partner-powered AI/i);
 assert.ok(html.includes('Not available in this installation'));
});

test('T05: Who isn\'t Account admin sees everything disabled',async()=>{
 const {u}=await ready({roles:[]});const html=renderAccountDemo(u());
 assert.ok(tag(html,'Tess').includes('disabled'));assert.ok(!html.includes('data-a="acFeature"'));
});

test('acFeature records with revision (If-Match) and updates the switch',async()=>{
 const {ACA,calls,u}=await ready();
 await ACA.acFeature({dataset:{value:'tess'}});
 assert.deepEqual(calls,[['tess',false,'"0"']]);
 assert.ok(!/aria-checked="true"[^>]*aria-label="Tess"/.test(renderAccountDemo(u())));
 assert.equal(u().features.revision,1);
});

test('server refusal appears on screen and the missing resource does not call the server',async()=>{
 const {ACA,calls,u}=await ready({fail:Object.assign(new Error('x'),{status:403,serverMessage:'Only an account admin can change account features.'})});
 await ACA.acFeature({dataset:{value:'web_terminal'}});assert.equal(calls.length,0);
 await ACA.acFeature({dataset:{value:'tess'}});
 assert.equal(u().error,'Only an account admin can change account features.');
 assert.ok(renderAccountDemo(u()).includes('Only an account admin can change account features.'));
});

test('P01 Previews: Lists only the features in advance, with phase, Documentation and the same feature enablement switch',async()=>{
 const {ACA,ACI,calls,features,u}=await ready();
 for(const item of features.items)item.phase=item.key==='tess'?'beta':item.key==='partner_ai'?'public_preview':null;
 u().view='P01';
 const html=renderAccountDemo(u());
 assert.ok(html.includes('Beta')&&html.includes('Public Preview')&&html.includes('Documentation'));
 assert.ok(!html.includes('Web Terminal')&&!html.includes('Predictive Optimization'));
 assert.ok(tag(html,'Tess').includes('data-a="acFeature"')&&tag(html,'Tess').includes('aria-checked="true"'));
 assert.doesNotMatch(html,/partner-powered AI/i);
 const {profileLocalOverlay}=await import('../src/overlays/profile-local.js');
 const workspacePreviews=profileLocalOverlay({type:'profileLocalPreviews',previews:{status:'ready',items:features.items}});
 assert.match(workspacePreviews,/data-preview-state="tess"/);
 assert.doesNotMatch(workspacePreviews,/partner_ai|partner-powered AI/i);
 await ACA.acFeature({dataset:{value:'tess'}});
 assert.deepEqual(calls,[['tess',false,'"0"']]);
 assert.ok(tag(renderAccountDemo(u()),'Tess').includes('aria-checked="false"'));
 ACI.acPhase({value:'public_preview'});
 assert.ok(!renderAccountDemo(u()).includes('aria-label="Tess"'));
});

test('P01 Previews: no previous resource, clear empty state',async()=>{
 const {u,features}=await ready();features.items.forEach(i=>{i.phase=null;});u().view='P01';
 assert.ok(renderAccountDemo(u()).includes('No previews available'));
});
