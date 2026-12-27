// DAT-108: integrity, privacy and public contract, always in Real Disposable PostgreSQL.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import type { ActionInputs, ActionProposal, ObjectRef, RulesActionDefinitionRequest } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { registerRowFilter } from '@datacube/catalog';
import { principal, everyDeliveryColumn } from './world.ts';
import { unwrap } from '../../src/index.ts';
import { fixtureTypes,fixtureDatasets } from '@datacube/ontology/fixture';
import { A,WS,buildWorld,ctx,modeler,human,asTess,service,readRef,flow,refusalOf,rows,str,day } from './world.ts';
import type { World } from './world.ts';
let w:World;let seq=0;
const owner=()=>modeler();
const next=()=>String(++seq);
const supplierProperties={name:{static:str('Novo fornecedor')},country:{static:str('BR')},rating:{static:{type:'integer' as const,value:'5'}}};
const createSpec=(actionId='create-'+next()):RulesActionDefinitionRequest=>({actionId,parameters:[{name:'key',kind:'value',column:{name:'key',type:'string',nullable:false},required:true}],rules:[{kind:'createObject',typeId:'supplier',primaryKey:{parameter:'key'},properties:supplierProperties}]});
const modifySpec=(actionId='modify-'+next()):RulesActionDefinitionRequest=>({actionId,parameters:[{name:'deliveries',kind:'objectList',typeId:'delivery',required:true},{name:'date',kind:'value',column:{name:'date',type:'date',nullable:false},required:true}],rules:[{kind:'modifyObject',target:'deliveries',properties:{operationalDate:{parameter:'date'}}}]});
async function register(spec:RulesActionDefinitionRequest){return w.register(A,spec);}
async function propose(id:string,inputs:ActionInputs[],refs:ObjectRef[]=[],who=owner(),key='p-'+next()){
  return unwrap(await w.run(A,s=>w.actions.createProposal(s,who,{definition:{tenantId:A,workspaceId:WS,kind:'action',id,version:'current'},input:{},inputs,readSet:refs},key,ctx)));
}
async function execute(id:string,inputs:ActionInputs[],refs:ObjectRef[]=[]){const p=await propose(id,inputs,refs);const a=await flow(w).approve(owner(),p);return flow(w).invoke(owner(),p,a);}

async function create(key:string){const d=await register(createSpec());return execute(d.value.ref.id,[{key:str(key)}]);}
async function evolveSupplier(){
  const head=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,owner(),'supplier','current',ctx)));
  const request=fixtureTypes({tenantId:A,workspaceId:WS},{...fixtureDatasets,suppliers:head.projection.source.resource.id}).supplier;
  request.description='versão '+next();request.relations=[{name:'peers',targetType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'supplier',version:'current'},cardinality:'many',onDelete:'unlink'},{name:'partners',targetType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'customer',version:'current'},cardinality:'many',onDelete:'unlink'}];
  await w.run(A,async s=>unwrap(await w.ontology.createTypeVersion(s,owner(),'supplier',request,Number(head.ref.version.slice(1)),'type-'+next(),ctx)));
  await w.run(A,s=>w.ontology.projectType(s,WS,'supplier',{requestId:'reproject-'+next()}));
}
before(async()=>{w=await buildWorld();await w.seed(A);await w.rule(A,{policyId:'modelers-actions',subject:{kind:'group',id:'modelers'},resource:{kind:'action'},operations:['create','read','propose','approve','invoke']});await evolveSupplier();});
after(async()=>{await w.close();});
test('parameter refusals identify fields only when the caller can read the definition',async()=>{
 const spec=modifySpec('validation-'+next());await register(spec);
 const who=human('ana',A,['planners']),ref=await readRef(w,who,'delivery:ENT-01');
 const named=await refusalOf(propose(spec.actionId,[{}],[ref],who));
 assert.deepEqual(named.details,[{field:'deliveries',reason:'required'}]);
 const limited=human('propose-only-validation');
 await w.rule(A,{policyId:'validation-propose-only',subject:{kind:'human',id:limited.principal.subjectId},resource:{kind:'action',id:spec.actionId},operations:['propose']});
 await w.rule(A,{policyId:'validation-object-readable',subject:{kind:'human',id:limited.principal.subjectId},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:everyDeliveryColumn});
 const ownRef=await readRef(w,limited,'delivery:ENT-01');
 const hidden=await refusalOf(propose(spec.actionId,[{}],[ownRef],limited));
 assert.deepEqual(hidden.details,[{field:'rules',reason:'invalid'}]);
});

