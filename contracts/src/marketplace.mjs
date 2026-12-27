import {arr,bool,en,id,int,nullable,obj,ref,str,time} from './common.mjs';

const text=max=>({type:'string',maxLength:max});
const website={type:'string',maxLength:2048,pattern:'^(https?://[^\\s]+)?$'};
const profile={name:str(128),description:text(10000),website};
const source={catalog:text(128),schema:nullable(str(128)),table:nullable(str(128))};
const listing={providerId:id,name:str(128),description:text(30000),category:text(128),access:en('instant','request'),source:ref('MarketplaceSource'),terms:text(30000),licenseUrl:website};
const stamp={revision:int(1),createdAt:time,updatedAt:time};
const access={id,listingId:id,listingName:str(128),providerName:str(128),accessMode:en('instant','request'),subjectId:id,status:en('Pending','Installed','Removed','Rejected','Cancelled','Revoked'),catalogName:str(128),termsDigest:str(71),termsAcceptedAt:time,reviewedAt:nullable(time),installedAt:nullable(time),company:text(256),intendedUse:text(2000),additionalComments:text(4000),...stamp};
export const marketplace={
 MarketplaceSource:obj(source),
 MarketplaceProviderRequest:obj(profile),
 MarketplaceProvider:obj({id,...profile,...stamp}),
 MarketplaceProviderPage:obj({items:arr(ref('MarketplaceProvider'),0,100),nextCursor:nullable(str(2048))}),
 MarketplaceListingRequest:obj(listing),
 MarketplaceListing:obj({id,...listing,providerName:str(128),dataAssets:arr(obj({catalog:str(128),schema:str(128),name:str(128)}),0,500),state:en('draft','published','unpublished','archived'),publishedAt:nullable(time),...stamp}),
 MarketplaceListingPage:obj({items:arr(ref('MarketplaceListing'),0,100),nextCursor:nullable(str(2048)),total:int(0)}),
 MarketplaceAccessRequest:obj({listingRevision:int(1),acceptedTerms:{const:true},company:text(256),intendedUse:text(2000),additionalComments:text(4000)}),
 MarketplaceAccess:obj(access),
 MarketplaceAccessPage:obj({items:arr(ref('MarketplaceAccess'),0,100),nextCursor:nullable(str(2048))}),
 // Internal provenance; reading authorization remains in fundacao.policies.
 MarketplaceGrant:obj({accessId:id,policyId:id,workspaceId:id,resourceKind:en('catalog','schema','dataset'),resourceId:id}),
};
const at='2026-11-02T12:00:00.000Z',base={revision:1,createdAt:at,updatedAt:at};
const provider={name:'Equipe de dados',description:'Produtos publicados pela equipe.',website:''};
const draft={providerId:'provider-one',name:'Pedidos',description:'Tabela de pedidos publicada pelo dono.',category:'Retail and consumer goods',access:'instant',source:{catalog:'workspace',schema:'default',table:'orders'},terms:'Uso interno autorizado.',licenseUrl:''};
export const marketplaceExamples={MarketplaceSource:draft.source,MarketplaceProviderRequest:provider,MarketplaceProvider:{id:'provider-one',...provider,...base},MarketplaceProviderPage:{items:[],nextCursor:null},MarketplaceListingRequest:draft,MarketplaceListing:{id:'listing-one',...draft,providerName:provider.name,dataAssets:[],state:'draft',publishedAt:null,...base},MarketplaceListingPage:{items:[],nextCursor:null,total:0},MarketplaceAccessRequest:{listingRevision:1,acceptedTerms:true,company:'',intendedUse:'',additionalComments:''},MarketplaceAccess:{id:'access-one',listingId:'listing-one',listingName:draft.name,providerName:provider.name,accessMode:'instant',subjectId:'ana',status:'Installed',catalogName:'workspace',termsDigest:'sha256:'+'a'.repeat(64),termsAcceptedAt:at,reviewedAt:null,installedAt:at,company:'',intendedUse:'',additionalComments:'',...base},MarketplaceAccessPage:{items:[],nextCursor:null},MarketplaceGrant:{accessId:'access-one',policyId:'marketplace-one',workspaceId:'ws-one',resourceKind:'dataset',resourceId:'orders-one'}};
export const marketplaceRejected=Object.entries(marketplaceExamples).map(([schema,data])=>({schema,name:`${schema}: fechado`,data:{...data,unknown:true}}));
const root='/v1/marketplace';
export const marketplaceEndpoints=[
 ['get',root+'/providers','dados','MarketplaceProviderPage'],
 ['get',root+'/providers/{id}','dados','MarketplaceProvider'],
 ['post',root+'/providers','dados','MarketplaceProvider','MarketplaceProviderRequest'],
 ['put',root+'/providers/{id}','dados','MarketplaceProvider','MarketplaceProviderRequest'],
 ['get',root+'/listings','dados','MarketplaceListingPage'],
 ['get',root+'/listings/{id}','dados','MarketplaceListing'],
 ['post',root+'/listings','dados','MarketplaceListing','MarketplaceListingRequest'],
 ['put',root+'/listings/{id}','dados','MarketplaceListing','MarketplaceListingRequest'],
 ['post',root+'/listings/{id}/publish','dados','MarketplaceListing'],
 ['post',root+'/listings/{id}/unpublish','dados','MarketplaceListing'],
 ['delete',root+'/listings/{id}','dados','MarketplaceListing'],
 ['post',root+'/listings/{id}/access','dados','MarketplaceAccess','MarketplaceAccessRequest'],
 ['get',root+'/access','dados','MarketplaceAccessPage'],
 ...['approve','reject','cancel','uninstall','restore','revoke'].map(action=>['post',root+'/access/{id}/'+action,'dados','MarketplaceAccess']),
];
export function marketplacePaths(paths){
 for(const [method,path,,output]of marketplaceEndpoints){
  const op=paths[path][method];
  op['x-implementation-status']='implemented';
  op.description='Marketplace of the installation. Tenant/workspace/pessoa come from the session. Provider console requires Marketplace admin explicit; publishing requires direct mastery of sources. Accepted terms is linked to published review. Access is granted by canonical policies; no demo catalog is imported.';
  if(method==='get'&&!path.endsWith('/{id}'))op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:20}});
  if(method==='get'){
   op.parameters.push({name:'manage',in:'query',schema:{type:'boolean',default:false}});
   if(path.endsWith('/listings'))for(const name of ['q','providerId','category','access','sort'])op.parameters.push({name,in:'query',schema:{type:'string',maxLength:256}});
   if(path.endsWith('/listings'))for(const name of ['providers','categories'])op.parameters.push({name,in:'query',style:'form',explode:true,schema:{type:'array',maxItems:100,items:{type:'string',minLength:1,maxLength:128}}});
   if(path.endsWith('/access'))for(const name of ['q','status','mode','listingId'])op.parameters.push({name,in:'query',schema:name==='listingId'?id:{type:'string',maxLength:256}});
  }else{
   if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
   const needsRevision=method==='put'||method==='delete'||path.includes('/{id}/')&&!path.endsWith('/access');
   if(needsRevision&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   const status=method==='post'&&!path.includes('/{id}/')?'201':'200';
   const success=Object.keys(op.responses).find(s=>s.startsWith('2'));
   delete op.responses[success];op.responses[status]={description:'Estado autorizado persistido.',headers:{ETag:{schema:{type:'string'},description:'Quote review.'}},content:{'application/json':{schema:{$ref:`./datacube.schema.json#/$defs/${output}`}}}};
  }
 }
}
