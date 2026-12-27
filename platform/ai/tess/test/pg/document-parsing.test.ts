import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, hidden, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import pg from 'pg';
import { createDocumentParsingService, processDocumentParsing, scanDocumentParsingTenants, documentMime } from '../../src/index.ts';
import type { ParseOutcome } from '../../src/index.ts';
import { A, B, WS1, buildWorld } from '../../../../api/test/pg/world.ts';

const identity = (subjectId = 'ana'): ResolvedIdentity => ({ principal: { tenantId: A, workspaceId: WS1, subjectId, subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3600000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
const destination = { catalog: 'workspace', schema: 'default', table: 'parsed', mode: 'create' as const };

test('document parsing: signature detection', () => {
  assert.equal(documentMime('a.pdf', Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(documentMime('a.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(documentMime('a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(documentMime('a.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04])), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(documentMime('a.zip', Buffer.from([0x50, 0x4b, 0x03, 0x04])), null);
  assert.equal(documentMime('a.pdf', Buffer.from('plain text')), null);
});

test('document parsing: job lifecycle, per-file failures, owner-only access and RLS', async () => {
  const w = await buildWorld();
  try {
    const ana = identity(), bia = identity('bia'), ctx = { requestId: 'parse-test' };
    let readable = true;
    const service = createDocumentParsingService({ cursorKey: Buffer.alloc(32, 1), async canRead() { return readable; } });
    const body = { volume: 'volume-1', paths: ['ok.pdf', 'broken.docx', 'notes.txt', 'gone.png', 'ocr.png'], destination, mode: 'auto', language: 'pt' };
    const create = (key: string, value: unknown = body, who = ana) => w.app.withTenant(A, s => service.create(s, who, value, key, ctx));

    // Contract and path validation happen before anything is stored.
    await assert.rejects(create('bad-1', { ...body, paths: ['../escape.pdf'] }), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(create('bad-2', { ...body, paths: ['a.pdf', 'a.pdf'] }), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(create('bad-3', { ...body, destination: { ...destination, table: 'Bad Name' } }), (e: unknown) => e instanceof Refusal && e.status === 400);
    const job = unwrap(await create('key-1'));
    assert.equal(job.state, 'queued');
    assert.equal(unwrap(await create('key-1')).id, job.id);
    readable = false;
    assert(await create('key-2') instanceof Denied);
    readable = true;
    assert(await w.app.withTenant(A, s => service.create(s, { ...ana, delegate: { subjectId: 'svc', groups: [] } }, body, 'key-3', ctx)) instanceof Denied);

    const rows: string[] = [];
    const files: Record<string, Buffer | null> = { 'ok.pdf': Buffer.from('%PDF-1.7 fictional'), 'broken.docx': Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2]), 'notes.txt': Buffer.from('plain'), 'ocr.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'gone.png': null };
    let seen: string[] = [];
    const parse = async (input: { bytes: Uint8Array; mimeType: string }): Promise<ParseOutcome> => {
      seen.push(input.mimeType);
      if (input.mimeType === 'application/pdf') return { ok: true, elements: [{ index: 0, page: 1, type: 'page_text', text: 'Hello', markdown: 'Hello', method: 'embedded' }, { index: 1, page: 2, type: 'page_text', text: 'World', markdown: 'World', method: 'embedded' }], extractorVersion: 'docparse-v1/x' };
      if (input.mimeType === 'image/png') return { ok: false, error: 'ocr_unavailable' };
      return { ok: false, error: 'unsupported' };
    };
    const ports = {
      async read(_s: unknown, _i: unknown, _v: string, path: string) { const f = files[path]; if (f === null) return hidden(); return { bytes: f as Uint8Array }; },
      parse,
      async publish(_s: unknown, _i: unknown, input: { jobId: string; destination: unknown; jsonl: Buffer }) { rows.push(...input.jsonl.toString().trim().split('\n')); return { connectorId: 'connector-1', importId: 'import-1' }; },
    };
    const options = { db: w.app, tenantId: A, subject: 'worker', identityFor: async () => ana, ...ports };
    const scanner = new pg.Pool({ connectionString: w.testDb.systemUrl, max: 1 });
    try {
      assert.deepEqual(await scanDocumentParsingTenants((sql, values) => scanner.query(sql, values)), [A]);
      await assert.rejects(scanner.query('SELECT paths FROM tess.document_parse_jobs'));
    } finally { await scanner.end(); }

    assert.equal(await processDocumentParsing(options as never), 'succeeded');
    assert.equal(await processDocumentParsing(options as never), 'idle');
    assert.deepEqual(seen.sort(), ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/png']);
    const done = unwrap(await w.app.withTenant(A, s => service.get(s, ana, job.id, ctx)));
    assert.equal(done.state, 'succeeded');
    assert.deepEqual(done.files.map(f => [f.path, f.state, f.elements, f.error]), [['ok.pdf', 'parsed', 2, null], ['broken.docx', 'failed', 0, 'unsupported'], ['notes.txt', 'failed', 0, 'unsupported'], ['gone.png', 'failed', 0, 'denied'], ['ocr.png', 'failed', 0, 'ocr_unavailable']]);
    assert.equal(done.rows, 6);
    assert.equal(done.connectorId, 'connector-1');
    assert.equal(done.importId, 'import-1');
    const parsed = rows.map(r => JSON.parse(r));
    assert.deepEqual(parsed.slice(0, 2).map(r => [r.path, r.page, r.element_index, r.element_type, r.content, r.error]), [['ok.pdf', 1, 0, 'page_text', 'Hello', null], ['ok.pdf', 2, 1, 'page_text', 'World', null]]);
    assert.match(parsed.find(r => r.path === 'ocr.png').error, /^ocr_unavailable: OCR not available in this installation$/);
    assert.match(parsed.find(r => r.path === 'broken.docx').error, /^unsupported:/);

    // Another person never sees the job; another tenant has no rows at all.
    assert(await w.app.withTenant(A, s => service.get(s, bia, job.id, ctx)) instanceof Denied);
    assert.equal((await w.app.withTenant(A, s => service.list(s, bia, {}, ctx)) as { items: unknown[] }).items.length, 0);
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT 1 FROM tess.document_parse_jobs'))).rowCount, 0);

    // A destination the ingestion refuses is a clear, final failure; a crash in the runtime is retried then fails.
    const second = unwrap(await create('key-4'));
    assert.equal(await processDocumentParsing({ ...options, publish: async () => { throw new Refusal(409, 'conflict'); } } as never), 'failed');
    const refused = unwrap(await w.app.withTenant(A, s => service.get(s, ana, second.id, ctx)));
    assert.deepEqual([refused.state, refused.error], ['failed', 'destination_unavailable']);
    const third = unwrap(await create('key-5'));
    assert.equal(await processDocumentParsing({ ...options, publish: async () => hidden() } as never), 'failed');
    assert.equal(unwrap(await w.app.withTenant(A, s => service.get(s, ana, third.id, ctx))).error, 'denied');

    const page = unwrap(await w.app.withTenant(A, s => service.list(s, ana, { limit: 1 }, ctx)));
    assert.equal(page.items.length, 1);
    assert(page.nextCursor);
    const next = unwrap(await w.app.withTenant(A, s => service.list(s, ana, { limit: 1, cursor: page.nextCursor! }, ctx)));
    assert.notEqual(next.items[0]?.id, page.items[0]?.id);
    await assert.rejects(w.app.withTenant(A, s => service.list(s, bia, { limit: 1, cursor: page.nextCursor! }, ctx)));

    // The API route is authenticated.
    assert.equal((await w.fastify.inject({ method: 'GET', url: '/v1/document-parsing-jobs' })).statusCode, 401);
  } finally { await w.close(); }
});
