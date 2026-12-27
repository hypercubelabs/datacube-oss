// DAT-248 round 2 (R2B) of Settings: bodies checked with the schemas v1 and screens with the controls connected (not stopped).
// SET-16 purge revision history, SET-14 restrict sharing, SET-29 Authentication mode from webhook, SET-09 workspace theme.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {workspaceSettingsBody, purgeBody, REVISION_TIMEFRAMES, dashboardThemeBody} from '../src/services/preferences-bodies.js';
import {destinationBody} from '../src/services/notifications-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));
const bad = (name, body) => assert.ok(!ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(body));
const probe = code => spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', code], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
const base = {name: 'Acervo', defaultTimezone: 'UTC', timeoutSeconds: 300, maxRows: 10000, trashRetentionDays: 30, creationPermissions: {}};

test('SET-16: the body of history purge takes timeframe; the trash does not', () => {
  for (const timeframe of REVISION_TIMEFRAMES) ok('WorkspacePurgeRequest', purgeBody('revision_history', timeframe));
  ok('WorkspacePurgeRequest', purgeBody('workspace_storage'));
  assert.deepEqual(purgeBody('workspace_storage', '7d'), {target: 'workspace_storage'});
  assert.throws(() => purgeBody('revision_history'));
  assert.throws(() => purgeBody('revision_history', '1y'));
  assert.throws(() => purgeBody('everything', '7d'));
});

test('SET-14: Restrict sharing saves the group list; system groups are refused before call', () => {
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({...base, restrictSharingGroups: ['analistas', 'analistas']}));
  assert.deepEqual(workspaceSettingsBody({...base, restrictSharingGroups: ['analistas', 'analistas']}).restrictSharingGroups, ['analistas']);
  assert.throws(() => workspaceSettingsBody({...base, restrictSharingGroups: ['users']}));
  assert.throws(() => workspaceSettingsBody({...base, restrictSharingGroups: ['admin']}));
});

test('SET-29: webhook with No Auth or Basic Auth matches schema; incomplete pair and ":" on user are refused', () => {
  ok('NotificationDestinationCreate', destinationBody({name: 'Hook', type: 'webhook', url: 'https://example.com/hook', auth: 'none', username: 'ignorado', password: 'ignorada'}));
  assert.deepEqual(destinationBody({name: 'Hook', type: 'webhook', url: 'https://example.com/hook', auth: 'none', username: 'x'}).config, {type: 'webhook', url: 'https://example.com/hook'});
  const basic = destinationBody({name: 'Hook', type: 'webhook', url: 'https://example.com/hook', auth: 'basic', username: ' datacube ', password: 'segredo'});
  ok('NotificationDestinationCreate', basic); ok('NotificationDestinationUpdate', basic);
  assert.deepEqual(basic.config, {type: 'webhook', url: 'https://example.com/hook', username: 'datacube', password: 'segredo'});
  assert.throws(() => destinationBody({name: 'Hook', type: 'webhook', url: 'https://example.com/hook', auth: 'basic', username: 'a:b', password: 'x'}));
  assert.throws(() => destinationBody({name: 'Hook', type: 'webhook', url: 'https://example.com/hook', auth: 'basic', username: 'a', password: ''}));
  bad('NotificationDestinationCreate', {name: 'Hook', type: 'webhook', config: {type: 'webhook', url: 'https://example.com/hook', username: 'a'}});
  bad('NotificationDestinationCreate', {name: 'Hook', type: 'slack', config: {type: 'slack', url: 'https://example.com/hook', username: 'a', password: 'b'}});
});

