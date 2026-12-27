// Access border: PostgreSQL traffic only crosses the open gate, with connection limit and closing on closing.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {closedGate,fileGate,openGate,writeGate} from '../../../backup/src/gate.ts';
import {lakebaseIngress} from '../../src/lakebase-connect.ts';

async function listen(server:net.Server){server.listen(0,'127.0.0.1');await once(server,'listening');return (server.address() as net.AddressInfo).port;}
async function client(port:number){const socket=net.connect(port,'127.0.0.1');socket.on('error',()=>{});await once(socket,'connect');return socket;}
test('Datacube Database TCP: closed gate does not open upstream; open forwards, closes cut session', {timeout:10000},async()=>{
 const home=mkdtempSync(join(tmpdir(),'dc-lb-gate-')),path=join(home,'gate.json');
 writeGate(path,closedGate([{field:'reconciliation',reason:'required',message:'prova própria'}]));
 const gate=fileGate(path,{ttlMs:0}),sockets=new Set<net.Socket>();let connections=0;
 const echo=net.createServer(s=>{sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));s.pipe(s);});
 const port=await listen(echo);
 const ingress=lakebaseIngress({open:async()=>(await gate.check()).open,connect:()=>{connections++;return net.connect(port,'127.0.0.1');}});
 try{
  const ingressPort=await listen(ingress.server),refused=await client(ingressPort);
  await once(refused,'close');assert.equal(connections,0);
  writeGate(path,openGate());const allowed=await client(ingressPort);
  const received=once(allowed,'data');allowed.write('synthetic-pg-bytes');assert.equal((await received)[0].toString(),'synthetic-pg-bytes');assert.equal(connections,1);
  const disconnected=once(allowed,'close');writeGate(path,closedGate([{field:'database',reason:'required',message:'fechado'}]));
  await disconnected;
 }finally{await ingress.close();for(const s of sockets)s.destroy();await new Promise<void>(resolve=>echo.close(()=>resolve()));rmSync(home,{recursive:true,force:true});}
});
test('Datacube Database TCP: limit refuses another session without connecting to the database', {timeout:10000},async()=>{
 let connections=0;const sockets=new Set<net.Socket>();
 const echo=net.createServer(s=>{sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));s.pipe(s);});const port=await listen(echo);
 const ingress=lakebaseIngress({open:async()=>true,maxClients:1,connect:()=>{connections++;return net.connect(port,'127.0.0.1');}});
 try{
  const p=await listen(ingress.server),first=await client(p),firstData=once(first,'data');first.write('one');await firstData;
  const second=await client(p);await once(second,'close');assert.equal(connections,1);
 }finally{await ingress.close();for(const s of sockets)s.destroy();await new Promise<void>(resolve=>echo.close(()=>resolve()));}
});
