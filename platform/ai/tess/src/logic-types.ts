import {Refusal, isValid, digest} from '@datacube/contracts-ts';
import type {ResourceRef, TypedValue, ObjectRef, Source, ObjectQuery} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {ModelRouter} from '@datacube/ai-router';
import type {OntologyService} from '@datacube/ontology';
import type {ActionsService} from '@datacube/actions';
import type {createSemanticService} from './semantic-search.ts';

export type Context = {requestId:string;expectedRunUpdatedAt?:string;deadlineAt?:number;evaluation?:boolean};
export type Binding = {literal:TypedValue}|{input:string;path?:string[]}|{blockId:string;path?:string[]};
export type Block = {id:string;name?:string} & (
  {kind:'object-query';objectType:ResourceRef;select:string[];limit:number;filters:Array<{property:string;operator:'eq'|'lt'|'gt'|'contains';value:TypedValue}>} |
  {kind:'semantic-search';indexIds:ResourceRef[];query:string;maxChunks:number} |
  {kind:'llm';instruction:string} |
  {kind:'action-proposal';definition:ResourceRef;parameters:Record<string,Binding>});
export type LogicDefinition = {name:string;description?:string;inputs:Array<
  {id:string;name:string;kind:'text';required:boolean} |
  {id:string;name:string;kind:'object';required:boolean;objectType:ResourceRef;select:string[]}>;
  blocks:Block[];output:{blockId:string|null;path?:string[]}};
export type Evidence = {kind:'object';object:ObjectRef;select:string[];digest:string} |
  {kind:'object-query';query:ObjectQuery;digest:string;classification:'restricted'} |
  {kind:'semantic';source:Source;classification:'public'|'internal'|'restricted'} |
  {kind:'semantic-search';searchId:string;indexes:Array<{ref:ResourceRef;generation:number;modelDigest:string}>;digest:string;classification:'internal'};
export type Variable = {value:unknown;evidence:Evidence[]};
export type Stage = {definition:ResourceRef;input:Record<string,TypedValue>;readSet:ObjectRef[];rules:boolean};
export type Trace = {id:string;kind:Block['kind'];state:'succeeded'|'failed'|'skipped';durationMs:number;
  inputDigest:string;outputDigest?:string;input?:string;output?:string;modelInvocation?:ResourceRef;
  inputTokens?:number|null;outputTokens?:number|null};
export type RunView = {ref:ResourceRef;function:ResourceRef;version:number;state:'running'|'succeeded'|'failed'|'interrupted';
  createdAt:string;updatedAt:string;output:string|null;debug:{blocks:Trace[];durationMs:number;inputTokens:number|null;outputTokens:number|null};
  modelInvocation:ResourceRef|null;proposal:ResourceRef|null;proposalReady:boolean;error:string|null};
export type Receipt = {evaluation?:boolean;view:RunView;definition:LogicDefinition;revision:number;published:boolean;inputs:unknown;
  evidence:Evidence[];stages:Record<string,Stage>;proposals:Record<string,ResourceRef>};
export type Options = {router?:Pick<ModelRouter,'invoke'>;ontology?:Pick<OntologyService,'getObject'|'queryObjects'|'getTypeVersion'>&Partial<Pick<OntologyService,'queryEvidence'>>;
  actions?:Pick<ActionsService,'getDefinition'|'canPropose'|'createProposal'|'getProposal'>;
  semantic?:ReturnType<typeof createSemanticService>;cursorKey?:Uint8Array};
export const missing=()=>new Refusal(404,'not_found');
export const bad=()=>new Refusal(400,'invalid_schema');
export const conflict=()=>new Refusal(409,'revision_conflict');
export const scope=(s:TenantSession,i:ResolvedIdentity)=>[s.tenantId,i.principal.workspaceId];
export function privateIdentity(i:ResolvedIdentity){
  if(i.delegate||i.principal.delegatedSubjectId!==undefined)throw missing();
}
export const ref=(s:TenantSession,i:ResolvedIdentity,kind:string,id:string,version='r1'):ResourceRef=>
  ({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id,version});
const unsafe=new Set(['__proto__','prototype','constructor']);
export function pathValue(value:unknown,path:string[]=[]):unknown{
  for(const part of path){
    if(unsafe.has(part)||value===null||typeof value!=='object'||!Object.hasOwn(value,part))throw bad();
    value=(value as Record<string,unknown>)[part];
  }
  return value;
}
export function templateRefs(text:string):string[][]{
  const refs:string[][]=[];
  const rest=text.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){0,4})\s*\}\}/g,(_,v:string)=>{
    const path=v.split('.');if(path.some(p=>unsafe.has(p)))throw bad();refs.push(path);return '';
  });
  if(rest.includes('{{')||rest.includes('}}'))throw bad();return refs;
}
export function checked(input:unknown,configured=false):LogicDefinition{
  if(!isValid('LogicFunctionDefinition',input))throw bad();
  const d=input as LogicDefinition,available=new Set<string>();let calls=0;
  for(const entry of d.inputs){if(unsafe.has(entry.id)||available.has(entry.id))throw bad();available.add(entry.id);}
  for(const block of d.blocks){
    if(unsafe.has(block.id)||available.has(block.id))throw bad();
    const references=block.kind==='llm'?templateRefs(block.instruction):block.kind==='semantic-search'?templateRefs(block.query):[];
    for(const [id] of references)if(!available.has(id!))throw bad();
    if(block.kind==='action-proposal')for(const binding of Object.values(block.parameters)){
      if('literal' in binding)continue;
      const id='input' in binding?binding.input:binding.blockId;
      if(!available.has(id)||binding.path?.some(p=>unsafe.has(p)))throw bad();
      if('input' in binding&&!d.inputs.some(x=>x.id===id))throw bad();
      if('blockId' in binding&&!d.blocks.slice(0,d.blocks.indexOf(block)).some(x=>x.id===id))throw bad();
    }
    if(block.kind==='llm'&&++calls>3)throw bad();available.add(block.id);
  }
  if(d.output.blockId!==null&&!d.blocks.some(x=>x.id===d.output.blockId))throw bad();
  if(configured&&d.output.blockId===null)throw bad();
  if(d.output.path?.some(p=>unsafe.has(p)))throw bad();
  return structuredClone(d);
}
export const uniqueEvidence=(values:Evidence[])=>[...new Map(values.map(v=>[digest(v),v])).values()];
export class LogicLimitError extends Error{}
export function textOf(value:unknown,max=32768):string{
  const text=typeof value==='string'?value:JSON.stringify(value)??'null';
  if(Buffer.byteLength(text)>max)throw new LogicLimitError('limit_exceeded');return text;
}
