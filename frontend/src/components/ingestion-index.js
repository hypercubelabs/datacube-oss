import {phrase} from '../core/i18n.js';
import {CONNECTOR_LIFECYCLE as lifecycle} from '../core/ingestion-lifecycle-strings.js';
import {ingestionIndexFrame,ingestionSourceCard} from './ingestion-file-view.js';
import {UNAVAILABLE_TEXT} from '../core/capabilities.js';
import data from '../core/ingestion-data.json' with {type:'json'};
import {CUSTOM_SOURCE} from '../services/custom-connectors-api.js';
import {MANAGED_OFF_TEXT} from '../services/managed-connectors-api.js';
import {AI_USAGE_SOURCES} from '../services/ai-usage-api.js';
import {esc} from '../core/utils.js';
import {branded,brandMark} from '../core/brand.js';
import {skeleton} from '../shell/skeletons.js';
import {MANAGE_CONNECTORS_HREF} from '../core/route-redirects.js';
const cards=Array.isArray(data.cards)?data.cards:[];
// DAT-248 (ING): The active card list is only in core/ingestion-data.json ("active": true); the rest appears offline, as it is today.
export const ingestionCards=cards;
const cardsFor=u=>{
 // DAT-248 (CON): the card turns on when the specs record (GET /v1/managed-connectors) has its spec and the module is turned on;
 // with the module turned off the card with spec is disabled and says why; without spec continues as in ingestion-data.json.
 const managed=u?.managed,specs=new Set(managed?.ids||[]);
 const base=cards.map(card=>{
  if(AI_USAGE_SOURCES[card.id]&&u?.aiUsage?.available)return {...card,active:true};
  if(managed?.unavailable?.[card.id])return {...card,active:false,reason:managed.unavailable[card.id]};
  if(!specs.has(card.id))return card;
  return managed.enabled?{...card,active:true}:{...card,active:false,reason:MANAGED_OFF_TEXT};
 });
 const custom=base.find(card=>card.id===CUSTOM_SOURCE);
 return u?.customAvailable&&custom?.active===true?[...base,...(u.customDefinitions||[]).filter(definition=>!definition.sourceName.startsWith('datacube_')).map(definition=>({...custom,id:'custom:'+definition.ref.id,name:definition.displayName,vendor:definition.sourceName}))]:base;
};
export const activeCard=(id,u)=>cardsFor(u).some(c=>c.id===id&&c.active===true);
const FEEDBACK='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="chat" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M2 2.5h12v9H7.5L4 14.5v-3H2z" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const CHEVRON='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="chev-down" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const logo=c=>c.logo?`<img src="${esc(c.logo)}" alt="${phrase`${esc(c.name)} logo`}" loading="lazy">`:c.svg?`<span class="ingestion-index-svg">${c.svg}</span>`:'';
const badges=c=>(c.badges||[]).map(b=>`<i>${esc(phrase(b))}</i>`).join('');
const card=c=>c.group==='files'
 ?ingestionSourceCard({id:c.id,name:phrase(c.name),icon:c.svg||'',disabled:c.active!==true,description:c.name==='Create or modify table'?phrase('Create or replace a table with data from a file'):phrase('Save files in a volume and manage access through the catalog.')})
 :c.active===true?`<button class="ingestion-index-card" data-a="ingestionChoose" data-id="${esc(c.id)}" aria-label="${esc(c.name)}"><span class="ingestion-index-row"><span class="ingestion-index-icon">${logo(c)}</span><span class="ingestion-index-text"><span class="ingestion-index-name"><strong>${esc(c.name)}</strong>${badges(c)}</span><small>${esc(c.vendor||'')}</small></span></span></button>`
 :`<button class="ingestion-index-card" aria-disabled="true" title="${esc(c.reason||UNAVAILABLE_TEXT)}" aria-label="${esc(c.name)}"><span class="ingestion-index-row"><span class="ingestion-index-icon">${logo(c)}</span><span class="ingestion-index-text"><span class="ingestion-index-name"><strong>${esc(c.name)}</strong>${badges(c)}</span><small>${esc(c.vendor||'')}</small></span></span></button>`;
