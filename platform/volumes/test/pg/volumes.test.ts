import { provisionFirstAdmin } from '../../../installation/src/first-admin.ts';
import { upgradeAdminPolicies } from '../../../installation/src/admin-policies.ts';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database } from '@datacube/db';
import { createCatalogService, unwrap, Denied } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { grantMembership, createIdentityService } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { publishPolicy, operationsFor } from '@datacube/policy';
import { createStorage, S3Client } from '@datacube/storage';
import { adminContext } from '@datacube/runs/testing';
import { identityOf, A, B, WS } from '@datacube/runs/pg-world';
import { FakeAws } from '../../../storage/test/support/fake-aws.ts';
import { buildApp } from '../../../api/src/app.ts';
import volumes from '../../../api/src/modules/volumes.ts';
import permissions from '../../../api/src/modules/permissions.ts';
import { createVolumesService,propertyMediaReadable,volumeArrival } from '../../src/index.ts';
import type { Refusal } from '@datacube/contracts-ts';
import type {TypedValue} from '@datacube/contracts-ts';
import {createOntologyService} from '@datacube/ontology';

let db: TestDb, app: Database, api: FastifyInstance, idp: TestIdp, aws: FakeAws;
let service: ReturnType<typeof createVolumesService>;
let volume: string;
const policyKey = randomBytes(32), tokens: Record<string, string> = {};
const ctx = { requestId: 'req-volumes' };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const errors: unknown[] = [];
const call = (method: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE', url: string, who = 'ana', body?: unknown, headers: Record<string,string> = {}) => api.inject({ method, url,
  headers: { authorization: `Bearer ${tokens[who]}`, ...headers }, ...(body === undefined ? {} : { payload: body as object }) });
