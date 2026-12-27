// Apps Node: the same datacube.app.v1 protocol as Python supervisor, without external dependencies.
// Unnetworked container, published ports, credentials or Docker socket. Only /tmp is recordable.
// The app is child in a group of processes itself; EOF, invalid and stop protocol kill this whole group.
import {readSync,writeSync,mkdirSync,openSync,closeSync,constants} from 'node:fs';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {startAppResources} from './app_resources_node.mjs';

const OPEN=1,DATA=2,CLOSE=3,READY=16,LOG=17,EXIT=18,LOG_RAW=19;
const SECRET_PROTOCOL='datacube.app.secret.v1',MAX_SECRET_BYTES=4096*3;
const MAX_JOB=1<<20,MAX_SOURCE=4<<20,MAX_PAYLOAD=65536,MAX_PENDING=4<<20,MAX_STREAMS=256;
const APP_DIR='/tmp/app',HOME_DIR='/tmp/home';
const pathPattern=/^(?!.*(^|\/)\.\.?($|\/))[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,7}$/;
const reserved=new Set(['PATH','HOME','PYTHONPATH','PYTHONHOME','PYTHONSTARTUP','PYTHONUSERBASE','NODE_OPTIONS','NODE_PATH','LD_PRELOAD','LD_LIBRARY_PATH','DATACUBE_APP_PORT','DATABRICKS_APP_PORT','PORT','TMPDIR','DATACUBE_APP_RESOURCES_URL']);
const object=x=>Boolean(x)&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const invalid=()=>{throw new Error('invalid_app_job');};
const envName=name=>/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)&&!reserved.has(name)&&!/^npm_config_/i.test(name);
const envValue=value=>typeof value==='string'&&value.length<=4096&&!value.includes('\0');