const byName=(a,b)=>a.name.toLowerCase()<b.name.toLowerCase()?-1:a.name.toLowerCase()>b.name.toLowerCase()?1:0;
// Ready connectors come first inside each section; each half stays alphabetical.
const byReady=(a,b)=>(b.active===true)-(a.active===true)||byName(a,b);
const GROUP_ORDER=[['datacube',phrase('Datacube connectors')],['community',phrase('Community and custom connectors')],['files',phrase('Files')]];
// "Search data sources" (such as the reference typehead): the list opens when typing or by arrow, filters by name and groups as the page;
// Off source appears in the offline list, like card.
export function sourceMatches(query,u){const q=String(query||'').toLowerCase().trim();return GROUP_ORDER.map(([id,title])=>({title,items:cardsFor(u).filter(c=>c.group===id&&(!q||c.name.toLowerCase().includes(q))).sort(byReady)})).filter(g=>g.items.length);}
function menu(u){const groups=sourceMatches(u.query,u);
 return `<ul class="ingestion-combo-menu" id="ingestion-sources" role="listbox" aria-label="${phrase`Data sources`}">${groups.length?groups.map(g=>`<li class="ingestion-combo-group" role="presentation">${g.title}</li>${g.items.map(c=>`<li role="option" id="ingestion-source-${esc(c.id)}" class="${u.activeOption===c.id?'active':''}" aria-selected="${u.activeOption===c.id}" ${c.active===true?`data-a="ingestionChoose" data-id="${esc(c.id)}"`:`aria-disabled="true" title="${esc(c.reason||UNAVAILABLE_TEXT)}"`}><span class="ingestion-combo-logo">${c.logo?`<img src="${esc(c.logo)}" alt="">`:c.svg||''}</span><span>${esc(c.name)}</span></li>`).join('')}`).join(''):`<li class="ingestion-combo-empty" role="presentation">${phrase`No results`}</li>`}</ul>`;}
const rowStatus=r=>({published:phrase('Published'),validating:phrase('Validating'),drift_pending:phrase('Needs a schema decision'),publishing:phrase('Publishing'),duplicate:phrase('Duplicate'),discarded:phrase('Discarded'),rejected:phrase('Rejected'),failed:phrase('Failed')})[r.state]||r.state;
export function ingestionIndex(u={}){if(u.status==='loading')return `<section class="ingestion-index">${skeleton(phrase('Loading data sources'))}</section>`;if(u.status==='error')return `<section class="ingestion-index" role="alert">${esc(u.error||phrase('Unable to load data sources.'))} <button data-a="ingestionRetry">${phrase`Try again`}</button></section>`;
 const section=([id,title])=>{const items=cardsFor(u).filter(c=>c.group===id).sort(byReady);if(!items.length)return '';
  const head=id==='datacube'?`<div class="ingestion-index-head">${branded()?brandMark():''}<h2>${title}</h2><button class="ingestion-index-feedback" data-a="oneFeedback"><span class="ingestion-index-feedback-icon">${FEEDBACK}</span>${phrase`Send feedback`}</button></div>`:`<h2>${title}</h2>`;
  return `<section>${head}${id==='community'?`<span class="ingestion-index-notice">${phrase`Community members maintain these connectors. Check compatibility and support with the maintainer before using one.`}</span>`:''}<div class="ingestion-index-grid${id==='files'?' files':''}">${items.map(card).join('')}</div></section>`;};
 return ingestionIndexFrame(`<div class="ingestion-index-top"><a class="btn" href="${MANAGE_CONNECTORS_HREF}">${lifecycle.manage}</a><p>${phrase`Connect a source or select a file on your computer.`}</p><div class="ingestion-combo" data-ingestion-combo-root><span class="ingestion-combo-box"><input role="combobox" aria-autocomplete="list" aria-expanded="${u.menuOpen===true}" aria-controls="ingestion-sources" autocomplete="off" data-in="ingestionSearch" data-ingestion-combo data-focus="ingestion-search" value="${esc(u.query||'')}"${u.menuOpen&&u.activeOption?` aria-activedescendant="ingestion-source-${esc(u.activeOption)}"`:''} placeholder="${phrase`Search data sources`}" aria-label="${phrase`Search data sources`}"><button type="button" class="ingestion-combo-toggle" data-a="ingestionMenuToggle" aria-label="${phrase`toggle menu`}" aria-expanded="${u.menuOpen===true}" tabindex="-1">${CHEVRON}</button></span>${u.menuOpen?menu(u):''}</div></div>${[['files',phrase('Files')],['datacube',phrase('Datacube connectors')],['community',phrase('Community and custom connectors')],['partner',phrase('Partner connectors')]].map(section).join('')}`);}
