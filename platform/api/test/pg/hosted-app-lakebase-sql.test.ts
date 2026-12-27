// DAT-279 (CMP-06): SQL query of an App to the Datacube Database by the runtime bridge, against a real Postgres.
// The App runs like role itself (identityRole), never like the owner: it creates and reads what is his; the rest only with GRANT.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import pg from 'pg';
import {createSecrets,keyEntryOf,lakebaseVault} from '@datacube/secrets';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {createHostedAppResources} from '../../../apps/src/hosted-resources.ts';
import {buildWorld,A,WS,identityOf} from '../../../queries/test/pg/world.ts';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {identityRole,lakebaseAppRunner,lakebaseHost} from '../../src/lakebase/host.ts';

const ADMIN_URL=process.env.DATACUBE_TEST_PG_ADMIN_URL??'';

test('Apps: sql.query in the database feature runs as App role in the project Postgres',{skip:!ADMIN_URL},async t=>{
 const url=new URL(ADMIN_URL);
 const host=lakebaseHost({adminUrl:ADMIN_URL,publicHost:url.hostname,publicPort:Number(url.port||5432),sslmode:'disable'});
 const w=await buildWorld();
 const real=lakebaseAppRunner({host:url.hostname,port:Number(url.port||5432),sslmode:'disable'});
 let flaky=false,calls=0;
 const vault=lakebaseVault(createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}}));
 const domain=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog,
  lakebase:{runner:{run:(...args)=>{calls++;if(flaky){flaky=false;return Promise.reject(Object.assign(new Error('connection failed'),{code:'28P01'}));}return real.run(...args);}},vault,policy:{versionKey:w.policyKey,now:()=>w.clock.current},identityRole}});
 const physical='lb_'+randomBytes(8).toString('hex'),projectId=randomUUID();
 t.after(async()=>{try{await domain.close();await host.drop(physical,[]);}finally{await host.close();await w.close();}});
 const policy={versionKey:w.policyKey,now:()=>w.clock.current},ctx=adminContext(A,WS);
 const info={runtimes:[{id:'node',runtime:'node' as const,packages:{}}],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0,resources:true};
 const ana=identityOf(A,'ana');
 const run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 const apps=(s:any)=>hostedAppsFor({session:s,identity:ana,security:{policy}},'lb-sql',info,undefined,{host,vault});
 const alias='database',binding={alias,kind:'database' as const,lakebaseProjectId:projectId,permission:'can_connect_and_create' as const};
 const signal=()=>new AbortController().signal;
 await host.provision(physical,projectId);
 await run(async s=>{
  await publishPolicy(s,ctx,{policyId:'lb-sql-create',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']});
  await s.query(`INSERT INTO dados.lakebase_projects(tenant_id,workspace_id,project_id,name,pg_version,physical,state,created_by,created_by_kind)
   VALUES($1,$2,$3,'orders-db','17',$4,'ready','ana','human')`,[A,WS,projectId,physical]);
  await publishPolicy(s,ctx,{policyId:'lb-sql-use',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'lakebase_project',id:projectId},operations:['read','execute']});
 });
 await host.run(physical,`CREATE TABLE public.owner_orders(id int, note text); INSERT INTO public.owner_orders VALUES (1,'dono')`);
 const created=await run(s=>apps(s).create({name:'lb-sql',template:'hello-world-nodejs'},'lb-sql'));
 await run(s=>apps(s).replaceResources(created.name,{items:[binding]},created.revision,'lb-sql-bind'));
 let fresh=await run(s=>apps(s).get(created.name));
 const appId=fresh.id,appRole=identityRole(physical,A,'app-'+appId);
 const targetOf=()=>({tenant:A,workspace:WS,app:appId,deployment:fresh.pendingDeployment!.id,generation:fresh.revision});
 const sql=(text:string,resource=alias)=>domain.query(targetOf(),{operation:'sql.query',resource,sql:text},signal());
 const allowed=(resource=alias,at=targetOf())=>domain.authorize(at,resource,signal());
 const failure=async(text:string)=>{try{await sql(text);return 'ok';}catch(error:any){return error.code+':'+(error.message??'');}};

 await t.test('the App creates and reads the table itself, as the role itself and not as the owner',async()=>{
  assert.equal(await allowed(),true);
  await sql(`CREATE SCHEMA app; CREATE TABLE app.notes(id int, body text); INSERT INTO app.notes VALUES (1,'um'),(2,'dois')`);
  const out=await sql('SELECT id, body FROM app.notes ORDER BY id');
  assert.deepEqual(out.rows,[['1','um'],['2','dois']]);
  assert.deepEqual(out.columns.map(c=>c.name),['id','body']);
  assert.equal(out.truncated,false);
  assert.deepEqual((await sql('SELECT session_user AS s, current_user AS c')).rows,[[appRole,appRole]]);
  const ownerView=await host.run(physical,`SELECT tableowner FROM pg_tables WHERE tablename='notes'`);
  assert.equal(ownerView[0]!.rows[0]![0],appRole);
 });
 await t.test('owner table only appears with explicit GRANT',async()=>{
  assert.match(await failure('SELECT * FROM public.owner_orders'),/^query_failed:/);
  assert.match(await failure('SELECT * FROM public.owner_orders'),/permission denied/);
  await host.run(physical,`GRANT SELECT ON public.owner_orders TO "${appRole}"`);
  assert.deepEqual((await sql('SELECT id, note FROM public.owner_orders')).rows,[['1','dono']]);
  assert.match(await failure(`INSERT INTO public.owner_orders VALUES (2,'x')`),/permission denied/);
 });
 await t.test('App does not act like owner or create roles',async()=>{
  assert.match(await failure(`SET ROLE "${physical}_owner"`),/^query_failed:.*(permission denied|must be member)/);
  assert.match(await failure('CREATE ROLE intruso'),/permission denied/);
  assert.match(await failure('DROP TABLE public.owner_orders'),/must be owner/);
  assert.match(await failure('SELECT rolpassword FROM pg_authid'),/permission denied/);
  assert.match(await failure(`ALTER ROLE "${physical}_owner" PASSWORD 'x'`),/permission denied/);
 });
 await t.test('line and cell boundaries; format equal to the warehouse bridge',async()=>{
  const out=await sql('SELECT g AS n FROM generate_series(1,1500) AS g');
  assert.equal(out.rows.length,1000);
  assert.equal(out.truncated,true);
  assert.deepEqual(await sql('SELECT 1 AS a, NULL::text AS b'),{columns:[{name:'a',type:'int4'},{name:'b',type:'text'}],rows:[['1',null]],truncated:false});
  const big=await sql(`SELECT repeat('x', 100000) AS big`);
  assert.equal(big.truncated,true);
  assert.equal(String(big.rows[0]![0]).length,32768);
 });
 await t.test('nonexistent aliases, context, other App, generation, deployment and Stop App are refused',async()=>{
  assert.equal(await allowed('ghost'),false);
  await assert.rejects(sql('SELECT 1','ghost'));
  await assert.rejects(domain.query(targetOf(),{operation:'sql.query',resource:alias,sql:'SELECT 1',context:{schema:'public'}},signal()),(e:any)=>e.code==='query_failed');
  assert.equal(await allowed(alias,{...targetOf(),generation:fresh.revision+1}),false);
  assert.equal(await allowed(alias,{...targetOf(),deployment:randomUUID()}),false);
  assert.equal(await allowed(alias,{...targetOf(),app:randomUUID()}),false);
  await run(s=>s.query(`UPDATE aplicacoes.hosted_apps SET desired_state='stopped' WHERE app_id=$1`,[appId]));
  assert.equal(await allowed(),false);
  await assert.rejects(sql('SELECT 1'));
  await run(s=>s.query(`UPDATE aplicacoes.hosted_apps SET desired_state='running' WHERE app_id=$1`,[appId]));
  assert.equal(await allowed(),true);
 });
 await t.test('aliases of another kind are refused',async()=>{
  await run(s=>s.query(`INSERT INTO aplicacoes.hosted_app_resources(tenant_id,workspace_id,app_id,alias,kind,permission,created_by,job_id)
   VALUES($1,$2,$3,'a-job','job','run','ana',$4)`,[A,WS,appId,randomUUID()]));
  assert.equal(await allowed('a-job'),false);
  await assert.rejects(sql('SELECT 1','a-job'));
  await run(s=>s.query(`DELETE FROM aplicacoes.hosted_app_resources WHERE app_id=$1 AND alias='a-job'`,[appId]));
  assert.equal(await allowed(),true);
 });
 await t.test('suspended compute gives clear error and returns to normal',async()=>{
  await run(s=>s.query(`UPDATE dados.lakebase_projects SET compute_state='SUSPENDED' WHERE project_id=$1`,[projectId]));
  await assert.rejects(sql('SELECT 1'),(e:any)=>e.code==='compute_suspended');
  await run(s=>s.query(`UPDATE dados.lakebase_projects SET compute_state='ACTIVE' WHERE project_id=$1`,[projectId]));
  assert.equal((await sql('SELECT 1 AS ok')).rows[0]![0],'1');
 });
 await t.test('audit records the App and project, never the SQL text',async()=>{
  const rows=(await run(s=>s.query(`SELECT * FROM fundacao.audit WHERE operation='lakebase.app.sql' AND resource_id=$1`,[projectId]))).rows;
  assert.ok(rows.length>=5);
  assert.ok(rows.every((r:any)=>r.resource_kind==='lakebase_project'&&r.subject_id==='app-'+appId&&r.decision==='allowed'));
  const text=JSON.stringify(rows);
  for(const secret of ['owner_orders','generate_series','intruso','pg_authid'])assert.equal(text.includes(secret),false);
 });
 await t.test('Hanging query: abort closes the backend on the server (statement_timeout=0; pg_sleep)',async()=>{
  const abort=new AbortController(),started=Date.now();
  setTimeout(()=>abort.abort(),1500);
  await assert.rejects(domain.query(targetOf(),{operation:'sql.query',resource:alias,sql:'SET statement_timeout=0; SELECT pg_sleep(600)'},abort.signal));
  assert.ok(Date.now()-started<20000);
  let active=-1;
  for(let n=0;n<40&&active!==0;n++){
   active=Number((await host.run(physical,`SELECT count(*) FROM pg_stat_activity WHERE usename='${appRole}'`))[0]!.rows[0]![0]);
   if(active)await new Promise(r=>setTimeout(r,250));
  }
  assert.equal(active,0,'no role backend left');
  assert.equal((await sql('SELECT 1 AS ok')).rows[0]![0],'1');
 });
 await t.test('three consultations hanging at the same time (limit 3) are all closed by CancelRequest',async()=>{
  const abort=new AbortController();
  setTimeout(()=>abort.abort(),1500);
  const hung=[1,2,3].map(()=>domain.query(targetOf(),{operation:'sql.query',resource:alias,sql:'SET statement_timeout=0; SELECT pg_sleep(600)'},abort.signal));
  assert.deepEqual((await Promise.allSettled(hung)).map(r=>r.status),['rejected','rejected','rejected']);
  let active=-1;
  for(let n=0;n<40&&active!==0;n++){
   active=Number((await host.run(physical,`SELECT count(*) FROM pg_stat_activity WHERE usename='${appRole}'`))[0]!.rows[0]![0]);
   if(active)await new Promise(r=>setTimeout(r,250));
  }
  assert.equal(active,0);
 });
 await t.test('28P01 (password swapped in the middle): reread the vault reference once and try again',async()=>{
  calls=0;flaky=true;
  assert.equal((await sql('SELECT 2 AS two')).rows[0]![0],'2');
  assert.equal(calls,2);
 });
 await t.test('reproviding (deploy, start, same link) does not change password',async()=>{
  const ref=async()=>(await run(s=>s.query('SELECT lakebase_role_secret AS secret FROM aplicacoes.hosted_app_resources WHERE app_id=$1 AND alias=$2',[appId,alias]))).rows[0]!.secret;
  const before=await ref();
  const row=await run(s=>apps(s).get(created.name));
  await run(s=>apps(s).replaceResources(created.name,{items:[binding]},row.revision,'lb-sql-same'));
  fresh=await run(s=>apps(s).get(created.name));
  assert.deepEqual(await ref(),before);
  assert.equal((await sql('SELECT 3 AS three')).rows[0]![0],'3');
 });
 await t.test('authentication and connection errors exit generic, no database, role or address',async()=>{
  const runner=lakebaseAppRunner({host:url.hostname,port:Number(url.port||5432),sslmode:'disable'});
  const bad=await runner.run(physical,appRole,'senha-errada','SELECT 1').catch(e=>e);
  assert.equal(bad.code,'28P01');
  assert.equal(bad.message,'connection failed');
  for(const secret of [physical,appRole,url.hostname])assert.equal(String(bad.message).includes(secret),false);
 });
 await t.test('concession revoked refusal; deleted project gives clear error',async()=>{
  await run(s=>s.query('DELETE FROM dados.lakebase_projects WHERE project_id=$1',[projectId]));
  await assert.rejects(sql('SELECT 1'),(e:any)=>e.code==='not_found');
  await run(s=>s.query(`INSERT INTO dados.lakebase_projects(tenant_id,workspace_id,project_id,name,pg_version,physical,state,created_by,created_by_kind)
   VALUES($1,$2,$3,'orders-db','17',$4,'ready','ana','human')`,[A,WS,projectId,physical]));
  const stored=(await run(s=>s.query('SELECT lakebase_role_secret AS secret FROM aplicacoes.hosted_app_resources WHERE app_id=$1 AND alias=$2',[appId,alias]))).rows[0]!.secret;
  assert.ok(stored,'API saved the role password reference in the vault');
  const opened=await run(s=>vault.open(s,identityOf(A,'app-'+appId,{kind:'service'}).principal,'lb-open',stored));
  assert.equal(opened.granted,true);
  const password=(opened as any).value.toString('utf8');
  const login=async()=>{const c=new pg.Client({host:url.hostname,port:Number(url.port||5432),user:appRole,password,database:physical,connectionTimeoutMillis:5000});c.on('error',()=>undefined);try{await c.connect();await c.end();return true;}catch{return false;}};
  assert.equal(await login(),true,'before the unveiling the paper connects');
  const row=await run(s=>apps(s).get(created.name));
  await run(s=>apps(s).replaceResources(created.name,{items:[]},row.revision,'lb-sql-unbind'));
  fresh=await run(s=>apps(s).get(created.name));
  assert.equal(await login(),false,'after the unlinking the paper connection is refused');
  const state=(await host.run(physical,`SELECT rolcanlogin, has_database_privilege('${appRole}', '${physical}', 'CONNECT') AS c, has_database_privilege('${appRole}', '${physical}', 'CREATE') AS k FROM pg_roles WHERE rolname='${appRole}'`))[0]!.rows[0]!;
  assert.deepEqual(state,['f','f','f']);
  assert.equal((await host.run(physical,`SELECT count(*) FROM pg_stat_activity WHERE usename='${appRole}'`))[0]!.rows[0]![0],'0');
  const adminUrl=new URL(ADMIN_URL);adminUrl.pathname='/'+physical;
  const admin=new pg.Client({connectionString:adminUrl.toString()});await admin.connect();
  try{assert.equal((await admin.query('SELECT count(*)::int AS n FROM app.notes')).rows[0].n,2,'App objects stay');}finally{await admin.end();}
  assert.equal((await run(s=>vault.open(s,identityOf(A,'app-'+appId,{kind:'service'}).principal,'lb-open2',stored))).granted,false,'The password came out of the vault.');
  assert.equal(await allowed(),false);
  await assert.rejects(sql('SELECT 1'));
  // Link again: the role reconnects (LOGIN redone), with new password in the vault, and the objects from before continue from the App.
  const gone=await run(s=>apps(s).get(created.name));
  await run(s=>apps(s).replaceResources(created.name,{items:[binding]},gone.revision,'lb-sql-rebind'));
  fresh=await run(s=>apps(s).get(created.name));
  assert.equal(await allowed(),true);
  assert.equal((await sql('SELECT count(*) AS n FROM app.notes')).rows[0]![0],'2');
 });
});
