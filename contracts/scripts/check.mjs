import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import SwaggerParser from '@apidevtools/swagger-parser';
import { outputs, root, registry, concepts, schemas } from './generate.mjs';
import { protocol } from '../src/protocols.mjs';

// Scope backend keeps all validations and deletes only the dictionary out of contracts/.
for (const [name, content] of outputs) { if(process.argv.includes('--backend-only') && name==='../docs/contratos/dicionario-v1.md')continue; assert.equal(fs.readFileSync(path.resolve(root, name), 'utf8'), content, `${name}: outdated artifact, turn npm run generate`); }
const ids = new Map();
const storage = new Map();
for (const c of concepts) {
  assert(!ids.has(c.id), `ID repetido: ${c.id}`); ids.set(c.id,c);
  assert(registry.groups.includes(c.group), `Unknown owner: ${c.id}`);
  assert(['proposed', 'implemented'].includes(c.canonical_status), `Invalid canonical state: ${c.id}`);
  assert(c.canonical_storage && typeof c.canonical_storage === 'string');
  const schema = c.contract.split('#/$defs/')[1];
  assert(schemas[schema], `Absent contract: ${c.id}`);
  assert.equal(schemas[schema]['x-owner'], c.group, `Contract in another group: ${c.id}`);
  if (!c.alias_of) { assert(!storage.has(c.canonical_storage), `Storage with two owners: ${c.canonical_storage}`); storage.set(c.canonical_storage,c.id); }
}
for (const c of concepts) if (c.alias_of) {
  const visited = new Set([c.id]); let current = c;
  while (current.alias_of) { assert(!visited.has(current.alias_of), `Cycle alias: ${c.id}`); visited.add(current.alias_of); current = ids.get(current.alias_of); assert(current, `Alias inexistente: ${c.id}`); }
  assert.equal(c.group,current.group); assert.equal(c.canonical_storage,current.canonical_storage); assert.equal(c.contract,current.contract);
}
assert.equal(new Set(registry.routes.map(r=>r.path)).size,registry.routes.length,'Rota duplicada');
for (const route of registry.routes) {
  assert(registry.groups.includes(route.group)); assert(route.concepts.length);
  for (const id of route.concepts) assert(ids.has(id),`Route ${route.path}: concept ${id} missing`);
  assert(route.concepts.includes('identity') && route.concepts.includes('permission'), `${route.path} route without foundation`);
}
assert.equal(registry.unifications.length,11);
assert.equal(new Set(registry.unifications.map(u=>u.id)).size,11);
for (const u of registry.unifications) { assert(u.rule.length > 30); for (const c of u.concepts) assert(ids.has(c)); }
assert.equal(ids.get('dashboard').alias_of,'application');
assert.equal(ids.get('query-history').alias_of,'execution');
assert.deepEqual(schemas.Application.properties.kind.enum,['dashboard','operational','analysis']);
assert(schemas.Automation.properties.kind.enum.includes('alert'));
assert.deepEqual(schemas.Discovery.properties.origin.enum,['internal','marketplace']);
assert.deepEqual(Object.keys(registry.schema_ownership).sort(),Object.keys(schemas).sort(),'Ownership incompleto');

const schemaDoc = JSON.parse(outputs.get('v1/datacube.schema.json'));
// required in then references properties declared in parent object (JSON Schema valid).
const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
ajv.addVocabulary(['x-owner','x-concept']);
addFormats(ajv); ajv.addSchema(schemaDoc);
const validators = new Map(Object.keys(schemas).map(name => [name, ajv.compile({ $ref: `${schemaDoc.$id}#/$defs/${name}` })]));
const valid = JSON.parse(outputs.get('fixtures/valid.json'));
const invalid = JSON.parse(outputs.get('fixtures/rejected.json'));
assert.deepEqual(Object.keys(valid).sort(),Object.keys(schemas).sort(),'Every schema requires fixture accepted');
for (const [name,value] of Object.entries(valid)) { const validate=validators.get(name); assert(validate(value),`${name}: valid fixture refused: ${JSON.stringify(validate.errors)}`); }
for (const v of JSON.parse(outputs.get('fixtures/accepted-variants.json'))) { const validate = validators.get(v.schema); assert(validate(v.data), `${v.name}: ${JSON.stringify(validate.errors)}`); }
for (const fixture of invalid) { const validate=validators.get(fixture.schema); assert(validate,`${fixture.name}: schema inexistente`); assert(!validate(fixture.data),`${fixture.name}: invalid fixture accepted`); }
for (const name of validators.keys()) assert(invalid.some(f=>f.schema===name),`${name}: no fixture refused`);
const vectors = JSON.parse(outputs.get('fixtures/protocols.json'));
for (const v of vectors) assert.deepEqual(protocol(v.protocol,v.input),{accepted:v.accepted,code:v.code},v.name);
for (const name of new Set(vectors.map(v=>v.protocol))) { assert(vectors.some(v=>v.protocol===name&&v.accepted),`${name}: Miss accepted`); assert(vectors.some(v=>v.protocol===name&&!v.accepted),`${name}: missing refusal`); }

