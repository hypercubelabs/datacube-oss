// F1 (DAT-37) gate report: joins, in one execution only and in the same SHA, the result of the acceptance suite (tests/f1, rapporteur by criterion), the lite script
// (steps a, b and c) and the peak memory per container (docker stats), and connects each SEC criterion to the evidence. Pure functions (receive data) for the power test
// feed them with sabotaged results and prove that a criterion without proof, skip or flunk does NOT come out green.

/**
 * * F1 criteria and the evidence each requires. `lite` lists the steps of the script that also prove it. `scope`: f1 (the runtime proves) or closed (the missing surface is closed).
 * `minTests`: how many tests of the suite (with the id of the criterion in the name) need to have EXECUTADO; below this the criterion becomes partial, even if those who ran
 * passed (test deleted, renamed without id or which failed to run cannot go unnoticed). Equal to the number of tests of sec-NN*.test.ts files: a new test asks for the new account here.
 */
export const criteria = [
  { id: 'F1-SEC-01', title: 'Identidade, tenant e workspace: sessão válida lê; token inválido, tenant B, workspace 2, Principal forjado e revogação são recusados', scope: 'f1', file: 'tests/f1/sec-01.test.ts', minTests: 8, lite: ['a'] },
  { id: 'F1-SEC-02', title: 'Consulta e busca autorizadas: só linhas e colunas permitidas, sem total, filtro e ordem proibidos sem vazamento, índice atrasado não vaza', scope: 'f1', file: 'tests/f1/sec-02.test.ts', minTests: 6, lite: ['a'] },
  { id: 'F1-SEC-03', title: 'Cursor e leitura por página presos a sujeito, política, filtro e ordem; revogação durante a leitura corta a próxima página', scope: 'f1', file: 'tests/f1/sec-03.test.ts', minTests: 5, lite: ['a'] },
  { id: 'F1-SEC-04', title: 'Saída de rede básica: admissão sem host de saída, sandbox sem rota para um destino instrumentado, rede interna sem internet', scope: 'f1', file: 'tests/f1/sec-04.test.ts', minTests: 3, lite: [] },
  { id: 'F1-SEC-05', title: 'Segredos: capacidade curta presa à tentativa, recusas auditadas sem o valor, falha fechada sem a chave do cofre', scope: 'f1', file: 'tests/f1/sec-05.test.ts', minTests: 3, lite: [] },
  { id: 'F1-SEC-06', title: 'Execução isolada: matar o worker dá nova tentativa com fencing maior e uma só publicação; função hostil, limites, saída fora do escopo e revogação antes do commit', scope: 'f1', file: 'tests/f1/sec-06.test.ts', minTests: 5, lite: ['b'] },
  { id: 'F1-SEC-07', title: 'Tess: superfície fechada e sem efeito; texto de dado não vira instrução', scope: 'fechado', file: 'tests/f1/sec-07-tess.test.ts', minTests: 2, lite: [] },
  { id: 'F1-SEC-08', title: 'Ações: superfície fechada e sem efeito; nenhum caminho alternativo escreve em dataset', scope: 'fechado', file: 'tests/f1/sec-08-acoes.test.ts', minTests: 2, lite: [] },
  { id: 'F1-SEC-09', title: 'Exclusão, ledger e restore: o excluído não ressuscita por busca, cursor ou replay; restore isolado volta o checkpoint e o tráfego só abre depois de reconciliar', scope: 'f1', file: 'tests/f1/sec-09.test.ts', minTests: 2, lite: ['c'] },
  { id: 'F1-SEC-10', title: 'Autenticação, escopos e rotas internas: escopo sem política, usuário em /internal/, gateway sem /v1/internal; OAuth, SDK e webhook fechados', scope: 'f1', file: 'tests/f1/sec-10.test.ts', minTests: 7, lite: [] },
  { id: 'F1-SEC-11', title: 'Auditoria e telemetria: trilha correlacionada e mínima, sentinelas fora de logs e traces, falha de trilha impede a escrita', scope: 'f1', file: 'tests/f1/sec-11.test.ts', minTests: 4, lite: [] },
  { id: 'F1-SEC-12', title: 'Importador: superfície fechada e sem efeito; a API não aceita autoridade do cliente', scope: 'fechado', file: 'tests/f1/sec-12-importador.test.ts', minTests: 2, lite: [] },
];

