// DAT-91: reproducible SQL proof that the compiler produces for many-to-one
// join. Uses the actual DuckDB worker, with the adaptive wheel locked; does not
// use simulated engine or seat of the local installation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { duck } from './duckdb-real.ts';
import { compileMetricSql } from '../../src/metric-compiler.ts';
import { adminContext } from '@datacube/runs/testing';
import { publishPolicy } from '@datacube/policy';
import { A, WS, buildWorld, ctx, identityOf } from './world.ts';

type Cell = { type: 'integer' | 'decimal' | 'string'; value: string };
const integer = (value: number): Cell => ({ type: 'integer', value: String(value) });
const decimal = (value: string): Cell => ({ type: 'decimal', value });
const string = (value: string): Cell => ({ type: 'string', value });

test('Multiple orders pick independent anchors, restart YTD and preserve pennies', {timeout:120000},async()=>{
 const w=await buildWorld();
 try{
  const schema={schemaVersion:'v1',columns:[{name:'id',type:'integer' as const,nullable:false},{name:'m',type:'integer' as const,nullable:true},{name:'day',type:'date' as const,nullable:true},{name:'g',type:'string' as const,nullable:true},{name:'amount',type:'decimal' as const,precision:18,scale:2,nullable:false},{name:'secret',type:'decimal' as const,precision:18,scale:2,nullable:false}]};
  const sales=await w.dataset(A,'MultiWindowSales',schema);await w.allow(A,[{id:sales.id,columns:['id','m','day','g','amount']}]);
  const cross=[{order:'n',range:'current'},{order:'m',range:'current',semiadditive:'first'}];
  const definition={version:'1.1',source:'workspace.default.multi_sales',dimensions:[{name:'n',expr:'source.id'},{name:'m',expr:'source.m'},{name:'d',expr:'source.day'},{name:'month',expr:"DATE_TRUNC('MONTH', d)"},{name:'year',expr:"DATE_TRUNC('YEAR', d)"},{name:'g',expr:'source.g'}],measures:[{name:'cross_sum',expr:'SUM(source.amount)',window:cross},{name:'cross_count',expr:'COUNT(*)',window:cross},{name:'same_last',expr:'SUM(source.amount)',window:[{order:'n',range:'current'},{order:'m',range:'current'}]},{name:'two_range',expr:'SUM(source.amount)',window:[{order:'n',range:'trailing 2 inclusive'},{order:'m',range:'current',semiadditive:'first'}]},{name:'offset_sum',expr:'SUM(source.amount)',window:[{order:'n',range:'current',offset:-1},{order:'m',range:'current',semiadditive:'first'}]},{name:'ytd',expr:'SUM(source.amount)',window:[{order:'d',range:'cumulative'},{order:'year',range:'current'}]},{name:'first_ytd',expr:'SUM(source.amount)',window:[{order:'d',range:'cumulative',semiadditive:'first'},{order:'year',range:'current'}]}]};
  await w.app.withTenant(A,async session=>{
   const admin=adminContext(A,WS,ctx.requestId);await w.catalog.ensureDefaultNamespaces(session,WS,{principal:admin.actor,requestId:ctx.requestId});
   await w.catalog.registerTable(session,WS,{catalog:'workspace',schema:'default',table:'multi_sales',datasetId:sales.id,createdBy:'admin',now:w.clock.current});
   await session.query("INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_multi','workspace.default.metric_multi',$3::jsonb,1,1,'published','ana')",[A,WS,JSON.stringify(definition)]);
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_multi',1,$3::jsonb,'ana')",[A,WS,JSON.stringify(definition)]);
   await publishPolicy(session,admin,{policyId:'metric-multi-read',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'metric_view',id:'metric_multi'},operations:['read']});
  });
  const nil={type:'null',value:null},row=(id:number,m:number|null,day:string|null,g:string|null,amount:string)=>[integer(id),m===null?nil:integer(m),day===null?nil:{type:'date',value:day},g===null?nil:string(g),decimal(amount),decimal('999.99')];
  const inputs={[sales.id]:{schema,rows:[row(1,2,'2023-12-31','A','9007199254740993.01'),row(2,1,'2024-01-01','A','20.02'),row(3,3,'2024-02-01','B','30.03'),row(4,null,null,null,'40.04'),row(5,4,'2024-02-02','B','10.05')]}};
  const compile=(sql:string)=>w.app.withTenant(A,session=>compileMetricSql(session,identityOf(A,'ana',{groups:['analysts']}),w.catalog,{versionKey:w.policyKey,now:()=>w.clock.current},sql,ctx));
  const evaluate=async(sql:string)=>{const compiled=await compile(sql);assert.ok(compiled);const output=await duck({v:1,source:compiled.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:1048576,fileBytes:1048576,memoryBytes:268435456,threads:1,maxRows:100},inputs}) as {ok:boolean;result:{rows:(string|null)[][]}};assert.equal(output.ok,true);return output.result.rows;};
  assert.deepEqual(await evaluate('SELECT MEASURE(cross_sum), MEASURE(cross_count), MEASURE(same_last), MEASURE(two_range), MEASURE(offset_sum) FROM metric_multi WHERE n <= 3'),[[null,'0','30.03','20.02','20.02']],'max n=3/min m=1 do not form a line observed');
  assert.deepEqual(await evaluate('SELECT n, MEASURE(cross_sum) FROM metric_multi GROUP BY n ORDER BY n'),[['1','9007199254740993.01'],['2','20.02'],['3','30.03'],['4','40.04'],['5','10.05']]);
  assert.deepEqual(await evaluate('SELECT MEASURE(cross_sum), MEASURE(cross_count) FROM metric_multi WHERE n <= 3 AND m < 3'),[['20.02','1']]);
  assert.deepEqual(await evaluate('SELECT MEASURE(cross_sum) FROM metric_multi WHERE n = 1 OR m = 1'),[['20.02']]);
  const monthly=await evaluate('SELECT month, MEASURE(ytd), MEASURE(first_ytd) FROM metric_multi GROUP BY month ORDER BY month');
  assert.deepEqual(monthly.map(row=>[row[0]?.slice(0,7)??null,...row.slice(1)]),[['2023-12','9007199254740993.01','9007199254740993.01'],['2024-01','20.02','20.02'],['2024-02','60.10','50.05'],[null,null,null]]);
  assert.deepEqual(await evaluate("SELECT MEASURE(ytd) FROM metric_multi WHERE month = DATE '2024-02-01'"),[['60.10']],'monthly filter chooses anchors without cutting January');
  assert.deepEqual(await evaluate('SELECT g, MEASURE(ytd) FROM metric_multi GROUP BY g ORDER BY g'),[['A','20.02'],['B','40.08'],[null,null]]);
  await assert.rejects(()=>compile("SELECT MEASURE(cross_sum) FROM metric_multi WHERE n = 1 OR g = 'A'"),error=>error instanceof Error&&'status' in error&&error.status===422);
  await w.app.withTenant(A,async session=>{
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_multi',2,$3::jsonb,'ana')",[A,WS,JSON.stringify({...definition,filter:'source.id <= 3'})]);
   await session.query("UPDATE transformacao.metric_views SET published_version=2 WHERE tenant_id=$1 AND metric_id='metric_multi'",[A]);
  });
  assert.deepEqual(await evaluate('SELECT MEASURE(ytd) FROM metric_multi'),[['50.05']],'definition filter saves font limit');
  await w.app.withTenant(A,async session=>{
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_multi',3,$3::jsonb,'ana')",[A,WS,JSON.stringify({...definition,measures:[{name:'hidden',expr:'SUM(source.secret)',window:cross}]})]);
   await session.query("UPDATE transformacao.metric_views SET published_version=3 WHERE tenant_id=$1 AND metric_id='metric_multi'",[A]);
  });
  await assert.rejects(()=>compile('SELECT MEASURE(hidden) FROM metric_multi'),error=>error instanceof Error&&'status' in error&&error.status===404);
 }finally{await w.close();}
});

