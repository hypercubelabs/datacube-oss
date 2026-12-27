import {obj,arr,str,id,int,ref,time,bool,nullable} from './common.mjs';
// DAT-281 (VDP-03/04): Join, Combine and Code. Code text (SELECT) goes up to 8000 characters; Code columns are the columns that his Preview detected.
const codeColumn={type:'object',additionalProperties:false,required:['name','type'],properties:{name:{type:'string',maxLength:64},type:{type:'string',enum:['integer','decimal','double','boolean','string','date','timestamp','binary']},precision:{type:'integer',minimum:1,maximum:38},scale:{type:'integer',minimum:0,maximum:38},timezone:{type:'string',maxLength:64}}};
const config={type:'object',maxProperties:8,additionalProperties:{anyOf:[{type:'string',maxLength:8000},{type:'number'},{type:'boolean'},{type:'array',maxItems:64,items:{type:'string',maxLength:64}},{type:'array',maxItems:64,items:codeColumn}]}};
export const visualPrep={
 VisualPrepNode:obj({id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'},type:{type:'string',enum:['source','filter','select','rename','sort','limit','aggregate','output','join','combine','sql']},name:str(128),position:obj({x:{type:'number',minimum:0,maximum:100000},y:{type:'number',minimum:0,maximum:100000}}),config}),
 VisualPrepDocument:obj({nodes:arr(ref('VisualPrepNode'),0,40),edges:arr(obj({id,source:id,target:id}),0,64)}),
 VisualPrepRequest:obj({name:str(128),document:ref('VisualPrepDocument'),parentId:id},['parentId']),
 VisualPrepRecipe:obj({id,name:str(128),revision:int(1),version:str(32),document:ref('VisualPrepDocument'),updatedAt:time,owner:id,history:arr(obj({revision:int(1),at:time}),0,20),canEdit:{type:'boolean'},canRun:{type:'boolean'},folder:nullable(ref('ResourceRef')),location:nullable(str(32768))},['folder','location']),
 VisualPrepPage:obj({items:arr(ref('VisualPrepRecipe'),0,100),nextCursor:{anyOf:[id,{type:'null'}]},canCreate:{type:'boolean'}}),
 VisualPrepPreviewRequest:obj({document:ref('VisualPrepDocument'),nodeId:id}),
 VisualPrepPreview:obj({nodeId:id,run:ref('Run')}),
 VisualPrepCommand:obj({}),
 VisualPrepHistoryCommand:obj({archived:bool}),
 VisualPrepHistoryItem:obj({run:ref('Run'),version:str(32),at:time,archived:bool,historyRevision:int(1),canArchive:bool},['archived','historyRevision','canArchive']),
 VisualPrepHistory:obj({items:arr(ref('VisualPrepHistoryItem'),0,20),nextCursor:nullable(str(512))},['nextCursor']),
 // DAT-281 (VDP-01): Import file › As visual data prep. The .designer.ipynb file is the laptop Jupiter (nbformat 4) recorded by the Designer
 // of the reference product (one operator per cell, YAML header) or the old file of Datacube (graph metadata.datacube); the server reads the text of the
 // file and create the preparation by the same way as New. Up to 640 KB: the reference file brings the Python code generated from each operator.
 VisualPrepImportRequest:obj({fileName:{type:'string',pattern:'^[^/\\\\\u0000-\u001f]{1,240}\\.designer\\.ipynb$'},content:{type:'string',minLength:2,maxLength:655360},parentId:id},['parentId']),
 // R4D (VDP): Export records the same .designer.ipynb of the reference that Import reads: one code cell per operator, with the YAML header in triple
 // quotes (id, template, templateVersion, name, position, config, input) and the generated input mapping; methadata from the notebook the reference product.
 VisualPrepNotebook:obj({nbformat:{type:'integer',const:4},nbformat_minor:int(0),metadata:obj({'application/vnd.databricks.v1+notebook':obj({computePreferences:{type:'null'},dashboards:arr(obj({}),0,0),inputWidgetPreferences:{type:'null'},language:{type:'string',const:'python'},notebookMetadata:obj({}),notebookName:{type:'string',minLength:16,maxLength:143,pattern:'\\.designer\\.ipynb$'},widgets:obj({})}),language_info:obj({name:{type:'string',const:'python'}})}),cells:arr(obj({cell_type:{type:'string',const:'code'},execution_count:{type:'null'},metadata:obj({'application/vnd.databricks.v1+cell':obj({cellMetadata:obj({byteLimit:int(1),rowLimit:int(1)}),inputWidgets:obj({}),nuid:{type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$'},showTitle:bool,tableResultSettingsMap:obj({}),title:{type:'string',maxLength:0}})}),outputs:arr(obj({}),0,0),source:arr({type:'string',minLength:1,maxLength:20000},1,4000)}),0,40)}),
};
export const visualPrepEndpoints=[
 ['get','/v1/visual-preparations','transformacao','VisualPrepPage'],
 ['post','/v1/visual-preparations','transformacao','VisualPrepRecipe','VisualPrepRequest'],
 ['get','/v1/visual-preparations/{id}','transformacao','VisualPrepRecipe'],
 ['delete','/v1/visual-preparations/{id}','transformacao','WorkspaceEntry'],
 ['put','/v1/visual-preparations/{id}','transformacao','VisualPrepRecipe','VisualPrepRequest'],
 ['post','/v1/visual-preparations/{id}/preview','transformacao','Run','VisualPrepPreviewRequest'],
 ['post','/v1/visual-preparations/{id}/runs','transformacao','Run','VisualPrepCommand'],
 ['get','/v1/visual-preparations/{id}/runs','transformacao','VisualPrepHistory'],
 ['post','/v1/visual-preparations/{id}/runs/{runId}/lifecycle','transformacao','VisualPrepHistoryItem','VisualPrepHistoryCommand'],
 ['post','/v1/visual-preparations:import','transformacao','VisualPrepRecipe','VisualPrepImportRequest'],
 ['get','/v1/visual-preparations/{id}/export','transformacao','VisualPrepNotebook'],
];
const document={nodes:[],edges:[]},at='2026-11-01T00:00:00.000Z';
export const visualPrepExamples={VisualPrepNode:{id:'source',type:'source',name:'Source',position:{x:40,y:40},config:{sample:'workspace.default.orders'}},VisualPrepDocument:document,VisualPrepRequest:{name:'Example preparation',document},VisualPrepRecipe:{id:'recipe-1',name:'Example preparation',revision:2,version:'v1',document,updatedAt:at,owner:'ana',history:[],canEdit:true,canRun:true},VisualPrepPage:{items:[],nextCursor:null,canCreate:true},VisualPrepPreviewRequest:{document,nodeId:'source'},VisualPrepCommand:{},VisualPrepHistoryCommand:{archived:true},VisualPrepImportRequest:{fileName:'Example preparation.designer.ipynb',content:'{}'},VisualPrepNotebook:{cells:[{cell_type:'code',execution_count:null,metadata:{'application/vnd.databricks.v1+cell':{cellMetadata:{byteLimit:2048000,rowLimit:10000},inputWidgets:{},nuid:'90bdbbb9-dda0-454e-8f59-7a29a8be8191',showTitle:false,tableResultSettingsMap:{},title:''}},outputs:[],source:['"""\n','id: source\n','template: source\n','templateVersion: "2.0.0"\n','name: Source\n','position:\n','  x: 0\n','  y: 0\n','config:\n','  table_source:\n','    tableName: workspace.default.orders\n','input: []\n','"""\n','\n','# generated from the system']}],metadata:{'application/vnd.databricks.v1+notebook':{computePreferences:null,dashboards:[],inputWidgetPreferences:null,language:'python',notebookMetadata:{},notebookName:'Example preparation.designer.ipynb',widgets:{}},language_info:{name:'python'}},nbformat:4,nbformat_minor:0}};
export const visualPrepRejected=Object.entries(visualPrepExamples).map(([schema,data])=>({schema,name:`${schema}: fechado`,data:{...data,tenantId:'outro'}}));
export function visualPrepPaths(paths){
 for(const [method,path] of visualPrepEndpoints){
  const op=paths[path][method];op['x-implementation-status']='implemented';
  op.description='Visual recipe versioned in the catalog; identity solved on the server, CAS and idempotence. Preview uses DuckDB; Run publishes output per execution by dispatcher. Code operator accepts a single SELECT, which reads only its entries.';
  if(method==='post'&&path==='/v1/visual-preparations')op.description+='parentId chooses a live and saveable workspace folder; omitted, uses the person\'s own Home; service identities need to inform parentId. Unaccessed folder or other workspace responds404. Replay rereads the current authorized resource.';
  if(method==='put')op.description+='parentId is unique to creation: moving the preparation uses the canonical operation of Workspace, does not change the destination when saving the document.';
  if(method==='delete'||method==='put'||method==='post'&&path.endsWith('/runs'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
  if(method==='delete'){if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});op.responses['204'].description='Moved to Trash. Resource missing or already in the trash answer404.';}
  if(method==='put'&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
  if(method==='get'&&path.endsWith('/runs'))op.parameters.push({name:'archived',in:'query',schema:{type:'boolean',default:false}},{name:'cursor',in:'query',schema:str(512)});
  if(path.endsWith('/lifecycle')){if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});op.description='File or restore only History input; If-Match is historyRevision. Run, output and lineage remain. Current Owner/admin and terminal run.';}
  if(method==='get'&&path==='/v1/visual-preparations')op.parameters.push({name:'cursor',in:'query',schema:id});
  if(path.endsWith(':import')){if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});op.description='Reads a .designer.ipynb file (the one recorded by the Reference Designer or Export, translated operator to operator, or the old Datacube file with the metadata.datacube graph) and creates the preparation in the parentId folder, or the person\'s home when omitted; service identities need to inform parentId: same validation, owner and version 1. Busy name receives numerical suffix without overwriting; the same idempotent key returns the same preparation. Notebook that it is not either, or with operator that Datacube does not have (Python, preview, IA function, volume file), is 422 with motive. Code returns without detected columns: the screen rotates its Preview before opening.';}
  if(path.endsWith('/export')){op.description='The <name>.designer.ipynb file of the saved version, in the reference Designer format (one cell per operator; which has no template turns the SQL operator with the same result), with Content-Disposition attachment. Same GET reading of the preparation. Match by name after a Code without detected columns is 422: the file lists the columns of the entries.';op.responses['200'].headers={'Content-Disposition':{description:'attachment with the filename.',schema:{type:'string'}}};}
  if(method==='post'&&(path.endsWith('/preview')||path.endsWith('/runs'))){op.responses['202']??=op.responses['201'];delete op.responses['201'];op.responses['202'].headers.Location={description:'Run\'s authorized monitor.',schema:{type:'string',format:'uri-reference'}};op.responses['202'].links={status:{operationId:'get__v1_runs_id_',parameters:{id:'$response.body#/ref/id'}}};}
 }
}