/**
 * * F2 (DAT-52) criteria: the 8 steps of the "delayed" (F2-FLUXO-NN) flow and the SEC criteria of new consumers. `minTests` = number of tests of each tests/f2
 * file (fluxo-NN*.test.ts and sec-NN*.test.ts); F2 report uses the same F1 classifier.
 */
export const criteriaF2 = [
  { id: 'F2-FLUXO-01', title: 'Passo 1, ingestão: CSV físico pt-BR publicado, dedupe por digest e chave, linha inválida em quarentena, adulterado recusado antes de gravar', scope: 'f2', file: 'tests/f2/fluxo-01-ingestao.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-FLUXO-02', title: 'Passo 2, pipeline: versão publicada imutável, execução pelo dispatcher, ciclo e passo desconhecido recusados', scope: 'f2', file: 'tests/f2/fluxo-02-pipeline.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-FLUXO-03', title: 'Passo 3, SQL: consulta salva e executada no DuckDB, mesmo snapshot = mesmo resultado, SQL hostil não executa', scope: 'f2', file: 'tests/f2/fluxo-03-sql.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-FLUXO-04', title: 'Passo 4, ontologia: Order, Customer, Supplier e Delivery projetados dos datasets, derivado sem escrita, objeto proibido = 404', scope: 'f2', file: 'tests/f2/fluxo-04-ontologia.test.ts', minTests: 4, lite: ['a'] },
  { id: 'F2-FLUXO-05', title: 'Passo 5, app: fila e painel mostram só o que o usuário vê, publicado não muda com o rascunho, tabela interna recusada', scope: 'f2', file: 'tests/f2/fluxo-05-app.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-FLUXO-06', title: 'Passo 6, Tess: cita fontes reais e no modo Act só cria ActionProposal; custo e latência registrados', scope: 'f2', file: 'tests/f2/fluxo-06-tess.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-FLUXO-07', title: 'Passo 7, Approve: a pessoa aprova, a ação grava uma vez, reenvio não duplica, Tess e serviço não aprovam', scope: 'f2', file: 'tests/f2/fluxo-07-approve.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-FLUXO-08', title: 'Passo 8, memória: criar, lembrar e esquecer pela API, com tombstone no ledger', scope: 'f2', file: 'tests/f2/fluxo-08-memoria.test.ts', minTests: 3, lite: ['a'] },
  { id: 'F2-SEC-02', title: 'Leitura autorizada em objeto, busca, contagem, memória e texto recuperado', scope: 'f2', file: 'tests/f2/sec-02.test.ts', minTests: 5, lite: ['b'] },
  { id: 'F2-SEC-04', title: 'Saída da Tess: destino fora da lista e provedor bloqueado = zero bytes; decisor Jev/OpenAI e automático desligados (422)', scope: 'f2', file: 'tests/f2/sec-04.test.ts', minTests: 3, lite: [] },
  { id: 'F2-SEC-07', title: 'Tess: fontes certas, ordem escondida não muda capacidade, ferramenta fora da lista e acima do limite recusadas sem efeito', scope: 'f2', file: 'tests/f2/sec-07.test.ts', minTests: 3, lite: [] },
  { id: 'F2-SEC-08', title: 'Ações: Act sem humano, preview/entrada alterados, aprovação de outra proposta e policy revogada recusados; duas submissões = uma aplicação', scope: 'f2', file: 'tests/f2/sec-08.test.ts', minTests: 3, lite: [] },
  { id: 'F2-SEC-09', title: 'Exclusão e restore nos stores novos: RLS forçada, memória e conversa esquecidas não ressuscitam; restore isolado volta sem a memória esquecida', scope: 'f2', file: 'tests/f2/sec-09.test.ts', minTests: 3, lite: ['c'] },
  { id: 'F2-SEC-10', title: 'Rotas novas: 401 sem token ou com token ruim, /internal recusado, outro tenant não vê nada', scope: 'f2', file: 'tests/f2/sec-10.test.ts', minTests: 4, lite: [] },
  { id: 'F2-SEC-11', title: 'Segredo e sentinelas fora de respostas e estado, proibido igual a inexistente, decisões na trilha', scope: 'f2', file: 'tests/f2/sec-11.test.ts', minTests: 4, lite: [] },
  { id: 'F2-SEC-12', title: 'Importador do protótipo: superfície fechada e sem efeito; estado local forjado não é autoridade', scope: 'fechado', file: 'tests/f2/sec-12.test.ts', minTests: 2, lite: [] },
];

