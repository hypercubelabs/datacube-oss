// Real recording adapter integrity: open review, snapshot in flight and refusal without false receipt.
import {phrase} from '../src/core/i18n.js';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import * as bodies from '../src/services/notebooks-bodies.js';

const conflict=process.argv[2]==='conflict';
const cells=[{id:'c1',language:'Python',content:'print(42)'}];
const row={id:'nb-n1',remote:{notebookId:'n1',version:'v1',etag:'"2"',savedSignature:bodies.signatureOf([{...cells[0],content:'print(1)'}])}};
let sent,updates=0,reads=0,release;
const waiting=new Promise(resolve=>{release=resolve;});
const deps={
 '../real/api.js':{
  request:async()=>{reads++;return {body:{},etag:'"99"'};},
  change:async(path,options)=>{sent={path,...options};if(conflict)throw Object.assign(new Error('revision_conflict'),{status:409});await waiting;return {body:{version:{ref:{version:'v2'}}},etag:'"3"'};},
  pagePath:()=>'',segment:value=>value,fetchFile:()=>{},
 },
 './people.js':{personLabel:value=>value},
 './resources.js':{resources:{get:()=>row,adoptRemote:patch=>{updates++;Object.assign(row,patch);}}},
 './notebooks-bodies.js':bodies,
 './workspace-api.js':{workspaceApi:{}},
 './catalog-api.js':{catalogApi:{}},
 '../core/i18n.js':{phrase},
};
const context=vm.createContext({console,structuredClone,setTimeout,clearTimeout,AbortController,TextEncoder});
const mod=new vm.SourceTextModule(await readFile(new URL('../src/services/notebooks-api.js',import.meta.url),'utf8'),{context});
const modules=new Map();
await mod.link(async name=>{
 if(modules.has(name))return modules.get(name);
 const values=deps[name];if(!values)throw Error('Unexpected dependency: '+name);
 const child=new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value]of Object.entries(values))this.setExport(key,value);},{context});
 modules.set(name,child);await child.link(()=>{});return child;
});
await mod.evaluate();
let status=null;
const saving=mod.namespace.notebookRemote.save(row.id,cells);
if(!conflict){cells[0].content='print(99)';release();}
try{await saving;}catch(error){status=error.status;}
process.stdout.write(JSON.stringify({sent,updates,reads,status,meta:row.remote,dirty:mod.namespace.notebookRemote.dirty(row.id,cells)})+'\n');
