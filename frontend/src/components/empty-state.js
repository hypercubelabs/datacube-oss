import {esc} from '../core/utils.js';
// Single empty state: illustration of two lines (point + bar) in gray, title, text and optional action (HTML already ready).
const row='<span class="es-row"><i></i><b></b></span>';
export function emptyState({title='',text='',action='',art=row+row}={}){return `<div class="es-empty empty-state"><div class="es-art" aria-hidden="true">${art}</div><h3 class="es-h">${esc(title)}</h3>${text?`<p>${esc(text)}</p>`:''}${action}</div>`;}