test('AVG published decimal preserves pennies, negative ties, type, filters and overflow', {timeout:120000},async()=>{
 const w=await buildWorld();
 try{
  const schema={schemaVersion:'v1',columns:[{name:'id',type:'integer' as const,nullable:false},{name:'g',type:'string' as const,nullable:false},{name:'amount',type:'decimal' as const,precision:18,scale:2,nullable:true}]};
  const sales=await w.dataset(A,'DecimalAverageSales',schema);await w.allow(A,[{id:sales.id,columns:['id','g','amount']}]);
  const definition={version:'1.1',source:'workspace.default.decimal_sales',dimensions:[{name:'n',expr:'source.id'},{name:'g',expr:'source.g'}],measures:[{name:'mean',expr:'AVG(source.amount)'},{name:'unique_mean',expr:'AVG(DISTINCT source.amount)'},{name:'filtered_mean',expr:"AVG(source.amount) FILTER(WHERE source.g = 'money')"},{name:'window_mean',expr:'AVG(source.amount)',window:[{order:'n',range:'cumulative'}]},{name:'wide_mean',expr:'AVG(CAST(source.amount AS DECIMAL(38,2)))'},{name:'lod_mean',expr:'SUM(source.amount)',partition:{include:['n'],outer_aggregate:'AVG'}},{name:'lod_sum',expr:'AVG(source.amount)',partition:{include:['n'],outer_aggregate:'SUM'}},{name:'lod_min',expr:'SUM(source.amount)',partition:{include:['n'],outer_aggregate:'MIN'}},{name:'lod_integer_fine',expr:"SUM(CAST('9000000000000000000' AS BIGINT))",partition:{include:['n'],outer_aggregate:'MIN'}},{name:'lod_integer_overflow',expr:"SUM(CAST('9000000000000000000' AS BIGINT))",partition:{include:['n'],outer_aggregate:'SUM'}},{name:'overflow_mean',expr:"AVG(CAST('50000000000000000000000000000000000000' AS DECIMAL(38,0)))"}]};
  await w.app.withTenant(A,async session=>{
   const admin=adminContext(A,WS,ctx.requestId);await w.catalog.ensureDefaultNamespaces(session,WS,{principal:admin.actor,requestId:ctx.requestId});
   await w.catalog.registerTable(session,WS,{catalog:'workspace',schema:'default',table:'decimal_sales',datasetId:sales.id,createdBy:'admin',now:w.clock.current});
   await session.query("INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_decimal','workspace.default.metric_decimal',$3::jsonb,1,1,'published','ana')",[A,WS,JSON.stringify(definition)]);
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_decimal',1,$3::jsonb,'ana')",[A,WS,JSON.stringify(definition)]);
   await publishPolicy(session,admin,{policyId:'metric-decimal-read',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'metric_view',id:'metric_decimal'},operations:['read']});
  });
  let id=0;const row=(g:string,value:string|null)=>[integer(++id),string(g),value===null?{type:'null',value:null}:decimal(value)];
  const rows=[row('money','9007199254740993.01'),row('money','20.02'),row('negative','-0.01'),row('negative','-0.02'),row('empty',null),row('empty',null),...Array.from({length:32},(_,i)=>row('positive_tie',i?'0.00':'0.01')),...Array.from({length:32},(_,i)=>row('negative_tie',i?'0.00':'-0.01'))],inputs={[sales.id]:{schema,rows}};
  const compile=(sql:string)=>w.app.withTenant(A,session=>compileMetricSql(session,identityOf(A,'ana',{groups:['analysts']}),w.catalog,{versionKey:w.policyKey,now:()=>w.clock.current},sql,ctx));
  const evaluate=async(sql:string)=>{const compiled=await compile(sql);assert.ok(compiled);const output=await duck({v:1,source:compiled.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:1048576,fileBytes:1048576,memoryBytes:268435456,threads:1,maxRows:100},inputs}) as {ok:boolean;result:{rows:(string|null)[][];columns:{type:string;precision?:number;scale?:number}[]}};assert.equal(output.ok,true);return output.result;};
  const grouped=await evaluate('SELECT g, MEASURE(mean) AS mean, MEASURE(unique_mean) AS unique_mean, MEASURE(filtered_mean) AS filtered FROM metric_decimal GROUP BY g ORDER BY g');
  assert.deepEqual(grouped.rows,[['empty',null,null,null],['money','4503599627370506.515000','4503599627370506.515000','4503599627370506.515000'],['negative','-0.015000','-0.015000',null],['negative_tie','-0.000313','-0.005000',null],['positive_tie','0.000313','0.005000',null]]);
  for(const column of grouped.columns.slice(1))assert.deepEqual({type:column.type,precision:column.precision,scale:column.scale},{type:'decimal',precision:22,scale:6});
  assert.deepEqual((await evaluate("SELECT n, MEASURE(window_mean) FROM metric_decimal WHERE g = 'money' GROUP BY n ORDER BY n")).rows,[['1','9007199254740993.010000'],['2','4503599627370506.515000']]);
  const wide=await evaluate("SELECT MEASURE(wide_mean) FROM metric_decimal WHERE g = 'money'");
  assert.deepEqual(wide.rows,[['4503599627370506.515000']]);assert.equal(wide.columns[0]!.precision,38);assert.equal(wide.columns[0]!.scale,6);
  const lod=await evaluate("SELECT MEASURE(lod_mean), MEASURE(lod_sum), MEASURE(lod_min) FROM metric_decimal WHERE g = 'money'");
  assert.deepEqual(lod.rows,[['4503599627370506.515000','9007199254741013.030000','20.02']]);
  assert.deepEqual(lod.columns.map(column=>[column.type,column.precision,column.scale]),[['decimal',32,6],['decimal',32,6],['decimal',28,2]]);
  assert.deepEqual((await evaluate("SELECT MEASURE(lod_mean) FROM metric_decimal WHERE g = 'negative_tie'")).rows,[['-0.000313']]);
  assert.deepEqual((await evaluate("SELECT MEASURE(lod_mean) FROM metric_decimal WHERE g = 'empty'")).rows,[[null]]);
  assert.deepEqual((await evaluate("SELECT MEASURE(mean) FROM metric_decimal WHERE g = 'missing'")).rows,[[null]]);
  await assert.rejects(()=>evaluate("SELECT MEASURE(overflow_mean) FROM metric_decimal WHERE g = 'money'"),/OutOfRangeException/);
  assert.deepEqual((await evaluate("SELECT MEASURE(lod_integer_fine) FROM metric_decimal WHERE g = 'money'")).rows,[['9000000000000000000']]);
  await assert.rejects(()=>evaluate("SELECT MEASURE(lod_integer_overflow) FROM metric_decimal WHERE g = 'money'"),/(?:ConversionException|OutOfRangeException)/);
  await w.app.withTenant(A,async session=>{
   const unknown={...definition,measures:[{name:'mean',expr:'AVG(source.amount * 2)'}]};
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_decimal',2,$3::jsonb,'ana')",[A,WS,JSON.stringify(unknown)]);
   await session.query("UPDATE transformacao.metric_views SET published_version=2 WHERE tenant_id=$1 AND metric_id='metric_decimal'",[A]);
  });
  await assert.rejects(()=>compile('SELECT MEASURE(mean) FROM metric_decimal'),error=>error instanceof Error&&'status' in error&&error.status===422);
  await w.app.withTenant(A,async session=>{
   const unknown={...definition,measures:[{name:'mean',expr:'SUM(source.amount * 2)',partition:{include:['n'],outer_aggregate:'AVG'}}]};
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_decimal',3,$3::jsonb,'ana')",[A,WS,JSON.stringify(unknown)]);
   await session.query("UPDATE transformacao.metric_views SET published_version=3 WHERE tenant_id=$1 AND metric_id='metric_decimal'",[A]);
  });
  await assert.rejects(()=>compile('SELECT MEASURE(mean) FROM metric_decimal'),error=>error instanceof Error&&'status' in error&&error.status===422);
 }finally{await w.close();}
});

