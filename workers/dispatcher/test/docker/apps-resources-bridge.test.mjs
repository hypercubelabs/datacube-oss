// Real supervisors, binary channel and network none. SQL port is fixture: this does not prove physical SQL execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setImmediate as turn} from 'node:timers/promises';
import {createAppResourceRequests} from '../../src/app-resources.ts';
import {createAppSecretLogs} from '../../src/app-secret-logs.ts';
import {Refusal} from '../../../../platform/contracts-ts/src/index.ts';
const worker=fileURLToPath(new URL('../../../python/',import.meta.url));
const images={node:'node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9',python:'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49'};
const value={columns:[{name:'value',type:'INTEGER'}],rows:[[7]],truncated:false};
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
function frame(kind,id,payload=Buffer.alloc(0)){const b=Buffer.alloc(9+payload.length);b[0]=kind;b.writeUInt32BE(id,1);b.writeUInt32BE(payload.length,5);payload.copy(b,9);return b;}
const nodeApp=`const http=require('node:http'),net=require('node:net'),fs=require('node:fs');
const privateValue=process.env.PRIVATE_KEY;
if(privateValue!==undefined){const bytes=Buffer.from(privateValue);process.stdout.write('fixture ');process.stdout.write(bytes.subarray(0,4));process.stdout.write(bytes.subarray(4));process.stdout.write(' done\\n');}
const valid={operation:'sql.query',resource:'sql-warehouse',sql:'SELECT 7'};
function post(body,timeout=2000,path='/sql'){return new Promise((resolve,reject)=>{const bytes=Buffer.from(JSON.stringify(body)),req=http.request(new URL(path,process.env.DATACUBE_APP_RESOURCES_URL),{method:'POST',headers:{'content-type':'application/json','content-length':bytes.length}},res=>{const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks))}));});req.on('error',reject);req.setTimeout(timeout,()=>req.destroy(Error('own timeout')));req.end(bytes);});}
(async()=>{const startup=process.env.DATACUBE_APP_RESOURCES_URL?(await post(valid)).data:null;
http.createServer(async(req,res)=>{let answer;
if(req.url==='/query')answer=await post(valid);
else if(req.url==='/volume'){
const opened=await post({operation:'volume.open',resource:'volume',path:'file.bin'},2000,'/volumes');
if(!opened.data.ok)answer=opened;
else{const handle=opened.data.value.handle;const chunk=await post({operation:'volume.read',resource:'volume',handle,offset:0},2000,'/volumes');
const closed=await post({operation:'volume.close',resource:'volume',handle},2000,'/volumes');answer={body:Buffer.from(chunk.data.value.bytes,'base64').toString('utf8'),closed:closed.data.value.closed};}}
else if(req.url==='/volume-conflict')answer=await post({operation:'volume.stat',resource:'volume'},2000,'/volumes');
else if(req.url==='/spoof')answer=await post({...valid,tenant:'other'});
else if(req.url==='/bounded')answer=await post({...valid,sql:'x'.repeat(65537)});
else if(req.url==='/cancel'){try{await post({...valid,sql:'SELECT wait'},250);}catch{}answer={cancelled:true};}
else{const connected=await new Promise(resolve=>{const s=net.connect({host:'127.0.0.1',port:8001});s.setTimeout(200);s.once('connect',()=>{s.destroy();resolve(true)});s.once('timeout',()=>{s.destroy();resolve(false)});s.once('error',()=>resolve(false));});
const external=await new Promise(resolve=>{const s=net.connect({host:'1.1.1.1',port:443});s.setTimeout(200);s.once('connect',()=>{s.destroy();resolve(true)});s.once('timeout',()=>{s.destroy();resolve(false)});s.once('error',()=>resolve(false));});let rootWrite=false;try{fs.writeFileSync('/forbidden','x');rootWrite=true}catch{}
answer={startup,localResources:connected,privateInherited:process.env.DATACUBE_TEST_PRIVATE!==undefined,uid:process.getuid(),external,rootWrite,...(privateValue!==undefined?{digest:require('node:crypto').createHash('sha256').update(privateValue).digest('hex')}:{})};}
const body=JSON.stringify(answer);res.writeHead(200,{'content-type':'application/json','content-length':Buffer.byteLength(body),'connection':'close'});res.end(body);
}).listen(Number(process.env.PORT),'127.0.0.1');})();`;
const pythonApp=`import os,json,socket,urllib.request,urllib.error,hashlib,sys
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
private_value=os.getenv("PRIVATE_KEY")
if private_value is not None:
    sys.stdout.write("fixture "+private_value[:3])
    sys.stdout.write(private_value[3:]+" done\\n")
    sys.stderr.write(json.dumps(private_value)+"\\n")
valid={"operation":"sql.query","resource":"sql-warehouse","sql":"SELECT 7"}
def post(body,timeout=2,path="/sql"):
    request=urllib.request.Request(os.environ["DATACUBE_APP_RESOURCES_URL"].rsplit("/",1)[0]+path,data=json.dumps(body).encode(),headers={"Content-Type":"application/json"},method="POST")
    try:
        with urllib.request.urlopen(request,timeout=timeout) as response: return {"status":response.status,"data":json.load(response)}
    except urllib.error.HTTPError as error: return {"status":error.code,"data":json.load(error)}
startup=post(valid)["data"] if "DATACUBE_APP_RESOURCES_URL" in os.environ else None
def connected(host,port):
    try:
        with socket.create_connection((host,port),timeout=0.2): return True
    except OSError: return False
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        if self.path=="/query": answer=post(valid)
        elif self.path=="/volume":
            opened=post({"operation":"volume.open","resource":"volume","path":"file.bin"},path="/volumes")
            if not opened["data"]["ok"]: answer=opened
            else:
                import base64
                handle=opened["data"]["value"]["handle"]
                chunk=post({"operation":"volume.read","resource":"volume","handle":handle,"offset":0},path="/volumes")
                closed=post({"operation":"volume.close","resource":"volume","handle":handle},path="/volumes")
                answer={"body":base64.b64decode(chunk["data"]["value"]["bytes"]).decode(),"closed":closed["data"]["value"]["closed"]}
        elif self.path=="/volume-conflict": answer=post({"operation":"volume.stat","resource":"volume"},path="/volumes")
        elif self.path=="/spoof": answer=post({**valid,"tenant":"other"})
        elif self.path=="/bounded": answer=post({**valid,"sql":"x"*65537})
        elif self.path=="/cancel":
            try: post({**valid,"sql":"SELECT wait"},0.25)
            except (OSError,TimeoutError): pass
            answer={"cancelled":True}
        else:
            root_write=False
            try:
                with open("/forbidden","w") as handle: handle.write("x")
                root_write=True
            except OSError: pass
            answer={"startup":startup,"localResources":connected("127.0.0.1",8001),"privateInherited":"DATACUBE_TEST_PRIVATE" in os.environ,"uid":os.getuid(),"external":connected("1.1.1.1",443),"rootWrite":root_write}
            if private_value is not None: answer["digest"]=hashlib.sha256(private_value.encode()).hexdigest()
        body=json.dumps(answer).encode();self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(body)));self.send_header("Connection","close");self.end_headers();self.wfile.write(body);self.close_connection=True
ThreadingHTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()
`;

