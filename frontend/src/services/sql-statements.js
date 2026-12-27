// Local execution boundaries; quoted semicolons and comments never split a statement.
import {phrase} from '../core/i18n.js';
export function sqlStatements(source){
 if(typeof source!=='string')throw new Error(phrase('Enter a SQL query.'));
 const statements=[];let quote=null,comment=null,text='',start=0;
 const push=end=>{if(text.trim())statements.push({text:text.trim(),start,end});text='';start=end+1;};
 for(let i=0;i<source.length;i++){
  const c=source[i],next=source[i+1];
  if(comment==='line'){if(c==='\n'){comment=null;text+='\n';}continue;}
  if(comment==='block'){if(c==='*'&&next==='/'){comment=null;text+=' ';i++;}continue;}
  if(quote){text+=c;if(c==='\\'&&next!==undefined){text+=next;i++;}else if(c===quote){if(next===quote){text+=next;i++;}else quote=null;}continue;}
  if(c==='-'&&next==='-'){comment='line';i++;continue;}
  if(c==='/'&&next==='*'){comment='block';i++;continue;}
  if(['\'','"','`'].includes(c)){quote=c;text+=c;continue;}
  if(c===';'){push(i);continue;}text+=c;
 }
 if(quote||comment==='block')throw new Error(phrase('Close the SQL quote or comment before running.'));
 push(source.length);return statements;
}
