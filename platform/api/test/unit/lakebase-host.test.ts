// DAT-279 (CMP-05): configuration and server names of Datacube Database, no database. The actual login is in test/pg/dat279-lakebase.test.ts.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { assertValid } from '@datacube/contracts-ts';
import { identityRole, lakebaseHost, lakebaseHostFromEnv, ownerRole, scramVerifier, LAKEBASE_TABLES_SQL, LAKEBASE_METRICS_SQL, LAKEBASE_CONNECTION_ACTIVITY_SQL, LAKEBASE_ACTIVITY_ROUTINE_SQL } from '../../src/lakebase/host.ts';

test('Datacube Database: Off without URL; URL, sslmode, host and port invalids prevent climbing', async () => {
  assert.equal(lakebaseHostFromEnv({}), null);
  assert.throws(() => lakebaseHostFromEnv({ DATACUBE_LAKEBASE_ADMIN_URL: 'mysql://x@h/db' }), /postgres:\/\//);
  assert.throws(() => lakebaseHostFromEnv({ DATACUBE_LAKEBASE_ADMIN_URL: 'postgres://a:b@h:5432/postgres', DATACUBE_LAKEBASE_SSLMODE: 'allow' }), /SSLMODE/);
  assert.throws(() => lakebaseHostFromEnv({ DATACUBE_LAKEBASE_ADMIN_URL: 'postgres://a:b@h:5432/postgres', DATACUBE_LAKEBASE_HOST: 'h;rm' }), /HOST\/PORT/);
  assert.throws(() => lakebaseHostFromEnv({ DATACUBE_LAKEBASE_ADMIN_URL: 'postgres://a:b@h:5432/postgres', DATACUBE_LAKEBASE_PORT: '70000' }), /HOST\/PORT/);
  const host = lakebaseHostFromEnv({ DATACUBE_LAKEBASE_ADMIN_URL: 'postgres://a:b@db.internal:6543/postgres', DATACUBE_LAKEBASE_HOST: 'lakebase.example.invalid', DATACUBE_LAKEBASE_SSLMODE: 'require' })!;
  assert.deepEqual([host.publicHost, host.publicPort, host.sslmode], ['lakebase.example.invalid', 6543, 'require']);
  await host.close();
});

test('Datacube Database: issue and rotation do not publish name or token in global comments', async t => {
  const commands: string[] = [];
  let exists = false;
  const answer = async (sql: string) => {
    commands.push(sql);
    return { rows: [], rowCount: sql.startsWith('SELECT 1') && exists ? 1 : 0 };
  };
  t.mock.method(pg.Pool.prototype, 'query', answer);
  // Roles and GRANTs run on a client of the lock transaction per project.
  t.mock.method(pg.Pool.prototype, 'connect', async () => ({ query: answer, release: () => undefined }));
  const host = lakebaseHost({adminUrl:'postgres://fixture:fixture@localhost/postgres',publicHost:'localhost',publicPort:5432,sslmode:'disable'});
  const physical='lb_0123456789abcdef',name=identityRole(physical,'tenant','person');
  try {
    await host.issueToken(physical,name,'private-person@example.invalid',true,'private-token-fixture',new Date('2030-01-01'));
    exists=true;
    await host.issueToken(physical,name,'private-person@example.invalid',false,'private-token-fixture',new Date('2030-01-01'));
    assert.equal(commands.filter(sql=>sql===`COMMENT ON ROLE "${name}" IS NULL`).length,2);
    assert.ok(commands.some(sql=>sql.startsWith('CREATE ROLE')));
    assert.ok(commands.some(sql=>sql.startsWith('ALTER ROLE')&&sql.includes('PASSWORD')));
    assert.ok(!commands.join('\n').includes('private-person@example.invalid'));
    assert.ok(!commands.join('\n').includes('private-token-fixture'));
  } finally { await host.close(); }
});

test('Datacube Database: server and password only names as SCRAM verifier', () => {
  assert.equal(ownerRole('lb_0123456789abcdef'), 'lb_0123456789abcdef_owner');
  const role = identityRole('lb_0123456789abcdef', 't1', 'ana');
  assert.match(role, /^lb_0123456789abcdef_u_[0-9a-f]{12}$/);
  assert.equal(identityRole('lb_0123456789abcdef', 't1', 'ana'), role, 'the same role for the same person');
  assert.notEqual(identityRole('lb_0123456789abcdef', 't2', 'ana'), role, 'another tenant, another role');
  const verifier = scramVerifier('senha-de-teste-123', Buffer.alloc(16, 1));
  assert.match(verifier, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!verifier.includes('senha-de-teste-123'));
  assert.equal(scramVerifier('senha-de-teste-123', Buffer.alloc(16, 1)), verifier);
});

/** Simulated administrative connection: API opens the internal role for it, connects as it does and closes. Returns the commands and who connected. */
function internalLogin(t: TestContext) {
  const admin: string[] = [], released: unknown[] = [];
  t.mock.method(pg.Pool.prototype, 'connect', async () => ({
    query: async (sql: string) => { admin.push(sql); return { rows: [{ open: false, exists: true, wired: true, until: '2026-12-24 12:00:00+00' }], rowCount: 1 }; },
    release: (error?: unknown) => { released.push(error); },
  }));
  return { admin, released };
}

test('Internal role: enable LOGIN only while connecting and revoke it even on failure', async t => {
  const { admin, released } = internalLogin(t);
  let refuse = false; const opened: { user?: string; options?: string }[] = [];
  t.mock.method(pg.Client.prototype, 'connect', async function (this: pg.Client) {
    opened.push({ user: this.user, options: (this as unknown as { connectionParameters: { options?: string } }).connectionParameters.options });
    assert.match(admin.at(-1)!, /^ALTER ROLE "lb_0123456789abcdef_api" LOGIN PASSWORD 'SCRAM-SHA-256\$.*VALID UNTIL/, 'Open only now');
    if (refuse) throw Error('connection refused');
  });
  t.mock.method(pg.Client.prototype, 'end', async () => undefined);
  const host = lakebaseHost({ adminUrl: 'postgres://fixture:fixture@localhost/postgres', publicHost: 'localhost', publicPort: 5432, sslmode: 'disable' });
  const physical = 'lb_0123456789abcdef';
  try {
    assert.equal(await host.asOwner(physical, physical, async () => {
      assert.equal(admin.at(-2), `ALTER ROLE "${physical}_api" NOLOGIN PASSWORD NULL`, 'closed before any SQL of the person');
      assert.match(admin.at(-1)!, /pg_advisory_unlock/);
      return 7;
    }), 7);
    assert.deepEqual(opened, [{ user: `${physical}_api`, options: `-c role=${physical}_owner` }]);
    assert.deepEqual(released, [undefined]);
    refuse = true;
    await assert.rejects(host.asOwner(physical, physical, async () => 1), /connection refused/);
    assert.equal(admin.at(-1), `ALTER ROLE "${physical}_api" NOLOGIN PASSWORD NULL`);
    assert.match(String(released[1]), /connection refused/, 'connection to lock stuck is discarded');
    await assert.rejects(host.asOwner(physical, 'postgres', async () => 1), /invalid physical name/);
  } finally { await host.close(); }
});

test('Tables: limit catalog access to the project database, use READ ONLY and rollback, reject arbitrary databases before connecting', async t => {
  const commands:string[]=[],databases:string[]=[];let ended=0,refuse=false;internalLogin(t);
  const columns=Array.from({length:100},(_,index)=>({name:'column_'+index,dataType:'integer',position:index+1,notNull:index===0}));
  t.mock.method(pg.Client.prototype,'connect',async function(this:pg.Client){databases.push(this.database??'');});
  t.mock.method(pg.Client.prototype,'end',async()=>{ended++;});
  t.mock.method(pg.Client.prototype,'query',async(sql:string)=>{
    commands.push(sql);
    if(sql!==LAKEBASE_TABLES_SQL)return {rows:[],rowCount:0};
    if(refuse)throw Error('catalog refused');
    return {rows:Array.from({length:101},(_,index)=>({schema:'public',name:index?'table_'+index:'quotes " and\n<angle>',kind:'table',columnCount:101,primaryKey:['id'],columns})),rowCount:101};
  });
  const host=lakebaseHost({adminUrl:'postgres://fixture:fixture@localhost/postgres',publicHost:'localhost',publicPort:5432,sslmode:'disable'});
  const physical='lb_0123456789abcdef';
  try{
    const page=await host.tables(physical);
    assertValid('LakebaseTablePage',page);
    assert.equal(page.items.length,100);assert.equal(page.truncated,true);
    assert.equal(page.items[0]?.columns.length,100);assert.equal(page.items[0]?.columnsTruncated,true);
    assert.equal(page.items[0]?.name,'quotes " and\n<angle>');
    assert.deepEqual(databases,[physical]);
    assert.deepEqual(commands,['BEGIN READ ONLY','SET LOCAL search_path=pg_catalog',"SET LOCAL statement_timeout='5s'",LAKEBASE_TABLES_SQL,'ROLLBACK']);
    await assert.rejects(host.tables('postgres'),/invalid physical name/);
    assert.equal(databases.length,1);
    refuse=true;commands.length=0;
    await assert.rejects(host.tables(physical),/catalog refused/);
    assert.equal(commands.at(-1),'ROLLBACK');assert.equal(ended,2);
  }finally{await host.close();}
});

test('Monitoring: isolated database, exact bigint counters without commands or credentials, rollback even on failure', async t => {
  const commands:string[]=[],databases:string[]=[];let ended=0,refuse=false;internalLogin(t);
  const sample={databaseSizeBytes:'8388608',connections:1,statsResetAt:new Date('2026-11-06T00:00:00Z'),trackCounts:true,
    transactionsCommitted:'9007199254740993',transactionsRolledBack:'0',blocksRead:'1',blocksHit:'20',rowsReturned:'10',rowsFetched:'1',
    rowsInserted:'1',rowsUpdated:'0',rowsDeleted:'0',tempFiles:'0',tempBytes:'0',deadlocks:'0'};
  t.mock.method(pg.Client.prototype,'connect',async function(this:pg.Client){databases.push(this.database??'');});
  t.mock.method(pg.Client.prototype,'end',async()=>{ended++;});
  t.mock.method(pg.Client.prototype,'query',async(sql:string)=>{
    commands.push(sql);
    if(sql!==LAKEBASE_METRICS_SQL)return {rows:[],rowCount:0};
    if(refuse)throw Error('statistics refused');
    return {rows:[sample],rowCount:1};
  });
  const activity={observedAt:new Date('2026-11-06T00:00:01Z'),total:3,active:0,idle:1,idleInTransaction:1,unclassified:1,databaseLimit:null};
  const checks:unknown[]=[];let activityRefused=false;
  t.mock.method(pg.Pool.prototype,'query',async(config:pg.QueryConfig)=>{
    if(config.text===LAKEBASE_ACTIVITY_ROUTINE_SQL)return {rows:[{available:false}],rowCount:1};
    assert.equal(ended,checks.length+1,'the observer has already closed before counting');
    checks.push(config);
    if(activityRefused)throw Error('activity unavailable');
    return {rows:[activity],rowCount:1};
  });
  const host=lakebaseHost({adminUrl:'postgres://fixture:fixture@localhost/postgres',publicHost:'localhost',publicPort:5432,sslmode:'disable'});
  const physical='lb_0123456789abcdef';
  try{
    const result=await host.metrics(physical);
    assertValid('LakebaseMetrics',result);
    assert.equal(result.transactionsCommitted,'9007199254740993');
    assert.equal(result.statsResetAt,'2026-11-06T00:00:00.000Z');
    assert.deepEqual(result.connectionActivity,{...activity,observedAt:'2026-11-06T00:00:01.000Z'});
    assert.deepEqual(databases,[physical]);
    assert.deepEqual(commands,['BEGIN READ ONLY','SET LOCAL search_path=pg_catalog',"SET LOCAL statement_timeout='5s'",LAKEBASE_METRICS_SQL,'ROLLBACK']);
    assert.match(LAKEBASE_METRICS_SQL,/WHERE datname=pg_catalog\.current_database\(\)/);
    assert.ok(!/pg_stat_activity|pg_stat_statements|query_text|usename/.test(LAKEBASE_METRICS_SQL));
    assert.deepEqual(checks,[{text:LAKEBASE_CONNECTION_ACTIVITY_SQL,values:[physical],query_timeout:5000}]);
    assert.match(LAKEBASE_CONNECTION_ACTIVITY_SQL,/WHERE datname=\$1 AND \(backend_type='client backend' OR backend_type IS NULL\)/);
    assert.match(LAKEBASE_CONNECTION_ACTIVITY_SQL,/HAVING count\(\*\) FILTER \(WHERE backend_type IS NULL\)=0/);
    assert.ok(!/query_text|usename|client_addr|application_name/.test(LAKEBASE_CONNECTION_ACTIVITY_SQL));
    await assert.rejects(host.metrics('postgres'),/invalid physical name/);
    assert.equal(databases.length,1);
    activityRefused=true;
    assert.equal((await host.metrics(physical)).connectionActivity,undefined);
    refuse=true;commands.length=0;
    await assert.rejects(host.metrics(physical),/statistics refused/);
    assert.equal(commands.at(-1),'ROLLBACK');assert.equal(ended,3);
  }finally{await host.close();}
});