test('five rules applied and audited; previous does not persist; creation/exclusion survive the reprojection',async()=>{
  const d=await register(createSpec());const p=await propose(d.value.ref.id,[{key:str('S-108')}]);
  assert.ok(isValid('ActionProposal',p.value));assert.equal(p.value.edits?.[0]?.kind,'createObject');
  assert.equal((await rows(w,'SELECT 1 FROM ontologia.objects WHERE object_id=$1',['supplier:S-108'])).length,0);
  const a=await flow(w).approve(owner(),p);const invocation=await flow(w).invoke(owner(),p,a,{key:'create-108'});
  assert.deepEqual(await flow(w).invoke(owner(),p,a,{key:'create-108'}),invocation);
  await evolveSupplier();assert.notEqual(unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),'supplier:S-108',ctx))).state,'tombstone');
  const refs=[await readRef(w,owner(),'supplier:S-108'),await readRef(w,owner(),'customer:C-001')];
  for(const kind of ['createLink','deleteLink'] as const){const spec:RulesActionDefinitionRequest={actionId:kind+'-'+next(),parameters:[{name:'a',kind:'object',typeId:'supplier',required:true},{name:'b',kind:'object',typeId:'customer',required:true}],rules:[{kind,source:'a',target:'b',relation:'partners'}]};await register(spec);const fresh=[await readRef(w,owner(),refs[0]!.objectId),await readRef(w,owner(),refs[1]!.objectId)];await execute(spec.actionId,[{a:{object:fresh[0]!},b:{object:fresh[1]!}}],fresh);}
  const m=modifySpec();await register(m);const deliveries=[await readRef(w,owner(),'delivery:ENT-01'),await readRef(w,owner(),'delivery:ENT-02')];
  await execute(m.actionId,[{deliveries:{objects:deliveries},date:day('2026-10-08')}],deliveries);
  for(const r of deliveries)assert.deepEqual(unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),r.objectId,ctx))).properties.operationalDate,day('2026-10-08'));
  const del:RulesActionDefinitionRequest={actionId:'delete-'+next(),parameters:[{name:'s',kind:'object',typeId:'supplier',required:true}],rules:[{kind:'deleteObject',target:'s'}]};await register(del);const ref=await readRef(w,owner(),'supplier:S-108');
  const removal=await propose(del.actionId,[{s:{object:ref}}],[ref]);await flow(w).invoke(owner(),removal,await flow(w).approve(owner(),removal));
  // DAT-362: The proposal that excluded the object remains readable to those who read its columns, and only to this person.
  const reader=human('reads-actions-only');await w.rule(A,{policyId:'reads-actions-only',subject:{kind:'human',id:'reads-actions-only'},resource:{kind:'action'},operations:['read']});
  assert.equal(unwrap(await w.run(A,s=>w.actions.getProposal(s,owner(),removal.value.ref.id,ctx))).value.edits?.[0]?.kind,'deleteObject');
  await refusalOf(w.run(A,async s=>unwrap(await w.actions.getProposal(s,reader,removal.value.ref.id,ctx))));
  await evolveSupplier();assert.equal(unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),ref.objectId,ctx))).state,'tombstone');
  const audit=await rows(w,"SELECT DISTINCT operation FROM fundacao.audit WHERE operation LIKE 'ontology.action.%'");
  for(const kind of ['createObject','modifyObject','deleteObject','createLink','deleteLink'])assert.ok(audit.some(r=>r.operation==='ontology.action.'+kind));
});

test('several rules: failure in the second writing undoes the first, outbox and receipt',async()=>{
  const spec=createSpec();spec.parameters.push({name:'d',kind:'object',typeId:'delivery',required:true});spec.rules.unshift({kind:'modifyObject',target:'d',properties:{operationalDate:{static:day('2026-12-01')}}});await register(spec);
  const ref=await readRef(w,owner(),'delivery:ENT-03');const before=unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),ref.objectId,ctx)));
  const p=await propose(spec.actionId,[{key:str('S-COLLISION'),d:{object:ref}}],[ref]);const a=await flow(w).approve(owner(),p);
  await create('S-COLLISION');const count=(await rows(w,'SELECT count(*)::int n FROM fundacao.outbox'))[0]!.n;
  const denied=await refusalOf(flow(w).invoke(owner(),p,a));assert.equal(denied.status,409);
  assert.deepEqual(unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),ref.objectId,ctx))),before);
  assert.equal((await rows(w,'SELECT count(*)::int n FROM fundacao.outbox'))[0]!.n,count);
  assert.equal((await rows(w,'SELECT 1 FROM acoes.invocations WHERE proposal_id=$1',[p.value.ref.id])).length,0);
});

