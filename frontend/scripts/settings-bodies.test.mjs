// The preferences and workspace-settings bodies match the v1 schemas; the shortcut set is complete; bad input is refused before the call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {preferencesBody, workspaceSettingsBody, purgeBody} from '../src/services/preferences-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));
const server = {subjectId: 'u1', theme: 'system', locale: 'en', timezone: 'UTC', dateFormat: 'locale', shortcuts: {}, revision: 1, etag: '"1"'};

test('the preferences PUT always carries search, commandPalette and run', () => {
  const body = preferencesBody(server, {theme: 'dark'});
  ok('PreferencesRequest', body);
  assert.deepEqual(Object.keys(body.shortcuts).sort(), ['commandPalette', 'run', 'search']);
  assert.equal(body.theme, 'dark');
  ok('PreferencesRequest', preferencesBody({...server, shortcuts: {search: 'Ctrl+K'}}, {dateFormat: 'dd/MM/yyyy'}));
});
test('bad preferences are refused', () => {
  assert.throws(() => preferencesBody(server, {theme: 'blue'}));
  ok('PreferencesRequest', preferencesBody(server, {tessPanelView: 'docked', tessApprovalMode: 'auto'}));
  assert.equal(preferencesBody(server, {}).tessPanelView, undefined);
  assert.throws(() => preferencesBody(server, {tessPanelView: 'floating'}));
  assert.throws(() => preferencesBody(server, {tessApprovalMode: 'always'}));
  assert.throws(() => preferencesBody(server, {shortcuts: {search: 'banana'}}));
  assert.throws(() => preferencesBody(server, {dateFormat: 'x'}));
});
test('workspace settings body matches the schema', () => {
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({name: 'Datacube', defaultTimezone: 'UTC', timeoutSeconds: '60', maxRows: '1000', trashRetentionDays: '30', creationPermissions: {}}));
  assert.throws(() => workspaceSettingsBody({name: '', defaultTimezone: 'UTC', timeoutSeconds: 1, maxRows: 1, trashRetentionDays: 1}));
  assert.throws(() => workspaceSettingsBody({name: 'a', defaultTimezone: 'UTC', timeoutSeconds: 9999, maxRows: 1, trashRetentionDays: 1}));
});

