// Guard the Builder's weighted average expression SUM(value * weight) / SUM(weight).
// A zero denominator must fail before the worker converts NaN to NULL.
import {tokenize} from './sqlnames.ts';
export function metricWeightedSql(sql: string): string {
 const tokens=tokenize(sql),sum=(at:number)=>tokens[at]?.type==='word'&&tokens[at]?.value.toUpperCase()==='SUM'&&tokens[at+1]?.value==='(';
 const close=(open:number)=>{let depth=0;for(let i=open;i<tokens.length;i++){const token=tokens[i]!;if(token.type!=='p')continue;if(token.value==='(')depth++;else if(token.value===')'&&--depth===0)return i;}return -1;};
 if(!sum(0))return sql;
 const first=close(1),second=first+2;
 if(first<0||tokens[first+1]?.value!=='/'||!sum(second))return sql;
 const end=close(second+1);if(end!==tokens.length-1)return sql;
 let depth=0;const products:number[]=[];
 for(let i=2;i<first;i++){const token=tokens[i]!;if(token.type!=='p')continue;if(token.value==='(')depth++;else if(token.value===')')depth--;else if(token.value==='*'&&depth===0)products.push(i);}
 if(products.length!==1)return sql;
 const weight=tokens.slice(products[0]!+1,first),denominator=tokens.slice(second+2,end);
 if(!weight.length||weight.length!==denominator.length||weight.some((token,i)=>token.type!==denominator[i]!.type||token.value!==denominator[i]!.value))return sql;
 const divisor=sql.slice(tokens[second]!.start,tokens[end]!.end);
 return `CASE WHEN (${divisor}) = 0 THEN error('DIVIDE_BY_ZERO') ELSE (${sql}) END`;
}
