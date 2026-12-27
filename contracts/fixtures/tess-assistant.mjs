const ref={tenantId:'tenant-a',workspaceId:'main',kind:'dataset',id:'orders',version:'1'};
const shared={modelPolicy:'default',maxOutputTokens:512};
const response={ref:{...ref,kind:'assistant-response',id:'answer',version:'r1'},operation:'sql.generate',answer:'Consulta sugerida',payload:{sql:'SELECT id FROM orders'},sources:[{resource:ref,snapshot:{resource:ref,snapshotId:'snapshot-1',digest:'sha256:'+'a'.repeat(64)},citationId:'s1',locator:'/v1/datasets/orders/versions/1',policyVersion:'p1',kind:'dataset',contentDigest:'sha256:'+'b'.repeat(64)}],modelInvocation:{...ref,kind:'model-invocation',id:'invocation',version:'v1'},usage:{inputTokens:20,outputTokens:10,costUsd:'0',costKind:'observed'}};
import { tessGlobalExamples } from './tess-global.mjs';
export const assistantExamples={
 TessAssistantAccepted:{assistantResponseId:'answer',invocation:tessGlobalExamples.TessInvocationReceipt},
 TessNotebookGenerateRequest:{...shared,prompt:'Mostre os IDs',language:'python',cellSource:'',datasets:[ref]},
 TessSqlGenerateRequest:{...shared,prompt:'Liste os IDs',datasets:[ref]},
 TessSqlExplainRequest:{...shared,sql:'SELECT id FROM orders',datasets:[ref]},
 TessSqlFixRequest:{...shared,sql:'SELECT idd FROM orders',error:'Coluna desconhecida',datasets:[ref]},
 TessCatalogDescribeRequest:{...shared,dataset:ref,columns:['id']},
 TessCatalogAskRequest:{...shared,dataset:ref,resultId:'result-1',prompt:'Quantas linhas nesta amostra?'},
 TessDashboardWidgetRequest:{...shared,prompt:'Crie um texto',datasets:[ref],currentWidget:{id:'text',title:'Notas',kind:'text',markdown:'Notas'}},
 TessAutomationDescribeRequest:{...shared,prompt:'Marcar tabelas de cliente como pii'},
 TessAssistantResponse:response,TessAssistantResponsePage:{items:[response],nextCursor:null},
};
export const assistantRejected=Object.entries(assistantExamples).map(([schema,data])=>({name:`${schema}: propriedade desconhecida`,schema,data:{...data,untrusted:true}}));
assistantRejected.push({name:'Fix exige erro',schema:'TessSqlFixRequest',data:assistantExamples.TessSqlExplainRequest},{name:'Widget não aceita objeto arbitrário',schema:'TessDashboardWidgetRequest',data:{...assistantExamples.TessDashboardWidgetRequest,currentWidget:{suggestion:'texto'}}});
assistantRejected.push({name:'Descrição precisa identificar o objeto',schema:'TessCatalogDescribeRequest',data:{kind:'schema'}},{name:'Descrição não mistura referência legada e objeto',schema:'TessCatalogDescribeRequest',data:{...assistantExamples.TessCatalogDescribeRequest,kind:'dataset',id:'orders'}});
