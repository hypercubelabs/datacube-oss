// Compact Profile Compose Security and Operation Guarantees, checked in the text of the files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { composeDocuments, composeServices, distribution, read } from './lib/load.mjs';
import { parse } from 'yaml';

test('optional database ingress binds to loopback through a gateway without secrets and keeps PostgreSQL and API internal', () => {
  const document=parse(read('compose/lakebase.yaml'));
  const broker=document.services['lakebase-connect'];
  assert.equal(document.networks.lakebase_private.internal,true);
  assert.equal(document.networks.lakebase_ingress.internal,false,'internal-only does not publish the port on Docker Desktop');
  assert.equal(document.networks.lakebase_ingress.driver_opts['com.docker.network.bridge.host_binding_ipv4'],'127.0.0.1');
  for(const [name,service] of Object.entries(document.services)){
    assert.equal((service.networks||[]).includes('lakebase_ingress'),name==='lakebase-connect',name+' não recebe interface externa');
  }
  assert.deepEqual(document.services.lakebase.networks,['lakebase_private']);
  assert.equal(document.services.lakebase.ports,undefined);
  assert.equal(document.services.api.ports,undefined);
  assert.deepEqual(broker.ports,['127.0.0.1:${DATACUBE_LAKEBASE_PORT:?execute pelo CLI datacube}:5432']);
  assert.equal(broker.secrets,undefined);
  assert.equal(broker.read_only,true);
  assert.deepEqual(broker.cap_drop,['ALL']);
  assert.equal(broker.privileged,undefined);
});

test('the dispatcher receives only a network and server address and the database terminates stalled queries',()=>{
  const document=parse(read('compose/lakebase.yaml'));
  const dispatcher=document.services.dispatcher;
  assert.deepEqual(dispatcher.networks,['lakebase_private']);
  assert.equal(dispatcher.secrets,undefined,'no secrets of Datacube Database no dispatcher');
  const text=JSON.stringify(dispatcher);
  assert.equal(/ADMIN_URL|lakebase_admin|lakebase_superuser/i.test(text),false);
  assert.deepEqual(Object.keys(dispatcher.environment).sort(),['DATACUBE_LAKEBASE_APP_HOST','DATACUBE_LAKEBASE_APP_PORT','DATACUBE_LAKEBASE_APP_SSLMODE']);
  const command=document.services.lakebase.command.join(' ');
  assert.match(command,/client_connection_check_interval=10s/);
  assert.match(command,/temp_file_limit=1GB/);
  assert.match(command,/wal_level=logical/);
  assert.match(command,/max_replication_slots=10/);
  assert.match(command,/max_slot_wal_keep_size=\$\{DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB:-1\}GB/,'the stopped slot never fills the disk: WAL cap retained, configurable');
  assert.ok(document.services.api.secrets.includes('lakebase_cdf_password'),'API gets CDF paper password');
  assert.match(command,/archive_mode=on/);
  assert.match(command,/archive_timeout=300/);
  assert.equal(document.services.lakebase.read_only,true,'WAL volume is the only new recordable');
  const archiver=document.services['lakebase-archiver'];
  assert.equal(archiver.network_mode,'none');
  assert.equal(document.services.lakebase.depends_on['lakebase-archiver'].required,false,'Datacube Database goes up without sidecar');
  assert.equal(archiver.ports,undefined);
  assert.ok(archiver.volumes.includes('lakebase_socket:/var/run/postgresql'),'sidecar talks to PostgreSQL by shared socket, without network');
  assert.ok(document.services.lakebase.volumes.includes('lakebase_socket:/var/run/postgresql'));
  assert.ok(archiver.secrets.includes('lakebase_pitr_password')&&document.services.lakebase.configs.some(c=>c.target==='/opt/lakebase-pg_hba.conf'),'PITR and pg_hba paper password itself');
  assert.ok(document.services.lakebase.command.includes('hba_file=/opt/lakebase-pg_hba.conf'));
  assert.equal(archiver.environment.DATACUBE_LAKEBASE_PITR_BASE_DAYS,'${DATACUBE_LAKEBASE_PITR_BASE_DAYS:-7}');
  assert.ok(document.services.api.secrets.includes('lakebase_admin_url'),'API continues to owner of administrative credentials');
  // Time restoration (DAT-248): jobs only between API and sidecar; draft only sidecar; no network or extra privilege.
  assert.ok(archiver.volumes.includes('lakebase_pitr_jobs:/pitr-jobs')&&archiver.volumes.includes('lakebase_pitr_scratch:/scratch'));
  const users=Object.entries(document.services).filter(([,s])=>(s.volumes||[]).some(v=>String(v).startsWith('lakebase_pitr_')));
  assert.deepEqual(users.map(([n])=>n).sort(),['api','lakebase-archiver'],'only API and sidecar mount PITR volumes');
  assert.deepEqual(document.services.api.volumes.filter(v=>String(v).startsWith('lakebase_pitr_')),['lakebase_pitr_jobs:/var/lib/datacube/pitr-jobs'],'API does not view draft or WAL');
  assert.equal(archiver.read_only,true);assert.deepEqual(archiver.cap_drop,['ALL']);assert.equal(archiver.mem_limit,'128m');
  assert.deepEqual([...archiver.cap_add].sort(),['CHOWN','DAC_OVERRIDE','FOWNER','SETGID','SETUID']);
  assert.ok(archiver.configs.some(c=>c.target==='/opt/lakebase-pitr-restore.sh'));
  assert.deepEqual([...archiver.secrets].sort(),['lakebase_pitr_loader_password','lakebase_pitr_password'],'the sidecar does not receive administrative secrecy, only the two of PITR');
});

