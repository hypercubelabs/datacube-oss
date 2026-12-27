import test from 'node:test';
import assert from 'node:assert/strict';
import {createSemanticSource} from '../../src/semantic-source.ts';
import type {OntologyService} from '@datacube/ontology';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';

test('distinct properties have different chunks and revocation is isolated',async()=>{
 const resource={tenantId:'a',workspaceId:'w',kind:'object',id:'item:1',version:'r1'};let second=true,first='Coleção histórica';
 const ontology={async getObject(){return {object:{resource,objectId:'1',revision:1},properties:{description:{type:'string',value:first},...second?{notes:{type:'string',value:'Conservação'} }:{}},state:'fresh'};}} as unknown as OntologyService;
 const port=createSemanticSource({ontology,policy:{versionKey:Buffer.alloc(32)},cursorKey:Buffer.alloc(32)});const s={tenantId:'a'} as TenantSession;const i={principal:{workspaceId:'w'}} as ResolvedIdentity;
 const chunks=await port.expand(s,i,{kind:'object',objectId:'item:1',properties:['description','notes']},{requestId:'test'});assert.equal(chunks.length,2);assert.notEqual(chunks[0]!.key,chunks[1]!.key);
 second=false;assert.equal((await port.revalidate(s,i,chunks[0]!,{requestId:'test'}))?.text,'Coleção histórica');assert.equal(await port.revalidate(s,i,chunks[1]!,{requestId:'test'}),null);
 first='';const changed=await port.revalidate(s,i,chunks[0]!,{requestId:'test'});assert(changed);assert.notEqual(changed.digest,chunks[0]!.digest);
});
