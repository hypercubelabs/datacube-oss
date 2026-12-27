// CAT-08 (DAT-248, slice 2): Clean Room notebooks with versions, single executable and approval of all, by the actual routes with disposable PostgreSQL.
// Three tenants: A (owner), B (collaborator) and C (outside). Nothing executes; execution is the slice 3.
import test from 'node:test';
import assert from 'node:assert/strict';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {A,B,WS,dat100World} from './dat100-world.ts';

const denied=(e:unknown)=>(e as {code?:string}).code==='42501';
const C='dat100-c';
const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});

test('Clean Rooms: notebooks with versions, single executable, approval of all, 10/10 limits, auto-aprovation, visibility and audit',async t=>{
 const w=await dat100World();t.after(()=>w.close());
 const root='/v1/clean-rooms';
 await w.app.withTenant(C,async s=>{
  const admin=adminContext(C,WS);
  await grantMembership(s,admin,{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admin']});
 });
 const in_=(tenant:string)=>(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,who:string,body?:unknown,headers:Record<string,string>={})=>w.call(method,url,body,who,headers,tenant,WS);
 const a=in_(A),b=in_(B),c=in_(C);
 const etag=(r:{headers:Record<string,unknown>})=>({'if-match':String(r.headers.etag)});
 const idB=(await b('GET',root+'/context','admin')).json().sharingIdentifier as string;
 await a('GET',root+'/context','ana');
 const sql=(tenant:string,text:string,values:unknown[]=[])=>w.app.withTenant(tenant,s=>s.query(text,values));
 const tables=['clean_room_notebooks','clean_room_notebook_versions','clean_room_notebook_reviews','clean_room_auto_approvals'];

 const made=(await a('POST',root,'ana',{name:'retail',collaborators:[{sharingIdentifier:idB,alias:'partner'}]})).json();
 const pendingRoom=(await a('POST',root,'ana',{name:'pending_room',collaborators:[{sharingIdentifier:idB,alias:'partner'}]})).json();
 const room=root+'/'+made.id;
 assert.equal((await b('POST',room+'/accept','admin')).statusCode,200);
 let nb:any,created:any;

 await t.test('Creates notebook with B executable; executable needs to be active collaborator; replay by same key',async()=>{
  const body={name:'regional',language:'sql',content:'SELECT region, count(*) FROM creator.sales GROUP BY region',executorAlias:'partner'};
  assert.equal((await a('POST',room+'/notebooks','ana',{...body,executorAlias:'ghost'})).statusCode,404,'executor inexistente');
  assert.equal((await a('POST',room+'/notebooks','ana',{...body,language:'scala'})).statusCode,400);
  created=await a('POST',room+'/notebooks','ana',body,{'idempotency-key':'nb-1'});
  assert.equal(created.statusCode,201,created.body);nb=created.json();
  assert.equal(nb.version.versionNo,1);assert.equal(nb.version.executorAlias,'partner');assert.equal(nb.authorAlias,'creator');
  assert.deepEqual(nb.version.approval,{state:'pending',required:['partner'],approved:[],rejected:[],pending:['partner']});
  assert.match(nb.version.digest,/^sha256:[a-f0-9]{64}$/);
  const replay=await a('POST',room+'/notebooks','ana',body,{'idempotency-key':'nb-1'});
  assert.equal(replay.json().id,nb.id,'Same key, same notebook');
  assert.equal((await a('POST',room+'/notebooks','ana',{...body,content:'SELECT 2'})).statusCode,409,'name repeated');
  // Executor who is only invited: refused by API and database.
  const pendingBody={...body,executorAlias:'partner'};
  assert.equal((await a('POST',root+'/'+pendingRoom.id+'/notebooks','ana',pendingBody)).statusCode,404,'pending guest does not execute');
  await assert.rejects(sql(A,"INSERT INTO dados.clean_room_notebook_versions(room_id,notebook_id,version_no,language,content,content_digest,executor_tenant_id,executor_workspace_id,created_by_tenant_id,created_by_workspace_id,created_by) VALUES($1,$2,2,'sql','x',$3,$4,'default',$5,'default','ana')",[made.id,nb.id,'sha256:'+'0'.repeat(64),'fake-0',A]),denied,'executor fora da sala');
 });

 await t.test('C sees nothing; the pending guest does not read the content, nor does the database',async()=>{
  for(const url of ['/notebooks','/notebooks/'+nb.id,'/notebooks/'+nb.id+'/versions','/notebooks/'+nb.id+'/versions/1','/notebooks/'+nb.id+'/versions/1/reviews','/auto-approval'])assert.equal((await c('GET',room+url,'admin')).statusCode,404,url);
  assert.equal((await c('POST',room+'/notebooks','admin',{name:'x',language:'sql',content:'x',executorAlias:'creator'})).statusCode,404);
  assert.equal((await c('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','admin',{decision:'approve'})).statusCode,404);
  for(const table of tables)assert.equal((await sql(C,`SELECT 1 FROM dados.${table}`)).rowCount,0,'C: '+table);
  // Room with the invitation still pending: A has notebook (executor himself); B only has the invitation.
  const mine=await a('POST',root+'/'+pendingRoom.id+'/notebooks','ana',{name:'solo',language:'python',content:'print(1)',executorAlias:'creator'});
  assert.equal(mine.statusCode,201,mine.body);assert.equal(mine.json().version.approval.state,'approved','without other active collaborators, the author suffices');
  for(const url of ['/notebooks','/notebooks/'+mine.json().id,'/notebooks/'+mine.json().id+'/versions','/auto-approval'])assert.equal((await b('GET',root+'/'+pendingRoom.id+url,'admin')).statusCode,404,'pendente '+url);
  for(const table of tables)assert.equal((await sql(B,`SELECT 1 FROM dados.${table} WHERE room_id=$1`,[pendingRoom.id])).rowCount,0,'pendente no banco: '+table);
  assert.equal((await sql(B,'SELECT 1 FROM dados.clean_room_notebook_versions WHERE content LIKE $1',['%print%'])).rowCount,0,'code doesn\'t leak');
 });

 await t.test('B (active co-worker) reads the code and approves; the version is approved',async()=>{
  const seen=await b('GET',room+'/notebooks/'+nb.id,'admin');assert.equal(seen.statusCode,200,seen.body);
  assert.equal(seen.json().version.content,nb.version.content);
  assert.equal((await b('GET',room+'/notebooks','admin')).json().items[0].approval.state,'pending');
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','ana',{decision:'approve'})).statusCode,404,'without BROWSE');
  const done=await b('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','admin',{decision:'approve',comment:'Revisado'},{'idempotency-key':'rv-1'});
  assert.equal(done.statusCode,201,done.body);
  assert.equal(done.json().approval.state,'approved');assert.deepEqual(done.json().approval.approved,['partner']);
  assert.equal(done.json().reviews[0].comment,'Revisado');assert.equal(done.json().reviews[0].auto,false);
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','admin',{decision:'approve',comment:'Revisado'},{'idempotency-key':'rv-1'})).json().reviews.length,1,'replay does not duplicate');
  assert.equal((await a('GET',room+'/notebooks/'+nb.id,'ana')).json().version.approval.state,'approved');
 });

 await t.test('edit creates v2 and zeros approvals; exchange the executable as well; rejection is valid until further approval',async()=>{
  const cur=await a('GET',room+'/notebooks/'+nb.id,'ana');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'SELECT 2'},{'if-match':'"9"'})).statusCode,409,'If-Match velho');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{},etag(cur))).statusCode,400,'no change');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:nb.version.content},etag(cur))).statusCode,409,'same content and even executable');
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions','admin',{content:'SELECT 3'},etag(cur))).statusCode,403,'only the author edits');
  const v2=await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'SELECT 2'},etag(cur));
  assert.equal(v2.statusCode,201,v2.body);assert.equal(v2.json().currentVersion,2);assert.equal(v2.json().version.approval.state,'pending');assert.deepEqual(v2.json().version.reviews,[]);
  const history=(await a('GET',room+'/notebooks/'+nb.id+'/versions','ana')).json().items;
  assert.deepEqual(history.map((v:any)=>[v.versionNo,v.approval.state]),[[2,'pending'],[1,'approved']],'v1 guard the review of it');
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','admin',{decision:'approve'})).statusCode,409,'only the latest version gets revision');
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/9/reviews','admin',{decision:'approve'})).statusCode,404);
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/2/reviews','admin',{decision:'approve'})).json().approval.state,'approved');
  // Exchange of executor (for the author himself): new version, zero approvals.
  const swap=await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{executorAlias:'creator'},etag(v2));
  assert.equal(swap.statusCode,201,swap.body);assert.equal(swap.json().currentVersion,3);assert.equal(swap.json().version.executorAlias,'creator');assert.equal(swap.json().version.approval.state,'pending');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{executorAlias:'ghost'},etag(swap))).statusCode,404);
  // Reviewed rejection; the last decision of the collaborator is what is worth.
  const rej=await b('POST',room+'/notebooks/'+nb.id+'/versions/3/reviews','admin',{decision:'reject',comment:'Agrupa por coluna sensível'});
  assert.equal(rej.statusCode,201,rej.body);assert.equal(rej.json().approval.state,'rejected');assert.deepEqual(rej.json().approval.rejected,['partner']);
  const list=(await a('GET',room+'/notebooks/'+nb.id+'/versions/3/reviews','ana')).json().items;
  assert.deepEqual(list.map((r:any)=>[r.collaboratorAlias,r.decision,r.comment]),[['partner','reject','Agrupa por coluna sensível']]);
  assert.equal((await a('GET',room+'/notebooks','ana')).json().items[0].approval.state,'rejected');
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/3/reviews','admin',{decision:'approve'})).json().approval.state,'approved');
  // The author also rejects the version itself and then needs to approve again.
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions/3/reviews','ana',{decision:'reject'})).json().approval.state,'rejected');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions/3/reviews','ana',{decision:'approve'})).json().approval.state,'approved');
 });

 await t.test('limits: 10 versions per notebook and 10 revisions per contributor in each version (reject is not blocked)',async()=>{
  let cur=await a('GET',room+'/notebooks/'+nb.id,'ana');
  for(let n=cur.json().currentVersion+1;n<=10;n++){
   const next=await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'SELECT '+(10+n)},etag(cur));
   assert.equal(next.statusCode,201,next.body);cur=next;
  }
  assert.equal(cur.json().currentVersion,10);
  const over=await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'SELECT 99'},etag(cur));
  assert.equal(over.statusCode,422,over.body);
  for(let n=1;n<=10;n++)assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/10/reviews','admin',{decision:n%2?'approve':'reject',comment:'rodada '+n})).statusCode,201,'revisão '+n);
  const ten=await b('POST',room+'/notebooks/'+nb.id+'/versions/10/reviews','admin',{decision:'approve'});
  assert.equal(ten.statusCode,422,ten.body);
  const reject=await b('POST',room+'/notebooks/'+nb.id+'/versions/10/reviews','admin',{decision:'reject',comment:'ainda posso rejeitar'});
  assert.equal(reject.statusCode,201,reject.body);assert.equal(reject.json().approval.state,'rejected');
 });

 await t.test('auto-aprovation: Executor rule alone approves new versions; no rule waits again',async()=>{
  assert.deepEqual((await b('GET',room+'/auto-approval','admin')).json().items,[]);
  assert.equal((await b('PUT',room+'/auto-approval','admin',{runnerAlias:'ghost'})).statusCode,404);
  assert.equal((await b('PUT',room+'/auto-approval','admin',{runnerAlias:'partner',authorAlias:'partner'})).statusCode,400,'not for laptops themselves');
  const set=await b('PUT',room+'/auto-approval','admin',{runnerAlias:'partner',authorAlias:null});
  assert.equal(set.statusCode,200,set.body);assert.equal(set.json().runnerAlias,'partner');
  assert.deepEqual((await a('GET',room+'/auto-approval','ana')).json().items,[],'The rule is who created it.');
  const auto=await a('POST',room+'/notebooks','ana',{name:'auto_nb',language:'python',content:'print("x")',executorAlias:'partner'});
  assert.equal(auto.statusCode,201,auto.body);
  assert.equal(auto.json().version.approval.state,'approved');assert.equal(auto.json().version.reviews[0].auto,true);assert.equal(auto.json().version.reviews[0].collaboratorAlias,'partner');
  // Executor different from the one named in the rule: does not approve alone.
  const other=await a('POST',room+'/notebooks/'+auto.json().id+'/versions','ana',{executorAlias:'creator'},etag(auto));
  assert.equal(other.json().version.approval.state,'pending');
  assert.equal((await b('DELETE',room+'/auto-approval','admin')).statusCode,204);
  const later=await a('POST',room+'/notebooks/'+auto.json().id+'/versions','ana',{executorAlias:'partner'},etag(other));
  assert.equal(later.json().version.approval.state,'pending','without the rule, wait for the review');
  await assert.rejects(sql(B,"INSERT INTO dados.clean_room_notebook_reviews(room_id,notebook_id,version_no,tenant_id,workspace_id,review_no,decision,auto) VALUES($1,$2,1,$3,$4,9,'approve',true)",[made.id,auto.json().id,B,WS]),denied,'ninguém forja aprovação automática');
 });

 await t.test('delete: author or owner only; B (not author, not owner) receives 403; audit records everything; touch only with active contributor',async()=>{
  const cur=await a('GET',room+'/notebooks/'+nb.id,'ana');
  assert.equal((await b('DELETE',room+'/notebooks/'+nb.id,'admin',undefined,etag(cur))).statusCode,403);
  assert.equal((await c('DELETE',room+'/notebooks/'+nb.id,'admin',undefined,etag(cur))).statusCode,404);
  assert.equal((await a('DELETE',room+'/notebooks/'+nb.id,'ana',undefined,{'if-match':'"1"'})).statusCode,409);
  assert.equal((await a('DELETE',room+'/notebooks/'+nb.id,'ana',undefined,etag(cur))).statusCode,204);
  assert.equal((await a('GET',room+'/notebooks/'+nb.id,'ana')).statusCode,404);
  for(const table of ['clean_room_notebook_versions','clean_room_notebook_reviews'])assert.equal((await w.db.admin.query(`SELECT 1 FROM dados.${table} WHERE notebook_id=$1`,[nb.id])).rowCount,0,table+' saiu em cascata');
  const kinds=(await b('GET',room+'/events','admin')).json().items.map((e:any)=>e.kind);
  for(const kind of ['notebook_added','version_created','review_submitted','notebook_removed','auto_approval_changed'])assert.ok(kinds.includes(kind),kind);
  // P3 of the slice 1: the guest does not go up the room review; the active collaborator rises.
  const before=(await a('GET',root+'/'+pendingRoom.id,'ana')).json().revision;
  await sql(B,'SELECT dados.clean_room_touch($1::uuid)',[pendingRoom.id]);
  assert.equal((await a('GET',root+'/'+pendingRoom.id,'ana')).json().revision,before,'guest pending does not touch the room');
  const roomBefore=(await a('GET',room,'ana')).json().revision;
  await sql(B,'SELECT dados.clean_room_touch($1::uuid)',[made.id]);
  assert.equal((await a('GET',room,'ana')).json().revision,roomBefore+1,'colaborador ativo toca');
  // Exit takes the notebooks, revisions and rules of the collaborator; delete the room cleans the rest.
  assert.equal((await b('POST',room+'/leave','admin')).statusCode,204);
  assert.equal((await w.db.admin.query('SELECT 1 FROM dados.clean_room_notebook_reviews WHERE room_id=$1 AND tenant_id=$2',[made.id,B])).rowCount,0);
  const now=await a('GET',room,'ana');
  assert.equal((await a('DELETE',room,'ana',undefined,etag(now))).statusCode,204);
  for(const table of tables)assert.equal((await w.db.admin.query(`SELECT 1 FROM dados.${table} WHERE room_id=$1`,[made.id])).rowCount,0,table+' apagado com a sala');
 });
});

