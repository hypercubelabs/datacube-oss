import {esc} from '../core/utils.js';
import {RULE_NAMES} from '../services/action-rules.js';
import {typeLabel, propertyLabel, relationLabel, valueText} from '../services/action-labels.js';
import {objectHref, objectKeyOf} from '../services/object-links.js';
import {phrase, t as tr} from '../core/i18n.js';
import {kv} from './dx-kit.js';
const cell = v => v?.type ? v.type === 'null' ? null : v.value : v;
const text = v => v === undefined ? '—' : v === null ? tr('actionPreview.noValue') : typeof v === 'object' ? JSON.stringify(v) : String(v);
// Value of a property with its formatting (Value formatting → Currency), as Explorer and the object chip show.
const shown = (typeId, property, v) => text(valueText(typeId, property, v));
// Pilot validation: The object appears by the title (with type and key in the background) and property by display name.
// titles: object id → title read by the API of objects (without it, the key); params: technical name of parameter → display name.
const named = (type, id, titles) => { const title = titles?.[id], key = objectKeyOf(type, id); return title && title !== key ? `${esc(title)} <small class="dx-mute">${esc(typeLabel(type))} · ${esc(key)}</small>` : `${esc(typeLabel(type))} · ${esc(key)}`; };
const link = (type, id, titles) => { const title = titles?.[id], key = objectKeyOf(type, id); return title && title !== key ? `<a href="${objectHref(type, id)}">${esc(title)}</a> <small class="dx-mute">${esc(typeLabel(type))} · ${esc(key)}</small>` : `<a href="${objectHref(type, id)}">${esc(typeLabel(type))} · ${esc(key)}</a>`; };
// Untitled (object that the person does not read or delete): the type and key, with the type taken from id (<type>:<key>) when not coming.
const typeOfId = id => String(id ?? '').split(':')[0];
const refText = (o, titles) => { const type = o.typeId || typeOfId(o.objectId); return titles?.[o.objectId] || (o.typeId ? objectKeyOf(type, o.objectId) : `${typeLabel(type)} · ${objectKeyOf(type, o.objectId)}`); };
export function actionInput(p, {titles = {}, params = {}} = {}) {
  const entries = p.inputs || [p.input];
  const inputText = v => v?.object ? refText(v.object, titles) : v?.objects ? v.objects.map(o => refText(o, titles)).join(', ') : text(cell(v));
  return entries.map((input, i) => `${entries.length > 1 ? `<h3>${esc(tr('actionPreview.entry', {n: i + 1}))}</h3>` : ''}${kv(Object.entries(input).map(([name, v]) => [params[name] || name, esc(inputText(v))]))}`).join('');
}
// The Edit Action sends the whole object. The value equal to the one before is not change: it exits the table and is said in a row, for those who approve to see only what changes.
// Without the value of before you can't say it's equal, and the line continues in the table. If nothing changes, the table shows everything.
const same = (old, value) => old !== undefined && JSON.stringify(old) === JSON.stringify(value);
function changesTable(items) {
  const kept = items.filter(i => i.kept), changed = items.filter(i => !i.kept);
  if (!kept.length || !changed.length) return table(items.map(i => i.html));
  return table(changed.map(i => i.html)) + `<p class="dx-mute">${esc(tr('actionPreview.kept', {names: [...new Set(kept.map(i => i.kept))].join(', ')}))}</p>`;
}
export function actionPreview(p, before = {}, titles = {}) {
  const rows = [];
  const row = (change, object, property, old, value, kept = false) => rows.push({kept: kept && property, html: `<div class="dx-tr"><span>${esc(change)}</span><span>${object}</span><span>${esc(property)}</span><span>${esc(old)}</span><span>${esc(value)}</span></div>`});
  for (const e of p.edits || []) {
    const title = `${RULE_NAMES[e.kind]}${e.implicit ? ' (implicit)' : ''}`, object = e.kind === 'createObject' ? named(e.typeId, e.objectId, titles) : link(e.typeId, e.objectId, titles);
    // Link by the name of display seen from the object of origin (the line) and the other object by the title, as the rest of the ontology.
    if (e.kind.endsWith('Link')) row(title, object, relationLabel(e.typeId, e.relation), e.kind === 'deleteLink' ? refText({typeId: '', objectId: e.targetId}, titles) : '—', e.kind === 'createLink' ? refText({typeId: '', objectId: e.targetId}, titles) : '—');
    else if (e.kind === 'deleteObject') {
      const old = before[e.objectId];
      if (old) for (const [key, value] of Object.entries(old)) row(title, object, propertyLabel(e.typeId, key), shown(e.typeId, key, value), '—');
      else row(title, object, '', '—', '—');
    } else for (const [key, value] of Object.entries(e.properties)) row(title, object, propertyLabel(e.typeId, key), e.kind === 'modifyObject' ? shown(e.typeId, key, before[e.objectId]?.[key]) : '—', shown(e.typeId, key, cell(value)), e.kind === 'modifyObject' && same(before[e.objectId]?.[key], cell(value)));
  }
  if (!p.edits) for (const e of p.effects) row(phrase('Modify object'), link(e.target.typeId, e.target.id, titles), propertyLabel(e.target.typeId, e.property), shown(e.target.typeId, e.property, before[e.target.id]?.[e.property]), shown(e.target.typeId, e.property, e.value));
  return changesTable(rows);
}
// What an applied execution changed (GET /v1/action-invocations), with the previous read at the time of application. Without previously saved, only shows the later.
export function executionChanges(changes, titles = {}) {
  return changesTable(changes.map(c => {
    const object = c.kind === 'deleteObject' ? named(c.typeId, c.objectId, titles) : link(c.typeId, c.objectId, titles);
    const isLink = c.kind === 'createLink' || c.kind === 'deleteLink';
    const other = c.targetId ? refText({objectId: c.targetId}, titles) : undefined;
    const old = isLink ? (c.kind === 'deleteLink' ? other : undefined) : c.beforeRecorded ? c.before : undefined;
    const value = isLink ? (c.kind === 'createLink' ? other : undefined) : c.kind === 'deleteObject' ? undefined : c.after;
    const show = v => isLink ? text(v) : shown(c.typeId, c.property, v);
    return {kept: c.kind === 'modifyObject' && !!c.property && same(old, value) && propertyLabel(c.typeId, c.property), html: `<div class="dx-tr"><span>${esc(RULE_NAMES[c.kind] || c.kind)}</span><span>${object}</span><span>${esc(isLink ? relationLabel(c.typeId, c.relation) : c.property ? propertyLabel(c.typeId, c.property) : '')}</span><span>${esc(show(old))}</span><span>${esc(show(value))}</span></div>`};
  }));
}
function table(rows) {
  return `<div class="dx-scrollx"><div class="dx-table" style="--cols:150px minmax(160px,1.5fr) minmax(120px,1fr) minmax(130px,1fr) minmax(130px,1fr)"><div class="dx-tr h"><span>${phrase`Change`}</span><span>${phrase`Object`}</span><span>${phrase`Property / Link`}</span><span>${phrase`Before`}</span><span>${phrase`After`}</span></div>${rows.join('')}</div></div>`;
}
