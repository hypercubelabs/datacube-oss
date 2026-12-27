// Bodies of the Workshop widgets added in DAT-128 and of the Function widget (DAT-266, ONT-18). Same slots as the other widgets; every text comes from core/workshop-strings.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {dxi} from './dx-kit.js';
import {errorBanner, cellText} from './live-kit.js';
import {WW} from '../core/workshop-strings.js';
import {metricText, functionInputs, functionMissing, functionInputsKey} from '../services/workshop-widgets.js';
import {objectHref, objectKeyOf} from '../services/object-links.js';
import {optionText, optionValue, visibleParameters} from '../services/action-rules.js';
import '../styles/pages/workshop-widgets.css';

export const NEW_ICON = {metric: 'chart', timeline: 'clock', map: 'map', form: 'edit', agent_chat: 'user', function: 'flow'};
const SIMPLE = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp'];
export const simpleParameter = p => p.kind === 'value' && SIMPLE.includes(p.column?.type);

function metric(w, page) {
  return `<div class="dx-bignum wsw-metric"><strong>${esc(metricText(page.value))}</strong></div><small class="dx-mute">${esc(WW.ops.find(o => o[0] === w.op)?.[1] ?? w.op)}${w.property ? ' · ' + esc(w.property) : ''}</small>`;
}
function timeline(cur, w, page) {
  const picked = cur.values[w.selectionVariable];
  if (!page.items.length) return `<p class="dx-mute">${esc(WW.timeline.empty)}</p>`;
  const rows = page.items.map(item => {
    const when = item.properties[w.property], label = item.properties[w.labelProperty], id = item.object.objectId;
    const body = `<time>${esc(when ? cellText(when) : WW.timeline.noDate)}</time><span>${esc(label ? cellText(label) : id)}</span>`;
    return `<li class="${picked === id ? 'on' : ''}">${w.selectionVariable ? `<button data-a="wwPick" data-widget="${esc(w.id)}" data-id="${esc(id)}" aria-pressed="${picked === id}">${body}</button>` : `<div>${body}</div>`}</li>`;
  }).join('');
  return `<p class="dx-mute">${esc(WW.timeline.shown(page.items.length, page.count))}</p><ol class="wsw-tl">${rows}</ol>`;
}
function map(w, page) {
  return `<div data-real-map-root class="wsw-map"><div class="dxm-live-canvas wsw-canvas" data-map-slot role="group" aria-label="${esc(w.title)}"></div></div><small class="dx-mute">${esc(page.features.length ? WW.map.count(page.features.length) : WW.map.empty)}${page.partial ? ' · ' + esc(WW.map.partial) : ''}</small>`;
}
function form(cur, w, defs) {
  const d = defs.find(x => x.id === w.definition.id), f = cur.forms?.[w.id] ?? {values: {}};
  if (!d) return `<p class="dx-mute">${esc(WW.form.noAction)}</p>`;
  if (!d.parameters) return `<p class="dx-mute">${esc(WW.form.legacy)}</p>`;
  const sel = w.selectionVariable ? cur.values[w.selectionVariable] : '';
  // "Show when": hidden field by the value of a previous parameter does not appear or is sent (the server checks out equal).
  const visible = visibleParameters(d, Object.fromEntries(d.parameters.filter(p => p.kind === 'value').map(p => [p.name, p.allowedValues?.length ? optionValue(p, f.values[p.name] ?? '') : f.values[p.name] ?? ''])));
  const shown = d.parameters.filter(p => simpleParameter(p) && visible.has(p.name) && (!w.fields?.length || w.fields.includes(p.name)));
  const hasObject = d.parameters.some(p => p.kind !== 'value');
  const inputs = shown.map(p => {
    const v = f.values[p.name] ?? '', label = `${esc(p.name)}${p.required ? ' *' : ''}`;
    const t = p.column.type;
    // Parameter with list of options: Select by the position in the list (the proposal takes the exact value of the definition).
    if (p.allowedValues?.length) return `<label class="dx-field"><span>${label}</span><select class="dx-input sm" data-in="wwFormField" data-widget="${esc(w.id)}" data-name="${esc(p.name)}"><option value=""></option>${p.allowedValues.map((o, i) => `<option value="${i}" ${v === String(i) ? 'selected' : ''}>${esc(optionText(o))}</option>`).join('')}</select></label>`;
    if (t === 'boolean') return `<label class="dx-field"><span>${label}</span><select class="dx-input sm" data-in="wwFormField" data-widget="${esc(w.id)}" data-name="${esc(p.name)}"><option value=""></option><option value="true" ${v === 'true' ? 'selected' : ''}>true</option><option value="false" ${v === 'false' ? 'selected' : ''}>false</option></select></label>`;
    return `<label class="dx-field"><span>${label}</span><input class="dx-input sm" type="${t === 'date' ? 'date' : t === 'timestamp' ? 'datetime-local' : 'text'}" value="${esc(v)}" data-in="wwFormField" data-widget="${esc(w.id)}" data-name="${esc(p.name)}"></label>`;
  }).join('');
  const hidden = d.parameters.filter(p => p.kind === 'value' && !simpleParameter(p) && visible.has(p.name));
  const blocked = (hasObject && w.selectionVariable && !sel) || f.status === 'loading' || cur.dirty;
  const out = f.status === 'ready' ? `<div class="dx-banner ok">${dxi('check')}<span>${esc(WW.form.created(f.value.id))} · <a href="#/actions?p=${encodeURIComponent(f.value.id)}">${esc(WW.form.open)}</a></span></div>` : f.status === 'error' ? errorBanner(f.error) : '';
  return `<div class="wsw-form">${w.selectionVariable ? `<small class="dx-mute">${esc(sel ? sel : WW.form.needSelection)}</small>` : ''}${inputs}${hidden.length ? `<small class="dx-mute">${esc(WW.form.richField)} <button class="btn dx-sm" data-a="wwFormFull" data-widget="${esc(w.id)}">${esc(WW.form.fullForm)}</button></small>` : ''}<div class="dx-btnrow"><button class="btn primary" data-a="wwFormSend" data-widget="${esc(w.id)}" ${blocked ? 'disabled' : ''} title="${cur.dirty ? esc(WW.form.saveFirst) : ''}">${dxi('bolt')}${esc(f.status === 'loading' ? WW.form.sending : WW.form.submit)}</button></div><small class="dx-mute">${esc(WW.form.note)}</small>${out}</div>`;
}
function chat(cur, w) {
  const c = cur.chats?.[w.id] ?? {messages: [], draft: '', status: 'idle'};
  const rows = c.messages.map(m => `<div class="wsw-msg ${m.role}"><small>${esc(m.role === 'user' ? WW.chat.you : WW.chat.agent)}</small><p>${esc(m.text ?? '')}</p>${m.preview ? `<small class="dx-mute">${phrase`${m.preview.rows.length} rows`} · ${esc(m.preview.columns.join(', '))}</small>` : ''}</div>`).join('');
  return `<div class="wsw-chat"><div class="wsw-msgs" role="log" aria-live="polite">${rows || `<p class="dx-mute">${esc(WW.chat.empty)}</p>`}${c.status === 'busy' ? `<p class="dx-mute" role="status">${esc(WW.chat.thinking)}</p>` : ''}</div>${c.error ? errorBanner(c.error) : ''}<div class="wsw-send"><input class="dx-input sm" value="${esc(c.draft)}" placeholder="${esc(WW.chat.placeholder)}" aria-label="${esc(WW.chat.placeholder)}" data-in="wwChatDraft" data-widget="${esc(w.id)}" ${c.status === 'busy' ? 'disabled' : ''}><button class="btn primary" data-a="wwChatSend" data-widget="${esc(w.id)}" ${c.status === 'busy' || !c.draft.trim() ? 'disabled' : ''}>${esc(WW.chat.send)}</button><button class="btn" data-a="wwChatReset" data-widget="${esc(w.id)}">${esc(WW.chat.reset)}</button></div></div>`;
}
// Function widget: inputs asked here set their variable; objects come from the selection. The result is the last run of the viewer.
function fnInput(cur, w, p, variable) {
  const v = cur.values[variable.name] ?? '', label = `${esc(p)} (${esc(variable.valueType ?? '')})`;
  if (variable.valueType === 'boolean') return `<label class="dx-field"><span>${label}</span><select class="dx-input sm" data-in="wwFnInput" data-widget="${esc(w.id)}" data-var="${esc(variable.name)}"><option value=""></option><option value="true" ${v === 'true' ? 'selected' : ''}>true</option><option value="false" ${v === 'false' ? 'selected' : ''}>false</option></select></label>`;
  return `<label class="dx-field"><span>${label}</span><input class="dx-input sm" type="${variable.valueType === 'date' ? 'date' : variable.valueType === 'timestamp' ? 'datetime-local' : 'text'}" value="${esc(v)}" data-in="wwFnInput" data-widget="${esc(w.id)}" data-var="${esc(variable.name)}"></label>`;
}
function fnResult(result) {
  if (!result || result.type === 'null') return `<p class="dx-mute">${esc(WW.fn.noValue)}</p>`;
  if (result.type === 'list') return result.values?.length ? `<ul class="dx-ul">${result.values.map(v => `<li>${esc(cellText(v))}</li>`).join('')}</ul>` : `<p class="dx-mute">${esc(WW.fn.noValue)}</p>`;
  if (result.type === 'object' || result.type === 'objectList') {
    const objects = result.objects ?? [];
    return `${result.type === 'objectList' ? `<small class="dx-mute">${esc(WW.fn.objects(objects.length))}</small>` : ''}<ul class="dx-ul">${objects.map(o => `<li><a href="${objectHref(o.typeId, o.objectId)}">${esc(objectKeyOf(o.typeId, o.objectId))}</a></li>`).join('')}</ul>`;
  }
  return `<div class="dx-bignum wsw-metric"><strong>${esc(result.value ? cellText(result.value) : WW.fn.noValue)}</strong></div>`;
}
function fn(cur, w, page) {
  const run = cur.fnRuns?.[w.id], execution = page?.execution ?? null, missing = functionMissing(cur.doc, w, cur.values);
  const inputs = functionInputs(cur.doc, w).map(i => i.fixed ? '' : i.variable.kind === 'selection' ? `<small class="dx-mute">${esc(i.parameter)}: ${esc(cur.values[i.variable.name] || WW.fn.pickObject)}</small>` : fnInput(cur, w, i.parameter, i.variable)).join('');
  const busy = run?.status === 'loading' || execution?.state === 'running';
  const blocked = busy || missing.length > 0 || cur.dirty;
  const why = cur.dirty ? WW.fn.saveFirst : missing.length ? WW.fn.missing(missing.join(', ')) : '';
  let out = '';
  if (run?.status === 'error') out = errorBanner(run.error);
  else if (execution?.state === 'running') out = `<p class="dx-mute" role="status">${esc(run?.slow ? WW.fn.slow : WW.fn.running)}</p>`;
  else if (execution?.state === 'failed') out = errorBanner(WW.fn.failed(execution.failure?.code));
  else if (execution?.state === 'succeeded') out = `${fnResult(execution.result)}${run?.key && run.key !== functionInputsKey(w, cur.values) ? `<small class="dx-mute">${esc(WW.fn.stale)}</small>` : ''}`;
  else out = `<p class="dx-mute">${esc(WW.fn.empty)}</p>`;
  return `<div class="wsw-form">${page?.deprecated ? `<div class="dx-banner warn">${esc(WW.fn.deprecated)}</div>` : ''}${inputs}<div class="dx-btnrow"><button class="btn primary" data-a="wwFnRun" data-widget="${esc(w.id)}" ${blocked ? 'disabled' : ''} title="${esc(why)}">${dxi('play')}${esc(busy ? WW.fn.running : execution ? WW.fn.rerun : WW.fn.run)}</button></div>${missing.length && !cur.dirty ? `<small class="dx-mute">${esc(WW.fn.missing(missing.join(', ')))}</small>` : ''}<div class="wsw-fn-out" aria-live="polite"><small class="dx-mute">${esc(WW.fn.result)} · ${esc(w.functionId)} v${esc(w.version)}</small>${out}</div></div>`;
}
// Body of one new widget; `page` is what the server answered (agent chat and form needed no date to be drawn).
export function newWidgetBody(cur, w, page, defs) {
  if (w.kind === 'metric') return metric(w, page);
  if (w.kind === 'timeline') return timeline(cur, w, page);
  if (w.kind === 'map') return map(w, page);
  if (w.kind === 'form') return form(cur, w, defs);
  if (w.kind === 'function') return fn(cur, w, page);
  return chat(cur, w);
}
export const pickerItems = () => Object.entries(WW.picker).map(([k, sub]) => [k, sub]);