for(const runtime of ['node','python'])for(const mode of ['resources','legacy','private','volume'])test(`Resources bridge ${runtime}: ${mode}`,{timeout:30000},async()=>{
 const enabled=mode!=='legacy',protectedJob=mode==='private',volume=mode==='volume';
 const secret=Buffer.from('\uFEFFλ🔐\n'+randomUUID()),logs=[];
 const redactor=createAppSecretLogs([secret],(kind,line)=>logs.push({kind,line}));
 const name='dat248-resource-bridge-'+randomUUID().slice(0,8),script=runtime==='node'?'app_bridge_node.mjs':'app_bridge.py';
 const child=spawn('docker',['run','--rm','--name',name,'-i','--network','none','--read-only','--memory','256m','--memory-swap','256m','--cpus','1','--pids-limit','128','--cap-drop','ALL','--security-opt','no-new-privileges:true','--user','10001:10001','--init','--log-driver','none','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=268435456,uid=10001,gid=10001,mode=700','--mount','type=bind,src='+worker+',dst=/opt/datacube-worker,readonly','--env','DATACUBE_TEST_PRIVATE=must-not-reach-child',images[runtime],...(runtime==='node'?['node']:['python','-I','-B']),'/opt/datacube-worker/'+script],{stdio:['pipe','pipe','pipe']});
 const blocked=deferred(),cancelled=deferred();let calls=0,requests=0,pending=Buffer.alloc(0),stderr='',all=[],waiting=[];
 const queue=createAppResourceRequests({authorize:async t=>{assert.deepEqual(t,{tenant:'own',workspace:'default',app:name,deployment:'fixture',generation:1});return true;},query:async(_t,r)=>{calls++;return r.sql==='SELECT wait'?blocked.promise:value;},...(volume?{volume:{
  async authorize(t,alias){assert.equal(t.app,name);return alias==='volume';},
  async list(){return {items:[],nextCursor:null};},
  async read(_t,alias,path){assert.equal(alias,'volume');assert.equal(path,'file.bin');return {capture:{volumeId:'own',path,version:1},bytes:Buffer.from('owned-volume-fixture'),sha256:'fixture',contentType:'application/octet-stream'};},
 },volumeWrites:{async stat(){throw new Refusal(409,'revision_conflict');}}}:{})});
 const session=queue.attach({tenant:'own',workspace:'default',app:name,deployment:'fixture',generation:1},(id,b)=>child.stdin.write(frame(33,id,b)),()=>child.exitCode===null);
 const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 const fail=error=>{for(const w of waiting){clearTimeout(w.timer);w.reject(error);}waiting=[];};
 child.on('error',fail);child.stdin.on('error',()=>{});child.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-3000);});
 child.stdout.on('data',b=>{
  pending=Buffer.concat([pending,b]);
  while(pending.length>=9){const length=pending.readUInt32BE(5);if(length>65536){fail(Error('oversized frame'));return;}if(pending.length<9+length)return;
   const item={kind:pending[0],id:pending.readUInt32BE(1),payload:Buffer.from(pending.subarray(9,9+length))};pending=pending.subarray(9+length);
   if(item.kind===32){requests++;session.request(item.id,item.payload);continue;}
   if(item.kind===34){session.cancel(item.id);cancelled.resolve();continue;}
   const n=waiting.findIndex(w=>w.match(item));if(n>=0){const [w]=waiting.splice(n,1);clearTimeout(w.timer);w.resolve(item);}else{all.push(item);if(all.length>100)fail(Error('too many frames'));}
  }
 });
 const next=match=>{const n=all.findIndex(match);if(n>=0)return Promise.resolve(all.splice(n,1)[0]);return new Promise((resolve,reject)=>{const w={match,resolve,reject,timer:setTimeout(()=>{waiting=waiting.filter(x=>x!==w);reject(Error('frame timeout: '+stderr));},15000)};waiting.push(w);});};
 let stream=1;
 async function get(path){const id=++stream;child.stdin.write(Buffer.concat([frame(1,id),frame(2,id,Buffer.from(`GET ${path} HTTP/1.1\r\nHost: own.local\r\nConnection: close\r\n\r\n`))]));const chunks=[];while(true){const f=await next(f=>f.id===id&&(f.kind===2||f.kind===3));if(f.kind===3)break;chunks.push(f.payload);}const raw=Buffer.concat(chunks).toString();assert.match(raw,/HTTP\/1.[01] 200/);return JSON.parse(raw.slice(raw.indexOf('\r\n\r\n')+4));}
 try{
  const files={[runtime==='node'?'app.js':'app.py']:Buffer.from(runtime==='node'?nodeApp:pythonApp)},header=Buffer.from(JSON.stringify({protocol:protectedJob?'datacube.app.secret.v1':'datacube.app.v1',runtime,port:8000,command:runtime==='node'?['node','app.js']:['python','app.py'],env:{},...(enabled?{resources:true}:{}),...(volume?{volume_resources:true}:{}),files:Object.fromEntries(Object.entries(files).map(([p,b])=>[p,b.length])),...(protectedJob?{secret_env:{PRIVATE_KEY:secret.length}}:{})}));
  child.stdin.write(Buffer.concat([Buffer.from(header.length+'\n'),header,...Object.keys(files).sort().map(p=>files[p]),...(protectedJob?[secret]:[])]));
  await next(f=>f.kind===16);assert.equal(calls,enabled?1:0); // startup RPC arrived and responded before READY
  const proof=await get('/proof');assert.deepEqual(proof,{startup:enabled?{ok:true,value}:null,localResources:enabled,privateInherited:false,uid:10001,external:false,rootWrite:false,...(protectedJob?{digest:createHash('sha256').update(secret).digest('hex')}:{})});
  const config=JSON.parse(execFileSync('docker',['inspect','--format','{{json .HostConfig}}',name],{encoding:'utf8'}));assert.equal(config.NetworkMode,'none');assert.equal(config.ReadonlyRootfs,true);assert.equal(config.Memory,268435456);assert.equal(config.NanoCpus,1_000_000_000);assert.ok(!config.PortBindings||Object.keys(config.PortBindings).length===0);
  if(enabled){
   assert.deepEqual(await get('/volume'),volume?{body:'owned-volume-fixture',closed:true}:{status:404,data:{ok:false,code:'invalid_request'}});
   if(volume)assert.deepEqual(await get('/volume-conflict'),{status:200,data:{ok:false,code:'conflict'}});
   assert.deepEqual(await get('/query'),{status:200,data:{ok:true,value}});
   const beforeSpoof=calls;assert.deepEqual(await get('/spoof'),{status:200,data:{ok:false,code:'invalid_request'}});assert.equal(calls,beforeSpoof);
   const beforeBytes=requests;assert.deepEqual(await get('/bounded'),{status:413,data:{ok:false,code:'invalid_request'}});assert.equal(requests,beforeBytes);
   assert.deepEqual(await get('/cancel'),{cancelled:true});await cancelled.promise;assert.equal(queue.pending(),1);
   blocked.resolve(value);await turn();await turn();assert.equal(queue.pending(),0);
   assert.deepEqual((await get('/proof')).startup,{ok:true,value});
  }else assert.equal(requests,0);
  if(protectedJob){
   const env=JSON.parse(execFileSync('docker',['inspect','--format','{{json .Config.Env}}',name],{encoding:'utf8'}));
   assert.ok(!env.some(value=>value.startsWith('PRIVATE_KEY=')));
  }
  child.stdin.end();await next(f=>f.kind===18);assert.equal((await exited).code,10);
  if(protectedJob){
   assert.ok(all.every(f=>f.kind===19&&f.id===0&&[1,2].includes(f.payload[0])));
   for(const f of all)redactor.append(f.payload[0],f.payload.subarray(1));
   redactor.finish();
   assert.deepEqual(logs.sort((a,b)=>b.kind.localeCompare(a.kind)),[
    {kind:'stdout',line:'fixture [REDACTED] done'},...(runtime==='python'?[{kind:'stderr',line:'"[REDACTED]"'}]:[]),
   ]);
   assert.ok(!stderr.includes(secret.toString('utf8')));
  }
 }finally{redactor.clear();secret.fill(0);queue.close();blocked.resolve(value);child.stdin.destroy();try{execFileSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});}catch{}child.kill();fail(Error('finished'));}
});
