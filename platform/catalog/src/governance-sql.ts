// Governance SQL Commands (DAT-102): CREATE/ALTER/DROP GOVERNED TAG, CREATE/DROP/SHOW/DESCRIBE POLICY, CREATE/DROP/DESCRIBE FUNCTION, SHOW FUNCTIONS, ALTER
// TABLE ... SET/DROP ROW FILTER and SET/DROP MASK. The engine (DuckDB) does not see these commands: each one turns a call to the owner service, with the same validation and audit of the routes.
import { digest, Refusal } from '@datacube/contracts-ts';
import type { DataPolicyRequest, TableDetail, GovernedTagRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import { createDataPoliciesService } from './data-policies.ts';
import type { SqlPolicyFunctions } from './data-policies.ts';
import { createFunctionsService, catalogFunctionRow } from './functions.ts';
import type { FunctionRegistration } from './functions.ts';
import { createGovernedTagsService, idOf, isMetastoreAdmin } from './governed-tags.ts';
import { decideAndAudit, resolveCanonicalCatalog, catalogBindingAllows } from '@datacube/policy';
import { Denied } from './outcome.ts';
import type { CatalogService } from './index.ts';

interface Tok {t:'word'|'str'|'num'|'sym'|'quoted'|'dollar';v:string;s:number;e:number}
const invalid=(field='statement',message?:string)=>new Refusal(400,'invalid_schema',[{field,reason:'invalid'}],message?{errorClass:'parse',message}:undefined);
export function tokenize(source:string):Tok[]{
  const re=/\s+|\$\$[\s\S]*?\$\$|'(?:''|[^'])*'|`(?:``|[^`])*`|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_.\-:]*|[\s\S]/gy;
  const out:Tok[]=[];let m:RegExpExecArray|null;
  while(re.lastIndex<source.length&&(m=re.exec(source))){
    const x=m[0];if(/^\s+$/.test(x))continue;
    const s=m.index,e=re.lastIndex;
    if(x.startsWith('$$')&&x.length>=4)out.push({t:'dollar',v:x.slice(2,-2),s,e});
    else if(x[0]==="'")out.push({t:'str',v:x.slice(1,-1).replaceAll("''","'"),s,e});
    else if(x[0]==='`'&&x.length>=2)out.push({t:'quoted',v:x.slice(1,-1).replaceAll('``','`'),s,e});
    else if(/^\d/.test(x))out.push({t:'num',v:x,s,e});
    else if(/^[A-Za-z_]/.test(x))out.push({t:'word',v:x,s,e});
    else out.push({t:'sym',v:x,s,e});
    if(out.length>20000)throw invalid();
  }
  return out;
}
const up=(t?:Tok)=>t?.t==='word'?t.v.toUpperCase():'';
function readName(toks:Tok[],i:number):{parts:string[];next:number}{
  const parts:string[]=[];let n=i;
  for(;;){
    const t=toks[n];if(!t||!['word','quoted'].includes(t.t))throw invalid('name');
    if(t.t==='word')parts.push(...t.v.split('.').filter(Boolean));else parts.push(t.v);n++;
    if(toks[n]?.t==='sym'&&toks[n]!.v==='.'&&toks[n+1]){n++;continue;}
    break;
  }
  return {parts,next:n};
}
const sqlTypes:Record<string,string>={STRING:'string',VARCHAR:'string',TEXT:'string',INT:'integer',INTEGER:'integer',BIGINT:'integer',LONG:'integer',SMALLINT:'integer',DOUBLE:'double',FLOAT:'double',DECIMAL:'decimal',DEC:'decimal',NUMERIC:'decimal',BOOLEAN:'boolean',DATE:'date',TIMESTAMP:'timestamp'};
const typeNames:Record<string,string>={string:'STRING',integer:'BIGINT',double:'DOUBLE',decimal:'DECIMAL',boolean:'BOOLEAN',date:'DATE',timestamp:'TIMESTAMP'};
/** `sqlType` (DAT-156): INT/INTEGER, BIGINT/LONG, SMALLINT and DECIMAL(p,s) (standard (10.0), as in the reference) keep the type declared; the others only have `type` of the contract. */
function readType(toks:Tok[],i:number):{type:string;next:number;sqlType?:string}{
  const t=toks[i];if(t?.t!=='word'||!sqlTypes[t.v.toUpperCase()])throw invalid('type','unsupported data type');
  const word=t.v.toUpperCase();
  let n=i+1;const args:string[]=[];
  if(toks[n]?.v==='('){n++;while(toks[n]&&toks[n]!.v!==')'){if(toks[n]!.v!==',')args.push(toks[n]!.v);n++;}n++;}
  let sqlType:string|undefined;
  if(word==='INT'||word==='INTEGER')sqlType='INTEGER';
  else if(word==='BIGINT'||word==='LONG')sqlType='BIGINT';
  else if(word==='SMALLINT')sqlType='SMALLINT';
  else if(['DECIMAL','DEC','NUMERIC'].includes(word)){
    const p=args[0]===undefined?10:Number(args[0]),sc=args[1]===undefined?0:Number(args[1]);
    if(!Number.isInteger(p)||!Number.isInteger(sc)||p<1||p>38||sc<0||sc>p)throw invalid('type','invalid DECIMAL precision or scale');
    sqlType=`DECIMAL(${p},${sc})`;
  }
  return {type:sqlTypes[word]!,next:n,...(sqlType?{sqlType}:{})};
}
const forTypes:Record<string,string>={TABLES:'table',VOLUMES:'volume',MODELS:'model',FUNCTIONS:'function',SECRETS:'secret',SCHEMAS:'schema',CATALOGS:'catalog','MODEL SERVICES':'model_service','MODEL PROVIDER SERVICES':'model_provider_service','AGENT SERVICES':'agent_service','MCP SERVICES':'mcp_service',SKILLS:'skill'};
const forWords=Object.fromEntries(Object.entries(forTypes).map(([k,v])=>[v,k]));

