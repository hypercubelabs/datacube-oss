// Draws the Tess chat from a state in Node (loader/dom-stub) and exits non-zero on the first thing missing.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/home'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't', groups: ['admin']}, logout() {}});
await import(base + 'product/boot.js');
const {tcState, chatContext} = await import(base + 'core/tess-chat-state.js');
const {renderShell} = await import(base + 'shell/layout.js');
const {userPreferences, setUserPrefs} = await import(base + 'core/theme.js');
const {customizationSection} = await import(base + 'components/tess-chat.js');
const {fileNotice} = await import(base + 'components/editor-file-notice.js');
const fails = [];
const expect = (ok, text) => { if (!ok) fails.push(text); };
const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: 'v1'});

S.ui.route = 'home'; S.ui.params = {};
let html = renderShell();
expect(html.includes('data-a="tcToggle"'), 'top button opens the Tess panel on Home');
expect(!html.includes('data-tess-panel'), 'panel is closed at first');
const tc = tcState();
tc.open = true;
html = renderShell();
expect(html.includes('data-tess-panel') && html.includes('has-tess'), 'panel opens in the shell');
expect(html.includes('@ for objects, / for commands, ↑↓ for history'), 'composer placeholder');
expect(html.includes('Always review the accuracy of responses.'), 'footer');
expect(html.includes('What can Tess do?'), 'suggestions of the empty state');
expect(html.includes('tc-suggest-row') && !html.includes('tc-suggest-col') && html.includes('tc-empty-cube') && html.includes('data-tess="think"'), 'empty state: pill suggestions and the animated cube');
expect(html.includes('class="icon-btn tc-icon-btn" data-a="tcNew"') && html.includes('M11.3 1.9'), 'new chat uses the pencil icon');
expect(chatContext().defaultApproval === 'auto', 'Auto-approve is the default mode');
S.ui.route = 'catalog'; expect(renderShell().includes('Find tables I can use'), 'suggestions change with the screen');
S.ui.route = 'home';

const msg = (id, role, content, extra = {}) => ({id, role, content, sources: [], ...extra});
tc.conv = {ref: ref('conversation', 'c1'), title: 'Contar pedidos', approvalMode: 'ask', etag: '"1"', messages: [
  msg('m1', 'user', 'Quantos pedidos?'),
  msg('m2', 'assistant', 'A tabela `main.sales.pedidos` tem **3 pedidos**', {
    sources: [{resource: ref('dataset', 'd1'), kind: 'dataset'}], feedback: 'good', followUps: ['Mostre por mês'],
    steps: [{kind: 'thought', title: 'Thoughts', state: 'done'}, {kind: 'tool', title: 'Count orders', state: 'done', input: {sql: 'SELECT count(*) FROM pedidos'}, output: {columns: ['n'], rows: [[3]]}, startedAt: '2026-10-27T10:00:00Z', durationMs: 30000}]}),
]};
tc.labels.set('d1', {name: 'main.sales.pedidos', href: '#/catalog?table=main.sales.pedidos'});
tc.openSteps.add('m2'); tc.openTools.add('m2:1');
html = renderShell();
expect(html.includes('Contar pedidos'), 'title of the conversation');
expect(html.includes('Thought process') && html.includes('tc-tl-list'), 'steps summary: Thought process with the timeline');
expect(html.includes('Count orders') && html.includes('class="tc-tl-card"'), 'timeline card for a step without a known tool uses its title');
expect(html.includes('1 source') && html.includes('Tables (1)') && html.includes('class="tc-sources"'), 'compact sources: N sources and the origin chip');
expect(html.includes('class="tc-chip" href="#/catalog?table=main.sales.pedidos"'), 'object chip in the answer');
expect(html.includes('Mostre por mês'), 'follow-up');
expect(html.includes('aria-label="Good response"') && !html.includes('aria-label="Bad response"'), 'voting hides the other thumb');
expect(!html.includes('Fork conversation from here'), 'message menu is closed');
tc.menu = {type: 'msg', id: 'm2'};
html = renderShell();
expect(html.includes('Fork conversation from here') && html.includes('Copy debug info'), 'message menu');

