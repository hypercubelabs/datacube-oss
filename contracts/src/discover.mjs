import {obj,arr,str,id,int,bool,time} from './common.mjs';
// DAT-248 (GOV-03): Domains are those of Manage Discover (dados.discover_domains); the asset enters by the domain's governed
// tag or by the domain tag with its name. No domain namespace or loose tag derivatives.
export const discovery={
 DiscoverAsset:obj({id:str(256),name:str(128),type:{const:'Table'},namespace:str(128),domains:arr(id,0,50),ownerSubjectId:id,owned:bool,certified:bool,deprecated:bool,description:{type:'string',maxLength:2000},updatedAt:time,tags:arr(str(256),0,50)}),
 DiscoverDomain:obj({id,name:str(256),tag:{type:'string',maxLength:256},namespace:{type:'string',maxLength:128},assetCount:int(0),source:{type:'string',enum:['domain']}}),
 DiscoverOverview:obj({assets:arr({$ref:'#/$defs/DiscoverAsset'},0,2000),domains:arr({$ref:'#/$defs/DiscoverDomain'},0,100000)}),
};
export const discoveryExamples={DiscoverAsset:{id:'workspace.default.orders',name:'orders',type:'Table',namespace:'workspace.default',domains:['domain-one'],ownerSubjectId:'ana',owned:true,certified:false,deprecated:false,description:'',updatedAt:'2026-11-01T00:00:00.000Z',tags:[]},DiscoverDomain:{id:'domain-one',name:'Finance',tag:'Finance',namespace:'',assetCount:1,source:'domain'},DiscoverOverview:{assets:[],domains:[]}};
export const discoveryRejected=Object.entries(discoveryExamples).map(([schema,data])=>({schema,name:`${schema}: fechado`,data:{...data,unexpected:true}}));
