// DAT-203: Tess parts for the Tess timeline (even panel design, Tess visual). The "Executed SQL query" card opens with the query
// and result table, as in the reference. Everything escaped; no HTML of the model arrives at DOM.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {oi, lamp} from './genie-one-ui.js';
import {needsDecision} from '../services/tess-chat-model.js';

const ICONS = {search: 'search', table: 'grid', gear: 'bars', chevron: 'chevron'};
const cell = value => esc(value === null || value === undefined ? '' : value);

function resultTable(table) {
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) return '';
  const head = table.columns.map(name => `<th scope="col">${esc(String(name))}</th>`).join('');
  const rows = table.rows.map(row => `<tr>${row.map(value => `<td>${cell(value)}</td>`).join('')}</tr>`).join('');
  const total = Number.isFinite(table.total) ? phrase`${table.total} row${table.total === 1 ? '' : 's'}${table.truncated ? phrase` (first ${table.rows.length} shown)` : ''}` : '';
  return `<div class="tc-answer-table one-result" role="region" aria-label="${phrase`Query result`}" tabindex="0"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>${total ? `<p class="one-result-foot">${esc(total)}</p>` : ''}`;
}

function toolBody(step, key, tc, head, toggleAction) {
  const sql = step.toolName === 'run_sql' && typeof step.input === 'string' && step.input ? `<pre class="tc-code one-sql"><code>${esc(step.input)}</code></pre>` : '';
  const decide = needsDecision(step) ? `<div class="tc-approve" role="group" aria-label="${phrase`Approve this step`}"><span>${phrase`Tess wants to run this step.`}</span><button type="button" class="one-pill dark small" data-a="oneStepApprove" data-id="${esc(step.id || '')}">${phrase`Approve`}</button><button type="button" class="one-pill small" data-a="oneStepReject" data-id="${esc(step.id || '')}">${phrase`Reject`}</button></div>` : '';
  const row = head || `<span class="tc-tl-row">${esc(step.title || step.toolName || phrase('Step'))}</span>`;
  // Opened by click: the header remains the button that closes the card.
  const text = head && toggleAction ? `<button type="button" class="tc-tl-open" data-a="${esc(toggleAction)}" data-id="${esc(key)}" aria-expanded="true">${row}</button>` : row;
  return `<div class="tc-tool one-tool" data-state="${esc(step.state || 'done')}">${text}${sql}${resultTable(step.table)}${decide}</div>`;
}

export const oneTimelineHelpers = {
  icon: (name, size = 16) => oi(ICONS[name] || 'bars', size),
  chip: chip => (chip.href ? `<a class="tc-chip" href="${esc(chip.href)}" title="${esc(chip.name)}"><span class="tc-chip-text">${esc(chip.short || chip.name)}</span></a>` : `<span class="tc-chip" title="${esc(chip.name)}"><span class="tc-chip-text">${esc(chip.short || chip.name)}</span></span>`),
  toolCard: toolBody,
  get cube() { return lamp(18, 'think'); },
};
export {needsDecision};
