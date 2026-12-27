// Screen test (Node with the DOM minimum) front R5B (DAT-248): Models only in the Catalog record, with filters, order, view,
// columns, feedback, favorite and previous connected to the server. Rounded by ml-bodies.test.mjs; It comes out with code different from
// zero on the first failure.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/models'});
const base = new URL('../src/', import.meta.url).href;
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'me@example.invalid', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
const {renderModelsLive} = await import(base + 'components/models-live.js');
const {listQuery} = await import(base + 'actions/models-live.js');
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const wired = (html, action, extra = '') => new RegExp(`<[^>]*data-models-a="${action}"${extra}`).test(html);

const ref = id => ({tenantId: 't', workspaceId: 'w', kind: 'registered-model', id, version: 'v1'});
const model = (id, name, more = {}) => ({ref: ref(id), registry: 'catalog', namespace: {...ref('lab.ml'), kind: 'schema'}, location: 'lab.ml', name, ownerSubjectId: 's', createdBy: 's', createdAt: '2026-11-01T12:00:00Z', updatedAt: '2026-11-01T12:00:00Z', revision: 1, description: '', tags: [{key: 'team', value: 'water'}], aliases: [], versionCount: 0, deletedAt: null, canEdit: true, ...more});
const list = (more = {}) => ({registry: 'catalog', id: '', query: '', items: [model('rm-1', 'flow'), model('rm-2', 'flow_forecast')], status: 'ready', error: null, dialog: null, busy: false, pending: null, canCreate: true, page: 1, cursors: [null], nextCursor: null, trash: false, mine: false, sort: 'modified', menu: '', menuPos: {top: 0, right: 0}, hideCols: [], actionMenu: null,
  filterPanel: false, certified: false, deprecated: false, domain: '', location: '', tag: '', owner: '', ownerQuery: '', ownerOptions: [], domainQuery: '', menuQuery: '', view: 'list', peek: '', peekPerms: '', peekGrants: [], domains: ['water', 'energy'], locations: ['lab', 'workspace'], tagKeys: ['team'], favs: new Set(['rm-2']), meEmail: 'me@example.invalid', ...more});

