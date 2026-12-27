// Table of runs shared by the Runs page and the Runs tab of a job (J-D): the same columns, cells and Customize columns menu.
// Rows are the view of runView() in services/runs-api.js. The root owns the state; actions are named by the caller.
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {jobsIcon} from './jobs-icon.js';
import {queriesIcon} from './queries-icons.js';
import {stateLabel} from '../services/runs-api.js';
import {phrase, intlLocale} from '../core/i18n.js';

export const RUN_COLUMNS = Object.freeze([['startTime', phrase('Start time'), 156], ['endTime', phrase('End time'), 156], ['id', phrase('Run ID'), 200], ['name', phrase('Name'), 139], ['type', phrase('Type'), 124], ['runAs', phrase('Run as'), 124], ['launched', phrase('Launched'), 124], ['duration', phrase('Duration'), 124], ['status', phrase('Status'), 110], ['errorCode', phrase('Error code'), 124], ['parameters', phrase('Run parameters'), 124]]);
export const DEFAULT_RUN_COLUMNS = Object.freeze(['startTime', 'name', 'type', 'runAs', 'launched', 'duration', 'status', 'errorCode', 'parameters']);
// Start time and Status cannot be hidden.
export const REQUIRED_RUN_COLUMNS = Object.freeze(['startTime', 'status']);
export const columnKeys = columns => RUN_COLUMNS.map(([key]) => key).filter(key => REQUIRED_RUN_COLUMNS.includes(key) || (columns || DEFAULT_RUN_COLUMNS).includes(key));
export const toggleColumn = (columns, key) => {
  if (!RUN_COLUMNS.some(([id]) => id === key) || REQUIRED_RUN_COLUMNS.includes(key)) return columns;
  return columns.includes(key) ? columns.filter(id => id !== key) : [...columns, key];
};

const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}) : '—';
const clock = ms => {
  const t = Number(ms);
  if (!Number.isFinite(t)) return '—';
  if (t < 1000) return Math.round(t) + 'ms';
  const sec = Math.round(t / 1000);
  if (sec < 60) return sec + 's';
  const m = Math.floor(sec / 60);
  return m < 60 ? m + 'm ' + (sec % 60) + 's' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
};
const svg = d => `<span class="runs-ico" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none">${d}</svg></span>`;
import {glyphBody as runGlyph} from '../core/dc-icons.js';
const STATUS_ICON = {failed: runGlyph('error'), succeeded: runGlyph('check-hex'), succeeded_with_failures: runGlyph('warn-hex'), skipped: runGlyph('skip'), canceled: runGlyph('stop-slash')};

export function runCell(run, key, openAction) {
  const open = text => `<button class="text-link" data-a="${openAction}" data-id="${esc(run.id)}">${esc(text)}</button>`;
  switch (key) {
    case 'startTime': return open(date(run.startTime));
    case 'endTime': return esc(date(run.endTime));
    case 'id': return open(run.id);
    case 'name': return run.name ? (run.jobId && run.type === 'Job' ? `<a class="text-link" href="#/jobs-and-pipelines?id=${encodeURIComponent(run.jobId)}">${esc(run.name)}</a>` : esc(run.name)) : '—';
    case 'type': return run.type ? `<span class="runs-with-icon">${jobsIcon(run.type === 'Job' ? 'job' : 'etlPipeline')}<span>${esc(phrase(run.type))}</span></span>` : '—';
    case 'runAs': return run.runAs ? `<span class="runs-with-icon">${queriesIcon('user')}<span title="${esc(run.runAs)}">${esc(run.runAs)}</span></span>` : '—';
    case 'launched': return esc(run.launched || '—');
    case 'duration': return esc(run.duration === null || run.duration === undefined ? '—' : clock(run.duration));
    case 'status': return `<span class="runs-status runs-status-${esc(run.state)}" title="${esc(stateLabel(run.state))}">${STATUS_ICON[run.state] ? svg(STATUS_ICON[run.state]) : ''}<span>${esc(stateLabel(run.state))}</span></span>`;
    case 'errorCode': return esc(run.errorCode || '');
    case 'parameters': return esc(run.parameters || '');
    default: return '';
  }
}

/** Customize columns menu (checkboxes). `action` receives data-value = column key. */
export function runColumnsMenu(columns, action) {
  const shown = columnKeys(columns);
  return `<div class="runs-columns-menu" role="menu" aria-label="${phrase`Customize columns`}">${RUN_COLUMNS.map(([key, label]) => `<button class="menu-item" type="button" role="menuitemcheckbox" aria-checked="${shown.includes(key)}" data-a="${action}" data-value="${key}" ${REQUIRED_RUN_COLUMNS.includes(key) ? 'disabled' : ''}><span class="queries-menu-check" aria-hidden="true">${shown.includes(key) ? '✓' : ''}</span>${esc(label)}</button>`).join('')}</div>`;
}

/**
 * options: columns (keys), openAction (data-a that opens a run), columnsAction (data-a of the menu items), columnsToggle (data-a of the header button),
 * menuOpen, emptyText.
 */
export function runsTable(items, {columns, openAction = 'runsOpen', columnsAction = 'runsColumn', columnsToggle = 'runsColumnsMenu', menuOpen = false, emptyText = phrase('No runs found.')} = {}) {
  const shown = columnKeys(columns), cols = RUN_COLUMNS.filter(([key]) => shown.includes(key)), sum = cols.reduce((n, [, , w]) => n + w, 0) + 64;
  const empty = `<tr><td colspan="${cols.length + 1}"><div class="jobs-runs-empty" role="status"><div class="jobs-runs-empty-block"><span class="jobs-runs-empty-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="bullets" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M5 4h9.5M5 8h9.5M5 12h9.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/><path d="M1.5 3.25h1.5v1.5h-1.5zM1.5 7.25h1.5v1.5h-1.5zM1.5 11.25h1.5v1.5h-1.5z" fill="currentColor" stroke="none"/></svg></span><div>${esc(emptyText)}</div></div></div></td></tr>`;
  const dots = '<span class="icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="kebab" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M7.25 2.75h1.5v1.5h-1.5zM7.25 7.25h1.5v1.5h-1.5zM7.25 11.75h1.5v1.5h-1.5z" fill="currentColor" stroke="none"/></svg></span>';
  return `<div class="jobs-runs-scroll" role="region" aria-label="${phrase`Runs list`}" tabindex="0" data-keep="runs-table"><table class="jobs-runs-table" style="width:100%;min-width:${sum}px"><colgroup>${cols.map(([, , w]) => `<col style="width:${w / sum * 100}%">`).join('')}<col style="width:${64 / sum * 100}%"></colgroup><thead><tr>${cols.map(([key, label]) => `<th scope="col" data-run-col="${key}" ${key === 'startTime' ? 'aria-sort="descending"' : ''}><span>${label}</span></th>`).join('')}<th scope="col" class="runs-columns-cell"><button class="icon-btn" title="${phrase`Customize columns`}" aria-label="${phrase`Customize columns`}" aria-haspopup="menu" aria-expanded="${menuOpen}" data-a="${columnsToggle}">${ic('Select columns')}</button>${menuOpen ? runColumnsMenu(columns, columnsAction) : ''}</th></tr></thead><tbody>${items.length ? items.map(run => `<tr>${cols.map(([key]) => `<td>${runCell(run, key, openAction)}</td>`).join('')}<td><button class="icon-btn" aria-label="${phrase`Open run ${esc(run.id)}`}" data-a="${openAction}" data-id="${esc(run.id)}">${dots}</button></td></tr>`).join('') : empty}</tbody></table></div>`;
}
