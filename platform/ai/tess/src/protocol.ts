import { containsSecret } from '@datacube/ai-memory';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ContractName, Source } from '@datacube/contracts-ts';
import { redactText, redactContent } from '@datacube/telemetry';

export const names = ['object','relation','saved_query','dataset','policy_search','semantic_search','memory_recall','find_tables','run_sql','propose_action','query_objects','call_function'] as const;
export const maxSqlChars = 8000;
export type ToolName = typeof names[number];
export interface ToolCall { name: string; arguments: Record<string, unknown>; title?: string }
export const maxToolTitle = 80;
export const bad = (field: string): Refusal => new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);
export function checked<T>(name:ContractName,value:unknown):T {if(!isValid(name,value))throw bad('body');return value as T;}
export const denied = (): Refusal => new Refusal(403,'forbidden');
export const conflict = (): Refusal => new Refusal(409,'revision_conflict');
export const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export function safeText(value: string, content = false): string {
  const redacted = content ? redactContent(value) : redactText(value);
  return containsSecret(redacted) ? '[conteúdo redigido]' : redacted;
}
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> => !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));
/** Object with all required keys and, at most, the optional ones listed (no other). */
const optional=(value: unknown, required: string[], extra: string[]): value is Record<string, unknown> => !!value && typeof value==='object' && !Array.isArray(value) && required.every(k=>Object.hasOwn(value,k)) && Object.keys(value).every(k=>required.includes(k)||extra.includes(k));
/** Dynamic tool validator (capabilities catalog). Receives the call already with the form {name,arguments}; the 12 statics never pass through here. */
export type ExtraCall = (call: { name: string; arguments: Record<string, unknown> }) => boolean;
export function validCall(value: unknown, extra?: ExtraCall): value is ToolCall {
  if (!(exact(value,['name','arguments']) || exact(value,['name','arguments','title']))) return false;
  if (!names.includes(value.name as ToolName)) return typeof value.name==='string' && !!extra && !!value.arguments && typeof value.arguments==='object' && !Array.isArray(value.arguments) && !Object.hasOwn(value,'title') && extra({name:value.name,arguments:value.arguments as Record<string,unknown>});
  if (Object.hasOwn(value,'title') && plain(value.title,maxToolTitle) !== value.title) return false;
  const a=value.arguments;
  if(value.name==='propose_action') return isValid('ActionProposalRequest',a);
  if(value.name==='find_tables') return exact(a,['query']) && typeof a.query==='string' && a.query.length<=256;
  if(value.name==='policy_search'||value.name==='semantic_search'||value.name==='memory_recall') return exact(a,['query']) && typeof a.query==='string' && a.query.trim().length>0 && a.query.length<=256;
  if(value.name==='query_objects')return optional(a,['typeId'],['query','limit']) && identifier.test(a.typeId as string) && (a.query===undefined||(typeof a.query==='string'&&a.query.length<=256)) && (a.limit===undefined||(Number.isInteger(a.limit)&&(a.limit as number)>=1&&(a.limit as number)<=20));
  if(value.name==='call_function')return optional(a,['functionId'],['arguments']) && identifier.test(a.functionId as string) && (a.arguments===undefined||(!!a.arguments&&typeof a.arguments==='object'&&!Array.isArray(a.arguments)&&Object.keys(a.arguments).length<=32));
  if(value.name==='run_sql') return exact(a,['sql']) && typeof a.sql==='string' && a.sql.trim().length>0 && a.sql.length<=maxSqlChars;
  return exact(a,['resource']) && isValid('ResourceRef',a.resource) && (a.resource as {kind:string}).kind===({object:'object',relation:'relation',saved_query:'query',dataset:'dataset'} as Record<string,string>)[value.name as string];
}
export interface Answer {answer:string;citations:string[];title?:string;summary?:string;followUps?:string[]}
export type Turn = Answer|{toolCalls:ToolCall[]};
/** Pure text of a line (without marking or control) and without secret. Invalid value is discarded, never fixed or invented. */
function plain(value:unknown,max:number):string|undefined{
  if(typeof value!=='string')return undefined;
  const text=value.replace(/\s+/g,' ').trim();
  if(!text||text.length>max||/[<>\u0000-\u001f\u007f]/.test(text)||containsSecret(text))return undefined;
  return text;
}
/** An entire batch is validated before the first tool. No argument chooses tenant, subject or capacity. */
// Chat templates usually wrap JSON in text or a block ```json. Only one block is accepted; the surrounding text is discarded and the
// object continues to pass through the same strict validation.
export function jsonOf(text:string):unknown {
  try {return JSON.parse(text);}catch{/* try the block */}
  // The whole object wrapped in a block ``json (the text of the answer can bring code blocks inside): tries the most external block before the short block.
  const outer=/^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/.exec(text);
  if(outer){try {return JSON.parse(outer[1]!);}catch{/* Try the rest. */}}
  const fences=[...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n?```/g)];
  const braces=():string|undefined=>text.indexOf('{')>=0?text.slice(text.indexOf('{'),text.lastIndexOf('}')+1):undefined;
  const candidate=fences.length===1?fences[0]![1]:fences.length===0?braces():undefined;
  if(candidate===undefined)throw bad('model.output');
  try {return JSON.parse(candidate);}catch{throw bad('model.output');}
}
export function parseTurn(text:string,extra?:ExtraCall):Turn {
  let value=jsonOf(text);
  if(value&&typeof value==='object'&&!Array.isArray(value)){
    const keys=Object.keys(value),extras=['title','summary','followUps'];
    if(keys.includes('answer')&&keys.includes('citations')&&keys.every(k=>k==='answer'||k==='citations'||extras.includes(k))){
      const v=value as Record<string,unknown>;
      if(typeof v.answer==='string'&&v.answer.trim().length>0&&v.answer.length<=32000&&Array.isArray(v.citations)&&v.citations.length<=64&&v.citations.every(c=>typeof c==='string')){
        const turn:Answer={answer:v.answer,citations:v.citations as string[]};
        const title=plain(v.title,300),summary=plain(v.summary,500);
        if(title)turn.title=title;if(summary)turn.summary=summary;
        if(Array.isArray(v.followUps)){const list=[...new Set(v.followUps.map(f=>plain(f,200)).filter((f):f is string=>!!f))].slice(0,3);if(list.length)turn.followUps=list;}
        return turn;
      }
    }
  }
  // Call title: plain optional text, never authority. Invalid title is discarded (call continues to be valid, with the default label).
  if(exact(value,['toolCalls'])&&Array.isArray(value.toolCalls))value={toolCalls:value.toolCalls.map(call=>{if(!call||typeof call!=='object'||Array.isArray(call)||!Object.hasOwn(call,'title'))return call;const {title,...rest}=call as Record<string,unknown>;const clean=plain(title,maxToolTitle);return clean?{...rest,title:clean}:rest;})};
  if(exact(value,['toolCalls'])&&Array.isArray(value.toolCalls)&&value.toolCalls.length>0&&value.toolCalls.length<=16&&value.toolCalls.every(c=>validCall(c,extra)))return value as Turn;
  throw bad('model.output');
}
export const sourceKey = (source:Source):string => digest({resource:source.resource,contentDigest:source.contentDigest});
export { systemProtocol } from '@datacube/ai-prompts/protocol';
const pad=(n:number):string=>String(n).padStart(2,'0');
/** Provisional title as in the reference: data/hora local `YYYY-MM-DD HH_mm_ss`. */
export const provisionalTitle=(d=new Date()):string=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}_${pad(d.getMinutes())}_${pad(d.getSeconds())}`;