// E6-23: One tab (Datacube Catalog), no workspace log path.
const page = renderModelsLive(list());
expect(!/Workspace Model Registry|registry=workspace|workspace registry/i.test(page), 'without the Workspace Model Registry tab');
expect(/aria-selected="true"[^>]*>Datacube Catalog</.test(page), 'aba Datacube Catalog');
// MLX-08: Show all filters, Domain, Owned by me e Certified ligados.
expect(wired(page, 'mrFilters'), 'Show all filters ligado');
expect(wired(page, 'mrMenu', ' data-menu="domain"'), 'Domain ligado');
expect(wired(page, 'mrToggle', ' data-key="mine"') && wired(page, 'mrToggle', ' data-key="certified"'), 'Owned by me and Certified connected');
expect(wired(page, 'mrPillsNext'), 'pendant arrow on');
// MLX-09 and MLX-10: Send feedback, order, view, columns, favorite and pre-set.
for (const a of ['mrFeedback', 'mrColMenu', 'mrPeek', 'mrFav', 'mrPage']) expect(wired(page, a), a + ' ligado');
expect(wired(page, 'mrMenu', ' data-menu="sort"') && wired(page, 'mrMenu', ' data-menu="view"'), 'Sort and View on');
expect(/data-models-a="mrFav" data-id="rm-2"[^>]*aria-pressed="true"/.test(page), 'server read bookmark');
const sortMenu = renderModelsLive(list({menu: 'sort'}));
expect(wired(sortMenu, 'mrPickSort', ' data-value="relevance"'), 'Relevance ligado');
expect(wired(renderModelsLive(list({menu: 'view'})), 'mrPickView', ' data-value="detail"'), 'Detail ligado');
expect(wired(renderModelsLive(list({menu: 'cols'})), 'mrColToggle', ' data-key="owner"'), 'Select columns ligado');
const domainMenu = renderModelsLive(list({menu: 'domain', menuQuery: 'wat'}));
expect(wired(domainMenu, 'mrPickDomain', ' data-value="water"') && !/data-value="energy"/.test(domainMenu), 'Domain menu filters Discover domains');
expect(/data-models-in="mrMenuQuery"/.test(domainMenu), 'Domain menu search on');
const hidden = renderModelsLive(list({hideCols: ['owner', 'tags']}));
expect(!/role="columnheader"><span>Owner</.test(hidden) && /role="columnheader"><span>Location</.test(hidden), 'hidden columns exit the table');
expect(/class="mdl-cards"/.test(renderModelsLive(list({view: 'detail'}))), 'Details view shows the cards');
// Filter panel: owner, location, status, tags and domains go to the server; "Me" is the session itself.
const panel = renderModelsLive(list({filterPanel: true, ownerQuery: 'bo', ownerOptions: [{id: 'bob', label: 'Bob'}]}));
for (const key of ['owner', 'mine', 'location', 'certified', 'deprecated', 'tag', 'domain']) expect(new RegExp(`data-models-in="mrFilter" data-key="${key}"`).test(panel), 'filtro ' + key + ' ligado');
expect(/data-models-in="mrOwnerQuery"/.test(panel) && /data-models-in="mrDomainQuery"/.test(panel), 'Owner searches and linked domain');
expect(/Me \(me@example\.invalid\)/.test(panel), 'Me with the e-mail session');
expect(/<option value="team"/.test(panel) && /<option value="lab"/.test(panel), 'server tags and locations');
// Previa: permissions are schema's, server read; nothing invented.
const peek = renderModelsLive(list({peek: 'rm-1', peekPerms: 'ready', peekGrants: [{principal: 'Data team', level: 'USE SCHEMA'}]}));
expect(/Data team<\/span><span class="mdl-tag-ex">USE SCHEMA/.test(peek) && !/account users/.test(peek), 'previous with schema permissions');
expect(wired(peek, 'mrManage') && wired(peek, 'mrPeekClose'), 'Manage and close on');
expect(/<a href="#\/models\?id=rm-1">flow<\/a>/.test(peek), 'previous name opens the model');

// The list query takes each filter to the server.
const q = listQuery(list({query: 'flo', sort: 'relevance', certified: true, domain: 'water', location: 'lab.ml', tag: 'team', owner: 'bob', mine: true}));
expect(q.get('registry') === 'catalog' && q.get('sort') === 'relevance' && q.get('certification') === 'certified' && q.get('domain') === 'water' && q.get('location') === 'lab.ml' && q.get('tag') === 'team' && q.get('owner') === 'bob' && q.get('mine') === 'true' && q.get('q') === 'flo', 'filters in query');
expect(listQuery(list({deprecated: true})).get('certification') === 'deprecated', 'Precated in consultation');
const plain = listQuery(list());
expect(!['certification', 'domain', 'location', 'tag', 'owner', 'cursor'].some(k => plain.has(k)), 'without filter, without parameter');
expect(listQuery(list({page: 2, cursors: [null, 'c2']})).get('cursor') === 'c2', 'page cursor');

// MLX-11: Share and Register version connected in detail.
const detail = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null}});
expect(wired(detail, 'share'), 'Share ligado');
expect(/data-models-a="registerVersion"/.test(detail), 'Register version opens the dialog (experiment, execution, artifact)');
expect(/href="#\/catalog\?schema=lab.ml&amp;tab=Policies"|href="#\/catalog\?schema=lab.ml&tab=Policies"/.test(detail), 'Polices opens the policies of schema');
const versioned = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow'), versions: [{ref: ref('rm-1'), number: 1, state: 'registered', description: '', tags: [{key: 'stage', value: 'test'}], createdBy: 's', createdAt: '2026-11-01T12:00:00Z'}], nextVersionsCursor: null}});
expect(/data-models-a="versionTags"[^>]*data-version="1"/.test(versioned) && /stage: test/.test(versioned), 'Add tags of the connected version, with its tags');
const tagDialog = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null}, dialog: {kind: 'versionTags', version: 1, tags: 'stage=test'}});
expect(/data-models-in="tags"/.test(tagDialog), 'version tag dialogue');

