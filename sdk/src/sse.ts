/** One SSE event: `id:` and `event:` when they came, and the `data:` already read as JSON. */
export interface SseEvent { id: string | undefined; event: string | undefined; data: unknown }

/** Limited SSE: Incremental UTF-8, CRLF/LF lines, multiline comments and frames. Also returns `id` and `event`. */
export async function* readSseEvents(body:ReadableStream<Uint8Array>,signal:AbortSignal):AsyncGenerator<SseEvent>{
 const reader=body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let buffer='',frame:string[]=[],bytes=0,id:string|undefined,event:string|undefined;
 const limit=1024*1024;
 const abort=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',abort,{once:true});
 try{
  while(true){
   signal.throwIfAborted();const chunk=await reader.read();signal.throwIfAborted();
   if(chunk.done)break;
   buffer+=decoder.decode(chunk.value,{stream:true});
   let end:number;
   while((end=buffer.indexOf('\n'))!==-1){
    const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
    bytes+=Buffer.byteLength(line)+1;if(bytes>limit)throw new Error('SSE frame exceeds limit');
    if(line===''){
     if(frame.length){let value:unknown;try{value=JSON.parse(frame.join('\n'));}catch{throw new Error('Invalid SSE JSON');}yield {id,event,data:value};}
     frame=[];bytes=0;id=undefined;event=undefined;
    }else if(line.startsWith('data:'))frame.push(line.slice(5).replace(/^ /,''));
    else if(line.startsWith('id:'))id=line.slice(3).replace(/^ /,'');
    else if(line.startsWith('event:'))event=line.slice(6).replace(/^ /,'');
   }
   if(Buffer.byteLength(buffer)+bytes>limit)throw new Error('SSE frame exceeds limit');
  }
  decoder.decode();
  if(buffer||frame.length)throw new Error('Incomplete SSE frame');
 }finally{signal.removeEventListener('abort',abort);await reader.cancel().catch(()=>{});reader.releaseLock();}
}

/** Only the `data:` of each frame (who does not need `id` or `event`). */
export async function* readSse(body:ReadableStream<Uint8Array>,signal:AbortSignal):AsyncGenerator<unknown>{
 for await(const item of readSseEvents(body,signal))yield item.data;
}
