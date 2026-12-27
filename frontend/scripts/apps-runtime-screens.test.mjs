// Apps (DAT-279, CMP-06, SHL-08): This installation does not yet have the Apps server. The screens (Apps, Create new app, Build, App Spaces)
// are visible without simulated data, without fixed e-mail and without demonstration track; create, deploy, start, stop and delete are turned off
// with the reason. Old Compute links to the applications lead directly to current destinations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/apps'});
const {pageApps, appsList, appSpaces} = await import('../src/pages/apps.js');
const {computeAuxiliary} = await import('../src/components/compute-auxiliary.js');
const {computeView} = await import('../src/components/compute.js');
const {routeRedirect} = await import('../src/core/route-redirects.js');
const {hostedAppsContent} = await import('../src/pages/hosted-apps.js');

test('Apps without server: nothing simulated, actions disconnected with motive', () => {
  assert.deepEqual([appsList(), appSpaces()], [[], []]);
  for (const sub of ['', 'create', 'build', 'spaces', 'spaces/create', 'qualquer-id']) {
    const html = pageApps({sub}, '');
    assert.ok(!html.includes('demo-note'), sub);
    assert.ok(!/@gmail|morgan/i.test(html), sub + ': sem e-mail fixo');
    assert.match(html, /class="ap-notice"/, sub + ': diz por quê');
    for (const tag of html.match(/<button[^>]*data-a="(?:appsNewFrom|appsRefresh|appsStart|appsStop|appsDelete|appsSpaceDelete)"[^>]*>/g) || []) assert.match(tag, /disabled aria-disabled="true" title="[^"]+"/, sub + ': ' + tag);
  }
  assert.match(pageApps({sub: 'create'}, ''), /data-a="appsNewFrom"/, 'Create new app (New › App) shows templates');
  assert.match(pageApps({sub: 'spaces/create'}, ''), /<button class="ap-btn primary" disabled aria-disabled="true" title="[^"]+">Create<\/button>/);
  const actions = readFileSync(new URL('../src/actions/apps.js', import.meta.url), 'utf8');
  assert.ok(!/localProjects|setSpaces|appSpaces=/.test(actions), 'nothing saved in this browser as if it were app');
  for (const name of ['appsNewFrom', 'appsStart', 'appsStop', 'appsDelete', 'appsConfirmDelete', 'appsSpaceDelete', 'appsCreate', 'appsSpaceCreate']) assert.match(actions, new RegExp(`\\b${name}:unavailable\\b`), name);
});

test('Compute shows the active tabs and redirects old Apps and Datacube Database addresses', () => {
  const html = computeView({state: 'success', ui: {tab: 'ai-search'}, panel: computeAuxiliary()});
  assert.deepEqual(Array.from(html.matchAll(/role="tab"[^>]+data-value="([^"]+)"/g), match => match[1]),
    ['serverless', 'sql-warehouses', 'ai-search']);
  assert.match(html, /data-a="computeAuxCreateEndpoint"/);
  assert.equal(routeRedirect('#/compute?tab=apps'), '#/apps');
  assert.equal(routeRedirect('#/compute?tab=lakebase'), '#/lakebase');
  assert.equal(routeRedirect('#/compute?tab=apps&warehouse=wh-1'), null);
  assert.equal(routeRedirect('#/compute?tab=ai-search'), null);
});