export type Command=
  |{kind:'create_governed_tag';key:string;description?:string;values?:string[]}
  |{kind:'alter_governed_tag';key:string;description?:string;values?:string[]}
  |{kind:'drop_governed_tag';key:string}
  |{kind:'create_policy';orReplace:boolean;name:string;scope:{kind:'metastore'|'catalog'|'schema'|'table';parts:string[]};body:PolicyDraft}
  |{kind:'drop_policy';name:string;scope:{kind:'metastore'|'catalog'|'schema'|'table';parts:string[]}}
  |{kind:'show_policies';effective:boolean;scope:{kind:'metastore'|'catalog'|'schema'|'table';parts:string[]}}
  |{kind:'describe_policy';name:string;scope:{kind:'metastore'|'catalog'|'schema'|'table';parts:string[]}}
  |{kind:'create_function';orReplace:boolean;name:string[];parameters:Array<{name:string;type:string;sqlType?:string}>;returnType:string;returnSqlType?:string;comment?:string;deterministic:boolean;language:'sql'|'python';body:string;parameterStyle?:'pandas';handler?:string;environment?:{dependencies:string[];environmentVersion?:string}}
  |{kind:'drop_function';name:string[];ifExists:boolean}
  |{kind:'describe_function';name:string[]}
  |{kind:'show_functions';catalog:string;schema:string}
  |{kind:'show_views';catalog?:string;schema?:string}
  |{kind:'set_row_filter';table:string[];fn:string[];columns:string[]}
  |{kind:'drop_row_filter';table:string[]}
  |{kind:'set_mask';table:string[];column:string;fn:string[];using:Array<{alias:string}|{constant:string|number}>}
  |{kind:'drop_mask';table:string[];column:string}
  |{kind:'create_table';name:string[];ifNotExists:boolean;comment?:string;columns:Array<{name:string;type:string;mask?:{fn:string[];using:Array<{alias:string}|{constant:string|number}>}}>;rowFilter?:{fn:string[];columns:string[]}};
export interface PolicyDraft {type:'row_filter'|'column_mask'|'grant'|'deny';comment?:string;fn?:string[];privileges?:string[];to:string[];except:string[];forType:string;when?:string;match:Array<{alias:string;condition:string}>;onColumn?:string;using:Array<{alias:string}|{constant:string|number}>}

