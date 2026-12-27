// Collaboration (DAT-93) with disposable PostgreSQL: comments, presence and history/restore of query.
// Covers isolation between tenants, loss of access, authorship, logical erasure, audit, If-Match/409 and expiration of presence.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { SavedQuery, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { createCollaborationService } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, identityOf, ordersSchema } from './world.ts';
import type { QueriesWorld } from './world.ts';

let w: QueriesWorld;
let orders: { id: string; snapshot: SnapshotRef };
let collab: ReturnType<typeof createCollaborationService>;
const ana = () => identityOf(A, 'ana');
const bob = () => identityOf(A, 'bob');
const carl = () => identityOf(A, 'carl', { groups: ['managers'] });
const outsider = () => identityOf(A, 'bia', { groups: ['outsiders'] });
const anaB = () => identityOf(B, 'ana');
const datasetRef = (id: string) => ({ tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'current' });
const queryBody = (sql: string) => ({ queryId: 'dat93_q', sql, dialect: 'duckdb', parameters: null, datasets: [datasetRef(orders.id)] });
const inA = <T>(fn: (s: Parameters<Parameters<typeof w.app.withTenant>[1]>[0]) => Promise<T>) => w.app.withTenant(A, fn);
const anchor = { cellId: 'cell-1', startOffset: 0, endOffset: 8, quote: 'SELECT 1', version: 1 };

async function refused(promise: Promise<unknown>): Promise<[number, string]> {
  try {
    const value = await promise;
    assert.ok(value instanceof Denied, 'I was hoping you\'d say no.');
    return [value.refusal.status, value.refusal.code];
  } catch (error) {
    if (error instanceof Refusal) return [error.status, error.code];
    throw error;
  }
}
const call = <T>(who: ReturnType<typeof ana>, fn: (s: any, i: ReturnType<typeof ana>) => Promise<T>, tenant = A) => w.app.withTenant(tenant, s => fn(s, who));
const thread = async (who = ana(), kind: 'query' | 'notebook' = 'query', id = kind === 'query' ? 'dat93_q' : 'dat93_nb', text = 'Revisar o filtro.', key = `k-${Math.random()}`) =>
  unwrap(await call(who, (s, i) => collab.createThread(s, i, kind, id, { anchor, text }, key, ctx)));
const auditOps = async () => (await inA(async s => (await s.query<{ operation: string }>("SELECT operation FROM fundacao.audit WHERE operation LIKE 'comment.%' ORDER BY occurred_at, audit_id")).rows)).map(r => r.operation);

before(async () => {
  w = await buildWorld();
  orders = await w.dataset(A, 'Pedidos', ordersSchema);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
  collab = createCollaborationService({ policy: { versionKey: w.policyKey, now: () => w.clock.current }, cursorKey: Buffer.alloc(32, 7) });
  await w.app.withTenant(A, async s => {
    const admin = adminContext(A, WS);
    unwrap(await w.queries.save(s, ana(), queryBody('SELECT 1 AS a'), 'dat93-save-1', ctx));
    await s.query("INSERT INTO transformacao.notebooks (tenant_id,workspace_id,notebook_id,current_version) VALUES ($1,$2,'dat93_nb','v1')", [A, WS]);
    await publishPolicy(s, admin, { policyId: 'analysts-nb-read', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'notebook' }, operations: ['read'] });
    await publishPolicy(s, admin, { policyId: 'managers-q', workspaceId: WS, subject: { kind: 'group', id: 'managers' }, resource: { kind: 'query', id: 'dat93_q' }, operations: ['read', 'execute', 'write', 'delete', 'publish', 'grant'] });
  });
});
after(async () => { await w.close(); });

