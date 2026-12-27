// CAT-07: e-mail Open recipient activation. With a e-mail (SMTP) destination that the administrator can use, the link goes through the notification
// queue (mounted in upload by the owner; the guard queue only receiver and activation); no destination, the screen shows the link to copy.
// No token, link or capacity gets in line, receipt or track. Disposable PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {operationsFor,publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,WS} from './dat100-world.ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const origin='https://sharing.example.invalid';

test('e-mail activation: without SMTP the link is copied; with e-mail destination the link goes through the queue without the secret; rotation resends',async()=>{
 const w=await dat100World({sqlGateway:{origin}});
 try{
  const setting=async(body:object)=>{const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);};
  await setting({externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/open',{name:'bad_mail',description:'',email:'not-an-address'},'admin')).statusCode,400);
  // No destination of e-mail: the recipient is born with the link to copy, and the address is stored.
  let r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'by_link',description:'',email:'partner@example.invalid'},'admin');assert.equal(r.statusCode,201,r.body);const byLink=r.json().id;
  r=await w.call('GET','/v1/open-sharing/recipients/'+byLink+'/activation',undefined,'admin');assert.equal(r.statusCode,200,r.body);
  assert.equal(r.json().delivery,'link');assert.equal(r.json().email,'partner@example.invalid');assert.ok(r.json().activationLink);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT count(*)::int AS n FROM acoes.notification_deliveries WHERE tenant_id=$1',[A]))).rows[0]!.n,0);
  // e-mail destination that the administrator can use (the installation SMTP replaces the destination destination in the upload, as in the other internal e-mails).
  const destination=randomUUID();
  await w.db.admin.query("INSERT INTO acoes.notification_destinations(tenant_id,workspace_id,destination_id,name,type,secret_ref,owner_subject_id) VALUES($1,$2,$3,'SMTP','email',$4,'admin')",
   [A,WS,destination,JSON.stringify({tenantId:A,workspaceId:WS,kind:'secret',id:`notification.${destination}`,version:'1'})]);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'admin-mail',workspaceId:WS,subject:{kind:'human',id:'admin'},resource:{kind:'notification_destination',id:destination},operations:operationsFor('notification_destination','run')}));
  r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'by_mail',description:'',email:'partner@example.invalid'},'admin');assert.equal(r.statusCode,201,r.body);const byMail=r.json().id;
  r=await w.call('GET','/v1/open-sharing/recipients/'+byMail+'/activation',undefined,'admin');assert.equal(r.statusCode,200,r.body);
  assert.equal(r.json().delivery,'email');assert.equal(r.json().email,'partner@example.invalid');const link=r.json().activationLink as string;assert.ok(link,'link remains available to copy');
  const ticket=new URL(link).searchParams.get('ticket')!;
  const queued=await w.app.withTenant(A,s=>s.query<{source:{kind:string;id:string;runId:string;to:string[]};state:string}>("SELECT source,state FROM acoes.notification_deliveries WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at",[A,WS]));
  assert.equal(queued.rows.length,1);assert.equal(queued.rows[0]!.state,'queued');assert.equal(queued.rows[0]!.source.kind,'open_sharing_activation');assert.equal(queued.rows[0]!.source.id,byMail);assert.deepEqual(queued.rows[0]!.source.to,['partner@example.invalid']);
  const stored=await w.app.withTenant(A,async s=>({deliveries:JSON.stringify((await s.query('SELECT * FROM acoes.notification_deliveries')).rows),receipts:JSON.stringify((await s.query('SELECT receipt FROM fundacao.idempotency WHERE tenant_id=$1',[A])).rows),activations:JSON.stringify((await s.query('SELECT * FROM dados.open_share_recipient_activations')).rows)}));
  for(const text of Object.values(stored)){assert.ok(!text.includes(ticket),'capacity is not on database');assert.ok(!text.includes('dcsra1.'));}
  const delivery=JSON.parse(stored.activations).find((a:{recipient_id:string})=>a.recipient_id===byMail).mail_delivery_id;assert.ok(delivery);
  // Without e-mail on the record, nothing is lined up even with available destination.
  r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'no_mail',description:''},'admin');assert.equal(r.statusCode,201,r.body);
  r=await w.call('GET','/v1/open-sharing/recipients/'+r.json().id+'/activation',undefined,'admin');assert.equal(r.json().delivery,'link');assert.equal(r.json().email,null);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT count(*)::int AS n FROM acoes.notification_deliveries WHERE tenant_id=$1',[A]))).rows[0]!.n,1);
  // Rotation creates new activation and resends to the same address; the old activation disappears with the old credential.
  r=await w.call('POST','/v1/open-sharing/recipients/'+byMail+'/rotate',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('GET','/v1/open-sharing/recipients/'+byMail+'/activation',undefined,'admin');assert.equal(r.json().delivery,'email');assert.notEqual(new URL(r.json().activationLink).searchParams.get('ticket'),ticket);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT count(*)::int AS n FROM acoes.notification_deliveries WHERE tenant_id=$1',[A]))).rows[0]!.n,2);
  assert.equal((await w.api.inject({method:'POST',url:new URL(link).pathname+new URL(link).search,payload:{}})).statusCode,404,'old link no longer delivers');
  // The public route of notifications does not accept the internal origin.
  assert.equal((await w.call('POST','/v1/notification-deliveries',{destinationId:destination,source:{kind:'open_sharing_activation',id:byMail}},'admin')).statusCode,400);
 }finally{await w.close();}
});
