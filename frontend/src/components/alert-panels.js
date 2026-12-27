// Right side panels of the alert editor besides the Alert panel (DAT-277): Version history (ALR-06), Info (ALR-04) and
// Comments (ALR-17). Pure renderers over S.ui.alerts; src/actions/alerts.js reads and writes the server.
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {t,intlLocale} from '../core/i18n.js';
import {skeleton} from '../shell/skeletons.js';
import {diffLines} from '../core/line-diff.js';
import {operatorLabel,aggregationLabel} from '../services/alert-bodies.js';

const when=iso=>iso&&Number.isFinite(Date.parse(iso))?new Date(iso).toLocaleString(intlLocale(),{dateStyle:'medium',timeStyle:'short'}):'—';
const head=(title,close)=>`<header><strong>${esc(title)}</strong><button type="button" class="icon-btn" data-a="alertSide" data-value="${close}" aria-label="${esc(t('alerts.panel.close'))}">${ic('close')}</button></header>`;
const value=v=>v==null?'':v.value===undefined?String(v):String(v.value);
export const conditionText=c=>!c?'':[c.aggregation&&c.aggregation!=='first'?aggregationLabel(c.aggregation):'',c.column,operatorLabel(c.operator),c.threshold?`${aggregationLabel(c.threshold.aggregation)} ${c.threshold.column}`:['is_null','is_not_null','changed'].includes(c.operator)?'':value(c.value)].filter(Boolean).join(' ');

// Version history: one version per creation, edit or restore (GET /v1/alerts/{id}/versions); the open one shows its SQL against the
// current SQL and Restore writes it back as a new version.
export function versionsPanel(u){
 const v=u.versions||{status:'idle',items:[]},current=u.selected;
 let body;
 if(v.status==='loading'&&!v.items.length)body=skeleton(t('alerts.versions.loading'));
 else if(v.status==='error')body=`<p class="alert-error" role="alert">${esc(v.error)}</p><button type="button" class="btn" data-a="alertVersionsLoad">${esc(t('alerts.retry'))}</button>`;
 else if(!v.items.length)body=`<p class="version-empty">${esc(t('alerts.versions.empty'))}</p>`;
 else body=`<div class="version-list">${v.items.map((item,i)=>{const open=v.open===item.version;return `<div class="version-row${open?' selected':''}"><button type="button" class="version-item" data-a="alertVersionOpen" data-value="${item.version}" aria-expanded="${open}"><strong>${esc(when(item.savedAt))}</strong><small><i class="version-dot"></i>${esc(item.savedByLabel||item.savedBy||'')} · ${esc(t('alerts.versions.number',{version:item.version}))}</small></button><span class="version-tools">${i===0?`<span class="alert-version-current">${esc(t('alerts.versions.current'))}</span>`:`<button type="button" class="text-link" data-a="alertVersionRestore" data-value="${item.version}" ${u.busy?'disabled':''}>${esc(t('alerts.versions.restore'))}</button>`}</span></div>${open?versionDetail(item,current):''}`;}).join('')}${v.nextCursor?`<button type="button" class="btn" data-a="alertVersionsMore">${esc(t('alerts.versions.more'))}</button>`:''}</div>`;
 return `<aside class="alert-panel alert-side-panel" aria-label="${esc(t('alerts.versions.title'))}">${head(t('alerts.versions.title'),'versions')}<div class="alert-side-body">${body}</div></aside>`;
}
function versionDetail(item,current){
 const rows=diffLines(item.sql||'',current?.sql||'');
 const side=which=>rows.map(row=>{const cell=row[which],kind=row.type==='same'?'same':row.type==='change'?(which==='left'?'del':'add'):row.type;return `<div class="diff-line ${cell?kind:'empty'}"><span class="diff-n">${cell?cell.n:''}</span><code>${cell?esc(cell.text)||'&nbsp;':''}</code></div>`;}).join('');
 return `<div class="alert-version-detail"><dl><dt>${esc(t('alerts.versions.condition'))}</dt><dd>${esc(conditionText(item.condition))}</dd></dl><div class="alert-version-diff" aria-label="${esc(t('alerts.versions.compare',{version:item.version}))}"><div>${side('left')}</div><div>${side('right')}</div></div></div>`;
}

