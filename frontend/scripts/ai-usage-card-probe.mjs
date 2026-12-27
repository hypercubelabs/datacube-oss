// Screen Proof (Node with DOM minimum) of DAT-248 (CON-12 slice 2): Anthropic/OpenAI card calls for those who read the gateway table, the form asks only name and
// Admin API key (password field), The test shows the closed credential code and the system.ai.gateway_usage table appears in the catalog. Round by ai-usage-card.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/data-ingestion'});
globalThis.Element ??= class Element {};
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 30));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const {ingestionIndex, activeCard} = await import(base + 'components/ingestion-index.js');
const {aiUsagePage} = await import(base + 'components/ai-usage.js');
const {AI_USAGE_SOURCES, GATEWAY_USAGE_SQL} = await import(base + 'services/ai-usage-api.js');
S.ui.route = 'data-ingestion'; S.ui.params = {};

// Card: Off without table (not admin), connected with it.
{
  expect(Object.keys(AI_USAGE_SOURCES).join() === 'databricks-anthropic,databricks-openai', 'the two provider cards are not mapped');
  expect(!activeCard('databricks-anthropic', {}) && !activeCard('databricks-openai', {aiUsage: {available: false}}), 'the card is on without the gateway table');
  expect(activeCard('databricks-anthropic', {aiUsage: {available: true}}) && activeCard('databricks-openai', {aiUsage: {available: true}}), 'the card is off for an admin');
  const html = ingestionIndex({view: 'index', receiptsStatus: 'success', receipts: [], aiUsage: {available: true}});
  expect(/data-a="ingestionChoose" data-id="databricks-anthropic"/.test(html), 'the Anthropic card is not selectable for an admin');
}

// Form: name and key (password, unfilled), provider connections, closed code test and gateway table as source without credentials.
{
  const u = {status: 'ready', provider: 'anthropic', connections: [{id: 'c1', provider: 'anthropic', name: 'Org A'}, {id: 'c2', provider: 'openai', name: 'Org B'}], tests: {}, busy: false, error: null};
  let html = aiUsagePage(u);
  expect(/<input name="adminApiKey" type="password"[^>]*autocomplete="new-password"/.test(html), 'the key field is not a password field');
  expect(html.includes('data-submit="aiUsageConnect"') && html.includes('Org A') && !html.includes('Org B'), 'the form or the provider connections are wrong');
  expect(html.includes('system.ai.gateway_usage') && html.includes('data-a="aiUsageQuery"'), 'the gateway table is not offered without a key');
  u.tests.c1 = {connectionId: 'c1', state: 'failed', code: 'credential_unverified', availableSource: 'system.ai.gateway_usage'};
  html = aiUsagePage(u);
  expect(html.includes('role="status"') && !html.includes('credential_unverified'), 'the closed credential code is not shown as text');
  expect(/FROM system\.ai\.gateway_usage/.test(GATEWAY_USAGE_SQL), 'the sample query does not read the gateway table');
  expect(aiUsagePage({status: 'loading'}).includes('ai-usage') && aiUsagePage({status: 'error', error: 'x'}).includes('aiUsageRetry'), 'loading or error state is missing');
}

// Catalog: The system table appears only for those who can read it.
{
  const calls = [];
  globalThis.fetch = async url => {
    const path = String(url);
    calls.push(path);
    const json = body => ({ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), json: async () => body, text: async () => JSON.stringify(body)});
    if (path.endsWith('/v1/system-tables')) return json({items: globalThis.__systemItems});
    return json({items: [], nextCursor: null});
  };
  const {catalogApi} = await import(base + 'services/catalog-api.js');
  globalThis.__systemItems = [{catalog: 'system', schema: 'ai', name: 'gateway_usage', comment: 'AI Gateway usage', readable: true, columns: [{name: 'model', type: 'string', comment: 'Model'}, {name: 'input_tokens', type: 'long', comment: 'In'}]}];
  try {
    expect((await catalogApi.listCatalogs()).some(c => c.name === 'system'), 'the system catalog is missing for an admin');
    expect((await catalogApi.listSchemas('system'))[0]?.name === 'ai', 'the ai schema is missing');
    expect((await catalogApi.listTables('system', 'ai'))[0]?.id === 'system.ai.gateway_usage', 'the gateway table is missing');
    const detail = await catalogApi.getTable('system.ai.gateway_usage');
    expect(detail.columns.map(c => c.name).join() === 'model,input_tokens' && detail.tableType === 'System' && detail.metadataWritable === false, 'the table detail is wrong');
    globalThis.__systemItems = [];
    expect(!(await catalogApi.listCatalogs()).some(c => c.name === 'system'), 'the system catalog shows for a non-admin');
  } catch (error) { failures.push('catalog: ' + (error?.message || error)); }
}
if (failures.length) { console.log(failures.join('\n')); process.exit(1); }
console.log('ai-usage-card-probe: ok');
process.exit(0);
