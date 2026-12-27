const value={type:'string',value:'urgente'};
const rule={kind:'modifyObject',target:'orders',properties:{priority:{static:{type:'integer',value:'2'}}}};
const condition={left:{user:'groups'},operator:'includes',right:{static:{type:'string',value:'planners'}}};
export const actionRulesExamples={
  ActionValueSource:{static:value},
  ActionParameter:{name:'orders',kind:'objectList',typeId:'order',required:true},
  ActionInputs:{reason:value},
  ActionRule:rule,
  ActionCondition:condition,
  FunctionRuleArgument:{parameter:'orders'},
  ActionEffect:{kind:'notification',destinationId:'destination-1',label:'Notify operations'},
  ActionFunctionRun:{entry:0,rule:1,functionId:'ofn-loanLimit',version:'1.0.0',executionId:'ofx-1',edits:2},
  ActionEffectReceipt:{id:'eff-1',invocationId:'inv-1',index:0,kind:'notification',destinationId:'destination-1',destinationType:'webhook',label:'Notify operations',state:'delivered',attempts:1,sends:1,summary:'Delivered on attempt 1.',canResend:true,createdAt:'2026-10-30T00:00:00.000Z',updatedAt:'2026-10-30T00:00:00.000Z'},
  ActionEdit:{kind:'modifyObject',typeId:'order',objectId:'order:PED-1',properties:{priority:{type:'integer',value:'2'}},entry:0,rule:0},
  ActionExecution:{invocation:{tenantId:'t1',workspaceId:'w1',kind:'action-invocation',id:'inv-1',version:'r1'},proposal:{tenantId:'t1',workspaceId:'w1',kind:'action-proposal',id:'prop-1',version:'r2'},definition:{tenantId:'t1',workspaceId:'w1',kind:'action',id:'registrar_emprestimo',version:'v1'},proposedBy:{kind:'person',subjectId:'user-1'},proposedAt:'2026-11-02T10:00:00.000Z',approvedBy:{subjectId:'user-2',decidedAt:'2026-11-02T10:05:00.000Z',reason:null},appliedBy:'user-2',appliedAt:'2026-11-02T10:05:00.000Z',changes:[{kind:'modifyObject',typeId:'order',objectId:'order:PED-1',property:'status',relation:null,targetId:null,before:{type:'string',value:'Aberto'},after:{type:'string',value:'Emprestado'},beforeRecorded:true}]},
  ActionExecutionPage:{items:[],nextCursor:null},
  RulesActionDefinitionRequest:{actionId:'priorizar',parameters:[{name:'orders',kind:'objectList',typeId:'order',required:true}],rules:[rule],submissionCriteria:[{condition,failureMessage:'Somente planejadores.'}]},
};
export const actionRulesRejected=Object.keys(actionRulesExamples).map(schema=>({schema,name:schema+': estrutura inválida',data:schema==='ActionInputs'?[]:{}}));
