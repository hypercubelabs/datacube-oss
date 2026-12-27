// The Tess chat as the Tess Code of the reference product shows it: side panel, full page and the Tess settings / Customizations dialogs.
// Pure renderers: src/actions/tess-chat.js owns the state `tc` (S.ui.tessChat) and every data-a handler named here.
import {revealOnce} from '../core/reveal-once.js';
import {esc} from '../core/utils.js';
import {tessCube} from '../core/brand.js';
import {tessMessage, offTip} from './tess-unavailable.js';
import {routeNote} from './tess-route.js';
import {phrase, t as tr} from '../core/i18n.js';
import {formatSqlText, sqlHtml} from '../core/tess-sql-view.js';
import {timelineHtml, sourcesRowHtml, ownsRun} from './tess-timeline.js';
import {timelineSteps, timelineHeader, mergeStepStates, stopSteps, wasStopped} from '../services/tess-steps.js';
import {EFFORTS, APPROVAL_MODES, COMMANDS, MEMORY_FILTERS, SCOPE_LABELS, ORIGIN_LABELS, MEMORY_TEXT_LIMIT} from '../services/tess-chat-bodies.js';
import {rowsLabel, ageLabel, durationLabel, clock, stepsLabel, stepList, isRunning, needsDecision, proposalOf, STEP_STATES, titleOf, chipsFor, columnKind, stepChips, nameChip, isTableKind, answerHtml, suggestionsFor, routeLabel, AT_CATEGORIES} from '../services/tess-chat-model.js';

export const FOOTER = phrase('Always review the accuracy of responses.');
export const PLACEHOLDER = '@ for objects, / for commands, ↑↓ for history';
export const QUEUE_PLACEHOLDER = phrase('Queue follow-ups');

const P = {
  expand: 'M3 3h4v1.5H4.5V7H3zM13 3v4h-1.5V4.5H9V3zM3 13V9h1.5v2.5H7V13zM13 13H9v-1.5h2.5V9H13z',
  collapse: 'M7 3v4H3V5.5h2.5V3zM9 3h1.5v2.5H13V7H9zM3 9h4v4H5.5v-2.5H3zM9 9h4v1.5h-2.5V13H9z',
  plus: 'M7.25 3h1.5v4.25H13v1.5H8.75V13h-1.5V8.75H3v-1.5h4.25z',
  history: 'M8 2.5a5.5 5.5 0 1 1-5.2 7.3l1.4-.5A4 4 0 1 0 4 6.6l1.3.2L3 9.3.7 6.8l1.4.2A5.5 5.5 0 0 1 8 2.5zm.75 2.5v2.7l1.8 1.1-.7 1.2-2.6-1.6V5z',
  more: 'M3 6.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm5 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zm5 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  close: 'M4.2 3.1 8 6.9l3.8-3.8 1.1 1.1L9.1 8l3.8 3.8-1.1 1.1L8 9.1l-3.8 3.8-1.1-1.1L6.9 8 3.1 4.2z',
  pin: 'M9.5 2h-3l.4 4L5 8.5V10h2.8v4h.4v-4H11V8.5L9.1 6z',
  up: 'M8.5 2 5 6v7h6.5l1.5-5.5V6H9.5l.5-2.5zM2 6h2v7H2z',
  down: 'M7.5 14 11 10V3H4.5L3 8.5V10h3.5L6 12.5zM12 3h2v7h-2z',
  copy: 'M5 2h8v9H5zm1.5 1.5v6h5v-6zM3 5v9h7v-1.5H4.5V5z',
  redo: 'M8 3a5 5 0 1 0 4.6 7h-1.7A3.5 3.5 0 1 1 8 4.5c1 0 1.800.4 2.400 1L8.500 7.500H13V3l-1.500 1.500A5 5 0 0 0 8 3z',
  send: 'M2 2.500 14 8 2 13.500l1.300-4.700L9 8 3.300 7.200z',
  stop: 'M4 4h8v8H4z',
  check: 'M6.500 11.500 3 8l1.100-1.100 2.400 2.400 5.400-5.400L13 4.900z',
  chevron: 'M4 6l4 4 4-4',
  download: 'M7.250 2h1.500v6.300l2.200-2.200 1.100 1.100L8 11.100 3.950 7.200l1.100-1.100 2.200 2.200zM3 12h10v1.500H3z',
  edit: 'M11.3 1.9a1.6 1.6 0 0 1 2.3 0l.5.5a1.6 1.6 0 0 1 0 2.3L6.1 12.7l-3.7.9.9-3.7zM4.5 10.6l-.4 1.5 1.5-.4 6.6-6.6-1.1-1.1z',
  panelSide: 'M2 2.5h12v11H2zM3.5 4v8H9.5V4zM11 4v8h1.5V4z',
  panelDocked: 'M2 2.5h12v11H2zM3.5 4v8h9V4zM8 6h3.5v4.5H8z',
  arrow: 'M3 3v4.500h8.200L8.800 5.100 9.900 4l4.100 4.100L9.900 12.200 8.800 11.100l2.400-2.400H1.500V3z',
  search: 'M7 2a5 5 0 0 1 4 8l3.200 3.200-1.100 1.100L9.900 11.100A5 5 0 1 1 7 2zm0 1.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z',
  plug: 'M3 3h10v2H3z',
  table: 'M2 2.500h12v11H2zM3.500 4v2h3V4zm4.500 0v2h4.500V4zM3.500 7.500v2h3v-2zm4.500 0v2h4.500v-2zM3.500 11v1.500h3V11zm4.500 0v1.500h4.500V11z',
  gear: 'M8 5.500a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5zM7 1h2l.4 1.800 1.200.5 1.600-1 1.400 1.400-1 1.600.5 1.200L15 7v2l-1.800.4-.5 1.200 1 1.600-1.400 1.400-1.600-1-1.200.5L9 15H7l-.4-1.800-1.200-.5-1.600 1-1.400-1.400 1-1.600-.5-1.200L1 9V7l1.800-.4.5-1.200-1-1.600 1.400-1.400 1.600 1 1.200-.5z',
};
const EVEN = new Set(['panelSide', 'panelDocked', 'table']);
const icon = (name, size = 16) => `<svg class="tc-icon" viewBox="0 0 16 16" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path${EVEN.has(name) ? ' fill-rule="evenodd"' : ''} fill="${name === 'chevron' ? 'none' : 'currentColor'}"${name === 'chevron' ? ' stroke="currentColor" stroke-width="1.500"' : ''} d="${P[name]}"/></svg>`;
const iconButton = (name, action, label, extra = '') => `<button type="button" class="icon-btn tc-icon-btn" data-a="${action}" aria-label="${esc(label)}" title="${esc(label)}"${extra}>${icon(name)}</button>`;

