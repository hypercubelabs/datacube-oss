import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { Refusal } from '@datacube/contracts-ts';
export interface ArchiveFile { name:string; content:Buffer }
export const archiveLimit=10*1024*1024, archiveEntries=1000;
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'file',reason:'invalid'}]);
const table=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
const crc32=(b:Buffer)=>{let c=0xffffffff;for(const n of b)c=table[(c^n)&255]!^(c>>>8);return (c^0xffffffff)>>>0;};
export function archivePath(name:string):string {
  if(!name || name.length>2048 || name.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(name) || name.split('/').some(p=>!p||p==='.'||p==='..'))throw invalid();
  return name;
}
/** Standard ZIP, no ZIP64, encryption or symbolic links. No path is extracted from the disk. */
export function zip(files:ArchiveFile[]):Buffer {
  if(files.length>archiveEntries || files.reduce((n,f)=>n+f.content.length,0)>archiveLimit)throw new Refusal(429,'quota_exceeded');
  const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const f of files){const name=Buffer.from(archivePath(f.name)),data=deflateRawSync(f.content),crc=crc32(f.content);
    const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(0x800,6);h.writeUInt16LE(8,8);h.writeUInt32LE(crc,14);h.writeUInt32LE(data.length,18);h.writeUInt32LE(f.content.length,22);h.writeUInt16LE(name.length,26);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x800,8);c.writeUInt16LE(8,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(f.content.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
    local.push(h,name,data);central.push(c,name);offset+=h.length+name.length+data.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}
export function unzip(buffer:Buffer):ArchiveFile[] {
  try {
    if(buffer.length>archiveLimit||buffer.length<22)throw invalid();
    let end=-1;for(let n=buffer.length-22;n>=Math.max(0,buffer.length-65557);n--)if(buffer.readUInt32LE(n)===0x06054b50){end=n;break;}
    if(end<0 || buffer.readUInt16LE(end+4)||buffer.readUInt16LE(end+6)||end+22+buffer.readUInt16LE(end+20)!==buffer.length)throw invalid();
    const count=buffer.readUInt16LE(end+10),size=buffer.readUInt32LE(end+12);let pos=buffer.readUInt32LE(end+16),total=0;
    if(count>archiveEntries||count!==buffer.readUInt16LE(end+8)||pos+size!==end)throw invalid();
    const files:ArchiveFile[]=[],seen=new Set<string>();
    for(let n=0;n<count;n++){
      if(pos+46>end||buffer.readUInt32LE(pos)!==0x02014b50)throw invalid();
      const flags=buffer.readUInt16LE(pos+8),method=buffer.readUInt16LE(pos+10),crc=buffer.readUInt32LE(pos+16),compressed=buffer.readUInt32LE(pos+20),length=buffer.readUInt32LE(pos+24),nl=buffer.readUInt16LE(pos+28),extra=buffer.readUInt16LE(pos+30),comment=buffer.readUInt16LE(pos+32),start=buffer.readUInt32LE(pos+42);
      if(flags&1 || ![0,8].includes(method) || buffer.readUInt16LE(pos+34)!==0 || (buffer.readUInt32LE(pos+38)>>>16&0xf000)===0xa000)throw invalid();
      if(pos+46+nl+extra+comment>end||start+30>buffer.length)throw invalid();
      const name=buffer.subarray(pos+46,pos+46+nl).toString('utf8');pos+=46+nl+extra+comment;
      const path=archivePath(name.endsWith('/')?name.slice(0,-1):name);if(seen.has(path))throw invalid();seen.add(path);
      if(buffer.readUInt32LE(start)!==0x04034b50||buffer.readUInt16LE(start+8)!==method)throw invalid();
      const ln=buffer.readUInt16LE(start+26),le=buffer.readUInt16LE(start+28),dataStart=start+30+ln+le;
      if(buffer.subarray(start+30,start+30+ln).toString('utf8')!==name||dataStart+compressed>end)throw invalid();
      total+=length;if(total>archiveLimit)throw invalid();
      const raw=buffer.subarray(dataStart,dataStart+compressed),content=method===0?Buffer.from(raw):inflateRawSync(raw,{maxOutputLength:Math.max(1,length)});
      if(content.length!==length||crc32(content)!==crc)throw invalid();
      if(!name.endsWith('/'))files.push({name:path,content});
    }
    if(pos!==end)throw invalid();return files;
  }catch(e){if(e instanceof Refusal)throw e;throw invalid();}
}
