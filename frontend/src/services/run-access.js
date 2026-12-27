import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import {WORKSPACE_ROOTS} from './workspace-structure.js';
const JOB_TYPES=new Set(['Job','ETL pipeline','ETL Pipeline','Pipeline','Ingestion pipeline']),ROOT_IDS=new Set(WORKSPACE_ROOTS.map(r=>r.id));
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
function denied(code){const e=new Error(phrase('Run access is unavailable'));e.code=code;throw e;}
function flags(v,scope='record'){
 if(!plain(v))throw Error('Unsupported '+scope+' access data');
 for(const k of ['private','hidden','accessible','canView','canMonitor','canRun','canEdit','readOnly','readonly','protected'])if(Object.hasOwn(v,k)&&typeof v[k]!=='boolean')throw Error('Unsupported '+scope+' access field: '+k);
 const p=v.permissions;
 // Workspace/Editor already store display grants as arrays. They do not grant capabilities here.
 if(p!==undefined&&!plain(p)&&!Array.isArray(p))throw Error('Unsupported '+scope+' permissions format');
 if(Array.isArray(p)&&p.some(g=>!plain(g)||Object.entries(g).some(([k,value])=>['name','principal','level','permission','kind'].includes(k)&&typeof value!=='string')))throw Error('Unsupported '+scope+' permissions format');
 if(plain(p))for(const k of ['canView','canMonitor','canRun','canEdit'])if(Object.hasOwn(p,k)&&typeof p[k]!=='boolean')throw Error('Unsupported '+scope+' permission field: '+k);
 if(v.visibility!==undefined&&(typeof v.visibility!=='string'||!['public','private','hidden','restricted'].includes(v.visibility.trim().toLowerCase())))throw Error('Unsupported '+scope+' visibility format');
 return {hidden:v.private===true||v.hidden===true||v.accessible===false||v.canView===false||p?.canView===false||['private','hidden','restricted'].includes(v.visibility?.trim().toLowerCase()),monitor:v.canMonitor!==false&&p?.canMonitor!==false,run:v.canRun!==false&&p?.canRun!==false,edit:v.canEdit!==false&&p?.canEdit!==false&&!v.readOnly&&!v.readonly&&v.state!=='Read-only'&&!(v.protected&&!ROOT_IDS.has(v.id))};
}
function index(data){
 if(store.error())throw store.error();if(!plain(data)||!Array.isArray(data.resources)||!Array.isArray(data.runs))throw Error(phrase('Unsupported run data'));
 const result=new Map();for(const row of data.resources){if(!plain(row)||typeof row.id!=='string'||!row.id)throw Error(phrase('Run asset identity is unavailable'));if(result.has(row.id))throw Error(phrase('Run asset identity is ambiguous'));result.set(row.id,row);}for(const root of WORKSPACE_ROOTS)if(!result.has(root.id))result.set(root.id,root);return result;
}
function own(v){if(v.local===false)denied('RUN_FOREIGN');for(const k of ['owner','creator','createdBy'])if(v[k]!==undefined&&v[k]!==OWNER&&v[k]!=='Local guest'&&!ROOT_IDS.has(v.id))denied('RUN_FOREIGN');}
const metadata=()=>({asset:null,metadataOnly:true,capabilities:{canCancel:false,canRetry:false}});
export function runAssetAccess(data,id,{write=false,types=JOB_TYPES,operation='retry'}={}){
 const assets=index(data),root=flags(data,'workspace'),prefs=flags(data.preferences??{},'preferences');
 if(root.hidden||prefs.hidden||!root.monitor||!prefs.monitor)denied('RUN_PRIVATE');
 const asset=assets.get(id);if(!asset){if(write)denied('RUN_ORPHAN');return metadata();}
 let current=asset,seen=new Set(),terminal=false,canRun=root.run&&prefs.run,canEdit=root.edit&&prefs.edit;
 while(current){if(seen.has(current.id)){terminal=true;break;}seen.add(current.id);own(current);const f=flags(current,'asset or ancestor');if(f.hidden||!f.monitor)denied('RUN_PRIVATE');canRun&&=f.run;canEdit&&=f.edit;if(current.deletedAt)terminal=true;if(current.id==='Workspace'){if(current.type!=='Folder')terminal=true;break;}if(typeof current.folder!=='string'||!current.folder){terminal=true;break;}const parent=assets.get(current.folder);if(!parent){terminal=true;break;}if(parent.type!=='Folder')terminal=true;current=parent;}
 if(!types.has(asset.type))denied('RUN_UNSUPPORTED');
 if(terminal){if(write)denied('RUN_ORPHAN');return metadata();}
 const capabilities={canCancel:canEdit&&(operation==='cancel'||canRun),canRetry:canRun&&canEdit};if(write&&!(operation==='cancel'?capabilities.canCancel:capabilities.canRetry))throw Error(phrase('This local run is read-only'));return {asset,metadataOnly:false,capabilities};
}
export function runAccess(data,run,{write=false,operation='retry'}={}){
 if(!plain(run)||typeof run.id!=='string'||!run.id||typeof run.startedAt!=='string'||!Number.isFinite(Date.parse(run.startedAt))||run.local!==true)denied('RUN_UNSUPPORTED');
 if(!Array.isArray(data.runs))throw Error(phrase('Unsupported run data'));if(data.runs.filter(row=>row?.id===run.id).length>1)throw Error(phrase('Run identity is ambiguous'));
 own(run);if(run.runAs!==undefined&&run.runAs!==OWNER&&run.runAs!=='Local guest')denied('RUN_FOREIGN');const f=flags(run,'run');if(f.hidden||!f.monitor)denied('RUN_PRIVATE');
 const a=runAssetAccess(data,run.resourceId,{write,operation});if(a.metadataOnly){if(run.owner!==OWNER||run.simulation!=='job-detail-v1')denied('RUN_UNSUPPORTED');return a;}
 a.capabilities.canCancel&&=f.edit&&(operation==='cancel'||f.run);a.capabilities.canRetry&&=f.run&&f.edit;if(write&&!(operation==='cancel'?a.capabilities.canCancel:a.capabilities.canRetry))throw Error(phrase('This local run is read-only'));return a;
}
export function validateRunTasks(data,asset){
 if(asset?.type!=='Job'||!Array.isArray(asset.tasks)||!asset.tasks.length)throw Error('Add a valid local Notebook task before simulating a run');
 const assets=index(data),notes=[];
 for(const r of data.resources){if(r.type!=='Notebook')continue;try{const a=runAssetAccess(data,r.id,{write:true,types:new Set(['Notebook'])});if(a.metadataOnly)continue;const parts=[r.name];let parent=r.folder;while(parent&&!['Home','Workspace'].includes(parent)){const p=assets.get(parent);parts.unshift(p.name);parent=p.folder;}parts.unshift(parent||'Home');notes.push({id:r.id,name:r.name,path:'/'+parts.join('/')});}catch{/* Inaccessible notebooks are not candidates. */}}
 for(const task of asset.tasks){if(!plain(task)||(task.taskType||task.type)!=='Notebook'||(task.source||'Workspace')!=='Workspace')throw Error('Only local Notebook tasks can be simulated');const matches=notes.filter(n=>[n.id,n.name,n.path].includes(task.path));if(matches.length!==1||task.notebookId&&task.notebookId!==matches[0].id)throw Error('The local Notebook task is unavailable or ambiguous');}
 return true;
}
