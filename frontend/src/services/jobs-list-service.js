import {phrase} from '../core/i18n.js';
import {jobsApi} from './jobs-api.js';
import {ingestionApi} from './ingestion-api.js';
import {activityApi,favoriteKey} from './activity-api.js';
import {sessionInfo} from '../core/session-info.js';
import {declarativePipelines} from './declarative-pipelines.js';
import {personLabel,loadPeople} from './people.js';

// Jobs & pipelines list: the real Jobs API plus the ETL pipelines of /v1/declarative-pipelines; favorites come from /v1/favorites (kind job).
// E6-09: Ingestion connectors (/v1/connectors, the same list of "Manage ingestion connectors") enter as "Ingestion pipeline", as in
// the reference; Pipelines filter includes them. Up to 20 pages of 50; the connector has no owner or schedule in the contract.
const connectorRows=async signal=>{const items=[];let cursor;for(let n=0;n<20;n++){signal?.throwIfAborted();const page=await ingestionApi.connectors(cursor);items.push(...page.items.filter(c=>!c.archived));if(!page.nextCursor)break;cursor=page.nextCursor;}return items.map(c=>({id:c.ref.id,name:c.name||c.ref.id,type:'Ingestion pipeline',typeLabel:'Ingestion pipeline',owner:'',ownerId:'',tags:[],runAs:'—',trigger:phrase('Manual'),triggerDetails:'',tasksCount:0,favorite:false,canStart:['database','odata','file'].includes(c.adapter),recentRunsLabel:'—'}));};
let knownJobs=[];
export const jobsListService={
 async list(filters={}){
  const me=sessionInfo.get(),query=String(filters.query||'').trim().toLowerCase(),runAs=Array.isArray(filters.runAs)?filters.runAs:[],wantTags=Array.isArray(filters.tags)?filters.tags:[];
  const [jobs,pipelines,favorites,connectors]=await Promise.all([filters.assetType==='pipelines'?[]:jobsApi.list({signal:filters.signal}),filters.assetType==='jobs'?[]:declarativePipelines.list(filters.signal).catch(error=>{if(error?.name==='AbortError')throw error;return [];}),activityApi.favoriteKeys(filters.signal).catch(error=>{if(error?.name==='AbortError')throw error;return new Set();}),filters.assetType==='jobs'?[]:connectorRows(filters.signal).catch(error=>{if(error?.name==='AbortError')throw error;return [];})]);
  await loadPeople(filters.signal);
  const rows=[...jobs.map(job=>({id:job.id,name:job.name,type:'Job',typeLabel:'Job',owner:job.owner,ownerId:job.ownerId,tags:job.tags||[],runAs:job.config?.runAs?personLabel(job.config.runAs):job.owner,trigger:job.scheduleState==='active'?phrase('Scheduled'):job.scheduleState==='paused'?phrase('Paused'):phrase('Manual'),triggerDetails:job.schedule?.cron?job.schedule.cron+' ('+(job.schedule.timezone||'UTC')+')':'',tasksCount:Array.isArray(job.tasks)?job.tasks.length:0,favorite:favorites.has(favoriteKey('job',job.id)),recentRunsLabel:'—'})),
   ...pipelines.map(item=>({id:item.id,name:item.definition.name,type:'ETL pipeline',typeLabel:'ETL pipeline',owner:personLabel(item.createdBy),ownerId:item.createdBy,tags:[],runAs:personLabel(item.createdBy),trigger:phrase('Manual'),triggerDetails:'',tasksCount:0,favorite:favorites.has(favoriteKey('pipeline',item.id)),recentRunsLabel:'—'})),...connectors.map(item=>({...item,favorite:favorites.has(favoriteKey('connector',item.id))}))];
  knownJobs=rows;
  return rows.filter(item=>(!query||[item.name,item.id].some(v=>v.toLowerCase().includes(query)))&&(filters.access!=='owned_by_me'||item.ownerId===me.subjectId)&&(filters.access!=='only_favorites'||item.favorite)&&(!runAs.length||runAs.includes(item.runAs))&&(!wantTags.length||wantTags.every(tag=>item.tags.includes(tag))))
   .sort((a,b)=>a.name.localeCompare(b.name)*(filters.sortDirection==='descending'?-1:1));
 },
 // Tags come from the loaded jobs; Run as lists the signed-in person (the only run-as identity the server has) and keeps the reference group entries visible but off.
 options(field,{runs=false}={}){
  if(runs)return [];
  if(field==='tags')return [...new Set(knownJobs.flatMap(item=>item.tags).filter(tag=>typeof tag==='string'&&tag))].sort().map(tag=>({id:tag,label:tag}));
  if(field==='runAs'){const me=sessionInfo.get();return [{id:personLabel(me.subjectId),label:phrase('Me (')+me.email+')'},...[phrase('Admins'),phrase('All account users'),phrase('All workspace users')].map(label=>({id:'group:'+label,label,disabled:true}))];}
  return [];
 },
};
