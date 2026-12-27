import {phrase} from '../core/i18n.js';
const keywords=new Set('SELECT FROM WHERE GROUP BY ORDER HAVING LIMIT OFFSET JOIN LEFT RIGHT FULL INNER OUTER CROSS ON AS WITH UNION ALL INSERT INTO UPDATE DELETE VALUES SET CREATE TABLE DROP ALTER DISTINCT AND OR NOT NULL IS LIKE ESCAPE EXISTS CASE WHEN THEN ELSE END IN BETWEEN ASC DESC FETCH FIRST ROWS ONLY'.split(' '));
const clauses=new Set(['SELECT','FROM','WHERE','GROUP','ORDER','HAVING','LIMIT','OFFSET','JOIN','LEFT','RIGHT','FULL','INNER','OUTER','CROSS','UNION','INSERT','UPDATE','DELETE','VALUES','SET','WITH']);
const fail=()=>{throw new Error(phrase('SQL formatting is unavailable for this local draft.'));};
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
function options(p){
 if(!plain(p))fail();const n=(v)=>Number.isInteger(v)&&v>=0&&v<=10000;
 const out={width:p.sqlPrintWidth,indent:p.sqlIndentationWidth,style:p.sqlIndentStyle,clauses:p.sqlLineBreaksClauses,statements:p.sqlLineBreaksStatements,comma:p.sqlCommaPosition,keyword:p.sqlKeywordCase,func:p.sqlFunctionCase,boolean:p.sqlExpandBooleanExpressions,case:p.sqlExpandCaseStatements,in:p.sqlExpandInStatements,between:p.sqlExpandBetweenConditions,join:p.sqlBreakJoinConditions};
 if(![out.width,out.indent,out.clauses,out.statements].every(n)||!['Spaces','Tabs'].includes(out.style)||!['Beginning','End'].includes(out.comma)||!['Lowercase','Uppercase','None'].includes(out.keyword)||!['Lowercase','Uppercase','None'].includes(out.func)||![out.boolean,out.case,out.in,out.between,out.join].every(v=>typeof v==='boolean'))fail();
 return {...out,width:Math.max(20,Math.min(400,out.width||100)),indent:Math.min(16,out.indent),clauses:Math.min(3,out.clauses),statements:Math.min(3,out.statements)};
}
function lex(source,{backslashEscapes=true}={}){
 if(typeof source!=='string'||source.length>200000)fail();const r=[];let i=0,depth=0,add=(kind,start)=>r.push({kind,start,end:i,text:source.slice(start,i)});
 while(i<source.length){const start=i,ch=source[i],next=source[i+1];
  if(/\s/.test(ch)){while(/\s/.test(source[i]||''))i++;add('space',start);continue;}
  if(ch==='-'&&next==='-'){i+=2;while(i<source.length&&source[i]!=='\n')i++;add('comment',start);continue;}
  if(ch==='/'&&next==='*'){let nested=1;i+=2;while(i<source.length&&nested){if(source[i]==='/'&&source[i+1]==='*'){nested++;i+=2;}else if(source[i]==='*'&&source[i+1]==='/'){nested--;i+=2;}else i++;}if(nested)fail();add('comment',start);continue;}
  if(ch==='\''||ch==='"'||ch==='`'){const quote=ch;let closed=false;i++;while(i<source.length){if(source[i]===quote){if(source[i+1]===quote){i+=2;continue;}i++;closed=true;break;}if(source[i]==='\\'&&quote!=='`'&&backslashEscapes){i+=2;continue;}i++;}if(!closed)fail();add('quoted',start);continue;}
  if(ch==='$'){const tag=source.slice(i).match(/^(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/)?.[0];if(tag){const end=source.indexOf(tag,i+tag.length);if(end<0)fail();i=end+tag.length;add('quoted',start);continue;}}
  if(ch==='$'&&/^\$\d/.test(source.slice(i))){i++;while(/\d/.test(source[i]||''))i++;add('parameter',start);continue;}
  if(/[rRxXbBeE]/.test(ch)&&['\'', '"'].includes(next)){const quote=next;let closed=false;i+=2;while(i<source.length){if(source[i]===quote){if(source[i+1]===quote){i+=2;continue;}i++;closed=true;break;}if(source[i]==='\\'){i+=2;continue;}i++;}if(!closed)fail();add('quoted',start);continue;}
  if(ch==='{'&&next==='{'){const end=source.indexOf('}}',i+2);if(end<0)fail();i=end+2;add('opaque',start);continue;}
  if(ch==='$'&&next==='{'){const end=source.indexOf('}',i+2);if(end<0)fail();i=end+1;add('opaque',start);continue;}
  if(ch===':'&&/[\p{L}_]/u.test(next||'')){i+=2;while(/[\p{L}\p{N}_$]/u.test(source[i]||''))i++;add('parameter',start);continue;}
  if(/[\p{L}_]/u.test(ch)){i++;while(/[\p{L}\p{N}_$]/u.test(source[i]||''))i++;add('word',start);continue;}
  if(ch==='.'&&/[0-9]/.test(next||'')){i+=2;while(/[0-9_]/.test(source[i]||''))i++;if(/[eE]/.test(source[i]||'')){i++;if(/[+-]/.test(source[i]||''))i++;const exponent=i;while(/[0-9_]/.test(source[i]||''))i++;if(exponent===i)fail();}const suffix=source.slice(i).match(/^(BD|[DLF])/i)?.[0];if(suffix)i+=suffix.length;if(/[\p{L}_]/u.test(source[i]||''))fail();add('number',start);continue;}
  if(/[0-9]/.test(ch)){if(ch==='0'&&/[xXbBoO]/.test(next||'')){i+=2;const radix=next.toLowerCase();const chars=radix==='x'?'[0-9a-fA-F_]' :radix==='b'?'[01_]' :'[0-7_]';const re=new RegExp(chars);while(re.test(source[i]||''))i++;if(i===start+2)fail();if(/[\p{L}_]/u.test(source[i]||''))fail();}else{i++;while(/[0-9_]/.test(source[i]||''))i++;if(source[i]==='.'){i++;while(/[0-9_]/.test(source[i]||''))i++;}if(/[eE]/.test(source[i]||'')){i++;if(/[+-]/.test(source[i]||''))i++;const exponent=i;while(/[0-9_]/.test(source[i]||''))i++;if(exponent===i)fail();}const suffix=source.slice(i).match(/^(BD|[DLF])/i)?.[0];if(suffix)i+=suffix.length;if(/[\p{L}_]/u.test(source[i]||''))fail();}add('number',start);continue;}
  const operator=['<=>','->>','>=','<=','!=','<>','||','::','=>','->','<<','>>','**'].find(value=>source.startsWith(value,i));if(operator){i+=operator.length;add('symbol',start);continue;}
  if(!'(),;.=<>!+-*/%|:?[]'.includes(ch))fail();
  if(ch==='('){depth++;if(depth>64)fail();}if(ch===')'&&--depth<0)fail();i++;add('symbol',start);
 }if(depth!==0)fail();return r;
}
const casing=(text,mode)=>mode==='Lowercase'?text.toLowerCase():mode==='Uppercase'?text.toUpperCase():text;
function render(tokens,o){
 let text='',column=0,joinDepth=-1,indent=0,paren=0,pendingIn=false,caseDepth=0;const betweenAt=[],inStack=[],joinFrames=[],caseStack=[],map=[],unit=()=>o.style==='Tabs'?'\t':' '.repeat(o.indent);
 const nextSignificant=Array(tokens.length);let nextToken;for(let i=tokens.length-1;i>=0;i--){nextSignificant[i]=nextToken;if(tokens[i].kind!=='space'&&tokens[i].kind!=='comment')nextToken=tokens[i];}
 const reserve=count=>{if(text.length+count>1048576)fail();};const limit=()=>{if(text.length>1048576)fail();};const nl=(count=1,preserve=false)=>{const lines=Math.max(1,count);if(!preserve)text=text.replace(/[ \t]+$/,'');reserve(lines);text+='\n'.repeat(lines);column=0;limit();};const gap=()=>{if(text&&!/[\s(]$/.test(text)){reserve(1);text+=' ';column++;limit();}};
 const put=(t,value=t.text)=>{if(column&&column+value.length>o.width&&t.kind!=='comment'){nl();text+=unit().repeat(indent);column+=unit().repeat(indent).length;limit();}const at=text.length;text+=value;column+=value.length;limit();map.push({inputStart:t.start,inputEnd:t.end,outputStart:at,outputEnd:text.length});};
 for(let i=0;i<tokens.length;i++){const t=tokens[i];if(t.kind==='space')continue;const upper=t.kind==='word'?t.text.toUpperCase():'',next=nextSignificant[i];
  if(t.kind==='comment'){gap();put(t);nl(1,true);continue;}
  if(t.kind==='word'&&clauses.has(upper)){if(text){nl(1+o.clauses);joinDepth=['JOIN','LEFT','RIGHT','FULL','INNER','OUTER','CROSS'].includes(upper)?paren:-1;}put(t,casing(t.text,o.keyword));gap();continue;}
  if(t.kind==='word'&&['AND','OR'].includes(upper)){const isBetween=betweenAt[paren]===true&&upper==='AND';if(isBetween)betweenAt[paren]=false;if(isBetween?o.between:(o.boolean||joinDepth===paren&&o.join)){nl();text+=unit().repeat(indent);column+=unit().repeat(indent).length;}else gap();put(t,casing(t.text,o.keyword));gap();continue;}
  if(t.kind==='word'&&upper==='BETWEEN'){betweenAt[paren]=true;gap();put(t,casing(t.text,o.keyword));if(o.between){nl();text+=unit().repeat(indent);column+=unit().repeat(indent).length;}else gap();continue;}
  if(t.kind==='word'&&upper==='CASE'){if(++caseDepth>64)fail();if(o.case){gap();put(t,casing(t.text,o.keyword));caseStack.push(paren);indent++;nl();const padding=unit().repeat(indent);reserve(padding.length);text+=padding;column+=padding.length;continue;}}
  if(t.kind==='word'&&upper==='END'){caseDepth=Math.max(0,caseDepth-1);if(o.case&&caseStack.at(-1)===paren){caseStack.pop();indent=Math.max(0,indent-1);nl();const padding=unit().repeat(indent);reserve(padding.length);text+=padding;column+=padding.length;put(t,casing(t.text,o.keyword));gap();continue;}}
  if(t.kind==='word'&&['WHEN','THEN','ELSE'].includes(upper)&&o.case){nl();const padding=unit().repeat(indent);reserve(padding.length);text+=padding;column+=padding.length;put(t,casing(t.text,o.keyword));gap();continue;}
  if(t.kind==='word'&&upper==='IN'){gap();put(t,casing(t.text,o.keyword));gap();pendingIn=true;continue;}
  const inList=inStack.at(-1)===true;
  if(t.text===','){text=text.replace(/(?<=\S)[ ]$/,'');if(o.comma==='Beginning'){nl();text+=unit().repeat(indent+(inList?1:0));column+=unit().repeat(indent+(inList?1:0)).length;put(t);gap();}else{put(t);if(inList&&o.in){nl();text+=unit().repeat(indent+1);column+=unit().repeat(indent+1).length;}else gap();}continue;}
  if(t.text==='('){const isIn=pendingIn;inStack.push(isIn);joinFrames.push(joinDepth);pendingIn=false;paren++;put(t);if(isIn&&o.in){indent++;nl();text+=unit().repeat(indent);column+=unit().repeat(indent).length;limit();}continue;}
  if(t.text===')'){text=text.replace(/(?<=\S)[ ]$/,'');const wasIn=inStack.pop()===true;if(wasIn&&o.in){indent=Math.max(0,indent-1);nl();text+=unit().repeat(indent);column+=unit().repeat(indent).length;}put(t);paren=Math.max(0,paren-1);joinDepth=joinFrames.pop()??-1;betweenAt.length=paren+1;continue;}
  if(t.text===';'){put(t);betweenAt.length=0;joinDepth=-1;pendingIn=false;if(next)nl(1+o.statements);continue;}
  if(t.text==='.'||t.text==='::'){text=text.replace(/(?<=\S)[ ]$/,'');put(t);continue;}
  if(t.kind==='symbol'&&/^[=<>!+*/%|-]$/.test(t.text)){gap();put(t);gap();continue;}
  if(text&&!/[\s(.]$/.test(text)&&t.text!==')')gap();const fn=t.kind==='word'&&next?.text==='('&&!keywords.has(upper);put(t,t.kind==='word'&&keywords.has(upper)?casing(t.text,o.keyword):fn?casing(t.text,o.func):t.text);if(!fn&&['word','number','quoted','parameter'].includes(t.kind))gap();
 }const last=[...tokens].reverse().find(token=>token.kind!=='space');return {text:last?.kind==='comment'?text:text.replace(/[ \t]+$/,''),map};
}
export function mapSqlOffset(result,offset){if(!result||!Array.isArray(result.map)||!Number.isInteger(offset)||offset<0)return 0;const hit=result.map.find(x=>offset>=x.inputStart&&offset<=x.inputEnd);if(hit)return hit.outputStart+Math.min(Math.max(0,offset-hit.inputStart),hit.outputEnd-hit.outputStart);return result.map.find(x=>x.inputStart>offset)?.outputStart??result.text.length;}
export const sqlFormatter={format(source,preferences){return render(lex(source),options(preferences));}};

// Scanner shared with express editors; does not rewrite SQL.
export const sqlTokens=(source,options)=>lex(source,options);
