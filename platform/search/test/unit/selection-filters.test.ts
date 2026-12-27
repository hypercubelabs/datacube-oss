import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import {searchSelections} from '../../src/selection-filters.ts';
import type {SearchSelectionRequest} from '../../src/selection-filters.ts';

test('public selections: me, duplicates and escape tags have canonical representation',()=>{
 const first=searchSelections({owners:['bob','me','ana'],certifications:['deprecated','certified','certified'],domains:['Finance,Sales','Ops'],locations:['workspace.default','workspace'],tagAny:['domain\\:finance','path\\\\name:approved\\:yes','key:','key','domain\\:finance']},'ana');
 const second=searchSelections({owners:['ana','bob'],certifications:['certified','deprecated'],domains:['Ops','Finance,Sales'],locations:['workspace','workspace.default'],tagAny:['key','key:','path\\\\name:approved:yes','domain\\:finance']},'ana');
 assert.deepEqual(first,second);assert.deepEqual(first.owners,['ana','bob']);assert.equal(first.certifications.length,2);
 assert.ok(first.tagAny.some(t=>t.key==='domain:finance'&&t.value===undefined));
 assert.ok(first.tagAny.some(t=>t.key==='path\\name'&&t.value==='approved:yes'));
 assert.equal(first.tagAny.filter(t=>t.key==='key').length,2,'value difference of empty value');
 const boundary=searchSelections({tagAny:['\\:'.repeat(256)+':'+'\\\\'.repeat(256)]},'ana');
 assert.equal(boundary.tagAny[0]!.key.length,256);assert.equal(boundary.tagAny[0]!.value!.length,256);
});

test('public selections: gross limit, invalid value and incomplete escape are 400',()=>{
 const invalid=[{owners:[]},{owners:Array(21).fill('ana')},{certifications:['other']},{certifications:Array(21).fill('certified')},{domains:[' ']},{domains:['bad\u0000']},{locations:['a.b.c']},{tagAny:[]},{tagAny:['key\\x']},{tagAny:['key\\']},{tagAny:[':value']},{tagAny:['x'.repeat(257)]},{tagAny:['key:'+'x'.repeat(257)]},{tagAny:['x'.repeat(1026)]}] as SearchSelectionRequest[];
 for(const request of invalid)assert.throws(()=>searchSelections(request,'ana'),error=>error instanceof Refusal&&error.status===400);
});