test('comments: create, respond, edit only the author, delete logical, resolve and reopen, with audit', async () => {
  const t = await thread(ana(), 'query', 'dat93_q', 'Primeiro <b>comentário</b>');
  assert.ok(isValid('CommentThread', t));
  assert.equal(t.state, 'open');
  assert.equal(t.comments[0]!.text, 'Primeiro <b>comentário</b>', 'Pure text saved as it came; the display escapes');
  // another reader answers
  const replied = unwrap(await call(bob(), (s, i) => collab.reply(s, i, 'query', 'dat93_q', t.id, { text: 'Concordo.' }, 'k-reply-1', ctx)));
  assert.equal(replied.comments.length, 2);
  const replay = unwrap(await call(bob(), (s, i) => collab.reply(s, i, 'query', 'dat93_q', t.id, { text: 'Concordo.' }, 'k-reply-1', ctx)));
  assert.equal(replay.comments.length, 2, 'Repeated Idempotency-Key does not duplicate');
  const bobComment = replied.comments[1]!;
  // edit: author only
  assert.deepEqual(await refused(call(ana(), (s, i) => collab.edit(s, i, 'query', 'dat93_q', t.id, bobComment.id, { text: 'x' }, ctx))), [403, 'forbidden']);
  const edited = unwrap(await call(bob(), (s, i) => collab.edit(s, i, 'query', 'dat93_q', t.id, bobComment.id, { text: 'Concordo, ajustei.' }, ctx)));
  assert.equal(edited.comments[1]!.text, 'Concordo, ajustei.');
  assert.notEqual(edited.comments[1]!.editedAt, null);
  // text validation
  for (const text of ['', '   ', 'a'.repeat(2001), 'x\u0000y']) assert.deepEqual(await refused(call(ana(), (s, i) => collab.reply(s, i, 'query', 'dat93_q', t.id, { text }, `k-${text.length}`, ctx))), [400, 'invalid_schema']);
  assert.equal(unwrap(await call(ana(), (s, i) => collab.reply(s, i, 'query', 'dat93_q', t.id, { text: 'a'.repeat(2000) }, 'k-2000', ctx))).comments.length, 3);
  // resolve and reopen (dempotent)
  const resolved = unwrap(await call(ana(), (s, i) => collab.setResolved(s, i, 'query', 'dat93_q', t.id, true, ctx)));
  assert.equal(resolved.state, 'resolved'); assert.equal(resolved.resolvedBy, 'ana');
  unwrap(await call(ana(), (s, i) => collab.setResolved(s, i, 'query', 'dat93_q', t.id, true, ctx)));
  assert.equal(unwrap(await call(bob(), (s, i) => collab.setResolved(s, i, 'query', 'dat93_q', t.id, false, ctx))).state, 'open');
  // answer the solved thread reopens
  unwrap(await call(ana(), (s, i) => collab.setResolved(s, i, 'query', 'dat93_q', t.id, true, ctx)));
  assert.equal(unwrap(await call(bob(), (s, i) => collab.reply(s, i, 'query', 'dat93_q', t.id, { text: 'Voltei.' }, 'k-reopen', ctx))).state, 'open');
  // logical delete: other reader without management does not delete; author deletes; manage deletes the other
  assert.deepEqual(await refused(call(bob(), (s, i) => collab.remove(s, i, 'query', 'dat93_q', t.id, t.comments[0]!.id, ctx))), [403, 'forbidden']);
  const byAuthor = unwrap(await call(bob(), (s, i) => collab.remove(s, i, 'query', 'dat93_q', t.id, bobComment.id, ctx)));
  assert.equal(byAuthor.comments[1]!.text, null); assert.notEqual(byAuthor.comments[1]!.deletedAt, null);
  assert.ok(isValid('CommentThread', byAuthor));
  const byManager = unwrap(await call(carl(), (s, i) => collab.remove(s, i, 'query', 'dat93_q', t.id, t.comments[0]!.id, ctx)));
  assert.equal(byManager.comments[0]!.text, null);
  assert.deepEqual(await refused(call(bob(), (s, i) => collab.edit(s, i, 'query', 'dat93_q', t.id, bobComment.id, { text: 'zumbi' }, ctx))), [404, 'not_found'], 'deleted comment is not edited');
  // text continues in database (soft delete)
  const kept = await inA(async s => (await s.query('SELECT 1 FROM transformacao.comments WHERE comment_id=$1 AND deleted_at IS NOT NULL AND length(body)>0', [bobComment.id])).rowCount);
  assert.equal(kept, 1);
  const ops = await auditOps();
  for (const op of ['comment.created', 'comment.edited', 'comment.deleted', 'comment.resolved', 'comment.reopened']) assert.ok(ops.includes(op), op);
});

