// DAT-281 (VDP-01/02/05): Import file and .designer.ipynb Export, Schedule as Visual data prep's job and favorite,
// with permission refusal, another tenant and without token. Real database; no API-sorted data beyond what each case creates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {isValid} from '@datacube/contracts-ts';
import {createIdentityService} from '@datacube/identity';
import {createRunsService} from '@datacube/runs';
import {createSearchService} from '@datacube/search';
import {createQueriesService} from '@datacube/queries';
import {createPipelinesService} from '@datacube/pipelines';
import {createJobsService} from '@datacube/jobs';
import {buildApp} from '../../src/index.ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext,seedCatalogEngine,seedDuckdbEngine} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';

const node=(id:string,type:string,config:Record<string,unknown>,name=id)=>({id,type,name,position:{x:0,y:0},config});
const document=(table:string)=>({nodes:[node('s','source',{sample:'local-sample'},'Source'),node('o','output',{destination:`workspace.default.${table}`},'Output')],edges:[{id:'e',source:'s',target:'o'}]});
const notebook=(graph:unknown)=>JSON.stringify({nbformat:4,nbformat_minor:5,metadata:{datacube:graph},cells:[]});
// File saved by the reference Designer: one operator per cell, YAML header between triple quotes and the Python code generated after.
const dbxCell=(yaml:string)=>({cell_type:'code',execution_count:0,metadata:{},outputs:[],source:`"""\n${yaml}\n"""\n\n# generated from the system\nout = run(config, inputs, spark)`.split(/(?<=\n)/)});
const dbxOp=(id:string,template:string,name:string,config:string,inputs:string)=>dbxCell(`id: ${id}\ntemplate: ${template}\ntemplateVersion: 2.0.0\nname: ${name}\nposition:\n  x: 0\n  y: 0\nconfig:\n${config}\ninput:${inputs}`);
const dbxNotebook=(cells:unknown[])=>JSON.stringify({nbformat:4,nbformat_minor:0,metadata:{'application/vnd.databricks.v1+notebook':{notebookName:'Pedidos Datacube.designer.ipynb',language:'python'}},cells});
const dbxFrom=(node:string,output:string)=>`\n  - node: ${node}\n    input_port: data\n    output_port: ${output}`;

