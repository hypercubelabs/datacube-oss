import {obj,arr,str,id,int,bool,ref,time,nullable,digest,en,literal} from './common.mjs';
import {modelSignature as signature} from './registered-models.mjs';
const text=max=>({...str(max),minLength:0});
const tags=arr(obj({key:str(250),value:text(8000)}),0,50);
const params=arr(obj({key:str(250),value:text(6000)}),0,50);
const metric=obj({key:str(250),value:{type:'number'},step:int(0,2147483647),observedAt:time});
const run={ref:ref('ResourceRef'),experiment:ref('ResourceRef'),name:str(128),description:text(4000),tags,state:en('RUNNING','FINISHED','FAILED','KILLED'),statusOrigin:en('reported','execution'),startedAt:time,endedAt:nullable(time),createdBy:id,createdAt:time,updatedAt:time,revision:int(1),execution:nullable(obj({ref:ref('ResourceRef'),state:str(64)})),canEdit:bool,deletedAt:nullable(time)};
const artifact={id,run:ref('ResourceRef'),label:text(128),state:en('available','unavailable'),description:text(1000),createdBy:id,createdAt:time,canRegister:bool,models:arr(ref('TrackingModelLink'),0,20)};
export const tracking={
 ForecastRequest:obj({name:str(128),dataset:id,timeColumn:str(128),targetColumn:str(128),seriesColumns:arr(str(128),0,3),frequency:en('hour','day','week'),horizon:int(1,365)}),
 ForecastResult:obj({series:arr(obj({
  identifiers:arr({anyOf:[{type:'null'},{type:'boolean'},str(256)]},0,3),
  model:en('last','drift','seasonal_last'),mae:{type:'number',minimum:0},validationPoints:int(1,24),
  forecasts:arr(obj({time,value:{type:'number'}}),1,365),
 }),1,25)}),
 ForecastRun:obj({id,name:str(128),experimentId:id,trackingRunId:id,execution:ref('ResourceRef'),state:str(64),result:nullable(ref('ForecastResult'))}),
 ForecastList:obj({items:arr(ref('ForecastRun'),0,20)}),
 TrackingExperiment:obj({ref:ref('ResourceRef'),name:str(128),description:text(4000),tags,home:ref('ResourceRef'),location:str(32768),ownerSubjectId:id,createdBy:id,createdAt:time,updatedAt:time,revision:int(1),canEdit:bool,deletedAt:nullable(time)}),
 TrackingExperimentPage:obj({items:arr(ref('TrackingExperiment'),0,100),nextCursor:nullable(str(2048)),canCreate:bool}),
 TrackingExperimentRequest:obj({name:str(128),parentId:id},['parentId']),
 TrackingExperimentCommand:{oneOf:[obj({op:literal('update'),name:str(128),description:text(4000),tags},['name','description','tags']),obj({op:en('trash','restore')})]},
 TrackingRun:obj(run),
 TrackingRunPage:obj({items:arr(ref('TrackingRun'),0,100),nextCursor:nullable(str(2048))}),
 TrackingRunRequest:obj({name:str(128),startedAt:time,execution:nullable(ref('ResourceRef'))},['startedAt','execution']),
 TrackingMetric:metric,
 TrackingMetricPage:obj({items:arr(metric,0,1000),nextCursor:nullable(str(2048))}),
 TrackingArtifactRequest:obj({label:str(128),source:ref('ResourceRef'),artifact:ref('ResourceRef'),description:text(4000),signature},['description','signature']),
 TrackingModelRequest:obj({artifactPath:str(128),portable:ref('PortableModelArtifact'),description:text(4000)},['description']),
 TrackingBatch:obj({params,metrics:arr(metric,0,200),tags,artifacts:arr(ref('TrackingArtifactRequest'),0,10),models:arr(ref('TrackingModelRequest'),0,5)},['params','metrics','tags','artifacts','models']),
 TrackingRunCommand:{oneOf:[obj({op:literal('update'),name:str(128),description:text(4000),tags},['name','description','tags']),obj({op:literal('finish'),state:en('FINISHED','FAILED','KILLED'),endedAt:time},['endedAt']),obj({op:en('trash','restore')})]},
 TrackingRunDetail:obj({run:ref('TrackingRun'),params,metrics:arr(metric,0,100),artifacts:arr(ref('TrackingArtifact'),0,50)}),
 TrackingArtifact:obj(artifact),
 TrackingArtifactDetail:obj({...artifact,description:text(4000),source:nullable(ref('ResourceRef')),artifact:nullable(ref('ResourceRef')),digest:nullable(digest),signature}),
 TrackingRegisterRequest:{oneOf:[obj({modelId:id,modelRevision:int(1)}),obj({create:ref('RegisteredModelRequest')})]},
 TrackingModelLink:obj({model:nullable(ref('ResourceRef')),version:nullable(ref('ResourceRef')),name:nullable(str(256)),createdAt:time}),
 TrackingExperimentModels:obj({items:arr(obj({run:ref('TrackingRun'),artifact:ref('TrackingArtifact'),model:ref('RegisteredModel'),version:ref('RegisteredModelVersionSummary')}),0,50),nextCursor:nullable(str(2048))}),
};
const root={tenantId:'tenant',workspaceId:'workspace',version:'r1'},at='2026-11-01T12:00:00Z',experimentRef={...root,kind:'ml-experiment',id:'experiment'},runRef={...root,kind:'tracking-run',id:'run'};
const experiment={ref:experimentRef,name:'Example humidity',description:'',tags:[],home:{...root,kind:'folder',id:'home'},location:'/Users/example',ownerSubjectId:'owner',createdBy:'owner',createdAt:at,updatedAt:at,revision:1,canEdit:true,deletedAt:null};
const runExample={ref:runRef,experiment:experimentRef,name:'Example run',description:'',tags:[],state:'RUNNING',statusOrigin:'reported',startedAt:at,endedAt:null,createdBy:'owner',createdAt:at,updatedAt:at,revision:1,execution:null,canEdit:true,deletedAt:null};
const point={key:'rmse',value:.42,step:0,observedAt:at};
const artifactExample={id:'artifact',run:runRef,label:'',state:'unavailable',description:'',createdBy:'owner',createdAt:at,canRegister:false,models:[]};
export const trackingExamples={
 ForecastRequest:{name:'Humidity',dataset:'dataset',timeColumn:'date',targetColumn:'humidity',seriesColumns:[],frequency:'day',horizon:1},
 ForecastResult:{series:[{identifiers:[],model:'drift',mae:0,validationPoints:4,forecasts:[{time:at,value:5}]}]},
 ForecastList:{items:[]},
 ForecastRun:{id:'forecast',name:'Humidity',experimentId:'experiment',trackingRunId:'tracking',execution:{...root,kind:'run',id:'run'},state:'queued',result:null},
 TrackingExperiment:experiment,TrackingExperimentPage:{items:[],nextCursor:null,canCreate:true},TrackingExperimentRequest:{name:'Humidity'},TrackingExperimentCommand:{op:'update',description:'Example'},TrackingRun:runExample,TrackingRunPage:{items:[],nextCursor:null},TrackingRunRequest:{name:'baseline'},TrackingMetric:point,TrackingMetricPage:{items:[point],nextCursor:null},TrackingArtifactRequest:{label:'model',source:{...root,kind:'version',id:'asset',version:'v1'},artifact:{...root,kind:'model',id:'asset',version:'1'}},TrackingBatch:{params:[{key:'depth',value:'4'}],metrics:[point]},TrackingModelRequest:{artifactPath:'model',portable:{format:'datacube-portable-model-v1',link:'linear',features:['temperature'],coefficients:[2],intercept:1},description:'Linear model'},TrackingRunCommand:{op:'finish',state:'FINISHED'},TrackingRunDetail:{run:runExample,params:[],metrics:[],artifacts:[]},TrackingArtifact:artifactExample,TrackingArtifactDetail:{...artifactExample,source:null,artifact:null,digest:null,signature:null},TrackingRegisterRequest:{modelId:'model',modelRevision:1},TrackingModelLink:{model:null,version:null,name:null,createdAt:at},TrackingExperimentModels:{items:[],nextCursor:null}};
