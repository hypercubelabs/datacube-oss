// Brand Datacube (datacube/MARCA.md, DAT-13): kit logo, Tess cube and product names.
import logoDark from '../assets/brand/logo-dark.svg?raw';
import logoLight from '../assets/brand/logo-light.svg?raw';
import symDark from '../assets/brand/sym-dark.svg?raw';
import symLight from '../assets/brand/sym-light.svg?raw';
import {skin} from './skin.js';
import {swapIcons} from './dc-icons.js';

export const branded=()=>skin()==='datacube';

/** Full logo (light and dark; CSS shows the theme). Below 80 px wide, only uses the symbol. */
export function brandLogo(){return `<span class="dc-logo dc-logo-full"><span class="dc-on-dark">${logoDark}</span><span class="dc-on-light">${logoLight}</span></span><span class="dc-logo dc-logo-sym"><span class="dc-on-dark">${symDark}</span><span class="dc-on-light">${symLight}</span></span>`;}

/** Only the symbol (light and dark) in place of the reference logo in section headers. */
export function brandMark(){return `<span class="dc-mark"><span class="dc-on-dark">${symDark}</span><span class="dc-on-light">${symLight}</span></span>`;}

// Tess cube stopped (MARCA.md §7): faces and edges by --tess-* tokens, dark top (idle) or green (lit).
const C30=Math.cos(Math.PI/6),P=(x,y,z)=>[20+(x-z)*C30,18+(x+z)*.5-y],pts=a=>a.map(p=>p.map(v=>v.toFixed(2)).join(',')).join(' ');
const T=[[-10,-10],[10,-10],[10,10],[-10,10]].map(([x,z])=>P(x,0,z)),B=[[-10,-10],[10,-10],[10,10],[-10,10]].map(([x,z])=>P(x,-20,z));
const edge='stroke="var(--tess-edge)" stroke-width="1" stroke-linejoin="round" vector-effect="non-scaling-stroke"';
export function tessCube(state='idle',cls='',attrs=''){const top=state==='idle'?'var(--tess-plane)':'var(--brand-signal)';return `<svg class="tess-cube ${cls}" data-tess="${state}"${attrs?' '+attrs:''} viewBox="0 4 40 46" aria-hidden="true" focusable="false"><polygon points="${pts([T[3],T[2],B[2],B[3]])}" fill="var(--tess-s1)" ${edge}/><polygon points="${pts([T[1],T[2],B[2],B[1]])}" fill="var(--tess-s2)" ${edge}/><polygon points="${pts(T)}" fill="${top}" ${edge}/></svg>`;}

// Product names of the reference exchanged by those of the brand, only in the visible text (text nodes and labels),
// and icons exchanged by those of the Datacube (dc-icons.js) set.
// Internal keys, routes and stored data remain the same.
const NAMES=[[/\bAI\/BI Genie\b/g,'Tess'],[/\bGenie (One|Code)\b/g,'Tess'],[/\bGenie\b/g,'Tess'],[/\bUnity Catalog\b/g,'Catalog'],[/\bUnity Gateway\b/g,'AI Gateway'],[/\bDatabricks\b/g,'Datacube']];
// Only the old names: if you married "Tess" or "Datacube", each change generated a new mutation and the screen froze.
const TEST=/Genie|Unity (Catalog|Gateway)|Databricks/;
const ATTRS=['placeholder','aria-label','title','alt'];
const SKIP='script,style,textarea,input,code,pre,.monaco-editor,[contenteditable="true"],[data-brand-skip]';
const rename=s=>NAMES.reduce((t,[re,to])=>t.replace(re,to),s);
// Only saves when the text changes: record the same value also shoots the observer.
const setText=n=>{const r=rename(n.data);if(r!==n.data)n.data=r;};
function brandNode(root){
  if(root.nodeType===1&&!root.closest?.('[data-brand-skip]'))swapIcons(root);
  if(root.nodeType===3){if(TEST.test(root.data)&&!root.parentElement?.closest(SKIP))setText(root);return;}
  if(root.nodeType!==1||root.closest?.(SKIP))return;
  for(const el of [root,...root.querySelectorAll('[placeholder],[aria-label],[title],[alt]')])for(const a of ATTRS){const v=el.getAttribute?.(a);if(v&&TEST.test(v)){const r=rename(v);if(r!==v)el.setAttribute(a,r);}}
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let n;
  while((n=walk.nextNode()))if(TEST.test(n.data)&&!n.parentElement?.closest(SKIP))setText(n);
}
let observer;
export function watchBrandText(){
  if(!branded()||observer)return;
  brandNode(document.body);
  observer=new MutationObserver(list=>{for(const m of list){if(m.type==='characterData')brandNode(m.target);else if(m.type==='attributes')brandNode(m.target);else m.addedNodes.forEach(brandNode);}});
  observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:ATTRS});
}