test('Monthly Window saves accumulated financial, lineage, filter and partition', {timeout:120000},async()=>{
 const w=await buildWorld();
 try{
  const schema={schemaVersion:'v1',columns:[{name:'day',type:'date' as const,nullable:false},{name:'region',type:'string' as const,nullable:true},{name:'amount',type:'decimal' as const,precision:18,scale:2,nullable:false}]};
  const sales=await w.dataset(A,'HierarchySales',schema);await w.allow(A,[{id:sales.id,columns:['day','region','amount']}]);
  const definition={version:'1.1',source:'workspace.default.hierarchy_sales',dimensions:[{name:'d',expr:'source.day'},{name:'month',expr:'DATE_TRUNC(\'MONTH\', "d")'},{name:'year',expr:"DATE_TRUNC('YEAR', month)"},{name:'region',expr:'source.region'},{name:'raw_month',expr:"DATE_TRUNC('MONTH', source.day)"},{name:'odd_month',expr:'YEAR(d)'}],measures:[{name:'balance',expr:'SUM(source.amount)',window:[{order:'d',range:'cumulative'}]},{name:'first_balance',expr:'SUM(source.amount)',window:[{order:'d',range:'cumulative',semiadditive:'first'}]},{name:'monthly_balance',expr:'SUM(source.amount)',window:[{order:'month',range:'cumulative'}]}]};
  await w.app.withTenant(A,async session=>{
   const admin=adminContext(A,WS,ctx.requestId);await w.catalog.ensureDefaultNamespaces(session,WS,{principal:admin.actor,requestId:ctx.requestId});
   await w.catalog.registerTable(session,WS,{catalog:'workspace',schema:'default',table:'hierarchy_sales',datasetId:sales.id,createdBy:'admin',now:w.clock.current});
   await session.query("INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_hierarchy','workspace.default.metric_hierarchy',$3::jsonb,1,1,'published','ana')",[A,WS,JSON.stringify(definition)]);
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_hierarchy',1,$3::jsonb,'ana')",[A,WS,JSON.stringify(definition)]);
   await publishPolicy(session,admin,{policyId:'metric-hierarchy-read',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'metric_view',id:'metric_hierarchy'},operations:['read']});
  });
  const row=(day:string,region:string|null,amount:string)=>[{type:'date',value:day},region===null?{type:'null',value:null}:string(region),decimal(amount)];
  const inputs={[sales.id]:{schema,rows:[row('2024-01-31','BR','10.01'),row('2024-02-01','BR','20.02'),row('2024-02-02','BR','30.03'),row('2024-01-31','AR','5.04'),row('2024-02-01',null,'7.05')]}};
  const compile=(sql:string)=>w.app.withTenant(A,session=>compileMetricSql(session,identityOf(A,'ana',{groups:['analysts']}),w.catalog,{versionKey:w.policyKey,now:()=>w.clock.current},sql,ctx));
  const evaluate=async(sql:string)=>{const compiled=await compile(sql);assert.ok(compiled);const output=await duck({v:1,source:compiled.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:1048576,fileBytes:1048576,memoryBytes:268435456,threads:1,maxRows:100},inputs}) as {ok:boolean;result:{rows:(string|null)[][];columns:{type:string}[]}};assert.equal(output.ok,true);return output.result;};
  const monthly=await evaluate('SELECT month, MEASURE(balance), MEASURE(first_balance), MEASURE(monthly_balance) FROM metric_hierarchy GROUP BY month ORDER BY month');
  assert.equal(monthly.columns[0]!.type,'timestamp');
  assert.deepEqual(monthly.rows.map(row=>[row[0]?.slice(0,7),...row.slice(1)]),[['2024-01','15.05','15.05','15.05'],['2024-02','72.15','42.12','72.15']]);
  const feb=await evaluate("SELECT month, MEASURE(balance) FROM metric_hierarchy WHERE month = DATE '2024-02-01' GROUP BY month");
  assert.deepEqual(feb.rows.map(row=>row.slice(1)),[['72.15']],'monthly filter chooses anchors without losing January');
  assert.deepEqual((await evaluate('SELECT year, MEASURE(balance) FROM metric_hierarchy GROUP BY year')).rows.map(row=>row.slice(1)),[['72.15']],'linhagem transitiva ano/mes/dia');
  const region=await evaluate('SELECT month, region, MEASURE(balance) FROM metric_hierarchy GROUP BY month, region ORDER BY month, region');
  assert.deepEqual(region.rows.map(row=>[row[0]?.slice(0,7),...row.slice(1)]),[['2024-01','AR','5.04'],['2024-01','BR','10.01'],['2024-02','BR','60.06'],['2024-02',null,'7.05']],'other sizes and NULL keep the parts');
  assert.deepEqual((await evaluate("SELECT MEASURE(balance) FROM metric_hierarchy WHERE month = DATE '2024-02-01' AND region = 'BR'")).rows,[['60.06']]);
  for(const field of ['raw_month','odd_month']){
   await assert.rejects(()=>compile('SELECT '+field+', MEASURE(balance) FROM metric_hierarchy GROUP BY '+field),error=>error instanceof Error&&'status' in error&&error.status===422);
   await assert.rejects(()=>compile('SELECT MEASURE(balance) FROM metric_hierarchy WHERE '+field+' IS NOT NULL'),error=>error instanceof Error&&'status' in error&&error.status===422);
  }
 }finally{await w.close();}
});

