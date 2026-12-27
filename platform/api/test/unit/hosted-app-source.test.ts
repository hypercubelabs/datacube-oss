// Public procurement and integrity: selection of runtime does not circumvent installed capacity or closed index.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import {deploymentSource,templates} from '../../src/hosted-apps/source.ts';
import type {ChannelInfo} from '../../../apps/src/hosted-channel.ts';

const host:ChannelInfo={runtimes:[{id:'apps-python',runtime:'python',packages:{flask:'3.1.0'}},{id:'apps-node',runtime:'node',packages:{}}],memoryBytes:268435456,nanoCpus:1_000_000_000,maxRunning:1,running:0};
const file=(path:string,text:string)=>({path,content:Buffer.from(text).toString('base64')});
const refused=(field:string)=>(e:unknown)=>e instanceof Refusal&&e.status===422&&e.code==='capability_unsupported'&&e.details.some(d=>d.field===field);

test('Apps: valueFrom negotiated only keeps reference and preserves literal empty',()=>{
 const source=deploymentSource({files:[file('app.js','console.log(1)'),file('app.yaml','command: [node, app.js]\nenv:\n  - name: WAREHOUSE_ID\n    valueFrom: sql-warehouse\n  - name: EMPTY\n    value: ""\n')]},{...host,resources:true});
 assert.deepEqual({...source.env},{EMPTY:''});assert.deepEqual({...source.envRefs},{WAREHOUSE_ID:'sql-warehouse'});
 assert.throws(()=>deploymentSource({files:source.files},host),refused('env'));
});
test('Apps: value/valueFrom are exclusive by presence; aliases and names remain closed',()=>{
 for(const entry of ['name: BOTH\n    value: ""\n    valueFrom: sql-warehouse','name: NEITHER','name: DATACUBE_APP_RESOURCES_URL\n    valueFrom: sql-warehouse','name: ID\n    valueFrom: ../warehouse','name: SAME\n    value: x\n  - name: SAME\n    valueFrom: sql-warehouse']){
  assert.throws(()=>deploymentSource({files:[file('app.js','console.log(1)'),file('app.yaml','command: [node, app.js]\nenv:\n  - '+entry+'\n')]},{...host,resources:true}),refused('env'));
 }
});

test('Apps: Templates select only runtime installed and save Python',()=>{
 const node=deploymentSource({template:'hello-world-nodejs'},host);
 assert.equal(node.runtime,'node');assert.deepEqual(node.command,['node','app.js']);assert.equal(node.files[0]!.path,'app.js');
 assert.match(Buffer.from(node.files[0]!.content,'base64').toString(),/node:http/);
 const pythonOnly={...host,runtimes:host.runtimes.filter(r=>r.runtime==='python')};
 assert.equal(templates(pythonOnly).find(t=>t.id==='hello-world-nodejs')!.available,false);
 assert.throws(()=>deploymentSource({template:'hello-world-nodejs'},pythonOnly),refused('template'));
 assert.throws(()=>deploymentSource({files:[file('app.js',''),file('app.yaml','command: [node, app.js]')]},pythonOnly),refused('runtime'));
 const py=deploymentSource({template:'hello-world-flask'},pythonOnly);assert.equal(py.runtime,'python');assert.deepEqual(py.command,['python','app.py']);
});
test('Apps: app.yml explicit Node and package.json npm start conserve source and command',()=>{
 const explicit=deploymentSource({files:[file('server.mjs','import "node:http";'),file('app.yml','command: [node, server.mjs]\nenv:\n- name: LABEL\n  value: own-proof\n')]},host);
 assert.equal(explicit.runtime,'node');assert.deepEqual(explicit.command,['node','server.mjs']);assert.equal(explicit.env.LABEL,'own-proof');
 const pkg=file('package.json',JSON.stringify({private:true,scripts:{start:'node server.js'}}));
 const npm=deploymentSource({files:[pkg,file('server.js','require("node:http");')]},host);
 assert.equal(npm.runtime,'node');assert.deepEqual(npm.command,['npm','run','start']);assert.equal(npm.files.find(f=>f.path==='package.json')!.content,pkg.content);
 const nodeOnly={...host,runtimes:host.runtimes.filter(r=>r.runtime==='node')};
 assert.throws(()=>deploymentSource({files:[file('app.py','print(1)')]},nodeOnly),refused('runtime'));
});
test('Apps: closed index, restricted npm command and reserved environment remain refused',()=>{
 const app=file('app.js','require("node:http");');
 assert.throws(()=>deploymentSource({files:[app,file('package.json',JSON.stringify({scripts:{start:'node app.js'},dependencies:{express:'4.0.0'}}))]},host),refused('package.json'));
 assert.throws(()=>deploymentSource({files:[app,file('app.yaml','command: [npm, install]\n')]},host),refused('command'));
 for(const name of ['NODE_OPTIONS','TMPDIR','NPM_CONFIG_OFFLINE','npm_config_ignore_scripts','DATACUBE_APP_RESOURCES_URL'])assert.throws(()=>deploymentSource({files:[app,file('app.yaml',`command: [node, app.js]\nenv:\n- name: ${name}\n  value: 'false'\n`)]},host),refused('env'));
 assert.throws(()=>deploymentSource({files:[app,file('app.yaml','command: [node, app.js]'),file('app.yml','command: [node, app.js]')]},host),refused('app.yaml'));
});
test('Apps: lock Python continues to require package and installed version',()=>{
 const app=file('app.py','print(1)');
 assert.equal(deploymentSource({files:[app,file('requirements.txt','flask==3.1.0')]},host).runtime,'python');
 assert.throws(()=>deploymentSource({files:[app,file('requirements.txt','flask==0.0.0')]},host),refused('requirements.txt'));
});
test('Apps: Dash template requires absolute transport and package installed; WS/SSE are not announced by HTTP',()=>{
 const installed={...host,runtimes:[{id:'apps-python',runtime:'python' as const,packages:{flask:'3.1.0',dash:'4.4.1',streamlit:'1.66.0',gradio:'6.30.0',shiny:'1.8.0'}}]};
 assert.equal(templates(installed).find(t=>t.id==='hello-world-dash')!.available,false);
 assert.throws(()=>deploymentSource({template:'hello-world-dash'},installed),refused('template'));
 const transport={absoluteHttp:true};
 assert.equal(templates(installed,transport).find(t=>t.id==='hello-world-dash')!.available,true);
 assert.equal(deploymentSource({template:'hello-world-dash'},installed,transport).runtime,'python');
 assert.equal(templates(host,transport).find(t=>t.id==='hello-world-dash')!.available,false);
 for(const id of ['streamlit','gradio','shiny'])assert.equal(templates(installed,transport).find(t=>t.id==='hello-world-'+id)!.available,false);
});