function scopeOf(toks:Tok[],i:number):{scope:{kind:'metastore'|'catalog'|'schema'|'table';parts:string[]};next:number}{
  const w=up(toks[i]);
  if(w==='METASTORE')return {scope:{kind:'metastore',parts:[]},next:i+1};
  if(!['CATALOG','SCHEMA','TABLE'].includes(w))throw invalid('scope');
  const n=readName(toks,i+1);return {scope:{kind:w.toLowerCase() as 'catalog',parts:n.parts},next:n.next};
}
function list(toks:Tok[]):string[]{
  const out:string[]=[];let cur:string[]=[];
  for(const t of toks){if(t.v===','&&t.t==='sym'){out.push(cur.join(' '));cur=[];}else cur.push(t.v);}
  if(cur.length)out.push(cur.join(' '));return out.filter(Boolean);
}
const phrases:string[][]=[['COMMENT'],['ROW','FILTER'],['COLUMN','MASK'],['GRANT'],['DENY'],['TO'],['EXCEPT'],['FOR'],['WHEN'],['MATCH','COLUMNS'],['ON','COLUMN'],['USING','COLUMNS']];
function sections(toks:Tok[],from:number):Map<string,Tok[]>{
  const marks:Array<{key:string;at:number;len:number}>=[];let depth=0;
  for(let n=from;n<toks.length;n++){
    const t=toks[n]!;if(t.t==='sym'&&t.v==='(')depth++;else if(t.t==='sym'&&t.v===')')depth--;
    if(depth!==0||t.t!=='word')continue;
    const hit=phrases.find(p=>p.every((w,k)=>up(toks[n+k])===w));
    if(hit)marks.push({key:hit.join(' '),at:n,len:hit.length});
  }
  const out=new Map<string,Tok[]>();
  marks.forEach((m,k)=>{if(out.has(m.key))throw invalid(m.key.toLowerCase(),'duplicated clause');out.set(m.key,toks.slice(m.at+m.len,marks[k+1]?.at??toks.length));});
  if(marks[0]&&marks[0].at!==from)throw invalid('policy','unexpected tokens before '+marks[0].key);
  return out;
}
function constants(toks:Tok[]):Array<{alias:string}|{constant:string|number}>{
  const inner=toks[0]?.v==='('?toks.slice(1,toks.at(-1)?.v===')'?-1:undefined):toks;
  const groups:Tok[][]=[[]];for(const t of inner){if(t.t==='sym'&&t.v===',')groups.push([]);else groups.at(-1)!.push(t);}
  return groups.filter(g=>g.length).map(g=>{const t=g[0]!;return g.length===1&&t.t==='str'?{constant:t.v}:g.length===1&&t.t==='num'?{constant:Number(t.v)}:{alias:readName(g,0).parts.join('.')};});
}
function textOf(source:string,toks:Tok[]|undefined):string|undefined{return toks?.length?source.slice(toks[0]!.s,toks.at(-1)!.e):undefined;}
export function parseGovernanceStatement(raw:string):Command|null{
  const source=raw.trim().replace(/;+\s*$/,'');if(!source||source.length>65536)return null;
  const toks=tokenize(source),w=(n:number)=>up(toks[n]);
  const gov=()=>{
    if(w(0)==='CREATE'&&w(1)==='GOVERNED'&&w(2)==='TAG'){
      const n=readName(toks,3),rest=toks.slice(n.next);let description:string|undefined,values:string[]|undefined,k=0;
      while(k<rest.length){
        if(up(rest[k])==='DESCRIPTION'&&rest[k+1]?.t==='str'){description=rest[k+1]!.v;k+=2;}
        else if(up(rest[k])==='VALUES'&&rest[k+1]?.v==='('){let e=k+2;const vals:string[]=[];while(rest[e]&&rest[e]!.v!==')'){if(rest[e]!.t==='str')vals.push(rest[e]!.v);else if(rest[e]!.v!==',')throw invalid('values');e++;}values=vals;k=e+1;}
        else throw invalid('statement');
      }
      return {kind:'create_governed_tag',key:n.parts.join('.'),description,values} as Command;
    }
    if(w(0)==='ALTER'&&w(1)==='GOVERNED'&&w(2)==='TAG'){
      const n=readName(toks,3),rest=toks.slice(n.next);
      if(up(rest[0])!=='SET')throw invalid();
      if(up(rest[1])==='DESCRIPTION'&&rest[2]?.t==='str')return {kind:'alter_governed_tag',key:n.parts.join('.'),description:rest[2]!.v};
      if(up(rest[1])==='VALUES'&&rest[2]?.v==='('){const vals:string[]=[];for(let e=3;rest[e]&&rest[e]!.v!==')';e++){if(rest[e]!.t==='str')vals.push(rest[e]!.v);else if(rest[e]!.v!==',')throw invalid('values');}return {kind:'alter_governed_tag',key:n.parts.join('.'),values:vals};}
      throw invalid();
    }
    if(w(0)==='DROP'&&w(1)==='GOVERNED'&&w(2)==='TAG')return {kind:'drop_governed_tag',key:readName(toks,3).parts.join('.')};
    return null;
  };
  const g=gov() as Command|null;if(g)return g;
  if(w(0)==='CREATE'){
    let n=1;const orReplace=w(1)==='OR'&&w(2)==='REPLACE';if(orReplace)n=3;
    if(w(n)==='POLICY'){
      const name=readName(toks,n+1);if(up(toks[name.next])!=='ON')throw invalid('policy');
      const sc=scopeOf(toks,name.next+1),sec=sections(toks,sc.next);
      const type=sec.has('ROW FILTER')?'row_filter':sec.has('COLUMN MASK')?'column_mask':sec.has('GRANT')?'grant':sec.has('DENY')?'deny':null;
      if(!type)throw invalid('policy','expected ROW FILTER, COLUMN MASK, GRANT or DENY');
      const kw=type==='row_filter'?'ROW FILTER':type==='column_mask'?'COLUMN MASK':type==='grant'?'GRANT':'DENY';
      const forToks=sec.get('FOR')??[],forWord=forToks.map(t=>t.v.toUpperCase()).join(' '),forType=forTypes[forWord];
      if(!forType)throw invalid('for','unsupported FOR clause');
      const match=(sec.get('MATCH COLUMNS')?[...(()=>{const out:Array<{alias:string;condition:string}>=[];const t=sec.get('MATCH COLUMNS')!;let start=0,depth=0;
        for(let k=0;k<=t.length;k++){const x=t[k];if(x?.v==='(')depth++;if(x?.v===')')depth--;
          if(k===t.length||x!.t==='sym'&&x!.v===','&&depth===0){const part=t.slice(start,k);start=k+1;const as=part.map((p,ix)=>up(p)==='AS'?ix:-1).filter(ix=>ix>=0).at(-1)??-1;if(as<1||!part[as+1])throw invalid('match');out.push({condition:source.slice(part[0]!.s,part[as-1]!.e),alias:part[as+1]!.v});}}
        return out;})()]:[]);
      const draft:PolicyDraft={type,to:list(sec.get('TO')??[]),except:list(sec.get('EXCEPT')??[]),forType,match,using:sec.get('USING COLUMNS')?constants(sec.get('USING COLUMNS')!):[]};
      const comment=sec.get('COMMENT')?.[0];if(comment?.t==='str')draft.comment=comment.v;
      const when=textOf(source,sec.get('WHEN'));if(when)draft.when=when;
      const onColumn=sec.get('ON COLUMN');if(onColumn?.[0])draft.onColumn=onColumn[0].v;
      if(type==='row_filter'||type==='column_mask')draft.fn=readName(sec.get(kw)??[],0).parts;
      else draft.privileges=type==='deny'?['MANAGE ACCESS CONTROL']:list(sec.get('GRANT')!).map(p=>p.toUpperCase());
      if(type==='deny'&&list(sec.get('DENY')!).join(' ').toUpperCase()!=='MANAGE ACCESS CONTROL')throw invalid('privileges');
      return {kind:'create_policy',orReplace,name:name.parts.join('.'),scope:sc.scope,body:draft};
    }
    if(w(n)==='FUNCTION')return parseCreateFunction(source,toks,n+1,orReplace);
    if(w(n)==='TABLE'&&!orReplace)return parseCreateTable(source,toks,n+1);
    return null;
  }
  if(w(0)==='DROP'&&w(1)==='POLICY'){
    const name=readName(toks,2);if(up(toks[name.next])!=='ON')throw invalid('policy');
    return {kind:'drop_policy',name:name.parts.join('.'),scope:scopeOf(toks,name.next+1).scope};
  }
  if(w(0)==='SHOW'&&(w(1)==='POLICIES'||w(1)==='EFFECTIVE'&&w(2)==='POLICIES')){
    const at=w(1)==='POLICIES'?2:3;if(up(toks[at])!=='ON')throw invalid('policy');
    return {kind:'show_policies',effective:w(1)==='EFFECTIVE',scope:scopeOf(toks,at+1).scope};
  }
  if(w(0)==='DESCRIBE'&&w(1)==='POLICY'){
    const name=readName(toks,2);if(up(toks[name.next])!=='ON')throw invalid('policy');
    return {kind:'describe_policy',name:name.parts.join('.'),scope:scopeOf(toks,name.next+1).scope};
  }
  if(w(0)==='DROP'&&w(1)==='FUNCTION'){
    const ifExists=w(2)==='IF'&&w(3)==='EXISTS';return {kind:'drop_function',name:readName(toks,ifExists?4:2).parts,ifExists};
  }
  if((w(0)==='DESCRIBE'||w(0)==='DESC')&&w(1)==='FUNCTION'){const at=w(2)==='EXTENDED'?3:2;return {kind:'describe_function',name:readName(toks,at).parts};}
  if(w(0)==='SHOW'&&w(1)==='FUNCTIONS'){
    if(!['IN','FROM'].includes(w(2)))throw invalid('schema','SHOW FUNCTIONS requires IN catalog.schema');
    const p=readName(toks,3).parts;if(p.length!==2)throw invalid('schema');return {kind:'show_functions',catalog:p[0]!,schema:p[1]!};
  }
  if(w(0)==='SHOW'&&w(1)==='VIEWS'){
    if(!w(2))return {kind:'show_views'};
    if(!['IN','FROM'].includes(w(2)))throw invalid('schema','SHOW VIEWS accepts only IN catalog[.schema]');
    const p=readName(toks,3).parts;if(p.length<1||p.length>2)throw invalid('schema');return {kind:'show_views',catalog:p[0]!,...(p[1]?{schema:p[1]}:{})};
  }
  if(w(0)==='ALTER'&&w(1)==='VIEW'){
    const v=readName(toks,2);
    if(w(v.next)==='SET'&&w(v.next+1)==='ROW'&&w(v.next+2)==='FILTER')throw invalid('statement',"[PARSE_SYNTAX_ERROR] Syntax error at or near 'ROW'. SQLSTATE: 42601");
  }
  if(w(0)==='ALTER'&&w(1)==='TABLE'){
    const t=readName(toks,2),n=t.next;
    if(w(n)==='SET'&&w(n+1)==='ROW'&&w(n+2)==='FILTER'){
      const fn=readName(toks,n+3);if(up(toks[fn.next])!=='ON'||toks[fn.next+1]?.v!=='(')throw invalid('rowFilter');
      const cols:string[]=[];for(let e=fn.next+2;toks[e]&&toks[e]!.v!==')';e++)if(toks[e]!.v!==',')cols.push(toks[e]!.v);
      return {kind:'set_row_filter',table:t.parts,fn:fn.parts,columns:cols};
    }
    if(w(n)==='DROP'&&w(n+1)==='ROW'&&w(n+2)==='FILTER')return {kind:'drop_row_filter',table:t.parts};
    if(w(n)==='ALTER'&&w(n+1)==='COLUMN'){
      const col=toks[n+2];if(!col)throw invalid('column');
      if(w(n+3)==='SET'&&w(n+4)==='MASK'){
        const fn=readName(toks,n+5);let using:Array<{alias:string}|{constant:string|number}>=[];
        if(up(toks[fn.next])==='USING'&&up(toks[fn.next+1])==='COLUMNS')using=constants(toks.slice(fn.next+2));
        return {kind:'set_mask',table:t.parts,column:col.v,fn:fn.parts,using};
      }
      if(w(n+3)==='DROP'&&w(n+4)==='MASK')return {kind:'drop_mask',table:t.parts,column:col.v};
    }
  }
  return null;
}
/** CREATE TABLE [IF NOT EXISTS] c.s.t (col TIPO [NOT NULL] [MASK fn [USING COLUMNS (...)]] [COMMENT 'x'], ...) [WITH ROW FILTER fn ON (cols)] [COMMENT 'x']. CTAS and other forms follow for the engine. */
function parseCreateTable(source:string,toks:Tok[],at:number):Command|null{
  let n=at;const ifNotExists=up(toks[n])==='IF'&&up(toks[n+1])==='NOT'&&up(toks[n+2])==='EXISTS';if(ifNotExists)n+=3;
  const name=readName(toks,n);n=name.next;
  if(toks[n]?.v!=='(')return null;n++;
  const columns:Array<{name:string;type:string;mask?:{fn:string[];using:Array<{alias:string}|{constant:string|number}>}}>=[];
  while(toks[n]&&toks[n]!.v!==')'){
    const c=toks[n++]!;if(!['word','quoted'].includes(c.t))throw invalid('columns');
    const ty=readType(toks,n);n=ty.next;const col:(typeof columns)[number]={name:c.v,type:ty.type};
    for(;toks[n]&&toks[n]!.v!==','&&toks[n]!.v!==')';){
      const k=up(toks[n]);
      if(k==='NOT'&&up(toks[n+1])==='NULL')n+=2;
      else if(k==='COMMENT'&&toks[n+1]?.t==='str')n+=2;
      else if(k==='MASK'){
        const fn=readName(toks,n+1);n=fn.next;let using:Array<{alias:string}|{constant:string|number}>=[];
        if(up(toks[n])==='USING'&&up(toks[n+1])==='COLUMNS'&&toks[n+2]?.v==='('){let e=n+3,depth=1;while(toks[e]&&depth){if(toks[e]!.v==='(')depth++;else if(toks[e]!.v===')')depth--;e++;}using=constants(toks.slice(n+2,e));n=e;}
        col.mask={fn:fn.parts,using};
      }else throw invalid('columns','unexpected '+toks[n]!.v);
    }
    columns.push(col);if(toks[n]?.v===',')n++;
  }
  if(toks[n]?.v!==')'||!columns.length)throw invalid('columns');n++;
  let rowFilter:{fn:string[];columns:string[]}|undefined,comment:string|undefined;
  while(n<toks.length){
    const k=up(toks[n]);
    if(k==='WITH'&&up(toks[n+1])==='ROW'&&up(toks[n+2])==='FILTER'){
      const fn=readName(toks,n+3);if(up(toks[fn.next])!=='ON'||toks[fn.next+1]?.v!=='(')throw invalid('rowFilter');
      const cols:string[]=[];let e=fn.next+2;for(;toks[e]&&toks[e]!.v!==')';e++)if(toks[e]!.v!==',')cols.push(toks[e]!.v);
      rowFilter={fn:fn.parts,columns:cols};n=e+1;
    }else if(k==='COMMENT'&&toks[n+1]?.t==='str'){comment=toks[n+1]!.v;n+=2;}
    else throw invalid('statement','unexpected '+toks[n]!.v);
  }
  void source;
  return {kind:'create_table',name:name.parts,ifNotExists,columns,...(rowFilter?{rowFilter}:{}),...(comment?{comment}:{})};
}
function parseCreateFunction(source:string,toks:Tok[],at:number,orReplace:boolean):Command{
  const name=readName(toks,at);let n=name.next;
  if(toks[n]?.v!=='(')throw invalid('parameters');n++;
  const parameters:Array<{name:string;type:string;sqlType?:string}>=[];
  while(toks[n]&&toks[n]!.v!==')'){
    const p=toks[n++]!;if(!['word','quoted'].includes(p.t))throw invalid('parameters');
    const ty=readType(toks,n);n=ty.next;parameters.push({name:p.v,type:ty.type,...(ty.sqlType?{sqlType:ty.sqlType}:{})});
    while(toks[n]&&toks[n]!.v!==','&&toks[n]!.v!==')')n++; // parameter COMMENT/DEFAULT are ignored
    if(toks[n]?.v===',')n++;
  }
  n++;
  if(up(toks[n])!=='RETURNS')throw invalid('returns');
  const ret=readType(toks,n+1);n=ret.next;
  let comment:string|undefined,deterministic=false,language:'sql'|'python'='sql',body='',parameterStyle:'pandas'|undefined,handler:string|undefined,environment:{dependencies:string[];environmentVersion?:string}|undefined;
  for(;n<toks.length;){
    const k=up(toks[n]);
    if(k==='COMMENT'&&toks[n+1]?.t==='str'){comment=toks[n+1]!.v;n+=2;}
    else if(k==='DETERMINISTIC'){deterministic=true;n++;}
    else if(k==='NOT'&&up(toks[n+1])==='DETERMINISTIC')n+=2;
    else if(k==='LANGUAGE'){const l=up(toks[n+1]);if(!['SQL','PYTHON'].includes(l))throw invalid('language');language=l==='PYTHON'?'python':'sql';n+=2;}
    // UDF Python in batch reference (DAT-110): PARAMETER STYLE PANDAS and HANDLER 'name'.
    else if(k==='PARAMETER'&&up(toks[n+1])==='STYLE'){if(up(toks[n+2])!=='PANDAS')throw invalid('parameterStyle');parameterStyle='pandas';n+=3;}
    else if(k==='HANDLER'&&toks[n+1]?.t==='str'){handler=toks[n+1]!.v;n+=2;}
    // ENVIRONMENT (dependencies = '["pandas===3.0.6"]', environment_version = 'None') of the reference (DAT-156): dependencies are checked against the closed list of runtime when saving.
    else if(k==='ENVIRONMENT'&&toks[n+1]?.v==='('){
      n+=2;const dependencies:string[]=[];let environmentVersion:string|undefined,seen=false;
      while(toks[n]&&toks[n]!.v!==')'){
        const key=toks[n]!.v.toLowerCase();
        if(toks[n+1]?.v!=='='||toks[n+2]?.t!=='str')throw invalid('environment',"expected key = 'value'");
        const value=toks[n+2]!.v;
        if(key==='dependencies'){
          let list:unknown;try{list=JSON.parse(value);}catch{throw invalid('environment','dependencies must be a JSON array of strings');}
          if(!Array.isArray(list)||list.length>50||!list.every(x=>typeof x==='string'&&x.length>0&&x.length<=200))throw invalid('environment','dependencies must be a JSON array of strings');
          dependencies.push(...(list as string[]));seen=true;
        }else if(key==='environment_version'){
          if(!/^(None|[1-9][0-9]{0,1})$/.test(value))throw invalid('environment','unsupported environment_version');
          environmentVersion=value;
        }else throw invalid('environment','unexpected '+toks[n]!.v);
        n+=3;if(toks[n]?.v===',')n++;
      }
      if(toks[n]?.v!==')')throw invalid('environment');
      n++;void seen;environment={dependencies,...(environmentVersion!==undefined?{environmentVersion}:{})};
    }
    else if(k==='RETURN'){body=source.slice(toks[n+1]?.s??source.length).trim();n=toks.length;if(!body)throw invalid('body');}
    else if(k==='AS'&&['dollar','str'].includes(toks[n+1]?.t??'')){body=toks[n+1]!.v;n=toks.length;}
    else throw invalid('statement','unexpected '+toks[n]!.v);
  }
  if(!body)throw invalid('body','missing RETURN or AS body');
  if((parameterStyle!==undefined||handler!==undefined)&&(language!=='python'||parameterStyle===undefined||handler===undefined))throw invalid('handler','PARAMETER STYLE PANDAS requires LANGUAGE PYTHON and HANDLER');
  if(environment!==undefined&&language!=='python')throw invalid('environment','ENVIRONMENT requires LANGUAGE PYTHON');
  return {kind:'create_function',orReplace,name:name.parts,parameters,returnType:ret.type,...(ret.sqlType?{returnSqlType:ret.sqlType}:{}),comment,deterministic,language,body,...(parameterStyle?{parameterStyle,handler}:{}),...(environment?{environment}:{})};
}
const quote=(v:string)=>"'"+v.replaceAll("'","''")+"'";
const ident=(v:string)=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)&&v!=='account'?v:'`'+v.replaceAll('`','``')+'`';
const scopeSql=(securable:string)=>{const i=securable.indexOf(':'),k=securable.slice(0,i),id=securable.slice(i+1);return k==='metastore'?'METASTORE':k==='dataset'?'TABLE '+id:`${k.toUpperCase()} ${id}`;};
/** SQL generated for the screen ("Show code") and for DESCRIBE POLICY. Same syntax that the engine accepts. */
export function policySql(body:DataPolicyRequest,fallbackName='policy'):string{
  const out:string[]=[`CREATE OR REPLACE POLICY ${ident(body.name||fallbackName)} ON ${scopeSql(body.securable)}`];
  if(body.comment??body.description)out.push('COMMENT '+quote((body.comment??body.description)!));
  const principals=(l?:Array<string|{id:string}>)=>(l??[]).map(p=>'`'+(typeof p==='string'?p:p.id)+'`').join(', ');
  const forWord=(forWords[body.forType??'table']??'TABLES');
  if(body.type==='grant'){out.push(`GRANT ${(body.privileges??[]).join(', ')}`);}
  else if(body.type==='deny')out.push('DENY MANAGE ACCESS CONTROL');
  else out.push(`${body.type==='row_filter'?'ROW FILTER':'COLUMN MASK'} ${body.functionName??'<function>'}`);
  out.push('TO '+principals(body.toPrincipals));
  if(body.exceptPrincipals?.length)out.push('EXCEPT '+principals(body.exceptPrincipals));
  out.push('FOR '+forWord);
  const when=body.when??body.tableCondition;if(when)out.push('WHEN '+when);
  if(body.matchColumns?.length)out.push('MATCH COLUMNS '+body.matchColumns.map(m=>`${m.condition} AS ${m.alias}`).join(', '));
  if(body.type==='column_mask'&&body.using?.length){
    const first=body.using[0]!;if('alias' in first)out.push('ON COLUMN '+first.alias);
    const rest=body.using.slice(1).map(u=>'alias' in u?u.alias:typeof u.constant.value==='string'&&u.constant.type==='string'?quote(u.constant.value):String(u.constant.value));
    if(rest.length)out.push(`USING COLUMNS (${rest.join(', ')})`);
  }else if(body.type==='row_filter'&&body.using?.length)out.push(`USING COLUMNS (${body.using.map(u=>'alias' in u?u.alias:typeof u.constant.value==='string'?quote(u.constant.value):String(u.constant.value)).join(', ')})`);
  return out.join('\n');
}
export interface GovernanceSqlOptions {policy:DecideOptions;catalog:CatalogService;sqlFunctions:SqlPolicyFunctions;register:(s:TenantSession,input:FunctionRegistration)=>Promise<unknown>;now?:()=>Date}
export interface SqlCommandResult {kind:string;columns:Array<{name:string;type:'string'}>;rows:Array<Array<string|null>>;message:string|null}
const result=(kind:string,columns:string[]=[],rows:Array<Array<string|null>>=[],message:string|null=null):SqlCommandResult=>({kind,columns:columns.map(name=>({name,type:'string' as const})),rows,message});
export function createGovernanceSql(o:GovernanceSqlOptions){
  const tags=createGovernedTagsService(o.policy),policies=createDataPoliciesService({policy:o.policy,functions:o.sqlFunctions,...(o.now?{now:o.now}:{})}),fns=createFunctionsService({policy:o.policy,register:o.register,...(o.now?{now:o.now}:{})});
  return {
    /** Returns null when text is not a governance command (follows for engine). */
    classify:parseGovernanceStatement,
    async run(s:TenantSession,i:ResolvedIdentity,statement:string,defaults:{catalog?:string;schema?:string},ctx:{requestId:string}):Promise<SqlCommandResult|null>{
      const cmd=parseGovernanceStatement(statement);if(!cmd)return null;
      const key=(suffix='')=>'sql-'+digest({statement,suffix,r:ctx.requestId}).slice(7,60);
      const dotted=(parts:string[])=>{
        if(parts.length===3)return parts.map(p=>p.toLowerCase());
        if(parts.length===2&&defaults.catalog)return [defaults.catalog,...parts].map(p=>p.toLowerCase());
        if(parts.length===1&&defaults.catalog&&defaults.schema)return [defaults.catalog,defaults.schema,...parts].map(p=>p.toLowerCase());
        throw invalid('name','expected catalog.schema.name');
      };
      // DAT-248 (6a-2, ADR-28). Resolve open or linked catalogs in the consumer workspace via resolveCanonicalCatalog.
      // Check the binding before every write. An isolated catalog without a binding returns 404. A read_only binding
      // returns 403 even for privileged users and metastore admins. This check precedes all bypasses.
      // For read_write, the owning services store functions, filters and masks in the source workspace (6a-2c).
      // Policies and CREATE TABLE still require the identity workspace. Return 422 instead of copying into B.
      const guardWrite=async(catalog:string|null,supported=false)=>{
        if(catalog===null)return;
        const scope=await resolveCanonicalCatalog(s,i.principal.workspaceId,catalog);
        if(!scope)throw new Refusal(404,'not_found');
        if(scope.storageWorkspaceId===i.principal.workspaceId)return;
        const resource={tenantId:s.tenantId,workspaceId:scope.storageWorkspaceId,kind:'catalog',id:scope.catalogName,version:'current'} as const;
        if(!await catalogBindingAllows(s,scope,i.principal.workspaceId,'read',i,resource))throw new Refusal(404,'not_found');
        if(!await catalogBindingAllows(s,scope,i.principal.workspaceId,'write',i,resource))throw new Refusal(403,'forbidden');
        if(supported)return;
        throw new Refusal(422,'capability_unsupported',[{field:'statement',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'Writing to a catalog of another workspace through SQL commands is not available yet; run the command from the workspace that owns the catalog.'});
      };
      /** Function line by full name, in the ORIGEM workspace of her catalog (open or linked); null when the catalog does not resolve from here. */
      const functionRow=async(fp:string[])=>{const scope=await resolveCanonicalCatalog(s,i.principal.workspaceId,fp[0]!);return scope?catalogFunctionRow(s,scope.storageWorkspaceId,scope.catalogName,fp[1]!,fp[2]!):null;};
      const catalogOfScope=(sc:{kind:string;parts:string[]}):string|null=>{
        if(sc.kind==='metastore')return null;
        if(sc.kind==='catalog')return sc.parts[0]?.toLowerCase()??null;
        if(sc.kind==='schema')return (sc.parts.length===1?defaults.catalog:sc.parts[0])?.toLowerCase()??null;
        return dotted(sc.parts)[0]!;
      };
      const securableOf=async(sc:{kind:string;parts:string[]})=>{
        if(sc.kind==='metastore')return 'metastore:default';
        if(sc.kind==='catalog'&&sc.parts.length===1)return 'catalog:'+sc.parts[0];
        if(sc.kind==='schema'){const p=sc.parts.length===1&&defaults.catalog?[defaults.catalog,sc.parts[0]!]:sc.parts;if(p.length===2)return 'schema:'+p.join('.');}
        if(sc.kind==='table'){
          const p=dotted(sc.parts),r=(await s.query<{dataset_id:string}>('SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5',[s.tenantId,i.principal.workspaceId,...p])).rows[0];
          if(!r)throw new Refusal(404,'not_found');return 'dataset:'+r.dataset_id;
        }
        throw invalid('scope');
      };
      const policyByName=async(securable:string,name:string)=>{
        const listed=await policies.list(s,i,securable,false,undefined,ctx);return listed.items.find(p=>p.name===name&&!p.inheritedFrom);
      };
      switch(cmd.kind){
        case 'create_governed_tag':{
          const body:GovernedTagRequest={key:cmd.key,...(cmd.description!==undefined?{description:cmd.description}:{}),...(cmd.values?.length?{allowedValues:cmd.values}:{})};
          const t=await tags.save(s,i,body,null,key(),ctx);return result('create_governed_tag',['tag_key'],[[t.key]]);
        }
        case 'alter_governed_tag':{
          const prior=await tags.byKey(s,i,cmd.key,ctx);if(!prior||prior.system)throw new Refusal(prior?403:404,prior?'forbidden':'not_found');
          const body:GovernedTagRequest={key:cmd.key,description:cmd.description??prior.description??undefined,allowedValues:cmd.values!==undefined?(cmd.values.length?cmd.values:null):prior.allowedValues,propagation:prior.propagation};
          if(body.description===undefined)delete body.description;
          await tags.save(s,i,body,prior.revision,key(),ctx);return result('alter_governed_tag');
        }
        case 'drop_governed_tag':{
          const prior=await tags.byKey(s,i,cmd.key,ctx);if(!prior||prior.system)throw new Refusal(prior?403:404,prior?'forbidden':'not_found');
          await tags.remove(s,i,idOf(cmd.key),prior.revision,key(),ctx);return result('drop_governed_tag');
        }
        case 'create_policy':{
          await guardWrite(catalogOfScope(cmd.scope));
          const securable=await securableOf(cmd.scope),d=cmd.body;
          const body:DataPolicyRequest={name:cmd.name,type:d.type,securable,toPrincipals:d.to,...(d.except.length?{exceptPrincipals:d.except}:{}),...(d.comment?{comment:d.comment}:{}),...(d.when?{when:d.when}:{}),forType:d.forType as DataPolicyRequest['forType']};
          if(d.type==='row_filter'||d.type==='column_mask'){
            if(d.forType!=='table')throw invalid('for','row filters and column masks apply FOR TABLES');
            delete body.forType;body.forTables=true;
            const fp=dotted(d.fn!),row=await functionRow(fp);if(!row)throw new Refusal(404,'not_found');
            body.functionName=fp.join('.');
            const order=d.type==='column_mask'&&d.onColumn?[...d.match.filter(m=>m.alias===d.onColumn),...d.match.filter(m=>m.alias!==d.onColumn)]:d.match;
            if(d.type==='column_mask'&&(!d.onColumn||!d.match.some(m=>m.alias===d.onColumn)))throw invalid('onColumn','COLUMN MASK needs ON COLUMN alias that appears in MATCH COLUMNS');
            if(order.length)body.matchColumns=order;
            const args=d.type==='column_mask'?[{alias:d.onColumn!},...d.using]:d.using;
            if(args.length!==row.parameters.length)throw invalid('using','the function expects '+row.parameters.length+' argument(s)');
            body.using=row.parameters.map((p,n)=>{const a=args[n]!;return 'alias' in a?{param:p.name,alias:a.alias}:{param:p.name,constant:typeof a.constant==='number'?(Number.isInteger(a.constant)?{type:'integer' as const,value:String(a.constant)}:{type:'decimal' as const,value:String(a.constant)}):{type:'string' as const,value:a.constant}};});
          }else{body.privileges=d.privileges as DataPolicyRequest['privileges'];}
          const prior=await policyByName(securable,cmd.name);
          if(prior&&!cmd.orReplace)throw new Refusal(409,'revision_conflict');
          const saved=await policies.save(s,i,prior?.id??null,body,prior?.revision??null,key(),ctx);
          return result('create_policy',['policy_name'],[[saved.name]]);
        }
        case 'drop_policy':{
          await guardWrite(catalogOfScope(cmd.scope));
          const securable=await securableOf(cmd.scope),prior=await policyByName(securable,cmd.name);if(!prior)throw new Refusal(404,'not_found');
          await policies.remove(s,i,prior.id,prior.revision,key(),ctx);return result('drop_policy');
        }
        case 'show_policies':{
          const securable=await securableOf(cmd.scope),listed=await policies.list(s,i,securable,cmd.effective,undefined,ctx);
          const place=(p:{securable:string})=>{const [k,id]=[p.securable.slice(0,p.securable.indexOf(':')),p.securable.slice(p.securable.indexOf(':')+1)];return k==='catalog'?[id,null]:k==='schema'?id.split('.').slice(0,2):[null,null];};
          return result('show_policies',['policy_name','policy_type','catalog','schema','comment'],listed.items.map(p=>{const [c,sc]=place({securable:p.inheritedFrom??p.securable});return [p.name,p.type,c??null,sc??null,p.comment??null];}));
        }
        case 'describe_policy':{
          const securable=await securableOf(cmd.scope),listed=await policies.list(s,i,securable,true,undefined,ctx),p=listed.items.find(x=>x.name===cmd.name);if(!p)throw new Refusal(404,'not_found');
          return result('describe_policy',['info_name','info_value'],[['Policy name',p.name],['Type',p.type],['Securable',p.inheritedFrom??p.securable],['Comment',p.comment??null],['To principals',(p.toPrincipals??[]).map(x=>typeof x==='string'?x:x.id).join(', ')],['Except principals',(p.exceptPrincipals??[]).map(x=>typeof x==='string'?x:x.id).join(', ')],['Function',p.functionName??null],['Definition',policySql(p as DataPolicyRequest)]]);
        }
        case 'create_function':{
          const [c,sc,f]=dotted(cmd.name);await guardWrite(c!,true);
          const body={parameters:cmd.parameters,returnType:cmd.returnType,language:cmd.language,body:cmd.body,deterministic:cmd.deterministic,...(cmd.comment?{comment:cmd.comment}:{}),...(cmd.parameterStyle?{parameterStyle:cmd.parameterStyle,handler:cmd.handler}:{}),...(cmd.returnSqlType?{returnSqlType:cmd.returnSqlType}:{}),...(cmd.environment?{environment:cmd.environment}:{})};
          const prior=await functionRow([c!,sc!,f!]);
          const saved=await fns.save(s,i,c!,sc!,f!,body,cmd.orReplace&&prior?prior.revision:null,key(),ctx,{orReplace:cmd.orReplace});
          return result('create_function',['function'],[[saved.name]]);
        }
        case 'drop_function':{
          const [c,sc,f]=dotted(cmd.name);await guardWrite(c!,true);let current;
          try{current=await fns.get(s,i,c!,sc!,f!,ctx);}catch(e){if(cmd.ifExists&&e instanceof Refusal&&e.status===404)return result('drop_function');throw e;}
          await fns.remove(s,i,c!,sc!,f!,current.revision,key(),ctx);return result('drop_function');
        }
        case 'describe_function':{
          const [c,sc,f]=dotted(cmd.name),fn=await fns.get(s,i,c!,sc!,f!,ctx);
          return result('describe_function',['info_name','info_value'],[['Function',fn.name],['Type',fn.language==='sql'?'SCALAR':'PYTHON'],['Input',fn.parameters.map(p=>`${p.name} ${typeNames[p.type]??p.type}`).join(', ')],['Returns',typeNames[fn.returnType]??fn.returnType],['Comment',fn.comment??null],['Deterministic',String(fn.deterministic??false)],['Owner',fn.owner??null],['Body',fn.body]]);
        }
        case 'show_views':{
          const ws=i.principal.workspaceId,c=cmd.catalog?.toLowerCase(),sc=cmd.schema?.toLowerCase();
          if(c&&sc&&!await o.catalog.schemaExists(s,ws,c,sc))throw new Refusal(404,'not_found');
          const v=await s.query<{catalog_name:string;schema_name:string;table_name:string}>("SELECT catalog_name,schema_name,table_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND table_type='view' AND ($3::text IS NULL OR catalog_name=$3) AND ($4::text IS NULL OR schema_name=$4) ORDER BY 1,2,3",[s.tenantId,ws,c??null,sc??null]);
          return result('show_views',['catalog','schema','view'],v.rows.map(r=>[r.catalog_name,r.schema_name,r.table_name]));
        }
        case 'show_functions':{
          const l=await fns.list(s,i,cmd.catalog.toLowerCase(),cmd.schema.toLowerCase(),ctx);
          return result('show_functions',['function'],l.items.map(f=>[f.name]));
        }
        case 'create_table':{
          const [c,sc,t]=dotted(cmd.name),ws=i.principal.workspaceId;await guardWrite(c!);
          if(!await o.catalog.schemaExists(s,ws,c!,sc!))throw new Refusal(404,'not_found');
          if(await o.catalog.tableExists(s,ws,{catalog:c!,schema:sc!,table:t!})){if(cmd.ifNotExists)return result('create_table');throw new Refusal(409,'revision_conflict');}
          const names=cmd.columns.map(x=>x.name);if(new Set(names).size!==names.length)throw invalid('columns','duplicated column name');
          const ctype=(n:string)=>cmd.columns.find(x=>x.name===n)?.type;
          const check=async(fn:string[],columns:Array<string|null>)=>{
            const fp=dotted(fn),row=await functionRow(fp);if(!row)throw new Refusal(404,'not_found');
            if(row.parameters.length!==columns.length)throw invalid('columns','the function expects '+row.parameters.length+' argument(s)');
            columns.forEach((col,n)=>{if(col!==null&&(!ctype(col)||ctype(col)!==row.parameters[n]!.type))throw invalid('columns','parameter type does not match column "'+col+'"');});
            return {name:fp.join('.'),row};
          };
          // Everything is validated before creating anything: existing function, EXECUTE of who creates and types equal to those of columns.
          const maskPlans:Array<{column:string;functionName:string;using:unknown[]}>=[];
          for(const col of cmd.columns)if(col.mask){
            const f=await check(col.mask.fn,[col.name,...col.mask.using.map(u=>'alias' in u?u.alias:null)]);
            await fns.assertExecute(s,i,f.name,ctx);
            maskPlans.push({column:col.name,functionName:f.name,using:f.row.parameters.map((p,n)=>{if(n===0)return {param:p.name,alias:col.name};const a=col.mask!.using[n-1]!;return 'alias' in a?{param:p.name,alias:a.alias}:{param:p.name,constant:typeof a.constant==='number'?{type:'integer',value:String(a.constant)}:{type:'string',value:a.constant}};})});
          }
          let filterPlan:{functionName:string;columns:string[]}|undefined;
          if(cmd.rowFilter){const f=await check(cmd.rowFilter.fn,cmd.rowFilter.columns);await fns.assertExecute(s,i,f.name,ctx);filterPlan={functionName:f.name,columns:cmd.rowFilter.columns};}
          // Create table: reading the catalog and schema and CREATE in schema (the installation administrator passes).
          if(!await isMetastoreAdmin(s,i)){
            const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws,kind:'schema',id:`${c}.${sc}`,version:'current'},operation:'create',purpose:i.principal.purpose},ctx,o.policy);
            if(!decision.allow||decision.rowFilterDigest!==null)throw new Refusal(403,'forbidden');
          }
          const asset=await o.catalog.createAsset(s,i,{parent:null,kind:'dataset',name:t!,classification:'internal'},key('asset'),{...ctx,tableSchema:{catalog:c!,schema:sc!}});if(asset instanceof Denied)throw asset.refusal;
          const datasetId=asset.ref.id;
          await o.catalog.registerTable(s,ws,{catalog:c!,schema:sc!,table:t!,datasetId,createdBy:i.principal.subjectId,now:(o.now??(()=>new Date()))(),ownershipActor:i.principal,requestId:ctx.requestId});
          if(filterPlan)await policies.save(s,i,null,{...filterPlan,name:'Filtro direto',type:'row_filter',securable:'dataset:'+datasetId,direct:true} as unknown as DataPolicyRequest,null,key('filter'),ctx);
          for(const m of maskPlans)await policies.save(s,i,null,{functionName:m.functionName,using:m.using,columns:[m.column],name:'Máscara direta '+m.column,type:'column_mask',securable:'dataset:'+datasetId,direct:true} as unknown as DataPolicyRequest,null,key('mask-'+m.column),ctx);
          return result('create_table',['table'],[[`${c}.${sc}.${t}`]],'Table created without data; columns are fixed by the first load, which must contain the declared columns.');
        }
        case 'set_row_filter':case 'drop_row_filter':case 'set_mask':case 'drop_mask':{
          const [c,sc,t]=dotted(cmd.table),name={catalog:c!,schema:sc!,table:t!};await guardWrite(c!,true);
          const detail=await o.catalog.getTable(s,i,name,ctx);if(detail instanceof Denied)throw detail.refusal;
          const cols=detail.columns as Array<{name:string;type:string}>,type=(n:string)=>cols.find(x=>x.name===n)?.type;
          const checkTypes=async(fn:string[],columns:Array<string|null>)=>{
            const fp=dotted(fn),row=await functionRow(fp);if(!row)throw new Refusal(404,'not_found');
            if(row.parameters.length<columns.length)throw invalid('columns','too many columns for the function parameters');
            columns.forEach((col,n)=>{if(col!==null&&(!type(col)||type(col)!==row.parameters[n]!.type))throw invalid('columns','parameter type does not match column "'+col+'"');});
            return {name:fp.join('.'),row};
          };
          let patch:Record<string,unknown>;
          if(cmd.kind==='set_row_filter'){const f=await checkTypes(cmd.fn,cmd.columns);if(f.row.parameters.length!==cmd.columns.length)throw invalid('columns','the function expects '+f.row.parameters.length+' column(s)');patch={rowFilter:{functionName:f.name,columns:cmd.columns}};}
          else if(cmd.kind==='drop_row_filter')patch={rowFilter:null};
          else{
            const current=((detail as unknown as {columnMasks?:Array<{column:string}>}).columnMasks??[]);
            if(cmd.kind==='set_mask'){
              const f=await checkTypes(cmd.fn,[cmd.column,...cmd.using.map(u=>'alias' in u?u.alias:null)]);
              if(f.row.parameters.length!==1+cmd.using.length)throw invalid('using','the function expects '+f.row.parameters.length+' argument(s)');
              const using=f.row.parameters.map((p,n)=>{if(n===0)return {param:p.name,alias:cmd.column};const a=cmd.using[n-1]!;return 'alias' in a?{param:p.name,alias:a.alias}:{param:p.name,constant:typeof a.constant==='number'?{type:'integer',value:String(a.constant)}:{type:'string',value:a.constant}};});
              patch={columnMasks:[...current.filter(m=>m.column!==cmd.column),{column:cmd.column,functionName:f.name,using}]};
            }else patch={columnMasks:current.filter(m=>m.column!==cmd.column)};
          }
          const updated=await o.catalog.updateTableMetadata(s,i,name,patch,detail.metadataRevision??1,key(),ctx);if(updated instanceof Denied)throw updated.refusal;
          return result(cmd.kind);
        }
      }
    },
  };
}
export type { TableDetail };
