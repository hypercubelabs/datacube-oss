import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { A, WS1, buildWorld, installer } from '../../../api/test/pg/world.ts';
import { migrate } from '@datacube/db';

test('/v1/dashboards: authentication, public contract, CAS, authorized pagination, explicit permission and tombstone', async () => {
  const w = await buildWorld();
  try {
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, { actor: installer(A), requestId: 'dashboard-policy' }, { policyId: 'admins-dashboards', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] });
      await publishPolicy(s, { actor: installer(A), requestId: 'reader-policy' }, { policyId: 'bob-dashboard', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app' }, operations: ['read'] });
    });
    const author = await w.token({ sub: 'carol' }); const reader = await w.token({ sub: 'bob' }); const denied = await w.token({ sub: 'ana' });
    const body = { title: 'Vendas HTTP', pages: [{ id: 'overview', title: 'Visão geral', widgets: [{ id: 'total', title: 'Total', kind: 'counter', query: { tenantId: A, workspaceId: WS1, kind: 'query', id: 'sem-acesso', version: '1' }, mapping: { value: 'total' } }] }] };
    const call = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}, token = author) => {
      const r = await w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
      return { status: r.statusCode, body: r.body ? r.json() : undefined, headers: r.headers };
    };
    assert.equal((await w.get('/v1/dashboards')).status, 401);
    assert.equal((await call('POST', '/v1/dashboards', body)).status, 400);
    const created = await call('POST', '/v1/dashboards', body, { 'idempotency-key': 'http-create' });
    assert.equal(created.status, 201, JSON.stringify(created.body)); assert.equal(created.headers.etag, '"1"');
    const id = created.body.application.ref.id;
    const second = await call('POST', '/v1/dashboards', { ...body, title: 'Outro dashboard' }, { 'idempotency-key': 'http-create-2' });
    assert.equal(second.status, 201);
    const list = await w.get('/v1/dashboards?limit=1', author);
    assert.equal(list.status, 200); assert.deepEqual(Object.keys(list.body).sort(), ['items', 'nextCursor']); assert.equal(list.body.items.length, 1); assert.ok(list.body.nextCursor);
    const next = await w.get(`/v1/dashboards?limit=1&cursor=${encodeURIComponent(list.body.nextCursor)}`, author);
    assert.equal(next.status, 200); assert.equal(next.body.items.length, 1); assert.equal(next.body.nextCursor, null); assert.notEqual(next.body.items[0].ref.id, list.body.items[0].ref.id);
    assert.equal((await w.get(`/v1/dashboards?limit=1&cursor=${encodeURIComponent(list.body.nextCursor)}`, reader)).status, 400);
    assert.deepEqual((await w.get('/v1/dashboards', denied)).body, { items: [], nextCursor: null });
    assert.equal((await w.get(`/v1/dashboards/${id}/draft`, denied)).status, 404);
    assert.equal((await call('POST', `/v1/dashboards/${id}/publish`, undefined, { 'idempotency-key': 'http-pub' })).status, 400);
    const published = await call('POST', `/v1/dashboards/${id}/publish`, undefined, { 'idempotency-key': 'http-pub', 'if-match': '"1"' });
    assert.equal(published.status, 201);
    const renamed = await call('PATCH', `/v1/dashboards/${id}`, { title: 'Rascunho renomeado' }, { 'if-match': '"2"' });
    assert.equal(renamed.status, 200); assert.equal(renamed.headers.etag, '"3"');
    assert.deepEqual((await w.get(`/v1/dashboards/${id}`, reader)).body, published.body);
    assert.equal((await call('POST', `/v1/dashboards/${id}/draft`, body, { 'idempotency-key': 'stale', 'if-match': '"1"' })).status, 409);
    const permission = await call('POST', `/v1/dashboards/${id}/widgets/total:read`, { version: 'published', cursor: null, limit: 20, resultId: 'inacessivel' }, {}, reader);
    assert.equal(permission.status, 403); assert.equal(permission.body.code, 'forbidden'); assert.deepEqual(permission.body.details, [{ field: 'widget.query', reason: 'denied' }]);
    const bad = structuredClone(body); bad.pages[0]!.widgets[0]!.query.version = 'current';
    assert.equal((await call('POST', '/v1/dashboards', bad, { 'idempotency-key': 'bad-query' })).status, 400);
    assert.equal((await call('DELETE', `/v1/dashboards/${id}`, undefined, { 'if-match': '"3"' }, reader)).status, 404);
    assert.equal((await call('DELETE', `/v1/dashboards/${id}`, undefined, { 'if-match': '"1"' })).status, 409);
    assert.equal((await call('DELETE', `/v1/dashboards/${id}`, undefined, { 'if-match': '"3"' })).status, 204);
    assert.equal((await w.get(`/v1/dashboards/${id}/versions/v1`, author)).status, 404);
    assert.equal((await call('DELETE', `/v1/dashboards/${id}`, undefined, { 'if-match': '"3"' })).status, 404);
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});

