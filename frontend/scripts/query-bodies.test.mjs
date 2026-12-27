// Focal check: the bodies the editor sends match the v1 schemas (SavedQueryRequest and QueryRequest).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ref = (kind, id, version) => ({tenantId:'t', workspaceId:'w', kind, id, version});
const dataset = ref('dataset', '6e9d6391-6912-4a35-86c8-f08f04598af5', 'v1');
test('saving a query sends complete dataset references', () => {
  const body = {queryId:'query-20261023-041817', sql:'select 1', dialect:'duckdb', parameters:null, datasets:[dataset]};
  assert.ok(check('SavedQueryRequest')(body), JSON.stringify(check('SavedQueryRequest').errors));
  assert.equal(check('SavedQueryRequest')({...body, datasets:[{id:dataset.id, version:'v1'}]}), false, 'partial refs are refused');
  assert.ok(check('SavedQueryRequest')({...body, datasets:[]}), 'a query without tables (select 1) can be saved');
});
test('a new query is born saved, without SQL yet (as in Datacube)', () => {
  const body = {queryId:'query-20261102-101500-a1b2', sql:'', dialect:'duckdb', parameters:null, visualizations:[], context:{catalog:'workspace', schema:'default'}};
  assert.ok(check('SavedQueryRequest')(body), JSON.stringify(check('SavedQueryRequest').errors));
  assert.equal(check('SavedQueryRequest')({...body, sql:'x'.repeat(100001)}), false, 'SQL keeps the 100,000-character limit');
});
test('running a query sends the complete saved reference and one snapshot', () => {
  const budget = {cpuMillis:30000, memoryBytes:268435456, timeoutSeconds:60, inputBytes:1048576, outputBytes:1048576, egressHosts:[], maxCalls:0};
  const body = {query:ref('query', 'query-20261023-041817', '1'), parameters:{}, inputs:[{resource:dataset, snapshotId:'s1', digest:'sha256:' + 'a'.repeat(64)}], budget};
  assert.ok(check('QueryRequest')(body), JSON.stringify(check('QueryRequest').errors));
  assert.equal(check('QueryRequest')({...body, query:{id:'q', version:'1'}}), false, 'a partial query ref is refused');
  assert.equal(check('QueryRequest')({...body, inputs:[]}), false, 'a run needs at least one input');
});
import {parseTags, tagsRequest, filterParams, metaOf, sinceDays} from '../src/services/list-meta.js';
import {queryRow} from '../src/services/queries-api.js';
test('the tags body matches AssetTagsRequest and the filters match the list contract', () => {
  const body = tagsRequest(parseTags(' teste, vendas ,teste'));
  assert.deepEqual(body.tags, ['teste', 'vendas']);
  assert.ok(check('AssetTagsRequest')(body), JSON.stringify(check('AssetTagsRequest').errors));
  assert.ok(check('AssetTagsRequest')({tags: []}), 'an empty list clears the tags');
  assert.throws(() => parseTags(Array.from({length: 21}, (_, i) => 't' + i).join(',')));
  assert.throws(() => parseTags('x'.repeat(65)));
  assert.ok(check('AssetTags')({tags: ['teste'], revision: 2, updatedAt: '2026-10-23T12:00:00.000Z'}));
  assert.equal(filterParams({owner: 'me', tag: 'teste', sort: 'name', modifiedSince: '2026-10-16T12:00:00Z'}), '&owner=me&tag=teste&modifiedSince=2026-10-16T12%3A00%3A00Z&sort=name');
  assert.equal(filterParams({}), '');
  assert.match(sinceDays(7, Date.UTC(2026, 9, 23, 12)), /^2026-10-16T12:00:00Z$/);
});
test('list items carry owner, update time, tags and favorite', () => {
  const item = {ref: ref('query', 'q1', '1'), name: 'Pedidos por status', sql: 'select 1', dialect: 'duckdb', parameters: {schema: {columns: [{name: 'a', type: 'string', nullable: true}], schemaVersion: 'v1'}, schemaDigest: 'sha256:' + 'a'.repeat(64)}, datasets: [], revision: 1, state: 'draft', ownerSubjectId: 'sub-1', ownerDisplay: null, updatedAt: '2026-10-23T12:00:00.000Z', tags: ['teste'], favorite: false, tagsRevision: 3};
  assert.ok(check('SavedQueryListItem')(item), JSON.stringify(check('SavedQueryListItem').errors));
  assert.equal(check('SavedQueryListItem')({...item, name: undefined}), false, 'the list item carries the name of the Workspace file');
  assert.deepEqual([queryRow(item).id, queryRow(item).name], ['q1', 'Pedidos por status'], 'the Queries list shows the name, never the identifier');
  assert.deepEqual(metaOf(item), {ownerId: 'sub-1', owner: 'Unknown user', modifiedAt: item.updatedAt, tags: ['teste'], favorite: false, tagsRevision: 3});
});
// Parameters (DAT-55): names in the SQL, declared contract with the server's digest, defaults and run values.
import {createHash} from 'node:crypto';
import {scanParameters, syncParameters, saveFields, runValues, entriesFromSaved} from '../src/services/query-parameters.js';
import {historyRow} from '../src/services/query-history.js';
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}` : JSON.stringify(value);
test('{{name}} and :name are found; quotes, comments and casts are skipped', () => {
  assert.deepEqual(scanParameters('select * from t where a > {{minimo}} and b = :regiao and c = :minimo'), ['minimo', 'regiao']);
  assert.deepEqual(scanParameters("select ':x', \":y\", 1::int -- :z\n /* {{w}} */ , $q"), ['q']);
  assert.deepEqual(scanParameters('select 1'), []);
  const first = syncParameters('select {{a}}', [], () => 'id1'); assert.equal(first.entries[0].type, 'String'); assert.ok(first.changed);
  assert.equal(syncParameters('select {{a}}', first.entries, () => 'id2').changed, false);
});
test('save fields declare an InputContract with the server digest and typed defaults', async () => {
  const entries = [{name: 'minimo', type: 'Number', value: '10.5'}, {name: 'regiao', type: 'Text', value: 'norte'}, {name: 'dia', type: 'Date', value: '2026-10-23'}, {name: 'quando', type: 'Date and Time', value: '2026-10-23 09:30'}];
  const fields = await saveFields('select {{minimo}}, :regiao, :dia, :quando', entries);
  const body = {queryId: 'q1', sql: 'select {{minimo}}, :regiao, :dia, :quando', dialect: 'duckdb', ...fields};
  assert.ok(check('SavedQueryRequest')(body), JSON.stringify(check('SavedQueryRequest').errors));
  assert.equal(fields.parameters.schemaDigest, 'sha256:' + createHash('sha256').update(canonical(fields.parameters.schema)).digest('hex'));
  assert.equal(fields.parameterDefaults.minimo.type, 'decimal');
  assert.deepEqual(await saveFields('select 1', []), {parameters: null, parameterDefaults: undefined});
  const values = runValues(fields.parameters.schema.columns, entries);
  assert.ok(check('QueryRequest')({query: ref('query', 'q1', '2'), parameters: values, budget: {cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0}}), JSON.stringify(check('QueryRequest').errors));
  assert.throws(() => runValues(fields.parameters.schema.columns, [{...entries[0], value: ''}, ...entries.slice(1)]));
  assert.throws(() => runValues(fields.parameters.schema.columns, [{...entries[0], value: 'abc'}, ...entries.slice(1)]));
  const back = entriesFromSaved({parameters: fields.parameters, parameterDefaults: fields.parameterDefaults}, () => 'x');
  assert.deepEqual(back.map(e => [e.name, e.type, e.value]), [['minimo', 'Decimal', '10.5'], ['regiao', 'String', 'norte'], ['dia', 'Date', '2026-10-23'], ['quando', 'Timestamp', '2026-10-23 09:30:00']]);
});
test('a saved query with lastEditedBy/At and a history item with phase durations (or null) read as the screens need', () => {
  const saved = {ref: ref('query', 'q1', '2'), sql: 'select 1', dialect: 'duckdb', parameters: ({schema: {columns: [{name: 'sem_parametros', type: 'boolean', nullable: true}], schemaVersion: 'v1'}, schemaDigest: 'sha256:' + createHash('sha256').update(canonical({columns: [{name: 'sem_parametros', type: 'boolean', nullable: true}], schemaVersion: 'v1'})).digest('hex')}), datasets: [], revision: 1, state: 'draft', lastEditedBy: 'u1', lastEditedAt: '2026-10-23T11:00:00Z'};
  assert.ok(check('SavedQuery')(saved), JSON.stringify(check('SavedQuery').errors));
  const item = {run: ref('run', 'r1', '1'), query: ref('query', 'q1', '2'), sql: 'select 1', subjectId: 'u1', status: 'succeeded', createdAt: '2026-10-23T11:00:00Z', startedAt: '2026-10-23T11:00:01Z', finishedAt: '2026-10-23T11:00:02Z', durationMs: 900, rowCount: 1, error: null, queueDurationMs: 100, compileDurationMs: 50, executionDurationMs: 600, resultReadDurationMs: 150, rowsRead: 1000, bytesRead: 2048};
  assert.ok(check('QueryHistoryItem')(item), JSON.stringify(check('QueryHistoryItem').errors));
  const row = historyRow(item); assert.equal(row.queueDuration, 100); assert.equal(row.rowsRead, 1000); assert.equal(row.bytesRead, 2048);
  assert.equal(row.rowCount, 1); assert.equal(row.source, 'q1', 'a query without a Workspace file keeps its identifier as source');
  const named = {...item, queryName: 'Pedidos por status'};
  assert.ok(check('QueryHistoryItem')(named), JSON.stringify(check('QueryHistoryItem').errors));
  assert.equal(historyRow(named).source, 'Pedidos por status', 'Source shows the name of the query');
  const bare = historyRow({...item, queueDurationMs: null, compileDurationMs: undefined, executionDurationMs: null, resultReadDurationMs: null, rowsRead: null, bytesRead: null}); assert.equal(bare.queueDuration, null); assert.equal(bare.compileDuration, null); assert.equal(bare.rowsRead, null);
});
test('DAT-92: Cache hit turns line with Cache brand, own duration and origin', () => {
  const item = {run: ref('run', 'r2', '1'), query: ref('query', 'q1', '2'), sql: 'select 1', subjectId: 'u1', status: 'succeeded', createdAt: '2026-10-23T11:00:00Z', startedAt: null, finishedAt: '2026-10-23T11:00:00.521Z', durationMs: 521, rowCount: null, error: null, queueDurationMs: null, compileDurationMs: null, executionDurationMs: null, resultReadDurationMs: null, rowsRead: null, bytesRead: null, from_result_cache: true, cache_origin_statement_id: 'r1'};
  const row = historyRow(item); assert.equal(row.fromResultCache, true); assert.equal(row.cacheOriginStatementId, 'r1'); assert.equal(row.duration, 521);
  const miss = historyRow({...item, from_result_cache: false, cache_origin_statement_id: 'r2'}); assert.equal(miss.fromResultCache, false); assert.equal(miss.cacheOriginStatementId, null);
});

test('parameters preserve exact type, precision, seconds, labels and special names without interpolar',async()=>{
 const columns=[{name:'count',type:'integer',nullable:false},{name:'amount',type:'decimal',nullable:true,precision:8,scale:2},{name:'ratio',type:'double',nullable:true},{name:'when',type:'timestamp',nullable:true,timezone:'UTC'}],schema={schemaVersion:'v1',columns};
 const defaults={count:{type:'integer',value:'7'},amount:{type:'decimal',value:'12.34'},ratio:{type:'double',value:'1.25'},when:{type:'timestamp',value:'2026-11-01T10:20:37Z',timezone:'UTC'}},saved={parameters:{schema,schemaDigest:'sha256:'+'1'.repeat(64)},parameterDefaults:defaults,parameterLabels:{count:'Row count'}};
 const entries=entriesFromSaved(saved,()=> 'p');assert.deepEqual(runValues(columns,entries),defaults);const fields=await saveFields('SELECT :count, :amount, :ratio, :when',entries);assert.deepEqual(fields.parameters.schema,schema);assert.deepEqual(fields.parameterDefaults,defaults);assert.deepEqual(fields.parameterLabels,{count:'Row count'});
 assert.throws(()=>runValues(columns,[{...entries[0],value:'1.5'},...entries.slice(1)]));assert.throws(()=>runValues(columns,entries.map(e=>e.name==='amount'?{...e,value:'1.234'}:e)));
 const special=[{name:'__proto__',type:'String',value:"a'; DROP TABLE x; --"}],specialFields=await saveFields('SELECT :__proto__',special),values=runValues(specialFields.parameters.schema.columns,special);assert.equal(Object.hasOwn(values,'__proto__'),true);assert.equal(values.__proto__.value,special[0].value);assert.equal(Object.getPrototypeOf(values),Object.prototype);
});

test('round-trip timestamp fractional/offset and labels without inherited lookup',async()=>{
 for(const value of ['2026-11-01T10:20:37.000Z','2026-11-01T10:20:37.123Z','2026-11-01T10:20:37.123456+02:00']){
 const column={name:'at',type:'timestamp',nullable:true,timezone:'UTC'},initial={type:'timestamp',value,timezone:'UTC'},saved={parameters:{schema:{schemaVersion:'v1',columns:[column]}},parameterDefaults:{at:initial}},entries=entriesFromSaved(saved,()=> 'p');assert.deepEqual(runValues([column],entries).at,initial);assert.deepEqual((await saveFields('SELECT :at',entries)).parameterDefaults.at,initial);
 const edited=runValues([column],[{...entries[0],value:'2026-11-01 12:20:37.123'}]).at;assert.equal(edited.value,'2026-11-01T12:20:37.123Z');assert.ok(check('TypedValue')(edited));}
 for(const name of ['__proto__','constructor','toString']){const columns=[{name,type:'string',nullable:true},{name:'normal',type:'string',nullable:true}],entries=entriesFromSaved({parameters:{schema:{columns}},parameterLabels:{normal:'Normal label'}},()=> 'p');assert.equal(entries[0].title,name);assert.deepEqual((await saveFields(`SELECT :${name}, :normal`,entries)).parameterLabels,{normal:'Normal label'});}
});
import {sqlEditorTarget, reopenSaved} from '../src/services/sql-editor-reopen.js';
test('opening the SQL Editor without a query reopens the last one instead of creating another (as in Datacube)', async () => {
  const loaded = new Set(['query-a', 'query-b']), isQuery = id => loaded.has(id);
  assert.deepEqual(sqlEditorTarget({activeId:'query-a', saved:'query-b', tabs:['query-b'], isQuery}), {open:'query-a'}, 'the active query stays open');
  assert.deepEqual(sqlEditorTarget({activeId:'nb-1', saved:'query-b', tabs:['query-a'], isQuery}), {open:'query-b'}, 'from a notebook, the last query comes back');
  assert.deepEqual(sqlEditorTarget({activeId:null, saved:undefined, tabs:['query-b', 'nb-1', 'query-a'], isQuery}), {open:'query-a'}, 'otherwise the latest query tab');
  assert.deepEqual(sqlEditorTarget({activeId:null, saved:'query-20261102-053758', tabs:[], isQuery}), {fetch:'query-20261102-053758'}, 'after a reload the last query is fetched from the server');
  assert.deepEqual(sqlEditorTarget({activeId:null, saved:undefined, tabs:[], isQuery}), {fresh:true}, 'only with nothing to reopen a new query is created');
  assert.deepEqual(sqlEditorTarget({activeId:null, saved:42, tabs:[], isQuery}), {fresh:true});
  const opened = [];
  assert.equal(await reopenSaved('query-x', async id => { opened.push(id); }), 'open');
  assert.deepEqual(opened, ['query-x']);
  const failing = status => async () => { throw Object.assign(new Error('x'), {status}); };
  assert.equal(await reopenSaved('query-x', failing(404)), 'fresh', 'a deleted query gives way to a new one');
  assert.equal(await reopenSaved('query-x', failing(403)), 'fresh', 'a query no longer visible gives way to a new one');
  await assert.rejects(reopenSaved('query-x', failing(503)), /x/, 'any other failure is shown, nothing is created');
});
import {profileView} from '../src/services/query-history.js';
import {renderHistoryDetails} from '../src/components/query-history-details.js';
test('DAT-275 (SQL-24): View Query Profile only with server profile; operators in order of plan, with depth, part of time and details', () => {
  const item = {run: ref('run', 'r3', '1'), query: ref('query', 'q1', '2'), sql: 'select regiao, count(*) from t group by 1', subjectId: 'u1', status: 'succeeded', createdAt: '2026-10-23T11:00:00Z', startedAt: '2026-10-23T11:00:01Z', finishedAt: '2026-10-23T11:00:02Z', durationMs: 900, rowCount: 2, error: null, hasProfile: true};
  assert.ok(check('QueryHistoryItem')(item), JSON.stringify(check('QueryHistoryItem').errors));
  assert.equal(historyRow(item).hasProfile, true);
  assert.equal(historyRow({...item, hasProfile: undefined}).hasProfile, false, 'without the server tag the button is turned off');
  const body = {runId: 'r3', measuredAt: '2026-10-23T11:00:02Z', totalTimeUs: 2500, cpuTimeUs: 1800, rowsReturned: 2, rowsScanned: 6, peakMemoryBytes: 4886528, truncated: false, operators: [
    {id: 0, parent: null, name: 'ORDER_BY', timeUs: 300, rows: 2, rowsScanned: 0, details: [{key: 'Order By', value: 'regiao ASC'}]},
    {id: 1, parent: 0, name: 'HASH_GROUP_BY', timeUs: 900, rows: 2, rowsScanned: 0, details: []},
    {id: 2, parent: 1, name: 'SEQ_SCAN', timeUs: 1800, rows: 6, rowsScanned: 6, details: [{key: 'Table', value: 't'}, {key: 'Filters', value: 'valor>3 <script>'}]},
  ]};
  assert.ok(check('QueryProfile')(body), JSON.stringify(check('QueryProfile').errors));
  const view = profileView(body);
  assert.deepEqual(view.operators.map(o => [o.name, o.depth, Math.round(o.share * 100)]), [['ORDER_BY', 0, 10], ['HASH_GROUP_BY', 1, 30], ['SEQ_SCAN', 2, 60]]);
  for (const broken of [{...body, operators: []}, {...body, totalTimeUs: -1}, {...body, operators: [{...body.operators[1], id: 0}]}, {...body, operators: [body.operators[0], {...body.operators[1], parent: 1}]}]) assert.throws(() => profileView(broken), /incompatible query profile/);
  const details = {id: 'r3', name: 'select', profileAvailable: true, profile: view, statementText: 'select 1'};
  const html = renderHistoryDetails({details, detailStatus: 'success', detailMode: 'profile'});
  assert.match(html, /aria-label="Query profile"/);
  assert.match(html, /<dt>Total time<\/dt><dd>2\.5 ms<\/dd>/);
  assert.match(html, /<dt>Peak memory<\/dt><dd>4\.7 MiB<\/dd>/);
  assert.match(html, /class="history-profile-op" style="--depth:2"><span>SEQ_SCAN<\/span><details><summary>Details<\/summary><dl><dt>Table<\/dt><dd>t<\/dd><dt>Filters<\/dt><dd>valor&gt;3 &lt;script&gt;<\/dd>/);
  assert.match(html, /style="--share:60%"/);
  assert.match(html, /6 scanned/);
  assert.doesNotMatch(html, /synthetic/i);
  assert.match(html, /data-a="historyShowProfile" aria-current="true">View Query Profile/, 'the button is turned on with profile');
  assert.match(renderHistoryDetails({details: {...details, profile: null}, detailStatus: 'success', detailMode: 'profile', profileStatus: 'loading'}), /role="status">Loading query profile/);
  assert.match(renderHistoryDetails({details: {...details, profile: null}, detailStatus: 'success', detailMode: 'profile', profileStatus: 'error', profileError: 'This run is not in your query history.'}), /role="alert"><p>This run is not in your query history\.<\/p><button data-a="historyShowProfile">Try again/);
  assert.match(renderHistoryDetails({details: {...details, profileAvailable: false, profile: null}, detailStatus: 'success', detailMode: 'summary'}), /data-a="historyShowProfile" aria-current="false" disabled>View Query Profile/, 'without server profile the button is turned off');
});
test('DAT-275 (SQL-04): SQL Editor snippet appears in Query History with SQL of the snippet and, in Source, saves the query from where it came out', () => {
  const item = {run: ref('run', 'r4', '1'), query: ref('query', 'sample-editor-0123456789abcdef0123456789abcdef0123456789abcdef', '1'), queryName: 'Pedidos por região', sql: 'SELECT count(*) AS n FROM t', subjectId: 'u1', status: 'succeeded', createdAt: '2026-10-23T11:00:00Z', startedAt: null, finishedAt: null, durationMs: null, rowCount: 1, error: null, source: 'query', originQuery: ref('query', 'q-pedidos', '3')};
  assert.ok(check('QueryHistoryItem')(item), JSON.stringify(check('QueryHistoryItem').errors));
  const row = historyRow(item);
  assert.deepEqual([row.name, row.source, row.sourceHref, row.queryId, row.queryVersion], ['SELECT count(*) AS n FROM t', 'Pedidos por região', '#/editor?id=q-pedidos', 'q-pedidos', '3']);
  // Old, unrecorded thread or query that the person no longer reads: Source only says it came from the editor, without link or Open in SQL Editor.
  const orphan = historyRow({...item, queryName: null, originQuery: null});
  assert.deepEqual([orphan.source, orphan.sourceHref, orphan.queryId], ['SQL editor', null, null]);
  assert.match(renderHistoryDetails({details: {...orphan, profileAvailable: false, profile: null}, detailStatus: 'success', detailMode: 'summary'}), /^(?![\s\S]*historyOpenQuery)/);
  assert.match(renderHistoryDetails({details: {...row, profileAvailable: false, profile: null}, detailStatus: 'success', detailMode: 'summary'}), /data-a="historyOpenQuery" data-id="q-pedidos">Open in SQL Editor/);
});
