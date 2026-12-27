// DAT-264 (CAT-26): external volume files in external location buffer. Real PostgreSQL (RLS), safe, policy, dispatcher and the real S3 function
// (connectors/object-storage/ingest.py) in a local Python against a fake S3 server in this test, which confers the SigV4 signature of each
// request (there is no MinIO here). The gateway tunnel is exchanged for direct link (support/object-storage-world.ts); the gateway capacity and
// authorization are conferred on each execution, including tampered with. Refusal: no permission, no way out of volume, another tenant, someone else.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildWorld, A, B, WS, identityOf } from '../../../runs/test/pg/world.ts';
import { adminContext, manifestFor, refOf, poolCeiling } from '../../../runs/src/testing.ts';
import { createWorkScanner, registerArtifact, registerEngine, registerComputePool } from '../../../runs/src/index.ts';
import { createSecrets, keyEntryOf } from '../../../secrets/src/index.ts';
import { createCatalogService, unwrap, Denied } from '../../../catalog/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { createVolumesService } from '../../../volumes/src/index.ts';
import type { S3Client } from '../../../storage/src/index.ts';
import { StorageGateway } from '../../../storage/src/index.ts';
import type { ExternalVolumeOperation } from '../../../contracts-ts/src/index.ts';
import { Refusal } from '../../../contracts-ts/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDatabaseSandboxPreparation, createDatabaseCapabilityAuthorization } from '../../../../workers/dispatcher/src/database.ts';
import { loadProfiles } from '../../../../workers/dispatcher/src/profiles.ts';
import { createExternalVolumeFiles, EXTERNAL_VOLUME_MAX_WRITE } from '../../src/external-volume-files.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';
import { functionSandbox } from '../support/object-storage-world.ts';

const python = process.env.DATACUBE_PYTHON ?? 'python3';
const skip = spawnSync(python, ['-c', 'import ssl, http.client'], { stdio: 'ignore' }).status === 0 ? false : 'precisa de um Python 3 (DATACUBE_PYTHON)';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), key = randomBytes(32), clock = { current: new Date() };
const policyKey = randomBytes(32), policy = { versionKey: policyKey, now: () => clock.current };
const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] }, now: () => clock.current });
const admin = identityOf(A, 'admin', { groups: ['admins'] }), ana = identityOf(A, 'ana', { groups: [] }), bia = identityOf(A, 'bia', { groups: [] }), stranger = identityOf(A, 'stranger', { groups: [] }), cris = identityOf(A, 'cris', { groups: [] });
const ctx = { requestId: 'r3a-external-volume' };
const ACCESS = 'AKIAFAKEVOLUME0000', SECRET = 'segredo-de-teste-do-s3-falso', REGION = 'us-east-1', BUCKET = 'ext-bucket';
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

