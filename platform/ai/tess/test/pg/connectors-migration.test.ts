// DAT-231: Migration 0051 converts T4.5b data (a "google" connector) into the three separate connectors. The test returns to 0050 format, sows old data and runs the file
// of migration again (it is re-executable): Google configuration turns three keys equal with the same safe reference; the old connection turns Gmail's into "expired" with the token
// reference (reconnect repeals the old token); the history follows the connector; the "google" provider is no longer accepted.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildWorld } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';

let w: QueriesWorld;
const T = 'mig-tenant', WS = 'mig-ws';
before(async () => { w = await buildWorld(); });
after(async () => { await w?.close(); });

test('0051: Google data saw Gmail, Calendar and Drive; old connection expires with token to be revoked in the reconnection; google ceases to hold', async () => {
  const q = (text: string, params?: unknown[]) => w.runs.testDb.admin.query(text, params);
  const tables = ['work_connector_settings', 'work_connections', 'work_connection_flows', 'work_connection_events', 'work_connector_reads'];
  for (const t of tables) await q(`ALTER TABLE tess.${t} DROP CONSTRAINT IF EXISTS ${t}_provider_check`);
  const ref = JSON.stringify({ provider: 'vault', id: 'connection.app.google', revision: '3' });
  const tok = JSON.stringify({ provider: 'vault', id: 'connection.tok.google.abc', revision: 'r1' });
  await q(`INSERT INTO tess.work_connector_settings (tenant_id,workspace_id,provider,enabled,client_id,client_secret_ref,state_key_ref,redirect_uri,version,updated_by) VALUES ($1,$2,'google',true,'cid',$3::jsonb,$3::jsonb,'http://127.0.0.1:8470/cb',4,'ana')`, [T, WS, ref]);
  await q(`INSERT INTO tess.work_connector_settings (tenant_id,workspace_id,provider,enabled,updated_by) VALUES ($1,$2,'github',false,'ana')`, [T, WS]);
  await q(`INSERT INTO tess.work_connections (tenant_id,workspace_id,subject_id,provider,state,scopes,secret_ref) VALUES ($1,$2,'ana','google','connected','{a,b}',$3::jsonb)`, [T, WS, tok]);
  await q(`INSERT INTO tess.work_connections (tenant_id,workspace_id,subject_id,provider,state,scopes) VALUES ($1,$2,'bob','google','revoked','{}')`, [T, WS]);
  await q(`INSERT INTO tess.work_connection_flows (tenant_id,workspace_id,nonce,subject_id,provider,expires_at) VALUES ($1,$2,$3,'ana','google', now())`, [T, WS, 'n'.repeat(32)]);
  await q(`INSERT INTO tess.work_connection_events (tenant_id,workspace_id,subject_id,provider,event) VALUES ($1,$2,'ana','google','connected')`, [T, WS]);
  for (const [id, cap] of [['r1', 'gmail_search_messages'], ['r2', 'calendar_list_events'], ['r3', 'drive_read_file']])
    await q(`INSERT INTO tess.work_connector_reads (tenant_id,workspace_id,read_id,provider,capability_id,adapter_digest,subject_id,idempotency_key,state,input) VALUES ($1,$2,$3,'google',$4,'sha256:x','ana',$5,'succeeded','{}'::jsonb)`, [T, WS, id, cap, 'k-' + id]);

  const sqlText = readFileSync(new URL('../../../../db/migrations/tess/0051_work_connectors_split.sql', import.meta.url), 'utf8');
  const client = await w.runs.testDb.admin.connect();
  try { await client.query('BEGIN'); await client.query(sqlText); await client.query('COMMIT'); } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }

  const settings = (await q("SELECT provider, enabled, client_id, client_secret_ref::text AS ref, version FROM tess.work_connector_settings WHERE tenant_id=$1 AND provider IN ('google','gmail','calendar','drive') ORDER BY provider", [T])).rows;
  assert.deepEqual(settings.map(r => [r.provider, r.enabled, r.client_id, r.version]), [['calendar', true, 'cid', 4], ['drive', true, 'cid', 4], ['gmail', true, 'cid', 4]]);
  assert.equal(new Set(settings.map(r => r.ref)).size, 1, 'the same reference from the safe in all three');
  assert.equal((await q("SELECT 1 FROM tess.work_connector_settings WHERE tenant_id=$1 AND provider='github'", [T])).rows.length, 1, 'GitHub intocado');
  const conns = (await q('SELECT subject_id, provider, state, secret_ref::text AS ref, last_error FROM tess.work_connections WHERE tenant_id=$1 ORDER BY subject_id', [T])).rows;
  assert.deepEqual(conns.map(r => [r.subject_id, r.provider, r.state]), [['ana', 'gmail', 'expired'], ['bob', 'gmail', 'revoked']]);
  assert.ok(conns[0]!.ref && conns[0]!.ref.includes('connection.tok.google.abc'), 'the old token continues referenced to be revoked');
  assert.equal(conns[0]!.last_error, 'connector_split');
  assert.equal((await q('SELECT 1 FROM tess.work_connection_flows WHERE tenant_id=$1', [T])).rows.length, 0);
  assert.deepEqual((await q('SELECT provider FROM tess.work_connection_events WHERE tenant_id=$1', [T])).rows.map(r => r.provider), ['gmail']);
  assert.deepEqual((await q('SELECT read_id, provider FROM tess.work_connector_reads WHERE tenant_id=$1 ORDER BY read_id', [T])).rows.map(r => [r.read_id, r.provider]), [['r1', 'gmail'], ['r2', 'calendar'], ['r3', 'drive']]);
  await assert.rejects(q(`INSERT INTO tess.work_connector_settings (tenant_id,workspace_id,provider,updated_by) VALUES ($1,$2,'google','x')`, [T, WS]), /provider_check/);
  await q(`INSERT INTO tess.work_connector_settings (tenant_id,workspace_id,provider,updated_by) VALUES ($1,$2,'slack','x')`, [T, WS]);
  await q('DELETE FROM tess.work_connector_settings WHERE tenant_id=$1', [T]);
  await q('DELETE FROM tess.work_connections WHERE tenant_id=$1', [T]);
  await q('DELETE FROM tess.work_connector_reads WHERE tenant_id=$1', [T]);
});
