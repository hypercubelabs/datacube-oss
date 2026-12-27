import {Refusal} from '@datacube/contracts-ts';

export interface SearchSelectionRequest {
 owners?:string|string[];
 certifications?:string|string[];
 domains?:string|string[];
 locations?:string|string[];
 tagAny?:string|string[];
}
export interface SearchTagMatch {key:string;value?:string}
export interface SearchSelections {
 owners:string[];
 certifications:Array<'certified'|'deprecated'>;
 domains:string[];
 locations:string[];
 tagAny:SearchTagMatch[];
}
const invalid=(field:string):never=>{throw new Refusal(400,'invalid_schema',[{field,reason:'invalid'}]);};
function group(value:unknown,field:string,max:number,maxLength:number,check:(value:string)=>boolean,normalize=(value:string)=>value):string[]{
 if(value===undefined)return [];
 const values=Array.isArray(value)?value:[value];
 if(!values.length||values.length>max||values.some(v=>typeof v!=='string'||!v.length||v.length>maxLength||v.includes('\u0000')))return invalid(field);
 const normalized=(values as string[]).map(normalize);
 if(normalized.some(v=>!v||!check(v)))return invalid(field);
 return [...new Set(normalized)].sort();
}
// Split the key and value at the first unescaped colon. Escape literal colons and backslashes.
// Keep the legacy tag parameter unchanged.
function tagMatch(text:string):SearchTagMatch{
 let key='',value:string|undefined;
 for(let at=0;at<text.length;at++){
  let char=text[at]!;
  if(char==='\\'){char=text[++at]!;if(char!==':'&&char!=='\\')return invalid('tagAny');}
  else if(char===':'&&value===undefined){value='';continue;}
  if(value===undefined)key+=char;else value+=char;
 }
 if(!key||key.trim()!==key||key.length>256||value!==undefined&&value.length>256)return invalid('tagAny');
 return {key,...(value!==undefined?{value}:{})};
}
export function searchSelections(request:SearchSelectionRequest,subjectId:string):SearchSelections{
 const ownerValues=group(request.owners,'owners',20,128,v=>/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v));
 const owners=[...new Set(ownerValues.map(v=>v==='me'?subjectId:v))].sort();
 const certifications=group(request.certifications,'certifications',20,20,v=>['certified','deprecated'].includes(v)) as SearchSelections['certifications'];
 const domains=group(request.domains,'domains',20,256,()=>true,v=>v.trim());
 const locations=group(request.locations,'locations',20,241,v=>/^[A-Za-z_][A-Za-z0-9_]{0,119}(?:\.[A-Za-z_][A-Za-z0-9_]{0,119})?$/.test(v));
 // Escapes can duplicate each character; the decoded limit continues 256+256.
 const raw=group(request.tagAny,'tagAny',50,1025,()=>true).map(tagMatch);
 const tagAny=[...new Map(raw.map(tag=>[JSON.stringify([tag.key,tag.value??null]),tag])).entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,tag])=>tag);
 return {owners,certifications,domains,locations,tagAny};
}
