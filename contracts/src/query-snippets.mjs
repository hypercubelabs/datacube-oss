import {arr,bool,id,int,nullable,obj,ref,str,time} from './common.mjs';

const fields={trigger:{...str(128),pattern:'^[^\\s\\u0000-\\u001f\\u007f]+$'},description:{type:'string',maxLength:1000},code:str(100000)};
export const querySnippets={
 QuerySnippetRequest:obj(fields),
 QuerySnippet:obj({id,...fields,ownerSubjectId:id,revision:int(1),createdAt:time,updatedAt:time,deletedAt:nullable(time),canEdit:bool,canDelete:bool}),
 QuerySnippetPage:obj({items:arr(ref('QuerySnippet'),0,100),nextCursor:nullable(str(2048))}),
};
const request={trigger:'where_amount',description:'Filtro de valor',code:'WHERE amount > ${1:100}'};
export const snippetExamples={QuerySnippetRequest:request,QuerySnippet:{id:'snippet-1',...request,ownerSubjectId:'ana',revision:1,createdAt:'2026-11-02T00:00:00.000Z',updatedAt:'2026-11-02T00:00:00.000Z',deletedAt:null,canEdit:true,canDelete:true},QuerySnippetPage:{items:[],nextCursor:null}};
export const snippetRejected=Object.entries(snippetExamples).map(([schema,data])=>({schema,name:`${schema}: campo desconhecido`,data:{...data,unknown:true}}));
export const snippetEndpoints=[
 ['get','/v1/query-snippets','transformacao','QuerySnippetPage'],
 ['post','/v1/query-snippets','transformacao','QuerySnippet','QuerySnippetRequest'],
 ['get','/v1/query-snippets/{id}','transformacao','QuerySnippet'],
 ['put','/v1/query-snippets/{id}','transformacao','QuerySnippet','QuerySnippetRequest'],
 ['delete','/v1/query-snippets/{id}','transformacao','QuerySnippet'],
 ['post','/v1/query-snippets/{id}/restore','transformacao','QuerySnippet'],
];
export function snippetPaths(paths){
 for(const [method,path] of snippetEndpoints){
  const op=paths[path][method];op['x-implementation-status']='implemented';
  if(method==='put'||method==='delete')op.parameters.push({$ref:'#/components/parameters/IdempotencyKey'},{$ref:'#/components/parameters/IfMatch'});
  if(method==='delete'){op.responses['200']={description:'Logical exclusion with review; preserved content for restoration.',headers:{ETag:{description:'Quote review for If-Match.',schema:{type:'string'}}},content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/QuerySnippet'}}}};delete op.responses['204'];}
  if(method==='get'&&path==='/v1/query-snippets')op.parameters.push({$ref:'#/components/parameters/Cursor'},{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100,default:10}},{name:'includeDeleted',in:'query',schema:{type:'boolean',default:false}},{name:'prefix',in:'query',schema:{type:'string',maxLength:128}});
 }
}
