/**
 * Generate src/core/api/operations.js from contracts/v1/openapi.json (DAT-46).
 * Keep only the fields used by the client. Each entry includes the operation ID, method,
 * path, request and response types, success status and internal flag.
 * `node scripts/gen-api-operations.mjs` writes the file. Pass `--check` to detect stale output.
 */
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const spec=fileURLToPath(new URL('../../contracts/v1/openapi.json',import.meta.url));
const target=fileURLToPath(new URL('../src/core/api/operations.js',import.meta.url));
const refName=ref=>typeof ref==='string'?ref.split('/').at(-1):null;
const methods=['get','post','put','patch','delete'];

export function build(){
 const text=fs.readFileSync(spec,'utf8'),openapi=JSON.parse(text),digest='sha256:'+createHash('sha256').update(text).digest('hex'),rows=[];
 for(const [path,item] of Object.entries(openapi.paths))for(const method of methods){
  const op=item[method];if(!op)continue;
  const ok=Object.keys(op.responses).filter(code=>/^2/.test(code)).sort()[0];
  rows.push({id:op.operationId,method:method.toUpperCase(),path,
   request:refName(op.requestBody?.content?.['application/json']?.schema?.$ref),
   response:refName(op.responses[ok]?.content?.['application/json']?.schema?.$ref),
   status:Number(ok),internal:path.startsWith('/v1/internal/')});
 }
 const line=r=>` ${r.id}:Object.freeze({method:'${r.method}',path:'${r.path}',request:${r.request?`'${r.request}'`:'null'},response:${r.response?`'${r.response}'`:'null'},status:${r.status},internal:${r.internal}}),`;
 return `// Generated from contracts/v1/openapi.json. Regenerate with \`npm run api:operations\`.
// Source: contracts/v1/openapi.json ${digest}
// Each key is a v1 operationId. The request and response fields reference schema definitions in platform/contracts-ts.
export const CONTRACT_DIGEST='${digest}';
export const OPERATIONS=Object.freeze({
${rows.map(line).join('\n')}
});
`;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const next=build();
 if(process.argv.includes('--check')){
  const current=fs.existsSync(target)?fs.readFileSync(target,'utf8'):'';
  if(current!==next){console.error('src/core/api/operations.js is outdated compared to contracts/v1/openapi.json. Run npm run api:operations to regenerate it.');process.exitCode=1;}
  else console.log('Client operations match the v1 contract.');
 }else{fs.writeFileSync(target,next);console.log('Generated '+target);}
}
