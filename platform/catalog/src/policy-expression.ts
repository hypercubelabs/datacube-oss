// Scaler SQL expressions of policies: closed parser, no eval, subconsultation, access to table or external effect.
import { createHash } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';

export type Expression = {kind:'literal';value:TypedValue}|{kind:'name';name:string}|{kind:'call';name:string;args:Expression[]}|
  {kind:'binary';op:string;left:Expression;right:Expression}|{kind:'not';value:Expression}|
  {kind:'case';branches:Array<{when:Expression;then:Expression}>;otherwise:Expression};
export interface ExpressionScope {values:Record<string,TypedValue>;subject:string;user?:string;groups:readonly string[];tags:ReadonlyMap<string,string|null>}
const fail=()=>new Refusal(400,'invalid_schema',[{field:'expression',reason:'invalid'}]);
const nil:TypedValue={type:'null',value:null};
const bool=(value:boolean):TypedValue=>({type:'boolean',value});
const string=(value:string):TypedValue=>({type:'string',value});
const functions=new Set(['current_user','session_user','is_member','is_account_group_member','has_tag','has_tag_value','coalesce','nullif','sha256','lower','upper','concat','length','substr','substring','left','right']);

export function parsePolicyExpression(source:string):Expression {
  if(typeof source!=='string'||!source.trim()||source.length>8192)throw fail();
  const tokens:Array<{kind:'name'|'string'|'number'|'symbol';value:string;quoted?:boolean}>=[];
  const pattern=/\s+|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|(?:\d+(?:\.\d+)?)|(?:[A-Za-z_][A-Za-z0-9_.]*)|(?:<>|!=|<=|>=|[=<>(),+-])/gy;
  let offset=0;
  while(offset<source.length){pattern.lastIndex=offset;const match=pattern.exec(source);if(!match)throw fail();offset=pattern.lastIndex;
    const text=match[0];if(/^\s/.test(text))continue;
    if(tokens.length>=1000)throw fail();
    tokens.push(text[0]==="'"?{kind:'string',value:text.slice(1,-1).replaceAll("''","'")}:['"','`'].includes(text[0]!)?{kind:'name',quoted:true,value:text.slice(1,-1).replaceAll(text[0]!.repeat(2),text[0]!)}:/^\d/.test(text)?{kind:'number',value:text}:/^[A-Za-z_]/.test(text)?{kind:'name',value:text}:{kind:'symbol',value:text});
  }
  let index=0,depth=0;
  const peek=()=>tokens[index]?.quoted?undefined:tokens[index]?.value.toLowerCase();
  const take=(word:string)=>{if(peek()===word){index++;return true;}return false;};
  const need=(word:string)=>{if(!take(word))throw fail();};
  const literal=(value:TypedValue):Expression=>({kind:'literal',value});
  function primary():Expression {
    if(++depth>32)throw fail();
    try {
      if(take('not'))return {kind:'not',value:expression(3)};
      if(take('(')){const value=expression(0);need(')');return value;}
      if(take('case')){
        const branches:Array<{when:Expression;then:Expression}>=[];
        while(take('when')){const when=expression(0);need('then');branches.push({when,then:expression(0)});if(branches.length>20)throw fail();}
        const otherwise=take('else')?expression(0):literal(nil);need('end');if(!branches.length)throw fail();return {kind:'case',branches,otherwise};
      }
      const negative=take('-'),token=tokens[index++];if(!token)throw fail();
      if(token.kind==='number')return literal({type:token.value.includes('.')?'decimal':'integer',value:(negative?'-':'')+token.value} as TypedValue);
      if(negative)throw fail();
      if(token.kind==='string')return literal(string(token.value));
      if(token.kind!=='name')throw fail();
      const name=token.value.toLowerCase();if(token.quoted)return {kind:'name',name:token.value};
      if(name==='null')return literal(nil);if(name==='true'||name==='false')return literal(bool(name==='true'));
      if(take('(')){
        if(!functions.has(name))throw fail();const args:Expression[]=[];
        if(!take(')')){do{args.push(expression(0));if(args.length>20)throw fail();}while(take(','));need(')');}
        const arity:Record<string,[number,number]>={current_user:[0,0],session_user:[0,0],is_member:[1,1],is_account_group_member:[1,1],has_tag:[1,1],has_tag_value:[2,2],coalesce:[1,20],nullif:[2,2],sha256:[1,1],lower:[1,1],upper:[1,1],concat:[1,20],length:[1,1],substr:[2,3],substring:[2,3],left:[2,2],right:[2,2]};
        const [min,max]=arity[name]!;if(args.length<min||args.length>max)throw fail();return {kind:'call',name,args};
      }
      if(['select','from','exists','insert','update','delete','create','drop','then','else','end','when'].includes(name))throw fail();
      return {kind:'name',name:token.value};
    } finally {depth--;}
  }
  function expression(min:number):Expression {
    let left=primary();
    for(;;){
      const op=peek(),precedence=op==='or'?1:op==='and'?2:['=','<>','!=','<','>','<=','>=','is','in'].includes(op??'')?4:0;
      if(!precedence||precedence<min)break;index++;
      if(op==='is'){const negative=take('not');need('null');left={kind:'binary',op:negative?'is_not_null':'is_null',left,right:literal(nil)};continue;}
      if(op==='in'){
        need('(');const values:Expression[]=[];do{values.push(expression(5));if(values.length>100)throw fail();}while(take(','));need(')');
        const comparisons=values.map(right=>({kind:'binary',op:'=',left,right} as Expression));left=comparisons.reduce((a,b)=>({kind:'binary',op:'or',left:a,right:b}));continue;
      }
      left={kind:'binary',op:op!,left,right:expression(precedence+1)};
    }
    return left;
  }
  const result=expression(0);if(index!==tokens.length)throw fail();
  // IN shares subtrees; count occurrences, to limit expansion in SQL as well.
  const pending:Array<{node:Expression;level:number}>=[{node:result,level:0}];let nodes=0;
  while(pending.length){const {node,level}=pending.pop()!;if(++nodes>4000||level>256)throw fail();
    const children=node.kind==='binary'?[node.left,node.right]:node.kind==='not'?[node.value]:node.kind==='call'?node.args:node.kind==='case'?[...node.branches.flatMap(b=>[b.when,b.then]),node.otherwise]:[];
    pending.push(...children.map(node=>({node,level:level+1})));
  }
  return result;
}