// Experiments: Recent on (MLX-03) and model registration from a run only in Catalog (E6-23).
const {renderExperimentsLive} = await import(base + 'components/experiments-live.js');
const {newExperimentsState} = await import(base + 'actions/experiments-live.js');
const exp = (id, name) => ({ref: {...ref(id), kind: 'experiment'}, name, description: '', tags: [], home: ref('home'), location: '/Users/me', ownerSubjectId: 's', createdBy: 's', createdAt: '2026-11-01T12:00:00Z', updatedAt: '2026-11-01T12:00:00Z', revision: 1, canEdit: true, deletedAt: null});
const recent = renderExperimentsLive({...newExperimentsState(), status: 'ready', scope: 'recent', items: [exp('e1', 'humidity')]});
expect(/data-tracking-a="exScope" data-value="recent"/.test(recent) && /aria-checked="true"[^>]*data-tracking-a="exScope" data-value="recent"/.test(recent), 'Recent on and marked');
const register = renderExperimentsLive({...newExperimentsState(), status: 'ready', registerForm: {model: 'new', registry: 'catalog', name: ''}, modelChoices: [model('rm-1', 'flow')]});
expect(/data-tracking-in="registerName"/.test(register) && !/Workspace Model Registry|value="workspace"/.test(register), 'model registration only in Catalog');

// Search and Discover (SRH-02, GOV-01): Model is an index type and opens in Models.
const {searchParams, hrefFor, typeLabel, supportedType} = await import(base + 'services/search-api.js');
const {discoverKinds} = await import(base + 'services/discover-api.js');
expect(supportedType('Model') && searchParams({types: ['Model']}).get('types') === 'model', 'search asks model type');
expect(JSON.stringify(discoverKinds(['Models'])) === JSON.stringify({types: ['Model'], kinds: []}), 'Discover › Models pede o tipo model');
expect(hrefFor({kind: 'model', name: 'flow', resource: {kind: 'model', id: 'rm-1'}}) === '#/models?id=rm-1' && typeLabel('model') === 'Model', 'result opens the model');

// Features: Sort by Relevance/Popularity on (MLX-07), Send feedback on (MLX-05) and without the Hive Metastore that the reference retired (E6-22).
const {renderFeaturesLive} = await import(base + 'components/features-live.js');
const {newFeaturesState} = await import(base + 'actions/features-live.js');
const features = renderFeaturesLive({...newFeaturesState(), status: 'ready', sort: 'popularity'});
expect(!/Hive Metastore/.test(features), 'without Hive Metastore');
expect(/data-feature-a="ftFeedback"/.test(features), 'Send feedback ligado');
expect(/data-feature-a="ftPop" data-pop="sort"|data-pop="sort"[^>]*data-feature-a="ftPop"/.test(features) && /Sort by: Popularity/.test(features), 'Sort by on and marked');
const permPop = renderFeaturesLive({...newFeaturesState(), status: 'ready', pop: 'perm', popPos: {top: 10, left: 10, right: 16, width: 20}});
expect(/class="mlk-menu ftl-perm"[^>]*>Permissions are governed in the Catalog\./.test(permPop) && !/Datacube Catalog\. <a/.test(permPop), 'Permissions help in Catalog');
expect(/\['catalog','tag','sort','perm'\]\.includes\(el\.dataset\.pop\)/.test((await import('node:fs')).readFileSync(new URL('../src/actions/features-live.js', import.meta.url), 'utf8')), 'ftPop accepted perm');
const sortPop = renderFeaturesLive({...newFeaturesState(), status: 'ready', sort: 'popularity', pop: 'sort'});
expect(/data-feature-a="ftPick" data-key="sort" data-value="relevance"/.test(sortPop) && /aria-selected="true" data-feature-a="ftPick" data-key="sort" data-value="popularity"/.test(sortPop), 'Relevance e Popularity no menu');

