import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {layoutBody,objectViewApi,beginObjectView,objectView,clearObjectView,loadObjectLayout,startViewDraft,changeViewDraft,discardViewDraft,publishViewDraft,loadObjectComments,loadObjectImage} from '../src/services/object-view-state.js';
import {createHash} from 'node:crypto';
const require=createRequire(new URL('../../contracts/package.json',import.meta.url));
const Ajv=require('ajv/dist/2020.js'),formats=require('ajv-formats'),ajv=new Ajv({strict:false});formats(ajv);
ajv.addSchema(JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json',import.meta.url),'utf8')),'dc');
const check=ajv.getSchema('dc#/$defs/ObjectViewLayoutRequest');
const ref={tenantId:'t',workspaceId:'w',kind:'object-type',id:'item',version:'v1'};
const type={id:'item',ref},record={id:'item:one',properties:{}};
const layout={tabs:[{id:'photos',name:'Photos',widgets:[{id:'image',kind:'image',w:'half',binding:{property:'photo'}}]},{id:'loans',name:'Loans',widgets:[{id:'links',kind:'links',w:'full',binding:{sourceType:'loan',relation:'item',direction:'incoming'}}]}]};

test('public layout preserves bindings, empty selection and width; demo widget refusal',()=>{
  const body=layoutBody(layout,ref);assert.ok(check(body),JSON.stringify(check.errors));assert.equal(body.tabs[0].widgets[0].width,6);
  assert.deepEqual(body.tabs[1].widgets[0].binding,layout.tabs[1].widgets[0].binding);
  const empty=layoutBody({tabs:[{id:'overview',name:'Overview',widgets:[{id:'props',kind:'properties',binding:{properties:[]}}]}]},ref);
  assert.deepEqual(empty.tabs[0].widgets[0].binding,{properties:[]});assert.ok(check(empty));
  body.tabs[0].widgets[0].kind='banner';assert.equal(check(body),false);
});
test('Draft does not change published; cancel discard and conflict saves editing with original review',async()=>{
  const get=objectViewApi.get,publish=objectViewApi.publish;
  try{objectViewApi.get=async()=>({revision:3,canEdit:true,isDefault:false,layout:layoutBody(layout,ref)});beginObjectView(type,record);await loadObjectLayout();assert.equal(startViewDraft(),true);
    changeViewDraft(type.id,draft=>{draft.tabs[0].name='Changed';});assert.equal(objectView().data.layout.tabs[0].name,'Photos');
    discardViewDraft();assert.equal(objectView().draft,null);startViewDraft();changeViewDraft(type.id,draft=>{draft.tabs[0].name='Keep draft';});
    objectViewApi.publish=async(id,body,revision)=>{assert.equal(revision,3);throw Object.assign(new Error(),{status:409});};
    assert.equal(await publishViewDraft(),false);assert.equal(objectView().draft.tabs[0].name,'Keep draft');assert.equal(objectView().data.revision,3);
  }finally{objectViewApi.get=get;objectViewApi.publish=publish;clearObjectView();}
});
test('repeal clears comments and counts; delayed response from another object is ignored',async()=>{
  const original=objectViewApi.comments;
  try{objectViewApi.comments=async()=>({items:[{id:'thread'}],counts:{open:1,resolved:0},nextCursor:'more'});beginObjectView(type,record);await loadObjectComments();
    objectViewApi.comments=async()=>{throw Object.assign(new Error(),{status:404});};await loadObjectComments({more:true});assert.deepEqual(objectView().comments.items,[]);assert.equal(objectView().comments.counts,null);assert.equal(objectView().comments.nextCursor,null);
    let finish;objectViewApi.comments=()=>new Promise(resolve=>{finish=resolve;});const old=loadObjectComments();beginObjectView(type,{...record,id:'item:two'});finish({items:[{id:'secret'}],counts:{open:1,resolved:0},nextCursor:null});await old;assert.deepEqual(objectView().comments.items,[]);
  }finally{objectViewApi.comments=original;clearObjectView();}
});
test('image requires object digest and refuses replacement at source without retaining thumbnail',async()=>{
  const original=globalThis.fetch;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6V6sAAAAASUVORK5CYII=','base64');
  const digest='sha256:'+createHash('sha256').update(png).digest('hex');
  try{globalThis.fetch=async()=>new Response(png,{headers:{'content-type':'image/png'}});
    beginObjectView(type,{...record,properties:{photo:{volume:{id:'volume'},path:'sample.png',digest}}});await loadObjectImage('photo');assert.equal(objectView().media.get('photo').status,'ready');
    globalThis.fetch=async()=>new Response(Buffer.concat([png,Buffer.from('changed')]),{headers:{'content-type':'image/png'}});await loadObjectImage('photo');assert.equal(objectView().media.get('photo').status,'error');assert.equal(objectView().media.get('photo').url,null);
  }finally{globalThis.fetch=original;clearObjectView();}
});
