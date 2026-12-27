import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createNotificationTransport,NotificationTransportError} from '../../src/transport.ts';
import {retrySeconds} from '../../src/worker.ts';
const event={name:'Alerta',state:'triggered',link:'/#/alerts/a'};
test('SSRF refusal, ambiguous URL, unlisted host and SMTP config with injection before tunnel',async()=>{
 let connections=0;const proxy=http.createServer();proxy.on('connect',(_r,s)=>{connections++;s.destroy();});await new Promise<void>(r=>proxy.listen(0,'127.0.0.1',r));
 const address=proxy.address() as net.AddressInfo;
 const transport=createNotificationTransport({proxy:`http://127.0.0.1:${address.port}`,hosts:['notify.example.test:443']});
 try{for(const url of ['http://notify.example.test/x','https://127.0.0.1/x','https://169.254.169.254/x','https://user:pass@notify.example.test/x','https://notify.example.test.evil/x','https://notify.example.test:465/x','https://notify.example.test/x%0d%0aHeader:x']){
  await assert.rejects(transport.send({type:'webhook',url},event,{deliveryId:'a',beforeSend:async()=>{}}),NotificationTransportError);
 }assert.equal(connections,0);assert.throws(()=>transport.validate({type:'email',host:'notify.example.test',port:465,username:'x',password:'x',from:'a@example.test\r\nBcc:b@example.test',recipients:['b@example.test']}));
 }finally{await new Promise<void>(r=>proxy.close(()=>r()));}
 assert.deepEqual([1,2,3,4,5].map(retrySeconds),[5,10,20,40,80]);
});
test('HTTPS and SMTP use CONNECT/TLS; minimum payload and refusal before bytes',async()=>{
 const folder=mkdtempSync(path.join(tmpdir(),'dc-notify-tls-'));
 const openssl=process.platform==='win32'&&existsSync('C:/Program Files/Git/usr/bin/openssl.exe')?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl';
 let tlsServer:tls.Server|undefined,proxy:http.Server|undefined;const sockets=new Set<net.Socket>();
 try{
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=notify.example.test','-addext','subjectAltName=DNS:notify.example.test','-keyout',path.join(folder,'key.pem'),'-out',path.join(folder,'cert.pem')],{stdio:'ignore',env:{...process.env,MSYS_NO_PATHCONV:'1'}});
  const key=readFileSync(path.join(folder,'key.pem')),cert=readFileSync(path.join(folder,'cert.pem'));
  let protocol:'http'|'smtp'='http',received='',connectTarget='',lastHttp='';
  tlsServer=tls.createServer({key,cert},socket=>{
   sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));let buffer='',dataMode=false;
   if(protocol==='smtp')socket.write('220 local test\r\n');
   socket.on('data',chunk=>{const value=chunk.toString();received+=value;buffer+=value;
    if(protocol==='http'){const end=buffer.indexOf('\r\n\r\n');if(end<0)return;const length=Number(/content-length: (\d+)/i.exec(buffer)?.[1]);if(buffer.length<end+4+length)return;lastHttp=buffer.slice(end+4,end+4+length);socket.end('HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');return;}
    for(;;){const end=buffer.indexOf('\r\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+2);
     if(dataMode){if(line==='.') {dataMode=false;socket.write('250 accepted\r\n');}continue;}
     if(line.startsWith('EHLO'))socket.write('250-local\r\n250 AUTH PLAIN\r\n');else if(line.startsWith('AUTH'))socket.write('235 accepted\r\n');else if(line==='DATA'){dataMode=true;socket.write('354 send\r\n');}else if(line==='QUIT')socket.end('221 bye\r\n');else socket.write('250 accepted\r\n');
    }
   });
  });
  await new Promise<void>(r=>tlsServer!.listen(0,'127.0.0.1',r));const port=(tlsServer.address() as net.AddressInfo).port;
  proxy=http.createServer();proxy.on('connect',(req,s)=>{connectTarget=req.url!;const upstream=net.connect({host:'127.0.0.1',port},()=>{s.write('HTTP/1.1 200 Connection Established\r\n\r\n');s.pipe(upstream);upstream.pipe(s);});for(const socket of [s,upstream]){sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>{sockets.delete(socket);s.destroy();upstream.destroy();});}});
  await new Promise<void>(r=>proxy!.listen(0,'127.0.0.1',r));
  const transport=createNotificationTransport({proxy:`http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`,hosts:['notify.example.test:443','notify.example.test:465'],ca:cert});
  await transport.send({type:'webhook',url:'https://notify.example.test/secret-hook'},event,{deliveryId:'delivery-http',beforeSend:async()=>{}});
  assert.equal(connectTarget,'notify.example.test:443');assert.deepEqual(JSON.parse(lastHttp),event);assert.doesNotMatch(received,/authorization:/i);
  // SET-29: Basic Auth sends user and password in the Authorization header; no full pair or with ':' on the user, nothing exits.
  received='';await transport.send({type:'webhook',url:'https://notify.example.test/secret-hook',username:'datacube',password:'senha-sentinela'},event,{deliveryId:'delivery-basic',beforeSend:async()=>{}});
  assert.match(received,new RegExp(`authorization: Basic ${Buffer.from('datacube:senha-sentinela').toString('base64')}\\r\\n`,'i'));
  for(const bad of [{username:'a:b',password:'x'},{username:'a',password:'x\r\nX-Injected: 1'}]){received='';await assert.rejects(transport.send({type:'webhook',url:'https://notify.example.test/secret-hook',...bad},event,{deliveryId:'delivery-bad',beforeSend:async()=>{}}),NotificationTransportError);assert.equal(received,'');}
  received='';await assert.rejects(transport.send({type:'webhook',url:'https://notify.example.test/secret-hook',username:'só-usuário'} as never,event,{deliveryId:'delivery-half-auth',beforeSend:async()=>{}}),NotificationTransportError);assert.equal(received,'');
  received='';await assert.rejects(transport.send({type:'webhook',url:'https://notify.example.test/secret-hook'},event,{deliveryId:'denied',beforeSend:async()=>{throw new Error('revoked');}}));assert.equal(received,'');
  protocol='smtp';received='';await transport.send({type:'email',host:'notify.example.test',port:465,username:'test',password:'sentinel',from:'from@example.test',recipients:['to@example.test']},event,{deliveryId:'delivery-smtp',beforeSend:async()=>{}});
  assert.equal(connectTarget,'notify.example.test:465');assert.match(received,/MAIL FROM:<from@example.test>/);assert.match(received,/Message-ID: <delivery-smtp@datacube>/);assert.ok(!received.includes('tableRows'));
  // Customize alert template: Subject and body go together; only one of them is refused before the bytes.
  const custom={...event,subject:'Pedidos: TRIGGERED',body:'Linha 1\nLinha 2'};
  protocol='http';await transport.send({type:'webhook',url:'https://notify.example.test/secret-hook'},custom,{deliveryId:'delivery-template',beforeSend:async()=>{}});assert.deepEqual(JSON.parse(lastHttp),custom);
  protocol='smtp';received='';await transport.send({type:'email',host:'notify.example.test',port:465,username:'test',password:'sentinel',from:'from@example.test',recipients:['to@example.test']},custom,{deliveryId:'delivery-smtp-template',beforeSend:async()=>{}});
  assert.ok(received.includes(`Subject: =?UTF-8?B?${Buffer.from('Pedidos: TRIGGERED').toString('base64')}?=`));
  received='';await assert.rejects(transport.send({type:'webhook',url:'https://notify.example.test/secret-hook'},{...event,subject:'Só assunto'},{deliveryId:'delivery-half',beforeSend:async()=>{}}),NotificationTransportError);assert.equal(received,'');
  // R2A (ALR-14): {{QUERY_RESULT_TABLE}} sends e-mail to multipart/alternative (text and HTML); Slack and webhook only get the text; HTML without template is refused.
  const table={...custom,body:'n\n3',html:'Valores<br><table><tr><td>3</td></tr></table>'};
  protocol='smtp';received='';await transport.send({type:'email',host:'notify.example.test',port:465,username:'test',password:'sentinel',from:'from@example.test',recipients:['to@example.test']},table,{deliveryId:'delivery-smtp-html',beforeSend:async()=>{}});
  assert.match(received,/Content-Type: multipart\/alternative; boundary="datacube-delivery-smtp-html"/);assert.match(received,/Content-Type: text\/html; charset=UTF-8/);
  const parts=[...received.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map(m=>Buffer.from(m[1]!.replace(/\r\n/g,''),'base64').toString('utf8'));
  assert.deepEqual(parts,['n\n3\n','<!doctype html><html><body>Valores<br><table><tr><td>3</td></tr></table></body></html>']);
  protocol='http';await transport.send({type:'webhook',url:'https://notify.example.test/secret-hook'},table,{deliveryId:'delivery-html-hook',beforeSend:async()=>{}});assert.deepEqual(JSON.parse(lastHttp),custom.body?{...custom,body:'n\n3'}:custom);
  received='';await assert.rejects(transport.send({type:'webhook',url:'https://notify.example.test/secret-hook'},{...event,html:'<b>x</b>'},{deliveryId:'delivery-html-only',beforeSend:async()=>{}}),NotificationTransportError);assert.equal(received,'');
 }finally{for(const socket of sockets)socket.destroy();if(proxy)await new Promise<void>(r=>proxy!.close(()=>r()));if(tlsServer)await new Promise<void>(r=>tlsServer!.close(()=>r()));if(path.resolve(folder).startsWith(path.resolve(tmpdir())+path.sep))rmSync(folder,{recursive:true,force:true});}
});
// R3B (ALR-10): Teams and PagerDuty are webhooks below; same tunnel CONNECT/TLS, same host list. False local HTTPS server, nothing comes out.
test('Teams sends Adaptive Card; PagerDuty sends Events API v2 event to fixed endpoint; invalid config does not open tunnel',async()=>{
 const folder=mkdtempSync(path.join(tmpdir(),'dc-notify-r3b-'));
 const openssl=process.platform==='win32'&&existsSync('C:/Program Files/Git/usr/bin/openssl.exe')?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl';
 let tlsServer:tls.Server|undefined,proxy:http.Server|undefined;const sockets=new Set<net.Socket>();
 try{
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=notify.example.test','-addext','subjectAltName=DNS:notify.example.test,DNS:events.pagerduty.com','-keyout',path.join(folder,'key.pem'),'-out',path.join(folder,'cert.pem')],{stdio:'ignore',env:{...process.env,MSYS_NO_PATHCONV:'1'}});
  const key=readFileSync(path.join(folder,'key.pem')),cert=readFileSync(path.join(folder,'cert.pem'));
  let connectTarget='',head='',body='',connections=0,status='204 No Content';
  tlsServer=tls.createServer({key,cert},socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));let buffer='';
   socket.on('data',chunk=>{buffer+=chunk.toString();const end=buffer.indexOf('\r\n\r\n');if(end<0)return;const length=Number(/content-length: (\d+)/i.exec(buffer)?.[1]);if(buffer.length<end+4+length)return;head=buffer.slice(0,end);body=buffer.slice(end+4,end+4+length);socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);});
  });
  await new Promise<void>(r=>tlsServer!.listen(0,'127.0.0.1',r));const port=(tlsServer.address() as net.AddressInfo).port;
  proxy=http.createServer();proxy.on('connect',(req,s)=>{connections++;connectTarget=req.url!;const upstream=net.connect({host:'127.0.0.1',port},()=>{s.write('HTTP/1.1 200 Connection Established\r\n\r\n');s.pipe(upstream);upstream.pipe(s);});for(const socket of [s,upstream]){sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>{sockets.delete(socket);s.destroy();upstream.destroy();});}});
  await new Promise<void>(r=>proxy!.listen(0,'127.0.0.1',r));
  const proxyUrl=`http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
  const transport=createNotificationTransport({proxy:proxyUrl,hosts:['notify.example.test:443','events.pagerduty.com:443'],ca:cert});
  const absolute={name:'Pedidos',state:'triggered',link:'https://datacube.example.test/#/alerts/a'};
  await transport.send({type:'teams',url:'https://notify.example.test/workflows/hook?sig=x'},absolute,{deliveryId:'delivery-teams',beforeSend:async()=>{}});
  assert.equal(connectTarget,'notify.example.test:443');assert.match(head,/^POST \/workflows\/hook\?sig=x HTTP\/1\.1/);
  const card=JSON.parse(body);assert.equal(card.type,'message');assert.equal(card.attachments[0].contentType,'application/vnd.microsoft.card.adaptive');
  assert.deepEqual(card.attachments[0].content.body.map((b:{text:string})=>b.text),['Pedidos: triggered','https://datacube.example.test/#/alerts/a']);
  assert.deepEqual(card.attachments[0].content.actions,[{type:'Action.OpenUrl',title:'Open',url:'https://datacube.example.test/#/alerts/a'}]);
  // Relative link does not turn button; alert template turns title and text.
  await transport.send({type:'teams',url:'https://notify.example.test/workflows/hook'},{...event,subject:'Pedidos: TRIGGERED',body:'Linha 1'},{deliveryId:'delivery-teams-template',beforeSend:async()=>{}});
  const templated=JSON.parse(body).attachments[0].content;assert.equal(templated.actions,undefined);assert.deepEqual(templated.body.map((b:{text:string})=>b.text),['Pedidos: TRIGGERED','Linha 1']);
  const routingKey='a'.repeat(16)+'B'.repeat(16);
  await transport.send({type:'pagerduty',integrationKey:routingKey},absolute,{deliveryId:'delivery-pd',beforeSend:async()=>{}});
  assert.equal(connectTarget,'events.pagerduty.com:443');assert.match(head,/^POST \/v2\/enqueue HTTP\/1\.1/);assert.match(head,/\r\nhost: events\.pagerduty\.com\r\n/i);assert.match(head,/\r\nidempotency-key: delivery-pd\r\n/i);
  assert.deepEqual(JSON.parse(body),{routing_key:routingKey,event_action:'trigger',dedup_key:'delivery-pd',payload:{summary:'Pedidos: triggered',source:'Datacube',severity:'error',custom_details:{name:'Pedidos',state:'triggered'}},links:[{href:'https://datacube.example.test/#/alerts/a',text:'Pedidos'}]});
  status='202 Accepted';
  await transport.send({type:'pagerduty',integrationKey:routingKey},{...event,state:'duration_warning'},{deliveryId:'delivery-pd-warn',beforeSend:async()=>{}});
  const warn=JSON.parse(body);assert.equal(warn.payload.severity,'warning');assert.equal(warn.links,undefined);
  await transport.send({type:'pagerduty',integrationKey:routingKey},{...event,state:'succeeded'},{deliveryId:'delivery-pd-info',beforeSend:async()=>{}});assert.equal(JSON.parse(body).payload.severity,'info');
  // Response outside 2xx is refusal, without repeating the body in error.
  status='400 Bad Request';await assert.rejects(transport.send({type:'pagerduty',integrationKey:routingKey},event,{deliveryId:'delivery-pd-bad',beforeSend:async()=>{}}),(e:Error)=>e instanceof NotificationTransportError&&!e.message.includes(routingKey));
  // Key out of format, field over and Teams without HTTPS are refused before opening the tunnel.
  const before=connections;
  for(const bad of [{type:'pagerduty',integrationKey:'curta'},{type:'pagerduty',integrationKey:routingKey,url:'https://notify.example.test/x'},{type:'teams',url:'http://notify.example.test/x'},{type:'teams',url:'https://notify.example.test/x',username:'a'}])
   await assert.rejects(transport.send(bad as never,event,{deliveryId:'delivery-invalid',beforeSend:async()=>{}}),NotificationTransportError);
  assert.equal(connections,before);
  // Block PagerDuty delivery unless the operator allows events.pagerduty.com.
  const closed=createNotificationTransport({proxy:proxyUrl,hosts:['notify.example.test:443'],ca:cert});
  await assert.rejects(closed.send({type:'pagerduty',integrationKey:routingKey},event,{deliveryId:'delivery-pd-closed',beforeSend:async()=>{}}),NotificationTransportError);assert.equal(connections,before);
 }finally{for(const socket of sockets)socket.destroy();if(proxy)await new Promise<void>(r=>proxy!.close(()=>r()));if(tlsServer)await new Promise<void>(r=>tlsServer!.close(()=>r()));if(path.resolve(folder).startsWith(path.resolve(tmpdir())+path.sep))rmSync(folder,{recursive:true,force:true});}
});