function numeric(value:TypedValue):{n:bigint;scale:number}|null {
  if(!['integer','decimal'].includes(value.type))return null;
  const text=String(value.value),match=/^(-?)(\d+)(?:\.(\d+))?$/.exec(text);if(!match)throw fail();
  return {n:BigInt(match[1]!+match[2]!+(match[3]??'')),scale:match[3]?.length??0};
}
function compare(a:TypedValue,b:TypedValue):number|null {
  if(a.type==='null'||b.type==='null')return null;
  if(a.type==='double'||b.type==='double'){
    if(!['double','integer','decimal'].includes(a.type)||!['double','integer','decimal'].includes(b.type))throw fail();
    const x=Number(a.value),y=Number(b.value);if(!Number.isFinite(x)||!Number.isFinite(y))throw fail();return x===y?0:x<y?-1:1;
  }
  const x=numeric(a),y=numeric(b);
  if(x&&y){const scale=Math.max(x.scale,y.scale),left=x.n*10n**BigInt(scale-x.scale),right=y.n*10n**BigInt(scale-y.scale);return left===right?0:left<right?-1:1;}
  if(a.type!==b.type)throw fail();
  if(a.type==='timestamp'&&b.type==='timestamp'){
    const micros=(value:string)=>{const parts=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);if(!parts)throw fail();
      const ns=BigInt((parts[2]??'').padEnd(9,'0')),base=ns/1000n,remainder=ns%1000n;
      return BigInt(Date.parse(parts[1]+'Z'))*1000n+base+(remainder>500n||remainder===500n&&base%2n===1n?1n:0n);};
    const left=micros(a.value),right=micros(b.value);return left===right?0:left<right?-1:1;
  }
  if(a.type==='string'&&b.type==='string')return Buffer.compare(Buffer.from(a.value),Buffer.from(b.value));
  const left=String(a.value),right=String(b.value);return left===right?0:left<right?-1:1;
}
export const policyTruth=(value:TypedValue):boolean=>value.type==='boolean'&&value.value;
export function evaluatePolicyExpression(node:Expression,scope:ExpressionScope):TypedValue {
  const run=(value:Expression)=>evaluatePolicyExpression(value,scope);
  if(node.kind==='literal')return node.value;
  if(node.kind==='name'){const value=scope.values[node.name];if(value===undefined)throw fail();return value;}
  if(node.kind==='not'){const value=run(node.value);return value.type==='null'?nil:bool(!policyTruth(value));}
  if(node.kind==='case'){for(const branch of node.branches)if(policyTruth(run(branch.when)))return run(branch.then);return run(node.otherwise);}
  if(node.kind==='binary'){
    const a=run(node.left),b=run(node.right);
    if(node.op==='and'){if(a.type==='boolean'&&!a.value||b.type==='boolean'&&!b.value)return bool(false);return a.type==='null'||b.type==='null'?nil:bool(policyTruth(a)&&policyTruth(b));}
    if(node.op==='or'){if(policyTruth(a)||policyTruth(b))return bool(true);return a.type==='null'||b.type==='null'?nil:bool(false);}
    if(node.op==='is_null')return bool(a.type==='null');if(node.op==='is_not_null')return bool(a.type!=='null');
    const c=compare(a,b);return c===null?nil:bool(node.op==='='?c===0:node.op==='!='||node.op==='<>'?c!==0:node.op==='<'?c<0:node.op==='>'?c>0:node.op==='<='?c<=0:c>=0);
  }
  const args=node.args.map(run),text=(n:number)=>{const a=args[n]!;if(a.type!=='string')throw fail();return a.value;};
  if(node.name==='current_user'||node.name==='session_user')return string(scope.user??scope.subject);
  if(['is_member','is_account_group_member'].includes(node.name))return bool(scope.groups.includes(text(0)));
  if(node.name==='has_tag')return bool(scope.tags.has(text(0)));
  if(node.name==='has_tag_value')return bool(scope.tags.get(text(0))===text(1));
  if(node.name==='coalesce')return args.find(a=>a.type!=='null')??nil;
  if(node.name==='nullif')return compare(args[0]!,args[1]!)===0?nil:args[0]!;
  if(args.some(a=>a.type==='null'))return nil;
  if(node.name==='sha256')return string(createHash('sha256').update(text(0)).digest('hex'));
  if(node.name==='lower')return string(text(0).replace(/[A-Z]/g,c=>c.toLowerCase()));if(node.name==='upper')return string(text(0).replace(/[a-z]/g,c=>c.toUpperCase()));
  if(node.name==='concat')return string(args.map((_,n)=>text(n)).join(''));
  if(node.name==='length')return {type:'integer',value:String([...text(0)].length)};
  if(['left','right'].includes(node.name)){
    if(args[1]!.type!=='integer')throw fail();const n=Number(args[1]!.value);if(!Number.isSafeInteger(n)||n<0)throw fail();const chars=[...text(0)];
    return string((node.name==='left'?chars.slice(0,n):n===0?[]:chars.slice(-n)).join(''));
  }
  if(['substr','substring'].includes(node.name)){
    if(args[1]!.type!=='integer'||args[2]&&args[2].type!=='integer')throw fail();
    const start=Number(args[1]!.value),size=args[2]?Number(args[2].value):undefined;
    if(!Number.isSafeInteger(start)||size!==undefined&&(!Number.isSafeInteger(size)||size<0))throw fail();
    return string([...text(0)].slice(Math.max(0,start-1),size===undefined?undefined:Math.max(0,start-1+size)).join(''));
  }
  throw fail();
}

export function expressionNames(node:Expression):string[]{
  if(node.kind==='name')return [node.name];if(node.kind==='literal')return [];
  if(node.kind==='not')return expressionNames(node.value);
  if(node.kind==='call')return node.args.flatMap(expressionNames);
  if(node.kind==='binary')return [...expressionNames(node.left),...expressionNames(node.right)];
  return [...node.branches.flatMap(b=>[...expressionNames(b.when),...expressionNames(b.then)]),...expressionNames(node.otherwise)];
}
