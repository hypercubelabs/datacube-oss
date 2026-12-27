import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {renderAccountDemo,newAccountDemoState,tokenRows,tokenCsv,PAGE_SIZE} from '../src/components/account-demo.js';
import {accountDemoViews,accountDemoFormTitles,accountDemoText} from '../src/components/account-demo-strings.js';

test('design console does not access network or storage, escape filter and does not show what is not of it',()=>{
 let external=0;
 const fail=()=>{external++;throw Error('external state forbidden');};
 globalThis.fetch=fail;
 Object.defineProperty(globalThis,'localStorage',{configurable:true,get:fail});
 Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get:fail});
 const privateValue='private-tenant-workspace-credential-DO-NOT-RENDER';
 const injection='"><img src=x onerror=alert(1)>';
 try{
  for(const view of Object.keys(accountDemoViews))for(const modal of [null,...Object.keys(accountDemoFormTitles)]){
   const state={...newAccountDemoState(),view,modal,query:injection,principal:{tenantId:privateValue},token:privateValue},before=structuredClone(state);
   const html=renderAccountDemo(state);
   assert.ok(html.includes('data-account-demo'));
   assert.ok(!html.includes(privateValue));assert.ok(!html.includes('<img src=x'));
   assert.ok(!html.includes('data-submit=')&&!html.includes('<form'));
   assert.deepEqual(state,before);
  }
  assert.equal(external,0);
 }finally{delete globalThis.localStorage;delete globalThis.sessionStorage;}
});

test('abrir/navegar/fechar preserves context and draft; shortcuts do not cross the console',async()=>{
 const draft={sql:'select private_data',dirty:true},params={folder:'private-folder'},S={ui:{route:'editor',params,workspace:{draft},overlay:{type:'workspace',opener:'[data-a="workspaceMenu"]'}}},focuses=[],keys=[];
 let visible=true;
 const opened=[];
 const context=vm.createContext({console,location:{origin:'http://127.0.0.1:8480',hash:'',pathname:'/'},history:{replaceState(){},pushState(){}},window:{open:(...args)=>opened.push(args)},document:{querySelector:()=>visible?{}:null,addEventListener:(name,fn)=>{if(name==='keydown')keys.push(fn);}},fetch(){throw Error('network forbidden');}});
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'admin@example.invalid',workspaceId:'w1'}),workspaceLabel:()=>'Teste Workspace'}},'../core/utils.js':{focus:value=>focuses.push(value)},'../shell/render.js':{render(){},renderOverlay(){}},
  '../overlays/layer.js':{openOverlay:type=>{S.ui.overlay={type};},closeOverlay:()=>{const opener=S.ui.overlay.opener;S.ui.overlay=null;return opener;}},
  '../components/account-demo.js':{newAccountDemoState,tokenRows:()=>[],tokenCsv:()=>''},'../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
 };
 const subject=new vm.SourceTextModule(await readFile(new URL('../src/actions/account-demo.js',import.meta.url),'utf8'),{context});
 await subject.link(async name=>{assert.ok(deps[name],name);const values=deps[name],module=new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value]of Object.entries(values))this.setExport(key,value);},{context});await module.link(()=>{});return module;});await subject.evaluate();
 const {openAccountDemo,ACA}=subject.namespace;
 openAccountDemo({});assert.equal(S.ui.overlay.type,'accountDemo');assert.equal(S.ui.accountDemo.workspace.name,'Teste Workspace');
 ACA.acOpenWorkspace();assert.deepEqual(opened,[['http://127.0.0.1:8480/#/home','_blank','noopener']]);assert.equal(S.ui.overlay.type,'accountDemo','open workspace uses another tab and keeps the console');assert.equal(S.ui.overlay.opener,'[data-a="workspaceMenu"]');
 ACA.acNavigate({dataset:{value:'I01'}});assert.equal(S.ui.accountDemo.view,'I01');ACA.acNavigate({dataset:{value:'../settings'}});assert.equal(S.ui.accountDemo.view,'I01');
 ACA.acForm({dataset:{value:'grant-access'}});assert.equal(S.ui.accountDemo.modal,null);
 let stopped=false,prevented=false;keys[0]({key:'s',ctrlKey:true,stopImmediatePropagation(){stopped=true;},preventDefault(){prevented=true;}});assert.ok(stopped&&prevented);
 visible=false;stopped=false;prevented=false;keys[0]({key:'s',ctrlKey:true,stopImmediatePropagation(){stopped=true;},preventDefault(){prevented=true;}});assert.ok(!stopped&&!prevented,'Real gate that removed the demo does not get keyboard capture');
 ACA.acReturn();assert.equal(S.ui.overlay,null);assert.equal(S.ui.accountDemo,null);assert.equal(S.ui.route,'editor');assert.equal(S.ui.params,params);assert.equal(S.ui.workspace.draft,draft);assert.equal(draft.dirty,true);assert.equal(focuses.at(-1),'[data-a="workspaceMenu"]');
});

