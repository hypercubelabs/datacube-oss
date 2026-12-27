import {phrase} from '../core/i18n.js';
import {resourceMenuButton} from '../components/resource-lifecycle-menu.js';
import {activeBranch} from '../services/ontology-branches-api.js';
import {ACTION_LIFECYCLE as dt} from '../core/action-definition-lifecycle-strings.js';
// DAT-8/DAT-9: Actions (action types: list and editor, persisted). The editor configures parameters, sections and conditions, rules, submission criteria,
// permissions by group, side effects and write-back to the source; the execution log shows what each run wrote. The form people fill in is built in actions/dx-actionrun.js.
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings.js';
import {DX} from '../data/dx-lumina.js';
import {D,M,typeName,typeById,USER_GROUPS,allRuns} from '../services/dx-data.js';
import {asGroup,paramVisible,targetParam,formParams,sourceOf} from '../services/dx-actions.js';
import {dxi,badge,statusBadge,head,searchBox,field,kv,crumbs,ibtn,empty,toggle} from './dx-kit.js';
import {branchBar,branchBanner} from './ontology-manager.js';
import {groupedParams} from '../actions/dx-actionrun.js';
import {actionsBack} from '../services/ontology-action-links.js';

const t=T.act;
const A=()=>DX.action;
/** The form of an action now lives in a generic dialog (dxPage renders it on every screen); kept so older callers still compile. */
export const actionDialog=()=>'';
function list(){
 const f=(A().q||'').toLowerCase(),rows=M().actions.filter(r=>!f||r.name.toLowerCase().includes(f));
 return `<div class="dx-page">${head(t.title,{icon:'bolt',sub:t.sub,actions:`${branchBar()}${!activeBranch()?`<button class="btn" data-a="aqArchivedDefinitions">${dt.showArchived}</button>`:''}<button class="btn primary" data-a="dxActNew">${dxi('plus')}${t.newType}</button>`})}${branchBanner()}<div class="dx-bar-row">${searchBox(A().q,t.search,'dxActQuery','act-q')}</div>${rows.length?`<div class="dx-table" style="--cols:minmax(160px,1.4fr) 110px minmax(200px,2fr) 100px 70px 110px 72px"><div class="dx-tr h">${t.cols.map(c=>`<span>${c}</span>`).join('')}<span></span></div>${rows.map(r=>`<div class="dx-tr"><span><a href="#/actions?a=${esc(r.id)}"><strong>${esc(r.name)}</strong></a></span><span>${esc(typeName(r.type))}</span><span>${esc(r.rule)}</span><span>${statusBadge(r.status)}</span><span>${r.real?'—':r.used}</span><span>${esc(r.owner)}</span><span class="dx-rowact">${ibtn('edit',t.editAction,'dxActEdit',`data-id="${esc(r.id)}"`)}${r.real?r.canArchive&&!activeBranch()?resourceMenuButton({action:'aqDefinitionMenu',id:r.id,name:r.name}):'':ibtn('trash',t.deleteAction,'dxActDelete',`data-id="${esc(r.id)}"`)}</span></div>`).join('')}</div>`:f?`<div class="dx-table"><div class="dx-tr"><span class="dx-mute">${t.none}</span></div></div>`:empty(t.emptyT,t.emptyText,`<button class="btn primary" data-a="dxActNew">${t.newType}</button>`)}</div>`;
}
const rowTools=(kind,i,n,id,extra='')=>`<span class="dx-rowact">${i>0?ibtn('up',t.moveUp,'dxActItemMove',`data-k="${kind}" data-id="${esc(id)}" data-dir="-1"`):''}${i<n-1?ibtn('chev',t.moveDown,'dxActItemMove',`data-k="${kind}" data-id="${esc(id)}" data-dir="1"`):''}${extra}${ibtn('edit',t.editItem,'dxActItemEdit',`data-k="${kind}" data-id="${esc(id)}"`)}${ibtn('trash',t.removeItem,'dxActItemDel',`data-k="${kind}" data-id="${esc(id)}"`)}</span>`;
const itemList=(kind,items,line)=>items.length?`<ul class="dx-params">${items.map((i,n)=>`<li>${line(i)}${rowTools(kind,n,items.length,i.id)}</li>`).join('')}</ul>`:`<p class="dx-mute">${t.noItems}</p>`;
const paramLine=(act,p)=>`${dxi(p.type==='object'?'cube':p.type==='date'?'clock':'list')}<strong>${esc(p.name)}</strong><small>${esc(phrase(p.type))}${p.type==='list'&&p.options?.length?` · ${esc(p.options.join(', '))}`:''}${p.cond?.param?` · ${esc(t.showWhen(act.params.find(q=>q.id===p.cond.param)?.name||p.cond.param,p.cond.value))}`:''}</small>${p.req?badge(t.required,'info'):''}`;
/** Read-only copy of the form as people will see it (sections, conditions, button). */
function previewFields(act){
 const vals={};
 formParams(act).forEach(p=>{vals[p.id]=p.def??(p.type==='list'?p.options?.[0]:'');});
 const groups=groupedParams(act);
 const input=p=>p.type==='list'?`<select class="dx-input" disabled>${(p.options||[]).map(o=>`<option>${esc(o)}</option>`).join('')}</select>`:p.type==='boolean'?`<input type="checkbox" disabled>`:`<input class="dx-input" type="${p.type==='date'?'date':p.type==='number'?'number':'text'}" value="${esc(p.def??'')}" placeholder="${esc(p.type==='object'?t.selectOption:'')}" disabled>`;
 const tp=targetParam(act),head0=`<div class="dx-field"><span>${esc(tp?.name||'')} *</span><input class="dx-input" value="${esc(t.currentObject)}" disabled><small>${t.fOrderHint}</small></div>`;
 const body=groups.map(g=>`${g.section?`<h4 class="dx-form-h">${esc(g.section.name)}</h4>`:''}${g.params.map(p=>`<label class="dx-field ${paramVisible(p,vals)?'':'cond'}"><span>${esc(p.name)}${p.req?' *':''}</span>${input(p)}${p.cond?.param?`<small>${esc(t.showWhen(act.params.find(q=>q.id===p.cond.param)?.name||'',p.cond.value))}</small>`:''}</label>`).join('')}`).join('');
 return head0+(body||`<p class="dx-mute">${t.noParams}</p>`);
}
function editor(act){
 const tab=A().editorTab,test=A().test,isRes=act.id==='reschedule';
 const nReq=act.params.filter(p=>p.req).length;
 const preview=`<div class="dx-prev"><div class="dx-seg"><button class="${!test?'on':''}" data-a="dxActTest" data-value="">${t.preview}</button>${isRes?`<button class="${test?'on':''}" data-a="dxActTest" data-value="1">${t.testRun}</button>`:''}</div>${test&&isRes?`<div class="dx-box"><p class="dx-mute">${t.testNote}</p><div class="dx-table" style="--cols:1fr 1fr 1fr"><div class="dx-tr h">${t.testCols.map(c=>`<span>${c}</span>`).join('')}</div>${t.testRows.map(r=>`<div class="dx-tr">${r.map(c=>`<span>${c}</span>`).join('')}</div>`).join('')}</div><button class="btn primary" data-a="dxActionOpenTest">${t.openForm}</button></div>`:`<div class="dx-box"><h3>${esc(act.name)}</h3>${previewFields(act)}<div class="dx-formfoot"><span class="${nReq?'dx-bad':'dx-mute'}">${nReq?t.issue:t.noIssues}</span><span class="grow"></span><button class="btn" disabled>${T.c.cancel}</button><button class="btn primary" disabled>${esc(act.submitLabel||t.submit)}</button></div></div>`}</div>`;
 let center='';
 if(tab==='form'){
  const secs=act.sections||[];
  center=`<div class="dx-edit-grid"><div><h3>${t.formContent}</h3>${groupedParams(act,act.params).map(g=>`${g.section?`<h4 class="dx-label">${esc(g.section.name)} <span class="dx-rowact">${ibtn('edit',t.editSection,'dxActSecEdit',`data-id="${esc(g.section.id)}"`)}${ibtn('trash',t.removeSection,'dxActSecDel',`data-id="${esc(g.section.id)}"`)}</span></h4>`:''}${itemList('params',g.params,p=>paramLine(act,p))}`).join('')||`<p class="dx-mute">${t.noItems}</p>`}${secs.filter(s=>!act.params.some(p=>p.section===s.id)).map(s=>`<h4 class="dx-label">${esc(s.name)} <span class="dx-rowact">${ibtn('edit',t.editSection,'dxActSecEdit',`data-id="${esc(s.id)}"`)}${ibtn('trash',t.removeSection,'dxActSecDel',`data-id="${esc(s.id)}"`)}</span></h4><p class="dx-mute">${t.emptySection}</p>`).join('')}<div class="dx-btnrow"><button class="btn" data-a="dxActItemNew" data-k="params">${dxi('plus')}${t.addParam}</button><button class="btn" data-a="dxActSecNew">${dxi('plus')}${t.addSection}</button></div>${kv([[t.customSubmit,`${esc(act.submitLabel||t.submit)} <button class="btn dx-sm" data-a="dxActSubmitLabel">${dxi('edit')}${T.c.edit}</button>`],[t.customMsg,`${esc(act.successMsg||t.defaultMsg)} <button class="btn dx-sm" data-a="dxActSuccessMsg">${dxi('edit')}${T.c.edit}</button>`]])}</div>${preview}</div>`;
 }else if(tab==='rules')center=`<h3>${t.rulesT}</h3><p class="dx-mute">${t.rulesNote}</p>${itemList('rules',act.rules,r=>`${dxi(r.kind==='create'?'plus':'doc')}<strong>${esc(r.title)}</strong><small>${esc(r.detail)}</small>`)}<div class="dx-btnrow"><button class="btn" data-a="dxActItemNew" data-k="rules">${dxi('plus')}${t.addRule}</button></div>`;
 else if(tab==='criteria')center=`<h3>${t.critT}</h3><p class="dx-mute">${t.critNote}</p>${itemList('criteria',act.criteria,c=>`${dxi('user')}<strong>${esc(c.who)}</strong><small>${esc(c.cond)}</small>`)}${kv([[t.failMsg,`${esc(act.failMsg||'—')} <button class="btn dx-sm" data-a="dxActFailMsg">${dxi('edit')}${T.c.edit}</button>`]])}<div class="dx-btnrow"><button class="btn" data-a="dxActItemNew" data-k="criteria">${dxi('plus')}${t.addCond}</button></div>`;
 else if(tab==='perms'){
  const gs=act.groups||[];
  if(act.real)center=`<h3>${t.permT}</h3><p class="dx-mute">${phrase`Who can read, propose, approve and invoke this action type is set by permission rules, not by groups here. The server does not list them on this page.`}</p>`;
  else center=`<h3>${t.permT}</h3><p class="dx-mute">${t.permNote}</p><div class="dx-table" style="--cols:minmax(140px,1fr) 120px"><div class="dx-tr h"><span>${t.permGroup}</span><span>${t.permCan}</span></div>${USER_GROUPS.map(g=>`<div class="dx-tr"><span><strong>${esc(g)}</strong></span><span>${toggle(gs.includes(g),t.permCanFor(g),'dxActPerm',`data-group="${esc(g)}"`)}</span></div>`).join('')}</div><p class="dx-mute">${gs.length?t.permSome(gs.join(', ')):t.permAll}</p>
  <section class="dx-box"><header><h3>${t.asT}</h3></header>${field(t.asL,`<select class="dx-input" data-in="dxActAs">${USER_GROUPS.map(g=>`<option ${g===asGroup()?'selected':''}>${esc(g)}</option>`).join('')}</select>`,t.asHint)}${gs.length&&!gs.includes(asGroup())?`<div class="dx-banner warn">${dxi('warn')}<span>${esc(t.noPermission(asGroup()))}</span></div>`:`<div class="dx-banner ok">${dxi('check')}<span>${esc(t.canRun(asGroup()))}</span></div>`}</section>`;
 }else if(tab==='effects'){
  const fx=act.effects||[];
  center=`<h3>${t.fxT}</h3><p class="dx-mute">${t.fxNote}</p>${itemList('effects',fx,f=>`${dxi(f.kind==='webhook'?'link':'send')}<strong>${esc(f.kind==='webhook'?t.fxWebhook:t.fxNotification)}</strong><small>${esc(f.kind==='webhook'?f.url:f.to)} · ${esc(f.msg||'')}</small>`)}<div class="dx-btnrow"><button class="btn" data-a="dxActItemNew" data-k="effects">${dxi('plus')}${t.addEffect}</button></div>
  <section class="dx-box"><header><h3>${t.wbT}</h3></header><div class="dx-check">${toggle(act.writeback!==false,t.wbL,'dxActWriteback')} <span>${t.wbL}</span></div><p class="dx-mute">${act.writeback!==false?t.wbOn(sourceOf(act)||'—'):t.wbOff}</p></section>`;
 }else if(tab==='log'){
  const runs=allRuns().filter(r=>r.action===act.id);
  center=`<h3>${t.logT}</h3><div class="dx-table" style="--cols:minmax(110px,.8fr) minmax(110px,.8fr) minmax(130px,1fr) 90px minmax(260px,2.6fr)"><div class="dx-tr h">${t.logCols.map(c=>`<span>${c}</span>`).join('')}</div>${runs.map(r=>`<div class="dx-tr"><span>${esc(r.when)}</span><span>${esc(r.who)}${r.as?`<small class="dx-mute">${esc(r.as)}</small>`:''}</span><span><a href="#/object/${esc(r.type||act.type)}/${encodeURIComponent(r.target||'')}">${esc(r.target||'—')}</a></span><span>${r.status==='Failed'?badge(t.logFail,'bad'):badge(t.logOk,'ok')}</span><span>${r.status==='Failed'?`<span class="dx-bad">${esc(r.error||'')}</span>`:`${r.source?`<small class="dx-mute">${esc(t.writtenTo(r.source))}</small>`:''}${r.writeback?`<code class="dx-sql">${esc(r.writeback)}</code>`:''}${(r.effects||[]).map(e=>`<small>${badge(e.kind==='webhook'?t.fxWebhook:t.fxNotification,'gray')} ${esc(e.kind==="webhook"?`${e.to} → ${e.status} · ${e.msg}`:`${e.to}: ${e.msg} (${e.status})`)}</small>`).join('')}`}</span></div>`).join('')||`<div class="dx-tr"><span class="dx-mute">${t.logNone}</span></div>`}</div>`;
 }else{
  const used=act.usedBy||[];
  center=`<h3>${t.summary}</h3>${kv([[t.objType,esc(typeName(act.type))],[t.kRule,esc(act.rule)],[t.kStatus,statusBadge(act.status)],[t.kUses,act.real?'—':String(act.used)],[t.kOwner,esc(act.owner)],[t.permT,act.real?'—':esc((act.groups||[]).length?act.groups.join(', '):t.permAllShort)],[t.wbT,act.writeback!==false?esc(sourceOf(act)||'—'):esc(t.wbOffShort)]])}<div class="dx-btnrow">${isRes?`<button class="btn primary" data-a="dxActionOpen" data-id="${esc(D().orders[0]?.id||'')}">${dxi('bolt')}${t.testWith}</button><a class="btn" href="#/automate?id=a3">${t.seeAuto}</a>`:''}<button class="btn" data-a="dxActEdit" data-id="${esc(act.id)}">${dxi('edit')}${T.c.edit}</button><button class="btn dx-danger" data-a="dxActDelete" data-id="${esc(act.id)}">${dxi('trash')}${T.c.delete}</button></div><section class="dx-box"><header><h3>${t.usedBy} <span class="dx-count">${used.length}</span></h3></header>${used.length?`<ul class="dx-ul">${used.map(u=>`<li>${badge(u[0],'gray')}<a href="${u[2]}">${esc(u[1])}</a></li>`).join('')}</ul>`:`<p class="dx-mute">${t.usedByNone}</p>`}</section>`;
 }
 return `<div class="dx-split"><aside class="dx-side">${(b=>`<a class="dx-back" href="${b.href}">${dxi('back')}${esc(b.label)}</a>`)(actionsBack(S.ui.params,t.backTo))}<div class="dx-side-title"><span class="dx-tile">${dxi('bolt')}</span><div><strong>${esc(act.name)}</strong><small>${t.typeLabel}</small></div></div><div class="dx-side-g">${t.menu.map(([k,l])=>`<button class="dx-side-i ${tab===k?'on':''}" data-a="dxActTab" data-value="${k}">${l}</button>`).join('')}</div></aside><div class="dx-pane">${crumbs([[t.title,'#/actions'],[act.name]])}${branchBanner()}${center}</div></div>`;
}
export function pageActions(){
 const id=(S.ui.params||{}).a;
 if(id){const act=M().actions.find(a=>a.id===id);if(act)return editor(act);return `<div class="dx-page">${empty(t.notFound,t.notFoundText,`<a class="btn" href="#/actions">${T.c.back}</a>`)}</div>`;}
 return list();
}