export const trackingRejected=Object.entries(trackingExamples).map(([schema,data])=>({schema,name:'no-forged-identity',data:{...data,tenantId:'other'}}));
export const trackingEndpoints=[
 ['get','/v1/tracking/forecasts','tess','ForecastList'],
 ['post','/v1/tracking/forecasts','tess','ForecastRun','ForecastRequest'],
 ['get','/v1/tracking/forecasts/{id}','tess','ForecastRun'],
 ['get','/v1/tracking/experiments','tess','TrackingExperimentPage'],['post','/v1/tracking/experiments','tess','TrackingExperiment','TrackingExperimentRequest'],
 ['get','/v1/tracking/experiments/{id}','tess','TrackingExperiment'],['post','/v1/tracking/experiments/{id}/commands','tess','TrackingExperiment','TrackingExperimentCommand'],
 ['get','/v1/tracking/experiments/{id}/runs','tess','TrackingRunPage'],['post','/v1/tracking/experiments/{id}/runs','tess','TrackingRun','TrackingRunRequest'],
 ['get','/v1/tracking/experiments/{id}/models','tess','TrackingExperimentModels'],
 ['get','/v1/tracking/runs/{id}','tess','TrackingRunDetail'],['post','/v1/tracking/runs/{id}/commands','tess','TrackingRun','TrackingRunCommand'],
 ['post','/v1/tracking/runs/{id}/log','tess','TrackingRun','TrackingBatch'],['get','/v1/tracking/runs/{id}/metrics','tess','TrackingMetricPage'],
 ['get','/v1/tracking/runs/{id}/artifacts/{artifactId}','tess','TrackingArtifactDetail'],['post','/v1/tracking/runs/{id}/artifacts/{artifactId}/register','tess','RegisteredModelVersion','TrackingRegisterRequest'],
];
export function trackingOperation(method,path,op){
 if(path.startsWith('/v1/tracking/forecasts')){
  op['x-implementation-status']='implemented';
  op.description='Insulated training and forecast in authorized snapshot. Result confirmed by execution.';
  if(method==='post'){
   op.responses['202']={...op.responses['201'],
    headers:{Location:{schema:{type:'string'}}},
    links:{status:{operationId:'get__v1_tracking_forecasts_id_',parameters:{id:'$response.body#/id'}}},
   };
   delete op.responses['201'];
  }
  return;
 }
 if(!path.startsWith('/v1/tracking/'))return;op['x-implementation-status']='implemented';
 op.description='Tracking ML reported by authenticated producer; does not start training. ACL current experimento/pasta, run, linked execution and sources is revalidated even in replay. Params are textual and fixed; metrics store real points by key/step/timestamp; no partial change. Artefact signature is declared. Registration in Models composes the doors of the same owner in the same transaction.';
 if(method==='post'&&path==='/v1/tracking/experiments')op.description+='parentId chooses live, readable and saveable folder in workspace; omitted uses human Home. Service requires parentId. Replay rereads the currently authorized experiment without criar/mover again.';
 if(method==='get'&&(path.endsWith('/experiments')||path.endsWith('/runs')||path.endsWith('/models')||path.endsWith('/metrics'))){op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:path.endsWith('/metrics')?1000:path.endsWith('/models')?50:100,default:50}});}
 if(method==='get'&&(path.endsWith('/experiments')||path.endsWith('/runs')))op.parameters.push({name:'q',in:'query',schema:{type:'string',maxLength:1024}},{name:'trash',in:'query',schema:{type:'boolean',default:false}},{name:'sort',in:'query',schema:{enum:['name','modified'],default:'modified'}},...(path.endsWith('/experiments')?[{name:'mine',in:'query',schema:{type:'boolean',default:false}}]:[]));
 if(path.endsWith('/metrics'))op.parameters.push({name:'key',in:'query',required:true,schema:{type:'string',minLength:1,maxLength:250}});
 if(method==='post'&&!path.endsWith('/experiments')&&!path.endsWith('/runs')){op.parameters.push({$ref:'#/components/parameters/IfMatch'});op.responses['200']=op.responses['201'];delete op.responses['201'];}
 for(const response of Object.values(op.responses))if(response.content){response.description='Tracking authorized, no training or implicit compute.';delete response.headers;}
}