test('batch: a proposta/Approve and transaction; failure on the second item does not leave the first',async()=>{
  const spec=createSpec();await register(spec);const p=await propose(spec.actionId,[{key:str('S-BATCH-A')},{key:str('S-BATCH-B')}]);const a=await flow(w).approve(owner(),p);
  await execute(spec.actionId,[{key:str('S-BATCH-B')}]);assert.equal((await refusalOf(flow(w).invoke(owner(),p,a))).status,409);
  assert.equal((await rows(w,"SELECT 1 FROM ontologia.objects WHERE object_id='supplier:S-BATCH-A'")).length,0);
  const good=await execute(spec.actionId,[{key:str('S-BATCH-C')},{key:str('S-BATCH-D')}]);assert.equal(good.value.localReceipt?.changedObjects.length,2);
  assert.equal((await refusalOf(propose(spec.actionId,Array.from({length:101},(_,i)=>({key:str('OVER-'+i)}))))).status,400);
});

test('property pattern and readSet of read only: change invalidates in invocation',async()=>{
  const spec:RulesActionDefinitionRequest={actionId:'default-'+next(),parameters:[{name:'d',kind:'object',typeId:'delivery',required:true},{name:'source',kind:'object',typeId:'delivery',required:true},{name:'date',kind:'value',column:{name:'date',type:'date',nullable:false},required:true,default:{parameter:'source',property:'promisedDate'}}],rules:[{kind:'modifyObject',target:'d',properties:{operationalDate:{parameter:'date'}}}]};
  await register(spec);const d=await readRef(w,owner(),'delivery:ENT-04'),source=await readRef(w,owner(),'delivery:ENT-05');const p=await propose(spec.actionId,[{d:{object:d},source:{object:source}}],[d,source]);
  assert.deepEqual(p.value.inputs?.[0]?.date,day('2026-09-13'));const a=await flow(w).approve(owner(),p);
  await w.run(A,async s=>unwrap(await w.ontology.writeOperational(s,owner(),source.objectId,{operationalDate:day('2026-10-10')},source.revision,ctx)));
  assert.equal((await refusalOf(flow(w).invoke(owner(),p,a))).code,'revision_conflict');
});

test('submission criteria: author\'s message, reevaluated groups and no writing when refused',async()=>{
  const spec=modifySpec();spec.submissionCriteria=[{condition:{left:{user:'groups'},operator:'includes',right:{static:str('eligible')}},failureMessage:'Apenas planejadores habilitados.'}];await register(spec);
  const ref=await readRef(w,owner(),'delivery:ENT-01');const input=[{deliveries:{objects:[ref]},date:day('2026-11-12')}];
  const refused=await refusalOf(propose(spec.actionId,input,[ref]));assert.equal(refused.extras?.message,'Apenas planejadores habilitados.');
  const eligible=human('modeler',A,['modelers','eligible']);const p=await propose(spec.actionId,input,[ref],eligible);const a=await flow(w).approve(eligible,p);
  const denied=await refusalOf(flow(w).invoke(owner(),p,a));assert.equal(denied.status,422);assert.equal(denied.extras?.message,'Apenas planejadores habilitados.');
  assert.equal((await readRef(w,owner(),ref.objectId)).revision,ref.revision);
});

test('criterion on property says which objects do not meet it; ana proposes, bia approves (four eyes) and applies',async()=>{
  const spec=modifySpec();spec.separationOfDuties=true;
  spec.submissionCriteria=[{condition:{left:{parameter:'deliveries',property:'carrier'},operator:'each is',right:{static:str('Transportadora X')}},failureMessage:'Só entregas da Transportadora X.'}];
  await register(spec);
  const ana=human('ana',A,['planners']),bia=human('bia',A,['planners']);
  const [e1,e2,e3]=[await readRef(w,ana,'delivery:ENT-01'),await readRef(w,ana,'delivery:ENT-02'),await readRef(w,ana,'delivery:ENT-03')];
  const refused=await refusalOf(propose(spec.actionId,[{deliveries:{objects:[e1!,e2!,e3!]},date:day('2026-11-14')}],[e1!,e2!,e3!],ana));
  assert.equal(refused.status,422);assert.equal(refused.extras?.message,'Só entregas da Transportadora X.');
  assert.deepEqual(refused.extras?.objects,['delivery:ENT-02'],'only delivery of the Y Transporter is pointed');
  // The same refusal for the other person: objects come from the entrance of those who propose.
  assert.deepEqual((await refusalOf(propose(spec.actionId,[{deliveries:{objects:[e2!]},date:day('2026-11-14')}],[e2!],bia))).extras?.objects,['delivery:ENT-02']);
  // User-only criteria do not point object.
  const groups=modifySpec();groups.submissionCriteria=[{condition:{left:{user:'groups'},operator:'includes',right:{static:str('eligible')}},failureMessage:'Apenas habilitados.'}];await register(groups);
  assert.equal((await refusalOf(propose(groups.actionId,[{deliveries:{objects:[e1!]},date:day('2026-11-14')}],[e1!],ana))).extras?.objects,undefined);
  const p=await propose(spec.actionId,[{deliveries:{objects:[e1!,e3!]},date:day('2026-11-14')}],[e1!,e3!],ana);
  assert.equal((await refusalOf(flow(w).approve(ana,p))).status,403);
  const a=await flow(w).approve(bia,p);assert.equal((await flow(w).invoke(bia,p,a)).value.state,'committed');
});

