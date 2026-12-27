import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPropertyConstraints, insertPropertyDefinition } from '../../src/property-definitions.ts';
import type { TenantSession } from '@datacube/db';

const decimal = {name: 'amount', type: 'decimal', nullable: false, precision: 38, scale: 2} as const;
test('restrictions preserve decimal accuracy and empty list refuses all values', () => {
  assert.doesNotThrow(() => assertPropertyConstraints({type:'decimal', value:'9007199254740993.01'}, decimal, {minimum:'9007199254740993.01'}));
  assert.throws(() => assertPropertyConstraints({type:'decimal', value:'9007199254740993.00'}, decimal, {minimum:'9007199254740993.01'}));
  assert.throws(() => assertPropertyConstraints({type:'null', value:null}, {...decimal, nullable:true}, {allowedValues:[]}));
  assert.throws(() => assertPropertyConstraints({type:'string', value:'aaaa'}, {name:'s',type:'string',nullable:false}, {pattern:'(a+)+'}));
});
test('first insertion serializes the identifier and key conflict is refusal 409', async () => {
  const statements: string[] = [];
  const session = {tenantId:'tenant', query: async (sql: string) => { statements.push(sql); if (sql.startsWith('INSERT')) throw Object.assign(new Error('duplicate'), {code:'23505'}); return {rows:[]}; }} as unknown as TenantSession;
  await assert.rejects(insertPropertyDefinition(session, 'ws', 'value-type', 'id', null, {id:'id'}, 'owner'), (error: unknown) => (error as {status?:number}).status === 409);
  assert.match(statements[0]!, /pg_advisory_xact_lock/);
});
