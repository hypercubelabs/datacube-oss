import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import type { TestDb } from '@datacube/db/pg-helpers';
import { readPreferences, readWorkspaceSettings, writePreferences, writeWorkspaceSettings } from '../../src/service.ts';
import { record } from '@datacube/audit';

let db: TestDb; let app: Database;
const value={theme:'dark' as const,locale:'pt-BR',timezone:'America/Sao_Paulo',dateFormat:'dd/MM/yyyy' as const,shortcuts:{search:'Ctrl+K'}};
before(async()=>{db=await createTestDb();app=db.openApp(6);}); after(async()=>db.drop());
test('first preference serializes absence by CAS and does not duplicate',async()=>{
 const a=app.withTenant('t1',s=>writePreferences(s,'ws','ana',value,1,'first-a'));
 const b=app.withTenant('t1',s=>writePreferences(s,'ws','ana',value,1,'first-b'));
 const settled=await Promise.allSettled([a,b]); assert.equal(settled.filter(x=>x.status==='fulfilled').length,1); assert.equal(settled.filter(x=>x.status==='rejected').length,1);
 const rows=await db.admin.query('SELECT revision FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',['t1','ws','ana']);assert.deepEqual(rows.rows,[{revision:2}]);
});
test('replay does not duplicate and different conflict payload',async()=>{
 const first=await app.withTenant('t1',s=>writePreferences(s,'ws','bia',value,1,'same-key'));
 const replay=await app.withTenant('t1',s=>writePreferences(s,'ws','bia',value,1,'same-key'));assert.deepEqual(replay,first);
 await assert.rejects(app.withTenant('t1',s=>writePreferences(s,'ws','bia',{...value,theme:'light'},1,'same-key')),(e:any)=>e?.code==='idempotency_conflict');
 assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM fundacao.preferences WHERE tenant_id=$1 AND subject_id=$2',['t1','bia'])).rows[0].n,1);
});
test('RLS hides other tenants and defaults do not create lines',async()=>{
 await app.withTenant('t2',s=>writeWorkspaceSettings(s,'ws','admin',{name:'W',defaultTimezone:'UTC',queryLimits:{timeoutSeconds:30,maxRows:20},trashRetentionDays:30,creationPermissions:{}},1,'ws-key'));
 await app.withTenant('t1',async s=>{assert.equal((await readWorkspaceSettings(s,'ws')).name,'ws');assert.equal((await readPreferences(s,'ws','nobody')).revision,1);const all=await s.query('SELECT * FROM fundacao.workspace_settings');assert.equal(all.rows.length,0);});
 assert.equal((await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='fundacao.preferences'::regclass")).rows[0].relforcerowsecurity,true);
 assert.equal((await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='fundacao.workspace_settings'::regclass")).rows[0].relforcerowsecurity,true);
});
test('audit failure undoes the written preference in the same transaction',async()=>{
 await assert.rejects(app.withTenant('t1',async s=>{await writePreferences(s,'ws','rollback',value,1,'audit-rollback');await record(s,{principal:{tenantId:'t1',workspaceId:'ws',subjectId:'rollback',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:'2099-01-01T00:00:00.000Z'},operation:'operação inválida',resource:{kind:'preferences',id:'rollback'},decision:'allowed',policyVersion:'none',requestId:'r',payload:{}});}));
 assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM fundacao.preferences WHERE tenant_id=$1 AND subject_id=$2',['t1','rollback'])).rows[0].n,0);
});
