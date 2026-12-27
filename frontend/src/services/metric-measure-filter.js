// The visual filter only transforms a complete aggregation. Strings and comments
// are opaque scanner tokens already used by SQL formater.
import {phrase} from '../core/i18n.js';
import {sqlTokens} from './sql-formatter.js';
export const metricFilterOperators=[['equals','='],['notEquals','<>'],['less','<'],['lessEqual','<='],['greater','>'],['greaterEqual','>='],['isNull','IS NULL'],['isNotNull','IS NOT NULL']];
const aggregates=new Set(['SUM','AVG','COUNT','MIN','MAX','MEDIAN','STDDEV','COUNT_IF','PERCENTILE']);
export function metricFilterParts(expression){
 try{const tokens=sqlTokens(expression,{backslashEscapes:false}).filter(token=>!['space','comment'].includes(token.kind));
 const word=(at,value)=>tokens[at]?.kind==='word'&&tokens[at].text.toUpperCase()===value,p=(at,value)=>tokens[at]?.kind==='symbol'&&tokens[at].text===value;
 const close=open=>{let depth=0;for(let i=open;i<tokens.length;i++){if(p(i,'('))depth++;else if(p(i,')')&&--depth===0)return i;}return -1;};
 let start=0,limit=tokens.length;
 if(word(0,'RANK')||word(0,'PERCENT_RANK')){if(!p(1,'(')||!p(2,')')||!word(3,'OVER')||!p(4,'(')||!word(5,'ORDER')||!word(6,'BY')||close(4)!==tokens.length-1||!word(tokens.length-2,'DESC')||!word(7,'SUM'))return null;start=7;limit-=2;}
 if(tokens[start]?.kind!=='word'||!aggregates.has(tokens[start].text.toUpperCase())||!p(start+1,'('))return null;
 const end=close(start+1);if(end<0)return null;
 if(end===limit-1)return {base:expression.slice(0,tokens[end].end),predicate:null,tail:expression.slice(tokens[end].end)};
 const filter=end+1,open=end+2,where=end+3;if(!word(filter,'FILTER')||!p(open,'(')||!word(where,'WHERE'))return null;
 const last=close(open);if(last!==limit-1)return null;
 return {base:expression.slice(0,tokens[filter].start).trimEnd(),predicate:expression.slice(tokens[where].end,tokens[last].start).trim(),tail:expression.slice(tokens[last].end)};
 }catch{return null;}
}
export function metricFilteredExpression(parts,predicate){if(!parts)throw Error(phrase('Use Custom for this expression.'));return parts.base+(predicate.trim()?'\nFILTER (WHERE '+predicate.trim()+')':'')+parts.tail;}
export function metricFilterPredicate(choice,operator,value){const op=metricFilterOperators.find(([key])=>key===operator);if(!choice||!op)throw Error(phrase('Select a current column and operator.'));if(['isNull','isNotNull'].includes(operator))return choice.sql+' '+op[1];return choice.sql+' '+op[1]+" '"+String(value).replaceAll("'","''")+"'";}
