import { extname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { NotebookCell, NotebookCreateRequest } from '@datacube/contracts-ts';
import { unzip, archiveLimit, archivePath } from './archive.ts';
type Language=NotebookCreateRequest['language'];
export type ImportedItem={path:string;kind:'file';content:string}|{path:string;kind:'notebook';language:Language;cells:NotebookCell[]};
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'file',reason:'invalid'}]);
const lang=(s:unknown):Language=>{if(s==='python3'||s==='py')return 'python';if(s==='python'||s==='sql'||s==='scala'||s==='r')return s;throw invalid();};
const cell=(source:string,language:Language,kind:'code'|'markdown'='code'):NotebookCell=>({id:'c-'+randomUUID(),kind,source,...(kind==='code'?{language}:{})});
const source=(s:unknown)=>{if(typeof s==='string')return s;if(Array.isArray(s)&&s.every(x=>typeof x==='string'))return s.join('');throw invalid();};
function magic(text:string,language:Language):NotebookCell {
 const match=/^%(md|python|sql|scala|r)\s*\n/.exec(text);
 return match?cell(text.slice(match[0].length),match[1]==='md'?language:lang(match[1]),match[1]==='md'?'markdown':'code'):cell(text,language);
}
export function parseWorkspaceImport(name:string,buffer:Buffer,inArchive=false):ImportedItem[] {
 try {
  if(buffer.length>archiveLimit)throw invalid();archivePath(name);
  const extension=extname(name).toLowerCase();
  if(extension==='.zip'||extension==='.dbc'){
   const files=unzip(buffer);const items:ImportedItem[]=[];
   for(const file of files){
    if(extension==='.dbc'){
     const notebook=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(file.content)),language=lang(notebook.language);
     if(!Array.isArray(notebook.commands))throw invalid();
     const path=file.name.replace(/\.(python|scala|sql|r)$/i,'');
     items.push({path,kind:'notebook',language,cells:notebook.commands.map((c:{command:unknown})=>magic(source(c.command),language))});
    }else{
     // Compressed file cannot recursively expand other compressed files.
     if(/\.(zip|dbc)$/i.test(file.name))throw invalid();items.push(...parseWorkspaceImport(file.name,file.content,true));
    }
   }return items;
  }
  if(extension==='.md'&&!inArchive)throw new Refusal(422,'capability_unsupported');
  if(!['.ipynb','.py','.sql','.scala','.r','.rmd','.html','.md'].includes(extension))throw new Refusal(422,'capability_unsupported',[{field:'file',reason:'unsupported'}]);
  const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer);if(text.includes('\0'))throw invalid();
  let language:Language='python',cells:NotebookCell[];
  if(extension==='.ipynb'){
   const doc=JSON.parse(text);if(doc.nbformat!==4||!Array.isArray(doc.cells))throw invalid();
   language=lang(doc.metadata?.language_info?.name??doc.metadata?.kernelspec?.language??'python');
   cells=doc.cells.map((c:any)=>{const content=source(c.source);if(c.cell_type==='markdown')return cell(content,language,'markdown');if(c.cell_type!=='code')throw invalid();const mixed=/^%%(python|sql|scala|r)\s*\n/.exec(content);return mixed?cell(content.slice(mixed[0].length),lang(mixed[1])):cell(content,lang(c.metadata?.language??language));});
  }else if(extension==='.html'){
   const embedded=/<meta\s+name="datacube-notebook"\s+content="([A-Za-z0-9+/=]+)"\s*\/?\s*>/i.exec(text);
   if(embedded){const doc=JSON.parse(Buffer.from(embedded[1]!,'base64').toString('utf8'));language=lang(doc.language);cells=doc.cells;}
   else {
    const model=/DATABRICKS_NOTEBOOK_MODEL\s*=\s*['"]([A-Za-z0-9+/=]+)['"]/.exec(text);
    if(!model)throw invalid();const doc=JSON.parse(Buffer.from(model[1]!,'base64').toString('utf8'));language=lang(doc.language);if(!Array.isArray(doc.commands))throw invalid();cells=doc.commands.map((c:any)=>magic(source(c.command),language));
   }
  }else if(extension==='.rmd'){
   cells=[];let previous=0;const chunks=/^(`{3,}|~{3,})\{(r|python|sql|scala)[^}]*\}\s*\r?\n([\s\S]*?)^\1\s*$/gm;let m:RegExpExecArray|null;
   while((m=chunks.exec(text))){if(m.index>previous)cells.push(cell(text.slice(previous,m.index).trim(),'r','markdown'));cells.push(cell(m[3]!,lang(m[2])));previous=chunks.lastIndex;}
   if(previous<text.length)cells.push(cell(text.slice(previous).trim(),'r','markdown'));language='r';
  }else{
   language=extension==='.sql'?'sql':extension==='.scala'?'scala':extension==='.r'?'r':'python';
   if(!/^\s*(?:#|--|\/\/) (?:Databricks|Datacube) notebook source/m.test(text)&&!/^\s*(?:#|--|\/\/) COMMAND -+/m.test(text))return [{path:name,kind:'file',content:text}];
   const clean=text.replace(/^\s*(?:#|--|\/\/) (?:Databricks|Datacube) notebook source\s*\r?\n/,'');
   cells=clean.split(/^\s*(?:#|--|\/\/) COMMAND -+\s*$/m).map(part=>magic(part.trim().split('\n').map(l=>l.replace(/^(?:#|--|\/\/) MAGIC ?/,'')).join('\n'),language));
  }
  if(cells.length>100||cells.some(c=>!isValid('NotebookCell',c)))throw invalid();
  return [{path:name.slice(0,-extname(name).length),kind:'notebook',language,cells}];
 }catch(e){if(e instanceof Refusal)throw e;throw invalid();}
}