import {destinationBody, deliveryBody, hostOf, errorText} from '../src/services/notifications-bodies.js';
import {permissionsRequest, levelsFor, levelLabel} from '../src/services/permissions-api.js';
test('notification destination bodies match the schemas for each type', () => {
  const email = {name: 'Equipe', type: 'email', host: 'smtp.example.com', port: '465', username: 'datacube', password: 's3', from: 'datacube@example.com', recipients: 'a@example.com, b@example.com'};
  ok('NotificationDestinationCreate', destinationBody(email));
  ok('NotificationDestinationUpdate', destinationBody({...email, port: '443'}));
  ok('NotificationDestinationCreate', destinationBody({name: 'Canal', type: 'slack', url: 'https://hooks.slack.com/services/T/B/x'}));
  ok('NotificationDestinationCreate', destinationBody({name: 'Hook', type: 'webhook', url: 'https://example.com/hook'}));
  assert.equal(hostOf(email), 'smtp.example.com');
  assert.equal(hostOf({type: 'slack', url: 'https://hooks.slack.com/x'}), 'hooks.slack.com');
  // R3B (ALR-10): Microsoft Teams (channel webhook URL) and PagerDuty (integration key), webhooks below as in the reference.
  ok('NotificationDestinationCreate', destinationBody({name: 'Plantão', type: 'teams', url: 'https://example.webhook.office.com/webhookb2/x'}));
  const pager = destinationBody({name: 'PD', type: 'pagerduty', integrationKey: ' a' + 'b'.repeat(31) + ' '});
  ok('NotificationDestinationCreate', pager); assert.deepEqual(pager.config, {type: 'pagerduty', integrationKey: 'a' + 'b'.repeat(31)});
  assert.equal(hostOf({type: 'pagerduty', integrationKey: 'x'}), 'events.pagerduty.com');
  assert.equal(hostOf({type: 'teams', url: 'https://example.webhook.office.com/x'}), 'example.webhook.office.com');
  assert.throws(() => destinationBody({name: 'PD', type: 'pagerduty', integrationKey: 'curta'}), /32-character/);
  assert.throws(() => destinationBody({name: 'T', type: 'teams', url: 'http://example.com/x'}), /https/);
  ok('NotificationDestination', {id: 'd1', name: 'PD', type: 'pagerduty', revision: 1, createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z'});
});
test('bad destinations are refused before the call', () => {
  const email = {name: 'x', type: 'email', host: 'h', port: 25, username: 'u', password: 'p', from: 'a@b.co', recipients: 'a@b.co'};
  assert.throws(() => destinationBody(email));
  assert.throws(() => destinationBody({...email, port: 465, password: ''}));
  assert.throws(() => destinationBody({...email, port: 465, recipients: 'nao-e-email'}));
  assert.throws(() => destinationBody({name: 'x', type: 'webhook', url: 'http://example.com'}));
  assert.throws(() => destinationBody({name: '', type: 'slack', url: 'https://a.co'}));
});
test('delivery body and permissions for destinations', () => {
  ok('NotificationDeliveryRequest', deliveryBody('d1', 'alert', 'a1'));
  ok('NotificationDeliveryRequest', deliveryBody('d1', 'job', 'j1'));
  assert.throws(() => deliveryBody('', 'job', 'j1'));
  assert.throws(() => deliveryBody('d1', 'query', 'q1'));
  assert.deepEqual(levelsFor('notification_destination'), ['run', 'manage']);
  assert.equal(levelLabel('run', 'notification_destination'), 'Can use');
  assert.equal(levelLabel('manage', 'notification_destination'), 'Can manage');
  assert.match(errorText('destination_denied', 'smtp.example.com'), /smtp\.example\.com/);
  assert.ok(permissionsRequest('notification_destination', [{principal: {kind: 'group', id: 'g1'}, level: 'run'}]).changes.length === 1);
});

// Settings › Workspace admin (DAT-272): options go on the body only when the screen changes them (the server keeps them missing) and follow schema.
const base = {name: 'Datacube', defaultTimezone: 'UTC', timeoutSeconds: 60, maxRows: 1000, trashRetentionDays: 30, creationPermissions: {}};
test('workspace options: label, formats, default catalog, tokens and verbose audit match the schema', () => {
  const plain = workspaceSettingsBody(base);
  for (const key of ['label', 'dateFormat', 'timeFormat', 'defaultCatalog', 'tokensEnabled', 'tokenUsers', 'verboseAudit']) assert.equal(key in plain, false, key);
  const full = workspaceSettingsBody({...base, label: {text: '  Produção ', color: 'coral'}, dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm:ss', defaultCatalog: ' lake ', tokensEnabled: false, tokenUsers: ['users', 'users', 'g1'], verboseAudit: true});
  ok('WorkspaceSettingsRequest', full);
  assert.deepEqual(full.label, {text: 'Produção', color: 'coral'});
  assert.equal(full.defaultCatalog, 'lake');
  assert.deepEqual(full.tokenUsers, ['users', 'g1']);
  // SET-03: Git URL allow list permission and Git URL allow list (https prefixes without user or token; repeated exits).
  const git = workspaceSettingsBody({...base, gitUrlAllowlistPermission: 'restrict_write', gitUrlAllowlist: [' https://github.com/Acervo ', 'https://github.com/Acervo', 'https://dev.azure.com/Acervo']});
  ok('WorkspaceSettingsRequest', git);
  assert.deepEqual([git.gitUrlAllowlistPermission, git.gitUrlAllowlist], ['restrict_write', ['https://github.com/Acervo', 'https://dev.azure.com/Acervo']]);
  assert.throws(() => workspaceSettingsBody({...base, gitUrlAllowlistPermission: 'everything'}), /Git URL allow list permission/);
  for (const bad of ['https://user:token@github.com/acervo', 'http://github.com/acervo', 'github.com/acervo', 'https://github.com/acervo?x=1']) assert.throws(() => workspaceSettingsBody({...base, gitUrlAllowlist: [bad]}), /not a valid URL prefix/, bad);
  // SET-26: Model registry email notifications.
  assert.equal('modelRegistryEmails' in plain, false);
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({...base, modelRegistryEmails: false}));
  assert.equal(workspaceSettingsBody({...base, dashboardEmailSubscriptions: false}).dashboardEmailSubscriptions, false);
  assert.equal(workspaceSettingsBody({...base, mlAutologging: false}).mlAutologging, false);
  assert.equal(workspaceSettingsBody({...base, modelRegistryEmails: false}).modelRegistryEmails, false);
  // Empty label is to remove the label.
  assert.equal(workspaceSettingsBody({...base, label: {text: '   ', color: 'coral'}}).label, null);
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({...base, label: null}));
  assert.throws(() => workspaceSettingsBody({...base, label: {text: 'x', color: 'red'}}));
  assert.throws(() => workspaceSettingsBody({...base, label: {text: 'x'.repeat(41), color: 'coral'}}));
  assert.throws(() => workspaceSettingsBody({...base, dateFormat: 'dd.mm.yyyy'}));
  assert.throws(() => workspaceSettingsBody({...base, timeFormat: 'hh:mm a'}));
  assert.throws(() => workspaceSettingsBody({...base, defaultCatalog: 'Lake-1'}));
  ok('WorkspacePurgeRequest', {target: 'workspace_storage'});
  ok('WorkspaceDefaults', {label: {text: 'Produção', color: 'coral'}, dateFormat: 'DD/MM/YYYY', timeFormat: 'locale', defaultCatalog: 'workspace'});
  // R5E (SET-07, SET-17, SET-19): Plotly, Ideas Portal and Help Center in the body; Purge cluster logs without timeframe.
  for (const key of ['plotlyToolbar', 'ideasPortal', 'helpCenter']) assert.equal(key in plain, false, key);
  const portals = workspaceSettingsBody({...base, plotlyToolbar: false, ideasPortal: false, helpCenter: true});
  ok('WorkspaceSettingsRequest', portals);
  assert.deepEqual([portals.plotlyToolbar, portals.ideasPortal, portals.helpCenter], [false, false, true]);
  ok('WorkspacePurgeRequest', purgeBody('cluster_logs'));
  assert.deepEqual(purgeBody('cluster_logs', '7d'), {target: 'cluster_logs'});
  ok('WorkspaceDefaults', {label: null, dateFormat: 'locale', timeFormat: 'locale', defaultCatalog: 'workspace', plotlyToolbar: false, ideasPortal: true, helpCenter: false});
});

import {setDateFormats} from '../src/core/date-format.js';
test('workspace Date format and Time format apply to the dates of every screen, and only to full dates in the interface language', () => {
  const when = new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 6)), utc = {timeZone: 'UTC'};
  const before = when.toLocaleString(undefined, utc);
  try {
    setDateFormats({dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm'});
    assert.equal(when.toLocaleString(undefined, utc), '02/01/2026 03:04');
    assert.equal(when.toLocaleDateString(undefined, utc), '02/01/2026');
    assert.equal(when.toLocaleTimeString(undefined, utc), '03:04');
    assert.equal(when.toLocaleString(undefined, {...utc, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'}), '02/01/2026 03:04');
    setDateFormats({dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm:ss.SSS'});
    assert.equal(when.toLocaleString(undefined, utc), '2026-01-02 03:04:05.006');
    // It stays as it is: another language requested by the screen (file stamp), partial date, weekday and invalid date.
    assert.equal(when.toLocaleString('sv-SE', utc), '2026-01-02 03:04:05');
    assert.equal(when.toLocaleDateString(undefined, {...utc, month: 'short', day: 'numeric'}), new Intl.DateTimeFormat(undefined, {...utc, month: 'short', day: 'numeric'}).format(when));
    assert.equal(when.toLocaleDateString(undefined, {...utc, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'}), new Intl.DateTimeFormat(undefined, {...utc, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'}).format(when));
    assert.equal(new Date('x').toLocaleString(), 'Invalid Date');
    // Only the date changes; the time is in the language format.
    setDateFormats({dateFormat: 'MM/DD/YY', timeFormat: 'locale'});
    assert.equal(when.toLocaleDateString(undefined, utc), '01/02/26');
  } finally { setDateFormats({}); }
  assert.equal(when.toLocaleString(undefined, utc), before);
});

// The Settings screens designed with the minimum screen test browser (the components import SVG and CSS).
import {spawnSync} from 'node:child_process';
const probe = code => spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', code], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
test('Settings › Workspace admin draws the live controls: label, formats, filter, tokens, purge, default catalog, verbose audit, access requests and the tokens list', () => {
  const run = probe(`
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {settingsRealContent, srDialog} = await import('./src/components/settings-real.js');
    const {identityContent, identityDialog} = await import('./src/components/identity.js');
    const ws = {name: 'Acervo', label: {text: 'Produção', color: 'coral'}, dateFormat: 'DD/MM/YYYY', timeFormat: 'locale', defaultCatalog: 'lake', tokensEnabled: true, tokenUsers: ['users'], verboseAudit: false};
    const appearance = settingsRealContent({section: 'workspace-appearance', status: 'ready', data: ws});
    assert.match(appearance, /data-in="srWsField" data-field="dateFormat"/);
    assert.match(appearance, /<option value="DD\\/MM\\/YYYY" selected>/);
    assert.match(appearance, /class="workspace-tag" data-color="coral">Produção</);
    assert.match(appearance, /data-a="srLabelEdit"/);
    assert.doesNotMatch(appearance, /aria-label="Edit Workspace Label"[^>]*disabled aria-disabled/);
    const editing = settingsRealContent({section: 'workspace-appearance', status: 'ready', data: ws, editLabel: true, labelDraft: {text: 'Produção', color: 'coral'}});
    assert.match(editing, /data-submit="srLabelSave"/);
    const tess = {on: false, current: {}, form: {vendor: 'anthropic', model: '', apiKey: ''}};
    const advanced = settingsRealContent({section: 'workspace-advanced', status: 'ready', data: {}, ws, tess});
    for (const live of ['data-in="srFilter"', 'data-a="srPurgeAsk"', 'data-submit="srCatalogSave"', 'value="lake"', 'href="#/settings?section=workspace-tess"']) assert.ok(advanced.includes(live), live);
    // SET-01: tokens, grupos restritos e auditoria detalhada saíram de Advanced e vivem só em Security.
    for (const moved of ['srTokensSwitch', 'srTokenPerms', 'srRestrictGroups', 'srVerboseSwitch']) assert.doesNotMatch(advanced, new RegExp('data-a="' + moved + '"'));
    const security = settingsRealContent({section: 'workspace-security', status: 'ready', data: ws, ws});
    for (const live of ['data-a="srTokensSwitch"', 'data-a="srTokenPerms"', 'data-a="srRestrictGroups"', 'data-a="srVerboseSwitch"', 'href="#/settings?section=profile"']) assert.ok(security.includes(live), live);
    assert.match(security, /aria-label="IP access lists"[^>]*disabled aria-disabled="true" title="Not available in this installation yet"/);
    // SET-02: limites de consulta gravados no servidor; o resto é link ou parado.
    const compute = settingsRealContent({section: 'workspace-compute', status: 'ready', data: ws, ws: {...ws, queryLimits: {timeoutSeconds: 60, maxRows: 5000}}});
    assert.match(compute, /data-submit="srLimitsSave"/); assert.match(compute, /name="timeoutSeconds"[^>]*value="60"/); assert.match(compute, /name="maxRows"[^>]*value="5000"/);
    assert.match(compute, /href="#\\/compute\\?tab=sql-warehouses"/); assert.match(compute, /aria-label="Compute policies"[^>]*disabled aria-disabled="true"/);
    // Os controles ainda sem servidor continuam na tela, parados.
    assert.match(advanced, /Permanently purge all revision history/); assert.match(advanced, /Enforce Datacube AI Gateway/);
    // R5E (SET-22): o Legacy MLflow Model Serving saiu da tela. O acesso do pessoal Datacube voltou a Advanced na SET-12, com controle ligado ao servidor.
    assert.match(advanced, /Workspace access for Datacube personnel/); assert.match(advanced, /data-a="srSupport/); assert.doesNotMatch(advanced, /Legacy MLflow Model Serving/);
    // SET-17: Purge cluster logs pede confirmação e vai ao servidor (cluster_logs).
    assert.match(advanced, /data-a="srPurgeAsk" data-target="cluster_logs" data-focus="sr-purge-logs">Purge</);
    const logs = srDialog({kind: 'purge', target: 'cluster_logs'});
    assert.match(logs, /Permanently purge cluster logs/); assert.match(logs, /run profiles of finished runs/); assert.match(logs, /data-a="srPurgeConfirm"/);
    // SET-19: Ideas Portal e Help Center são chaves do workspace com confirmação.
    assert.match(advanced, /aria-label="Authentication to Ideas Portal" aria-checked="true" data-a="srPortalAsk" data-field="ideasPortal"/);
    const helpOff = settingsRealContent({section: 'workspace-advanced', status: 'ready', data: {}, ws: {...ws, helpCenter: false}, tess});
    assert.match(helpOff, /aria-label="Authentication to Help Center" aria-checked="false" data-a="srPortalAsk" data-field="helpCenter"/);
    const portal = srDialog({kind: 'portal', field: 'ideasPortal', on: false});
    assert.match(portal, /Turn off Authentication to Ideas Portal\?/); assert.match(portal, /Ideas and votes are kept/); assert.match(portal, /data-a="srPortalConfirm"[^>]*>Confirm</);
    // SET-07: a chave do Plotly é a opção plotlyToolbar do workspace.
    assert.match(appearance, /aria-label="Plotly" aria-checked="true" data-a="srPlotlySwitch"/);
    assert.match(settingsRealContent({section: 'workspace-appearance', status: 'ready', data: {...ws, plotlyToolbar: false}}), /aria-label="Plotly" aria-checked="false" data-a="srPlotlySwitch"/);
    const filtered = settingsRealContent({section: 'workspace-advanced', status: 'ready', data: {}, ws, tess, filter: 'catalog'});
    assert.match(filtered, /Default catalog/); assert.doesNotMatch(filtered, /Auto-Enable Deletion Vectors/); assert.doesNotMatch(filtered, /<h3>Storage<\\/h3>/);
    assert.match(settingsRealContent({section: 'workspace-advanced', status: 'ready', data: {}, ws, tess, filter: 'zzz'}), /No settings match this filter/);
    assert.match(srDialog({kind: 'purge', target: 'workspace_storage'}), /data-a="srPurgeConfirm"/);
    const perms = srDialog({kind: 'tokenPerms', selected: ['g1'], groups: [{id: 'g1', name: 'Analistas'}, {id: 'g2', name: 'Curadores'}]});
    assert.match(perms, /data-submit="srTokenPermsSave"/); assert.match(perms, /value="g1" data-in="srTokenPermsPick" checked/); assert.match(perms, /value="g2" data-in="srTokenPermsPick">/);
    const notifications = settingsRealContent({section: 'workspace-notifications', view: '', status: 'ready', accessRequests: {state: 'ready', value: {destinations: [], sendToOwners: true, etag: '"1"'}}});
    assert.match(notifications, /aria-label="Enable default email destinations for access requests in UC" aria-checked="true" data-a="srAccessRequestsSwitch"/);
    assert.match(settingsRealContent({section: 'workspace-notifications', view: '', status: 'ready', accessRequests: {state: 'denied'}}), /Only metastore admins can change this setting/);
    // SET-03: Settings › Development com a regra (select + Save) e a lista (lápis, depois campo + Save + Cancel).
    const git = {...ws, gitUrlAllowlistPermission: 'restrict_all', gitUrlAllowlist: ['https://github.com/acervo', 'https://dev.azure.com/acervo']};
    const development = settingsRealContent({section: 'workspace-development', status: 'ready', data: git});
    for (const piece of ['data-submit="srGitPermSave"', '<option value="restrict_all" selected>Restrict Clone, Commit &amp; Push to Allowed Git Repositories</option>', 'Only Restrict Commit &amp; Push to Allowed Git Repositories', 'Disabled (no restrictions)', 'https://github.com/acervo, https://dev.azure.com/acervo', 'data-a="srGitListEdit"']) assert.ok(development.includes(piece), piece);
    const editingList = settingsRealContent({section: 'workspace-development', status: 'ready', data: git, editGitList: true});
    for (const piece of ['data-submit="srGitListSave"', 'value="https://github.com/acervo, https://dev.azure.com/acervo"', 'data-a="srGitListCancel"']) assert.ok(editingList.includes(piece), piece);
    assert.ok(settingsRealContent({section: 'workspace-development', status: 'ready', data: {...ws, gitUrlAllowlistPermission: 'disabled', gitUrlAllowlist: []}}).includes('Empty list'));
    const {settingsAllowed} = await import('./src/core/settings-navigation.js');
    assert.equal(settingsAllowed('workspace-development', true), true); assert.equal(settingsAllowed('workspace-development', false), false);
    // SET-26: a chave do e-mail do registro de modelos é opção do workspace; parada enquanto a configuração carrega, ligada depois.
    assert.match(notifications, /aria-label="Model registry email notifications" aria-checked="false" data-a="srModelEmailsSwitch" data-focus="sr-model-emails" disabled/);
    const modelEmails = settingsRealContent({section: 'workspace-notifications', view: '', status: 'ready', ws: {...ws, modelRegistryEmails: true}, wsState: 'ready', accessRequests: {state: 'denied'}});
    assert.match(modelEmails, /aria-label="Model registry email notifications" aria-checked="true" data-a="srModelEmailsSwitch" data-focus="sr-model-emails"><span/);
    // SET-25: Enable dashboard email subscriptions, opção do workspace (desligada aqui).
    assert.match(notifications, /aria-label="Enable dashboard email subscriptions" aria-checked="false" data-a="srDashboardEmailsSwitch" data-focus="sr-dashboard-emails" disabled/);
    assert.match(settingsRealContent({section: 'workspace-notifications', view: '', status: 'ready', ws: {...ws, dashboardEmailSubscriptions: false}, wsState: 'ready', accessRequests: {state: 'denied'}}), /aria-label="Enable dashboard email subscriptions" aria-checked="false" data-a="srDashboardEmailsSwitch" data-focus="sr-dashboard-emails"><span/);
    assert.match(settingsRealContent({section: 'workspace-notifications', view: '', status: 'ready', wsState: 'error', wsError: 'Settings unavailable', accessRequests: {state: 'denied'}}), /role="alert">Settings unavailable</);
    assert.match(identityContent({status: 'ready', view: 'overview'}), /view=tokens/);
    const tokens = identityContent({status: 'ready', view: 'tokens', tokens: [{id: 't1', name: 'CI', subjectId: 'sp1', subjectKind: 'service', scopes: [{family: 'fundacao', access: 'read'}], createdAt: '2026-11-01T00:00:00Z', expiresAt: '2026-12-01T00:00:00Z', etag: '"x"'}], principals: [{id: 'sp1', name: 'robo'}]});
    assert.match(tokens, /robo \\(service principal\\)/); assert.match(tokens, /data-a="identityTokenRevokeAsk" data-id="t1"/);
    assert.match(identityDialog({kind: 'revokeWorkspaceToken', name: 'CI', owner: 'robo'}), /data-a="identityTokenRevoke"/);
  `);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

// SET-12: Temporary support access. Read only by default; admin only checked; 1 to 7 days time; body matches contract.
import {supportAccessBody} from '../src/services/support-access-api.js';
test('the support access body is read only by default, takes 1 to 7 days and matches the contract', () => {
  const body = supportAccessBody({email: ' Support@Example.com '});
  ok('WorkspaceSupportAccessEnable', body);
  assert.deepEqual(body, {email: 'Support@Example.com', durationDays: 3, workspaceAdmin: false});
  assert.equal(supportAccessBody({email: 'a@b.co', durationDays: 7, level: 'admin'}).workspaceAdmin, true);
  ok('WorkspaceSupportAccessEnable', supportAccessBody({email: 'a@b.co', durationDays: 1}));
  for (const durationDays of [0, 8, 1.5]) assert.throws(() => supportAccessBody({email: 'a@b.co', durationDays}));
  assert.throws(() => supportAccessBody({email: 'not-an-email'}));
  assert.throws(() => supportAccessBody({email: 'a@b.co', level: 'owner'}));
});

test('SET-05: Settings › User › Notifications shows only the categories with issuer, saves the choice and keeps the rest', async () => {
  const {NOTIFICATION_CATEGORIES} = await import('../src/services/preferences-bodies.js');
  assert.deepEqual(NOTIFICATION_CATEGORIES, ['dashboardSubscriptions', 'modelVersions']);
  // No recorded choice everything goes on, and the body of PUT only takes notifications when the person already has or changes.
  assert.equal(preferencesBody(server, {theme: 'dark'}).notifications, undefined);
  const body = preferencesBody(server, {notifications: {dashboardSubscriptions: false, modelVersions: true}});
  ok('PreferencesRequest', body);
  assert.deepEqual(body.notifications, {dashboardSubscriptions: false, modelVersions: true});
  const kept = preferencesBody({...server, notifications: {dashboardSubscriptions: false, modelVersions: true}}, {theme: 'dark'});
  ok('PreferencesRequest', kept); assert.equal(kept.notifications.dashboardSubscriptions, false);
  assert.throws(() => preferencesBody(server, {notifications: {dashboardSubscriptions: 'x', modelVersions: true}}));
  const run = probe(`
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {settingsRealContent} = await import('./src/components/settings-real.js');
    const server = {subjectId: 'u1', theme: 'system', locale: 'en', timezone: 'UTC', dateFormat: 'locale', shortcuts: {}, revision: 1, etag: '"1"'};
    const page = settingsRealContent({section: 'notifications', status: 'ready', data: {...server, notifications: {dashboardSubscriptions: false, modelVersions: true}}});
    assert.match(page, /aria-label="Dashboard subscriptions" aria-checked="false" data-a="srNotifySwitch" data-field="dashboardSubscriptions"/);
    assert.match(page, /aria-label="New model versions" aria-checked="true" data-a="srNotifySwitch" data-field="modelVersions"/);
    assert.doesNotMatch(settingsRealContent({section: 'notifications', status: 'ready', data: server}), /aria-checked="false"/);
  `);
  assert.equal(run.status, 0, run.stderr);
});