const apiPath=path.join(root,'v1/openapi.json');
const validatedApi = await SwaggerParser.validate(apiPath,{resolve:{http:false}});
const api=JSON.parse(fs.readFileSync(apiPath,'utf8'));
const operationIds=new Set();
for (const [route,item] of Object.entries(api.paths)) for (const [method,op] of Object.entries(item)) {
  assert(!operationIds.has(op.operationId),`OperationId duplicado: ${op.operationId}`); operationIds.add(op.operationId);
  assert(registry.groups.includes(op['x-owner'])); assert(op.security.length);
  if (op.responses['202']) {
    const response=op.responses['202']; assert(response.headers.Location, `${route}: monitor without Location`);
    const monitor=Object.values(api.paths).flatMap(p=>Object.entries(p)).find(([verb,v])=>verb==='get'&&v.operationId===response.links?.status?.operationId)?.[1];
    assert(monitor,`${route}: monitor GET inexistente`);
    const monitorSchema=monitor.responses['200'].content['application/json'].schema, responseSchema=response.content['application/json'].schema;
    const monitorName=monitorSchema.$ref?.split('/').at(-1),responseName=responseSchema.$ref?.split('/').at(-1);
    // Compound monitor can accept the exact contract of admission as an explicit variant.
    const includesResponse=monitorName&&responseName&&schemas[monitorName]?.oneOf?.some(v=>v.$ref===`#/$defs/${responseName}`);
    if(!includesResponse)assert.deepEqual(monitorSchema,responseSchema,`${route}: monitor uses another contract`);
  }
  for (const ref of [...JSON.stringify(op).matchAll(/datacube\.schema\.json#\/\$defs\/([A-Za-z0-9]+)/g)]) assert(schemas[ref[1]]);
  const bodyRef=op.requestBody?.content['application/json']?.schema.$ref??'';
  if(bodyRef.endsWith('/TimeSeriesQuery')){
    assert(op.responses['200'],`${route}: Time query needs to return200`);
    assert(!op.responses['201'],`${route}: Time query does not create resource`);
    assert(!op.parameters.some(p=>p.$ref?.endsWith('/IdempotencyKey')||p.$ref?.endsWith('/IfMatch')),`${route}: Time query is reading`);
  }
  // A Hive client sends TCLiservice, no REST mutation headers. The exception is unique
  // and requires binary corpo/resposta; internal calls use their common controls.
  if(method==='post'&&route==='/v1/compute-pools/{id}/sql'){
    assert.equal(op['x-protocol'],'hive-server2-thrift-binary');
    assert.equal(op.requestBody.content['application/x-thrift'].schema.format,'binary');
    assert.equal(op.responses['200'].content['application/x-thrift'].schema.format,'binary');
    assert.equal(op.requestBody.content['application/json'],undefined);
    continue;
  }
  // Closed exception: the activation capacity is the nonce persisted under CAS; repeat does not return the secret.
  if(method==='post'&&route==='/v1/open-sharing/activations/{id}'){
    assert.equal(op['x-protocol'],'open-sharing-one-time-activation');
    assert.deepEqual(op.security,[{sharingRecipientActivation:[]}]);
    assert.equal(op.responses['200'].content['application/octet-stream'].schema.format,'binary');
    assert.equal(op.requestBody.content['application/json'].schema.additionalProperties,false);
    assert.deepEqual(op.requestBody.content['application/json'].schema.properties,{});
    continue;
  }
  // The two inference clients use the native protocol, explicitly not idempotent.
  // Do not extend this rule to Gateway REST mutations.
  if (method==='post' && ['/v1/ai-gateway/anthropic/v1/messages','/v1/ai-gateway/codex/v1/responses'].includes(route)) {
    assert.equal(op['x-owner'],'tess');
    assert.deepEqual(op.security,[{sessionBearer:[]}]);
    assert.deepEqual(op.parameters,[{name:'X-Request-Id',in:'header',required:false,schema:{type:'string',minLength:1,maxLength:128}}]);
    assert.equal(op.requestBody.required,true);
    const native=op.requestBody.content['application/json'].schema;
    assert.deepEqual(native.required,['model']);
    assert.deepEqual(native.properties.model,{type:'string',minLength:1,maxLength:256});
    assert.equal(native.properties.stream.type,'boolean');
    assert.equal(op.responses['200'].content['text/event-stream'].schema.type,'string');
    assert.equal(op.responses['200'].content['application/json'].schema.type,'object');
    assert.match(op.description,/Repeating a request invokes the model again\./);
    continue;
  }
  if (method==='post'&&!['PolicyCheck','ObjectQuery','TimeSeriesQuery','GraphQuery','GeoQuery','AnalysisAggregateQuery','AnalysisPathQuery','ObjectGraphRequest','ObjectGeoRequest','MemoryRecallRequest','RoutingRequest','ProviderTestRequest','AppWidgetReadRequest','ObjectAroundRequest','AlertConditionTest','OpenSharingProtocolQuery'].some(n=>bodyRef.endsWith('/'+n))) {
    // DAT-93: presence heartbeats and resolving or reopening a thread are idempotent by nature (equal final state); creating thread and responding take Idempotency-Key without If-Match (no revision to check).
    // DAT-331: The update's claim consumes a single-use ticket; repeat is 404.
    const naturallyIdempotent=/\/presence$|:(resolve|reopen)$|^\/v1\/installation\/update-requests\/claim$/.test(route),collab=route.includes('/comment-threads')||route.endsWith('/presence');
    // DAT-206: call transitions and the discovery of MCP servers are state machines with CAS on the server (required source state) and Idempotency-Key; there is no numerical review to check.
    const mcpState=route.startsWith('/v1/tess/mcp-');
    // DAT-178: benchmark case and benchmark execution are creations (Idempotency-Key); single execution per agent is guaranteed on the server without revision to check.
    const benchmarkCreate=/^\/v1\/tess-agents\/\{id\}\/benchmark(s|-runs)$/.test(route);
    // DAT-279 CMP-05: The line editing of the Datacube Database identifies the line by the entire primary key and requires it to affect exactly 1 line (if not undone, 409); the line has no revision to check, and the repetition is barred by Idempotency-Key.
    const lakebaseRows=/^\/v1\/lakebase\/projects\/\{id\}\/tables\/\{schema\}\/\{name\}\/rows$/.test(route);
    if(!naturallyIdempotent) assert(op.parameters.some(p=>p.$ref?.endsWith('/IdempotencyKey')),`${route}: no idempotence`);
    // Validate accepts * and returns ETag. Required If-Match is declared in the endpoint itself.
    if(route==='/v1/bundles/{id}/deploy'){
      assert(bodyRef.endsWith('/BundleDeployRequest'));
      const match=op.parameters.find(p=>p.name==='If-Match'&&p.in==='header');
      assert.equal(match?.required,true);
      assert.deepEqual(match.schema,{type:'string',pattern:'^(?:\\*|"[^" ]+")$'});
      assert(op.responses['200'].headers.ETag);
      continue;
    }
    if(route.includes('{id}')&&!route.endsWith('/clone')&&!route.endsWith('/import')&&!collab&&!mcpState&&!benchmarkCreate&&!lakebaseRows) assert(op.parameters.some(p=>p.$ref?.endsWith('/IfMatch')),`${route}: no revision`);
  }
}
// Metatest: Validators actually refuse invalid OpenAPI document and $ref broken.
const broken=structuredClone(validatedApi); broken.info.version=7;
await assert.rejects(()=>SwaggerParser.validate(broken,{resolve:{http:false,file:false}}));
assert.throws(()=>ajv.compile({$ref:`${schemaDoc.$id}#/$defs/DoesNotExist`}));
console.log(`Contracts v1: ${validators.size} compiled schemas; ${Object.keys(valid).length} accepted; ${invalid.length} rejected; ${vectors.length} protocol vectors; ${operationIds.size} OpenAPI operations; ${concepts.length} concepts/${registry.groups.length} owners/${registry.routes.length} routes/${registry.unifications.length} unifications. OK.`);