export function validateJob(job){
 if(!object(job)||!['datacube.app.v1',SECRET_PROTOCOL].includes(job.protocol)||job.runtime!=='node'||!Number.isInteger(job.port)||job.port<1024||job.port>65535)invalid();
 if(job.resources!==undefined&&typeof job.resources!=='boolean'||job.resources===true&&job.port===8001)invalid();
 if(job.volume_resources!==undefined&&(typeof job.volume_resources!=='boolean'||job.volume_resources&&job.resources!==true))invalid();
 if(!Array.isArray(job.command)||job.command.length<1||job.command.length>32||job.command.some(x=>typeof x!=='string'||!x.length||x.length>256||x.includes('\0')))invalid();
 if(job.command[0]!=='node'&&!(job.command.length===3&&job.command.join('\0')==='npm\0run\0start'))invalid();
 if(!object(job.files)||Object.keys(job.files).length<1||Object.keys(job.files).length>200)invalid();
 let total=0;
 const paths=Object.keys(job.files).sort();
 for(let i=0;i<paths.length;i++){
  const path=paths[i],size=job.files[path];
  if(!pathPattern.test(path)||!Number.isSafeInteger(size)||size<0||path.split('/').some((_,n,p)=>Object.hasOwn(job.files,p.slice(0,n).join('/'))))invalid();
  total+=size;if(total>MAX_SOURCE)invalid();
 }
 const env=job.env??{};
 if(!object(env)||Object.keys(env).length>100)invalid();
 for(const [name,value]of Object.entries(env))if(!envName(name)||!envValue(value))invalid();
 if(job.protocol===SECRET_PROTOCOL){
  if(!object(job.secret_env))invalid();
  const entries=Object.entries(job.secret_env);
  if(!entries.length||Object.keys(env).length+entries.length>100)invalid();
  for(const [name,size] of entries)if(!envName(name)||Object.hasOwn(env,name)||!Number.isSafeInteger(size)||size<0||size>MAX_SECRET_BYTES)invalid();
 }else if(Object.hasOwn(job,'secret_env'))invalid();
 return job;
}
export function appEnvironment(job){
 return {...job.env,PATH:'/usr/local/bin:/usr/bin:/bin',HOME:HOME_DIR,LANG:'C.UTF-8',TMPDIR:'/tmp',
  DATACUBE_APP_PORT:String(job.port),DATABRICKS_APP_PORT:String(job.port),PORT:String(job.port),
  ...(job.resources===true?{DATACUBE_APP_RESOURCES_URL:'http://127.0.0.1:8001/sql'}:{}),
  npm_config_offline:'true',npm_config_ignore_scripts:'true',npm_config_update_notifier:'false',npm_config_audit:'false',npm_config_fund:'false'};
}
function exact(size){
 const data=Buffer.alloc(size);let offset=0;
 while(offset<size){const n=readSync(0,data,offset,size-offset,null);if(!n)invalid();offset+=n;}
 return data;
}
function load(){
 let header='';
 while(true){const c=exact(1)[0];if(c===10)break;if(header.length>=12||c<48||c>57)invalid();header+=String.fromCharCode(c);}
 const length=Number(header);if(!Number.isSafeInteger(length)||length<1||length>MAX_JOB)invalid();
 const job=validateJob(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(exact(length))));
 mkdirSync(APP_DIR,{mode:0o700});mkdirSync(HOME_DIR,{mode:0o700});
 for(const path of Object.keys(job.files).sort()){
  const parts=path.split('/');if(parts.length>1)mkdirSync(APP_DIR+'/'+parts.slice(0,-1).join('/'),{recursive:true,mode:0o700});
  const fd=openSync(APP_DIR+'/'+path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{const data=exact(job.files[path]);let written=0;while(written<data.length)written+=writeSync(fd,data,written,data.length-written);}finally{closeSync(fd);}
 }
 if(job.protocol===SECRET_PROTOCOL){
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const env={...job.env};
  for(const name of Object.keys(job.secret_env).sort()){
   const data=exact(job.secret_env[name]);
   try{
    const value=decoder.decode(data);
    if(!envValue(value))invalid();
    Object.defineProperty(env,name,{value,enumerable:true});
   }finally{data.fill(0);}
  }
  job.env=env;
 }
 return job;
}
export async function run(job){
 const streams=new Map();let child,resources,finished=false,input=Buffer.alloc(0),queued=0,ready=false,logWindow=Date.now(),logCount=0;
 process.stdout.setMaxListeners(MAX_STREAMS+20);
 function kill(){if(child?.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}}
 function send(kind,id,payload=Buffer.alloc(0)){
  if(process.stdout.destroyed||finished&&kind!==EXIT)return false;
  if(process.stdout.writableLength+payload.length+9>MAX_PENDING){kill();process.exit(13);}
  const frame=Buffer.allocUnsafe(9+payload.length);frame[0]=kind;frame.writeUInt32BE(id,1);frame.writeUInt32BE(payload.length,5);payload.copy(frame,9);
  return process.stdout.write(frame,kind===LOG_RAW?()=>frame.fill(0):undefined);
 }
 function log(origin,bytes){
  const now=Date.now();if(now-logWindow>=1000){logWindow=now;logCount=0;}
  if(++logCount>200)return;
  send(LOG,0,Buffer.concat([Buffer.from([origin]),bytes.subarray(0,4000)]));
 }
 function finish(code){
  if(finished)return;finished=true;clearInterval(probeTimer);kill();
  resources?.close();
  process.stdin.pause();for(const s of streams.values())s.destroy();streams.clear();
  send(EXIT,0,Buffer.from(String(code)));
  process.stdout.end(()=>process.exit(code===0?0:10));setTimeout(()=>process.exit(10),5000).unref();
 }
 function collect(pipe,origin){
  if(job.protocol===SECRET_PROTOCOL){
   pipe.on('data',chunk=>{
    let writable=true;
    for(let offset=0;offset<chunk.length;offset+=16384){
     const payload=Buffer.concat([Buffer.from([origin]),chunk.subarray(offset,offset+16384)]);
     try{if(!send(LOG_RAW,0,payload))writable=false;}finally{payload.fill(0);}
    }
    chunk.fill(0);
    if(!writable){pipe.pause();process.stdout.once('drain',()=>pipe.resume());}
   });
   return;
  }
  let line=Buffer.alloc(0),discard=false;
  pipe.on('data',chunk=>{
   let start=0;
   while(start<chunk.length){const end=chunk.indexOf(10,start),stop=end<0?chunk.length:end;
    if(!discard){const part=chunk.subarray(start,Math.min(stop,start+Math.max(0,4000-line.length)));line=Buffer.concat([line,part]);if(stop-start>part.length)discard=true;}
    if(end<0)break;log(origin,line);line=Buffer.alloc(0);discard=false;start=end+1;
   }
  });
  pipe.on('end',()=>{if(line.length)log(origin,line);});
 }
 function close(id,notify=false){const socket=streams.get(id);streams.delete(id);socket?.destroy();if(notify)send(CLOSE,id);}
 function handle(kind,id,payload){
  if(kind===33&&resources&&id>0){if(!resources.receive(id,payload))invalid();return;}
  if(!ready||!id||payload.length>MAX_PAYLOAD)invalid();
  if(kind===OPEN){
   if(payload.length||streams.has(id)||streams.size>=MAX_STREAMS){send(CLOSE,id,Buffer.from('refused'));return;}
   const socket=net.createConnection({host:'127.0.0.1',port:job.port});streams.set(id,socket);
   socket.on('data',data=>{for(let offset=0;offset<data.length;offset+=MAX_PAYLOAD)if(!send(DATA,id,data.subarray(offset,offset+MAX_PAYLOAD))){socket.pause();process.stdout.once('drain',()=>{if(!socket.destroyed)socket.resume();});}});
   socket.on('error',()=>close(id,true));socket.on('end',()=>close(id,true));
  }else if(kind===DATA){
   const socket=streams.get(id);if(!socket)return;
   if(queued+payload.length>MAX_PENDING){close(id,true);return;}
   queued+=payload.length;socket.write(payload,()=>{queued-=payload.length;});
  }else if(kind===CLOSE){if(payload.length)invalid();close(id);}
  else invalid();
 }
 // The endpoint already listens before the child: Apps can be checked during startup.
 if(job.resources===true)resources=await startAppResources(send,job.volume_resources===true);
 const args=job.command[0]==='node'?job.command.slice(1):['/usr/local/lib/node_modules/npm/bin/npm-cli.js','run','start'];
 // spann execFile, without shell; npm only receives run start, never install or customer arguments.
 child=spawn(process.execPath,args,{cwd:APP_DIR,env:appEnvironment(job),stdio:['ignore','pipe','pipe'],detached:true});
 collect(child.stdout,1);collect(child.stderr,2);
 child.once('error',()=>{log(3,Buffer.from('The app could not start.'));finish(127);});
 child.once('close',(code,signal)=>finish(code??(signal==='SIGKILL'?137:1)));
 process.once('SIGTERM',()=>finish(137));process.once('SIGINT',()=>finish(137));process.stdout.on('error',()=>{kill();process.exit(13);});
 process.stdin.on('data',chunk=>{
  try{
   if(input.length+chunk.length>MAX_PENDING)invalid();input=Buffer.concat([input,chunk]);
   while(input.length>=9){const length=input.readUInt32BE(5);if(length>MAX_PAYLOAD)invalid();if(input.length<9+length)break;
    const kind=input[0],id=input.readUInt32BE(1),payload=input.subarray(9,9+length);input=input.subarray(9+length);handle(kind,id,payload);
   }
  }catch{finish(12);}
 });
 process.stdin.once('end',()=>finish(137));process.stdin.once('error',()=>finish(12));
 const deadline=Date.now()+180000;let probing=false;
 const probeTimer=setInterval(()=>{
  if(finished||ready||probing)return;if(Date.now()>deadline){log(3,Buffer.from('The app did not accept connections on its configured port.'));finish(124);return;}
  probing=true;const socket=net.createConnection({host:'127.0.0.1',port:job.port});socket.setTimeout(500);
  socket.once('connect',()=>{if(!finished){ready=true;clearInterval(probeTimer);send(READY,0);}socket.destroy();});
  socket.once('error',()=>{});socket.once('timeout',()=>socket.destroy());socket.once('close',()=>{probing=false;});
 },250);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{await run(load());}catch{process.stderr.write('Invalid app job.\n');process.exit(12);}
}
