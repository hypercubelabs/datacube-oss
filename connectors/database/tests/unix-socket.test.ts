import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { prepareUnixSocket } from '../unix-socket.ts';

test('dead process residual socket is recovered; active socket and common file are preserved', { skip: process.platform === 'win32', timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dc-dat78-socket-'));
  const path = join(directory, 'gate.sock');
  let child: ReturnType<typeof spawn> | undefined;
  let active: net.Server | undefined;
  try {
    await prepareUnixSocket(path);
    child = spawn(process.execPath, ['-e', "const net=require('node:net');const s=net.createServer(c=>c.destroy());s.listen(process.argv[1],()=>process.stdout.write('ready'));", path], { stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = new Promise<void>(resolve => child!.once('exit', () => resolve()));
    await new Promise<void>((resolve, reject) => { child!.stdout!.once('data', () => resolve()); child!.once('error', reject); child!.once('exit', () => reject(new Error('proof server closed early'))); });
    await assert.rejects(prepareUnixSocket(path), /em uso/);
    child.kill('SIGKILL'); await exited; child = undefined;
    assert.equal((await lstat(path)).isSocket(), true);
    await prepareUnixSocket(path);
    await assert.rejects(lstat(path), { code: 'ENOENT' });
    active = net.createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => { active!.once('error', reject); active!.listen(path, resolve); });
    await assert.rejects(prepareUnixSocket(path), /em uso/);
    assert.equal((await lstat(path)).isSocket(), true);
    await new Promise<void>(resolve => active!.close(() => resolve())); active = undefined;
    await writeFile(path, 'preservar');
    await assert.rejects(prepareUnixSocket(path), /não é socket/);
    assert.equal(await readFile(path, 'utf8'), 'preservar');
  } finally {
    child?.kill('SIGKILL');
    if (active) await new Promise<void>(resolve => active!.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
