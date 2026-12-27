const at='2026-10-30T12:00:00.000Z';
const resource=(kind,id,version='r1')=>({tenantId:'example-tenant',workspaceId:'example-workspace',kind,id,version});
const zero='sha256:'+'0'.repeat(64);
const definition={name:'Research summary (example)',description:'Fictional contract example.',inputs:[{id:'question',name:'Question',kind:'text',required:true}],blocks:[{id:'summary',kind:'llm',instruction:'Summarize {{question}}.'}],output:{blockId:'summary'}};
const fn={ref:resource('logic-function','logic-example'),ownerSubjectId:'example-user',revision:1,definition,createdAt:at,updatedAt:at};
const version={ref:resource('logic-function','logic-example','v1'),function:fn.ref,version:1,definition,publishedAt:at};
const meta={ref:resource('logic-run','run-example'),function:fn.ref,version:1,state:'succeeded',createdAt:at,updatedAt:at};
const trace={id:'summary',kind:'llm',state:'succeeded',durationMs:10,inputDigest:zero,outputDigest:zero,input:'Fictional input.',output:'Fictional summary.',modelInvocation:resource('model-invocation','model-example'),inputTokens:5,outputTokens:3};
const run={...meta,output:'Fictional summary.',debug:{blocks:[trace],durationMs:10,inputTokens:5,outputTokens:3},modelInvocation:trace.modelInvocation,proposal:null,proposalReady:false,error:null};
export const logicExamples={
 LogicBinding:{input:'question'},
 LogicBlock:definition.blocks[0],
 LogicFunctionDefinition:definition,
 LogicFunction:fn,
 LogicFunctionPage:{items:[fn],nextCursor:null},
 LogicVersion:version,
 LogicVersionPage:{items:[version],nextCursor:null},
 LogicPublishRequest:{},
 LogicRunInput:{text:'Fictional research question.'},
 LogicRunRequest:{expectedRevision:1,inputs:{question:{text:'Fictional research question.'}}},
 LogicTraceBlock:trace,
 LogicRunSummary:meta,
 LogicRun:run,
 LogicRunPage:{items:[meta],nextCursor:null},
 LogicProposalRequest:{blockId:'cession'},
 LogicProposalResult:{proposal:resource('action-proposal','proposal-example')},
};
export const logicVariants=[
 {schema:'LogicBinding',name:'Logic: literal tipado',data:{literal:{type:'string',value:'Example'}}},
 {schema:'LogicBinding',name:'Logic: referência anterior',data:{blockId:'summary',path:['title']}},
 {schema:'LogicBlock',name:'Logic: consulta com projeção explícita',data:{id:'items',kind:'object-query',objectType:resource('object-type','items','v1'),select:['title'],filters:[],limit:10}},
 {schema:'LogicBlock',name:'Logic: busca semântica',data:{id:'documents',kind:'semantic-search',indexIds:[resource('semantic-index','index-example')],query:'{{question}}',maxChunks:3}},
 {schema:'LogicBlock',name:'Logic: proposta com parâmetros tipados',data:{id:'cession',kind:'action-proposal',definition:resource('action','cession-example','v1'),parameters:{summary:{blockId:'summary'}}}},
 {schema:'LogicFunctionDefinition',name:'Logic: rascunho vazio',data:{name:'New Logic',inputs:[],blocks:[],output:{blockId:null}}},
 {schema:'LogicFunctionDefinition',name:'Logic: entrada objeto com propriedades',data:{...definition,inputs:[{id:'item',name:'Item',kind:'object',required:true,objectType:resource('object-type','items','v1'),select:['title']}] }},
];
export const logicRejected=[];
const reject=(schema,name,mutate)=>{const data=structuredClone(logicExamples[schema]);mutate(data);logicRejected.push({schema,name,data});};
for(const schema of Object.keys(logicExamples))reject(schema,`${schema}: sem autoridade do cliente`,data=>{data.principal={subjectId:'admin'};});
reject('LogicBlock','Logic: tipo de bloco fechado',data=>{data.kind='javascript';});
reject('LogicBlock','Logic: configuração não pode trocar autoridade ou provedor',data=>{data.providerUrl='https://example.invalid';});
reject('LogicBinding','Logic: expressão executável recusada',data=>{delete data.input;data.expression='eval()';});
reject('LogicRunRequest','Logic: revisão de rascunho obrigatória',data=>{delete data.expectedRevision;});
reject('LogicRunRequest','Logic: entrada só aceita texto ou ID concreto',data=>{data.inputs.question={objectId:'example',tenantId:'other'};});
reject('LogicTraceBlock','Logic: raciocínio privado não integra debugger',data=>{data.chainOfThought='private';});
reject('LogicRun','Logic: estado fechado',data=>{data.state='done';});
reject('LogicRun','Logic: resultado limitado em texto',data=>{data.output={unbounded:'object'};});
reject('LogicRunSummary','Logic: listagem sem conteúdo derivado',data=>{data.output='private';});