test('Secret Apps shows authorized names, keeps Can read and allows you to remove an unavailable link', () => {
  const u = {
    status:'ready',sub:'create',step:3,host:{configured:true,secretResources:true},
    draft:{name:'fixture-app',template:''},resourcesReady:true,resourcePools:[],
    secretScopes:[{id:'scope-1',name:'Scope <workspace>'}],
    secretChoices:new Map([['scope-1',{canManage:true,keys:[{id:'key-1',name:'fixture-key'}]}]]),
    resources:[{key:'0',kind:'secret',alias:'secret',scopeId:'scope-1',keyId:'key-1',permission:'read'}],
  };
  const html = hostedAppsContent(u);
  assert.match(html,/data-a="hostedSecretAdd"/);
  assert.match(html,/data-field="scopeId"[^>]*>.*<option value="scope-1" selected>Scope &lt;workspace&gt;<\/option>/);
  assert.match(html,/data-field="keyId"[^>]*>.*<option value="key-1" selected>fixture-key<\/option>/);
  assert.match(html,/<input value="Can read" readonly tabindex="-1">/);
  assert.match(html,/<option value="">Select a secret scope<\/option>/);
  assert.match(html,/<option value="">Select a secret key<\/option>/);
  assert.doesNotMatch(html,/Select a SQL warehouse|SQL queries need both a warehouse/);
  const unavailable = hostedAppsContent({...u,host:{configured:true},secretScopes:[],secretChoices:new Map()});
  assert.doesNotMatch(unavailable,/data-a="hostedSecretAdd"/);
  assert.match(unavailable,/data-field="keyId"[^>]* disabled/);
  assert.match(unavailable,/data-a="hostedResourceRemove"[^>]*data-id="0"/);
});

test('Apps UC volume shows path and reading in the same form and browser modal',()=>{
  const u={
    status:'ready',sub:'create',step:3,host:{configured:true,volumeResources:true},
    draft:{name:'fixture-app',template:''},resourcesReady:true,resourcePools:[],resourceCatalogs:[{name:'workspace'}],
    resources:[{key:'0',kind:'uc_volume',alias:'volume',volumeId:'vol-fixture',volumePath:'workspace.default.files',permission:'read'}],
    tableBrowser:{asset:'volume',view:'all',path:['workspace','default'],query:'',groups:[{title:'',items:[{kind:'volume',name:'files',path:'workspace.default.files'}]}],selected:{path:'workspace.default.files'}},
  };
  const html=hostedAppsContent(u);
  assert.match(html,/data-a="hostedVolumeAdd"/);
  assert.match(html,/value="workspace\.default\.files"/);
  assert.match(html,/Can read/);
  assert.match(html,/Select a managed volume/);
  assert.match(html,/role="listbox" aria-label="Volumes, schemas and catalogs"/);
  assert.match(html,/role="option" aria-selected="true"/);
  assert.doesNotMatch(html,/Can read and write|SQL queries need both a warehouse/);
  u.host.volumeWriteResources=true;
  u.resources[0].permission='read_write';
  const writable=hostedAppsContent(u);
  assert.match(writable,/data-field="permission"/);
  assert.match(writable,/<option value="read_write" selected>Can read and write<\/option>/);
  assert.match(writable,/can list, read and upload files/);
  assert.doesNotMatch(writable,/delete files/);
  u.host.volumeEntryResources=true;
  assert.match(hostedAppsContent(u),/can list, read, upload and delete files/);
});

test('Apps Vector search index chooses an index, shows Can wanty and warns when there is no index', () => {
  const u = {
    status: 'ready', sub: 'create', step: 3, host: {configured: true},
    draft: {name: 'fixture-app', template: ''}, resourcesReady: true, resourcePools: [], resourceCatalogs: [],
    vectorIndexes: [{ref: {id: 'si-fixture'}, name: 'Docs index'}],
    resources: [{key: '0', kind: 'vector_search_index', alias: 'vector-index', indexId: 'si-fixture', permission: 'query'}],
  };
  const html = hostedAppsContent(u);
  assert.match(html, /data-a="hostedVectorAdd"/);
  assert.match(html, /<option value="si-fixture" selected>Docs index<\/option>/);
  assert.match(html, /Can query/);
  u.vectorIndexes = [];
  assert.match(hostedAppsContent(u), /Create a semantic index/);
});