/** Fake S3 (path-style) that confers the AWS SigV4 signature of each order and saves the objects in memory. */
function fakeS3() {
  const objects = new Map<string, Buffer>(), stats = { verified: 0, rejected: 0, methods: [] as string[] };
  const encode = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const hmac = (k: Buffer | string, v: string) => createHmac('sha256', k).update(v).digest();
  const xml = (code: string) => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code></Error>`;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks), raw = req.url!, [rawPath, rawQuery = ''] = raw.split('?') as [string, string?];
    const send = (status: number, text: string | Buffer = '', headers: Record<string, string> = {}) => { res.writeHead(status, headers); res.end(text); };
    const auth = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(String(req.headers.authorization ?? ''));
    const signed = auth?.[4]!.split(';') ?? [];
    if (!auth || auth[1] !== ACCESS || auth[3] !== REGION || !['host', 'x-amz-content-sha256', 'x-amz-date'].every(h => signed.includes(h))) { stats.rejected++; return send(403, xml('InvalidAccessKeyId')); }
    if (req.headers['x-amz-content-sha256'] !== sha(body)) { stats.rejected++; return send(400, xml('XAmzContentSHA256Mismatch')); }
    const query = [...new URLSearchParams(rawQuery)].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');
    const canonical = [req.method, rawPath, query, signed.map(h => `${h}:${String(req.headers[h]).trim()}`).join('\n') + '\n', auth[4], req.headers['x-amz-content-sha256']].join('\n');
    const toSign = ['AWS4-HMAC-SHA256', String(req.headers['x-amz-date']), `${auth[2]}/${REGION}/s3/aws4_request`, sha(canonical)].join('\n');
    let k: Buffer = hmac('AWS4' + SECRET, auth[2]!);
    for (const part of [REGION, 's3', 'aws4_request']) k = hmac(k, part);
    if (hmac(k, toSign).toString('hex') !== auth[5]) { stats.rejected++; return send(403, xml('SignatureDoesNotMatch')); }
    stats.verified++; stats.methods.push(req.method!);
    const [, bucket, ...rest] = rawPath.split('/'), objectKey = decodeURIComponent(rest.join('/'));
    if (bucket !== BUCKET) return send(404, xml('NoSuchBucket'));
    const params = new URLSearchParams(rawQuery);
    if (req.method === 'GET' && params.get('list-type') === '2') {
      const prefix = params.get('prefix') ?? '', delimiter = params.get('delimiter');
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort(), folders = new Set<string>(), files: string[] = [];
      for (const key of keys) { const tail = key.slice(prefix.length), cut = delimiter ? tail.indexOf(delimiter) : -1; if (cut >= 0) folders.add(prefix + tail.slice(0, cut + 1)); else files.push(key); }
      return send(200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${BUCKET}</Name><Prefix>${prefix}</Prefix><IsTruncated>false</IsTruncated>${files.map(f => `<Contents><Key>${f}</Key><Size>${objects.get(f)!.length}</Size><LastModified>2026-11-02T10:00:00.000Z</LastModified><ETag>"${sha(objects.get(f)!).slice(0, 32)}"</ETag></Contents>`).join('')}${[...folders].map(f => `<CommonPrefixes><Prefix>${f}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'GET') {
      const found = objects.get(objectKey);
      if (!found) return send(404, xml('NoSuchKey'));
      if (req.headers.range === 'bytes=0-0') return found.length ? send(206, found.subarray(0, 1), { 'content-range': `bytes 0-0/${found.length}` }) : send(416, xml('InvalidRange'));
      return send(200, found, { 'content-length': String(found.length) });
    }
    if (req.method === 'PUT') { objects.set(objectKey, body); return send(200, '', { etag: `"${sha(body).slice(0, 32)}"` }); }
    if (req.method === 'DELETE') { objects.delete(objectKey); return send(204); }
    return send(405, xml('MethodNotAllowed'));
  });
  return { objects, stats, server, async listen() { await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); return (server.address() as AddressInfo).port; } };
}

let backend: Awaited<ReturnType<typeof fakeBackend>>, world: Awaited<ReturnType<typeof buildWorld>>, scanner: ReturnType<typeof createWorkScanner>, files: ReturnType<typeof createExternalVolumeFiles>, dispatcher: ReturnType<typeof createDispatcher>;
const s3 = fakeS3(), capabilityChecks: Array<{ ok: boolean; tampered: boolean[] }> = [];
let volumeId = '', badVolumeId = '', noServerVolumeId = '', managedId = '';
const call = <T>(fn: (s: Parameters<Parameters<typeof world.app.withTenant>[1]>[0]) => Promise<T>, tenant = A) => world.app.withTenant(tenant, fn);
const run = async () => { await dispatcher.tick(); await dispatcher.idle(); };
const submit = (who: typeof ana, body: unknown, k: string, id = volumeId, tenant = A) => call(s => files.submit(s, who, id, body, k, ctx), tenant);
const queue = async (who: typeof ana, body: unknown, k: string, id = volumeId) => unwrap(await submit(who, body, k, id));
const status = async (op: ExternalVolumeOperation, who = ana) => unwrap(await call(s => files.get(s, who, volumeId === op.volume.id ? volumeId : op.volume.id, op.ref.id, ctx)));
const refusal = async (p: Promise<unknown>) => { try { await p; } catch (error) { if (error instanceof Refusal) return error; throw error; } return null; };
const settle = async <T extends ExternalVolumeOperation[]>(ops: [...T], who = ana) => { for (let n = 0; n < ops.length + 2; n++) await run(); return await Promise.all(ops.map(op => status(op, who))) as { [K in keyof T]: ExternalVolumeOperation }; };

