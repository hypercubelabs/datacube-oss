// Private CLI transport: name\0value\0 pairs in a file from the secret folder.
// The file is the complete photograph of the process/.env options, including when empty.
import {readFileSync} from 'node:fs';

const invalid=()=>new Error('Protected file from invalid or unreadable platform configuration.');
export function platformEnvironment(env:NodeJS.ProcessEnv,read:(path:string)=>Uint8Array=readFileSync):Record<string,string|undefined>{
 const path=env.DATACUBE_PLATFORM_SECRET_ENV_FILE;
 if(!path)return env;
 let text:string;
 try{const bytes=read(path);if(bytes.byteLength>1048576)throw invalid();text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw invalid();}
 if(text&&!text.endsWith('\0'))throw invalid();
 const parts=text?text.slice(0,-1).split('\0'):[];
 if(parts.length%2||parts.length>512)throw invalid();
 const result:Record<string,string>=Object.create(null);
 for(let index=0;index<parts.length;index+=2){const name=parts[index]!,value=parts[index+1]!;
  if(!/^DATACUBE_PLATFORM_[A-Z0-9_]+$/.test(name)||name==='DATACUBE_PLATFORM_SECRET_ENV_FILE'||Object.hasOwn(result,name)||value.length>65536)throw invalid();
  result[name]=value;
 }
 return result;
}
