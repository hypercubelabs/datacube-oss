import {request, change, segment} from '../real/api.js';
const base='/v1/map-regions';
export const mapRegionsApi={
  async list(signal){return (await request(base,{signal})).body;},
  async download(catalogId){return (await change(base,{body:{catalogId},fresh:true})).body;},
  async remove(r){return (await change(`${base}/${segment(r.id)}`,{method:'DELETE',etag:`"${r.revision}"`})).body;},
  async upload(file,name,sha256,current,onProgress){
    let r=current || (await change(base,{body:{name,sha256,bytes:file.size}})).body;
    for(let offset=r.receivedBytes;offset<file.size;){
      const bytes=new Uint8Array(await file.slice(offset,offset+524288).arrayBuffer());
      let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
      r=(await change(`${base}/${segment(r.id)}/chunks`,{body:{offset,data:btoa(binary)},etag:`"${r.revision}"`})).body;
      offset=r.receivedBytes;onProgress(r);
    }
    return (await change(`${base}/${segment(r.id)}/complete`,{etag:`"${r.revision}"`})).body;
  },
};