// ---------- messages ----------
const lines = text => esc(text).replace(/\n/g, '<br>');
// Column type marks in the result header: 1²₃ numbers, ABC text, a calendar mark for dates, T/F booleans.
const TYPE_MARK = {number: '1²₃', text: 'ABC', date: '▦', boolean: 'T/F'};
function resultTable(result) {
  const columns = result.columns.map(String), rows = result.rows;
  const kinds = columns.map((name, i) => columnKind(rows, i));
  const head = columns.map((name, i) => `<th scope="col"${kinds[i] === 'number' ? ' class="num"' : ''}><span class="tc-col-type" data-kind="${kinds[i]}" title="${kinds[i]}" aria-hidden="true">${TYPE_MARK[kinds[i]]}</span>${esc(name)}</th>`).join('');
  const body = rows.map((row, n) => `<tr><th scope="row" class="tc-rownum">${n + 1}</th>${row.map((value, i) => `<td${kinds[i] === 'number' ? ' class="num"' : ''}>${esc(value ?? '')}</td>`).join('')}</tr>`).join('');
  return `<div class="tc-answer-table" role="region" aria-label="${phrase`Query result`}" tabindex="0"><table><thead><tr><th scope="col" class="tc-rownum"><span class="sr-only">${phrase`Row`}</span></th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}
const plainTable = out => `<div class="tc-answer-table" role="region" aria-label="${phrase`Query result`}" tabindex="0"><table><thead><tr>${out.columns.map(name => `<th scope="col">${esc(String(name))}</th>`).join('')}</tr></thead><tbody>${out.rows.map(row => `<tr>${(Array.isArray(row) ? row : [row]).map(cell => `<td>${esc((cell && typeof cell === 'object' && 'value' in cell ? cell.value : cell) ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
// Auto-approve ▾ (or Ask first ▾) with its popover: in the footer of a tool card and in the running controls.
function approvalControl(tc, key) {
  const mode = tc.conv?.approvalMode || tc.agent?.approvalMode || 'ask', open = tc.menu?.type === 'approval' && tc.menu.id === key;
  return `<span class="tc-pop-host"><button type="button" class="tc-link-btn" data-a="tcApprovalMenu" data-id="${esc(key)}" data-tc-trigger aria-haspopup="dialog" aria-expanded="${open}">${mode === 'auto' ? phrase('Auto-approve') : phrase('Ask first')} ${icon('chevron', 12)}</button>${open ? approvalPopover(tc, mode) : ''}</span>`;
}
function toolCard(step, key, tc) {
  const state = step.state || 'done', open = tc.openTools.has(key) || state === 'running';
  const mark = state === 'running' ? `<span class="tc-tool-state running">${tessCube('think', 'tc-mini-cube')}${phrase`Running`}</span>`
    : state === 'done' ? `<span class="tc-tool-state ok" role="img" aria-label="${phrase`Done`}">${icon('check', 14)}</span>`
    : state === 'awaiting_approval' ? `<span class="tc-tool-state wait"><span class="tc-wait" aria-hidden="true">!</span>${esc(STEP_STATES[state])}</span>`
    : `<span class="tc-tool-state bad"><span class="tc-bad" aria-hidden="true">×</span>${esc(STEP_STATES[state] || state)}</span>`;
  const isSql = step.toolName === 'run_sql' && typeof step.input === 'string';
  const input = step.input && typeof step.input === 'object' ? (typeof step.input.sql === 'string' ? step.input.sql : JSON.stringify(step.input, null, 2)) : (typeof step.input === 'string' ? step.input : '');
  const shown = isSql ? formatSqlText(input) : input;
  const out = step.output, result = step.table && Array.isArray(step.table.columns) && Array.isArray(step.table.rows) ? step.table : null;
  const csvId = step.id || key, csvOpen = tc.menu?.type === 'csv' && tc.menu.id === csvId;
  const resultHtml = result ? `${resultTable(result)}<div class="tc-result-foot"><span class="tc-pop-host"><button type="button" class="icon-btn tc-icon-btn tc-download" data-a="tcCsvMenu" data-id="${esc(csvId)}" data-tc-trigger aria-haspopup="menu" aria-expanded="${csvOpen}" aria-label="${phrase`Download`}" title="${phrase`Download`}">${icon('download')}${icon('chevron', 10)}</button>${csvOpen ? `<div class="tc-menu tc-menu-up" role="menu" data-tc-pop><button role="menuitem" type="button" data-a="tcCsv" data-id="${esc(step.id || '')}">${phrase`Download CSV`}</button></div>` : ''}</span><span class="tc-muted">${esc(rowsLabel(result.total))}${result.truncated ? phrase` (first ${result.rows.length} shown)` : ''}</span></div>` : '';
  const table = resultHtml || (out && Array.isArray(out.columns) && Array.isArray(out.rows) ? plainTable(out) : '');
  const text = !table && !result && out != null && state !== 'running' ? (typeof out === 'string' ? out : JSON.stringify(out, null, 2)) : '';
  const time = step.startedAt ? `${clock(step.startedAt)}${state !== 'running' && step.durationMs != null ? ` (${durationLabel(step.durationMs)})` : ''}` : '';
  const meta = time || shown ? `<div class="tc-tool-meta">${time ? `<span class="tc-muted">${state === 'done' ? `<span class="tc-ok" aria-hidden="true">${icon('check', 12)}</span> ` : ''}${esc(time)}</span>` : '<span></span>'}${shown ? `<button type="button" class="icon-btn tc-icon-btn" data-a="tcCopyText" data-value="${esc(shown)}" aria-label="${phrase`Copy`}" title="${phrase`Copy`}">${icon('copy')}</button>` : ''}</div>` : '';
  const code = shown ? (isSql ? `<pre class="tc-code tc-sql" data-tc-sql="${esc(shown)}"><code>${sqlHtml(shown)}</code></pre>` : `<pre class="tc-code"><code>${esc(shown)}</code></pre>`) : '';
  const decide = needsDecision(step) ? `<div class="tc-approve" role="group" aria-label="${phrase`Approve this step`}"><span class="tc-muted">${phrase`Tess wants to run this step.`}</span><button type="button" class="btn primary" data-a="tcStepApprove" data-id="${esc(step.id || '')}"${tc.busy || !step.id ? ' disabled' : ''}>${phrase`Approve`}</button><button type="button" class="btn" data-a="tcStepReject" data-id="${esc(step.id || '')}"${tc.busy || !step.id ? ' disabled' : ''}>${phrase`Reject`}</button></div>` : '';
  return `<div class="tc-tool" data-state="${esc(state)}"><button type="button" class="tc-tool-head" data-a="tcTool" data-id="${esc(key)}" aria-expanded="${open}">${icon('chevron', 12)}<span class="tc-tool-title">${esc(step.title || step.toolName || phrase('Tool'))}</span>${mark}</button>`
    + (open ? `<div class="tc-tool-body">${meta}${code}${Array.isArray(step.found) && step.found.length ? `<div class="tc-chips">${step.found.map(name => chipHtml(nameChip(name))).join('')}</div>` : ''}${table}${text ? `<pre class="tc-code"><code>${esc(text.slice(0, 4000))}</code></pre>` : ''}${state === 'awaiting_approval' && !decide ? `<p class="tc-muted">${phrase`This proposal needs a human Approve in Actions.`}</p>` : ''}</div>` : '') + decide
    + (open ? `<div class="tc-tool-foot">${approvalControl(tc, key)}</div>` : '') + '</div>';
}
function stepBlock(step, key, tc, message) {
  if (step.kind === 'tool') return toolCard(step, key, tc);
  const names = Array.isArray(step.found) ? step.found : null, used = stepChips(step, message.sources, tc.labels);
  const title = step.kind === 'search' ? `${step.title || phrase('Found assets')} (${used.length})` : (step.title || phrase('Thoughts'));
  const body = names ? '' : step.output || step.input;
  return `<div class="tc-step"><strong>${esc(title)}</strong>${typeof body === 'string' && body ? `<p class="tc-muted">${lines(body)}</p>` : ''}${used.length ? `<div class="tc-chips">${used.map(chip => chipHtml(chip)).join('')}</div>` : ''}</div>`;
}
// Object chips: a table shows its short name with the table icon (full name in the title) and opens in the Catalog.
function chipHtml(chip) {
  const inner = `${isTableKind(chip.kind) ? `<span class="tc-chip-icon">${icon('table', 12)}</span>` : ''}<span class="tc-chip-text">${esc(chip.short || chip.name)}</span>`;
  return chip.href ? `<a class="tc-chip" href="${esc(chip.href)}" title="${esc(chip.name)}">${inner}</a>` : `<span class="tc-chip" title="${esc(chip.name)}">${inner}</span>`;
}
function actionsRow(message, index, tc, last) {
  const rating = message.feedback || null, menu = tc.menu?.type === 'msg' && tc.menu.id === message.id;
  return `<div class="tc-actions" role="group" aria-label="${phrase`Response actions`}">`
    + (rating !== 'bad' ? `<button type="button" class="icon-btn tc-icon-btn${rating === 'good' ? ' on' : ''}" data-a="tcRate" data-id="${esc(message.id)}" data-value="good" aria-pressed="${rating === 'good'}" aria-label="${phrase`Good response`}" title="${phrase`Good response`}">${icon('up')}</button>` : '')
    + (rating !== 'good' ? `<button type="button" class="icon-btn tc-icon-btn${rating === 'bad' ? ' on' : ''}" data-a="tcRate" data-id="${esc(message.id)}" data-value="bad" aria-pressed="${rating === 'bad'}" aria-label="${phrase`Bad response`}" title="${phrase`Bad response`}">${icon('down')}</button>` : '')
    + iconButton('copy', 'tcCopyAnswer', phrase('Copy response'), ` data-id="${esc(message.id)}"`)
    + (last ? iconButton('redo', 'tcRegenerate', phrase('Generate again'), tc.busy ? ' disabled' : '') : '')
    + `<span class="tc-pop-host"><button type="button" class="icon-btn tc-icon-btn" data-a="tcMsgMenu" data-id="${esc(message.id)}" data-tc-trigger aria-haspopup="menu" aria-expanded="${menu}" aria-label="${phrase`More actions`}" title="${phrase`More actions`}">${icon('more')}</button>`
    + (menu ? `<div class="tc-menu tc-menu-up" role="menu" data-tc-pop><button role="menuitem" type="button" data-a="tcFork" data-id="${esc(message.id)}">${phrase`Fork conversation from here`}</button><button role="menuitem" type="button" data-a="tcDebug" data-id="${esc(message.id)}">${phrase`Copy debug info`}</button></div>` : '') + '</span>'
    + sourcesRowHtml(message.sources, chipsFor(message.sources, tc.labels), TL_HELPERS) + '</div>';
}
// DAT-203: During execution the timeline comes from reading steps (events + GET .../steps) from the invocation of this message; outside of it, from the recorded steps.
const TL_HELPERS = {icon, chip: chipHtml, toolCard, get cube() { return tessCube('think', 'tc-mini-cube'); }};
function liveStepsOf(message, tc) {
  const stored = stepList(message);
  const mine = tc.busy && tc.timeline && message.invocation?.id && message.invocation.id === tc.invocationId;
  // Step "failed" (or completed) from the invocation wins the running recorded in the conversation, even if the message does not yet bring the invocation id.
  // Stop accepted: it is also valid after the timeline disappears and the card starts to come from the saved message (the server may not have yet reread the final state).
  const lastAssistantId = [...(tc.conv?.messages || [])].reverse().find(item => item.role === 'assistant')?.id;
  const settle = list => wasStopped(tc, message, lastAssistantId) ? stopSteps(list) : list;
  if (!mine) return settle(tc.busy && tc.timeline ? mergeStepStates(stored, tc.timeline.steps) : stored);
  return settle(timelineSteps({steps: mergeStepStates(tc.timeline.steps.length >= stored.length ? tc.timeline.steps : stored, tc.timeline.steps.length >= stored.length ? stored : tc.timeline.steps), events: tc.timeline.events}));
}
// DAT-214: while the invocation of this message has not finished the message stays "running" (Thinking, timeline open), even in the gaps where
// every stored step is already done and the next one has not started. It only becomes "Thought process" with the action bar at the end.
function messageHtml(message, index, tc, lastAssistant) {
  if (message.role === 'user') return `<div class="tc-user"><p>${lines(message.content)}</p></div>`;
  if (message.role !== 'assistant') return '';
  if (message.unavailable) return `<article class="tc-answer" data-message="${esc(message.id)}"><div class="tc-md"><p class="tc-muted">${esc(tr('tessChat.answerUnavailable'))}</p></div></article>`;
  const steps = liveStepsOf(message, tc), live = isRunning(steps) || (ownsRun(message, tc) && !steps.some(needsDecision)), open = tc.openSteps.has(message.id) || steps.some(needsDecision) || live, chips = chipsFor(message.sources, tc.labels);
  // Requested stop and the server has not yet closed the answer: the saved text is the temporary ("Waiting for Compute..."); shows "Stopping..." until rereading.
  const lastAssistantId = [...(tc.conv?.messages || [])].reverse().find(item => item.role === 'assistant')?.id;
  const stopping = wasStopped(tc, message, lastAssistantId) && stepList(message).some(step => !['done', 'failed', 'stopped'].includes(step.state || 'running'));
  const proposals = steps.map(proposalOf).filter(Boolean);
  const proposalHtml = proposals.length ? `<div class="tc-chips" aria-label="${phrase`Proposals`}"><span class="tc-muted">${phrase`Proposal`}</span>${proposals.map(id => `<a class="tc-chip" href="#/actions?p=${encodeURIComponent(id)}">${phrase`Review and approve in Actions`}</a>`).join('')}</div>` : '';
  const stepsHtml = timelineHtml({id: message.id, steps, running: live, open, header: timelineHeader({running: live, count: steps.length}), openTools: tc.openTools, tc, decide: needsDecision}, TL_HELPERS);
  const follow = lastAssistant && !tc.busy && Array.isArray(message.followUps) && message.followUps.length ? `<div class="tc-follow">${message.followUps.slice(0, 3).map((text, i) => `<button type="button" class="tc-follow-btn" data-a="tcFollow" data-index="${i}">${icon('arrow', 14)}<span>${esc(text)}</span></button>`).join('')}</div>` : '';
  // The message that takes the turn of live "Thinking" was already on screen: it marks as seen without animating the input (or the switch blinks).
  const reveal = live && tc.busy ? (revealOnce(message.id), '') : revealOnce(message.id);
  return `<article class="tc-answer${reveal}" data-message="${esc(message.id)}">${stepsHtml}${live ? '' : `<div class="tc-md">${stopping ? `<p class="tc-muted">${phrase`Stopping…`}</p>` : answerHtml(message.content, chips, chipHtml)}</div>`}${live ? '' : routeNote(tc.routing[message.invocation?.id], {open: tc.openRoutes.has(message.id), attrs: `data-scope="chat" data-id="${esc(message.id)}"`})}${proposalHtml}${follow}${live ? '' : actionsRow(message, index, tc, lastAssistant)}</article>`;
}
function runningHtml(tc) {
  const last = tc.conv?.messages?.at(-1), hasCard = last?.role === 'assistant' && (isRunning(stepList(last)) || ownsRun(last, tc));
  const live = tc.live?.text ? `<article class="tc-answer" data-live><div class="tc-md">${answerHtml(tc.live.text, [])}</div></article>` : '';
  const pendingSteps = hasCard || !tc.timeline ? [] : (list => tc.timeline.stopped ? stopSteps(list) : list)(timelineSteps({steps: tc.timeline.steps, events: tc.timeline.events}));
  const timeline = pendingSteps.length ? timelineHtml({id: 'live', steps: pendingSteps, running: true, open: true, header: phrase('Thinking'), openTools: tc.openTools, tc, decide: () => false}, TL_HELPERS) : '';
  // As in the reference: only the timeline (without the block "Thinking ... Ns" nor the link Stop; stopping is the composer's square).
  // Without steps yet, the empty timeline appears only with the heading "Thinking".
  const idle = timeline || hasCard ? '' : timelineHtml({id: 'live', steps: [], running: true, open: true, header: phrase('Thinking'), openTools: tc.openTools, tc, decide: () => false}, TL_HELPERS);
  return live + timeline + idle + (hasCard ? '' : `<div class="tc-run-controls">${approvalControl(tc, 'run')}</div>`);
}
function approvalPopover(tc, mode) {
  return `<div class="tc-menu tc-menu-up tc-approval" role="dialog" aria-label="${phrase`Auto-approve`}" data-tc-pop><label class="tc-switch"><input type="checkbox" data-in="tcApprovalToggle"${mode === 'auto' ? ' checked' : ''}><span>${phrase`Auto-approve`}</span></label><p class="tc-muted">${phrase`Changes apply to this conversation only. Change default mode in`} <button type="button" class="tc-inline-link" data-a="tcOpenSettings">${phrase`settings`}</button>.</p></div>`;
}
function threadHtml(tc, ctx) {
  const windowed = tc.conv?.messages || [], known = new Set(windowed.map(m => m.id)), earlier = tc.conv && tc.older.id === tc.conv.ref.id ? tc.older.items.filter(m => !known.has(m.id)) : [];
  const messages = earlier.length ? [...earlier, ...windowed] : windowed;
  const moreOlder = tc.conv && (tc.conv.messageCount ?? 0) > messages.length;
  const olderButton = moreOlder ? `<button type="button" class="tc-link-btn tc-pad" data-a="tcLoadOlder"${tc.older.status === 'loading' ? ' disabled' : ''}>${tc.older.status === 'loading' ? phrase('Loading earlier messages…') : phrase('Load earlier messages')}</button>` : '';
  let lastAssistant = -1;
  messages.forEach((m, i) => { if (m.role === 'assistant') lastAssistant = i; });
  const origin = tc.conv && tc.origins[tc.conv.ref.id];
  const divider = origin ? `<div class="tc-divider"><span>${phrase`Started from`}</span><span class="tc-chip">${esc(origin)}</span></div>` : '';
  const pending = tc.pending ? `<div class="tc-user"><p>${lines(tc.pending)}</p></div>` : '';
  const error = tc.runError ? `<div class="tc-error" role="alert"><strong>${phrase`Tess could not answer`}</strong><p>${tessMessage(tc.runError)}</p></div>` : '';
  return `<div class="tc-thread" role="log" aria-live="polite">${olderButton}${divider}${messages.map((m, i) => messageHtml(m, i, tc, i === lastAssistant)).join('')}${pending}${tc.busy ? runningHtml(tc) : ''}${error}</div>`;
}

// ---------- composer ----------
function menuHtml(tc, ctx) {
  const m = tc.menu;
  if (!m) return '';
  if (m.type === 'slash') {
    const rows = commandRows(tc);
    return `<div class="tc-menu tc-menu-up tc-composer-menu" role="listbox" aria-label="${phrase`Commands`}" data-tc-pop>${rows.length ? rows.map((c, i) => `<button type="button" role="option" aria-selected="${i === tc.menuIndex}" class="${i === tc.menuIndex ? 'active' : ''}" data-a="tcPickCommand" data-value="${esc(c.name)}"><strong>${esc(c.name)}</strong><span class="tc-muted">${esc(c.hint)}</span></button>`).join('') : `<p class="tc-muted tc-pad">${phrase`No command matches.`}</p>`}</div>`;
  }
  if (m.type === 'at') {
    const rows = atRows(tc);
    const cats = !m.category && !tc.menuQuery ? AT_CATEGORIES.map(c => `<button type="button" role="option" data-a="tcAtCategory" data-value="${esc(c.value)}"><strong>${esc(c.label)}</strong><span aria-hidden="true">›</span></button>`).join('') : '';
    const head = m.category ? `<button type="button" class="tc-back" data-a="tcAtCategory" data-value="">‹ ${esc(AT_CATEGORIES.find(c => c.value === m.category)?.label || '')}</button>` : `<div class="tc-menu-title">${phrase`Recent`}</div>`;
    return `<div class="tc-menu tc-menu-up tc-composer-menu" role="listbox" aria-label="${phrase`Objects`}" data-tc-pop>${head}${rows.length ? rows.map((r, i) => `<button type="button" role="option" aria-selected="${i === tc.menuIndex}" class="${i === tc.menuIndex ? 'active' : ''}" data-a="tcPickObject" data-index="${i}"><strong>${esc(r.name)}</strong><span class="tc-muted">${esc(phrase(r.type))}</span></button>`).join('') : `<p class="tc-muted tc-pad">${phrase`Nothing recent here.`}</p>`}${cats ? `<div class="tc-menu-title">${phrase`Categories`}</div>${cats}` : ''}</div>`;
  }
  return '';
}
export function commandRows(tc) { const q = (tc.menuQuery || '').toLowerCase(); return COMMANDS.filter(c => c.name.slice(1).toLowerCase().startsWith(q)); }
export function atRows(tc) {
  const q = (tc.menuQuery || '').toLowerCase(), category = tc.menu?.category;
  return (tc.recentObjects || []).filter(r => (!category || r.type === category) && (!q || r.name.toLowerCase().includes(q))).slice(0, category || q ? 12 : 6);
}
// The model of this conversation, only when the workspace lets people choose and only among the allowed ones.
function modelPicker(tc) {
  const c = tc.choice;
  if (!c?.allow || !c.models.length) return '';
  return `<label class="sr-only" for="tc-model">${esc(tr('tessAuto.modelPick'))}</label><select id="tc-model" class="tc-effort tc-model" data-in="tcModel"><option value="">${esc(tr('tessAuto.modelPickAuto'))}</option>${c.models.map(m => `<option value="${esc(m.id)}"${tc.model === m.id ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`;
}
function composer(tc, ctx) {
  const off = ctx.off, busy = tc.busy;
  const effort = EFFORTS.find(e => e.value === tc.effort) || EFFORTS[0];
  const plus = tc.menu?.type === 'plus', eff = tc.menu?.type === 'effort';
  return `<form class="tc-composer" data-submit="tcSend" autocomplete="off">${menuHtml(tc, ctx)}`
    + `<textarea name="prompt" rows="2" maxlength="16000" data-tc-input data-in="tcDraft" data-focus="tc-prompt" placeholder="${esc(busy ? QUEUE_PLACEHOLDER : PLACEHOLDER)}" aria-label="${phrase`Message Tess`}"${off ? ' disabled' : ''}>${esc(tc.draft)}</textarea>`
    + `<div class="tc-composer-bar"><span class="tc-pop-host"><button type="button" class="icon-btn tc-icon-btn" data-a="tcPlusMenu" data-tc-trigger aria-haspopup="menu" aria-expanded="${plus}" aria-label="${phrase`Add`}" title="${phrase`Add`}">${icon('plus')}</button>${plus ? `<div class="tc-menu tc-menu-up" role="menu" data-tc-pop><button role="menuitem" type="button" data-a="tcAddContext">${phrase`Add context`}</button></div>` : ''}</span>`
    + `<span class="tc-pop-host"><button type="button" class="tc-effort" data-a="tcEffortMenu" data-tc-trigger aria-haspopup="menu" aria-expanded="${eff}">${esc(effort.label)} ${icon('chevron', 12)}</button>${eff ? `<div class="tc-menu tc-menu-up" role="menu" aria-label="${esc(tr('tessAuto.effort.title'))}" data-tc-pop><div class="tc-menu-title">${esc(tr('tessAuto.effort.title'))}</div>${EFFORTS.map(e => `<button role="menuitemradio" aria-checked="${e.value === tc.effort}" type="button" data-a="tcEffort" data-value="${e.value}"><strong>${esc(e.label)}${e.note ? ` <em>(${esc(e.note)})</em>` : ''}</strong><span class="tc-muted">${esc(e.detail)}</span></button>`).join('')}</div>` : ''}</span>`
    + modelPicker(tc)
    + (busy ? `<button type="button" class="tc-send tc-stop" data-a="tcStop" aria-label="${phrase`Stop`}" title="${phrase`Stop`}">${icon('stop')}</button>` : '')
    + `<button class="tc-send" type="submit" aria-label="${busy ? phrase('Queue follow-up') : phrase('Send')}" title="${busy ? phrase('Queue follow-up') : phrase('Send')}"${off ? ' disabled' : ''}>${icon('send')}</button></div>`
    + (tc.queue.length ? `<p class="tc-muted tc-queued" role="status">${phrase`${tc.queue.length} follow-up${tc.queue.length === 1 ? '' : 's'} queued`}</p>` : '')
    + `</form>${off ? `<p class="tess-off-note" role="status">${esc(offTip())}</p>` : ''}<p class="tc-footer">${FOOTER}</p>`;
}

// ---------- history ----------
// Same actions in the history and in the tab (⋮).
const itemMenu = (id, pinned) => `<div class="tc-menu" role="menu" data-tc-pop><button role="menuitem" type="button" data-a="tcPin" data-id="${esc(id)}">${pinned ? phrase('Unpin') : phrase('Pin')}</button><button role="menuitem" type="button" data-a="tcRename" data-id="${esc(id)}">${phrase`Rename`}</button><button role="menuitem" type="button" data-a="tcCopyChat" data-id="${esc(id)}">${phrase`Make a copy`}</button><button role="menuitem" type="button" class="danger" data-a="tcDelete" data-id="${esc(id)}">${phrase`Delete`}</button></div>`;
function historyItem(item, tc, compact = false) {
  const open = tc.menu?.type === 'item' && tc.menu.id === item.ref.id, renaming = tc.renaming === item.ref.id, confirm = tc.confirmDelete === item.ref.id;
  const current = tc.conv?.ref?.id === item.ref.id;
  const second = compact ? '' : item.running ? phrase('Running …') : (item.summary || '');
  if (renaming) return `<form class="tc-rename" data-submit="tcRenameSubmit" data-id="${esc(item.ref.id)}"><input name="title" maxlength="300" value="${esc(titleOf(item))}" aria-label="${phrase`Chat name`}" data-focus="tc-rename" required><button class="btn editor-small primary" type="submit">${phrase`Save`}</button><button class="btn editor-small" type="button" data-a="tcRenameCancel">${phrase`Cancel`}</button></form>`;
  return `<div class="tc-item${current ? ' current' : ''}"><button type="button" class="tc-item-main" data-a="tcOpenChat" data-id="${esc(item.ref.id)}"><span class="tc-item-title">${item.pinned ? `<span class="tc-pinned" aria-label="${phrase`Pinned`}">${icon('pin', 12)}</span>` : ''}${esc(titleOf(item))}</span>${second ? `<span class="tc-item-sub${item.running ? ' running' : ''}">${esc(second)}</span>` : ''}</button><span class="tc-item-age">${esc(ageLabel(item.updatedAt))}</span>`
    + `<span class="tc-item-tools"><button type="button" class="icon-btn tc-icon-btn" data-a="tcPin" data-id="${esc(item.ref.id)}" aria-label="${phrase`${item.pinned ? phrase('Unpin') : phrase('Pin')} chat`}" title="${item.pinned ? phrase('Unpin') : phrase('Pin')}">${icon('pin')}</button><span class="tc-pop-host"><button type="button" class="icon-btn tc-icon-btn" data-a="tcItemMenu" data-id="${esc(item.ref.id)}" data-tc-trigger aria-haspopup="menu" aria-expanded="${open}" aria-label="${phrase`Chat actions`}" title="${phrase`Chat actions`}">${icon('more')}</button>`
    + (open ? itemMenu(item.ref.id, item.pinned) : '') + '</span></span>'
    + (confirm ? `<div class="tc-confirm" role="alertdialog" aria-label="${phrase`Delete chat`}"><p>${phrase`Delete this chat for good? Tess forgets it.`}</p><button type="button" class="btn editor-small danger" data-a="tcDeleteConfirm" data-id="${esc(item.ref.id)}">${phrase`Delete`}</button><button type="button" class="btn editor-small" data-a="tcDeleteCancel">${phrase`Cancel`}</button></div>` : '') + '</div>';
}
function listBody(tc) {
  const l = tc.list;
  if (l.status === 'loading' && !l.items.length) return `<p class="tc-muted tc-pad" role="status">${phrase`Loading chats…`}</p>`;
  if (l.status === 'error') return `<p class="tc-muted tc-pad" role="alert">${tessMessage(l.error)} <button type="button" class="tc-inline-link" data-a="tcReloadList">${phrase`Try again`}</button></p>`;
  if (!l.items.length) return `<p class="tc-muted tc-pad">${l.q ? phrase('No chat matches.') : phrase('No chats yet.')}</p>`;
  return `<div class="tc-list">${l.items.map(item => historyItem(item, tc, true)).join('')}${l.nextCursor ? `<button type="button" class="tc-link-btn tc-pad" data-a="tcMoreList">${phrase`Show more`}</button>` : ''}</div>`;
}
const searchBox = tc => `<label class="tc-search">${icon('search')}<input type="search" name="q" value="${esc(tc.list.q)}" data-in="tcSearch" data-focus="tc-search" placeholder="${phrase`Search chats`}" aria-label="${phrase`Search chats`}" maxlength="200"></label>`;
function historyPopover(tc) {
  return `<div class="tc-pop tc-history" role="dialog" aria-label="${phrase`Chat history`}" data-tc-pop><div class="tc-pop-head"><strong>${phrase`Chat history`}</strong></div>${searchBox(tc)}${listBody(tc)}</div>`;
}

// ---------- empty state ----------
function empty(tc, ctx, full) {
  const suggestions = suggestionsFor(ctx.route);
  const logo = tessCube('think', 'tc-empty-cube');
  if (full) return `<div class="tc-empty tc-empty-full">${logo}<h2>${phrase`What can I help you build?`}</h2><div class="tc-suggest-row">${[phrase('Analyze data'), phrase('Find data'), phrase('Run exploratory data analysis')].map(s => `<button type="button" class="tc-suggest" data-a="tcSuggest" data-value="${esc(s)}"${ctx.off ? ' disabled' : ''}>${esc(s)}</button>`).join('')}</div></div>`;
  return `<div class="tc-empty">${logo}<h2>${phrase`Tess`}</h2><p class="tc-muted">${phrase`Run multi-step data and AI tasks`}</p><div class="tc-suggest-row">${suggestions.map(s => `<button type="button" class="tc-suggest" data-a="tcSuggest" data-value="${esc(s)}"${ctx.off ? ' disabled' : ''}>${esc(s)}</button>`).join('')}</div></div>`;
}
function agentProblem(tc) { return tc.agentError ? `<div class="tc-error" role="alert"><strong>${phrase`Tess is not ready`}</strong><p>${tessMessage(tc.agentError)}</p><button type="button" class="btn editor-small" data-a="tcRetryAgent">${phrase`Try again`}</button></div>` : ''; }
function convProblem(tc) { return tc.convError ? `<div class="tc-error" role="alert"><p>${tessMessage(tc.convError)}</p></div>` : ''; }

// ---------- conversation tabs ----------
// Each open conversation is a tab in the panel header (short title, state dot, ⋮ with the history actions, × closes the tab only). A new chat
// that has no id yet is the last tab until Tess creates it.
function tabItem(id, tc) {
  const item = tc.list.items.find(row => row.ref.id === id), active = tc.conv?.ref?.id === id;
  const title = String((active && tc.conv ? titleOf(tc.conv) : tc.tabTitles[id]) || '').trim() || phrase('New chat');
  const running = active ? tc.busy || item?.running === true : item?.running === true;
  const open = tc.menu?.type === 'item' && tc.menu.id === id;
  if (tc.renaming === id) return `<form class="tc-rename tc-tab-rename" data-submit="tcRenameSubmit" data-id="${esc(id)}"><input name="title" maxlength="300" value="${esc(title)}" aria-label="${phrase`Chat name`}" data-focus="tc-rename" required><button class="btn editor-small primary" type="submit">${phrase`Save`}</button><button class="btn editor-small" type="button" data-a="tcRenameCancel">${phrase`Cancel`}</button></form>`;
  return `<div class="tc-tab${active ? ' active' : ''}" role="tab" aria-selected="${active}" data-tab="${esc(id)}"><button type="button" class="tc-tab-main" data-a="tcTabOpen" data-id="${esc(id)}" title="${esc(title)}"><span class="tc-dot ${running ? 'running' : 'idle'}" role="img" aria-label="${running ? phrase('Running') : phrase('Idle')}"></span><span class="tc-tab-title">${esc(title)}</span></button>`
    + `<button type="button" class="icon-btn tc-icon-btn tc-tab-btn" data-a="tcItemMenu" data-id="${esc(id)}" data-tc-trigger aria-haspopup="menu" aria-expanded="${open}" aria-label="${phrase`Chat actions`}" title="${phrase`Chat actions`}">${icon('more', 12)}</button>`
    + `<button type="button" class="icon-btn tc-icon-btn tc-tab-btn" data-a="tcTabClose" data-id="${esc(id)}" aria-label="${phrase`Close tab`}" title="${phrase`Close tab`}">${icon('close', 12)}</button>`
    + '</div>';
}
// The provisional "New chat" tab exists only while the chat has no id; once Tess creates it, the chat's own tab takes its place (never both, never an untitled one).
export const stripTabs = tc => [...new Set(tc.tabs.filter(id => typeof id === 'string' && id))];
function tabStrip(tc) {
  const ids = stripTabs(tc);
  if (!ids.length) return '';
  const fresh = tc.conv ? '' : `<div class="tc-tab active" role="tab" aria-selected="true"><span class="tc-tab-main"><span class="tc-dot ${tc.busy ? 'running' : 'idle'}" role="img" aria-label="${tc.busy ? phrase('Running') : phrase('Idle')}"></span><span class="tc-tab-title">${phrase`New chat`}</span></span><button type="button" class="icon-btn tc-icon-btn tc-tab-btn" data-a="tcTabClose" data-id="" aria-label="${phrase`Close tab`}" title="${phrase`Close tab`}">${icon('close', 12)}</button></div>`;
  // The ⋮ menu and the delete confirmation sit outside the scrolling strip so nothing is clipped.
  const menuId = tc.menu?.type === 'item' && ids.includes(tc.menu.id) ? tc.menu.id : null, confirmId = ids.includes(tc.confirmDelete) ? tc.confirmDelete : null;
  const extra = (menuId ? itemMenu(menuId, tc.list.items.find(row => row.ref.id === menuId)?.pinned === true) : '')
    + (confirmId ? `<div class="tc-confirm" role="alertdialog" aria-label="${phrase`Delete chat`}"><p>${phrase`Delete this chat for good? Tess forgets it.`}</p><button type="button" class="btn editor-small danger" data-a="tcDeleteConfirm" data-id="${esc(confirmId)}">${phrase`Delete`}</button><button type="button" class="btn editor-small" data-a="tcDeleteCancel">${phrase`Cancel`}</button></div>` : '');
  return `<div class="tc-tabs-wrap"><div class="tc-tabs" role="tablist" aria-label="${phrase`Open chats`}">${ids.map(id => tabItem(id, tc)).join('')}${fresh}</div>${extra}</div>`;
}

// ---------- header and panel ----------
function moreMenu(tc) {
  return `<div class="tc-menu" role="menu" data-tc-pop><button role="menuitem" type="button" data-a="tcOpenSettings">${phrase`Tess settings`}</button><button role="menuitem" type="button" data-a="tcOpenCustomizations">${phrase`Customizations`}</button><button role="menuitem" type="button" data-a="tcOpenHelp">${phrase`Help`}</button></div>`;
}
function header(tc, full) {
  const title = tc.conv ? titleOf(tc.conv) : phrase('New chat');
  return `<header class="tc-head">${iconButton(full ? 'collapse' : 'expand', full ? 'tcExit' : 'tcExpand', full ? phrase('Exit full page') : phrase('Expand to full page'))}${!full && stripTabs(tc).length ? tabStrip(tc) : `<h2 class="tc-title" title="${esc(title)}">${esc(title)}</h2>`}${iconButton('edit', 'tcNew', phrase('New chat'))}<span class="tc-pop-host tc-pop-anchor"><button type="button" class="icon-btn tc-icon-btn" data-a="tcHistory" data-tc-trigger aria-haspopup="dialog" aria-expanded="${tc.menu?.type === 'history'}" aria-label="${phrase`Chat history`}" title="${phrase`Chat history`}">${icon('history')}</button>${tc.menu?.type === 'history' ? historyPopover(tc) : ''}</span><span class="tc-pop-host"><button type="button" class="icon-btn tc-icon-btn" data-a="tcMore" data-tc-trigger aria-haspopup="menu" aria-expanded="${tc.menu?.type === 'more'}" aria-label="${phrase`More`}" title="${phrase`More`}">${icon('more')}</button>${tc.menu?.type === 'more' ? moreMenu(tc) : ''}</span>${full ? '' : iconButton('close', 'tcClose', phrase('Close Tess'))}</header>`;
}
function body(tc, ctx, full) {
  const has = tc.conv?.messages?.length || tc.pending || tc.busy;
  return `<div class="tc-body" data-keep="tc-body">${has ? threadHtml(tc, ctx) : empty(tc, ctx, full)}${convProblem(tc)}${agentProblem(tc)}</div>${composer(tc, ctx)}`;
}
export function tessChatPanel(tc, ctx) {
  return `<aside class="tc-panel tc-${ctx.view === 'docked' ? 'docked' : 'side'}" aria-label="${phrase`Tess`}" data-tess-panel>${header(tc, false)}${body(tc, ctx, false)}</aside>`;
}

// ---------- full page ----------
// ---------- dialogs ----------
// Side dialog as the reference one: title with ×, vertical navigation on the left, the section on the right.
function dialogShell(title, label, inner, size = '') {
  return `<div class="tc-scrim" data-a="tcCloseDialog"></div><aside class="tc-dialog ${size}" role="dialog" aria-modal="true" aria-label="${esc(label)}" data-modal-root><header class="tc-head"><h2 class="tc-title">${esc(title)}</h2>${iconButton('close', 'tcCloseDialog', phrase('Close'))}</header><div class="tc-dialog-body">${inner}</div></aside>`;
}
const navItem = (label, selected, action = '', value = '') => `<button role="tab" type="button" class="tc-nav-item" aria-selected="${selected}"${action ? ` data-a="${action}" data-value="${value}"` : ''}>${esc(label)}</button>`;
const sidePage = (items, title, note, inner) => `<div class="tc-split"><nav class="tc-nav" role="tablist" aria-orientation="vertical">${items}</nav><div class="tc-section" role="tabpanel"><h3 class="tc-section-title">${esc(title)}</h3>${note ? `<p class="tc-section-note">${esc(note)}</p>` : ''}${inner}</div></div>`;
function settingsDialog(tc, ctx) {
  const view = ctx.view, mode = ctx.defaultApproval;
  const radio = (name, value, label, detail, current, action, glyph = '') => `<label class="tc-radio"><input type="radio" name="${name}" value="${value}"${current === value ? ' checked' : ''} data-in="${action}">${glyph ? icon(glyph) : ''}<span><strong>${esc(label)}</strong>${detail ? `<span class="tc-muted">${esc(detail)}</span>` : ''}</span></label>`;
  const inner = `<fieldset class="tc-field"><legend>${phrase`Toggle panel view`}</legend>${radio('tcView', 'docked', phrase('Docked'), '', view, 'tcViewSet', 'panelDocked')}${radio('tcView', 'side', phrase('Side'), '', view, 'tcViewSet', 'panelSide')}</fieldset><fieldset class="tc-field"><legend>${phrase`Actions`}</legend>${APPROVAL_MODES.map(m => radio('tcApproval', m.value, m.label, m.detail, mode, 'tcApprovalDefault')).join('')}</fieldset>`;
  return dialogShell(phrase('Tess settings'), phrase('Tess settings'), sidePage(navItem(phrase('General'), true), phrase('General'), '', inner), 'wide');
}
function helpDialog() {
  return dialogShell(phrase('Help'), phrase('Help'), `<section class="tc-help"><h3>${phrase`Shortcuts`}</h3><ul><li><kbd>Enter</kbd> ${phrase`sends,`} <kbd>Shift</kbd>+<kbd>Enter</kbd> ${phrase`adds a line.`}</li><li><kbd>@</kbd> ${phrase`mentions an object,`} <kbd>/</kbd> ${phrase`lists commands.`}</li><li><kbd>↑</kbd> <kbd>↓</kbd> ${phrase`walk through what you sent before.`}</li><li><kbd>Esc</kbd> ${phrase`closes a menu.`}</li></ul><h3>${phrase`Commands`}</h3><ul>${COMMANDS.map(c => `<li><strong>${esc(c.name)}</strong> ${esc(c.hint)}</li>`).join('')}</ul><p class="tc-muted">${phrase`Tess only sees what you are allowed to read, and it never runs an action on its own: actions wait for your approval in Actions.`}</p></section>`);
}
function instructionBlock(title, note, state, key, canEdit) {
  const s = state || {status: 'loading'};
  const inner = s.status === 'loading' ? `<p class="tc-muted" role="status">${phrase`Checking…`}</p>`
    : s.status === 'error' ? `<p class="tc-muted" role="alert">${tessMessage(s.error)}</p>`
    : s.file ? `<p class="tc-file">${esc(s.file.path || s.file.name)}</p><a class="btn editor-small" href="${esc(s.file.href)}">${phrase`Open instructions file`}</a>`
    : canEdit ? `<button type="button" class="btn editor-small primary" data-a="tcAddInstructions" data-value="${esc(key)}">${phrase`Add instructions file`}</button>`
    : `<p class="tc-muted">${phrase`Only workspace admins can add this file.`}</p>`;
  return `<section class="tc-instr"><h4>${esc(title)}</h4><p class="tc-muted">${esc(note)}</p>${inner}</section>`;
}
function memoryCard(memory, tc) {
  const id = memory.ref.id, editing = tc.memEdit === id, confirm = tc.memConfirm === id, history = tc.memHistory?.id === id ? tc.memHistory : null;
  const pending = memory.state === 'pending';
  const confidence = typeof memory.confidence === 'number' ? phrase`${Math.round(memory.confidence * 100)}% sure` : '';
  const origin = ORIGIN_LABELS[memory.sourceKind] || '';
  return `<article class="tc-memory" data-state="${esc(memory.state)}"><div class="tc-memory-meta"><span class="tc-badge">${esc(SCOPE_LABELS[memory.scope] || memory.scope)}</span>${pending ? `<span class="tc-badge warn">${phrase`Pending approval`}</span>` : ''}${origin ? `<span class="tc-muted">${esc(origin)}</span>` : ''}${confidence ? `<span class="tc-muted">${esc(confidence)}</span>` : ''}</div>`
    + (editing ? `<form data-submit="tcMemorySave" data-id="${esc(id)}"><textarea name="text" rows="3" maxlength="${MEMORY_TEXT_LIMIT}" aria-label="${phrase`Memory text`}" data-focus="tc-memory-text" required>${esc(memory.text)}</textarea><div class="tc-row"><button class="btn editor-small primary" type="submit">${phrase`Save`}</button><button class="btn editor-small" type="button" data-a="tcMemoryEditCancel">${phrase`Cancel`}</button></div></form>` : `<p class="tc-memory-text">${esc(memory.text)}</p>`)
    + `<div class="tc-row">${pending ? `<button type="button" class="btn editor-small primary" data-a="tcMemoryDecide" data-id="${esc(id)}" data-value="approve">${phrase`Approve`}</button><button type="button" class="btn editor-small" data-a="tcMemoryDecide" data-id="${esc(id)}" data-value="reject">${phrase`Reject`}</button>` : ''}<button type="button" class="btn editor-small" data-a="tcMemoryEdit" data-id="${esc(id)}">${phrase`Edit`}</button><button type="button" class="btn editor-small" data-a="tcMemoryHistory" data-id="${esc(id)}" aria-expanded="${Boolean(history)}">${phrase`History`}</button><button type="button" class="btn editor-small danger" data-a="tcMemoryForget" data-id="${esc(id)}">${phrase`Forget`}</button></div>`
    + (confirm ? `<div class="tc-confirm" role="alertdialog" aria-label="${phrase`Forget memory`}"><p>${phrase`Tess will forget this for good.`}</p><button type="button" class="btn editor-small danger" data-a="tcMemoryForgetConfirm" data-id="${esc(id)}">${phrase`Forget`}</button><button type="button" class="btn editor-small" data-a="tcMemoryForgetCancel">${phrase`Cancel`}</button></div>` : '')
    + (history ? (history.status === 'loading' ? `<p class="tc-muted" role="status">${phrase`Loading history…`}</p>` : history.status === 'error' ? `<p class="tc-muted" role="alert">${tessMessage(history.error)}</p>` : `<ol class="tc-history-list">${history.items.map(v => `<li><span>${esc(v.text)}</span><span class="tc-muted">${esc(phrase(v.state))} · ${esc(ageLabel(v.createdAt))}</span></li>`).join('')}${history.decisions.map(d => `<li><span>${esc(d.decision === 'approve' ? phrase('Approved') : phrase('Rejected'))}</span><span class="tc-muted">${esc(ageLabel(d.decidedAt))}</span></li>`).join('')}</ol>`) : '') + '</article>';
}
export function customizationSection(tc, ctx, tab) {
  let inner, title, note;
  if (tab === 'instructions') {
    title = phrase('Instructions');
    note = phrase('Instructions are persistent context Tess reads at the start of every conversation. Files hold up to 20 000 characters.');
    inner = `${instructionBlock(phrase('User instructions'), phrase('Only for you. Saved as .assistant_instructions.md in your folder.'), tc.instructions.user, 'user', true)}${instructionBlock(phrase('Workspace instructions'), phrase('For everyone. When workspace and user instructions conflict, workspace takes priority.'), tc.instructions.workspace, 'workspace', ctx.isAdmin)}`;
  } else {
    const m = tc.mem;
    title = phrase('Memories');
    note = phrase('What Tess remembers to help you. You can edit or forget any of it.');
    inner = `<div class="tc-seg" role="group" aria-label="${phrase`Memory filter`}">${MEMORY_FILTERS.map(f => `<button type="button" class="tc-seg-btn" aria-pressed="${tc.memFilter === f.value}" data-a="tcMemoryFilter" data-value="${f.value}">${esc(f.label)}</button>`).join('')}</div>`
      + (m.status === 'loading' ? `<p class="tc-muted" role="status">${phrase`Loading memories…`}</p>` : m.status === 'error' ? `<p class="tc-muted" role="alert">${tessMessage(m.error)}</p>` : m.items.length ? m.items.map(item => memoryCard(item, tc)).join('') : `<p class="tc-muted">${phrase`Nothing here yet. Tess saves a memory when you ask it to remember something.`}</p>`)
      + (m.error && m.status !== 'error' ? `<p class="tc-muted" role="alert">${tessMessage(m.error)}</p>` : '');
  }
  return `<h1 class="one-title">${esc(title)}</h1><p class="one-mcp-note">${esc(note)}</p>${inner}`;
}
export function tessChatDialogs(tc, ctx) {
  if (tc.dialog === 'settings') return settingsDialog(tc, ctx);
  if (tc.dialog === 'help') return helpDialog();
  return '';
}
export {routeLabel};
