// Expensive limit proof (DAT-172): with a high fake price the executor for before case N, marks the rest as not executed and never passes from the limit. Rotate: node --test evals/qualidade/teto.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { criarTeto, erroDeCobranca, precoDe, piorPreco } from './teto.mjs';

const caso = { chamadas: 1, entradaTokens: 12000, saidaTokens: 2048 };

test('with a high false price the executor for before case N and the expense never goes past the limit', () => {
  const preco = { entrada: 100, saida: 100 }; // USD 100 per million tokens (false, high)
  const teto = criarTeto({ tetoUsd: 10, preco });
  const piorCaso = teto.piorCaso(caso); // 14048 tokens * 100 / 1e6 = 1,4048
  assert.ok(Math.abs(piorCaso - 1.4048) < 1e-9);
  let executados = 0;
  for (let n = 1; n <= 20; n += 1) {
    if (!teto.podeExecutar(piorCaso)) break;
    teto.registrar(teto.custoDe({ entrada: 5000, saida: 500 }, piorCaso).usd); // 0,55 per case, measured
    executados += 1;
  }
  // expense 0.55 per case: case 17 would require 16*0.55 + 1.4048 = 10.2048 > 10, then for before case 17
  assert.equal(executados, 16);
  assert.equal(teto.parou, true);
  assert.match(teto.motivo, /teto de USD 10/);
  assert.ok(teto.gastoUsd <= 10);
});

test('Unknown cost counts for the worst case at the highest price of the table', () => {
  const preco = { entrada: 1, saida: 2 };
  const teto = criarTeto({ tetoUsd: 20, preco });
  const pior = teto.piorCaso(caso);
  const custo = teto.custoDe({ entrada: null, saida: null }, pior);
  assert.equal(custo.medido, false);
  assert.equal(custo.usd, pior);
  assert.deepEqual(piorPreco(preco), { entrada: 15, saida: 60 });
});

test('401 provider (invalid key), 402 and 429 with insufficient_quota stop the round in the first occurrence', () => {
  for (const [status, raw] of [[401, '{"error":{"code":"invalid_api_key"}}'], [402, ''], [429, '{"error":{"code":"insufficient_quota"}}']]) {
    const teto = criarTeto({ tetoUsd: 20, preco: precoDe('x', {}) });
    teto.observar(status, raw);
    assert.equal(teto.parou, true, `${status}`);
    assert.equal(teto.podeExecutar(0), false);
  }
  assert.equal(erroDeCobranca(429, '{"error":"rate limit"}'), false);
  const teto = criarTeto({ tetoUsd: 20, preco: precoDe('x', {}) });
  teto.observar(429, 'rate limit');
  assert.equal(teto.parou, false);
});

test('three 5xx failures followed stop the round; one success zeros the count', () => {
  const teto = criarTeto({ tetoUsd: 20, preco: precoDe('x', {}) });
  teto.observar(503, ''); teto.observar(200, ''); teto.observar(503, ''); teto.observar(503, '');
  assert.equal(teto.parou, false);
  teto.observar(500, '');
  assert.equal(teto.parou, true);
});

test('401 gateway (token expired) is not recovery error', async () => {
  const { erroDeCobranca } = await import('./teto.mjs');
  assert.equal(erroDeCobranca(401, '{"code":"unauthenticated"}'), false);
});
