// AVG of DECIMAL in DuckDB returns DOUBLE. It keeps entire units until
// the final decimal is assembled; no penny passes by floating point.
import {tokenize} from './sqlnames.ts';
import {Refusal} from '@datacube/contracts-ts';
export type MetricSourceTypes=ReadonlyMap<string,ReadonlyMap<string,string>>;
export interface MetricDecimal {precision:number;scale:number}
export function metricDecimalType(type:string|undefined):MetricDecimal|null{
 const match=/^decimal\((\d+),(\d+)\)$/.exec(type||'');if(!match)return null;
 const precision=Number(match[1]),scale=Number(match[2]);
 return precision>=1&&precision<=38&&scale>=0&&scale<=precision?{precision,scale}:null;
}
/** Proven numerical types, without executing SQL or guessing expressions. */
export function metricNumberType(expression:string,sources:MetricSourceTypes,fields:ReadonlyMap<string,string>=new Map()):string|undefined{
 const tokens=tokenize(expression),name=(at:number)=>tokens[at]?.type==='word'?tokens[at]!.value.toLowerCase():tokens[at]?.type==='id'?tokens[at]!.value:undefined;
 const close=(open:number)=>{let depth=0;for(let at=open;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0)return at;}return -1;};
 if(tokens[0]?.value==='('&&close(0)===tokens.length-1)return metricNumberType(expression.slice(tokens[0].end,tokens.at(-1)!.start),sources,fields);
 if(['+','-'].includes(tokens[0]?.value||''))return metricNumberType(expression.slice(tokens[0]!.end),sources,fields);
 const literal=tokens.map(token=>token.value).join('');
 if(tokens.length&&tokens.every(token=>token.type==='num'||token.type==='p'&&['.','+','-'].includes(token.value))&&/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(literal)){
  if(/[eE]/.test(literal))return 'double';
  if(!literal.includes('.'))return 'integer';
  const [whole='',fraction='']=literal.split('.'),precision=Math.max(1,whole.replace(/^0+/,'').length+fraction.length);
  return precision<=38?'decimal('+precision+','+fraction.length+')':undefined;
 }
 let type:string|undefined;
 if(tokens.length===1&&name(0))type=fields.get(name(0)!)??sources.get('source')?.get(name(0)!);
 else if(tokens.length===3&&tokens[1]?.value==='.')type=sources.get(name(0)||'')?.get(name(2)||'');
 else if(tokens[0]?.type==='word'&&tokens[0].value.toUpperCase()==='CAST'&&tokens[1]?.value==='('&&close(1)===tokens.length-1){
  let depth=0;
  for(let at=1;at<tokens.length-1;at++){
   if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')')depth--;
   else if(depth===1&&tokens[at]!.type==='word'&&tokens[at]!.value.toUpperCase()==='AS'){
    const declaration=tokens.slice(at+1,-1).map(token=>token.value).join('').toLowerCase();
    type=metricDecimalType(declaration)?declaration:['int','integer','bigint'].includes(declaration)?'integer':declaration==='double'?'double':undefined;break;
   }
  }
 }
 return type==='integer'||type==='double'||metricDecimalType(type)?type:undefined;
}
/** Semantic type of the original fine aggregate, before translation to DuckDB. */
export function metricAggregateType(expression:string,sources:MetricSourceTypes,fields:ReadonlyMap<string,string>):string|undefined{
 const cast=metricNumberType(expression,sources,fields);if(cast)return cast;
 const tokens=tokenize(expression);if(!['word','id'].includes(tokens[0]?.type||'')||tokens[1]?.value!=='(')return undefined;
 let depth=0,end=-1;for(let at=1;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0){end=at;break;}}
 if(end<0)return undefined;
 if(end!==tokens.length-1){
  if(tokens[end+1]?.value.toUpperCase()!=='FILTER'||tokens[end+2]?.value!=='(')return undefined;
  let depth=0,last=-1;for(let at=end+2;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0){last=at;break;}}if(last!==tokens.length-1)return undefined;
 }
 const aggregate=tokens[0]!.value.toUpperCase();if(['COUNT','COUNT_IF'].includes(aggregate))return 'integer';
 if(['MEDIAN','STDDEV','PERCENTILE'].includes(aggregate))return 'double';
 const start=tokens[2]?.value.toUpperCase()==='DISTINCT'?3:2;if(start>=end)return undefined;
 const type=metricNumberType(expression.slice(tokens[start]!.start,tokens[end]!.start),sources,fields),decimal=metricDecimalType(type);
 if(aggregate==='MIN'||aggregate==='MAX')return type;
 if(aggregate==='SUM')return decimal?'decimal('+Math.min(38,decimal.precision+10)+','+decimal.scale+')':type;
 if(aggregate==='AVG')return decimal?'decimal('+Math.min(38,decimal.precision+4)+','+Math.min(38,decimal.scale+4)+')':type?'double':undefined;
 return undefined;
}
export function metricDecimalAverage(argument:string,input:MetricDecimal,distinct=false,filter=''):string{
 const precision=Math.min(38,input.precision+4),scale=Math.min(38,input.scale+4),buffer=Math.min(38,input.precision+10);
 const aggregate=(name:string)=>name+'('+(distinct?'DISTINCT ':'')+argument+')'+filter;
 const count=aggregate('COUNT'),divisor='NULLIF('+count+', 0)';
 const units="CAST(REPLACE(CAST(CAST("+aggregate('SUM')+' AS DECIMAL('+buffer+','+input.scale+")) AS VARCHAR), '.', '') AS HUGEINT)";
 // Divide before increasing the scale. Multiply the sum by 10000 before it
 // could exceed HUGEINT even when the final average fits in the contract.
 const factor=String(10n**BigInt(scale-input.scale)),quotient='('+units+' // '+divisor+')',remainder='('+units+' % '+divisor+')',tail='('+remainder+' * '+factor+')';
 const rounded='('+quotient+' * '+factor+' + '+tail+' // '+divisor+' + CASE WHEN ABS('+tail+' % '+divisor+') * 2 >= '+divisor+' THEN SIGN('+remainder+') ELSE 0 END)';
 const magnitude='ABS('+rounded+')',power="CAST('"+String(10n**BigInt(scale))+"' AS HUGEINT)",digits='CAST(('+magnitude+' // '+power+') AS VARCHAR)',fraction="LPAD(CAST(("+magnitude+' % '+power+") AS VARCHAR), "+scale+", '0')";
 const value="CONCAT(CASE WHEN "+rounded+" < 0 THEN '-' ELSE '' END, "+digits+", '.', "+fraction+')';
 return 'CASE WHEN '+count+' = 0 THEN CAST(NULL AS DECIMAL('+precision+','+scale+')) ELSE CAST('+value+' AS DECIMAL('+precision+','+scale+')) END';
}
/** The resolution of columns and politics have already occurred before this rewrite. */
export function metricDecimalSql(sql:string,sources:MetricSourceTypes):string{
 const tokens=tokenize(sql),replacements:{start:number;end:number;value:string}[]=[];
 const unsupported=()=>new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'AVG requires an argument with a known numeric type. Use an explicit numeric CAST for expressions whose decimal type cannot yet be proved.'});
 const close=(open:number)=>{let depth=0;for(let at=open;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0)return at;}throw unsupported();};
 for(let at=0;at<tokens.length;at++){
  if(!['word','id'].includes(tokens[at]!.type)||tokens[at]!.value.toUpperCase()!=='AVG'||tokens[at+1]?.value!=='(')continue;
  const end=close(at+1),distinct=tokens[at+2]?.type==='word'&&tokens[at+2]!.value.toUpperCase()==='DISTINCT',start=at+(distinct?3:2);
  if(start>=end)throw unsupported();
  const argument=sql.slice(tokens[start]!.start,tokens[end]!.start),type=metricNumberType(argument,sources);if(!type)throw unsupported();
  let last=end,filter='';
  if(tokens[end+1]?.type==='word'&&tokens[end+1]!.value.toUpperCase()==='FILTER'&&tokens[end+2]?.value==='('){last=close(end+2);filter=' '+sql.slice(tokens[end+1]!.start,tokens[last]!.end);}
  const decimal=metricDecimalType(type);
  if(decimal)replacements.push({start:tokens[at]!.start,end:tokens[last]!.end,value:metricDecimalAverage(argument,decimal,distinct,filter)});
  at=last;
 }
 for(const replacement of replacements.reverse())sql=sql.slice(0,replacement.start)+replacement.value+sql.slice(replacement.end);
 return sql;
}
