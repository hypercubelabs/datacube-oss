import test from 'node:test';
import assert from 'node:assert/strict';
import {zip,unzip} from '../../src/archive.ts';
test('ZIP confers CRC, path and expansion limit before importing',()=>{
 const good=zip([{name:'ok/a.py',content:Buffer.from('print(1)')}]);assert.equal(unzip(good)[0]!.content.toString(),'print(1)');
 const path=Buffer.from(good);let start=0;while((start=path.indexOf('ok/a.py',start))>=0){path.write('../a.py',start);start+=7;}
 assert.throws(()=>unzip(path));
 const crc=Buffer.from(good),central=crc.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));crc.writeUInt32LE(0,central+16);assert.throws(()=>unzip(crc));
 const bomb=Buffer.from(good);bomb.writeUInt32LE(0x7fffffff,central+24);assert.throws(()=>unzip(bomb));
});