test('Action display name and parameters: saved without spaces in the tips, returned in the definition and used as title in the search',async()=>{
  const spec=modifySpec();spec.displayName='  Remarcar entregas ';spec.parameters=[{...spec.parameters[0]!,displayName:' Entregas '},{...spec.parameters[1]!,displayName:'   '}];
  const d=await register(spec);
  assert.equal(d.value.displayName,'Remarcar entregas');
  const params=(d.value.input as {parameters:Array<{name:string;displayName?:string}>}).parameters;
  assert.deepEqual(params.map(p=>[p.name,p.displayName]),[['deliveries','Entregas'],['date',undefined]]);
  const read=unwrap(await w.run(A,s=>w.actions.getDefinition(s,human('ana',A,['planners']),spec.actionId,ctx)));assert.equal(read.value.displayName,'Remarcar entregas');
  assert.deepEqual(await rows(w,"SELECT title FROM fundacao.search_index WHERE resource_kind='action' AND resource_id=$1",[spec.actionId]),[{title:'Remarcar entregas'}]);
  const plain=modifySpec();await register(plain);
  assert.equal(unwrap(await w.run(A,s=>w.actions.getDefinition(s,owner(),plain.actionId,ctx))).value.displayName,undefined);
  assert.deepEqual(await rows(w,"SELECT title FROM fundacao.search_index WHERE resource_kind='action' AND resource_id=$1",[plain.actionId]),[{title:plain.actionId}]);
  assert.equal((await refusalOf(register({...modifySpec(),displayName:'x'.repeat(257)}))).status,400);
});

test('list of options for the parameter (Foundry: multiple choice): saved in the definition and value outside of it rejected in the proposal',async()=>{
  const spec=modifySpec();spec.parameters[1]={...spec.parameters[1]!,allowedValues:[day('2026-10-08'),day('2026-10-09')]} as typeof spec.parameters[number];
  const d=await register(spec);
  const params=(d.value.input as {parameters:Array<{name:string;allowedValues?:unknown}>}).parameters;
  assert.deepEqual(params.find(p=>p.name==='date')!.allowedValues,[day('2026-10-08'),day('2026-10-09')]);
  const ref=await readRef(w,owner(),'delivery:ENT-01');
  const outside=await refusalOf(propose(spec.actionId,[{deliveries:{objects:[ref]},date:day('2026-10-10')}],[ref]));
  assert.equal(outside.status,400);assert.deepEqual(outside.details,[{field:'date',reason:'invalid'}]);
  assert.ok(isValid('ActionProposal',(await propose(spec.actionId,[{deliveries:{objects:[ref]},date:day('2026-10-09')}],[ref])).value));
  const bad=(allowedValues:unknown[],extra:object={})=>{const x=modifySpec();x.parameters[1]={...x.parameters[1]!,allowedValues,...extra} as typeof x.parameters[number];return refusalOf(register(x));};
  assert.equal((await bad([day('2026-10-08'),day('2026-10-08')])).status,400,'repeated option');
  assert.equal((await bad([str('2026-10-08')])).status,400,'option of another type');
  assert.equal((await bad([{type:'null',value:null}])).status,400,'null is not an option');
  assert.equal((await bad([])).status,400,'an empty list is refused');
  assert.equal((await bad([day('2026-10-08')],{default:{static:day('2026-10-09')}})).status,400,'the fixed default must be one of the options');
  const flag=modifySpec();flag.parameters[1]={name:'urgent',kind:'value',column:{name:'urgent',type:'boolean',nullable:false},required:true,allowedValues:[{type:'boolean',value:true}]};flag.rules=[{kind:'modifyObject',target:'deliveries',properties:{operationalDate:{static:day('2026-10-08')}}}];
  assert.equal((await refusalOf(register(flag))).status,400,'booleans have no option list');
});

