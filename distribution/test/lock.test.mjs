import test from 'node:test';
import assert from 'node:assert/strict';
import { composeServices, lock as loadLock, read, repository } from './lib/load.mjs';

const digestRef = /^[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$/;

test('each locked image has a SHA-256 digest, version and license', () => {
  const lock = loadLock();
  assert.equal(lock.schema, 1);
  const names = new Set();
  for (const image of lock.images) {
    assert.match(image.ref, digestRef, `${image.name}: ref without digest`);
    assert.ok(image.version && image.license, `${image.name}: missing version and license`);
    assert.ok(!names.has(image.name), `${image.name} repetido`);
    names.add(image.name);
    assert.ok(!/:latest\b/.test(image.ref), `${image.name}: tag latest`);
  }
});

test('Compose images match the locked digests', () => {
  const lock = loadLock();
  const byService = new Map(lock.images.filter(image => image.service).map(image => [image.service, image]));
  const services = composeServices();
  for (const [name, service] of Object.entries(services)) {
    if (service.build) {
      // Image built here: what needs to be fixed is the basis of the Dockerfile (next test).
      assert.match(service.image, /^datacube-(api|dispatcher|gateway|idp|egress|egress-notifications|egress-git|dashboard-renderer):local$/, `${name}: unexpected local image`);
      continue;
    }
    if (['datacube-api:local', 'datacube-dispatcher:local'].includes(service.image)) continue;
    const locked = byService.get(name);
    assert.ok(locked, `${name}: service without entry into the lock`);
    assert.equal(service.image, locked.ref, `${name}: Compose digest differs from lock`);
  }
  for (const [service, image] of byService) {
    if (service === 'api') continue;
    assert.ok(services[service], `lock quotes the service ${service} (${image.name}) that does not exist in Compose`);
  }
});

test('the API Dockerfile uses the locked Node base digest', () => {
  const lock = loadLock();
  const node = lock.images.find(image => image.name === 'node');
  const dockerfile = read('platform/Dockerfile', repository);
  const froms = [...dockerfile.matchAll(/^(?:FROM|ARG NODE_IMAGE=)\s*(\S+)/gm)].map(match => match[1]);
  assert.ok(froms.includes(node.ref), 'ARG NODE_IMAGE shall be the brake node ref');
  const bases = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map(match => match[1]);
  assert.ok(bases.length >= 2, 'multi-stage');
  for (const base of bases) assert.ok(base === '${NODE_IMAGE}' || digestRef.test(base), `FROM without digest: ${base}`);
  // The version matrix says Node 24.24.0.
  assert.equal(node.version, '24.24.0');
  const gateway = read('distribution/gateway.Dockerfile', repository);
  assert.ok(gateway.includes(node.ref));
  assert.ok(gateway.includes(lock.images.find(image => image.name === 'gateway').ref));
  const idp = read('distribution/idp.Dockerfile', repository);
  assert.ok(idp.includes(lock.images.find(image => image.service === 'idp').ref));
  const renderer = read('distribution/dashboard-renderer.Dockerfile', repository);
  assert.ok(renderer.includes(`FROM ${lock.images.find(image => image.name === 'dashboard-chromium').ref}`));
});

test('the Dockerfile runs as a non-root user without build or install scripts', () => {
  const dockerfile = read('platform/Dockerfile', repository);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts/);
});

test('the API build context excludes environment files and secrets', () => {
  const ignore = read('platform/.dockerignore', repository).split('\n').map(line => line.trim());
  for (const pattern of ['**/node_modules', '**/.env*']) assert.ok(ignore.includes(pattern), `.dockerignore without ${pattern}`);
});

test('the gateway uses a pinned base and excludes backend code and secrets', () => {
  const text = read('platform/egress.Dockerfile', repository);
  assert.ok(text.includes(`FROM ${loadLock().images.find(image => image.name === 'node').ref}`));
  assert.match(text, /^USER node$/m);
  assert.ok(!/^RUN|^COPY \.|^COPY .*\/app|npm /m.test(text));
  const service = composeServices().egress;
  assert.equal(service.mem_limit, '256m');
  assert.deepEqual(service.healthcheck.test, ['CMD', 'bash', '/app/egress-health.sh']);
  assert.ok(text.includes('ai/router/src/egress-health.sh'), 'two listeners probe needs to get into the image');
  assert.equal(service.secrets, undefined);
  assert.equal(service.volumes, undefined);
  assert.deepEqual(Object.keys(service.environment).sort(), ['DATACUBE_MODEL_CLOUD_HOSTS', 'NODE_OPTIONS']);
  assert.equal(composeServices().api.environment.DATACUBE_MODEL_EGRESS_PROXY, 'http://egress:8080');
});

