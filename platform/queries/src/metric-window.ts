// Closed window grammar: ranges and parameters never saw SQL free.
import {Refusal} from '@datacube/contracts-ts';
import type {MetricViewDefinition} from '@datacube/contracts-ts';
import {tokenize} from './sqlnames.ts';
import {metricNumberType,metricDecimalType} from './metric-decimal.ts';
export type MetricWindowUnit='day'|'month'|'year';
export interface MetricWindowSpec {order:string;mode:'current'|'cumulative'|'all'|'trailing'|'leading';size?:string;unit?:MetricWindowUnit;inclusive:boolean;semiadditive:'first'|'last';offset?:string;offsetUnit?:MetricWindowUnit}
const unsupported=(message:string)=>new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message});
const nameRule=/^[a-z_][a-z0-9_]{0,127}$/;
const unit=(value:string|undefined)=>value?.replace(/s$/,'') as MetricWindowUnit|undefined;
function integer(definition:MetricViewDefinition,token:string,positive:boolean,bindings?:Map<string,string>):number|undefined{
 let text=token;
 if(!/^[+-]?\d+$/.test(token)){
  const parameter=definition.parameters?.find(parameter=>parameter.name===token);
  if(!nameRule.test(token)||!parameter||!['int','integer','bigint'].includes(parameter.data_type.trim().toLowerCase()))throw unsupported('Window size and offset accept an integer literal or the name of an integral parameter.');
  if(bindings===undefined)return undefined;
  const literal=/^CAST\('(-?\d+)' AS (?:INTEGER|BIGINT)\)$/.exec(bindings.get(token)||'');
  if(!literal)throw unsupported('Provide a non-null integral window parameter.');
  text=literal[1]!;
 }
 const value=BigInt(text);
 if(value< -1000000n||value>1000000n||positive&&value<=0n)throw unsupported('Window range must be positive and range/offset must be within 1000000 units.');
 return Number(value);
}
export function metricWindowSpecs(definition:MetricViewDefinition,measure:MetricViewDefinition['measures'][number],bindings?:Map<string,string>):MetricWindowSpec[]{
 if(!measure.window)return [];
 if(definition.version!=='1.1'||measure.partition)throw unsupported('Window measures require version 1.1 and cannot combine window with partition.');
 const fields=new Set(definition.dimensions.map(field=>field.name)),orders=new Set<string>();
 const specs=measure.window.map(window=>{
  if(!fields.has(window.order)||orders.has(window.order))throw unsupported('Each window order must name a distinct declared field.');orders.add(window.order);
  const range=window.range.trim(),simple=/^(current|cumulative|all)$/.exec(range),ranged=/^(trailing|leading) ([a-z_][a-z0-9_]{0,127}|[0-9]+)(?: (days?|months?|years?))?(?: (inclusive|exclusive))?$/.exec(range);
  if(!simple&&!ranged)throw unsupported('Use current, cumulative, all, trailing N [day|month|year] or leading N [day|month|year], with optional inclusive/exclusive.');
  const spec:MetricWindowSpec={order:window.order,mode:(simple?.[1]||ranged![1]) as MetricWindowSpec['mode'],inclusive:ranged?.[4]==='inclusive',semiadditive:window.semiadditive||'last'};
  if(ranged){integer(definition,ranged[2]!,true,bindings);spec.size=ranged[2]!;if(ranged[3])spec.unit=unit(ranged[3]);}
  if(window.offset!==undefined){
   const offset=/^([+-]?[0-9]+|[a-z_][a-z0-9_]{0,127})(?: (days?|months?|years?))?$/.exec(String(window.offset).trim());
   if(!offset)throw unsupported('Window offset must be a signed integer or integral parameter, optionally followed by day, month or year.');
   integer(definition,offset[1]!,false,bindings);spec.offset=offset[1]!;if(offset[2])spec.offsetUnit=unit(offset[2]);
  }
  return spec;
 });
 return specs;
}
export function validateMetricWindows(definition:MetricViewDefinition):void{
 if(definition.measures.filter(measure=>measure.window).length>8)throw unsupported('This engine supports up to 8 window measures per definition.');
 for(const measure of definition.measures)metricWindowSpecs(definition,measure);
}
export function metricWindowInteger(definition:MetricViewDefinition,token:string,positive:boolean,bindings:Map<string,string>):number{return integer(definition,token,positive,bindings)!;}
/** DATE_TRUNC over an anterior semantic field preserves the temporal lineage. */
export function metricWindowDateTrunc(expression:string):{parent?:string;argument:string}|null{
 const tokens=tokenize(expression);
 if(tokens.length<6||tokens[0]?.type!=='word'||tokens[0].value.toUpperCase()!=='DATE_TRUNC'||tokens[1]?.value!=='('||tokens[2]?.type!=='str'||tokens[3]?.value!==','||tokens.at(-1)?.value!==')')return null;
 let depth=0;for(let at=1;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0&&at!==tokens.length-1)return null;}if(depth!==0)return null;
 const argument=expression.slice(tokens[4]!.start,tokens.at(-1)!.start),part=tokens[4],parent=tokens.length===6&&(part?.type==='word'||part?.type==='id')?(part.type==='word'?part.value.toLowerCase():part.value):undefined;
 return {argument,...(parent?{parent}:{})};
}
function fieldReferences(expression:string,fields:ReadonlySet<string>):Set<string>{
 const tokens=tokenize(expression);
 return new Set(tokens.flatMap((token,at)=>{
  if(!['word','id'].includes(token.type)||tokens[at-1]?.value==='.'||tokens[at+1]?.value==='.'||tokens[at+1]?.value==='(')return [];
  const name=token.type==='word'?token.value.toLowerCase():token.value;return fields.has(name)?[name]:[];
 }));
}
/** Hierarchies choose anchors, without turning into particles that cut the accumulated. */
function windowHierarchy(definition:MetricViewDefinition,orders:ReadonlySet<string>,selected:readonly string[],consumer?:string):Set<string>{
 const ignored=new Set(orders),previous=new Set<string>(),unsupportedFields=new Set<string>();
 for(const field of definition.dimensions){
  const refs=fieldReferences(field.expr,previous),trunc=metricWindowDateTrunc(field.expr);
  if(!orders.has(field.name)){
   if(trunc?.parent&&previous.has(trunc.parent)&&ignored.has(trunc.parent))ignored.add(field.name);
   else if([...refs].some(name=>ignored.has(name)||unsupportedFields.has(name))||trunc&&(!trunc.parent||!previous.has(trunc.parent)))unsupportedFields.add(field.name);
  }
  previous.add(field.name);
 }
 const used=new Set([...selected,...(consumer?fieldReferences(consumer,previous):[])]);
 if([...used].some(name=>unsupportedFields.has(name)))throw unsupported('Window grouping/filter hierarchies must use DATE_TRUNC on the name of an earlier semantic order field.');
 return ignored;
}
/** Only types that are proven by the authorized schema or by a explicit cast. */
export function metricWindowOrderType(expression:string,sources:ReadonlyMap<string,ReadonlyMap<string,string>>,fields:ReadonlyMap<string,string>):string|undefined{
 const numeric=metricNumberType(expression,sources,fields);if(numeric)return numeric;
 const trunc=metricWindowDateTrunc(expression);if(trunc){const type=metricWindowOrderType(trunc.argument,sources,fields);return type==='date'||type==='timestamp'?'timestamp':undefined;}
 const tokens=tokenize(expression),name=(at:number)=>tokens[at]?.type==='word'?tokens[at]!.value.toLowerCase():tokens[at]?.type==='id'?tokens[at]!.value:undefined;
 if(tokens.length===1){const key=name(0);return key?fields.get(key)??sources.get('source')?.get(key):undefined;}
 if(tokens.length===3&&tokens[1]?.value==='.')return sources.get(name(0)||'')?.get(name(2)||'');
 if(tokens.length===2&&tokens[0]?.type==='word'&&tokens[1]?.type==='str'&&['DATE','TIMESTAMP'].includes(tokens[0].value.toUpperCase()))return tokens[0].value.toLowerCase();
 if(tokens[0]?.value.toUpperCase()==='CAST'&&tokens[1]?.value==='('){let depth=0,type:string|undefined;for(let at=1;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'){depth--;if(depth===0)return at===tokens.length-1?type:undefined;}else if(depth===1&&tokens[at]!.value.toUpperCase()==='AS'){const name=tokens[at+1]?.value.toUpperCase();type=['INTEGER','BIGINT'].includes(name||'')?'integer':name==='DATE'?'date':name==='TIMESTAMP'?'timestamp':name==='DOUBLE'?'double':undefined;}}}
 return undefined;
}
export function validateMetricWindowAggregate(expression:string,sources:ReadonlyMap<string,ReadonlyMap<string,string>>,fields:ReadonlyMap<string,string>):void{
 const tokens=tokenize(expression),aggregates=new Set(['SUM','COUNT','MIN','MAX','AVG','MEDIAN','STDDEV','COUNT_IF','PERCENTILE']);
 if(tokens[0]?.type!=='word'||!aggregates.has(tokens[0].value.toUpperCase())||tokens[1]?.value!=='(')throw unsupported('Window measures currently require a single base aggregate, optionally with FILTER.');
 let depth=0,end=-1;for(let at=1;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0){end=at;break;}}
 if(end<0)throw unsupported('Invalid window aggregate.');
 for(let at=2;at<tokens.length;at++)if(tokens[at]!.type==='word'&&aggregates.has(tokens[at]!.value.toUpperCase())&&tokens[at+1]?.value==='(')throw unsupported('Nested aggregates are not supported in a window measure.');
 if(end!==tokens.length-1){
  if(tokens[end+1]?.value.toUpperCase()!=='FILTER'||tokens[end+2]?.value!=='(')throw unsupported('Composed window expressions require separate measures and are not supported yet.');
  let depth=0,closed=-1;for(let at=end+2;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0){closed=at;break;}}
  if(closed!==tokens.length-1)throw unsupported('Composed window expressions require separate measures and are not supported yet.');
 }
 if(tokens[0].value.toUpperCase()==='AVG'){
  const start=tokens[2]?.value.toUpperCase()==='DISTINCT'?3:2,type=metricWindowOrderType(expression.slice(tokens[start]!.start,tokens[end]!.start),sources,fields);
  if(!['integer','double'].includes(type||'')&&!metricDecimalType(type))throw unsupported('AVG windows require a numeric argument whose type can be proved from authorized schema or an explicit numeric CAST.');
 }
}
/** abertos/fechados intervals, without adding aggregates or truncate leap months. */
export function metricWindowFrame(definition:MetricViewDefinition,spec:MetricWindowSpec,order:string,anchor:string,bindings:Map<string,string>,orderType?:string):string{
 const temporal=orderType==='date'||orderType==='timestamp';
 if(spec.mode==='cumulative'&&!temporal&&orderType!=='integer')throw unsupported('Cumulative windows currently require a known date, timestamp or integral order field.');
 if(spec.unit&&!temporal||spec.offsetUnit&&!temporal||spec.size&&!spec.unit&&orderType!=='integer'||spec.offset&&!spec.offsetUnit&&orderType!=='integer')throw unsupported('A dated window requires a date/timestamp order; a unitless range or offset requires an integral order field with a known type.');
 if(spec.mode==='all')return 'TRUE';
 const shift=(base:string,value:number,period?:MetricWindowUnit)=>period?'('+base+" + INTERVAL '"+value+' '+period+"')":'('+base+' + '+value+')';
 const target=spec.offset?shift(anchor,metricWindowInteger(definition,spec.offset,false,bindings),spec.offsetUnit):anchor;
 if(spec.mode==='current')return order+' IS NOT DISTINCT FROM '+target;
 if(spec.mode==='cumulative')return order+' <= '+target;
 const size=metricWindowInteger(definition,spec.size!,true,bindings),edge=shift(target,spec.mode==='trailing'?-size:size,spec.unit);
 // Even the interval ends are changed: (a-N,a) or [a,a+N).
 // Subtracting N-1 units would give wrong results in months and timestamps.
 return spec.mode==='trailing'?order+(spec.inclusive?' > ':' >= ')+edge+' AND '+order+(spec.inclusive?' <= ':' < ')+target:order+(spec.inclusive?' >= ':' > ')+target+' AND '+order+(spec.inclusive?' < ':' <= ')+edge;
}
/** Consumer filters on the window axes choose anchors, do not cut the frame. */
export function metricWindowDataFilter(expression:string,fields:ReadonlySet<string>,ignored:ReadonlySet<string>):string|null{
 const tokens=tokenize(expression);if(!tokens.length)throw unsupported('A window consumer filter cannot be empty.');
 const structural=new Set(['AND','OR','NOT','IS','NULL','TRUE','FALSE','BETWEEN','IN','LIKE','CASE','WHEN','THEN','ELSE','END','AS']);
 const references=new Set(tokens.flatMap((token,at)=>{
  if(!['word','id'].includes(token.type)||tokens[at-1]?.value==='.'||tokens[at+1]?.value==='.'||tokens[at+1]?.value==='('||token.type==='word'&&(structural.has(token.value.toUpperCase())||token.value.toUpperCase()==='DATE'&&tokens[at+1]?.type==='str'))return [];
  const name=token.type==='word'?token.value.toLowerCase():token.value;return fields.has(name)?[name]:[];
 }));
 if(![...references].some(name=>ignored.has(name)))return expression;
 if([...references].every(name=>ignored.has(name)))return null;
 // It removes only relatives that involve the whole expression.
 if(tokens[0]?.value==='('){let depth=0;for(let at=0;at<tokens.length;at++){if(tokens[at]!.value==='(')depth++;else if(tokens[at]!.value===')'&&--depth===0){if(at===tokens.length-1)return metricWindowDataFilter(expression.slice(tokens[0].end,tokens[at]!.start),fields,ignored);break;}}}
 const parts:string[]=[],start=tokens[0]!.start;let depth=0,from=start,between=false;
 for(const token of tokens){
  if(token.type==='p'){if(token.value==='(')depth++;else if(token.value===')')depth--;continue;}
  if(depth||token.type!=='word')continue;
  const word=token.value.toUpperCase();
  if(word==='OR'||word==='CASE')throw unsupported('Window consumer filters may combine ordering and partition fields only with AND; mixed OR/CASE expressions are not supported.');
  if(word==='BETWEEN')between=true;
  else if(word==='AND'){if(between)between=false;else{parts.push(expression.slice(from,token.start));from=token.end;}}
 }
 if(!parts.length)throw unsupported('A window consumer predicate cannot mix ordering and partition fields inside the same expression.');
 parts.push(expression.slice(from));const kept=parts.map(part=>metricWindowDataFilter(part,fields,ignored)).filter((part):part is string=>part!==null);
 return kept.length?kept.map(part=>'('+part+')').join(' AND '):null;
}
interface WindowQuery {
 definition:MetricViewDefinition;measure:MetricViewDefinition['measures'][number];selected:string[];
 dimensionSql:ReadonlyMap<string,string>;dimensionTypes:ReadonlyMap<string,string>;measureSql:string;source:string;
 anchorFilter:string;definitionFilter?:string;consumerExpression?:string;compileFilter:(expression:string)=>string;
 bindings:Map<string,string>;internal:(label:string)=>string;index:number;
}
/** It aggregates raw lines per frame; the primeiro/ultimo anchore and only per group. */
export function compileMetricWindow(input:WindowQuery):{ctes:string[];table:string;key:(name:string)=>string}{
 const {definition,measure,selected,dimensionSql,dimensionTypes,bindings,internal,index}=input,specs=metricWindowSpecs(definition,measure,bindings),active=specs.filter(spec=>spec.mode!=='all'),ignored=windowHierarchy(definition,new Set(specs.map(spec=>spec.order)),selected,input.consumerExpression);
 const grain=[...new Set([...selected,...active.map(spec=>spec.order)])],key=(name:string)=>'"__d'+grain.indexOf(name)+'"',anchors=internal('window_anchors_'+index),result=internal('window_result_'+index),ctes:string[]=[];
 const columns=grain.map(name=>dimensionSql.get(name)!+' AS '+key(name));if(!columns.length)columns.push('COUNT(*) AS "__anchor"');
 ctes.push(anchors+' AS (SELECT '+columns.join(', ')+' FROM '+input.source+input.anchorFilter+(grain.length?' GROUP BY '+grain.map(name=>dimensionSql.get(name)!).join(', '):'')+')');
 let picked=anchors;
 const omitted=active.filter(spec=>!selected.includes(spec.order));
 if(omitted.length){
  picked=internal('window_picked_'+index);
  // Each omitted axis chooses its own anchor, even when the MAX/MIN combination
  // does not exist in the lines. A lexicographic choice would be wrong.
  const projection=[...selected.map(key),...omitted.map(spec=>(spec.semiadditive==='first'?'MIN':'MAX')+'('+key(spec.order)+') AS '+key(spec.order))];
  ctes.push(picked+' AS (SELECT '+projection.join(', ')+' FROM '+anchors+(selected.length?' GROUP BY '+selected.map(key).join(', '):' HAVING COUNT(*) > 0')+')');
 }
 const anchor=(name:string)=>picked+'.'+key(name),filters:string[]=[];
 if(input.definitionFilter)filters.push(input.definitionFilter);
 if(input.consumerExpression){const expression=metricWindowDataFilter(input.consumerExpression,new Set(definition.dimensions.map(field=>field.name)),ignored);if(expression)filters.push(input.compileFilter(expression));}
 for(const name of selected)if(!ignored.has(name))filters.push(dimensionSql.get(name)!+' IS NOT DISTINCT FROM '+anchor(name));
 for(const spec of specs)filters.push(metricWindowFrame(definition,spec,dimensionSql.get(spec.order)!,anchor(spec.order),bindings,dimensionTypes.get(spec.order)));
 let aggregate='(SELECT '+input.measureSql+' FROM '+input.source+' WHERE '+filters.map(filter=>'('+filter+')').join(' AND ')+')';
 // In the reference Cumulative(NULL) and NULL, while Current(NULL) uses the null
 // group and empty Trailing/Leading retain the native result (COUNT = 0).
 const cumulative=active.filter(spec=>spec.mode==='cumulative').map(spec=>anchor(spec.order)+' IS NULL');
 if(cumulative.length)aggregate='CASE WHEN '+cumulative.join(' OR ')+' THEN NULL ELSE '+aggregate+' END';
 ctes.push(result+' AS (SELECT '+[...selected.map(name=>anchor(name)+' AS '+key(name)),aggregate+' AS "__value"'].join(', ')+' FROM '+picked+')');
 return {ctes,table:result,key};
}