// Ask first: a read step waits for Approve/Reject; a proposal waits in Actions and only shows its chip.
const savedMessages = tc.conv.messages;
tc.conv.messages = [msg('m1', 'user', 'Leia a entrega'), msg('m3', 'assistant', 'Waiting for your approval: Ler objeto.', {steps: [{id: 'inv1.0', kind: 'tool', title: 'Ler objeto', state: 'awaiting_approval', toolName: 'object', input: '{}', output: 'Waiting for your approval'}]})];
html = renderShell();
expect(html.includes('data-a="tcStepApprove" data-id="inv1.0"') && html.includes('data-a="tcStepReject" data-id="inv1.0"') && html.includes('>Approve<') && html.includes('>Reject<'), 'a waiting read step shows Approve and Reject');
expect(!/data-a="tcStepApprove"[^>]*disabled/.test(html), 'Approve is not disabled while idle');
tc.conv.messages = [msg('m1', 'user', 'Mude a data'), msg('m4', 'assistant', 'Proposta criada', {steps: [{id: 'inv2.0', kind: 'tool', title: 'Propor ação', state: 'awaiting_approval', toolName: 'propose_action', input: '{}', output: 'Proposal p-9 created; waiting for human approval'}]})];
html = renderShell();
expect(html.includes('href="#/actions?p=p-9"') && !html.includes('data-a="tcStepApprove"'), 'a proposal links to its approval in Actions and has no step buttons');
if (process.env.DBG) { const at = html.indexOf('<article class="tc-answer'); console.log(html.slice(at, at + 2000)); }
tc.conv.messages = savedMessages;

Object.assign(tc, {menu: null, busy: true, startedAt: Date.now() - 2000, pending: 'E por mês?', queue: [{text: 'x'}]});
html = renderShell();
expect(html.includes('tc-tl-title">Thinking<'), 'timeline "Thinking" while running');
expect(!html.includes('Thinking …') && !html.includes('data-tc-timer') && !html.includes('tc-stop-link') && !html.includes('tc-thinking'), 'no old Thinking … Ns block and no red Stop link while running');
expect((html.match(/data-a="tcStop"/g) || []).length === 1, 'only the composer stop button');
expect(html.includes('data-a="tcStop"') && html.includes('Queue follow-ups') && html.includes('Ask first'), 'stop, queue and approval while running');
Object.assign(tc, {busy: false, pending: '', queue: [], runError: 'Tess is not available in this installation: no AI model is set up. Ask a workspace admin to turn it on in Settings › Workspace admin › Tess.'});
html = renderShell();
expect(html.includes('Tess could not answer') && html.includes('Workspace admin'), 'real refusal text is shown');
tc.runError = null;

tc.list = {status: 'ready', error: null, q: '', nextCursor: null, items: [
  {ref: ref('conversation', 'c1'), title: 'Contar pedidos', summary: 'Tem 3 pedidos', pinned: true, running: false, updatedAt: new Date(Date.now() - 2 * 86400000).toISOString()},
  {ref: ref('conversation', 'c2'), title: 'Outra', summary: '', pinned: false, running: true, updatedAt: new Date().toISOString()}]};
