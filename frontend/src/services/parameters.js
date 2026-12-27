import {phrase} from '../core/i18n.js';
export function bindParameters(text,parameters){
 const values=new Map(parameters.map(p=>[p.name,p]));
 // Preserve quoted SQL, identifiers and comments; expand only parameter tokens.
 const tokens=/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\r\n]*|\/\*[\s\S]*?\*\/|\{\{\s*([A-Za-z_]\w*)\s*\}\}|(?<!:):([A-Za-z_]\w*)\b/g;
 return text.replace(tokens,(token,templateName,colonName)=>{
   const name=templateName||colonName;if(!name||!values.has(name))return token;
   const parameter=values.get(name);
   if(parameter.type==='Number'){
     const number=Number(parameter.value);if(parameter.value===''||!Number.isFinite(number))throw new Error(phrase('Enter a number for parameter ')+name);
     return String(number);
   }
   return "'"+String(parameter.value??'').replace(/'/g,"''")+"'";
 });
}
