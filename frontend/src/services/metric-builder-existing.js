// It only recognizes forms that the builder can edit; it never modifies SQL.
import {sqlTokens} from './sql-formatter.js';
import {metricFilterParts} from './metric-measure-filter.js';
const scan=sql=>sqlTokens(sql,{backslashEscapes:false}).filter(token=>!['space','comment'].includes(token.kind));
const identifier=token=>token?.kind==='word'?token.text.toLowerCase():token?.kind==='quoted'&&['"','`'].includes(token.text[0])?token.text.slice(1,-1).replaceAll(token.text[0]+token.text[0],token.text[0]):null;
function reference(tokens){if(tokens.length===1){const name=identifier(tokens[0]);return name===null?null:[name];}if(tokens.length===3&&tokens[1].text==='.'&&identifier(tokens[0])!==null&&identifier(tokens[2])!==null)return [identifier(tokens[0]),identifier(tokens[2])];return null;}
function choiceFor(tokens,choices,sourceOnly=false){
 const names=reference(tokens);if(!names)return null;const eligible=choices.filter(row=>!sourceOnly||row.scope==='source'),same=names=>JSON.stringify(names);
 const exact=eligible.filter(row=>same(reference(scan(row.sql)))===same(names));if(exact.length===1)return exact[0];
 // Naked name can only point to the default font if there is no field with that name.
 if(!exact.length&&names.length===1){if(choices.some(row=>row.scope==='fields'&&same(reference(scan(row.sql)))===same(names)))return null;const source=eligible.filter(row=>{const parts=reference(scan(row.sql));return row.scope==='source'&&parts?.[0]==='source'&&parts[1]===names[0];});if(source.length===1)return source[0];}
 return null;
}
function close(tokens,open){let depth=0;for(let i=open;i<tokens.length;i++){if(tokens[i].kind!=='symbol')continue;if(tokens[i].text==='(')depth++;else if(tokens[i].text===')'&&--depth===0)return i;}return -1;}
export function metricBuilderExisting(expression,choices){
 try{
  const parts=metricFilterParts(expression),tokens=scan(parts?.base??expression);if(tokens[0]?.kind!=='word'||tokens[1]?.text!=='(')return null;
  const fn=tokens[0].text.toUpperCase(),end=close(tokens,1);if(end<0)return null;
  const selected=(choice,calculation,extra={})=>choice?{field:choice.id,scope:choice.scope,calculation,...extra}:null;
  if(fn==='SUM'&&tokens[end+1]?.text==='/'&&tokens[end+2]?.text.toUpperCase()==='SUM'&&tokens[end+3]?.text==='('&&close(tokens,end+3)===tokens.length-1){
   const body=tokens.slice(2,end),products=body.map((token,i)=>token.kind==='symbol'&&token.text==='*'?i:-1).filter(i=>i>=0);if(products.length!==1)return null;
   const at=products[0],field=choiceFor(body.slice(0,at),choices),weight=choiceFor(body.slice(at+1),choices,true),denominator=choiceFor(tokens.slice(end+4,-1),choices,true);
   return field&&weight&&weight.id===denominator?.id?selected(field,'weightedMean',{weight:weight.id}):null;
  }
  if(end!==tokens.length-1)return null;
  let args=tokens.slice(2,end),calculation={SUM:'sum',AVG:'average',COUNT:'count',MIN:'minimum',MAX:'maximum',MEDIAN:'median',STDDEV:'stddev'}[fn];
  if(fn==='COUNT'&&args[0]?.kind==='word'&&args[0].text.toUpperCase()==='DISTINCT'){calculation='countDistinct';args=args.slice(1);}
  if(fn==='PERCENTILE'){
   const comma=args.findIndex(token=>token.kind==='symbol'&&token.text===',');if(comma<0)return null;const number=args.slice(comma+1),literal=number.map(token=>token.text).join(''),percentile=Number(literal);
   if(number.some(token=>!['number','symbol'].includes(token.kind))||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(literal)||!Number.isFinite(percentile)||percentile<0||percentile>1)return null;
   return selected(choiceFor(args.slice(0,comma),choices),'percentile',{percentile:String(percentile)});
  }
  return calculation?selected(choiceFor(args,choices),calculation):null;
 }catch{return null;}
}
