// doctor: refuses with clear message, only suggests (never changes configuration) and gives the same verdict in sh and PowerShell.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { hasPowerShell, hasShell, okFacts, runPs, runSh, shScript, psScript, tempDir, writeFacts } from './lib/cli.mjs';
import { read } from './lib/load.mjs';

const scenarios = [
  { name: 'tudo certo', facts: {}, status: 0, parity: true, includes: ['Resultado: APROVADO'] },
  { name: 'RAM disponível baixa', facts: { host_available_mib: '500' }, status: 1, parity: true, includes: ['[RECUSADO] RAM disponível: 0,5 GiB', 'precisa de pelo menos 2,3 GiB', 'Feche programas pesados'] },
  { name: 'RAM entre o mínimo e o conforto só avisa', facts: { host_available_mib: '3000' }, status: 0, parity: true, includes: ['[aviso]    RAM disponível: 2,9 GiB', 'sem folga (o confortável é 2 vezes o pico medido: 3,6 GiB)', 'Resultado: APROVADO'] },
  { name: 'instalação no ar não esconde RAM insuficiente', facts: { port_busy: 'yes', port_ours: 'yes', host_available_mib: '300' }, status: 1, parity: true, includes: ['[RECUSADO] RAM disponível: 0,3 GiB', 'Resultado: RECUSADO'] },
  { name: 'pouca RAM com a porta ocupada por outro programa continua recusando', facts: { port_busy: 'yes', port_ours: 'no', host_available_mib: '300' }, status: 1, includes: ['[RECUSADO] RAM disponível: 0,3 GiB', 'em uso por outro programa'] },
  { name: 'teto da VM do Docker baixo (Windows)', facts: { vm_memory_mib: '1800', os_kind: 'windows' }, status: 1, parity: true, includes: ['teto da VM/WSL', 'precisa de 6,0 GiB', '[wsl2]', 'memory=7GB', 'não altera esta configuração'] },
  { name: 'teto da VM do Docker baixo (macOS)', facts: { vm_memory_mib: '1800', os_kind: 'macos' }, status: 1, includes: ['Settings > Resources'] },
  { name: 'disco baixo', facts: { disk_free_gib: '3' }, status: 1, includes: ['Espaço livre em disco: 3 GiB', 'pelo menos 6 GiB'] },
  { name: 'Compose antigo', facts: { compose_version: '2.12.0' }, status: 1, parity: true, includes: ['Docker Compose 2.12.0 é antigo demais', '2.20.0'] },
  { name: 'Compose exatamente no mínimo', facts: { compose_version: '2.20.0' }, status: 0, includes: ['Docker Compose 2.20.0 (mínimo 2.20.0)'] },
  { name: 'Compose ausente', facts: { compose_version: 'unknown' }, status: 1, includes: ['Docker Compose não encontrado'] },
  { name: 'Docker ausente', facts: { docker_present: 'no' }, status: 1, includes: ['Docker não encontrado'] },
  { name: 'Docker parado', facts: { docker_reachable: 'no' }, status: 1, includes: ['não responde', 'Abra o Docker Desktop'] },
  { name: 'porta ocupada por outro programa', facts: { port_busy: 'yes' }, status: 1, parity: true, includes: ['127.0.0.1:8470 está em uso por outro programa', 'DATACUBE_PORT'] },
  { name: 'porta ocupada pela própria instalação', facts: { port_busy: 'yes', port_ours: 'yes' }, status: 0, includes: ['em uso por esta própria instalação'] },
  { name: 'medição indisponível vira aviso, não recusa', facts: { host_available_mib: 'unknown', vm_memory_mib: 'unknown' }, status: 0, parity: true, includes: ['[aviso]    Não consegui medir a RAM', '[aviso]    Não consegui medir o teto'] },
  { name: 'arquitetura não certificada vira aviso', facts: { docker_arch: 'arm64' }, status: 0, includes: ['certificadas só para linux/amd64'] },
  { name: 'vários problemas aparecem juntos', facts: { host_available_mib: '500', disk_free_gib: '1', port_busy: 'yes' }, status: 1, includes: ['RAM disponível', 'Espaço livre', 'porta'].map(word => word === 'porta' ? 'A porta 127.0.0.1:8470' : word) },
];

function facts(dir, overrides) {
  return { DATACUBE_DOCTOR_FACTS: writeFacts(dir, overrides), DATACUBE_HOME: `${dir}/home` };
}

test('shell doctor reports the expected verdict and messages for each scenario', { skip: !hasShell && 'sem sh/bash' }, () => {
  const dir = tempDir();
  for (const scenario of scenarios) {
    const result = runSh(['doctor'], { env: facts(dir, scenario.facts) });
    assert.equal(result.status, scenario.status, `${scenario.name}\n${result.stdout}${result.stderr}`);
    for (const text of scenario.includes) assert.ok(result.stdout.includes(text), `${scenario.name}: falta "${text}"\n${result.stdout}`);
  }
});