test('Clean Rooms: 256 KiB limit in bytes and without NUL, direct insertion denied, auto-aprovation only in the version transaction, several reviewers',async t=>{
 const w=await dat100World();t.after(()=>w.close());
 const root='/v1/clean-rooms',D='dat100-d';
 await w.app.withTenant(D,async s=>{await grantMembership(s,adminContext(D,WS),{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admin']});});
 const in_=(tenant:string)=>(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,who:string,body?:unknown,headers:Record<string,string>={})=>w.call(method,url,body,who,headers,tenant,WS);
 const a=in_(A),b=in_(B),d=in_(D);
 const etag=(r:{headers:Record<string,unknown>})=>({'if-match':String(r.headers.etag)});
 const sql=(tenant:string,text:string,values:unknown[]=[])=>w.app.withTenant(tenant,s=>s.query(text,values));
 const idB=(await b('GET',root+'/context','admin')).json().sharingIdentifier as string,idD=(await d('GET',root+'/context','admin')).json().sharingIdentifier as string;
 await a('GET',root+'/context','ana');
 const made=(await a('POST',root,'ana',{name:'trio',collaborators:[{sharingIdentifier:idB,alias:'partner'},{sharingIdentifier:idD,alias:'third'}]})).json();
 const room=root+'/'+made.id;
 assert.equal((await b('POST',room+'/accept','admin')).statusCode,200);assert.equal((await d('POST',room+'/accept','admin')).statusCode,200);
 const body={name:'trio_nb',language:'sql',content:'SELECT 1',executorAlias:'partner'};
 let nb:any;

 await t.test('limit in bytes (not characters) and NUL return 400 with field, never 500',async()=>{
  const emojis='😀'.repeat(70000); // 140 mil caracteres, 280 mil bytes
  const big=await a('POST',room+'/notebooks','ana',{...body,content:emojis});
  assert.equal(big.statusCode,400,big.body);assert.ok(big.body.includes('content'));
  assert.equal((await a('POST',room+'/notebooks','ana',{...body,content:'SELECT \u0000 1'})).statusCode,400,'NUL in content');
  assert.equal((await a('POST',room+'/notebooks','ana',{...body,name:'a\u0000b'})).statusCode,400,'NUL in name');
  const ok=await a('POST',room+'/notebooks','ana',{...body,content:'é'.repeat(131072)}); // Exactly 262144 bytes
  assert.equal(ok.statusCode,201,ok.body);
  assert.equal((await a('DELETE',room+'/notebooks/'+ok.json().id,'ana',undefined,etag(ok))).statusCode,204);
  nb=(await a('POST',room+'/notebooks','ana',body)).json();
  const cur=await a('GET',room+'/notebooks/'+nb.id,'ana');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:emojis},etag(cur))).statusCode,400,'above limit version');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'x\u0000'},etag(cur))).statusCode,400,'NUL in version');
  assert.equal((await b('POST',room+'/notebooks/'+nb.id+'/versions/1/reviews','admin',{decision:'approve',comment:'ok\u0000'})).statusCode,400,'NUL in comment');
 });

 await t.test('Direct SQL: only the author inserts version and only the current version receives revision',async()=>{
  const cur=await a('GET',room+'/notebooks/'+nb.id,'ana');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'SELECT 2'},etag(cur))).statusCode,201);
  await assert.rejects(sql(B,"INSERT INTO dados.clean_room_notebook_versions(room_id,notebook_id,version_no,language,content,content_digest,executor_tenant_id,executor_workspace_id,created_by_tenant_id,created_by_workspace_id,created_by) VALUES($1,$2,3,'sql','x',$3,$4,$5,$4,$5,'admin')",[made.id,nb.id,'sha256:'+'1'.repeat(64),B,WS]),denied,'B não insere versão em notebook de A');
  await assert.rejects(sql(B,"INSERT INTO dados.clean_room_notebook_reviews(room_id,notebook_id,version_no,tenant_id,workspace_id,review_no,decision,subject_id) VALUES($1,$2,1,$3,$4,1,'approve','admin')",[made.id,nb.id,B,WS]),denied,'revisão em versão antiga');
  await sql(B,"INSERT INTO dados.clean_room_notebook_reviews(room_id,notebook_id,version_no,tenant_id,workspace_id,review_no,decision,subject_id) VALUES($1,$2,2,$3,$4,1,'reject','admin')",[made.id,nb.id,B,WS]);
  await sql(B,'DELETE FROM dados.clean_room_notebook_reviews WHERE notebook_id=$1',[nb.id]);
  assert.equal((await d('GET',room+'/notebooks/'+nb.id+'/versions','admin')).json().items.length,2,'Nothing else occupied the spot');
 });

 await t.test('auto-aprovation does not apply after: rule created after version does not approve it',async()=>{
  assert.equal((await b('PUT',room+'/auto-approval','admin',{runnerAlias:'partner',authorAlias:null})).statusCode,200);
  const applied=await sql(A,'SELECT dados.clean_room_apply_auto_approvals($1::uuid,$2::uuid,2) AS n',[made.id,nb.id]);
  assert.equal(applied.rows[0]!.n,0,'out of the version transaction saves nothing');
  assert.equal((await a('GET',room+'/notebooks/'+nb.id,'ana')).json().version.reviews.length,0);
  assert.equal((await b('DELETE',room+'/auto-approval','admin')).statusCode,204);
 });

 await t.test('three active collaborators: all but the author approve; who leaves after approving',async()=>{
  const v=(who:typeof b,user:string,no:number,decision='approve')=>who('POST',room+'/notebooks/'+nb.id+'/versions/'+no+'/reviews',user,{decision});
  const first=await v(b,'admin',2);
  assert.equal(first.statusCode,201,first.body);assert.equal(first.json().approval.state,'pending','Missing the third');
  assert.deepEqual(first.json().approval.pending,['third']);
  const both=await v(d,'admin',2);
  assert.equal(both.json().approval.state,'approved');assert.deepEqual([...both.json().approval.approved].sort(),['partner','third']);
  // New version: one approves, the other leaves; there is only the approval of those who stayed and enough.
  const cur=await a('GET',room+'/notebooks/'+nb.id,'ana');
  assert.equal((await a('POST',room+'/notebooks/'+nb.id+'/versions','ana',{content:'SELECT 3'},etag(cur))).statusCode,201);
  assert.equal((await v(d,'admin',3)).json().approval.state,'pending','Only one approved');
  assert.equal((await d('POST',room+'/leave','admin')).statusCode,204);
  const after=(await a('GET',room+'/notebooks/'+nb.id,'ana')).json().version.approval;
  assert.equal(after.state,'pending','Who approved has left: his approval is gone and B has not yet approved');
  assert.equal((await v(b,'admin',3)).json().approval.state,'approved','Only B left, who approved');
 });
});