test('Published Window preserves pennies, separate filters, NULL partition and alias reserved', {timeout:90000},async()=>{
 const w=await buildWorld();
 try{
  const saleSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer' as const,nullable:false},{name:'amount',type:'decimal' as const,precision:18,scale:2,nullable:false}]};
  const regionSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer' as const,nullable:false},{name:'region',type:'string' as const,nullable:true}]};
  const sales=await w.dataset(A,'WindowSales',saleSchema),regions=await w.dataset(A,'WindowRegions',regionSchema);await w.allow(A,[{id:sales.id,columns:['id','amount']},{id:regions.id,columns:['id','region']}]);
  const definition={version:'1.1',source:'workspace.default.window_sales',dimensions:[{name:'n',expr:'source.id'},{name:'regiao',expr:'__metric_window_anchors_0.region'}],measures:[{name:'rolling',expr:'SUM(source.amount)',window:[{order:'n',range:'trailing 2 inclusive'}]},{name:'first_value',expr:'SUM(source.amount)',window:[{order:'n',range:'trailing 2 inclusive',semiadditive:'first'}]}],joins:[{name:'__metric_window_anchors_0',source:'workspace.default.window_regions',on:'source.id = __metric_window_anchors_0.id'}]};
  await w.app.withTenant(A,async session=>{const admin=adminContext(A,WS,ctx.requestId);await w.catalog.ensureDefaultNamespaces(session,WS,{principal:admin.actor,requestId:ctx.requestId});for(const [name,dataset] of [['window_sales',sales],['window_regions',regions]] as const)await w.catalog.registerTable(session,WS,{catalog:'workspace',schema:'default',table:name,datasetId:dataset.id,createdBy:'admin',now:w.clock.current});
   await session.query("INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_window','workspace.default.metric_window',$3::jsonb,1,1,'published','ana')",[A,WS,JSON.stringify(definition)]);
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_window',1,$3::jsonb,'ana')",[A,WS,JSON.stringify(definition)]);
   await publishPolicy(session,admin,{policyId:'metric-window-read',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'metric_view',id:'metric_window'},operations:['read']});
  });
  const inputs={[sales.id]:{schema:saleSchema,rows:[[integer(1),decimal('9007199254740993.01')],[integer(2),decimal('20.02')],[integer(3),decimal('30.03')]]},[regions.id]:{schema:regionSchema,rows:[[integer(1),string('BR')],[integer(2),{type:'null',value:null}],[integer(3),string('BR')]]}};
  const compile=(sql:string)=>w.app.withTenant(A,session=>compileMetricSql(session,identityOf(A,'ana',{groups:['analysts']}),w.catalog,{versionKey:w.policyKey,now:()=>w.clock.current},sql,ctx));
  const evaluate=async(sql:string)=>{const compiled=await compile(sql);assert.ok(compiled);const output=await duck({v:1,source:compiled.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:1048576,fileBytes:1048576,memoryBytes:268435456,threads:1,maxRows:100},inputs}) as {ok:boolean;result:{rows:(string|null)[][]}};assert.equal(output.ok,true);return output.result.rows;};
  assert.deepEqual(await evaluate('SELECT n, MEASURE(rolling) AS saldo FROM metric_window GROUP BY n ORDER BY n LIMIT 10'),[['1','9007199254740993.01'],['2','9007199254741013.03'],['3','50.05']]);
  assert.deepEqual(await evaluate('SELECT n, MEASURE(rolling) AS saldo FROM metric_window WHERE n >= 2 GROUP BY n ORDER BY n'),[['2','9007199254741013.03'],['3','50.05']],'WHERE no eixo escolhe anchors, sem cortar o periodo anterior');
  assert.deepEqual(await evaluate('SELECT MEASURE(rolling) AS saldo FROM metric_window WHERE n >= 2 AND regiao IS NULL'),[['20.02']],'WHERE de outra dimensao permanece na fonte do frame');
  assert.deepEqual(await evaluate('SELECT regiao, MEASURE(rolling) AS saldo, MEASURE(first_value) AS primeiro FROM metric_window GROUP BY regiao ORDER BY saldo DESC'),[['BR','30.03','9007199254740993.01'],[null,'20.02','20.02']]);
  assert.deepEqual(await evaluate('SELECT MEASURE(rolling) AS saldo FROM metric_window WHERE n > 100'),[[null]]);
  await assert.rejects(()=>compile("SELECT MEASURE(rolling) FROM metric_window WHERE n > 1 OR regiao = 'BR'"),error=>error instanceof Error&&'status' in error&&error.status===422);
  await w.app.withTenant(A,async session=>{
   await session.query("INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_window',2,$3::jsonb,'ana')",[A,WS,JSON.stringify({...definition,filter:'source.id >= 2'})]);
   await session.query("UPDATE transformacao.metric_views SET published_version=2 WHERE tenant_id=$1 AND metric_id='metric_window'",[A]);
  });
  assert.deepEqual(await evaluate('SELECT n, MEASURE(rolling) AS saldo FROM metric_window GROUP BY n ORDER BY n'),[['2','20.02'],['3','50.05']],'definition filter always cuts the font');
 }finally{await w.close();}
});