test('a tela liga Timeframe + Purge, Edit groups e Authentication mode ao servidor', () => {
  const run = probe(`
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {settingsRealContent, srDialog} = await import('./src/components/settings-real.js');
    const ws = {name: 'Acervo', label: null, dateFormat: 'locale', timeFormat: 'locale', defaultCatalog: 'workspace', tokensEnabled: true, tokenUsers: ['users'], verboseAudit: false, restrictSharingGroups: ['analistas'], dashboardTheme: null};
    const tess = {on: false, current: {}, form: {vendor: 'anthropic', model: '', apiKey: ''}};
    const advanced = settingsRealContent({section: 'workspace-advanced', status: 'ready', data: {}, ws, tess, revisionTimeframe: '7d'});
    assert.match(advanced, /data-in="srRevisionTimeframe"/); assert.match(advanced, /<option value="7d" selected>7 days and older</);
    assert.match(advanced, /data-a="srPurgeAsk" data-target="revision_history"/);
    assert.doesNotMatch(advanced, /aria-label="Timeframe"[^>]*disabled aria-disabled/);
    assert.match(settingsRealContent({section: 'workspace-security', status: 'ready', data: {}, ws}), /1 group denied<button type="button" class="icon-btn" aria-label="Edit groups" data-a="srRestrictGroups"/);
    const purge = srDialog({kind: 'purge', target: 'revision_history', timeframe: '7d'});
    assert.match(purge, /Permanently purge all revision history/); assert.match(purge, /saved 7 days and older/); assert.match(purge, /data-a="srPurgeConfirm"/);
    const restrict = srDialog({kind: 'restrictGroups', selected: ['g1'], groups: [{id: 'g1', name: 'Analistas'}, {id: 'g2', name: 'Curadores'}]});
    assert.match(restrict, /data-submit="srRestrictSave"/); assert.match(restrict, /value="g1" data-in="srRestrictPick" checked/); assert.match(restrict, /value="g2" data-in="srRestrictPick">/);
    const draft = {type: 'webhook', name: 'Hook', url: 'https://example.com', auth: 'none'};
    const none = srDialog({kind: 'destination', mode: 'add', draft});
    assert.match(none, /<select name="auth" data-in="srDraftAuth">/); assert.doesNotMatch(none, /name="username"/);
    const basic = srDialog({kind: 'destination', mode: 'add', draft: {...draft, auth: 'basic'}});
    assert.match(basic, /<option value="basic" selected>Basic Auth</); assert.match(basic, /name="username"/); assert.match(basic, /name="password" type="password" value=""/);
    // R3B (ALR-10): PagerDuty e Microsoft Teams são tipos ligados, com a chave de integração e a URL do webhook.
    assert.doesNotMatch(none, /<option value="(pagerduty|teams)"[^>]*disabled/); assert.match(none, /<option value="pagerduty">PagerDuty</); assert.match(none, /<option value="teams">Microsoft Teams</);
    const pager = srDialog({kind: 'destination', mode: 'add', draft: {type: 'pagerduty', name: 'PD', integrationKey: ''}});
    assert.match(pager, /<option value="pagerduty" selected>PagerDuty</); assert.match(pager, /name="integrationKey"/); assert.match(pager, /events\.pagerduty\.com/);
    const teams = srDialog({kind: 'destination', mode: 'add', draft: {type: 'teams', name: 'Canal', url: ''}});
    assert.match(teams, /<option value="teams" selected>Microsoft Teams</); assert.match(teams, /name="url" type="url"/);
  `);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('SET-09: Workspace theme matches with schema; color outside #RRGGBB, alignment and large palette are refused', () => {
  const theme = dashboardThemeBody({canvasBackground: '#f5f5f5', widgetBackground: '', widgetBorder: ' ', fontColor: '#1B3139', selection: '#2272b4', titleAlignment: 'center', categoricalColors: '#2272B4, #e8590c,#00A972'});
  assert.deepEqual(theme, {canvasBackground: '#F5F5F5', widgetBackground: null, widgetBorder: null, fontColor: '#1B3139', selection: '#2272B4', titleAlignment: 'center', categoricalColors: ['#2272B4', '#E8590C', '#00A972']});
  ok('WorkspaceDashboardTheme', theme);
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({...base, dashboardTheme: theme}));
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({...base, dashboardTheme: null}));
  assert.equal(workspaceSettingsBody(base).dashboardTheme, undefined);
  assert.throws(() => dashboardThemeBody({...theme, fontColor: 'red'}));
  assert.throws(() => dashboardThemeBody({...theme, canvasBackground: '#fff'}));
  assert.throws(() => dashboardThemeBody({...theme, titleAlignment: 'justify'}));
  assert.throws(() => dashboardThemeBody({...theme, categoricalColors: Array(21).fill('#000000')}));
  assert.throws(() => dashboardThemeBody({...theme, categoricalColors: '#000000; background:url(x)'}));
  bad('WorkspaceDashboardTheme', {...theme, fontColor: 'red;background:url(x)'});
});

