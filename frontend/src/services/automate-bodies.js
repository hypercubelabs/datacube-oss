// DAT-135: pure helpers of the Automate screen: cron and interval previews, wizard validation and the request body (ObjectAutomationRequest).
// No DOM and no network, only a test can validate the bodies against the v1 contract.
import {toTyped, FILTER_TYPES} from './typed-values.js';
import {AUTO} from '../core/automate-strings.js';
import {phrase, intlLocale} from '../core/i18n.js';

export const UNIT_SECONDS = Object.freeze({minutes: 60, hours: 3600, days: 86400});
export const OPERATORS = Object.freeze({string: ['eq', 'contains'], integer: ['eq', 'lt', 'gt'], decimal: ['eq', 'lt', 'gt'], double: ['eq', 'lt', 'gt'], date: ['eq', 'lt', 'gt'], timestamp: ['eq', 'lt', 'gt'], boolean: ['eq']});
export const EVERY_SECONDS = Object.freeze([[60, 'minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, 'hour'], [21600, '6 hours'], [86400, 'day']]);
const YEAR = 31536000, DAY_MS = 86400000;
const bad = () => { throw new Error(AUTO.e.cron); };

// ---- cron: numeric, five fields, UTC, Sunday = 0 (the same rules as the server) ----
function field(text, min, max) {
  const values = new Set();
  for (const part of text.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) bad();
    const step = match[2] === undefined ? 1 : Number(match[2]);
    const range = match[1] === '*' ? [min, max] : match[1].split('-').map(Number);
    const start = range[0], end = range[1] ?? (match[2] === undefined ? start : max);
    if (!Number.isSafeInteger(step) || step < 1 || step > max - min + 1 || start < min || end > max || start > end) bad();
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return [...values].sort((a, b) => a - b);
}
export function parseCron(text) {
  const raw = String(text ?? '');
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 5 || raw.length > 128) bad();
  return {parts, minutes: field(parts[0], 0, 59), hours: field(parts[1], 0, 23), days: field(parts[2], 1, 31), months: field(parts[3], 1, 12), weekdays: field(parts[4], 0, 6)};
}
export function cronRuns(text, after, count = 3) {
  const c = parseCron(text), out = [];
  const day = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate()));
  for (let n = 0; n < 366 * 8 && out.length < count; n++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (!c.months.includes(day.getUTCMonth() + 1)) continue;
    const dom = c.days.includes(day.getUTCDate()), dow = c.weekdays.includes(day.getUTCDay());
    if (!(c.parts[2] === '*' ? dow : c.parts[4] === '*' ? dom : dom || dow)) continue;
    for (const h of c.hours) for (const m of c.minutes) {
      const at = new Date(day.getTime() + h * 3600000 + m * 60000);
      if (at > after && out.length < count) out.push(at);
    }
  }
  return out;
}
export function intervalRuns(startAt, seconds, now, count = 3) {
  const start = Date.parse(startAt), step = seconds * 1000, first = start + Math.max(0, Math.floor((now.getTime() - start) / step) + 1) * step;
  return Array.from({length: count}, (_, i) => new Date(first + i * step));
}

// ---- time ----
// "2026-10-30 09:00" typed in UTC -> ISO. Empty means now.
export function startIso(text, now) {
  const value = String(text ?? '').trim();
  if (!value) return new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(value);
  if (!m) throw new Error(AUTO.e.start);
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 16) !== `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`) throw new Error(AUTO.e.start);
  return at.toISOString().replace(/\.\d+Z$/, 'Z');
}
export function scheduleBody(w, now = new Date()) {
  if (w.mode === 'cron') { parseCron(w.cron); return {cron: String(w.cron).trim().replace(/\s+/g, ' ')}; }
  const text = String(w.amount ?? '').trim(), seconds = Number(text) * (UNIT_SECONDS[w.unit] || 0);
  if (!/^[0-9]{1,6}$/.test(text) || !Number.isInteger(seconds) || seconds < 60) throw new Error(AUTO.e.interval);
  if (seconds > YEAR) throw new Error(AUTO.e.intervalMax);
  const startAt = startIso(w.startAt, now);
  if (Date.parse(startAt) > now.getTime() + 365 * DAY_MS) throw new Error(AUTO.e.startFar);
  return {intervalSeconds: seconds, startAt};
}
export function schedulePreview(w, now = new Date()) {
  try {
    const s = scheduleBody(w, now);
    return 'cron' in s ? cronRuns(s.cron, now) : intervalRuns(s.startAt, s.intervalSeconds, now);
  } catch { return null; }
}

