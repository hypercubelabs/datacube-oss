// Shared AI/ML Kit (Agents, AI Gateway): Datacube icons and common drawing parts.
import art from '../core/gateway-art.json';
import {phrase, t} from '../core/i18n.js';
import {esc} from '../core/utils.js';

export const gi=(key,cls='')=>`<span class="db-icon gwk-ico ${cls}" aria-hidden="true">${art[key]||''}</span>`;
export const raw=key=>art[key]||'';
export const list=key=>art[key]||[];
const AI_GRADIENT='<span class="db-icon gwk-ico gwk-ai" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="tess" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M8 1.5L13.63 4.75V11.25L8 14.5L2.37 11.25V4.75ZM2.37 4.75L8 8L13.63 4.75M8 8V14.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/><path d="M8 1.5L13.63 4.75L8 8L2.37 4.75Z" fill="currentColor" stroke="none"/></svg></span>';
export const aiIcon=()=>AI_GRADIENT;

// Header: title (h1) and buttons on the right. actions is HTML ready.
export const head=(title,actions='',sub='')=>`<header class="gwk-head"><div class="gwk-title"><h1>${esc(title)}</h1>${sub}</div><div class="gwk-actions">${actions}</div></header>`;

// Embedded tabs (nav). items: [{key,label,href}]
export const tabs=(items,active,label)=>`<nav class="gwk-tabs" aria-label="${esc(label)}"><ul role="tablist">${items.map(t=>`<li class="${t.key===active?'on':''}"><a role="tab" ${t.data||''} href="${esc(t.href)}" aria-selected="${t.key===active}" ${t.key===active?'aria-current="page"':''}>${esc(t.label)}</a></li>`).join('')}</ul></nav>`;

// Listed button (referral select look); the native <select> is invisible above.
export const selectBox=({label,value,placeholder,options,data,aria,cls=''})=>{
 const cur=options.find(o=>o.value===value);const text=cur&&value?cur.label:placeholder||label;
 return `<label class="gwk-select ${cls} ${value?'set':''}"><span class="gwk-select-face"><span class="gwk-select-text ${value?'':'ph'}">${esc(label&&value?`${label}: ${text}`:text)}</span>${gi('chev')}</span><select aria-label="${esc(aria)}" ${data}>${options.map(o=>`<option value="${esc(o.value)}" ${o.value===value?'selected':''}>${esc(o.label)}</option>`).join('')}</select></label>`;
};

export const searchBox=({value,placeholder,aria,data,clear=''})=>`<span class="gwk-search">${gi('search')}<input type="text" aria-label="${esc(aria)}" placeholder="${esc(placeholder)}" ${data} value="${esc(value||'')}">${value&&clear?`<button class="gwk-clear" data-a="${clear}" aria-label="${phrase`Clear search`}">${gi('close')}</button>`:''}</span>`;

export const emptyState=(text,extra='')=>`<div class="gwk-empty empty-state">${gi('empty','gwk-empty-ico')}<div>${esc(text)}</div>${extra}</div>`;

// Header footer card (Featured MCPs, AI Gateway shortcuts).
export const feature=({icon,title,text,data,tile=''})=>`<button class="gwk-feature panel" ${data}><span class="gwk-feature-head"><span class="gwk-feature-icon ${tile}">${icon}</span><span class="gwk-feature-title">${esc(title)}</span></span><span class="gwk-feature-text">${esc(text)}</span></button>`;

// Governance Icons (4 per line)
export const governance=()=>`<span class="gwk-gov" aria-label="${phrase`Governance signals`}">${['gray','blue','green','gray'].map((c,i)=>`<span class="gwk-gov-${c}">${(art.gov||[])[i]||''}</span>`).join('')}</span>`;

// Resource that could not be read (Agents, Experiments, Features): the page keeps its title and frame, with the reason and "Try again".
export const loadError=(title,text,retry)=>`<section class="gwk" aria-label="${esc(title)}">${head(title,'')}<div class="mlk-empty"><p role="alert">${esc(text)}</p><button type="button" class="btn" ${retry}>${t('gateway.retry')}</button></div></section>`;
