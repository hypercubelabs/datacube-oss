import {phrase} from '../core/i18n.js';
import {jobsListFrame,radios} from './jobs-list-frame.js';
import {starIcon} from './star-icon.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {jobsIcon} from './jobs-icon.js';
import {skeleton} from '../shell/skeletons.js';
import {UNAVAILABLE_TEXT} from '../core/capabilities.js';

export const JOBS_LIST_TABS=Object.freeze([['jobs-list','Jobs & pipelines'],['jobs-recent-runs',phrase('Runs')]]);
export const JOBS_ASSET_FILTERS=Object.freeze([['all',phrase('All')],['jobs','Jobs'],['pipelines','Pipelines']]);
export const JOBS_ACCESS_FILTERS=Object.freeze([['owned_by_me',phrase('Owned by me')],['accessible_by_me',phrase('Accessible by me')],['only_favorites',phrase('Favorites')]]);
const cards=[['ingestion','Ingestion pipeline',phrase('Ingest data from apps, databases and files'),'Data Ingestion'],['etl','ETL pipeline',phrase('Build ETL pipelines using SQL and Python'),'ETL Pipeline'],['job','Job',phrase('Orchestrate notebooks, pipelines, queries and more'),'Job']];
export const JOBS_EMPTY_ICON='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="bullets" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M5 4h9.5M5 8h9.5M5 12h9.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/><path d="M1.5 3.25h1.5v1.5h-1.5zM1.5 7.25h1.5v1.5h-1.5zM1.5 11.25h1.5v1.5h-1.5z" fill="currentColor" stroke="none"/></svg>';
// Columns of the Customize columns menu, in the order of reference; Name is mandatory. Weights of the grid in fr.
export const JOBS_COLUMNS=Object.freeze([['name',phrase('Name'),17.6],['type',phrase('Type'),18],['tags',phrase('Tags'),17.6],['id','ID',12],['runAs',phrase('Run as'),11.1],['createdBy',phrase('Created by'),12],['tasks',phrase('Tasks'),6],['compute',phrase('Compute'),9],['trigger',phrase('Trigger'),9.1],['triggerDetails',phrase('Trigger details'),14],['recentRuns',phrase('Recent runs##col'),9.9]]);
export const JOBS_DEFAULT_COLUMNS=Object.freeze(['name','type','tags','runAs','trigger','recentRuns']);
export const JOBS_PAGE_SIZE=25;
const label=value=>typeof value==='string'||typeof value==='number'?String(value):'—';
function menu(name,text,ui){const count=Array.isArray(ui[name])?ui[name].length:0;return `<button class="btn jobs-filter-menu" role="combobox" aria-haspopup="dialog" aria-expanded="${!!ui.menus?.[name]}" aria-label="${text}, ${phrase`multiselectable, ${count} options selected`}" data-a="jobsMenu" data-menu="${name}">${text}${count?` (${count})`:''}${jobsIcon('chevronDown')}</button>`;}
function toolbar(ui){return `<div class="jobs-list-toolbar"><label class="jobs-list-search">${jobsIcon('search')}<input type="text" autocomplete="off" placeholder="${phrase`Filter by name or ID substring`}" aria-label="${phrase`Filter by name or ID substring`}" value="${esc(ui.query||'')}" data-in="jobsSearch"></label>${radios(JOBS_ASSET_FILTERS,ui.assetType||'all',{className:'jobs-type-filter',name:'jobs-asset-type',legend:phrase('Filter by asset type'),action:'jobsAssetType'})}${radios(JOBS_ACCESS_FILTERS,ui.access||'accessible_by_me',{className:'jobs-access-filter',name:'jobs-access',legend:phrase('Filter by access'),action:'jobsAccess'})}${menu('tags',phrase('Tags'),ui)}${menu('runAs',phrase('Run as'),ui)}<button class="btn primary jobs-list-create" data-a="jobsMenu" data-menu="create" aria-haspopup="menu" aria-expanded="${!!ui.menus?.create}">${phrase`Create ${jobsIcon('chevronDown')}`}</button></div>`;}
function createCards(ui){const expanded=ui.createExpanded!==false;return `<section class="jobs-create-section"><button class="text-link jobs-create-heading" data-a="jobsToggleCreate" aria-label="${phrase`Create new`}" aria-expanded="${expanded}" aria-controls="jobs-create-cards">${jobsIcon('chevronDown')}${phrase`Create new`}</button><div id="jobs-create-cards" class="jobs-create-cards" ${expanded?'':'hidden'}>${cards.map(([value,title,description,type])=>`<button class="jobs-create-card" data-a="jobsCreateKind" data-value="${value}"><span class="jobs-create-card-icon">${jobsIcon({ingestion:'ingestionPipeline',etl:'etlPipeline',job:'job'}[value])}</span><span class="jobs-create-card-content"><span class="jobs-create-card-title">${title}</span><span class="jobs-create-card-description">${description}</span></span></button>`).join('')}</div></section>`;}
function tags(value){if(!Array.isArray(value))return esc(label(value));return value.length?value.map(tag=>`<span class="jobs-tag">${esc(typeof tag==='string'?tag:tag?.key||'—')}${tag&&typeof tag==='object'&&tag.value!==undefined?`: ${esc(label(tag.value))}`:''}</span>`).join(' '):'';}
const TYPE_ICON={'Job':'job','ETL pipeline':'etlPipeline','ETL Pipeline':'etlPipeline','Pipeline':'etlPipeline','Ingestion pipeline':'ingestionPipeline'};
// Line type for actions: job, pipeline (ETL) or intake (intake connector, open in Data Ingestion).
const rowKind=item=>item.type==='ETL pipeline'?'pipeline':item.type==='Ingestion pipeline'?'ingestion':'job';
function cellFor(key,item){
 const kind=rowKind(item);
 if(key==='name')return `<td class="jobs-name-cell"><button class="text-link jobs-name-link" data-a="jobsOpen" data-kind="${kind}" data-id="${esc(item.id||'')}" ${item.id?'':'disabled'}>${esc(label(item.name))}</button></td>`;
 if(key==='type')return `<td class="jobs-type-cell"><span class="jobs-type-with-icon">${jobsIcon(TYPE_ICON[item.type]||'job')}${esc(label(item.typeLabel||item.type))}</span></td>`;
 if(key==='tags')return `<td class="jobs-tags-cell">${tags(item.tags)}</td>`;
 if(key==='id')return `<td>${esc(label(item.id))}</td>`;
 if(key==='runAs'){const who=label(item.runAsLabel||item.runAs);return `<td><span class="jobs-cell-ellipsis" title="${esc(who)}">${esc(who)}</span></td>`;}
 if(key==='createdBy')return `<td>${esc(label(item.owner))}</td>`;
 if(key==='tasks')return `<td>${item.type==='Job'?esc(label(item.tasksCount)):'—'}</td>`;
 if(key==='compute')return '<td>—</td>';
 if(key==='trigger')return `<td>${esc(label(item.triggerLabel||item.trigger))}</td>`;
 if(key==='triggerDetails')return `<td>${esc(label(item.triggerDetails||'—'))}</td>`;
 return `<td>${item.recentRunsLabel&&item.recentRunsLabel!=='—'?esc(label(item.recentRunsLabel)):`<span class="jobs-run-dashes" aria-label="${phrase`No recent runs`}"><i></i><i></i><i></i><i></i><i></i></span>`}</td>`;
}
const arrow=d=>`<span class="icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none"><path fill="currentColor" fill-rule="evenodd" d="${d}" clip-rule="evenodd"/></svg></span>`;
function pager(page,pages){return `<footer class="runs-pagination jobs-list-pager" aria-label="${phrase`Job pages`}"><button class="runs-page-button" title="${phrase`Previous page`}" data-a="jobsPage" data-value="${page-1}" ${page<=1?'disabled':''}>${arrow('M10 3.5 5.5 8l4.5 4.5.75-.75L7 8l3.75-3.75Z')}<span>${phrase`Previous`}</span></button><button class="runs-page-button" title="${phrase`Next page`}" data-a="jobsPage" data-value="${page+1}" ${page>=pages?'disabled':''}><span>${phrase`Next`}</span>${arrow('M6 3.5 10.5 8 6 12.5l-.75-.75L9 8 5.25 4.25Z')}</button><span class="sr-only" role="status">${phrase`Page ${page} of ${pages}`}</span></footer>`;}
function table(items,ui){
 const keys=Array.isArray(ui.columns)?ui.columns:JOBS_DEFAULT_COLUMNS,columns=JOBS_COLUMNS.filter(([key])=>key==='name'||keys.includes(key)),pages=Math.max(1,Math.ceil(items.length/JOBS_PAGE_SIZE)),page=Math.min(Math.max(1,ui.page||1),pages),rows=items.slice((page-1)*JOBS_PAGE_SIZE,page*JOBS_PAGE_SIZE);
 const template='32px '+columns.map(([,,weight])=>weight+'fr').join(' ')+' 32px 32px minmax(32px,1fr)',span=columns.length+4;
 const head=columns.map(([key,name])=>`<th scope="col" ${key==='name'?`aria-sort="${ui.sortDirection||'ascending'}"`:''}>${key==='name'?`<button class="jobs-name-sort" data-a="jobsNameSort">${phrase`Name ${jobsIcon(ui.sortDirection==='descending'?'sortDescending':'sortAscending')}`}</button>`:name}</th>`).join('');
 // Ingestion start requires setting the origin.
 const row=item=>{const kind=rowKind(item),noun=kind==='job'?'job':'pipeline',off=kind==='ingestion'&&!item.canStart?` disabled aria-disabled="true" title="${UNAVAILABLE_TEXT}"`:'';return `<tr><td class="jobs-favorite-column"><button class="icon-btn jobs-favorite"${item.favoriteBusy?' disabled':''} data-a="jobsFavorite" data-kind="${kind}" data-id="${esc(item.id)}" aria-pressed="${!!item.favorite}" aria-label="${item.favorite?phrase('Remove from favorites'):phrase('Add to favorites')}: ${esc(label(item.name))}" title="${item.favorite?phrase('Unfavorite'):phrase('Favorite')}">${starIcon(!!item.favorite)}</button></td>${columns.map(([key])=>cellFor(key,item)).join('')}<td class="jobs-action-cell"><button class="icon-btn"${off|| (item.startBusy?' disabled':'')} data-a="jobsStart" data-kind="${kind}" data-id="${esc(item.id)}" aria-label="${phrase`Start ${noun}`} ${esc(label(item.name))}"${off?'':` title="${phrase`Start`}"`}>${jobsIcon('play')}</button></td><td class="jobs-action-cell"><button class="icon-btn" data-a="jobsOpen" data-kind="${kind}" data-id="${esc(item.id)}" aria-label="${phrase`Edit ${noun}`} ${esc(label(item.name))}" title="${phrase`Edit ${noun}`}">${jobsIcon('edit')}</button></td><td class="jobs-action-cell"><button class="icon-btn" data-a="jobsRowMenu" data-kind="${kind}" data-id="${esc(item.id)}" aria-haspopup="menu" aria-label="${phrase`Open actions menu for ${esc(label(item.name))}`}" title="${phrase`Open actions menu`}">${ic('Overflow actions')}</button></td></tr>`;};
 return `<div class="jobs-list-scroll" role="region" aria-label="${phrase`Jobs and pipelines list`}" tabindex="0"><table class="jobs-list-table" style="--jobs-grid-template:${template}"><thead><tr><th scope="col" class="jobs-favorite-column"></th>${head}<th scope="col"></th><th scope="col"></th><th scope="col"><button class="icon-btn" title="${phrase`Customize columns`}" aria-label="${phrase`Customize columns`}" data-a="jobsMenu" data-menu="columns" aria-haspopup="menu" aria-expanded="${!!ui.menus?.columns}">${ic('Select columns')}</button></th></tr></thead><tbody>${rows.length?rows.map(row).join(''):`<tr><td colspan="${span}"><div class="jobs-list-empty" role="status"><span class="jobs-list-empty-icon">${JOBS_EMPTY_ICON}</span><div>${phrase`No jobs or pipelines found.`}</div></div></td></tr>`}</tbody></table>${items.length?pager(page,pages):''}</div>`;
}

