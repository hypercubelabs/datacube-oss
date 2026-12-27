// The Tess side panel of the SQL Editor (the reference assistant panel): a conversation about the query being written.
// Pure renderer; src/actions/tess-editor.js owns the state {messages, busy, draft, unavailable}.
import {phrase} from '../core/i18n.js';
import {revealOnce} from '../core/reveal-once.js';
import {esc} from '../core/utils.js';
import {tessMessage, tessAttrs, tessThinking, offTip} from './tess-unavailable.js';
import {answerExtras} from './tess-answer.js';
import {routeNote} from './tess-route.js';
import {tessStatus} from '../services/tess-status.js';

const lines = text => esc(text).replace(/\n/g, '<br>');
function message(m, index) {
  if (m.role === 'user') return `<article class="tess-msg tess-user"><strong>${phrase`You`}</strong><p>${lines(m.text)}</p></article>`;
  if (m.error) return `<article class="tess-msg tess-error" role="alert"><strong>${phrase`Tess`}</strong><p>${tessMessage(m.error)}</p></article>`;
  const code = m.sql ? `<pre class="tess-code"><code>${esc(m.sql)}</code></pre><div class="tess-actions"><button type="button" class="btn editor-small" data-a="editorTessApply" data-index="${index}" data-value="replace">${phrase`Replace query`}</button><button type="button" class="btn editor-small" data-a="editorTessApply" data-index="${index}" data-value="insert">${phrase`Insert at cursor`}</button><button type="button" class="btn editor-small" data-a="editorTessCopy" data-index="${index}">${phrase`Copy`}</button></div>` : '';
  return `<article class="tess-msg tess-answer${revealOnce(m)}"><strong>${phrase`Tess`}</strong><p>${lines(m.text)}</p>${code}${answerExtras(m)}${routeNote(m.routing, {open: m.routeOpen, attrs: `data-scope="editor" data-index="${index}"`})}${m.usage ? `<small class="tess-usage">${esc(m.usage)}</small>` : ''}</article>`;
}
export function tessPanel(u = {}) {
  const busy = !!u.busy, list = u.messages || [];
  const intro = list.length ? '' : `<p>${phrase`How can I help you today?`}</p><p class="tess-hint">${phrase`Describe the query you need, ask Tess to explain the one you wrote, or to fix its error. Tess only sees the tables you are allowed to read.`}</p>`;
  return `${intro}<div class="tess-thread" role="log" aria-live="polite">${list.map(message).join('')}${busy ? tessThinking(phrase('Tess is thinking…'), [phrase('Reading your query'), phrase('Looking up the tables you can use'), phrase('Writing the answer')], Math.max(0, (u.stage ?? 1) - 0)) : ''}</div>`
    + `<div class="tess-quick"><button type="button" class="btn editor-small" data-a="editorTessExplain"${tessAttrs({disabled: busy})}>${phrase`Explain query`}</button><button type="button" class="btn editor-small" data-a="editorTessFix"${tessAttrs({disabled: busy || !u.hasError, title: u.hasError ? '' : phrase('Available after a query fails')})}>${phrase`Fix error`}</button>${list.length ? `<button type="button" class="btn editor-small" data-a="editorTessClear"${busy ? ' disabled' : ''}>${phrase`Clear`}</button>` : ''}</div>`
    + `<form data-submit="editorTessSend" class="tess-form"><textarea name="prompt" data-in="editorTessDraft" data-focus="tess-prompt" rows="3" maxlength="16000" placeholder="${phrase`Ask Tess to write a query…`}" aria-label="${phrase`Ask Tess`}"${busy || tessStatus.isOff() ? ' disabled' : ''} required>${esc(u.draft || '')}</textarea><button class="btn primary"${tessAttrs({disabled: busy})}>${phrase`Generate`}</button></form>${tessStatus.isOff() ? `<p class="tess-off-note" role="status">${offTip()}</p>` : ''}`;
}