test('"Show when" (Foundry: conditional field visibility): hidden is not mandatory, keeps the default and does not accept value; visible is mandatory again',async()=>{
  const status={name:'status',kind:'value' as const,column:{name:'status',type:'string' as const,nullable:false},required:true,allowedValues:[str('On time'),str('Late')],default:{static:str('On time')}};
  const spec=modifySpec();
  spec.parameters=[spec.parameters[0]!,status,{...spec.parameters[1]!,default:{static:day('2026-10-08')},visibleWhen:{parameter:'status',operator:'is',value:str('Late')}} as typeof spec.parameters[number],
    {name:'reason',kind:'value',column:{name:'reason',type:'string',nullable:true},required:true,visibleWhen:{parameter:'status',operator:'is not',value:str('On time')}},
    {name:'audit',kind:'object',typeId:'delivery',required:true,visibleWhen:{parameter:'status',operator:'is',value:str('Late')}}];
  const d=await register(spec);
  const params=(d.value.input as {parameters:Array<{name:string;visibleWhen?:unknown}>}).parameters;
  assert.deepEqual(params.find(p=>p.name==='reason')!.visibleWhen,{parameter:'status',operator:'is not',value:str('On time')});
  const ref=await readRef(w,owner(),'delivery:ENT-01'),other=await readRef(w,owner(),'delivery:ENT-02');
  const hiddenOk=await propose(spec.actionId,[{deliveries:{objects:[ref]}}],[ref]);
  assert.deepEqual(hiddenOk.value.inputs?.[0]?.date,day('2026-10-08'),'hidden field keeps its default');
  assert.equal(hiddenOk.value.inputs?.[0]?.reason,undefined);
  const filled=await refusalOf(propose(spec.actionId,[{deliveries:{objects:[ref]},date:day('2026-10-09')}],[ref]));
  assert.equal(filled.status,400);assert.deepEqual(filled.details,[{field:'date',reason:'invalid'}],'a hidden field is not filled in');
  const hiddenObject=await refusalOf(propose(spec.actionId,[{deliveries:{objects:[ref]},audit:{object:other}}],[ref,other]));
  assert.deepEqual(hiddenObject.details,[{field:'audit',reason:'invalid'}]);
  const late=await refusalOf(propose(spec.actionId,[{deliveries:{objects:[ref]},status:str('Late'),date:day('2026-10-09')}],[ref]));
  assert.equal(late.status,400);assert.deepEqual(late.details,[{field:'reason',reason:'required'}],'visible again, required again');
  const noAudit=await refusalOf(propose(spec.actionId,[{deliveries:{objects:[ref]},status:str('Late'),date:day('2026-10-09'),reason:str('Chuva')}],[ref]));
  assert.deepEqual(noAudit.details,[{field:'audit',reason:'required'}]);
  const done=await execute(spec.actionId,[{deliveries:{objects:[ref]},status:str('Late'),date:day('2026-10-09'),reason:str('Chuva'),audit:{object:other}}],[ref,other]);
  assert.ok(isValid('ActionInvocation',done.value),JSON.stringify(done.value));
  const bad=(visibleWhen:unknown,at=2)=>{const x=structuredClone(spec);x.actionId='show-'+next();x.parameters[at]={...x.parameters[at]!,visibleWhen} as typeof x.parameters[number];return refusalOf(register(x));};
  assert.equal((await bad({parameter:'reason',operator:'is',value:str('x')})).status,400,'the controlling parameter comes before');
  assert.equal((await bad({parameter:'date',operator:'is',value:day('2026-10-09')})).status,400,'not itself');
  assert.equal((await bad({parameter:'deliveries',operator:'is',value:str('x')})).status,400,'only value parameters control');
  assert.equal((await bad({parameter:'status',operator:'is',value:day('2026-10-09')})).status,400,'value of another type');
  assert.equal((await bad({parameter:'status',operator:'is',value:str('Early')})).status,400,'with an option list, one of the options');
  assert.equal((await bad({parameter:'status',operator:'is',value:{type:'null',value:null}})).status,400,'no null');
  assert.equal((await bad({parameter:'status',operator:'includes',value:str('Late')})).status,400,'only is / is not');
});