test('real workspace appears; no session, no example, just "—"',()=>{
 const html=renderAccountDemo({...newAccountDemoState(),workspace:{name:'Teste Workspace',url:'http://127.0.0.1:8480/',email:'person@example.invalid',accountId:'installation'}});
 assert.ok(html.includes('Teste Workspace'));assert.ok(!html.includes('Foundation'));
 assert.ok(html.includes('data-a="acOpenWorkspace"'));
 const detail=renderAccountDemo({...newAccountDemoState(),view:'W03',workspace:{name:'Teste Workspace',url:'http://127.0.0.1:8480/'}});
 assert.ok(detail.includes('http://127.0.0.1:8480/'));assert.ok(detail.includes('data-a="acWorkspaceCopy"'),'Copy Copy ID and Address');
 const none=renderAccountDemo(newAccountDemoState());
 for(const fixture of ['Foundation','example-account','admin@example.invalid','us-west-2','Premium','demonstration','current demo'])assert.ok(!none.includes(fixture),fixture);
 const menu=renderAccountDemo({...newAccountDemoState(),menu:true,workspace:{name:'W',email:'person@example.invalid',accountId:'installation'}});
 assert.ok(menu.includes('data-a="acCopy" data-value="installation"')&&menu.includes('data-a="acLogout"')&&menu.includes('data-a="acFeedback"'));
 assert.ok(menu.includes('>P</button>'),'avatar shows who entered initial');
 assert.ok(!renderAccountDemo({...newAccountDemoState(),menu:true}).includes('data-a="acCopy"'),'no account ID, nothing to copy');
});

test('Help, Learn more and Send feedback work: public documentation and POST /v1/feedback',()=>{
 const base={...newAccountDemoState(),workspace:{name:'W',url:'http://x/'}};
 const users=renderAccountDemo({...base,view:'I01',users:[],groups:[]});
 assert.ok(users.includes('href="https://datacube.hypercubelabs.xyz/docs/operate/users-and-access/" target="_blank" rel="noopener noreferrer"'));
 assert.ok(renderAccountDemo({...base,view:'C01'}).includes('href="https://datacube.hypercubelabs.xyz/docs/features/catalog/"'));
 assert.ok(users.includes('href="https://datacube.hypercubelabs.xyz/docs/" target="_blank"'),'Top Help');
 assert.ok(users.includes('class="ac-feedback" data-a="acFeedback"'));
 const fb=renderAccountDemo({...base,view:'I01',modal:'FB'});
 assert.ok(fb.includes('name="feedback"')&&fb.includes('data-a="acFeedbackSend"')&&fb.includes('Send feedback'));
});

test('User management shows actual users and groups when loaded',()=>{
 const users=[{id:'u1',displayName:'Morgan',email:'morgan@example.invalid',active:true,workspaceAdmin:true,groups:['g1'],etag:'"x"'},{id:'u2',displayName:'<b>Ana</b>',email:null,active:false,workspaceAdmin:false,groups:[],etag:'"y"'}];
 const groups=[{id:'g1',name:'admin',reserved:true,memberCount:1,etag:'"z"'},{id:'g2',name:'Analistas',reserved:false,memberCount:0,etag:'"w"'}];
 const base={...newAccountDemoState(),live:true,users,groups,canManage:true};
 const list=renderAccountDemo({...base,view:'I01'});
 assert.ok(list.includes('Morgan')&&list.includes('&lt;b&gt;Ana&lt;/b&gt;')&&!list.includes('Example administrator'));
 assert.ok(list.includes('data-a="acUser" data-value="u1"'));assert.ok(list.includes('2 total'));
 assert.ok(renderAccountDemo({...base,view:'I01',admins:true}).includes('2 total'),'without the list of account papers the filter does not apply');
 assert.ok(renderAccountDemo({...base,view:'I01',admins:true,accountRoles:{roles:[],items:[{subjectId:'u2',role:'account_admin'}]}}).includes('1 total'),'Only account admins filter by Account admins');
 const group=renderAccountDemo({...base,view:'I07'});assert.ok(group.includes('Analistas')&&!group.includes('account users'));
 const detail=renderAccountDemo({...base,view:'I03',userId:'u1'});assert.ok(detail.includes('morgan@example.invalid')&&detail.includes('admin'));
 const roles=renderAccountDemo({...base,view:'I04',userId:'u1'});assert.ok(roles.includes('data-a="acUserAdmin" data-value="u1"')&&roles.includes('aria-checked="true"'));
 assert.ok(!renderAccountDemo({...base,canManage:false,view:'I04',userId:'u1'}).includes('data-a="acUserAdmin"'));
 const invite=renderAccountDemo({...base,view:'I01',modal:'I02'});assert.ok(invite.includes('name="email"')&&invite.includes('data-a="acInvite"'));
 const done=renderAccountDemo({...base,view:'I01',modal:'I02',invite:{email:'a@example.invalid',url:'http://127.0.0.1:8470/#/register?t=1'}});assert.ok(done.includes('http://127.0.0.1:8470/#/register?t=1'));
 assert.ok(renderAccountDemo({...base,view:'I07',modal:'I08'}).includes('data-a="acGroupCreate"'));
 assert.ok(renderAccountDemo({...base,users:null,groups:null,loading:true,view:'I01'}).includes('Loading'));
});

