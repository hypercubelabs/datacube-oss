// CAT-07: Canonic register of shares and recipients. External sharing and data delivery
// depend on authority and own concessions; these DTOs do not publish URLs or credentials.
import {arr,bool,dictionary,digest,en,id,int,nullable,obj,ref,str,time} from './common.mjs';

const name={type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}$',maxLength:63};
const description={type:'string',maxLength:255};
const metadata={name,description};
const stamp={id,publisherWorkspaceId:id,ownerSubjectId:id,ownerKind:en('human','service'),revision:int(1),createdAt:time,updatedAt:time};
const state=en('draft','active','suspended','trashed');
const asset= obj({datasetId:id,columns:{...arr(id,1,10000),uniqueItems:true}});
const oidcUri={type:'string',pattern:'^https?://[^\\s]+$',minLength:8,maxLength:1024};
const oidcPolicy={issuer:{...oidcUri,maxLength:512},jwksUri:oidcUri,subjectClaim:{type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$'},subject:str(512),requiredClaims:{...dictionary(str(512)),maxProperties:20}};
const notebookVersion={type:'string',pattern:'^v[1-9][0-9]{0,8}$'};
const notebookAlias={type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,62}$',maxLength:63};
const notebookMember={alias:notebookAlias,version:notebookVersion,contentDigest:digest,createdAt:time,active:bool};
// CAT-07: volume in share. Only the association (alias, three-part name, type); files are read live from the publisher's volume by the owner's port.
const volumeMember={alias:notebookAlias,volumeId:id,catalog:name,schema:name,name,volumeType:en('MANAGED','EXTERNAL'),createdAt:time,active:bool};
const protocolFile={url:{type:'string',format:'uri',maxLength:4096},id:str(128),size:int(1),digest,expirationTimestamp:int(0,9007199254740991)};
// CAT-07: model registered in share. Each version enters by immutable reference (digest of portable artifact); the recipient lowers the artifact, nothing executes on the publisher.
const modelVersionMember={number:int(1),digest,createdAt:time};
const modelMember={alias:notebookAlias,modelId:id,catalog:name,schema:name,name:str(128),versions:arr(ref('OpenSharingModelVersionMember'),1,100),createdAt:time,active:bool};
export const openSharing={
 OpenSharingShareRequest:obj(metadata),
 OpenSharingShare:obj({...stamp,...metadata}),
 OpenSharingSharePage:obj({items:arr(ref('OpenSharingShare'),0,100),nextCursor:nullable(str(2048))}),
 // The local recipient identifies an existing installation workspace. It does not create membership,
 // does not grant SELECT and does not equal the creation of an external recipient with bearer token.
 OpenSharingRecipientRequest:obj({...metadata,workspaceId:id,subjectId:id,subjectKind:en('human','service')}),
 OpenSharingRecipient:obj({...stamp,...metadata,workspaceId:id,subjectId:id,subjectKind:en('human','service'),authenticationType:en('local','open','oidc'),revokedAt:nullable(time)},['authenticationType','revokedAt']),
 // OIDC Federation: the recipient IdP sign; the Datacube does not issue bearer token. The audience is fixed by the Datacube (signifier identifying share).
 OpenSharingOidcRecipientRequest:obj({...metadata,...oidcPolicy},['jwksUri','subjectClaim','requiredClaims']),
 OpenSharingOidcPolicyRequest:obj(oidcPolicy,['jwksUri','subjectClaim','requiredClaims']),
 OpenSharingOidcPolicy:obj({recipientId:id,...oidcPolicy,jwksUri:nullable(oidcUri),audience:str(256),revision:int(1)}),
 OpenSharingOpenRecipientRequest:obj({...metadata,tokenLifetimeSeconds:int(1,31536000),email:{type:'string',format:'email',maxLength:254}},['tokenLifetimeSeconds','email']),
 OpenSharingRecipientRotateRequest:obj({tokenLifetimeSeconds:int(1,31536000)},['tokenLifetimeSeconds']),
 OpenSharingRecipientPage:obj({items:arr(ref('OpenSharingRecipient'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingAssetRequest:asset,
 OpenSharingDeliveryAsset:obj({...asset.properties,catalog:id,schema:id,table:id}),
 OpenSharingDeliveryRequest:obj({state,assets:arr(ref('OpenSharingAssetRequest'),0,10),recipientIds:{...arr(id,0,10),uniqueItems:true}}),
 OpenSharingDelivery:obj({shareId:id,revision:int(1),state,assets:arr(ref('OpenSharingDeliveryAsset'),0,10),recipientIds:{...arr(id,0,10),uniqueItems:true}}),
 OpenSharingTarget:obj({sharingIdentifier:str(128),workspaceId:id,subjectId:id,subjectKind:en('human','service'),displayName:str(512)}),
 OpenSharingContext:obj({canCreate:bool,sharingIdentifier:str(128),targets:arr(ref('OpenSharingTarget'),0,100),truncated:bool,externalSharingEnabled:bool,externalSharingAvailable:bool,recipientTokenLifetimeSeconds:int(1,31536000)},['externalSharingEnabled','externalSharingAvailable','recipientTokenLifetimeSeconds']),
 OpenSharingReceivedAsset:obj({dataset:ref('ResourceRef'),catalog:id,schema:id,table:id,columns:{...arr(id,1,10000),uniqueItems:true}}),
 OpenSharingReceived:obj({share:ref('OpenSharingShare'),assets:arr(ref('OpenSharingReceivedAsset'),1,10)}),
 OpenSharingReceivedPage:obj({items:arr(ref('OpenSharingReceived'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingProtocolShare:obj({name,id},['id']),
 OpenSharingProtocolShareResponse:obj({share:ref('OpenSharingProtocolShare')}),
 OpenSharingProtocolSharePage:obj({items:arr(ref('OpenSharingProtocolShare'),0,1000),nextPageToken:str(2048)},['nextPageToken']),
 OpenSharingProtocolSchema:obj({name,share:name}),
 OpenSharingProtocolSchemaPage:obj({items:arr(ref('OpenSharingProtocolSchema'),0,1000),nextPageToken:str(2048)},['nextPageToken']),
 OpenSharingProtocolTable:obj({name,schema:name,share:name,id},['id']),
 OpenSharingProtocolTablePage:obj({items:arr(ref('OpenSharingProtocolTable'),0,1000),nextPageToken:str(2048)},['nextPageToken']),
 OpenSharingProtocolQuery:obj({predicateHints:arr({type:'string',maxLength:10000},0,100),jsonPredicateHints:{type:'string',maxLength:10000},limitHint:int(0),version:int(0,9007199254740991),timestamp:str(64)},['predicateHints','jsonPredicateHints','limitHint','version','timestamp']),
 // delivery: `email` when the link was queued to the installation SMTP; `link` when the person needs to copy and send by secure channel.
 OpenSharingActivation:obj({recipientId:id,activationLink:nullable({type:'string',format:'uri',maxLength:4096}),expiresAt:time,tokenExpiresAt:time,state:en('unused','consumed','revoked'),revision:int(1),delivery:en('email','link'),email:nullable(str(254))}),
 OpenSharingNotebookAddRequest:obj({notebookId:id,version:notebookVersion,alias:notebookAlias}),
 OpenSharingNotebookMember:obj(notebookMember),
 OpenSharingNotebookPage:obj({revision:int(1),items:arr(ref('OpenSharingNotebookMember'),0,100)}),
 OpenSharingNotebookAddResponse:obj({revision:int(1),item:ref('OpenSharingNotebookMember')}),
 OpenSharingNotebookChangeResponse:obj({revision:int(1)}),
 OpenSharingNotebookPreview:obj({alias:notebookAlias,version:notebookVersion,contentDigest:digest,language:en('python','sql','scala','r'),cells:arr(ref('NotebookCell'),0,100)}),
 OpenSharingNotebookCloneRequest:obj({name:str(120),parentId:id}),
 OpenSharingNotebookReceived:obj({...notebookMember,publisherWorkspaceId:id,shareId:id,shareName:name,share:ref('OpenSharingShare')}),
 OpenSharingNotebookReceivedPage:obj({items:arr(ref('OpenSharingNotebookReceived'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingProtocolNotebook:obj({name:notebookAlias,share:name,version:notebookVersion,contentDigest:digest}),
 OpenSharingProtocolNotebookPage:obj({items:arr(ref('OpenSharingProtocolNotebook'),0,100),nextPageToken:str(2048)},['nextPageToken']),
 OpenSharingVolumeAddRequest:obj({volumeId:id,alias:notebookAlias}),
 OpenSharingVolumeMember:obj(volumeMember),
 OpenSharingVolumePage:obj({revision:int(1),items:arr(ref('OpenSharingVolumeMember'),0,100)}),
 OpenSharingVolumeAddResponse:obj({revision:int(1),item:ref('OpenSharingVolumeMember')}),
 OpenSharingVolumeReceived:obj({...volumeMember,publisherWorkspaceId:id,shareId:id,shareName:name,share:ref('OpenSharingShare')}),
 OpenSharingVolumeReceivedPage:obj({items:arr(ref('OpenSharingVolumeReceived'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingProtocolVolume:obj({name:notebookAlias,share:name,volumeType:en('MANAGED','EXTERNAL')}),
 OpenSharingProtocolVolumePage:obj({items:arr(ref('OpenSharingProtocolVolume'),0,100),nextPageToken:str(2048)},['nextPageToken']),
 OpenSharingProtocolVolumeEntryPage:obj({items:arr(ref('VolumeEntry'),0,1000),nextPageToken:str(2048)},['nextPageToken']),
 // Signed capacity of 60 seconds, only that file; never storage URL or credential.
 OpenSharingProtocolFile:obj(protocolFile),
 OpenSharingModelAddRequest:obj({modelId:id,alias:notebookAlias,versions:{...arr(int(1),1,100),uniqueItems:true}},['versions']),
 OpenSharingModelVersionMember:obj(modelVersionMember),
 OpenSharingModelMember:obj(modelMember),
 OpenSharingModelPage:obj({revision:int(1),items:arr(ref('OpenSharingModelMember'),0,100)}),
 OpenSharingModelAddResponse:obj({revision:int(1),item:ref('OpenSharingModelMember')}),
 OpenSharingModelReceived:obj({...modelMember,publisherWorkspaceId:id,shareId:id,shareName:name,share:ref('OpenSharingShare')}),
 OpenSharingModelReceivedPage:obj({items:arr(ref('OpenSharingModelReceived'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingProtocolModel:obj({name:notebookAlias,share:name,versions:arr(ref('OpenSharingModelVersionMember'),1,100)}),
 OpenSharingProtocolModelPage:obj({items:arr(ref('OpenSharingProtocolModel'),0,100),nextPageToken:str(2048)},['nextPageToken']),
 // CON-06, consumer: external provider imported by profile file. bearerToken only enters (safe) and never leaves; the endpoint is public https.
 OpenSharingProviderProfile:obj({shareCredentialsVersion:{type:'integer',enum:[1]},endpoint:{...oidcUri,maxLength:2048},bearerToken:str(4096),expirationTime:time},['expirationTime']),
 OpenSharingProviderImportRequest:obj({...metadata,profile:ref('OpenSharingProviderProfile')},['description']),
 OpenSharingProviderProfileRequest:obj({profile:ref('OpenSharingProviderProfile')}),
 OpenSharingProvider:obj({id,...metadata,endpoint:{...oidcUri,maxLength:2048},endpointHost:str(260),workspaceId:id,ownerSubjectId:id,tokenExpiresAt:nullable(time),credentialState:en('valid','expired'),revision:int(1),createdAt:time,updatedAt:time}),
 OpenSharingProviderPage:obj({items:arr(ref('OpenSharingProvider'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingProviderShare:obj({name:str(255)}),
 OpenSharingProviderSharePage:obj({items:arr(ref('OpenSharingProviderShare'),0,1000)}),
 OpenSharingProviderSchema:obj({name:str(255),share:str(255)}),
 OpenSharingProviderSchemaPage:obj({items:arr(ref('OpenSharingProviderSchema'),0,1000)}),
 OpenSharingProviderTable:obj({name:str(255),schema:str(255),share:str(255)}),
 OpenSharingProviderTablePage:obj({items:arr(ref('OpenSharingProviderTable'),0,1000)}),
 // Catalog created from a share of the provider ("Create catalog"): read only, governed by USE CATALOG/USE SCHEMA/SELECT as the others.
 OpenSharingCatalogRequest:obj({name,share:str(255)}),
 OpenSharingCatalog:obj({ref:ref('ResourceRef'),name,providerId:id,providerName:nullable(name),share:str(255),ownerSubjectId:id,schemas:int(0,100000),tables:int(0,100000),revision:int(1),createdAt:time}),
 OpenSharingCatalogPage:obj({items:arr(ref('OpenSharingCatalog'),0,100),nextCursor:nullable(str(2048))}),
 OpenSharingTable:obj({catalog:name,schema:name,name,dataset:ref('ResourceRef'),share:str(255),shareSchema:str(255),shareTable:str(255),columns:arr(ref('LogicalColumn'),1,1000),unsupportedColumns:arr(str(255),0,1000),ownerSubjectId:id,createdAt:time}),
 OpenSharingTablePage:obj({items:arr(ref('OpenSharingTable'),0,1000),nextCursor:nullable(str(2048))}),
 OpenSharingTableRows:obj({schema:ref('LogicalSchema'),rows:arr(arr(ref('TypedValue'),0,1000),0,1000),rowCount:int(0),truncated:bool}),
};
const stampExample={id:'share-one',publisherWorkspaceId:'ws-publisher',ownerSubjectId:'ana',ownerKind:'human',revision:1,createdAt:'2026-11-04T18:00:00.000Z',updatedAt:'2026-11-04T18:00:00.000Z'};
const share={name:'pedidos',description:'Pedidos autorizados para compartilhamento.'};
const recipient={name:'analytics',description:'Destinatário do workspace de análise.',workspaceId:'ws-analytics',subjectId:'bob',subjectKind:'human'};
export const openSharingExamples={
 OpenSharingShareRequest:share,
 OpenSharingShare:{...stampExample,...share},
 OpenSharingSharePage:{items:[],nextCursor:null},
 OpenSharingRecipientRequest:recipient,
 OpenSharingOpenRecipientRequest:{name:'external_analytics',description:''},
 OpenSharingOidcRecipientRequest:{name:'partner_oidc',description:'',issuer:'https://login.partner.example/oidc',subject:'sharing-client@partner.example'},
 OpenSharingOidcPolicyRequest:{issuer:'https://login.partner.example/oidc',subject:'sharing-client@partner.example',subjectClaim:'sub',requiredClaims:{}},
 OpenSharingOidcPolicy:{recipientId:'recipient-one',issuer:'https://login.partner.example/oidc',jwksUri:null,subjectClaim:'sub',subject:'sharing-client@partner.example',requiredClaims:{},audience:'datacube:open-sharing:tenant-one:recipient-one',revision:1},
 OpenSharingRecipientRotateRequest:{},
 OpenSharingRecipient:{...stampExample,id:'recipient-one',...recipient},
 OpenSharingRecipientPage:{items:[],nextCursor:null},
 OpenSharingAssetRequest:{datasetId:'orders',columns:['id']},
 OpenSharingDeliveryAsset:{datasetId:'orders',columns:['id'],catalog:'sales',schema:'default',table:'orders'},
 OpenSharingDeliveryRequest:{state:'draft',assets:[],recipientIds:[]},
 OpenSharingDelivery:{shareId:'share-one',revision:1,state:'draft',assets:[],recipientIds:[]},
 OpenSharingTarget:{sharingIdentifier:'local:recipient',workspaceId:'ws-analytics',subjectId:'bob',subjectKind:'human',displayName:'Bob · Analytics'},
 OpenSharingContext:{canCreate:false,sharingIdentifier:'local:self',targets:[],truncated:false},
 OpenSharingReceivedAsset:{dataset:{tenantId:'tenant-one',workspaceId:'ws-publisher',kind:'dataset',id:'orders',version:'current'},catalog:'sales',schema:'default',table:'orders',columns:['id']},
 OpenSharingReceived:{share:{...stampExample,...share},assets:[{dataset:{tenantId:'tenant-one',workspaceId:'ws-publisher',kind:'dataset',id:'orders',version:'current'},catalog:'sales',schema:'default',table:'orders',columns:['id']}]},
 OpenSharingReceivedPage:{items:[],nextCursor:null},
 OpenSharingProtocolShare:{name:'pedidos',id:'share-one'},
 OpenSharingProtocolShareResponse:{share:{name:'pedidos',id:'share-one'}},
 OpenSharingProtocolSharePage:{items:[]},
 OpenSharingProtocolSchema:{name:'sales',share:'pedidos'},
 OpenSharingProtocolSchemaPage:{items:[]},
 OpenSharingProtocolTable:{name:'orders',schema:'sales',share:'pedidos',id:'orders-one'},
 OpenSharingProtocolTablePage:{items:[]},
 OpenSharingProtocolQuery:{},
 OpenSharingActivation:{recipientId:'recipient-one',activationLink:null,expiresAt:'2026-11-05T18:00:00.000Z',tokenExpiresAt:'2026-12-04T18:00:00.000Z',state:'unused',revision:1,delivery:'link',email:null},
 OpenSharingNotebookAddRequest:{notebookId:'analysis',version:'v1',alias:'analysis-v1'},
 OpenSharingNotebookMember:{alias:'analysis-v1',version:'v1',contentDigest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt,active:true},
 OpenSharingNotebookPage:{revision:1,items:[]},
 OpenSharingNotebookAddResponse:{revision:2,item:{alias:'analysis-v1',version:'v1',contentDigest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt,active:true}},
 OpenSharingNotebookChangeResponse:{revision:3},
 OpenSharingNotebookPreview:{alias:'analysis-v1',version:'v1',contentDigest:'sha256:'+'a'.repeat(64),language:'python',cells:[]},
 OpenSharingNotebookCloneRequest:{name:'Minha análise',parentId:'home'},
 OpenSharingNotebookReceived:{alias:'analysis-v1',version:'v1',contentDigest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt,active:true,publisherWorkspaceId:'ws-publisher',shareId:'share-one',shareName:'pedidos',share:{...stampExample,...share}},
 OpenSharingNotebookReceivedPage:{items:[],nextCursor:null},
 OpenSharingProtocolNotebook:{name:'analysis-v1',share:'pedidos',version:'v1',contentDigest:'sha256:'+'a'.repeat(64)},
 OpenSharingProtocolNotebookPage:{items:[]},
 OpenSharingVolumeAddRequest:{volumeId:'vol-one',alias:'docs'},
 OpenSharingVolumeMember:{alias:'docs',volumeId:'vol-one',catalog:'sales',schema:'default',name:'docs',volumeType:'MANAGED',createdAt:stampExample.createdAt,active:true},
 OpenSharingVolumePage:{revision:1,items:[]},
 OpenSharingVolumeAddResponse:{revision:2,item:{alias:'docs',volumeId:'vol-one',catalog:'sales',schema:'default',name:'docs',volumeType:'MANAGED',createdAt:stampExample.createdAt,active:true}},
 OpenSharingVolumeReceived:{alias:'docs',volumeId:'vol-one',catalog:'sales',schema:'default',name:'docs',volumeType:'MANAGED',createdAt:stampExample.createdAt,active:true,publisherWorkspaceId:'ws-publisher',shareId:'share-one',shareName:'pedidos',share:{...stampExample,...share}},
 OpenSharingVolumeReceivedPage:{items:[],nextCursor:null},
 OpenSharingProtocolVolume:{name:'docs',share:'pedidos',volumeType:'MANAGED'},
 OpenSharingProtocolVolumePage:{items:[]},
 OpenSharingProtocolVolumeEntryPage:{items:[]},
 OpenSharingModelAddRequest:{modelId:'rm-one',alias:'churn',versions:[1]},
 OpenSharingModelVersionMember:{number:1,digest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt},
 OpenSharingModelMember:{alias:'churn',modelId:'rm-one',catalog:'sales',schema:'ml',name:'churn',versions:[{number:1,digest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt}],createdAt:stampExample.createdAt,active:true},
 OpenSharingModelPage:{revision:1,items:[]},
 OpenSharingModelAddResponse:{revision:2,item:{alias:'churn',modelId:'rm-one',catalog:'sales',schema:'ml',name:'churn',versions:[{number:1,digest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt}],createdAt:stampExample.createdAt,active:true}},
 OpenSharingModelReceived:{alias:'churn',modelId:'rm-one',catalog:'sales',schema:'ml',name:'churn',versions:[{number:1,digest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt}],createdAt:stampExample.createdAt,active:true,publisherWorkspaceId:'ws-publisher',shareId:'share-one',shareName:'pedidos',share:{...stampExample,...share}},
 OpenSharingModelReceivedPage:{items:[],nextCursor:null},
 OpenSharingProtocolModel:{name:'churn',share:'pedidos',versions:[{number:1,digest:'sha256:'+'a'.repeat(64),createdAt:stampExample.createdAt}]},
 OpenSharingProtocolModelPage:{items:[]},
 OpenSharingProtocolFile:{url:'https://sharing.partner.example/v1/open-sharing/protocol/ws-publisher/volume-files?ticket=dcsf1.x.y',id:'file-one',size:12,digest:'sha256:'+'a'.repeat(64),expirationTimestamp:1800000000000},
 OpenSharingProviderProfile:{shareCredentialsVersion:1,endpoint:'https://sharing.partner.example/v1/open-sharing/protocol/ws-publisher',bearerToken:'<token do perfil>',expirationTime:'2026-12-04T18:00:00.000Z'},
 OpenSharingProviderImportRequest:{name:'partner',description:'Shares do parceiro.',profile:{shareCredentialsVersion:1,endpoint:'https://sharing.partner.example/v1/open-sharing/protocol/ws-publisher',bearerToken:'<token do perfil>',expirationTime:'2026-12-04T18:00:00.000Z'}},
 OpenSharingProviderProfileRequest:{profile:{shareCredentialsVersion:1,endpoint:'https://sharing.partner.example/v1/open-sharing/protocol/ws-publisher',bearerToken:'<token do perfil>'}},
 OpenSharingProvider:{id:'provider-one',name:'partner',description:'Shares do parceiro.',endpoint:'https://sharing.partner.example/v1/open-sharing/protocol/ws-publisher',endpointHost:'sharing.partner.example',workspaceId:'ws-analytics',ownerSubjectId:'admin',tokenExpiresAt:'2026-12-04T18:00:00.000Z',credentialState:'valid',revision:1,createdAt:stampExample.createdAt,updatedAt:stampExample.updatedAt},
 OpenSharingProviderPage:{items:[],nextCursor:null},
 OpenSharingProviderShare:{name:'pedidos'},
 OpenSharingProviderSharePage:{items:[]},
 OpenSharingProviderSchema:{name:'default',share:'pedidos'},
 OpenSharingProviderSchemaPage:{items:[]},
 OpenSharingProviderTable:{name:'orders',schema:'default',share:'pedidos'},
 OpenSharingProviderTablePage:{items:[]},
 OpenSharingCatalogRequest:{name:'partner_orders',share:'pedidos'},
 OpenSharingCatalog:{ref:{tenantId:'tenant-one',workspaceId:'ws-analytics',kind:'open-sharing-catalog',id:'partner_orders',version:'1'},name:'partner_orders',providerId:'provider-one',providerName:'partner',share:'pedidos',ownerSubjectId:'admin',schemas:1,tables:1,revision:1,createdAt:stampExample.createdAt},
 OpenSharingCatalogPage:{items:[],nextCursor:null},
 OpenSharingTable:{catalog:'partner_orders',schema:'default',name:'orders',dataset:{tenantId:'tenant-one',workspaceId:'ws-analytics',kind:'dataset',id:'dataset-one',version:'1'},share:'pedidos',shareSchema:'default',shareTable:'orders',columns:[{name:'id',type:'integer',nullable:false}],unsupportedColumns:[],ownerSubjectId:'admin',createdAt:stampExample.createdAt},
 OpenSharingTablePage:{items:[],nextCursor:null},
 OpenSharingTableRows:{schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},rows:[[{type:'integer',value:'1'}]],rowCount:1,truncated:false},
};
export const openSharingRejected=Object.entries(openSharingExamples).map(([schema,data])=>({schema,name:schema+': fechado',data:{...data,unknown:true}}));
export const openSharingEndpoints=[
 ['get','/v1/open-sharing/shares','dados','OpenSharingSharePage'],
 ['post','/v1/open-sharing/shares','dados','OpenSharingShare','OpenSharingShareRequest'],
 ['get','/v1/open-sharing/shares/{id}','dados','OpenSharingShare'],
 ['put','/v1/open-sharing/shares/{id}','dados','OpenSharingShare','OpenSharingShareRequest'],
 ['get','/v1/open-sharing/recipients','dados','OpenSharingRecipientPage'],
 ['post','/v1/open-sharing/recipients','dados','OpenSharingRecipient','OpenSharingRecipientRequest'],
 ['get','/v1/open-sharing/recipients/{id}','dados','OpenSharingRecipient'],
 ['put','/v1/open-sharing/recipients/{id}','dados','OpenSharingRecipient','OpenSharingRecipientRequest'],
 ['get','/v1/open-sharing/shares/{id}/delivery','dados','OpenSharingDelivery'],
 ['put','/v1/open-sharing/shares/{id}/delivery','dados','OpenSharingDelivery','OpenSharingDeliveryRequest'],
 ['get','/v1/open-sharing/context','dados','OpenSharingContext'],
 ['get','/v1/open-sharing/received','dados','OpenSharingReceivedPage'],
 ['post','/v1/open-sharing/recipients/open','dados','OpenSharingRecipient','OpenSharingOpenRecipientRequest'],
 ['get','/v1/open-sharing/recipients/{id}/activation','dados','OpenSharingActivation'],
 ['post','/v1/open-sharing/recipients/{id}/rotate','dados','OpenSharingRecipient','OpenSharingRecipientRotateRequest'],
 ['post','/v1/open-sharing/recipients/{id}/revoke','dados','OpenSharingRecipient','OpenSharingRecipientRotateRequest'],
 ['post','/v1/open-sharing/recipients/oidc','dados','OpenSharingRecipient','OpenSharingOidcRecipientRequest'],
 ['get','/v1/open-sharing/recipients/{id}/oidc-policy','dados','OpenSharingOidcPolicy'],
 ['put','/v1/open-sharing/recipients/{id}/oidc-policy','dados','OpenSharingOidcPolicy','OpenSharingOidcPolicyRequest'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares','dados','OpenSharingProtocolSharePage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}','dados','OpenSharingProtocolShareResponse'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas','dados','OpenSharingProtocolSchemaPage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/all-tables','dados','OpenSharingProtocolTablePage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/schemas/{schema}/tables','dados','OpenSharingProtocolTablePage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/notebooks','dados','OpenSharingProtocolNotebookPage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/notebooks/{alias}','dados','OpenSharingNotebookPreview'],
 ['get','/v1/open-sharing/notebooks/received','dados','OpenSharingNotebookReceivedPage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/volumes','dados','OpenSharingProtocolVolumePage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/volumes/{alias}/entries','dados','OpenSharingProtocolVolumeEntryPage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/volumes/{alias}/files','dados','OpenSharingProtocolFile'],
 ['get','/v1/open-sharing/volumes/received','dados','OpenSharingVolumeReceivedPage'],
 ['get','/v1/open-sharing/shares/{id}/volumes','dados','OpenSharingVolumePage'],
 ['post','/v1/open-sharing/shares/{id}/volumes','dados','OpenSharingVolumeAddResponse','OpenSharingVolumeAddRequest'],
 ['delete','/v1/open-sharing/shares/{id}/volumes/{alias}','dados','OpenSharingNotebookChangeResponse'],
 ['get','/v1/open-sharing/received/{publisher}/{id}/volumes/{alias}/entries','dados','VolumeEntryPage'],
 ['get','/v1/open-sharing/received/{publisher}/{id}/volumes/{alias}/files','dados','VolumeEntry'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/models','dados','OpenSharingProtocolModelPage'],
 ['get','/v1/open-sharing/protocol/{publisher}/shares/{share}/models/{alias}/versions/{version}/artifact','dados','OpenSharingProtocolFile'],
 ['get','/v1/open-sharing/models/received','dados','OpenSharingModelReceivedPage'],
 ['get','/v1/open-sharing/shares/{id}/models','dados','OpenSharingModelPage'],
 ['post','/v1/open-sharing/shares/{id}/models','dados','OpenSharingModelAddResponse','OpenSharingModelAddRequest'],
 ['delete','/v1/open-sharing/shares/{id}/models/{alias}','dados','OpenSharingNotebookChangeResponse'],
 ['get','/v1/open-sharing/received/{publisher}/{id}/models/{alias}','dados','OpenSharingModelMember'],
 ['get','/v1/open-sharing/received/{publisher}/{id}/models/{alias}/versions/{version}/artifact','tess','PortableModelArtifact'],
 ['get','/v1/open-sharing/shares/{id}/notebooks','dados','OpenSharingNotebookPage'],
 ['post','/v1/open-sharing/shares/{id}/notebooks','dados','OpenSharingNotebookAddResponse','OpenSharingNotebookAddRequest'],
 ['delete','/v1/open-sharing/shares/{id}/notebooks/{alias}','dados','OpenSharingNotebookChangeResponse'],
 ['get','/v1/open-sharing/received/{publisher}/{id}/notebooks/{alias}','transformacao','OpenSharingNotebookPreview'],
 ['post','/v1/open-sharing/received/{publisher}/{id}/notebooks/{alias}/clones','transformacao','NotebookDocument','OpenSharingNotebookCloneRequest'],
 ['delete','/v1/open-sharing/shares/{id}','dados','OpenSharingShare'],
 ['delete','/v1/open-sharing/recipients/{id}','dados','OpenSharingRecipient'],
 ['get','/v1/open-sharing/providers','dados','OpenSharingProviderPage'],
 ['post','/v1/open-sharing/providers','dados','OpenSharingProvider','OpenSharingProviderImportRequest'],
 ['get','/v1/open-sharing/providers/{id}','dados','OpenSharingProvider'],
 ['put','/v1/open-sharing/providers/{id}/profile','dados','OpenSharingProvider','OpenSharingProviderProfileRequest'],
 ['delete','/v1/open-sharing/providers/{id}','dados','OpenSharingProvider'],
 ['get','/v1/open-sharing/providers/{id}/shares','dados','OpenSharingProviderSharePage'],
 ['get','/v1/open-sharing/providers/{id}/shares/{share}/schemas','dados','OpenSharingProviderSchemaPage'],
 ['get','/v1/open-sharing/providers/{id}/shares/{share}/schemas/{schema}/tables','dados','OpenSharingProviderTablePage'],
 ['post','/v1/open-sharing/providers/{id}/catalogs','dados','OpenSharingCatalog','OpenSharingCatalogRequest'],
 ['get','/v1/open-sharing/catalogs','dados','OpenSharingCatalogPage'],
 ['get','/v1/open-sharing/catalogs/{name}','dados','OpenSharingCatalog'],
 ['get','/v1/open-sharing/catalogs/{name}/tables','dados','OpenSharingTablePage'],
 ['get','/v1/open-sharing/catalogs/{name}/tables/{schema}/{table}','dados','OpenSharingTable'],
 ['get','/v1/open-sharing/catalogs/{name}/tables/{schema}/{table}/rows','dados','OpenSharingTableRows'],
];
export function openSharingPaths(paths){
 for(const [method,path,,output] of openSharingEndpoints){
  const op=paths[path][method];
  if(path.includes('/models')){
   for(const parameter of op.parameters){if(parameter.name==='alias')parameter.schema=notebookAlias;if(parameter.name==='version')parameter.schema=int(1);}
   op['x-implementation-status']='implemented';
   const protocol=path.includes('/protocol/');
   op.description=protocol?'Datacube extension to open protocol: registered share models with the chosen versions (number and digest of the artifact), only for the Open/OIDC recipient whose credentials are attached to this share. The portable artifact comes out by a signed capacity of 60 s tied to the tenant, recipient, share, model and version, revalidated before and after the bytes; nothing executes on the publisher.'
    :'Model registered within Share (CAT-07). Add requires Share owner with normal template reading; the chosen versions (or all current ones with portable artifact) enter by unchangeable reference to the artifact. The local recipient lists the versions and downloads the portable artifact by the ML port, with the current reader reading, share, assignment and membership revalidated on each request. Remove cuts on time.';
   if(method==='post'||method==='delete'){
    if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   }
   if(path.endsWith('/models/received'))op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:int(1,100)},{name:'q',in:'query',schema:{type:'string',maxLength:256}});
   if(protocol&&path.endsWith('/models'))op.parameters.push({name:'maxResults',in:'query',schema:{type:'integer',minimum:0,maximum:1000,default:100}},{name:'pageToken',in:'query',schema:str(2048)});
   if(method==='delete'){delete op.responses['204'];op.responses['200']={description:'Association removed with CAS.',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};}
   continue;
  }
  if(path.includes('/volumes')){
   for(const parameter of op.parameters)if(parameter.name==='alias')parameter.schema=notebookAlias;
   op['x-implementation-status']='implemented';
   const protocol=path.includes('/protocol/');
   op.description=protocol?'Datacube extension to open protocol: share volumes, only for the Open/OIDC recipient whose credentials are attached to this share. Entries listed by relative path (no crossing, ceiling of 200 per page); the file leaves by signed capacity of 60 s tied to tenant, recipient, share, volume and path, revalidated before and after the bytes. External volume responds 422 as in native reading.'
    :'Volume inside Share (CAT-07). Add requires Share owner with normal volume reading; the local recipient lists the entries and reads the live files through the Volumes port, with the current reading of the publisher, share, assignment and membership revalidated in each request and reconfirmed after the bytes. Remove cuts on time.';
   if(method==='post'||method==='delete'){
    if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   }
   if(path.endsWith('/volumes/received'))op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:int(1,100)},{name:'q',in:'query',schema:{type:'string',maxLength:256}});
   if(path.endsWith('/entries'))op.parameters.push({name:'path',in:'query',schema:str(1024)},...(protocol?[{name:'maxResults',in:'query',schema:{type:'integer',minimum:0,maximum:200,default:100}},{name:'pageToken',in:'query',schema:str(2048)}]:[{$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:int(1,200)}]));
   if(path.endsWith('/files'))op.parameters.push({name:'path',in:'query',required:true,schema:str(1024)});
   if(protocol&&path.endsWith('/volumes'))op.parameters.push({name:'maxResults',in:'query',schema:{type:'integer',minimum:0,maximum:1000,default:100}},{name:'pageToken',in:'query',schema:str(2048)});
   if(!protocol&&path.endsWith('/files'))op.responses['200']={description:'Shared volume file Bytes.',content:{'application/octet-stream':{schema:{type:'string',format:'binary'}}}};
   if(method==='delete'){delete op.responses['204'];op.responses['200']={description:'Association removed with CAS.',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};}
   continue;
  }
  if(path.includes('/protocol/')&&path.includes('/notebooks')){
   for(const parameter of op.parameters)if(parameter.name==='alias')parameter.schema=notebookAlias;
   op.description='Datacube extension to open protocol: share notebooks as static copy (code without outputs, executions or runtime), only for the Open/OIDC recipient whose credentials are attached to this share. List paged as tables; the reading reconfers share, attribution, opt-in and the current reading of the publisher.';
   if(!path.endsWith('/{alias}'))op.parameters.push({name:'maxResults',in:'query',schema:{type:'integer',minimum:0,maximum:1000,default:100}},{name:'pageToken',in:'query',schema:str(2048)});
   op['x-implementation-status']='implemented';continue;
  }
  if(path.includes('/notebooks')){
   for(const parameter of op.parameters)if(parameter.name==='alias')parameter.schema=notebookAlias;
   op['x-implementation-status']='implemented';
   op.description='Fixed snapshot of notebook code, no outputs, executions or private runtime. Only live local recipient; current reading of the publisher revalidated in each preview and clone, without expanding the normal editor. Clone uses native creation/writing permissions in the recipient\'s workspace and remains independent after revocation.';
   if(method==='post'||method==='delete'){
    if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    if(!path.endsWith('/clones'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   }
   if(path.endsWith('/notebooks/received'))op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:int(1,100)},{name:'q',in:'query',schema:{type:'string',maxLength:256}});
   if(method==='delete'){delete op.responses['204'];op.responses['200']={description:'Association removed with CAS.',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};}
   continue;
  }
  if(path.includes('/protocol/')){
   op.description='Open protocol of authorized local tables; requires PAT from the recipient and dados:read itself. Prefix by publisher; does not create recipient, membership or concession. Page linked to the current identidade/purpose/visibilidade.';
   if(!path.endsWith('/{share}'))op.parameters.push({name:'maxResults',in:'query',schema:{type:'integer',minimum:0,maximum:1000,default:100}},{name:'pageToken',in:'query',schema:str(2048)});
   op['x-implementation-status']='implemented';continue;
  }
  op['x-implementation-status']='implemented';
  if(path.startsWith('/v1/open-sharing/catalogs')||path.endsWith('/{id}/catalogs')){
   op.description='CON-06, consumer: catalog created from a share of the imported provider. Requires CREATE CATALOG; schematics and tables come from protocol (share metadata) and each table wins a dataset without snapshot with the SELECT policy of the others; read only. The lines (/rows, preview) and SELECT in the SQL editor check SELECT and USE CATALOG/USE SCHEMA, open the token in the safe and download the pre-signed files by the exit barrier (public address only, no redirect, ceilings).';
   if(method==='post'){op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});const success=Object.keys(op.responses).find(s=>s.startsWith('2'));delete op.responses[success];op.responses['201']={description:'Catalog created.',headers:{ETag:{schema:{type:'string'}}},content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};}
   if(path==='/v1/open-sharing/catalogs')op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100}});
   if(path.endsWith('/tables'))op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100}},{name:'schema',in:'query',schema:str(128)});
   if(path.endsWith('/rows'))op.parameters.push({name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:1000,default:100}});
   continue;
  }
  if(path.startsWith('/v1/open-sharing/providers')){
   op.description='CON-06, consumer: external OpenSharing provider imported by profile file (Delta Sharing open). Import, change profile and remove require metastore administrator; the bearer token goes straight to the vault and never returns in response, trail or error; the endpoint needs to be public https by the exit barrier. The lists of shares, schemas and tables are read from the provider by protocol with the saved credentials; expired profile refusal before going to the network.';
   if(method==='post'||method==='put'||method==='delete'){
    if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    if(method!=='post'&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
    const success=Object.keys(op.responses).find(s=>s.startsWith('2'));delete op.responses[success];
    op.responses[method==='post'?'201':'200']={description:'Provider changes saved. The response omits credentials.',headers:{ETag:{schema:{type:'string'}}},content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};
   }
   if(method==='get'&&path==='/v1/open-sharing/providers')op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100}});
   continue;
  }
  if(path.endsWith('/oidc')||path.endsWith('/oidc-policy')){
   op.description='Recipient Open by Federation OIDC: the token is signed by the recipient IdP (JWKS read by the exit barrier of the installation) and conferred by signature, iss, aud (fixed by Datacube), exp/nbf/iat, subject\'s clay and required lims. No Datacube token bearer is issued; revoking the recipient cuts access. Creating requires metastore and opt-in administrator; policy requires CAS.';
   if(method==='post'||method==='put'){
    if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    if(method==='put'&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
    const success=Object.keys(op.responses).find(s=>s.startsWith('2'));delete op.responses[success];
    op.responses[method==='post'?'201':'200']={description:'Consignee/politics persisted; without credential or secret in the answer.',headers:{ETag:{schema:{type:'string'}}},content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};
   }
   continue;
  }
  if(path.endsWith('/activation')||path.endsWith('/open')||path.endsWith('/rotate')||path.endsWith('/revoke')){
   op.description='Open Consignee with native service without groups, explicit opt-in of the metastore and captured time (maximum one year). Activation of seven days or less; PAT delivered once by public POST authorized by capacity. Rotation/repeal requires CAS from the recipient and revokes only credentials issued by this stream; preserves credentials and independent permissions.';
   if(method==='post'){
    if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
    if(path.includes('/{id}/')&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   }
   continue;
  }
  op.description='Authenticated log of local shares and recipients. Create requires metastore administrator; read and edit require owner or administrator. Register does not create membership, binding, read grant or external credentials.';
  if(path.endsWith('/delivery'))op.description='Local asset and recipient configuration, with CAS and receipt. Activate publishes read-only concessions with living provenance and own links. Revogar cuts the derived concessions and preserves independent accesses. Sources with masks/data filters are not yet shareable.';
  if(path.endsWith('/context'))op.description='Authenticated UI context. Local identifier is address, non-credit. Only metastore administrator receives the directory of existing destinations with active membership on both ends; does not create association or grants access.';
  if(path.endsWith('/received'))op.description='Local shares received by the current sujeito/workspace, limited to living provenance and current native reading of each asset, including markings and justification. Signed cursor linked to identity and visible set.';
  if(method==='get'&&!path.includes('/{id}')&&!path.endsWith('/context'))op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:25}},{name:'q',in:'query',schema:{type:'string',maxLength:256}});
  if(path.endsWith('/context'))op.parameters.push({name:'q',in:'query',schema:{type:'string',maxLength:256}});
  if(method==='delete'){
   op.description=path.includes('/shares/')
    ?'Delete the share with CAS and Idempotency-Key (owner or metastore administrator): removes the items (tables, notebooks, volumes, templates) and concessions to recipients. From the commit all reading responds as nonexistent: location, Open protocol by PAT or OIDC, signed capabilities already issued and catalogs mounted from the share. Independent accesses are preserved; the event goes to the track. Unexistent or unaccessed responds 404; old If-Match, 409.'
    :'Deletes the recipient with CAS and Idempotency-Key (owner or metastore administrator): revokes the Open credentials of this stream, activation and OIDC policy and cuts its concessions on all shares; Live readings and capabilities stop at commit and the recipient disappears from lists. Other recipients of the same share and credenciais/permiss independent of the service are preserved. No or no access responds 404; If-Match old, 409.';
   if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
   if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   op.responses['204']={description:'Deleted; all derivative access cut in commit. Replay of same Idempotency-Key also responds 204.'};
   continue;
  }
  if(method==='post'||method==='put'){
   if(!op.parameters.some(p=>p.$ref==='#/components/parameters/IdempotencyKey'))op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
   if(method==='put'&&!op.parameters.some(p=>p.$ref==='#/components/parameters/IfMatch'))op.parameters.push({$ref:'#/components/parameters/IfMatch'});
   const success=Object.keys(op.responses).find(s=>s.startsWith('2'));delete op.responses[success];
   op.responses[method==='post'?'201':'200']={description:path.endsWith('/delivery')?'Persisted configuration and updated derivative concessions.':'Persisted metadata; without giving access to data.',headers:{ETag:{schema:{type:'string'}}},content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/'+output}}}};
  }
 }
 const base='/v1/open-sharing/protocol/{publisher}',table=base+'/shares/{share}/schemas/{schema}/tables/{table}';
 const errors=Object.fromEntries(['400','401','403','404','422','429','503'].map(code=>[code,{description:'Refuse without exposing data or credentials.',content:{'application/problem+json':{schema:{$ref:'./datacube.schema.json#/$defs/Problem'}}}}]));
 const operation=(path,method,operationId,content)=>{
  const parameters=[...path.matchAll(/\{(\w+)\}/g)].map(m=>({name:m[1],in:'path',required:true,schema:id}));
  const op={operationId,summary:'Authorized external reading of OpenSharing',tags:['dados'],'x-owner':'dados','x-implementation-status':'implemented',security:[{sessionBearer:[]}],parameters,responses:{'200':{description:'Authorized content; snapshot and revalidated authority.',...(content?{content}: {})},...structuredClone(errors)}};
  paths[path]||={};paths[path][method]=op;return op;
 };
 const version=operation(table+'/version','get','open_sharing_protocol_version');version.responses['200'].headers={'Delta-Table-Version':{schema:{type:'integer',minimum:0},description:'Current snapshot version.'}};
 const meta=operation(table+'/metadata','get','open_sharing_protocol_metadata',{'application/x-ndjson':{schema:{type:'string'}}});
 meta.parameters.push({name:'version',in:'query',schema:int(0,9007199254740991)});
 const query=operation(table+'/query','post','open_sharing_protocol_query',{'application/x-ndjson':{schema:{type:'string'}}});
 query.requestBody={required:false,content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/OpenSharingProtocolQuery'}}}};
 query.description='Reading a Share asset without free SQL. Hints are suggestions and can be ignored. Materializes the validated snapshot, applies consumer filtro/governance and designs columns; up to 100000 lines/500000cells/16MiB/20s, without truncating. File URLs have signed capacity60s, without PAT, and revalidate credentials, identity, concession, source, snapshot and antes/depois download policy. It does not support history, CDF or responsiveformat=delta.';
 const file=operation(base+'/files','get','open_sharing_protocol_file',{'application/octet-stream':{schema:{type:'string',format:'binary'}}});
 const modelFile=operation(base+'/model-files','get','open_sharing_protocol_model_file',{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/PortableModelArtifact'}}});
 modelFile.security=[{sharingFileTicket:[]}];modelFile.parameters.push({name:'ticket',in:'query',required:true,schema:str(4096)});modelFile.description='Artefact capability emitted only by GET .../models/{alias}/versions/{version}/artifact authorized. Credential, share, assignment, reading of the publisher and the artifact itself (digest) are revalidated before and after the bytes; capacity of 60 s and no-store.';
 const volumeFile=operation(base+'/volume-files','get','open_sharing_protocol_volume_file',{'application/octet-stream':{schema:{type:'string',format:'binary'}}});
 volumeFile.security=[{sharingFileTicket:[]}];volumeFile.parameters.push({name:'ticket',in:'query',required:true,schema:str(4096)});volumeFile.description='Volume file capacity issued only by GET .../volumes/{alias}/files authorized. It is not storage URL. Credential, share, assignment, reader reading and the file itself (size and digest) are revalidated before and after bytes; capacity of 60 s and no-store.';
 file.security=[{sharingFileTicket:[]}];file.parameters.push({name:'ticket',in:'query',required:true,schema:str(4096)},{name:'Range',in:'header',schema:str(128)});file.description='File capacity issued only by authorized query. It is not storage URL. Native living credentials and all restrictions are revalidated; short capacity, own purpose and no-store. Supports a Range bytes per request.';
 file.responses['206']=structuredClone(file.responses['200']);file.responses['416']={description:'Range out of authorized file.'};
 const activationPath='/v1/open-sharing/activations/{id}';
 const preview=operation(activationPath,'get','open_sharing_activation_preview',{'text/html':{schema:{type:'string'}}});
 preview.security=[{sharingRecipientActivation:[]}];preview.parameters.push({name:'ticket',in:'query',required:true,schema:str(4096)});
 preview.description='Public Page Datacube to receive the credentials. GET/HEAD checks the current capacity and state without consuming, creating session or issuing PAT. No-store and without external resources.';
 const download=operation(activationPath,'post','open_sharing_activation_download',{'application/octet-stream':{schema:{type:'string',format:'binary'}}});
 download.security=[{sharingRecipientActivation:[]}];download.parameters.push({name:'ticket',in:'query',required:true,schema:str(4096)});
 download['x-protocol']='open-sharing-one-time-activation';
 download.requestBody={required:false,content:{'application/json':{schema:obj({})},'application/x-www-form-urlencoded':{schema:obj({})}}};
 download.description='It consists of a single time signed activation, under line lock and in the same transaction as the native issue/audit. Answer is the default profile file (shareCredentialsVersion,endpoint,bearerToken,expirationTime). Capacity is the unique use key; second call does not re-emmit or repeat secret. No PAT in receipt, URL or database of Catalog. Failure rollback; expiration/opt-out/revogation are reread. No session, Idempotency-Key or If-Match of the recipient.';
}
