import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';

const plain=value=>value&&typeof value==='object'&&!Array.isArray(value);
export async function lineageGraph(signal){
 const result=await request('/v1/lineage-graph',{signal}),body=result.body;
 const kinds=['source','dataset','type','action','function','app','automation','query','run','notebook','job','pipeline','dashboard','analysis','external'];
 if(!plain(body)||!Array.isArray(body.nodes)||!Array.isArray(body.edges)||body.nodes.length>500||body.edges.length>2000||typeof body.truncated!=='boolean'||body.nodes.some(n=>!plain(n)||!kinds.includes(n.kind)||['id','resourceId','workspaceId','name'].some(k=>typeof n[k]!=='string')))throw Error(phrase('The server returned an incompatible lineage graph.'));
 const ids=new Set(body.nodes.map(n=>n.id));
 if(ids.size!==body.nodes.length||body.edges.some(e=>!plain(e)||!ids.has(e.from)||!ids.has(e.to)||!['dependency','relation','activity'].includes(e.relation)))throw Error(phrase('The server returned incompatible lineage edges.'));
 return {nodes:body.nodes,edges:body.edges,truncated:body.truncated};
}