test('PowerShell doctor matches shell verdicts and messages line by line', { skip: !(hasPowerShell && hasShell) && 'só no Windows com PowerShell e bash' }, () => {
  const dir = tempDir();
  // Representative subset: Each PowerShell call costs a few seconds.
  for (const scenario of scenarios.filter(scenario => scenario.parity)) {
    const environment = facts(dir, scenario.facts);
    const sh = runSh(['doctor'], { env: environment });
    const ps = runPs(['doctor'], { env: environment });
    assert.equal(ps.status, scenario.status, `${scenario.name} (ps1)\n${ps.stdout}${ps.stderr}`);
    assert.equal(ps.stdout, sh.stdout, `${scenario.name}: ps1 output differs from sh`);
  }
});

test('doctor measures and recommends changes without writing files', { skip: !hasShell && 'sem sh/bash' }, () => {
  const dir = tempDir();
  const environment = facts(dir, { vm_memory_mib: '1000', os_kind: 'windows' });
  const before = readdirSync(dir).sort();
  runSh(['doctor'], { env: environment });
  assert.deepEqual(readdirSync(dir).sort(), before, 'doctor created files');
  // The text cites .wslconfig only as a printed suggestion: no writing command in scripts mentions the file.
  for (const [name, source] of [['datacube.sh', read('cli/datacube.sh')], ['datacube.ps1', read('cli/datacube.ps1')]]) {
    for (const line of source.split('\n')) {
      if (!/wslconfig/i.test(line)) continue;
      assert.ok(/^\s*(#|say |Say |note_)/.test(line), `${name}: line .wslconfig quoting is not only text: ${line.trim()}`);
      assert.ok(!/(>>?|Set-Content|Out-File|WriteAllText|tee)\s/.test(line.replace(/".*"/, '')), `${name}: Write near .wslconfig`);
    }
  }
});

test('both scripts load the same profile requirements', () => {
  const profile = JSON.parse(read('profiles/compact.json'));
  const sh = read('cli/datacube.sh');
  for (const value of [profile.requirements.vmMemoryMiB, profile.requirements.hostAvailableRamMiB, profile.requirements.diskFreeGiB]) {
    // `$8` (awk field) does not count: the value is only worth if it does not come stuck to $, letter, digit or point.
    assert.ok(!new RegExp(`(?<![$\\w.])${value}(?![\\w.])`).test(sh.replace(/#.*$/gm, '')), `datacube.sh repeats the ${value} value instead of reading the profile`);
  }
  assert.ok(sh.includes('profile_value vmMemoryMiB') && read('cli/datacube.ps1').includes('requirements.vmMemoryMiB'));
});

test('CLI files exist for both platforms', () => {
  assert.ok(shScript.endsWith('datacube.sh') && psScript.endsWith('datacube.ps1'));
  assert.ok(read('cli/datacube.cmd').includes('datacube.ps1'));
  assert.equal(Object.keys(okFacts).length, 10);
});

test('port and project validation rejects shell injection', { skip: !hasShell && 'sem sh/bash' }, () => {
  const dir = tempDir();
  const marker = `${dir}/pwned`;
  const bad = [['DATACUBE_PORT', `1; touch ${marker}; :`], ['DATACUBE_PORT', '80'], ['DATACUBE_PORT', '70000'], ['DATACUBE_PORT', '84a70'], ['DATACUBE_PORT', '123456'], ['DATACUBE_PROJECT', 'a'.repeat(56)], ['DATACUBE_PROJECT', 'Nome Ruim'], ['DATACUBE_PROJECT', '$(touch x)']];
  for (const [name, value] of bad) {
    const environment = { ...facts(dir, {}), [name]: value };
    const sh = runSh(['doctor'], { env: environment });
    assert.equal(sh.status, 1, `${name}=${value} (sh)
${sh.stdout}${sh.stderr}`);
    assert.match(sh.stderr, /DATACUBE_(PORT|PROJECT) inválid/);
    assert.ok(!existsSync(marker), 'value was executed');
    if (hasPowerShell) {
      const ps = runPs(['doctor'], { env: environment });
      assert.equal(ps.status, 1, `${name}=${value} (ps1)
${ps.stdout}${ps.stderr}`);
      assert.match(ps.stderr, /DATACUBE_(PORT|PROJECT) inválid/);
    }
  }
  const good = runSh(['doctor'], { env: { ...facts(dir, {}), DATACUBE_PORT: '18470' } });
  assert.equal(good.status, 0);
  assert.match(good.stdout, /127.0.0.1:18470 livre/);
});
