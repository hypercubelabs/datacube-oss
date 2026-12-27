// The Tess drawer (Home "Ask", Code mode): pure renderer; src/actions/tess-home.js owns the state {messages, busy, draft}.
import {phrase} from '../core/i18n.js';
import {revealOnce} from '../core/reveal-once.js';
import {esc,} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {tessMessage, tessAttrs, tessThinking, offTip} from './tess-unavailable.js';
import {answerExtras} from './tess-answer.js';
import {routeNote} from './tess-route.js';
import {tessStatus} from '../services/tess-status.js';

const lines = text => esc(text).replace(/\n/g, '<br>');
function message(m, index) {
  if (m.role === 'user') return `<article class="tess-msg tess-user"><strong>${phrase`You`}</strong><p>${lines(m.text)}</p></article>`;
  if (m.error) return `<article class="tess-msg tess-error" role="alert"><strong>${phrase`Tess`}</strong><p>${tessMessage(m.error)}</p></article>`;
  const code = m.sql ? `<pre class="tess-code"><code>${esc(m.sql)}</code></pre><div class="tess-actions"><button type="button" class="btn editor-small" data-a="tessDrawerCopy" data-index="${index}">${phrase`Copy`}</button></div>` : '';
  return `<article class="tess-msg tess-answer${revealOnce(m)}"><strong>${phrase`Tess`}</strong><p>${lines(m.text)}</p>${code}${answerExtras(m)}${routeNote(m.routing, {open: m.routeOpen, attrs: `data-scope="drawer" data-index="${index}"`})}</article>`;
}
export function tessDrawer(u = {}) {
  const busy = !!u.busy, list = u.messages || [], off = tessStatus.isOff();
  return `<div class="drawer" role="dialog" aria-label="${phrase`Tess`}"><header><strong>${phrase`Tess`}</strong>${list.length ? `<button type="button" class="btn editor-small" data-a="tessDrawerClear">${phrase`Clear`}</button>` : ''}<button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${ic('close')}</button></header>`
    + `${list.length ? '' : `<p>${phrase`How can I help you today?`}</p><p class="tess-hint">${phrase`Describe what you need. Tess answers with a query you can copy; it only sees the tables you are allowed to read.`}</p>`}`
    + `<div class="tess-thread" role="log" aria-live="polite">${list.map(message).join('')}${busy ? tessThinking(phrase('Tess is thinking…'), [phrase('Reading your question'), phrase('Writing the answer')], 1) : ''}</div>`
    + `<form data-submit="tessAsk" class="tess-form"><textarea id="genie-query" name="prompt" rows="3" maxlength="16000" placeholder="${phrase`Ask Tess...`}" aria-label="${phrase`Ask Tess`}" data-in="tessDrawerDraft"${busy || off ? ' disabled' : ''} required>${esc(u.draft || '')}</textarea><button class="btn primary"${tessAttrs({disabled: busy})}>${phrase`Send`}</button></form>${off ? `<p class="tess-off-note" role="status">${esc(offTip())}</p>` : ''}</div>`;
}
