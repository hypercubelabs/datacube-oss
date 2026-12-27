import { arr, bool, en, id, int, literal, nullable, obj, ref, str, time } from './common.mjs';
export const families = ['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'];
const name = { ...str(128), pattern: '^[^\\u0000-\\u001f\\u007f]+$' };
const etag = { type: 'string', pattern: '^"[a-f0-9]{64}"$' };
export const schemas = {
  AccessTokenScope: obj({ family: en(...families), access: en('read','write') }),
  // autoscope (SET-33, as in reference): token of more than 30 days that is born with full access; after 30 days of use the server reduces the
  // scopes to what was used once. Without any use, the token is left without scope.
  AccessTokenCreate: obj({ name, expiresAt: time, scopes: { ...arr(ref('AccessTokenScope'),1,8), uniqueItems:true }, autoscope: bool }, ['autoscope']),
  AccessTokenAutoscope: obj({ observationEndsAt: time, appliedAt: nullable(time) }),
  // lastUsedAt (R5D, ACC-09): last use of the token by API, such as the Token's "Last used" reference report; it is outside etag.
  AccessTokenMetadata: obj({ id, name, subjectId:id, subjectKind:en('human','service'), createdAt:time, expiresAt:time, scopes:arr(ref('AccessTokenScope'),0,8), autoscope: nullable(ref('AccessTokenAutoscope')), revoked:bool, revision:int(1), etag, lastUsedAt: nullable(time) }, ['lastUsedAt']),
  AccessTokenCreated: { oneOf:[obj({token:ref('AccessTokenMetadata'),secret:str(1024),replayed:literal(false)}),obj({token:ref('AccessTokenMetadata'),replayed:literal(true)})] },
  AccessTokenPage: obj({ items:arr(ref('AccessTokenMetadata'),0,100), nextCursor:nullable(str(128)) }),
  ServicePrincipalCreate: obj({ name }),
  ServicePrincipal: obj({ id, name, active:bool, revision:int(1), etag }),
  ServicePrincipalPage: obj({ items:arr(ref('ServicePrincipal'),0,100), nextCursor:nullable(str(128)) }),
};
const scope={family:'ontologia',access:'read'};
const token={id:'credential-a',name:'Consulta',subjectId:'person-a',subjectKind:'human',createdAt:'2026-01-01T00:00:00.000Z',expiresAt:'2027-01-01T00:00:00.000Z',scopes:[scope],autoscope:null,revoked:false,revision:1,etag:'"'+'a'.repeat(64)+'"'};
const autoscope={observationEndsAt:'2026-01-31T00:00:00.000Z',appliedAt:null};
const service={id:'service-a',name:'Integração',active:true,revision:1,etag:token.etag};
export const examples={ AccessTokenScope:scope, AccessTokenAutoscope:autoscope, AccessTokenCreate:{name:token.name,expiresAt:token.expiresAt,scopes:token.scopes}, AccessTokenMetadata:token, AccessTokenCreated:{token,replayed:true}, AccessTokenPage:{items:[token],nextCursor:null}, ServicePrincipalCreate:{name:service.name}, ServicePrincipal:service, ServicePrincipalPage:{items:[service],nextCursor:null} };
export const rejected=Object.keys(schemas).map(schema=>({name:schema+' recusa vazio',schema,data:{}}));
export const endpoints=[
 ['get','/v1/access-tokens','aplicacoes','AccessTokenPage'],
 ['post','/v1/access-tokens','aplicacoes','AccessTokenCreated','AccessTokenCreate'],
 ['delete','/v1/access-tokens/{id}','aplicacoes','AccessTokenMetadata'],
 ['get','/v1/service-principals','fundacao','ServicePrincipalPage'],
 ['post','/v1/service-principals','fundacao','ServicePrincipal','ServicePrincipalCreate'],
 ['get','/v1/service-principals/{id}','fundacao','ServicePrincipal'],
 ['delete','/v1/service-principals/{id}','fundacao','ServicePrincipal'],
 ['get','/v1/service-principals/{id}/tokens','aplicacoes','AccessTokenPage'],
 ['post','/v1/service-principals/{id}/tokens','aplicacoes','AccessTokenCreated','AccessTokenCreate'],
 ['delete','/v1/service-principals/{id}/tokens/{tokenId}','aplicacoes','AccessTokenMetadata'],
 // Settings › Workspace admin › Identity and access › Personal access tokens (DAT-272, SET-30): the administrator sees and revokes tokens from all workspace.
 ['get','/v1/workspace-tokens','aplicacoes','AccessTokenPage'],
 ['delete','/v1/workspace-tokens/{id}','aplicacoes','AccessTokenMetadata'],
];
export function decorateOperation(method,path,operation){
 if(!/^\/v1\/(access-tokens|service-principals|workspace-tokens)(\/|$)/.test(path))return;
 operation.description='Opaque credentials: 256-bit secret only in the first 201; replay returns 200 with metadata and replayed=true, no secret. Maximum atonement 366 days. Service management requirements human admin; API not create credentials. Without leitura:404. Repeal requirements current ETag.';
 operation.parameters=(operation.parameters??[]).filter(p=>!['#/components/parameters/IfMatch','#/components/parameters/IdempotencyKey'].includes(p.$ref));
 if(method!=='get')operation.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
 if(method==='delete'||method==='post'&&path==='/v1/service-principals/{id}/tokens')operation.parameters.push({$ref:'#/components/parameters/IfMatch'});
 if(method==='get'&&!path.match(/\{(?:id|tokenId)\}$/))operation.parameters.push({name:'cursor',in:'query',schema:{type:'string',maxLength:128}});
 if(method==='post'&&path.endsWith('tokens'))operation.responses['200']={description:'Safe repetition; secret omitted.',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/AccessTokenCreated'}}}};
}
