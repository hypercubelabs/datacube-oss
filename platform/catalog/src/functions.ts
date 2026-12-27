// Functions as object of the catalog (DAT-102 F1): name catalog.schema.fn in the schema tree; the versioned body continues in fundacao.artifacts (kind='function').
import { createHash, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ArtifactManifest, FunctionRequest, Principal } from '@datacube/contracts-ts';
import type { Function as CatalogFunction } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { withWorkspaceScope } from '@datacube/db';
import { catalogBindingAllows, currentPolicyVersion, decideAndAudit, decideCatalogAndAudit, publishPolicy, resolveCanonicalCatalog } from '@datacube/policy';
import type { CanonicalCatalog, DecideOptions, PermissionTarget } from '@datacube/policy';
import { indexRemove, indexUpsert } from '@datacube/search';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { bumpGovernance, isMetastoreAdmin } from './governed-tags.ts';
import { loadSchema } from './namespaces.ts';
import { parsePolicyExpression } from './policy-expression.ts';
import { policyExpressionSql } from './policy-expression-sql.ts';
import { isSystemFunctionSpace, systemMaskCatalogFunction } from './data-classification/mask-function.ts';

export interface CallableFunction {name:string;language:'sql'|'python';parameters:Array<{name:string;type:string;sqlType?:string}>;returnType:string;expression:string;digest:string;
  /** Python only (DAT-110). Store the catalog runtime (`name@version`), row or pandas batch mode and batch handler in the definition. */
  runtime?:string;parameterStyle?:'row'|'pandas';handler?:string;
  /** DAT-156: declared return SQL type (INTEGER, BIGINT, SMALLINT, DECIMAL(p,s)) and ENVIRONMENT recorded; absent in earlier functions. */
  returnSqlType?:string;environment?:FunctionEnvironment}
export interface FunctionEnvironment{dependencies:string[];environmentVersion?:string}
/**
 * * Catalogue runtimes (platform/runs/src/runtime-catalog.ts) that run UDF Python in SQL (DuckDB with numpy). The first is the default of those who do not choose; a run
 * package test checks this list against the catalog. Changing the version is explicit: CREATE OR REPLACE without runtime maintains what the function already had.
 */
export const pythonUdfRuntimes:readonly string[]=['python-3.12-data@1'];
/**
 * *FECHADA list of Runtime dependencies python-3.12-data@1 (adapters/runtimes/python-3.12-data/requirements.lock; a test checks out). There is no dynamic installation (plan decision): `ENVIRONMENT
 * (dependencies = ...)` accepts only these, without version or with fixed version, and refuses the rest with clear message.
 */