// ---- filters ----
export const filterable = type => (type?.properties ?? []).filter(p => FILTER_TYPES.includes(p.type));
export function filterBody(type, f, n) {
  const prop = type?.properties.find(p => p.name === f.property);
  if (!prop || !FILTER_TYPES.includes(prop.type)) throw new Error(AUTO.e.filterProp(n));
  let value;
  try { value = toTyped(prop.type, f.value); } catch (e) { throw new Error(AUTO.e.filterValue(n, e.message)); }
  const operator = (OPERATORS[prop.type] || ['eq']).includes(f.operator) ? f.operator : 'eq';
  return {property: prop.name, operator, value};
}

// ---- parameters an effect has to fill ----
// Action definition (actions-api row) -> [{name, kind: 'value'|'object'|'objectList'|'target', type, typeId, required}]
export function actionParams(def) {
  if (def?.parameters) return def.parameters.map(p => p.kind === 'value'
    ? {name: p.name, kind: 'value', type: p.column?.type || 'string', required: !!p.required}
    : {name: p.name, kind: p.kind, typeId: p.typeId, required: !!p.required});
  const cols = def?.inputs ?? [], target = cols.find(c => c.type === 'string' && c.nullable === false);
  return cols.map(c => c === target ? {name: c.name, kind: 'target', type: 'string', required: true} : {name: c.name, kind: 'value', type: c.type, required: c.nullable === false});
}
// Version of a published Function -> the same shape. Every argument is required.
export function functionParams(version) {
  return (version?.parameters ?? []).map(p => p.type === 'object' || p.type === 'objectList'
    ? {name: p.name, kind: p.type, typeId: p.objectType, required: true} : {name: p.name, kind: 'value', type: p.type, required: true});
}
export const sourcesFor = (p, timeOnly) => p.kind === 'objectList' ? [] : timeOnly ? ['static']
  : p.kind === 'object' ? ['object'] : p.kind === 'target' ? ['objectId', 'static'] : p.type === 'string' ? ['property', 'objectId', 'static'] : ['property', 'static'];
// A fresh mapping: the object where a parameter wants one of the watched type, the object id for the target, else a fixed value to type.
export function defaultMap(params, typeId, timeOnly) {
  const map = {};
  for (const p of params) {
    const first = sourcesFor(p, timeOnly)[0] || 'static';
    map[p.name] = {src: p.kind === 'object' && p.typeId !== typeId ? 'static' : p.kind === 'value' && first !== 'static' ? 'static' : first, value: ''};
  }
  return map;
}
function sourceBody(p, m, n, type) {
  if (m.src === 'object') return {object: true};
  if (m.src === 'objectId') return {objectId: true};
  if (m.src === 'property') {
    if (!type?.properties.some(x => x.name === m.value)) throw new Error(AUTO.e.param(n, p.name, AUTO.wiz.pickProperty + '.'));
    return {property: m.value};
  }
  try { return {static: toTyped(p.type || 'string', m.value)}; } catch (e) { throw new Error(AUTO.e.param(n, p.name, e.message)); }
}
function mapBody(params, map, n, type, typeId, timeOnly) {
  const out = {};
  for (const p of params) {
    if (p.kind === 'objectList') { if (p.required) throw new Error(AUTO.e.unsupported(n, p.name)); continue; }
    const m = map?.[p.name] || {src: 'static', value: ''};
    if (p.kind === 'object' && (timeOnly || p.typeId !== typeId)) throw new Error(AUTO.e.otherType(n, p.name, p.typeId || 'matching'));
    if (m.src === 'static' && !String(m.value ?? '').length) { if (p.required) throw new Error(AUTO.e.param(n, p.name, AUTO.e.paramMissing)); continue; }
    out[p.name] = sourceBody(p, m, n, type);
  }
  return out;
}