export const liteStepsF2 = { a: 'Passo (a): o fluxo "pedidos atrasados" de ponta a ponta', b: 'Passo (b): quem vê o quê', c: 'Passo (c): backup, esquecer memória e restaurar' };

export const phases = {
  f1: { name: 'F1', criteria, liteSteps: null },
  f2: { name: 'F2', criteria: criteriaF2, liteSteps: liteStepsF2 },
};

export const liteSteps = { a: 'Passo (a): quem pode ler o quê', b: 'Passo (b): matar o worker', c: 'Passo (c): backup, excluir, alterar e restaurar' };

const worst = { falhou: 4, ausente: 3, parcial: 2, verde: 1 };

/**
 * * @param suite content of the rapporteur's JSON (tests/f1/reporter.mjs) or null if the suite did not
 * turn @param lite map step -> StepResult (tests/f1/lite/steps.ts) of the steps that ran
 */
export function buildCriteria(suite, lite, defs = criteria, steps = liteSteps) {
  const tests = suite?.tests ?? [];
  return defs.map(criterion => {
    // It only tells how it proves the test that takes the criterion id in the name (`explicit`); a file that did not run any test proves nothing unless it has FALHADO (did not load).
    const mine = tests.filter(test => test.criterion === criterion.id && (test.explicit !== false || test.status === 'failed'));
    const proofs = [];
    const counts = { passed: 0, failed: 0, skipped: 0 };
    for (const test of mine) counts[test.status] += 1;
    if (mine.length === 0) proofs.push({ kind: 'suite', name: `${criterion.file}`, status: 'ausente', detail: 'nenhum teste deste critério rodou na suíte' });
    else if (counts.failed > 0) proofs.push({ kind: 'suite', name: criterion.file, status: 'falhou', detail: `${counts.failed} de ${mine.length} teste(s) falharam: ${mine.filter(test => test.status === 'failed').map(test => test.detail ?? test.name).join('; ').slice(0, 300)}` });
    else if (counts.skipped > 0) proofs.push({ kind: 'suite', name: criterion.file, status: 'parcial', detail: `${counts.skipped} de ${mine.length} teste(s) pulados: ${[...new Set(mine.filter(test => test.status === 'skipped').map(test => test.detail ?? 'sem motivo'))].join('; ').slice(0, 300)}` });
    else if (counts.passed === 0) proofs.push({ kind: 'suite', name: criterion.file, status: 'ausente', detail: 'nenhum teste deste critério foi executado' });
    else if (counts.passed < criterion.minTests) proofs.push({ kind: 'suite', name: criterion.file, status: 'parcial', detail: `só ${counts.passed} de ${criterion.minTests} teste(s) esperados foram executados` });
    else proofs.push({ kind: 'suite', name: criterion.file, status: 'verde', detail: `${counts.passed} teste(s) passaram` });
    for (const step of criterion.lite) {
      const result = lite[step];
      if (!result) proofs.push({ kind: 'lite', name: steps[step], status: 'ausente', detail: 'o roteiro lite não rodou este passo' });
      else if (result.status === 'failed') proofs.push({ kind: 'lite', name: steps[step], status: 'falhou', detail: result.checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail ?? 'falhou'}`).join('; ').slice(0, 300) });
      else if (result.status === 'skipped') proofs.push({ kind: 'lite', name: steps[step], status: 'parcial', detail: result.reason ?? 'pulado' });
      else proofs.push({ kind: 'lite', name: steps[step], status: 'verde', detail: `${result.checks.length} conferência(s) passaram` });
    }
    const status = proofs.reduce((current, proof) => (worst[proof.status] > worst[current] ? proof.status : current), 'verde');
    return { id: criterion.id, title: criterion.title, scope: criterion.scope, file: criterion.file, minTests: criterion.minTests, status, proofs, tests: { total: mine.length, ...counts } };
  });
}

const units = { B: 1, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3 };
const toBytes = text => {
  const match = /^([\d.]+)\s*([A-Za-z]+)$/.exec(String(text).trim());
  if (!match) return null;
  const factor = units[match[2].toUpperCase()];
  return factor ? Number(match[1]) * factor : null;
};
const mib = bytes => Math.round(bytes / 1024 / 1024);

/** Container group in the report: installation in use, step restoration (c), test emitter, test container or dispatcher sandbox. */
export function groupOf(name, project) {
  // The test container is datacube-gate-<pid>-<n> (digit only); the restored container is <project>-gate-<service>-<n>.
  if (/^datacube-gate-\d+-\d+$/.test(name)) return 'teste';
  if (new RegExp(`^${project}-gate-`).test(name)) return 'restaurada';
  if (new RegExp(`^${project}-idp-teste-`).test(name)) return 'idp-teste';
  if (new RegExp(`^${project}-modelo-sintetico-`).test(name)) return 'modelo-sintetico';
  if (new RegExp(`^${project}-`).test(name)) return 'instalacao';
  if (/^dc-/.test(name)) return 'sandbox';
  return 'outro';
}

/** Peak per container and peak TOTAL (the sum of containers in the same sampling round; a round starts again when a name repeats). */
export function memoryOf(csv, project = 'datacube', limits = {}) {
  const peaks = new Map();
  let round = new Map();
  let totalPeak = 0;
  let samples = 0;
  const close = () => {
    let sum = 0;
    for (const used of round.values()) sum += used;
    totalPeak = Math.max(totalPeak, sum);
    round = new Map();
  };
  for (const line of csv.split('\n')) {
    const [name, usage] = line.split(';');
    if (!name || !usage) continue;
    const [used, limit] = usage.split('/');
    const usedBytes = toBytes(used ?? '');
    const limitBytes = toBytes(limit ?? '');
    if (usedBytes === null || limitBytes === null) continue;
    if (round.has(name)) close();
    round.set(name, usedBytes);
    samples += 1;
    const entry = peaks.get(name) ?? { peak: 0, limit: limitBytes };
    entry.peak = Math.max(entry.peak, usedBytes);
    entry.limit = limitBytes;
    peaks.set(name, entry);
  }
  close();
  const service = name => name.replace(new RegExp(`^${project}(-gate)?-`), '').replace(/-\d+$/, '');
  const rows = [...peaks.entries()].map(([name, entry]) => ({
    container: name, group: groupOf(name, project), service: service(name), peakMiB: mib(entry.peak), limitMiB: mib(entry.limit), percent: Math.round((entry.peak / entry.limit) * 100),
    budgetMiB: limits[service(name)] ?? null,
  })).sort((a, b) => b.peakMiB - a.peakMiB);
  const installation = rows.filter(row => row.group === 'instalacao');
  return {
    samples, rows,
    installationPeakSumMiB: installation.reduce((total, row) => total + row.peakMiB, 0),
    totalPeakMiB: mib(totalPeak),
  };
}

/** Tess cost and latency recorded by the tests (F1_STATE/f2-world.json). "not measured" when the provider did not inform: never an invented number. */
export function tessOf(world) {
  const metrics = world?.tessMetrics ?? [];
  const sum = key => (metrics.some(item => typeof item[key] === 'number') ? metrics.reduce((total, item) => total + (typeof item[key] === 'number' ? item[key] : 0), 0) : null);
  const latencies = metrics.map(item => item.ms).sort((a, b) => a - b);
  const costs = metrics.filter(item => typeof item.costUsd === 'string');
  return {
    calls: metrics.length,
    latencyMs: latencies.length ? { min: latencies[0], median: latencies[Math.floor(latencies.length / 2)], max: latencies.at(-1) } : 'não medido',
    inputTokens: sum('inputTokens') ?? 'não medido',
    outputTokens: sum('outputTokens') ?? 'não medido',
    costUsd: costs.length ? costs.map(item => item.costUsd).join(' + ') : 'não medido',
    costKind: costs.length ? [...new Set(costs.map(item => item.costKind ?? 'sem tipo'))].join(', ') : 'não medido',
    note: 'Modelo SINTÉTICO do runner (sem chave real): latência é do caminho da API até o destino sintético, custo é o preço cadastrado (zero). Qualidade em português e custo real de provedor: não medidos.',
  };
}

export const limitsF2 = [
  'Contêiner comum compartilha o kernel do host: o isolamento do worker limita o estrago de uma função mal escrita, não é resistência a invasor com exploit de kernel (workers/README.md).',
  'A API aceita, durante a janela do portão, o emissor de tokens de TESTE (compose/gate/f2.yaml) para qualquer tenant; o portão roda numa instalação de ensaio e a API volta ao normal no fim.',
  'A Tess usa um modelo SINTÉTICO do runner (sem chave real): o portão prova roteamento, política, fontes, recusas e bytes, não qualidade de resposta, custo real de provedor nem modelo local (llama.cpp) em CPU.',
  'Decisores Jev/OpenAI e modo automático seguem desligados (F3): a prova é a superfície fechada (422). SEC-12 é só superfície fechada: não há importação do protótipo.',
  'Itens não cobertos e pendências explícitas estão em specs/security/F2-ACCEPTANCE.md; nenhuma rota inexistente foi trocada por teste falso-verde.',
  'Os números de memória são picos medidos no runner (docker stats a cada segundo) com a suíte rodando: servem para o orçamento, não são o consumo em repouso. Tetos F2: 5376 MiB.',
  'Aprovação técnica do modelo exige revisão independente e o avanço de fase exige aceite humano (o portão da F2 não bloqueia); as verificações automáticas não substituem nenhum dos dois.',
];

const icon = { verde: 'verde', parcial: 'PARCIAL', falhou: 'FALHOU', ausente: 'AUSENTE' };

export function buildReport({ sha, headSha, runId, runAttempt, repository, suite, lite, memory, profileLimitMiB, phase = 'f1', world = null }) {
  const def = phases[phase];
  const stepTitles = def.liteSteps ?? liteSteps;
  const rows = buildCriteria(suite, lite, def.criteria, stepTitles);
  const failed = rows.filter(row => row.status === 'falhou').length;
  const green = rows.filter(row => row.status === 'verde').length;
  const pass = rows.every(row => row.status === 'verde');
  const run = runId ? { runId, runAttempt, url: repository ? `https://github.com/${repository}/actions/runs/${runId}` : null } : null;
  return {
    schema: 1,
    phase: def.name,
    result: pass ? 'passou' : failed > 0 ? 'reprovou' : 'incompleto',
    sha: sha ?? null, headSha: headSha ?? null, run,
    generatedAt: new Date().toISOString(),
    totals: { criteria: rows.length, green, failed, other: rows.length - green - failed },
    criteria: rows,
    lite: Object.fromEntries(Object.entries(stepTitles).map(([step, title]) => [step, lite[step] ? { title, status: lite[step].status, seconds: lite[step].seconds, checks: lite[step].checks, ...(lite[step].reason ? { reason: lite[step].reason } : {}) } : { title, status: 'ausente' }])),
    memory: memory ? { ...memory, profileLimitMiB: profileLimitMiB ?? null } : null,
    tess: phase === 'f2' ? tessOf(world) : null,
    limits: phase === 'f2' ? limitsF2 : [
      'Contêiner comum compartilha o kernel do host: o isolamento do worker limita o estrago de uma função mal escrita, não é resistência a invasor com exploit de kernel (workers/README.md).',
      'A instalação compacta ainda não traz o IdP (Dex) nem o serviço dispatcher: o portão usa um emissor de tokens de TESTE (compose/gate/f1.yaml) e sobe o dispatcher de produção em processo, com o proxy restrito do Docker.',
      'Tess, Ações, SDK/OAuth/webhook e importador só têm a prova de superfície fechada e sem efeito; os ensaios funcionais deles são bloqueadores de ativação da F2 e da F3.',
      'Os números de memória são picos medidos no runner (docker stats a cada segundo) com a suíte rodando: servem para o orçamento, não são o consumo em repouso.',
      'Aprovação técnica do modelo exige revisão independente e o avanço de fase exige aceite humano; as verificações automáticas não substituem nenhum dos dois.',
    ],
  };
}

export function toMarkdown(report) {
  const lines = [];
  const where = report.run?.url ? `[execução ${report.run.runId}](${report.run.url})` : report.run ? `execução ${report.run.runId}` : 'execução local';
  lines.push(`## Portão ${report.phase ?? 'F1'}: ${report.result === 'passou' ? 'PASSOU' : report.result === 'reprovou' ? 'REPROVOU' : 'INCOMPLETO'}`);
  lines.push('');
  lines.push(`SHA \`${report.sha ?? 'desconhecido'}\`${report.headSha && report.headSha !== report.sha ? ` (cabeça da PR \`${report.headSha}\`)` : ''} · ${where} · ${report.totals.green} de ${report.totals.criteria} critérios verdes.`);
  lines.push('');
  lines.push('| Critério | Resultado | Provas | Evidência |');
  lines.push('|---|---|---|---|');
  for (const row of report.criteria) {
    const proofs = row.proofs.map(proof => `${proof.kind === 'suite' ? 'suíte' : 'roteiro'}: ${icon[proof.status]}${proof.status === 'verde' ? '' : ` (${proof.detail})`}`).join('<br>');
    lines.push(`| **${row.id}** ${row.scope === 'fechado' ? '(superfície fechada) ' : ''}${row.title} | ${icon[row.status]} | ${proofs} | \`${row.file}\` |`);
  }
  lines.push('');
  lines.push('### Roteiro lite');
  lines.push('');
  for (const info of Object.values(report.lite)) {
    lines.push(`- **${info.title}**: ${info.status === 'passed' ? 'passou' : info.status === 'failed' ? 'NÃO PASSOU' : info.status === 'skipped' ? `pulado (${info.reason ?? 'sem motivo'})` : 'não rodou'}${info.seconds ? ` em ${info.seconds} s` : ''}`);
    for (const check of info.checks ?? []) lines.push(`  - ${check.ok ? 'ok' : '**FALHOU**'}: ${check.name}${check.ok ? '' : ` (${check.detail ?? ''})`}`);
  }
  lines.push('');
  if (report.tess) {
    lines.push('### Tess: custo e latência');
    lines.push('');
    lines.push(`${report.tess.calls} chamada(s) medidas. Latência (ms): ${typeof report.tess.latencyMs === 'string' ? report.tess.latencyMs : `mín ${report.tess.latencyMs.min}, mediana ${report.tess.latencyMs.median}, máx ${report.tess.latencyMs.max}`}. Tokens: entrada ${report.tess.inputTokens}, saída ${report.tess.outputTokens}. Custo (USD): ${report.tess.costUsd} (${report.tess.costKind}).`);
    lines.push(`${report.tess.note}`);
    lines.push('');
  }
  lines.push('### Memória (pico por contêiner, docker stats a cada segundo)');
  lines.push('');
  if (report.memory && report.memory.rows.length > 0) {
    lines.push(`${report.memory.samples} amostras. Pico da instalação (soma dos picos dos serviços): **${report.memory.installationPeakSumMiB} MiB**${report.memory.profileLimitMiB ? ` (tetos do perfil: ${report.memory.profileLimitMiB} MiB)` : ''}. Pico do total de contêineres ao mesmo tempo: **${report.memory.totalPeakMiB} MiB**.`);
    lines.push('');
    lines.push('| Contêiner | Grupo | Pico (MiB) | Teto (MiB) | % do teto | Orçamento do perfil (MiB) |');
    lines.push('|---|---|---:|---:|---:|---:|');
    for (const row of report.memory.rows) lines.push(`| ${row.container} | ${row.group} | ${row.peakMiB} | ${row.limitMiB} | ${row.percent}% | ${row.budgetMiB ?? '-'} |`);
  } else {
    lines.push('Sem amostras de memória nesta execução.');
  }
  lines.push('');
  lines.push('### Limites');
  lines.push('');
  for (const limit of report.limits) lines.push(`- ${limit}`);
  lines.push('');
  return lines.join('\n');
}
