// Docker's proxy policy in pure functions: the closed call list and the exact body of create.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ATTEMPT_LABEL, MIN_MEMORY_BYTES, WORKER_LABEL, buildCreateBody, matchRoute, validateCreateBody } from '../../src/docker-policy.ts';
import { loadProfiles, profileFromAdapter } from '../../src/profiles.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const allProfiles = loadProfiles(root, { libs: 'trust' });
const profile = allProfiles.find(candidate => candidate.engineId === 'python-sandbox');
const id = 'a'.repeat(64);
const valid = (memory = 128 * 1024 * 1024) => buildCreateBody(profile!, { memoryBytes: memory, worker: 'worker-1' }, 'att-1');
const verdict = (body: unknown) => validateCreateBody(body, [profile!]);
const reasonOf = (body: unknown): string => {
  const result = verdict(body);
  assert.ok(!result.ok, 'I was hoping you\'d say no.');
  return result.ok ? '' : result.reason;
};
const clone = (): any => JSON.parse(JSON.stringify(valid()));

test('the profile comes from the versioned adaptive: image by digest, user not root, worker only reading', () => {
  assert.equal(profile!.engineId, 'python-sandbox');
  assert.match(profile!.image, /^python@sha256:[a-f0-9]{64}$/);
  assert.ok(profile!.image.endsWith(`@${profile!.digest}`));
  assert.match(profile!.user, /^[1-9][0-9]*:[1-9][0-9]*$/);
  assert.ok(profile!.workerDir.replaceAll('\\', '/').endsWith('/workers/python'));
});

test('profile: mobile tag, root, divergent digest and empty command do not enter', () => {
  const adapter = JSON.parse(JSON.stringify({ schema: 1, engine: { id: 'x', dialect: 'x', runtimeDigest: profile!.digest }, runtime: { image: profile!.image, platform: 'linux/amd64', workerDir: 'workers/python', mountPoint: '/opt/w', command: ['python', 'w.py'], user: '10001:10001' }, sandbox: { pidsLimit: 8, tmpfsBytes: 1024, maxMemoryBytes: 1024, nanoCpus: 1, stdinMaxBytes: 1024, stderrTailBytes: 1 } }));
  assert.ok(profileFromAdapter(adapter, root));
  const mutate = (change: (value: any) => void) => { const copy = JSON.parse(JSON.stringify(adapter)); change(copy); return () => profileFromAdapter(copy, root); };
  assert.throws(mutate(a => { a.runtime.image = 'python:3.12'; }), /digest/);
  assert.throws(mutate(a => { a.runtime.image = `python@sha256:${'1'.repeat(64)}`; }), /digest/);
  assert.throws(mutate(a => { a.runtime.user = '0:0'; }), /root/);
  assert.throws(mutate(a => { a.runtime.user = 'root'; }), /root/);
  assert.throws(mutate(a => { a.runtime.command = []; }), /command/);
  assert.throws(mutate(a => { a.sandbox.pidsLimit = 0; }), /pidsLimit/);
  assert.throws(mutate(a => { a.schema = 2; }), /formato/);
});

test('sandbox body: network none, rootfs read only, without capabilities, without privilege, limits and a RO assembly', () => {
  const body: any = valid();
  assert.deepEqual([body.HostConfig.NetworkMode, body.NetworkDisabled, body.HostConfig.ReadonlyRootfs, body.HostConfig.CapDrop, body.HostConfig.Privileged], ['none', true, true, ['ALL'], false]);
  assert.deepEqual(body.HostConfig.SecurityOpt, ['no-new-privileges:true']);
  assert.ok(body.HostConfig.PidsLimit > 0 && body.HostConfig.Memory === body.HostConfig.MemorySwap && body.HostConfig.NanoCpus > 0);
  assert.equal(body.HostConfig.Binds.length, 1);
  assert.match(body.HostConfig.Binds[0], /:\/opt\/datacube-worker:ro$/);
  assert.match(body.HostConfig.Tmpfs['/tmp'], /^rw,noexec,nosuid,nodev,size=\d+,uid=10001,gid=10001,mode=700$/);
  assert.deepEqual(body.HostConfig.LogConfig, { Type: 'none' });
  // Init as PID 1: Without it the kernel ignores the SIGXCPU of the CPU limit and the burst turned into a generic SIGKILL.
  assert.equal(body.HostConfig.Init, true);
  assert.notEqual(body.User, 'root');
  assert.ok(!JSON.stringify(body).includes('docker.sock'));
  assert.deepEqual(Object.keys(body.Labels).sort(), [ATTEMPT_LABEL, WORKER_LABEL, 'datacube.managed'].sort());
  // Parameters and secrets do not exist in the container body: they enter only by default input.
  assert.ok(body.OpenStdin && body.StdinOnce && !JSON.stringify(body).includes('secret'));
});

