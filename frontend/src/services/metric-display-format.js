// Presentation metadata: never change SQL, typed values or results.
import {intlLocale} from '../core/i18n.js';
import {sqlTokens} from './sql-formatter.js';
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const metricNumericFormats=['number','currency','percentage','byte'];
export const metricDateFormats=['locale_short_month','locale_long_month','year_month_day','locale_number_month','locale_number_month_full_year'];
export const metricFormatKey=definition=>JSON.stringify({source:definition?.source,joins:definition?.joins,filter:definition?.filter,parameters:definition?.parameters,fields:(Array.isArray(definition?.fields||definition?.dimensions)?definition.fields||definition.dimensions:[]).map(row=>[row?.name,row?.expr]),measures:(Array.isArray(definition?.measures)?definition.measures:[]).map(row=>[row?.name,row?.expr])});
const scan=expression=>sqlTokens(String(expression||''),{backslashEscapes:false}).filter(token=>!['space','comment'].includes(token.kind));
const identifier=token=>token?.kind==='word'?token.text.toLowerCase():token?.kind==='quoted'&&['"','`'].includes(token.text[0])?token.text.slice(1,-1).replaceAll(token.text[0]+token.text[0],token.text[0]):null;
const typeOf=value=>{const type=String(typeof value==='string'?value:value?.type||'').toLowerCase();return /^(tinyint|smallint|integer|int|int32|int64|bigint|long|float|float64|real|double|decimal|numeric|number)(\b|\()/.test(type)?'number':type==='date'?'date':type.startsWith('timestamp')?'timestamp':type?'unsupported':null;};
export function metricValueFamily(definition,kind,index,columns=[],resultTypes){
 const fields=Array.isArray(definition?.fields||definition?.dimensions)?definition.fields||definition.dimensions:[],measures=Array.isArray(definition?.measures)?definition.measures:[],rows=kind==='fields'?fields:measures,row=rows[index];if(!row)return null;
 if(resultTypes?.key===metricFormatKey(definition)){const actual=resultTypes.columns.find(column=>column.name===String(row.name||'').trim());if(actual)return typeOf(actual.type);}
 const resolve=(expression,fieldLimit,measureLimit,visited)=>{
  const tokens=scan(expression),name=identifier(tokens[0]),fn=tokens[0]?.kind==='word'?tokens[0].text.toUpperCase():'';
  if(tokens.length===1&&tokens[0]?.kind==='number')return 'number';
  if(fn==='DATE'&&tokens[1]?.kind==='quoted'&&tokens[1].text[0]==="'")return 'date';
  if(fn==='TIMESTAMP'&&tokens[1]?.kind==='quoted'&&tokens[1].text[0]==="'")return 'timestamp';
  if(fn==='CURRENT_DATE')return 'date';
  if(fn==='CAST'&&tokens[1]?.text==='('){let depth=0;for(let at=1;at<tokens.length;at++){if(tokens[at].text==='(')depth++;else if(tokens[at].text===')')depth--;else if(depth===1&&tokens[at].text.toUpperCase()==='AS')return typeOf(tokens[at+1]?.text);}}
  if(['COUNT','COUNT_IF','RANK','PERCENT_RANK','SUM','AVG','MEDIAN','STDDEV','PERCENTILE'].includes(fn)&&tokens[1]?.text==='(')return 'number';
  if(['MIN','MAX'].includes(fn)&&tokens[1]?.text==='('){let depth=1,end=2;for(;end<tokens.length;end++){if(tokens[end].text==='(')depth++;else if(tokens[end].text===')'&&--depth===0)break;}return resolve(tokens.slice(2,end).map(token=>token.text).join(' '),fieldLimit,measureLimit,visited);}
  let parts=null;if(tokens.length===1&&name!==null)parts=[name];else if(tokens.length===3&&tokens[1].text==='.'&&name!==null&&identifier(tokens[2])!==null)parts=[name,identifier(tokens[2])];
  if(!parts)return null;
  if(parts.length===1){const field=fields.findIndex((field,at)=>at<fieldLimit&&field.name===parts[0]);if(field>=0&&!visited.has('f'+field)){const next=new Set(visited).add('f'+field);return resolve(fields[field].expr,field,measureLimit,next);}const measure=measures.findIndex((measure,at)=>at<measureLimit&&measure.name===parts[0]);if(measure>=0&&!visited.has('m'+measure)){const next=new Set(visited).add('m'+measure);return resolve(measures[measure].expr,fields.length,measure,next);}parts=['source',parts[0]];}
  return typeOf(columns.find(column=>column.alias===parts[0]&&column.name===parts[1])?.type);
 };
 const inferred=resolve(row.expr,kind==='fields'?index:fields.length,kind==='measures'?index:0,new Set());if(inferred!==null)return inferred;return metricNumericFormats.includes(row.format?.type)?'number':row.format?.type==='date'?'date':row.format?.type==='date_time'?'timestamp':null;
}
function decimalParts(value){
 const text=String(value);if(text.length>512)return null;const match=/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);if(!match)return null;const exponent=Number(match[4]||0);if(!Number.isSafeInteger(exponent)||Math.abs(exponent)>400)return null;
 return {negative:match[1]==='-',coefficient:BigInt(match[2]+(match[3]||'')),scale:(match[3]||'').length-exponent};
}
function byteValue(value){
 const parsed=decimalParts(value);if(!parsed)return null;let {coefficient,scale}=parsed;const abs=scale<0?coefficient*10n**BigInt(-scale):coefficient,denominator=scale>0?10n**BigInt(scale):1n;let unit=0;
 while(unit<8&&abs>=1024n**BigInt(unit+1)*denominator)unit++;
 coefficient*=5n**BigInt(10*unit);scale+=10*unit;
 let digits=coefficient.toString(),text;if(scale<=0)text=digits+'0'.repeat(-scale);else{digits=digits.padStart(scale+1,'0');text=(digits.slice(0,-scale)+'.'+digits.slice(-scale)).replace(/0+$/,'').replace(/\.$/,'');}
 return {value:(parsed.negative?'-':'')+text,unit:['B','KB','MB','GB','TB','PB','EB','ZB','YB'][unit]};
}
function numeric(value,format){
 if(!decimalParts(value))return null;const precision=format.decimal_places??{type:'all'};if(!plain(precision)||!['all','exact','max'].includes(precision.type))return null;
 if(precision.type!=='all'&&(!Number.isInteger(precision.places)||precision.places<0||precision.places>10))return null;
 if(format.hide_group_separator!==undefined&&typeof format.hide_group_separator!=='boolean')return null;
 if(format.abbreviation!==undefined&&!['none','compact','scientific'].includes(format.abbreviation))return null;
 const options={useGrouping:!format.hide_group_separator,minimumFractionDigits:0,maximumFractionDigits:100};let input=String(value),suffix='';
 if(precision.type!=='all'){options.maximumFractionDigits=precision.places;options.minimumFractionDigits=precision.type==='exact'?precision.places:0;}
 if(format.type==='currency'){if(typeof format.currency_code!=='string'||!/^[A-Z]{3}$/.test(format.currency_code))return null;options.style='currency';options.currency=format.currency_code;}
 if(format.type==='percentage')options.style='percent';
 if(['number','currency'].includes(format.type)&&format.abbreviation&&format.abbreviation!=='none')options.notation=format.abbreviation;
 if(format.type==='byte'){const bytes=byteValue(input);if(!bytes)return null;input=bytes.value;suffix=' '+bytes.unit;}
 if(precision.type==='all'){const parsed=decimalParts(input);if(!parsed)return null;const digits=parsed.coefficient.toString().replace(/0+$/,'');const trailing=parsed.coefficient===0n?0:parsed.coefficient.toString().length-digits.length;const required=options.notation==='scientific'?Math.max(0,digits.length-1):Math.max(0,parsed.scale-trailing-(format.type==='percentage'?2:0));if(parsed.coefficient!==0n&&required>100)return null;}
 const parts=new Intl.NumberFormat(intlLocale(),options).formatToParts(input);if(parts.some(part=>['infinity','nan'].includes(part.type)))return null;
 return parts.map(part=>part.value).join('')+suffix;
}
function temporal(value,format,timezone){
 if(format.leading_zeros!==undefined&&typeof format.leading_zeros!=='boolean')return null;
 const date=new Date(value.length===10?value+'T00:00:00Z':value);if(Number.isNaN(date.getTime()))return null;const locale=intlLocale(),timeZone=value.length===10?'UTC':timezone||'UTC',zeros=format.leading_zeros===true,day=zeros?'2-digit':'numeric',month=day;
 const dateFormat=format.date_format||'year_month_day';let dateText='';
 if(dateFormat==='year_month_day'){const parts=Object.fromEntries(new Intl.DateTimeFormat(locale,{timeZone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month,day}).formatToParts(date).filter(part=>['year','month','day'].includes(part.type)).map(part=>[part.type,part.value]));dateText=[parts.year.padStart(4,'0'),parts.month,parts.day].join('-');}
 else if(['locale_short_month','locale_long_month','locale_number_month','locale_number_month_full_year'].includes(dateFormat))dateText=new Intl.DateTimeFormat(locale,{timeZone,year:dateFormat==='locale_number_month'?'2-digit':'numeric',month:dateFormat==='locale_short_month'?'short':dateFormat==='locale_long_month'?'long':month,day}).format(date);
 else if(dateFormat!=='no_date')return null;
 if(format.type==='date')return dateText||null;
 const timeFormat=format.time_format||'locale_hour_minute_second';let timeText='';
 if(['locale_hour_minute','locale_hour_minute_second'].includes(timeFormat))timeText=new Intl.DateTimeFormat(locale,{timeZone,hour:zeros?'2-digit':'numeric',minute:'2-digit',...(timeFormat==='locale_hour_minute_second'?{second:'2-digit'}:{})}).format(date);
 else if(timeFormat!=='no_time')return null;
 return [dateText,timeText].filter(Boolean).join(', ')||null;
}
export function formatMetricValue(cell,format,column={}){
 const raw=typeof cell?.value==='object'?JSON.stringify(cell.value):String(cell?.value??'');if(!plain(format))return raw;
 try{if(['integer','decimal','double'].includes(cell.type)&&metricNumericFormats.includes(format.type))return numeric(cell.value,format)??raw;if(['date','timestamp'].includes(cell.type)&&['date','date_time'].includes(format.type))return temporal(String(cell.value),format,cell.timezone||column.timezone)??raw;}catch{}
 return raw;
}
export function metricFormatMetadata(definition,name){return [...(Array.isArray(definition?.fields||definition?.dimensions)?definition.fields||definition.dimensions:[]),...(Array.isArray(definition?.measures)?definition.measures:[])].find(row=>String(row?.name||'').trim()===name);}
let currencyCache=null;
export function metricCurrencyChoices(){if(currencyCache?.locale===intlLocale())return currencyCache.rows;try{const names=new Intl.DisplayNames(intlLocale(),{type:'currency'});const rows=Intl.supportedValuesOf('currency').map(code=>{const symbol=new Intl.NumberFormat(intlLocale(),{style:'currency',currency:code,currencyDisplay:'narrowSymbol'}).formatToParts(0).find(part=>part.type==='currency')?.value||code;return {code,label:names.of(code)+' ('+symbol+')'};});currencyCache={locale:intlLocale(),rows};return rows;}catch{return [{code:'USD',label:'USD'}];}}