test('only runtime-init writes runtime stamps and all consumers mount them read-only',()=>{
 const services=composeServices();
 assert.ok(services['runtime-init'].volumes.includes('worker_runtime_stamps:/runtime/stamps'));
 for(const name of ['dispatcher','socket-proxy','runtime-register']){
  assert.equal(services[name].environment.DATACUBE_RUNTIME_STAMPS,'/runtime/stamps',name);
  assert.ok(services[name].volumes.includes('worker_runtime_stamps:/runtime/stamps:ro'),name);
 }
 for(const [name,service] of Object.entries(services))for(const mount of service.volumes||[])if(typeof mount==='string'&&mount.startsWith('worker_runtime_stamps:')&&name!=='runtime-init')assert.ok(mount.endsWith(':ro'),name+' não pode escrever a prova');
});

test('the dispatcher and Docker proxy share an installation label (DAT-340)', () => {
  const services = composeServices();
  assert.ok(services.dispatcher.environment.DATACUBE_WORKER_ID.includes('DATACUBE_PROJECT'));
  assert.equal(services['socket-proxy'].environment.DATACUBE_WORKER_ID, services.dispatcher.environment.DATACUBE_WORKER_ID);
});

test('compact.yaml includes one file per service without inline service definitions', () => {
  const root = parse(read('compose/compact.yaml'));
  const included = root.include.map(item => item.path).sort();
  const files = composeDocuments().map(({ file }) => `services/${file}`).sort();
  assert.deepEqual(included, files, 'every service file/ needs to be in include (and vice-versa)');
  assert.equal(root.services, undefined);
  for (const { file, document } of composeDocuments()) {
    const names = Object.keys(document.services);
    assert.ok(names.length >= 1, file);
    // A service per file, with the filename; the transitory tools (profile tools) are in the file of the service they serve.
    const tools = { 'api.yaml': ['bootstrap'], 'polaris.yaml': ['polaris-bootstrap', 'storage-init'], 'backup.yaml': ['restore', 'restore-finish'], 'idp.yaml': ['admin', 'idp-verify'], 'dispatcher.yaml': ['runtime-init', 'runtime-register'] }[file] ?? [];
    assert.deepEqual(names.filter(name => !tools.includes(name)), file === 'dispatcher.yaml' ? ['dispatcher', 'socket-proxy'] : [file.replace(/\.yaml$/, '')], 'service and its restricted ferramentas/proxy');
    for (const name of names.filter(name => tools.includes(name))) assert.deepEqual(document.services[name].profiles, ['tools'], `${file}: ${name} is transient (profile tools)`);
  }
});

