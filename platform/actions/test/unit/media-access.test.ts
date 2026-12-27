import test from 'node:test';
import assert from 'node:assert/strict';
import type { TenantSession } from '@datacube/db';
import type { Runtime } from '../../src/runtime.ts';
import { mediaReadable } from '../../src/media-access.ts';
import { human, A, WS, ctx } from '../pg/world.ts';

// Foreign media is denied before any database query; non-value schema metadata is not mistaken for a reference.
test('nested media of another tenant is refused without exposing path or interpreting column as value', async () => {
  const session = {tenantId:A, query: async () => {throw new Error('unexpected database query');}} as unknown as TenantSession;
  const runtime = {policy:{versionKey:Buffer.alloc(32)},now:()=>new Date()} as unknown as Runtime;
  const foreign = {type:'media',value:{volume:{tenantId:'another-tenant',workspaceId:WS,kind:'volume',id:'secret',version:'r1'},path:'private.png',revision:1,digest:`sha256:${'a'.repeat(64)}`}};
  assert.equal(await mediaReadable(runtime,session,human('reader'),{column:{name:'photo',type:'media',nullable:true,allowedVolumeIds:[]}},ctx),true);
  assert.equal(await mediaReadable(runtime,session,human('reader'),{static:{type:'struct',value:{photo:foreign}}},ctx),false);
  assert.equal(await mediaReadable(runtime,session,human('reader'),{static:{type:'array',value:[foreign]}},ctx),false);
  assert.equal(await mediaReadable(runtime,session,human('reader'),{static:{type:'media',value:{}}},ctx),false);
});
