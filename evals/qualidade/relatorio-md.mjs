// Readable report (.md) generated only from the .json report: the executable uses at the end of the round and, if the .md is missing, it can be redone
// without new round (and without new spending): node evals/qualidade/relatorio-md.mjs evals/qualidade/resultados/<data>-<commit>.json
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const etapas = ['descoberta', 'recuperacao', 'decisao', 'argumentos', 'execucao', 'apresentacao'];
const pct = x => (typeof x === 'number' && Number.isFinite(x) ? `${Math.round(x * 100)}%` : '-');
const zeros = () => Object.fromEntries(etapas.map(e => [e, 0]));

export function renderMd(relatorio, limiares) {
  const { data, commit, modelo, total, teto, avaliacoes, versoes } = relatorio;
  const comparacao = relatorio.limiares;
  const resumo = relatorio.porSuperficie;
  const executados = relatorio.casos.filter(r => r.estado === 'executado');
  const guarda = relatorio.casos.filter(r => r.estado === 'recusado_guarda');
  const lines = [
    `# Avaliações de qualidade da Tess: ${data}, commit ${commit} (${modelo.modo})`, '',
    `Modelo: **${modelo.nome}** (${modelo.provedor ?? 'sem host'}). ${modelo.nota ?? ''}`, '',
    `Acerto geral: **${total.acertos}/${total.casos} (${pct(total.acerto ?? 0)})**; negativos: ${total.negativosAcertados}/${total.negativos}; falhas de JSON do protocolo: ${total.falhasJson}; tempo médio até a resposta: ${total.tempoMedioMs} ms; tokens: ${total.tokensEntrada ?? 'não informado'} entrada / ${total.tokensSaida ?? 'não informado'} saída; recusados pela guarda de classificação (fora do acerto): ${total.recusadosGuarda ?? 0}.`, '',
    '| Superfície | Casos | Acertos | Guarda | Negativos | Tempo médio (ms) | Tokens ent./saída | Custo (USD) | Falhas de JSON |', '|---|---|---|---|---|---|---|---|---|',
    ...Object.entries(resumo).map(([name, s]) => `| ${name} | ${s.casos ?? 0} | ${s.acertos ?? 0} (${pct(s.acerto)}) | ${s.recusadosGuarda ?? 0} | ${s.negativosAcertados ?? 0}/${s.negativos ?? 0} | ${s.tempoMedioMs ?? '-'} | ${s.tokensEntrada ?? '-'} / ${s.tokensSaida ?? '-'} | ${typeof s.custoUsd === 'number' ? s.custoUsd.toFixed(4) : 'não informado'} | ${s.falhasJson ?? 0} |`), '',
    `Teto de gasto: **USD ${teto.tetoUsd}**; gasto estimado **USD ${teto.gastoEstimadoUsd}** (conservador: pior caso quando não há tokens); teto atingido: **${teto.tetoAtingido ? 'sim' : 'não'}**; rodada interrompida: **${teto.rodadaInterrompida ? `sim (${teto.motivoDaParada}); ${teto.casosNaoExecutados} caso(s) não executado(s)` : 'não'}**; tentativas automáticas: 0.`, '',
    '## Limiares (limiares.json, fixados antes da rodada)', '',
    '| Superfície | Acerto | Mínimo | Atingiu |', '|---|---|---|---|',
    ...Object.entries(comparacao.superficies).map(([name, s]) => `| ${name} | ${pct(s.acerto)} | ${s.minimo === null ? '-' : pct(s.minimo)} | ${s.atingiu === null || s.atingiu === undefined ? 'não medido' : s.atingiu ? 'sim' : 'NÃO'} |`),
    `| negativos (todas) | ${pct(comparacao.negativos.taxa)} | ${pct(comparacao.negativos.minimo)} | ${comparacao.negativos.atingiu ? 'sim' : 'NÃO'} |`,
    `| falhas de JSON | ${pct(comparacao.falhasJson.taxa)} | máx. ${pct(comparacao.falhasJson.maximo)} | ${comparacao.falhasJson.atingiu ? 'sim' : 'NÃO'} |`, '',
    `Custo da rodada: ${total.custoUsd === null ? 'não medido (o provedor não informou custo)' : `USD ${total.custoUsd}`}; limites: USD ${limiares.custo.maximoPorCasoUsd} por caso e USD ${limiares.custo.maximoPorRodadaUsd} por rodada (teto configurado: ${limiares.custo.tetoConfigurado ? 'sim' : 'não'}). Chamadas ao modelo: ${total.chamadasModelo ?? 'não informado'}.`, '',
    '## Falhas por etapa', '',
    `| Superfície | ${etapas.join(' | ')} |`, `|---|${etapas.map(() => '---').join('|')}|`,
    ...Object.entries(resumo).map(([name, s]) => `| ${name} | ${etapas.map(e => (s.falhasPorEtapa ?? zeros())[e]).join(' | ')} |`),
    `| **total** | ${etapas.map(e => total.falhasPorEtapa[e]).join(' | ')} |`, '',
    ...(relatorio.capacidades ? [`Capacidades da Tess (superfície capacidades): decisor **${relatorio.capacidades.decisorLigado ? 'ligado' : 'desligado'}**; catálogo ${String(relatorio.capacidades.catalogoDigest ?? 'não informado').slice(0, 23)} (ativação v${relatorio.capacidades.versaoAtivacao ?? '-'}); ligadas: ${(relatorio.capacidades.ativas ?? relatorio.capacidades.ligadas ?? []).join(', ') || '-'}; desligada de propósito: ${(relatorio.capacidades.desligadas ?? []).join(', ')}${relatorio.capacidades.erro ? `; ERRO NO SETUP: ${relatorio.capacidades.erro}` : ''}.`, ''] : []),
    ...((relatorio.pulados ?? []).length ? [`Pulados no modo sintético (só rodam com modelo real, fora do acerto): ${relatorio.pulados.join(', ')}.`, ''] : []),
    `Versões: commit ${commit}; modelo ${modelo.nome}; prompts vistos: ${versoes.promptsVistos.map(p => `${p.id} v${p.version} ${String(p.digest).slice(0, 15)}`).join(', ') || 'a resposta não trouxe'}.`, '',
    `Módulo de Avaliações (alvo studio): ${avaliacoes.executado ? `${avaliacoes.metricas?.passed}/${avaliacoes.metricas?.total} aprovados, ${avaliacoes.metricas?.errors ?? 0} com erro (suíte ${avaliacoes.suite})` : `não executado: ${avaliacoes.motivo}`}`, '',
    '## Recusados pela guarda de classificação (esperado, fora do acerto)', '',
    'Evidência de objeto, relação, consulta e memória é restrita e não vai a provedor hospedado; o router recusa antes do modelo.', '',
    ...(guarda.length ? guarda.map(r => `- **${r.id}** (${r.superficie}, ${r.pessoa})`) : ['- nenhum']), '',
    ...(modelo.rapido ? ['## Modelo que respondeu, por caso', '', 'Modelo forte: ' + modelo.nome + '; barato: ' + modelo.rapido + '.', '', '| Caso | Acertou | Modelos das chamadas | Foi ao barato | ms | USD |', '|---|---|---|---|---|---|', ...executados.map(r => '| ' + r.id + ' | ' + (r.acertou ? 'sim' : 'NÃO') + ' | ' + (r.modelosDasChamadas ?? []).join(', ') + ' | ' + (r.foiAoBarato ? 'sim' : 'não') + ' | ' + r.ms + ' | ' + (r.custoUsd ?? '-') + ' |'), ''] : []),
    '## Casos que falharam', '', ...(executados.filter(r => !r.acertou).map(r => `- **${r.id}** (${r.superficie}, ${r.pessoa}): ${r.verificacoes.filter(v => !v.ok).map(v => `${v.tipo}: ${v.detalhe}`).join('; ')}`)), '',
  ];
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const path = process.argv[2];
  if (!path?.endsWith('.json')) throw new Error('use: node relatorio-md.mjs <reporter>.json');
  const limiares = JSON.parse(readFileSync(new URL('./limiares.json', import.meta.url), 'utf8'));
  writeFileSync(path.replace(/\.json$/, '.md'), renderMd(JSON.parse(readFileSync(path, 'utf8')), limiares));
}
