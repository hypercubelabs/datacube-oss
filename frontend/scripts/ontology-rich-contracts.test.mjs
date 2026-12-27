import test from 'node:test';
import assert from 'node:assert/strict';
import {shapeValues,readShape,sameRichShape} from '../src/services/ontology-rich-fields.js';
import {versionRequest} from '../src/services/ontology-bodies.js';
import {typedValue} from '../src/services/actions-bodies.js';

test('editor keeps all parameters of rich schemas and implicit truncation refusal',()=>{
  const ref={tenantId:'tenant',workspaceId:'ws',kind:'volume',id:'volume',version:'2'};
  const columns=[
    {name:'tags',type:'array',nullable:true,elementType:{type:'decimal',precision:31,scale:7}},
    {name:'place',type:'array',nullable:false,elementType:{type:'geometry',crs:'EPSG:3857'}},
    {name:'inspection',type:'struct',nullable:true,fields:[{name:'amount',type:{type:'decimal',precision:28,scale:8},nullable:false},{name:'at',type:{type:'timestamp',timezone:'America/Sao_Paulo'},nullable:true},{name:'location',type:{type:'geometry',crs:'WGS84'},nullable:true}]},
    {name:'photo',type:'media',nullable:true,allowedVolumeIds:[ref]},
  ];
  for(const column of columns)assert.deepEqual(readShape(shapeValues(column),column.name,column.nullable),column);
  assert.ok(sameRichShape(columns[0],{elementType:{scale:7,type:'decimal',precision:31},nullable:false,type:'array',name:'other'}));
  assert.deepEqual(typedValue(columns[0],{type:'null',value:null}),{value:{type:'null',value:null}});
  const fields=Array.from({length:17},(_,i)=>({name:`field${i}`,type:{type:'string'},nullable:true}));
  assert.throws(()=>readShape(shapeValues({name:'large',type:'struct',nullable:true,fields}),'large'),/16 fields/);
});

test('publish another version conserves pinned refs and encoding properties',()=>{
  const ref={tenantId:'tenant',workspaceId:'ws',kind:'value-type',id:'code',version:'v1'};
  const properties=[{column:{name:'id',type:'string',nullable:false},owner:'source',source:ref,expressionDigest:null,valueType:ref},
    {column:{name:'shape',type:'struct',nullable:true,fields:[{name:'label',type:{type:'string'},nullable:true}]},owner:'source',source:ref,expressionDigest:null,sourceEncoding:'json'}];
  const raw={ref:{...ref,kind:'object-type',id:'item'},identifierProperty:'id',properties,interfaces:[],relations:[],projection:{source:{resource:{...ref,kind:'dataset',id:'source'}},strategy:'materialized'}};
  const body=versionRequest(raw,{displayName:'Item'});
  assert.deepEqual(body.properties[0].valueType,ref);
  assert.equal(body.properties[1].sourceEncoding,'json');
  assert.deepEqual(body.properties[1].column,properties[1].column);
});