test('Apps Job chooses a job, offers Can view and Can manage run and warns when there is no job', () => {
  const u = {
    status: 'ready', sub: 'create', step: 3, host: {configured: true},
    draft: {name: 'fixture-app', template: ''}, resourcesReady: true, resourcePools: [], resourceCatalogs: [],
    jobs: [{id: 'job-fixture', name: 'Nightly load'}],
    resources: [{key: '0', kind: 'job', alias: 'job', jobId: 'job-fixture', permission: 'run'}],
  };
  const html = hostedAppsContent(u);
  assert.match(html, /data-a="hostedJobAdd"/);
  assert.match(html, /<option value="job-fixture" selected>Nightly load<\/option>/);
  assert.match(html, /<option value="run" selected>Can manage run<\/option>/);
  assert.match(html, /<option value="view" >Can view<\/option>/);
  u.jobs = [];
  assert.match(hostedAppsContent(u), /Create a job to add a job resource/);
});

test('Apps Datacube Database chooses a project, shows Can connect and create and warns when there is no project', () => {
  const u = {
    status: 'ready', sub: 'create', step: 3, host: {configured: true},
    draft: {name: 'fixture-app', template: ''}, resourcesReady: true, resourcePools: [], resourceCatalogs: [],
    lakebaseProjects: [{id: 'lb-fixture', name: 'Orders db'}],
    resources: [{key: '0', kind: 'database', alias: 'database', lakebaseProjectId: 'lb-fixture', permission: 'can_connect_and_create'}],
  };
  const html = hostedAppsContent(u);
  assert.match(html, /data-a="hostedDatabaseAdd"/);
  assert.match(html, /<option value="lb-fixture" selected>Orders db<\/option>/);
  assert.match(html, /value="Can connect and create" readonly/);
  u.lakebaseProjects = [];
  assert.match(hostedAppsContent(u), /Create a Datacube Database project to add a database resource/);
});

test('Apps Environment: command and env of the deployment in use; valueFrom is only reference to aliases, never the value', () => {
  const deployment={id:'d1',state:'SUCCEEDED',createdAt:'2026-11-10T12:00:00Z',runtime:'python',command:['streamlit','run','app.py'],env:[{name:'EMPTY',value:''},{name:'LABEL',value:'own-proof'},{name:'TOKEN',valueFrom:'secret'}]};
  const row={name:'fixture-app',computeState:'ACTIVE',access:{canManage:true,canUse:true},servicePrincipal:{id:'app-1',name:'app-fixture-app'},activeDeployment:deployment,pendingDeployment:null};
  const u={status:'ready',sub:'fixture-app',host:{configured:true,templates:[]},row,tab:'environment',files:[],resources:[],resourcePools:[],resourcesReady:true};
  const html=hostedAppsContent(u);
  assert.match(html,/data-a="hostedTab" data-id="environment" aria-pressed="true"/);
  assert.match(html,/<code>streamlit run app\.py<\/code>/);
  assert.match(html,/<dt><code>LABEL<\/code><\/dt><dd><code>own-proof<\/code><\/dd>/);
  assert.match(html,/<dt><code>EMPTY<\/code><\/dt><dd><span class="ap-muted">\(empty\)<\/span><\/dd>/);
  assert.match(html,/<dt><code>TOKEN<\/code><\/dt><dd><span class="ap-muted">valueFrom<\/span> <code>secret<\/code><\/dd>/);
  // Without Can management there is no tab or environment content, even if the state asks for the tab.
  const viewer=hostedAppsContent({...u,row:{...row,access:{canManage:false,canUse:true},activeDeployment:{...deployment,env:undefined}}});
  assert.doesNotMatch(viewer,/data-id="environment"|Environment variables/);
  // Without deployment, the tab explains what's missing.
  assert.match(hostedAppsContent({...u,row:{...row,activeDeployment:null}}),/Deploy the app to see its environment\./);
});

test('Apps UC table: permission choose Can select or Can select and modify; the hint speaks of MODIFY only in the linked table', () => {
  const u={status:'ready',sub:'create',step:3,host:{configured:true,templates:[]},draft:{name:'fixture-app',template:''},resourcesReady:true,resourcePools:[],resourceCatalogs:[{id:'workspace'}],
    resources:[{key:'0',kind:'uc_table',alias:'table',datasetId:'ds-1',permission:'modify',tablePath:'workspace.default.orders'}]};
  const html=hostedAppsContent(u);
  assert.match(html,/data-field="permission"[^>]*>.*<option value="select" >Can select<\/option><option value="modify" selected>Can select and modify<\/option>/);
  assert.match(html,/Can select and modify adds Modify/);
  assert.doesNotMatch(html,/not available yet/);
});