export const pythonUdfDependencies:Readonly<Record<string,string>>={numpy:'2.5.3',pandas:'3.0.6',pyarrow:'25.0.1',duckdb:'1.5.6','python-dateutil':'2.9.0.post0',six:'1.17.0',tzdata:'2026.4'};
const dependencyName=(v:string)=>v.toLowerCase().replace(/[-_.]+/g,'-');
export function assertEnvironment(environment:FunctionEnvironment):void{
  const available=Object.entries(pythonUdfDependencies).map(([n,v])=>`${n}==${v}`).join(', ');
  const refuse=(message:string)=>new Refusal(422,'capability_unsupported',[{field:'environment',reason:'unsupported'}],{errorClass:'catalog',message:`[UNSUPPORTED_ENVIRONMENT_DEPENDENCY] ${message} Python UDFs run in the closed environment ${pythonUdfRuntimes[0]} (no dynamic install). Available: ${available}.`});
  for(const spec of environment.dependencies){
    const shown=spec.length>80?spec.slice(0,80)+'…':spec;
    const m=/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:==\s*([A-Za-z0-9.!+_-]+))?$/.exec(spec.trim());
    if(!m)throw refuse(`The dependency '${shown}' is not supported (only 'name' or 'name==version').`);
    const pinned=pythonUdfDependencies[dependencyName(m[1]!)];
    if(pinned===undefined)throw refuse(`The dependency '${shown}' is not available.`);
    if(m[2]!==undefined&&m[2]!==pinned)throw refuse(`The dependency '${shown}' is not available in that version (the environment has ${dependencyName(m[1]!)}==${pinned}).`);
  }
}
/** The declared SQL type needs to be `type` of the contract (INTEGER/BIGINT/SMALLINT are integrated; DECIMAL(p,s) is decimal, p up to 38 and s up to p). */
function sqlTypeFits(type:string,sqlType:string|undefined):boolean{
  if(sqlType===undefined)return true;
  if(['INTEGER','BIGINT','SMALLINT'].includes(sqlType))return type==='integer';
  const m=/^DECIMAL\((\d{1,2}),(\d{1,2})\)$/.exec(sqlType);
  return type==='decimal'&&m!==null&&Number(m[1])>=1&&Number(m[1])<=38&&Number(m[2])<=Number(m[1]);
}
export interface FunctionRegistration{actor:Principal;requestId:string;manifest:ArtifactManifest;content:string}
export interface FunctionsOptions {policy:DecideOptions;register:(s:TenantSession,input:FunctionRegistration)=>Promise<unknown>;now?:()=>Date}
interface Row {tenant_id:string;workspace_id:string;catalog_name:string;schema_name:string;function_name:string;artifact_id:string;artifact_version:string;owner_subject_id:string|null;owner_kind:'human'|'service'|'group'|null;comment:string|null;parameters:Array<{name:string;type:string}>;return_type:string;language:'sql'|'python';deterministic:boolean;revision:number;created_at:Date;updated_at:Date;deleted_at:Date|null}
const invalid=(field='body')=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
const hidden=()=>new Refusal(404,'not_found');
const nameOk=(v:string)=>/^[a-z_][a-z0-9_]{0,254}$/.test(v);
const nsOk=(v:string)=>/^[a-z0-9][a-z0-9_]{0,62}$/.test(v);
const fq=(r:Pick<Row,'catalog_name'|'schema_name'|'function_name'>)=>`${r.catalog_name}.${r.schema_name}.${r.function_name}`;
export const functionPythonMessage='Python UDFs run in an isolated environment version (python-3.12-data@1) that is not available to this query here; define a SQL UDF that wraps it or run the code in a notebook.';
interface PythonMeta {runtime:string;parameterStyle:'row'|'pandas';handler?:string;returnSqlType?:string;environment?:FunctionEnvironment}
/** Runtime registered (and not removed) in the installation: only it can be fixed on the published body. */
const runtimeRegistered=async(s:TenantSession,ws:string,label:string)=>{const at=label.lastIndexOf('@');return ((await s.query('SELECT 1 FROM fundacao.runtime_versions WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND version=$4 AND retired_at IS NULL',[s.tenantId,ws,label.slice(0,at),label.slice(at+1)])).rowCount??0)>0;};
/** Convert `name@version` to RuntimeSelection. Publish the runtime as an object and pin it in the artifact registry to prevent removal while in use. */
const runtimeSelection=(label:string)=>{const at=label.lastIndexOf('@');return {name:label.slice(0,at),version:label.slice(at+1)};};
const contentDigest=(content:string)=>'sha256:'+createHash('sha256').update(content,'utf8').digest('hex');
const iso=(d:Date)=>new Date(d).toISOString();
const view=(r:Row,body:string,meta:PythonMeta|null=null):CatalogFunction=>({name:fq(r),catalog:r.catalog_name,schema:r.schema_name,...(r.comment?{comment:r.comment}:{}),owner:r.owner_subject_id,parameters:r.parameters as CatalogFunction['parameters'],returnType:r.return_type as CatalogFunction['returnType'],language:r.language,body,deterministic:r.deterministic,revision:r.revision,createdAt:iso(r.created_at),updatedAt:iso(r.updated_at),
  ...(meta?{runtime:meta.runtime,parameterStyle:meta.parameterStyle,...(meta.handler?{handler:meta.handler}:{}),...(meta.returnSqlType?{returnSqlType:meta.returnSqlType}:{}),...(meta.environment?{environment:meta.environment}:{})}:{})} as CatalogFunction);