test('Tess proposes but never approves; service does not approve; four eyes remains mandatory',async()=>{
  const spec=modifySpec();spec.separationOfDuties=true;await register(spec);const ref=await readRef(w,human('ana',A,['planners']),'delivery:ENT-01');
  const p=await propose(spec.actionId,[{deliveries:{objects:[ref]},date:day('2026-10-11')}],[ref],asTess('ana'));
  assert.equal(p.value.proposedBy,'tess');for(const who of [asTess('ana'),service('svc-ops'),human('ana',A,['planners'])])assert.equal((await refusalOf(flow(w).approve(who,p))).status,403);
  const bia=human('bia',A,['planners']);const a=await flow(w).approve(bia,p);assert.equal((await flow(w).invoke(bia,p,a)).value.state,'committed');
});

test('pre-writes ObjectRefs input for the reader without dataset',async()=>{
  const spec=modifySpec();await register(spec);const ref=await readRef(w,owner(),'delivery:ENT-01');
  const p=await propose(spec.actionId,[{deliveries:{objects:[ref]},date:day('2026-11-01')}],[ref]);
  const read=unwrap(await w.run(A,s=>w.actions.getProposal(s,human('ana',A,['planners']),p.value.ref.id,ctx)));
  const values=read.value.inputs![0]!.deliveries!;assert.ok('objects' in values);
  assert.notEqual(values.objects[0]!.sourceSnapshot.resource.id,ref.sourceSnapshot.resource.id);
  assert.deepEqual(values.objects[0]!.sourceSnapshot,read.value.readSet[0]!.sourceSnapshot);
});

test('two modifies have seen single final edition, last assignment wins and each rule is audited',async()=>{
  const spec=modifySpec();spec.rules.push({kind:'modifyObject',target:'deliveries',properties:{operationalDate:{static:day('2026-11-05')}}});await register(spec);
  const ref=await readRef(w,owner(),'delivery:ENT-01');const p=await propose(spec.actionId,[{deliveries:{objects:[ref]},date:day('2026-11-03')}],[ref]);
  assert.equal(p.value.edits!.length,1);assert.equal(p.value.edits![0]!.steps!.length,2);
  const a=await flow(w).approve(owner(),p);await flow(w).invoke(owner(),p,a);
  const record=unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),ref.objectId,ctx)));assert.equal(record.object.revision,ref.revision+1);assert.deepEqual(record.properties.operationalDate,day('2026-11-05'));
});

test('Denial of memberships on trees and in the right operating is refused',async()=>{
  for(const condition of [{operator:'none',conditions:[{left:{user:'groups'},operator:'includes',right:{static:str('blocked')}}]},{left:{static:str('blocked')},operator:'each is not',right:{user:'groups'}}]){
    const spec={...modifySpec(),submissionCriteria:[{condition,failureMessage:'não deve autorizar'}]};
    assert.equal((await refusalOf(w.register(A,spec))).status,400);
  }
});

