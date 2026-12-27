// App's loopback only endpoint; it does not receive identity, cookies or Core key.
import http from 'node:http';
const REQUEST=32,CANCEL=34,MAX_BYTES=65536,MAX_PENDING=8;
const codes=new Set(['invalid_request','quota_exceeded','forbidden','unavailable','timeout','result_too_large','conflict','not_found','compute_suspended','query_failed']);
const error=code=>Buffer.from(JSON.stringify({ok:false,code}));
export async function startAppResources(send,volumeResources=false){
 let closed=false,next=1;const pending=new Map(),sockets=new Set();
 function answer(res,status,body){if(res.destroyed||res.writableEnded)return;res.writeHead(status,{'content-type':'application/json','content-length':body.length,'cache-control':'no-store','connection':'close'});res.end(body);}
 const server=http.createServer({maxHeaderSize:8192},(req,res)=>{
  if(closed){answer(res,503,error('unavailable'));return;}
  const volume=volumeResources&&req.url==='/volumes';
  if(req.method!=='POST'||req.url!=='/sql'&&!volume){answer(res,404,error('invalid_request'));return;}
  const length=String(req.headers['content-length']??'');
  if(!/^[0-9]{1,6}$/.test(length)||req.headers['transfer-encoding']||req.headers['content-encoding']||String(req.headers['content-type']??'').split(';')[0].trim().toLowerCase()!=='application/json'){answer(res,400,error('invalid_request'));return;}
  if(Number(length)>MAX_BYTES){answer(res,413,error('invalid_request'));return;}
  const chunks=[];let size=0,abandoned=false;
  res.once('close',()=>{abandoned=true;});
  req.on('error',()=>res.destroy());
  req.on('data',bytes=>{size+=bytes.length;if(size>MAX_BYTES){answer(res,413,error('invalid_request'));req.destroy();return;}chunks.push(bytes);});
  req.once('end',()=>{
   if(abandoned||res.destroyed)return;
   if(size!==Number(length)){answer(res,400,error('invalid_request'));return;}
   const body=Buffer.concat(chunks);
   try{
    const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
    if(volume!==(typeof parsed?.operation==='string'&&parsed.operation.startsWith('volume.')))throw Error('invalid_operation');
   }catch{answer(res,400,error('invalid_request'));return;}
   if(pending.size>=MAX_PENDING||next>0xffffffff){answer(res,429,error('quota_exceeded'));return;}
   const id=next++;
   function cancel(){const item=pending.get(id);if(!item)return;pending.delete(id);clearTimeout(item.timer);if(!closed)send(CANCEL,id);}
   const timer=setTimeout(()=>{cancel();answer(res,504,error('timeout'));},31000);timer.unref();
   pending.set(id,{res,timer});res.once('close',cancel);
   send(REQUEST,id,body);
  });
 });
 server.maxConnections=8;server.maxRequestsPerSocket=1;server.maxHeadersCount=16;server.requestTimeout=5000;server.headersTimeout=5000;server.setTimeout(35000);
 server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 server.on('clientError',(_error,socket)=>socket.destroy());
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(8001,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
 server.on('error',()=>{closed=true;for(const socket of sockets)socket.destroy();});
 return {
  receive(id,body){
   const item=pending.get(id);if(!item)return true;
   let reply;try{reply=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));}catch{return false;}
   if(body.length>MAX_BYTES||!reply||Array.isArray(reply)||!(reply.ok===true&&Object.keys(reply).length===2&&Object.hasOwn(reply,'value')||reply.ok===false&&codes.has(reply.code)&&(Object.keys(reply).length===2||Object.keys(reply).length===3&&reply.code==='query_failed'&&typeof reply.message==='string')))return false;
   pending.delete(id);clearTimeout(item.timer);answer(item.res,200,body);return true;
  },
  close(){closed=true;for(const item of pending.values())clearTimeout(item.timer);pending.clear();server.close();for(const socket of sockets)socket.destroy();},
 };
}
