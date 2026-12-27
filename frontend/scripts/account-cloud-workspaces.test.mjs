// DAT-248 (ACC-07, ACC-21): Cloud resources connects /v1/storage-credentials and /v1/external-locations; the workspace label records in /v1/workspace-settings and the Actions menu opens and copies.
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const same=(a,b,m)=>assert.equal(JSON.stringify(a),JSON.stringify(b),m);
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText} from '../src/components/account-demo-strings.js';

const cred={name:'landing_role',purpose:'storage',type:'aws_iam_role',roleArn:'arn:aws:iam::123456789012:role/landing',comment:null,readOnly:false,usedBy:1,createdAt:'2026-11-01T10:00:00Z',revision:2};
const loc={name:'archive',url:'s3://archive-bucket/raw',credential:'landing_role',comment:null,readOnly:false,createdAt:'2026-11-01T11:00:00Z',revision:5};
const tick=()=>new Promise(r=>setImmediate(r));

async function setup({admin=true,metaAdmin=false,fail={}}={}){
 const S={ui:{route:'home',overlay:{type:'accountDemo'}}},toasts=[],written=[],calls=[],saves=[],opened=[],fields={};
 const context=vm.createContext({console,CSS:{escape:v=>String(v)},location:{origin:'http://x',hash:'',pathname:'/'},history:{pushState(){},replaceState(){}},window:{addEventListener(){},open:(...a)=>opened.push(a)},
  document:{querySelector:sel=>{const m=/\[name="(\w+)"\]/.exec(sel);return m&&Object.hasOwn(fields,m[1])?fields[m[1]]:null;},addEventListener(){}},navigator:{clipboard:{writeText:async v=>{written.push(v);}}},Promise});
 const lists={credentials:[cred],locations:[loc]};
 const refuse=(status,details=[])=>Object.assign(new Error('x'),{status,details,serverMessage:'server says no'});
 const settings={name:'W',label:null,etag:'"7"'};
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'a@example.invalid',subjectId:'s',workspaceId:'ws-1'}),workspaceLabel:()=>'W',isAdmin:()=>admin}},'../core/utils.js':{focus(){}},
  '../shell/render.js':{render(){},renderOverlay(){}},'../overlays/layer.js':{openOverlay(){},closeOverlay:()=>null},
  '../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},'../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
  '../ui/toast.js':{toast:(m,err)=>toasts.push([m,!!err])},
  '../services/identity-api.js':{identityApi:{isAdmin:()=>admin}},'../services/console-api.js':{consoleApi:{principals:async()=>[]}},
  '../services/preferences-api.js':{workspaceSettingsApi:{get:async()=>({...settings}),save:async(cur,patch)=>{saves.push(patch);if(fail.label)throw refuse(fail.label);return {...cur,...patch,etag:'"8"'};}}},
  '../real/api.js':{segment:v=>encodeURIComponent(v),
   request:async path=>{
    if(path.startsWith('/v1/storage-credentials'))return {body:{items:lists.credentials,nextCursor:null}};
    if(path.startsWith('/v1/external-locations'))return {body:{items:lists.locations,nextCursor:null}};
    if(path==='/v1/metastore')return {body:{owner:{kind:'group',id:'admin'},admins:metaAdmin?[{kind:'human',id:'s'}]:[]}};
    throw new Error('off');},
   change:async(path,opt)=>{calls.push({path,...opt});if(fail[opt.method])throw refuse(fail[opt.method],fail.details||[]);
    if(opt.method==='DELETE'){const key=path.startsWith('/v1/storage-credentials')?'credentials':'locations';lists[key]=lists[key].filter(x=>!path.endsWith('/'+x.name));}
    return {body:{},etag:'"1"'};}},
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
 S.ui.accountDemo={...newAccountDemoState(),workspace:{id:'ws-1',name:'W',url:'http://x/'},settings:admin?settings:null};
 const go=async view=>{subject.namespace.ACA.acNavigate({dataset:{value:view}});await tick();await tick();};
 return {ACA:subject.namespace.ACA,toasts,calls,saves,opened,written,fields,go,u:()=>S.ui.accountDemo};
}
const html=u=>renderAccountDemo(u);
const field=value=>({value,checked:false});