// Experiments › Agents (MLX-02, E6-12): the evaluation suites and document agents, each line opening on the owner screen; Explore MLflow leads to the tab.
const agentsTab = renderExperimentsLive({...newExperimentsState(), status: 'ready', tab: 'agents', items: [
  {id: 'suite:s1', name: 'Checagem', type: 'Agent evaluation', description: '', ownerSubjectId: 's', updatedAt: '2026-11-01T12:00:00Z', readOnly: true, href: '#/aip-logic?fn=f1&view=evals'},
  {id: 'agent:a1', name: 'Notas', type: 'Classification agent', description: '', ownerSubjectId: 's', updatedAt: '2026-11-01T12:00:00Z', readOnly: true, href: '#/agents?id=a1'}]});
expect(/href="#\/aip-logic\?fn=f1&amp;view=evals">Checagem</.test(agentsTab) && /href="#\/agents\?id=a1">Notas</.test(agentsTab), 'Agents tab lines open on the owner screen');
expect(/href="#\/experiments\?tab=agents"/.test(agentsTab) && !/data-tracking-a="showTrash"/.test(agentsTab), 'Agents tab on, without the Trash of the experiments');
expect(!/data-tracking-a="exRowMenu"/.test(agentsTab), 'lines from another screen without experiment menu');
const banner = renderExperimentsLive({...newExperimentsState(), status: 'ready', items: [exp('e1', 'humidity')]});
expect(/data-tracking-a="exExplore"/.test(banner), 'Explore MLflow ligado');
const createMenu = renderExperimentsLive({...newExperimentsState(), status: 'ready', canCreate: true, menu: 'create', menuPos: {top: 0, right: 0}, items: [exp('e1', 'humidity')]});
expect(/data-tracking-a="exNewKind" data-value="agents"|data-kind="agents"[^>]*data-tracking-a="exNewKind"|data-tracking-a="exNewKind"[^>]*data-kind="agents"/.test(createMenu), 'Create › Agents ligado');

const details={model:model('rm-1','flow'),versions:[],canConfigureDeployment:true,deploymentJob:{id:'job-deploy',name:'Evaluate <candidate>'}};
const modelState=list({id:'rm-1',detail:details});
const deployment=renderModelsLive(modelState);
expect(wired(deployment,'deploymentJob')&&deployment.includes('jobs-and-pipelines?id=job-deploy')&&deployment.includes('Evaluate &lt;candidate&gt;'),'linked job and configuration available');
expect(!wired(renderModelsLive({...modelState,detail:{...details,canConfigureDeployment:false}}),'deploymentJob'),'configuration obeys server permission');
const version=renderModelsLive({...modelState,version:{number:1,state:'registered',deploymentRun:{jobId:'job-deploy',runId:'run-1',state:'queued'}}});
expect(version.includes('jobs-and-pipelines?id=job-deploy&amp;run=run-1')&&!wired(version,'deploymentJob'),'version opens registered execution');

const served=renderModelsLive({...modelState,version:{number:1,state:'registered',serving:{supported:true,enabled:true,endpoint:ref('ep-1')}}});
expect(wired(served,'serveVersion')&&wired(served,'predict'),'served version allows to stop the endpoint and test prediction');
const unsupported=renderModelsLive({...modelState,version:{number:1,state:'registered',serving:{supported:false,enabled:false,endpoint:null}}});
expect(!wired(unsupported,'serveVersion')&&!wired(unsupported,'predict'),'incompatible artifact has no prediction action');

