// DAT-279 (CMP-06) and DAT-271 (SHL-08), E6-25: Real apps such as Datacube Apps (/apps-v2).
// An app is code (Python or Node.js) with optional app.yaml (command, env), served by a container itself that runs isolated and
// without output network, on the same dispatcher as runtimes. The browser talks to the app via an isolated route
// (/apps-runtime/...), opened by a short-term signed ticket; the app never gets the cookie or Datacube token.
// Owner: applications. /v1/hosted-apps Path because /v1/apps is already from Workshop Applications (DAT-45).
import { arr, bool, digest, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
import { gitProviders } from './git-folders.mjs';

/** Templates that the Apps runtime knows about (Install from templates Hello world tab). Each one says on the server if it is available. */
export const hostedAppTemplates = ['hello-world-flask', 'hello-world-dash', 'hello-world-streamlit', 'hello-world-gradio', 'hello-world-shiny', 'hello-world-nodejs'];
// As in the reference: only lowercase letters, numbers and hyphen, from 2 to 30 characters; the name does not change after created.
const appName = { type: 'string', minLength: 2, maxLength: 30, pattern: '^[a-z0-9][a-z0-9-]*[a-z0-9]$' };
const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
// Relative path inside the app folder: no start bar, no `..`, no empty or hidden segments of the system.
const filePath = { type: 'string', minLength: 1, maxLength: 200, pattern: '^(?!.*(^|/)\\.\\.?(/|$))[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,7}$' };
// Deploy Git Repository: https without user, password, port, query or fragment (the credential never stays in the URL). The reference is branch, tag or commit.
const gitUrl = { type: 'string', pattern: '^https://[^\\s/@:]+/[^\\s@?#]+$', maxLength: 2048 };
const gitRef = obj({ kind: en('branch', 'tag', 'commit'), value: str(255) });
// Authorization on user's behalf (OBO): Closed list and minimum scopes that the App owner can declare.
const userScope = en('sql', 'catalog.read', 'files.read');
const base64 = { type: 'string', maxLength: 2_900_000, pattern: '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$' };
const person = obj({ subjectId: id, displayName: str(320) });
const template = en(...hostedAppTemplates);
const computeState = en('ACTIVE', 'STARTING', 'STOPPING', 'STOPPED', 'ERROR');
const resourceAlias = {type:'string',pattern:'^[a-z][a-z0-9-]{0,62}$'};
const envName = {type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_]{0,127}$'};
export const schemas = {
  // A app.yaml variable like the server accepted it: literal (value) or reference to a linked resource (valueFrom, alias only; never the value solved).
  HostedAppEnvEntry: {oneOf:[obj({name:envName,value:{type:'string',maxLength:4096}}),obj({name:envName,valueFrom:resourceAlias})]},
  HostedAppTemplate: obj({ id: template, name: str(80), framework: en('Flask', 'Dash', 'Streamlit', 'Gradio', 'Shiny', 'Node.js'), category: en('Hello world'), runtime: en('python', 'node'), available: bool, reason: nullable(str(500)) }),
  // Install Apps Runtime Configuration: limits that the administrator has set and models that runtime has.
  HostedAppHost: obj({ configured: bool, message: nullable(str(2000)), memoryBytes: int(0, Number.MAX_SAFE_INTEGER), nanoCpus: int(0, Number.MAX_SAFE_INTEGER), maxRunning: int(0, 1000), templates: arr(ref('HostedAppTemplate'), 0, 20),secretResources:bool,volumeResources:bool,volumeWriteResources:bool,volumeEntryResources:bool },['secretResources','volumeResources','volumeWriteResources','volumeEntryResources']),
  HostedAppGitOrigin: obj({ url: gitUrl, provider: en(...gitProviders), ref: gitRef, commit: { type: 'string', pattern: '^[0-9a-f]{40}$' }, path: nullable(filePath) }),
  // OBO ("User authorization"): state for those who use the App. enabled/scopes are what the owner has declared; consent is what ESTA person accepted (null = not yet);
  // consent.current is true only when the accept covers all the scopes declared today (if the owner enlarges, the person needs to accept again). No token leaves here.
  HostedAppUserAuthorization: obj({ enabled: bool, scopes: arr(userScope, 0, 3), consent: nullable(obj({ scopes: arr(userScope, 1, 3), acceptedAt: time, current: bool })), revision: int(1) }),
  HostedAppUserAuthorizationRequest: obj({ enabled: bool, scopes: arr(userScope, 0, 3) }),
  HostedAppUserConsentRequest: obj({ scopes: arr(userScope, 1, 3) }),
  HostedAppSourceFile: obj({ path: filePath, size: int(0, 4_194_304), sha256: digest }),
  HostedAppDeployment: obj({
    id: uuid, appName,
    // workspace: unchanging snapshot of a Workspace folder taken in the deploy; folder is only the source reference (id and path on time), never a live link, and exits only to Can manage.
    source: obj({ kind: en('template', 'files', 'workspace', 'git'), template: nullable(template), files: arr(ref('HostedAppSourceFile'), 0, 200), folder: nullable(obj({ id, path: str(32768) })),
      // git: the repository read in deploy; url without credentials and commit in which the reference was resolved, only reference (code is snapshot) and only for Can manage.
      git: nullable(ref('HostedAppGitOrigin')) }),
    sourceDigest: digest, runtime: en('python', 'node'), command: arr(str(256), 1, 32),
    // Effective Environment (CMP-06): the app.yaml env in order of name, only for those who have Can manage; valueFrom delivers the alias, never the secret.
    env: arr(ref('HostedAppEnvEntry'), 0, 100),
    // Like the deployments of the reference: IN_PROGRESS until the container responds; SUCCEEDED serving; FAILED with the motive; CANCELLED exchanged for another before going up.
    state: en('IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'CANCELLED'), message: nullable(str(2000)),
    creator: person, createdAt: time, updatedAt: time,
  }, ['env']),
  HostedApp: obj({
    id: uuid, name: appName, description: nullable({ type: 'string', maxLength: 1000 }),
    // compute: the app container. appStatus: the app process inside it.
    computeState, computeMessage: nullable(str(2000)), appStatus: en('RUNNING', 'DEPLOYING', 'CRASHED', 'UNAVAILABLE'),
    activeDeployment: nullable(ref('HostedAppDeployment')), pendingDeployment: nullable(ref('HostedAppDeployment')),
    canStart: { ...bool, description: 'Indicates whether the person can start the App with the available deployment and the configured runtime.' },
    servicePrincipal: obj({ id, name: str(200) }),
    compute: obj({ memoryBytes: int(0, Number.MAX_SAFE_INTEGER), nanoCpus: int(0, Number.MAX_SAFE_INTEGER) }),
    creator: person, access: obj({ canUse: bool, canManage: bool }),
    createdAt: time, updatedAt: time, revision: int(1),
  }, ['canStart']),
  HostedAppPage: obj({ items: arr(ref('HostedApp'), 0, 200), host: ref('HostedAppHost') }),
  HostedAppResource: {oneOf:[
    obj({alias:resourceAlias,kind:en('sql_warehouse'),poolId:id,permission:en('use','manage')}),
    // uc_table: select = Can select (SELECT); modify = Can select and modify (SELECT + MODIFY), as in the reference. Both take USE in the catalog and schema.
    obj({alias:resourceAlias,kind:en('uc_table'),datasetId:id,permission:en('select','modify')}),
    obj({alias:resourceAlias,kind:en('secret'),scopeId:uuid,keyId:uuid,permission:en('read')}),
    obj({alias:resourceAlias,kind:en('uc_volume'),volumeId:id,permission:en('read','read_write')}),
    obj({alias:resourceAlias,kind:en('vector_search_index'),indexId:id,permission:en('query')}),
    obj({alias:resourceAlias,kind:en('job'),jobId:id,permission:en('view','run')}),
    obj({alias:resourceAlias,kind:en('database'),lakebaseProjectId:id,permission:en('can_connect_and_create')}),
    // experiment: ML (MLflow experiment). can_read = Can read; can_edit = Can edit. valueFrom returns the experiment id.
    obj({alias:resourceAlias,kind:en('experiment'),experimentId:id,permission:en('can_read','can_edit')}),
  ]},
  HostedAppResourcePage: obj({items:arr(ref('HostedAppResource'),0,20),revision:int(1),tables:arr(obj({alias:resourceAlias,catalog:id,schema:id,table:id}),0,20),volumes:arr(obj({alias:resourceAlias,catalog:id,schema:id,volume:id}),0,20)},['tables','volumes']),
  HostedAppResourcesRequest: obj({items:arr(ref('HostedAppResource'),0,20)}),
  HostedAppCreateRequest: obj({ name: appName, description: { type: 'string', maxLength: 1000 }, template, resources:arr(ref('HostedAppResource'),0,20) }, ['description', 'template','resources']),
  // Deploy: the code of a runtime template or the files of the app (base64) or a Workspace folder that the person reads (copyed as snapshot). One, never two (server refuses with 400).
  // git: https repository of an operator released provider; shallow clone of a reference (branch, tag or commit), optionally only a subfolder. Token, if the repository is private, is the Git credentials of the person who implements (Settings › Linked accounts) and never travels here.
  HostedAppDeploymentRequest: obj({ template, files: arr(obj({ path: filePath, content: base64 }), 1, 200), workspace: obj({ folderId: id }), git: obj({ url: gitUrl, provider: en(...gitProviders), ref: gitRef, path: filePath }, ['path']) }, ['template', 'files', 'workspace', 'git']),
  HostedAppDeploymentPage: obj({ items: arr(ref('HostedAppDeployment'), 0, 50) }),
  HostedAppLogLine: obj({ at: time, stream: en('stdout', 'stderr', 'system'), line: { type: 'string', maxLength: 4000 }, deploymentId: nullable(uuid) }),
  HostedAppLogPage: obj({ items: arr(ref('HostedAppLogLine'), 0, 1000) }),
  // Single-use and short-lived (60 s) ticket to open the app in a new tab; the address is not /v1 and never takes the Datacube cookie to the app.
  HostedAppTicket: obj({ url: { type: 'string', maxLength: 2048, pattern: '^/apps-runtime/enter\\?ticket=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$' }, expiresAt: time }),
};
const at = '2026-11-02T12:00:00Z';
const sha = 'sha256:' + 'a'.repeat(64);
const creator = { subjectId: 'ana', displayName: 'ana@example.invalid' };
const deployment = { id: '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f', appName: 'hello-flask', source: { kind: 'template', template: 'hello-world-flask', files: [{ path: 'app.py', size: 312, sha256: sha }, { path: 'app.yaml', size: 41, sha256: sha }], folder: null, git: null },
  sourceDigest: sha, runtime: 'python', command: ['python', 'app.py'], env: [{ name: 'LABEL', value: 'hello' }, { name: 'WAREHOUSE_ID', valueFrom: 'sql-warehouse' }], state: 'SUCCEEDED', message: null, creator, createdAt: at, updatedAt: at };
const app = { id: 'b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', name: 'hello-flask', description: null, computeState: 'ACTIVE', computeMessage: null, appStatus: 'RUNNING', activeDeployment: deployment, pendingDeployment: null,
  servicePrincipal: { id: 'app-b1f0c2d45e6f4a7b', name: 'app-hello-flask' }, compute: { memoryBytes: 536870912, nanoCpus: 500000000 }, creator, access: { canUse: true, canManage: true }, createdAt: at, updatedAt: at, revision: 3 };
const host = { configured: true, message: null, memoryBytes: 536870912, nanoCpus: 500000000, maxRunning: 2, templates: [{ id: 'hello-world-flask', name: 'Hello world', framework: 'Flask', category: 'Hello world', runtime: 'python', available: true, reason: null }] };
const secretResource={alias:'secret',kind:'secret',scopeId:app.id,keyId:deployment.id,permission:'read'};
const vectorIndexResource={alias:'vector-index',kind:'vector_search_index',indexId:'si-fixture',permission:'query'};
const jobResource={alias:'job',kind:'job',jobId:'job-fixture',permission:'run'};
const databaseResource={alias:'database',kind:'database',lakebaseProjectId:'lb-fixture',permission:'can_connect_and_create'};
const volumeResource={alias:'volume',kind:'uc_volume',volumeId:'fixture-volume',permission:'read'};
const experimentResource={alias:'experiment',kind:'experiment',experimentId:'exp-fixture',permission:'can_edit'};
export const examples = {
  HostedAppTemplate: host.templates[0], HostedAppHost: host, HostedAppEnvEntry: deployment.env[1],
  HostedAppSourceFile: deployment.source.files[0], HostedAppDeployment: deployment, HostedApp: app,
  HostedAppPage: { items: [app], host },
  HostedAppResource: {alias:'sql-warehouse',kind:'sql_warehouse',poolId:'compact-duckdb',permission:'use'},
  HostedAppResourcePage: {items:[{alias:'sql-warehouse',kind:'sql_warehouse',poolId:'compact-duckdb',permission:'use'},{alias:'table',kind:'uc_table',datasetId:'dataset',permission:'select'},secretResource,volumeResource,vectorIndexResource,jobResource,databaseResource,experimentResource],revision:1,tables:[{alias:'table',catalog:'workspace',schema:'default',table:'orders'}],volumes:[{alias:'volume',catalog:'workspace',schema:'default',volume:'files'}]},
  HostedAppResourcesRequest: {items:[{alias:'sql-warehouse',kind:'sql_warehouse',poolId:'compact-duckdb',permission:'use'},{alias:'table',kind:'uc_table',datasetId:'dataset',permission:'modify'},{...volumeResource,permission:'read_write'}]},
  HostedAppCreateRequest: { name: 'hello-flask', description: 'Primeiro app', template: 'hello-world-flask', resources:[{alias:'sql-warehouse',kind:'sql_warehouse',poolId:'compact-duckdb',permission:'use'}] },
  HostedAppGitOrigin: { url: 'https://github.com/example/app', provider: 'gitHub', ref: { kind: 'branch', value: 'main' }, commit: '0123456789abcdef0123456789abcdef01234567', path: 'src' },
  HostedAppUserAuthorization: { enabled: true, scopes: ['sql', 'catalog.read'], consent: { scopes: ['sql', 'catalog.read'], acceptedAt: at, current: true }, revision: 3 },
  HostedAppUserAuthorizationRequest: { enabled: true, scopes: ['sql', 'catalog.read'] },
  HostedAppUserConsentRequest: { scopes: ['sql', 'catalog.read'] },
  HostedAppDeploymentRequest: { files: [{ path: 'app.py', content: 'cHJpbnQoMSkK' }] },
  HostedAppDeploymentPage: { items: [deployment] },
  HostedAppLogLine: { at, stream: 'stdout', line: 'Running on http://127.0.0.1:8000', deploymentId: deployment.id },
  HostedAppLogPage: { items: [{ at, stream: 'system', line: 'App started.', deploymentId: deployment.id }] },
  HostedAppTicket: { url: '/apps-runtime/enter?ticket=eyJhIjoiYiJ9.c2lnbmF0dXJl', expiresAt: at },
};
export const rejected = [
  {schema:'HostedAppEnvEntry',name:'variável com literal e referência ao mesmo tempo',data:{name:'BOTH',value:'x',valueFrom:'sql-warehouse'}},
  {schema:'HostedAppEnvEntry',name:'referência nunca carrega o valor resolvido',data:{name:'SECRET',valueFrom:'secret',resolved:'x'}},
  {schema:'HostedAppResource',name:'tipo e alvo incompatíveis',data:{alias:'table',kind:'uc_table',poolId:'pool',permission:'use'}},
  {schema:'HostedAppResourcesRequest',name:'tabela não aceita warehouse',data:{items:[{alias:'table',kind:'uc_table',datasetId:'dataset',poolId:'pool',permission:'modify'}]}},
  {schema:'HostedAppResourcesRequest',name:'tabela só aceita select ou modify',data:{items:[{alias:'table',kind:'uc_table',datasetId:'dataset',permission:'all_privileges'}]}},
  {schema:'HostedAppResource',name:'Secret aceita apenas identificadores e leitura',data:{...secretResource,value:'fixture'}},
  {schema:'HostedAppResource',name:'Secret com gestão ainda indisponível',data:{...secretResource,permission:'manage'}},
  {schema:'HostedAppResource',name:'UC volume exige leitura quando concede escrita',data:{...volumeResource,permission:'write'}},
  {schema:'HostedAppResource',name:'UC volume resolve o endereço no servidor',data:{...volumeResource,path:'/Volumes/other/default/files'}},
  ...Object.keys(schemas).filter(k => schemas[k].required?.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'HostedAppCreateRequest', name: 'nome com maiúscula', data: { name: 'Hello' } },
  { schema: 'HostedAppCreateRequest', name: 'nome com hífen no fim', data: { name: 'hello-' } },
  { schema: 'HostedAppCreateRequest', name: 'modelo desconhecido', data: { name: 'hello', template: 'hello-world-django' } },
  { schema: 'HostedAppCreateRequest', name: 'criação não aceita identidade no recurso', data: { name: 'hello', resources:[{alias:'sql-warehouse',kind:'sql_warehouse',poolId:'pool',permission:'use',subjectId:'owner'}] } },
  {schema:'HostedAppResourcesRequest',name:'recurso não aceita identidade do cliente',data:{items:[{alias:'sql-warehouse',kind:'sql_warehouse',poolId:'pool',permission:'use',subjectId:'owner'}]}},
  {schema:'HostedAppResourcesRequest',name:'job só aceita view ou run',data:{items:[{alias:'job',kind:'job',jobId:'job-x',permission:'manage'}]}},
  {schema:'HostedAppResourcesRequest',name:'banco do Datacube Database só aceita can_connect_and_create',data:{items:[{alias:'database',kind:'database',lakebaseProjectId:'lb-x',permission:'use'}]}},
  {schema:'HostedAppResourcesRequest',name:'experimento só aceita can_read ou can_edit',data:{items:[{...experimentResource,permission:'can_manage'}]}},
  {schema:'HostedAppResource',name:'experimento não aceita pasta ou identidade escolhida pelo cliente',data:{...experimentResource,folderId:'home'}},
  {schema:'HostedAppResourcesRequest',name:'índice vetorial só aceita query',data:{items:[{alias:'vector-index',kind:'vector_search_index',indexId:'si-x',permission:'read'}]}},
  {schema:'HostedAppResourcesRequest',name:'alias fora do padrão',data:{items:[{alias:'SQL',kind:'sql_warehouse',poolId:'pool',permission:'use'}]}},
  {schema:'HostedAppResourcesRequest',name:'sem nível administrativo inventado',data:{items:[{alias:'sql-warehouse',kind:'sql_warehouse',poolId:'pool',permission:'admin'}]}},
  { schema: 'HostedAppDeploymentRequest', name: 'caminho que sobe de pasta', data: { files: [{ path: '../etc/passwd', content: '' }] } },
  { schema: 'HostedAppDeploymentRequest', name: 'pasta do workspace não aceita caminho nem arquivos escolhidos pelo cliente', data: { workspace: { folderId: 'home', path: '/Users/x' } } },
  { schema: 'HostedAppDeploymentRequest', name: 'git com credencial na URL', data: { git: { url: 'https://ana:tok@github.com/example/app.git', provider: 'gitHub', ref: { kind: 'branch', value: 'main' } } } },
  { schema: 'HostedAppDeploymentRequest', name: 'git http puro', data: { git: { url: 'http://github.com/example/app.git', provider: 'gitHub', ref: { kind: 'branch', value: 'main' } } } },
  { schema: 'HostedAppDeploymentRequest', name: 'git não aceita token no pedido', data: { git: { url: 'https://github.com/example/app.git', provider: 'gitHub', ref: { kind: 'branch', value: 'main' }, token: 'ghp_x' } } },
  { schema: 'HostedAppDeploymentRequest', name: 'git com subpasta que sobe', data: { git: { url: 'https://github.com/example/app.git', provider: 'gitHub', ref: { kind: 'branch', value: 'main' }, path: '../x' } } },
  { schema: 'HostedAppDeploymentRequest', name: 'git sem referência', data: { git: { url: 'https://github.com/example/app.git', provider: 'gitHub' } } },
  { schema: 'HostedAppUserAuthorizationRequest', name: 'escopo fora da lista fechada', data: { enabled: true, scopes: ['admin'] } },
  { schema: 'HostedAppUserAuthorizationRequest', name: 'escopo de gravação de arquivo não existe', data: { enabled: true, scopes: ['files.write'] } },
  { schema: 'HostedAppUserAuthorizationRequest', name: 'sem enabled', data: { scopes: ['sql'] } },
  { schema: 'HostedAppUserConsentRequest', name: 'consentimento vazio', data: { scopes: [] } },
  { schema: 'HostedAppUserConsentRequest', name: 'consentimento não aceita pessoa nem token', data: { scopes: ['sql'], subjectId: 'ana', token: 'x' } },
  { schema: 'HostedAppDeploymentRequest', name: 'caminho absoluto', data: { files: [{ path: '/app.py', content: '' }] } },
  { schema: 'HostedAppTicket', name: 'endereço fora da rota isolada', data: { url: '/v1/session?ticket=a.b', expiresAt: at } },
];
const g = 'aplicacoes';
export const endpoints = [
  ['get', '/v1/hosted-apps', g, 'HostedAppPage'],
  ['post', '/v1/hosted-apps', g, 'HostedApp', 'HostedAppCreateRequest'],
  ['get', '/v1/hosted-apps/{name}', g, 'HostedApp'],
  ['delete', '/v1/hosted-apps/{name}', g, 'HostedApp'],
  ['get', '/v1/hosted-apps/{name}/deployments', g, 'HostedAppDeploymentPage'],
  ['post', '/v1/hosted-apps/{name}/deployments', g, 'HostedAppDeployment', 'HostedAppDeploymentRequest'],
  ['post', '/v1/hosted-apps/{name}/start', g, 'HostedApp'],
  ['post', '/v1/hosted-apps/{name}/stop', g, 'HostedApp'],
  ['get', '/v1/hosted-apps/{name}/logs', g, 'HostedAppLogPage'],
  ['get', '/v1/hosted-apps/{name}/resources', g, 'HostedAppResourcePage'],
  ['put', '/v1/hosted-apps/{name}/resources', g, 'HostedAppResourcePage', 'HostedAppResourcesRequest'],
  ['get', '/v1/hosted-apps/{name}/user-authorization', g, 'HostedAppUserAuthorization'],
  ['put', '/v1/hosted-apps/{name}/user-authorization', g, 'HostedAppUserAuthorization', 'HostedAppUserAuthorizationRequest'],
  ['put', '/v1/hosted-apps/{name}/user-authorization/consent', g, 'HostedAppUserAuthorization', 'HostedAppUserConsentRequest'],
  ['delete', '/v1/hosted-apps/{name}/user-authorization/consent', g, 'HostedAppUserAuthorization'],
  ['post', '/v1/hosted-apps/{name}/tickets', g, 'HostedAppTicket'],
];
export function decorateOperation(method, route, op) {
  if (!route.startsWith('/v1/hosted-apps')) return;
  op['x-implementation-status'] = 'implemented';
  const drop = ['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'];
  op.parameters = (op.parameters ?? []).filter(p => !drop.includes(p.$ref));
  const ok = (description) => { op.responses['200'] = { ...(op.responses['201'] ?? op.responses['200'] ?? op.responses['204']), description }; delete op.responses['201']; delete op.responses['204']; };
  if(route.endsWith('/user-authorization')){
    if(method==='put')op.parameters.push({$ref:'#/components/parameters/IfMatch'});
    ok('Authorization status on behalf of user.');
    op.description=method==='get'?'User authorization: what the owner has declared (connected and scopes, closed list sql, catalog.read, files.read) and what the caller has already accepted. Requires Can use.':'Connects, shuts down or changes the scope of the authorization on behalf of the user, with CAS. The sql scope performs queries like the person, including writing that they can do. Off cuts all-time token issued; broadening scopes requires new acceptance from each person. Requires Can manage and If-Match.';
    return;
  }
  if(route.endsWith('/user-authorization/consent')){
    ok('State of authorisation on behalf of the user after acceptance or revocation.');
    op.description=method==='put'?'The person accepts the scopes declared by the App (those on the list, exactly those declared today; if the owner has changed, 409). Only human session of its own, never by App token or delegation. Require Can use.':'The person revokes his own consent: every token issued to him in this App ceases to be valid on time. Requires Can use.';
    return;
  }
  if(route.endsWith('/resources')){
    if(method==='put')op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'},{$ref:'#/components/parameters/IfMatch'});
    ok('Current links and review of the App, after authorization.');
    op.description=method==='get'?'Metadata from App-linked features. Requires Can manage in App.':'Replaces the App links with aliases, with CAS and idempotence. Requires Can manage in the App and canonical permission to share the resource. UC table grants SELECT (select) or SELECT and MODIFY (modify) only in the linked table, plus USE in the catalog and schema; anyone who links must be able to grant these privileges. Experiment grants Can read (read) or Can edit (read+write) to SP only in the linked experiment, by id, without inheriting or listing folders; anyone who links needs to be able to edit the experiment. Secret grants reading to SP in scope and selects a key for valueFrom. UC volume grants USE in namespace and READ VOLUME in a managed volume. read_write adds WRITE VOLUME for uploading and managing entries by the App as announced capabilities. Removing expires the rules of the link and preserves manual grants.';
    return;
  }
  if (route === '/v1/hosted-apps' && method === 'get') { op.description = 'Apps: apps that you can view (Can use or Can manage; the workspace administrator sees all) and the Apps runtime configuration of this installation (memory limits and CPU per app, how many run at the same time and the models available). Without runtime connected the list responds, with host.configured=false and the message.'; return; }
  if (route === '/v1/hosted-apps' && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    op.description = 'Create app: creates the app (name that does not change), its own service identity (app-<id>) and gives Can manage to those who create. With template, it already creates the first deployment with the model code and connects the computer. Only the workspace administrator or those with the rule create hosted_app. Repeated name 409; model that runtime does not have 422.';
    return;
  }
  if (route === '/v1/hosted-apps/{name}' && method === 'get') { op.description = 'App page. No Can use is 404.'; return; }
  if (route === '/v1/hosted-apps/{name}' && method === 'delete') {
    op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
    op.responses['204'] = { description: 'Deleted App: container for, deployments and logs exit, service identity is revoked and access rules are invalidated by the ledger.' };
    op.description = 'Delete app: requires Can manage and If-Match.';
    return;
  }
  if (route.endsWith('/deployments') && method === 'get') { op.description = 'App deployments, from the youngest to the oldest (up to 50), with the state and reason for failure. Requires Can use.'; return; }
  if (route.endsWith('/deployments') && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    op.description = 'Deploy records the code (runtime template, sent files or Workspace folder that the person reads, copied as unchangeable snapshot at the time of deploy: only file items, up to 200 files, 4 MiB and 7 levels; folder that does not read is 404; or Git https repository of a host released by the operator, clone of a reference by the exit barrier, without submodule, LFS or symbolic link, with the Git credentials token of which it deploys in the vault, which never leaves; the source only keeps the URL and commit and appears only for Can manage) and turns on the computer. The deployment is active when responding. app.yaml defines command and env. Each variable uses value or valueFrom of a linked alias. valueFrom uses current SP permissions and the ability announced by the dispatcher. Delivers warehouse identifiers, qualified table names, logical managed volume paths or authorized Secret values by private bootstrap. requirements.txt uses packages already installed in runtime. Requires Can manage and If-Match.';
    return;
  }
  if (route.endsWith('/start') || route.endsWith('/stop')) {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    const start = route.endsWith('/start');
    ok(start ? 'Compute request: STARTING until container last deployment responds.' : 'Compute stopping: STOPPING until container exits.');
    op.description = start ? 'Start: Connect the computer with the last deployment. No deployment 409. Requires Can manage and If-Match.' : 'Stop: for the app container. Requires Can manage and If-Match.';
    return;
  }
  if (route.endsWith('/logs')) { op.description = 'App logs (output of runtime process and events), the last 1000 lines. Requires Can manage, as in reference.'; return; }
  if (route.endsWith('/tickets')) {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    ok('Single-use ticket, valid for 60 seconds, to open the app (Url window.open). The ticket becomes a session of the app for up to 1 hour, attached to this person and this app; each order rechecks Can use. The same repeated Idempotency-Key responds 409 without issuing another.');
    op.description = 'Open app: Only person in own session (service account or delegated call: 403), with Can use and the ACTIVE compute (409).';
  }
}
