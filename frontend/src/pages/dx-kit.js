// DAT-8: shared pieces of the new screens (Ontology, Applications, AI). Uses the replica's classes and tokens; own CSS lives in styles/pages/dx.css.
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings.js';
import {DX} from '../data/dx-lumina.js';
import {phrase, intlLocale,formatDay,formatCurrency,formatDecimal,t as tr} from '../core/i18n.js';
import {objectHref} from '../services/object-links.js';
import {GLYPHS} from '../core/dc-glyphs.js';
import {glyph} from '../core/dc-icons.js';
const P={
 cube:'M8 1.5 14 5v6L8 14.5 2 11V5zM2 5l6 3.5L14 5M8 8.5v6',
 list:'M5 4h9M5 8h9M5 12h9M2 4h.01M2 8h.01M2 12h.01',
 link:'M6.5 9.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.8.8M9.5 6.5a3 3 0 0 0-4.2 0L3 8.8a3 3 0 0 0 4.2 4.2l.8-.8',
 bolt:'M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z',
 chart:'M2 14V2M2 14h12M5 11V8M8 11V5M11 11V7',
 bars:'M3 13V7M7 13V3M11 13V9M15 13H1',
 grid:'M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z',
 bot:'M3 5h10v7H3zM8 5V2.5M6 8.5h.01M10 8.5h.01M1.5 8v2M14.5 8v2',
 flow:'M3 3h4v3H3zM9 10h4v3H9zM5 6v2.5h6V10',
 search:'M7 1a6 6 0 1 0 0 12A6 6 0 0 0 7 1m4 10 4 4',
 star:'m8 1.8 1.9 4 4.3.5-3.2 3 .9 4.3L8 11.3 4.1 13.6l.9-4.3-3.2-3 4.3-.5z',
 plus:'M8 3v10M3 8h10',
 play:'M4 2.5v11l9-5.5z',
 back:'M10 3 5 8l5 5',
 next:'m6 3 5 5-5 5',
 check:'m3 8.5 3.5 3.5L13 4.5',
 close:'M3 3l10 10M13 3 3 13',
 user:'M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M2.5 14c.4-3 2.6-4.5 5.5-4.5s5.1 1.5 5.5 4.5',
 clock:'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M8 4.5V8l2.5 1.5',
 doc:'M4 1.5h5l3 3v10H4zM9 1.5v3h3',
 send:'M8 14V2M3 7l5-5 5 5',
 warn:'M8 2 14.5 13.5h-13zM8 6.5v3.5M8 12h.01',
 table:'M2 3h12v10H2zM2 7h12M6 3v10',
 kebab:'M8 3h.01M8 8h.01M8 13h.01',
 branch:'M4 3v10M4 8a4 4 0 0 0 4-4h0M12 3a1.5 1.5 0 1 0 0 .01M4 3a1.5 1.5 0 1 0 0 .01M4 13a1.5 1.5 0 1 0 0 .01',
 undo:'M5 4 2 7l3 3M2 7h7a4 4 0 0 1 0 8',
 chev:'m4 6 4 4 4-4',
 pin:'M8 14.5s5-4.3 5-8.5a5 5 0 0 0-10 0c0 4.2 5 8.5 5 8.5zM8 7.5a1.5 1.5 0 1 0 0-.01',
 image:'M2 3h12v10H2zM2 11l3.5-3.5 3 3 2-2L14 12M10.5 6h.01',
 copy:'M5 5h8v9H5zM3 11V2h8',
 trash:'M3 4h10M6 4V2.5h4V4M4.5 4l.5 10h6l.5-10',
 skip:'M3 3v10l7-5zM12 3v10',
 edit:'M11 2.5 13.5 5 6 12.5 2.8 13.2 3.5 10z',
 shield:'M8 1.5 13.5 3.5v4.5c0 3-2.3 5.3-5.5 6.5C4.8 13.3 2.5 11 2.5 8V3.5z',
 map:'M1.5 3.5 6 2l4 1.5L14.5 2v10.5L10 14l-4-1.5-4.5 1.5zM6 2v10.5M10 3.5V14',
 folder:'M1.5 4.5v8.5h13V6H8L6.5 4.5z',
 gear:'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
 share:'M11 5a2 2 0 1 0 0-.01M4 8a2 2 0 1 0 0-.01M11 11a2 2 0 1 0 0-.01M5.8 7l3.4-1.6M5.8 9l3.4 1.6',
 download:'M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10',
 up:'m4 10 4-4 4 4',
 comment:'M2 3h12v8H7l-3 3v-3H2z',
 swap:'M2.5 5h8M8 2.5 10.5 5 8 7.5M13.5 11h-8M8 8.5 5.5 11 8 13.5',
 filter:'M2 3h12l-4.5 5.5V13l-3 1.5V8.5z',
 around:'M8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3',
 move:'M2 8h12M10 4l4 4-4 4',
 minus:'M3 8h10',
 fit:'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4',
 eye:'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6',
 eyeoff:'M2 2l12 12M6.3 4C6.9 3.7 7.4 3.5 8 3.5c4 0 6.5 4.5 6.5 4.5s-.8 1.4-2.2 2.6M4 5.2C2.5 6.4 1.5 8 1.5 8S4 12.5 8 12.5c1 0 1.9-.3 2.6-.7'
};
export const dxPaths=P;
// The icon names of the API (object type icon) drawn with the 16x16 set of the screens.
const API_ICON={cube:'cube',box:'cube',package:'cube',database:'table',table:'table',user:'user',users:'user',building:'grid',layers:'grid',briefcase:'doc',file:'doc','shopping-cart':'send',truck:'send','map-pin':'pin',globe:'map',folder:'folder',calendar:'clock',clock:'clock',tag:'link',link:'link',star:'star',heart:'star',bolt:'bolt',chart:'chart'};
export const typeIcon=x=>dxi(API_ICON[x?.icon]||'cube');
// The approved tile keeps the accent color unless the type has its own color (the default #6366F1 of old types is not "its own").
export const tileStyle=x=>x?.color&&String(x.color).toUpperCase()!=='#6366F1'?` style="color:${esc(x.color)};background:${esc(x.color)}22"`:'';
// Name outside P (vertex, cursor): uses the glyph of the same name as the Datacube set instead of falling into the cube (DAT-288, B3).
export const dxi=(n,cls='')=>!P[n]&&GLYPHS[n]?`<span class="dx-i ${cls}" aria-hidden="true">${glyph(n)}</span>`:`<span class="dx-i ${cls}" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="${P[n]||P.cube}"/></svg></span>`;
export const usd=v=>'$'+Number(v).toLocaleString(intlLocale(),{minimumFractionDigits:v%1?2:0,maximumFractionDigits:2});
// Property value formatting (Foundry: Value formatting → Currency): the currency that the modeler chose, never a guessed by name.
// Decimal arrives as text: formatted as text to not lose houses (Intl accepts the exact string).
export const money=(f,v)=>esc(formatCurrency(v,f));
// DAT-248 (ONT-06): percentage (0.25 turns 25%) and link (http only and https open; the rest appears as text).
const percent=v=>{const n=Number(v);return Number.isFinite(n)?esc(n.toLocaleString(intlLocale(),{style:'percent',maximumFractionDigits:2})):esc(v);};
const linkHtml=v=>{const text=String(v);let ok=false;try{ok=['http:','https:'].includes(new URL(text).protocol);}catch{ok=false;}return ok?`<a href="${esc(text)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`:esc(text);};
// DAT-248 (ONT-06): Visibility of the property on the screens: Prominent comes first, Hidden does not appear (the order of the rest is that of the definition).
export const shownProps=props=>props.filter(p=>p.vis!=='Hidden').sort((a,b)=>(b.vis==='Prominent')-(a.vis==='Prominent'));
export const formatted=(p,v)=>{const kind=p?.valueFormatting?.kind;return kind==='currency'?money(p.valueFormatting,v):kind==='percent'?percent(v):kind==='link'?linkHtml(v):null;};
const MON=[phrase('Jan'),phrase('Feb'),phrase('Mar'),phrase('Apr'),phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct'),phrase('Nov'),phrase('Dec')];
export const dt=iso=>{const m=/^(\d{4})-(\d\d)-(\d\d)$/.exec(iso||'');return m?`${MON[+m[2]-1]} ${+m[3]}`:esc(iso||'—');};
// A civil date doesn't change with the spindle.
export const dateText = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isFinite(Date.parse(iso))
  ? formatDay(iso, {dateStyle: 'medium', timeZone: 'UTC'}) : iso || '—';
export const dtFull = iso => esc(dateText(iso));
export const num=n=>Number(n).toLocaleString(intlLocale());
export const propNum=(p,v)=>p?.type==='Decimal'?formatDecimal(v):num(v);
const TONE={ok:'ok',warn:'warn',bad:'bad',info:'info',gray:'gray'};
export const badge=(t,tone='gray')=>`<span class="dx-badge ${TONE[tone]||'gray'}">${esc(t)}</span>`;
export const statusTone=s=>({Late:'bad',Open:'info',Delivered:'ok',Rescheduled:'warn',Cancelled:'gray',Active:'ok',Error:'bad',Draft:'gray',Paused:'warn',Published:'ok'}[s]||'gray');
export const statusBadge=s=>badge(T.c.status[s]||s,statusTone(s));
export const crumbs=(items)=>`<nav class="dx-crumbs" aria-label="${T.c.trail}">${items.map(([l,h],i)=>(i?'<span aria-hidden="true">›</span>':'')+(h?`<a href="${h}">${esc(l)}</a>`:`<strong>${esc(l)}</strong>`)).join('')}</nav>`;
export const head=(title,{sub='',actions='',icon=''}={})=>`<header class="dx-head"><div class="dx-head-t">${icon?`<span class="dx-head-ico">${dxi(icon)}</span>`:''}<div><h1>${esc(title)}</h1>${sub?`<p>${sub}</p>`:''}</div></div><div class="dx-head-a">${actions}</div></header>`;
export const tabs=(items,active,act,extra='')=>`<nav class="dx-tabs" role="tablist" aria-label="${T.c.sections}">${items.map(([k,l,n])=>`<button role="tab" class="${k===active?'on':''}" aria-selected="${k===active}" data-a="${act}" data-value="${k}" ${extra}>${esc(l)}${n!=null?`<span class="dx-count">${n}</span>`:''}</button>`).join('')}</nav>`;
export const searchBox=(value,ph,inAct,focus)=>`<label class="dx-search">${dxi('search')}<input type="text" placeholder="${esc(ph)}" value="${esc(value||'')}" data-in="${inAct}" data-focus="${focus}" aria-label="${esc(ph)}"></label>`;
// Workshop, Quiver, Vertex and Map need the object types first: when they cannot be read, the page keeps its title and says why.
export const typesFailed=(title,icon,error,retry)=>`<div class="dx-page">${head(title,{icon})}${empty(tr('ontology.loadFailed'),error||'',`<button class="btn" data-a="${retry}">${esc(tr('ontology.retry'))}</button>`)}</div>`;
export const empty=(title,text,btn='')=>`<div class="dx-empty empty-state"><div class="dx-empty-ico">${dxi('cube')}</div><strong class="es-h">${esc(title)}</strong><p>${esc(text)}</p>${btn}</div>`;
export const typeLink=id=>`#/ontology?view=type&t=${id}`;
export const objLink=(t,id)=>objectHref(t,id);
export const bar=(pct,cls='')=>`<span class="dx-bar ${cls}"><i style="width:${Math.max(2,Math.min(100,pct))}%"></i></span>`;
export const kv=(rows)=>`<dl class="dx-kv">${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
export const modal=(title,body,foot,{cls='',close='dxClose'}={})=>`<div class="dx-scrim" data-modal-root><section class="dx-modal ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header><h2>${esc(title)}</h2><button class="icon-btn" data-a="${close}" aria-label="${T.c.close}">${dxi('close')}</button></header><div class="dx-modal-b">${body}</div>${foot?`<footer>${foot}</footer>`:''}</section></div>`;
export const field=(label,input,hint='')=>`<label class="dx-field"><span>${esc(label)}</span>${input}${hint?`<small>${esc(hint)}</small>`:''}</label>`;
export const q=(s)=>new URLSearchParams(location.hash.split('?')[1]||'').get(s);

/** Small icon-only button (edit, delete...). attrs: extra data-* attributes. */
export const ibtn=(icon,label,action,attrs='')=>`<button class="icon-btn dx-ibtn" data-a="${action}" ${attrs} aria-label="${esc(label)}" title="${esc(label)}">${dxi(icon)}</button>`;
export const toggle=(on,label,inAct,attrs='')=>`<label class="dx-switch"><input type="checkbox" role="switch" data-in="${inAct}" ${attrs} ${on?'checked':''} aria-label="${esc(label)}"><span class="dx-sw-t"></span></label>`;

/** Drop-down menu: a button that opens a list of items (menuItem / menuLink). The open menu is DX.ui.menu; a click elsewhere closes it. */
export const menuBtn=(id,label,items,{cls='btn dx-sm',icon=''}={})=>`<span class="dx-addtool" data-dxmenu><button class="${cls}" data-a="dxMenu" data-value="${id}" aria-haspopup="menu" aria-expanded="${DX.ui.menu===id}">${icon?dxi(icon):''}${esc(label)}${dxi('chev')}</button>${DX.ui.menu===id?`<div class="dx-menu" role="menu">${items}</div>`:''}</span>`;
export const menuItem=(label,action,attrs='',{sub='',disabled=false}={})=>`<button role="menuitem" data-a="${action}" ${attrs} ${disabled?'disabled':''}>${esc(label)}${sub?`<small>${esc(sub)}</small>`:''}</button>`;
export const menuLink=(label,href,sub='')=>`<a role="menuitem" class="dx-mi" href="${href}">${esc(label)}${sub?`<small>${esc(sub)}</small>`:''}</a>`;
export const menuSep='<hr class="dx-msep">';
