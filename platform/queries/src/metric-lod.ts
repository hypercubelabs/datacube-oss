// Fine LOD: aggregates in the requested grade + includes and regroups in the consultation grade.
import type {MetricViewDefinition} from '@datacube/contracts-ts';
import {Refusal} from '@datacube/contracts-ts';
import {tokenize} from './sqlnames.ts';
import {metricDecimalType,metricDecimalAverage} from './metric-decimal.ts';
import {metricRankTokens} from './metric-rank.ts';
const unsupported=()=>new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'LOD/window measures require a base aggregate without ranking or references to other LOD/window measures; later measures cannot reference them.'});
const nameOf=(token:ReturnType<typeof tokenize>[number])=>token.type==='word'?token.value.toLowerCase():token.value;
export function validateMetricLod(definition:MetricViewDefinition):void{
 if(definition.measures.filter(measure=>measure.partition).length>8)throw new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'This engine supports up to 8 finer LOD measures per definition.'});
 const fields=new Set(definition.dimensions.map(field=>field.name)),previous=new Set<string>(),lod=new Set<string>();
 for(const measure of definition.measures){
  const tokens=tokenize(measure.expr),references=new Set<string>();
  for(let at=0;at<tokens.length;at++){const token=tokens[at]!;if(!['word','id'].includes(token.type)||tokens[at-1]?.value==='.'||tokens[at+1]?.value==='.'||tokens[at+1]?.value==='(')continue;const name=nameOf(token);if(previous.has(name))references.add(name);}
  if([...references].some(name=>lod.has(name)))throw unsupported();
  if(measure.partition){
   const partition=measure.partition;
   if(definition.version!=='1.1'||!partition.include.length||new Set(partition.include).size!==partition.include.length||partition.include.some(name=>!fields.has(name))||references.size||tokens.some((token,at)=>token.type==='word'&&token.value.toUpperCase()==='MEASURE'&&tokens[at+1]?.value==='(')||metricRankTokens(tokens).size)throw unsupported();
   lod.add(measure.name);
  }
  if(measure.window){if(references.size||tokens.some((token,at)=>token.type==='word'&&token.value.toUpperCase()==='MEASURE'&&tokens[at+1]?.value==='(')||metricRankTokens(tokens).size)throw unsupported();lod.add(measure.name);}
  previous.add(measure.name);
 }
}
export function metricLodOuter(aggregate:NonNullable<MetricViewDefinition['measures'][number]['partition']>['outer_aggregate'],column:string,type?:string):string{
 switch(aggregate){
  case 'COUNT_DISTINCT':return `COUNT(DISTINCT ${column})`;
  case 'MEDIAN':return `CAST(MEDIAN(${column}) AS DOUBLE)`;
  case 'STDDEV_SAMP':return `CAST(STDDEV_SAMP(${column}) AS DOUBLE)`;
  case 'AVG':{
   const decimal=metricDecimalType(type);if(decimal)return metricDecimalAverage(column,decimal);
   if(type!=='integer'&&type!=='double')throw new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'Outer AVG requires the fine aggregate to have a known numeric type. Use an explicit numeric CAST when its decimal type cannot yet be proved.'});
   return 'AVG('+column+')';
  }
  case 'SUM':{
   const decimal=metricDecimalType(type);return decimal?'CAST(SUM('+column+') AS DECIMAL('+Math.min(38,decimal.precision+10)+','+decimal.scale+'))':type==='integer'?'CAST(SUM('+column+') AS BIGINT)':'SUM('+column+')';
  }
  case 'MIN':case 'MAX':case 'COUNT':return `${aggregate}(${column})`;
  default:throw unsupported();
 }
}
