import test from 'node:test';
import assert from 'node:assert/strict';
import { operationsFor, levelFor } from '../../src/permission-levels.ts';

test('levels grant only defined operations; manager includes granting', () => {
  assert.deepEqual(operationsFor('query','view'),['read']);
  assert.deepEqual(operationsFor('query','run'),['read','execute']);
  assert.deepEqual(operationsFor('query','edit'),['read','execute','write']);
  assert.deepEqual(operationsFor('query','manage'),['read','execute','write','delete','publish','grant']);
  assert.deepEqual(operationsFor('dataset','SELECT'),['read']);
  assert.deepEqual(operationsFor('dataset','MODIFY'),['write','replace_snapshot']);
  assert.ok(operationsFor('dataset','ALL PRIVILEGES').includes('grant'));
});
test('partial rule does not receive manager label and table privilege does not become consultation level', () => {
  assert.equal(levelFor('query',['read','grant']),null);
  assert.equal(levelFor('query',['read','execute','write','delete','publish']),null);
  assert.throws(() => operationsFor('query','SELECT'));
});

test('S9-b: effective projection preserves exact levels and chooses the maximum set contained',()=>{
 for(const kind of ['dataset','schema','catalog','query','notebook'] as const){
  for(const level of ['view','run','edit','manage'] as const){
   const ops=operationsFor(kind,level);assert.equal(levelFor(kind,ops,true),levelFor(kind,ops));
   assert.equal(levelFor(kind,[...ops,'cancel'],true),levelFor(kind,ops));
  }
 }
 assert.equal(levelFor('notebook',['read','write'],true),'view');
 assert.notEqual(levelFor('notebook',['read','execute','write','delete','publish'],true),'manage');
});
test('notification destination: view only, run (Can use) and manage, such as compute_pool', () => {
  assert.deepEqual(operationsFor('notification_destination','run'),['read','execute']);
  assert.ok(operationsFor('notification_destination','manage').includes('grant'));
  assert.throws(() => operationsFor('notification_destination','edit'));
  assert.equal(levelFor('notification_destination',['read','execute']),'run');
  assert.equal(levelFor('notification_destination',['read','execute','write']),null);
});
test('Object Type: Foundry Viewer, Editor and Owner; Editor proposes, approves and applies; only Owner manages access', () => {
  assert.deepEqual(operationsFor('object-type','view'),['read']);
  assert.deepEqual(operationsFor('object-type','edit'),['read','write','propose','approve','invoke']);
  const owner=operationsFor('object-type','manage');
  assert.ok(['grant','delete','publish','propose','approve','invoke'].every(op=>owner.includes(op)));
  assert.ok(!operationsFor('object-type','edit').includes('grant'));
  assert.deepEqual(operationsFor('object-type','MANAGE'),owner);
  for(const level of ['run','use','SELECT','MODIFY','ALL PRIVILEGES','APPLY TAG'] as const)assert.throws(() => operationsFor('object-type',level));
  for(const level of ['view','edit','manage'] as const)assert.equal(levelFor('object-type',operationsFor('object-type',level)),level);
  assert.equal(levelFor('object-type',['read','write']),null);
  assert.equal(levelFor('object-type',['read','write'],true),'view');
  assert.equal(levelFor('object-type',['create','read','write']),null);
});
