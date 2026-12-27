import {digest} from '@datacube/contracts-ts';

/** Managed local embedding pipeline; independent of the configured chat model. */
export const SEMANTIC_MODEL={
 version:'semantic-embedding-v1',
 repository:'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
 revision:'2c4055b12046f11709e9df2c122e59ffbdc2f900',
 modelSha256:'66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc',
 tokenizerSha256:'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441',
 onnxruntime:'1.22.1',tokenizers:'0.21.2',dimensions:384,maxTokens:128,
 pooling:'attention-mean',normalization:'l2',execution:'sequential-tokenizer-then-onnx',
} as const;
export const SEMANTIC_MODEL_DIGEST=digest(SEMANTIC_MODEL);
export class SemanticEmbeddingError extends Error {
 readonly code:'timeout'|'unavailable'|'limit'|'failed';
 constructor(code:'timeout'|'unavailable'|'limit'|'failed'){
  super('semantic embedding unavailable');this.name='SemanticEmbeddingError';this.code=code;
 }
}
