import { Denied, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { ActionCondition, ActionEdit, ActionInputs, ActionParameter, ActionValueSource, ObjectRecord, ObjectRef, ObjectTypeVersion, RulesActionDefinitionRequest, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { objectIdOf, relationIdOf, typeOfObjectId, assertOntologyColumn, actionWritable, actionsAllowed, capabilityOff, editOff } from '@datacube/ontology';
import type { InterfaceParameter, RulesSpec } from './rules-model.ts';
import { isInterfaceParameter } from './rules-model.ts';
import { acceptsValue,invalidParameter } from './values.ts';
import type { Runtime, ActionsContext } from './runtime.ts';
import { audit, authorize, trail } from './runtime.ts';
import type { ProposalRow, StoredFunctionRun } from './model.ts';
import { limits } from './model.ts';
import { isFunctionRule, runKey, translateFunctionEdits } from './function-rules.ts';

const invalid = (field='rules',reason:'invalid'|'required'='invalid') => new Refusal(400,'invalid_schema',[{field,reason}]);
const conflict = () => new Refusal(409,'revision_conflict',[{field:'readSet',reason:'conflict'}]);
const nil: TypedValue={type:'null',value:null};
export const isRulesRequest=(v:unknown):v is RulesActionDefinitionRequest=>!!v && typeof v==='object' && 'rules' in v;

export async function checkRulesDefinition(rt:Runtime,s:TenantSession,who:ResolvedIdentity,value:unknown,ctx:ActionsContext):Promise<RulesSpec | Denied> {
  if(!value || typeof value!=='object')throw invalid();
  for(const closed of ['externalEffects','automation','approval','compensation'])if(closed in value)throw new Refusal(422,'capability_unsupported',[{field:closed,reason:'unsupported'}]);
  // Limits depth before recursive AJV.
  const bounded=(v:unknown,depth:number):void=>{if(depth>16)throw invalid();if(Array.isArray(v))v.forEach(x=>bounded(x,depth+1));else if(v && typeof v==='object')Object.values(v).forEach(x=>bounded(x,depth+1));};
  bounded(value,0);
  if(!isValid('RulesActionDefinitionRequest',value))throw invalid();
  const body=value as RulesActionDefinitionRequest;
  if(!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(body.actionId))throw invalid();
  const params=new Map(body.parameters.map(p=>[p.name,p]));
  if(params.size!==body.parameters.length)throw invalid();
  const types=new Map<string,ObjectTypeVersion>();
  for(const typeId of new Set([...body.parameters.flatMap(p=>p.kind!=='value'&&'typeId' in p?[p.typeId]:[]),...body.rules.filter(r=>r.kind==='createObject').map(r=>r.typeId)])) {
    const t=await rt.ontology.getTypeVersion(s,who,typeId,'current',trail(ctx));
    if(t instanceof Denied)return hidden();
    types.set(typeId,t);
  }
  // Actions on interfaces (Palantir Foundry): the parameter fixes the interface version; the affected types are those that implement it in this version and who
  // publishes it reads. Each one enters typeVersions and the interface properties have seen the type properties by implementation.
  const faces=new Map<string,{common:{displayName:string;properties:{column:{name:string}}[]};implementers:ObjectTypeVersion[]}>();
  for(const p of body.parameters){
    if(!isInterfaceParameter(p)||faces.has(faceKey(p)))continue;
    const common=await rt.ontology.getInterface(s,who,p.interfaceId,trail(ctx),p.interfaceVersion);
    if(common instanceof Denied)return hidden();
    const implementers=await rt.ontology.implementingTypes(s,who,p.interfaceId,p.interfaceVersion,trail(ctx));
    if(!implementers.length)throw new Refusal(422,'invalid_schema',[{field:p.name,reason:'invalid'}],{message:`No object type that you can read implements ${common.displayName} ${p.interfaceVersion}.`});
    faces.set(faceKey(p),{common,implementers});
    for(const t of implementers)types.set(t.ref.id,t);
  }
  const faceOf=(p:InterfaceParameter)=>faces.get(faceKey(p))!;
  const source=(src:ActionValueSource):void=>{
    if('parameter' in src){const p=params.get(src.parameter);if(!p)throw invalid();if(src.property){if(p.kind==='value')throw invalid();
      if(isInterfaceParameter(p)){if(!faceOf(p).common.properties.some(v=>v.column.name===src.property))throw invalid();}
      else if(!types.get(p.typeId)!.properties.some(v=>v.column.name===src.property))throw hidden().refusal;}}
  };
  // Link rules and Functions do not accept interface parameter (in Foundry: link by interface link restrictions; Functions do not).
  const typed=(name:string)=>{const p=params.get(name);if(!p||p.kind==='value')throw invalid();if(isInterfaceParameter(p))throw new Refusal(422,'capability_unsupported',[{field:'rules',reason:'unsupported'}],{message:'Link rules cannot use an interface parameter. Use a parameter of an object type.'});return p;};
  for(let at=0;at<body.parameters.length;at++){
    const p=body.parameters[at]!;
    if(p.kind==='value'){
      if(p.name!==p.column.name)throw invalid();
      assertOntologyColumn(p.column);
      if(p.default){const d=p.default;source(d);if('parameter' in d && (!d.property || body.parameters.findIndex(v=>v.name===d.parameter)>=at))throw invalid();}
      // List of options (Foundry: multiple choice): only simple types, each value accepted by column, without repetition; the fixed default value needs to be in it.
      if(p.allowedValues){
        if(!optionTypes.has(p.column.type))throw invalid();
        const listed=new Set<string>();
        for(const option of p.allowedValues){if(option.type==='null'||!acceptsValue(p.column,option))throw invalid();const k=digest(option);if(listed.has(k))throw invalid();listed.add(k);}
        if(p.default&&'static' in p.default&&p.default.static.type!=='null'&&!listed.has(digest(p.default.static)))throw invalid();
      }
    }
    // "Show when": the parameter you control comes before, is of simple value and its default (if any) is fixed, for the form and the server decide the
    // same; the value of the condition is accepted by the column and, with a list of options, is one of them.
    if(p.visibleWhen){
      const w=p.visibleWhen,from=body.parameters.findIndex(v=>v.name===w.parameter),c=body.parameters[from];
      if(!c||from>=at||c.kind!=='value'||!visibilityTypes.has(c.column.type)||(c.default&&!('static' in c.default))||w.value.type==='null'||!acceptsValue(c.column,w.value))throw invalid();
      if(c.allowedValues&&!c.allowedValues.some(option=>compare(option,w.value)===0))throw invalid();
    }
  }
  const objectParam=(name:string)=>{const p=params.get(name);if(!p || p.kind==='value')throw invalid();return p;};
  const pinned=new Map<string,string>();
  for(const rule of body.rules){
    if(rule.kind==='createObject'){source(rule.primaryKey);Object.values(rule.properties).forEach(source);for(const l of rule.links??[])typed(l.target);}
    else if(rule.kind==='modifyObject'&&isInterfaceParameter(objectParam(rule.target))){
      const p=objectParam(rule.target) as InterfaceParameter,{common,implementers}=faceOf(p);
      for(const [name,src] of Object.entries(rule.properties)){
        // Only interface property; and at least one type that implements it links to a property that Actions changes. Type without the link refuses to propose.
        if(!common.properties.some(v=>v.column.name===name))throw invalid();
        if(!implementers.some(t=>{const local=mappedProperty(t,p,name);return !!local&&t.properties.some(v=>v.column.name===local)&&actionWritable(t,local);}))
          throw new Refusal(422,'invalid_schema',[{field:'rules',reason:'invalid'}],{message:`No object type that implements ${common.displayName} maps "${name}" to a property that Actions can change.`});
        source(src);
      }
    }
    else if(rule.kind==='modifyObject'){
      const p=objectParam(rule.target) as Exclude<ReturnType<typeof objectParam>,InterfaceParameter>,t=types.get(p.typeId)!;
      for(const [name,src] of Object.entries(rule.properties)){
        const property=t.properties.find(v=>v.column.name===name);
        if(!property)return hidden();
        // DAT-248 (ONT-07): "Users can edit through actions" disconnected on the property refuses the rule with the name (the application checks again).
        const off=editOff(t,name);if(off)throw off;
        // Operational, or editable source: the user edit is in the object and is above the table (Palantir, "Apply user edits").
        if(!actionWritable(t,name))throw invalid();
        source(src);
      }
    } else if(rule.kind==='deleteObject')objectParam(rule.target);
    else if(isFunctionRule(rule)){
      const unsupported=(message:string)=>new Refusal(422,'invalid_schema',[{field:'rules',reason:'invalid'}],{message});
      if(!rt.functions)throw new Refusal(422,'capability_unsupported',[{field:'rules',reason:'unsupported'}]);
      const sig=await rt.functions.inspect(s,who,rule.functionId,rule.version,ctx);
      if(!sig)return hidden();
      if(sig.deprecated)throw unsupported('This Function is deprecated. Pick another Function or version.');
      if(sig.output.type!=='ontologyEdits')throw unsupported('This Function does not return a list of changes, so it cannot calculate a rule.');
      if(pinned.get(rule.functionId)!==undefined&&pinned.get(rule.functionId)!==rule.version)throw unsupported('An Action can use only one version of the same Function.');
      pinned.set(rule.functionId,rule.version);
      if(Object.keys(rule.arguments).some(n=>!sig.parameters.some(p=>p.name===n)))throw unsupported('A rule passes an argument the Function does not have.');
      for(const fp of sig.parameters){
        const a=rule.arguments[fp.name];if(!a)throw unsupported('The Function needs an argument that the rule does not fill.');
        if('static' in a){if(fp.type==='object'||fp.type==='objectList'||a.static.type!==fp.type)throw unsupported('A fixed argument does not match the Function parameter type.');continue;}
        const ap=params.get(a.parameter);if(!ap)throw invalid();
        if(isInterfaceParameter(ap))throw unsupported('Actions on interfaces cannot be used with Functions.');
        const okType=fp.type==='object'||fp.type==='objectList'?ap.kind===fp.type&&ap.typeId===fp.objectType:ap.kind==='value'&&ap.column.type===fp.type;
        if(!okType)throw unsupported('An Action parameter does not match the Function parameter type.');
      }
    }
    else {const a=typed(rule.source),b=typed(rule.target);if(!types.get(a.typeId)!.relations.some(r=>r.name===rule.relation && r.targetType.id===b.typeId))throw invalid();}
  }
  const usesGroups=(c:ActionCondition):boolean=>'conditions' in c?c.conditions.some(usesGroups):[c.left,c.right].some(v=>'user' in v&&v.user==='groups');
  const condition=(c:ActionCondition,depth=0):void=>{
    if(depth>8)throw invalid();
    if('conditions' in c){if(c.operator==='none' && usesGroups(c))throw invalid();c.conditions.forEach(v=>condition(v,depth+1));}
    else {source(c.left);source(c.right);if([c.left,c.right].some(v=>'user' in v && v.user==='groups') && !['includes','includes any','is included in'].includes(c.operator))throw invalid();}
  };
  for(const c of body.submissionCriteria??[])condition(c.condition);
  const writable=new Map<string,{typeId:string;property:string;owner:'operational'|'source';effect:'local'|'writeback'}>();
  const writes=(t:ObjectTypeVersion,property:string)=>{const source=t.properties.find(v=>v.column.name===property)?.owner==='source';writable.set(t.ref.id+':'+property,source?{typeId:t.ref.id,property,owner:'source',effect:'writeback'}:{typeId:t.ref.id,property,owner:'operational',effect:'local'});};
  for(const r of body.rules)if(r.kind==='modifyObject'){
    const p=objectParam(r.target);
    // Interface: the property of each type that implementation connects to the interface (only those that Actions change).
    if(isInterfaceParameter(p)){for(const t of faceOf(p).implementers)for(const name of Object.keys(r.properties)){const local=mappedProperty(t,p,name);if(local&&t.properties.some(v=>v.column.name===local)&&actionWritable(t,local))writes(t,local);}}
    else for(const property of Object.keys(r.properties))writes(types.get(p.typeId)!,property);
  }
  if(faces.size&&body.rules.some(isFunctionRule))throw new Refusal(422,'invalid_schema',[{field:'rules',reason:'invalid'}],{message:'Actions on interfaces cannot be used with Functions.'});
  const effects=body.effects??[];
  if(effects.length){
    if(!rt.notifications)throw new Refusal(422,'capability_unsupported',[{field:'effects',reason:'unsupported'}]);
    if(new Set(effects.map(e=>e.destinationId)).size!==effects.length)throw invalid();
    // Only destination that the person can use enters the definition: the server rechecks each shipment.
    for(const e of effects)if(!await rt.notifications.destinationType(s,who,e.destinationId,ctx))throw new Refusal(422,'invalid_schema',[{field:'effects',reason:'invalid'}],{message:'You cannot use one of the chosen notification destinations.'});
  }
  // Form Sections (Foundry: form sections): unique id and title per section, parameters that exist and each parameter in a section at most.
  const sections=body.sections??[];
  {const ids=new Set<string>(),placed=new Set<string>();
   for(const section of sections){
    if(ids.has(section.id)||!section.displayName.trim())throw invalid('sections');ids.add(section.id);
    for(const name of section.parameters){if(!params.has(name)||placed.has(name))throw invalid('sections');placed.add(name);}
   }}
  // Writeback (Foundry: editions are in the writeback dataset of type): any type that Action changes needs to have this dataset, visible to those who
  // publish. In a type with writeback, ontology only accepts Modify (create, delete and links are rejected in the application), and a Function can
  // return any edit: so only Modify rules enter here. Applied edits enter the writeback queue in the same transaction.
  if(body.writeback){
    const refuse=(message:string)=>new Refusal(422,'invalid_schema',[{field:'writeback',reason:'invalid'}],{message});
    if(body.rules.some(r=>r.kind!=='modifyObject'))throw refuse('Writeback works with Modify object rules only. Remove the other rules or turn writeback off.');
    for(const typeId of new Set([...writable.values()].map(v=>v.typeId))){
      const t=types.get(typeId)!;
      if(!t.projection.writeback)throw refuse(`${t.displayName??typeId} has no writeback dataset that you can read. Create it in the Datasources tab of the object type first.`);
    }
  }
  // Online editing (Foundry: inline edits in the object table): a single object parameter (one object of one type), only Modify rules on it and at
  // least one property whose new value comes directly from a value parameter. The cell of this property opens this Action with the object and value.
  if(body.inlineEdits){
    const refuse=(message:string)=>new Refusal(422,'invalid_schema',[{field:'inlineEdits',reason:'invalid'}],{message});
    const targets=body.parameters.filter(p=>p.kind!=='value'),target=targets[0];
    if(targets.length!==1||!target||target.kind!=='object'||isInterfaceParameter(target))throw refuse('Inline editing needs exactly one parameter that takes one object of an object type.');
    if(body.rules.some(r=>r.kind!=='modifyObject'||r.target!==target.name))throw refuse('Inline editing works with Modify object rules on that object only.');
    if(!body.rules.some(r=>r.kind==='modifyObject'&&Object.values(r.properties).some(v=>'parameter' in v&&!v.property&&params.get(v.parameter)?.kind==='value')))throw refuse('Inline editing needs a property whose new value comes from a value parameter.');
  }
  return {...(effects.length?{effects}:{}),...(sections.length?{sections}:{}),...(body.writeback?{writeback:true}:{}),...(body.inlineEdits?{inlineEdits:true}:{}),...(body.displayName?.trim()?{displayName:body.displayName.trim()}:{}),writableProperties:[...writable.values()],actionId:body.actionId,parameters:body.parameters.map(named),rules:body.rules,submissionCriteria:body.submissionCriteria??[],typeVersions:Object.fromEntries([...types].map(([id,t])=>[id,t.ref.version])),
    invariants:['no-external-effects',...(body.separationOfDuties?['separation-of-duties']:[])],preconditions:['complete-read-set','all-edits-authorized'],proposalTtlSeconds:body.proposalTtlSeconds??limits.proposalTtl.default,approvalTtlSeconds:body.approvalTtlSeconds??limits.approvalTtl.default,timeoutSeconds:body.timeoutSeconds??30};
}

const faceKey=(p:InterfaceParameter)=>`${p.interfaceId}\n${p.interfaceVersion}`;
/** Property of the type that implementation links to the interface property (visible to those who read the type); undefined when it does not connect. */
const mappedProperty=(t:ObjectTypeVersion,p:InterfaceParameter,name:string):string|undefined=>t.interfaceImplementations?.find(v=>v.interface.id===p.interfaceId&&v.interface.version===p.interfaceVersion)?.properties[name];

// Empty display name is not saved: the screen falls into technical name.
/** Types where the list of options makes sense (the form shows a selector). */
const optionTypes=new Set(['string','integer','decimal','date','timestamp']);
const named=(p:ActionParameter):ActionParameter=>{const {displayName,...rest}=p;return (displayName?.trim()?{...rest,displayName:displayName.trim()}:rest) as ActionParameter;};

type Operand=TypedValue | TypedValue[];
function compare(a:TypedValue,b:TypedValue):number | null {
  if(a.type!==b.type || a.type==='null')return a.type===b.type?0:null;
  if((a.type==='decimal'||a.type==='integer') && (b.type==='decimal'||b.type==='integer')){
    const [ai,af='']=a.value.split('.'),[bi,bf='']=b.value.split('.');const scale=Math.max(af.length,bf.length);
    const n=BigInt(ai!+af.padEnd(scale,'0')),m=BigInt(bi!+bf.padEnd(scale,'0'));return n<m?-1:n>m?1:0;
  }
  if(a.type==='timestamp' && b.type==='timestamp')return Math.sign(Date.parse(a.value)-Date.parse(b.value));
  if(a.type==='double'&&b.type==='double')return Math.sign(Number(a.value)-Number(b.value));
  if(typeof a.value==='object'||typeof b.value==='object')return digest(a)===digest(b)?0:null;
  if(typeof a.value!==typeof b.value)return null;
  return a.value!<b.value!?-1:a.value!>b.value!?1:0;
}
/** Show when accepts a list option or a yes/no value. It uses a simple comparison without rich values. */
const visibilityTypes=new Set([...optionTypes,'boolean']);
/**
 * * Conditional visibility (Foundry: "Show when"): the field appears when the previous parameter is (or is not) the value. It is worth the value that the parameter
 * has in the proposal (the sent or the default). No value, "is" is false and "is not" is true.
 */
function visible(p:ActionParameter,input:ActionInputs):boolean {
  const w=p.visibleWhen;if(!w)return true;
  const v=input[w.parameter],same=!!v&&'type' in v&&compare(v,w.value)===0;
  return w.operator==='is'?same:!same;
}
function evaluate(c:ActionCondition,source:(v:ActionValueSource)=>Operand):boolean {
  if('conditions' in c){const values=c.conditions.map(v=>evaluate(v,source));return c.operator==='all'?values.every(Boolean):c.operator==='any'?values.some(Boolean):!values.some(Boolean);}
  const a=source(c.left),b=source(c.right);const aa=Array.isArray(a)?a:[a],bb=Array.isArray(b)?b:[b];
  const equal=(x:TypedValue,y:TypedValue)=>compare(x,y)===0;
  switch(c.operator){
    case 'is':return !Array.isArray(a)&&!Array.isArray(b)&&equal(a,b);
    case 'is not':return !Array.isArray(a)&&!Array.isArray(b)&&!equal(a,b);
    case 'is less than':return !Array.isArray(a)&&!Array.isArray(b)&&compare(a,b)===-1;
    case 'is greater than or equals':{const n=!Array.isArray(a)&&!Array.isArray(b)?compare(a,b):null;return n!==null&&n>=0;}
    case 'includes':case 'includes any':case 'is included in':return aa.some(x=>bb.some(y=>equal(x,y)));
    case 'each is':return aa.every(x=>bb.length===1&&equal(x,bb[0]!));
    case 'each is not':return aa.every(x=>bb.every(y=>!equal(x,y)));
  }
}

export interface Plan {inputs:ActionInputs[]; edits:ActionEdit[]; readProperties:Record<string,string[]>}
/** Solves everything about the state prior to Action. No rule sees writing of a previous rule as parameter. */
export async function planRules(rt:Runtime,s:TenantSession,who:ResolvedIdentity,spec:RulesSpec,inputs:ActionInputs[],readSet:ObjectRef[],ctx:ActionsContext,resolveDefaults=true,runs:Record<string,StoredFunctionRun>={}):Promise<Plan | Denied> {
  if(!Array.isArray(inputs)||inputs.length<1||inputs.length>100||readSet.length>1000)throw invalid();
  // Propose/invoke of not imply read: a hidden definition must not disclose its parameter names.
  const readable=!(await authorize(rt,s,who,spec.actionId,'read',ctx) instanceof Denied);
  const parameterInvalid=(field:string,reason:'invalid'|'required'='invalid')=>readable?invalidParameter(field,reason):invalid();
  const entries=new Map(readSet.map(r=>[r.objectId,r]));
  if(entries.size!==readSet.length)throw invalid();
  const records=new Map<string,ObjectRecord>();const needed=new Map<string,Set<string>>();
  const read=async(ref:ObjectRef):Promise<ObjectRecord>=>{
    if(ref.resource.tenantId!==s.tenantId || ref.resource.workspaceId!==who.principal.workspaceId || ref.resource.kind!=='object' || ref.resource.id!==ref.objectId || typeOfObjectId(ref.objectId)!==ref.typeId)throw hidden().refusal;
    const entry=entries.get(ref.objectId);if(!entry || entry.revision!==ref.revision)throw invalid();
    let r=records.get(ref.objectId);
    if(!r){const found=await rt.ontology.getObject(s,who,ref.objectId,trail(ctx));if(found instanceof Denied)throw hidden().refusal;r=found;records.set(ref.objectId,r);needed.set(ref.objectId,new Set());}
    if(r.state==='tombstone' || r.object.revision!==entry.revision)throw conflict();return r;
  };
  try {
    for(const ref of readSet)await read(ref);
    const edits:ActionEdit[]=[];let editBytes=0;const resolved:ActionInputs[]=[];const created=new Set<string>();const deleted=new Set<string>();
    const criteriaChecks:Array<()=>boolean>=[];
    const dropLinks=async(objectId:string):Promise<Denied|void>=>{
      let cursor:string|undefined;
      do {
        const links=await rt.ontology.listRelations(s,who,objectId,{limit:100,...(cursor?{cursor}:{})},trail(ctx));
        if(links instanceof Denied)return hidden();
        for(const link of links.items){await read(link.source);await read(link.target);current.add({kind:'deleteLink',typeId:link.source.typeId,objectId:link.source.objectId,targetId:link.target.objectId,relation:link.relationType,relationRevision:link.revision,implicit:true,properties:{}});}
        cursor=links.nextCursor??undefined;
      }while(cursor);
    };
    let current:{add:(e:Omit<ActionEdit,'entry'|'rule'>)=>void}={add:()=>{}};
    // Actions on interfaces: each object solves for its concrete type. The type needs to be among the definition (typeVersions) and implement AGORA
    // the interface in the fixed version; the implementation connects each interface property to the type (only those that ask read).
    const bindings=new Map<string,{properties:Record<string,string>;typeName:string}>();
    const bind=async(p:InterfaceParameter,typeId:string):Promise<void>=>{
      const key=`${p.name}\n${typeId}`;if(bindings.has(key))return;
      // Those who propose and approve read the concrete type; the interface itself is read by those who publish the Action.
      const implementation=await rt.ontology.interfaceImplementation(s,who,typeId,p.interfaceId,p.interfaceVersion,trail(ctx));if(implementation instanceof Denied)throw hidden().refusal;
      if(!implementation||!(typeId in spec.typeVersions))throw readable?new Refusal(422,'invalid_schema',[{field:p.name,reason:'invalid'}],{message:!implementation?`${typeId} does not implement the interface of "${p.displayName??p.name}" in the version this Action uses.`:`${implementation.displayName} is not one of the object types of this Action. Publish a new version of the Action to include the types that implement the interface now.`}):invalid();
      bindings.set(key,{properties:implementation.properties,typeName:implementation.displayName});
    };
    /** Property name in the object: the type, or the implementation connects to the interface property. No connection, refusal (nothing is saved). */
    const localOf=(parameter:string,objectId:string,property:string):string=>{
      const p=spec.parameters.find(x=>x.name===parameter);if(!p||!isInterfaceParameter(p))return property;
      const bound=bindings.get(`${parameter}\n${typeOfObjectId(objectId)}`);if(!bound)throw invalid();
      const local=bound.properties[property];
      // Those who do not read the definition do not know the name of the property (as in the parameters).
      if(!local)throw readable?new Refusal(422,'invalid_schema',[{field:parameter,reason:'invalid'}],{message:`${bound.typeName} does not map the interface property "${property}". Map it in the interface implementation of ${bound.typeName} or choose objects of another type.`,objects:[objectId]}):invalid();
      return local;
    };
    const localize=(parameter:string,objectId:string,properties:Record<string,TypedValue>)=>Object.fromEntries(Object.entries(properties).map(([name,value])=>[localOf(parameter,objectId,name),value]));
    for(let entry=0;entry<inputs.length;entry++){
      const input=structuredClone(inputs[entry]!);if(!isValid('ActionInputs',input))throw invalid();
      if(Object.keys(input).some(name=>!spec.parameters.some(p=>p.name===name)))throw invalid();
      const ids=(name:string):string[]=>{const v=input[name];if(!v)throw invalid();return 'object' in v?[v.object.objectId]:'objects' in v?v.objects.map(o=>o.objectId):(()=>{throw invalid();})();};
      for(const p of spec.parameters){
        if(p.kind==='value')continue;
        // With "Show when", the obligation is conferred after the values (the condition depends on them).
        const v=input[p.name];if(!v){if(p.required&&!p.visibleWhen)throw parameterInvalid(p.name,'required');continue;}
        const refs=p.kind==='object'&&'object' in v?[v.object]:p.kind==='objectList'&&'objects' in v?v.objects:null;
        if(!refs || refs.length>1000 || new Set(refs.map(r=>r.objectId)).size!==refs.length)throw parameterInvalid(p.name);
        for(const ref of refs){
          if(isInterfaceParameter(p)){if(typeOfObjectId(ref.objectId)!==ref.typeId)throw parameterInvalid(p.name);await bind(p,ref.typeId);}
          else if(ref.typeId!==p.typeId)throw parameterInvalid(p.name);
          await read(ref);
        }
        input[p.name]=p.kind==='object'?{object:records.get(refs[0]!.objectId)!.object}:{objects:refs.map(ref=>records.get(ref.objectId)!.object)};
      }
      const source=(v:ActionValueSource):Operand=>{
        if('static' in v)return v.static;
        if('user' in v)return v.user==='id'?{type:'string',value:who.principal.subjectId}:who.principal.groups.filter(g=>!who.delegate||who.delegate.groups.includes(g)).map(value=>({type:'string',value}));
        const value=input[v.parameter];if(!value)return nil;
        if(v.property){const values=ids(v.parameter).map(id=>{const r=records.get(id)!,local=localOf(v.parameter,id,v.property!);if(!(local in r.properties))throw hidden().refusal;needed.get(id)!.add(local);return r.properties[local]!;});return 'objects' in value?values:values[0]??nil;}
        if('object' in value)return {type:'string',value:value.object.objectId};
        if('objects' in value)return value.objects.map(o=>({type:'string',value:o.objectId}));
        return value;
      };
      const scalar=(v:ActionValueSource):TypedValue=>{const out=source(v);if(Array.isArray(out))throw invalid();return out;};
      // Hidden field ("Show when" false): those who propose do not fill it (value sent is refused), is not mandatory and keeps the pattern if any.
      // In execution (resolveDefaults=false) the entry is already resolved in the proposal.
      const sent=inputs[entry]!,shown=(p:ActionParameter)=>visible(p,input);
      for(const p of spec.parameters)if(p.kind==='value'){
        if(resolveDefaults&&p.name in sent&&!shown(p))throw parameterInvalid(p.name);
        if(!(p.name in input)&&p.default&&resolveDefaults)input[p.name]=scalar(p.default);
        const v=input[p.name];if(!v){if(p.required&&shown(p))throw parameterInvalid(p.name,'required');continue;}
        if(!acceptsValue(p.column,v))throw parameterInvalid(p.name);
        if(p.allowedValues&&v.type!=='null'&&!p.allowedValues.some(option=>digest(option)===digest(v)))throw parameterInvalid(p.name);
      }
      for(const p of spec.parameters)if(p.kind!=='value'&&p.visibleWhen){
        if(!shown(p)){if(resolveDefaults&&p.name in sent)throw parameterInvalid(p.name);}
        else if(p.required&&!input[p.name])throw parameterInvalid(p.name,'required');
      }
      for(let rule=0;rule<spec.rules.length;rule++){
        const r=spec.rules[rule]!;
        const properties='properties' in r&&!isFunctionRule(r)?Object.fromEntries(Object.entries(r.properties).map(([n,v])=>[n,scalar(v)])):{};
        const add=(e:Omit<ActionEdit,'entry'|'rule'>)=>{const edit={...e,entry,rule};editBytes+=Buffer.byteLength(JSON.stringify(edit));edits.push(edit);if(edits.length>1000||editBytes>1048576)throw new Refusal(422,'capability_unsupported',[{field:'inputs',reason:'unsupported'}]);};
        if(isFunctionRule(r)){
          const run=runs[runKey(entry,rule)];if(!run||run.functionId!==r.functionId||run.version!==r.version)throw invalid();
          current={add};
          const done=await translateFunctionEdits(rt,s,who,run,{entry,rule,records,created,deleted,add,dropLinks},ctx);if(done instanceof Denied)return done;
        } else if(r.kind==='createObject'){
          const type=await rt.ontology.getTypeVersion(s,who,r.typeId,'current',trail(ctx));if(type instanceof Denied)return hidden();
          const key=scalar(r.primaryKey);if(key.type!=='string'&&key.type!=='integer')throw invalid();
          const objectId=objectIdOf(r.typeId,key.value);if(created.has(objectId)||records.has(objectId)||deleted.has(objectId))throw invalid();created.add(objectId);
          add({kind:r.kind,typeId:r.typeId,objectId,properties:{...properties,[type.identifierProperty]:key}});
          for(const link of r.links??[])for(const targetId of ids(link.target))add({kind:'createLink',typeId:r.typeId,objectId,targetId,relation:link.relation,relationRevision:null,properties:{}});
        } else if(r.kind==='modifyObject'||r.kind==='deleteObject'){
          for(const objectId of ids(r.target)){
            if(created.has(objectId)||deleted.has(objectId))throw invalid();
            if(r.kind==='deleteObject'){
              deleted.add(objectId);
              current={add};const dropped=await dropLinks(objectId);if(dropped instanceof Denied)return dropped;
            }
            add({kind:r.kind,typeId:typeOfObjectId(objectId)!,objectId,properties:localize(r.target,objectId,properties)});
          }
        } else {
          for(const objectId of ids(r.source))for(const targetId of ids(r.target)){
            if(deleted.has(objectId)||deleted.has(targetId))throw invalid();
            const rel=await rt.ontology.getRelation(s,who,relationIdOf(r.relation,objectId,targetId),trail(ctx));
            add({kind:r.kind,typeId:typeOfObjectId(objectId)!,objectId,targetId,relation:r.relation,relationRevision:rel instanceof Denied||rel.tombstone?null:rel.revision,properties:{}});
          }
        }
      }
      // Solves sources now to register dependencies even when all/any could shorten.
      const check=(c:ActionCondition):void=>{if('conditions' in c)c.conditions.forEach(check);else{source(c.left);source(c.right);}};
      spec.submissionCriteria.forEach(c=>check(c.condition));
      criteriaChecks.push(()=>spec.submissionCriteria.every(c=>evaluate(c.condition,source)));
      resolved.push(input);
    }
    // Foundry compiles an edit per object: last assignment wins, delete absorbs previous modifiers.
    const compiled:Array<ActionEdit|null>=[];const pending=new Map<string,number>();
    for(const e of edits){
      const index=pending.get(e.objectId),old=index===undefined?undefined:compiled[index];
      if(e.kind==='modifyObject' && old?.kind==='modifyObject'){old.properties={...old.properties,...e.properties};old.steps=[...(old.steps??[{kind:old.kind,entry:old.entry,rule:old.rule}]),{kind:e.kind,entry:e.entry,rule:e.rule}];continue;}
      if(e.kind==='deleteObject' && old?.kind==='modifyObject'){compiled[index!]=null;e.steps=[...(old.steps??[{kind:old.kind,entry:old.entry,rule:old.rule}]),{kind:e.kind,entry:e.entry,rule:e.rule}];}
      if(e.kind==='modifyObject')pending.set(e.objectId,compiled.length);
      compiled.push(e);
    }
    const implicit=new Set<string>();
    const finalEdits=compiled.filter((e):e is ActionEdit=>{if(!e)return false;if(e.implicit){const id=relationIdOf(e.relation!,e.objectId,e.targetId!);if(implicit.has(id))return false;implicit.add(id);}return true;});
    const allowed=await rt.ontology.authorizeActionEdits(s,who,edits,trail(ctx));if(allowed instanceof Denied)return hidden();
    // Capabilities tab "Actions" key: object of type with Off Actions does not enter as parameter (editions the ontology confers when applying).
    // Interface: it is worth the key of each concrete type of objects chosen.
    const typesOn=new Set<string>();
    for(const p of spec.parameters){
      if(p.kind==='value')continue;
      const chosen=resolved.flatMap(input=>{const v=input[p.name];return !v?[]:'object' in v?[v.object.typeId]:'objects' in v?v.objects.map(o=>o.typeId):[];});
      for(const typeId of new Set(chosen)){
        if(typesOn.has(typeId))continue;
        const type=await rt.ontology.getTypeVersion(s,who,typeId,'current',trail(ctx));if(type instanceof Denied)return hidden();
        if(!actionsAllowed(type))throw capabilityOff(type.displayName??typeId,'actions',p.name);
        typesOn.add(typeId);
      }
    }
    // Only after authorizing all objects and columns can the author's written message exit.
    for(let i=0;i<resolved.length;i++)if(!criteriaChecks[i]!()){
      // Re-evaluate individually identifies the first message from the root, preserving the author's order.
      // `only` swaps the list of an object parameter for one object: it serves to find which objects do not meet the criterion.
      const sourceOf=(input:ActionInputs,only?:{parameter:string;objectId:string})=>(v:ActionValueSource):Operand=>{
        if('static' in v)return v.static;if('user' in v)return v.user==='id'?{type:'string',value:who.principal.subjectId}:who.principal.groups.filter(g=>!who.delegate||who.delegate.groups.includes(g)).map(value=>({type:'string',value}));
        const x=input[v.parameter];if(!x)return nil;const all='object' in x?[x.object]:'objects' in x?x.objects:null;
        if(all){const refs=only?.parameter===v.parameter?all.filter(o=>o.objectId===only.objectId):all;const vals=refs.map(o=>v.property?records.get(o.objectId)!.properties[localOf(v.parameter,o.objectId,v.property)]!:({type:'string',value:o.objectId} as TypedValue));return 'objects' in x?vals:vals[0]??nil;}return 'type' in x?x:nil;
      };
      const failed=spec.submissionCriteria.find(c=>!evaluate(c.condition,sourceOf(resolved[i]!)))!;
      // Which objects do not meet the failed root (Foundry shows the message; here it comes with the objects, for the screen to say each one's title).
      // In each condition that failed within all/any, an object enters if, alone in place of its parameter, the condition continues to fail. `none` does not point object.
      const objects=new Set<string>();
      const blame=(c:ActionCondition,input:ActionInputs):void=>{
        if('conditions' in c){if(c.operator!=='none')for(const child of c.conditions)if(!evaluate(child,sourceOf(input)))blame(child,input);return;}
        for(const side of [c.left,c.right]){
          if(!('parameter' in side))continue;
          const x=input[side.parameter],refs=!x?[]:'object' in x?[x.object]:'objects' in x?x.objects:[];
          for(const o of refs)if(!evaluate(c,sourceOf(input,{parameter:side.parameter,objectId:o.objectId})))objects.add(o.objectId);
        }
      };
      for(let j=i;j<resolved.length;j++)if(!evaluate(failed.condition,sourceOf(resolved[j]!)))blame(failed.condition,resolved[j]!);
      await audit(s,who,ctx,{operation:'actions.submission_criteria',resource:{kind:'action',id:spec.actionId},decision:'denied',policyVersion:await currentPolicyVersion(s,who.principal.workspaceId,rt.policy.versionKey),payload:{criterion:digest(failed),entry:i,objects:objects.size}});
      return new Denied(422,'invalid_schema',[{field:'submissionCriteria',reason:'denied'}],{message:failed.failureMessage,...(objects.size?{objects:[...objects].slice(0,100)}:{})});
    }
    return {inputs:resolved,edits:finalEdits,readProperties:Object.fromEntries([...needed].map(([id,names])=>[id,[...names].sort()]))};
  } catch(error){if(error instanceof Refusal && error.status===404)return hidden();throw error;}
}

/** Read-back security of the persistent content, including properties used only in patterns/criteria. */
/** Who only sees the proposal: the one that excluded an object remains readable to those who read its columns (DAT-362). Approving and applying use rulesProposalAccess. */
export async function rulesProposalVisible(rt:Runtime,s:TenantSession,who:ResolvedIdentity,row:ProposalRow,ctx:ActionsContext):Promise<void | Denied>{
  return rt.ontology.authorizeActionEdits(s,who,row.edits??[],trail(ctx),Object.fromEntries(row.read_set.map(entry=>[entry.objectId,row.read_properties?.[entry.objectId]??[]])));
}
export async function rulesProposalAccess(rt:Runtime,s:TenantSession,who:ResolvedIdentity,row:ProposalRow,ctx:ActionsContext):Promise<void | Denied>{
  for(const entry of row.read_set){const r=await rt.ontology.getObject(s,who,entry.objectId,trail(ctx));if(r instanceof Denied || (row.read_properties?.[entry.objectId]??[]).some(n=>!(n in r.properties)))return hidden();}
  return rt.ontology.authorizeActionEdits(s,who,row.edits??[],trail(ctx));
}
