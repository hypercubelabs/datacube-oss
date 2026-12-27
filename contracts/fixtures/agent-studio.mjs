const T='2026-10-30T12:00:00Z';
const definition={name:'Research assistant (example)',description:'Fictional example agent.',instructions:'Find collection items and documents; propose the image release as an action.',modelPolicy:'default',tools:[{kind:'objects',name:'Collection items',objectTypes:['example-collection-item']},{kind:'semantic',name:'Archive documents',indexIds:['foundation-example']},{kind:'function',name:'Credit',functionId:'ofn-creditOf',version:'1.0.0'},{kind:'action',name:'Image release',actionIds:['example-grant-image-release']}],variables:[{name:'selection',description:'Objects selected in the app'}]};
const step={id:'inv.0',kind:'search',tool:'query_objects',title:'Find collection items',state:'done',input:'{"typeId":"example-collection-item"}',output:'1 object(s) in context',citations:['s-example'],durationMs:12,startedAt:T};
const turn={id:'turn-example',prompt:'Find the water meter photo',mode:'ask',state:'succeeded',answer:'Found the example item.',citations:[{citationId:'s-example',title:'Example brass water meter',locator:'/v1/objects/example',kind:'object',excerpt:'Fictional example'}],steps:[step],proposal:null,error:null,createdAt:T};
const agent={id:'studio-example',ownerSubjectId:'ana',revision:1,publishedVersion:1,createdAt:T,updatedAt:T,definition};
const session={id:'session-example',agentId:'studio-example',version:1,subjectId:'ana',title:'Example session',variables:[{name:'selection',values:['EX-I001']}],revision:2,turns:[turn],createdAt:T,updatedAt:T};
export const studioExamples={
 StudioTool:definition.tools[0],StudioVariable:definition.variables[0],StudioAgentDefinition:definition,StudioAgent:agent,StudioAgentPage:{items:[agent],nextCursor:null},
 StudioAgentVersion:{agentId:'studio-example',version:1,definition,publishedBy:'ana',publishedAt:T},StudioAgentVersionPage:{items:[]},
 StudioVariableValue:session.variables[0],StudioSessionRequest:{title:'Example session',variables:session.variables},StudioMessageRequest:{prompt:'Find the water meter photo',mode:'ask'},
 StudioCitation:turn.citations[0],StudioStep:step,StudioTurn:turn,StudioSession:session,StudioSessionPage:{items:[session],nextCursor:null},
};
export const studioRejected=[
 ...Object.keys(studioExamples).filter(k=>k!=='StudioSessionRequest').map(schema=>({schema,name:'Obrigatórios ausentes',data:{}})),
  {schema:'StudioSessionRequest',name:'Variável sem valores',data:{variables:[{name:'selection'}]}},
 {schema:'StudioTool',name:'Ferramenta desconhecida',data:{kind:'sql',name:'x'}},
 {schema:'StudioMessageRequest',name:'Modo que executa',data:{prompt:'x',mode:'run'}},
 {schema:'StudioAgentDefinition',name:'Campo de autoridade',data:{...definition,grants:['all']}},
];
