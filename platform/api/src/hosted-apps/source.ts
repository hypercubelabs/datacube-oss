import {createHash} from 'node:crypto';
import {Refusal,digest} from '@datacube/contracts-ts';
import type {HostedAppDeploymentRequest,HostedAppTemplate} from '@datacube/contracts-ts';
import type {ChannelInfo} from '../../../apps/src/hosted-channel.ts';
import {parseDocument} from 'yaml';
import {checkRequirements} from './requirements.ts';

const pythonPrograms=new Set(['python','python3','streamlit','flask','uvicorn','gradio','shiny','dash']);
const reserved=new Set(['PATH','HOME','PYTHONPATH','PYTHONHOME','PYTHONSTARTUP','PYTHONUSERBASE','NODE_OPTIONS','NODE_PATH','LD_PRELOAD','LD_LIBRARY_PATH','DATACUBE_APP_PORT','DATABRICKS_APP_PORT','PORT','TMPDIR','DATACUBE_APP_RESOURCES_URL']);
const frameworks=[
 ['flask','Flask','from flask import Flask\nimport os\napp = Flask(__name__)\n@app.get("/")\ndef index():\n    return "<h1>Hello from Datacube Apps</h1>"\napp.run(host="127.0.0.1", port=int(os.environ["PORT"]))\n',['python','app.py']],
 ['dash','Dash','import os\nfrom dash import Dash, html\napp = Dash(__name__)\napp.layout = html.H1("Hello from Datacube Apps")\napp.run(host="127.0.0.1", port=int(os.environ["PORT"]))\n',['python','app.py']],
 ['streamlit','Streamlit','import streamlit as st\nst.title("Hello from Datacube Apps")\n',['streamlit','run','app.py']],
 ['gradio','Gradio','import gradio as gr\ngr.Interface(lambda name: "Hello " + name, "text", "text").launch()\n',['python','app.py']],
 ['shiny','Shiny','from shiny import App, ui\napp = App(ui.page_fluid(ui.h1("Hello from Datacube Apps")), None)\n',['shiny','run','app.py','--host','127.0.0.1','--port','8000']],
 ['nodejs','Node.js','const http = require("node:http");\nhttp.createServer((_req, res) => {\n  res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});\n  res.end("<h1>Hello from Datacube Apps</h1>");\n}).listen(Number(process.env.PORT), "127.0.0.1");\n',['node','app.js']],
] as const;
const refuse=(field:string)=>new Refusal(422,'capability_unsupported',[{field,reason:'unsupported'}]);
export interface AppsTransport {absoluteHttp:boolean;webSocket?:boolean;eventStream?:boolean}
export function templates(info:ChannelInfo|null,transport:AppsTransport={absoluteHttp:false}):HostedAppTemplate[]{
 const installed=info?.runtimes.find(r=>r.runtime==='python')?.packages;
 return frameworks.map(([id,framework])=>{
  // Frameworks require package and transport; Gradio also gives the support SSE of the peer.
  const available=id==='flask'&&Boolean(installed?.flask)||id==='nodejs'&&Boolean(info?.runtimes.some(r=>r.runtime==='node'))||id==='dash'&&transport.absoluteHttp&&Boolean(installed?.dash)||(id==='streamlit'||id==='shiny')&&transport.absoluteHttp&&transport.webSocket===true&&Boolean(installed?.[id])||id==='gradio'&&transport.absoluteHttp&&transport.eventStream===true&&info?.eventStream===true&&Boolean(installed?.gradio);
  return {id:`hello-world-${id}` as HostedAppTemplate['id'],name:'Hello world',framework,category:'Hello world',runtime:id==='nodejs'?'node':'python',available,reason:available?null:'This template is unavailable in this installation.'};
 });
}
export interface SourceFile {path:string;content:string}
export interface DeploymentSource {kind:'template'|'files';template:string|null;files:SourceFile[];sourceBytes:number;sourceDigest:string;runtime:'python'|'node';command:string[];env:Record<string,string>;envRefs:Record<string,string>}
export const fileMetadata=(files:SourceFile[])=>files.map(({path,content})=>{const bytes=Buffer.from(content,'base64');return {path,size:bytes.length,sha256:'sha256:'+createHash('sha256').update(bytes).digest('hex')};});
const decode=(bytes:Buffer)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const object=(x:unknown):x is Record<string,unknown>=>Boolean(x)&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
export function deploymentSource(input:HostedAppDeploymentRequest,info:ChannelInfo|null,transport:AppsTransport={absoluteHttp:false}):DeploymentSource{
 if(!info)throw new Refusal(503,'dependency_unavailable');
 if(Boolean(input.template)===Boolean(input.files))throw new Refusal(400,'invalid_schema');
 let files:SourceFile[]=input.files??[],command:string[]|null=null;
 const env:Record<string,string>=Object.create(null);
 const envRefs:Record<string,string>=Object.create(null);
 if(input.template){
  const selected=frameworks.find(([id])=>`hello-world-${id}`===input.template);
  if(!selected||!templates(info,transport).some(t=>t.id===input.template&&t.available))throw refuse('template');
  files=[{path:selected[0]==='nodejs'?'app.js':'app.py',content:Buffer.from(selected[2]).toString('base64')}];
  command=[...selected[3]];
 }
 files=[...files].sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
 const bytes=new Map<string,Buffer>();let sourceBytes=0;
 for(const {path,content}of files){
  if(bytes.has(path)||path.split('/').some((_,i,a)=>bytes.has(a.slice(0,i).join('/'))))throw new Refusal(400,'invalid_schema');
  const data=Buffer.from(content,'base64');
  if(data.toString('base64')!==content)throw new Refusal(400,'invalid_schema');
  sourceBytes+=data.length;
  if(sourceBytes>4_194_304)throw new Refusal(422,'quota_exceeded');
  bytes.set(path,data);
 }
 try{
  if(bytes.has('app.yaml')&&bytes.has('app.yml'))throw refuse('app.yaml');
  if(bytes.has('app.yaml')||bytes.has('app.yml')){
   const config=bytes.get('app.yaml')??bytes.get('app.yml')!;
   if(config.length>64*1024)throw refuse('app.yaml');
   const doc=parseDocument(decode(config),{schema:'core',uniqueKeys:true});
   if(doc.errors.length||doc.warnings.length)throw refuse('app.yaml');
   const value:unknown=doc.toJS({maxAliasCount:0});
   if(!object(value)||Object.keys(value).some(key=>key!=='command'&&key!=='env'))throw refuse('app.yaml');
   if(value.command!==undefined){
    if(!Array.isArray(value.command)||value.command.length<1||value.command.length>32||value.command.some(x=>typeof x!=='string'||!x.length||x.length>256||x.includes('\0'))||!pythonPrograms.has(value.command[0])&&value.command[0]!=='node'&&!(value.command.length===3&&value.command.join('\0')==='npm\0run\0start'))throw refuse('command');
    command=value.command;
   }
   if(value.env!==undefined){
    if(!Array.isArray(value.env)||value.env.length>100)throw refuse('env');
    for(const entry of value.env){
     if(!object(entry)||Object.keys(entry).length!==2||typeof entry.name!=='string'||! /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(entry.name)||reserved.has(entry.name)||/^npm_config_/i.test(entry.name)||Object.hasOwn(env,entry.name)||Object.hasOwn(envRefs,entry.name)||Object.hasOwn(entry,'value')===Object.hasOwn(entry,'valueFrom'))throw refuse('env');
     if(Object.hasOwn(entry,'value')){
      if(typeof entry.value!=='string'||entry.value.length>4096||entry.value.includes('\0'))throw refuse('env');
      env[entry.name]=entry.value;
     }else{
      if(info.resources!==true||typeof entry.valueFrom!=='string'||! /^[a-z][a-z0-9-]{0,62}$/.test(entry.valueFrom))throw refuse('env');
      envRefs[entry.name]=entry.valueFrom;
     }
    }
   }
  }
  command??=bytes.has('package.json')?['npm','run','start']:['python','app.py'];
  const runtime=command[0]==='node'||command[0]==='npm'?'node':'python';
  const installed=info.runtimes.find(r=>r.runtime===runtime);
  if(!installed)throw refuse('runtime');
  if(runtime==='node'&&bytes.has('requirements.txt'))throw new Refusal(422,'capability_unsupported',[{field:'requirements.txt',reason:'unsupported'}],{message:'requirements.txt is for Python apps; this app runs on Node.js, so remove the file.'});
  // Nothing is installed by the network: each package needs to be in runtime and the installed version meets the PEP 440 specifier.
  if(runtime==='python'&&bytes.has('requirements.txt'))checkRequirements(bytes,installed.packages);
  if(runtime==='node'&&bytes.has('package.json')){
   const data=bytes.get('package.json')!;if(data.length>64*1024)throw refuse('package.json');
   const pkg:unknown=JSON.parse(decode(data));if(!object(pkg))throw refuse('package.json');
   // The package index remains closed: do not install or pretend to accept missing dependencies.
   for(const key of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])if(pkg[key]!==undefined&&(!object(pkg[key])||Object.keys(pkg[key]).length))throw refuse('package.json');
   if(command[0]==='npm'&&(!object(pkg.scripts)||typeof pkg.scripts.start!=='string'||!pkg.scripts.start.length||pkg.scripts.start.length>4096||pkg.scripts.start.includes('\0')))throw refuse('package.json');
  }else if(command[0]==='npm')throw refuse('package.json');
  if(command[0]==='python'&&command[1]==='app.py'&&!bytes.has('app.py'))throw refuse('app.py');
  return {kind:input.template?'template':'files',template:input.template??null,files,sourceBytes,sourceDigest:digest(fileMetadata(files)),runtime,command,env,envRefs};
 }catch(error){if(error instanceof Refusal)throw error;throw refuse('files');}
}
