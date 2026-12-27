import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { createTessAgentsService } from '../../src/index.ts';

test('public definition refuses authority fields before accessing storage',async()=>{
 const service=createTessAgentsService({} as never);
 const identity={principal:{workspaceId:'workspace',subjectId:'ana'}} as never;
 const body={name:'Analista',description:'',datasets:[],instructions:'Somente leitura',sqlExamples:[],modelPolicy:'model'};
 for(const extra of [{subjectId:'bob'},{tenantId:'other'},{permissions:['admin']},{datasets:[{tenantId:'other',workspaceId:'workspace',kind:'dataset',id:'orders',version:'1'}]}]){
  await assert.rejects(service.create({tenantId:'tenant'} as never,identity,{...body,...extra},'unit-key',{requestId:'unit'}),error=>error instanceof Refusal&&[400,404].includes(error.status));
 }
});
