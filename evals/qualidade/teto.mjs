// Spending cap for runs with a real model (DAT-172). The runner and tests share this offline calculation.
// Charge each call at the rates below. If token counts are unavailable, use the highest rates for the estimated
// input and maximum output. Stop before any case that could exceed the remaining budget.
// Stop on an invalid key (401), a billing error (402), insufficient_quota (429) or three consecutive 5xx failures.
// The runner makes no automatic retries and sets maxCalls to 1.

/**
 * Conservative estimates in USD per million tokens. The runner does not fetch current prices.
 * Before a paid run, check https://platform.openai.com/docs/pricing and raise these estimates if needed.
 * DATACUBE_EVAL_PRICE_IN and DATACUBE_EVAL_PRICE_OUT override the rates. Low estimates understate spending.
 */
export const PRECOS = {
  'gpt-6.1-terra': { entrada: 15, saida: 60 },
  // DAT-176 T4.4. Estimate the lower-cost decision model at one fifth of the rate above.
  // Override with DATACUBE_EVAL_FAST_PRICE_IN and DATACUBE_EVAL_FAST_PRICE_OUT as needed.
  'gpt-6-luna': { entrada: 3, saida: 12 },
  '*': { entrada: 15, saida: 60 },
};

export function precoDe(modelo, ambiente = {}) {
  const base = PRECOS[modelo] ?? PRECOS['*'];
  const entrada = ambiente.DATACUBE_EVAL_PRICE_IN !== undefined && ambiente.DATACUBE_EVAL_PRICE_IN !== '' ? Number(ambiente.DATACUBE_EVAL_PRICE_IN) : base.entrada;
  const saida = ambiente.DATACUBE_EVAL_PRICE_OUT !== undefined && ambiente.DATACUBE_EVAL_PRICE_OUT !== '' ? Number(ambiente.DATACUBE_EVAL_PRICE_OUT) : base.saida;
  if (!Number.isFinite(entrada) || !Number.isFinite(saida) || entrada < 0 || saida < 0) throw new Error('invalid price');
  return { entrada, saida };
}
/** The highest price between the table and the model (used in the worst case). */
export function piorPreco(preco) {
  const todos = [...Object.values(PRECOS), preco];
  return { entrada: Math.max(...todos.map(p => p.entrada)), saida: Math.max(...todos.map(p => p.saida)) };
}

export const erroDeCobranca = (status, raw = '') => (status === 401 && /invalid_api_key|incorrect api key|insufficient|billing/i.test(raw)) || status === 402 || (status === 429 && /insufficient_quota/i.test(raw)) || /insufficient_quota|billing_hard_limit|exceeded your current quota/i.test(raw);

export function criarTeto({ tetoUsd, preco, falhas5xxSeguidas = 3 }) {
  const pior = piorPreco(preco);
  let gasto = 0;
  let parou = false;
  let motivo = null;
  let causa = null;
  let seguidas = 0;
  const usd = (entrada, saida, p) => (entrada / 1e6) * p.entrada + (saida / 1e6) * p.saida;
  return {
    tetoUsd,
    get gastoUsd() { return Number(gasto.toFixed(6)); },
    get parou() { return parou; },
    get motivo() { return motivo; },
    /** 'teto', 'cowhite' or 'failures': only 'teto' means that the spending limit has been reached. */
    get causa() { return causa; },
    /** Worst case of a case: x calls (estimated entrance + maximum output) at the highest price. */
    piorCaso: ({ chamadas, entradaTokens, saidaTokens }) => chamadas * usd(entradaTokens, saidaTokens, pior),
    /** Cost of a case: by counting tokens when the provider informed; if not by the worst case. */
    custoDe({ entrada, saida }, piorCasoUsd) {
      return Number.isFinite(entrada) && Number.isFinite(saida) ? { usd: usd(entrada, saida, preco), medido: true } : { usd: piorCasoUsd, medido: false };
    },
    /** Can you start a case whose worst case is `piorCasoUsd`? */
    podeExecutar(piorCasoUsd) {
      if (parou) return false;
      if (gasto + piorCasoUsd > tetoUsd) { parou = true; causa = 'teto'; motivo = `teto de USD ${tetoUsd}: gasto estimado ${gasto.toFixed(4)} + pior caso do próximo caso ${piorCasoUsd.toFixed(4)}`; return false; }
      return true;
    },
    registrar(valorUsd) { gasto += valorUsd; },
    /** Call after each case: for the round in charge/quota error or after 5xx failures followed. */
    observar(status, raw) {
      if (erroDeCobranca(status, raw)) { parou = true; causa = 'cobranca'; motivo = `erro de cobrança ou cota (HTTP ${status}): rodada interrompida sem nova tentativa`; return; }
      seguidas = status === 0 || status >= 500 ? seguidas + 1 : 0;
      if (seguidas >= falhas5xxSeguidas) { parou = true; causa = 'falhas'; motivo = `${seguidas} falhas seguidas do provedor/API: rodada interrompida`; }
    },
  };
}
