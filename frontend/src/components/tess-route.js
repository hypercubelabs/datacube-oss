// The quiet line under a Tess answer: "Answered by Claude Haiku 4.5 · Auto · explain", the summary of a many-step answer and, on a click,
// the model of each step (ADR-27). `attrs` carries the data-* the toggle action needs (scope and id or index).
import {esc} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {routingNote} from '../services/tess-routing.js';

export function routeNote(routing, {open = false, attrs = ''} = {}) {
  const note = routingNote(routing);
  if (!note) return '';
  const steps = open ? `<ol class="tess-route-steps" aria-label="${esc(t('tessAuto.stepsTitle'))}">${note.detail.map(step => `<li>${esc([step.stage, step.model, step.how, step.cost].filter(Boolean).join(' · '))}</li>`).join('')}</ol>` : '';
  return `<div class="tess-route"><button type="button" class="tess-route-line" data-a="tessRouteToggle" aria-expanded="${open}" title="${esc(t('tessAuto.showSteps'))}" ${attrs}>${esc(note.line)}</button>${note.summary ? `<span class="tess-route-sum">${esc(note.summary)}</span>` : ''}${steps}</div>`;
}
