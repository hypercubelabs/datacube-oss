// Tess inside a notebook, as the reference product draws it: the prompt box in the cell, the divider between cells, the pending-cells bar
// and the box shown when the notebook is empty. The logic is in actions/notebook-tess.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {spinner} from '../shell/skeletons.js';
import {tessAttrs} from './tess-unavailable.js';
import {EU} from '../core/editor-state.js';
import {nbt, pendingOf, pendingCount, isOpen} from '../core/notebook-tess-state.js';

export const ROTATING = [phrase('create a query with a table'), phrase('train a model'), phrase('turn thoughts into results')];
export const rotating = {index: 0};
const kbd = text => `<kbd>${text}</kbd>`;
const SEND = '<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8h11M8.5 3.5 13 8l-4.5 4.5"/></svg></span>';
const CODE_ICON = '<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5l3.5 3.5-3.5 3.5"/></svg></span>';

// The prompt box of one cell: open while writing or generating, and while a suggestion waits for Accept or Reject.
export function tessBox(id, cell) {
  const t = nbt(), p = pendingOf(id, cell.id), open = isOpen(id, cell.id);
  if (!open && !p) return '';
  const busy = open && t.busy, value = p ? p.prompt : t.draft;
  const buttons = busy
    ? `<button class="btn editor-small" data-a="nbtStop">${phrase`Stop ${kbd('ESC')}`}</button><button class="btn primary editor-small" disabled>${spinner('inline')}${phrase`Generating`}</button>`
    : p
      ? `<button class="btn editor-small" data-a="nbtReject">${phrase`Reject ${kbd('Esc')}`}</button><span class="nbt-split"><button class="btn primary editor-small" data-a="nbtAccept">${phrase`Accept ${kbd('⏎')}`}</button><button class="btn primary editor-small" data-a="nbtAcceptMenu" aria-haspopup="menu" aria-expanded="${t.menu ? 'true' : 'false'}" aria-label="${phrase`More accept options`}">${ic('chevron')}</button></span>`
      : `<button class="btn editor-small" data-a="nbtCancel">${phrase`Cancel ${kbd('ESC')}`}</button><button class="btn primary editor-small" data-a="nbtGenerate" data-nbt-generate ${String(value).trim() ? '' : 'disabled'}>${phrase`Generate ${kbd('⏎')}`}</button>`;
  const menu = p && t.menu ? `<div class="nbt-menu" role="menu"><button role="menuitem" data-a="nbtAcceptRun">${phrase`Accept &amp; Run`}${kbd('Ctrl + ⏎')}</button></div>` : '';
  const error = open && t.error ? `<div class="nbt-error" role="alert">${esc(t.error)}</div>` : '';
  return `<div class="nbt-wrap"><div class="nbt-box"><input class="nbt-input" data-focus="nbt-input" data-in="nbtDraft" maxlength="16000" autocomplete="off" aria-label="${phrase`Describe what Tess Code should write in this cell`}" placeholder="${phrase`@ for objects, / for commands, ↑↓ for history`}" value="${esc(value)}"${busy || p ? ' readonly' : ''}><div class="nbt-actions">${buttons}</div>${menu}</div>${error}</div>`;
}

// Between two cells (and after the last one): full width layout, new code cell, new text cell, new cell with Tess.
export function cellDivider(cell) {
  const label = EU.wide ? phrase('Switch to default width layout') : phrase('Switch to full width layout');
  return `<div class="cell-divider" data-after="${cell.id}"><div class="cd-rail"><button class="icon-btn" data-a="nbtWide" aria-label="${label}" title="${label}">${CODE_ICON}</button></div><div class="cd-main"><i aria-hidden="true"></i><button data-a="editorAddCell" data-cell="${cell.id}" data-value="Code">${ic('New')}${phrase`Code`}</button><button data-a="editorAddCell" data-cell="${cell.id}" data-value="Markdown">${ic('New')}${phrase`Text`}</button><button data-a="nbtNew" data-cell="${cell.id}"${tessAttrs()}>${ic('Tess Code')}Tess Code</button><i aria-hidden="true"></i></div><div></div></div>`;
}

export function pendingBar(id) {
  const n = pendingCount(id);
  return n ? `<div class="nbt-bar" role="region" aria-label="${phrase`Pending suggestions`}"><span>${phrase`${n} pending cell`}${n > 1 ? 's' : ''}</span><button class="btn editor-small" data-a="nbtRejectAll">${phrase`Reject all cells`}</button><button class="btn primary editor-small" data-a="nbtAcceptAll">${phrase`Accept all cells`}</button></div>` : '';
}

// An empty notebook: "or", and a single line to ask Tess for the first cell.
export function emptyBox() {
  return `<div class="nbt-empty"><div class="nbt-or" aria-hidden="true"><i></i><span>${phrase`or`}</span><i></i></div><form class="nbt-home" data-submit="nbtHomeSend"><span class="nbt-home-icon">${ic('Tess Code')}</span><span class="nbt-home-field"><input name="prompt" data-in="nbtHomeDraft" maxlength="16000" autocomplete="off" placeholder=" " aria-label="${phrase`Ask Tess Code to write the first cell`}"${tessAttrs()}><span class="nbt-home-hint" aria-hidden="true">${phrase`Let`} <b>Tess Code</b> <span data-nbt-rot>${esc(ROTATING[rotating.index % ROTATING.length])}</span></span></span><button class="icon-btn" type="submit" aria-label="${phrase`Send`}" disabled>${SEND}</button></form></div>`;
}
