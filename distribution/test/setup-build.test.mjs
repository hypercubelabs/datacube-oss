// Datacube Setup for Windows (distribution/setup/): node.exe exits the official zip and makensis compiles .exe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { nodeVersion, unzipEntry } from '../setup/build.mjs';

/** Minimum Zip (deflate and store), just for the test. */
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, data, method] of files) {
    const body = method === 8 ? deflateRawSync(data) : data;
    const n = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, body);
    centrals.push(central, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('setup extracts node.exe from stored and deflated ZIP entries using the installer Node version', () => {
  const exe = Buffer.from('MZ'.padEnd(5000, 'x'));
  const zip = makeZip([['node-v1/README.md', Buffer.from('leia'), 0], ['node-v1/node.exe', exe, 8]]);
  assert.deepEqual(unzipEntry(zip, 'node-v1/node.exe'), exe);
  assert.equal(unzipEntry(zip, 'node-v1/README.md').toString(), 'leia');
  assert.throws(() => unzipEntry(zip, 'node-v1/npm.cmd'), /não está no zip/);
  assert.match(nodeVersion(), /^\d+\.\d+\.\d+$/);
});

const makensis = spawnSync('makensis', ['-VERSION'], { encoding: 'utf8' });
test('makensis compiles Datacube Setup', { skip: (makensis.error || makensis.status !== 0) && 'makensis não instalado' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'dc-setup-'));
  writeFileSync(join(dir, 'node.exe'), 'MZ');
  writeFileSync(join(dir, 'datacube.mjs'), '// cli');
  const out = join(dir, 'DatacubeSetup-9.9.9.exe');
  const here = new URL('../setup/', import.meta.url).pathname;
  const defines = { VERSION: '9.9.9', NODE_VERSION: '24.0.0', NODE_EXE: join(dir, 'node.exe'), CLI_FILE: join(dir, 'datacube.mjs'), LICENSE_FILE: new URL('../../LICENSE', import.meta.url).pathname, OUT_FILE: out };
  const r = spawnSync('makensis', [...Object.entries(defines).map(([k, v]) => `-D${k}=${v}`), '-V2', '-WX', 'datacube-setup.nsi'], { cwd: here, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(out));
  assert.equal(readFileSync(out).subarray(0, 2).toString(), 'MZ');
});
