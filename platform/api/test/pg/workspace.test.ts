// Public procurement, tree isolation and integrity, with real API, policy and PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureWorkspaceHome, purgeExpiredTrash, registerQueryFile } from '@datacube/catalog';
import { isValid } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { noParameters } from '@datacube/queries';
import { A, B, WS1, buildWorld, installer } from './world.ts';

test('Workspace: CRUD, inheritance, cursor, immutable query, tombstone and refusals between donos/tenants', async () => {
  const w = await buildWorld();
  try {
    const actor = { principal: installer(A), requestId: 'workspace-test' };
    const homes = await w.app.withTenant(A, async s => {
      const ana = await ensureWorkspaceHome(s, WS1, { subjectId: 'ana', email: 'ana@example.invalid' }, actor);
      const bob = await ensureWorkspaceHome(s, WS1, { subjectId: 'bob', email: 'bob@example.invalid' }, actor);
      return { ana, bob };
    });
    const ana = await w.token({ sub: 'ana' }), bob = await w.token({ sub: 'bob' }), zed = await w.token({ sub: 'zed', tenant: B });
    const call = async (method: 'GET'|'POST'|'PATCH'|'DELETE', url: string, body?: unknown, token = ana, headers: Record<string,string> = {}) => {
      const r = await w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'content-type':'application/json', ...headers } }) });
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, text: r.body, headers: r.headers };
    };
    const folderRef = (id: string) => ({ tenantId: A, workspaceId: WS1, kind: 'folder', id, version: 'r1' });
    const create = async (name: string, parentId = homes.ana.homeId, token = ana) => {
      const r = await call('POST', '/v1/folders', { parent: folderRef(parentId), name }, token, { 'idempotency-key': `create-${name}-${parentId}` });
      assert.equal(r.status, 201, r.text); assert.ok(isValid('WorkspaceEntry', r.body)); return r.body;
    };
    const tree = await call('GET','/v1/workspace');
    assert.equal(tree.status,200,tree.text); assert.ok(isValid('WorkspaceTree',tree.body));
    assert.equal(tree.body.root.name,'Workspace'); assert.equal(tree.body.home.path,'/Users/ana@example.invalid');
    const users = (await call('GET',`/v1/assets/${homes.ana.homeId}`)).body.parent.id;
    const visibleHomes = await call('GET',`/v1/folders/${users}/items`);
    assert.deepEqual(visibleHomes.body.items.map((x: any) => x.name),['Groups','ana@example.invalid']);
    // Tree as in reference: Home with Drafts, Users (Legable Homes and Groups) and Shared; Owner Drafts accepts to rename; Groups remains protected.
    assert.equal(tree.body.users.name,'Users'); assert.equal(tree.body.users.role,'users');
    assert.equal(tree.body.groups.name,'Groups'); assert.equal(tree.body.groups.role,'groups');
    assert.equal(tree.body.drafts.name,'Drafts'); assert.equal(tree.body.drafts.role,'drafts'); assert.equal(tree.body.drafts.path,'/Users/ana@example.invalid/Drafts');
    assert.equal((await call('GET',`/v1/folders/${tree.body.groups.ref.id}/items`)).body.items.length,0);
    assert.equal((await call('POST','/v1/folders',{parent:folderRef(tree.body.groups.ref.id),name:'Time'},ana,{'idempotency-key':'groups-child'})).status,404);
    assert.equal((await call('PATCH',`/v1/assets/${tree.body.drafts.ref.id}`,{name:'Rascunhos'},ana,{'if-match':'"1"'})).status,200);
    assert.equal((await call('PATCH',`/v1/assets/${tree.body.drafts.ref.id}`,{name:'Drafts'},ana,{'if-match':'"2"'})).status,200);
    assert.equal((await call('DELETE',`/v1/folders/${tree.body.drafts.ref.id}`,undefined,ana,{'if-match':'"1"'})).status,409);
    assert.equal((await call('GET','/v1/workspace',undefined,bob)).body.drafts.path,'/Users/bob@example.invalid/Drafts');
    assert.equal((await call('GET',`/v1/folders/${homes.ana.homeId}/items`,undefined,bob)).status,404);
    assert.equal((await call('GET',`/v1/folders/${homes.ana.homeId}/items`,undefined,zed)).status,404);
    assert.equal((await w.fastify.inject({method:'GET',url:'/v1/workspace'})).statusCode,401);
    const projects = await create('Projetos'), archive = await create('Arquivo');
    await create('nome-ocupado');
    await assert.rejects(w.app.withTenant(A,s=>registerQueryFile(s,WS1,{queryId:'nome-ocupado',ownerSubjectId:'ana',parentId:homes.ana.homeId,createdAt:new Date()},actor)),(error: any)=>error.status===409);
    const duplicate = await call('POST','/v1/folders',{parent:folderRef(homes.ana.homeId),name:'Arquivo'},ana,{'idempotency-key':'duplicate'});
    assert.equal(duplicate.status,409,duplicate.text);
    assert.deepEqual(duplicate.body.details, [{ field: 'name', reason: 'conflict' }]);
    const replay = await create('Arquivo'); assert.equal(replay.ref.id,archive.ref.id);
    const first = await call('GET',`/v1/folders/${homes.ana.homeId}/items?limit=1`);
    assert.ok(isValid('FolderPage',first.body)); assert.equal(first.body.items.length,1); assert.ok(first.body.nextCursor);
    const second = await call('GET',`/v1/folders/${homes.ana.homeId}/items?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    assert.equal(second.status,200,second.text); assert.notEqual(second.body.items[0].ref.id,first.body.items[0].ref.id);
    assert.equal((await call('GET',`/v1/folders/${projects.ref.id}/items?cursor=${encodeURIComponent(first.body.nextCursor)}`)).status,400);
    const stale = await call('PATCH',`/v1/assets/${projects.ref.id}`,{name:'Velha'},ana,{'if-match':'"9"'}); assert.equal(stale.status,409);
    const renamed = await call('PATCH',`/v1/assets/${projects.ref.id}`,{name:'Projetos ativos'},ana,{'if-match':'"1"'});
    assert.equal(renamed.status,200,renamed.text); assert.equal(renamed.headers.etag,'"2"');
    const child = await create('Filha',projects.ref.id);
    await w.testDb.admin.query(`INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification)
      SELECT $1,$2,'deep-'||n,'folder',CASE WHEN n=1 THEN $3 ELSE 'deep-'||(n-1) END,'Nível '||n,'ana','internal' FROM generate_series(1,124) n`,[A,WS1,homes.ana.homeId]);
    assert.equal((await call('PATCH',`/v1/assets/${projects.ref.id}`,{parent:folderRef('deep-124')},ana,{'if-match':'"2"'})).status,409);
    assert.equal((await call('PATCH',`/v1/assets/${projects.ref.id}`,{parent:folderRef(child.ref.id)},ana,{'if-match':'"2"'})).status,409);
    assert.equal((await call('PATCH',`/v1/assets/${child.ref.id}`,{parent:folderRef(homes.bob.homeId)},ana,{'if-match':'"1"'})).status,404);
    assert.equal((await call('PATCH',`/v1/assets/${homes.ana.homeId}`,{name:'Outra'},ana,{'if-match':'"1"'})).status,403);
    assert.equal((await call('POST','/v1/folders',{name:'../escape',parent:folderRef(homes.ana.homeId)},ana,{'idempotency-key':'escape'})).status,400);
    const concurrent = await create('Concorrente');
    const races = await Promise.all([
      call('PATCH',`/v1/assets/${concurrent.ref.id}`,{name:'Concorrente renomeada'},ana,{'if-match':'"1"'}),
      call('POST',`/v1/assets/${concurrent.ref.id}/versions`,{branch:'main',parent:null,manifestDigest:`sha256:${'b'.repeat(64)}`,publish:false},ana,{'if-match':'"1"','idempotency-key':'concurrent-version'}),
    ]);
    assert.equal(races.filter(r=>r.status===200||r.status===201).length,1);
    assert.equal(races.filter(r=>r.status===409).length,1);
    // Preexisting and immutable content; moving only moves fundacao.assets.
    await w.testDb.admin.query(`INSERT INTO transformacao.queries (tenant_id,workspace_id,query_id,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by)
      VALUES ($1,$2,'q-workspace',1,'SELECT 1','duckdb',$4,$5,'published',$3,'ana')`, [A,WS1,`sha256:${'a'.repeat(64)}`,JSON.stringify(noParameters()),JSON.stringify([{tenantId:A,workspaceId:WS1,kind:'dataset',id:'ds-sales',version:'current'}])]);
    await w.app.withTenant(A,s=>registerQueryFile(s,WS1,{queryId:'q-workspace',ownerSubjectId:'ana',parentId:projects.ref.id,createdAt:new Date()},actor));
    const before = (await w.testDb.admin.query("SELECT * FROM transformacao.queries WHERE query_id='q-workspace'")).rows;
    assert.equal((await call('GET','/v1/queries/q-workspace')).status,200);
    const moved = await call('PATCH','/v1/assets/q-workspace',{parent:folderRef(archive.ref.id),name:'Consulta salva'},ana,{'if-match':'"1"'});
    assert.equal(moved.status,200,moved.text); assert.equal(moved.body.path,'/Users/ana@example.invalid/Arquivo/Consulta salva');
    assert.deepEqual((await w.testDb.admin.query("SELECT * FROM transformacao.queries WHERE query_id='q-workspace'")).rows,before);
    assert.equal((await call('GET','/v1/assets/q-workspace',undefined,bob)).status,404);
    // Share by existing policy mechanism, and revoke without copying grants for children.
    await w.app.withTenant(A, async s => { await publishPolicy(s,{actor:actor.principal,requestId:'share'}, {policyId:'share-archive',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:archive.ref.id},operations:['read','write']}); });
    assert.equal((await call('GET','/v1/assets/q-workspace',undefined,bob)).status,200);
    assert.equal((await call('GET','/v1/queries/q-workspace',undefined,bob)).status,200);
    const search = await call('GET','/v1/search?q=Consulta',undefined,bob); assert.equal(search.status,200,search.text); assert.equal(search.body.items[0].resource.id,'q-workspace');
    await w.app.withTenant(A, s => publishPolicy(s,{actor:actor.principal,requestId:'revoke'}, {policyId:'share-archive',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:archive.ref.id},operations:['read','write'],expiresAt:new Date(0)}));
    assert.equal((await call('GET','/v1/assets/q-workspace',undefined,bob)).status,404);
    assert.deepEqual((await call('GET','/v1/search?q=Consulta',undefined,bob)).body.items,[]);
    // A son of another owner blocks the entire exclusion, including from his parent.
    await w.app.withTenant(A,s=>registerQueryFile(s,WS1,{queryId:'q-bob',ownerSubjectId:'bob',parentId:projects.ref.id,createdAt:new Date()},actor));
    assert.equal((await call('DELETE',`/v1/folders/${projects.ref.id}`,undefined,ana,{'if-match':'"2"'})).status,409);
    assert.equal((await call('GET',`/v1/assets/${child.ref.id}`)).status,200);
    const deleted = await call('DELETE',`/v1/folders/${archive.ref.id}`,undefined,ana,{'if-match':'"1"'});
    assert.equal(deleted.status,204,deleted.text);
    assert.equal((await call('GET','/v1/assets/q-workspace')).status,404);
    assert.equal((await call('GET','/v1/queries/q-workspace')).status,404);
    assert.deepEqual((await call('GET','/v1/queries')).body.items,[]);
    assert.deepEqual((await call('GET','/v1/search?q=Consulta')).body.items,[]);
    assert.deepEqual((await w.testDb.admin.query("SELECT * FROM transformacao.queries WHERE query_id='q-workspace'")).rows,before);
    assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE resource_id='q-workspace'")).rows[0].n,0);
    // Trash: to delete is to move to the Recycle Bin of those who deleted (without ledger); to restore back to the original place, with what was inside.
    const trash = await call('GET','/v1/trash');
    assert.equal(trash.status,200,trash.text); assert.ok(isValid('TrashPage',trash.body));
    assert.deepEqual(trash.body.items.map((x: any) => [x.name,x.kind,x.path,x.contains,x.ownerSubjectId]),[['Arquivo','folder','/Users/ana@example.invalid',2,'ana']]);
    assert.deepEqual((await call('GET','/v1/trash',undefined,bob)).body,{items:[],nextCursor:null,trashRetentionDays:30});
    assert.equal((await call('POST',`/v1/trash/${archive.ref.id}/restore`,undefined,bob,{'idempotency-key':'r-bob'})).status,404);
    assert.equal((await call('GET','/v1/trash?limit=0')).status,400);
    const restored = await call('POST',`/v1/trash/${archive.ref.id}/restore`,undefined,ana,{'idempotency-key':'r-ana'});
    assert.equal(restored.status,200,restored.text); assert.ok(isValid('WorkspaceEntry',restored.body)); assert.equal(restored.body.path,'/Users/ana@example.invalid/Arquivo');
    assert.equal((await call('GET','/v1/assets/q-workspace')).status,200);
    assert.equal((await call('GET','/v1/queries/q-workspace')).status,200);
    assert.deepEqual((await call('GET','/v1/trash')).body.items,[]);
    assert.equal((await call('POST',`/v1/trash/${archive.ref.id}/restore`,undefined,ana,{'idempotency-key':'r-ana-2'})).status,404);
    // Parent also erased: the child returns to the Home; busy name wins suffix; purged (ledger) never returns.
    const pai = await create('Pai'), filho = await create('Filho',pai.ref.id);
    assert.equal((await call('DELETE',`/v1/folders/${filho.ref.id}`,undefined,ana,{'if-match':'"1"'})).status,204);
    assert.equal((await call('DELETE',`/v1/folders/${pai.ref.id}`,undefined,ana,{'if-match':'"1"'})).status,204);
    assert.deepEqual((await call('GET','/v1/trash')).body.items.map((x: any) => [x.name,x.path]).sort(),[['Filho','/Users/ana@example.invalid/Pai'],['Pai','/Users/ana@example.invalid']]);
    await create('Filho');
    const fallback = await call('POST',`/v1/trash/${filho.ref.id}/restore`,undefined,ana,{'idempotency-key':'r-filho'});
    assert.equal(fallback.status,200,fallback.text); assert.equal(fallback.body.path,'/Users/ana@example.invalid/Filho (1)');
    await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES ($1,$2,'folder',$3,'retention')",[A,WS1,pai.ref.id]);
    assert.deepEqual((await call('GET','/v1/trash')).body.items,[]);
    assert.equal((await call('POST',`/v1/trash/${pai.ref.id}/restore`,undefined,ana,{'idempotency-key':'r-pai'})).status,404);
    // Recycle Bin: Permanently delete (one item), Empty Trash and 30 days. File Rename in tira-o Drafts there.
    const lixo1 = await create('Lixo1'), lixo2 = await create('Lixo2'), lixo3 = await create('Lixo3');
    for (const f of [lixo1,lixo2,lixo3]) assert.equal((await call('DELETE',`/v1/folders/${f.ref.id}`,undefined,ana,{'if-match':'"1"'})).status,204);
    assert.equal((await call('DELETE',`/v1/trash/${lixo1.ref.id}`,undefined,bob)).status,404);
    assert.equal((await call('DELETE',`/v1/trash/${lixo1.ref.id}`)).status,204);
    assert.equal((await call('DELETE',`/v1/trash/${lixo1.ref.id}`)).status,404);
    assert.equal((await call('POST',`/v1/trash/${lixo1.ref.id}/restore`,undefined,ana,{'idempotency-key':'r-l1'})).status,404);
    assert.equal((await w.testDb.admin.query("SELECT reason FROM fundacao.deletion_ledger WHERE resource_id=$1",[lixo1.ref.id])).rows[0].reason,'user_request');
    await w.testDb.admin.query("UPDATE fundacao.assets SET deleted_at=now()-interval '31 days' WHERE asset_id=$1",[lixo2.ref.id]);
    assert.deepEqual((await call('GET','/v1/trash')).body.items.map((x: any) => x.name),['Lixo3']);
    assert.equal((await call('POST',`/v1/trash/${lixo2.ref.id}/restore`,undefined,ana,{'idempotency-key':'r-l2'})).status,404);
    const purged = await w.app.withTenant(A, s => purgeExpiredTrash(s, WS1, actor));
    assert.deepEqual(purged,[lixo2.ref.id]);
    assert.deepEqual(await w.app.withTenant(A, s => purgeExpiredTrash(s, WS1, actor)),[]);
    assert.equal((await w.testDb.admin.query("SELECT reason FROM fundacao.deletion_ledger WHERE resource_id=$1",[lixo2.ref.id])).rows[0].reason,'retention');
    assert.equal((await call('DELETE','/v1/trash',undefined,bob)).status,204);
    assert.equal((await call('GET','/v1/trash')).body.items.length,1);
    assert.equal((await call('DELETE','/v1/trash')).status,204);
    assert.deepEqual((await call('GET','/v1/trash')).body.items,[]);
    assert.equal((await call('DELETE','/v1/trash')).status,204);
    // Move to Trash for the new route (DAT-55): requires Idempotency-Key and write; appears in Trash with type; Restore returns; the delete API does not pass through here.
    await w.app.withTenant(A, s => registerQueryFile(s, WS1, { queryId: 'q-lixo', ownerSubjectId: 'ana', parentId: homes.ana.homeId, createdAt: new Date() }, actor));
    assert.equal((await call('POST','/v1/assets/q-lixo/trash')).status,400);
    assert.equal((await call('POST','/v1/assets/q-lixo/trash',undefined,bob,{'idempotency-key':'t-bob'})).status,404);
    assert.equal((await call('POST','/v1/assets/q-lixo/trash',undefined,ana,{'idempotency-key':'t-rev','if-match':'"9"'})).status,409);
    const sent = await call('POST','/v1/assets/q-lixo/trash',undefined,ana,{'idempotency-key':'t-ana'});
    assert.equal(sent.status,200,sent.text); assert.ok(isValid('WorkspaceEntry',sent.body));
    assert.deepEqual([sent.body.kind,sent.body.ref.id],['query','q-lixo']);
    assert.equal((await call('POST','/v1/assets/q-lixo/trash',undefined,ana,{'idempotency-key':'t-ana-2'})).status,404);
    assert.equal((await call('POST',`/v1/assets/${homes.ana.homeId}/trash`,undefined,ana,{'idempotency-key':'t-home'})).status,404);
    assert.ok(!(await call('GET',`/v1/folders/${homes.ana.homeId}/items`)).body.items.some((x: any) => x.name === 'q-lixo'));
    assert.deepEqual((await call('GET','/v1/trash')).body.items.map((x: any) => [x.name,x.kind,x.path,x.contains]),[['q-lixo','query','/Users/ana@example.invalid',1]]);
    assert.equal((await call('POST','/v1/trash/q-lixo/restore',undefined,ana,{'idempotency-key':'r-q'})).status,200);
    assert.ok((await call('GET',`/v1/folders/${homes.ana.homeId}/items`)).body.items.some((x: any) => x.name === 'q-lixo'));
    assert.deepEqual((await call('GET','/v1/trash')).body.items,[]);
    await w.app.withTenant(A, s => registerQueryFile(s, WS1, { queryId: 'rascunho-1', ownerSubjectId: 'ana', parentId: null, createdAt: new Date() }, actor));
    const draftRow = (await call('GET',`/v1/folders/${tree.body.drafts.ref.id}/items`)).body.items.find((x: any) => x.name === 'rascunho-1');
    assert.ok(draftRow, 'new consultation starts in Drafts');
    const renamedDraft = await call('PATCH',`/v1/assets/${draftRow.ref.id}`,{name:'Relatorio final'},ana,{'if-match':`"${draftRow.revision}"`});
    assert.equal(renamedDraft.status,200,renamedDraft.text); assert.equal(renamedDraft.body.path,'/Users/ana@example.invalid/Relatorio final');
    assert.equal((await call('GET',`/v1/folders/${tree.body.drafts.ref.id}/items`)).body.items.some((x: any) => x.name === 'Relatorio final'),false);
    // Shared with me: comes from policy rules with exact id (direct or by group); never what is of itself, nor Shared.
    assert.deepEqual((await call('GET','/v1/shared-with-me',undefined,bob)).body,{items:[],nextCursor:null});
    const partilha = await create('Partilha');
    await w.app.withTenant(A, s => publishPolicy(s,{actor:installer(A),requestId:'share-bob'},{policyId:'share-bob-1',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:partilha.ref.id},operations:['read']}));
    const sharedBob = await call('GET','/v1/shared-with-me',undefined,bob);
    assert.equal(sharedBob.status,200,sharedBob.text); assert.ok(isValid('SharedWithMePage',sharedBob.body));
    assert.deepEqual(sharedBob.body.items.map((x: any) => [x.name,x.kind,x.ownerSubjectId,x.path]),[['Partilha','folder','ana',null]]);
    assert.deepEqual((await call('GET','/v1/shared-with-me')).body,{items:[],nextCursor:null});
    await w.testDb.admin.query("UPDATE fundacao.policies SET created_at=now()-interval '91 days' WHERE policy_id='share-bob-1'");
    assert.deepEqual((await call('GET','/v1/shared-with-me',undefined,bob)).body,{items:[],nextCursor:null});
    // Format and cursor.
    const shared = await call('GET','/v1/shared-with-me');
    assert.equal(shared.status,200); assert.ok(isValid('SharedWithMePage',shared.body));
    assert.equal((await call('GET','/v1/shared-with-me?cursor=abc')).status,400);
    assert.equal((await w.fastify.inject({method:'GET',url:'/v1/trash'})).statusCode,401);
    assert.equal((await w.testDb.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='fundacao.assets'::regclass")).rows[0].relforcerowsecurity,true);
    assert.deepEqual(w.unexpected,[]);
  } finally { await w.close(); }
});