test('the body mounted by the dispatcher is accepted; memory between the floor and the limit of the profile', () => {
  assert.ok(verdict(valid()).ok);
  assert.ok(verdict(valid(MIN_MEMORY_BYTES)).ok);
  assert.ok(verdict(valid(profile!.sandbox.maxMemoryBytes)).ok);
  assert.equal(reasonOf(valid(MIN_MEMORY_BYTES - 1)), 'memory_out_of_range');
  assert.equal(reasonOf(valid(profile!.sandbox.maxMemoryBytes + 1)), 'memory_out_of_range');
});

test('any deviation of the body is refused: image, privilege, network, assemblies, capabilities, user, pid/ipc, devices, tmpfs...', () => {
  const cases: Array<[string, (body: any) => void, string]> = [
    ['imagem de outro lugar', b => { b.Image = 'alpine:latest'; }, 'image_not_allowed'],
    ['imagem por tag', b => { b.Image = 'python:3.12'; }, 'image_not_allowed'],
    ['privilegiado', b => { b.HostConfig.Privileged = true; }, 'body_differs:HostConfig.Privileged'],
    ['rede host', b => { b.HostConfig.NetworkMode = 'host'; }, 'body_differs:HostConfig.NetworkMode'],
    ['rede bridge', b => { b.HostConfig.NetworkMode = 'bridge'; }, 'body_differs:HostConfig.NetworkMode'],
    ['rede ligada', b => { b.NetworkDisabled = false; }, 'body_differs:NetworkDisabled'],
    ['rootfs gravável', b => { b.HostConfig.ReadonlyRootfs = false; }, 'body_differs:HostConfig.ReadonlyRootfs'],
    ['capability extra', b => { b.HostConfig.CapAdd = ['SYS_ADMIN']; }, 'body_differs:HostConfig.CapAdd'],
    ['sem CapDrop', b => { b.HostConfig.CapDrop = []; }, 'body_differs:HostConfig.CapDrop'],
    ['CapDrop parcial', b => { b.HostConfig.CapDrop = ['NET_RAW']; }, 'body_differs:HostConfig.CapDrop'],
    ['sem no-new-privileges', b => { b.HostConfig.SecurityOpt = []; }, 'body_differs:HostConfig.SecurityOpt'],
    ['seccomp desligado', b => { b.HostConfig.SecurityOpt = ['no-new-privileges:true', 'seccomp=unconfined']; }, 'body_differs:HostConfig.SecurityOpt'],
    ['apparmor desligado', b => { b.HostConfig.SecurityOpt = ['apparmor=unconfined']; }, 'body_differs:HostConfig.SecurityOpt'],
    ['socket do Docker montado', b => { b.HostConfig.Binds.push('/var/run/docker.sock:/var/run/docker.sock'); }, 'body_differs:HostConfig.Binds'],
    ['raiz do host montada', b => { b.HostConfig.Binds = ['/:/host']; }, 'body_differs:HostConfig.Binds'],
    ['worker gravável', b => { b.HostConfig.Binds[0] = b.HostConfig.Binds[0].replace(/:ro$/, ':rw'); }, 'body_differs:HostConfig.Binds'],
    ['sem montagens', b => { b.HostConfig.Binds = []; }, 'body_differs:HostConfig.Binds'],
    ['volume nomeado', b => { b.Volumes = { '/dados': {} }; }, 'body_differs:Volumes'],
    ['mount estruturado', b => { b.HostConfig.Mounts = [{ Type: 'bind', Source: '/', Target: '/h' }]; }, 'body_differs:HostConfig.Mounts'],
    ['usuário root', b => { b.User = '0:0'; }, 'body_differs:User'],
    ['usuário vazio', b => { b.User = ''; }, 'body_differs:User'],
    ['pid do host', b => { b.HostConfig.PidMode = 'host'; }, 'body_differs:HostConfig.PidMode'],
    ['ipc do host', b => { b.HostConfig.IpcMode = 'host'; }, 'body_differs:HostConfig.IpcMode'],
    ['userns do host', b => { b.HostConfig.UsernsMode = 'host'; }, 'body_differs:HostConfig.UsernsMode'],
    ['dispositivos', b => { b.HostConfig.Devices = [{ PathOnHost: '/dev/sda', PathInContainer: '/dev/sda', CgroupPermissions: 'rwm' }]; }, 'body_differs:HostConfig.Devices'],
    ['sysctl', b => { b.HostConfig.Sysctls = { 'net.ipv4.ip_forward': '1' }; }, 'body_differs:HostConfig.Sysctls'],
    ['cgroup pai', b => { b.HostConfig.CgroupParent = '/'; }, 'body_differs:HostConfig.CgroupParent'],
    ['runtime outro', b => { b.HostConfig.Runtime = 'runc-custom'; }, 'body_differs:HostConfig.Runtime'],
    ['hosts extras', b => { b.HostConfig.ExtraHosts = ['metadata:169.254.169.254']; }, 'body_differs:HostConfig.ExtraHosts'],
    ['dns', b => { b.HostConfig.Dns = ['1.1.1.1']; }, 'body_differs:HostConfig.Dns'],
    ['portas publicadas', b => { b.HostConfig.PortBindings = { '80/tcp': [{ HostPort: '80' }] }; }, 'body_differs:HostConfig.PortBindings'],
    ['publica todas as portas', b => { b.HostConfig.PublishAllPorts = true; }, 'body_differs:HostConfig.PublishAllPorts'],
    ['tmpfs executável', b => { b.HostConfig.Tmpfs['/tmp'] = 'rw,size=16777216'; }, 'body_differs:HostConfig.Tmpfs./tmp'],
    ['tmpfs extra', b => { b.HostConfig.Tmpfs['/dados'] = 'rw'; }, 'body_differs:HostConfig.Tmpfs./dados'],
    ['log em arquivo', b => { b.HostConfig.LogConfig = { Type: 'json-file' }; }, 'body_differs:HostConfig.LogConfig.Type'],
    ['remoção automática', b => { b.HostConfig.AutoRemove = true; }, 'body_differs:HostConfig.AutoRemove'],
    ['sem init (o Python viraria PID 1)', b => { b.HostConfig.Init = false; }, 'body_differs:HostConfig.Init'],
    ['init ausente', b => { delete b.HostConfig.Init; }, 'body_differs:HostConfig.Init'],
    ['sem limite de processos', b => { b.HostConfig.PidsLimit = 0; }, 'body_differs:HostConfig.PidsLimit'],
    ['limite de processos alto', b => { b.HostConfig.PidsLimit = 100_000; }, 'body_differs:HostConfig.PidsLimit'],
    ['swap extra', b => { b.HostConfig.MemorySwap = b.HostConfig.Memory * 2; }, 'body_differs:HostConfig.MemorySwap'],
    ['cpu ilimitada', b => { b.HostConfig.NanoCpus = 0; }, 'body_differs:HostConfig.NanoCpus'],
    ['ulimits soltos', b => { b.HostConfig.Ulimits = []; }, 'body_differs:HostConfig.Ulimits'],
    ['comando trocado', b => { b.Cmd = ['sh', '-c', 'id']; }, 'body_differs:Cmd'],
    ['comando acrescido', b => { b.Cmd = [...b.Cmd, '--extra']; }, 'body_differs:Cmd'],
    ['entrypoint', b => { b.Entrypoint = ['/bin/sh']; }, 'body_differs:Entrypoint'],
    ['entrypoint da imagem herdado (sem a anulação)', b => { delete b.Entrypoint; }, 'body_differs:Entrypoint'],
    ['variável de ambiente extra', b => { b.Env.push('SEGREDO=1'); }, 'body_differs:Env'],
    ['diretório de trabalho', b => { b.WorkingDir = '/'; }, 'body_differs:WorkingDir'],
    ['sem tty/stdin', b => { b.OpenStdin = false; }, 'body_differs:OpenStdin'],
    ['tty', b => { b.Tty = true; }, 'body_differs:Tty'],
    ['portas expostas', b => { b.ExposedPorts = { '80/tcp': {} }; }, 'body_differs:ExposedPorts'],
    ['healthcheck', b => { b.Healthcheck = { Test: ['CMD', 'true'] }; }, 'body_differs:Healthcheck'],
    ['rótulo extra', b => { b.Labels.extra = '1'; }, 'body_differs:Labels.extra'],
    ['sem rótulo gerenciado', b => { delete b.Labels['datacube.managed']; }, 'body_differs:Labels.datacube.managed'],
    ['rótulo da tentativa inválido', b => { b.Labels[ATTEMPT_LABEL] = '../x'; }, 'label_invalid'],
    ['sem rótulo da instância', b => { delete b.Labels[WORKER_LABEL]; }, 'label_invalid'],
    ['memória em texto', b => { b.HostConfig.Memory = '134217728'; }, 'memory_out_of_range'],
    ['memória fracionária', b => { b.HostConfig.Memory = 1.5e8 + 0.5; }, 'memory_out_of_range'],
  ];
  for (const [name, change, reason] of cases) {
    const body = clone();
    change(body);
    assert.equal(reasonOf(body), reason, name);
  }
  for (const junk of [null, 'texto', 42, [], {}]) assert.ok(!verdict(junk).ok, JSON.stringify(junk));
});

