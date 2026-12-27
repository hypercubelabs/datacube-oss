import {randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {assertIdempotencyKey,beginIdempotent,Denied,finishIdempotent,lockWorkspace} from '@datacube/catalog';
import {digest,Refusal} from '@datacube/contracts-ts';
import {currentPolicyVersion,decideAndAudit} from '@datacube/policy';
import type {FastifyRequest} from 'fastify';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {IdentityScope} from '../auth.ts';
import type {ApiModule} from '../module.ts';
import {indexMigrationProject,migrationOwnerScope,migrationOwnerWhere} from '../migration/projection.ts';

const root='/v1/migration-projects';
const dialects=['T-SQL','Snowflake','Redshift','Oracle','BigQuery','Teradata','PostgreSQL','MySQL'];
const idSchema={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const nameSchema=(maxLength:number)=>({type:'string',minLength:1,maxLength});
const object=(properties:Record<string,unknown>)=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const config=object({name:nameSchema(128),parentId:idSchema,sourceDialect:{type:'string',enum:dialects},targetFramework:{type:'string',enum:['SQL','Notebooks']}});
const source=object({name:nameSchema(200),sql:{type:'string',minLength:1,maxLength:262144}});
const analysis=object({sourceId:idSchema,convert:{type:'boolean'}});
const fields='migration_id AS id,parent_id AS "parentId",name,source_dialect AS "sourceDialect",target_framework AS "targetFramework",revision,created_at AS "createdAt",updated_at AS "updatedAt",deleted_at AS "deletedAt"';
const sourceFields='source_id AS id,name,source_digest AS digest,created_at AS "createdAt"';
const analysisFields='analysis_id AS id,source_id AS "sourceId",source_dialect AS "sourceDialect",target_framework AS "targetFramework",convert,state,created_at AS "createdAt",completed_at AS "completedAt"';
interface Project {id:string;parentId:string;revision:number;sourceDialect:string;targetFramework:string;deletedAt:Date|null}
interface Config {name:string;parentId:string;sourceDialect:string;targetFramework:string}
function revision(r:FastifyRequest){
  const value=r.headers['if-match'];
  if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:value===undefined?'required':'invalid'}]);
  return Number(value.slice(1,-1));
}
function notFound():never{throw new Refusal(404,'not_found');}
function cleanName(name:string){
  const clean=name.trim();
  if(!clean||/[\x00-\x1f\x7f/\\]/.test(clean))throw new Refusal(400,'invalid_schema',[{field:'name',reason:'invalid'}]);
  return clean;
}

