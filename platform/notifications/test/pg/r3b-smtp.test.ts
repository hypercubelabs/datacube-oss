import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createTestDb} from '@datacube/db/pg-helpers';
import type {TestDb} from '@datacube/db/pg-helpers';
import type {Database} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {createSecrets,keyEntryOf} from '@datacube/secrets';
import {createNotificationsService} from '../../src/index.ts';
import {notificationVault} from '../../src/vault.ts';
import {createNotificationTransport} from '../../src/transport.ts';
import {createNotificationScanner,createNotificationWorker} from '../../src/worker.ts';

// R3B (DSH-18): the dashboard signature by e-mail goes out the same way as the e-mail of alerts and jobs: queue, worker, tunnel CONNECT and SMTP with TLS.
// Local fake SMTP server; no messages exit.
let testDb:TestDb,db:Database;
const policy={versionKey:randomBytes(32)},ctx={requestId:'r3b-smtp'};
const ana:ResolvedIdentity={principal:{tenantId:'a',workspaceId:'ws',subjectId:'ana',subjectKind:'human',groups:['admin'],purpose:'interactive',sessionExpiresAt:'2099-01-01T00:00:00Z'},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
const vault=notificationVault(createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}}));
before(async()=>{testDb=await createTestDb();db=testDb.openApp();await db.withTenant('a',async s=>{
 await grantMembership(s,{actor:ana.principal,requestId:'setup'},{workspaceId:'ws',subjectId:'ana',subjectKind:'human',groups:['admin']});
 await publishPolicy(s,{actor:ana.principal,requestId:'setup'},{policyId:'workspace-admin',workspaceId:'ws',subject:{kind:'group',id:'admin'},resource:{kind:'project'},operations:['read','create','write','delete']});
});});
after(async()=>{await testDb?.drop();});

test('Dashboard signature by e-mail: the queue guard subscribers, the worker sends by SMTP of destination only to them, with title, status and link',async()=>{
 const folder=mkdtempSync(path.join(tmpdir(),'dc-notify-smtp-'));
 const openssl=process.platform==='win32'&&existsSync('C:/Program Files/Git/usr/bin/openssl.exe')?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl';
 let tlsServer:tls.Server|undefined,proxy:http.Server|undefined;const sockets=new Set<net.Socket>();
 const scanner=createNotificationScanner({connectionString:testDb.systemUrl});let worker:ReturnType<typeof createNotificationWorker>|undefined;
 try{
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=smtp.example.test','-addext','subjectAltName=DNS:smtp.example.test','-keyout',path.join(folder,'key.pem'),'-out',path.join(folder,'cert.pem')],{stdio:'ignore',env:{...process.env,MSYS_NO_PATHCONV:'1'}});
  const key=readFileSync(path.join(folder,'key.pem')),cert=readFileSync(path.join(folder,'cert.pem'));
  let received='',connectTarget='';
  tlsServer=tls.createServer({key,cert},socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));let buffer='',dataMode=false;socket.write('220 local test\r\n');
   socket.on('data',chunk=>{const value=chunk.toString();received+=value;buffer+=value;
    for(;;){const end=buffer.indexOf('\r\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+2);
     if(dataMode){if(line==='.'){dataMode=false;socket.write('250 accepted\r\n');}continue;}
     if(line.startsWith('EHLO'))socket.write('250-local\r\n250 AUTH PLAIN\r\n');else if(line.startsWith('AUTH'))socket.write('235 accepted\r\n');else if(line==='DATA'){dataMode=true;socket.write('354 send\r\n');}else if(line==='QUIT')socket.end('221 bye\r\n');else socket.write('250 accepted\r\n');}
   });
  });
  await new Promise<void>(r=>tlsServer!.listen(0,'127.0.0.1',r));const port=(tlsServer.address() as net.AddressInfo).port;
  proxy=http.createServer();proxy.on('connect',(req,s)=>{connectTarget=req.url!;const upstream=net.connect({host:'127.0.0.1',port},()=>{s.write('HTTP/1.1 200 Connection Established\r\n\r\n');s.pipe(upstream);upstream.pipe(s);});for(const socket of [s,upstream]){sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>{sockets.delete(socket);s.destroy();upstream.destroy();});}});
  await new Promise<void>(r=>proxy!.listen(0,'127.0.0.1',r));
  const transport=createNotificationTransport({proxy:`http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`,hosts:['smtp.example.test:465'],ca:cert});
  // Dashboard owner: Only the dashboard 'sales' exists for the person; the message takes title, status and link.
  const source={read:async(_s:unknown,_i:ResolvedIdentity,ref:{kind:string;id:string})=>ref.kind==='dashboard'&&ref.id==='vendas'?{name:'Vendas do mês',state:'refreshed',link:'https://datacube.example.test/#/dashboards?id=vendas'}:null};
  const service=createNotificationsService({policy,vault,transport,source});
  const destination=await db.withTenant('a',s=>service.create(s,ana,{name:'SMTP',type:'email',config:{type:'email',host:'smtp.example.test',port:465,username:'datacube',password:'senha-sentinela-smtp',from:'dashboards@example.com',recipients:['fixo@example.com']}},'smtp-destination',ctx));
  const queued=await db.withTenant('a',s=>service.enqueueMail(s,ana,{to:['carla@example.com','davi@example.com'],source:{kind:'dashboard',id:'vendas'}},'dashboard-smtp',ctx));
  assert.equal(queued.destinationId,destination.id);
  worker=createNotificationWorker({db,scanner,transport,prepare:async(s,claim,context)=>{
   const event=await source.read(s,ana,claim.source);if(!event)throw new Error('fonte');
   let config=await vault.open(s,ana.principal,context.requestId,claim.secretRef);
   if(claim.source.to&&config.type==='email')config={...config,recipients:claim.source.to};
   transport.validate(config);return {config,event};
  }});
  await worker.tick();
  const delivery=await db.withTenant('a',s=>service.getDelivery(s,ana,queued.id,ctx));assert.equal(delivery.state,'delivered',JSON.stringify(delivery.attemptLog));
  assert.equal(connectTarget,'smtp.example.test:465');
  assert.match(received,/MAIL FROM:<dashboards@example\.com>/);assert.match(received,/RCPT TO:<carla@example\.com>/);assert.match(received,/RCPT TO:<davi@example\.com>/);assert.doesNotMatch(received,/fixo@example\.com/);
  assert.ok(received.includes(`Subject: =?UTF-8?B?${Buffer.from('Vendas do mês: refreshed').toString('base64')}?=`));
  const text=Buffer.from(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n\./.exec(received)![1]!.replace(/\r\n/g,''),'base64').toString('utf8');
  assert.equal(text,'Vendas do mês\nrefreshed\nhttps://datacube.example.test/#/dashboards?id=vendas\n');
  // SMTP's password only goes on AUTH, never in the body or in the queue.
  assert.ok(!text.includes('senha-sentinela'));assert.ok(!JSON.stringify((await testDb.admin.query('SELECT * FROM acoes.notification_deliveries')).rows).includes('senha-sentinela'));
 }finally{await worker?.close();await scanner.close();for(const socket of sockets)socket.destroy();if(proxy)await new Promise<void>(r=>proxy!.close(()=>r()));if(tlsServer)await new Promise<void>(r=>tlsServer!.close(()=>r()));if(path.resolve(folder).startsWith(path.resolve(tmpdir())+path.sep))rmSync(folder,{recursive:true,force:true});}
});