test('closed call list: only the necessary passes, in the exact form', () => {
  const ok: Array<[string, string]> = [
    ['GET', '/_ping'], ['HEAD', '/_ping'], ['GET', '/v1.43/_ping'],
    ['POST', '/containers/create?name=dc-att-1&platform=linux/amd64'], ['POST', '/v1.47/containers/create'],
    ['POST', `/containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=1`], ['POST', `/containers/${id}/start`],
    ['POST', `/containers/${id}/wait?condition=not-running`], ['POST', `/containers/${id}/wait`], ['POST', `/containers/${id}/kill?signal=KILL`], ['POST', `/containers/${id}/kill`],
    ['GET', `/containers/${id}/json`], ['DELETE', `/containers/${id}?force=1&v=1`], ['DELETE', `/v1.43/containers/${id.slice(0, 12)}?force=true`],
  ];
  for (const [method, url] of ok) assert.ok(matchRoute(method, url), `${method} ${url}`);
  assert.deepEqual(matchRoute('POST', '/containers/create?name=dc-att-1'), { kind: 'create', name: 'dc-att-1' });
  assert.deepEqual(matchRoute('POST', `/containers/${id}/kill`), { kind: 'container', action: 'kill', id });
  const denied: Array<[string, string]> = [
    ['GET', '/info'], ['GET', '/version'], ['GET', '/containers/json'], ['GET', '/containers/json?all=1'], ['GET', '/images/json'], ['POST', '/images/create?fromImage=alpine'],
    ['POST', '/build'], ['GET', '/events'], ['GET', '/system/df'], ['POST', '/containers/prune'], ['POST', '/networks/create'], ['GET', '/networks'], ['POST', '/volumes/create'],
    ['GET', '/swarm'], ['POST', '/swarm/init'], ['GET', '/plugins'], ['POST', '/exec/abc/start'], ['POST', '/session'], ['GET', '/secrets'], ['GET', '/services'], ['GET', '/nodes'],
    ['POST', `/containers/${id}/exec`], ['GET', `/containers/${id}/logs`], ['PUT', `/containers/${id}/archive?path=/`], ['GET', `/containers/${id}/archive?path=/`], ['POST', `/containers/${id}/update`],
    ['POST', `/containers/${id}/stop`], ['POST', `/containers/${id}/restart`], ['POST', `/containers/${id}/pause`], ['POST', `/containers/${id}/rename?name=x`], ['POST', `/containers/${id}/resize`],
    ['GET', `/containers/${id}/top`], ['GET', `/containers/${id}/stats`], ['GET', `/containers/${id}/export`], ['GET', `/containers/${id}/changes`], ['POST', `/containers/${id}/commit`],
    ['GET', `/containers/${id}/attach/ws`], ['POST', `/containers/${id}/attach?stream=1&stdin=1&stdout=1`], ['POST', `/containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=1&logs=1`],
    ['GET', `/containers/${id}/kill`], ['POST', `/containers/${id}/start?detachKeys=x`], ['POST', `/containers/${id}/kill?signal=HUP`], ['POST', `/containers/${id}/kill?signal=TERM`],
    ['DELETE', `/containers/${id}?force=0`], ['DELETE', `/containers/${id}?link=1`], ['DELETE', `/containers/${id}?v=1&force=1&x=1`], ['POST', `/containers/${id}/wait?condition=bogus`],
    ['GET', `/containers/${id}/json?size=1`], ['POST', '/containers/create?name=host'], ['POST', '/containers/create?name=dc-../x'], ['POST', '/containers/create?platform=linux/arm64'], ['POST', '/containers/create?x=1'],
    ['GET', '/containers/create'], ['PUT', '/containers/create'], ['POST', '/containers/abc/start'], ['POST', '/containers/ZZZZZZZZZZZZ/start'], ['POST', `/containers/${id}0/start`],
    ['POST', `/containers/${id}/../${id}/start`], ['POST', `/containers//${id}/start`], ['POST', `/containers/%61${id.slice(1)}/start`], ['POST', '/containers/create%3Fname=x'], ['POST', `/v1.4/containers/${id}/start`],
    ['POST', `/v9/containers/${id}/start`], ['POST', `/containers/${id}/start#fragmento`], ['GET', '/_ping#x'], ['POST', '/containers/create#?name=dc-x'], ['POST', `containers/${id}/start`], ['POST', ''], ['POST', '*'], ['CONNECT', 'docker:2375'], ['TRACE', '/_ping'], ['DELETE', '/_ping'], ['POST', '/_ping'],
  ];
  for (const [method, url] of denied) assert.equal(matchRoute(method, url), null, `${method} ${url}`);
});