tc.menu = {type: 'history'};
html = renderShell();
expect(html.includes('tc-pop-anchor') && html.includes('class="tc-pop tc-history"'), 'history popover is anchored to the header');
expect(html.includes('Chat history') && html.includes('Search chats') && html.includes('>2d<'), 'history popover with age');
expect(!html.includes('tc-item-sub') && !html.includes('Tem 3 pedidos') && !html.includes('Running …'), 'history popover rows are title and age only');
tc.menu = {type: 'item', id: 'c1'};
// Conversation tabs: one per open chat, state dot, ⋮ with the history actions, × closes the tab; Side and Docked both show them.
tc.menu = null; tc.tabs = ['c1', 'c2']; tc.tabTitles = {c1: 'Contar pedidos', c2: 'Outra'};
html = renderShell();
expect(html.includes('role="tablist"') && html.includes('data-tab="c1"') && html.includes('data-tab="c2"'), 'a tab per open conversation');
expect((html.match(/data-a="tcTabClose"/g) || []).length === 2 && html.includes('data-a="tcTabOpen" data-id="c2"'), 'each tab has open and close');
expect(html.includes('aria-selected="true" data-tab="c1"') && html.includes('aria-selected="false" data-tab="c2"'), 'the open conversation is the selected tab');
expect(html.includes('tc-dot running') && html.includes('tc-dot idle'), 'state dot: running (c2) and idle (c1)');
tc.menu = {type: 'item', id: 'c2'}; html = renderShell();
expect(html.includes('tc-tabs-wrap') && ['Pin', 'Rename', 'Make a copy', 'Delete'].every(word => html.includes('>' + word + '<')), 'tab ⋮ menu has the history actions');
tc.menu = null; tc.conv = null; html = renderShell();
expect(html.includes('tc-tab active') && html.includes('>New chat<'), 'a new chat is its own tab');
tc.conv = {ref: ref('conversation', 'c1'), title: 'Contar pedidos', approvalMode: 'ask', etag: '"1"', messages: savedMessages};
tc.tabs = []; expect(!renderShell().includes('role="tablist"'), 'no strip while no tab is open');
tc.tabs = ['c1'];
{ const prev = userPreferences(); setUserPrefs({...(prev || {}), tessPanelView: 'docked'}); const docked = renderShell(); expect(docked.includes('tc-docked') && docked.includes('role="tablist"'), 'Docked shows the tabs too'); setUserPrefs(prev); }
tc.tabs = [];
tc.menu = {type: 'at'}; tc.recentObjects = [{id: 'r1', name: 'pedidos', type: 'Table'}];
html = renderShell();
expect(html.includes('Recent') && html.includes('pedidos') && html.includes('Notebooks') && html.includes('Folders'), '@ menu lists recent objects and categories');
tc.menu = {type: 'slash'}; tc.menuQuery = '';
html = renderShell();
for (const word of ['/explain', '/findTables', '/findQueries', '/btw']) expect(html.includes(word), 'slash menu has ' + word);
tc.menu = {type: 'effort'}; html = renderShell();
expect(html.includes('Recommended') && html.includes('Balanced') && html.includes('Always the strongest model') && html.includes('Cheapest'), 'effort menu');
tc.menu = {type: 'more'}; html = renderShell();
expect(html.includes('Tess settings') && html.includes('Customizations') && html.includes('Help'), 'more menu');

tc.menu = null; tc.dialog = 'settings'; html = renderShell();
expect(html.includes('Toggle panel view') && html.includes('Docked') && html.includes('Side') && html.includes('Ask first') && html.includes('Auto-approve'), 'Tess settings');
expect(html.includes('tc-nav') && html.includes('tc-section-title') && !html.includes('A floating card') && html.includes('Approve each tool before it runs'), 'settings: side navigation, no description under Docked/Side, Actions described');