const mutation = (key: string, revision: number) => ({ 'idempotency-key': key, 'if-match': `"${revision}"` });
const revision = async () => (await call('GET', `/v1/volumes/${volume}`)).json().revision as number;
const url = () => `/v1/volumes/${volume}`;
async function upload(path: string, bytes: Buffer, key: string) {
  const created = await call('POST', `${url()}/uploads`, 'ana', { path, sizeBytes: bytes.length, contentType: 'text/csv' }, mutation(key, await revision()));
  assert.equal(created.statusCode, 201, created.body);
  const u = created.json();
  const part = await call('PUT', `${url()}/uploads/${u.ref.id}/parts/1`, 'ana', bytes, { ...mutation(`${key}-part`, 1), 'content-type': 'application/octet-stream' });
  assert.equal(part.statusCode, 200, part.body);
  return { id: u.ref.id as string, revision: part.json().revision as number, parts: [{ partNumber: 1, sha256: sha(bytes) }] };
}
before(async () => {
  db = await createTestDb(); app = db.openApp(3); idp = await TestIdp.start(); aws = new FakeAws(); aws.addStatic('volume-test', 'volume-test-secret'); await aws.start();
  const catalog = createCatalogService({ cursorKey: policyKey, policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  const storage = createStorage({ endpoint: aws.url, bucket: aws.bucket, region: 'us-east-1', accessKey: 'volume-test', secretKey: 'volume-test-secret',
    polarisEndpoint: aws.url, polarisCatalog: 'datacube', polarisCredentialFile: 'unused', readerRoleArn: 'arn:aws:iam::123456789012:role/reader', credentialTtlSeconds: 900 }).bind(catalog, policyKey);
  service = createVolumesService({ policy: { versionKey: policyKey }, s3: storage.s3, catalog });
  for (const tenant of [A, B]) await app.withTenant(tenant, async s => {
    for (const person of ['ana','bob','writer','carol']) await grantMembership(s, adminContext(tenant, WS), { workspaceId: WS, subjectId: person, subjectKind: 'human', groups: [] });
    await catalog.ensureDefaultNamespaces(s, WS, { principal: identityOf(tenant, 'ana').principal, requestId: ctx.requestId });
    for (const person of ['ana','bob','writer']) await publishPolicy(s, adminContext(tenant, WS), { policyId: `schema-${person}`, workspaceId: WS,
      subject: { kind: 'human', id: person }, resource: { kind: 'schema', id: 'workspace.default' }, operations: person === 'ana' ? ['read','create_volume'] : ['read','write'] });
  });
  for (const who of ['ana','bob','writer','carol']) tokens[who] = await idp.token({ sub: who, tenant: A, workspace: WS, scope: 'datacube.read' });
  tokens.other = await idp.token({ sub: 'ana', tenant: B, workspace: WS, scope: 'datacube.read' });
  api = buildApp({ modules: [volumes, permissions], context: { readiness: [], db: app, security: {
    identity: createIdentityService({ config: idp.config() }), policy: { versionKey: policyKey }, catalog, storage,
    search: createSearchService({ cursorKey: policyKey, policyVersionKey: policyKey }),
  } }, onError: e => errors.push(e) });
});
after(async () => { await api?.close(); await idp?.stop(); await aws?.stop(); await db?.drop(); assert.deepEqual(errors, []); });

test('C-A DELETE remote volume: binding RW and dono/MANAGE, physical origin, replay and audit',async()=>{
 const catalog=createCatalogService({cursorKey:policyKey,policy:{versionKey:policyKey},publisher:new FakeSnapshotPublisher()}),consumer='ca-volume-consumer';
 const source=identityOf(A,'ana'),remote=identityOf(A,'ana',{workspaceId:consumer});
 await app.withTenant(A,async s=>{for(const subjectId of ['ana','bob'])await grantMembership(s,adminContext(A,consumer),{workspaceId:consumer,subjectId,subjectKind:'human',groups:[]});});
 const created=await call('POST','/v1/catalogs/workspace/schemas/default/volumes','ana',{name:'ca_remote_delete'}, {'idempotency-key':'ca-volume-create'});assert.equal(created.statusCode,201,created.body);
 const id=created.json().ref.id,initial=unwrap(await app.withTenant(A,s=>catalog.getCatalogWorkspaces(s,source,'workspace',ctx)));
 let current=initial;
 const bind=async(access:'read_only'|'read_write')=>{current=unwrap(await app.withTenant(A,s=>catalog.putCatalogWorkspaces(s,source,'workspace',{mode:'isolated',workspaces:[...initial.workspaces,{id:consumer,access}]},current.revision,'ca-volume-binding-'+current.revision,ctx)));};
 const token=await idp.token({sub:'ana',tenant:A,workspace:consumer,scope:'datacube.read'});
 const remove=()=>api.inject({method:'DELETE',url:'/v1/volumes/'+id,headers:{authorization:`Bearer ${token}`,...mutation('ca-volume-remove',1)}});
 try{
  await bind('read_only');assert.equal((await remove()).statusCode,403);
  await bind('read_write');
  const denied=await app.withTenant(A,s=>service.remove(s,identityOf(A,'bob',{workspaceId:consumer}),id,{...ctx,key:'ca-not-owner',revision:1}).catch(e=>e));
  // 6a-2b (P2) revision: anyone who does not read the volume does not find that it exists: 404, as the nonexistent (before 403 of requireVolumeManager).
  assert.equal(denied instanceof Denied?denied.refusal.status:denied.status,404);
  assert.equal((await remove()).statusCode,204);assert.equal((await remove()).statusCode,204);
  const rows=(await app.withTenant(A,s=>s.query('SELECT workspace_id,deleted_at FROM dados.volumes WHERE tenant_id=$1 AND volume_id=$2',[A,id]))).rows;assert.equal(rows.length,1);assert.equal(rows[0]!.workspace_id,WS);assert.ok(rows[0]!.deleted_at);
  assert.ok((await app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='volume.delete' AND subject_id='ana' AND resource_id=$2 AND decision='allowed'",[A,id]))).rowCount);
 }finally{await app.withTenant(A,s=>catalog.putCatalogWorkspaces(s,source,'workspace',{mode:initial.mode,workspaces:initial.workspaces},current.revision,'ca-volume-restore',ctx));}
});

test('HTTP creates volume, owner by grant, schema SELECT/MODIFY do not inherit and replay revalidated access', async () => {
  const endpoint = '/v1/catalogs/workspace/schemas/default/volumes';
  const body = { name: 'landing', comment: null };
  const created = await call('POST', endpoint, 'ana', body, { 'idempotency-key': 'create' });
  assert.equal(created.statusCode, 201, created.body); volume = created.json().ref.id;
  assert.equal(created.json().volume_id, undefined); assert.equal(created.json().tenant_id, undefined);
  assert.deepEqual((await call('POST', endpoint, 'ana', body, { 'idempotency-key': 'create' })).json(), created.json());
  assert.equal((await call('POST', endpoint, 'ana', { name: 'changed' }, { 'idempotency-key': 'create' })).statusCode, 409);
  assert.equal((await call('GET', url(), 'bob')).statusCode, 404);
  assert.equal((await call('GET', url(), 'other')).statusCode, 404);
  assert.equal((await call('POST', endpoint, 'bob', { name: 'forbidden' }, { 'idempotency-key': 'bob-create' })).statusCode, 403);
  const ns = await call('GET', '/v1/permissions/schema/workspace.default');
  assert.equal(ns.statusCode, 200, ns.body);
  const granted = await call('PUT', '/v1/permissions/schema/workspace.default', 'ana', { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'CREATE VOLUME' }] }, { 'idempotency-key': 'namespace-create', 'if-match': ns.json().etag });
  assert.equal(granted.statusCode, 200, granted.body);
  const byBob = await call('POST', endpoint, 'bob', { name: 'bob_created' }, { 'idempotency-key': 'bob-created' });
  assert.equal(byBob.statusCode, 201, byBob.body);
  assert.equal((await call('DELETE', `/v1/volumes/${byBob.json().ref.id}`, 'bob', undefined, mutation('bob-deleted', 1))).statusCode, 204);
  assert.equal((await call('GET', endpoint)).json().items.length, 1);
  const target = await call('GET', `/v1/permissions/volume/${volume}`);
  assert.equal(target.statusCode, 200, target.body);
  const grant = await call('PUT', `/v1/permissions/volume/${volume}`, 'ana', { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'READ VOLUME' }, { principal: { kind: 'human', id: 'writer' }, level: 'WRITE VOLUME' }] }, { 'idempotency-key': 'share', 'if-match': target.json().etag });
  assert.equal(grant.statusCode, 200, grant.body);
  assert.equal((await call('GET', url(), 'bob')).statusCode, 200);
  assert.equal((await call('GET', url(), 'writer')).statusCode, 404);
  assert.equal((await call('POST', `${url()}/directories`, 'bob', { path: 'x' }, mutation('denied-dir', 1))).statusCode, 403);
  assert.equal((await call('POST', `${url()}/directories`, 'writer', { path: 'x' }, mutation('denied-write', 1))).statusCode, 404);
});

