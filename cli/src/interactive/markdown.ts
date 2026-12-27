import {createElement as h} from 'react';
import type {ReactNode} from 'react';
import {Box,Text} from 'ink';
import {stripVTControlCharacters} from 'node:util';

/** Only text and Ink styles: never HTML, ANSI/OSC from the server or code/links execution. */
export const terminalText=(text:string):string=>stripVTControlCharacters(text).replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,'');
const inlinePattern=/(`[^`]+`|\*\*[^*]+\*\*|(?<!\w)__[^_]+__(?!\w)|\*[^*]+\*|(?<!\w)_[^_]+_(?!\w)|!?\[[^\[\]]+\]\([^\s()[\]]+\))/g;
function inline(text:string):ReactNode[]{
 const nodes:ReactNode[]=[];let start=0;
 for(const match of text.matchAll(inlinePattern)){
  if(match.index!>start)nodes.push(text.slice(start,match.index));const token=match[0],key=match.index;
  if(token.startsWith('`'))nodes.push(h(Text,{key,color:'cyan'},token.slice(1,-1)));
  else if(token.startsWith('**')||token.startsWith('__'))nodes.push(h(Text,{key,bold:true},token.slice(2,-2)));
  else if(token.startsWith('*')||token.startsWith('_'))nodes.push(h(Text,{key,italic:true},token.slice(1,-1)));
  else{const link=/^!?\[([^\]]+)\]\(([^)]+)\)$/.exec(token)!;nodes.push(h(Text,{key,underline:true},link[1]),` (${link[2]})`);}
  start=match.index!+token.length;
 }
 if(start<text.length)nodes.push(text.slice(start));return nodes;
}
const plain=(text:string)=>text.replace(/`([^`]+)`|\*\*([^*]+)\*\*|(?<!\w)__([^_]+)__(?!\w)|\*([^*]+)\*|(?<!\w)_([^_]+)_(?!\w)/g,(_m,...groups:unknown[])=>String(groups.slice(0,5).find(x=>typeof x==='string')??''));
const keywords=new Set('select from where join on as and or group by order limit count sum null true false insert update delete with return const let function async await import export if else for while def class in print'.split(' '));
function codeLine(line:string):ReactNode[]{
 const parts:ReactNode[]=[];let index=0,plainStart=0;
 const token=(end:number,color:'gray'|'green'|'yellow'|'cyan',bold=false)=>{if(index>plainStart)parts.push(line.slice(plainStart,index));parts.push(h(Text,{key:index,color,bold},line.slice(index,end)));index=end;plainStart=end;};
 while(index<line.length){
  const c=line[index]!;
  if(line.startsWith('--',index)||line.startsWith('//',index)||c==='#'){token(line.length,'gray');break;}
  if(c==='"'||c==="'"){
   let end=index+1;while(end<line.length){if(line[end]==='\\'){end=Math.min(line.length,end+2);continue;}if(line[end++]===c)break;}
   token(end,'green');continue;
  }
  if(/[A-Za-z_]/.test(c)){
   let end=index+1;while(end<line.length&&/[A-Za-z0-9_]/.test(line[end]!))end++;
   if(keywords.has(line.slice(index,end).toLowerCase()))token(end,'cyan',true);else index=end;continue;
  }
  if(/[0-9]/.test(c)){let end=index+1;while(end<line.length&&/[0-9.]/.test(line[end]!))end++;token(end,'yellow');continue;}
  index++;
 }
 if(plainStart<line.length)parts.push(line.slice(plainStart));if(!parts.length)parts.push(' ');return parts;
}
export function CodeBlock({source,language,width}:{source:string;language?:string;width?:number}):ReactNode{
 const text=terminalText(source),rows=text.split('\n');
 return h(Box,{flexDirection:'column',borderStyle:'round',borderColor:'gray',paddingX:1,...(width?{width}:{})},
  language?h(Text,{dimColor:true},terminalText(language).slice(0,40)):null,
  ...rows.map((line,index)=>h(Text,{key:index},...codeLine(line))));
}
function cells(line:string):string[]{
 const text=line.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'');
 return text.split(/(?<!\\)\|/).map(x=>x.trim().replace(/\\\|/g,'|'));
}
function table(headers:string[],rows:string[][],width:number,key:number):ReactNode{
 const columns=headers.length;
 const available=Math.max(1,Math.floor((width-(columns-1)*3)/columns));
 if(width<columns*12||headers.some((head,c)=>plain(head).length>available||rows.some(row=>plain(row[c]??'').length>available)))return h(Box,{key,flexDirection:'column'},...(rows.length?rows.flatMap((row,r)=>[h(Text,{key:`row${r}`,dimColor:true},`Row ${r+1}`),...headers.map((label,c)=>h(Text,{key:`${r}:${c}`},h(Text,{bold:true},`${plain(label)}: `),...inline(row[c]??'')))]):headers.map((label,c)=>h(Text,{key:c,bold:true},plain(label)))));
 const widths=headers.map((head,c)=>Math.min(available,Math.max(1,plain(head).length,...rows.map(r=>plain(r[c]??'').length))));
 const render=(row:string[],header=false,index=0)=>h(Text,{key:header?'head':index,bold:header},...headers.flatMap((_label,c)=>{
  const value=plain(row[c]??''),max=widths[c]!;
  return [h(Text,{key:c},value.padEnd(max)),c<columns-1?' │ ':''];
 }));
 return h(Box,{key,flexDirection:'column'},render(headers,true),h(Text,{dimColor:true},widths.map(n=>'─'.repeat(n)).join('─┼─')),...rows.map((row,index)=>render(row,false,index)));
}

/** Usual response blocks: titles, listas/citations, inline, tables and code fences. HTML is literal. */
export function Markdown({source,width=72}:{source:string;width?:number}):ReactNode{
 const lines=terminalText(source).replace(/\r\n?/g,'\n').split('\n'),nodes:ReactNode[]=[];
 for(let index=0;index<lines.length;index++){
  const line=lines[index]!,fence=/^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if(fence){const body:string[]=[],marker=fence[1]!,close=new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`);while(index+1<lines.length&&!close.test(lines[index+1]!))body.push(lines[++index]!);if(index+1<lines.length)index++;nodes.push(h(CodeBlock,{key:index,source:body.join('\n'),language:fence[2]!.trim(),width}));continue;}
  const divider=index+1<lines.length?cells(lines[index+1]!):[];
  if(line.includes('|')&&divider.length>1&&divider.every(cell=>/^:?-{3,}:?$/.test(cell))){
   const headers=cells(line),rows:string[][]=[];index++;while(index+1<lines.length&&lines[index+1]!.trim()&&lines[index+1]!.includes('|'))rows.push(cells(lines[++index]!));nodes.push(table(headers,rows,Math.max(16,width),index));continue;
  }
  const heading=/^ {0,3}#{1,6}[ \t]+(.*)$/.exec(line),list=/^(\s*)(?:[-+*]|\d+[.)])\s+(.*)$/.exec(line),quote=/^\s*>\s?(.*)$/.exec(line);
  if(/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)){nodes.push(h(Text,{key:index,dimColor:true},'─'.repeat(Math.min(60,width))));continue;}
  nodes.push(h(Text,{key:index,bold:Boolean(heading),dimColor:Boolean(quote)},...inline(heading?.[1]??(list?`${list[1]}• ${list[2]}`:quote?`│ ${quote[1]}`:line||' '))));
 }
 return h(Box,{flexDirection:'column',flexShrink:1,width:Math.max(1,width)},...nodes);
}
