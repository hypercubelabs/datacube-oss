// Settings › Workspace admin › Checkpoints: which data asks for a justification, and the record of what people answered.
// Pure renderer; src/actions/checkpoints.js owns the data.
import {phrase, intlLocale} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ACTIONS, SCOPES, actionLabel} from '../services/checkpoints-api.js';

const scopeLabel = kind => SCOPES.find(s => s[0] === kind)?.[1] || kind;
const when = iso => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}); };
const nameOf = (people, kind, id) => (people || []).find(p => p.id === id && (!kind || p.kind === kind))?.displayName || (people || []).find(p => p.id === id)?.displayName || phrase('Former member');
const validity = m => m % 60 === 0 ? `${m / 60} h` : `${m} min`;

function ruleRow(rule) {
  const prompt = rule.promptType === 'reasons' ? phrase`Pick a reason: ${rule.reasons.map(esc).join(', ')}` : phrase('Free text');
  return `<tr><td><strong>${esc(rule.scopeLabel)}</strong><br><span class="ingestion-help">${esc(scopeLabel(rule.scopeKind))}</span></td><td>${esc(actionLabel(rule.action))}</td><td>${prompt}</td><td>${esc(validity(rule.validityMinutes))}</td><td><button type="button" class="btn" data-a="checkpointRuleDelete" data-id="${esc(rule.id)}" aria-label="${phrase`Remove rule for ${esc(rule.scopeLabel)}`}">${phrase`Remove`}</button></td></tr>`;
}
const ruleForm = markings => `<form class="marking-form checkpoint-form" data-submit="checkpointRuleSave">
<label class="form-field">${phrase`Applies to`}<select name="scopeKind">${SCOPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
<label class="form-field scope-marking">${phrase`Marking`}<select name="markingId"><option value="" disabled selected>${phrase`Choose a marking…`}</option>${markings.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select></label>
<label class="form-field scope-text">${phrase`Dataset or object type`}<input name="scopeName" maxlength="400" autocomplete="off" placeholder="${phrase`Table name (catalog.schema.table) or object type`}"></label>
<label class="form-field">${phrase`Action`}<select name="action">${ACTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
<label class="form-field">${phrase`Justification`}<select name="promptType"><option value="text">${phrase`Free text`}</option><option value="reasons">${phrase`Pick from a list`}</option></select></label>
<label class="form-field">${phrase`Reasons (one per line, for the list)`}<textarea name="reasons" rows="3" maxlength="2400" placeholder="${phrase`Contract review&#10;Audit`}"></textarea></label>
<label class="form-field">${phrase`Valid for (minutes)`}<input name="validityMinutes" type="number" min="1" max="10080" value="480" required></label>
<button type="submit" class="btn primary">${phrase`Save rule`}</button></form>`;
function logRow(j, people) {
  return `<tr><td>${esc(when(j.grantedAt))}</td><td><strong>${esc(nameOf(people, j.subjectKind, j.subjectId))}</strong></td><td>${esc(j.resourceLabel)}<br><span class="ingestion-help">${esc(j.resourceKind === 'dataset' ? phrase('Dataset') : phrase('Object type'))}</span></td><td>${esc(actionLabel(j.action))}</td><td>${esc(j.reason)}</td><td>${j.active ? phrase`Valid until ${esc(when(j.expiresAt))}` : phrase`Expired ${esc(when(j.expiresAt))}`}</td></tr>`;
}
export function checkpointsSettings(u) {
  const data = u.data || {rules: [], log: {items: [], nextCursor: null}, filters: {}, markings: []};
  const err = u.error ? `<p class="settings-error" role="alert">${esc(u.error)}</p>` : '';
  const f = data.filters || {};
  const rules = data.rules.length
    ? `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`Protected data`}</th><th>${phrase`Action`}</th><th>${phrase`Asks for`}</th><th>${phrase`Valid for`}</th><th></th></tr></thead><tbody>${data.rules.map(ruleRow).join('')}</tbody></table></div>`
    : `<p class="ingestion-help">${phrase`No rules yet. Add one so people must explain why they need the data before they see it.`}</p>`;
  const filter = `<form class="marking-form" data-submit="checkpointLogFilter"><label class="form-field">${phrase`Person`}<select name="subject"><option value="">${phrase`Anyone`}</option>${(data.people || []).filter(p => p.kind !== 'group').map(p => `<option value="${esc(p.id)}"${f.subject === p.id ? ' selected' : ''}>${esc(p.displayName)}</option>`).join('')}</select></label><label class="form-field">${phrase`Action`}<select name="action"><option value="">${phrase`Any`}</option>${ACTIONS.map(([v, l]) => `<option value="${v}"${f.action === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label><button type="submit" class="btn">${phrase`Filter`}</button></form>`;
  const log = data.log.items.length
    ? `<div class="identity-table-wrap"><table class="identity-table"><thead><tr><th>${phrase`When`}</th><th>${phrase`Who`}</th><th>${phrase`Data`}</th><th>${phrase`Action`}</th><th>${phrase`Reason`}</th><th>${phrase`Status`}</th></tr></thead><tbody>${data.log.items.map(j => logRow(j, data.people)).join('')}</tbody></table></div>${data.log.nextCursor ? `<button type="button" class="btn" data-a="checkpointLogMore">${phrase`Show more`}</button>` : ''}`
    : `<p class="ingestion-help">${phrase`Nobody has given a justification yet.`}</p>`;
  return `<section><p class="ingestion-help">${phrase`A checkpoint asks people why they need protected data before they see or export it. Their answer is recorded with their name and the time, and it counts for a limited time on that data only. Without it, the data stays closed.`}</p>${err}<h3 class="identity-group-title">${phrase`Rules`}</h3>${rules}${ruleForm(data.markings || [])}<h3 class="identity-group-title">${phrase`Justifications`}</h3>${filter}${log}</section>`;
}
