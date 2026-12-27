// Common Parts of Experiments, Features and Models: Datacube icons (ml-art.json) and shared components.
import {phrase, agoText} from '../core/i18n.js';
import art from '../core/ml-art.json';
import {esc} from '../core/utils.js';
import {gi,selectBox} from './gw-kit.js';

export const mi=(key,cls='')=>`<span class="db-icon gwk-ico mlk-ico ${cls}" aria-hidden="true">${art[key]||''}</span>`;
export const mraw=key=>art[key]||'';
const pad=n=>String(n).padStart(2,'0');
// "2026-10-17 14:07:16 -03", as the real shows the date of the last modification
export function stamp(value){
 const d=new Date(value);if(!Number.isFinite(d.getTime()))return '—';
 const off=-d.getTimezoneOffset(),sign=off<0?'-':'+',h=Math.floor(Math.abs(off)/60),m=Math.abs(off)%60;
 return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${sign}${pad(h)}${m?':'+pad(m):''}`;
}
export function ago(iso){
 const ms=Date.now()-Date.parse(iso);if(!(ms>=0))return '—';
 const sec=Math.floor(ms/1000);if(sec<60)return agoText(sec,'second');
 const m=Math.floor(ms/60000);if(m<60)return agoText(m,'minute');
 const h=Math.floor(m/60);if(h<24)return agoText(h,'hour');
 const d=Math.floor(h/24);return agoText(d,'day');
}
// Selected Target Toolbar (Recent / Owned by me / All)
export const segmented=({items,value,action,aria})=>`<div class="mlk-seg" role="radiogroup" aria-label="${esc(aria)}">${items.map(([key,label])=>`<button type="button" role="radio" aria-checked="${value===key}" class="${value===key?'on':''}" data-a="${action}" data-value="${key}">${esc(label)}</button>`).join('')}</div>`;
// Page Page: Previous, Next and page size
export function pager({page,pages,size,action,sizeData,sizes=[10,25,50,100],aria=phrase('Pages')}){
 return `<nav class="mlk-pager" aria-label="${esc(aria)}"><button type="button" class="btn mlk-pbtn" data-a="${action}" data-value="${page-1}" ${page<=1?'disabled':''}>${mi('prev','pi')}${phrase`Previous`}</button><button type="button" class="btn mlk-pbtn" data-a="${action}" data-value="${page+1}" ${page>=pages?'disabled':''}>${phrase`Next`}${mi('next','ni')}</button>${selectBox({label:'',value:String(size),placeholder:'',aria:phrase('Results per page'),data:sizeData,options:sizes.map(n=>({value:String(n),label:phrase`${n} / page`})),cls:'mlk-size'})}</nav>`;
}
// Empty table state: large magnifying glass and phrase
export const emptyList=(text,extra='')=>`<div class="mlk-empty"><span class="mlk-empty-ico" aria-hidden="true">${art.emptySearch}</span><div>${text}</div>${extra}</div>`;
// Real window (640 px): title 22 px, button close, body with 24 px sides
export const dialogShell=({title,body,foot,label,cls='',close='mlDialogClose',icon=''})=>`<div class="gwk-wrap mlk-wrap" data-modal-root><section class="gwk-modal mlk-modal ${cls}" role="dialog" aria-modal="true" aria-label="${esc(label||title)}" aria-labelledby="mlk-dlg-title"><header class="mlk-modal-head">${icon}<h2 id="mlk-dlg-title">${esc(title)}</h2></header><button class="gwk-modal-x" type="button" data-a="${close}" aria-label="${phrase`Close`}">${mi('modalClose')}</button><div class="mlk-modal-body">${body}</div><footer class="mlk-modal-foot">${foot}</footer></section></div>`;
// Floating menu stuck to the screen (opened by button; closes when clicking outside)
export const floatMenu=({items,pos,close,cls='',label})=>`<div class="mlk-menu ${cls}" role="menu" aria-label="${esc(label||'Menu')}" style="top:${pos?.top||0}px;${pos?.left!==undefined?`left:${pos.left}px`:`right:${pos?.right||0}px`}">${items}</div><button type="button" class="gwk-menu-scrim" data-a="${close}" tabindex="-1" aria-label="${phrase`Close menu`}"></button>`;
export {gi,esc};
