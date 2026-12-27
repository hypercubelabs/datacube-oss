import {t} from '../core/i18n.js';
import {sqlTokens} from './sql-formatter.js';
export const metricWindowTypes=['trailing','leading','current','cumulative','all'];
export const metricWindowUnits=['day','month','year'];
const tokens=expression=>sqlTokens(String(expression||''),{backslashEscapes:false}).filter(token=>!['space','comment'].includes(token.kind));
const name=token=>token?.kind==='word'?token.text.toLowerCase():token?.kind==='quoted'&&['"','`'].includes(token.text[0])?token.text.slice(1,-1).replaceAll(token.text[0]+token.text[0],token.text[0]):null;
const family=type=>{const value=String(type||'').toLowerCase();return /^(tinyint|smallint|integer|int|int32|int64|bigint|long)\b/.test(value)?'integer':value==='date'?'date':value.startsWith('timestamp')?'timestamp':value?'other':null;};
export function metricWindowOrderFamily(definition,order,columns=[]){
 const fields=definition?.fields||definition?.dimensions||[],types=new Map();
 for(const field of Array.isArray(fields)?fields:[]){
  const parts=tokens(field?.expr);let type=null;
  if(parts.length===1){const key=name(parts[0]);type=types.get(key)||family(columns.find(column=>column.alias==='source'&&column.name===key)?.type);}
  else if(parts.length===3&&parts[1].text==='.')type=family(columns.find(column=>column.alias===name(parts[0])&&column.name===name(parts[2]))?.type);
  else if(parts.length===2&&parts[0].text.toUpperCase()==='DATE'&&parts[1].kind==='quoted')type='date';
  else if(parts[0]?.text.toUpperCase()==='DATE_TRUNC'&&parts[1]?.text==='('&&parts[2]?.kind==='quoted'&&parts[3]?.text===','&&parts.at(-1)?.text===')'){const argument=parts.slice(4,-1),key=argument.length===1?name(argument[0]):null,sourceType=argument.length===3&&argument[1]?.text==='.'?family(columns.find(column=>column.alias===name(argument[0])&&column.name===name(argument[2]))?.type):null,inner=types.get(key)||sourceType;type=['date','timestamp'].includes(inner)?'timestamp':null;}
  else if(parts[0]?.text.toUpperCase()==='CAST'&&parts[1]?.text==='('){let depth=0,cast=null;for(let at=1;at<parts.length;at++){if(parts[at].text==='(')depth++;else if(parts[at].text===')'){if(--depth===0){type=at===parts.length-1?cast:null;break;}}else if(depth===1&&parts[at].text.toUpperCase()==='AS')cast=family(parts[at+1]?.text);}}
  types.set(field?.name,type);
 }
 return types.get(order)||null;
}
export function metricWindowDraft(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const simple=/^(current|cumulative|all)$/.exec(String(value.range||'').trim()),range=/^(trailing|leading) ([a-z_][a-z0-9_]*|[0-9]+)(?: (days?|months?|years?))?(?: (inclusive|exclusive))?$/.exec(String(value.range||'').trim()),offset=value.offset===undefined?null:/^([+-]?[0-9]+|[a-z_][a-z0-9_]*)(?: (days?|months?|years?))?$/.exec(String(value.offset).trim());
 if(!simple&&!range||value.offset!==undefined&&!offset)return null;
 return {order:String(value.order||''),type:simple?.[1]||range[1],amount:range?.[2]||'7',unit:range?.[3]?.replace(/s$/,'')||'day',inclusion:range?.[4]||'exclusive',semiadditive:value.semiadditive||'last',offset:offset?.[1]||'',offsetUnit:offset?.[2]?.replace(/s$/,'')||'year',hasRangeUnit:!!range?.[3],hasOffsetUnit:!!offset?.[2]};
}
function integer(definition,value,positive){
 const text=String(value).trim();
 if(/^[+-]?[0-9]+$/.test(text)){const n=BigInt(text);return n>=-1000000n&&n<=1000000n&&(!positive||n>0n);}
 return /^[a-z_][a-z0-9_]{0,127}$/.test(text)&&(Array.isArray(definition?.parameters)?definition.parameters:[]).some(parameter=>parameter.name===text&&['int','integer','bigint'].includes(String(parameter.data_type).toLowerCase()));
}
export function metricWindowValue(definition,draft,columns,original){
 const fields=definition?.fields||definition?.dimensions||[],type=metricWindowOrderFamily(definition,draft.order,columns),dated=['date','timestamp'].includes(type),ranged=['trailing','leading'].includes(draft.type);
 if(!Array.isArray(fields)||!fields.some(field=>field?.name===draft.order)||!metricWindowTypes.includes(draft.type)||!['first','last'].includes(draft.semiadditive))throw Error(t('metricWindow.invalid'));
 if((ranged||draft.type==='cumulative')&&!dated&&type!=='integer')throw Error(t('metricWindow.orderType'));
 if(ranged&&(!integer(definition,draft.amount,true)||dated&&!metricWindowUnits.includes(draft.unit)||!['inclusive','exclusive'].includes(draft.inclusion)))throw Error(t('metricWindow.invalidRange'));
 if(draft.offset.trim()&&(!integer(definition,draft.offset,false)||!dated&&type!=='integer'||dated&&!metricWindowUnits.includes(draft.offsetUnit)))throw Error(t('metricWindow.invalidOffset'));
 const old=metricWindowDraft(original),value={order:draft.order,range:ranged?[draft.type,draft.amount.trim(),...(dated?[draft.unit]:[]),...(draft.inclusion==='inclusive'?['inclusive']:[])].join(' '):draft.type};
 if(old&&old.type===draft.type&&(!ranged||old.amount===draft.amount.trim()&&old.inclusion===draft.inclusion&&old.hasRangeUnit===dated&&(!dated||old.unit===draft.unit)))value.range=original.range;
 if(draft.semiadditive!=='last'||!original||original.semiadditive!==undefined)value.semiadditive=draft.semiadditive;
 if(draft.offset.trim()){const offset=draft.offset.trim()+(dated?' '+draft.offsetUnit:'');value.offset=old&&old.offset===draft.offset.trim()&&old.hasOffsetUnit===dated&&(!dated||old.offsetUnit===draft.offsetUnit)?original.offset:offset;}
 return value;
}
