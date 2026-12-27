// Critical proof of the actual supervisor: one ephemeral container at a time, without another API/PG/dispatcher or published door.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const image='node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9';
const worker=fileURLToPath(new URL('../../../python/',import.meta.url));
const app=`const http=require('node:http'),net=require('node:net'),fs=require('node:fs');
console.log('node-bridge-proof');
http.createServer(async(req,res)=>{
 const external=await new Promise(resolve=>{const s=net.connect({host:'1.1.1.1',port:443});s.setTimeout(300);s.once('connect',()=>{s.destroy();resolve(true)});s.once('timeout',()=>{s.destroy();resolve(false)});s.once('error',()=>resolve(false));});
 let rootWrite=false;try{fs.writeFileSync('/forbidden','x');rootWrite=true}catch{}
 const body=JSON.stringify({path:req.url,label:process.env.LABEL,privateInherited:process.env.DATACUBE_TEST_PRIVATE!==undefined,uid:process.getuid(),external,rootWrite});
 res.writeHead(200,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});res.end(body);
}).listen(Number(process.env.PORT),'127.0.0.1');`;
function frame(kind,id,payload=Buffer.alloc(0)){const out=Buffer.alloc(9+payload.length);out[0]=kind;out.writeUInt32BE(id,1);out.writeUInt32BE(payload.length,5);payload.copy(out,9);return out;}
for(const mode of ['node','npm'])test('Apps Node Docker: '+mode+' HTTP, isolamento e encerramento do supervisor',{timeout:30000},async()=>{
 const name='dat248-node-bridge-'+randomUUID().slice(0,8);
 const child=spawn('docker',['run','--rm','--name',name,'-i','--network','none','--read-only','--memory','256m','--memory-swap','256m','--cpus','1','--pids-limit','128','--cap-drop','ALL','--security-opt','no-new-privileges:true','--user','10001:10001','--init','--log-driver','none','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=268435456,uid=10001,gid=10001,mode=700','--mount','type=bind,src='+worker+',dst=/opt/datacube-worker,readonly','--env','DATACUBE_TEST_PRIVATE=must-not-reach-child',image,'node','/opt/datacube-worker/app_bridge_node.mjs'],{stdio:['pipe','pipe','pipe']});
 let pending=Buffer.alloc(0),stderr='',all=[],waiting=[];
 const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 const fail=error=>{for(const w of waiting){clearTimeout(w.timer);w.reject(error);}waiting=[];};
 child.on('error',fail);child.stderr.on('data',c=>{stderr=(stderr+c.toString()).slice(-3000);});child.stdin.on('error',()=>{});
 child.stdout.on('data',chunk=>{
  pending=Buffer.concat([pending,chunk]);
  while(pending.length>=9){const length=pending.readUInt32BE(5);if(length>65536){fail(new Error('oversized output'));return;}if(pending.length<9+length)return;
   const item={kind:pending[0],id:pending.readUInt32BE(1),payload:Buffer.from(pending.subarray(9,9+length))};pending=pending.subarray(9+length);
   const n=waiting.findIndex(w=>w.match(item));if(n>=0){const [w]=waiting.splice(n,1);clearTimeout(w.timer);w.resolve(item);}else{all.push(item);if(all.length>100)fail(new Error('too many output frames'));}
  }
 });
 const next=match=>{const n=all.findIndex(match);if(n>=0)return Promise.resolve(all.splice(n,1)[0]);return new Promise((resolve,reject)=>{const w={match,resolve,reject,timer:null};w.timer=setTimeout(()=>{waiting=waiting.filter(x=>x!==w);reject(new Error('frame timeout: '+stderr));},15000);waiting.push(w);});};
 try{
  const files={'app.js':Buffer.from(app),...(mode==='npm'?{'package.json':Buffer.from(JSON.stringify({private:true,scripts:{start:'node app.js'}}))}:{})};
  const header=Buffer.from(JSON.stringify({protocol:'datacube.app.v1',runtime:'node',port:8000,command:mode==='npm'?['npm','run','start']:['node','app.js'],env:{LABEL:'own-proof'},files:Object.fromEntries(Object.entries(files).map(([path,bytes])=>[path,bytes.length]))}));
  child.stdin.write(Buffer.concat([Buffer.from(header.length+'\n'),header,...Object.keys(files).sort().map(p=>files[p])]));
  await next(f=>f.kind===16);const logged=await next(f=>f.kind===17&&f.payload.subarray(1).toString().includes('node-bridge-proof'));assert.equal(logged.payload[0],1);
  child.stdin.write(Buffer.concat([frame(1,1),frame(2,1,Buffer.from('GET /proof HTTP/1.1\r\nHost: app.local\r\nConnection: close\r\n\r\n'))]));
  const output=[];while(true){const f=await next(f=>f.id===1&&(f.kind===2||f.kind===3));if(f.kind===3)break;output.push(f.payload);}
  const http=Buffer.concat(output).toString();assert.match(http,/HTTP\/1.1 200/);const value=JSON.parse(http.slice(http.indexOf('\r\n\r\n')+4));
  assert.deepEqual(value,{path:'/proof',label:'own-proof',privateInherited:false,uid:10001,external:false,rootWrite:false});
  if(mode==='node')child.stdin.end();else{const bad=frame(2,1);bad.writeUInt32BE(65537,5);child.stdin.write(bad);}
  const terminal=await next(f=>f.kind===18);assert.equal(terminal.payload.toString(),mode==='node'?'137':'12');assert.equal((await exited).code,10);
 }finally{
  child.stdin.destroy();try{execFileSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});}catch{}child.kill();fail(new Error('finished'));
 }
});