test('Metric View: LEFT JOIN LATERAL takes a duplicate dimension without fan-out', { timeout: 30_000 }, async () => {
  // It is the form emitted for the 0.1 definition: source.customer_id = customer.id.
  // The second id=1 does not multiply the lines of sales because the subconsultation
  // is lateral and limited to a correspondence before aggregation.
  const source = 'SELECT "customer"."region" AS "regiao", SUM("source"."amount") AS "total" FROM "sales" AS "source" LEFT JOIN LATERAL (SELECT * FROM "customers" AS "customer" WHERE "source"."customer_id" = "customer"."id" LIMIT 1) AS "customer" ON TRUE GROUP BY "customer"."region" ORDER BY "total" DESC LIMIT 10';
  const result = await duck({
    v: 1, source, entrypoint: 'query', parameters: {}, secrets: {},
    limits: { cpuSeconds: 5, outputBytes: 1_048_576, fileBytes: 1_048_576, memoryBytes: 134_217_728, threads: 1, maxRows: 1_000 },
    inputs: {
      sales: { schema: { schemaVersion: 'v1', columns: [{ name: 'customer_id', type: 'integer', nullable: false }, { name: 'amount', type: 'decimal', precision: 12, scale: 2, nullable: false }] }, rows: [[integer(1), decimal('5.00')], [integer(1), decimal('7.00')], [integer(2), decimal('3.00')]] },
      customers: { schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: false }] }, rows: [[integer(1), string('Norte')], [integer(1), string('Duplicada')], [integer(2), string('Sul')]] },
    },
  }) as { ok: boolean; result?: { rows: string[][] } };
  assert.equal(result.ok, true);
  assert.deepEqual(result.result?.rows, [['Norte', '12.00'], ['Sul', '3.00']]);
});

