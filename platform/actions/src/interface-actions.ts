import { createHash } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent,finishIdempotent,Denied,hidden } from '@datacube/catalog';
import { Refusal,digest,isValid } from '@datacube/contracts-ts';
import type { ActionInputs,ActionProposal,OntologyColumn } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { acceptsValue } from './values.ts';
import { mediaReadable } from './media-access.ts';
import { getDefinition } from './definitions.ts';
import { createProposal,getProposal } from './proposals.ts';
import type { Runtime,ActionsContext } from './runtime.ts';
import type {Versioned} from './model.ts';

type Contract={name:string;parameters:{column:OntologyColumn;required:boolean}[];required:boolean};
type Binding={definition:import('@datacube/contracts-ts').ResourceRef;receiverParameter:string;parameters:Record<string,string>};
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'actions',reason:'invalid'}]);
const shape=(c:OntologyColumn)=>{const {name,nullable,...rest}=c;return rest;};
export async function validateInterfaceAction(rt:Runtime,s:TenantSession,i:ResolvedIdentity,typeId:string,contract:Contract,binding:Binding,ctx:ActionsContext):Promise<void|Denied>{
 const ref=binding.definition,ws=i.principal.workspaceId;
 if(ref.tenantId!==s.tenantId||ref.workspaceId!==ws||ref.kind!=='action'||!/^v[1-9][0-9]*$/.test(ref.version))throw invalid();
 const pinned=await getDefinition(rt,s,i,ref.id,ref.version,ctx);if(pinned instanceof Denied)return hidden();
 const current=await getDefinition(rt,s,i,ref.id,undefined,ctx);if(current instanceof Denied)return hidden();
 if(current.value.ref.version!==ref.version)throw new Refusal(409,'revision_conflict');
 const input=pinned.value.input;if(!('parameters' in input))throw invalid();
 const objects=input.parameters.filter(p=>p.kind!=='value');
 if(objects.length!==1||objects[0]!.name!==binding.receiverParameter||objects[0]!.kind!=='object'||!('typeId' in objects[0]!)||objects[0]!.typeId!==typeId||!objects[0]!.required)throw invalid();
 const names=Object.keys(binding.parameters),members=new Set(contract.parameters.map(p=>p.column.name));
 if(names.some(k=>!members.has(k))||contract.parameters.some(p=>p.required&&!(p.column.name in binding.parameters))||new Set(Object.values(binding.parameters)).size!==names.length)throw invalid();
 for(const [alias,local] of Object.entries(binding.parameters)){
  const c=contract.parameters.find(p=>p.column.name===alias)!,p=input.parameters.find(p=>p.name===local);
  if(!p||p.kind!=='value'||digest(shape(p.column))!==digest(shape(c.column))||(c.column.nullable&&!p.column.nullable)||(p.required&&!p.default&&!c.required))throw invalid();
 }
 for(const p of input.parameters)if(p.kind==='value'&&p.required&&!p.default&&!Object.values(binding.parameters).includes(p.name))throw invalid();
}
export async function readableInterfaceAction(rt:Runtime,s:TenantSession,i:ResolvedIdentity,binding:Binding,ctx:ActionsContext):Promise<boolean>{
 const ref=binding.definition;if(ref.tenantId!==s.tenantId||ref.workspaceId!==i.principal.workspaceId||ref.kind!=='action')return false;
 return !(await getDefinition(rt,s,i,ref.id,ref.version,ctx) instanceof Denied);
}
export async function createInterfaceProposal(rt:Runtime,s:TenantSession,i:ResolvedIdentity,input:unknown,key:string,ctx:ActionsContext):Promise<Versioned<ActionProposal>|Denied>{
 if(!isValid('InterfaceActionProposalRequest',input))throw invalid();
 const envelope=input as import('@datacube/contracts-ts').InterfaceActionProposalRequest;
 if(envelope.interface.tenantId!==s.tenantId||envelope.interface.workspaceId!==i.principal.workspaceId||envelope.interface.kind!=='object-interface'||envelope.object.resource.tenantId!==s.tenantId||envelope.object.resource.workspaceId!==i.principal.workspaceId)return hidden();
 const payload=digest({workspaceId:i.principal.workspaceId,input}),operation='action.interface.propose';
 const started=await beginIdempotent<{proposalId:string}>(s,i.principal.subjectId,operation,key,payload);
 const resolved=await rt.ontology.resolveInterfaceAction(s,i,input,ctx,!!started.replay);if(resolved instanceof Denied)return resolved;
 const {body,binding,contract}=resolved;
 for(const [key,value] of Object.entries(body.input)){const parameter=contract.parameters.find(p=>p.column.name===key);if(!parameter||!(key in binding.parameters)||!acceptsValue(parameter.column,value))throw invalid();}
 if(!await mediaReadable(rt,s,i,body.input,ctx))return hidden();
 if(contract.parameters.some(p=>p.required&&!(p.column.name in body.input)))throw invalid();
 if(started.replay)return getProposal(rt,s,i,started.replay.proposalId,ctx);
 const values:ActionInputs={[binding.receiverParameter]:{object:body.object}};
 for(const [alias,value] of Object.entries(body.input))values[binding.parameters[alias]!]=value;
 const actionKey=`iface-${createHash('sha256').update(`${i.principal.subjectId}\n${key}`).digest('hex')}`;
 const proposal=await createProposal(rt,s,i,{definition:binding.definition,input:{},inputs:[values],readSet:[body.object]},actionKey,ctx);if(proposal instanceof Denied)return proposal;
 const implementation={tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'object-type',id:body.object.typeId,version:body.implementationVersion};
 const hash=digest(binding);
 await s.query('INSERT INTO acoes.interface_proposals(tenant_id,workspace_id,proposal_id,interface_ref,implementation_ref,binding_digest) VALUES($1,$2,$3,$4,$5,$6)',[s.tenantId,i.principal.workspaceId,proposal.value.ref.id,JSON.stringify(body.interface),JSON.stringify(implementation),hash]);
 await record(s,{principal:i.principal,operation:'action.interface.propose',resource:{kind:'action-proposal',id:proposal.value.ref.id},decision:'allowed',policyVersion:proposal.value.policyVersion,requestId:ctx.requestId,payload:{interface:digest(body.interface),implementation:digest(implementation),binding:hash}});
 await finishIdempotent(s,i.principal.subjectId,operation,key,payload,{proposalId:proposal.value.ref.id});return proposal;
}