test('Main Service, Token report, Account settings and Workspaces use real data',()=>{
 const ws={name:'Teste Workspace',url:'http://127.0.0.1:8470/',install:{installedAt:'2026-10-28T13:05:00Z',state:'ready'}};
 const base={...newAccountDemoState(),live:true,canManage:true,workspace:ws,users:[{id:'u1',displayName:'R',active:true,workspaceAdmin:true,groups:[]}],groups:[]};
 const sp=renderAccountDemo({...base,view:'I05',principals:[{id:'sp-1',name:'etl-bot',active:true,etag:'"a"'}]});
 assert.ok(sp.includes('etl-bot')&&sp.includes('sp-1')&&sp.includes('1 total')&&sp.includes('data-value="I06"'));
 assert.ok(renderAccountDemo({...base,view:'I05',modal:'I06'}).includes('data-a="acPrincipalCreate"'));
 const future=new Date(Date.now()+864e5).toISOString();
 const tok=renderAccountDemo({...base,view:'S05',principals:[{id:'sp-1',name:'etl-bot',active:true}],tokens:[{id:'t1',name:'cli',subjectId:'u1',principalName:'morgan@example.invalid',createdAt:'2026-10-30T10:00:00Z',expiresAt:future,scopes:['sql'],revoked:false},{id:'t2',name:'old',subjectId:'sp-1',principalName:'etl-bot',createdAt:'2026-10-01T10:00:00Z',expiresAt:'2026-10-02T10:00:00Z',scopes:['all'],revoked:false}]});
 assert.ok(tok.includes('cli')&&tok.includes('etl-bot')&&tok.includes('2 tokens'));
 assert.match(tok,/<strong>0<\/strong>[\s\S]*<strong>0<\/strong>[\s\S]*<strong>1<\/strong>/,'0 main inactive, 0 non-expired, 1 administrator');
 const acc=renderAccountDemo({...base,view:'T08',settings:{name:'Teste Workspace'}});
 assert.ok(acc.includes('name="accountName"')&&acc.includes('data-a="acAccountNameSave"'));
 const w=renderAccountDemo({...base,view:'W01'});
 assert.ok(w.includes('Oct 28, 2026')&&!w.includes('us-west-2')&&!w.includes('Oct 31, 2026, 10:00 AM'));
 assert.ok(renderAccountDemo({...base,view:'W03'}).includes('Workspace is running.'));
 assert.ok(!w.includes('Serverless only'));
 const off=renderAccountDemo({...base,view:'S05',principals:[{id:'sp-1',name:'etl-bot',active:false}],tokens:[{id:'t2',name:'old',subjectId:'sp-1',principalName:'etl-bot',createdAt:'2026-10-01T10:00:00Z',expiresAt:'2026-12-02T10:00:00Z',scopes:['all']}]});
 assert.match(off,/<strong>1<\/strong>/,'main service token offline counts as inactive');
});

