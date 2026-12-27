// PERCENTILE scalar subset: refusal of frequency/arrays before admission.
import {Refusal} from '@datacube/contracts-ts';
import type {tokenize} from './sqlnames.ts';
type Token = ReturnType<typeof tokenize>[number];
export function metricPercentileEnd(tokens: Token[], at: number): number {
 const unsupported=()=>new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'PERCENTILE requires a scalar numeric literal from 0 to 1; arrays and frequency are not supported by this engine.'});
 let depth=0,end=-1;const commas:number[]=[];
 for(let i=at+1;i<tokens.length;i++){
  const token=tokens[i]!;if(token.type!=='p')continue;
  if(token.value==='(')depth++;
  else if(token.value===')'&&--depth===0){end=i;break;}
  else if(token.value===','&&depth===1)commas.push(i);
 }
 if(end<0||commas.length!==1)throw unsupported();
 const comma=commas[0]!,percentage=tokens.slice(comma+1,end),literal=percentage.map(token=>token.value).join('');
 // The tokenizer separates the exponent sign and leading decimal point. Reassemble
 // only adjacent numeric tokens. Leave text, columns, expressions and comments separate.
 if(comma<=at+2||!percentage.length||percentage.some((token,i)=>token.type!=='num'&&!(token.type==='p'&&['.','+','-'].includes(token.value))||i>0&&percentage[i-1]!.end!==token.start)||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(literal)||!Number.isFinite(Number(literal))||Number(literal)<0||Number(literal)>1)throw unsupported();
 return end;
}
