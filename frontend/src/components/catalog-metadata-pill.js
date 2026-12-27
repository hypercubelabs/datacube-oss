import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
const managed='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="bolt" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M9.5 1.5L3.5 9H8l-1.5 5.5L12.5 7H8z" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
const delta='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="layers" viewBox="0 0 16 16" fill="none" width="1em" height="1em" aria-hidden="true" focusable="false"><path d="M8 1.5l6.5 3.5L8 8.5 1.5 5zM1.5 8L8 11.5 14.5 8M1.5 11L8 14.5l6.5-3.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
export function catalogMetadataPill(value){
 const kind=value==='Managed'?'managed':value==='Delta'?'delta':null;
 return kind?`<span class="catalog-metadata-pill catalog-metadata-pill-${kind}">${kind==='managed'?managed:delta}<span>${esc(phrase(value))}</span></span>`:esc(phrase(value||'—'));
}
