import { Refusal } from '@datacube/contracts-ts';
import { Denied } from '@datacube/catalog';
import { createMediaExtractionService } from '@datacube/ai-tess';
import type { MediaSourcePort } from '@datacube/ai-tess';
import { createVolumesService } from '@datacube/volumes';
import type { ApiContext } from './module.ts';

/** Owners' doors: Ontology decides objeto/propriedade; Volumes decide and read bytes. */
export function mediaExtractionSource(context:ApiContext):MediaSourcePort {
 const security=context.security;
 if(!security?.ontology||!security.catalog||!security.storage?.s3)throw new Refusal(503,'dependency_unavailable');
 const ontology=security.ontology;
 const volumes=createVolumesService({policy:security.policy,catalog:security.catalog,s3:security.storage.s3});
 return {
  resolve:(s,i,id,property,c)=>ontology.resolveMediaSource(s,i,id,property,c),
  async read(s,i,source,c){const v=source.value.value;const file=await volumes.readFile(s,i,v.volume.id,v.path,c);if(file instanceof Denied)return file;return {bytes:file.bytes,mimeType:file.contentType};}
 };
}
export function mediaExtractionFor(context:ApiContext){
 if(!context.security)throw new Refusal(503,'dependency_unavailable');
 return createMediaExtractionService({source:mediaExtractionSource(context),cursorKey:context.security.policy.versionKey});
}