test('Identity provider, language and theme show what the installation has',()=>{
 const base={...newAccountDemoState(),live:true,workspace:{name:'W',url:'http://x/'},prefs:{theme:'dark',locale:'pt-BR'},themes:[{value:'system',label:'System'},{value:'dark',label:'Dark'}],locales:[{value:'en',label:'English'},{value:'pt-BR',label:'Português (Brasil)'}]};
 const idp=renderAccountDemo({...base,view:'S06'});assert.ok(idp.includes('Email and password')&&!idp.includes('Google account')&&!idp.includes('Microsoft Entra ID'));
 const lang=renderAccountDemo({...base,view:'T06'});assert.ok(lang.includes('data-field="locale"')&&lang.includes('<option value="pt-BR" selected>'));
 const pref=renderAccountDemo({...base,view:'T07'});assert.ok(pref.includes('data-field="theme"')&&pref.includes('<option value="dark" selected>'));
 assert.ok(!renderAccountDemo({...newAccountDemoState(),view:'S06'}).includes('Google account'),'no session also no example');
});

test('Usage shows real use per day and cost of Tess only when measured',()=>{
 const days=[{date:'2026-10-31',queries:2,queryMillis:1500,computeHours:0.25,jobRuns:1,tessCalls:0,tessInputTokens:0,tessOutputTokens:0,tessCostUsd:null},{date:'2026-11-01',queries:3,queryMillis:2500,computeHours:1.5,jobRuns:0,tessCalls:2,tessInputTokens:1000,tessOutputTokens:200,tessCostUsd:0.0123}];
 const base={...newAccountDemoState(),live:true,workspace:{name:'W',url:'http://x/'},view:'U01'};
 const html=renderAccountDemo({...base,usage:{from:'2026-10-31',to:'2026-11-01',days}});
 assert.ok(html.includes('data-in="acUsageDays"')&&html.includes('data-in="acUsageMetric"')&&html.includes('<svg'));
 assert.ok(html.includes('$0.0123')&&html.includes('1,200')&&html.includes('1.75 h'));
 assert.ok(html.includes('data-a="acUsageSetup"')&&html.includes('Setup dashboard'),'Setup dashboard ligado (ACC-20)');
 assert.ok(html.includes('data-a="acUsageMode" data-value="legacy"'));
 const legacy=renderAccountDemo({...base,usage:{from:'2026-10-31',to:'2026-11-01',days},usageMode:'legacy'});
 assert.ok(legacy.includes('data-a="acUsageLegacyExport"')&&legacy.includes('data-in="acUsageMeasure"')&&legacy.includes('<td>2026-11-01</td>')&&legacy.includes('<td>Queries</td>'),'Consumption (Legacy): lines per day and measured (ACC-20)');
 assert.ok(!legacy.includes('ac-usage-chart'));
 assert.ok(renderAccountDemo({...base,usage:{from:'2026-10-31',to:'2026-11-01',days},usageSetupBusy:true}).includes('Setting up'));
 const none=renderAccountDemo({...base,usage:{from:'2026-11-01',to:'2026-11-01',days:[days[0]]}});
 assert.match(none,/Tess cost \(USD\)<\/p><strong>—<\/strong>/,'without measured call the cost is — not $0');
});

test('with session, no fixed example left in App connections, Previews and Account settings',()=>{
 const base={...newAccountDemoState(),live:true,workspace:{name:'W',url:'http://x/'}};
 assert.ok(!renderAccountDemo({...base,view:'T02'}).includes('example-client-1'));
 const p=renderAccountDemo({...base,view:'P01'});assert.ok(!p.includes('Example account preview')&&p.includes('No previews available'));
 assert.ok(!renderAccountDemo({...base,view:'T08',settings:{name:'W'}}).includes('value="395"'));
 assert.ok(!renderAccountDemo({...newAccountDemoState(),view:'T02'}).includes('example-client-1'),'no session also no example');
});