test('HTTP folders and upload are only visible after completion; CAS, owner, traversal and replay', async () => {
  const made = await call('POST', `${url()}/directories`, 'ana', { path: 'dados' }, mutation('mkdir', await revision()));
  assert.equal(made.statusCode, 201, made.body);
  assert.equal((await call('POST', `${url()}/directories`, 'ana', { path: '../escape' }, mutation('traversal', await revision()))).statusCode, 400);
  assert.equal((await call('POST', `${url()}/directories`, 'ana', { path: 'bad', unknown: true }, mutation('closed', await revision()))).statusCode, 400);
  assert.equal((await call('POST', `${url()}/directories`, 'ana', { path: 'stale' }, mutation('stale', 1))).statusCode, 409);
  const bytes = Buffer.from('id,name\n1,ana\n');
  const u = await upload('dados/a.csv', bytes, 'upload-a');
  assert.equal((await call('GET', `${url()}/files?path=dados/a.csv`)).statusCode, 404);
  assert.equal((await call('GET', `${url()}/uploads/${u.id}`, 'bob')).statusCode, 404);
  assert.equal((await call('POST', `${url()}/uploads/${u.id}/complete`, 'ana', { parts: [{ partNumber: 1, sha256: '0'.repeat(64) }] }, mutation('bad-hash', u.revision))).statusCode, 409);
  const done = await call('POST', `${url()}/uploads/${u.id}/complete`, 'ana', { parts: u.parts }, mutation('complete-a', u.revision));
  assert.equal(done.statusCode, 201, done.body);
  assert.deepEqual((await call('POST', `${url()}/uploads/${u.id}/complete`, 'ana', { parts: u.parts }, mutation('complete-a', u.revision))).json(), done.json());
  const file = await call('GET', `${url()}/files?path=dados/a.csv`, 'bob');
  assert.equal(file.statusCode, 200, file.body); assert.equal(file.body, bytes.toString()); assert.equal(file.headers['x-content-sha256'], sha(bytes));
  assert.equal((await call('GET', `${url()}/files?path=dados/a.csv`, 'other')).statusCode, 404);
  const entries = await call('GET', `${url()}/entries?path=dados`); assert.equal(entries.json().items[0].path, 'dados/a.csv'); assert.equal(entries.json().items[0].object_key, undefined);
  assert.equal((await call('DELETE', `${url()}/entries?path=dados`, 'ana', undefined, mutation('not-empty', await revision()))).statusCode, 409);

});