test('container listing itself: with the exact filter only by managed label and instance', () => {
  const filters = (value: unknown) => encodeURIComponent(JSON.stringify(value));
  const good = `/containers/json?all=1&filters=${filters({ label: ['datacube.managed=1', 'datacube.worker=worker-1'] })}`;
  assert.deepEqual(matchRoute('GET', good), { kind: 'list', worker: 'worker-1' });
  assert.ok(matchRoute('GET', `/v1.43${good}`));
  for (const bad of [
    `/containers/json?all=1&filters=${filters({ label: ['datacube.managed=1'] })}`,
    `/containers/json?all=1&filters=${filters({ label: ['x=1', 'datacube.worker=w'] })}`,
    `/containers/json?all=1&filters=${filters({ label: ['datacube.managed=1', 'datacube.worker=w'], status: ['running'] })}`,
    `/containers/json?all=1&filters=${filters({ label: ['datacube.managed=1', 'datacube.worker=../w'] })}`,
    `/containers/json?all=0&filters=${filters({ label: ['datacube.managed=1', 'datacube.worker=w'] })}`,
    `/containers/json?all=1&filters=${filters({ label: ['datacube.managed=1', 'datacube.worker=w'] })}&size=1`,
    '/containers/json?all=1&filters=não-json',
    '/containers/json?all=1',
  ]) assert.equal(matchRoute('GET', bad), null, bad);
  assert.equal(matchRoute('POST', good), null);
});

test('sandbox body cancels image ENTRYPOINT and rotates profile command as is', () => {
  const body: any = valid();
  assert.deepEqual(body.Entrypoint, []);
  assert.deepEqual(body.Cmd, profile!.command);
});