before(async () => {
  if (skip) return;
  const port = await s3.listen();
  backend = await fakeBackend();
  const gateway = new StorageGateway({ s3: backend.s3, polaris: backend.polaris });
  const catalog = createCatalogService({ cursorKey: key, policy, now: () => clock.current });
  world = await buildWorld({ clock, policyKey, secrets });
  files = createExternalVolumeFiles({ runs: world.runs, policy, now: () => clock.current, enabled: true, gateway });
  // The S3 from inside the installation is never called by the external volume.
  const volumes = createVolumesService({ catalog, policy, s3: new Proxy({}, { get: () => () => { throw new Error('armazenamento interno chamado'); } }) as unknown as S3Client });
  const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
  for (const tenant of [A, B]) await world.app.withTenant(tenant, async s => {
    const seed = adminContext(tenant, WS);
    for (const who of ['admin', 'ana', 'bia', 'stranger', 'cris']) await grantMembership(s, seed, { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: who === 'admin' ? ['admins'] : [] });
    await registerEngine(s, seed, WS, adapter.engine);
    await registerComputePool(s, seed, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 20, budget: poolCeiling });
    await registerArtifact(s, seed, { manifest: manifestFor(refOf(tenant, WS, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
    for (const kind of ['catalog', 'schema']) await publishPolicy(s, seed, { policyId: `xv-admin-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind }, operations: ['create', 'read', 'write', 'create_volume'] });
    for (const who of ['ana', 'bia', 'cris']) for (const kind of ['catalog', 'schema']) await publishPolicy(s, seed, { policyId: `xv-${who}-${kind}`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['read'] });
    // The pool is the person's, as in every execution: ana and bia use the pool; cris reads the volume, but has no pool.
    for (const who of ['ana', 'bia']) await publishPolicy(s, seed, { policyId: `xv-${who}-pool`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind: 'compute_pool' }, operations: ['read', 'execute'] });
  });
  await call(async s => {
    const seed = adminContext(A, WS);
    unwrap(await catalog.createCatalog(s, admin, { name: 'ext' }, 'xv-catalog', ctx));
    unwrap(await catalog.createSchema(s, admin, 'ext', { name: 'raw' }, 'xv-schema', ctx));
    // Three metastore credentials: the right one (with the S3 server of this test), one with the wrong key and one without S3 server.
    for (const [id, value, server] of [['cred-ok', SECRET, true], ['cred-bad', 'chave-errada', true], ['cred-none', SECRET, false]] as const) {
      const secret = await secrets.put(s, { actor: seed.actor, requestId: 'xv' }, { workspaceId: WS, id: `storage-credential-${id}`, revision: '1', value });
      await s.query(`INSERT INTO dados.storage_credentials(tenant_id,workspace_id,credential_id,name,purpose,credential_type,access_key_id,secret_ref,owner_subject_id,owner_kind,created_by,endpoint,region,path_style)
        VALUES($1,$2,$3,$4,'storage','access_key',$5,$6::jsonb,'admin','human','admin',$7,$8,true)`, [A, WS, id, id.replace('-', '_'), ACCESS, JSON.stringify(secret), server ? `http://127.0.0.1:${port}` : null, server ? REGION : null]);
    }
    for (const [id, url, credential] of [['loc-ok', `s3://${BUCKET}/landing`, 'cred-ok'], ['loc-bad', `s3://${BUCKET}/bad`, 'cred-bad'], ['loc-none', `s3://${BUCKET}/none`, 'cred-none']] as const) {
      await s.query("INSERT INTO dados.external_locations(tenant_id,workspace_id,location_id,name,url,credential_id,owner_subject_id,owner_kind,created_by) VALUES($1,$2,$3,$4,$5,$6,'admin','human','admin')", [A, WS, id, id.replace('-', '_'), url, credential]);
      await publishPolicy(s, seed, { policyId: `xv-admin-${id}`, workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'external-location', id }, operations: ['read', 'use'] });
    }
    const create = async (name: string, storageLocation?: string) => unwrap(await volumes.create(s, admin, 'ext', 'raw', storageLocation ? { name, volumeType: 'EXTERNAL', storageLocation } : { name }, { ...ctx, key: `xv-${name}` })).ref.id;
    volumeId = await create('files', `s3://${BUCKET}/landing/files`);
    badVolumeId = await create('bad_files', `s3://${BUCKET}/bad/files`);
    noServerVolumeId = await create('no_server', `s3://${BUCKET}/none/files`);
    managedId = await create('managed');
    // ana: READ VOLUME and WRITE VOLUME; bia: only READ VOLUME; stranger: nothing.
    for (const id of [volumeId, badVolumeId, noServerVolumeId, managedId]) await publishPolicy(s, seed, { policyId: `xv-ana-${id}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'volume', id }, operations: ['read', 'write'] });
    for (const who of ['bia', 'cris']) await publishPolicy(s, seed, { policyId: `xv-${who}-files`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind: 'volume', id: volumeId }, operations: ['read'] });
  });
  s3.objects.set('landing/files/orders.csv', Buffer.from('id,region\n1,sul\n2,norte\n'));
  s3.objects.set('landing/files/dir/notes.txt', Buffer.from('primeira linha\n'));
  s3.objects.set('landing/files/empty.bin', Buffer.alloc(0));
  s3.objects.set('landing/other/secret.csv', Buffer.from('fora do volume\n'));
  s3.objects.set('landing/files-old/x.csv', Buffer.from('prefixo vizinho\n'));
  scanner = createWorkScanner({ connectionString: world.testDb.systemUrl });
  const opts = { db: world.app, policy, capabilityKey: key, destinations: [], subject: 'svc-dispatcher', now: () => clock.current }, authorization = createDatabaseCapabilityAuthorization(opts);
  const inner = functionSandbox(python);
  const sandbox = async (args: any) => {
    const cap = verifyDatabaseCapability(key, args.job.secrets.__database_egress as string, clock.current.getTime());
    assert.ok(cap && cap.kind === 'object-storage');
    // The gateway gives live; any variation (other server, port, TLS, tenant, volume) is refused.
    const ok = await authorization(cap);
    const tampered = await Promise.all([{ host: 'evil.example.com' }, { port: cap.port + 1 }, { tls: !cap.tls }, { tenantId: B }, { connectionId: cap.connectionId === volumeId ? badVolumeId : volumeId }].map(patch => authorization({ ...cap, ...patch })));
    capabilityChecks.push({ ok, tampered });
    return inner(args);
  };
  dispatcher = createDispatcher({ log: () => {}, db: world.app, runs: world.runs, scanner, secrets, profiles: loadProfiles(root, { database: true, libs: 'trust' }), actor: { subjectId: 'svc-dispatcher', workerId: 'r3a-external-volume' }, maxParallel: 1, now: () => clock.current, prepareSandbox: createDatabaseSandboxPreparation(opts), outputs: createOutputPreparer({ gateway, stage: backend.stage }), results: { accept: (scope, spec, value) => world.app.withTenant(scope.tenantId, s => files.acceptResult(s, scope.workspaceId, scope.runId, scope.attemptId, spec, value).then(() => undefined)) }, sandbox: sandbox as never });
});
after(async () => { await scanner?.close(); await world?.close(); await backend?.close(); s3.server.close(); });

test('external volume: list, download, send and delete in the location buffer, by S3 function with SigV4, only within the volume', { skip, timeout: 180000 }, async () => {
  const root = await queue(ana, { kind: 'list' }, 'xv-list-root'), dir = await queue(ana, { kind: 'list', path: 'dir' }, 'xv-list-dir');
  const read = await queue(ana, { kind: 'read', path: 'orders.csv' }, 'xv-read'), empty = await queue(ana, { kind: 'read', path: 'empty.bin' }, 'xv-read-empty');
  const content = Buffer.from('{"id":3,"region":"leste"}\n'), write = await queue(ana, { kind: 'write', path: 'dir/new.json', content: content.toString('base64'), sha256: sha(content) }, 'xv-write');
  assert.equal(root.state, 'queued');
  const [r, d, rd, em, wr] = await settle([root, dir, read, empty, write]);
  assert.deepEqual([r, d, rd, em, wr].map(o => [o.state, o.outcome]), Array(5).fill(['succeeded', 'ok']), JSON.stringify((await world.testDb.admin.query('SELECT r.state, r.failure, r.receipt, o.report FROM dados.external_volume_operations o JOIN fundacao.runs r ON r.tenant_id=o.tenant_id AND r.run_id=o.run_id WHERE o.operation_id=$1', [root.ref.id])).rows));
  // Only what is in the path of volume, relative to it: no landing/other or neighboring prefix files-old.
  assert.deepEqual(r.listing, { path: '', folders: ['dir'], files: [{ path: 'empty.bin', name: 'empty.bin', size: 0, lastModified: '2026-11-02T10:00:00.000Z' }, { path: 'orders.csv', name: 'orders.csv', size: 24, lastModified: '2026-11-02T10:00:00.000Z' }], nextToken: null });
  // The queue is not ordered between orders of the same instant: sending to dir/ may have run before dir listing.
  assert.ok(d.listing!.files.some(f => f.path === 'dir/notes.txt') && d.listing!.files.every(f => ['dir/notes.txt', 'dir/new.json'].includes(f.path)), JSON.stringify(d.listing));
  assert.deepEqual(rd.file, { path: 'orders.csv', size: 24, sha256: sha('id,region\n1,sul\n2,norte\n') });
  const got = unwrap(await call(s => files.content(s, ana, volumeId, read.ref.id, ctx)));
  assert.equal(got.bytes.toString('utf8'), 'id,region\n1,sul\n2,norte\n');
  assert.ok(await call(s => files.content(s, ana, volumeId, read.ref.id, ctx)) instanceof Denied, 'downloaded file exits once');
  assert.equal(unwrap(await call(s => files.content(s, ana, volumeId, empty.ref.id, ctx))).bytes.length, 0);
  assert.deepEqual(s3.objects.get('landing/files/dir/new.json'), content, 'upload saves the exact bytes on the volume path');
  assert.deepEqual(wr.file, { path: 'dir/new.json', size: content.length, sha256: sha(content) });

  const gone = await queue(ana, { kind: 'delete', path: 'orders.csv' }, 'xv-delete'), missing = await queue(ana, { kind: 'delete', path: 'nada.csv' }, 'xv-delete-missing');
  const [g, m] = await settle([gone, missing]);
  assert.deepEqual([[g.state, g.outcome], [m.state, m.outcome]], [['succeeded', 'ok'], ['failed', 'not_found']]);
  assert.equal(s3.objects.has('landing/files/orders.csv'), false);
  assert.ok(s3.objects.has('landing/other/secret.csv') && s3.objects.has('landing/files-old/x.csv'), 'Nothing out of volume was touched');

  // SigV4 checked on each request (GET, PUT and DELETE); none refused on the right path. The wrong key turns access_denied.
  // 8 = two lists, two readings, one PUT, the probe and the DELETE of the delete and the erase probe that can't find the file.
  assert.ok(s3.stats.verified === 8 && ['GET', 'PUT', 'DELETE'].every(m => s3.stats.methods.includes(m)), JSON.stringify(s3.stats));
  assert.equal(s3.stats.rejected, 0);
  const wrongKey = await queue(ana, { kind: 'list' }, 'xv-list-bad', badVolumeId);
  const [wk] = await settle([wrongKey]);
  assert.deepEqual([wk.state, wk.outcome], ['failed', 'access_denied']);
  assert.equal(s3.stats.rejected, 1);
  // The capacity was only used for the server of the credentials and for this volume.
  assert.ok(capabilityChecks.length >= 8);
  for (const c of capabilityChecks) assert.deepEqual([c.ok, ...c.tampered], [true, false, false, false, false, false]);
  // The secret never appears in operation, execution, audit or idempotence.
  for (const table of ['dados.external_volume_operations', 'fundacao.runs', 'fundacao.audit', 'fundacao.idempotency'])
    assert.equal((await world.testDb.admin.query(`SELECT 1 FROM ${table} t WHERE to_jsonb(t)::text LIKE $1`, [`%${SECRET}%`])).rowCount, 0, table);
});

// R4D (CAT-26): Create directory saves the folder to the buffer (the marker: empty object finished in /) and Delete deletes only the empty folder,
// such as Create directory and the Reference Folder Delete (and the PUT/DELETE directory of the API Files). Same way: machine isolated, gateway, safe.
test('external volume: create and delete folder in the buffer, empty folder only, WRITE VOLUME', { skip, timeout: 180000 }, async () => {
  const verified = s3.stats.verified;
  const made = await queue(ana, { kind: 'create_directory', path: 'novos' }, 'xv-mkdir'), nested = await queue(ana, { kind: 'create_directory', path: 'dir/sub' }, 'xv-mkdir-nested');
  const clash = await queue(ana, { kind: 'create_directory', path: 'empty.bin' }, 'xv-mkdir-clash');
  const [m, n, c] = await settle([made, nested, clash]);
  assert.deepEqual([[m.state, m.outcome, m.kind, m.path], [n.state, n.outcome], [c.state, c.outcome]], [['succeeded', 'ok', 'create_directory', 'novos'], ['succeeded', 'ok'], ['failed', 'already_exists']]);
  assert.deepEqual([s3.objects.get('landing/files/novos/'), s3.objects.get('landing/files/dir/sub/')], [Buffer.alloc(0), Buffer.alloc(0)], 'folder is saved to the (empty marker)');
  assert.equal(s3.objects.has('landing/files/empty.bin/'), false, 'existing file name does not turn folder');
  // The new folder appears in the volume listing and is empty inside (the bookmark is not file).
  const [root, inside] = await settle([await queue(ana, { kind: 'list' }, 'xv-mkdir-list'), await queue(ana, { kind: 'list', path: 'novos' }, 'xv-mkdir-list-in')]);
  assert.ok(root.listing!.folders.includes('novos') && root.listing!.folders.includes('dir'), JSON.stringify(root.listing));
  assert.deepEqual([inside.state, inside.listing!.folders, inside.listing!.files], ['succeeded', [], []]);
  // Again in the same folder: idempotent, such as the reference directory PUT.
  const [again] = await settle([await queue(ana, { kind: 'create_directory', path: 'novos' }, 'xv-mkdir-again')]);
  assert.deepEqual([again.state, again.outcome], ['succeeded', 'ok']);
  // Delete: folder with file or subfolder is not_empty (nothing goes missing); empty outputs; nonexistent is not_found.
  const full = await queue(ana, { kind: 'delete_directory', path: 'dir' }, 'xv-rmdir-full'), empty = await queue(ana, { kind: 'delete_directory', path: 'novos' }, 'xv-rmdir');
  const none = await queue(ana, { kind: 'delete_directory', path: 'nada' }, 'xv-rmdir-none');
  const [f, e, x] = await settle([full, empty, none]);
  assert.deepEqual([[f.state, f.outcome], [e.state, e.outcome], [x.state, x.outcome]], [['failed', 'not_empty'], ['succeeded', 'ok'], ['failed', 'not_found']]);
  assert.equal(s3.objects.has('landing/files/novos/'), false);
  assert.ok(s3.objects.has('landing/files/dir/sub/') && s3.objects.has('landing/files/dir/notes.txt'), 'the folder with contents is whole');
  const [sub] = await settle([await queue(ana, { kind: 'delete_directory', path: 'dir/sub' }, 'xv-rmdir-sub')]);
  assert.deepEqual([sub.state, sub.outcome], ['succeeded', 'ok']);
  assert.ok(s3.stats.verified > verified && s3.stats.rejected === 1, JSON.stringify(s3.stats));
  // Folder changes the bucket: asks WRITE VOLUME (bia reads only: 403; stranger does not see the volume: 404) and the path stays within the volume.
  for (const kind of ['create_directory', 'delete_directory']) {
    const denied = await submit(bia, { kind, path: 'da-bia' }, `xv-bia-${kind}`);
    assert.ok(denied instanceof Denied && denied.refusal.status === 403, kind);
    const hiddenOne = await submit(stranger, { kind, path: 'do-stranger' }, `xv-stranger-${kind}`);
    assert.ok(hiddenOne instanceof Denied && hiddenOne.refusal.status === 404, kind);
    for (const path of ['../other', '/landing/other', 'dir/', ''])
      assert.equal((await refusal(submit(ana, { kind, path }, `xv-${kind}-path-${path}`)))?.status, 400, `${kind} ${path}`);
  }
  assert.equal(s3.objects.has('landing/files/da-bia/'), false);
  // The audit records the creation and removal of the folder.
  const audited = (await world.testDb.admin.query("SELECT operation FROM fundacao.audit WHERE operation LIKE 'external-volume.directory.%' ORDER BY operation")).rows.map(r => r.operation);
  assert.ok(audited.includes('external-volume.directory.create') && audited.includes('external-volume.directory.delete'), JSON.stringify(audited));
});

test('external volume: refusals (permit, out-of-volume path, other person, other tenant, managed, serverless credentials) and revocation on gateway', { skip, timeout: 180000 }, async () => {
  // bia has READ VOLUME: list; send and delete ask WRITE VOLUME (403). Stranger does not see the volume (404).
  const biaList = await queue(bia, { kind: 'list' }, 'xv-bia-list');
  assert.equal(biaList.kind, 'list');
  const bytes = Buffer.from('x');
  for (const body of [{ kind: 'write', path: 'b.txt', content: bytes.toString('base64'), sha256: sha(bytes) }, { kind: 'delete', path: 'dir/notes.txt' }]) {
    const denied = await submit(bia, body, `xv-bia-${body.kind}`);
    assert.ok(denied instanceof Denied && denied.refusal.status === 403, body.kind);
  }
  // cris reads the volume, but without pool execution is not allowed (nothing is in line or table).
  assert.equal((await refusal(submit(cris, { kind: 'list' }, 'xv-cris-list')))?.status, 404);
  assert.equal((await world.testDb.admin.query("SELECT 1 FROM dados.external_volume_operations WHERE principal->>'subjectId'='cris'")).rowCount, 0);
  for (const body of [{ kind: 'list' }, { kind: 'read', path: 'dir/notes.txt' }]) {
    const denied = await submit(stranger, body, `xv-stranger-${body.kind}`);
    assert.ok(denied instanceof Denied && denied.refusal.status === 404, body.kind);
  }
  // The operation is from the person who asked: bia does not see the ana or the contents.
  const anaRead = await queue(ana, { kind: 'read', path: 'dir/notes.txt' }, 'xv-ana-read-2');
  assert.ok(await call(s => files.get(s, bia, volumeId, anaRead.ref.id, ctx)) instanceof Denied);
  assert.ok(await call(s => files.content(s, bia, volumeId, anaRead.ref.id, ctx)) instanceof Denied);
  // Path outside the volume: absolute, with .., with %, with bar at end or empty.
  for (const path of ['../other/secret.csv', '/landing/other/secret.csv', 'dir/../../other/secret.csv', 'dir/%2e%2e/x', 'dir/', ''])
    assert.equal((await refusal(submit(ana, { kind: 'read', path }, `xv-path-${path}`)))?.status, 400, path);
  // I send adulterated (a summary that does not match) and too large.
  assert.equal((await refusal(submit(ana, { kind: 'write', path: 'a.txt', content: bytes.toString('base64'), sha256: sha('outro') }, 'xv-bad-sha')))?.status, 400);
  const big = Buffer.alloc(EXTERNAL_VOLUME_MAX_WRITE + 1, 1), huge = Buffer.alloc(EXTERNAL_VOLUME_MAX_WRITE + 4, 1);
  assert.deepEqual(await refusal(submit(ana, { kind: 'write', path: 'big.bin', content: big.toString('base64'), sha256: sha(big) }, 'xv-big')).then(r => [r?.status, r?.code]), [422, 'quota_exceeded']);
  assert.equal((await refusal(submit(ana, { kind: 'write', path: 'big.bin', content: huge.toString('base64'), sha256: sha(huge) }, 'xv-huge')))?.status, 400);
  // Another tenant: the same person and the same volume id do not exist there.
  const otherTenant = await submit(identityOf(B, 'ana', { groups: [] }), { kind: 'list' }, 'xv-tenant-b', volumeId, B);
  assert.ok(otherTenant instanceof Denied && otherTenant.refusal.status === 404);
  assert.equal((await world.app.withTenant(B, s => s.query('SELECT 1 FROM dados.external_volume_operations'))).rowCount, 0);
  // Managed volume uses the usual file routes; S3 server-free credentials responds 422.
  assert.equal((await refusal(submit(ana, { kind: 'list' }, 'xv-managed', managedId)))?.status, 422);
  assert.deepEqual([(await refusal(submit(ana, { kind: 'list' }, 'xv-no-server', noServerVolumeId)))?.status, (await refusal(submit(ana, { kind: 'list' }, 'xv-no-server-2', noServerVolumeId)))?.details?.[0]?.field], [422, 'credential']);
  // Repeal after asking: the shipment was in line and without WRITE VOLUME, the machine is isolated and does not receive the capacity.
  const late = Buffer.from('tarde demais\n'), queued = await queue(ana, { kind: 'write', path: 'late.txt', content: late.toString('base64'), sha256: sha(late) }, 'xv-late');
  await call(s => publishPolicy(s, adminContext(A, WS), { policyId: `xv-ana-${volumeId}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'volume', id: volumeId }, operations: ['read'] }));
  const [lt] = await settle([queued]);
  assert.deepEqual([lt.state, lt.outcome], ['failed', 'endpoint_unreachable']);
  assert.equal(s3.objects.has('landing/files/late.txt'), false, 'nothing recorded after revocation');
  // The list of the bia (only READ VOLUME) rotated and brought the files from the volume root.
  const [bl] = await settle([biaList], bia), top = [...s3.objects.keys()].filter(k => /^landing\/files\/[^/]+$/.test(k)).map(k => k.slice('landing/files/'.length)).sort();
  assert.deepEqual([bl.state, bl.listing!.files.map(f => f.path)], ['succeeded', top]);
  assert.ok(top.length > 0);
});