test('Budgets: list, detail with accumulated spending and limits, form and confirmation of deletion',()=>{
 const budget={id:'b1',name:'Tess <mês>',thresholds:[{amountUsd:'1.00',emails:['a@example.com']},{amountUsd:'50.00',emails:[]}],month:'2026-11',spentUsd:2.25,measured:true,daily:[{date:'2026-11-01',spentUsd:1.25},{date:'2026-11-02',spentUsd:1}],createdBy:'admin',createdAt:'2026-11-01T12:00:00.000Z',updatedAt:'2026-11-01T12:00:00.000Z',revision:1,etag:'"'+'a'.repeat(64)+'"'};
 const base={...newAccountDemoState(),live:true,canManage:true,workspace:{name:'W',url:'http://x/'},budgets:[budget]};
 const list=renderAccountDemo({...base,view:'U02'});
 assert.ok(list.includes('data-a="acBudgetNew"')&&list.includes('Tess &lt;mês&gt;')&&list.includes('$1.00, $50.00')&&list.includes('$2.25'));
 assert.match(list,/role="tab" data-a="acNavigate" data-value="U02" aria-selected="true"/,'the Budgets tab is on');
 const menu=renderAccountDemo({...base,view:'U02',budgetMenu:'b1'});assert.ok(menu.includes('data-a="acBudgetEdit"')&&menu.includes('data-a="acBudgetDelete"'));
 const detail=renderAccountDemo({...base,view:'U03',budgetId:'b1'});
 assert.ok(detail.includes('Current month spend')&&detail.includes('$47.75')&&detail.includes('class="ac-budget-limit"')&&detail.includes('2026-11-02: $2.25'));
 assert.ok(detail.includes('Passed')&&detail.includes('Not reached')&&detail.includes('No email'));
 const form=renderAccountDemo({...base,view:'U04',budgetDraft:{name:'X',thresholds:[{amountUsd:'1',emails:''},{amountUsd:'2',emails:''},{amountUsd:'3',emails:''},{amountUsd:'4',emails:''}]}});
 assert.ok(form.includes('data-a="acBudgetSave"')&&!form.includes('data-a="acBudgetThresholdAdd"'),'up to four limits');
 assert.ok(renderAccountDemo({...base,view:'U04',budgetDraft:{name:'',thresholds:[{amountUsd:'',emails:''}]}}).includes('data-a="acBudgetThresholdAdd"'));
 const del=renderAccountDemo({...base,view:'U02',modal:'U05',budgetId:'b1'});assert.ok(del.includes('data-a="acBudgetDeleteConfirm"')&&del.includes('Delete the budget Tess &lt;mês&gt;?'));
 assert.ok(!renderAccountDemo({...base,canManage:false,view:'U02'}).includes('data-a="acBudgetNew"'),'who does not administer does not create');
 const fixture=renderAccountDemo({...newAccountDemoState(),view:'U02'});assert.ok(fixture.includes('No budgets')&&!fixture.includes('data-a="acBudgetNew"'));
});

test('Budgets: Whoever created it appears by e-mail and the edit lets you delete',()=>{
 const budget={id:'b1',name:'B',thresholds:[{amountUsd:'1.00',emails:[]}],month:'2026-11',spentUsd:0,measured:false,daily:[],createdBy:'CiRkMGNl',createdAt:'2026-11-01T12:00:00.000Z',updatedAt:'2026-11-01T12:00:00.000Z',revision:1,etag:'"'+'a'.repeat(64)+'"'};
 const base={...newAccountDemoState(),live:true,canManage:true,workspace:{name:'W',url:'http://x/'},budgets:[budget],users:[{id:'CiRkMGNl',email:'morgan@example.com',displayName:'R'}]};
 const list=renderAccountDemo({...base,view:'U02'});assert.ok(list.includes('morgan@example.com')&&!list.includes('>CiRkMGNl<'));
 const form=renderAccountDemo({...base,view:'U04',budgetDraft:{id:'b1',etag:budget.etag,name:'B',thresholds:[{amountUsd:'1',emails:''}]}});
 assert.ok(form.includes('data-a="acBudgetDelete" data-value="b1"'));
});

test('Catalog, App connections and Feature enablement with session: only what the installation has, without example',()=>{
 const install={installedAt:'2026-10-30T10:00:00Z',state:'ready',storage:{catalog:'datacube',root:'s3://datacube/warehouse',region:'us-east-1',provider:'aws'},signInApps:[{clientId:'datacube-web',name:'Datacube'},{clientId:'datacube-cli',name:'Datacube CLI'}]};
 const base={...newAccountDemoState(),workspace:{name:'Teste Workspace',url:'http://127.0.0.1:8470/',install}};
 const list=renderAccountDemo({...base,view:'C01'});
 assert.ok(list.includes('s3://datacube/warehouse')&&list.includes('us-east-1')&&list.includes('data-value="C02"')&&!list.includes('foundation_metastore'));
 assert.ok(!list.includes('data-a="acForm" data-value="C03"'),'create another metastore does not exist');
 const detail=renderAccountDemo({...base,view:'C02',catalogs:['main','vendas']});
 assert.ok(detail.includes('vendas')&&detail.includes('s3://datacube/warehouse')&&detail.includes('Teste Workspace')&&!detail.includes('example-metastore')&&!detail.includes('us-west-2'));
 // Own installation: local storage, without "s3://" or region, not to appear AWS.
 const localInstall={...install,storage:{...install.storage,provider:'local'}};
 const localList=renderAccountDemo({...base,view:'C01',workspace:{...base.workspace,install:localInstall}});
 assert.ok(localList.includes('Local storage (this computer)')&&localList.includes('datacube/warehouse')&&!localList.includes('s3://')&&!localList.includes('us-east-1'));
 const localDetail=renderAccountDemo({...base,view:'C02',catalogs:['main'],workspace:{...base.workspace,install:localInstall}});
 assert.ok(localDetail.includes('Local storage (this computer)')&&!localDetail.includes('s3://')&&!localDetail.includes('us-east-1')&&!localDetail.includes('S3 bucket path'));
 const none=renderAccountDemo({...base,view:'C01',workspace:{...base.workspace,install:{...install,storage:null}}});
 assert.ok(none.includes('No metastores found')&&!none.includes('s3://'));
 const apps=renderAccountDemo({...base,view:'T02'});
 assert.ok(apps.includes('datacube-cli')&&apps.includes('Datacube CLI')&&!apps.includes('example-client'));
 const custom=renderAccountDemo({...base,view:'T03'});
 assert.ok(custom.includes('No app integrations found')&&!custom.includes('data-value="T04"'));
 const features=renderAccountDemo({...base,view:'T05'});
 assert.ok(!features.includes('aria-checked="true"')&&!features.includes('Enforce On'),'nothing connected or state of example');
 assert.ok(!renderAccountDemo({...newAccountDemoState(),view:'T02'}).includes('example-client'),'no session also no example');
});