const module:ApiModule={name:'migration-projects',register(app,context){
  const auth={onRequest:authenticate(context)};
  const run=<T>(r:FastifyRequest,work:(c:ReturnType<typeof access>)=>Promise<T>)=>withIdentity(context,r,sessionRequirement,scope=>work(access(r,scope)));
  function access(r:FastifyRequest,{session:s,identity:i,security}:IdentityScope){
    const principal=i.principal,ctx={requestId:r.id};
    const scope=migrationOwnerScope(s,i)??notFound();
    const ws=principal.workspaceId;
    const owned=migrationOwnerWhere;
    async function folder(id:string,write=false){
      if(!security.catalog)throw new Refusal(503,'dependency_unavailable');
      const asset=await security.catalog.getAsset(s,i,id,ctx);
      if(asset instanceof Denied||asset.kind!=='folder')notFound();
      if(write){
        const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,kind:'folder',id,version:'current'},operation:'write',purpose:principal.purpose},ctx,security.policy);
        if(!decision.allow||decision.rowFilterDigest!==null)throw new Refusal(403,'forbidden');
        const role=(await s.query<{workspace_role:string|null}>('SELECT workspace_role FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,ws,id])).rows[0]?.workspace_role;
        if(role==='users'||role==='repos')throw new Refusal(403,'forbidden');
      }
    }
    async function project(id:string,write=false,trashed=false){
      const row=(await s.query<Project>(`SELECT ${fields} FROM dados.migrations WHERE ${owned} AND migration_id=$5${write?' FOR UPDATE':''}`,[...scope,id])).rows[0];
      if(!row||Boolean(row.deletedAt)!==trashed)notFound();
      await folder(row.parentId,write);
      return row;
    }
    async function command<V>(operation:string,input:unknown,work:()=>Promise<V>):Promise<V>{
      const key=assertIdempotencyKey(r.headers['idempotency-key']);
      const hash=digest({ws,kind:principal.subjectKind,input});
      const seen=await beginIdempotent<V>(s,principal.subjectId,'migration.'+operation,key,hash);
      if(seen.replay)return seen.replay;
      let result:V;
      try{result=await work();}catch(error){
        if((error as {code?:string}).code==='23505')throw new Refusal(409,'revision_conflict');
        throw error;
      }
      await finishIdempotent(s,principal.subjectId,'migration.'+operation,key,hash,result);
      const projectId=(input as {id?:string}).id??(result as {id?:string}).id;
      if(projectId&&['create','edit','trash','restore'].includes(operation))await indexMigrationProject(s,ws,projectId);
      if(projectId)await record(s,{principal,operation:'migration.'+operation,resource:{kind:'migration-project',id:projectId},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,security.policy.versionKey),requestId:r.id,payload:{}});
      return result;
    }
    return {s,ws,scope,owned,folder,project,command};
  }
  const params={params:object({id:idSchema})};
  app.get<{Querystring:{parentId:string;after?:string}}>(root,{...auth,schema:{querystring:{...object({parentId:idSchema,after:idSchema}),required:['parentId']}}},r=>run(r,async c=>{
    await c.folder(r.query.parentId);
    const rows=(await c.s.query<Project>(`SELECT ${fields} FROM dados.migrations WHERE ${c.owned} AND parent_id=$5 AND ($6::text IS NULL OR migration_id>$6) ORDER BY migration_id LIMIT 51`,[...c.scope,r.query.parentId,r.query.after??null])).rows;
    return {items:rows.slice(0,50),next:rows.length===51?rows[49]!.id:null};
  }));
  app.post<{Body:Config}>(root,{...auth,schema:{body:config}},async(r,reply)=>{
    const result=await run(r,async c=>{
      await lockWorkspace(c.s,c.ws);await c.folder(r.body.parentId,true);
      return c.command('create',r.body,async()=>(await c.s.query<Project>(`INSERT INTO dados.migrations(tenant_id,workspace_id,owner_subject_id,owner_kind,migration_id,parent_id,name,source_dialect,target_framework) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${fields}`,[...c.scope,randomUUID(),r.body.parentId,cleanName(r.body.name),r.body.sourceDialect,r.body.targetFramework])).rows[0]!);
    });
    return reply.code(201).header('etag',`"${result.revision}"`).send(result);
  });
  app.get<{Params:{id:string};Querystring:{trash?:'true'|'false'}}>(root+'/:id',{...auth,schema:{...params,querystring:{...object({trash:{type:'string',enum:['true','false']}}),required:[]}}},async(r,reply)=>{
    const result=await run(r,async c=>{
      const project=await c.project(r.params.id,false,r.query.trash==='true');
      const args=[c.s.tenantId,c.ws,project.id];
      const sources=(await c.s.query(`SELECT ${sourceFields} FROM dados.migration_sources WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3 ORDER BY created_at,source_id`,args)).rows;
      const analyses=(await c.s.query(`SELECT ${analysisFields} FROM dados.migration_analyses WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3 ORDER BY created_at DESC,analysis_id DESC LIMIT 100`,args)).rows;
      return {...project,sources,analyses};
    });
    return reply.header('etag',`"${result.revision}"`).send(result);
  });
  app.put<{Params:{id:string};Body:Config}>(root+'/:id',{...auth,schema:{...params,body:config}},async(r,reply)=>{
    const result=await run(r,async c=>{
      await lockWorkspace(c.s,c.ws);const project=await c.project(r.params.id,true);await c.folder(r.body.parentId,true);
      const expected=revision(r);
      return c.command('edit',{id:project.id,expected,body:r.body},async()=>{
        if(project.revision!==expected)throw new Refusal(409,'revision_conflict');
        return (await c.s.query<Project>(`UPDATE dados.migrations SET parent_id=$6,name=$7,source_dialect=$8,target_framework=$9,revision=revision+1,updated_at=clock_timestamp() WHERE ${c.owned} AND migration_id=$5 RETURNING ${fields}`,[...c.scope,project.id,r.body.parentId,cleanName(r.body.name),r.body.sourceDialect,r.body.targetFramework])).rows[0]!;
      });
    });
    return reply.header('etag',`"${result.revision}"`).send(result);
  });
  for(const transition of ['trash','restore'] as const)app.post<{Params:{id:string}}>(root+'/:id/'+transition,{...auth,schema:params},async(r,reply)=>{
    const result=await run(r,async c=>{
      await lockWorkspace(c.s,c.ws);
      const restoring=transition==='restore';
      const expected=revision(r);
      const current=await c.project(r.params.id,true,restoring).catch(async error=>{
        if(!(error instanceof Refusal)||error.status!==404)throw error;
        return c.project(r.params.id,true,!restoring);
      });
      return c.command(transition,{id:current.id,expected},async()=>{
        if(current.revision!==expected||Boolean(current.deletedAt)!==restoring)throw new Refusal(409,'revision_conflict');
        return (await c.s.query<Project>(`UPDATE dados.migrations SET deleted_at=${restoring?'NULL':'clock_timestamp()'},revision=revision+1,updated_at=clock_timestamp() WHERE ${c.owned} AND migration_id=$5 RETURNING ${fields}`,[...c.scope,current.id])).rows[0]!;
      });
    });
    return reply.header('etag',`"${result.revision}"`).send(result);
  });
  app.post<{Params:{id:string};Body:{name:string;sql:string}}>(root+'/:id/sources',{...auth,bodyLimit:1600000,schema:{...params,body:source}},async(r,reply)=>{
    const result=await run(r,async c=>{
      await lockWorkspace(c.s,c.ws);const project=await c.project(r.params.id,true);const expected=revision(r);
      const name=cleanName(r.body.name),sql=r.body.sql;
      if(!/^[\s\S]+\.sql$/i.test(name)||!sql.trim()||sql.includes('\0')||Buffer.byteLength(sql)>262144)throw new Refusal(400,'invalid_schema');
      const hash=digest(sql);
      return c.command('upload',{id:project.id,expected,name,hash},async()=>{
        if(project.revision!==expected)throw new Refusal(409,'revision_conflict');
        const args=[c.s.tenantId,c.ws,project.id];
        const count=(await c.s.query<{n:number}>('SELECT count(*)::int AS n FROM dados.migration_sources WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3',args)).rows[0]!.n;
        if(count>=100)throw new Refusal(422,'capability_unsupported');
        return (await c.s.query(`INSERT INTO dados.migration_sources(tenant_id,workspace_id,migration_id,source_id,name,source_sql,source_digest) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING ${sourceFields}`,[...args,randomUUID(),name,sql,hash])).rows[0]!;
      });
    });
    return reply.code(201).send(result);
  });
  app.post<{Params:{id:string};Body:{sourceId:string;convert:boolean}}>(root+'/:id/analyses',{...auth,schema:{...params,body:analysis}},async(r,reply)=>{
    const result=await run(r,async c=>{
      await lockWorkspace(c.s,c.ws);const project=await c.project(r.params.id,true);const expected=revision(r);
      const args=[c.s.tenantId,c.ws,project.id];
      return c.command('analyze',{id:project.id,expected,body:r.body},async()=>{
        if(project.revision!==expected)throw new Refusal(409,'revision_conflict');
        const existing=await c.s.query('SELECT 1 FROM dados.migration_sources WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3 AND source_id=$4',[...args,r.body.sourceId]);
        if(!existing.rows.length)notFound();
        const counts=(await c.s.query<{total:number;pending:number}>(`SELECT count(*)::int AS total,count(*) FILTER(WHERE state IN ('queued','running'))::int AS pending FROM dados.migration_analyses WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3`,args)).rows[0]!;
        if(counts.total>=100||counts.pending>=4)throw new Refusal(422,'capability_unsupported');
        return (await c.s.query<{id:string}>(`INSERT INTO dados.migration_analyses(tenant_id,workspace_id,migration_id,source_id,analysis_id,source_dialect,target_framework,convert) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${analysisFields}`,[...args,r.body.sourceId,randomUUID(),project.sourceDialect,project.targetFramework,r.body.convert])).rows[0]!;
      });
    });
    return reply.code(202).header('location',`${root}/${encodeURIComponent(r.params.id)}/analyses/${encodeURIComponent(result.id)}`).send({...result,result:null});
  });
  app.get<{Params:{id:string;analysisId:string}}>(root+'/:id/analyses/:analysisId',{...auth,schema:{params:object({id:idSchema,analysisId:idSchema})}},r=>run(r,async c=>{
    const project=await c.project(r.params.id);
    const found=(await c.s.query<{targetFramework:string;result:{sql?:string}|null}>(`SELECT ${analysisFields},result FROM dados.migration_analyses WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3 AND analysis_id=$4`,[c.s.tenantId,c.ws,project.id,r.params.analysisId])).rows[0]??notFound();
    if(found.targetFramework==='Notebooks'&&found.result?.sql){
      // the reference product imports notebooks in source format by the language header.
      return {...found,result:{...found.result,notebook:'-- Datacube notebook source\n'+found.result.sql}};
    }
    return found;
  }));
}};
export default module;
