import {phrase} from '../core/i18n.js';
const TYPES=Object.freeze([
  {value:'STANDARD',label:phrase('Standard')},
  {value:'STORAGE_OPTIMIZED',label:phrase('Storage Optimized')}
]);
const selectedSet=selected=>new Set(Array.isArray(selected)?selected.filter(value=>TYPES.some(type=>type.value===value)):[]);
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

/** Pure Type multi-select popover. Controller owns toggling and roving focus. */
export function aiSearchTypeMenu({selected=[]}={}){
  const checked=selectedSet(selected);
  return `<div class="compute-ai-type-menu" role="listbox" aria-label="${phrase`Type options`}" aria-multiselectable="true" data-pop-root>${TYPES.map((type,index)=>{const isSelected=checked.has(type.value);return `<div class="compute-ai-type-option" role="option" aria-selected="${isSelected}" tabindex="${index===0?0:-1}" data-a="computeAiTypeToggle" data-value="${type.value}" data-focus="compute-ai-type-${type.value}"><label><input type="checkbox" tabindex="-1" ${isSelected?'checked':''}><span class="compute-ai-type-indicator" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic compute-ai-type-check" data-dc="check" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M2.5 8.5l3.5 3.5 7.5-7.5" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></span><span class="compute-ai-type-label">${esc(type.label)}</span></label></div>`;}).join('')}</div>`;
}
