import {esc} from '../core/utils.js';
import {phrase, t, agoText} from '../core/i18n.js';
import {skeleton} from '../shell/skeletons.js';
import {queriesIcon} from '../components/queries-icons.js';
import {starIcon} from '../components/star-icon.js';
import {resourceTypeIcon} from '../components/resource-type-icon.js';
import {ownerIcon} from '../components/list-filter-icons.js';
import {sessionInfo} from '../core/session-info.js';
import {LIST_STATUSES,MODIFIED_DAYS,WEEKDAYS,scheduleFields,screenFilter} from '../services/alert-bodies.js';
// Alerts list in the shape of the reference lists (queries-*), like Queries, Dashboards and Tess Agents, on the real API:
// favorites, the quick chips, the Status chip and the Show all filters panel (DAT-277, ALR-01/03). One list: the Legacy alerts tab was retired (DAT-248 E6-22, ALR-02).
const ago=value=>{const t=Date.parse(value);if(!Number.isFinite(t))return '—';const s=Math.max(0,Math.round((Date.now()-t)/1000)),f=agoText;if(s<45)return phrase('a few seconds ago');if(s<3600)return f(Math.max(1,Math.round(s/60)),'minute');if(s<86400)return f(Math.round(s/3600),'hour');if(s<2592000)return f(Math.round(s/86400),'day');return f(Math.round(s/2592000),'month');};
export const every=seconds=>seconds%86400===0?phrase`Every ${seconds/86400} day${seconds/86400===1?'':'s'}`:seconds%3600===0?phrase`Every ${seconds/3600} hour${seconds/3600===1?'':'s'}`:seconds%60===0?phrase`Every ${seconds/60} minute${seconds/60===1?'':'s'}`:phrase`Every ${seconds} seconds`;
const two=n=>String(n).padStart(2,'0');
// The schedule in words: an interval ("Every 5 minutes") or the Quartz calendar of the alert in its time zone (Month, cron, other zone).
export const scheduleLabel=schedule=>{
 if(!schedule?.quartzCron)return every(schedule?.intervalSeconds||0);
 const f=scheduleFields(schedule),at=`${two(f.hour)}:${two(f.minute)}`,zone=schedule.timezone||'UTC';
 if(f.cron)return t('alerts.schedule.cron',{cron:schedule.quartzCron,zone});
 if(f.unit==='minute')return t('alerts.schedule.minutes',{count:f.every,zone});
 if(f.unit==='hour')return t('alerts.schedule.hours',{count:f.every,minute:two(f.minute),zone});
 if(f.unit==='day')return t('alerts.schedule.day',{at,zone});
 if(f.unit==='week')return t('alerts.schedule.week',{day:WEEKDAYS[f.weekday]||'',at,zone});
 return t('alerts.schedule.month',{day:f.monthDay,at,zone});
};
export const tone={Unknown:'lemon',OK:'lime',Triggered:'pink',Error:'coral',Paused:'default'};
export const stateLabel=a=>a.state==='paused'?phrase('Paused'):({ok:'OK',triggered:phrase('Triggered'),error:phrase('Error')})[a.status]||phrase('Unknown');
const sorts={created:phrase('Created at'),name:phrase('Name'),state:phrase('State'),schedule:phrase('Schedule')};
const quicks=[['mine',phrase('Owned by me')],['week',phrase('Modified this week')],['favorite',phrase('Favorited')]];
const colgroup='<colgroup>'+[315,165,215,165,165,80].map(w=>`<col style="width:${w/1105*100}%">`).join('')+'</colgroup>';
const head=`<thead><tr><th>${phrase`Name`}</th><th>${phrase`State`}</th><th>${phrase`Schedule`}</th><th>${phrase`Created`}</th><th>${phrase`Owner`}</th><th class="queries-columns-cell"><span class="queries-columns-mark" aria-hidden="true">`+queriesIcon('columns')+'</span></th></tr></thead>';
export const isFavorite=(u,id)=>!!u.favorites?.has?.('alert:'+id);
// Star of a row and of the alert page: PUT/DELETE /v1/favorites/alert/{id}, the same favorites as Workspace and Recents.
export const favoriteButton=(u,a,cls='queries-favorite')=>{const on=isFavorite(u,a.id);return `<button class="${cls}" data-a="alertFavorite" data-id="${esc(a.id)}" aria-pressed="${on}" aria-label="${esc(t(on?'alerts.favoriteRemove':'alerts.favoriteAdd',{name:a.name}))}">${starIcon(on)}</button>`;};
const row=(u,x)=>`<tr><td><span class="queries-name-cell"><span class="queries-file-icon">${resourceTypeIcon('Alert')}</span><a href="#/alerts?id=${encodeURIComponent(x.id)}" data-a="alertOpen" data-id="${esc(x.id)}">${esc(x.name)}</a></span></td><td><span class="alerts-state alerts-state-${tone[stateLabel(x)]||'default'}">${esc(stateLabel(x))}</span></td><td>${esc(scheduleLabel(x.schedule))}</td><td>${esc(ago(x.createdAt))}</td><td><span class="queries-owner-cell">${queriesIcon('user')}<span>${esc(x.owner||'—')}</span></span></td><td class="queries-row-actions">${favoriteButton(u,x)}</td></tr>`;
const filtersOf=u=>u.filters||{};
function visible(u){
 const f=filtersOf(u),me=sessionInfo.get().subjectId;
 return screenFilter(u.items||[],{query:u.query,favorite:!!f.favorite,owners:f.owners||[],shared:!!f.shared},u.favorites||new Set(),me).sort((a,b)=>u.sort==='name'?a.name.localeCompare(b.name):u.sort==='state'?stateLabel(a).localeCompare(stateLabel(b)):u.sort==='schedule'?scheduleLabel(a.schedule).localeCompare(scheduleLabel(b.schedule)):String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
}
// Show all filters: Owner, Location, Status, Favorited, Shared with me and Last Modified, as in the reference panel.
function filterPanel(u){
 const f=filtersOf(u),open=u.sections||{},me=sessionInfo.get().subjectId;
 const sec=(id,label,body)=>`<section class="queries-filter-section"><button class="queries-filter-section-toggle" data-a="alertFilterSection" data-value="${id}" aria-expanded="${!!open[id]}">${esc(label)}${queriesIcon('chevron')}</button>${open[id]?`<div class="queries-filter-content queries-${id}-content">${body}</div>`:''}</section>`;
 const owners=[...new Map((u.items||[]).map(a=>[a.ownerId,a.owner||a.ownerId])).entries()].filter(([id,name])=>id&&String(name).toLowerCase().includes(String(u.ownerQuery||'').toLowerCase()));
 const ownerBody=`<input type="text" data-in="alertOwnerSearch" data-focus="alert-owner-search" aria-label="${esc(t('alerts.filter.searchUsers'))}" placeholder="${esc(t('alerts.filter.searchUsers'))}" value="${esc(u.ownerQuery||'')}">${owners.map(([id,name])=>`<label><input type="checkbox" data-in="alertOwnerFilter" data-value="${esc(id)}"${(f.owners||[]).includes(id)?' checked':''}>${ownerIcon}${esc(id===me?t('alerts.filter.me',{name}):name)}</label>`).join('')||`<p class="queries-filter-empty">${esc(t('alerts.filter.noOwners'))}</p>`}`;
 // Location: a Workspace folder; the server lists the alerts saved in it and in its subfolders (GET /v1/alerts?parentId=).
 const location=`<input type="text" readonly data-a="alertLocationPick" data-focus="alert-location" aria-label="${esc(t('alerts.filter.selectLocation'))}" placeholder="${esc(t('alerts.filter.selectLocation'))}" value="${esc(f.parentName||'')}">${f.parentId?`<button class="text-link" data-a="alertLocationClear">${esc(t('alerts.filter.clearLocation'))}</button>`:''}`;
 const status=LIST_STATUSES.map(([v,label])=>`<label><input type="checkbox" data-in="alertStatusFilter" data-value="${v}"${(f.status||[]).includes(v)?' checked':''}>${esc(label)}</label>`).join('');
 const flags=`<label><input type="checkbox" data-in="alertFlagFilter" data-value="favorite"${f.favorite?' checked':''}>${esc(t('alerts.filter.favorited'))}</label><label><input type="checkbox" data-in="alertFlagFilter" data-value="shared"${f.shared?' checked':''}>${esc(t('alerts.filter.shared'))}</label>`;
 const days=`<div role="radiogroup" aria-label="${esc(t('alerts.filter.lastModified'))}">${MODIFIED_DAYS.map(([d,label])=>`<label><input type="radio" name="alert-days" data-in="alertDaysFilter" data-value="${d}"${Number(f.modified)===d?' checked':''}>${esc(label)}</label>`).join('')}</div>`;
 return `<aside class="queries-filters alerts-filters" aria-label="${esc(t('alerts.filter.title'))}"><header><strong>${esc(t('alerts.filter.heading'))}</strong><button class="text-link queries-filters-clear" data-a="alertFiltersClear">${esc(t('alerts.filter.clear'))}</button><button class="icon-btn queries-filters-close" data-a="alertFilters" aria-label="${esc(t('alerts.filter.close'))}">×</button></header><div class="queries-filters-scroll">${sec('owner',t('alerts.filter.owner'),ownerBody)}${sec('location',t('alerts.filter.location'),location)}${sec('status',t('alerts.filter.status'),status+flags)}${sec('modified',t('alerts.filter.lastModified'),days)}</div><button class="btn primary queries-filters-done" data-a="alertFilters">${esc(t('alerts.filter.done'))}</button></aside>`;
}
// Popover of the Status chip: the same five states as the panel, sent to the server (GET /v1/alerts?status=).
export function statusMenu(u){
 const chosen=filtersOf(u).status||[];
 return `<div class="popover queries-popover alerts-status-menu" role="menu" aria-label="${esc(t('alerts.filter.status'))}" data-pop-root tabindex="-1">${LIST_STATUSES.map(([v,label])=>`<label class="menu-item"><input type="checkbox" data-in="alertStatusFilter" data-value="${v}"${chosen.includes(v)?' checked':''}><span>${esc(label)}</span></label>`).join('')}</div>`;
}
export function pageAlerts(u={}){
 if(!u.real)return skeleton(phrase('Loading alerts'));
 const items=visible(u),f=filtersOf(u),statusCount=(f.status||[]).length;
 const table=`<div class="queries-table-scroll" tabindex="0" aria-label="${phrase`Alert results`}"><table class="queries-table alerts-table">${colgroup}${head}<tbody>${items.length?items.map(x=>row(u,x)).join(''):`<tr><td colspan="6"><div class="queries-empty">${u.query?phrase('No alerts matched your search.'):esc(t('alerts.empty'))}</div></td></tr>`}</tbody></table></div>`;
 const resultsHeader=`<header class="queries-results-header"><h2>${esc(t('alerts.allHeading'))}</h2><span class="spacer"></span><button class="queries-feedback" data-a="oneFeedback">${queriesIcon('feedback')}<span>${phrase`Send feedback`}</span></button><button class="queries-menu-button" data-a="alertSortMenu" data-focus="alert-sort" aria-haspopup="menu"><span>${sorts[u.sort]||phrase('Created at')}</span>${queriesIcon('chevron')}</button></header>`;
 const body=u.status==='loading'||u.status==='idle'?skeleton(phrase('Loading alerts')):u.status==='error'?`<div class="queries-state" role="alert"><p>${esc(u.error||phrase('Unable to load alerts.'))}</p><button class="btn" data-a="alertRetry">${phrase`Try again`}</button></div>`:table;
 const chips=quicks.map(([k,n])=>`<button class="queries-pill" data-a="alertQuick" data-value="${k}" aria-pressed="${!!f[k]}">${k==='favorite'?queriesIcon('star'):''}<span>${n}</span></button>`).join('');
 const status=`<button class="queries-pill alerts-status-chip" data-a="alertStatusMenu" data-focus="alert-status" role="combobox" aria-haspopup="menu" aria-expanded="${!!u.statusOpen}" aria-pressed="${statusCount>0}" aria-label="${esc(t(statusCount?'alerts.filter.statusChosen':'alerts.filter.statusNone',{count:statusCount}))}"><span>${esc(t('alerts.filter.status'))}${statusCount?` (${statusCount})`:''}</span>${queriesIcon('chevron')}</button>`;
 return `<section class="queries-page alerts-page"><div class="queries-frame"><header class="queries-title"><h1>${phrase`Alerts`}</h1><span class="spacer"></span><button class="btn primary" data-a="alertCreate" data-focus="alert-create">${phrase`Create alert`}</button></header><div class="queries-search">${queriesIcon('search')}<input data-in="alertSearch" data-focus="alert-search" aria-label="${phrase`Search alerts...`}" placeholder="${phrase`Search alerts...`}" value="${esc(u.query||'')}">${u.query?`<button class="icon-btn" data-a="alertClear" aria-label="${phrase`Clear search`}">×</button>`:''}</div><div class="queries-quick-controls"><button class="icon-btn" data-a="alertFilters" data-focus="alert-filters" aria-pressed="${!!u.filtersOpen}" aria-label="${esc(t(u.filtersOpen?'alerts.filter.hide':'alerts.filter.show'))}">${queriesIcon('filters')}</button><div class="queries-chips">${chips}${status}</div></div><div class="queries-divider"></div><section class="queries-results">${resultsHeader}<div class="queries-results-layout">${u.filtersOpen?filterPanel(u):''}<div class="queries-results-content">${body}</div></div></section></div></section>`;
}
