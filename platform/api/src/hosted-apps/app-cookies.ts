// Only state of the App process at its origin. The dc_* session ends in the API and is never routed.
const namePattern=/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
const valuePattern=/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{0,3800}$/;
function pair(text:string){
 const at=text.indexOf('='),name=text.slice(0,at),value=text.slice(at+1);
 return at>0&&namePattern.test(name)&&!/^dc_/i.test(name)&&valuePattern.test(value)?{name,value}:null;
}
export function appRequestCookies(cookie:string|undefined){
 if(!cookie||cookie.length>8192)return undefined;
 const values=new Map<string,string>(),duplicates=new Set<string>();
 for(const entry of cookie.split(';').slice(0,64)){
  const item=pair(entry.trim());if(!item)continue;
  if(values.has(item.name)){duplicates.add(item.name);continue;}
  values.set(item.name,item.value);
 }
 const result=[...values].filter(([name])=>!duplicates.has(name)).map(([name,value])=>name+'='+value).join('; ');
 return result||undefined;
}
export function appResponseCookies(input:string[]|undefined){
 const output:string[]=[];let size=0;
 for(const raw of input?.slice(0,32)??[]){
  if(raw.length>4096||/[\x00-\x1f\x7f]/.test(raw))continue;
  const [first,...rest]=raw.split(';'),item=pair(first!.trim());if(!item)continue;
  const attrs=new Map<string,string>();let invalid=false;
  for(const part of rest){
   const value=part.trim(),at=value.indexOf('='),name=(at<0?value:value.slice(0,at)).toLowerCase(),text=at<0?'':value.slice(at+1);
   if(attrs.has(name)||name==='domain'||!['path','httponly','secure','samesite','max-age','expires'].includes(name)){invalid=true;break;}
   if(name==='path'&&text!=='/'||name==='samesite'&&!/^(Lax|Strict)$/i.test(text)||name==='max-age'&&!/^-?[0-9]{1,10}$/.test(text)||name==='expires'&&!Number.isFinite(Date.parse(text))||['httponly','secure'].includes(name)&&text!==''){invalid=true;break;}
   attrs.set(name,text);
  }
  if(invalid||/^__(Host|Secure)-/.test(item.name)&&!attrs.has('secure'))continue;
  const parts=[item.name+'='+item.value,'Path=/','SameSite='+(attrs.get('samesite')?.toLowerCase()==='strict'?'Strict':'Lax')];
  if(attrs.has('secure'))parts.push('Secure');if(attrs.has('httponly'))parts.push('HttpOnly');
  if(attrs.has('max-age'))parts.push('Max-Age='+attrs.get('max-age'));if(attrs.has('expires'))parts.push('Expires='+attrs.get('expires'));
  const result=parts.join('; ');size+=result.length;if(size>8192)break;output.push(result);
 }
 return output;
}
