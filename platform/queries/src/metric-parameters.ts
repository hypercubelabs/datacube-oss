// Typed constants: no free text of the caller becomes SQL executable.
import {Refusal} from '@datacube/contracts-ts';
import type {MetricViewDefinition,ParameterValues} from '@datacube/contracts-ts';
import {tokenize} from './sqlnames.ts';

type Parameter=NonNullable<MetricViewDefinition['parameters']>[number];
type Token=ReturnType<typeof tokenize>[number];
const invalid=(message:string)=>new Refusal(400,'invalid_schema',[{field:'parameters',reason:'invalid'}],{errorClass:'invalid_parameter',message});
const nameRule=/^[a-z_][a-z0-9_]{0,127}$/;
const quote=(value:string)=>"'"+value.replaceAll("'","''")+"'";
export function metricParameterType(value:string):string{
 const name=value.trim().toLowerCase(),simple:Record<string,string>={string:'VARCHAR',varchar:'VARCHAR',boolean:'BOOLEAN',int:'INTEGER',integer:'INTEGER',bigint:'BIGINT',float:'DOUBLE',double:'DOUBLE',date:'DATE',timestamp:'TIMESTAMP'};
 if(simple[name])return simple[name];
 const decimal=/^decimal\(\s*([1-9][0-9]?)\s*,\s*([0-9]+)\s*\)$/.exec(name);
 if(decimal&&Number(decimal[1])<=38&&Number(decimal[2])<=Number(decimal[1]))return `DECIMAL(${Number(decimal[1])},${Number(decimal[2])})`;
 throw invalid('Use string, boolean, int, bigint, double, date, timestamp or decimal(precision,scale) for a parameter.');
}
export function metricParameterLiteral(parameter:Parameter,value:unknown):string{
 const type=metricParameterType(parameter.data_type);
 if(value===null)return `CAST(NULL AS ${type})`;
 if(!['string','boolean','number'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)||String(value).length>4096||String(value).includes('\0'))throw invalid(`Invalid value for parameter "${parameter.name}".`);
 const text=String(value);
 if(type==='BOOLEAN'&&!/^(true|false)$/i.test(text))throw invalid(`Parameter "${parameter.name}" needs a boolean.`);
 if(type==='INTEGER'||type==='BIGINT'){
  if(!/^-?[0-9]+$/.test(text)||typeof value==='number'&&!Number.isSafeInteger(value))throw invalid(`Parameter "${parameter.name}" needs an exact integer.`);
  const integer=BigInt(text),bits=type==='INTEGER'?31n:63n;
  if(integer<-(1n<<bits)||integer>=(1n<<bits))throw invalid(`Parameter "${parameter.name}" exceeds its integer type.`);
 }
 if((type==='DOUBLE'||type.startsWith('DECIMAL'))&&(!/^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(text)||!Number.isFinite(Number(text))))throw invalid(`Parameter "${parameter.name}" needs a finite number.`);
 if(type==='DATE'&&(!/^\d{4}-\d{2}-\d{2}$/.test(text)||!Number.isFinite(Date.parse(text))||new Date(text).toISOString().slice(0,10)!==text))throw invalid(`Parameter "${parameter.name}" needs an ISO date.`);
 if(type==='TIMESTAMP'&&(!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})?$/.test(text)||!Number.isFinite(Date.parse(text))))throw invalid(`Parameter "${parameter.name}" needs an ISO timestamp.`);
 return `CAST(${quote(text)} AS ${type})`;
}
export function validateMetricParameters(definition:MetricViewDefinition):void{
 if(definition.parameters!==undefined&&definition.version!=='1.1')throw invalid('Metric view parameters require YAML version 1.1.');
 const names=new Set<string>(),reserved=new Set([...definition.dimensions,...definition.measures].map(row=>row.name.toLowerCase()));
 for(const word of ['source','select','from','where','group','by','order','as','case','when','then','else','end','true','false','null','and','or','not','in','is','between'])reserved.add(word);for(const join of definition.joins??[])reserved.add(join.name.toLowerCase());
 let defaults=false;
 for(const parameter of definition.parameters??[]){
  if(!nameRule.test(parameter.name)||names.has(parameter.name)||reserved.has(parameter.name))throw invalid('Use distinct lowercase parameter names, separate from fields, measures and joins.');
  names.add(parameter.name);metricParameterType(parameter.data_type);
  if(Object.hasOwn(parameter,'default')){defaults=true;metricParameterLiteral(parameter,parameter.default);}
  else if(defaults)throw invalid('Every parameter after a parameter with a default also needs a default.');
 }
}
function constant(tokens:Token[]):unknown{
 if(tokens.length===1){const token=tokens[0]!;if(token.type==='str')return token.value;if(token.type==='num'&&/^-?[0-9]+(?:\.[0-9]*)?(?:[eE][+-]?[0-9]+)?$/.test(token.value))return token.value;if(token.type==='word'&&/^(NULL|TRUE|FALSE)$/i.test(token.value))return token.value.toUpperCase()==='NULL'?null:token.value.toUpperCase()==='TRUE';}
 if(tokens.length===3&&tokens[0]!.type==='num'&&/^[0-9]+(?:\.[0-9]*)?[eE]$/.test(tokens[0]!.value)&&['-','+'].includes(tokens[1]!.value)&&tokens[2]!.type==='num'&&/^[0-9]+$/.test(tokens[2]!.value)&&tokens[0]!.end===tokens[1]!.start&&tokens[1]!.end===tokens[2]!.start)return tokens.map(token=>token.value).join('');
 if(tokens.length>=2&&['-','+'].includes(tokens[0]!.value)&&tokens[1]!.type==='num')return (tokens[0]!.value==='-'?'-':'')+String(constant(tokens.slice(1)));
 if(tokens.length===2&&tokens[0]!.type==='word'&&/^(DATE|TIMESTAMP)$/i.test(tokens[0]!.value)&&tokens[1]!.type==='str')return tokens[1]!.value;
 throw invalid('Metric view arguments must be scalar literals.');
}
/** It only receives the tokens between parentheses of a metric call. */
export function metricParameterBindings(definition:MetricViewDefinition,tokens:Token[]=[]):Map<string,string>{
 validateMetricParameters(definition);
 const parameters=definition.parameters??[],supplied=new Map<string,unknown>(),parts:Token[][]=[];
 if(tokens.length){parts.push([]);for(const token of tokens){if(token.type==='p'&&token.value===',')parts.push([]);else parts.at(-1)!.push(token);}}
 let position=0,named=false;
 for(const part of parts){
  let name:string,valueTokens:Token[];
  if(part.length>=4&&['word','id'].includes(part[0]!.type)&&part[1]!.value==='='&&part[2]!.value==='>'){name=part[0]!.type==='word'?part[0]!.value.toLowerCase():part[0]!.value;valueTokens=part.slice(3);named=true;}
  else{if(named||!parameters[position])throw invalid('Unexpected positional metric view argument.');name=parameters[position++]!.name;valueTokens=part;}
  if(supplied.has(name)||!parameters.some(parameter=>parameter.name===name))throw invalid('Unknown or duplicate metric view argument.');
  supplied.set(name,constant(valueTokens));
 }
 const bindings=new Map<string,string>();
 for(const parameter of parameters){if(!supplied.has(parameter.name)&&!Object.hasOwn(parameter,'default'))throw invalid(`Provide parameter "${parameter.name}".`);bindings.set(parameter.name,metricParameterLiteral(parameter,supplied.has(parameter.name)?supplied.get(parameter.name):parameter.default));}
 return bindings;
}
export function metricParameterValues(definition:MetricViewDefinition,values:ParameterValues):Map<string,string>{
 validateMetricParameters(definition);const parameters=definition.parameters??[],result=new Map<string,string>();
 for(const name of Object.keys(values))if(!parameters.some(parameter=>parameter.name===name))throw invalid('Unknown metric view argument.');
 for(const parameter of parameters){
  const supplied=Object.hasOwn(values,parameter.name)?values[parameter.name]:undefined;
  if(supplied){if(!['string','integer','double','decimal','boolean','date','timestamp','null'].includes(supplied.type))throw invalid('Metric view arguments must be scalar values.');result.set(parameter.name,metricParameterLiteral(parameter,supplied.value));}
  else if(Object.hasOwn(parameter,'default'))result.set(parameter.name,metricParameterLiteral(parameter,parameter.default));
  else throw invalid(`Provide parameter "${parameter.name}".`);
 }
 return result;
}