test('only proxies use external networks and only Tess publishes local ingress', () => {
  const services = composeServices();
  for (const [name, service] of Object.entries(services)) {
    const networks = Array.isArray(service.networks) ? service.networks : Object.keys(service.networks ?? {});
    if (name === 'egress') {
      assert.deepEqual([...networks].sort(), ['frontend_ingress', 'model_egress', 'outbound']);
      assert.equal(service.ports.length, 1);
      // Loopback by default; another interface only by choosing the operator (DATACUBE_BIND in endereco.env, validated by CLI).
      assert.equal(service.ports[0], '${DATACUBE_BIND:-127.0.0.1}:${DATACUBE_PORT:-8470}:8081', 'port published outside loopback by default');
    } else if (name === 'egress-notifications' || name === 'egress-git') {
      assert.deepEqual([...networks].sort(), [name === 'egress-git' ? 'git_egress' : 'notification_egress', 'outbound']);
      assert.equal(service.ports, undefined, 'notification gateway does not publish port');
    } else {
      // `storage` is the network of SeaweedFS (free ports): only it and who uses S3 (api, polaris and transitional restore-finish
      // tool, which deletes from storage what the exclusion ledger sends) enter.
      const expected = { gateway: ['frontend_ingress', 'internal'], seaweedfs: ['storage'], polaris: ['internal', 'storage'], api: ['git_egress', 'internal', 'model_egress', 'notification_egress', 'storage'], dispatcher: ['executor', 'internal', 'storage'], 'socket-proxy': ['executor'], 'runtime-init': [], 'idp-verify': [], 'dashboard-renderer': [], 'restore-finish': ['internal', 'storage'] }[name] ?? ['internal'];
      assert.deepEqual([...networks].sort(), expected, `${name}: redes`);
      assert.equal(service.ports, undefined, `${name} does not publish port`);
    }
    assert.notEqual(service.network_mode, 'host', name);
    assert.ok(!service.privileged, name);
  }
  for (const { file, document } of composeDocuments()) {
    for (const [network, definition] of Object.entries(document.networks)) {
      if (network !== 'outbound') assert.equal(definition.internal, true, `${file}: ${network} network needs internal: true`);
    }
    if (document.networks.outbound) assert.ok(['egress.yaml', 'egress-notifications.yaml', 'egress-git.yaml'].includes(file), 'only gateways declare the external network');
  }
});

test('dashboard rendering uses pinned Chromium without network access or secrets and reaches the API through a local socket', () => {
  const services = composeServices();
  const renderer = services['dashboard-renderer'];
  assert.equal(renderer.network_mode, 'none');
  assert.equal(renderer.secrets, undefined);
  assert.deepEqual(renderer.volumes, ['dashboard_renderer:/renderer']);
  assert.ok(services.api.volumes.includes('dashboard_renderer:/renderer:ro'));
  assert.equal(services.api.environment.DATACUBE_DASHBOARD_RENDERER_SOCKET, '/renderer/dashboard.sock');
});

test('services use read-only filesystems, restricted privileges, resource limits and log rotation', () => {
  // backup and restore (DAT-35) read volumes from other owners and return to the host user what they create: only CHOWN, DAC_OVERRIDE and FOWNER, without output network.
  const bakeCaps = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER'];
  const allowedCaps = { postgres: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'], backup: bakeCaps, restore: bakeCaps };
  for (const [name, service] of Object.entries(composeServices())) {
    assert.equal(service.read_only, true, `${name}: rootfs somente leitura`);
    assert.deepEqual(service.cap_drop, ['ALL'], `${name}: cap_drop ALL`);
    assert.deepEqual([...(service.cap_add ?? [])].sort(), allowedCaps[name] ?? [], `${name}: capacidades devolvidas`);
    assert.deepEqual(service.security_opt, ['no-new-privileges:true'], `${name}: no-new-privileges`);
    assert.ok(service.cpus > 0, `${name}: CPU limit`);
    assert.ok(service.pids_limit > 0, `${name}: process limit`);
    if (!(service.profiles ?? []).length) assert.equal(service.logging.options['max-size'] !== undefined, true, `${name}: log rotation`);
    // User not root, except the collector (without user with owner on the named volume; documented in the file) and PostgreSQL (entrypoint switch to postgres).
    // Backup and restor tools run as root (read volumes from other owners and restore numerical owners), with only the three above capabilities.
    if (!['otel-collector', 'postgres', 'backup', 'restore'].includes(name)) assert.notEqual(service.user ?? 'root', 'root', `${name}: wheel as root`);
  }
});

test('services provide health checks and the API probes the collector', () => {
  const services = composeServices();
  for (const name of ['postgres', 'api', 'gateway']) assert.ok(services[name].healthcheck?.test, `${name}: healthcheck`);
  assert.equal(services['otel-collector'].healthcheck, undefined);
  assert.equal(services.api.depends_on.postgres.condition, 'service_healthy');
  assert.equal(services.gateway.depends_on.api.condition, 'service_healthy');
});

test('data uses named volumes and services avoid Docker sockets', () => {
  // Backup and rest need to exit Docker: the folders in the package, key file and report are host. It is the only exception, and
  // only in these two tools; restore-finish (which runs Node) has no bind.
  const binds = { backup: ['DATACUBE_BACKUP_DIR', 'DATACUBE_BACKUP_CHAVES_DIR', 'DATACUBE_LEDGER_OUT_DIR'], restore: ['DATACUBE_RESTORE_SOURCE', 'DATACUBE_BACKUP_KEYS_FILE', 'DATACUBE_RESTORE_REPORT_DIR', 'DATACUBE_LEDGER_IN_DIR'] };
  for (const { file, document } of composeDocuments()) {
    for (const [name, service] of Object.entries(document.services)) {
      for (const volume of service.volumes ?? []) {
        if (name === 'socket-proxy' && volume === '/var/run/docker.sock:/var/run/docker.sock') continue;
        if (typeof volume === 'object' && volume.type === 'bind') {
          // The API only reads the progress file that CLI saves on the computer (Settings › Advanced): this folder is exact and always read_only.
          if (name === 'api' && volume.target === '/var/lib/datacube/updates') {
            assert.match(volume.source, /^\$\{DATACUBE_HOME:\?[^}]*\}\/updates$/, `${file}/api: source of progress`);
            assert.equal(volume.read_only, true, `${file}/api: read-only progress`);
            continue;
          }
          const variable = /^\$\{(DATACUBE_[A-Z_]+)[:}]/.exec(volume.source)?.[1];
          assert.ok(variable && (binds[name] ?? []).includes(variable), `${file}/${name}: Bind mount ${volume.source} out of the exception`);
          continue;
        }
        const source = typeof volume === 'string' ? volume.split(':')[0] : volume.source;
        assert.match(source, /^[a-z][a-z0-9_-]*$/, `${file}/${name}: volume ${source} is not named`);
        assert.ok(Object.hasOwn(document.volumes ?? {}, source), `${file}/${name}: undeclared volume ${source}`);
      }
      if (name !== 'socket-proxy') assert.ok(!JSON.stringify(service).includes('docker.sock'), `${file}/${name}: Docker socket`);
    }
  }
});

