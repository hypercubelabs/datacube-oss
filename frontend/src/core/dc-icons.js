// Exchange of the replica icons with the Datacube set (MARCA.md §8), in the same places and in the same size.
// Each <svg> is recognized by the printing of its drawings (d, points, cx, cy, r, x, y, width, height...): the
// same print gives the same icon, come from JSON, ic(), dxi() or a template. The map (dc-icon-map.json) connects
// printing → glyph; what is not on the map (third party logos, large illustrations) stays as it is.
import {GLYPHS} from './dc-glyphs.js';
import MAP from './dc-icon-map.json';

const ATTR=/\b(?:d|points|cx|cy|r|x|y|width|height|x1|y1|x2|y2|rx)="([^"]*)"/g;
export function iconKey(svg){let h=5381;const s=[...svg.innerHTML.matchAll(ATTR)].map(m=>m[1]).join('|');for(let i=0;i<s.length;i++)h=(h*33+s.charCodeAt(i))>>>0;return h.toString(16);}

const LINE='fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"';
/** Internal design of a glyph (without the <svg> tag). */
export function glyphBody(name){return (GLYPHS[name]||[]).map(p=>typeof p==='string'?`<path class="s" d="${p}" ${LINE}/>`:p.f?`<path class="f" d="${p.f}" fill="currentColor" stroke="none"/>`:`<path class="k" d="${p.k}" ${LINE.replace('currentColor','var(--dc-knock,var(--surface))')}/>`).join('');}
/** Full Glifo, for those who draw directly in the set (inventory page, kit). */
export function glyph(name,size=16){return `<svg class="dc-ic" data-dc="${name}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">${glyphBody(name)}</svg>`;}

/** Switch a <svg> if it is on the map. It keeps class, width, height and accessibility of the original. */
export function swapIcon(svg){
  if(svg.dataset.dc||svg.closest('[data-brand-skip]'))return;
  const name=MAP[iconKey(svg)];
  if(!name){if(import.meta.env?.DEV)(window.__dcIconMiss||=new Set()).add(iconKey(svg));return;}
  svg.setAttribute('viewBox','0 0 16 16');svg.setAttribute('fill','none');
  for(const a of ['stroke','stroke-width','stroke-linecap','stroke-linejoin','fill-rule','clip-rule'])svg.removeAttribute(a);
  svg.classList.add('dc-ic');svg.dataset.dc=name;svg.innerHTML=glyphBody(name);
}
export function swapIcons(root){
  if(root.nodeType!==1)return;
  if(root.tagName==='svg'||root instanceof SVGSVGElement){if(!root.parentElement?.closest('svg'))swapIcon(root);return;}
  root.querySelectorAll('svg').forEach(s=>{if(!s.parentElement.closest('svg'))swapIcon(s);});
}