test('Visual data prep: Import file, Export, Schedule and favorite on the server, with refusals',async()=>{
 const w=await dat100World(),policy={versionKey:randomBytes(32)};
 const runs=createRunsService({policy,outputs:{head:(s,ws,id)=>w.catalog.datasetHead(s,ws,id)}});
 const pipelines=createPipelinesService({catalog:w.catalog,policy,runs});
 const jobs=createJobsService({policy,runs,catalog:w.catalog,queries:createQueriesService({catalog:w.catalog,policy,runs}),pipelines});
 const api=buildApp({context:{readiness:[],db:w.app,runs,pipelines,jobs,security:{catalog:w.catalog,policy,search:createSearchService({cursorKey:policy.versionKey,policyVersionKey:policy.versionKey}),identity:createIdentityService({config:w.idp.config()})}}});
 let serial=0;
 const call=async(method:'GET'|'POST'|'PUT'|'DELETE',url:string,body?:unknown,who:string|null='ana',headers:Record<string,string>={},tenant=A)=>{
  const token=who?await w.idp.token({sub:who,tenant,workspace:WS,scope:'datacube.read',claims:{auth_time:Math.floor(Date.now()/1000)}}):null;
  return api.inject({method,url,headers:{...(token?{authorization:`Bearer ${token}`}:{}),'idempotency-key':`dat281-${++serial}`,...headers},...(body===undefined?{}:{payload:body as object})});
 };
 try{
  const admin=adminContext(A,WS);
  await w.app.withTenant(A,async s=>{
   for(const kind of ['pipeline','runtime','engine','compute_pool','run','dataset','schema','catalog','job'])await publishPolicy(s,admin,{workspaceId:WS,policyId:'dat281-'+kind,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','execute','replace_snapshot'],allowedColumns:['id','category','amount','active']});
   // bob can create jobs and only read the preparation: agenda refused for lack of execution.
   await publishPolicy(s,admin,{workspaceId:WS,policyId:'dat281-bob-job',subject:{kind:'human',id:'bob'},resource:{kind:'job'},operations:['create','read','write','execute'],allowedColumns:['id']});
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:admin.actor,requestId:'dat281'});
   await seedCatalogEngine(s,admin,WS,'python-data',{memoryBytes:268435456,maxConcurrentRuns:2});
   await seedDuckdbEngine(s,admin,WS);
  });

  // ---- VDP-01: Import file › Visual data prep; Export returns the same graph. ----
  const graph={format:'datacube.visual-data-prep',version:1,name:'Vendas importadas',document:document('vdp_import_out')};
  const firstBody={fileName:'vendas.designer.ipynb',content:notebook(graph)},firstKey={'idempotency-key':'first-designer-import'};
  const imported=await call('POST','/v1/visual-preparations:import',firstBody,'ana',firstKey);
  assert.equal(imported.statusCode,201,imported.body);
  const recipe=imported.json();
  assert.equal(recipe.name,'Vendas importadas');assert.equal(recipe.version,'v1');assert.deepEqual(recipe.document,graph.document);
  const homePolicy=(await w.db.admin.query("SELECT policy_id FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='folder' AND resource_id=$3 AND subject_kind='human' AND subject_id='ana'",[A,WS,w.home])).rows[0];assert.ok(homePolicy);
  const homeRule={workspaceId:WS,policyId:homePolicy.policy_id,subject:{kind:'human' as const,id:'ana'},resource:{kind:'folder',id:w.home}};
  await w.app.withTenant(A,s=>publishPolicy(s,admin,{...homeRule,operations:['read']}));
  const retry=await call('POST','/v1/visual-preparations:import',firstBody,'ana',firstKey);assert.equal(retry.statusCode,201,retry.body);assert.equal(retry.json().id,recipe.id);
  assert.equal((await call('POST','/v1/visual-preparations:import',firstBody)).statusCode,404);
  await w.app.withTenant(A,s=>publishPolicy(s,admin,{...homeRule,operations:['read','write']}));

  const exported=await call('GET',`/v1/visual-preparations/${recipe.id}/export`);
  assert.equal(exported.statusCode,200,exported.body);
  assert.equal(exported.headers['content-disposition'],`attachment; filename*=UTF-8''${encodeURIComponent('Vendas importadas.designer.ipynb')}`);
  // R4D: Export records the reference .designer.ipynb (one code cell per operator), no longer the graph in metadata.datacube.
  const file=exported.json();
  assert.ok(isValid('VisualPrepNotebook',file),exported.body.slice(0,500));
  assert.equal(file.metadata['application/vnd.databricks.v1+notebook'].notebookName,'Vendas importadas.designer.ipynb');assert.ok(!('datacube' in file.metadata));
  assert.deepEqual(file.cells.map((c:{source:string[]})=>/template: (\S+)/.exec(c.source.join(''))![1]),['sql','output']);
  // The copy returns to Home with free name in Workspace, without overwriting the original preparation.
  const copyBody={fileName:'Cópia.designer.ipynb',content:exported.body},copyKey={'idempotency-key':'designer-round-trip'};
  const back=await call('POST','/v1/visual-preparations:import',copyBody,'ana',copyKey);
  assert.equal(back.statusCode,201,back.body);assert.equal(back.json().name,'Vendas importadas (1)');assert.notEqual(back.json().id,recipe.id);assert.equal(back.json().folder.id,w.home);
  const replayCopy=await call('POST','/v1/visual-preparations:import',copyBody,'ana',copyKey);assert.equal(replayCopy.statusCode,201,replayCopy.body);assert.equal(replayCopy.json().id,back.json().id);assert.equal(replayCopy.json().name,back.json().name);
  // The relative turn position, such as the Import of any Designer file: the graph corner is on the canvas margin (40, 40).
  const shape=(d:{nodes:{id:string;type:string;name:string;config:unknown}[];edges:{source:string;target:string}[]})=>[d.nodes.map(n=>[n.id,n.type,n.name,n.config]),d.edges.map(e=>[e.source,e.target])];
  assert.deepEqual(shape(back.json().document),shape(graph.document));assert.deepEqual(back.json().document.nodes.map((n:{position:unknown})=>n.position),[{x:40,y:40},{x:40,y:40}]);
  // The old file of Datacube keeps entering; no name in the graph, is worth the filename.
  const again=await call('POST','/v1/visual-preparations:import',{fileName:'Cópia.designer.ipynb',content:notebook({...graph,name:''})});
  assert.equal(again.statusCode,201,again.body);assert.equal(again.json().name,'Cópia');assert.notEqual(again.json().id,recipe.id);
  // Match by name: the reference does not have UNION BY NAME, so the file lists the columns of the entries; Code without columns detected before it is 422 with motive.
  const byName=(columns?:unknown[])=>({nodes:[node('s','source',{sample:'local-sample'},'Source'),node('c','sql',{sql:'SELECT id, region FROM source',...(columns?{columns}:{})},'Code'),node('cb','combine',{operation:'union',strategy:'distinct',byName:true,allowMissing:true},'By name'),node('o','output',{destination:'workspace.default.vdp_byname_out'},'Output')],edges:[{id:'e1',source:'s',target:'c'},{id:'e2',source:'c',target:'cb'},{id:'e3',source:'s',target:'cb'},{id:'e4',source:'cb',target:'o'}]});
  const raw=await call('POST','/v1/visual-preparations',{name:'Por nome',document:byName()});
  assert.equal(raw.statusCode,201,raw.body);
  const rawExport=await call('GET',`/v1/visual-preparations/${raw.json().id}/export`);
  assert.equal(rawExport.statusCode,422,rawExport.body);assert.equal(rawExport.json().code,'capability_unsupported');assert.match(rawExport.body,/By name matches columns by name.*Preview the Code operators/);
  const detected=await call('POST','/v1/visual-preparations',{name:'Por nome detectado',document:byName([{name:'id',type:'integer'},{name:'region',type:'string'}])});
  assert.equal(detected.statusCode,201,detected.body);
  const named=await call('GET',`/v1/visual-preparations/${detected.json().id}/export`);
  assert.equal(named.statusCode,200,named.body);assert.ok(isValid('VisualPrepNotebook',named.json()));
  assert.match(named.body,/SELECT id, region, CAST\(NULL AS STRING\) AS category, CAST\(NULL AS BIGINT\) AS amount, CAST\(NULL AS BOOLEAN\) AS active FROM `code` UNION SELECT id, region, category, amount, active FROM `source`/);
  const refuse=async(body:unknown,status:number,code:string)=>{const r=await call('POST','/v1/visual-preparations:import',body);assert.equal(r.statusCode,status,r.body.slice(0,500));assert.equal(r.json().code,code,r.body.slice(0,500));};
  // The .designer.ipynb recorded by the reference enters translated operator to operator; what the Datacube does not have is 422 with the reason.
  const dbxSource=dbxOp('source_0','source','orders','  table_source:\n    tableName: main.`default`.orders',' []');
  const dbxFilter=dbxOp('filter_1','filter','Big orders','  condition: amount > 10',dbxFrom('source_0','data'));
  const dbxOutput=dbxOp('output_2','output','main.default.vdp_dbx_out','  output_type: table\n  catalog: workspace\n  schema: default\n  table_name: vdp_dbx_out\n  write_mode: overwrite',dbxFrom('filter_1','filtered_data'));
  const fromDbx=await call('POST','/v1/visual-preparations:import',{fileName:'pedidos.designer.ipynb',content:dbxNotebook([dbxSource,dbxFilter,dbxOutput])});
  assert.equal(fromDbx.statusCode,201,fromDbx.body);
  const dbx=fromDbx.json();
  assert.equal(dbx.name,'Pedidos Datacube');assert.equal(dbx.version,'v1');
  assert.deepEqual(dbx.document.nodes.map((n:{name:string;type:string})=>[n.name,n.type]),[['orders','source'],['Big orders','filter'],['main.default.vdp_dbx_out','output']]);
  assert.deepEqual(dbx.document.nodes.map((n:{config:unknown})=>n.config),[{sample:'main.default.orders'},{column:'amount',operator:'gt',value:10},{destination:'workspace.default.vdp_dbx_out'}]);
  assert.equal(dbx.document.edges.length,2);
  // The Python code generated in each cell leaves the large file: up to 640 KB enters (before it was 256 KB).
  const bigSource={...dbxSource,source:[...dbxSource.source,`\n# ${'generated '.repeat(50000)}`]};
  const big=await call('POST','/v1/visual-preparations:import',{fileName:'pedidos.designer.ipynb',content:dbxNotebook([bigSource,dbxFilter,dbxOutput])});
  assert.equal(big.statusCode,201,big.body.slice(0,500));assert.equal(big.json().document.nodes.length,3);
  await refuse({fileName:'pedidos.designer.ipynb',content:'x'.repeat(655361)},400,'invalid_schema');
  const python=dbxOp('python_1','python','Score','  code: |-\n    df = df.limit(1)',dbxFrom('source_0','data'));
  const unsupported=await call('POST','/v1/visual-preparations:import',{fileName:'pedidos.designer.ipynb',content:dbxNotebook([dbxSource,python])});
  assert.equal(unsupported.statusCode,422,unsupported.body);assert.equal(unsupported.json().code,'capability_unsupported');
  assert.match(unsupported.body,/Score \(python\): it runs Python code/);
  // bob does not create preparations: the reference file has the same refusal as New.
  assert.equal((await call('POST','/v1/visual-preparations:import',{fileName:'pedidos.designer.ipynb',content:dbxNotebook([dbxSource,dbxFilter,dbxOutput])},'bob')).statusCode,404);
  // Reader's refusals: it is not JSON, it is not notebook, notebook without the graph (reference format), new version, invalid document, wrong name.
  await refuse({fileName:'a.designer.ipynb',content:'{not json'},400,'invalid_schema');
  await refuse({fileName:'a.designer.ipynb',content:'{"cells":[]}'},400,'invalid_schema');
  await refuse({fileName:'a.designer.ipynb',content:JSON.stringify({nbformat:4,nbformat_minor:5,metadata:{application:'lakeflow-designer'},cells:[{cell_type:'code',source:['SELECT 1']}]})},422,'capability_unsupported');
  await refuse({fileName:'a.designer.ipynb',content:notebook({...graph,version:2})},422,'capability_unsupported');
  await refuse({fileName:'a.designer.ipynb',content:notebook({...graph,document:{nodes:[node('x','sql',{sql:'x'.repeat(8001)})],edges:[]}})},400,'invalid_schema');
  await refuse({fileName:'vendas.csv',content:notebook(graph)},400,'invalid_schema');
  await refuse({fileName:'a.designer.ipynb',content:notebook(graph),tenantId:B},400,'invalid_schema');
  assert.equal((await call('POST','/v1/visual-preparations:import',{fileName:'a.designer.ipynb',content:notebook(graph)},null)).statusCode,401);
  // bob does not create preparations (without pipeline policy) nor reads the ana; another tenant does not see id.
  const bobImport=await call('POST','/v1/visual-preparations:import',{fileName:'a.designer.ipynb',content:notebook(graph)},'bob');
  const bobNew=await call('POST','/v1/visual-preparations',{name:'x',document:graph.document},'bob');
  assert.equal(bobImport.statusCode,404,bobImport.body);assert.equal(bobNew.statusCode,bobImport.statusCode,'same refusal of New');
  assert.equal((await call('GET',`/v1/visual-preparations/${recipe.id}/export`,undefined,'bob')).statusCode,404);
  assert.equal((await call('GET',`/v1/visual-preparations/${recipe.id}/export`,undefined,'ana',{},B)).statusCode,404);
  assert.equal((await call('GET',`/v1/visual-preparations/${recipe.id}/export`,undefined,null)).statusCode,401);
  assert.equal((await call('GET','/v1/visual-preparations/nao-existe/export')).statusCode,404);

  // ---- VDP-05: preparation favourite, listed as visual_preparation. ----
  const star=await call('PUT',`/v1/favorites/pipeline/${recipe.id}`);
  assert.equal(star.statusCode,200,star.body);assert.equal(star.json().kind,'visual_preparation');
  const favorites=await call('GET','/v1/favorites?kind=visual_preparation');
  assert.equal(favorites.statusCode,200,favorites.body);
  assert.deepEqual(favorites.json().items.map((i:{kind:string;resource:{kind:string;id:string}})=>[i.kind,i.resource.kind,i.resource.id]),[['visual_preparation','pipeline',recipe.id]]);
  assert.deepEqual((await call('GET','/v1/favorites?kind=pipeline')).json().items,[],'the preparation does not appear as declarative pipeline');
  assert.equal((await call('PUT',`/v1/favorites/pipeline/${recipe.id}`,undefined,'bob')).statusCode,404);
  assert.equal((await call('PUT',`/v1/favorites/pipeline/${recipe.id}`,undefined,'ana',{},B)).statusCode,404);
  assert.equal((await call('PUT',`/v1/favorites/pipeline/${recipe.id}`,undefined,null)).statusCode,401);
  assert.deepEqual((await call('GET','/v1/favorites?kind=visual_preparation',undefined,'bob')).json().items,[]);
  assert.equal((await call('DELETE',`/v1/favorites/pipeline/${recipe.id}`)).statusCode,204);
  assert.deepEqual((await call('GET','/v1/favorites?kind=visual_preparation')).json().items,[]);

  // ---- VDP-02: Schedule. Job has a visual_preparation task; each run runs Run all of the saved version. ----
  const task={id:'vendas',kind:'visual_preparation',visualPreparation:{id:recipe.id}};
  const created=await call('POST','/v1/jobs',{name:'Vendas diário',schedule:null,tasks:[task]});
  assert.equal(created.statusCode,201,created.body);
  const job=created.json();assert.deepEqual(job.tasks,[task]);
  // Refusal: nonexistent preparation, chosen runtime, Loop over this task, who only reads, who does not see and another tenant.
  const refuseJob=async(body:unknown,status:number,who='ana',tenant=A)=>{const r=await call('POST','/v1/jobs',body,who,{},tenant);assert.equal(r.statusCode,status,r.body);return r.json();};
  await refuseJob({name:'x',schedule:null,tasks:[{...task,visualPreparation:{id:'nao-existe'}}]},404);
  await refuseJob({name:'x',schedule:null,tasks:[{...task,runtime:{name:'python-3.12-data',version:'1'}}]},422);
  await refuseJob({name:'x',schedule:null,tasks:[{...task,forEach:{inputs:['a'],concurrency:1}}]},422);
  await refuseJob({name:'x',schedule:null,tasks:[{...task,parameters:{}}]},400);
  await refuseJob({name:'x',schedule:null,tasks:[task]},404,'bob');
  await w.app.withTenant(A,s=>publishPolicy(s,admin,{workspaceId:WS,policyId:'dat281-bob-read',subject:{kind:'human',id:'bob'},resource:{kind:'pipeline',id:recipe.id},operations:['read'],allowedColumns:['id']}));
  const readOnly=await refuseJob({name:'x',schedule:null,tasks:[task]},403,'bob');
  assert.equal(readOnly.details?.[0]?.field,'visualPreparation.id');
  await refuseJob({name:'x',schedule:null,tasks:[task]},404,'ana',B);
  assert.equal((await call('POST','/v1/jobs',{name:'x',schedule:null,tasks:[task]},null)).statusCode,401);
  // Run now: Tick starts the Run all of preparation; Run appears in the Preparation History.
  const started=await call('POST',`/v1/jobs/${job.ref.id}/runs`,{},'ana',{'if-match':`"${job.revision}"`});
  assert.equal(started.statusCode,202,started.body);
  await w.app.withTenant(A,s=>jobs.tick(s,{requestId:'dat281-tick'}));
  const jobRun=(await call('GET',`/v1/jobs/${job.ref.id}/runs/${started.json().ref.id}`)).json();
  assert.equal(jobRun.tasks[0].taskId,'vendas');assert.equal(jobRun.tasks[0].execution?.kind,'run',JSON.stringify(jobRun));
  const history=(await call('GET',`/v1/visual-preparations/${recipe.id}/runs`)).json();
  assert.deepEqual(history.items.map((i:{run:{ref:{id:string}};version:string})=>[i.run.ref.id,i.version]),[[jobRun.tasks[0].execution.id,'v1']]);
  // Changed the preparation: the following execution uses the new save version (v2); the job guard only id.
  const changed=await call('PUT',`/v1/visual-preparations/${recipe.id}`,{name:recipe.name,document:document('vdp_import_out')},'ana',{'if-match':`"${recipe.revision}"`});
  assert.equal(changed.statusCode,200,changed.body);assert.equal(changed.json().version,'v2');
  const other=(await call('POST','/v1/jobs',{name:'Vendas semanal',schedule:null,tasks:[task]})).json();
  const second=await call('POST',`/v1/jobs/${other.ref.id}/runs`,{},'ana',{'if-match':`"${other.revision}"`});
  assert.equal(second.statusCode,202,second.body);
  await w.app.withTenant(A,s=>jobs.tick(s,{requestId:'dat281-tick-2'}));
  const versions=(await call('GET',`/v1/visual-preparations/${recipe.id}/runs`)).json().items.map((i:{version:string})=>i.version).sort();
  assert.ok(versions.includes('v2'),JSON.stringify(versions));
 }finally{await api.close();await w.close();}
});