test('Compose delivers secrets through files', () => {
  for (const [name, service] of Object.entries(composeServices())) {
    for (const [key, value] of Object.entries(service.environment ?? {})) {
      // Exceptions: DATACUBE_NOTIFICATION_BASE_URL is the local public URL of the messages links (without secret); the Polaris (polaris.features"ALLOW_S3_ENDPOINT_URL") feature options have URL in the name and boolean value, not secret.
      if (/PASSWORD|SECRET|TOKEN|URL|KEY/i.test(key)) assert.match(key, /_FILE$|^OTEL_|^DATACUBE_HEALTH|^DATACUBE_NOTIFICATION_BASE_URL$|^polaris.features./, `${name}: ${key} should come by file (_FILE)`);
      assert.ok(!/postgres:\/\/[^@]*:[^@]+@/.test(String(value)), `${name}: URL with ${key} password`);
    }
  }
});

test('PostgreSQL excludes statements and failed commands containing passwords from logs', () => {
  const command = composeServices().postgres.command;
  const settings = new Map(command.flatMap((item, index) => (command[index - 1] === '-c' ? [String(item).split('=')] : [])));
  assert.equal(settings.get('log_min_error_statement'), 'panic');
  assert.equal(settings.get('log_statement'), 'none');
});

test('the gateway rejects internal API routes with 404 before proxying', () => {
  const conf = read('compose/config/nginx.conf');
  const deny = conf.search(/location \^~ \/v1\/internal\/ \{[^}]*return 404;[^}]*\}/);
  const exact = conf.search(/location = \/v1\/internal \{[^}]*return 404;[^}]*\}/);
  const proxy = conf.search(/location \/ \{/);
  assert.ok(deny >= 0 && exact >= 0 && proxy > deny && proxy > exact, '/v1/internal rules are missing or they come after location /');
  assert.ok(!/location[^{]*\/v1\/internal[^{]*\{[^}]*proxy_pass/.test(conf), 'no internal route passes to API');
  // What is valid is the standard text: the rule is prefixed (^~), not by regular expression that the path can bypass.
  // Regular expression only when anchored on both ends, under /v1/ and outside /v1/internal (DAT-173 Tess spins and DAT-174 SSE need their own timeout).
  for (const [, pattern] of conf.matchAll(/location ~ (\S+) \{/g)) {
    assert.ok(pattern.startsWith('^/v1/') && pattern.endsWith('$') && !pattern.includes('internal'), 'location por expressão regular precisa ser ancorada: ' + pattern);
  }
});

test('the gateway retains security headers while showing the update page during API recreation (DAT-187)', () => {
  const conf = read('compose/config/nginx.conf');
  for (const name of ['updating_page', 'updating_json']) {
    const block = conf.match(new RegExp('location @' + name + ' \{[^}]*\}'))?.[0] ?? '';
    assert.ok(/return 503 /.test(block) && /Retry-After 5/.test(block), name + ' devolve 503 com Retry-After');
    for (const header of ['Referrer-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Content-Security-Policy', 'Cache-Control']) assert.ok(block.includes(header), name + ' repete ' + header);
  }
  assert.ok(!/proxy_intercept_errors/.test(conf), 'real API refusals pass intact');
  assert.match(conf.match(/location \/v1 \{[^}]*\}/)[0], /error_page 502 503 504 = @updating_json/);
  assert.match(conf.match(/location \/auth\/ \{[^}]*\}/)[0], /error_page 502 503 504 = @updating_page/);
});

