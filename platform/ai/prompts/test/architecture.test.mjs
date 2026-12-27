import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync,readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from '../../../node_modules/typescript/lib/typescript.js';
const root=fileURLToPath(new URL('../../../',import.meta.url));
// Allowlist of T3 (DAT-175): All input passes through the core. Router callers: the core (index.ts, which also rotates the typed turn of the 8 operations and Tess) and memory extraction.
// assistant.ts has become an adapter and does not call the router. Noun exceptions below (AIP Logic and provider connection test); no new ones.
const callers=new Set([
 'ai/tess/src/index.ts', // path 1: agent drive()
 'ai/memory/src/index.ts', // memory extraction within path 1
]);
const exceptions={
 'ai/tess/src/logic-execute.ts':'Caminho 4, AIP Logic: carga própria, decisão 3 do plano.',
 'api/src/modules/models.ts':'Teste de conexão do provedor, sem contexto de dados nem Tess.'
};
// External output clients (not model): the ONLY MCP client (DAT-206) and the ONLY HTTP client of the work connectors (DAT-207). They use the router
// transport (egress, public address, no redirection) and no other file can do the same; The tests below continue to break down any other path.
const externalClients=new Set(['ai/tess/src/mcp-client.ts','ai/tess/src/connector-client.ts']);
const transportNames=new Set(['createCloudTransport','createLlamaTransport','createChatTransport','createAnthropicTransport','chatBody','messagesBody','postJson']);
const paths=files(root);
const program=ts.createProgram(paths.map(p=>root+p),{module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext,allowImportingTsExtensions:true,noEmit:true,skipLibCheck:true});
const checker=program.getTypeChecker();
function violations(path,source){
 const errors=[];if(path.startsWith('ai/router/'))return errors;
 const original=program.getSourceFile(root+path);
 const ast=original?.text===source?original:ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true);
 const aliases=new Set(['router','models']);
 const member=n=>ts.isPropertyAccessExpression(n)?n.name.text:ts.isElementAccessExpression(n)&&ts.isStringLiteral(n.argumentExpression)?n.argumentExpression.text:null;
 function routerValue(n){return aliases.has(n.getText(ast))||['router','models'].includes(member(n));}
 function collect(n){if(ts.isVariableDeclaration(n)&&n.initializer&&routerValue(n.initializer))aliases.add(n.name.getText(ast));ts.forEachChild(n,collect);}collect(ast);
 function modelCall(n){
  if(ast!==original)return false;
  const signature=checker.getResolvedSignature(n),parameter=signature?.parameters[1];
  return !!parameter&&checker.typeToString(checker.getTypeOfSymbolAtLocation(parameter,n)).includes('InvokeInput');
 }
 function moduleCheck(module,n){
  if(externalClients.has(path))return;
  if(/(?:router\/.*\/|router\/)(chat|transport|cloud|llama|anthropic|http)(?:\.[cm]?[jt]s)?$/.test(module))errors.push('transporte fora do router');
  if(module==='@datacube/ai-router'&&!n.importClause?.isTypeOnly){
   const bindings=n.importClause?.namedBindings??n.exportClause;
   if(!bindings||ts.isNamespaceImport(bindings)||bindings.elements?.some(e=>!e.isTypeOnly&&transportNames.has((e.propertyName??e.name).text)))errors.push('transporte fora do router');
  }
 }
 function visit(n){
  if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier){
   moduleCheck(n.moduleSpecifier.text,n);
  }
  if(ts.isCallExpression(n)){
   const expression=n.expression.getText(ast);
   if(n.expression.kind===ts.SyntaxKind.ImportKeyword&&ts.isStringLiteral(n.arguments[0]))moduleCheck(n.arguments[0].text,n);
   if(modelCall(n)||member(n.expression)==='invoke'&&routerValue(n.expression.expression)||path==='api/src/modules/models.ts'&&expression==='need().invoke')if(!callers.has(path)&&!Object.hasOwn(exceptions,path))errors.push('chamador fora da lista');
   const method=member(n.expression)??expression;
   if(!path.startsWith('secrets/')&&(method==='providerVault'||['openForService','putServiceSecret'].includes(method)&&!n.arguments.some(a=>ts.isStringLiteral(a)&&a.text==='notification-destination')))errors.push('segredo provider fora do router');
  }
  ts.forEachChild(n,visit);
 }
 visit(ast);return errors;
}
function files(dir,prefix=''){
 return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()&&!['node_modules','test','tests','generated'].includes(e.name)?files(dir+'/'+e.name,prefix+e.name+'/'):e.isFile()&&/\.(?:ts|mjs|js)$/.test(e.name)?[prefix+e.name]:[]);
}
test('transporte, segredos de provedor e chamadores do router ficam nos donos declarados',()=>{
 const errors=paths.flatMap(path=>violations(path,readFileSync(root+path,'utf8')).map(error=>({path,error})));
 assert.deepEqual(errors,[]);
});
test('a guarda quebra para chamador, transporte e leitura de segredo falsos numa pasta de teste',()=>{
 assert.deepEqual(violations('test/falso.ts','options.router.invoke(auth,input,ctx)'),['chamador fora da lista']);
 assert.deepEqual(violations('test/falso.ts',"import {createCloudTransport as transport} from '@datacube/ai-router';"),['transporte fora do router']);
 assert.deepEqual(violations('test/falso.ts',"secrets.openForService(session,actor,id,ref,'model-provider')"),['segredo provider fora do router']);
 for(const source of ['const client=router; client.invoke(auth,input,ctx)',"router['invoke'](auth,input,ctx)"])assert.deepEqual(violations('test/falso.ts',source),['chamador fora da lista']);
 for(const source of ["import * as transport from '@datacube/ai-router'", "import('../../ai/router/src/cloud.js')", "export {createCloudTransport} from '@datacube/ai-router'"])assert.deepEqual(violations('test/falso.ts',source),['transporte fora do router']);
 assert.deepEqual(violations('test/falso.ts','vault.openForService(session,actor,id,ref)'),['segredo provider fora do router']);
});
