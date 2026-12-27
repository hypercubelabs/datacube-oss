import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const point = { type: 'array', prefixItems: [{ type: 'number', minimum: -180, maximum: 180 }, { type: 'number', minimum: -90, maximum: 90 }], minItems: 2, maxItems: 2 };
const fields = { name: str(120), kind: en('point', 'line', 'polygon'), points: arr(point, 1, 500), sharedWith: { ...arr(id, 0, 100), uniqueItems: true } };
export const schemas = {
  MapDrawingRequest: obj(fields),
  MapDrawing: obj({ id, ownerSubjectId: id, revision: int(1), ...fields, createdAt: time, updatedAt: time }),
  MapDrawingPage: obj({ items: arr(ref('MapDrawing'), 0, 100), nextCursor: nullable(str(2048)) }),
  MapDrawingDeleted: obj({ deleted: bool }),
};
export const examples = {
  MapDrawingRequest: { name: 'Área', kind: 'point', points: [[-46, -23]], sharedWith: [] },
  MapDrawing: { id: 'drawing-1', ownerSubjectId: 'alice', revision: 1, name: 'Área', kind: 'point', points: [[-46, -23]], sharedWith: [], createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z' },
  MapDrawingPage: { items: [], nextCursor: null }, MapDrawingDeleted: { deleted: true },
};
export const rejected = Object.keys(schemas).map(schema => ({ schema, name: schema + '-extra', data: { ...examples[schema], extra: true } }));
Object.assign(schemas, {
  MapRegionRequest: {oneOf: [obj({catalogId: en('brazil','japan','france','germany','alps','andorra')}), obj({name:str(120),bytes:int(127,34359738368),sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}})]},
  MapRegionChunk: obj({offset:int(0,34359738368),data:{type:'string',minLength:4,maxLength:699052,pattern:'^[A-Za-z0-9+/]+={0,2}$'}}),
  MapRegion: obj({id,revision:int(1),name:str(120),source:nullable(str(1024)),bytes:int(0,34359738368),sha256:nullable({type:'string',pattern:'^[a-f0-9]{64}$'}),bounds:nullable(arr({type:'number'},4,4)),minZoom:nullable(int(0,18)),maxZoom:nullable(int(0,18)),state:en('downloading','uploading','verifying','installed','failed','removed'),receivedBytes:int(0,34359738368),totalBytes:int(0,34359738368),error:nullable(str(80)),url:nullable(str(256))}),
  MapRegionPage: obj({items:arr(ref('MapRegion'),0,100),catalog:arr(obj({id,name:str(120),source:str(1024)}),0,100),managing:bool,freeBytes:nullable(int(0,Number.MAX_SAFE_INTEGER))}),
});
Object.assign(examples, {
  MapRegionRequest:{catalogId:'japan'}, MapRegionChunk:{offset:0,data:'UE1UaWxlcw=='},
  MapRegion:{id:'region-1',revision:1,name:'Japão',source:null,bytes:127,sha256:'a'.repeat(64),bounds:null,minZoom:null,maxZoom:null,state:'uploading',receivedBytes:0,totalBytes:127,error:null,url:null},
  MapRegionPage:{items:[],catalog:[],managing:true,freeBytes:100000000},
});
for(const schema of ['MapRegionRequest','MapRegionChunk','MapRegion','MapRegionPage']) rejected.push({schema,name:schema+'-extra',data:{...examples[schema],extra:true}});
export const endpoints = [
  ['get', '/v1/map-drawings', 'aplicacoes', 'MapDrawingPage'],
  ['post', '/v1/map-drawings', 'aplicacoes', 'MapDrawing', 'MapDrawingRequest'],
  ['get', '/v1/map-drawings/{id}', 'aplicacoes', 'MapDrawing'],
  ['put', '/v1/map-drawings/{id}', 'aplicacoes', 'MapDrawing', 'MapDrawingRequest'],
  ['delete', '/v1/map-drawings/{id}', 'aplicacoes', 'MapDrawingDeleted'],
  ['get', '/v1/map-regions', 'aplicacoes', 'MapRegionPage'],
  ['post', '/v1/map-regions', 'aplicacoes', 'MapRegion', 'MapRegionRequest'],
  ['post', '/v1/map-regions/{id}/chunks', 'aplicacoes', 'MapRegion', 'MapRegionChunk'],
  ['post', '/v1/map-regions/{id}/complete', 'aplicacoes', 'MapRegion'],
  ['delete', '/v1/map-regions/{id}', 'aplicacoes', 'MapRegion'],
  ['get', '/v1/map-regions/{id}/tiles', 'aplicacoes', null],
];
export function decorateOperation(method, path, op) {
  if(path.startsWith('/v1/map-regions')) {
    op.description='Shortbread PMTiles v3 optional regions, group applications. Management only by human administrator without delegation; active workspace readers see only installed. No automatic retomada/download. Chunks JSON base64 up to 512 KiB; sequential offset and CAS. SHA-256 and size required on import. Local tiles by HTTP Range, session and RLS equal to the list.';
    const parameter=name=>{const $ref=`#/components/parameters/${name}`;if(!op.parameters.some(p=>p.$ref===$ref))op.parameters.push({$ref});};
    if(method!=='get'&&path!=='/v1/map-regions')parameter('IfMatch');
    if(method==='delete')parameter('IdempotencyKey');
    if(path!=='/v1/map-regions'&&method!=='get'){
      delete op.responses['201'];delete op.responses['204'];
      op.responses['200']={description:'Region and review after mutation',content:{'application/json':{schema:{$ref:'./datacube.schema.json#/$defs/MapRegion'}}}};
    }
    if(path.endsWith('/tiles')) {op.parameters.push({name:'Range',in:'header',schema:{type:'string',pattern:'^bytes=[0-9]+-[0-9]*$'}});op.responses['200']={description:'Full PMTiles File',content:{'application/octet-stream':{schema:{type:'string',format:'binary'}}}};op.responses['206']={description:'PMTiles Track',content:{'application/octet-stream':{schema:{type:'string',format:'binary'}}}};}
    return;
  }
  if (!path.startsWith('/v1/map-drawings')) return;
  if (method === 'put' || method === 'delete') op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
}