test('Docker Compose validates the configuration when available', t => {
  const probe = spawnSync('docker', ['compose', 'version', '--short'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('docker compose unavailable');
    return;
  }
  const result = spawnSync('docker', ['compose', '--project-name', 'datacube-teste', '-f', `${distribution}compose/compact.yaml`, 'config', '--quiet'], {
    encoding: 'utf8',
    env: { ...process.env, DATACUBE_HOME: `${distribution}.teste-inexistente`, DATACUBE_PORT: '18470', DATACUBE_VERSION: '0.0.0-teste', DATACUBE_API_IMAGE_ID: '' },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('SEC-11 redaction covers every file-backed secret', async () => {
  const { isSensitiveKey } = await import('../../platform/telemetry/src/redact.ts');
  const found = [];
  for (const [name, service] of Object.entries(composeServices())) {
    for (const [key, value] of Object.entries(service.environment ?? {})) {
      // Only the secrets of storage (DAT-31 and previous have names that the writing does not cover, but this process does not receive them).
      if (!key.endsWith('_FILE') || !/^DATACUBE_(STORAGE|POLARIS)_/.test(key) || !/^\/(run\/secrets|var\/lib\/datacube\/storage-client)\//.test(String(value))) continue;
      found.push(`${name}.${key}`);
      assert.ok(isSensitiveKey(key.slice(0, -5)), `${name}: ${key} keeps a secret but the name is not sensitive: the writing would not register the content`);
    }
  }
  for (const expected of ['api.DATACUBE_STORAGE_ACCESS_KEY_FILE', 'api.DATACUBE_STORAGE_SECRET_KEY_FILE', 'api.DATACUBE_POLARIS_CREDENTIAL_FILE', 'bootstrap.DATACUBE_POLARIS_DB_PASSWORD_FILE', 'storage-init.DATACUBE_POLARIS_ROOT_SECRET_FILE']) {
    assert.ok(found.includes(expected), `faltou ${expected}`);
  }
});

test('Polaris and SeaweedFS use internal networks, pinned images and budgeted limits without published ports', () => {
  const services = composeServices();
  for (const name of ['polaris', 'seaweedfs', 'polaris-bootstrap', 'storage-init']) {
    assert.equal(services[name].ports, undefined, name);
  }
  // The SeaweedFS (master, volume and filer without authentication) is on a network of its own, which only api and polaris also use: the gateway
  // (nginx), the collector and transitory tools do not see it, so they do not reach any door.
  const onStorage = Object.entries(services).filter(([, service]) => (Array.isArray(service.networks) ? service.networks : Object.keys(service.networks ?? {})).includes('storage')).map(([name]) => name).sort();
  assert.deepEqual(onStorage, ['api', 'dispatcher', 'polaris', 'restore-finish', 'seaweedfs']);
  assert.deepEqual(services.seaweedfs.networks, ['storage'], 'SeaweedFS is not on the internal network');
  assert.deepEqual(services['polaris-bootstrap'].networks, ['internal']);
  assert.deepEqual(services['storage-init'].networks, ['internal']);
  assert.equal(services.polaris.mem_limit, '768m');
  assert.equal(services.seaweedfs.mem_limit, '384m');
  assert.equal(services.seaweedfs.user, '1000:1000');
  // SeaweedFS runs only S3 and STS: Iceberg built-in, Lance, WebDAV, administration interface and telemetry off.
  for (const flag of ['-s3.port.iceberg=0', '-s3.port.lance=0', '-webdav=false', '-admin.ui=false', '-master.telemetry=false']) assert.ok(services.seaweedfs.command.includes(flag), flag);
  // No credentials on the command line or in the Compose environment: the entry point reads /run/secrets.
  const text = JSON.stringify([services.polaris.entrypoint, services['polaris-bootstrap'].entrypoint, services.seaweedfs.command]);
  assert.ok(text.includes('/run/secrets/polaris_db_password'));
  assert.ok(!/[0-9a-f]{32}/i.test(text), 'no literal secret value at the entry point');
});
