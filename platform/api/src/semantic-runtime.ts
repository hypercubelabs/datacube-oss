import {Refusal} from '@datacube/contracts-ts';
import {createSemanticSource,createSemanticService,createSemanticTables,SEMANTIC_MODEL_DIGEST} from '@datacube/ai-tess';
import {mediaExtractionSource} from './media-runtime.ts';
import type {ApiContext} from './module.ts';
export function semanticFor(context:ApiContext){
 const security=context.security;if(!security)throw new Refusal(503,'dependency_unavailable');
 const media=security.ontology&&security.catalog&&security.storage?.s3?mediaExtractionSource(context):undefined;
 const tables=security.catalog&&security.sharingReader?createSemanticTables({catalog:security.catalog,reader:security.sharingReader}):undefined;
 const source=createSemanticSource({policy:security.policy,ontology:security.ontology,media,tables,cursorKey:security.policy.versionKey});
 return createSemanticService({source,policy:security.policy,cursorKey:security.policy.versionKey,modelDigest:SEMANTIC_MODEL_DIGEST});
}
