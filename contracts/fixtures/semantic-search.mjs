const D='sha256:'+'1'.repeat(64),T='2026-10-30T12:00:00Z';
const resource={tenantId:'tenant-example',workspaceId:'workspace-example',kind:'semantic-index',id:'foundation-example',version:'r1'};
const index={ref:resource,name:'Example archive',revision:1,generation:1,state:'ready',modelDigest:D,createdAt:T,updatedAt:T,error:null};
const result={source:{resource:{...resource,kind:'semantic-chunk',id:'chunk-example'},snapshot:{resource:{...resource,kind:'semantic-chunk',id:'chunk-example'},snapshotId:'generation-1',digest:D},citationId:'citation-example',locator:'/v1/semantic-chunks/chunk-example',policyVersion:'policy-example',kind:'document',contentDigest:D},title:'Example image policy',text:'Fictional example: image loans require approval.',score:0.65,location:{page:1}};
result.origin={...resource,kind:'knowledge-chunk',id:'document-example',version:'r1'};
export const semanticExamples={
 SemanticSourceRequest:{kind:'media',objectId:'document:EX-D001',property:'file',extractionId:'extraction-example'},
 SemanticIndexRequest:{name:'Example archive',sources:[{kind:'type',typeId:'collection-item',properties:['description']}]},
 SemanticIndex:index,SemanticIndexPage:{items:[index],nextCursor:null},
 SemanticSearchRequest:{query:'Como posso usar a fotografia em uma publicação?',indexIds:['foundation-example'],limit:3},
 SemanticResult:result,SemanticSearch:{id:'search-example',state:'succeeded',createdAt:T,updatedAt:T,error:null,results:[result]},
};
export const semanticRejected=[
 ...Object.keys(semanticExamples).map(schema=>({schema,name:'Obrigatórios ausentes',data:{}})),
 {schema:'SemanticSourceRequest',name:'Texto e vetor do cliente não são fonte',data:{kind:'document',documentId:'example',text:'unverified',vector:[1]}},
 {schema:'SemanticResult',name:'Score fora do intervalo',data:{...result,score:2}},
 {schema:'SemanticSearchRequest',name:'Índices demais',data:{query:'Example',indexIds:Array.from({length:9},(_,n)=>'index-'+n)}},
];
