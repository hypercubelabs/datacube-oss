export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const $ = selector => document.querySelector(selector);
export const $$ = selector => [...document.querySelectorAll(selector)];
export function focusKey(element) {if(element?.id)return `#${CSS.escape(element.id)}`;if(element?.dataset.focus)return `[data-focus="${CSS.escape(element.dataset.focus)}"]`;if(element?.dataset.a||element?.dataset.in){const keys=['a','in','id','menu','value'].filter(key=>element.dataset[key]!==undefined);return element.tagName.toLowerCase()+keys.map(key=>`[data-${key}="${CSS.escape(element.dataset[key])}"]`).join('');}return null;}
export function focus(selector) { const element=selector&&$(selector); if(element&&element.getClientRects().length)element.focus({preventScroll:true}); }
