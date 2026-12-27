import {resources} from './resources.js';
import {collabApi} from './collab-api.js';
import {authoring} from './authoring.js';
import {locate,anchorOf,cellAnchor} from '../core/comment-anchor.js';
import {phrase, t} from '../core/i18n.js';

// Editor's Schedule link, comments and text. Nothing lives in the browser: Share opens server permissions (actions/permissions.js),
// comments are from the server (collab-api) and each calendar is a job (services/query-schedules.js). R3G: no person fixed in the code.
export const SCHEDULE_UNITS=['Minute','Hour','Day','Week','Month'];
export const SCHEDULE_WEEKDAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export const SCHEDULE_TIMEZONES=[['America/Sao_Paulo','-03:00'],['UTC','+00:00'],['America/New_York','-05:00'],['America/Los_Angeles','-08:00'],['Europe/London','+00:00'],['Europe/Berlin','+01:00'],['Asia/Kolkata','+05:30'],['Asia/Tokyo','+09:00']];
export const NOTIFICATION_EVENTS=['On start','On success','On failure'];
const MAX_COMMENT=2000;
const fail=message=>{throw new Error(message);};
const text=(value,label,max)=>{const clean=String(value??'').trim();if(!clean)fail(phrase`Enter ${label}`);if(clean.length>max)fail(phrase`${label[0].toUpperCase()+label.slice(1)} is too long`);return clean;};

// Copy link: the address of the item in the editor.
export const shareGrants={
 link(id){if(!resources.get(id))fail(phrase('This resource is unavailable. Existing data was preserved.'));return `${globalThis.location?.origin??''}/#/editor?id=${encodeURIComponent(id)}`;}
};

// Texts of the Schedule dialog (the cron shown and the summary of a row); the schedules themselves are jobs of the server.
export const scheduleText={
 zone(item){const entry=SCHEDULE_TIMEZONES.find(([name])=>name===item.timezone)||SCHEDULE_TIMEZONES[0],sign=entry[1][0],[h,m]=entry[1].slice(1).split(':');return `UTC${sign}${Number(h)}${m==='00'?'':':'+m}`;},
 cron(item){const [h,m]=String(item.time||'09:00').split(':').map(Number),unit=item.cronUnit||'Day';return unit==='Minute'?'0 * * * * ?':unit==='Hour'?`0 ${m} * * * ?`:unit==='Week'?`0 ${m} ${h} ? * ${SCHEDULE_WEEKDAYS.indexOf(item.weekday||'Monday')+1}`:unit==='Month'?`0 ${m} ${h} ${item.monthDay||1} * ?`:`0 ${m} ${h} * * ?`;},
 summary(item){if(item.mode==='cron'){const unit=item.cronUnit||'Day',zone=` (${this.zone(item)})`;return unit==='Minute'?phrase('Every minute')+zone:unit==='Hour'?phrase`At ${String(item.time).slice(3)} minutes past the hour${zone}`:unit==='Week'?phrase`At ${item.time}, only on ${phrase(item.weekday)}${zone}`:unit==='Month'?phrase`At ${item.time}, on day ${item.monthDay} of the month${zone}`:phrase`At ${item.time}${zone}`;}return phrase`Every ${item.every>1?item.every+' ':''}${phrase(item.unit.toLowerCase())}${item.every>1?'s':''}`;}
};

// ---- Comments: the server keeps them for saved queries and notebooks (R3G: nothing is kept in the browser) ----
// The panel reads synchronously from a cache; refresh() fills it from the server and tells the subscribers.
const cache=new Map(),subscribers=new Set(),settled=new Set(),loading=new Map();
const target=id=>{const remote=resources.get(id)?.remote;if(remote?.fileId)return {kind:'file',id:remote.fileId,version:remote.revision};if(remote?.notebookId)return {kind:'notebook',id:remote.notebookId,version:remote.version};if(remote?.queryId&&remote.version)return {kind:'query',id:remote.queryId,version:remote.version};return null;};
const cellsOf=id=>{try{return authoring.cells(id);}catch{return [];}};
const notify=id=>{for(const fn of subscribers)try{fn(id);}catch{}};
// A thread whose text or cell is gone is shown as resolved ("Original content deleted").
const decorate=(id,thread)=>{
 // An edition of the file does not resolve human revision or transfer annotation to the new text.
 if(thread.kind==='file' && (authoring.get(id)?.dirty || thread.anchor?.version!==target(id)?.version || locate(id,thread,cellsOf(id)).state==='gone'))
  return {...thread,place:{state:'none'},orphan:false};
 const place=locate(id,thread,cellsOf(id)),gone=place.state==='gone';return {...thread,place,orphan:gone,resolved:thread.resolved||gone};};
