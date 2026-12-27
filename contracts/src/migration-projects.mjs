import {arr,bool,digest,en,id,int,nullable,obj,ref,str,time} from './common.mjs';
const dialect=en('T-SQL','Snowflake','Redshift','Oracle','BigQuery','Teradata','PostgreSQL','MySQL');
const target=en('SQL','Notebooks');
const input={name:str(128),parentId:id,sourceDialect:dialect,targetFramework:target};
const metadata={id,...input,revision:int(1),createdAt:time,updatedAt:time,deletedAt:nullable(time)};
const source={id,name:str(200),digest,createdAt:time};
const summary={id,sourceId:id,sourceDialect:dialect,targetFramework:target,convert:bool,state:en('queued','running','succeeded','failed'),createdAt:time,completedAt:nullable(time)};
const result={oneOf:[
 obj({error:en('project_deleted','worker_unavailable','invalid_sql','timeout','oom','cpu','output_limit','user_error')}),
 obj({
  statements:arr(obj({index:int(1),kind:str(100),tables:arr(str(262144))}),0,1000),
  issues:arr(obj({code:en('parse_error','unsupported_statement','unsupported_conversion','output_limit'),line:nullable(int(1)),column:nullable(int(1)),statement:int(1)},['line','column','statement']),0,1000),
  sql:nullable(str(524288)),notebook:str(524320),
 },['notebook']),
]};
export const migrationProjects={
 SqlMigrationProjectRequest:obj(input),
 SqlMigrationProject:obj(metadata),
 SqlMigrationProjectPage:obj({items:arr(ref('SqlMigrationProject'),0,50),next:nullable(id)}),
 SqlMigrationProjectDetail:obj({...metadata,sources:arr(ref('SqlMigrationSource'),0,100),analyses:arr(ref('SqlMigrationAnalysis'),0,100)}),
 SqlMigrationSource:obj(source),
 SqlMigrationUpload:obj({name:str(200),sql:str(262144)}),
 SqlMigrationAnalyze:obj({sourceId:id,convert:bool}),
 SqlMigrationAnalysis:obj(summary),
 SqlMigrationReport:obj({...summary,result:nullable(result)}),
};
const createdAt='2026-11-02T12:00:00.000Z';
const config={name:'Pedidos',parentId:'folder-home',sourceDialect:'T-SQL',targetFramework:'SQL'};
const project={id:'project-one',...config,revision:1,createdAt,updatedAt:createdAt,deletedAt:null};
const file={id:'source-one',name:'orders.sql',digest:'sha256:'+'a'.repeat(64),createdAt};
const job={id:'analysis-one',sourceId:file.id,sourceDialect:config.sourceDialect,targetFramework:config.targetFramework,convert:true,state:'queued',createdAt,completedAt:null};
export const migrationProjectExamples={
 SqlMigrationProjectRequest:config,SqlMigrationProject:project,SqlMigrationProjectPage:{items:[project],next:null},
 SqlMigrationProjectDetail:{...project,sources:[file],analyses:[job]},SqlMigrationSource:file,
 SqlMigrationUpload:{name:file.name,sql:'SELECT TOP 5 id FROM dbo.orders'},SqlMigrationAnalyze:{sourceId:file.id,convert:true},
 SqlMigrationAnalysis:job,SqlMigrationReport:{...job,result:null},
};
export const migrationProjectRejected=[
 {schema:'SqlMigrationProjectRequest',name:'dialeto-sem-suporte',data:{...config,sourceDialect:'Unknown'}},
 {schema:'SqlMigrationProject',name:'revisao-invalida',data:{...project,revision:0}},
 {schema:'SqlMigrationProjectPage',name:'cursor-invalido',data:{items:[project],next:0}},
 {schema:'SqlMigrationProjectDetail',name:'sem-fontes',data:{...project,analyses:[job]}},
 {schema:'SqlMigrationSource',name:'sem-conteudo-embutido',data:{...file,sql:'SELECT 1'}},
 {schema:'SqlMigrationUpload',name:'upload-vazio',data:{name:file.name,sql:''}},
 {schema:'SqlMigrationAnalyze',name:'modo-nao-booleano',data:{sourceId:file.id,convert:'yes'}},
 {schema:'SqlMigrationAnalysis',name:'estado-invalido',data:{...job,state:'simulated'}},
 {schema:'SqlMigrationReport',name:'sem-resultado',data:job},
];
const root='/v1/migration-projects',item=root+'/{id}';
export const migrationProjectEndpoints=[
 ['get',root,'dados','SqlMigrationProjectPage'],
 ['post',root,'dados','SqlMigrationProject','SqlMigrationProjectRequest'],
 ['get',item,'dados','SqlMigrationProjectDetail'],
 ['put',item,'dados','SqlMigrationProject','SqlMigrationProjectRequest'],
 ['post',item+'/trash','dados','SqlMigrationProject'],
 ['post',item+'/restore','dados','SqlMigrationProject'],
 ['post',item+'/sources','dados','SqlMigrationSource','SqlMigrationUpload'],
 ['post',item+'/analyses','dados','SqlMigrationReport','SqlMigrationAnalyze'],
 ['get',item+'/analyses/{analysisId}','dados','SqlMigrationReport'],
];
export function migrationProjectPaths(paths){
 for(const [method,path,,output] of migrationProjectEndpoints){
  const op=paths[path][method];op['x-implementation-status']='implemented';
  op.description='Private project of the owner in real workspace folder. The parser does not execute the submitted SQL.';
  if(method==='get'&&path===root)op.parameters.push({name:'parentId',in:'query',required:true,schema:id},{name:'after',in:'query',schema:id});
  if(method==='get'&&path===item)op.parameters.push({name:'trash',in:'query',schema:{type:'boolean',default:false}});
  if(method!=='get'&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
  if(method!=='get'&&path!==root&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
  const status=method==='post'&&path.endsWith('/analyses')?'202':method==='post'&&(path===root||path.endsWith('/sources'))?'201':'200';
  delete op.responses[Object.keys(op.responses).find(s=>s.startsWith('2'))];
  const etag=output==='SqlMigrationProject'||output==='SqlMigrationProjectDetail';
  op.responses[status]={description:'Estado autorizado persistido.',...(etag?{headers:{ETag:{schema:{type:'string'}}}}:{}),content:{'application/json':{schema:{$ref:`./datacube.schema.json#/$defs/${output}`}}}};
  if(status==='202'){
   op.responses[status].headers={Location:{schema:{type:'string'}}};
   op.responses[status].links={status:{operationId:paths[item+'/analyses/{analysisId}'].get.operationId,parameters:{id:'$request.path.id',analysisId:'$response.body#/id'}}};
  }
 }
}