tc.instructions = {user: {status: 'ready', file: null}, workspace: {status: 'ready', file: {name: '.assistant_instructions.md', path: '/Workspace/.assistant_instructions.md', href: '#/editor?id=f1'}}};
html = customizationSection(tc, chatContext(), 'instructions');
expect(html.includes('User instructions') && html.includes('Workspace instructions') && html.includes('#/editor?id=f1') && html.includes('data-a="tcAddInstructions" data-value="user"'), 'Instructions tab');
expect(!/disabled[^>]*>Add instructions file/.test(html), 'no disabled "Add instructions file" button');
tc.tab = 'memories'; tc.memFilter = 'pending';
tc.mem = {status: 'ready', error: null, items: [{ref: ref('memory', 'k1'), scope: 'personal', state: 'pending', confidence: 0.82, sourceKind: 'conversation', text: 'Prefere respostas curtas', kind: 'preference', sources: []}]};
tc.memConfirm = 'k1'; tc.memHistory = {id: 'k1', status: 'ready', items: [{text: 'Antes', state: 'superseded', createdAt: new Date().toISOString()}], decisions: []};
html = customizationSection(tc, chatContext(), 'memories');
for (const word of ['Mine', 'Projects', 'Workspace', 'Objects', 'Pending approval', 'Prefere respostas curtas', '82% sure', 'Learned from a conversation', 'Approve', 'Reject', 'Edit', 'History', 'Forget', 'Antes']) expect(html.includes(word), 'Memories has ' + word);
expect(html.includes('tc-seg'), 'Memories filter is a segmented control');
const notice = fileNotice({name: '.assistant_instructions.md'});
expect(notice.includes('Assistant instructions files should only contain up to 20 000 characters.') && notice.includes('Learn more') && fileNotice({name: 'a.md'}) === '', 'editor notice only for the instructions file');
tc.dialog = null; tc.open = true; S.ui.route = 'editor';
expect(!renderShell().includes('data-tess-panel'), 'editors keep their own panel');
// Server steps (DAT-48): find_tables shows "Found assets (N)" with table chips; run_sql shows the SQL (copy), the result table, "N row(s)" and CSV.
tc.conv.messages = [msg('m1', 'user', 'Quantos pedidos?'), msg('m9', 'assistant', 'Existem 3', {steps: [
  {id: 'i.0', kind: 'search', title: 'Found assets', state: 'done', toolName: 'find_tables', input: '{"query":"pedidos"}', output: 'workspace.default.pedidos', found: ['workspace.default.pedidos']},
  {id: 'i.1', kind: 'tool', title: 'Run SQL', state: 'done', toolName: 'run_sql', input: 'SELECT COUNT(*) AS n FROM workspace.default.pedidos', output: '1 row', table: {columns: ['n'], rows: [['3']], total: 1, truncated: false, runId: 'r1'}}]})];
S.ui.route = 'home'; tc.open = true; tc.openSteps.add('m9'); tc.openTools.add('m9:1');
html = renderShell();
expect(html.includes('Found 1 result for') && html.includes('class="tc-chip"') && html.includes('workspace.default.pedidos'), 'found tables card with chips');
expect(html.includes('SELECT COUNT(*) AS n') && html.includes('data-a="tcCopyText"'), 'SQL with copy button');
expect(html.includes('data-tc-sql=') && html.includes('SELECT COUNT(*) AS n\nFROM workspace.default.pedidos'), 'SQL is formatted in several lines, ready for the SQL Editor highlighting');

expect(html.includes('<td class="num">3</td>') && html.includes('>1 row<'), 'result table and row count');
expect(html.includes('<th scope="row" class="tc-rownum">1</th>') && html.includes('data-kind="number"'), 'result table has the row number column and the type mark in the header');
expect(html.includes('data-a="tcCsvMenu"') && html.includes('aria-label="Download"') && !html.includes('>Download CSV<'), 'download is an icon button with a menu');
tc.menu = {type: 'csv', id: 'i.1'};
html = renderShell();
expect(html.includes('data-a="tcCsv"') && html.includes('>Download CSV<'), 'the menu offers CSV');
tc.menu = null;
expect(html.includes('class="tc-tool-foot"') && /Auto-approve|Ask first/.test(html.slice(html.indexOf('tc-tool-foot'))), 'Auto-approve sits in the footer of the card');
expect(html.includes('<span class="tc-tool-title">Run SQL</span>') && html.includes('tc-tool-state ok'), 'card head: title and a green check on the right (no title from the model keeps the default label)');
expect(!html.includes('aria-label="Sources"') && !/>Sources</.test(html), 'no separate Sources line');
expect(html.includes('class="tc-chip-text">pedidos<') && html.includes('title="workspace.default.pedidos"') && html.includes('tc-chip-icon') && html.includes('href="#/catalog?table=workspace.default.pedidos"'), 'chip shows the short table name with icon, full name in the title, links to the Catalog');
tc.tabs = ['c1']; tc.tabTitles.c1 = 'Contar pedidos';
html = renderShell();
expect(html.indexOf('class="tc-tabs-wrap"') > html.indexOf('<header class="tc-head">') && html.indexOf('class="tc-tabs-wrap"') < html.indexOf('</header>'), 'conversation tabs sit on the header line');
// A step titled by the model; the answer cites the object as an inline chip (icon + short name), never a code span with the full name.
tc.conv.messages = [msg('m1', 'user', 'Quantos pedidos?'), msg('m9', 'assistant', 'A tabela `workspace.default.pedidos` contém **3 pedidos**.', {sources: [{resource: {id: 'd1'}, kind: 'dataset'}], steps: [
  {id: 'i.1', kind: 'tool', title: 'Count orders in pedidos table', state: 'done', toolName: 'run_sql', input: 'SELECT COUNT(*) AS n FROM workspace.default.pedidos', output: '1 row', startedAt: '2026-10-27T21:54:00Z', durationMs: 30000, table: {columns: ['n'], rows: [['3']], total: 1, truncated: false, runId: 'r1'}}]})];
