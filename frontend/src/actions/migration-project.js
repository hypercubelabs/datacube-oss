import {S} from '../core/store.js';
import {sessionInfo} from '../core/session-info.js';
import {t} from '../core/i18n.js';
import {migrationApi} from '../services/migration-api.js';
import {activityApi} from '../services/activity-api.js';
import {workspaceApi} from '../services/workspace-api.js';
import {render} from '../shell/render.js';

let controller,timer,pendingCreate;
const scope=()=>{const x=sessionInfo.get();return JSON.stringify([x.tenantId,x.workspaceId,x.subjectId,x.groups]);};
const active=u=>S.ui.route==='migration-project'&&S.ui.migrationProject===u&&u.scope===scope()&&!u.signal.aborted;
const paint=u=>{if(active(u))render();};
const config=x=>({name:x.name,parentId:x.parentId,sourceDialect:x.sourceDialect,targetFramework:x.targetFramework});
const problem=e=>e?.status===409?t('migration.conflict'):t('migration.unavailable');
async function expandFolder(u,parentId){
 const rows=(await workspaceApi.list(parentId,u.signal)).filter(x=>x.kind==='folder'&&x.canCreate);
 if(active(u))u.folders=[...new Map([...u.folders,...rows].map(f=>[f.id,f])).values()];
}
export function cancelMigrationProject(){controller?.abort();clearTimeout(timer);S.ui.migrationProject=null;}
function install(u,project){
 u.project=project;u.draft=config(project);u.baseline=project.revision;
}
async function refresh(u){
 const version=u.refreshSeq=(u.refreshSeq||0)+1;
 const row=await migrationApi.get(u.project.id,!!u.project.deletedAt,u.signal);
 if(!active(u)||version!==u.refreshSeq)return;
 u.project=row;
 if(u.report&&row.analyses.some(a=>a.id===u.report.id&&a.state!==u.report.state)){
  const report=await migrationApi.report(row.id,u.report.id,u.signal);
  if(active(u)&&version===u.refreshSeq)u.report=report;
 }
}
function poll(u){
 clearTimeout(timer);
 if(!active(u)||u.busy||!u.project?.analyses?.some(a=>a.state==='queued'||a.state==='running'))return;
 timer=setTimeout(async()=>{if(!active(u)||u.busy)return;try{await refresh(u);paint(u);poll(u);}catch(error){u.error=problem(error);paint(u);}},1200);
}
export async function loadMigrationProject(){
 cancelMigrationProject();controller=new AbortController();
 const params=S.ui.params||{},u={status:'loading',signal:controller.signal,scope:scope(),folders:[],items:[],report:null};
 const name=pendingCreate?.scope===u.scope?pendingCreate.name:'';
 pendingCreate=undefined;
 S.ui.migrationProject=u;paint(u);
 try{
  const roots=await workspaceApi.roots(u.signal);
  const id=params.project,project=id?await migrationApi.get(id,params.trash==='1',u.signal):null;
  const parents=[roots.home,roots.shared].filter(Boolean);
  const lists=await Promise.all(parents.map(async f=>[f,...(await workspaceApi.list(f.id,u.signal)).filter(x=>x.kind==='folder'&&x.canCreate)]));
  u.folders=[...new Map(lists.flat().map(f=>[f.id,f])).values()];
  const wanted=project?.parentId||params.folder;
  if(wanted&&!u.folders.some(f=>f.id===wanted))u.folders.push(await workspaceApi.get(wanted,u.signal));
  if(wanted)await expandFolder(u,wanted);
  if(!active(u))return;
  if(project){install(u,project);poll(u);if(!project.deletedAt)void activityApi.record('migration-project',project.id);}
  else{
   const parentId=wanted||roots.home?.id||roots.shared?.id;
   if(!parentId)throw new Error('no folder');
   u.draft={name,parentId,sourceDialect:'T-SQL',targetFramework:'SQL'};
   u.items=await migrationApi.list(parentId,u.signal);
  }
  u.status='ready';
 }catch(error){if(active(u)){u.status='error';u.error=problem(error);}}
 paint(u);
}
async function action(fn){
 const u=S.ui.migrationProject;
 if(!u||u.status!=='ready'||!active(u)||u.busy)return;
 u.busy=true;u.error=null;u.refreshSeq=(u.refreshSeq||0)+1;paint(u);
 try{await fn(u);}catch(error){u.error=problem(error);}
 finally{u.busy=false;paint(u);poll(u);}
}
export const MGA={
 mgOpen(){
  pendingCreate={name:S.ui.overlay?.name||'',scope:scope()};
  S.ui.overlay=null;
  if(location.hash==='#/migration-project?new=1')void loadMigrationProject();
  else location.hash='#/migration-project?new=1';
 },
 mgRetry:loadMigrationProject,
 mgSave:()=>action(async u=>{
  const body=config(u.draft);const p=u.project?await migrationApi.edit(u.project.id,body,u.baseline):await migrationApi.create(body);
  if(!active(u))return;
  if(!u.project){location.hash='#/migration-project?project='+encodeURIComponent(p.id);return;}
  install(u,{...u.project,...p});
 }),
 mgAnalyze:el=>action(async u=>{
  const r=await migrationApi.submit(u.project.id,{sourceId:el.dataset.id,convert:el.dataset.convert==='1'},u.baseline);
  if(!active(u))return;
  u.report=r;await refresh(u);
 }),
 mgReport:el=>action(async u=>{u.report=await migrationApi.report(u.project.id,el.dataset.id,u.signal);}),
 mgTrash:()=>action(async u=>{
  const p=await migrationApi.transition(u.project.id,'trash',u.baseline);
  if(active(u))location.hash='#/migration-project?project='+encodeURIComponent(p.id)+'&trash=1';
 }),
 mgRestore:()=>action(async u=>{
  const p=await migrationApi.transition(u.project.id,'restore',u.baseline);
  if(active(u))location.hash='#/migration-project?project='+encodeURIComponent(p.id);
 }),
 mgDownload:()=>action(async u=>{
  const text=u.report?.result?.notebook||u.report?.result?.sql;if(!text)return;
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=u.report.result.notebook?'migration-notebook.sql':'migration.sql';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }),
};
export const MGI={
 mgField(el){
  const u=S.ui.migrationProject;
  if(!u||!active(u)||u.busy||!Object.hasOwn(u.draft||{},el.dataset.field))return;
  u.draft[el.dataset.field]=el.value;
  if(el.dataset.field==='parentId'){
   const selected=el.value;
   void action(async value=>{
    await expandFolder(value,selected);
    if(!value.project)value.items=await migrationApi.list(selected,value.signal);
   });
  }
 },
 mgUpload(el){
  const file=el.files?.[0];if(!file)return;
  void action(async u=>{
   if(file.size>262144)throw new Error('file limit');
   const sql=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
   if(!active(u))return;
   await migrationApi.upload(u.project.id,{name:file.name,sql},u.baseline);await refresh(u);
  });
 },
};
