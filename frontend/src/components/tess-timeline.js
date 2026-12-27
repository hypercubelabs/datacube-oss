// DAT-203: Tess step timeline as in reference. "Thinking" with the card column while running; "Thought process" collected (clickable)
// later; and compact sources ("N sources" + origins). Pure renderer: the text of each step comes from src/services/tess-steps.js and everything is escaped.
// The icon drawings, object chip and tool card (with Ask first Approve/Reject) are from the panel component and arrive in `helpers`.
import {phrase} from '../core/i18n.js';
import {phaseDelay} from '../core/reveal-once.js';
import {esc} from '../core/utils.js';
import {describeStep, sourceSummary} from '../services/tess-steps.js';
import {nameChip} from '../services/tess-chat-model.js';

const CARD_ICON = {search: 'search', ontology: 'search', table: 'table', sql: 'table', tool: 'gear'};

function chipFor(chip, helpers) {
  if (chip.kind === 'table') return helpers.chip(nameChip(chip.name));
  return helpers.chip({id: chip.name, name: chip.name, short: chip.count == null ? chip.short : `${chip.short} (${chip.count})`, kind: chip.kind});
}

function card(step, key, view, helpers) {
  const d = describeStep(step);
  // In progress: the Tess cube spinning (the same as the header; MARCA.md §7), not the generic hexagon.
  const spinner = d.running && !d.progress ? `<span class="tc-tl-spin">${helpers.cube}</span>` : '';
  const dot = d.dot ? '<span class="tc-tl-dot" aria-hidden="true"></span>' : '';
  const label = `<span class="tc-tl-text">${esc(d.text)}${d.quote ? ` <span class="tc-tl-quote">“${esc(d.quote)}”</span>` : ''}</span>`;
  const chips = d.chips.length ? `<span class="tc-chips tc-tl-chips">${d.chips.map(chip => chipFor(chip, helpers)).join('')}</span>` : '';
  const progress = d.progress ? `<span class="tc-tl-progress" role="progressbar" aria-label="${phrase`Query running`}"><span style="${phaseDelay(1400)}"></span></span>` : '';
  const body = `<span class="tc-tl-row">${helpers.icon(CARD_ICON[d.icon] || 'gear', 16)}${dot}${label}${chips}${spinner}</span>${progress}`;
  const open = d.expandable && (view.expandAll ? !d.running : view.openTools.has(key));
  if (open) return `<li class="tc-tl-card tc-tl-decide">${helpers.toolCard(step, key, view.tc, body, view.toolAction)}</li>`;
  const state = esc(step.state || 'running');
  return d.expandable && !d.running && step.id && !String(step.id).startsWith('pending.')
    ? `<li class="tc-tl-card tc-tl-click" data-state="${state}" data-tool="${esc(d.tool)}"><button type="button" class="tc-tl-open" data-a="${esc(view.toolAction || 'tcTool')}" data-id="${esc(key)}" aria-expanded="false">${body}</button></li>`
    : `<li class="tc-tl-card" data-state="${state}" data-tool="${esc(d.tool)}">${body}</li>`;
}

/**
 * view: {id, steps, running, open, header, openTools, tc}. Steps awaiting the person's decision keep their full tool card (Approve / Reject).
 * Returns '' without steps and without a running turn.
 */
export function timelineHtml(view, helpers) {
  const steps = view.steps || [];
  if (!steps.length && !view.running) return '';
  const cube = view.running ? helpers.cube : '';
  const head = `<button type="button" class="tc-tl-head" data-a="${esc(view.toggleAction || 'tcSteps')}" data-id="${esc(view.id)}" aria-expanded="${view.open}">${cube}<span class="tc-tl-title">${esc(view.header)}</span>${helpers.icon('chevron', 12)}</button>`;
  if (!view.open) return `<div class="tc-tl" data-running="${view.running}">${head}</div>`;
  const items = steps.map((step, i) => {
    const key = `${view.id}:${i}`;
    return view.decide(step) ? `<li class="tc-tl-card tc-tl-decide">${helpers.toolCard(step, key, view.tc)}</li>` : card(step, key, view, helpers);
  }).join('');
  return `<div class="tc-tl" data-running="${view.running}">${head}${items ? `<ol class="tc-tl-list" aria-label="${phrase`Steps`}">${items}</ol>` : ''}</div>`;
}

/** Compact fonts below the answer: "N sources" opens the list (native details, no script) and the source chips next to it. */
export function sourcesRowHtml(sources, chips, helpers) {
  const summary = sourceSummary(sources);
  if (!summary.count) return '';
  const origins = summary.origins.map(origin => `<span class="tc-chip tc-origin">${esc(origin.text)}</span>`).join('');
  const list = chips.length ? `<div class="tc-chips tc-sources-list">${chips.map(chip => helpers.chip(chip)).join('')}</div>` : '';
  return `<details class="tc-sources"><summary class="tc-sources-btn">${esc(summary.label)}</summary>${list}</details>${origins}`;
}

export const ownsRun = (message, tc) => !!(tc.busy && message?.role === 'assistant' && message.invocation?.id && message.invocation.id === tc.invocationId);