const view=id=>(cache.get(id)||[]).map(thread=>decorate(id,thread));
export const notebookComments={
 remote:id=>Boolean(target(id)),
 // Comments need a saved query or a notebook of the server (a notebook exists on the server from the start).
 canComment:id=>Boolean(target(id)),
 subscribe(fn){subscribers.add(fn);return ()=>subscribers.delete(fn);},
 threads:id=>view(id),
 list(id,{resolved=false}={}){return view(id).filter(thread=>Boolean(thread.resolved)===resolved);},
 counts(id){const all=view(id);return {open:all.filter(thread=>!thread.resolved).length,resolved:all.filter(thread=>thread.resolved).length};},
 async refresh(id){
  const to=target(id);if(!to)return;
  if(loading.has(id))return loading.get(id);
  const atStart=cache.get(id);
  const run=collabApi.threads(to.kind,to.id).then(items=>{if(cache.get(id)===atStart)cache.set(id,items);}).finally(()=>loading.delete(id));
  loading.set(id,run);await run;notebookComments.reconcile(id);notify(id);
 },
 // Sends to the server the threads that lost their text, once each.
 reconcile(id){
  const to=target(id);if(!to||!cellsOf(id).length)return;
  if(to.kind==='file')return;
  for(const thread of view(id)){
   if(!thread.orphan||thread.serverState!=='open'||settled.has(thread.id))continue;
   settled.add(thread.id);
   collabApi.setResolved(to.kind,to.id,thread.id,true).then(done=>{if(done)cache.set(id,(cache.get(id)||[]).map(value=>value.id===done.id?done:value));notify(id);}).catch(()=>settled.delete(thread.id));
  }
 },
 touch(id){if(target(id)){notebookComments.reconcile(id);notify(id);}},
 forget(id){cache.delete(id);},
 anchorFor:(id,cellId,range)=>{const to=target(id),cell=cellsOf(id).find(value=>value.id===cellId);return range&&cell?anchorOf(cellId,String(cell.content||''),range.start,range.end,to?.version):cellAnchor(cellId,to?.version);},
 async add(id,{text:value,cell=null,anchor=null}){
  const to=target(id);if(!to)fail(t('editor.commentUnsaved'));
  const body=text(value,'a comment',MAX_COMMENT),chosen=anchor||(cell?notebookComments.anchorFor(id,cell,null):null);
  if(to.kind==='file' && (authoring.get(id)?.dirty || authoring.get(id)?.conflict || chosen?.version!==to.version))
   fail(phrase('Save the file and start a new comment on the current version.'));
  if(!chosen)fail(phrase('Choose a cell or select some text to comment on'));
  const made=await collabApi.create(to.kind,to.id,chosen,body);cache.set(id,[...(cache.get(id)||[]),made]);notify(id);return made;
 },
 async reply(id,threadId,value){
  const to=target(id);if(!to)fail(t('editor.commentUnsaved'));
  const done=await collabApi.reply(to.kind,to.id,threadId,text(value,'a reply',MAX_COMMENT));cache.set(id,(cache.get(id)||[]).map(thread=>thread.id===done.id?done:thread));
  // A reply to an orphaned thread cannot bring it back: it keeps its place in Resolved.
  settled.delete(threadId);notify(id);
 },
 async edit(id,threadId,value,replyId=null){
  const to=target(id);if(!to)fail(t('editor.commentUnsaved'));
  const thread=(cache.get(id)||[]).find(entry=>entry.id===threadId);if(!thread)fail(phrase('This comment no longer exists'));
  const done=await collabApi.edit(to.kind,to.id,threadId,replyId||thread.commentId,text(value,'a comment',MAX_COMMENT));cache.set(id,(cache.get(id)||[]).map(entry=>entry.id===done.id?done:entry));notify(id);
 },
 async setResolved(id,threadId,resolved){
  const to=target(id);if(!to)fail(t('editor.commentUnsaved'));
  const done=await collabApi.setResolved(to.kind,to.id,threadId,resolved);cache.set(id,(cache.get(id)||[]).map(entry=>entry.id===done.id?done:entry));notify(id);
 },
 async remove(id,threadId,replyId=null){
  const to=target(id);if(!to)fail(t('editor.commentUnsaved'));
  const thread=(cache.get(id)||[]).find(entry=>entry.id===threadId);if(!thread)fail(phrase('This comment no longer exists'));
  const done=await collabApi.remove(to.kind,to.id,threadId,replyId||thread.commentId);
  cache.set(id,(cache.get(id)||[]).flatMap(entry=>entry.id!==threadId?[entry]:done?[done]:[]));notify(id);
 }
};