test('DAT-278 JOB-04: File arrival reads dados.volume_entries with the policy of who runs the job', async () => {
  const policy = { versionKey: policyKey };
  const arrival = (who: string, path: string) => app.withTenant(A, s => volumeArrival(s, identityOf(A, who), path, policy));
  const folder = await arrival('bob', '/Volumes/workspace/default/landing/dados/');
  assert.equal(folder.volumeId, volume); assert.equal(folder.path, 'dados'); assert.equal(folder.files, 1); assert.ok(folder.newest instanceof Date);
  assert.equal((await arrival('ana', '/Volumes/workspace/default/landing')).files, 1, 'a raiz inclui as subpastas');
  assert.deepEqual({ ...(await arrival('ana', '/Volumes/workspace/default/landing/vazia')), volumeId: '' }, { volumeId: '', path: 'vazia', newest: null, files: 0 });
  // Permission denied and volume nonexistent respond equal.
  for (const who of ['writer', 'other']) await assert.rejects(arrival(who, '/Volumes/workspace/default/landing/dados'), (e: Refusal) => e.status === 404);
  await assert.rejects(arrival('ana', '/Volumes/workspace/default/nenhum'), (e: Refusal) => e.status === 404);
  await assert.rejects(arrival('ana', '/Volumes/workspace/default/landing/../x'), (e: Refusal) => e.status === 400);
  await assert.rejects(app.withTenant(B, s => volumeArrival(s, identityOf(B, 'ana'), '/Volumes/workspace/default/landing', policy)), (e: Refusal) => e.status === 404);
});

test('media reference: digest fixed content, isolation and revocation are revalidated without reading bytes',async()=>{
  const bytes=Buffer.from('fictional example media'),path='example-photo.png';
  const opened=await upload(path,bytes,'media-ref-upload');
  assert.equal((await call('POST',`${url()}/uploads/${opened.id}/complete`,'ana',{parts:opened.parts},mutation('media-ref-complete',opened.revision))).statusCode,201);
  const current=(await call('GET',url())).json();
  const media:TypedValue={type:'media',value:{volume:current.ref,path,revision:current.revision,digest:`sha256:${sha(bytes)}`}};
  const readable=(who:string,value:TypedValue=media)=>app.withTenant(A,s=>propertyMediaReadable(s,identityOf(A,who),value,ctx,{versionKey:policyKey}));
  assert.equal(await readable('ana'),true);assert.equal(await readable('carol'),false);
  assert.equal(await readable('ana',{...media,value:{...media.value,volume:{...media.value.volume,tenantId:B}}}),false);
  const ontology=createOntologyService({cursorKey:policyKey,policy:{versionKey:policyKey},catalog:createCatalogService({cursorKey:policyKey,policy:{versionKey:policyKey},publisher:new FakeSnapshotPublisher()})});
  await app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'media-ref-definition-create',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'value-type'},operations:['create']}));
  const definition={id:'example-photo-reference',name:'Example photo reference',column:{name:'photo',type:'media',nullable:true,allowedVolumeIds:[]},constraints:{allowedValues:[media]}};
  const saved=unwrap(await app.withTenant(A,s=>ontology.saveRegistry(s,identityOf(A,'ana'),'value-type',definition,null,null,'media-ref-definition',ctx)));
  await app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'media-reader',subjectKind:'human',groups:[]}));
  await app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'media-ref-definition-reader',workspaceId:WS,subject:{kind:'human',id:'media-reader'},resource:{kind:'value-type',id:saved.ref.id},operations:['read']}));
  assert.ok(await app.withTenant(A,s=>ontology.getRegistry(s,identityOf(A,'media-reader'),'value-type',saved.ref.id,ctx)) instanceof Denied);
  await app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'media-ref-reader',workspaceId:WS,subject:{kind:'human',id:'media-reader'},resource:{kind:'volume',id:volume},operations:['read']}));
  assert.equal(await readable('media-reader'),true);
  assert.equal(unwrap(await app.withTenant(A,s=>ontology.getRegistry(s,identityOf(A,'media-reader'),'value-type',saved.ref.id,ctx))).ref.id,saved.ref.id);
  await app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'media-ref-reader',workspaceId:WS,subject:{kind:'human',id:'media-reader'},resource:{kind:'volume',id:volume},operations:['write']}));
  assert.equal(await readable('media-reader'),false);
  assert.ok(await app.withTenant(A,s=>ontology.getRegistry(s,identityOf(A,'media-reader'),'value-type',saved.ref.id,ctx)) instanceof Denied);
  assert.deepEqual((await app.withTenant(A,s=>ontology.listRegistry(s,identityOf(A,'media-reader'),'value-type',{},ctx))).items,[]);
  const unrelated=await upload('another-example.txt',Buffer.from('other example'),'media-other');
  assert.equal((await call('POST',`${url()}/uploads/${unrelated.id}/complete`,'ana',{parts:unrelated.parts},mutation('media-other-complete',unrelated.revision))).statusCode,201);
  assert.equal(await readable('ana'),true,'unrelated upload preserves existing file identity');
  const replaced=await upload(path,Buffer.from('changed example media'),'media-ref-replace');
  assert.equal((await call('POST',`${url()}/uploads/${replaced.id}/complete`,'ana',{parts:replaced.parts},mutation('media-ref-replace-complete',replaced.revision))).statusCode,201);
  assert.equal(await readable('ana'),false,'a reference cannot silently follow replacement bytes');
  assert.ok(await app.withTenant(A,s=>ontology.saveRegistry(s,identityOf(A,'ana'),'value-type',definition,null,null,'media-ref-definition',ctx)) instanceof Denied,'idempotent replay must revalidate file access and identity');
});