/**
 * * Pure view: root supplies already-filtered items; no store access, routes or execution.
 * status: idle/loading/success/error. ui.error is text; unknown status is unavailable.
 * ui: {tab,createExpanded,query,assetType,access,tags:[],runAs:[],menus:{tags,runAs,create,columns}}.
 * items: [{id,name,type|typeLabel,tags,runAs|runAsLabel,trigger|triggerLabel,recentRuns|recentRunsLabel}].
 * Populationed rows are a local adaptation: sources only capture the empty list.
 * Callbacks: jobsTab(value), jobsFeedback, jobsToggleCreate, jobsCreateKind(value),
 * jobsMenu(menu), jobsOpen(id), jobsRetry; inputs jobsSearch/jobsAssetType/jobsAccess.
 * The Runs tab open #/runs (one address for the run list, E6-11); this list only draws Jobs & pipelines.
 * Menu bodies remains external.
 */

export function jobsList({status='idle',items=[],ui={}}={}){
 const values=Array.isArray(items)?items.filter(item=>item&&typeof item==='object'):[];
 let list;if(status==='loading'||status==='idle')list=skeleton(phrase('Loading jobs and pipelines'));
 else if(status==='error')list=`<div class="jobs-list-error" role="alert"><h2>${phrase`Unable to load jobs and pipelines`}</h2><p>${esc(typeof ui.error==='string'?ui.error:phrase('Please try again.'))}</p><button class="btn" data-a="jobsRetry">${phrase`Try again`}</button></div>`;
 else if(status==='success')list=table(values,ui);
 else list=`<div class="jobs-list-unavailable" role="status">${phrase`Jobs and pipelines are not available in Datacube.`}</div>`;
 const body=`${createCards(ui)}${toolbar(ui)}<div class="jobs-list-results" aria-busy="${status==='idle'||status==='loading'}">${list}</div>`;
 return jobsListFrame({body,tab:'jobs-list'});
}