test('list: filter by state, counts, cursor and thread missing', async () => {
  for (let n = 0; n < 3; n++) await thread(ana(), 'notebook', 'dat93_nb', `nb ${n}`, `k-nb-${n}`);
  const all = unwrap(await call(bob(), (s, i) => collab.listThreads(s, i, 'notebook', 'dat93_nb', { limit: 2 }, ctx)));
  assert.ok(isValid('CommentThreadPage', all));
  assert.equal(all.items.length, 2); assert.ok(all.nextCursor);
  const next = unwrap(await call(bob(), (s, i) => collab.listThreads(s, i, 'notebook', 'dat93_nb', { limit: 2, cursor: all.nextCursor! }, ctx)));
  assert.equal(next.items.length, 1); assert.equal(next.nextCursor, null);
  unwrap(await call(ana(), (s, i) => collab.setResolved(s, i, 'notebook', 'dat93_nb', all.items[0]!.id, true, ctx)));
  const open = unwrap(await call(bob(), (s, i) => collab.listThreads(s, i, 'notebook', 'dat93_nb', { state: 'open' }, ctx)));
  assert.equal(open.items.length, 2); assert.deepEqual(open.counts, { open: 2, resolved: 1 });
  assert.deepEqual(await refused(call(bob(), (s, i) => collab.getThread(s, i, 'notebook', 'dat93_nb', 'nao-existe', ctx))), [404, 'not_found']);
  // thread of a resource does not open by the path of another resource
  const q = await thread(ana(), 'query', 'dat93_q');
  assert.deepEqual(await refused(call(bob(), (s, i) => collab.getThread(s, i, 'notebook', 'dat93_nb', q.id, ctx))), [404, 'not_found']);
});

test('access: without read (or lost) nothing appears or comments; another tenant is isolated', async () => {
  const t = await thread(ana(), 'query', 'dat93_q', 'Só quem lê vê');
  for (const who of [outsider()]) {
    assert.deepEqual(await refused(call(who, (s, i) => collab.listThreads(s, i, 'query', 'dat93_q', {}, ctx))), [404, 'not_found']);
    assert.deepEqual(await refused(call(who, (s, i) => collab.getThread(s, i, 'query', 'dat93_q', t.id, ctx))), [404, 'not_found']);
    assert.deepEqual(await refused(call(who, (s, i) => collab.createThread(s, i, 'query', 'dat93_q', { text: 'x' }, 'k-out', ctx))), [404, 'not_found']);
    assert.deepEqual(await refused(call(who, (s, i) => collab.reply(s, i, 'query', 'dat93_q', t.id, { text: 'x' }, 'k-out2', ctx))), [404, 'not_found']);
    assert.deepEqual(await refused(call(who, (s, i) => collab.remove(s, i, 'query', 'dat93_q', t.id, t.comments[0]!.id, ctx))), [404, 'not_found']);
    assert.deepEqual(await refused(call(who, (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx))), [404, 'not_found']);
  }
  // loss of access: the same person, without the group that granted reading, no longer sees the threads that he saw
  assert.ok(unwrap(await call(ana(), (s, i) => collab.listThreads(s, i, 'query', 'dat93_q', {}, ctx))).items.length > 0);
  assert.deepEqual(await refused(call(identityOf(A, 'ana', { groups: [] }), (s, i) => collab.listThreads(s, i, 'query', 'dat93_q', {}, ctx))), [404, 'not_found']);
  // Tenant B: same resource id does not exist there; RLS hides the tenant A lines even by direct SQL
  assert.deepEqual(await refused(call(anaB(), (s, i) => collab.listThreads(s, i, 'query', 'dat93_q', {}, ctx), B)), [404, 'not_found']);
  const seenByB = await w.app.withTenant(B, async s => Number((await s.query<{ n: string }>('SELECT (SELECT count(*) FROM transformacao.comment_threads) + (SELECT count(*) FROM transformacao.comments) + (SELECT count(*) FROM transformacao.resource_presence) AS n')).rows[0]!.n));
  assert.equal(seenByB, 0);
  // nonexistent resource and query privada/interna respond equal
  for (const id of ['nao-existe', 'sample-interno']) assert.deepEqual(await refused(call(ana(), (s, i) => collab.listThreads(s, i, 'query', id, {}, ctx))), [404, 'not_found']);
});

