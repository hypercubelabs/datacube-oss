// Small pieces shared by every Data Classification screen: icons, tag chips (system tag = wrench, governed = lock), pills, bar chart.
import {esc} from '../core/utils.js';
import {chipInner} from './tags-editor.js';
import {spinner} from '../shell/skeletons.js';
import {phrase, intlLocale} from '../core/i18n.js';

const svg = (path, extra = '') => `<span class="icon dc-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${extra}><path d="${path}"/></svg></span>`;
export const dcIcon = {
  wrench: svg('M10.5 2.5a3.5 3.5 0 0 0-3.3 4.7L2.5 11.9a1.4 1.4 0 0 0 2 2l4.7-4.7a3.5 3.5 0 0 0 4.7-3.3l-2.2 2.2-2-.6-.6-2z'),
  lock: svg('M4 7h8v6.5H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2'),
  shield: svg('M8 1.5 13.5 3.5v4c0 3-2.3 5.6-5.5 7-3.2-1.4-5.5-4-5.5-7v-4z'),
  off: svg('M8 2v5M4.5 4.2a5 5 0 1 0 7 0'),
  check: svg('M3 8.5 6.5 12 13 4.5'),
  minus: svg('M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M4.5 11.5l7-7'),
  trash: svg('M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9'),
  chevronRight: svg('M6 3.5 10.5 8 6 12.5'),
  chevronDown: svg('M3.5 6 8 10.5 12.5 6'),
  info: svg('M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M8 7.2v4M8 4.6v.1'),
  close: svg('M3.5 3.5l9 9M12.5 3.5l-9 9'),
  edit: svg('M10.5 2.5l3 3L5 14H2v-3zM9 4l3 3'),
  back: svg('M10 3.5 5.5 8 10 12.5'),
  search: svg('M7 2a5 5 0 1 0 0 10A5 5 0 0 0 7 2M11 11l3.5 3.5'),
  filter: svg('M2 3.5h12L9.5 9v4.5l-3-1.5V9z'),
  sparkle: svg('M8 1.5l1.4 4.1 4.1 1.4-4.1 1.4L8 12.5 6.6 8.4 2.5 7l4.1-1.4zM12.5 11.5l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5z'),
  copy: svg('M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3'),
  book: svg('M3 2.5h8.5a1.5 1.5 0 0 1 1.5 1.5v9.5H4.5A1.5 1.5 0 0 1 3 12zM3 12a1.5 1.5 0 0 1 1.5-1.5H13'),
  schema: svg('M2 4.5h12v8H2zM2 4.5l1.5-2h4l1 2'),
  table: svg('M2 3h12v10H2zM2 6.5h12M6 6.5V13'),
  column: svg('M5 2.5v11M2.5 6h11M2.5 10h11'),
  fn: svg('M9.5 2.5c-2 0-2 1.5-2.2 3.5L7 10c-.2 2-.4 3.5-2.4 3.5M4.5 6.5h5.5'),
  catalog: svg('M2 4.5c0-1 2.7-1.8 6-1.8s6 .8 6 1.8-2.7 1.8-6 1.8-6-.8-6-1.8M2 4.5v7c0 1 2.7 1.8 6 1.8s6-.8 6-1.8v-7'),
};
// The chip is the Catalog's own (tags-editor.js): a system tag (class.email_address) shows the wrench and "email_address", a governed tag the padlock.
export const isSystemTag = tag => tag?.system === true || String(tag?.key ?? tag ?? '').startsWith('class.');
export function tagChip(tag, {lock = false} = {}) {
  const system = isSystemTag(tag), governed = system || lock || tag?.governed === true, key = String(tag?.key ?? tag ?? '');
  return `<span class="dc-chip dc-chip-${system ? 'system' : governed ? 'governed' : 'plain'}">${chipInner({key, value: tag?.value, system, governed})}</span>`;
}
export const statePill = (on, {onLabel = phrase('Enabled'), offLabel = phrase('Disabled')} = {}) => on
  ? `<span class="catalog-state-pill dc-pill dc-pill-on">${dcIcon.check} ${onLabel}</span>` : `<span class="catalog-state-pill dc-pill">${dcIcon.off} ${offLabel}</span>`;
export const when = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
export function relativeDay(value) {
  const t = Date.parse(value); if (!Number.isFinite(t)) return '—';
  const days = Math.floor((Date.now() - t) / 86400000);
  return days <= 0 ? phrase('Today') : days === 1 ? phrase('Yesterday') : phrase`${days} days ago`;
}
// Daily bars: points [{day, count}] over the last `days` days (zeros filled in, like the reference chart).
export function barChart(points, {days = 14, label}) {
  const map = new Map((points || []).map(p => [p.day, Number(p.count) || 0])), out = [], now = new Date();
  for (let i = days - 1; i >= 0; i--) { const d = new Date(now.getTime() - i * 86400000), key = d.toISOString().slice(0, 10); out.push([key, map.get(key) || 0]); }
  const max = Math.max(1, ...out.map(p => p[1]));
  return `<div class="dc-bars" role="img" aria-label="${esc(label)}">${out.map(([day, n]) => `<span class="dc-bar" style="height:${Math.max(2, Math.round(n / max * 100))}%" title="${esc(day)}: ${n}"></span>`).join('')}</div><div class="dc-bars-axis"><span>${esc(out[0][0].slice(5))}</span><span>${esc(out.at(-1)[0].slice(5))}</span></div>`;
}
export const hint = text => `<span class="dc-hint" tabindex="0" role="img" aria-label="${esc(text)}" title="${esc(text)}">${dcIcon.info}</span>`;
export const spin = spinner('inline');