test('R01 and R03 list from server and admin sees Add',async()=>{
 const {u,go}=await setup();
 await go('R01');
 let page=html(u());
 for(const v of ['landing_role','arn:aws:iam::123456789012:role/landing','AWS IAM role','Add credential configuration'])assert.ok(page.includes(v),v);
 await go('R03');
 page=html(u());
 for(const v of ['archive','s3://archive-bucket/raw','landing_role','Add storage configuration'])assert.ok(page.includes(v),v);
});

test('Without permission the list is read only: without Add and without creating or deleting',async()=>{
 const {u,go,ACA,calls}=await setup({admin:false});
 await go('R01');
 const page=html(u());
 assert.ok(page.includes('landing_role'));assert.ok(page.includes('shown read-only'));assert.ok(!page.includes('Add credential configuration'));
 u().modal='R02';await ACA.acCloudCreate();ACA.acCloudOpen({dataset:{value:'landing_role'}});
 assert.ok(!html(u()).includes('data-a="acCloudDelete"'));
 ACA.acCloudDelete();await ACA.acCloudDeleteConfirm();
 assert.equal(calls.length,0);
});

test('Metastore Admin without being workspace admin also edits',async()=>{
 const {u,go}=await setup({admin:false,metaAdmin:true});
 await go('R01');
 assert.ok(html(u()).includes('Add credential configuration'));
});

test('Create credentials sends the body of the contract, warns and recharges',async()=>{
 const {u,go,ACA,calls,fields,toasts}=await setup();
 await go('R01');
 ACA.acForm({dataset:{value:'R02'}});
 assert.ok(html(u()).includes('name="roleArn"'));
 Object.assign(fields,{name:field('new_role'),roleArn:field('arn:aws:iam::123456789012:role/new'),comment:field('  '),readOnly:{checked:true}});
 await ACA.acCloudCreate();
 assert.equal(calls[0].path,'/v1/storage-credentials');assert.equal(calls[0].method,'POST');
 same(calls[0].body,{name:'new_role',purpose:'storage',type:'aws_iam_role',roleArn:'arn:aws:iam::123456789012:role/new',comment:null,readOnly:true});
 assert.equal(u().modal,null);same(toasts.at(-1),['Saved',false]);
});

test('Create storage configuration chooses the list credential',async()=>{
 const {u,go,ACA,calls,fields}=await setup();
 await go('R03');
 ACA.acForm({dataset:{value:'R04'}});
 assert.ok(html(u()).includes('<option value="landing_role">'));
 Object.assign(fields,{name:field('raw'),url:field('s3://bucket-x/raw'),credential:field('landing_role'),comment:field('Raw files'),readOnly:{checked:false}});
 await ACA.acCloudCreate();
 assert.equal(calls[0].path,'/v1/external-locations');
 same(calls[0].body,{name:'raw',url:'s3://bucket-x/raw',credential:'landing_role',comment:'Raw files',readOnly:false});
});

test('Server error appears in the dialog and dialogue remains open',async()=>{
 const dup=await setup({fail:{POST:409}});
 await dup.go('R01');dup.ACA.acForm({dataset:{value:'R02'}});Object.assign(dup.fields,{name:field('landing_role'),roleArn:field('arn:aws:iam::123456789012:role/x'),comment:field(''),readOnly:{checked:false}});
 await dup.ACA.acCloudCreate();
 assert.equal(dup.u().modal,'R02');assert.ok(html(dup.u()).includes('already exists'));
 const bad=await setup({fail:{POST:400,details:[{field:'url',reason:'format'}]}});
 await bad.go('R03');bad.ACA.acForm({dataset:{value:'R04'}});Object.assign(bad.fields,{name:field('x'),url:field('https://x'),credential:field('landing_role'),comment:field(''),readOnly:{checked:false}});
 await bad.ACA.acCloudCreate();
 const page=html(bad.u());
 assert.ok(page.includes('Use an s3:// URL'));assert.ok(page.includes('value="https://x"'));assert.ok(page.includes('value="x"'));
 const denied=await setup({fail:{POST:403}});
 await denied.go('R01');denied.ACA.acForm({dataset:{value:'R02'}});Object.assign(denied.fields,{name:field('x'),roleArn:field('y'),comment:field(''),readOnly:{checked:false}});
 await denied.ACA.acCloudCreate();
 denied.ACA.acFormCancel();
 assert.ok(!html(denied.u()).includes('Add credential configuration'));assert.ok(html(denied.u()).includes('shown read-only'));
});