test('Deploy Apps: Workspace folder appears as source, Deploy enables itself and the deployments list shows source', () => {
  const row={name:'fixture-app',computeState:'STOPPED',access:{canManage:true,canUse:true},servicePrincipal:{id:'app-1',name:'app-fixture-app'},activeDeployment:null,pendingDeployment:null};
  const u={status:'ready',sub:'fixture-app',host:{configured:true,templates:[]},row,tab:'overview',files:[],resources:[],resourcePools:[],resourcesReady:true,
    deployFolders:[{id:'f-1',path:'/Users/ana/my-app'}],deployFolder:'f-1'};
  const html=hostedAppsContent(u);
  assert.match(html,/<select data-in="hostedDeployFolder" ><option value="">Choose a folder<\/option><option value="f-1" selected>\/Users\/ana\/my-app<\/option><\/select>/);
  assert.match(html,/immutable snapshot/);
  assert.match(html,/<button type="button" class="ap-btn primary" data-a="hostedDeploy"  >Deploy<\/button>/);
  const none=hostedAppsContent({...u,deployFolders:[],deployFolder:''});
  assert.match(none,/data-in="hostedDeployFolder" disabled/);
  assert.match(none,/data-a="hostedDeploy"  disabled>Deploy/);
  const list=hostedAppsContent({...u,tab:'deployments',deployments:[{id:'d1',state:'SUCCEEDED',createdAt:'2026-11-10T12:00:00Z',message:null,source:{kind:'workspace',template:null,files:[],folder:{id:'f-1',path:'/Users/ana/my-app'}}},{id:'d0',state:'CANCELLED',createdAt:'2026-11-09T12:00:00Z',message:null,source:{kind:'template',template:'hello-world-flask',files:[],folder:null}}]});
  assert.match(list,/SUCCEEDED · 2026-11-10T12:00:00Z · Workspace folder <code>\/Users\/ana\/my-app<\/code>/);
  assert.match(list,/CANCELLED · 2026-11-09T12:00:00Z · Template/);
});

test('Apps MLflow experiment chooses an experiment, offers Can read and Can edit and warns when there is no experiment', () => {
  const u = {
    status: 'ready', sub: 'create', step: 3, host: {configured: true},
    draft: {name: 'fixture-app', template: ''}, resourcesReady: true, resourcePools: [], resourceCatalogs: [],
    experiments: [{id: 'exp-fixture', name: 'Humidity'}],
    resources: [{key: '0', kind: 'experiment', alias: 'experiment', experimentId: 'exp-fixture', permission: 'can_edit'}],
  };
  const html = hostedAppsContent(u);
  assert.match(html, /data-a="hostedExperimentAdd"/);
  assert.match(html, /<option value="exp-fixture" selected>Humidity<\/option>/);
  assert.match(html, /<option value="can_read" >Can read<\/option><option value="can_edit" selected>Can edit<\/option>/);
  assert.match(html, /on this experiment only/);
  u.experiments = [];
  assert.match(hostedAppsContent(u), /Create an experiment to add an experiment resource/);
});

