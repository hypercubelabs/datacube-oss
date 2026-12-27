import {obj,arr,str,id,int,ref,en} from './common.mjs';
export const playground={
 PlaygroundParameters:obj({temperature:{type:'number',minimum:0,maximum:2},topP:{type:'number',minimum:0,maximum:1}},['temperature','topP']),
 PlaygroundModel:obj({id,name:str(256),model:ref('ResourceRef'),policy:id,contextTokens:int(1,10000000),parameters:arr(en('temperature','topP'),0,2),maxOutputTokens:int(1,25000)}),
 PlaygroundModels:obj({items:arr(ref('PlaygroundModel'),0,256)}),
 PlaygroundRequest:obj({model:ref('ResourceRef'),policy:id,messages:arr(obj({role:en('system','user','assistant'),content:str(20000)}),1,41),maxOutputTokens:int(1,25000),parameters:ref('PlaygroundParameters')}),
 PlaygroundReply:obj({state:en('accepted','running','succeeded','failed','canceled','unknown'),invocation:ref('ModelInvocation'),guardrail:obj({code:en('guardrail_blocked','guardrail_unavailable'),reason:en('pii','safety')},['reason'])},['guardrail']),
};
const model={id:'example-model',name:'Example model',model:{tenantId:'tenant',workspaceId:'workspace',kind:'model',id:'example-model',version:'v1'},policy:'serving',contextTokens:32000,parameters:['temperature','topP'],maxOutputTokens:1000};
export const playgroundExamples={PlaygroundParameters:{},PlaygroundModel:model,PlaygroundModels:{items:[]},PlaygroundRequest:{model:model.model,policy:'serving',messages:[{role:'user',content:'Example prompt'}],maxOutputTokens:1000,parameters:{}}};
export const playgroundRejected=[{schema:'PlaygroundModel',name:'model-no-extra-fields',data:{...model,endpoint:'https://private.invalid'}},{schema:'PlaygroundModels',name:'models-no-extra-fields',data:{items:[],tenantId:'other'}},{schema:'PlaygroundReply',name:'receipt-required',data:{state:'succeeded'}},{schema:'PlaygroundRequest',name:'no-forged-identity',data:{...playgroundExamples.PlaygroundRequest,tenantId:'other'}},{schema:'PlaygroundParameters',name:'unsupported-topK',data:{topK:10}},{schema:'PlaygroundRequest',name:'no-tools',data:{...playgroundExamples.PlaygroundRequest,messages:[{role:'tool',content:'not permitted'}]}}];
export const playgroundEndpoints=[['get','/v1/playground/models','tess','PlaygroundModels'],['post','/v1/playground/requests','tess','PlaygroundReply','PlaygroundRequest'],['get','/v1/playground/requests/{key}','tess','PlaygroundReply']];