test('the notification gateway uses a dedicated allowlist without publishing ports', () => {
  const text = read('platform/egress-notifications.Dockerfile', repository);
  assert.ok(text.includes(`FROM ${loadLock().images.find(image => image.name === 'node').ref}`));
  assert.match(text, /^USER node$/m);
  assert.ok(!/^RUN|^COPY \.|npm /m.test(text));
  const service = composeServices()['egress-notifications'];
  assert.deepEqual(service.healthcheck.test, ['CMD', 'bash', '/app/egress-health.sh', '8080', '--proxy-only']);
  assert.ok(text.includes('ai/router/src/egress-health.sh'));
  assert.equal(service.mem_limit, '128m');
  assert.equal(service.ports, undefined);
  assert.equal(service.secrets, undefined);
  assert.equal(service.volumes, undefined);
  assert.deepEqual(Object.keys(service.environment).sort(), ['DATACUBE_NOTIFICATION_HOSTS', 'NODE_OPTIONS']);
  const api = composeServices().api.environment;
  assert.equal(api.DATACUBE_NOTIFICATION_EGRESS_PROXY, 'http://egress-notifications:8080');
  assert.match(api.DATACUBE_NOTIFICATION_BASE_URL, /^\$\{DATACUBE_PUBLIC_URL:-http:\/\/127\.0\.0\.1:/);
  assert.equal(composeServices().egress.environment.DATACUBE_NOTIFICATION_HOSTS, undefined);
  assert.equal(service.environment.DATACUBE_MODEL_CLOUD_HOSTS, undefined);
});

test('dependency layers survive code-only updates', () => {
  // API: npm ci only receives manifests; code enters later.
  const api = read('platform/Dockerfile', repository);
  assert.match(api, /COPY --from=manifests \/out\/ \.\//);
  // Final image: dependencies in one layer, code in another, then; RUN of folders before two (if not reruns at each code change).
  const runtime = api.slice(api.indexOf('AS runtime'));
  assert.ok(runtime.indexOf('RUN mkdir') < runtime.indexOf('COPY --from=build /app /app'), 'platform/Dockerfile: RUN of folders before copies');
  assert.ok(runtime.indexOf('COPY --from=build /app /app') < runtime.indexOf('COPY . /app'), 'platform/Dockerfile: dependencies before code');
  assert.ok(!api.slice(api.indexOf('AS build'), api.indexOf('AS runtime')).includes('COPY . '), 'platform/Dockerfile: the build step only has manifests and node_modules');
  // Dispatcher: npm ci before platform code; Python libraries before adapters/ and workers/.
  const dispatcher = read('distribution/dispatcher.Dockerfile', repository);
  assert.ok(dispatcher.indexOf('COPY --from=deps /repo/platform /repo/platform') < dispatcher.indexOf('COPY platform/ /repo/platform/'), 'dispatcher: platform dependencies before code');
  for (const later of ['COPY adapters/ /repo/adapters/', 'COPY workers/ /repo/workers/']) {
    assert.ok(dispatcher.indexOf('RUN pip install') < dispatcher.indexOf(later), `dispatcher: Python libraries before ${later}`);
  }
  // Dispatcher context: closed list without the rest of the repository.
  const ignore = read('distribution/dispatcher.Dockerfile.dockerignore', repository).split('\n').map(line => line.trim());
  for (const pattern of ['**', '!platform/**', '!adapters/**', '!workers/**', '**/node_modules', '**/.env*']) assert.ok(ignore.includes(pattern), `dispatcher.Dockerfile.dockerignore without ${pattern}`);
});

test('the Git gateway uses a dedicated allowlist with GitHub enabled by default (DAT-248)', () => {
  const text = read('platform/egress-git.Dockerfile', repository);
  assert.ok(text.includes(`FROM ${loadLock().images.find(image => image.name === 'node').ref}`));
  assert.match(text, /^USER node$/m);
  assert.ok(!/^RUN|^COPY \.|npm /m.test(text));
  const services = composeServices();
  const service = services['egress-git'];
  assert.deepEqual(service.healthcheck.test, ['CMD', 'bash', '/app/egress-health.sh', '8080', '--proxy-only']);
  assert.ok(text.includes('ai/router/src/egress-health.sh'));
  assert.equal(service.mem_limit, '128m');
  assert.equal(service.ports, undefined);
  assert.equal(service.secrets, undefined);
  assert.equal(service.volumes, undefined);
  assert.deepEqual(Object.keys(service.environment).sort(), ['DATACUBE_GIT_HOSTS', 'NODE_OPTIONS']);
  assert.equal(service.environment.DATACUBE_GIT_HOSTS, '${DATACUBE_GIT_HOSTS-github.com}');
  const api = services.api.environment;
  assert.equal(api.DATACUBE_GIT_HOSTS, '${DATACUBE_GIT_HOSTS-github.com}', 'explicit empty list turns Git off');
  assert.equal(api.DATACUBE_GIT_EGRESS_PROXY, 'http://egress-git:8080');
  assert.equal(services.api.depends_on['egress-git'].condition, 'service_healthy');
  assert.equal(services.egress.environment.DATACUBE_GIT_HOSTS, undefined);
  assert.equal(services['egress-notifications'].environment.DATACUBE_GIT_HOSTS, undefined);
});
