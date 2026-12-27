import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { zip } from '@datacube/notebooks';
import {dat100World} from './dat100-world.ts';
import type {Dat100World} from './dat100-world.ts';
let w:Dat100World;before(async()=>{w=await dat100World();});after(async()=>w?.close());
const ipynb=Buffer.from(JSON.stringify({nbformat:4,metadata:{language_info:{name:'python'}},cells:[{cell_type:'markdown',source:['# Importado']},{cell_type:'code',source:'print(1)',metadata:{}}]}));
async function upload(name:string,content:Buffer,key?:string){
 const payload=Buffer.concat([Buffer.from(`--dat100-boundary\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),content,Buffer.from('\r\n--dat100-boundary--\r\n')]);
 return w.call('POST',`/v1/folders/${w.home}/import`,payload,'ana',{'content-type':'multipart/form-data; boundary=dat100-boundary',...(key?{'idempotency-key':key}:{})});
}
test('import ipynb and zip into folders; receipt, unique names, formats and URL refused',async()=>{
 const first=await upload('Importado.ipynb',ipynb,'same-import');assert.equal(first.statusCode,201,first.body);assert.equal(first.json().items[0].kind,'notebook');
 assert.deepEqual((await upload('Importado.ipynb',ipynb,'same-import')).json(),first.json());
 const next=await upload('Importado.ipynb',ipynb);assert.equal(next.statusCode,201,next.body);assert.equal(next.json().items[0].name,'Importado (1)');
 const archive=zip([{name:'Grupo/Segundo.ipynb',content:ipynb},{name:'Grupo/codigo.py',content:Buffer.from('print(2)')}]);
 const imported=await upload('Pasta.zip',archive);assert.equal(imported.statusCode,201,imported.body);assert.deepEqual(imported.json().items.map((x:any)=>x.kind),['notebook','file']);
 assert.equal(imported.json().items[0].parent.id,imported.json().items[1].parent.id);
 assert.equal((await upload('perigoso.exe',Buffer.from('texto'))).statusCode,422);
 const denied=await w.call('POST',`/v1/folders/${w.home}/import`,{url:'https://fora.invalid/a.ipynb'});assert.equal(denied.statusCode,403);assert.match(denied.json().message,/lista|desativada/);
 const priorHosts=process.env.DATACUBE_IMPORT_HOSTS,priorProxy=process.env.DATACUBE_IMPORT_EGRESS_PROXY;
 try {process.env.DATACUBE_IMPORT_HOSTS='allowed.invalid';process.env.DATACUBE_IMPORT_EGRESS_PROXY='http://egress:8080';assert.equal((await w.call('POST',`/v1/folders/${w.home}/import`,{url:'https://outside.invalid/a.ipynb'})).statusCode,403);}
 finally{if(priorHosts===undefined)delete process.env.DATACUBE_IMPORT_HOSTS;else process.env.DATACUBE_IMPORT_HOSTS=priorHosts;if(priorProxy===undefined)delete process.env.DATACUBE_IMPORT_EGRESS_PROXY;else process.env.DATACUBE_IMPORT_EGRESS_PROXY=priorProxy;}
 const dbc=await w.call('GET',`/v1/notebooks/${first.json().items[0].ref.id}/export?format=dbc`);
 assert.equal((await upload('Volta.dbc',dbc.rawPayload)).statusCode,201);
 for(const [format,extension] of [['html','html'],['rmd','Rmd']] as const){
  const exported=await w.call('GET',`/v1/notebooks/${first.json().items[0].ref.id}/export?format=${format}`);
  const back=await upload(`Volta.${extension}`,exported.rawPayload);assert.equal(back.statusCode,201,back.body);
 }
});