export async function catalogFunctionRow(s:TenantSession,ws:string,catalog:string,schema:string,name:string,includeDeleted=false):Promise<Row|null>{
  return (await s.query<Row>(`SELECT * FROM dados.function_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND function_name=$5 ${includeDeleted?'':'AND deleted_at IS NULL'} ORDER BY created_at DESC LIMIT 1`,[s.tenantId,ws,catalog,schema,name])).rows[0]??null;
}
async function bodyOf(s:TenantSession,r:Row):Promise<string>{return (await definitionOf(s,r)).body;}
/** Body and, in Python functions, runtime, style and HANDLER recorded in the version. Python function saved before DAT-110 (without runtime) uses the default. */
async function definitionOf(s:TenantSession,r:Row):Promise<{body:string;meta:PythonMeta|null}>{
  // DAT-248 (6a-2c): the body lives in fundacao.artifacts (RLS by workspace) of the ORIGEM workspace of the catalog; reading is only the body of the function already located by politics.
  const c=(await withWorkspaceScope(s,r.workspace_id,()=>s.query<{content:string|null}>('SELECT content FROM fundacao.artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3 AND version=$4',[s.tenantId,r.workspace_id,r.artifact_id,r.artifact_version]))).rows[0]?.content;
  if(!c)return {body:'',meta:null};
  try{
    const j=JSON.parse(c) as {expression?:string;source?:string;runtime?:{name:string;version:string};parameterStyle?:'row'|'pandas';handler?:string;returnSqlType?:string;environment?:FunctionEnvironment};
    const meta:PythonMeta|null=r.language==='python'?{runtime:j.runtime?`${j.runtime.name}@${j.runtime.version}`:pythonUdfRuntimes[0]!,parameterStyle:j.parameterStyle??'row',...(j.handler?{handler:j.handler}:{}),...(j.returnSqlType?{returnSqlType:j.returnSqlType}:{}),...(j.environment?{environment:j.environment}:{})}:null;
    return {body:j.expression??j.source??'',meta};
  }catch{return {body:'',meta:null};}
}
/** Target of the kind=function permission service (EXECUTE and MANAGE by the existing service). */
export async function functionPermissionTarget(s:TenantSession,ws:string,id:string):Promise<PermissionTarget|null>{
  const p=id.split('.');if(p.length!==3)return null;
  const r=await catalogFunctionRow(s,ws,p[0]!,p[1]!,p[2]!);if(!r)return null;
  return {id:fq(r),ownerSubjectId:r.owner_subject_id,ownerKind:r.owner_kind,resourceKind:'function',revision:String(r.revision),columns:[]};
}
export function createFunctionsService(o:FunctionsOptions){
  const policy=o.policy,now=o.now??(()=>new Date());
  // DAT-248 (6a-2c). A function can belong to an open or linked catalog in another workspace.
  // The catalog service checks the binding and grants in the source workspace (`ws`).
  // The caller's local group memberships confer no rights there, including group ownership.
  const allowed=async(s:TenantSession,i:ResolvedIdentity,ws:string,kind:string,id:string,operation:string,ctx:{requestId:string})=>{
    const check={resource:{tenantId:s.tenantId,workspaceId:ws,kind,id,version:'current'},operation,purpose:i.principal.purpose};
    const {decision}=ws===i.principal.workspaceId?await decideAndAudit(s,i,check,ctx,policy):await decideCatalogAndAudit(s,i,check,ctx,policy);
    return decision.allow&&decision.rowFilterDigest===null;
  };
  const owns=(i:ResolvedIdentity,r:Row)=>!i.delegate&&r.owner_subject_id!==null&&(r.owner_kind==='group'?r.workspace_id===i.principal.workspaceId&&i.principal.groups.includes(r.owner_subject_id):r.owner_subject_id===i.principal.subjectId&&r.owner_kind===i.principal.subjectKind);
  const canRead=async(s:TenantSession,i:ResolvedIdentity,r:Row,ctx:{requestId:string})=>owns(i,r)||await allowed(s,i,r.workspace_id,'function',fq(r),'read',ctx)||await isMetastoreAdmin(s,i);
  const canManage=async(s:TenantSession,i:ResolvedIdentity,r:Row,ctx:{requestId:string})=>owns(i,r)||await isMetastoreAdmin(s,i)||await allowed(s,i,r.workspace_id,'function',fq(r),'write',ctx)&&await allowed(s,i,r.workspace_id,'function',fq(r),'delete',ctx);
  interface Space {ws:string;catalog:string;remote:boolean;scope:CanonicalCatalog}
  /** Solves the catalog by the consumer workspace: isolated without bond does not exist (404); returns the source workspace and the canonical name recorded there. */
  const space=async(s:TenantSession,i:ResolvedIdentity,catalog:string,schema:string):Promise<Space>=>{
    if(!nsOk(catalog)||!nsOk(schema))throw hidden();
    const scope=await resolveCanonicalCatalog(s,i.principal.workspaceId,catalog);if(!scope)throw hidden();
    const ws=scope.storageWorkspaceId,remote=ws!==i.principal.workspaceId;
    if(remote&&!await catalogBindingAllows(s,scope,i.principal.workspaceId,'read',i,{tenantId:s.tenantId,workspaceId:ws,kind:'schema',id:`${scope.catalogName}.${schema}`,version:'current'}))throw hidden();
    if(!await loadSchema(s,ws,scope.catalogName,schema))throw hidden();
    return {ws,catalog:scope.catalogName,remote,scope};
  };
  /** All writing from outside the original workspace passes through the link before any bypass: read_only refuses with 403, even owner or metastore administrator. */
  const writable=async(s:TenantSession,i:ResolvedIdentity,sp:Space,id:string)=>{
    if(sp.remote&&!await catalogBindingAllows(s,sp.scope,i.principal.workspaceId,'write',i,{tenantId:s.tenantId,workspaceId:sp.ws,kind:'function',id,version:'current'}))throw new Refusal(403,'forbidden');
  };
  const located=async(s:TenantSession,i:ResolvedIdentity,fullName:string)=>{
    const p=fullName.toLowerCase().split('.');if(p.length!==3)return null;
    let sp:Space;try{sp=await space(s,i,p[0]!,p[1]!);}catch(e){if(e instanceof Refusal&&e.status===404)return null;throw e;}
    return catalogFunctionRow(s,sp.ws,sp.catalog,p[1]!,p[2]!);
  };
  async function listRows(s:TenantSession,ws:string,catalog:string,schema:string){
    return (await s.query<Row>('SELECT * FROM dados.function_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND deleted_at IS NULL ORDER BY function_name LIMIT 1001',[s.tenantId,ws,catalog,schema])).rows;
  }
  return {
    async list(s:TenantSession,i:ResolvedIdentity,catalog:string,schema:string,ctx:{requestId:string}){
      if(isSystemFunctionSpace(catalog,schema))return {items:[systemMaskCatalogFunction as CatalogFunction]};
      const {ws,catalog:canon}=await space(s,i,catalog,schema),items:CatalogFunction[]=[];
      for(const r of await listRows(s,ws,canon,schema))if(await canRead(s,i,r,ctx)){const d=await definitionOf(s,r);items.push(view(r,d.body,d.meta));}
      return {items};
    },
    async get(s:TenantSession,i:ResolvedIdentity,catalog:string,schema:string,name:string,ctx:{requestId:string}):Promise<CatalogFunction>{
      if(isSystemFunctionSpace(catalog,schema)&&name==='mask_value')return systemMaskCatalogFunction as CatalogFunction;
      const {ws,catalog:canon}=await space(s,i,catalog,schema),r=await catalogFunctionRow(s,ws,canon,schema,name);
      if(!r||!await canRead(s,i,r,ctx))throw hidden();const d=await definitionOf(s,r);return view(r,d.body,d.meta);
    },
    /** Global search: the function is visible to those who read (READ or EXECUTE of schema and catalog valem), to the owner and administrator. */
    async visible(s:TenantSession,i:ResolvedIdentity,fullName:string,ctx:{requestId:string}):Promise<{name:string;owner:string|null}|null>{
      const r=await located(s,i,fullName);
      if(!r||!await canRead(s,i,r,ctx))return null;return {name:fq(r),owner:r.owner_subject_id};
    },
    /** The executor needs EXECUTE (including inherited from schema or catalog); the owner executes. */
    async assertExecute(s:TenantSession,i:ResolvedIdentity,fullName:string,ctx:{requestId:string}):Promise<void>{
      const r=await located(s,i,fullName);
      if(!r||!(owns(i,r)||await allowed(s,i,r.workspace_id,'function',fq(r),'execute',ctx)))throw hidden();
    },
    /** Callable function in query: null when it does not exist or when callers do not have EXECUTE (even error of the two cases, as in reference). */
    async callable(s:TenantSession,i:ResolvedIdentity,fullName:string,ctx:{requestId:string}):Promise<CallableFunction|null>{
      const r=await located(s,i,fullName);
      if(!r||!(owns(i,r)||await allowed(s,i,r.workspace_id,'function',fq(r),'execute',ctx)))return null;
      const {body,meta}=await definitionOf(s,r);
      return {name:fq(r),language:r.language,parameters:r.parameters as CallableFunction['parameters'],returnType:r.return_type,expression:body,digest:digest({body,p:r.parameters,t:r.return_type,l:r.language,v:r.revision,...(meta?{m:meta}:{})}),...(meta??{})};
    },
    async save(s:TenantSession,i:ResolvedIdentity,catalog:string,schema:string,rawName:string,raw:unknown,expected:number|null,key:string,ctx:{requestId:string},options:{orReplace?:boolean}={}):Promise<CatalogFunction>{
      if(!isValid('FunctionRequest',raw))throw invalid();
      const body=raw as FunctionRequest,name=rawName.toLowerCase();
      if(!nameOk(name))throw invalid('name');
      assertIdempotencyKey(key);
      const sp=await space(s,i,catalog,schema),ws=sp.ws;catalog=sp.catalog;const fn=`${catalog}.${schema}.${name}`;
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`function\n${s.tenantId}\n${ws}\n${fn}`]);
      // Create requires USE CATALOG + USE SCHEMA and CREATE FUNCTION in schema. As in Datacube Catalog, USE SCHEMA is also granted in the catalog, and SELECT
      // in the catalog or scheme (which already reads everything below) continues counting as use (catalog/src/namespace-use.ts).
      const prior=await catalogFunctionRow(s,ws,catalog,schema,name);
      const creating=!prior||options.orReplace&&expected===null,admin=await isMetastoreAdmin(s,i),schemaId=`${catalog}.${schema}`;
      // Revision (P2): first the visibility (USE of the scheme to create; reading of the existing function), with 404 equal to the nonexistent one; only then the link
      // read_only (403) and the privilege of writing. So anyone who has no grant does not find out what exists at the source.
      if(creating){
        const canUse=(await allowed(s,i,ws,'catalog',catalog,'use_catalog',ctx)||await allowed(s,i,ws,'catalog',catalog,'read',ctx))
          &&(await allowed(s,i,ws,'schema',schemaId,'use_schema',ctx)||await allowed(s,i,ws,'catalog',catalog,'use_schema',ctx)||await allowed(s,i,ws,'schema',schemaId,'read',ctx));
        if(!canUse&&!admin)throw hidden();
      }
      if(prior&&!await canRead(s,i,prior,ctx))throw hidden();
      await writable(s,i,sp,fn);
      if(creating&&!await allowed(s,i,ws,'schema',schemaId,'create_function',ctx)&&!admin)throw new Refusal(403,'forbidden');
      if(prior&&!await canManage(s,i,prior,ctx))throw hidden();
      if(prior&&expected===null&&!options.orReplace)throw new Refusal(409,'revision_conflict');
      if(prior&&expected!==null&&prior.revision!==expected)throw new Refusal(409,'revision_conflict');
      if(!prior&&expected!==null)throw hidden();
      const names=body.parameters.map(p=>p.name);if(new Set(names).size!==names.length)throw invalid('parameters');
      // Python (DAT-110): explicit catalog runtime (no mobile tag); no runtime in the order, REPLACE keeps the function and creation uses the default.
      let meta:PythonMeta|null=null,pinned=true;
      if(body.language==='python'){
        const priorMeta=prior?.language==='python'?(await definitionOf(s,prior)).meta:null;
        const runtime=body.runtime??priorMeta?.runtime??pythonUdfRuntimes[0]!;
        if(!pythonUdfRuntimes.includes(runtime))throw new Refusal(422,'capability_unsupported',[{field:'runtime',reason:'unsupported'}]);
        const style=body.parameterStyle??'row';
        if((style==='pandas')!==(body.handler!==undefined)||style==='pandas'&&body.parameters.length===0)throw invalid('handler');
        if(!body.parameters.every(p=>sqlTypeFits(p.type,p.sqlType))||!sqlTypeFits(body.returnType,body.returnSqlType))throw invalid('parameters');
        if(body.environment)assertEnvironment(body.environment);
        // ENVIRONMENT new saves; REPLACE without ENVIRONMENT maintains that of the function (like runtime).
        const environment=body.environment??priorMeta?.environment;
        meta={runtime,parameterStyle:style,...(body.handler?{handler:body.handler}:{}),...(body.returnSqlType?{returnSqlType:body.returnSqlType}:{}),...(environment?{environment}:{})};
        // Explicit choice requires the runtime installed (the bond refusal with 422). The default, in an installation that has not yet registered it, is not recorded (without
        // link, reading assumes the pattern): create the function remains possible as before and execution refuses until installation registers runtime.
        if(body.runtime===undefined&&!await withWorkspaceScope(s,ws,()=>runtimeRegistered(s,ws,runtime)))pinned=false;
      }else if(body.runtime!==undefined||body.parameterStyle!==undefined||body.handler!==undefined||body.environment!==undefined)throw invalid('language');
      if(body.language==='sql'){
        // SQL body: Close scalar expression (the same grammar as policies). The type needs to be the declared RETURNS.
        const expr=parsePolicyExpression(body.body);
        const compiled=policyExpressionSql(expr,{schemaVersion:'v1',columns:body.parameters.map(p=>({name:p.name,type:p.type,nullable:true}))},()=>'$1',{subject:'validator',groups:[],tags:new Map()});
        if(compiled.type!=='null'&&compiled.type!==body.returnType)throw invalid('returnType');
      }
      const hash=digest({ws,fn,body,expected,replace:options.orReplace??false}),operation='function.save';
      const receipt=await beginIdempotent<CatalogFunction>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
      const content=JSON.stringify({language:body.language,parameters:names,parameterTypes:body.parameters.map(p=>p.type),returnType:body.returnType,...(body.language==='sql'?{expression:body.body}:{source:body.body}),comment:body.comment??null,deterministic:body.deterministic??false,...(meta?(({runtime,...rest})=>pinned?{...rest,runtime:runtimeSelection(runtime)}:rest)(meta):{})});
      const artifactId=prior?.artifact_id??'fn-'+randomUUID(),version='v'+((prior?.revision??0)+1);
      const manifest:ArtifactManifest={ref:{tenantId:s.tenantId,workspaceId:ws,kind:'artifact',id:artifactId,version},kind:'function',semver:'1.0.0',state:'published',digest:contentDigest(content),schemaVersion:'1',apiCompatibility:{min:'1.0.0',max:'1.9.9'},runtimeCompatibility:{min:'1.0.0',max:'1.9.9'},dependencies:[],permissions:[],sbomDigest:contentDigest('sbom:'+content),provenanceDigest:contentDigest('provenance:'+content),signature:{keyId:'catalog-function',algorithm:'ed25519',value:'unsigned-local-function'}} as ArtifactManifest;
      // The workspace (RLS) is born in the catalog's original workspace, never in the one you ask for.
      await withWorkspaceScope(s,ws,()=>o.register(s,{actor:i.principal,requestId:ctx.requestId,manifest,content}));
      const revision=(prior?.revision??0)+1,at=now();
      const row=(await s.query<Row>(`INSERT INTO dados.function_names(tenant_id,workspace_id,catalog_name,schema_name,function_name,artifact_id,artifact_version,owner_subject_id,owner_kind,comment,parameters,return_type,language,deterministic,revision,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
        ON CONFLICT(tenant_id,workspace_id,artifact_id) DO UPDATE SET artifact_version=EXCLUDED.artifact_version,comment=EXCLUDED.comment,parameters=EXCLUDED.parameters,return_type=EXCLUDED.return_type,language=EXCLUDED.language,deterministic=EXCLUDED.deterministic,revision=EXCLUDED.revision,updated_at=EXCLUDED.updated_at,deleted_at=NULL RETURNING *`,
        [s.tenantId,ws,catalog,schema,name,artifactId,version,prior?.owner_subject_id??i.principal.subjectId,prior?.owner_kind??i.principal.subjectKind,body.comment??null,JSON.stringify(body.parameters),body.returnType,body.language,body.deterministic??false,revision,at])).rows[0]!;
      if(!prior)await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:'owner-fn-'+createHash('sha256').update(fn).digest('hex').slice(0,40)+'-'+artifactId.slice(-8),workspaceId:ws,subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},resource:{kind:'function',id:fn},operations:['read','execute','write','delete','publish','grant','apply_tag']});
      await indexUpsert(s,{workspaceId:ws,kind:'function',id:fn,version:'r'+revision,title:name,snippet:body.comment??'function',ownerSubjectId:row.owner_subject_id??i.principal.subjectId,path:catalog+'.'+schema,updatedAt:at,sourceRevision:revision});
      await bumpGovernance(s,ws);
      await record(s,{principal:i.principal,operation:prior?'function.replace':'function.create',resource:{kind:'function',id:fn},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{revision,digest:manifest.digest,language:body.language,...(meta?{runtime:meta.runtime,parameterStyle:meta.parameterStyle}:{})}});
      const result=view(row,body.body,meta);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
    },
    async remove(s:TenantSession,i:ResolvedIdentity,catalog:string,schema:string,name:string,expected:number,key:string,ctx:{requestId:string}):Promise<CatalogFunction>{
      assertIdempotencyKey(key);
      const sp=await space(s,i,catalog,schema),ws=sp.ws;catalog=sp.catalog;const fn=`${catalog}.${schema}.${name}`;
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`function\n${s.tenantId}\n${ws}\n${fn}`]);
      const prior=await catalogFunctionRow(s,ws,catalog,schema,name);
      if(!prior||!await canRead(s,i,prior,ctx))throw hidden();
      await writable(s,i,sp,fn);
      const hash=digest({ws,fn,expected}),operation='function.delete';
      const receipt=await beginIdempotent<CatalogFunction>(s,i.principal.subjectId,operation,key,hash);if(receipt.replay)return receipt.replay;
      if(!await canManage(s,i,prior,ctx))throw new Refusal(403,'forbidden');
      if(prior.revision!==expected)throw new Refusal(409,'revision_conflict');
      const body=await bodyOf(s,prior),revision=prior.revision+1;
      await s.query('UPDATE dados.function_names SET deleted_at=clock_timestamp(),revision=$4,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3',[s.tenantId,ws,prior.artifact_id,revision]);
      // Delete function takes the grants from it: Recreating name does not inherit access.
      const rules=(await s.query<{policy_id:string;subject_kind:'human'|'service'|'group';subject_id:string;operations:string[]}>("SELECT policy_id,subject_kind,subject_id,operations FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='function' AND resource_id=$3 AND (expires_at IS NULL OR expires_at>clock_timestamp())",[s.tenantId,ws,fn])).rows;
      for(const r of rules)await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:r.policy_id,workspaceId:ws,subject:{kind:r.subject_kind,id:r.subject_id},resource:{kind:'function',id:fn},operations:r.operations,expiresAt:new Date(0)});
      await indexRemove(s,{workspaceId:ws,kind:'function',id:fn});
      await bumpGovernance(s,ws);
      await record(s,{principal:i.principal,operation:'function.delete',resource:{kind:'function',id:fn},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{revision}});
      const result=view({...prior,revision},body);await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);return result;
    },
  };
}