test('Apps OBO: one sees the scopes and accepts before opening; the owner configures; after accepting it can revoke', () => {
  const row={name:'fixture-app',computeState:'ACTIVE',access:{canManage:false,canUse:true},servicePrincipal:{id:'app-1',name:'app-fixture-app'},activeDeployment:null,pendingDeployment:null};
  const u={status:'ready',sub:'fixture-app',host:{configured:true,templates:[]},row,tab:'overview',files:[],resources:[],resourcePools:[],resourcesReady:true,deployFolders:[],
    userAuth:{enabled:true,scopes:['sql','catalog.read'],consent:null,revision:2}};
  const ask=hostedAppsContent(u);
  assert.match(ask,/This app asks to act on your behalf/);
  assert.match(ask,/Run SQL queries as you, including writes you are allowed to make/);
  assert.match(ask,/Read catalogs, schemas and tables as the user/);
  assert.doesNotMatch(ask,/Read volume files/);
  assert.match(ask,/data-a="hostedOboAccept"/);
  assert.match(ask,/data-a="hostedOpen"\s+disabled/,'Open wait accepted');
  assert.doesNotMatch(ask,/data-in="hostedOboEnabled"/,'who only uses does not configure');
  const accepted=hostedAppsContent({...u,userAuth:{...u.userAuth,consent:{scopes:['sql','catalog.read'],acceptedAt:'2026-11-11T12:00:00Z',current:true}}});
  assert.match(accepted,/You allowed this app to act on your behalf/);
  assert.match(accepted,/data-a="hostedOboRevoke"/);
  assert.doesNotMatch(accepted,/data-a="hostedOpen"\s+disabled/);
  const stale=hostedAppsContent({...u,userAuth:{...u.userAuth,scopes:['sql','catalog.read','files.read'],consent:{scopes:['sql','catalog.read'],acceptedAt:'2026-11-11T12:00:00Z',current:false}}});
  assert.match(stale,/data-a="hostedOboAccept"/,'new scope asks new accept');
  const owner=hostedAppsContent({...u,row:{...row,access:{canManage:true,canUse:true}},userAuth:{enabled:false,scopes:[],consent:null,revision:2},oboDraft:{enabled:true,scopes:['sql']},oboDirty:true});
  assert.match(owner,/data-in="hostedOboEnabled" checked/);
  assert.match(owner,/data-in="hostedOboScope" data-id="sql" checked/);
  assert.match(owner,/data-in="hostedOboScope" data-id="files.read"  >/);
  assert.match(owner,/data-a="hostedOboSave"\s+>Save/);
  assert.doesNotMatch(owner,/files\.write/);
});

test('Apps deploy: Git repository appears as source, Deploy enables and the deployments list shows URL and commit', () => {
  const row={name:'fixture-app',computeState:'STOPPED',access:{canManage:true,canUse:true},servicePrincipal:{id:'app-1',name:'app-fixture-app'},activeDeployment:null,pendingDeployment:null};
  const u={status:'ready',sub:'fixture-app',host:{configured:true,templates:[]},row,tab:'overview',files:[],resources:[],resourcePools:[],resourcesReady:true,deployFolders:[],gitUse:true,gitUrl:'https://github.com/org/app.git'};
  const html=hostedAppsContent(u);
  assert.match(html,/data-in="hostedGitUse" checked/);
  assert.match(html,/data-in="hostedGitUrl" value="https:\/\/github.com\/org\/app.git"/);
  assert.match(html,/never shown or stored with the app/);
  assert.match(html,/<button type="button" class="ap-btn primary" data-a="hostedDeploy"  >Deploy<\/button>/);
  assert.match(hostedAppsContent({...u,gitUse:false}),/data-a="hostedDeploy"  disabled>Deploy/);
  const list=hostedAppsContent({...u,tab:'deployments',deployments:[{id:'d1',state:'SUCCEEDED',createdAt:'2026-11-11T12:00:00Z',message:null,source:{kind:'git',template:null,files:[],folder:null,git:{url:'https://github.com/org/app',provider:'gitHub',ref:{kind:'branch',value:'main'},commit:'0123456789abcdef0123456789abcdef01234567',path:null}}},{id:'d2',state:'CANCELLED',createdAt:'2026-11-10T12:00:00Z',message:null,source:{kind:'git',template:null,files:[],folder:null,git:null}}]});
  assert.match(list,/Git repository <code>https:\/\/github.com\/org\/app<\/code> @ <code>0123456<\/code>/);
  assert.match(list,/CANCELLED · 2026-11-10T12:00:00Z · Git repository<\/li>/);
});
