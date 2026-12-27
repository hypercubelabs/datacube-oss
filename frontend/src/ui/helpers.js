import {esc} from '../core/utils.js';
export const attrs = values => Object.entries(values).filter(([,v])=>v!==undefined&&v!==null).map(([k,v])=>` ${k}="${esc(v)}"`).join('');
export function button(text,action,options={}){return `<button type="button" class="btn ${options.class||''}" data-a="${action}"${attrs(options.attrs||{})}>${text}</button>`;}
export const stateEmpty = (title,detail='') => `<div class="empty-state"><strong>${esc(title)}</strong>${detail?`<p>${esc(detail)}</p>`:''}</div>`;
