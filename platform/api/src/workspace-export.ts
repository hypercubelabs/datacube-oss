import { createFilesService, Denied, unwrap } from '@datacube/catalog';
import { exportNotebook, zip } from '@datacube/notebooks';
import type { ArchiveFile } from '@datacube/notebooks';
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ApiContext } from './module.ts';
import type { SecurityRuntime } from './auth.ts';
import { workspaceServices } from './workspace-services.ts';
export async function exportWorkspaceFolder(context:ApiContext,security:SecurityRuntime,s:TenantSession,i:ResolvedIdentity,id:string,format:'dbc'|'source-zip'|'html-zip',ctx:{requestId:string}) {
 const {catalog,notebooks}=workspaceServices(context,security);
 const root=unwrap(await catalog.getWorkspaceEntry(s,i,id,ctx));if(root.kind!=='folder')throw new Refusal(404,'not_found');
 const files:ArchiveFile[]=[],paths=new Set<string>();let count=0;
 const component=(s:string)=>s.replace(/[\\/:\u0000-\u001f\u007f]/g,'_').replace(/^\.+$/,'_');
 async function walk(folder:string,prefix:string,depth=0):Promise<void>{
  if(depth>100)throw new Refusal(429,'quota_exceeded');let cursor:string|undefined;
  do{const page=unwrap(await catalog.listFolder(s,i,folder,{limit:200,...(cursor?{cursor}:{})},ctx));
   for(const entry of page.items){if(++count>1000)throw new Refusal(429,'quota_exceeded');
    if(entry.kind==='folder'){await walk(entry.ref.id,prefix+component(entry.name)+'/',depth+1);continue;}
    let content:Buffer,name:string;
    if(entry.kind==='file' && format==='source-zip'){
     const file=await createFilesService(catalog).get(s,i,entry.ref.id,ctx);if(file instanceof Denied)continue;content=Buffer.from(file.content);name=component(entry.name);
    }else if(entry.kind==='notebook'){
     const doc=await notebooks.get(s,i,entry.ref.id,null,ctx);if(doc instanceof Denied)continue;
     if(format==='dbc'){
      name=component(entry.name)+'.'+(doc.language==='python'?'python':doc.language);
      content=Buffer.from(JSON.stringify({version:'NotebookV1',name:entry.name,language:doc.language,commands:doc.cells.map(c=>({version:'CommandV1',command:c.kind==='markdown'?`%md\n${c.source}`:(c.language??doc.language)!==doc.language?`%${c.language}\n${c.source}`:c.source}))}));
     }else{const file=exportNotebook(doc,format==='html-zip'?'html':'source');name=file.filename;content=Buffer.from(file.content);}
    }else continue;
    let path=prefix+name;for(let n=1;paths.has(path);n++)path=prefix+`${n}-`+name;paths.add(path);files.push({name:path,content});
   }cursor=page.nextCursor??undefined;
  }while(cursor);
 }
 await walk(id,'');return {filename:component(root.name).replace(/[^A-Za-z0-9_.-]/g,'_').slice(0,100)+(format==='dbc'?'.dbc':'.zip'),content:zip(files)};
}
