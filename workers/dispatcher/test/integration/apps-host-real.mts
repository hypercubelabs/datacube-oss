import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {dat100World,A,WS} from '../../../../platform/api/test/pg/dat100-world.ts';
import {publishPolicy} from '../../../../platform/policy/src/index.ts';
import {adminContext} from '../../../../platform/runs/src/testing.ts';
import {createAppsHost} from '../../src/apps-host.ts';
import {createDockerProxy} from '../../src/docker-proxy.ts';
import {createDockerClient} from '../../src/docker-client.ts';
import {appProfileFromAdapter} from '../../src/app-profiles.ts';

const repoRoot=fileURLToPath(new URL('../../../../',import.meta.url));
const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',timeout:120000}).trim();
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){
 const s=net.createServer();await new Promise<void>(resolve=>s.listen(0,'127.0.0.1',resolve));const address=s.address() as net.AddressInfo;
 await new Promise<void>(resolve=>s.close(()=>resolve()));return address.port;
}
const source=`from http.server import HTTPServer, BaseHTTPRequestHandler
import json, os, socket
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        info = {"cookie":self.headers.get("Cookie"),"auth":self.headers.get("Authorization"),"path":self.path}
        try:
            socket.create_connection(("1.1.1.1", 443), timeout=0.5).close()
            info["external_network"] = True
        except OSError:
            info["external_network"] = False
        body = json.dumps(info).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(body)))
        self.send_header("Set-Cookie","do-not-forward=1")
        self.end_headers()
        self.wfile.write(body)
HTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()
`;
test('Apps: real HTTP and PostgreSQL, compute in isolated Docker, ACL, ticket and life cycle',async()=>{
 const tag='dc-app-proof-'+randomUUID(),volume=tag+'-worker',libsVolume=tag+'-libs',port=await freePort();
 const prev=[process.env.DATACUBE_APPS,process.env.DATACUBE_APPS_CHANNEL];
 process.env.DATACUBE_APPS='on';process.env.DATACUBE_APPS_CHANNEL='tcp:127.0.0.1:'+port;
 const profile=appProfileFromAdapter(JSON.parse(readFileSync(new URL('../../../../adapters/apps/apps-python/adapter.json',import.meta.url),'utf8')),repoRoot);
 const install=process.env.DATACUBE_TEST_APPS_LOCK==='1';
 if(!install){profile.libs=null;profile.packages={};}
 else profile.libs!.dir=libsVolume;
 profile.workerDir=volume;
 const limits={memoryBytes:268435456,nanoCpus:1_000_000_000};
 const proxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles:[],maxContainers:1,maxMemoryBytes:1,apps:{profiles:[profile],limits,maxRunning:1}});
 let w:Awaited<ReturnType<typeof dat100World>>|undefined,host:ReturnType<typeof createAppsHost>|undefined,loop:Promise<void>|undefined;
 const volumes:string[]=[];
 const signal=new AbortController();
 try{
  docker('volume','create','--label','hypercube.task=DAT-248',volume);volumes.push(volume);
  if(install){
   docker('volume','create','--label','hypercube.task=DAT-248',libsVolume);volumes.push(libsVolume);
   docker('run','--rm','--mount','type=bind,src='+repoRoot+',dst=/repo,readonly','--mount','type=volume,src='+libsVolume+',dst=/proof/libs',profile.image,
    'python','-I','/repo/adapters/engines/duckdb/install_libs.py','/repo/adapters/runtimes/apps-python-3.12/requirements.lock','/proof/libs','--expect',profile.libs!.treeDigest);
  }
  docker('run','--rm','--network','none','--mount','type=bind,src='+repoRoot+',dst=/repo,readonly','--mount','type=volume,src='+volume+',dst=/proof/worker',profile.image,
   'sh','-ec','cp /repo/workers/python/app_bridge.py /proof/worker/');
  w=await dat100World();
  const client=createDockerClient(await proxy.listen({host:'127.0.0.1',port:0}));await client.ping();
  host=createAppsHost({db:w.app,systemUrl:w.db.systemUrl,policyKey:w.policy.versionKey,worker:tag,client,profiles:[profile],limits,maxRunning:1,endpoint:{host:'127.0.0.1',port}});
  await host.recover();loop=host.run(signal.signal);
  const root='/v1/hosted-apps';
  assert.equal((await w.call('POST',root,{name:'test-app'},'bob')).statusCode,403);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'apps-proof-create',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']}));
  const made=await w.call('POST',root,{name:'test-app'});
  assert.equal(made.statusCode,201,made.body);
  const id=made.json().id,path=root+'/test-app';
  assert.equal((await w.call('GET',path,undefined,'bob')).statusCode,404);
  const docs=await w.call('GET',root);assert.equal(docs.json().host.configured,true);
  const files=[{path:'app.py',content:Buffer.from(source).toString('base64')}];
  const bad=await w.call('POST',path+'/deployments',{files:[...files,{path:'app.yaml',content:Buffer.from('env:\n- name: SECRET\n  valueFrom: vault\n').toString('base64')}]},'ana',{'if-match':'"1"'});
  assert.equal(bad.statusCode,422,bad.body);
  const deploy=await w.call('POST',path+'/deployments',{files},'ana',{'if-match':'"1"'});
  assert.equal(deploy.statusCode,201,deploy.body);
  async function state(compute:string,appPath=path){
   for(let n=0;n<90;n++){
    const result=await w!.call('GET',appPath);assert.equal(result.statusCode,200,result.body);
    if(result.json().computeState===compute)return result.json();
    if(result.json().computeState==='ERROR')assert.fail(result.body);
    await sleep(500);
   }
   assert.fail('expected '+compute);
  }
  const ready=await state('ACTIVE');
  assert.equal(ready.activeDeployment.state,'SUCCEEDED');
  const shared=await w.call('GET','/v1/permissions/hosted_app/'+id);
  assert.equal(shared.statusCode,200,shared.body);
  const granted=await w.call('PUT','/v1/permissions/hosted_app/'+id,{changes:[{principal:{kind:'human',id:'bob'},level:'use'}]},'ana',{'if-match':String(shared.headers.etag)});
  assert.equal(granted.statusCode,200,granted.body);
  assert.equal((await w.call('GET',path,undefined,'bob')).json().access.canManage,false);
  assert.equal((await w.call('GET',path+'/logs',undefined,'bob')).statusCode,403);
  const ticket=await w.call('POST',path+'/tickets',{},'bob');assert.equal(ticket.statusCode,200,ticket.body);
  const entrance=await w.api.inject({method:'GET',url:ticket.json().url});assert.equal(entrance.statusCode,303,entrance.body);
  assert.equal((await w.api.inject({method:'GET',url:ticket.json().url})).statusCode,404);
  const isolated=await w.api.inject({method:'GET',url:String(entrance.headers.location),headers:{cookie:'private=never',authorization:'Bearer never'}});
  assert.equal(isolated.statusCode,200,isolated.body);
  assert.match(String(isolated.headers['content-security-policy']),/sandbox/);
  assert.equal(isolated.headers['set-cookie'],undefined);
  assert.deepEqual(isolated.json(),{cookie:null,auth:null,path:'/',external_network:false});
  const stop=await w.call('POST',path+'/stop',{},'ana',{'if-match':`"${ready.revision}"`});assert.equal(stop.statusCode,200,stop.body);
  const stopped=await state('STOPPED');
  assert.equal((await w.api.inject({method:'GET',url:String(entrance.headers.location)})).statusCode,404);
  const restarted=await w.call('POST',path+'/start',{},'ana',{'if-match':`"${stopped.revision}"`});assert.equal(restarted.statusCode,200,restarted.body);
  const again=await state('ACTIVE');
  const deletion=await w.call('DELETE',path,undefined,'ana',{'if-match':`"${again.revision}"`});assert.equal(deletion.statusCode,204,deletion.body);
  assert.equal((await w.call('GET',path)).statusCode,404);
  assert.ok((await client.listManaged('apps-'+createHash('sha256').update(tag).digest('hex').slice(0,32))).length<=1);
  if(install){
   const flaskPath=root+'/flask-app';
   const flask=await w.call('POST',root,{name:'flask-app',template:'hello-world-flask'});
   assert.equal(flask.statusCode,201,flask.body);
   await state('ACTIVE',flaskPath);
   const opening=await w.call('POST',flaskPath+'/tickets',{});assert.equal(opening.statusCode,200,opening.body);
   const entry=await w.api.inject({method:'GET',url:opening.json().url});assert.equal(entry.statusCode,303,entry.body);
   const served=await w.api.inject({method:'GET',url:String(entry.headers.location)});assert.equal(served.statusCode,200,served.body);
   assert.match(served.body,/Hello from Datacube Apps/);
  }
 }finally{
  signal.abort();await loop;await host?.close();
  if(proxy.server.listening)await proxy.close();
  await w?.close();
  for(const item of volumes)docker('volume','rm',item);
  for(const [i,name]of ['DATACUBE_APPS','DATACUBE_APPS_CHANNEL'].entries())if(prev[i]===undefined)delete process.env[name];else process.env[name]=prev[i];
 }
});
