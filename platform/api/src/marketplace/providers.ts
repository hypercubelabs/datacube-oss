import {randomUUID} from 'node:crypto';
import {hidden} from '@datacube/catalog';
import type {MarketplaceProvider,MarketplaceProviderRequest} from '@datacube/contracts-ts';
import {audit,conflict,expected,input,invalid,lock,manager,page,publicUrl,replay,stamp} from './shared.ts';
import type {Context,PageQuery} from './shared.ts';

interface Row {provider_id:string;name:string;description:string;website:string;revision:number;created_at:Date;updated_at:Date}
const project=(r:Row):MarketplaceProvider=>({id:r.provider_id,name:r.name,description:r.description,website:r.website,...stamp(r)});
export async function providerRow(c:Context,id:string){return (await c.s.query<Row>('SELECT * FROM dados.marketplace_providers WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3',[c.s.tenantId,c.i.principal.workspaceId,id])).rows[0]??null;}
export async function getProvider(c:Context,id:string,manage=false){
 if(manage){const denied=await manager(c);if(denied)return denied;}
 const row=await providerRow(c,id);if(!row)return hidden();
 if(!manage&&!(await c.s.query("SELECT 1 FROM dados.marketplace_listings WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3 AND state='published' LIMIT 1",[c.s.tenantId,c.i.principal.workspaceId,id])).rows.length)return hidden();
 return project(row);
}
export async function listProviders(c:Context,q:PageQuery){
 if(q.manage){const denied=await manager(c);if(denied)return denied;}
 const where=q.manage?'true':"EXISTS(SELECT 1 FROM dados.marketplace_listings l WHERE l.tenant_id=marketplace_providers.tenant_id AND l.workspace_id=marketplace_providers.workspace_id AND l.provider_id=marketplace_providers.provider_id AND l.state='published')";
 const found=await page<Row>(c,'marketplace_providers','provider_id',q,where,[],{manage:!!q.manage});return {items:found.rows.map(project),nextCursor:found.nextCursor};
}
export async function saveProvider(c:Context,id:string|null,body:unknown,revision:number|null,key:string){
 const value=input<MarketplaceProviderRequest>('MarketplaceProviderRequest',body);
 publicUrl(value.website);
 if(value.name!==value.name.trim()||!value.name.trim()||/[\u0000]/.test(value.name+value.description+value.website))throw invalid();
 await lock(c);const denied=await manager(c);if(denied)return denied;
 const prior=await replay(c,id?'provider.update':'provider.create',key,{id,body:value,revision});
 if(prior.id)return getProvider(c,prior.id,true);
 const row=id?await providerRow(c,id):null;if(id&&!row)return hidden();if(row)expected(row.revision,revision!);
 if((await c.s.query('SELECT 1 FROM dados.marketplace_providers WHERE tenant_id=$1 AND workspace_id=$2 AND lower(name)=lower($3) AND provider_id<>$4',[c.s.tenantId,c.i.principal.workspaceId,value.name,id??''])).rows.length)throw conflict();
 if(!id&&Number((await c.s.query<{n:string}>('SELECT count(*) AS n FROM dados.marketplace_providers WHERE tenant_id=$1 AND workspace_id=$2',[c.s.tenantId,c.i.principal.workspaceId])).rows[0]!.n)>=1000)throw invalid();
 const actual=id??randomUUID();
 if(id)await c.s.query('UPDATE dados.marketplace_providers SET name=$4,description=$5,website=$6,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND provider_id=$3',[c.s.tenantId,c.i.principal.workspaceId,id,value.name,value.description,value.website]);
 else await c.s.query('INSERT INTO dados.marketplace_providers(tenant_id,workspace_id,provider_id,name,description,website,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[c.s.tenantId,c.i.principal.workspaceId,actual,value.name,value.description,value.website,c.i.principal.subjectId]);
 await prior.finish(actual);await audit(c,id?'provider.update':'provider.create',actual,true);return getProvider(c,actual,true);
}