const traces=renderModelsLive({...modelState,panel:'traces',version:{number:1,state:'registered'},traces:[{
 id:'trace-1',startedAt:'2026-11-03T13:00:00.000Z',durationMicros:300,rowCount:2,spans:[{name:'predict',offsetMicros:100,durationMicros:200}],
}]});
expect(traces.includes('panel=traces')&&traces.includes('trace-1')&&traces.includes('200 µs')&&wired(traces,'traceSearch'),'Traces exposes the real spans and search');

// DAT-248 (MLX-11): Add template tags (no tags yet), Edit description of the version and Change owner, each connected to the right dialog.
const bare = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow', {tags: [], ownerSubjectId: 'someone-else'}), versions: [], nextVersionsCursor: null}});
expect(/data-models-a="edit"[^>]*>Add tags</.test(bare), 'Add template tags without tags');
expect(!/data-models-a="changeOwner"/.test(bare) && /Only the owner, or someone who can manage permissions on the model, can change the owner/.test(bare), 'Change owner disabled, with motive, for whom the server does not accept');
const asOwner = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null, canChangeOwner: true}});
expect(/data-models-a="changeOwner"/.test(asOwner), 'Change owner on when the server accepts (owner or grant)');
const grantHolder = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow', {ownerSubjectId: 'someone-else'}), versions: [], nextVersionsCursor: null, canChangeOwner: true}});
expect(/data-models-a="changeOwner"/.test(grantHolder), 'Change owner connected to whoever has the grant without being the owner');
// Activity log (MLX-11): actual server events; no events, warning; failed, alert.
const logState = {...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null}};
const logged = renderModelsLive({...logState, activity: [{id: 'event-1', kind: 'alias_set', version: 2, actor: 's', occurredAt: '2026-11-01T12:00:00Z', detail: {alias: 'Champion'}}, {id: 'model-created', kind: 'model_created', version: null, actor: 's', occurredAt: '2026-10-01T12:00:00Z', detail: {}}]});
expect(/Alias set/.test(logged) && /Champion/.test(logged) && /Model created/.test(logged) && !/No activity recorded yet/.test(logged), 'Activity log shows incoming events');
expect(/No activity recorded yet/.test(renderModelsLive({...logState, activity: []})), 'Empty activity log warns');
expect(/role="alert"[^>]*>The activity log could not be loaded/.test(renderModelsLive({...logState, activity: [], activityError: 'x'})), 'Failed activity log warns');
const sigVersion = renderModelsLive({...logState, version: {number: 1, state: 'registered', description: '', tags: [], createdBy: 's', createdAt: '2026-11-01T12:00:00Z', signature: {inputs: {schemaVersion: '1', columns: [{name: 'temperature', type: 'double', nullable: false}]}, outputs: {schemaVersion: '1', columns: [{name: 'prediction', type: 'double', nullable: false}]}}}});
expect(sigVersion.includes('<td>temperature</td><td>double</td>'), 'version signature shows input columns');
const sample = {ref: ref('rm-1'), number: 1, state: 'registered', description: 'Série 2025', tags: [], createdBy: 's', createdAt: '2026-11-01T12:00:00Z'};
const versionPage = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null}, version: sample});
expect(/data-models-a="versionDescription"/.test(versionPage) && /Série 2025/.test(versionPage), 'Edit description of the connected version, with her description');
const descriptionDialog = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null}, version: sample, dialog: {kind: 'versionDescription', version: 1, description: 'Série 2025'}});
expect(/data-models-in="description"/.test(descriptionDialog) && /Edit description/.test(descriptionDialog), 'Version description dialog');
const ownerDialog = renderModelsLive({...list(), id: 'rm-1', panel: 'overview', signature: 'inputs', version: null, detail: {model: model('rm-1', 'flow'), versions: [], nextVersionsCursor: null}, dialog: {kind: 'changeOwner', ownerSubjectId: 's'}});
expect(/data-models-in="ownerSubjectId"/.test(ownerDialog) && /Change owner/.test(ownerDialog), 'owner exchange dialogue');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('ml-probe ok');
process.exit(0);