test('Details and delete request confirmation and send If-Match of the review',async()=>{
 const {u,go,ACA,calls}=await setup();
 await go('R03');
 ACA.acCloudOpen({dataset:{value:'archive'}});
 let page=html(u());assert.ok(page.includes('Storage configuration'));assert.ok(page.includes('s3://archive-bucket/raw'));
 ACA.acCloudDelete();
 assert.equal(calls.length,0);assert.ok(html(u()).includes('Delete archive?'));
 await ACA.acCloudDeleteConfirm();
 assert.equal(calls[0].path,'/v1/external-locations/archive');assert.equal(calls[0].method,'DELETE');assert.equal(calls[0].etag,'"5"');
 assert.equal(u().modal,null);assert.ok(!html(u()).includes('s3://archive-bucket/raw'));
});

test('Credential in use: 409 explains and the credentials stay',async()=>{
 const {u,go,ACA}=await setup({fail:{DELETE:409}});
 await go('R01');
 ACA.acCloudOpen({dataset:{value:'landing_role'}});ACA.acCloudDelete();await ACA.acCloudDeleteConfirm();
 assert.equal(u().modal,'RX');assert.ok(html(u()).includes('used by a storage configuration'));
});

test('Workspace label saves label and removes',async()=>{
 const {u,ACA,saves,fields,go,toasts}=await setup();
 await go('W03');
 assert.ok(html(u()).includes('data-a="acForm" data-value="WL"'));
 ACA.acForm({dataset:{value:'WL'}});
 assert.ok(html(u()).includes('name="labelText"'));
 Object.assign(fields,{labelText:field(' Staging '),labelColor:field('teal')});
 await ACA.acWorkspaceLabelSave();
 same(saves[0],{label:{text:'Staging',color:'teal'}});
 assert.equal(u().modal,null);assert.ok(html(u()).includes('Staging'));same(toasts.at(-1),['Workspace label saved',false]);
 ACA.acForm({dataset:{value:'WL'}});await ACA.acWorkspaceLabelRemove();
 same(saves[1],{label:null});assert.ok(html(u()).includes('No label set'));
});

test('Label: Long text is refused before sending; without admin pencil is turned off; server error appears',async()=>{
 const {u,ACA,saves,fields,go}=await setup({fail:{label:403}});
 await go('W03');ACA.acForm({dataset:{value:'WL'}});
 Object.assign(fields,{labelText:field('x'.repeat(41)),labelColor:field('default')});
 await ACA.acWorkspaceLabelSave();
 assert.equal(saves.length,0);assert.ok(html(u()).includes('up to 40 characters.'));
 fields.labelText=field('ok');await ACA.acWorkspaceLabelSave();
 assert.equal(u().modal,'WL');assert.ok(html(u()).includes('alert'));
 const ro=await setup({admin:false});
 await ro.go('W03');
 assert.ok(/<button[^>]*disabled[^>]*aria-label="Edit workspace label"/.test(html(ro.u())));
});

test('Actions: Open and Copy ID/URL work; edit computer, network and storage are turned off',async()=>{
 const {u,ACA,opened,written,go}=await setup();
 await go('W03');
 assert.ok(!html(u()).includes('class="ac-row-menu"'));
 ACA.acWsMenu();
 const page=html(u());
 assert.ok(page.includes('class="ac-row-menu"'));
 for(const v of ['Edit compute','Edit networking','Edit storage'])assert.ok(new RegExp('disabled title="Not applicable to this installation: compute, networking and storage are those of the Datacube server."[^>]*>'+v).test(page),v);
 await ACA.acWorkspaceCopy();
 assert.equal(u().wsMenu,false);assert.ok(written[0].includes('Workspace ID: ws-1')&&written[0].includes('URL: http://x/'));
 ACA.acWsMenu();ACA.acOpenWorkspace();
 assert.equal(opened[0][0],'http://x/#/home');assert.equal(u().wsMenu,false);
});