test('rollback after S3 keeps previous bytes; current checksum, expiration and CAS race', async () => {
  const original = (await call('GET', `${url()}/files?path=dados/a.csv`)).body;
  const u = await upload('dados/a.csv', Buffer.from('id,name\n2,bob\n'), 'replace-a');
  await assert.rejects(app.withTenant(A, async s => {
    unwrap(await service.complete(s, identityOf(A, 'ana'), volume, u.id, { parts: u.parts }, { ...ctx, key: 'rollback', revision: u.revision }));
    throw new Error('rollback proposital');
  }), /rollback proposital/);
  assert.equal((await call('GET', `${url()}/files?path=dados/a.csv`)).body, original);
  const partKey = (await db.admin.query('SELECT object_key FROM dados.volume_upload_parts WHERE upload_id=$1', [u.id])).rows[0].object_key;
  aws.corrupt(partKey);
  assert.equal((await call('POST', `${url()}/uploads/${u.id}/complete`, 'ana', { parts: u.parts }, mutation('corrupt', u.revision))).statusCode, 409);
  assert.equal((await call('DELETE', `${url()}/uploads/${u.id}`, 'ana', undefined, mutation('abort', u.revision))).statusCode, 204);
  assert.equal((await call('DELETE', `${url()}/uploads/${u.id}`, 'ana', undefined, mutation('abort', u.revision))).statusCode, 204);
  const expired = await upload('expire.csv', Buffer.from('x'), 'expires');
  await db.admin.query("UPDATE dados.volume_uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE upload_id=$1", [expired.id]);
  assert.equal((await call('POST', `${url()}/uploads/${expired.id}/complete`, 'ana', { parts: expired.parts }, mutation('expired', expired.revision))).statusCode, 409);
  const r = await revision();
  const race = await Promise.all(['a','b'].map(x => call('POST', `${url()}/directories`, 'ana', { path: `race-${x}` }, mutation(`race-${x}`, r))));
  assert.deepEqual(race.map(x => x.statusCode).sort(), [201,409]);
});

test('page ends on last visible even with private volumes after it', async () => {
  for (let n = 0; n < 4; n++) {
    const r = await call('POST', '/v1/catalogs/workspace/schemas/default/volumes', 'ana', { name: `private_${n}` }, { 'idempotency-key': `private-${n}` });
    assert.equal(r.statusCode, 201, r.body);
  }
  const r = await call('GET', '/v1/catalogs/workspace/schemas/default/volumes?limit=1', 'bob');
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().items.length, 1); assert.equal(r.json().nextCursor, null);
});