test('presence: beat list who is, expires in 45 s and requires read', async () => {
  const first = unwrap(await call(ana(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx)));
  assert.ok(isValid('PresenceList', first));
  assert.deepEqual(first.items.map(p => p.subjectId), ['ana']);
  const both = unwrap(await call(bob(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx)));
  assert.deepEqual(both.items.map(p => p.subjectId), ['ana', 'bob']);
  // DAT-138: the cursor goes in the beat, appears to others and disappears when the next beat does not bring it; invalid body is refused
  const cursor = { cellId: 'primary', offset: 7, tab: 'tab-a' };
  const withCursor = unwrap(await call(bob(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx, { cursor })));
  assert.ok(isValid('PresenceList', withCursor));
  assert.deepEqual(unwrap(await call(ana(), (s, i) => collab.presence(s, i, 'query', 'dat93_q', ctx))).items.find(p => p.subjectId === 'bob')?.cursor, cursor);
  await assert.rejects(call(bob(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx, { cursor: { cellId: 'primary', offset: -1, tab: 'x' } })));
  unwrap(await call(bob(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx)));
  assert.equal(unwrap(await call(ana(), (s, i) => collab.presence(s, i, 'query', 'dat93_q', ctx))).items.find(p => p.subjectId === 'bob')?.cursor, null);
  assert.equal(unwrap(await call(ana(), (s, i) => collab.presence(s, i, 'query', 'dat93_q', ctx))).items.length, 2);
  // DAT-143: the same person in another tab is another line of presence (sessionId), and the repeat tab does not duplicate
  unwrap(await call(bob(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx, { sessionId: 'tab-b' })));
  unwrap(await call(bob(), (s, i) => collab.beat(s, i, 'query', 'dat93_q', ctx, { sessionId: 'tab-b' })));
  assert.deepEqual(unwrap(await call(ana(), (s, i) => collab.presence(s, i, 'query', 'dat93_q', ctx))).items.filter(p => p.subjectId === 'bob').map(p => p.sessionId ?? ''), ['', 'tab-b']);
  await w.runs.testDb.admin.query("DELETE FROM transformacao.resource_presence WHERE session_id='tab-b'");
  // aging the ana beat (table is the application role; direct adjustment as test administrator)
  await w.runs.testDb.admin.query("UPDATE transformacao.resource_presence SET last_seen_at = clock_timestamp() - interval '46 seconds' WHERE subject_id='ana'");
  assert.deepEqual(unwrap(await call(bob(), (s, i) => collab.presence(s, i, 'query', 'dat93_q', ctx))).items.map(p => p.subjectId), ['bob']);
  // notebook presence is separate from the query
  assert.equal(unwrap(await call(bob(), (s, i) => collab.presence(s, i, 'notebook', 'dat93_nb', ctx))).items.length, 0);
});

test('query history and restore: new version with old content, If-Match and 409', async () => {
  const v1 = unwrap(await call(ana(), (s, i) => w.queries.get(s, i, 'dat93_q', null, ctx)));
  assert.equal(v1.revision, 1);
  const v2 = unwrap(await call(ana(), (s, i) => w.queries.saveVersion(s, i, 'dat93_q', queryBody('SELECT 2 AS b'), 1, 'dat93-v2', ctx)));
  assert.equal(v2.revision, 2);
  const page = unwrap(await call(bob(), (s, i) => w.queries.listVersions(s, i, 'dat93_q', { limit: 1 }, ctx)));
  assert.ok(isValid('QueryVersionPage', page));
  assert.deepEqual(page.items.map(v => v.revision), [2]); assert.ok(page.nextCursor);
  const rest = unwrap(await call(bob(), (s, i) => w.queries.listVersions(s, i, 'dat93_q', { limit: 1, cursor: page.nextCursor! }, ctx)));
  assert.deepEqual(rest.items.map(v => v.revision), [1]); assert.equal(rest.nextCursor, null);
  assert.deepEqual(await refused(call(outsider(), (s, i) => w.queries.listVersions(s, i, 'dat93_q', {}, ctx))), [404, 'not_found']);
  // Old If-Match: 409 and nothing changes
  assert.deepEqual(await refused(call(ana(), (s, i) => w.queries.restoreVersion(s, i, 'dat93_q', '1', 1, 'dat93-r-old', ctx))), [409, 'revision_conflict']);
  const restored: SavedQuery = unwrap(await call(ana(), (s, i) => w.queries.restoreVersion(s, i, 'dat93_q', '1', 2, 'dat93-r1', ctx)));
  assert.equal(restored.revision, 3); assert.equal(restored.sql, v1.sql);
  const old = unwrap(await call(ana(), (s, i) => w.queries.get(s, i, 'dat93_q', '2', ctx)));
  assert.equal(old.sql, 'SELECT 2 AS b', 'version 2 remains intact');
  // repeat the same key returns the same version without creating 4
  const again: SavedQuery = unwrap(await call(ana(), (s, i) => w.queries.restoreVersion(s, i, 'dat93_q', '1', 2, 'dat93-r1', ctx)));
  assert.equal(again.revision, 3);
  assert.deepEqual(await refused(call(ana(), (s, i) => w.queries.restoreVersion(s, i, 'dat93_q', '9', 3, 'dat93-r9', ctx))), [404, 'not_found']);
});
