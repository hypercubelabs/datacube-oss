import {Denied} from '@datacube/catalog';
import type {CatalogService,CatalogContext} from '@datacube/catalog';
import type {ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {getArtifact} from '@datacube/runs';

/** Only metadata; never executes or returns the body of the artifact. */
export async function readableModelSource(catalog:CatalogService,s:TenantSession,i:ResolvedIdentity,source:ResourceRef,artifact:ResourceRef,ctx:CatalogContext){
 const ws=i.principal.workspaceId;
 if(source.kind!=='version'||artifact.kind!=='model'||source.tenantId!==s.tenantId||artifact.tenantId!==s.tenantId||source.workspaceId!==ws||artifact.workspaceId!==ws||source.id!==artifact.id)return null;
 const asset=await catalog.getAsset(s,i,source.id,ctx);if(asset instanceof Denied)return null;
 const version=await catalog.getVersion(s,i,source.id,source.version,ctx);if(version instanceof Denied||version.state!=='published'||!version.digest||version.ref.id!==source.id||version.ref.version!==source.version)return null;
 const entry=await getArtifact(s,ws,'model',artifact.id,artifact.version);
 const manifest=entry?.manifest;
 if(!manifest||manifest.kind!=='model'||manifest.state!=='published'||manifest.digest!==version.digest||manifest.ref.tenantId!==s.tenantId||manifest.ref.workspaceId!==ws||!['artifact','model'].includes(manifest.ref.kind)||manifest.ref.id!==artifact.id||manifest.ref.version!==artifact.version)return null;
 return {digest:manifest.digest,artifact:{...manifest.ref,kind:'model'},source:version.ref};
}
