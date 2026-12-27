// Settings › Workspace admin › Advanced › Datacube: the installed version and the Update button (DAT-331, screens approved on 23/12/2026).
// Pure renderer; src/actions/settings-update.js owns the data.
import {esc} from '../core/utils.js';
import {tessCube} from '../core/brand.js';
import {intlLocale, t as tr} from '../core/i18n.js';
import {onThisComputer, updatePhase} from '../services/installation-update-api.js';

const COMMAND = 'datacube update';
const STEPS = {backup: 1, download: 2, restart: 3};
const chip = (tone, icon, text) => `<span class="settings-chip ${tone}"><span aria-hidden="true">${icon}</span> ${esc(text)}</span>`;
const button = (label, action, focus, {primary = false, busy = false} = {}) => `<button type="button" class="btn${primary ? ' primary' : ''}" data-a="${action}" data-focus="${focus}"${busy ? ' disabled' : ''}>${esc(label)}</button>`;

export function checkedText(at, now = new Date()) {
  const when = new Date(at), time = when.toLocaleTimeString(intlLocale(), {hour: 'numeric', minute: '2-digit'});
  return when.toDateString() === now.toDateString() ? tr('update.checkedToday', {time}) : tr('update.checkedOn', {date: when.toLocaleDateString(intlLocale(), {dateStyle: 'medium'}), time});
}

// {label, help, control}: the row of the version, or null when the person is not the admin of the installation.
export function updateRow(state, {local = onThisComputer(), now = Date.now()} = {}) {
  if (!state) return null;
  if (!state.value) return state.error ? {label: tr('update.version', {version: ''}).trim(), help: '', control: `<span class="settings-error" role="alert">${esc(state.error)}</span>`} : null;
  const v = state.value, phase = updatePhase(v, {asked: state.asked, offline: state.offline, local, now}), busy = state.busy;
  const label = tr('update.version', {version: v.version}), checked = v.checkedAt ? checkedText(v.checkedAt) : '';
  const wrap = (...parts) => `<span class="settings-nc settings-update">${parts.join('')}${state.error ? `<span class="settings-error" role="alert">${esc(state.error)}</span>` : ''}</span>`;
  const available = chip('new', '↑', tr('update.available', {version: v.latest ?? ''}));
  const notes = v.notesUrl ? `<a class="btn" href="${esc(v.notesUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('update.whatsNew'))}</a>` : '';
  const command = `<code>${COMMAND}</code>${button(tr('update.copy'), 'srUpdateCopy', 'sr-update-copy')}`;
  const progress = text => wrap(tessCube('think', 'tess-inline-cube'), `<span class="settings-nc-text" role="status">${esc(text)}</span>`);
  const check = primary => button(tr('update.check'), 'srUpdateCheck', 'sr-update-check', {busy, primary});
  const again = button(tr('update.tryAgain'), 'srUpdateAsk', 'sr-update-ask', {busy});
  switch (phase) {
    case 'source': return {label, help: tr('update.sourceHelp'), control: ''};
    case 'checking': return {label, help: tr('update.openHelp'), control: progress(tr('update.checking'))};
    case 'opening': return {label, help: tr('update.openHelp'), control: progress(tr('update.opening'))};
    case 'running': {
      const step = state.offline ? 'restart' : v.run?.step ?? 'backup';
      return {label, help: tr('update.runningHelp'), control: progress(step === 'rollback' ? tr('update.step.rollback', {version: v.run.from}) : tr('update.stepOf', {step: tr('update.step.' + step), n: STEPS[step], total: 3}))};
    }
    case 'not-opened': return {label, help: tr('update.notOpenedHelp'), control: wrap(command, button(tr('update.tryAgain'), state.asked.action === 'check' ? 'srUpdateCheck' : 'srUpdateAsk', 'sr-update-again', {busy}))};
    case 'no-answer': return {label, help: tr('update.noAnswerHelp'), control: wrap(command, button(tr('update.tryAgain'), state.asked.action === 'check' ? 'srUpdateCheck' : 'srUpdateAsk', 'sr-update-again', {busy}))};
    case 'failed': return {label, help: tr(v.run.rolledBack ? 'update.failedHelp' : 'update.notStartedHelp', {to: v.run.to, from: v.run.from}), control: wrap(chip('bad', '✕', tr('update.failed')), local ? again : command)};
    case 'interrupted': return {label, help: tr('update.interruptedHelp', {to: v.run.to}), control: wrap(chip('bad', '✕', tr('update.failed')), local ? again : command)};
    case 'available': return {label, help: tr('update.availableHelp'), control: wrap(available, notes, button(tr('update.update'), 'srUpdateAsk', 'sr-update-ask', {busy, primary: true}))};
    case 'elsewhere': return {label, help: tr('update.elsewhereHelp'), control: wrap(v.available ? available : '', v.available ? notes : '', command)};
    case 'current': return {label, help: checked, control: wrap(chip('ok', '✓', tr('update.current')), local ? check() : '')};
    default: return {label, help: tr('update.unknownHelp'), control: wrap(check())};
  }
}

export function updateDialog(o) {
  return {title: tr('update.confirmTitle', {version: o.to}),
    body: `<p>${esc(tr('update.confirmText'))}</p><p class="settings-lead">${esc(tr('update.confirmBack', {version: o.from}))}</p>`,
    action: tr(o.saving ? 'update.opening' : 'update.updateNow')};
}
