import { Denied,hidden } from '@datacube/catalog';
import { Refusal,isValid,digest } from '@datacube/contracts-ts';
import type { InterfaceActionProposalRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { getInterface } from './interfaces-registry.ts';
import { loadType } from './model.ts';
import { getObject } from './objects.ts';
import type { Runtime,OntologyContext } from './runtime.ts';
import type {ActionBinding,ActionContract} from './interface-implementations.ts';
export async function resolveInterfaceAction(rt:Runtime,s:TenantSession,i:ResolvedIdentity,input:unknown,ctx:OntologyContext,replay=false):Promise<{binding:ActionBinding;contract:ActionContract;body:InterfaceActionProposalRequest}|Denied>{
 if(!isValid('InterfaceActionProposalRequest',input))throw new Refusal(400,'invalid_schema');
 const body=input as InterfaceActionProposalRequest,ref=body.interface,ws=i.principal.workspaceId;
 if(ref.tenantId!==s.tenantId||ref.workspaceId!==ws||ref.kind!=='object-interface'||!/^v[1-9][0-9]*$/.test(ref.version))return hidden();
 const common=await getInterface(rt,s,i,ref.id,ctx,ref.version);if(common instanceof Denied)return hidden();
 const contract=common.actions.find(a=>a.name===body.action);if(!contract)return hidden();
 const object=await getObject(rt,s,i,body.object.objectId,ctx);if(object instanceof Denied||object.state==='tombstone')return hidden();
 if(body.object.resource.tenantId!==s.tenantId||body.object.resource.workspaceId!==ws||body.object.typeId!==object.object.typeId||body.object.resource.id!==body.object.objectId||body.object.resource.kind!=='object'||body.object.resource.version!==`r${body.object.revision}`)return hidden();
 if(!replay && body.object.revision!==object.object.revision)throw new Refusal(409,'revision_conflict');
 const head=await loadType(s,ws,object.object.typeId);if(!head)return hidden();
 if(!/^v[1-9][0-9]{0,8}$/.test(body.implementationVersion))return hidden();
 if(!replay && body.implementationVersion!==`v${head.version_no}`)throw new Refusal(409,'revision_conflict');
 const version=replay?await loadType(s,ws,head.type_id,Number(body.implementationVersion.slice(1))):head;
 const imp=version?.definition.interfaceImplementations?.find(x=>x.interface.id===ref.id&&x.interface.version===ref.version),binding=imp?.actions[body.action];if(!binding)return hidden();
 if(!rt.interfaceActions)throw new Refusal(503,'dependency_unavailable');
 if(replay){
  const active=head.definition.interfaceImplementations?.find(x=>x.interface.id===ref.id&&x.interface.version===ref.version)?.actions[body.action];
  if(!active||digest(active)!==digest(binding)||!await rt.interfaceActions.readable(s,i,binding,ctx))return hidden();
 } else {const valid=await rt.interfaceActions.validate(s,i,head.type_id,contract,binding,ctx);if(valid instanceof Denied)return valid;}
 return {binding,contract,body:{...body,object:object.object}};
}