test('compiled modifiers do not apply intermediate state that would exit the line filter',async()=>{
  const ref=await readRef(w,owner(),'delivery:ENT-01');await w.run(A,async s=>unwrap(await w.ontology.writeOperational(s,owner(),ref.objectId,{operationalDate:day('2026-10-01')},ref.revision,ctx)));
  const filter=(await w.run(A,s=>registerRowFilter(s,{actor:principal('installer',A,'service'),requestId:'filter-108'},{column:'operationalDate',operator:'not_in',values:[day('2026-12-31')]}))).digest;
  await w.rule(A,{policyId:'compiled-read',subject:{kind:'human',id:'compiled'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:everyDeliveryColumn,rowFilterDigest:filter});
  await w.rule(A,{policyId:'compiled-write',subject:{kind:'human',id:'compiled'},resource:{kind:'object-type',id:'delivery'},operations:['write'],allowedColumns:['operationalDate']});
  await w.rule(A,{policyId:'compiled-actions',subject:{kind:'human',id:'compiled'},resource:{kind:'action'},operations:['read','propose','approve','invoke']});
  const spec=modifySpec();spec.rules.push({kind:'modifyObject',target:'deliveries',properties:{operationalDate:{static:day('2026-10-02')}}});await register(spec);
  const who=human('compiled'),seen=await readRef(w,who,ref.objectId);const p=await propose(spec.actionId,[{deliveries:{objects:[seen]},date:day('2026-12-31')}],[seen],who);
  const a=await flow(w).approve(who,p);await flow(w).invoke(who,p,a);assert.equal((await readRef(w,who,ref.objectId)).revision,seen.revision+1);
});

test('delete does not play new link outside the previous/readSet and hide links without permission before criteria',async()=>{
  await create('S-LINK-A');await create('S-LINK-B');
  const spec:RulesActionDefinitionRequest={actionId:'delete-linked-'+next(),parameters:[{name:'s',kind:'object',typeId:'supplier',required:true}],rules:[{kind:'deleteObject',target:'s'}]};await register(spec);
  const ref=await readRef(w,owner(),'supplier:S-LINK-A');const p=await propose(spec.actionId,[{s:{object:ref}}],[ref]);const a=await flow(w).approve(owner(),p);
  await w.run(A,async s=>unwrap(await w.ontology.linkObjects(s,owner(),{source:'supplier:S-LINK-B',target:ref.objectId,relation:'peers'},ctx)));
  assert.equal((await refusalOf(flow(w).invoke(owner(),p,a))).status,409);assert.notEqual(unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),ref.objectId,ctx))).state,'tombstone');
  const filter=(await w.run(A,s=>registerRowFilter(s,{actor:principal('installer',A,'service'),requestId:'filter-link-108'},{column:'supplierId',operator:'in',values:[str('S-LINK-A')]}))).digest;
  const cols=['supplierId','name','country','rating'];await w.rule(A,{policyId:'limited-suppliers',subject:{kind:'human',id:'limited'},resource:{kind:'object-type',id:'supplier'},operations:['read','write'],allowedColumns:cols,rowFilterDigest:filter});
  await w.rule(A,{policyId:'limited-actions',subject:{kind:'human',id:'limited'},resource:{kind:'action'},operations:['read','propose','approve','invoke']});
  const guarded={...spec,actionId:'guard-delete-'+next(),submissionCriteria:[{condition:{left:{user:'id' as const},operator:'is' as const,right:{static:str('modeler')}},failureMessage:'não revelar'}]};await register(guarded);
  const who=human('limited'),seen=await readRef(w,who,ref.objectId);const denied=await refusalOf(propose(guarded.actionId,[{s:{object:seen}}],[seen],who));assert.equal(denied.status,404);assert.equal(denied.extras,undefined);
});

test('exclusion of two connected objects and deleteLink followed by deleteObject are atomic',async()=>{
  for(const suffix of ['ONE','TWO','THREE']){await create('S-PAIR-A-'+suffix);await create('S-PAIR-B-'+suffix);const refs=[await readRef(w,owner(),'supplier:S-PAIR-A-'+suffix),await readRef(w,owner(),'supplier:S-PAIR-B-'+suffix)];
    await w.run(A,async s=>unwrap(await w.ontology.linkObjects(s,owner(),{source:refs[0]!.objectId,target:refs[1]!.objectId,relation:'peers'},ctx)));
    const spec:RulesActionDefinitionRequest=suffix==='ONE'?{actionId:'delete-pair-'+next(),parameters:[{name:'all',kind:'objectList',typeId:'supplier',required:true}],rules:[{kind:'deleteObject',target:'all'}]}:{actionId:'unlink-delete-'+next(),parameters:[{name:'a',kind:'object',typeId:'supplier',required:true},{name:'b',kind:'object',typeId:'supplier',required:true}],rules:[{kind:'deleteLink',source:'a',target:'b',relation:'peers'},{kind:'deleteObject',target:'b'}]};
    if(suffix==='THREE')spec.rules.splice(1,0,{kind:'createLink',source:'a',target:'b',relation:'peers'});
    await register(spec);const inputs:ActionInputs[]=suffix==='ONE'?[{all:{objects:refs}}]:[{a:{object:refs[0]!},b:{object:refs[1]!}}];
    await execute(spec.actionId,inputs,refs);for(const ref of suffix==='ONE'?refs:[refs[1]!])assert.equal(unwrap(await w.run(A,s=>w.ontology.getObject(s,owner(),ref.objectId,ctx))).state,'tombstone');
  }
});

test('404 without nomes/valores: forbidden writing property and object; revocation is valid in GET and replay',async()=>{
  const spec=modifySpec();spec.submissionCriteria=[{condition:{left:{user:'id'},operator:'is',right:{static:str('revoker')}},failureMessage:'mensagem protegida'}];await register(spec);
  const ref=await readRef(w,owner(),'delivery:ENT-02');const input=[{deliveries:{objects:[ref]},date:day('2026-11-20')}];
  const denied=await refusalOf(propose(spec.actionId,input,[ref],human('lia',A,['readers'])));assert.equal(denied.status,404);assert.equal(denied.extras,undefined);
  const viewer=human('revoker',A,['modelers']);
  const p=await propose(spec.actionId,input,[ref],viewer,'revocation-key');
  await w.rule(A,{policyId:'modelers-types',subject:{kind:'group',id:'modelers'},resource:{kind:'object-type'},operations:['create','read','write'],allowedColumns:['deliveryId']});
  assert.equal((await refusalOf(w.run(A,s=>w.actions.getProposal(s,viewer,p.value.ref.id,ctx)))).status,404);
  assert.equal((await refusalOf(propose(spec.actionId,input,[ref],viewer,'revocation-key'))).status,404);
});

