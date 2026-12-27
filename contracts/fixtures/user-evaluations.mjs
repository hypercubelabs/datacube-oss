const at='2026-10-31T03:00:00.000Z';
const ref=(kind,id,version='r1')=>({tenantId:'example-tenant',workspaceId:'example-workspace',kind,id,version});
const target={kind:'logic',id:'research-example'};
const input={kind:'logic',inputs:{question:{text:'Find the example archive note.'}}};
const evaluator={kind:'contains',expected:'EX-I001'};
const exampleCase={id:'find-note',name:'Find archive note (example)',input,evaluator};
const definition={name:'Research assistant tests (example)',target,cases:[exampleCase]};
const suite={ref:ref('evaluation-suite','suite-example'),revision:1,definition,createdAt:at,updatedAt:at};
const summary={ref:ref('evaluation-run','run-example'),suite:suite.ref,target:{...target,version:'v1'},revision:3,state:'completed',caseIds:['find-note'],createdAt:at,updatedAt:at};
const result={caseId:'find-note',state:'passed',output:'Example archive item EX-I001.',score:true,durationMs:10,inputTokens:5,outputTokens:4,modelInvocations:[ref('model-invocation','model-example')],error:null};
const metrics={total:1,completed:1,passed:1,failed:0,errors:0,durationMs:10,inputTokens:5,outputTokens:4};
export const evaluationExamples={
  UserEvaluationTarget:target,UserEvaluationInput:input,UserEvaluationEvaluator:evaluator,
  UserEvaluationCase:exampleCase,UserEvaluationSuiteDefinition:definition,UserEvaluationSuite:suite,
  UserEvaluationSuitePage:{items:[suite],nextCursor:null},UserEvaluationRunRequest:{version:'v1'},
  UserEvaluationCommand:{},UserEvaluationRunSummary:summary,UserEvaluationCaseResult:result,
  UserEvaluationMetrics:metrics,UserEvaluationRun:{...summary,definition,fingerprint:'sha256:'+'0'.repeat(64),cases:[result],metrics},
  UserEvaluationRunPage:{items:[summary],nextCursor:null},
};
export const evaluationVariants=[
  {schema:'UserEvaluationInput',name:'Evals: pergunta de agente sem variáveis',data:{kind:'studio',prompt:'Find the example photograph.',variables:[]}},
  {schema:'UserEvaluationSuiteDefinition',name:'Evals: suíte vazia antes de configurar casos',data:{...definition,cases:[]}},
  {schema:'UserEvaluationEvaluator',name:'Evals: string exata vazia',data:{kind:'exact',expected:''}},
  {schema:'UserEvaluationRunRequest',name:'Evals: somente um caso selecionado',data:{version:'v2',caseIds:['find-note']}},
];
export const evaluationRejected=[];
const reject=(schema,name,mutate)=>{const data=structuredClone(evaluationExamples[schema]);mutate(data);evaluationRejected.push({schema,name,data});};
for(const schema of Object.keys(evaluationExamples))reject(schema,`${schema}: autoridade não vem do cliente`,data=>{data.subjectId='another-user';});
reject('UserEvaluationInput','Evals: sem ferramenta executável no comando',data=>{data.tool='execute_action';});
reject('UserEvaluationEvaluator','Evals: contains vazio recusado',data=>{data.expected='';});
reject('UserEvaluationEvaluator','Evals: avaliador fechado',data=>{data.kind='javascript';});
reject('UserEvaluationRunRequest','Evals: versão publicada obrigatória',data=>{data.version='current';});
reject('UserEvaluationRunRequest','Evals: sem modelo arbitrário no comando',data=>{data.model='other-model';});
reject('UserEvaluationRunSummary','Evals: histórico não contém score',data=>{data.score=true;});
reject('UserEvaluationRunSummary','Evals: histórico não contém resposta',data=>{data.output='private answer';});
reject('UserEvaluationSuiteDefinition','Evals: no máximo cinco casos',data=>{data.cases=Array.from({length:6},(_,i)=>({...exampleCase,id:'case-'+i}));});
reject('UserEvaluationRunRequest','Evals: seleção sem duplicatas',data=>{data.caseIds=['find-note','find-note'];});
reject('UserEvaluationCaseResult','Evals: estado fechado',data=>{data.state='approved';});
reject('UserEvaluationMetrics','Evals: sem custo inventado',data=>{data.costUsd='1.23';});