test('/v1/dashboards: administrative grant of the app type (adminOperations) is enough to create, publish and delete; non-grand member is refused', async () => {
  const { adminOperations } = await import('../../../installation/src/first-admin.ts');
  const w = await buildWorld();
  try {
    await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'admin-app' }, { policyId: 'installation-admin-app', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'app' }, operations: adminOperations('app') }));
    const admin = await w.token({ sub: 'carol' }); const member = await w.token({ sub: 'ana' });
    const body = { title: 'Do admin', pages: [{ id: 'overview', title: 'Visão geral', widgets: [{ id: 'total', title: 'Total', kind: 'counter', query: { tenantId: A, workspaceId: WS1, kind: 'query', id: 'sem-acesso', version: '1' }, mapping: { value: 'total' } }] }] };
    const call = async (method: 'POST' | 'DELETE', url: string, token: string, headers: Record<string, string>, payload?: unknown) => {
      const r = await w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
      return { status: r.statusCode, body: r.body ? r.json() : undefined };
    };
    const refused = await call('POST', '/v1/dashboards', member, { 'idempotency-key': 'm-1' }, body);
    assert.equal(refused.status, 403);
    const created = await call('POST', '/v1/dashboards', admin, { 'idempotency-key': 'a-1' }, body);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.application.ref.id;
    assert.equal((await call('POST', `/v1/dashboards/${id}/publish`, admin, { 'idempotency-key': 'a-pub', 'if-match': '"1"' })).status, 201);
    assert.equal((await call('POST', `/v1/dashboards/${id}/publish`, member, { 'idempotency-key': 'm-pub', 'if-match': '"1"' })).status, 404);
    assert.deepEqual(w.unexpected, []);
  } finally { await w.close(); }
});

