import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {writePreferences,writeWorkspaceSettings} from '../../src/service.ts';
const session:TenantSession={tenantId:'a',subject:'ana',async query(){throw new Error('invalid entry cannot consult bank');}};
const preferences={theme:'system',locale:'en',timezone:'UTC',dateFormat:'locale',shortcuts:{}};
const workspace={name:'Workspace',defaultTimezone:'UTC',queryLimits:{timeoutSeconds:300,maxRows:10000},trashRetentionDays:30,creationPermissions:{}};
const invalid=(e:unknown)=>e instanceof Refusal&&e.status===400;
test('closed body and validated shortcuts before database or receipt',async()=>{
 for(const value of [undefined,{...preferences,subjectId:'bob'},{...preferences,theme:'other'},{...preferences,timezone:'not-a-zone'},{...preferences,shortcuts:{search:'Ctrl+P',commandPalette:'Ctrl+P'}},{...preferences,shortcuts:{search:'run arbitrary script'}},{...preferences,shortcuts:{arbitrary:'Ctrl+P'}}])await assert.rejects(writePreferences(session,'ws','ana',value as never,1,'key'),invalid);
});
test('invalid administrative limits and options are rejected before database',async()=>{
 for(const value of [undefined,{...workspace,tenantId:'b'},{...workspace,queryLimits:{timeoutSeconds:0,maxRows:1}},{...workspace,trashRetentionDays:0},{...workspace,creationPermissions:{arbitrary:['admin']}},{...workspace,defaultTimezone:'not-a-zone'}])await assert.rejects(writeWorkspaceSettings(session,'ws','ana',value as never,1,'key'),invalid);
});
