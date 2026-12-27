// Pieces shared by the real Workshop, Quiver, Vertex and Map: values of the API as text, small charts, object tables and the state of a read.
// Same classes as the approved screens (dx-*); nothing here invents data.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {dxi, num} from './dx-kit.js';

export const OFF = `disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`;
// A TypedValue ({type, value}) or a plain value as text.
export const cellText = v => {
  const x = v && typeof v === 'object' && 'type' in v && 'value' in v ? (v.type === 'null' ? null : v.value) : v;
  return x === null || x === undefined ? '' : String(x);
};
export const asNumber = v => { const n = Number(cellText(v)); return Number.isFinite(n) ? n : null; };
export const fmt = v => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? num(Math.round(n * 100) / 100) : esc(String(v ?? '')); };
// One sentence for the person: ours, then the one server write (cost limits say which limit was hit).
export const describe = error => [error.message, error.serverMessage].filter(Boolean).join(' ') || phrase('The operation was not confirmed. Try again.');
export const errorBanner = text => `<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(text)}</span></div>`;
export const loading = label => `<p class="dx-mute" role="status">${esc(label)}…</p>`;

export function bars(rows, {unit = ''} = {}) {
  const list = rows.filter(r => r.v !== null);
  const mx = Math.max(1e-9, ...list.map(r => Math.abs(r.v)));
  return `<ul class="dx-lbars">${list.map(r => `<li><div class="plain"><span>${esc(r.label)}</span><em>${esc(unit)}${fmt(r.v)}</em><span class="dx-bar"><i style="width:${Math.max(3, Math.abs(r.v) / mx * 100)}%"></i></span></div></li>`).join('') || `<li class="dx-mute">${phrase`No data`}</li>`}</ul>`;
}
export function line(points, label) {
  const vals = points.map(p => p.v).filter(v => v !== null);
  if (vals.length < 2) return `<p class="dx-mute">${vals.length ? phrase('Only one point in the series.') : phrase('No data')}</p>`;
  const w = 560, h = 190, pad = 26, mx = Math.max(...vals), mn = Math.min(...vals), n = points.length;
  const X = i => pad + i / (n - 1) * (w - pad * 2), Y = v => h - pad - (v - mn) / ((mx - mn) || 1) * (h - pad * 2);
  const pts = points.map((p, i) => p.v === null ? null : `${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).filter(Boolean).join(' ');
  return `<svg class="dx-ts" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><line class="ax" x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}"/><line class="ax" x1="${pad}" y1="${pad / 2}" x2="${pad}" y2="${h - pad}"/><polyline class="s1" points="${pts}"/><text x="${pad}" y="${h - 6}" class="t">${esc(points[0].label)}</text><text x="${w - pad}" y="${h - 6}" text-anchor="end" class="t">${esc(points[n - 1].label)}</text><text x="${pad + 4}" y="12" class="t">${esc(fmt(mx))}</text></svg>`;
}
// Table of records of the API ({object, properties}).
export function objectsTable(items, columns, {pick = '', selected = '', limit = 200, multi = null} = {}) {
  if (!items.length) return `<p class="dx-mute">${phrase`No objects.`}</p>`;
  const cols = columns.length ? columns : Object.keys(items[0].properties ?? {});
  return `<div class="dx-scrollx"><table class="dx-mini"><thead><tr>${multi?`<th>${phrase`Select`}</th>`:''}${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${items.slice(0, limit).map(o => `<tr ${pick ? `class="${selected === o.object.objectId ? 'on' : ''}" data-a="${pick}" data-id="${esc(o.object.objectId)}" tabindex="0"` : ''}>${multi?`<td><input type="checkbox" aria-label="${phrase`Select ${esc(o.object.objectId)}`}" data-in="wrSelect" data-widget="${esc(multi.widget)}" data-id="${esc(o.object.objectId)}" ${multi.ids.includes(o.object.objectId)?'checked':''}></td>`:''}${cols.map(c => `<td>${esc(cellText(o.properties?.[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
export const typeOf = (types, id) => types.find(t => t.id === id) || null;
export const isNumeric = p => ['integer', 'decimal'].includes(p.type);
export const isDated = p => ['date', 'timestamp'].includes(p.type);
