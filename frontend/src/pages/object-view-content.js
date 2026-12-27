import {actionLabel,relationLabel,typeLabel,valueText} from '../services/action-labels.js';
import {esc} from '../core/utils.js';
import {OBJECT_VIEW as t} from '../core/object-view-strings.js';
import {sessionInfo} from '../core/session-info.js';
import {personLabel,proposerLabel} from '../services/people.js';
import {t as tr} from '../core/i18n.js';
import {dateText} from './dx-kit.js';
import {dateTimeText} from './object-dates.js';
import {objectView} from '../services/object-view-state.js';
import {realState} from '../services/dx-real.js';
import {objectLabel} from '../services/object-label.js';
import {objectHref,objectKeyOf} from '../services/object-links.js';
import {skeleton} from '../shell/skeletons.js';

// DAT-248 (OBJ-07): Delete only appears for those who wrote the comment or for those who manage the type (canModerate of the server, which also refuses others).
export function objectComments(){
  const view=objectView();if(!view)return '';
  const c=view.comments,busy=c.busy||c.status==='loading',me=sessionInfo.get().subjectId;
  const comment=(entry,thread)=>`<div class="dx-reply"><div class="dx-cmeta"><strong>${esc(personLabel(entry.authorSubjectId))}</strong><small>${esc(dateTimeText(entry.createdAt))}${entry.editedAt?' · '+t.edited:''}</small></div><p>${entry.text===null?t.deleted:esc(entry.text).replace(/\n/g,'<br>')}</p>${entry.text!==null?`<div class="dx-btnrow">${entry.authorSubjectId===me?`<button class="btn dx-sm" data-a="ovCommentEdit" data-thread="${esc(thread.id)}" data-comment="${esc(entry.id)}" ${busy?'disabled':''}>${t.edit}</button>`:''}${entry.authorSubjectId===me||c.canModerate?`<button class="btn dx-sm" data-a="ovCommentDelete" data-thread="${esc(thread.id)}" data-comment="${esc(entry.id)}" ${busy?'disabled':''}>${t.remove}</button>`:''}</div>`:''}</div>`;
  return `<form class="dx-cform" data-submit="ovCommentPost"><textarea class="dx-input" rows="3" maxlength="2000" name="text" data-in="ovCommentDraft" data-focus="ov-comment" placeholder="${t.newComment}" aria-label="${t.newComment}" ${busy?'disabled':''}>${esc(c.text)}</textarea><div class="dx-btnrow"><button class="btn primary" type="submit" ${busy?'disabled':''}>${t.post}</button><button class="btn" type="button" data-a="ovCommentsRefresh" ${busy?'disabled':''}>${t.refresh}</button><span class="grow"></span><span class="dx-seg">${[['open',t.open],['resolved',t.resolved],['all',t.all]].map(([value,label])=>`<button type="button" class="${c.filter===value?'on':''}" data-a="ovCommentsFilter" data-value="${value}" ${busy?'disabled':''}>${label}${c.counts&&value!=='all'?' ('+esc(c.counts[value])+')':''}</button>`).join('')}</span></div></form>
    ${c.error?`<p class="dx-banner bad" role="alert">${esc(c.error)}</p>`:''}${c.status==='loading'?skeleton(t.comments):''}
    ${c.items.length?`<ul class="dx-comments">${c.items.map(thread=>`<li class="${esc(thread.state)}"><div><small>${thread.state==='resolved'?t.resolved:t.open}</small>${thread.comments.map(entry=>comment(entry,thread)).join('')}<div class="dx-btnrow"><button class="btn dx-sm" data-a="ovCommentReply" data-thread="${esc(thread.id)}" ${busy?'disabled':''}>${t.reply}</button><button class="btn dx-sm" data-a="ovCommentResolve" data-thread="${esc(thread.id)}" data-state="${esc(thread.state)}" ${busy?'disabled':''}>${thread.state==='resolved'?t.reopen:t.resolve}</button></div></div></li>`).join('')}</ul>`:c.status==='ready'?`<p class="dx-mute">${t.noComments}</p>`:''}
    ${c.nextCursor?`<p class="dx-mute">${t.moreComments}</p><button class="btn dx-sm" data-a="ovCommentsMore" ${busy?'disabled':''}>${t.more}</button>`:''}`;
}
export function objectImage(widget,record){
  const property=widget.binding?.property,value=record[property],view=objectView();
  if(!property)return `<p class="dx-mute">${t.unavailable}</p>`;
  if(!value?.volume)return `<p class="dx-mute">${t.mediaEmpty}</p>`;
  const entry=view?.media.get(property),name=String(value.path||'').split('/').pop();
  return `<p class="dx-mute">${esc(name||property)}</p>${entry?.status==='ready'?`<img src="${esc(entry.url)}" alt="${esc(widget.title||name||property)}" style="display:block;max-width:100%;max-height:480px;object-fit:contain">`:entry?.status==='loading'?skeleton(t.mediaLoad):''}${entry?.error?`<p class="dx-banner bad" role="alert">${esc(entry.error)}</p>`:''}<p class="dx-mute">${t.mediaHint}</p><div class="dx-btnrow"><button class="btn dx-sm" data-a="ovImageLoad" data-property="${esc(property)}" ${entry?.status==='loading'?'disabled':''}>${entry?.url?t.mediaRefresh:t.mediaLoad}</button><button class="btn dx-sm" data-a="dxRichOpenFile" data-volume="${esc(value.volume.id)}" data-path="${esc(value.path)}">${t.file}</button></div>`;
}
export function objectLinks(widget){
  const view=objectView();if(!view)return '';
  const state=view.links,binding=widget.binding;
  const rows=state.items.filter(relation=>!binding||relation.source.typeId===binding.sourceType&&relation.type===binding.relation&&(binding.direction==='outgoing'?relation.source.id===view.record.id:relation.target.id===view.record.id));
  const visible=rows.flatMap(relation=>{const other=relation.source.id===view.record.id?relation.target:relation.source,record=state.objects.get(other.id);return record?[{relation,other,record}]:[];});
  return `${state.status==='loading'?skeleton(t.linksLoading):''}${state.error?`<p class="dx-banner bad" role="alert">${esc(state.error)}</p>`:''}
    ${visible.length?`<ul class="dx-ul">${visible.map(({relation,other,record})=>{const type=realState.types.find(row=>row.id===other.typeId),label=objectLabel(type,record.properties,other.id),source=realState.types.find(row=>row.id===relation.source.typeId),link=source?.relations?.find(r=>r.name===relation.type&&r.target===relation.target.typeId),linkLabel=relation.target.id===view.record.id?(link?.inverseDisplayName||link?.displayName||link?.name):(link?.displayName||link?.name),details=(type?.properties||[]).filter(p=>p.name!==type.identifier&&p.name!==type.titleProperty&&record.properties[p.name]!=null&&typeof record.properties[p.name]!=='object').slice(0,4);return `<li><a href="${objectHref(other.typeId,other.id)}"><strong>${esc(label)}</strong></a><small>${esc(type?.displayName||other.typeId)} · ${esc(objectKeyOf(other.typeId,other.id))}</small>${linkLabel?`<small>${esc(linkLabel)}</small>`:''}${details.map(p=>`<small>${esc(p.displayName||p.name)}: ${esc(record.properties[p.name])}</small>`).join('')}${Object.entries(relation.properties||{}).map(([name,value])=>`<small>${esc(name)}: ${esc(value?.value??'—')}</small>`).join('')}</li>`;}).join('')}</ul>`:state.status==='ready'?`<p class="dx-mute">${rows.length?t.unavailable:t.linksEmpty}</p>`:''}
    ${state.nextCursor?`<button class="btn dx-sm" data-a="ovLinksMore" ${state.status==='loading'?'disabled':''}>${t.linksMore}</button>`:''}`;
}
// ? → View history: an input per action run that changed this object and a line per property with the value before and after.
// As in the Foundry, the entry says who applied the action (who executed it: here, who approved and applied it) and below, who proposed and who approved.
// The value exits with the formatting of the property (currency) and the link by the display name seen from this object (the reverse when it is the destination),
// with the other object by the title. Before the server saves the "before" (old executions), the line shows only the new value.
export function objectHistory(){
  const view=objectView();if(!view)return '';
  const h=view.history,id=view.record.id,busy=h.status==='loading';
  const name=property=>view.type.properties?.find(p=>p.name===property)?.displayName||property;
  const shown=(c,v)=>{
    if(v===null||v===undefined||v==='')return '—';
    const type=view.type.properties?.find(p=>p.name===c.property)?.type;
    if(type==='date')return dateText(v);
    if(type==='timestamp')return dateTimeText(v);
    v=valueText(c.typeId,c.property,v);
    return typeof v==='object'?JSON.stringify(v):String(v);
  };
  const other=c=>{const target=c.objectId===id?c.targetId:c.objectId,type=String(target).split(':')[0];return h.titles?.[target]||`${typeLabel(type)} · ${objectKeyOf(type,target)}`;};
  const link=(key,c)=>tr(key,{relation:relationLabel(c.typeId,c.relation||'',c.targetId===id&&c.objectId!==id),target:other(c)});
  const line=c=>c.kind==='createObject'&&!c.property?tr('objectHistory.created'):c.kind==='deleteObject'?tr('objectHistory.deleted')
    :c.kind==='createLink'?link('objectHistory.linked',c):c.kind==='deleteLink'?link('objectHistory.unlinked',c)
    :c.beforeRecorded?`${name(c.property)}: ${shown(c,c.before)} → ${shown(c,c.after)}`:`${name(c.property)} → ${shown(c,c.after)}`;
  const entry=e=>{const changes=e.changes.filter(c=>c.objectId===id||c.targetId===id),who=personLabel(e.appliedBy);
    return `<li><span class="dx-avatar">${esc(who.slice(0,1).toUpperCase())}</span><div><strong>${esc(who)}</strong> ${esc(tr('objectHistory.applied'))} <a href="#/actions?a=${encodeURIComponent(e.definition)}">${esc(actionLabel(e.definition))}</a> <small>${esc(dateTimeText(e.appliedAt))}</small><div class="dx-mute">${esc(tr('objectHistory.proposedBy',{name:proposerLabel(e.proposedBy,e.proposerSubjectId)}))} · ${esc(tr('objectHistory.approvedBy',{name:personLabel(e.approverSubjectId)}))} · <a href="#/actions?p=${encodeURIComponent(e.proposal)}">${esc(tr('objectHistory.proposal'))}</a></div>${changes.map(c=>`<div class="dx-diff">${esc(line(c))}</div>`).join('')}</div></li>`;};
  return `${h.error?`<p class="dx-banner bad" role="alert">${esc(h.error)}</p>`:''}${busy&&!h.items.length?skeleton(tr('objectHistory.loading')):''}
    ${h.items.length?`<ol class="dx-timeline">${h.items.map(entry).join('')}</ol>`:h.status==='ready'?`<p class="dx-mute">${esc(tr('objectHistory.empty'))}</p>`:''}
    ${h.nextCursor?`<button class="btn dx-sm" data-a="ovHistoryMore" ${busy?'disabled':''}>${esc(tr('objectHistory.more'))}</button>`:''}`;
}