test('Apps: Streamlit and Shiny require package, absolute HTTP and WS; Grid without SSE is not announced',()=>{
 const installed={...host,runtimes:[{id:'apps-python',runtime:'python' as const,packages:{flask:'3.1.0',streamlit:'1.66.0',shiny:'1.8.0',gradio:'6.30.0'}}]},transport={absoluteHttp:true,webSocket:true};
 assert.equal(templates(installed,transport).find(t=>t.id==='hello-world-streamlit')!.available,true);
 const source=deploymentSource({template:'hello-world-streamlit'},installed,transport);assert.equal(source.runtime,'python');assert.deepEqual(source.command,['streamlit','run','app.py']);assert.match(Buffer.from(source.files[0]!.content,'base64').toString(),/st\.title/);
 const shiny=deploymentSource({template:'hello-world-shiny'},installed,transport);assert.equal(shiny.runtime,'python');assert.deepEqual(shiny.command,['shiny','run','app.py','--host','127.0.0.1','--port','8000']);
 for(const id of ['hello-world-streamlit','hello-world-shiny'] as const){
  assert.equal(templates(installed,transport).find(t=>t.id===id)!.available,true);
  for(const unavailable of [{absoluteHttp:true},{absoluteHttp:false,webSocket:true},{absoluteHttp:true,webSocket:false}]){
   assert.equal(templates(installed,unavailable).find(t=>t.id===id)!.available,false);
   assert.throws(()=>deploymentSource({template:id},installed,unavailable),refused('template'));
  }
  assert.equal(templates(host,transport).find(t=>t.id===id)!.available,false);
  assert.throws(()=>deploymentSource({template:id},host,transport),refused('template'));
 }
 assert.equal(templates(installed,transport).find(t=>t.id==='hello-world-gradio')!.available,false);
});

test('Apps: Gradio requires package, absolute origin and explicit SSE in API and dispatcher',()=>{
 const installed={...host,eventStream:true,runtimes:[{id:'apps-python',runtime:'python' as const,packages:{gradio:'6.30.0'}}]},transport={absoluteHttp:true,eventStream:true};
 const selected=templates(installed,transport).find(t=>t.id==='hello-world-gradio')!;assert.equal(selected.available,true);
 const source=deploymentSource({template:'hello-world-gradio'},installed,transport);assert.equal(source.runtime,'python');assert.deepEqual(source.command,['python','app.py']);assert.match(Buffer.from(source.files[0]!.content,'base64').toString(),/gr\.Interface/);
 for(const unavailable of [{absoluteHttp:true},{absoluteHttp:false,eventStream:true},{absoluteHttp:true,eventStream:false},{absoluteHttp:true,webSocket:true}]){
  assert.equal(templates(installed,unavailable).find(t=>t.id===selected.id)!.available,false);assert.throws(()=>deploymentSource({template:selected.id},installed,unavailable),refused('template'));
 }
 for(const peer of [{...installed,eventStream:undefined},{...installed,eventStream:false},{...host,eventStream:true}]){
  assert.equal(templates(peer,transport).find(t=>t.id===selected.id)!.available,false);assert.throws(()=>deploymentSource({template:selected.id},peer,transport),refused('template'));
 }
 assert.equal(templates(installed,{...transport,webSocket:false}).find(t=>t.id===selected.id)!.available,true);
});
