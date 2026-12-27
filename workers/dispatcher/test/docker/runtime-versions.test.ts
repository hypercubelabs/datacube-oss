// DAT-110: actual evidence, explicitly selected; no skip and no simulated Docker/banco.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileTypeScript } from '../../../../platform/functions/src/model.ts';
import { createDockerClient } from '../../src/docker-client.ts';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import { dockerSandbox } from '../../src/sandbox.ts';
import { loadProfiles, profileFromAdapter, libsDirsFromEnv } from '../../src/profiles.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const profiles = loadProfiles(root, {libsDirs:libsDirsFromEnv(process.env)});
const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock') }, profiles });
let sandbox: ReturnType<typeof dockerSandbox>;
before(async () => { const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 }); const client = createDockerClient(endpoint); await client.ping(); sandbox = dockerSandbox(client); });
after(async () => { await proxy.close(); });
const run = (engine: string, source: string, options: { language?: 'typescript'; parameters?: Record<string, unknown>; memory?: number; timeout?: number; cpu?: number } = {}) => sandbox({ profile: profiles.find(p => p.engineId === engine)!, attempt: 'rt-' + randomUUID(), worker: 'dat110-runtime-proof', memoryBytes: options.memory ?? 256 * 1024 ** 2, timeoutMs: options.timeout ?? 20000, cpuSeconds: options.cpu ?? 5, outputBytes: 32768, job: { source, entrypoint: 'main', parameters: options.parameters ?? {}, secrets: {}, ...(options.language ? { language: options.language } : {}) } });

test('Python pinned by digest: Real numpy/pandas/pyarrow, unprivileged user and refused network', async () => {
  const result = await run('python-data', 'def main(p,s):\n import numpy,pandas,pyarrow,socket,os\n sock=socket.socket();sock.settimeout(1)\n return {"sum":int(numpy.arange(4).sum()),"libraries":[numpy.__version__,pandas.__version__,pyarrow.__version__],"network":sock.connect_ex(("1.1.1.1",443)),"uid":os.getuid()}');
  assert.equal(result.outcome, 'ok');
  const value = result.value as { sum: number; libraries: string[]; network: number; uid: number };
  assert.deepEqual(value.libraries, ['2.5.3', '3.0.6', '25.0.1']);
  assert.equal(value.sum, 6); assert.notEqual(value.network, 0); assert.equal(value.uid, 10001);
  const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/python-data/adapter.json', import.meta.url), 'utf8'));
  adapter.runtime.image = 'python:3.12';
  assert.throws(() => profileFromAdapter(adapter, root), /digest/);
});

test('TypeScript compiled before sandbox runs in Node 22', async () => {
  const source = await compileTypeScript('export function main(p: {n: number}): {value: number, node: string} { return {value: p.n * 2, node: process.version}; }');
  assert.ok(!source.includes('p: {n: number}'));
  const result = await run('node-22', source, { language: 'typescript', parameters: { n: { type: 'integer', value: '3' } } });
  assert.equal(result.outcome, 'ok');
  assert.equal((result.value as { value: number }).value, 6);
  assert.match((result.value as { node: string }).node, /^v22\./);
});

test('real memory and time limits do not return result of success', async () => {
  const cpu = await run('python-data', 'def main(p,s):\n import os\n os._exit(15)');
  assert.equal(cpu.outcome, 'cpu', 'the supervisor preserves code 15');assert.equal(cpu.value,undefined);
  const memory = await run('python-data', 'def main(p,s):\n blocks=[]\n while True: blocks.append(bytearray(8*1024*1024))', { memory: 128 * 1024 ** 2 });
  assert.equal(memory.outcome, 'oom'); assert.equal(memory.value, undefined);
  const timeout = await run('python-data', 'def main(p,s):\n while True: pass', { timeout: 300, cpu: 10 });
  assert.equal(timeout.outcome, 'timeout'); assert.equal(timeout.value, undefined);
});

test('Legacy definition continues running on the original stdlib image', async () => {
  const legacy=loadProfiles(root,{libs:'trust'}).find(p=>p.engineId==='python-sandbox')!;
  const legacyProxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles:[legacy]});
  try{
    const runner=dockerSandbox(createDockerClient(await legacyProxy.listen({host:'127.0.0.1',port:0})));
    const result=await runner({profile:legacy,attempt:'legacy-'+randomUUID(),worker:'dat110-legacy-proof',memoryBytes:64*1024**2,timeoutMs:10000,cpuSeconds:2,outputBytes:1024,job:{source:'def main(p,s):\n import importlib.util,sys\n return {"value":sum(range(4)),"numpy":importlib.util.find_spec("numpy") is not None,"python":sys.version.split()[0]}',entrypoint:'main',parameters:{},secrets:{}}});
    assert.equal(result.outcome,'ok');assert.deepEqual(result.value,{value:6,numpy:false,python:'3.12.11'});
  }finally{await legacyProxy.close();}
});