test('screens that only exist in the cloud are visible, turned off and without example with session',()=>{
 const base={...newAccountDemoState(),live:true,canManage:true,workspace:{name:'Teste Workspace',url:'http://127.0.0.1:8470/',install:{installedAt:'2026-10-30T10:00:00Z',state:'ready'}},users:[{id:'u1',displayName:'R',email:'r@example.invalid',active:true,workspaceAdmin:true,groups:[]},{id:'u2',displayName:'Ana',email:'ana@example.invalid',active:true,workspaceAdmin:false,groups:[]}],groups:[{id:'admin',name:'admin',memberCount:1},{id:'users',name:'users',memberCount:2}]};
 for(const view of ['S03','S04'])assert.ok(renderAccountDemo({...base,view}).includes('Not available in this installation.')&&!renderAccountDemo({...base,view}).includes('current demo'));
 const perms=renderAccountDemo({...base,view:'W04'});
 assert.match(perms,/>admin<\/button><\/td><td>Group<\/td><td><span class="ac-chip">Admin</,'admin group has Admin permission');
 assert.ok(perms.includes('ana@example.invalid')&&perms.includes('users')&&!perms.includes('account users')&&!perms.includes('data-value="W05"'));
 assert.ok(!renderAccountDemo({...base,view:'W06'}).includes('aria-checked="true"'),'Nothing connected in Security and Compliance');
 assert.ok(!renderAccountDemo({...base,view:'T08'}).includes('current demo'),'Subscription & billing without demo text tab');
 assert.ok(!renderAccountDemo({...newAccountDemoState(),view:'W04'}).includes('account users'),'no session also no example');
});

