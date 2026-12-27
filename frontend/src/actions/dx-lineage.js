// DAT-10 / DAT-240: events of Data Lineage, Workflow Lineage and the "Open in..." menu (button: pages/dx-lineage.js; right click: own context menu below).
import {render} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings.js';
import '../core/foundry-strings-lineage.js';
import {gst} from '../pages/dx-graph.js';
import {vs} from '../pages/dx-lineage.js';
import {setPref,prefs} from '../services/dx-lineage.js';
import {forgetDetail} from '../services/lineage-details.js';
import {openInItems,itemFromElement} from '../services/dx-openin.js';

const gidOf=el=>el.dataset.g||el.closest?.('[data-lngid]')?.dataset.lngid||'lineage';
const WF='wflineage';
const hist=st=>{if(!st.shown)return;st.hist.push([...st.shown]);if(st.hist.length>20)st.hist.shift();};
const recenter=(st,gs,id)=>{st.override=id;st.focusKey=undefined;st.shown=null;st.hist=[];gs.sel=undefined;gs.view=null;gs.auto=true;gs.off.clear();};

export const LNA={
 dxLnPick(el){const gid=gidOf(el),st=vs(gid),gs=gst(gid);st.shown?.add(el.dataset.value);gs.sel=el.dataset.value;st.fq='';render();},
 dxLnFocus(el){const gid=gidOf(el);recenter(vs(gid),gst(gid),el.dataset.value);render();},
 dxLnExpand(el){const st=vs(gidOf(el));if(!st.shown||!st.addable?.length)return;hist(st);st.addable.forEach(id=>st.shown.add(id));render();},
 dxLnUndo(el){const st=vs(gidOf(el)),prev=st.hist.pop();if(prev)st.shown=new Set(prev);render();},
 dxLnRemove(el){
  const gid=gidOf(el),st=vs(gid),gs=gst(gid),id=gs.sel===undefined?st.focusKey:gs.sel;
  if(!st.shown||!id||st.shown.size<2)return;
  hist(st);st.shown.delete(id);gs.sel=null;render();
 },
 dxLnAll(el){const st=vs(gidOf(el));if(!st.shown||!st.allIds)return;hist(st);st.allIds.forEach(id=>st.shown.add(id));render();},
 dxLnFlow(){setPref('flow',prefs().flow===false);render();},
 dxLnTab(el){vs(gidOf(el)).tab=el.dataset.value;render();},
 dxLnTabRetry(el){const gid=gidOf(el),gs=gst(gid),id=gs.sel===undefined?vs(gid).focusKey:gs.sel;forgetDetail(el.dataset.value,id);render();},
 dxLnWfImpact(){const st=vs(WF);st.impact=!st.impact;render();},
 dxLnWfPick(el){gst(WF).sel=el.dataset.value;vs(WF).wq='';render();}
};
export const LNI={
 dxLnColor(el){setPref('color',el.value);gst(gidOf(el)).off.clear();render();},
 dxLnDir(el){vs(gidOf(el)).dir=el.value;render();},
 dxLnLevels(el){vs(gidOf(el)).levels=+el.value||2;render();},
 dxLnFind(el){vs(gidOf(el)).fq=el.value;render();},
 dxLnWfQuery(el){vs(WF).wq=el.value;render();},
 dxLnWfApp(el){gst(WF).sel=el.value||null;render();},
 dxLnWfColor(el){setPref('wfColor',el.value);gst(WF).off.clear();render();}
};

// ---------- right-click menu "Open in..." (graph cards, links to tables, types, objects and applications) ----------
let menu=null,opener=null;
const closeMenu=(back=false)=>{if(!menu)return;menu.remove();menu=null;if(back&&opener?.isConnected)opener.focus();opener=null;};
document.addEventListener('contextmenu',e=>{
 const it=itemFromElement(e.target);
 if(!it){closeMenu();return;}
 const items=openInItems(it.kind,it.id);
 if(!items.length)return;
 e.preventDefault();closeMenu();
 opener=e.target.closest('.dxg-n,a,[data-openin]')||null;
 menu=document.createElement('div');
 menu.className='dx-menu ln-ctx';menu.setAttribute('role','menu');menu.setAttribute('aria-label',T.ln.openIn);
 menu.innerHTML=`<span class="ln-ctx-h">${esc(T.ln.openIn)}</span>${items.map(i=>`<a role="menuitem" class="dx-mi" href="${esc(i.href)}">${esc(i.label)}</a>`).join('')}`;
 document.body.append(menu);
 const w=menu.offsetWidth,h=menu.offsetHeight;
 menu.style.left=Math.max(8,Math.min(innerWidth-w-8,e.clientX||8))+'px';
 menu.style.top=Math.max(8,Math.min(innerHeight-h-8,e.clientY||8))+'px';
 menu.querySelector('a')?.focus();
});
document.addEventListener('click',e=>{if(menu&&!menu.contains(e.target))closeMenu();else if(menu)setTimeout(()=>closeMenu(),0);},true);
document.addEventListener('keydown',e=>{
 if(!menu)return;
 if(e.key==='Escape'){e.preventDefault();closeMenu(true);return;}
 if(e.key==='ArrowDown'||e.key==='ArrowUp'){
  e.preventDefault();
  const all=[...menu.querySelectorAll('a')],i=all.indexOf(document.activeElement);
  all[(i+(e.key==='ArrowDown'?1:-1)+all.length)%all.length]?.focus();
 }
});
window.addEventListener('hashchange',()=>closeMenu());
window.addEventListener('resize',()=>closeMenu());
document.addEventListener('scroll',()=>closeMenu(),true);