test('Approving legacy set also requires writing of property',async()=>{
  await w.rule(A,{policyId:'readers-actions',subject:{kind:'group',id:'readers'},resource:{kind:'action'},operations:['read','approve']});
  await w.register(A);const p=await flow(w).propose(human('ana',A,['planners']));
  const denied=await refusalOf(flow(w).approve(human('lia',A,['readers']),p));assert.equal(denied.status,404);
});


test('Clear value nullable: prior/Approve preserve note up to Apply; legacy/Rules, permission and nonnullable',async()=>{
 const me=owner(),head=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,me,'delivery','current',ctx)));
 const body=fixtureTypes({tenantId:A,workspaceId:WS},{...fixtureDatasets,deliveries:head.projection.source.resource.id}).delivery;
 body.properties.push({column:{name:'inspection_note',type:'string',nullable:true},owner:'operational',derivation:null});
 unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,me,'delivery',body,Number(head.ref.version.slice(1)),'note-property',ctx)));
 const get=()=>w.run(A,s=>w.ontology.getObject(s,me,'delivery:ENT-05',ctx)).then(unwrap);
 let record=await get();unwrap(await w.run(A,s=>w.ontology.writeOperational(s,me,record.object.objectId,{inspection_note:str('rt8')},record.object.revision,ctx)));record=await get();
 const legacy=unwrap(await w.run(A,s=>w.actions.createDefinition(s,me,{actionId:'clear-note-legacy',input:{schemaVersion:'v1',columns:[{name:'target',type:'string',nullable:false},{name:'note',type:'string',nullable:true}]},step:{kind:'set',target:{parameter:'target',typeId:'delivery'},property:'inspection_note',value:{parameter:'note'}}},null,'note-legacy',ctx)));
 const p=unwrap(await w.run(A,s=>w.actions.createProposal(s,me,{definition:legacy.value.ref,input:{target:str(record.object.objectId),note:{type:'null',value:null}},readSet:[record.object]},'clear-legacy',ctx)));
 assert.deepEqual((await get()).properties.inspection_note,str('rt8'),'pre-emptive');const a=await flow(w).approve(me,p);assert.deepEqual((await get()).properties.inspection_note,str('rt8'),'approval not cleaned');assert.equal((await flow(w).invoke(me,p,a)).value.state,'committed');assert.deepEqual((await get()).properties.inspection_note,{type:'null',value:null});
 record=await get();unwrap(await w.run(A,s=>w.ontology.writeOperational(s,me,record.object.objectId,{inspection_note:str('rt9')},record.object.revision,ctx)));record=await get();
 const spec:RulesActionDefinitionRequest={actionId:'clear-note-rules',parameters:[{name:'item',kind:'object',typeId:'delivery',required:true}],rules:[{kind:'modifyObject',target:'item',properties:{inspection_note:{static:{type:'null',value:null}}}}]};await register(spec);
 const q=await propose(spec.actionId,[{item:{object:record.object}}],[record.object]);assert.deepEqual(q.value.edits?.[0]?.properties.inspection_note,{type:'null',value:null});const qa=await flow(w).approve(me,q);await flow(w).invoke(me,q,qa);assert.deepEqual((await get()).properties.inspection_note,{type:'null',value:null});
 const strict={...spec,actionId:'note-no-null',parameters:[...spec.parameters,{name:'note',kind:'value' as const,column:{name:'note',type:'string' as const,nullable:false},required:true}],rules:[{kind:'modifyObject' as const,target:'item',properties:{inspection_note:{parameter:'note'}}}]};await register(strict);record=await get();assert.equal((await refusalOf(propose(strict.actionId,[{item:{object:record.object},note:{type:'null',value:null}}],[record.object]))).status,400);
 await w.rule(A,{policyId:'note-readers',subject:{kind:'group',id:'readers'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:['deliveryId','inspection_note']});
 const reader=human('lia',A,['readers']),seen=await readRef(w,reader,record.object.objectId);assert.equal((await refusalOf(propose(spec.actionId,[{item:{object:seen}}],[seen],reader))).status,404,'read without unspoken writing');assert.deepEqual((await get()).properties.inspection_note,{type:'null',value:null});
});