test('Roles: Account admin comes from the server; only Account admin changes; Marketplace admin follows the server; Billing brings the reason',()=>{
 const users=[{id:'u1',displayName:'R',email:'r@example.invalid',active:true,workspaceAdmin:true,groups:[]},{id:'u2',displayName:'Ana',email:'ana@example.invalid',active:true,workspaceAdmin:false,groups:[]}];
 const accountRoles={roles:[{role:'account_admin',assignable:true,reason:null},{role:'marketplace_admin',assignable:false,reason:'The Marketplace is not set up in this installation.'},{role:'billing_admin',assignable:false,reason:'This installation has no budget policies.'}],items:[{subjectId:'u1',role:'account_admin',grantedBy:'installation-cli',grantedAt:'2026-11-02T12:00:00.000Z'}]};
 const base={...newAccountDemoState(),live:true,canManage:true,users,groups:[],view:'I04',account:{accountId:'installation',roles:['account_admin']},accountRoles};
 const admin=renderAccountDemo({...base,userId:'u1'});
 assert.match(admin,/role="switch" aria-checked="true" aria-label="Account admin" data-a="acAccountRole" data-value="u1"/);
 assert.ok(admin.includes('The Marketplace is not set up in this installation.')&&admin.includes('This installation has no budget policies.'));
 assert.match(admin,/aria-label="Marketplace admin" disabled title="The Marketplace is not set up/);
 assert.match(renderAccountDemo({...base,userId:'u2'}),/aria-checked="false" aria-label="Account admin" data-a="acAccountRole" data-value="u2"/);
 // With the role attributable, the switch grants and takes out Marketplace admin, without confusing with Account admin.
 const open={roles:accountRoles.roles.map(r=>r.role==='marketplace_admin'?{...r,assignable:true,reason:null}:r),items:[...accountRoles.items,{subjectId:'u2',role:'marketplace_admin',grantedBy:'u1',grantedAt:'2026-11-02T12:00:00.000Z'}]};
 assert.match(renderAccountDemo({...base,accountRoles:open,userId:'u2'}),/aria-checked="true" aria-label="Marketplace admin" data-a="acMarketplaceRole" data-value="u2"/);
 assert.match(renderAccountDemo({...base,accountRoles:open,userId:'u2'}),/aria-checked="false" aria-label="Account admin"/);
 assert.match(renderAccountDemo({...base,accountRoles:open,userId:'u1'}),/aria-checked="false" aria-label="Marketplace admin" data-a="acMarketplaceRole" data-value="u1"/);
 assert.ok(!renderAccountDemo({...base,accountRoles:open,userId:'u2',account:{accountId:'installation',roles:[]}}).includes('data-a="acMarketplaceRole"'));
 const list=renderAccountDemo({...base,view:'I01'});assert.ok(list.includes('Account admin, Workspace admin'));
 // Who is not Account admin: the server refused the list; the key is turned off with motive.
 const other=renderAccountDemo({...base,userId:'u1',account:{accountId:'installation',roles:[]},accountRoles:null,rolesError:'Only an account admin can manage account roles.'});
 assert.ok(!other.includes('data-a="acAccountRole"')&&other.includes('Only an account admin can manage account roles.'));
 assert.ok(!renderAccountDemo({...base,view:'I01',accountRoles:null}).includes('data-in="acAdminFilter"'),'without the list, the Only account admins filter does not appear');
});

test('Token report: filters, last use, selection, Export in CSV and Revoke with confirmation',()=>{
 const now=Date.parse('2026-11-02T12:00:00Z'),day=864e5,iso=n=>new Date(now+n*day).toISOString();
 const tokens=[
  {id:'t1',name:'cli',subjectId:'u1',subjectKind:'human',createdAt:iso(-2),expiresAt:iso(5),lastUsedAt:iso(-1),scopes:[{family:'dados',access:'read'}],etag:'"a"'},
  {id:'t2',name:'=cmd()',subjectId:'sp-1',subjectKind:'service',createdAt:iso(-40),expiresAt:iso(60),lastUsedAt:null,scopes:[{family:'fundacao',access:'write'}],etag:'"b"'}];
 const u={...newAccountDemoState(),live:true,canManage:true,workspace:{name:'W',url:'http://x/'},users:[{id:'u1',displayName:'R',email:'r@example.invalid',active:true,workspaceAdmin:true}],principals:[{id:'sp-1',name:'etl-bot',active:true}],tokens,tokenScope:'workspace'};
 assert.deepEqual(tokenRows(u,now).map(x=>[x.id,x.principal,x.kind]),[['t1','r@example.invalid','user'],['t2','etl-bot','service']]);
 const ids=filter=>tokenRows({...u,tokenFilter:filter},now).map(x=>x.id);
 assert.deepEqual(ids({type:'service'}),['t2']);assert.deepEqual(ids({principal:'u1'}),['t1']);
 assert.deepEqual(ids({created:'7'}),['t1']);assert.deepEqual(ids({expires:'7'}),['t1']);
 assert.deepEqual(ids({lastUsed:'7'}),['t1']);assert.deepEqual(ids({lastUsed:'never'}),['t2']);
 assert.deepEqual(tokenRows({...u,query:'fundacao'},now).map(x=>x.id),['t2'],'the text filter also searches in the scopes of the research.');
 const csv=tokenCsv(tokenRows(u,now),'W');
 assert.equal(csv.split('\r\n')[0],'Token,Principal,Principal type,Workspace,Created,Expires,Last used,Scopes');
 assert.ok(csv.includes("'=cmd()"),'cell starting with = does not become formula');assert.ok(csv.includes(iso(-1)));
 const html=renderAccountDemo({...u,view:'S05',tokenSelected:['t2']});
 assert.ok(html.includes('data-in="acTokenFilter" data-field="lastUsed"')&&html.includes('data-a="acTokenExport"')&&html.includes('data-a="acTokenRevoke"')&&html.includes('Revoke 1 token'));
 assert.ok(html.includes('data-in="acTokenSelect" data-value="t2" checked')&&html.includes('2 tokens')&&html.includes('etl-bot'));
 assert.ok(!renderAccountDemo({...u,view:'S05'}).includes('data-a="acTokenRevoke"'),'without selection, Revoke is turned off');
 assert.ok(!renderAccountDemo({...u,view:'S05',tokens:[]}).includes('data-a="acTokenExport"'),'No token, nothing to export');
 const confirm=renderAccountDemo({...u,view:'S05',tokenSelected:['t1','t2'],modal:'TR'});
 assert.ok(confirm.includes('Revoke 2 tokens?')&&confirm.includes('data-a="acTokenRevokeConfirm"'));
});

test('Real page lists: Previous and Next linked only when there is page',()=>{
 const users=Array.from({length:PAGE_SIZE+5},(_,i)=>({id:'u'+i,displayName:'Person '+String(i).padStart(2,'0'),email:null,active:true,workspaceAdmin:false,groups:[]}));
 const base={...newAccountDemoState(),live:true,users,groups:[],view:'I01'};
 const first=renderAccountDemo(base);
 assert.ok(first.includes('Person 00')&&!first.includes('Person 24')&&first.includes('Page 1 of 2'));
 assert.ok(first.includes('data-a="acPage" data-value="next"')&&!first.includes('data-a="acPage" data-value="prev"'));
 const second=renderAccountDemo({...base,page:1});
 assert.ok(second.includes('Person 24')&&!second.includes('Person 00 ')&&second.includes('Page 2 of 2')&&second.includes('data-value="prev"'));
 assert.ok(renderAccountDemo({...base,page:9}).includes('Page 2 of 2'),'out-of-the-end page goes back to the last');
});

test('Previews, Feature enablement and My preferences: nothing invented; Register leads to two-factor authentication',()=>{
 const base={...newAccountDemoState(),live:true,workspace:{name:'W',url:'http://x/'}};
 const p=renderAccountDemo({...base,view:'P01'});assert.ok(p.includes('No previews available')&&!p.includes('Example'));
 const pref=renderAccountDemo({...base,view:'T07'});assert.ok(pref.includes('data-a="acRegisterMfa"')&&!pref.includes('currently disabled for this account'));
 const usage=renderAccountDemo({...base,view:'U01'});assert.ok(!usage.includes('acUsageLegacyExport'),'without report loaded Legacy view does not appear');
 const settings=renderAccountDemo({...base,view:'T08',workspace:{...base.workspace,install:{storage:{catalog:'datacube'}}}});
 assert.ok(settings.includes('data-a="acCopy" data-value="datacube"'),'Metastore ID Copy Copy Installation Catalogue');
});

test('the console has its own address: #/home?account=<area>',async()=>{
 const S={ui:{overlay:null}},replaced=[];
 const context=vm.createContext({console,URLSearchParams,location:{origin:'http://127.0.0.1:8480',hash:'#/home?account=tokens',pathname:'/'},history:{replaceState:(...args)=>replaced.push(args),pushState:(...args)=>replaced.push(args)},window:{open(){}},document:{querySelector:()=>null,addEventListener(){}}});
 const deps={
  '../core/store.js':{S},'../core/session-info.js':{sessionInfo:{get:()=>({email:'',workspaceId:'w1'}),workspaceLabel:()=>'W'}},'../core/utils.js':{focus(){}},'../shell/render.js':{render(){},renderOverlay(){}},
  '../overlays/layer.js':{openOverlay:type=>{S.ui.overlay={type};},closeOverlay:()=>{S.ui.overlay=null;}},
  '../components/account-demo.js':{newAccountDemoState,tokenRows,tokenCsv},'../components/account-demo-strings.js':{accountDemoViews,accountDemoFormTitles,accountDemoText},'../core/i18n.js':{phrase,t:key=>key},
 };
 const subject=new vm.SourceTextModule(await readFile(new URL('../src/actions/account-demo.js',import.meta.url),'utf8'),{context});
 await subject.link(async name=>{const values=deps[name],module=new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value]of Object.entries(values))this.setExport(key,value);},{context});await module.link(()=>{});return module;});await subject.evaluate();
 subject.namespace.openAccountFromLink();
 assert.equal(S.ui.overlay.type,'accountDemo');assert.equal(S.ui.accountDemo.view,'S05');assert.deepEqual(replaced,[],'open by address does not rewrite it: F5 reopens in the same area');
 context.location.hash='#/home?account=../../x';S.ui.overlay=null;S.ui.accountDemo=null;subject.namespace.openAccountFromLink();
 assert.equal(S.ui.overlay,null,'unknown area opens nothing');
});