test('delete post commit clean file, queue persists and replay resume; delete volume remove children', async () => {
  const saved = volume;
  const created = await call('POST', '/v1/catalogs/workspace/schemas/default/volumes', 'ana', { name: 'deletable' }, { 'idempotency-key': 'deletable' });
  assert.equal(created.statusCode, 201, created.body); volume = created.json().ref.id;
  const u = await upload('a.csv', Buffer.from('id\n1\n'), 'delete-file-upload');
  assert.equal((await call('POST', `${url()}/uploads/${u.id}/complete`, 'ana', { parts: u.parts }, mutation('delete-file-complete', u.revision))).statusCode, 201);
  const object = (await db.admin.query('SELECT object_key FROM dados.volume_entries WHERE volume_id=$1', [volume])).rows[0].object_key;
  assert.ok(aws.objects.has(object));
  aws.failNext = [503,503,503];
  const before = await revision();
  const removed = await call('DELETE', `${url()}/entries?path=a.csv`, 'ana', undefined, mutation('delete-file', before));
  assert.equal(removed.statusCode, 204, removed.body);
  assert.equal((await call('GET', `${url()}/files?path=a.csv`)).statusCode, 404);
  assert.ok(aws.objects.has(object));
  assert.equal((await db.admin.query('SELECT count(*)::int n FROM dados.volume_cleanup WHERE volume_id=$1', [volume])).rows[0].n, 1);
  assert.equal((await call('DELETE', `${url()}/entries?path=a.csv`, 'ana', undefined, mutation('delete-file', before))).statusCode, 204);
  assert.equal(aws.objects.has(object), false);
  assert.equal((await db.admin.query('SELECT count(*)::int n FROM dados.volume_cleanup WHERE volume_id=$1', [volume])).rows[0].n, 0);
  const more = await upload('child.csv', Buffer.from('id\n2\n'), 'delete-volume-upload');
  assert.equal((await call('POST', `${url()}/uploads/${more.id}/complete`, 'ana', { parts: more.parts }, mutation('delete-volume-complete', more.revision))).statusCode, 201);
  const unfinished = await upload('open.csv', Buffer.from('id\n3\n'), 'delete-open-upload');
  const r = await revision();
  assert.equal((await call('DELETE', url(), 'ana', undefined, mutation('delete-volume', r))).statusCode, 204);
  assert.equal((await call('DELETE', url(), 'ana', undefined, mutation('delete-volume', r))).statusCode, 204);
  assert.equal((await call('GET', url())).statusCode, 404);
  assert.equal(aws.keys(`datacube/volumes/${A}/${WS}/${volume}/`).length, 0);
  assert.equal((await db.admin.query('SELECT state FROM dados.volume_uploads WHERE upload_id=$1', [unfinished.id])).rows[0].state, 'aborted');
  volume = saved;
});
test('revocation while byte reading denies the source before returning content', async () => {
  let signal!: () => void, resume!: () => void;
  const reached = new Promise<void>(r => { signal = r; });
  const gate = new Promise<void>(r => { resume = r; });
  class PausingS3 extends S3Client {
    override async getObject(key: string, options?: Parameters<S3Client['getObject']>[1]) {
      const bytes = await super.getObject(key, options); signal(); await gate; return bytes;
    }
  }
  const catalog = createCatalogService({ cursorKey: policyKey, policy: { versionKey: policyKey }, publisher: new FakeSnapshotPublisher() });
  const paused = createVolumesService({ catalog, policy: { versionKey: policyKey }, s3: new PausingS3({ endpoint: aws.url, bucket: aws.bucket, credentials: { accessKeyId: 'volume-test', secretAccessKey: 'volume-test-secret' } }) });
  await app.withTenant(A, s => publishPolicy(s, adminContext(A,WS), { policyId: 'carol-transient', workspaceId: WS, subject: {kind:'human',id:'carol'}, resource: {kind:'volume',id:volume}, operations:['read'] }));
  const result = app.withTenant(A, s => paused.readFile(s, identityOf(A,'carol'), volume, 'dados/a.csv', ctx));
  await reached;
  await app.withTenant(A, s => publishPolicy(s, adminContext(A,WS), { policyId: 'carol-transient', workspaceId: WS, subject: {kind:'human',id:'carol'}, resource: {kind:'volume',id:volume}, operations:['read'], expiresAt:new Date(0) }));
  resume(); assert.ok(await result instanceof Denied);
});
test('cursors link subject, policy and filter; revocation blocks source and replay', async () => {
  const list = await call('GET', `${url()}/entries?limit=1`);
  assert.equal(list.statusCode, 200, list.body); const cursor = list.json().nextCursor; assert.ok(cursor);
  assert.equal((await call('GET', `${url()}/entries?limit=1&cursor=${encodeURIComponent(cursor)}`, 'bob')).statusCode, 400);
  assert.equal((await call('GET', `${url()}/entries?path=dados&cursor=${encodeURIComponent(cursor)}`)).statusCode, 400);
  const target = await call('GET', `/v1/permissions/volume/${volume}`);
  const revoked = await call('PUT', `/v1/permissions/volume/${volume}`, 'ana', { changes: [{ principal: { kind: 'human', id: 'bob' }, level: null }] }, { 'idempotency-key': 'revoke-bob', 'if-match': target.json().etag });
  assert.equal(revoked.statusCode, 200, revoked.body);
  assert.equal((await call('GET', `${url()}/files?path=dados/a.csv`, 'bob')).statusCode, 404);
  assert.equal((await call('GET', `${url()}/entries?cursor=${encodeURIComponent(cursor)}`)).statusCode, 400);
  const result = await app.withTenant(A, s => service.readFile(s, identityOf(A,'bob'), volume, 'dados/a.csv', ctx)); assert.ok(result instanceof Denied);
  await app.withTenant(A, s => publishPolicy(s, adminContext(A,WS), { policyId: `owner-read-${volume}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'volume', id: volume }, operations: operationsFor('volume','manage'), expiresAt: new Date(0) }));
  assert.equal((await call('POST', '/v1/catalogs/workspace/schemas/default/volumes', 'ana', { name: 'landing', comment: null }, { 'idempotency-key': 'create' })).statusCode, 404);
  assert.equal((await call('POST', `${url()}/directories`, 'ana', { path: 'dados' }, mutation('mkdir', 1))).statusCode, 404);
});

test('FORCE RLS tables isolam tenant and role; audit refusal persists; GET S3 limited', async () => {
  for (const table of ['volumes','volume_entries','volume_uploads','volume_upload_parts','volume_cleanup']) {
    assert.equal((await app.withTenant(B, s => s.query(`SELECT * FROM dados.${table} WHERE tenant_id=$1`, [A]))).rows.length, 0);
    const flags = (await db.admin.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass', [`dados.${table}`])).rows[0];
    assert.equal(flags.relrowsecurity, true); assert.equal(flags.relforcerowsecurity, true);
  }
  const count = await db.admin.query("SELECT count(*)::int n FROM fundacao.audit WHERE operation='policy.check' AND decision='denied' AND tenant_id=$1", [A]); assert.ok(count.rows[0].n > 0);
  aws.put('too-big', '12345');
  const client = new S3Client({ endpoint: aws.url, bucket: aws.bucket, credentials: { accessKeyId:'volume-test', secretAccessKey:'volume-test-secret' } });
  await assert.rejects(client.getObject('too-big', { maxBytes: 4 }), /ObjectTooLarge/);
});



test('bootstrap creates privilege, upgrade expands active and preserves revoked grant', async () => {
  const identity = createIdentityService({ config: idp.config() });
  const token = await identity.verify(`Bearer ${await idp.token({ sub:'first-admin',tenant:'installation',workspace:'default',scope:'datacube.read' })}`);
  await app.withTenant('installation', s => provisionFirstAdmin(s, token));
  const before = await db.admin.query("SELECT operations FROM fundacao.effective_policies WHERE tenant_id='installation' AND policy_id='installation-admin-schema'");
  assert.ok(before.rows[0].operations.includes('create_volume'));
  const actor = { ...identityOf('installation','first-admin').principal, workspaceId:'default',groups:['admin'] };
  await app.withTenant('installation', async s => {
    await publishPolicy(s, {actor,requestId:'downgrade-test'}, {policyId:'installation-admin-catalog',workspaceId:'default',subject:{kind:'group',id:'admin'},resource:{kind:'catalog'},operations:['read','write']});
    await publishPolicy(s, {actor,requestId:'revoke-test'}, {policyId:'installation-admin-schema',workspaceId:'default',subject:{kind:'group',id:'admin'},resource:{kind:'schema'},operations:['read'],expiresAt:new Date(0)});
    const updated = await upgradeAdminPolicies(s);
    assert.ok(updated.includes('installation-admin-catalog')); assert.ok(!updated.includes('installation-admin-schema'));
  });
  const rows = (await db.admin.query("SELECT policy_id,operations,expires_at,policy_version FROM fundacao.effective_policies WHERE tenant_id='installation' AND resource_kind IN ('schema','catalog')")).rows;
  assert.ok(rows.find(r=>r.policy_id==='installation-admin-catalog').operations.includes('create_volume'));
  const revoked = rows.find(r=>r.policy_id==='installation-admin-schema'); assert.equal(revoked.policy_version,2); assert.ok(revoked.expires_at);
});

test('PATCH volume (DAT-248 CAT-23/CAT-25): Rename and Change owner with dono/MANAGE, CAS, replay, unique name, group owner and audit', async () => {
  const endpoint = '/v1/catalogs/workspace/schemas/default/volumes';
  await app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'dave', subjectKind: 'human', groups: ['volume_owners'] }));
  tokens.dave = await idp.token({ sub: 'dave', tenant: A, workspace: WS, scope: 'datacube.read' });
  const created = await call('POST', endpoint, 'ana', { name: 'patch_me', comment: null }, { 'idempotency-key': 'patch-create' });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal((await call('POST', endpoint, 'ana', { name: 'patch_taken', comment: null }, { 'idempotency-key': 'patch-create-taken' })).statusCode, 201);
  const id = created.json().ref.id as string, path = `/v1/volumes/${id}`;
  // No reading: 404. With reading and without MANAGE: 403.
  assert.equal((await call('PATCH', path, 'bob', { name: 'by_bob' }, mutation('patch-bob', 1))).statusCode, 404);
  const perms = await call('GET', `/v1/permissions/volume/${id}`);
  const shared = await call('PUT', `/v1/permissions/volume/${id}`, 'ana', { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'READ VOLUME' }] }, { 'idempotency-key': 'patch-share', 'if-match': perms.json().etag });
  assert.equal(shared.statusCode, 200, shared.body);
  const read = await call('PATCH', path, 'bob', { name: 'by_bob' }, mutation('patch-bob-read', 1));
  assert.equal(read.statusCode, 403, read.body);
  // Empty body, missing or old If-Match and name already used in schema are refused without changing anything.
  assert.equal((await call('PATCH', path, 'ana', {}, mutation('patch-empty', 1))).statusCode, 400);
  assert.equal((await call('PATCH', path, 'ana', { name: 'renamed' }, { 'idempotency-key': 'patch-no-match' })).statusCode, 400);
  assert.equal((await call('PATCH', path, 'ana', { name: 'renamed' }, mutation('patch-stale', 9))).statusCode, 409);
  assert.equal((await call('PATCH', path, 'ana', { name: 'patch_taken' }, mutation('patch-taken', 1))).statusCode, 409);
  const renamed = await call('PATCH', path, 'ana', { name: 'renamed' }, mutation('patch-rename', 1));
  assert.equal(renamed.statusCode, 200, renamed.body); assert.equal(renamed.json().name, 'renamed'); assert.equal(renamed.json().revision, 2); assert.equal(renamed.headers.etag, '"2"');
  assert.deepEqual((await call('PATCH', path, 'ana', { name: 'renamed' }, mutation('patch-rename', 1))).json(), renamed.json());
  assert.equal((await call('GET', `${endpoint}`)).json().items.some((v: { name: string }) => v.name === 'renamed'), true);
  // Owner: id that does not exist is refused; the group turns owner, who is of the group manages and the previous owner loses the access of owner.
  assert.equal((await call('PATCH', path, 'ana', { owner: 'nobody_here' }, mutation('patch-owner-bad', 2))).statusCode, 400);
  const owned = await call('PATCH', path, 'ana', { owner: { kind: 'group', id: 'volume_owners' } }, mutation('patch-owner', 2));
  assert.equal(owned.statusCode, 200, owned.body); assert.equal(owned.json().ownerSubjectId, 'volume_owners'); assert.equal(owned.json().revision, 3);
  const byGroup = await call('PATCH', path, 'dave', { name: 'by_group' }, mutation('patch-group', 3));
  assert.equal(byGroup.statusCode, 200, byGroup.body);
  assert.equal((await call('PATCH', path, 'ana', { name: 'back' }, mutation('patch-old-owner', 4))).statusCode, 404);
  const back = await call('PATCH', path, 'dave', { owner: 'ana' }, mutation('patch-owner-back', 4));
  assert.equal(back.statusCode, 200, back.body); assert.equal(back.json().ownerSubjectId, 'ana');
  assert.equal((await call('GET', path, 'ana')).statusCode, 200);
  assert.equal((await call('GET', path, 'other')).statusCode, 404);
  const audit = await app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='volume.update' AND resource_id=$2 AND decision='allowed'", [A, id]));
  assert.equal(audit.rowCount, 4);
});
