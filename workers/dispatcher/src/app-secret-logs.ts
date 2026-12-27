// Bytes are examined before dividing lines, truncating or persisting.
// Each stream only preserves the suffix that can complete a pattern.
const MAX_LINE=4000;
const marker=Buffer.from('[REDACTED]');
interface Pattern{bytes:Buffer;failure:Int32Array}
type Emit=(line:string)=>void;

function pattern(bytes:Buffer):Pattern{
 const failure=new Int32Array(bytes.length);
 for(let at=1,matched=0;at<bytes.length;at++){
  while(matched&&bytes[at]!==bytes[matched])matched=failure[matched-1]!;
  if(bytes[at]===bytes[matched])matched++;
  failure[at]=matched;
 }
 return {bytes,failure};
}

function stream(patterns:readonly Pattern[],replacement:Buffer,emit:Emit){
 let tail=Buffer.alloc(0),tailMask=new Uint8Array(0),line=Buffer.alloc(0),maskedBefore=false,closed=false;
 function flushLine(){
  // Escape controls saves byte separation, including ANSI sequences.
  const text=line.toString('utf8').replace(/[\x00-\x1f\x7f]/g,c=>'\\x'+c.charCodeAt(0).toString(16).padStart(2,'0'));
  const bytes=Buffer.from(text,'utf8');
  const safe=patterns.some(p=>bytes.includes(p.bytes))?replacement.toString('utf8'):text;
  bytes.fill(0);line.fill(0);line=Buffer.alloc(0);
  emit(safe.slice(0,MAX_LINE));
 }
 function write(bytes:Buffer){
  let start=0;
  while(start<bytes.length){
   const newline=bytes.indexOf(10,start),end=newline<0?bytes.length:newline;
   const part=bytes.subarray(start,Math.min(end,start+MAX_LINE-line.length));
   if(part.length){const next=Buffer.concat([line,part]);line.fill(0);line=next;}
   if(newline>=0)flushLine();
   start=end+(newline>=0?1:0);
  }
 }
 function append(chunk:Buffer){
  if(closed||!chunk.length)return;
  const data=Buffer.concat([tail,chunk]);
  try{
   const mask=new Uint8Array(data.length),edges=new Int32Array(data.length+1);
   mask.set(tailMask);
   let hold=0;
   for(const {bytes,failure} of patterns){
    let matched=0;
    for(let at=0;at<data.length;at++){
     while(matched&&data[at]!==bytes[matched])matched=failure[matched-1]!;
     if(data[at]===bytes[matched])matched++;
     if(matched===bytes.length){
      edges[at-matched+1]!++;edges[at+1]!--;
      matched=failure[matched-1]!;
     }
    }
    hold=Math.max(hold,matched);
   }
   for(let at=0,cover=0;at<mask.length;at++){
    cover+=edges[at]!;
    if(cover>0)mask[at]=1;
   }
   const end=data.length-hold;
   for(let start=0;start<end;){
    const masked=mask[start]===1;
    let next=start+1;
    while(next<end&&(mask[next]===1)===masked)next++;
    if(!masked)write(data.subarray(start,next));
    else if(!maskedBefore)write(replacement);
    maskedBefore=masked;start=next;
   }
   tail.fill(0);tailMask.fill(0);
   tail=Buffer.from(data.subarray(end));tailMask=mask.slice(end);
  }finally{data.fill(0);}
 }
 function clear(){
  closed=true;tail.fill(0);tailMask.fill(0);line.fill(0);
  tail=Buffer.alloc(0);tailMask=new Uint8Array(0);line=Buffer.alloc(0);
 }
 return {append,clear,finish(){
  if(closed)return;
  // The tail may still be the beginning of a value. EOF does not release it.
  if(line.length)flushLine();
  clear();
 }};
}

export function createAppSecretLogs(values:Iterable<Buffer>,emit:(kind:'stdout'|'stderr',line:string)=>void){
 const patterns:Pattern[]=[];
 for(const value of values){
  const json=JSON.stringify(value.toString('utf8')).slice(1,-1);
  const ascii=json.replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  for(const bytes of [Buffer.from(value),Buffer.from(json),Buffer.from(ascii)]){
   if(!bytes.length||patterns.some(p=>p.bytes.equals(bytes)))bytes.fill(0);
   else patterns.push(pattern(bytes));
  }
 }
 const replacement=patterns.some(p=>marker.includes(p.bytes))?Buffer.alloc(0):marker;
 const stdout=stream(patterns,replacement,line=>emit('stdout',line));
 const stderr=stream(patterns,replacement,line=>emit('stderr',line));
 function clear(){
  stdout.clear();stderr.clear();
  for(const p of patterns){p.bytes.fill(0);p.failure.fill(0);}
  patterns.length=0;
 }
 return {append(origin:1|2,bytes:Buffer){(origin===1?stdout:stderr).append(bytes);},clear,finish(){stdout.finish();stderr.finish();clear();}};
}