tc.labels.set('d1', {name: 'workspace.default.pedidos', href: '#/catalog?table=workspace.default.pedidos'});
tc.openSteps.add('m9'); tc.openTools.add('m9:0');
html = renderShell();
expect(html.includes('<span class="tc-tool-title">Count orders in pedidos table</span>'), 'card title is the one the model sent');
expect(html.includes('(30s)') && html.includes('data-a="tcCopyText"'), 'meta line with time and duration, and the copy button');
expect(html.includes('<div class="tc-md"><p>A tabela <a class="tc-chip"') && html.includes('class="tc-chip-text">pedidos<') && !html.includes('<code>workspace.default.pedidos</code>'), 'object in the answer is an inline chip with icon and short name');
// Live card: a running step shows open with "Running", the answer text waits, and the conversation is reread while it runs.
tc.conv.messages = [msg('m1', 'user', 'Quantos pedidos?'), msg('m9', 'assistant', 'Running: Count orders', {steps: [
  {id: 'i.1', kind: 'tool', title: 'Count orders', state: 'running', toolName: 'run_sql', input: 'SELECT 1', output: 'Running', startedAt: '2026-10-27T21:54:00Z', durationMs: 0}]})];
tc.openSteps.clear(); tc.openTools.clear(); tc.busy = true; tc.pending = '';
html = renderShell();
expect(html.includes('Query queued…') && html.includes('tc-tl-progress') && html.includes('>Thinking<') && !html.includes('Running: Count orders') && !html.includes('aria-label="Response actions"'), 'running card is shown live, without the placeholder answer or the response actions');
expect(/class="tc-tl-progress"[^>]*><span style="animation-delay:-\d+ms">/.test(html) && !html.includes('${'), 'running query bar carries a real animation-delay phase, not a literal template');
// DAT-203: before the answer message exists, the live timeline shows the steps the events announced and the server already described.
tc.conv.messages = [msg('m1', 'user', 'Quantos pedidos?')];
tc.timeline = {events: [{seq: 2, kind: 'step_started', payload: {step: 0, tool: 'find_tables'}}, {seq: 3, kind: 'step_completed', payload: {step: 0, tool: 'find_tables'}}, {seq: 4, kind: 'step_started', payload: {step: 1, tool: 'run_sql'}}],
  steps: [{id: 'i.0', kind: 'search', title: 'Found assets', state: 'done', toolName: 'find_tables', input: '{"query":"pedidos <b>x</b>"}', output: '1', found: ['workspace.default.pedidos']}]};
html = renderShell();
expect(html.includes('>Thinking<') && html.includes('Found 1 result for') && html.includes('&quot;') === false && html.includes('&lt;b&gt;x&lt;/b&gt;') && !html.includes('<b>x</b>') && html.includes('Query queued…'), 'live timeline: described step, provisional SQL card, escaped query');
// DAT-215: the screen is redesigned at each event; the animated input is only once by message (nothing blinks on the second render).
const revealOf = (h, id) => (h.match(new RegExp(`<article class="([^"]*)" data-message="${id}"`)) || [])[1] || '';
tc.conv.messages = [msg('m1', 'user', 'Quantos pedidos?'), msg('m77', 'assistant', 'Running: Count orders', {steps: [
  {id: 'p.1', kind: 'tool', title: 'Count orders', state: 'running', toolName: 'run_sql', input: 'SELECT 1', output: 'Running', startedAt: '2026-10-27T21:54:00Z', durationMs: 0}]})];