test('400 with details: values typed stay, error appears in the right field and disappears when reopening',async()=>{
 const t=await setup({fail:{POST:400,details:[{field:'url',message:'URL must start with s3://'}]}});
 await t.go('R03');t.ACA.acForm({dataset:{value:'R04'}});
 Object.assign(t.fields,{name:field('arq'),url:field('https://b/x'),credential:field('landing_role'),comment:field('nota'),readOnly:{checked:true}});
 await t.ACA.acCloudCreate();
 const page=html(t.u());
 assert.equal(t.u().modal,'R04');
 for(const v of ['value="arq"','value="https://b/x"','value="nota"','URL must start with s3://','aria-invalid="true"','Fix the highlighted field'])assert.ok(page.includes(v),v);
 assert.ok(/name="readOnly" checked/.test(page));
 t.ACA.acFormCancel();t.ACA.acForm({dataset:{value:'R04'}});
 assert.ok(!html(t.u()).includes('value="arq"'));
 const c=await setup({fail:{POST:400,details:[{field:'roleArn'}]}});
 await c.go('R01');c.ACA.acForm({dataset:{value:'R02'}});
 Object.assign(c.fields,{name:field('r1'),roleArn:field('bad'),comment:field(''),readOnly:{checked:false}});
 await c.ACA.acCloudCreate();
 assert.ok(html(c.u()).includes('value="r1"')&&html(c.u()).includes('value="bad"')&&html(c.u()).includes('IAM role ARN'));
 // The text of the error is connected to the control (aria-describedby -> paragraph id).
 assert.ok(/name="roleArn"[^>]*aria-describedby="ac-err-roleArn"/.test(html(c.u()))&&html(c.u()).includes('id="ac-err-roleArn"'));
 // Error in the chosen credentials also appears in the select itself.
 const s=await setup({fail:{POST:400,details:[{field:'credential',message:'Credential not found'}]}});
 await s.go('R03');s.ACA.acForm({dataset:{value:'R04'}});
 Object.assign(s.fields,{name:field('arq'),url:field('s3://b/x'),credential:field('landing_role'),comment:field(''),readOnly:{checked:false}});
 await s.ACA.acCloudCreate();
 const sp=html(s.u());
 assert.ok(/name="credential"[^>]*aria-invalid="true"[^>]*aria-describedby="ac-err-credential"/.test(sp),'select marcado');
 assert.ok(sp.includes('id="ac-err-credential"')&&sp.includes('Credential not found'),'texto no select');
});

test('Location and credentials details have labels and dates of the item itself',async()=>{
 const t=await setup();
 await t.go('R03');t.ACA.acCloudOpen({dataset:{value:'archive'}});
 let page=html(t.u());
 assert.ok(page.includes('ac-about-dialog'));
 assert.ok(page.includes('<dt>Created</dt><dd>')&&!page.includes('<dt>Created</dt><dd>—'),'created from location');
 assert.ok(page.includes('<dt>Updated</dt>'));
 await t.go('R01');t.ACA.acCloudOpen({dataset:{value:'landing_role'}});
 page=html(t.u());
 assert.ok(page.includes('<dt>Created</dt>')&&page.includes('<dt>Updated</dt>'));
});

test('Saved label appears with the chosen class and color',async()=>{
 const {u,ACA,fields,go}=await setup();
 await go('W03');ACA.acForm({dataset:{value:'WL'}});
 Object.assign(fields,{labelText:field('Staging'),labelColor:field('teal')});
 await ACA.acWorkspaceLabelSave();
 assert.ok(/class="ac-title-label workspace-tag" data-color="teal"/.test(html(u())));
});
