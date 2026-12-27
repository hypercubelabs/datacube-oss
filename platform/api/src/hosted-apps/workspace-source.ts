// Deploy from a Workspace folder (CMP-06). The font is an immutable snapshot taken at the time of the deploy (files + digest, as in upload), never a live reference
// to the folder: changing the files then does not change the deployment. Everything is dealt with with the identity of the person who implements, by the doors of
// Workspace owner: folder that the person does not read is 404; the descent only passes through the subfolders reached from the chosen folder (list by parent,
// never by parent or by reference), so nothing outside the folder is read and there is no link to follow. Only file-type items enter; notebooks, queries and
// too many are left out. Tetos: 200 files, 4 MiB, 7 levels of subfolder and 2000 items visited.
import {Refusal} from '@datacube/contracts-ts';
import type {FolderPage,WorkspaceEntry,WorkspaceFile} from '@datacube/contracts-ts';
import {Denied} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {SourceFile} from './source.ts';

export interface WorkspaceSourcePort{
 readWorkspaceFolder(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<WorkspaceEntry|Denied>;
 listFolder(s:TenantSession,i:ResolvedIdentity,id:string,query:{limit?:number;cursor?:string},ctx:CatalogContext):Promise<FolderPage|Denied>;
 readFile(s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<WorkspaceFile|Denied>;
}
export const workspaceSourceLimits={files:200,bytes:4_194_304,depth:7,entries:2000,pathLength:200} as const;
// Same segment pattern as App path in contract (filePath): no starting point, no space, no bar.
const segment=/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const refuse=()=>new Refusal(422,'capability_unsupported',[{field:'workspace',reason:'unsupported'}]);
export interface WorkspaceSnapshot{folder:{id:string;path:string};files:SourceFile[]}
export async function workspaceSnapshot(port:WorkspaceSourcePort,s:TenantSession,i:ResolvedIdentity,folderId:string,ctx:CatalogContext):Promise<WorkspaceSnapshot>{
 const root=await port.readWorkspaceFolder(s,i,folderId,ctx);
 if(root instanceof Denied||root.kind!=='folder')throw new Refusal(404,'not_found');
 const files:SourceFile[]=[],visited=new Set<string>([root.ref.id]);
 let entries=0,bytes=0;
 async function walk(id:string,prefix:string,depth:number){
  let cursor:string|undefined;
  do{
   const page=await port.listFolder(s,i,id,{limit:200,...(cursor?{cursor}:{})},ctx);
   if(page instanceof Denied)throw new Refusal(404,'not_found');
   for(const entry of page.items){
    if(++entries>workspaceSourceLimits.entries)throw new Refusal(422,'quota_exceeded');
    if(entry.kind!=='folder'&&entry.kind!=='file')continue;
    if(!segment.test(entry.name))throw refuse();
    const path=prefix+entry.name;
    if(path.length>workspaceSourceLimits.pathLength)throw refuse();
    if(entry.kind==='folder'){
     // Cycle or folder already seen (should not exist in the tree): refuses instead of reading twice.
     if(visited.has(entry.ref.id)||depth>=workspaceSourceLimits.depth)throw refuse();
     visited.add(entry.ref.id);
     await walk(entry.ref.id,path+'/',depth+1);
     continue;
    }
    if(files.length>=workspaceSourceLimits.files)throw new Refusal(422,'quota_exceeded');
    const file=await port.readFile(s,i,entry.ref.id,ctx);
    if(file instanceof Denied)throw new Refusal(404,'not_found');
    const data=Buffer.from(file.content,'utf8');
    bytes+=data.length;
    if(bytes>workspaceSourceLimits.bytes)throw new Refusal(422,'quota_exceeded');
    files.push({path,content:data.toString('base64')});
   }
   cursor=page.nextCursor??undefined;
  }while(cursor);
 }
 await walk(root.ref.id,'',0);
 if(!files.length)throw refuse();
 return {folder:{id:root.ref.id,path:root.path},files};
}