test('compiler solves current publication and the worker executes the returned SQL', { timeout: 60_000 }, async () => {
  const w = await buildWorld();
  try {
    const sourceSchema = { schemaVersion: 'v1', columns: [{ name: 'customer_id', type: 'integer' as const, nullable: false }, { name: 'amount', type: 'decimal' as const, precision: 12, scale: 2, nullable: false }] };
    const customersSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer' as const, nullable: false }, { name: 'region', type: 'string' as const, nullable: false }] };
    const [sales, customers] = await Promise.all([w.dataset(A, 'MetricSales', sourceSchema), w.dataset(A, 'MetricCustomers', customersSchema)]);
    await w.allow(A, [{ id: sales.id, columns: ['customer_id', 'amount'] }, { id: customers.id, columns: ['id', 'region'] }]);
    const ana = () => identityOf(A, 'ana', { groups: ['analysts'] });
    const definition = { version: '0.1', source: 'workspace.default.sales', dimensions: [{ name: 'regiao', expr: 'customer.region' }], measures: [{ name: 'total', expr: 'SUM(amount)' }], joins: [{ name: 'customer', source: 'workspace.default.customers', on: 'source.customer_id = customer.id' }] };
    const compiled = await w.app.withTenant(A, async session => {
      const admin = adminContext(A, WS, ctx.requestId);
      await w.catalog.ensureDefaultNamespaces(session, WS, { principal: admin.actor, requestId: ctx.requestId });
      await w.catalog.registerTable(session, WS, { catalog: 'workspace', schema: 'default', table: 'sales', datasetId: sales.id, createdBy: 'admin', now: w.clock.current });
      await w.catalog.registerTable(session, WS, { catalog: 'workspace', schema: 'default', table: 'customers', datasetId: customers.id, createdBy: 'admin', now: w.clock.current });
      await session.query(`INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_execution','workspace.default.metric_execution',$3::jsonb,1,1,'published','ana')`, [A, WS, JSON.stringify(definition)]);
      await session.query(`INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_execution',1,$3::jsonb,'ana')`, [A, WS, JSON.stringify(definition)]);
      await publishPolicy(session, admin, { policyId: 'metric-execution-read', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'metric_view', id: 'metric_execution' }, operations: ['read'] });
      return compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT regiao, MEASURE(total) FROM metric_execution GROUP BY ALL ORDER BY total DESC LIMIT 10', ctx);
    });
    assert.ok(compiled);
    const qualified = await w.app.withTenant(A, session => compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT regiao, MEASURE(total) FROM default.metric_execution GROUP BY ALL ORDER BY total DESC LIMIT 10', ctx));
    assert.equal(qualified?.sql, compiled.sql, 'schema.tabela uses SQL context catalog');
    assert.equal(compiled.dependencies[0]!.resource.version, '1');
    // Parity with reference: MEASURE(m) without alias turns the column `measure(m)`; the dimension keeps the name.
    assert.match(compiled.sql, /AS "regiao"/);
    assert.match(compiled.sql, /AS "measure\(total\)"/);
    assert.match(compiled.sql, /ORDER BY "measure\(total\)" DESC/);
    // With aliases (MEASURE(m) the names), the column and ORDER BY use the chosen name.
    const aliased = await w.app.withTenant(A, session => compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT regiao, MEASURE(total) AS total_vendas FROM metric_execution GROUP BY ALL ORDER BY total_vendas DESC LIMIT 10', ctx));
    assert.match(aliased!.sql, /AS "total_vendas"/);
    assert.match(aliased!.sql, /ORDER BY "total_vendas" DESC/);
    // Same set of dependencies, but distinct SQL, cannot reuse the
    // execution artifact (his id derives from the whole content).
    const ordered = await w.app.withTenant(A, session => compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT MEASURE(total), regiao FROM metric_execution GROUP BY ALL ORDER BY total DESC LIMIT 1', ctx));
    assert.ok(ordered);
    assert.deepEqual(ordered.dependencies, compiled.dependencies);
    assert.notEqual(ordered.sql, compiled.sql);
    // Derived measure: MEASURE(x) in the definition is identical to the naked name, and the 1.1 version is accepted.
    const derivedSql = async (versionNo: number, expr: string) => w.app.withTenant(A, async session => {
      const derived = { ...definition, version: '1.1', measures: [{ name: 'total', expr: 'SUM(amount)' }, { name: 'qtd', expr: 'COUNT(amount)' }, { name: 'ticket', expr }] };
      await session.query(`INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_execution',$3,$4::jsonb,'ana')`, [A, WS, versionNo, JSON.stringify(derived)]);
      await session.query("UPDATE transformacao.metric_views SET published_version=$2 WHERE tenant_id=$1 AND metric_id='metric_execution'", [A, versionNo]);
      return (await compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT regiao, MEASURE(ticket) FROM metric_execution GROUP BY ALL', ctx))?.sql;
    });
    const nakedForm = await derivedSql(10, 'total / qtd');
    assert.ok(nakedForm);
    assert.equal(await derivedSql(11, 'MEASURE(total) / MEASURE(qtd)'), nakedForm);
    await w.app.withTenant(A, session => session.query("UPDATE transformacao.metric_views SET published_version=1 WHERE tenant_id=$1 AND metric_id='metric_execution'", [A]));
    // Unpublished Draft does not change execution; the next publication changes.
    await w.app.withTenant(A, async session => {
      const draft = { ...definition, measures: [{ name: 'total', expr: 'SUM(amount) * 2' }] };
      await session.query('UPDATE transformacao.metric_views SET definition=$3::jsonb WHERE tenant_id=$1 AND metric_id=$2', [A, 'metric_execution', JSON.stringify(draft)]);
      const stillPublished = await compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT MEASURE(total) FROM metric_execution', ctx);
      assert.equal(stillPublished?.dependencies[0]!.resource.version, '1');
      await session.query(`INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_execution',2,$3::jsonb,'ana')`, [A, WS, JSON.stringify(draft)]);
      await session.query("UPDATE transformacao.metric_views SET published_version=2 WHERE tenant_id=$1 AND metric_id='metric_execution'", [A]);
      const published = await compileMetricSql(session, ana(), w.catalog, { versionKey: w.policyKey, now: () => w.clock.current }, 'SELECT MEASURE(total) FROM metric_execution', ctx);
      assert.equal(published?.dependencies[0]!.resource.version, '2');
      assert.match(published?.sql ?? '', /\* 2/);
    });
    const inputs: Record<string, unknown> = {
      [sales.id]: { schema: sourceSchema, rows: [[integer(1), decimal('5.00')], [integer(1), decimal('7.00')], [integer(2), decimal('3.00')]] },
      [customers.id]: { schema: customersSchema, rows: [[integer(1), string('Norte')], [integer(1), string('Duplicada')], [integer(2), string('Sul')]] },
    };
    const execution = await duck({ v: 1, source: compiled.sql, entrypoint: 'query', parameters: {}, secrets: {}, limits: { cpuSeconds: 5, outputBytes: 1_048_576, fileBytes: 1_048_576, memoryBytes: 134_217_728, threads: 1, maxRows: 1_000 }, inputs }) as { ok: boolean; result?: { rows: string[][] } };
    assert.equal(execution.ok, true);
    assert.deepEqual(execution.result?.rows, [['Norte', '12.00'], ['Sul', '3.00']]);
  } finally { await w.close(); }
});


test('published parameter: standard value, name, position and hostile literal reach the worker as constants', {timeout:60000}, async()=>{
 const w=await buildWorld();
 try{
  const schema={schemaVersion:'v1',columns:[{name:'amount',type:'decimal' as const,precision:12,scale:2,nullable:false}]};
  const sales=await w.dataset(A,'ParameterSales',schema);await w.allow(A,[{id:sales.id,columns:['amount']}]);
  const definition={version:'1.1',source:'workspace.default.parameter_sales',dimensions:[{name:'label',expr:'caption'}],measures:[{name:'total',expr:'SUM(amount) * factor'}],parameters:[{name:'factor',data_type:'double',default:2},{name:'caption',data_type:'string',default:'default'}]};
  await w.app.withTenant(A,async session=>{const admin=adminContext(A,WS,ctx.requestId);await w.catalog.ensureDefaultNamespaces(session,WS,{principal:admin.actor,requestId:ctx.requestId});await w.catalog.registerTable(session,WS,{catalog:'workspace',schema:'default',table:'parameter_sales',datasetId:sales.id,createdBy:'admin',now:w.clock.current});
   await session.query(`INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_parameters','workspace.default.metric_parameters',$3::jsonb,1,1,'published','ana')`,[A,WS,JSON.stringify(definition)]);
   await session.query(`INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_parameters',1,$3::jsonb,'ana')`,[A,WS,JSON.stringify(definition)]);
   await publishPolicy(session,admin,{policyId:'metric-parameters-read',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'metric_view',id:'metric_parameters'},operations:['read']});
  });
  const compile=(suffix:string)=>w.app.withTenant(A,session=>compileMetricSql(session,identityOf(A,'ana',{groups:['analysts']}),w.catalog,{versionKey:w.policyKey,now:()=>w.clock.current},'SELECT label, MEASURE(total) FROM metric_parameters'+suffix+' GROUP BY ALL',ctx));
  for(const [suffix,expected,label] of [['',24,'default'],['()',24,'default'],['(factor => 0.5)',6,'default'],['(3)',36,'default'],["(caption => 'x''); SELECT 1; --')",24,"x'); SELECT 1; --"]] as const){
   const compiled=await compile(suffix);assert.ok(compiled);const result=await duck({v:1,source:compiled.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:1048576,fileBytes:1048576,memoryBytes:268435456,threads:1,maxRows:100},inputs:{[sales.id]:{schema,rows:[[{type:'decimal',value:'5.00'}],[{type:'decimal',value:'7.00'}]]}}}) as {ok:boolean;result:{rows:unknown[][]}};
   assert.equal(result.ok,true);assert.equal(result.result.rows[0]![0],label);assert.equal(Number(result.result.rows[0]![1]),expected);
  }
  for(const suffix of ['(factor => amount)','(unknown => 1)','(factor => 1, factor => 2)'])await assert.rejects(()=>compile(suffix));
 }finally{await w.close();}
});


test('Published LOD preserves query filter, NULL key and relaction aliases reserved', {timeout:90000},async()=>{
 const w=await buildWorld();
 try{
  const saleSchema={schemaVersion:'v1',columns:[{name:'customer_id',type:'integer' as const,nullable:false},{name:'amount',type:'decimal' as const,precision:12,scale:2,nullable:false}]};
  const customerSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer' as const,nullable:false},{name:'region',type:'string' as const,nullable:true}]};
  const sales=await w.dataset(A,'LodSales',saleSchema),customers=await w.dataset(A,'LodCustomers',customerSchema);await w.allow(A,[{id:sales.id,columns:['customer_id','amount']},{id:customers.id,columns:['id','region']}]);
  const definition={version:'1.1',source:'workspace.default.lod_sales',dimensions:[{name:'regiao',expr:'__metric_current.region'},{name:'cliente',expr:'source.customer_id'}],measures:[{name:'por_cliente',expr:'SUM(amount)',partition:{include:['cliente'],outer_aggregate:'AVG'}}],joins:[{name:'__metric_current',source:'workspace.default.lod_customers',on:'source.customer_id = __metric_current.id'}]};
  await w.app.withTenant(A,async session=>{const admin=adminContext(A,WS,ctx.requestId);await w.catalog.ensureDefaultNamespaces(session,WS,{principal:admin.actor,requestId:ctx.requestId});for(const [name,dataset] of [['lod_sales',sales],['lod_customers',customers]] as const)await w.catalog.registerTable(session,WS,{catalog:'workspace',schema:'default',table:name,datasetId:dataset.id,createdBy:'admin',now:w.clock.current});
   await session.query(`INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,revision,published_version,state,owner_subject_id) VALUES ($1,$2,'metric_lod','workspace.default.metric_lod',$3::jsonb,1,1,'published','ana')`,[A,WS,JSON.stringify(definition)]);
   await session.query(`INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,published_by) VALUES ($1,$2,'metric_lod',1,$3::jsonb,'ana')`,[A,WS,JSON.stringify(definition)]);
   await publishPolicy(session,admin,{policyId:'metric-lod-read',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'metric_view',id:'metric_lod'},operations:['read']});
  });
  const inputs={[sales.id]:{schema:saleSchema,rows:[[integer(1),decimal('5.00')],[integer(1),decimal('7.00')],[integer(2),decimal('3.00')],[integer(3),decimal('9.00')]]},[customers.id]:{schema:customerSchema,rows:[[integer(1),string('Norte')],[integer(2),string('Norte')],[integer(3),{type:'null',value:null}]]}};
  for(const [sql,expected] of [['SELECT regiao, MEASURE(por_cliente) AS media FROM metric_lod GROUP BY regiao ORDER BY media DESC LIMIT 10',[[null,9],['Norte',7.5]]],['SELECT regiao, MEASURE(por_cliente) AS media FROM metric_lod WHERE cliente > 1 GROUP BY regiao ORDER BY media DESC LIMIT 10',[[null,9],['Norte',3]]],['SELECT MEASURE(por_cliente) AS media FROM metric_lod',[[8]]]] as const){
   const compiled=await w.app.withTenant(A,session=>compileMetricSql(session,identityOf(A,'ana',{groups:['analysts']}),w.catalog,{versionKey:w.policyKey,now:()=>w.clock.current},sql,ctx));assert.ok(compiled);
   const output=await duck({v:1,source:compiled.sql,entrypoint:'query',parameters:{},secrets:{},limits:{cpuSeconds:5,outputBytes:1048576,fileBytes:1048576,memoryBytes:268435456,threads:1,maxRows:100},inputs}) as {ok:boolean;result:{rows:(string|null)[][]}};assert.equal(output.ok,true);assert.deepEqual(output.result.rows.map(row=>row.map((cell,index)=>row.length===2&&index===0?cell:cell===null?null:Number(cell))),expected);
  }
 }finally{await w.close();}
});
