import test from 'node:test';
import assert from 'node:assert/strict';
import {objectRow,typeVersion} from '../src/services/ontology-api.js';
import {realRelated,realObjects,realState,setRealObjects,setRealRelations,setRealTypes,typeToDx,replaceAuthorizedType} from '../src/services/dx-real.js';

test('authorized summary replaces metadata and clears revoked records and relations',()=>{
 const old={id:'item',properties:[{name:'secret'}],relations:[{name:'hidden'}],titleProperty:'secret'},latest={id:'item',properties:[{name:'title'}],relations:[],titleProperty:'title'};
 setRealTypes([old]);setRealObjects('item',{rows:[{id:'item:1',properties:{title:'Visible',secret:'Private'}}]});
 setRealRelations('item:1',{items:[{type:'hidden'}]});replaceAuthorizedType('item',latest);
 assert.equal(realState.types[0],latest);assert.deepEqual(realObjects('item').rows,[]);assert.deepEqual(realState.relationsByObject,{});
 replaceAuthorizedType('item',latest);assert.deepEqual(realObjects('item').rows,[]);
 setRealObjects('item',{rows:[{id:'item:1',properties:{title:'Previously visible'}}]});replaceAuthorizedType('item',null);
 assert.deepEqual(realState.types,[]);assert.deepEqual(realObjects('item').rows,[]);
});

test('related objects contain only separately authorized records',()=>{
 const link={key:'item',from:'loan',to:'item'};
 setRealTypes([{id:'loan',identifier:'loan_id'},{id:'item',identifier:'item_id'}]);
 setRealRelations('item:1',{status:'ready',items:[{type:'item',source:{typeId:'loan',id:'loan::hashed'},target:{typeId:'item',id:'item:1'},properties:{}},{type:'item',source:{typeId:'loan',id:'loan:private'},target:{typeId:'item',id:'item:1'},properties:{}}],objects:new Map([['loan::hashed',{id:'loan::hashed',properties:{title:'Authorized title',status:'On loan'}}],['loan:private',null]])});
 const rows=realRelated(link,'item',{__oid:'item:1'});
 assert.deepEqual(rows,[{title:'Authorized title',status:'On loan',__oid:'loan::hashed',__relationProperties:{}}]);
 assert.equal('loan_id' in rows[0],false);
});

test('operational property values render and an unknown total is not zero',async()=>{
 const raw={ref:{id:'item',version:'v1'},identifierProperty:'id',properties:[{column:{name:'id',type:'string',nullable:false},owner:'source'},{column:{name:'any_operational_property',type:'string',nullable:true},owner:'operational'}],relations:[],projection:null};
 const type=typeVersion(raw);assert.equal(typeToDx(type).count,null);assert.equal(typeToDx({...type,objectCount:0}).count,0);
 const record=objectRow({object:{objectId:'item:one',typeId:'item',revision:1},properties:{id:{type:'string',value:'one'},any_operational_property:{type:'string',value:'visible'}}});
 setRealObjects('item',{rows:[record]});assert.equal(realObjects('item').rows[0].any_operational_property,'visible');
 globalThis.window={addEventListener(){},dispatchEvent(){}};globalThis.localStorage={getItem(){return null}};
 globalThis.MutationObserver=class{observe(){}};globalThis.document={getElementById(){return null},body:{}};
 const {body}=await import('../src/pages/object-widgets.js');
 const html=body({kind:'properties'},{x:typeToDx(type),rec:realObjects('item').rows[0],isOrder:false});
 assert.match(html,/any_operational_property/);assert.match(html,/>visible</);
 realState.types=[];realState.objects={};realState.relationsByObject={};
});
