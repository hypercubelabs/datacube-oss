// Workspace folder snapshot as a deploy source: read only through the owner's door, only from the chosen folder, respect the limits and refuse what you don't read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import {Denied,hidden} from '@datacube/catalog';
import {workspaceSnapshot,workspaceSourceLimits} from '../../src/hosted-apps/workspace-source.ts';
import type {WorkspaceSourcePort} from '../../src/hosted-apps/workspace-source.ts';

type Node={id:string;kind:'folder'|'file'|'notebook';name:string;content?:string;children?:Node[];denied?:boolean};
const ref=(id:string)=>({tenantId:'t',workspaceId:'ws',kind:'folder',id,version:'r1'});

function port(tree:Node,pageSize=200):WorkspaceSourcePort&{reads:string[]}{
 const byId=new Map<string,Node>();const index=(n:Node)=>{if(byId.has(n.id))return;byId.set(n.id,n);n.children?.forEach(index);};index(tree);
 const entry=(n:Node)=>({ref:{...ref(n.id),kind:n.kind},parent:null,kind:n.kind,name:n.name,ownerSubjectId:'ana',classification:'internal' as const,revision:1,createdAt:'2026-11-10T00:00:00Z',updatedAt:'2026-11-10T00:00:00Z',path:'/Users/ana/'+n.name});
 const reads:string[]=[];
 return {reads,
  async readWorkspaceFolder(_s,_i,id){const n=byId.get(id);return !n||n.denied||n.kind!=='folder'?hidden():entry(n) as any;},
  async listFolder(_s,_i,id,q){
   const n=byId.get(id);if(!n||n.denied)return hidden();
   const all=(n.children??[]).map(entry),offset=Number(q.cursor??0),items=all.slice(offset,offset+pageSize);
   return {items,nextCursor:offset+pageSize<all.length?String(offset+pageSize):null} as any;
  },
  async readFile(_s,_i,id){const n=byId.get(id);reads.push(id);return !n||n.denied||n.kind!=='file'?hidden():{content:n.content??''} as any;},
 };
}
const s={} as any,i={principal:{workspaceId:'ws'}} as any,ctx={requestId:'t'};
const file=(id:string,name:string,content='x'):Node=>({id,kind:'file',name,content});
const folder=(id:string,name:string,children:Node[]):Node=>({id,kind:'folder',name,children});
const status=(code:number,reason?:string)=>(e:unknown)=>e instanceof Refusal&&e.status===code&&(!reason||e.code===reason);

test('Workspace source Apps: snapshot with files only, paths related to the directory and listing pagination',async()=>{
 const tree=folder('root','app',[file('a','app.py','print(1)'),{id:'nb',kind:'notebook',name:'notes'},folder('lib','lib',[file('b','util.py','x=1'),folder('deep','deep',[file('c','z.txt','')])]),file('y','app.yaml','command: [python, app.py]')]);
 const p=port(tree,2);
 const snap=await workspaceSnapshot(p,s,i,'root',ctx);
 assert.deepEqual(snap.folder,{id:'root',path:'/Users/ana/app'});
 assert.deepEqual(snap.files.map(f=>f.path),['app.py','lib/util.py','lib/deep/z.txt','app.yaml']);
 assert.equal(Buffer.from(snap.files[0]!.content,'base64').toString(),'print(1)');
 assert.deepEqual(p.reads,['a','b','c','y'],'reads only the files reached from the folder; the notebook is left out');
});
test('Workspace source Apps: folder that the person does not read, file that does not read and empty folder are refused without revealing',async()=>{
 await assert.rejects(workspaceSnapshot(port({...folder('root','app',[file('a','app.py')]),denied:true}),s,i,'root',ctx),status(404));
 await assert.rejects(workspaceSnapshot(port(folder('root','app',[])),s,i,'missing',ctx),status(404));
 await assert.rejects(workspaceSnapshot(port(folder('root','app',[{...file('a','app.py'),denied:true}])),s,i,'root',ctx),status(404));
 await assert.rejects(workspaceSnapshot(port(folder('root','app',[{id:'nb',kind:'notebook',name:'only'}])),s,i,'root',ctx),status(422,'capability_unsupported'));
});
test('Workspace source Apps: file limits, bytes, depth and names out of default',async()=>{
 const many=folder('root','app',Array.from({length:workspaceSourceLimits.files+1},(_,n)=>file('f'+n,'f'+n+'.py')));
 await assert.rejects(workspaceSnapshot(port(many),s,i,'root',ctx),status(422,'quota_exceeded'));
 const big=folder('root','app',[file('a','a.py','x'.repeat(3_000_000)),file('b','b.py','y'.repeat(1_500_000))]);
 await assert.rejects(workspaceSnapshot(port(big),s,i,'root',ctx),status(422,'quota_exceeded'));
 let deep:Node=file('leaf','leaf.py');for(let n=8;n>=1;n--)deep=folder('d'+n,'d'+n,[deep]);
 await assert.rejects(workspaceSnapshot(port(folder('root','app',[deep])),s,i,'root',ctx),status(422,'capability_unsupported'));
 for(const name of ['.env','my file.py','../x','a/b'])await assert.rejects(workspaceSnapshot(port(folder('root','app',[file('a',name)])),s,i,'root',ctx),status(422,'capability_unsupported'),name);
 // Tree cycle: the folder already visited is not read twice or goes on.
 const loop:Node=folder('root','app',[file('a','app.py')]);loop.children!.push(folder('child','child',[loop]));
 await assert.rejects(workspaceSnapshot(port(loop),s,i,'root',ctx),status(422,'capability_unsupported'));
});
