import type {ResourceRef,SearchPage} from '@datacube/sdk';
import {classifyLine} from './input.ts';
export interface CitationQuery{start:number;end:number;query:string}
export interface Citation{resource:ResourceRef;title:string;kind:string}
export const citationStrings={
 title:'REFERENCES',loading:'Searching authorized references…',empty:'No matching references. Esc closes.',
 error:'References could not be loaded. Type again to retry.',checking:'Checking reference access…',
 unavailable:'This reference is no longer available. Search again.',
 hint:'↑↓ choose · Tab/Enter insert · Esc close · ID reference only; no content attached',
 footer:'  / commands · @ references · ↑ history · ? shortcuts',
};
export function citationQuery(value:string,cursor:number):CitationQuery|null{
 if(classifyLine(value).kind!=='tess')return null;
 const before=value.slice(0,cursor),match=/(?:^|\s)@([^\s@\[\]]*)$/.exec(before);
 if(!match||match[1]!.length>256)return null;
 const query=match[1]!,start=cursor-query.length-1;
 const tail=/^[^\s@\[\]]*/.exec(value.slice(cursor))![0];
 return {start,end:cursor+tail.length,query};
}
const allowed=new Set(['object','table','dataset','notebook']);
export function citationsFromPage(page:SearchPage,workspaceId:string,tenantId:string):Citation[]{
 const seen=new Set<string>();return page.items.flatMap(hit=>{
  const kind=hit.kind??hit.resource.kind,key=kind+':'+hit.resource.id;
  if(!allowed.has(kind)||hit.resource.workspaceId!==workspaceId||hit.resource.tenantId!==tenantId||seen.has(key))return [];
  seen.add(key);return [{resource:{...hit.resource},kind,title:hit.title.replace(/[\x00-\x1f\x7f-\x9f]/g,' ').slice(0,120)}];
 }).slice(0,10);
}
export function insertCitation(value:string,query:CitationQuery,citation:Citation):{value:string;cursor:number}{
 const token=`@[${citation.kind}:${encodeURIComponent(citation.resource.id)}] `;
 const prefix=value.slice(0,query.start)+token;
 return {value:prefix+value.slice(query.end),cursor:prefix.length};
}