test('DAT-67: dashboard list metadata of the asset; tags do not change publication, favorite is by subject and RLS protects storage', async () => {
  const w = await buildWorld();
  try {
    await w.app.withTenant(A,async s=>{
      for (const [subject,operations] of [['carol',['create','read','write','publish']],['bob',['read']]] as const) await publishPolicy(s,{ actor:installer(A),requestId:'metadata-policy' },{ policyId:`metadata-${subject}`,workspaceId:WS1,subject:{kind:'human',id:subject},resource:{kind:'app'},operations:[...operations] });
    });
    const author = await w.token({sub:'carol'}); const reader = await w.token({sub:'bob'});
    const call = async (method:'POST'|'PUT',url:string,body:unknown,headers:Record<string,string>={},token:string|null=author) => {
      const r=await w.fastify.inject({method,url,headers:{ ...(token?{authorization:`Bearer ${token}`} : {}),'content-type':'application/json',...headers },payload:JSON.stringify(body)});
      return { status:r.statusCode,body:r.json(),headers:r.headers };
    };
    const draft={title:'Zeta',pages:[{id:'overview',title:'Overview',widgets:[{id:'text',title:'Texto',kind:'text',markdown:'Resumo real do contrato'}]}]};
    const created=await call('POST','/v1/dashboards',draft,{'idempotency-key':'meta-create'}); assert.equal(created.status,201);
    const id=created.body.application.ref.id;
    const alpha=await call('POST','/v1/dashboards',{...draft,title:'Alpha'},{'idempotency-key':'meta-alpha'}); assert.equal(alpha.status,201);
    const list=await w.get('/v1/dashboards?sort=name',author); assert.deepEqual(list.body.items.map((x:any)=>x.title),['Alpha','Zeta']);
    const item=list.body.items.find((x:any)=>x.ref.id===id);
    assert.deepEqual([item.ownerSubjectId,item.ownerDisplay,item.tags,item.favorite],['carol',null,[],false]);
    assert.deepEqual((await w.get('/v1/dashboards?owner=me',reader)).body.items,[]);
    const put=(key:string,rev:number,tags=['mensal'],who:string|null=author)=>call('PUT',`/v1/dashboards/${id}/tags`,{tags},{'idempotency-key':key,'if-match':`"${rev}"`},who);
    assert.equal((await put('anonymous',item.tagsRevision,[],null)).status,401);
    assert.equal((await put('reader',item.tagsRevision,[],reader)).status,404);
    for (const headers of [{},{'idempotency-key':'key-only'},{'if-match':'"1"'}] as Array<Record<string,string>>) assert.equal((await call('PUT',`/v1/dashboards/${id}/tags`,{tags:[]},headers)).status,400);
    const changed=await put('meta-tags',item.tagsRevision); assert.equal(changed.status,200,JSON.stringify(changed.body));
    assert.equal(changed.headers.etag,`"${changed.body.revision}"`);
    assert.deepEqual((await put('meta-tags',item.tagsRevision)).body,changed.body);
    assert.equal((await put('meta-tags',item.tagsRevision,['outro'])).body.code,'idempotency_conflict');
    assert.equal((await put('stale',item.tagsRevision)).body.code,'revision_conflict');
    assert.equal((await put('long',changed.body.revision,['a'.repeat(257)])).status,400);
    assert.equal((await put('many',changed.body.revision,Array.from({length:51},(_,n)=>`${n}`))).status,400);
    const published=await call('POST',`/v1/dashboards/${id}/publish`,{}, {'idempotency-key':'meta-publish','if-match':'"1"'});
    // Publication requires missing body; it uses inject directly to preserve this contract.
    assert.equal(published.status,400);
    const pub=await w.fastify.inject({method:'POST',url:`/v1/dashboards/${id}/publish`,headers:{authorization:`Bearer ${author}`,'idempotency-key':'meta-publish','if-match':'"1"'}}); assert.equal(pub.statusCode,201);
    assert.deepEqual((await w.get(`/v1/dashboards/${id}`,author)).body,pub.json());
    const filtered=await w.get('/v1/dashboards?owner=me&tag=mensal&sort=modified',author); assert.deepEqual(filtered.body.items.map((x:any)=>x.ref.id),[id]);
    const cursor=(await w.get('/v1/dashboards?sort=name&limit=1',author)).body.nextCursor; assert.ok(cursor);
    assert.equal((await w.get(`/v1/dashboards?sort=modified&limit=1&cursor=${encodeURIComponent(cursor)}`,author)).status,400);
    await w.app.withTenant(A,s=>s.query("INSERT INTO fundacao.user_activity (tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id) VALUES ($1,$2,'carol','favorite','app',$3)",[A,WS1,id]));
    assert.equal((await w.get('/v1/dashboards?sort=relevance',author)).body.items[0].ref.id,id);
    assert.equal((await w.get('/v1/dashboards',reader)).body.items.find((x:any)=>x.ref.id===id).favorite,false);
    assert.equal((await w.get('/v1/dashboards?modifiedSince=2099-01-01T00:00:00Z',author)).body.items.length,0);
    const clear=await put('clear',changed.body.revision,[]); assert.equal(clear.status,200);
    assert.deepEqual((await w.get('/v1/dashboards?tag=mensal',author)).body.items,[]);
    assert.deepEqual((await w.get(`/v1/dashboards/${id}`,author)).body,pub.json(),'tags preserve publication');
    const flags=(await w.testDb.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='fundacao.assets'::regclass")).rows[0]; assert.deepEqual(flags,{relrowsecurity:true,relforcerowsecurity:true});
    await assert.rejects(w.app.withTenant(A,s=>s.query('UPDATE fundacao.assets SET tags=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[A,WS1,id,['x'.repeat(257)]])),(e:any)=>e.code==='23514');
    const otherTenant=await w.app.withTenant('tenant-b',s=>s.query('SELECT tags FROM fundacao.assets WHERE asset_id=$1',[id])); assert.equal(otherTenant.rows.length,0);
    const wrongWorkspace=await w.get('/v1/dashboards?tag=mensal',await w.token({sub:'carol',workspace:'ws-2'})); assert.deepEqual(wrongWorkspace.body.items,[]);
    assert.deepEqual((await migrate(w.testDb.adminUrl)).applied,[]);
    assert.deepEqual(w.unexpected,[]);
  } finally { await w.close(); }
});
