// Form observed in Builder. Only grammatical positions are outside
// the column authorization; ORDER/BY/DESC have not seen allowed free words.
import {Refusal} from '@datacube/contracts-ts';
import type {tokenize} from './sqlnames.ts';
type Token = ReturnType<typeof tokenize>[number];
export function metricRankTokens(tokens: Token[]): Set<number> {
 const structural=new Set<number>(),word=(i:number,value:string)=>tokens[i]?.type==='word'&&tokens[i]!.value.toUpperCase()===value,p=(i:number,value:string)=>tokens[i]?.type==='p'&&tokens[i]!.value===value;
 const unsupported=()=>new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'Ranking measures require RANK() or PERCENT_RANK() OVER (ORDER BY SUM(expression) [FILTER (WHERE condition)] DESC).'});
 const close=(open:number)=>{let depth=0;for(let i=open;i<tokens.length;i++){if(p(i,'('))depth++;else if(p(i,')')&&--depth===0)return i;}throw unsupported();};
 for(let i=0;i<tokens.length;i++){
  if(!(word(i,'RANK')||word(i,'PERCENT_RANK'))||p(i-1,'.')||!p(i+1,'('))continue;
  if(!p(i+2,')')||!word(i+3,'OVER')||!p(i+4,'(')||!word(i+5,'ORDER')||!word(i+6,'BY')||!word(i+7,'SUM')||!p(i+8,'('))throw unsupported();
  const end=close(i+4),aggregate=close(i+8);if(i!==0||end!==tokens.length-1||aggregate<=i+9)throw unsupported();let after=aggregate+1;
  const positions=[i,i+3,i+5,i+6,i+7];
  if(word(after,'FILTER')){if(!p(after+1,'(')||!word(after+2,'WHERE'))throw unsupported();const filter=close(after+1);if(filter<=after+3)throw unsupported();positions.push(after,after+2);after=filter+1;}
  if(after!==end-1||!word(after,'DESC'))throw unsupported();
  for(const at of [...positions,after])structural.add(at);
 }
 return structural;
}