tc.timeline = null; tc.busy = true;
const first = renderShell(), second = renderShell(), third = renderShell();
expect(first.includes('data-message="m77"') && !revealOf(first, 'm77').includes('tess-reveal'), 'a running message that takes over the live Thinking view does not replay the entrance animation (no blink at the handover)');
expect(!revealOf(second, 'm77').includes('tess-reveal') && !revealOf(third, 'm77').includes('tess-reveal'), 'second and later renders of the same running message do not carry the entry animation');
const tlOf = h => (h.match(/<div class="tc-tl"[\s\S]*?<\/ol>/) || [''])[0];
expect(tlOf(second) && tlOf(second).replace(/animation-delay:-\d+ms/g, '') === tlOf(third).replace(/animation-delay:-\d+ms/g, ''), 'same state renders the same timeline markup (only the animation phase changes)');
tc.conv.messages.push(msg('m78', 'assistant', 'Outra'));
const grown = renderShell();
expect(revealOf(grown, 'm78').includes('tess-reveal') && !revealOf(grown, 'm77').includes('tess-reveal'), 'a new message animates, the existing one does not');
tc.live = {text: 'parcial'}; tc.invocationId = 'inv-x';
const l1 = renderShell(), l2 = renderShell();
expect(/class="tc-answer" data-live/.test(l1) && /class="tc-answer" data-live/.test(l2) && !/tess-reveal" data-live/.test(l1 + l2), 'streamed live text never fades in (it is already gradual; a fade cut by the next render blinks)');
tc.live = null; tc.invocationId = null;
tc.timeline = null; tc.busy = false;
tc.busy = false;

// A press on the top button before the app finishes starting opens the panel as soon as the app is ready (never lost, never twice).
{
  const {TCHA, tessBoot, tessChatReady} = await import(base + 'actions/tess-chat.js');
  tc.open = false; tc.menu = null; tessBoot.ready = false; tessBoot.wanted = null; S.ui.route = 'home';
  TCHA.tcToggle();
  expect(tc.open === false, 'early press does not act before the app is ready');
  expect(tessBoot.wanted === true, 'early press is remembered');
  tessChatReady();
  expect(tc.open === true && tessBoot.wanted === null, 'early press opens the panel when the app is ready');
  tessChatReady();
  expect(tc.open === true, 'ready twice does not toggle');
  TCHA.tcToggle();
  expect(tc.open === false, 'after boot the button toggles normally');
  tc.open = false;
}
// Tabs: the provisional "New chat" tab is replaced by the created chat; no tab without a title, no duplicates.
{
  tc.open = true; tc.busy = false; tc.menu = null; tc.renaming = null;
  tc.conv = null; tc.tabs = ['c1']; tc.tabTitles = {c1: 'Contar pedidos'};
  const tabsOf = () => (renderShell().match(/role="tab"/g) || []).length;
  expect(tabsOf() === 2, 'new chat: the chat tab plus one provisional tab');
  tc.conv = {ref: ref('conversation', 'c2'), title: '', approvalMode: 'auto', etag: '"1"', messages: []};
  tc.tabs = ['c1', 'c2', 'c2', '']; tc.tabTitles = {c1: 'Contar pedidos', c2: '  '};
  html = renderShell();
  expect(tabsOf() === 2, 'created chat replaces the provisional tab: two tabs, no duplicate, no blank id');
  expect(!html.includes('tc-tab-title"></span>') && !html.includes('data-tab=""'), 'no tab without a title');
  tc.open = false; tc.conv = null; tc.tabs = []; tc.tabTitles = {};
}

if (fails.length) { console.error(fails.join('\n')); process.exit(1); }
process.exit(0);
