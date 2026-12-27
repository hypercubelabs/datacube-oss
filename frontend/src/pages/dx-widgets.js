// DAT-8: rich widgets shared by Workshop and Object View: timeline, image and AI automation lanes (demo mode, fixed drawings). The map widget is in pages/map-app.js (DAT-11).
import {esc} from '../core/utils.js';
import {T} from '../core/foundry-strings.js';
import {D} from '../services/dx-data.js';
import {dxi,badge,empty} from './dx-kit.js';

export function timelineW(compact=false){
 const ev=T.obj.events,c=T.obj.eventsCols;
 const line=`<ol class="dx-evline">${ev.map((e,i)=>`<li class="${i===2?'warn':''}"><span class="dot"></span><strong>${esc(e[0])}</strong><small>${esc(e[1])}</small></li>`).join('')}</ol>`;
 if(compact)return line;
 return `${line}<div class="dx-table" style="--cols:1.4fr 1.2fr 1.2fr"><div class="dx-tr h">${c.map(x=>`<span>${esc(x)}</span>`).join('')}</div>${ev.map(e=>`<div class="dx-tr"><span>${esc(e[0])}</span><span>${esc(e[1])}</span><span>${esc(e[2])}</span></div>`).join('')}</div>`;
}
export function imageW(){
 return `<figure class="dx-img"><svg viewBox="0 0 240 150" role="img" aria-label="${esc(T.obj.imageTitle)}"><rect class="bg" width="240" height="150"/><path class="floor" d="M0 110 240 100V150H0z"/><g class="box"><rect x="60" y="62" width="50" height="40"/><rect x="112" y="72" width="44" height="30"/><rect x="84" y="30" width="50" height="32"/><path d="M60 82h50M134 46v16M84 46h50"/></g><rect class="pallet" x="52" y="102" width="112" height="8"/><g class="sig"><path d="M170 120c8-14 12 8 20-4s10 6 16-4"/></g></svg><figcaption class="dx-mute">${esc(T.obj.imageNote)}</figcaption></figure>`;
}
export const pendingCount=()=>D().lanes.reduce((s,l)=>s+l.appr.length,0);
/** Agents (lanes) with something being processed right now. */
export const workingAgents=()=>D().lanes.filter(l=>l.proc.length).length;
/** AI automation lanes: one lane per agent. Review opens the approval dialog. */
export function lanesW(){
 const t=T.ws;
 const card=(it,kind)=>`<div class="dx-lcard ${kind}"><span class="ico">${dxi(kind==='appr'?'warn':kind==='done'?'check':'bolt')}</span><div><strong>${esc(it.title)}</strong><small>${esc(t.received)} ${esc(it.recv)}</small></div>${kind==='appr'?`<span class="tag warn">${esc(t.actionRequired)}</span>`:kind==='done'?`<span class="tag ai">${esc(it.approved?t.approved:t.automated)}</span>`:`<span class="tag">${esc(t.aiBadge)}</span>`}</div>`;
 const none=`<div class="dx-lempty">${esc(t.emptyLane)}</div>`;
 return `<div class="dx-lanes">${D().lanes.map(l=>`<section class="dx-lane"><aside class="dx-lane-h"><small>${esc(t.activeAuto)}</small><strong>${esc(l.name)}</strong><div class="dx-lane-n ${l.appr.length?'warn':'ok'}"><b>${l.appr.length}</b> ${esc(t.laneReview)}</div></aside>
 <div class="dx-lcol proc"><header><span>${esc(t.laneProcessing)}</span><a class="btn dx-sm" href="#/aip-logic?fn=${l.fn}">${esc(t.logic)}</a></header><div class="dx-lcards" data-keep="lane-${esc(l.id)}-proc" tabindex="0" aria-label="${esc(t.laneProcessing)}">${l.proc.map(x=>card(x,'proc')).join('')||none}</div></div>
 <div class="dx-lcol appr"><header><span>${esc(t.laneApproval)}</span>${l.appr.length?`<button class="btn dx-sm" data-a="dxLaneReview" data-id="${esc(l.appr[0].id)}">${esc(t.review)}</button>`:`<button class="btn dx-sm" disabled>${esc(t.review)}</button>`}</header><div class="dx-lcards" data-keep="lane-${esc(l.id)}-appr" tabindex="0" aria-label="${esc(t.laneApproval)}">${l.appr.map(x=>card(x,'appr')).join('')||none}</div></div>
 <div class="dx-lcol done"><header><span>${esc(t.laneCompleted)}</span></header><div class="dx-lcards" data-keep="lane-${esc(l.id)}-done" tabindex="0" aria-label="${esc(t.laneCompleted)}">${l.done.map(x=>card(x,'done')).join('')||none}</div></div></section>`).join('')}</div>`;
}
/** Review dialog for an AI proposal (body only; the page wraps it in the modal). */
export function findProposal(id){for(const l of D().lanes){const x=l.appr.find(p=>p.id===id);if(x)return {lane:l,item:x};}return null;}