// Info: the facts of the alert (owner, run as, created, modified, schedule, next evaluation, location in the Workspace).
export function infoPanel(u,{scheduleLabel}){
 const a=u.selected,row=(k,v)=>`<div class="alert-view-row"><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
 const body=!a?`<p class="version-empty">${esc(t('alerts.info.unsaved'))}</p>`:`<dl class="alert-info-list">${row(t('alerts.info.owner'),esc(a.owner||'—'))}${row(t('alerts.info.runAs'),esc(a.runAsLabel||a.owner||'—'))}${row(t('alerts.info.created'),esc(when(a.createdAt)))}${row(t('alerts.info.modified'),esc(when(a.updatedAt)))}${row(t('alerts.info.schedule'),esc(scheduleLabel(a.schedule)))}${row(t('alerts.info.next'),a.state==='paused'?esc(t('alerts.info.paused')):esc(when(a.nextEvaluationAt)))}${row(t('alerts.info.type'),esc(t(a.legacy?'alerts.info.legacy':'alerts.info.alert')))}${row(t('alerts.info.id'),`<code>${esc(a.id)}</code>`)}</dl>`;
 return `<aside class="alert-panel alert-side-panel" aria-label="${esc(t('alerts.info.title'))}">${head(t('alerts.info.title'),'info')}<div class="alert-side-body">${body}</div></aside>`;
}

// Comments of the alert (kind alert of the comment threads): Open and Resolved, a new comment, replies, Resolve and Reopen.
export function commentsPanel(u){
 const c=u.comments||{status:'idle',items:[],tab:'open'},tab=c.tab==='resolved'?'resolved':'open',a=u.selected;
 if(!a)return `<aside class="alert-panel alert-side-panel" aria-label="${esc(t('alerts.comments.title'))}">${head(t('alerts.comments.title'),'comments')}<div class="alert-side-body"><p class="version-empty">${esc(t('alerts.comments.unsaved'))}</p></div></aside>`;
 const threads=(c.items||[]).filter(x=>x.resolved===(tab==='resolved'));
 const thread=x=>`<article class="comment-thread"><header><span class="collab-avatar comment-avatar">${esc((x.author||'?')[0].toUpperCase())}</span><strong>${esc(x.author)}</strong><small>${esc(when(x.at))}</small><span class="spacer"></span><button type="button" class="text-link" data-a="alertCommentResolve" data-id="${esc(x.id)}" data-value="${x.resolved?'reopen':'resolve'}" ${c.busy?'disabled':''}>${esc(t(x.resolved?'alerts.comments.reopen':'alerts.comments.resolve'))}</button></header><p>${esc(x.text)}</p>${x.replies.map(r=>`<div class="comment-reply"><strong>${esc(r.author)}</strong> <small>${esc(when(r.at))}</small><p>${esc(r.text)}</p></div>`).join('')}${x.resolved?'':`<form class="comment-composer" data-submit="alertCommentReply" data-id="${esc(x.id)}"><textarea name="text" maxlength="2000" rows="1" aria-label="${esc(t('alerts.comments.reply'))}" placeholder="${esc(t('alerts.comments.reply'))}"></textarea><button class="icon-btn" type="submit" aria-label="${esc(t('alerts.comments.send'))}" ${c.busy?'disabled':''}>${ic('send')}</button></form>`}</article>`;
 const composer=tab==='open'?`<form class="comment-composer" data-submit="alertComment"><textarea name="text" data-in="alertCommentDraft" maxlength="2000" rows="2" aria-label="${esc(t('alerts.comments.add'))}" placeholder="${esc(t('alerts.comments.add'))}">${esc(c.draft||'')}</textarea><button class="icon-btn" type="submit" aria-label="${esc(t('alerts.comments.send'))}" ${c.busy?'disabled':''}>${ic('send')}</button></form>`:'';
 const list=c.status==='loading'&&!c.items.length?skeleton(t('alerts.comments.loading')):c.status==='error'?`<p class="alert-error" role="alert">${esc(c.error)}</p><button type="button" class="btn" data-a="alertCommentsLoad">${esc(t('alerts.retry'))}</button>`:threads.length?threads.map(thread).join(''):`<div class="comments-empty"><span class="comments-empty-icon">${ic('comment')}</span><h3>${esc(t(tab==='open'?'alerts.comments.none':'alerts.comments.noneResolved'))}</h3></div>`;
 return `<aside class="alert-panel alert-side-panel" aria-label="${esc(t('alerts.comments.title'))}">${head(t('alerts.comments.title'),'comments')}<div class="alert-side-body"><div class="comments-tabs" role="group" aria-label="${esc(t('alerts.comments.filter'))}"><button type="button" class="${tab==='open'?'active':''}" data-a="alertCommentTab" data-value="open" aria-pressed="${tab==='open'}">${esc(t('alerts.comments.open'))}</button><button type="button" class="${tab==='resolved'?'active':''}" data-a="alertCommentTab" data-value="resolved" aria-pressed="${tab==='resolved'}">${esc(t('alerts.comments.resolved'))}</button></div>${composer}<div class="editor-comments">${list}</div>${c.error&&c.status!=='error'?`<p class="alert-error" role="alert">${esc(c.error)}</p>`:''}</div></aside>`;
}