test('SET-09: Add/Edit/Remove on and the dashboard canvas uses the theme', () => {
  const run = probe(`
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {settingsRealContent, srDialog} = await import('./src/components/settings-real.js');
    const w = {name: 'Acervo', label: null, dateFormat: 'locale', timeFormat: 'locale', dashboardTheme: null};
    const none = settingsRealContent({section: 'workspace-appearance', status: 'ready', data: w});
    assert.match(none, /Not configured<.span><button type="button" class="btn" data-a="srThemeEdit" data-focus="sr-theme-edit">Add</);
    const theme = {canvasBackground: '#F5F5F5', widgetBackground: null, widgetBorder: null, fontColor: null, selection: '#2272B4', titleAlignment: 'center', categoricalColors: ['#E8590C']};
    const set = settingsRealContent({section: 'workspace-appearance', status: 'ready', data: {...w, dashboardTheme: theme}});
    assert.match(set, /data-a="srThemeEdit"[^>]*>Edit</); assert.match(set, /data-a="srThemeRemove"/); assert.match(set, /settings-theme-swatch" style="background:#E8590C"/);
    const dialog = srDialog({kind: 'dashboardTheme', mode: 'add', draft: {canvasBackground: '', widgetBackground: '', widgetBorder: '', fontColor: '', selection: '', titleAlignment: 'left', categoricalColors: ''}});
    assert.match(dialog, /data-submit="srThemeSave"/); assert.match(dialog, /Add workspace theme/); assert.match(dialog, /name="categoricalColors"/);
    for (const field of ['canvasBackground', 'widgetBackground', 'widgetBorder', 'fontColor', 'selection']) assert.match(dialog, new RegExp('name="' + field + '"[^>]*data-in="srThemeDraft"'));
    const {sessionInfo} = await import('./src/core/session-info.js');
    sessionInfo.setWorkspaceDefaults({dashboardTheme: {...theme, fontColor: 'red;background:url(x)', categoricalColors: ['#E8590C', 'url(x)']}});
    const {dashboardThemeAttrs} = await import('./src/core/dashboard-theme.js');
    const attrs = dashboardThemeAttrs();
    assert.match(attrs, /data-title-align="center"/); assert.match(attrs, /--dash-canvas-bg:#F5F5F5/); assert.match(attrs, /--chart-1:#E8590C;--chart-2:#E8590C/);
    assert.doesNotMatch(attrs, /url|red/);
    sessionInfo.setWorkspaceDefaults({});
    assert.equal(dashboardThemeAttrs(), '');
  `);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('SET-28: e-mails operating save in lowercases without repeating; invalid and above 20 are refused before call', () => {
  ok('WorkspaceSettingsRequest', workspaceSettingsBody({...base, operationalEmails: ['Ops@Example.com', 'ops@example.com', 'sre@example.com']}));
  assert.deepEqual(workspaceSettingsBody({...base, operationalEmails: ['Ops@Example.com', 'ops@example.com']}).operationalEmails, ['ops@example.com']);
  assert.throws(() => workspaceSettingsBody({...base, operationalEmails: ['sem-arroba']}));
  assert.throws(() => workspaceSettingsBody({...base, operationalEmails: Array.from({length: 21}, (_, i) => `u${i}@example.com`)}));
  assert.deepEqual(workspaceSettingsBody({...base, operationalEmails: []}).operationalEmails, []);
});

test('SET-28: Add, list and remove e-mail operating on screen', () => {
  const run = probe(`
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {settingsRealContent} = await import('./src/components/settings-real.js');
    const ws = {name: 'A', operationalEmails: ['ops@example.com']};
    const html = settingsRealContent({section: 'workspace-notifications', status: 'ready', data: ws, ws});
    assert.match(html, /ops@example.com/); assert.match(html, /data-a="srOpEmailRemove" data-email="ops@example.com"/); assert.match(html, /data-a="srOpEmailStart"[^>]*>Add</);
    assert.doesNotMatch(html, /<button type="button" class="btn" disabled[^>]*>Add</);
    const form = settingsRealContent({section: 'workspace-notifications', status: 'ready', data: ws, ws, addOpEmail: true});
    assert.match(form, /data-submit="srOpEmailSave"/); assert.match(form, /type="email" name="email"/);
  `);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
