import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {interfaceValues,readInterface,implementationRequest} from '../src/services/ontology-interface-forms.js';
import {versionRequest} from '../src/services/ontology-bodies.js';
const require=createRequire(new URL('../../contracts/package.json',import.meta.url));
const Ajv=require('ajv/dist/2020.js'),addFormats=require('ajv-formats');
const ajv=new Ajv({strict:false,allErrors:true});addFormats(ajv);ajv.addSchema(JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json',import.meta.url),'utf8')),'datacube');
const check=name=>ajv.getSchema(`datacube#/$defs/${name}`);
const ref=(kind,id,version='v1')=>({tenantId:'tenant',workspaceId:'ws',kind,id,version});
const request={id:'item',displayName:'Collection item',description:'Fictional contract example',properties:[{column:{name:'title',type:'string',nullable:false},required:true},{column:{name:'details',type:'array',nullable:true,elementType:{type:'decimal',precision:31,scale:7}},required:false}],links:[{name:'exhibitions',target:ref('object-type','exhibition'),cardinality:'many',required:false}],actions:[{name:'set_status',parameters:[{column:{name:'status',type:'string',nullable:false},required:true}],required:true}]};
const definition={...request,ref:ref('object-interface','item'),revision:1};

test('edit contract preserves rich properties, distinct nullable mandatory and parameters',()=>{
  const body=readInterface(interfaceValues(definition));assert.deepEqual(body,request);
  assert.ok(check('ObjectInterfaceRequest')(body),JSON.stringify(check('ObjectInterfaceRequest').errors));
  const large={...definition,properties:Array.from({length:17},(_,i)=>({column:{name:`p${i}`,type:'string',nullable:true},required:false}))};
  assert.throws(()=>readInterface(interfaceValues(large)),/larger/);
});
test('new version keeps pinned implementations and changes only the chosen mapping',()=>{
  const binding={interface:definition.ref,properties:{title:'document_title'},links:{},actions:{set_status:{definition:ref('action','set_document_status'),receiverParameter:'target',parameters:{status:'new_status'}}}};
  const other={interface:ref('object-interface','another'),properties:{},links:{},actions:{}};
  const raw={ref:ref('object-type','document'),identifierProperty:'document_id',properties:[{column:{name:'document_id',type:'string',nullable:false},owner:'source',source:null,expressionDigest:null}],interfaces:['legacy'],interfaceImplementations:[binding,other],relations:[],projection:{source:{resource:ref('dataset','documents')},strategy:'materialized'}};
  assert.deepEqual(versionRequest(raw,{}).interfaceImplementations,[binding,other]);
  const values={p0:'document_title',p1:'',l0:'',a0:JSON.stringify(binding.actions.set_status.definition),a0_receiver:'target',a0_p0:'new_status'};
  const body=implementationRequest({raw},definition,values);
  assert.deepEqual(body.interfaceImplementations,[other,binding]);assert.deepEqual(body.interfaces,['legacy']);
});
test('common proposal carries identity and concrete version; extra main is refused',()=>{
  const snapshot={resource:ref('dataset','documents'),snapshotId:'s1',digest:`sha256:${'1'.repeat(64)}`};
  const body={interface:definition.ref,action:'set_status',object:{resource:ref('object','document:1','r1'),typeId:'document',objectId:'document:1',revision:1,sourceSnapshot:snapshot},implementationVersion:'v2',input:{status:{type:'string',value:'On loan'}}};
  assert.ok(check('InterfaceActionProposalRequest')(body));assert.equal(check('InterfaceActionProposalRequest')({...body,principal:{subjectId:'admin'}}),false);
});
test('Explorer interface search: free text goes in q, up to 256 letters and never empty',()=>{
  const body={interface:definition.ref,q:'Corumbataí',filters:[],orderBy:[],limit:50,cursor:null};
  assert.ok(check('InterfaceQueryRequest')(body),JSON.stringify(check('InterfaceQueryRequest').errors));
  assert.equal(check('InterfaceQueryRequest')({...body,q:''}),false);
  assert.equal(check('InterfaceQueryRequest')({...body,q:'x'.repeat(257)}),false);
});