// ---- validation by step and the request ----
export function conditionBody(w, ctx) {
  if (w.kind === 'time') return {kind: 'time', schedule: scheduleBody(w, ctx.now)};
  const type = ctx.types.find(t => t.id === w.typeId);
  if (!type) throw new Error(AUTO.e.type);
  if (w.filters.length > 8) throw new Error(AUTO.e.filtersMax);
  return {kind: 'objects', typeId: type.id, filters: w.filters.map((f, i) => filterBody(type, f, i + 1)), trigger: w.trigger === 'modified' ? 'modified' : 'entered', evaluateEverySeconds: Number(w.every) || 60};
}
export function effectBody(e, i, ctx, w) {
  const n = i + 1, type = ctx.types.find(t => t.id === w.typeId), timeOnly = w.kind === 'time';
  if (e.kind === 'action') {
    const def = ctx.actions.find(a => a.id === e.actionId);
    if (!def) throw new Error(AUTO.e.action(n));
    return {kind: 'action', actionId: def.id, parameters: mapBody(actionParams(def), e.map, n, type, w.typeId, timeOnly)};
  }
  if (e.kind === 'function') {
    if (!e.functionId) throw new Error(AUTO.e.fn(n));
    const version = (ctx.versions[e.functionId] || []).find(v => v.version === e.version);
    if (!version) throw new Error(AUTO.e.version(n));
    return {kind: 'function', functionId: e.functionId, version: version.version, arguments: mapBody(functionParams(version), e.map, n, type, w.typeId, timeOnly)};
  }
  if (!e.destinationId) throw new Error(AUTO.e.dest(n));
  const label = String(e.label ?? '').trim();
  if (!label || label.length > 80) throw new Error(AUTO.e.label(n));
  return {kind: 'notification', destinationId: e.destinationId, label};
}
export function effectsBody(w, ctx) {
  if (!w.effects.length) throw new Error(AUTO.e.noFx);
  if (w.effects.length > 3) throw new Error(AUTO.e.fxMax);
  return w.effects.map((e, i) => effectBody(e, i, ctx, w));
}
export function limitOf(w) {
  const t = String(w.maxPerDay ?? '').trim();
  if (!/^[0-9]{1,4}$/.test(t) || Number(t) < 1 || Number(t) > 1000) throw new Error(AUTO.e.limit);
  return Number(t);
}
// Message for the step the person is leaving, or null.
export function stepError(w, step, ctx) {
  try {
    if (step === 0) conditionBody(w, ctx);
    else if (step === 1) effectsBody(w, ctx);
    else { if (!String(w.name ?? '').trim()) throw new Error(AUTO.e.name); limitOf(w); }
    return null;
  } catch (e) { return e.message; }
}
export function automationBody(w, ctx) {
  const name = String(w.name ?? '').trim();
  if (!name || name.length > 200) throw new Error(AUTO.e.name);
  const description = String(w.description ?? '').trim();
  return {name, ...(description ? {description} : {}), condition: conditionBody(w, ctx), effects: effectsBody(w, ctx), maxExecutionsPerDay: limitOf(w)};
}

// ---- sentences ----
export const whenText = iso => iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString(intlLocale(), {month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC'}) + ' UTC' : '—';
const span = s => s % 86400 === 0 ? phrase`${s / 86400} day${s === 86400 ? '' : 's'}` : s % 3600 === 0 ? phrase`${s / 3600} hour${s === 3600 ? '' : 's'}` : phrase`${Math.round(s / 60)} minute${s === 60 ? '' : 's'}`;
const valueText = v => v?.value === undefined ? '' : String(v.value);
export function conditionText(c, typeName = id => id) {
  if (c.kind === 'time') return 'cron' in c.schedule ? phrase`Cron ${c.schedule.cron} (UTC)` : phrase`Every ${span(c.schedule.intervalSeconds)}, from ${whenText(c.schedule.startAt)}`;
  const f = c.filters.map(x => `${x.property} ${AUTO.wiz.ops[x.operator]} ${valueText(x.value)}`).join(phrase(' and '));
  return `${typeName(c.typeId)}${f ? phrase` where ${f}` : ''} · ${c.trigger === 'entered' ? phrase('when an object starts to match') : phrase('when a matching object changes')}${c.evaluateEverySeconds?' · '+AUTO.checkInterval(span(c.evaluateEverySeconds)):''}`;
}
export function effectText(e, destName = id => id) {
  if (e.kind === 'action') return phrase`Propose Action ${e.actionId}`;
  if (e.kind === 'function') return phrase`Run Function ${e.functionId} v${e.version}`;
  return phrase`Notify ${destName(e.destinationId)}`;
}
