import {phrase} from '../core/i18n.js';
import {executeSQL} from './sql.js';

// Preview adapters return the same output states without starting remote compute.
export async function executeCell(content,{language='Python',name,signal,variables=new Map(),resourceId,warehouseId}={}){
 if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
 if(language.toLowerCase()==='sql')return {kind:'table',rows:await executeSQL(content,{name,signal,resourceId,warehouseId,source:'Notebook'})};
 if(language.toLowerCase()==='markdown')return {kind:'markdown',text:content};
 if(!content.trim())return {kind:'text',text:''};
 const output=[];
 const literal=value=>{
   const text=value.trim();
   if(variables.has(text))return variables.get(text);
   if(/^[-+]?\d+(?:\.\d+)?$/.test(text))return Number(text);
   if(/^"(?:[^"\\]|\\.)*"$/.test(text))return JSON.parse(text);
   if(/^'(?:[^'\\]|\\.)*'$/.test(text))return text.slice(1,-1).replace(/\\n/g,'\n').replace(/\\'/g,"'");
   throw new Error(phrase('This cell needs a connected runtime. Datacube supports literal assignments and print statements.'));
 };
 for(const line of content.split('\n')){
   const text=line.trim();if(!text||text.startsWith('#')||text.startsWith('//'))continue;
   const assignment=text.match(/^(?:val\s+|var\s+)?([A-Za-z_]\w*)\s*=\s*(.+?);?$/);
   const print=text.match(/^(?:print|println)\((.*)\);?$/);
   if(assignment)variables.set(assignment[1],literal(assignment[2]));
   else if(print)output.push(String(literal(print[1])));
   else output.push(String(literal(text.replace(/;$/,''))));
 }
 if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
 return {kind:'text',text:output.join('\n')};
}
