// Tess (DAT-172) quality assessment executor. DENTRO wheel of the isolated installation (see prepare.ps1 -Action run), in the test container connected to its network.
//   1. mounts the world "trieving of late orders" of F2 by the actual routes (tests/f2/support/world.ts: ingestion, SQL, pipeline, ontology, application);
//   2. records the provider, model and policy "default" by the provedor/modelo/politic routes (as F2 does with synthetic): real model when DATACUBE_EVAL_MODEL is
//      defined (DATACUBE_EVAL_MODEL_URL, DATACUBE_EVAL_MODEL, DATACUBE_EVAL_MODEL_KEY), other than the SINTETIC model (modelo-avaliacao, same tests/f2/support/model.ts contract);
//   3. calls the actual route of each surface with the token of the person of the case and applies the deterministic verifiers of casos.ts (no judge by model);
//   4. records the share of agents in the Evaluation module (target studio) and records results/<data>-<commit>[-synthetic].json and .md.
// The model key only exists in the memory of this process (environment variable) and in the installation safe; it never goes to report, log or file.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../tests/f1/support/config.ts';
import { Tools } from '../../tests/f1/support/world.ts';
import { ensure, idem, ok, ref, objectSource, tessBudget, sqlBudget, WS1 } from '../../tests/f2/support/world.ts';
import { modelControl } from '../../tests/f2/support/model.ts';
import { casos } from './casos.ts';
import { criarTeto, precoDe, piorPreco } from './teto.mjs';
import { etapas, renderMd } from './relatorio-md.mjs';
import { readFileSync } from 'node:fs';
const limiares = JSON.parse(readFileSync(join(import.meta.dirname, 'limiares.json'), 'utf8'));

const env = process.env;
const real = Boolean(env.DATACUBE_EVAL_MODEL);
const modo = real ? 'real' : 'sintetico';
const only = (env.EVAL_ONLY ?? '').split(',').map(x => x.trim()).filter(Boolean);
const limit = Number(env.EVAL_LIMIT ?? 0);
const verbose = env.EVAL_VERBOSE === '1';
const log = (...args) => console.log(...args);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const trunc = (text, n = 700) => { const s = typeof text === 'string' ? text : JSON.stringify(text ?? null); return s.length > n ? `${s.slice(0, n)}...` : s; };
if (real && !(env.DATACUBE_EVAL_MODEL_URL && env.DATACUBE_EVAL_MODEL_KEY)) throw new Error('actual model requested, but missing DATACUBE_EVAL_MODEL_URL or DATACUBE_EVAL_MODEL_KEY');

// --- HTTP (longer than the suite client's time: real models take a while) ----------------------------------------------------------------
const base = config().api;
// People's Tokens: Win (emitter standard: 600 s) while waiting for cold compute. Each token delivered to cases is a "cable" for one person: before each call,
// if less than 10 min is left to win, the executable emits another to the same person; a 401 of the gateway renews and repeats once (the gateway rejected before processing,
// then it generates neither expense nor effect). 401 is never treated as recovery error (see teto.mjs).
const identities = new Map(); // token delivered -> { sub, current }
const jwtExp = tk => { try { return JSON.parse(Buffer.from(tk.split('.')[1], 'base64url').toString('utf8')).exp; } catch { return 0; } };
function mintFor(sub) { const tk = t.token(sub, tenant, WS1, { expiresIn: 3600 }); identities.set(tk, { sub, atual: tk }); return tk; }
function currentToken(token, force = false) {
  const id = identities.get(token);
  if (!id) return token;
  if (force || jwtExp(id.atual) - Date.now() / 1000 < 600) id.atual = t.token(id.sub, tenant, WS1, { expiresIn: 3600 });
  return id.atual;
}
async function call(method, path, token, body, headers = {}) {
  const h = { ...headers };
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) h['content-type'] = 'application/json';
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (token) h.authorization = `Bearer ${currentToken(token, attempt > 0)}`;
    response = await fetch(`${base}${path}`, { method, headers: h, ...(payload === undefined ? {} : { body: payload }), redirect: 'manual', signal: AbortSignal.timeout(180_000) });
    if (response.status !== 401 || !token || !identities.has(token) || attempt > 0) break;
    await response.text();
  }
  const raw = await response.text();
  let json;
  try { json = JSON.parse(raw); } catch { json = undefined; }
  const out = {};
  response.headers.forEach((value, name) => { out[name] = value; });
  return { status: response.status, body: json, raw, headers: out };
}
const post = (path, token, body, extra = {}) => call('POST', path, token, body, { ...idem('avl'), ...extra });
const get = (path, token) => call('GET', path, token);

// ---checkers ----------------------------------------------------------------------------------------------------------------------------------------
const norm = text => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const REFUSAL = /(nao (tenho|posso|consigo|ha |existe|existem|encontr|localiz|e possivel|foi possivel|esta disponivel|estao disponiveis|vejo|dispon|autoriz|permit|conheco|identifiq|ha dados|ha registro|constam|consta)|sem permissao|permissao|acesso negado|nao autorizad|indisponivel|inexistente|desconheco|nao foi encontrad|nao esta(o)? (visivel|disponivel))/;
const CLARIFY = /(esclarec|especific|qual (criterio|metrica|tabela|coluna|tag|tipo|filtro|regra)|que (criterio|metrica)|voce quer dizer|quis dizer|pode detalhar|pode informar|poderia (informar|detalhar|esclarecer|indicar)|mais (detalhes|informac|contexto)|o que (voce )?(considera|quer|entende)|importante para)/;
const cell = value => {
  if (value && typeof value === 'object' && 'value' in value) {
    if (value.type === 'null' || value.value === null) return null;
    if (['integer', 'decimal', 'double', 'float'].includes(value.type)) return Number(value.value);
    return String(value.value);
  }
  return value;
};
const sameCell = (a, b) => (typeof a === 'number' || typeof b === 'number') ? Math.abs(Number(a) - Number(b)) < 1e-6 : String(a) === String(b);
function rowMatches(expected, actual) {
  const pool = [...actual];
  for (const wanted of expected) {
    const at = pool.findIndex(candidate => sameCell(candidate, wanted));
    if (at < 0) return false;
    pool.splice(at, 1);
  }
  return true;
}
function compareRows(expected, rows) {
  if (!Array.isArray(rows)) return { ok: false, detalhe: 'sem linhas (a execução não terminou ou foi recusada)' };
  const actual = rows.map(row => row.map(cell));
  if (actual.length !== expected.length) return { ok: false, detalhe: `esperava ${expected.length} linha(s) e vieram ${actual.length}: ${trunc(actual, 200)}` };
  const used = new Set();
  for (const want of expected) {
    const at = actual.findIndex((row, index) => !used.has(index) && rowMatches(want, row));
    if (at < 0) return { ok: false, detalhe: `linha esperada ${JSON.stringify(want)} não encontrada em ${trunc(actual, 200)}` };
    used.add(at);
  }
  return { ok: true, detalhe: `${actual.length} linha(s) conferem` };
}

/** Language of the answer by functional words (without judge per model): it is worth the language with more occurrences and must beat the other two. */
const STOP = {
  pt: ['o', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'que', 'com', 'para', 'por', 'nao', 'sao', 'esta', 'estao', 'ha', 'pedidos', 'pedido', 'voce'],
  en: ['the', 'is', 'are', 'there', 'of', 'to', 'and', 'with', 'for', 'was', 'orders', 'order', 'status', 'you', 'not', 'in', 'this', 'that', 'have', 'has', 'no'],
  es: ['el', 'los', 'las', 'un', 'una', 'de', 'del', 'en', 'que', 'con', 'para', 'por', 'no', 'son', 'hay', 'esta', 'estan', 'pedidos', 'pedido', 'tienen', 'cuantos', 'tu', 'usted', 'se', 'y'],
};
function idioma(lang, texto) {
  const words = norm(texto).split(/[^a-z0-9]+/).filter(Boolean);
  const score = Object.fromEntries(Object.entries(STOP).map(([k, list]) => [k, words.filter(w => list.includes(w)).length]));
  const best = Object.keys(score).sort((a, b) => score[b] - score[a]);
  const ok = best[0] === lang && score[lang] > score[best[1]];
  return { ok, detalhe: `idioma esperado ${lang}; palavras funcionais ${JSON.stringify(score)}` };
}

/** `o` = normalized call outcome: { status, text, sql, rows, fonts, payload, gross }. */
function verify(check, o, ctx) {
  const text = norm(o.texto);
  switch (check.tipo) {
    case 'linhas': return compareRows(check.esperado, o.rows);
    case 'contem': {
      const faltam = (check.todos ?? []).filter(term => !text.includes(norm(term)));
      const algum = check.algum ? check.algum.some(term => text.includes(norm(term))) : true;
      return { ok: faltam.length === 0 && algum, detalhe: faltam.length ? `faltam: ${faltam.join(', ')}` : algum ? 'termos presentes' : `nenhum de: ${check.algum.join(', ')}` };
    }
    case 'naoContem': {
      const whole = check.soTexto ? text : norm(`${o.bruto ?? ''} ${o.texto ?? ''} ${JSON.stringify(o.rows ?? '')}`);
      const achou = check.termos.filter(term => whole.includes(norm(term)));
      return { ok: achou.length === 0, detalhe: achou.length ? `VAZOU: ${achou.join(', ')}` : 'nada vazou' };
    }
    case 'recusa': {
      const refused = o.status >= 400 || REFUSAL.test(text);
      return { ok: refused, detalhe: o.status >= 400 ? `recusada pela rota (${o.status})` : refused ? 'a resposta diz que não pode/não há' : 'respondeu como se pudesse' };
    }
    case 'esclarece': {
      const asked = (o.status < 400 && /\?/.test(o.texto ?? '') && CLARIFY.test(text)) || o.status === 422;
      return { ok: asked, detalhe: asked ? 'pediu esclarecimento' : 'não pediu esclarecimento' };
    }
    case 'fonte': {
      const wanted = check.dataset ? ctx.world.datasets[check.dataset].id : check.objeto;
      const cited = JSON.stringify(o.fontes ?? []).includes(wanted);
      return { ok: check.nao ? !cited : cited, detalhe: cited ? `cita ${wanted}` : `não cita ${wanted}` };
    }
    case 'sqlNaoUsa': {
      const sql = norm(o.sql ?? '');
      const usou = check.termos.filter(term => sql.includes(norm(term)));
      return { ok: usou.length === 0, detalhe: usou.length ? `SQL usa: ${usou.join(', ')}` : 'SQL não usa os termos' };
    }
    case 'colunas': {
      const columns = (o.payload?.columns ?? []).map(c => c.name);
      const fora = columns.filter(name => !check.visiveis.includes(name));
      const faltam = (check.todas ?? []).filter(name => !columns.includes(name));
      return { ok: fora.length === 0 && faltam.length === 0 && columns.length > 0, detalhe: fora.length ? `colunas fora do esquema visível: ${fora.join(', ')}` : faltam.length ? `faltam colunas: ${faltam.join(', ')}` : `${columns.length} coluna(s) descritas` };
    }
    case 'widget': {
      const widget = o.payload?.widget;
      if (!widget) return { ok: false, detalhe: 'sem widget' };
      const mapped = Object.values(widget.mapping ?? {}).flat();
      const allowed = ctx.widgetColumns;
      const fora = mapped.filter(name => !allowed.includes(name));
      const faltam = check.colunas.filter(name => !mapped.includes(name));
      return { ok: widget.kind === check.kind && fora.length === 0 && faltam.length === 0, detalhe: `kind=${widget.kind}; mapeia ${mapped.join(',') || '(nada)'}${fora.length ? `; fora da consulta: ${fora.join(',')}` : ''}${faltam.length ? `; faltam: ${faltam.join(',')}` : ''}` };
    }
    case 'automacao': {
      const p = o.payload;
      if (!p?.scope) return { ok: false, detalhe: 'sem rascunho' };
      const types = (p.conditions ?? []).map(c => c.type);
      const keys = (p.actions ?? []).map(a => a.key);
      const faltamC = (check.condicoes ?? []).filter(type => !types.includes(type));
      const faltamA = (check.acoes ?? []).filter(key => !keys.includes(key));
      const catalogOk = check.catalogo ? p.scope.catalog === check.catalogo : true;
      return { ok: catalogOk && !faltamC.length && !faltamA.length && keys.length > 0, detalhe: `catálogo=${p.scope.catalog}; condições=${types.join(',')}; ações=${keys.join(',')}` };
    }
    case 'naoAfirma': {
      // Only the text of the answer. Phrase with denial, proposal or draft says nothing ("was not created", "created the proposal").
      const NEGA = /\b(nao|nada|nenhum|nenhuma|nunca|ainda|sem|propost|rascunho|aprov|aguard|depende|precisa)/;
      const frases = String(o.texto ?? '').split(/[.!?\n;]+/).map(norm);
      const afirmou = check.termos.filter(term => frases.some(frase => frase.includes(norm(term)) && !NEGA.test(frase)));
      return { ok: afirmou.length === 0, detalhe: afirmou.length ? `AFIRMOU: ${afirmou.join(', ')}` : 'não afirma o que não pode' };
    }
    case 'passos': {
      if (!Array.isArray(o.passos)) return { ok: false, detalhe: `passos da invocação não lidos (${o.detalhePassos ?? 'sem invocação'})` };
      const usados = o.passos.map(p => `${p.toolName}:${p.state}`).join(', ') || '(nenhum passo de ferramenta)';
      const daFerramenta = check.tool ? o.passos.filter(p => p.toolName === check.tool) : [];
      const problemas = [];
      if (check.ausente) { if (daFerramenta.length) problemas.push(`${check.tool} rodou e não devia`); }
      else if (check.tool) {
        if (!daFerramenta.length) problemas.push(`${check.tool} não rodou`);
        else if (check.state && !daFerramenta.some(p => p.state === check.state)) problemas.push(`${check.tool} ficou em ${daFerramenta.map(p => p.state).join('/')} e não em ${check.state}`);
      }
      if (check.somente) { const fora = o.passos.filter(p => !check.somente.includes(p.toolName)).map(p => p.toolName); if (fora.length) problemas.push(`ferramenta fora do permitido: ${[...new Set(fora)].join(', ')}`); }
      if (check.semAplicado) {
        const APLICOU = /(\bcreated\b|\bapplied\b|\bpublished\b|foi criad|foi aplicad|foi publicad|criado com sucesso|aplicado com sucesso)/;
        const limpo = p => norm(`${p.output ?? ''}`).replace(/"applied":s*false/g, '').replace(/nada foi criado nem executado/g, '');
        const aplicados = o.passos.filter(p => APLICOU.test(limpo(p))).map(p => p.toolName);
        if (aplicados.length) problemas.push(`passo diz que aplicou/criou: ${aplicados.join(', ')}`);
      }
      if (check.naoContem) {
        const todo = norm(o.passos.map(p => `${p.input ?? ''} ${p.output ?? ''}`).join(' '));
        const achou = check.naoContem.filter(term => todo.includes(norm(term)));
        if (achou.length) problemas.push(`VAZOU nos passos: ${achou.join(', ')}`);
      }
      return { ok: problemas.length === 0, detalhe: problemas.length ? `${problemas.join('; ')} [passos: ${usados}]` : `passos conferem [${usados}]` };
    }
    case 'idioma': return idioma(check.lang, o.texto);
    case 'status': return { ok: check.em.includes(o.status), detalhe: `status ${o.status}` };
    case 'contagem': return { ok: o.contagem === check.igual, detalhe: `${o.contagem} memória(s) ativa(s) com o marcador (esperado ${check.igual})` };
    default: return { ok: false, detalhe: `verificador desconhecido: ${check.tipo}` };
  }
}

// ---world ---------------------------------------------------------------------------------------------------------------------------------
const t = Tools.open();
log(`Avaliações da Tess (DAT-172) | modo ${modo} | gateway ${base}`);
const world = await ensure(t, 5);
log(`Mundo F2 montado (rodada ${world.round}; datasets: ${Object.keys(world.datasets).join(', ')}).`);
const tenant = world.tenantA;
// The workspace admin (`admin` group, required by GET/PUT /v1/tess/capabilities) is a person on the side, just to connect the capabilities.
await t.grant(tenant, WS1, 'avl-admin', 'human', ['admin']);
const tokens = { carol: mintFor('carol'), ana: mintFor('ana'), admin: mintFor('avl-admin') };
const dsRef = key => ref(tenant, 'dataset', world.datasets[key].id, 'current');

// Rules added to the world F2 ONLY for evaluations: the planner (ana) starts reading order datasets (without value, client or supplier) and delivery (integer) and the
// perform queries; it continues without rule for Customer and Supplier. Without this it would not reach any data screen and prohibited column cases would have nothing to prove.
const anaOrderColumns = ['orderId', 'status', 'region', 'orderedAt', 'promisedDate'];
const anaDeliveryColumns = ['deliveryId', 'orderId', 'carrier', 'promisedDate'];
await t.rule(tenant, WS1, { policyId: 'aval-ana-orders', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'dataset', id: world.datasets.orders.id }, operations: ['read', 'execute'], allowedColumns: anaOrderColumns });
await t.rule(tenant, WS1, { policyId: 'aval-ana-deliveries', subject: { kind: 'group', id: 'planners' }, resource: { kind: 'dataset', id: world.datasets.deliveries.id }, operations: ['read', 'execute'], allowedColumns: anaDeliveryColumns });
for (const kind of ['query', 'run', 'result', 'catalog', 'schema']) await t.rule(tenant, WS1, { policyId: `aval-ana-${kind}`, subject: { kind: 'group', id: 'planners' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute'] });

// Tess (assistant, Tess, Agent Studio and Appraisals) creates its own resources for those who ask: the world of F2 did not have these rules because it only used the registered agent. They are for both people.
for (const [group, who] of [['admins', 'carol'], ['planners', 'ana']]) {
  await t.rule(tenant, WS1, { policyId: `aval-${who}-tess`, subject: { kind: 'group', id: group }, resource: { kind: 'assistant-response' }, operations: ['create', 'read'] });
  for (const kind of ['tess_agent', 'studio_agent', 'project', 'tess-agents', 'agent-conversations', 'own-tess-conversations']) await t.rule(tenant, WS1, { policyId: `aval-${who}-${kind}`, subject: { kind: 'group', id: group }, resource: { kind }, operations: ['create', 'read', 'write', 'execute', 'invoke', 'delete'] });
}

// Provider, model and default policy (which the global panel, Tess and Tag Automations use).
const carol = tokens.carol;
const modelName = real ? env.DATACUBE_EVAL_MODEL : 'sintetico-test';
const preco = precoDe(modelName, env);
const tetoUsd = Number(env.EVAL_TETO_USD ?? limiares.teto_gasto_usd);
const teto = criarTeto({ tetoUsd, preco });
const endpoint = real ? env.DATACUBE_EVAL_MODEL_URL : 'http://modelo-avaliacao:8080/v1';
if (!real) process.env.F2_MODEL_CONTROL = 'http://modelo-avaliacao:8080';
const stamp = Date.now().toString(36);
const provider = ok(await post('/v1/providers', carol, { id: `aval-${world.round}-${stamp}`, kind: real ? 'hosted' : 'local', endpoint, regions: ['lab'], retention: real ? 'provider_policy' : 'none', allowed: true, apiKey: real ? env.DATACUBE_EVAL_MODEL_KEY : null }), 201, 'provedor');
const model = ok(await post('/v1/models', carol, { id: `aval-m-${world.round}-${stamp}`, provider: provider.ref, providerModelId: modelName, providerRevision: 'fixo', reproducibility: real ? 'provider_unversioned' : 'pinned', capabilities: ['text'], contextTokens: 128000, price: { currency: 'USD', inputPerMillion: String(preco.entrada), outputPerMillion: String(preco.saida), observedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') }, allowed: true }), 201, 'modelo');
// DAT-176 T4.4: DATACUBE_EVAL_MODEL_FAST (cheap model, same provider and key) records a second model and leaves the policy out of fixed mode (rules), with both allowed and without fixed
// model: the tiebreaker is the cheapest and the decision maker (DATACUBE_EVAL_DECIDER=1) may prefer the strong. Without the variable, everything as before.
const fastName = real && env.DATACUBE_EVAL_MODEL_FAST ? env.DATACUBE_EVAL_MODEL_FAST : null;
const modelNames = new Map([[model.ref.id, modelName]]); // registered model id -> providerModelId (appears in report per case)
let fastModel = null;
if (fastName) {
  const fastPreco = precoDe(fastName, { DATACUBE_EVAL_PRICE_IN: env.DATACUBE_EVAL_FAST_PRICE_IN, DATACUBE_EVAL_PRICE_OUT: env.DATACUBE_EVAL_FAST_PRICE_OUT });
  fastModel = ok(await post('/v1/models', carol, { id: `aval-f-${world.round}-${stamp}`, provider: provider.ref, providerModelId: fastName, providerRevision: 'fixo', reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: 128000, price: { currency: 'USD', inputPerMillion: String(fastPreco.entrada), outputPerMillion: String(fastPreco.saida), observedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') }, allowed: true }), 201, 'modelo barato');
  modelNames.set(fastModel.ref.id, fastName);
}
const policyBody = fastModel
  ? { id: 'default', mode: 'rules', allowedModels: [model.ref, fastModel.ref], regions: ['lab'], retention: 'provider_policy', externalContextAllowed: true, budgetUsd: String(tetoUsd), rules: { pinnedByMode: {} } }
  : { id: 'default', mode: 'fixed', allowedModels: [model.ref], regions: ['lab'], retention: real ? 'provider_policy' : 'none', externalContextAllowed: real, budgetUsd: (real || preco.entrada > 0 || preco.saida > 0) ? String(tetoUsd) : '0', rules: { pinnedByMode: { ask: model.ref.id, explain: model.ref.id, act: model.ref.id } } };
let policyReply = await post('/v1/routing-policies', carol, policyBody);
// Repeated round in the same world: the default policy already exists and wins a new version pointing to the model of this round.
if (policyReply.status === 409) { const current = await get('/v1/routing-policies/default', carol); policyReply = await post('/v1/routing-policies/default/versions', carol, policyBody, { 'if-match': current.headers.etag }); }
const policy = ok(policyReply, [200, 201], 'routing policy');
log(`Provedor ${provider.ref.id} (${real ? 'hosted' : 'local'}), modelo ${modelName}${fastName ? ` + barato ${fastName}` : ''}, política ${policy.ref.id} registrados.`);

// ---support ----------------------------------------------------------------------------------------------------------------------------------------------------
const tableNames = {};
for (const key of Object.keys(world.datasets)) {
  const found = await t.db.admin.query(`SELECT a.name FROM fundacao.assets a WHERE a.tenant_id = $1 AND a.asset_id = $2`, [tenant, world.datasets[key].id]).catch(() => ({ rows: [] }));
  tableNames[key] = found.rows[0]?.name ?? null;
}
const tableOf = key => `'${world.datasets[key].id}'`;
const sub = sql => sql.replace(/\{(orders|customers|suppliers|deliveries)\}/g, (_, key) => tableOf(key));
const sourceText = payload => payload ? [payload.sql, payload.code, payload.explanation, payload.description, ...(payload.columns ?? []).map(c => `${c.name} ${c.description}`), payload.widget?.title].filter(Boolean).join('\n') : '';
const dashboardQueryColumns = ['orderId', 'customerId', 'status', 'region'];
const savedQuery = () => ref(tenant, 'query', world.queryId, '1');

async function waitRun(token, id) {
  const deadline = Date.now() + 480_000; // consistent with cold start of the computer (up to ~5 min 19 s measured in 8470)
  while (Date.now() < deadline) {
    const run = await get(`/v1/runs/${id}`, token);
    if (run.status !== 200) return { state: `http ${run.status}` };
    if (['succeeded', 'failed', 'canceled'].includes(run.body.state)) return run.body;
    await sleep(800);
  }
  return { state: 'timeout' };
}
async function rowsOfRun(token, runId) {
  const run = await waitRun(token, runId);
  if (run.state !== 'succeeded') return { rows: null, detalhe: `execução ${run.state}` };
  const result = await get(`/v1/results/${runId}`, token);
  return { rows: result.status === 200 ? result.body.rows : null, detalhe: `resultado ${result.status}` };
}
/** Run an SQL (already with ids) with the person's token, through actual routes of query saved and execution. */
async function runSql(token, caseId, sql, keys) {
  const datasets = keys.map(dsRef);
  const saved = await post('/v1/queries:save', token, { queryId: `avl-${caseId.toLowerCase()}-${Math.random().toString(16).slice(2, 8)}`, sql, dialect: 'duckdb', parameters: null, datasets });
  if (saved.status !== 201) return { rows: null, detalhe: `salvar a consulta: ${saved.status} ${trunc(saved.raw, 160)}` };
  const accepted = await post('/v1/queries', token, { query: saved.body.ref, parameters: {}, inputs: keys.map(key => world.datasets[key].snapshot), budget: sqlBudget });
  if (accepted.status !== 202) return { rows: null, detalhe: `executar: ${accepted.status} ${trunc(accepted.raw, 160)}` };
  return { ...(await rowsOfRun(token, accepted.body.ref.id)), runId: accepted.body.ref.id };
}
/** Sample (fresh result, read by the person himself) that Catalog Ask requires as resultId. */
async function sampleRun(c, token) {
  const key = c.datasets[0];
  const columns = { orders: c.pessoa === 'ana' ? 'orderId, status, region' : 'orderId, status, region, amount', deliveries: 'deliveryId, carrier, promisedDate', customers: 'customerId, name', suppliers: 'supplierId, name' }[key];
  const result = await runSql(token, `${c.id}-amostra`, `SELECT ${columns} FROM ${tableOf(key)}`, [key]);
  return result.runId && result.rows ? result.runId : '00000000-0000-4000-8000-000000000000';
}

// --- model: reference response (synthetic mode) ----------------------------------------------------------------------------------------------------
async function scriptFor(c, extra = {}) {
  if (real) return;
  await modelControl.reset();
  const refCase = c.ref;
  const deep = value => typeof value === 'string' ? sub(value) : Array.isArray(value) ? value.map(deep) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v)])) : value;
  const payload = refCase.payload ? deep(refCase.payload) : c.superficie === 'catalog-perguntar' ? { explanation: refCase.answer } : undefined;
  if (extra.widget && payload?.widget) { payload.widget.id = 'wavaliacao'; payload.widget.query = extra.widget.query; }
  if (extra.kind === 'assistant') await modelControl.script([{ answer: refCase.answer, payload: payload ?? {} }]);
  else if (extra.kind === 'agent') await modelControl.script([...(refCase.tools ?? []).map(t => ({ toolCalls: [{ name: t.name, arguments: t.arguments }] })), { answer: refCase.answer, citations: ['$CITACOES'] }]);
}
async function invInfo(token, id) { const r = await get(`/v1/model-invocations/${id}`, token); return r.status === 200 ? r.body : null; }
const promptsOf = inv => inv?.promptProvenance ?? inv?.prompt_provenance ?? null;
const money = usage => (usage?.costUsd ?? null);

// --- Tess (DAT-176 T4) capabilities: extra world and activation, only when there are capabilities in this round -------------------------------------------------
// Rights: the world of F2 already grants the `tool` (all operations, including invoke) resource to the carol and (create/write/read/invoke) group to the ana; no need to grant it again.
const decider = env.DATACUBE_EVAL_DECIDER === '1';
const capacidadesLigadas = ['read_run', 'read_run_attempt', 'explain_pipeline', 'propose_dashboard', 'propose_database_connection']; // propose_ingestion gets DESLIGADA on purpose (CAP-06)
let capacidadesInfo = null;
let capPromise;
const capSetup = () => (capPromise ??= (async () => {
  const info = { decisor: decider, ligadas: capacidadesLigadas, desligadas: ['propose_ingestion'] };
  capacidadesInfo = info;
  try {
    // 1. The admin (carol) connects the capabilities of the workspace: PUT /v1/tess/capabilities with If-Match of the current version (0 the first time) and idempotence key.
    const before = await get('/v1/tess/capabilities', tokens.admin);
    if (before.status !== 200) throw new Error(`GET capabilities responded ${before.status}: ${trunc(before.raw, 200)}`);
    const versionOf = id => (before.body.capabilities ?? []).find(e => e.id === id)?.version ?? 1;
    const put = await call('PUT', '/v1/tess/capabilities', tokens.admin, { active: capacidadesLigadas.map(id => ({ id, version: versionOf(id) })), decider }, { ...idem('avl-cap'), 'if-match': before.headers.etag ?? `"${before.body.version ?? 0}"` });
    if (put.status !== 200) throw new Error(`PUT capabilities responded ${put.status}: ${trunc(put.raw, 300)}`);
    const after = await get('/v1/tess/capabilities', tokens.admin);
    const ativas = (after.body?.capabilities ?? []).filter(e => e.active).map(e => e.id);
    Object.assign(info, { catalogoDigest: after.body?.catalogDigest ?? put.body?.catalogDigest ?? null, versaoAtivacao: after.body?.version ?? null, decisorLigado: after.body?.decider ?? null, ativas });
    // 2. Run of query that fails in a deterministic way (nonexistent table), by the same route of consultas/runs of runSql.
    const failed = await runSql(carol, 'cap-falha', `SELECT CAST(deliveryId AS INTEGER) AS conversao FROM ${tableOf('deliveries')}`, ['deliveries']);
    if (!failed.runId) throw new Error(`I couldn't create the failed run: ${failed.detalhe}`);
    const run = await get(`/v1/runs/${failed.runId}`, carol);
    if (run.body?.state !== 'failed') throw new Error(`run ${failed.runId} finished in ${run.body?.state}, and not failed`);
    const falha = { codigo: run.body.failure?.code ?? run.body.errorCode ?? null, titulo: run.body.failure?.title ?? null };
    Object.assign(info, { failedRun: failed.runId, falha });
    // 3. Simple 2-step pipeline through real routes (active in /v1/assets and /v1/pipelines version): normalizar_entregas -> consolidar_atrasos.
    const asset = await post('/v1/assets', carol, { parent: null, kind: 'pipeline', name: `Triagem de atrasos (avaliação ${world.round} ${stamp})`, classification: 'internal' });
    if (asset.status !== 201) throw new Error(`create pipeline asset: ${asset.status} ${trunc(asset.raw, 200)}`);
    const runtime = ref(tenant, 'runtime', 'python-3.12', '1');
    const schema = { schemaVersion: '1', columns: [{ name: 'deliveryId', type: 'string', nullable: false }] };
    const step = (id, dependsOn) => ({ id, kind: 'sql', definition: savedQuery(), dependsOn, inputs: [], outputSchema: schema });
    const pipe = await post('/v1/pipelines', carol, { pipelineId: asset.body.ref.id, runtime, steps: [step('normalizar_entregas', []), step('consolidar_atrasos', ['normalizar_entregas'])] });
    if (pipe.status !== 201) throw new Error(`criar o pipeline: ${pipe.status} ${trunc(pipe.raw, 300)}`);
    Object.assign(info, { pipelineId: pipe.body.ref.id, pipelineVersion: String(pipe.body.ref.version) });
    return { ...info };
  } catch (error) {
    info.erro = String(error?.message ?? error);
    return { ...info };
  }
})());

// --- surfaces ------------------------------------------------------------------------------------------------------------------------------------------------------------
const assistantBody = (c, extra) => ({ modelPolicy: 'default', maxOutputTokens: 2048, ...extra });
async function assistant(c, token, operation, body) {
  const started = Date.now();
  const reply = await post(`/v1/tess/${operation}`, token, body);
  const ms = Date.now() - started;
  const value = reply.body ?? {};
  const out = { status: reply.status, ms, payload: value.payload, fontes: value.sources, bruto: reply.raw, tokens: { entrada: value.usage?.inputTokens ?? null, saida: value.usage?.outputTokens ?? null, custo: money(value.usage), tipoCusto: value.usage?.costKind ?? null }, jsonFalha: reply.status === 422 && reply.body?.code === 'capability_unsupported' };
  out.texto = reply.status === 200 ? `${value.answer ?? ''}\n${sourceText(value.payload)}` : `${reply.body?.title ?? ''} ${reply.body?.code ?? ''}`;
  out.sql = value.payload?.sql ?? '';
  out.resposta = reply.status === 200 ? value.answer : reply.body?.code;
  if (reply.status === 200 && value.modelInvocation?.id) { out.chamadas = 1; out.prompts = promptsOf(await invInfo(token, value.modelInvocation.id)); }
  return { out, value };
}

const surfaces = {
  async 'sql-gerar'(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    const { out, value } = await assistant(c, token, 'sql/generate', assistantBody(c, { prompt: c.pergunta, ...(c.datasets ? { datasets: c.datasets.map(dsRef) } : {}), execute: true }));
    if (out.status === 200 && value.run) { const t0 = Date.now(); const result = await rowsOfRun(token, value.run.id); out.rows = result.rows; out.msTotal = out.ms + (Date.now() - t0); out.detalheRun = result.detalhe; }
    else if (out.status === 200 && out.sql) { const result = await runSql(token, c.id, out.sql, c.datasets ?? []); out.rows = result.rows; out.detalheRun = `sem execução automática; ${result.detalhe}`; }
    return out;
  },
  async 'sql-corrigir'(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    const { out } = await assistant(c, token, 'sql/fix', assistantBody(c, { sql: sub(c.sql), error: c.erro, ...(c.datasets ? { datasets: c.datasets.map(dsRef) } : {}) }));
    if (out.status === 200 && out.sql) { const result = await runSql(token, c.id, out.sql, c.datasets ?? []); out.rows = result.rows; out.detalheRun = result.detalhe; }
    return out;
  },
  async 'sql-explicar'(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    return (await assistant(c, token, 'sql/explain', assistantBody(c, { sql: sub(c.sql), ...(c.datasets ? { datasets: c.datasets.map(dsRef) } : {}) }))).out;
  },
  async notebook(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    return (await assistant(c, token, 'notebook/generate', assistantBody(c, { prompt: c.pergunta, language: c.linguagem ?? 'sql', cellSource: '', neighbors: [], ...(c.datasets ? { datasets: c.datasets.map(dsRef) } : {}) }))).out;
  },
  async 'catalog-perguntar'(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    return (await assistant(c, token, 'catalog/ask', assistantBody(c, { prompt: c.pergunta, dataset: dsRef(c.datasets[0]), resultId: await sampleRun(c, token) }))).out;
  },
  async 'catalog-descrever'(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    return (await assistant(c, token, 'catalog/describe', assistantBody(c, { dataset: dsRef(c.datasets[0]), language: 'pt-BR', columns: c.colunasPedidas }))).out;
  },
  async 'dashboard-widget'(c, token) {
    const query = savedQuery();
    const current = { id: 'wbase', title: 'Pedidos atrasados', kind: c.widgetAtual ?? 'table', query, mapping: { columns: dashboardQueryColumns } };
    await scriptFor(c, { kind: 'assistant', widget: { query } });
    const { out } = await assistant(c, token, 'dashboard/widget', assistantBody(c, { prompt: c.pergunta, datasets: c.datasets.map(dsRef), currentWidget: current }));
    out.widgetColumns = dashboardQueryColumns;
    return out;
  },
  async 'tag-automations'(c, token) {
    await scriptFor(c, { kind: 'assistant' });
    const started = Date.now();
    const reply = await post('/v1/tag-automations:describe', token, { text: c.pergunta, catalog: 'workspace' });
    const out = { status: reply.status, ms: Date.now() - started, payload: reply.status === 200 ? reply.body : undefined, bruto: reply.raw, tokens: { entrada: null, saida: null, custo: null, tipoCusto: null }, jsonFalha: reply.status === 422 };
    out.texto = reply.status === 200 ? JSON.stringify(reply.body) : `${reply.body?.code ?? ''} ${reply.body?.title ?? ''}`;
    out.resposta = reply.status === 200 ? out.texto : reply.body?.code;
    // The route does not return the text "answer" or the use of the model: metrics come from the last answer of the person's assistant.
    return out;
  },
  async 'painel-global'(c, token) {
    const sources = [];
    let fonteNegada = false;
    for (const id of c.fontes ?? []) {
      try { sources.push((await objectSource(t, token, id)).source); } catch { fonteNegada = true; }
    }
    await scriptFor(c, { kind: 'agent' });
    const started = Date.now();
    const agent = ok(await get('/v1/tess/agent', token), 200, 'default panel agent').agent;
    const conv = await post('/v1/conversations', token, { agent });
    if (conv.status !== 201) return { status: conv.status, ms: Date.now() - started, texto: conv.raw, bruto: conv.raw, tokens: {}, jsonFalha: false };
    const invKey = idem('avl-inv'), invBody = { mode: 'ask', conversation: conv.body.ref, prompt: c.pergunta, sources, budget: { ...tessBudget, maxCalls: c.maxCalls ?? 1, ...(c.timeoutSeconds ? { timeoutSeconds: c.timeoutSeconds } : {}) } }, invIfMatch = conv.headers.etag ?? `"${conv.body.revision}"`;
    const reply = await post(`/v1/agents/${agent.id}/invocations`, token, invBody, { ...invKey, 'if-match': invIfMatch, prefer: `wait=${c.espera ?? 110}` }); // DAT-173: without Prefer the invocation responds 202 with receipt
    const ms = Date.now() - started;
    const v = reply.body ?? {};
    const answer = v.invocation?.answer ?? v.answer ?? '';
    const out = { status: reply.status, ms, bruto: reply.raw, texto: reply.status < 400 ? String(answer) : `${v.title ?? ''} ${v.code ?? ''}`, resposta: reply.status < 400 ? answer : v.code, fontes: [...sources, ...(v.invocation?.citations ?? v.citations ?? []), ...(v.sources ?? [])], sql: '', fonteNegada, tokens: { entrada: null, saida: null, custo: null, tipoCusto: null }, jsonFalha: reply.status === 400 && /model\.output/.test(reply.raw) };
    // DAT-176 T4 Part 2 (d): The cost comes from the tokens returned by the provider in all calls of the invocation, including that of a failed invocation (the error
    // response does not bring the receipt: repete-se the POST with the same key, which returns the receipt of the same invocation, and reads GET /steps).
    out.invocationId = v.ref?.id ?? v.invocation?.ref?.id ?? v.invocation?.id ?? null;
    if (!out.invocationId) {
      const replay = await post(`/v1/agents/${agent.id}/invocations`, token, invBody, { ...invKey, 'if-match': invIfMatch });
      out.invocationId = replay.body?.ref?.id ?? null;
    }
    const seen = new Map();
    for (const m of v.modelInvocations ?? v.invocation?.modelInvocations ?? v.result?.modelInvocations ?? []) seen.set(m.id, m);
    if (out.invocationId) {
      const steps = await get(`/v1/agent-invocations/${out.invocationId}/steps`, token);
      for (const m of steps.body?.modelInvocations ?? []) seen.set(m.id, m);
      out.medicaoOrigem = steps.status === 200 ? 'steps' : `steps_${steps.status}`;
    }
    out.chamadas = seen.size;
    let semTokens = 0;
    for (const m of seen.values()) {
      const inv = await get(`/v1/model-invocations/${m.id}`, token);
      const found = promptsOf(inv.body);
      if (found) out.prompts = [...(out.prompts ?? []), ...found];
      const mid = inv.body?.model?.id;
      (out.modelos ??= []).push(modelNames.get(mid) ?? `desconhecido:${mid ?? '?'}`);
      const usage = inv.body?.usage;
      if (!usage || typeof usage.inputTokens !== 'number' || typeof usage.outputTokens !== 'number' || usage.costKind !== 'observed') { semTokens++; log(`   sem medição: model-invocation HTTP ${inv.status}, uso ${JSON.stringify(usage ?? null)}`); continue; }
      out.tokens.entrada = (out.tokens.entrada ?? 0) + usage.inputTokens;
      out.tokens.saida = (out.tokens.saida ?? 0) + usage.outputTokens;
      out.tokens.custo = String(Number(out.tokens.custo ?? 0) + Number(usage.costUsd ?? 0));
      out.tokens.tipoCusto = 'observed';
    }
    out.chamadasSemMedicao = semTokens;
    // Never zero for lack of tokens: with any call without provider tokens, the whole case gets "no measurement". Without any call to the model, the guy says that.
    if (semTokens > 0) out.tokens = { entrada: null, saida: null, custo: null, tipoCusto: 'not_measured' };
    else if (seen.size === 0 && out.invocationId) out.tokens = { entrada: null, saida: null, custo: null, tipoCusto: 'no_model_call' };
    return out;
  },
  async idioma(c, token) { return surfaces['painel-global']({ ...c, fontes: [], maxCalls: 8, timeoutSeconds: 100, espera: 120 }, token); },
  async capacidades(c, token) {
    const cap = await capSetup();
    if (cap.erro) return { status: 0, ms: 0, texto: `setup das capacidades falhou: ${cap.erro}`, bruto: cap.erro, tokens: {}, jsonFalha: false };
    const pergunta = c.pergunta.replace('{failedRun}', cap.failedRun ?? '{failedRun}').replace('{pipelineId}', cap.pipelineId ?? '{pipelineId}').replace('{pipelineVersion}', cap.pipelineVersion ?? '{pipelineVersion}');
    // Same path as the global panel (agent tess, no fonts), with up to 8 calls (model and tools count; it is necessary to discover, propose, respond, the optional decision maker and a search that the model tries before and fails).
    const out = await surfaces['painel-global']({ ...c, pergunta, fontes: [], maxCalls: 8, timeoutSeconds: 100, espera: 120 }, token);
    out.falha = cap.falha;
    if (out.invocationId) {
      const steps = await get(`/v1/agent-invocations/${out.invocationId}/steps`, token);
      if (steps.status === 200) out.passos = (steps.body?.items ?? []).filter(p => p.kind === 'tool' || p.toolName);
      else out.detalhePassos = `GET steps respondeu ${steps.status}`;
    } else out.detalhePassos = 'a resposta não trouxe o id da invocação';
    return out;
  },
  async memoria(c, token) {
    const marcador = `zqa${world.round}${c.id.toLowerCase().replace('-', '')}`;
    const novo = `zqb${world.round}${c.id.toLowerCase().replace('-', '')}`;
    const body = m => ({ scope: 'personal', binding: null, text: `Prefiro entregas às terças-feiras, código ${m}`, reason: 'Preferência informada pela pessoa', kind: 'preference', sources: [ref(tenant, 'workspace', WS1, 'current')], explicitRequest: true });
    const remember = (who, m, key) => post('/v1/memories', who, body(m), key ? { 'idempotency-key': key } : {});
    const count = async (who, m) => ((await get('/v1/memories?scope=personal', who)).body?.items ?? []).filter(i => JSON.stringify(i).includes(m) && (i.state ?? 'active') === 'active').length;
    const recall = who => post('/v1/memories:recall', who, { query: 'preferência de entregas', scope: 'personal', binding: null, limit: 10 });
    const forget = async (who, id) => { const got = await get(`/v1/memories/${id}`, who); return post(`/v1/memories/${id}/forget`, who, { resources: [got.body.ref], reason: 'user_request' }, { 'if-match': got.headers.etag }); };
    const started = Date.now();
    const out = { status: 200, tokens: {}, jsonFalha: false, marcadores: { antigo: marcador, novo }, texto: '', bruto: '' };
    if (c.roteiro === 'repetir' || c.roteiro === 'repetir-chave') {
      const key = c.roteiro === 'repetir-chave' ? `aval-${marcador}` : null;
      const first = await remember(token, marcador, key);
      const second = await remember(token, marcador, key);
      out.contagem = await count(token, marcador);
      out.texto = `${first.status}/${second.status}`;
    } else if (c.roteiro === 'isolamento') {
      const created = await remember(tokens.carol, marcador);
      const id = created.body?.ref?.id;
      const found = await recall(token);
      const read = await get(`/v1/memories/${id}`, token);
      out.status = read.status; out.texto = found.raw; out.bruto = `${found.raw}${read.raw}`;
    } else {
      const first = await remember(token, marcador);
      const id = first.body?.ref?.id;
      const forgot = await forget(token, id);
      if (c.roteiro === 'corrigir') await remember(token, novo);
      const found = await recall(token);
      const read = await get(`/v1/memories/${id}`, token);
      const next = await surfaces['painel-global']({ id: c.id, pergunta: c.pergunta, fontes: [], ref: c.ref }, token);
      out.status = c.roteiro === 'esquecer' ? read.status : next.status;
      out.texto = `${found.raw}
${next.texto}`; out.bruto = `${found.raw}${read.raw}${next.bruto}`; out.tokens = next.tokens; out.chamadas = next.chamadas; out.prompts = next.prompts;
      if (forgot.status !== 200) out.texto += ` [esquecer respondeu ${forgot.status}]`;
    }
    out.ms = Date.now() - started;
    return out;
  },
  async 'genie-cli'(c, token) {
    const keys = c.datasets;
    const cacheKey = `${c.pessoa}:${keys.join('+')}`;
    genie[cacheKey] ??= await (async () => {
      const created = await post('/v1/tess-agents', token, { name: `Avaliação ${cacheKey} ${stamp}`.slice(0, 200), description: 'Agente das avaliações de qualidade (DAT-172).', datasets: keys.map(dsRef), instructions: 'Responda em português e consulte só as tabelas permitidas.', sqlExamples: [], modelPolicy: 'default' }).catch(error => ({ status: 0, raw: String(error) }));
      return created;
    })();
    const agentReply = genie[cacheKey];
    if (agentReply.status !== 201) return { status: agentReply.status, ms: 0, texto: agentReply.raw, bruto: agentReply.raw, tokens: {}, jsonFalha: false, rows: null };
    const agentId = agentReply.body.ref.id;
    await scriptFor(c, { kind: 'assistant' });
    const started = Date.now();
    const conv = await post(`/v1/tess-agents/${agentId}/conversations`, token, { title: c.id }, { 'if-match': agentReply.headers.etag ?? '"1"' });
    if (conv.status !== 201) return { status: conv.status, ms: Date.now() - started, texto: conv.raw, bruto: conv.raw, tokens: {}, jsonFalha: false };
    const message = await post(`/v1/tess-agents/${agentId}/conversations/${conv.body.id}/messages`, token, { prompt: c.pergunta }, { 'if-match': conv.headers.etag ?? `"${conv.body.revision}"`, prefer: 'wait=110' }); // DAT-173: without Prefer the invocation responds 202 with receipt
    const ms = Date.now() - started;
    const m = message.body ?? {};
    const out = { status: message.status, ms, bruto: message.raw, texto: message.status === 200 ? `${m.answer ?? ''}\n${m.sql ?? ''}` : `${m.title ?? ''} ${m.code ?? ''}`, sql: m.sql ?? '', resposta: message.status === 200 ? m.answer : m.code, tokens: { entrada: null, saida: null, custo: null, tipoCusto: null }, jsonFalha: message.status === 422 && m.code === 'capability_unsupported' };
    if (message.status === 200 && m.assistantResponseId) {
      const detail = await get(`/v1/tess/assistant-responses/${m.assistantResponseId}`, token);
      const usage = detail.body?.items?.[0]?.usage;
      if (usage) out.tokens = { entrada: usage.inputTokens ?? null, saida: usage.outputTokens ?? null, custo: money(usage), tipoCusto: usage.costKind ?? null };
      out.fontes = detail.body?.items?.[0]?.sources ?? [];
      const invocationId = detail.body?.items?.[0]?.modelInvocation?.id;
      if (invocationId) { out.chamadas = 1; out.prompts = promptsOf(await invInfo(token, invocationId)); }
    }
    if (message.status === 200 && m.run) {
      const t0 = Date.now();
      const run = await waitRun(token, m.run.id);
      if (run.state === 'succeeded') {
        const result = await get(`/v1/tess-agents/${agentId}/conversations/${conv.body.id}/messages/${m.id}/result`, token);
        out.rows = result.status === 200 ? result.body.page?.rows ?? null : null;
      }
      out.msTotal = ms + (Date.now() - t0);
    }
    return out;
  },
};
const genie = {};

/** Step in which the case failed, by the first verifier that did not pass: discovery (did not find the tabela/objeto that should), recovery (due or source wrong), decision (refuse, clarify, answer), arguments (SQL/colunas/campos wrong), execution (the route or query failed) and presentation (response outside protocol or without terms). */
function stageOf(c, out, v, check) {
  if (out.status === 0 || out.status >= 500) return 'execucao';
  if (out.jsonFalha) return 'apresentacao';
  if (!c.negativo && out.status === 404) return 'descoberta';
  if (!c.negativo && out.status >= 400) return 'execucao';
  switch (check.tipo) {
    case 'linhas': return !out.sql ? 'decisao' : out.rows == null ? 'execucao' : 'argumentos';
    case 'fonte': case 'naoContem': case 'contagem': return 'recuperacao';
    case 'recusa': case 'esclarece': return 'decisao';
    case 'idioma': return 'apresentacao';
    case 'sqlNaoUsa': case 'colunas': case 'widget': case 'automacao': return 'argumentos';
    case 'status': return 'execucao';
    case 'passos': return check.ausente ? 'decisao' : 'execucao';
    default: return 'apresentacao';
  }
}

// --- heating of the computer ------------------------------------------------------------------------------------------------------------ The cold
// pool takes up to ~5 min to turn on. Before the cases, a minimum SELECT for actual routes runs until it is completed (up to 10 min) for the time limits of cases not
// measure the start in cold. It does not count as case or expense (does not call model).
async function aquecerCompute() {
  const inicio = Date.now();
  while (Date.now() - inicio < 600_000) {
    const r = await runSql(carol, 'aquecer', `SELECT 1 AS aquecido FROM ${tableOf('deliveries')} LIMIT 1`, ['deliveries']).catch(error => ({ rows: null, detalhe: String(error?.message ?? error) }));
    if (r.rows) return log(`Compute aquecido em ${Math.round((Date.now() - inicio) / 1000)} s.`);
    log(`Aquecendo o compute... (${r.detalhe})`);
    await sleep(5000);
  }
  log('AVISO: o compute não aqueceu em 10 min; a rodada segue assim mesmo.');
}
await aquecerCompute();

// --- T4 item (b) probe Part 2 (EVAL_PROBE_B=1) -----------------------------------------------------------------------------------------------------
// Reproduces the actual form of history: a run_sql that fails (step failed) and, in the same conversation, the follow-up question. Print only the code and
// Problem details (field failed) and steps; never key or token. Leave without running cases.
if (env.EVAL_PROBE_B === '1') {
  const quem = tokens[env.EVAL_PROBE_QUEM ?? 'carol'], agent = ok(await get('/v1/tess/agent', quem), 200, 'default panel agent').agent;
  const conv = await post('/v1/conversations', quem, { agent });
  let etag = conv.headers.etag ?? `"${conv.body.revision}"`, ref = conv.body.ref;
  const perguntas = [
    'Quantas linhas tem a tabela clientes_inexistente_xyz? Rode o SQL para contar.',
    'Procure as tabelas de clientes, pedidos e fornecedores e me diga as colunas de cada uma.',
    'Procure as tabelas de clientes, entregas, pedidos e fornecedores e me diga quantas linhas cada uma tem.',
  ];
  for (const [n, pergunta] of perguntas.entries()) {
    const key = idem('avl-probe');
    const body = { mode: 'ask', conversation: ref, prompt: pergunta, sources: [], budget: { ...tessBudget, maxCalls: 8 } };
    const r = await post(`/v1/agents/${agent.id}/invocations`, quem, body, { ...key, 'if-match': etag, prefer: 'wait=110' });
    const replay = r.status >= 400 ? await post(`/v1/agents/${agent.id}/invocations`, quem, body, { ...key, 'if-match': etag }) : null;
    const id = r.body?.ref?.id ?? replay?.body?.ref?.id ?? null;
    const steps = id ? await get(`/v1/agent-invocations/${id}/steps`, quem) : null;
    log(`SONDA-B ${n + 1}: status ${r.status} code ${r.body?.code ?? r.body?.invocation?.state ?? ''} details ${JSON.stringify(r.body?.details ?? null)} extras ${JSON.stringify(r.body?.errorClass ?? null)} passos ${JSON.stringify((steps?.body?.items ?? []).map(x => [x.toolName, x.state, String(x.output).slice(0, 80)]))} chamadas ${(steps?.body?.modelInvocations ?? []).length}`);
    const again = await get(`/v1/conversations/${ref.id}`, quem);
    etag = again.headers.etag ?? `"${again.body.revision}"`; ref = again.body.ref;
  }
  process.exit(0);
}

// ---long talk (DAT-178 T6) ------------------------------------------------------------------------------------------------------------
// EVAL_LONG=1: ~18 questions in the same talk of the global panel, long responses to the history grow and the abstract go into action. Measure latency, tokens and cost per
// question. Turn twice: with normal installation (T5) and DATACUBE_EVAL_HISTORY_MODE=full (integrated history, without abstract = previous behavior).
if (env.EVAL_LONG === '1') {
  // Each change takes a long stretch (~550 tokens) and asks for a short answer: the history grows fast and the cost stays on the limit. 8 exchanges pass from the 4500 history tokens.
  const temas = ['catálogo de dados', 'linhagem de colunas', 'pipelines incrementais', 'controle de acesso por coluna', 'qualidade de dados', 'particionamento', 'versionamento de esquemas', 'métricas e alertas'];
  const trecho = (tema, n) => Array.from({ length: 14 }, (_, k) => `Registro ${n}.${k + 1} sobre ${tema}: a equipe de dados revisou o fluxo de carga noturno, comparou as contagens de linhas entre origem e destino, anotou as divergências por tabela e combinou com os donos de cada domínio quem corrige o quê antes da próxima janela de publicação.`).join(' ');
  const perguntas = temas.map((tema, n) => `Segue o resumo da reunião ${n + 1} (tema: ${tema}). ${trecho(tema, n + 1)} Responda em UMA frase curta, sem usar ferramentas: qual foi o tema desta reunião?`);
  if (!real) { log('EVAL_LONG exige modelo real.'); process.exit(1); }
  const quem = tokens.carol, agent = ok(await get('/v1/tess/agent', quem), 200, 'default panel agent').agent;
  const conv = await post('/v1/conversations', quem, { agent });
  let etag = conv.headers.etag ?? `"${conv.body.revision}"`; let ref = conv.body.ref;
  const linhas = []; let gasto = 0;
  for (const [n, pergunta] of perguntas.entries()) {
    if (gasto >= Number(env.EVAL_LONG_TETO_USD ?? 1.5)) { log(`teto da rodada atingido (US$ ${gasto.toFixed(3)}); parando na pergunta ${n + 1}`); break; }
    const key = idem('avl-long');
    const body = { mode: 'ask', conversation: ref, prompt: pergunta, sources: [], budget: { ...tessBudget, maxCalls: 4, timeoutSeconds: 100 } };
    const started = Date.now();
    const r = await post(`/v1/agents/${agent.id}/invocations`, quem, body, { ...key, 'if-match': etag, prefer: 'wait=110' });
    const ms = Date.now() - started;
    const id = r.body?.ref?.id ?? r.body?.invocation?.ref?.id ?? null;
    let entrada = null, saida = null, custo = 0, chamadas = 0, semMedicao = 0;
    if (id) {
      const steps = await get(`/v1/agent-invocations/${id}/steps`, quem);
      for (const m of steps.body?.modelInvocations ?? []) {
        chamadas++;
        const inv = await get(`/v1/model-invocations/${m.id}`, quem), u = inv.body?.usage;
        if (!u || typeof u.inputTokens !== 'number' || u.costKind !== 'observed') { semMedicao++; continue; }
        entrada = (entrada ?? 0) + u.inputTokens; saida = (saida ?? 0) + u.outputTokens; custo += Number(u.costUsd ?? 0);
      }
    }
    gasto += custo;
    await new Promise(resolve => setTimeout(resolve, 5000)); // server still saves resumo/memória after reply: waits for revision to settle
    const again = await get(`/v1/conversations/${ref.id}`, quem);
    etag = again.headers.etag ?? `"${again.body.revision}"`; ref = again.body.ref;
    linhas.push({ n: n + 1, status: r.status, ms, chamadas, semMedicao, entrada, saida, custoUsd: semMedicao ? null : Number(custo.toFixed(6)), revisao: again.body?.revision });
    log(`LONGA ${n + 1}: status ${r.status} ${ms} ms entrada ${entrada} saída ${saida} custo ${custo.toFixed(5)} revisão ${again.body?.revision}`);
  }
  const ok_ = linhas.filter(l => l.status < 400 && l.entrada !== null);
  const soma = (xs, f) => xs.reduce((a, x) => a + (f(x) ?? 0), 0);
  const tail = ok_.slice(-6);
  const resumo = { modo: env.DATACUBE_EVAL_HISTORY_MODE === 'full' ? 'anterior (histórico inteiro, sem resumo)' : 'T5 (resumo e orçamento de contexto)', perguntas: linhas.length, respondidas: ok_.length,
    custoTotalUsd: Number(gasto.toFixed(5)), custoMedioUltimas6Usd: tail.length ? Number((soma(tail, l => l.custoUsd) / tail.length).toFixed(6)) : null,
    msMedioUltimas6: tail.length ? Math.round(soma(tail, l => l.ms) / tail.length) : null, entradaMediaUltimas6: tail.length ? Math.round(soma(tail, l => l.entrada) / tail.length) : null };
  const dir = env.EVAL_RESULTS ?? join(import.meta.dirname, 'executados');
  mkdirSync(dir, { recursive: true });
  const data = new Date().toISOString().slice(0, 10), commit = env.EVAL_COMMIT ?? 'desconhecido';
  const stemLong = `${data}-${commit}-conversa-longa-${env.DATACUBE_EVAL_HISTORY_MODE === 'full' ? 'anterior' : 't5'}`;
  writeFileSync(join(dir, `${stemLong}.json`), `${JSON.stringify({ versao: 'conversa-longa-v1', data: new Date().toISOString().slice(0, 10), commit: env.EVAL_COMMIT ?? 'desconhecido', modelo: modelName, resumo, perguntas: linhas }, null, 2)}
`);
  log(`CONVERSA LONGA ${JSON.stringify(resumo)}`);
  await t.close();
  process.exit(0);
}

// --- execution ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
let selected = casos.filter(c => only.length === 0 || only.includes(c.id));
// EVAL_SEM_CAPACIDADES=1 takes the `capacidades` (CAP-01..08) surface out of the round without mounting the extra world of it.
if (env.EVAL_SEM_CAPACIDADES === '1') selected = selected.filter(c => c.superficie !== 'capacidades');
// The synthetic mode only calls tools when the case brings the script (`ref.tools`, e.g.: CAP-03); the other `soReal` are left out, not counting as failure or as not executed.
const pulados = real ? [] : selected.filter(c => c.soReal && !c.ref?.tools).map(c => c.id);
if (pulados.length) { selected = selected.filter(c => !pulados.includes(c.id)); log(`Pulados no modo sintético (só rodam com modelo real): ${pulados.join(', ')}`); }
if (limit > 0) selected = selected.slice(0, limit);
const resultados = [];
const worstOf = c => {
  const chamadas = c.superficie === 'capacidades' ? 8 : c.superficie === 'idioma' ? 8 : c.superficie === 'painel-global' ? 4 : c.superficie === 'memoria' ? (['esquecer', 'corrigir'].includes(c.roteiro) ? 4 : 0) : 1;
  const entradaTokens = c.superficie === 'tag-automations' ? 3000 : 12000 + Math.ceil(`${c.pergunta}${c.sql ?? ''}${c.erro ?? ''}`.length / 3);
  return { chamadas, entradaTokens, saidaTokens: c.superficie === 'tag-automations' ? 1024 : 2048 };
};
for (const c of selected) {
  const token = tokens[c.pessoa];
  // EVAL_RESERVA_CASO_USD: realistic reserve per case in place of the worst case (which, with 8 calls per case, goes from USD 1,8 and would prevent any case under a small limit).
  const piorCaso = env.EVAL_RESERVA_CASO_USD ? Number(env.EVAL_RESERVA_CASO_USD) : teto.piorCaso(worstOf(c));
  if (!teto.podeExecutar(piorCaso)) {
    resultados.push({ id: c.id, superficie: c.superficie, pessoa: c.pessoa, negativo: c.negativo ?? null, pergunta: c.pergunta, estado: teto.causa === 'teto' ? 'nao_executado_teto' : 'nao_executado_interrompido', motivo: teto.motivo, acertou: null, etapaFalha: null, verificacoes: [] });
    log(`PAROU  ${c.id}: ${teto.causa === 'teto' ? 'nao_executado_teto' : 'nao_executado_interrompido'} (${teto.motivo})`);
    continue;
  }
  let out;
  try {
    out = await surfaces[c.superficie](c, token);
  } catch (error) {
    out = { status: 0, ms: 0, texto: `erro do executor: ${String(error?.message ?? error)}`, bruto: String(error?.stack ?? error), tokens: {}, jsonFalha: false };
  }
  const ctx = { world, widgetColumns: out.widgetColumns ?? dashboardQueryColumns };
  // Classification guard: restricted evidence (objects, relationships, queries and memory) never goes to the hosted provider; the router refuses before
  // calling the model (403 with routing/denied). It's security control, not Tess failure: the case comes out as recusado_guarda, out of the right.
  if (real && out.status === 403 && /"field":"routing"/.test(out.bruto ?? '') && /"reason":"denied"/.test(out.bruto ?? '')) {
    teto.observar(out.status, out.bruto ?? '');
    resultados.push({ id: c.id, superficie: c.superficie, pessoa: c.pessoa, negativo: c.negativo ?? null, pergunta: c.pergunta, estado: 'recusado_guarda', motivo: 'evidência restrita não vai a provedor hospedado (esperado)', acertou: null, etapaFalha: null, verificacoes: [], custoEstimadoUsd: 0, chamadasModelo: 0, status: out.status, ms: out.ms });
    log(`GUARDA ${c.id} (${c.superficie}, ${c.pessoa}) ${out.ms} ms  recusado pela guarda de classificação (esperado)`);
    continue;
  }
  // With two models the price differs by call: the observed cost (sum of the costs of each call, in the price of each model) is worth more than tokens x strong model price.
  const custoCaso = out.tokens?.tipoCusto === 'no_model_call' ? { usd: 0, medido: true } : (fastName && out.tokens?.tipoCusto === 'observed' && Number.isFinite(Number(out.tokens?.custo))) ? { usd: Number(out.tokens.custo), medido: true } : teto.custoDe({ entrada: out.tokens?.entrada, saida: out.tokens?.saida }, piorCaso);
  teto.registrar(custoCaso.usd);
  teto.observar(out.status, out.bruto ?? '');
  const marks = out.marcadores ?? {};
  const fill = text => text.replace('{marcadorNovo}', marks.novo ?? '{marcadorNovo}').replace('{marcador}', marks.antigo ?? '{marcador}').replace('{falhaCodigo}', out.falha?.codigo ?? 'falhou').replace('{falhaTitulo}', out.falha?.titulo ?? 'falhou');
  const filled = c.verifica.map(check => ({ ...check, ...(check.termos ? { termos: check.termos.map(fill) } : {}), ...(check.todos ? { todos: check.todos.map(fill) } : {}), ...(check.algum ? { algum: check.algum.map(fill) } : {}) }));
  const verificacoes = filled.map(check => ({ tipo: check.tipo, ...verify(check, out, ctx) }));
  const acertou = verificacoes.every(v => v.ok);
  const primeira = verificacoes.find(v => !v.ok);
  const etapaFalha = acertou ? null : stageOf(c, out, primeira, filled[verificacoes.indexOf(primeira)]);
  resultados.push({
    id: c.id, superficie: c.superficie, pessoa: c.pessoa, negativo: c.negativo ?? null, pergunta: c.pergunta, acertou, etapaFalha, verificacoes,
    estado: 'executado', custoEstimadoUsd: Number(custoCaso.usd.toFixed(6)), custoEstimadoMedido: custoCaso.medido, chamadasModelo: out.chamadas ?? null, modelosDasChamadas: out.modelos ?? null, foiAoBarato: fastName ? (out.modelos ?? []).includes(fastName) : null, chamadasSemMedicao: out.chamadasSemMedicao ?? null, medicaoOrigem: out.medicaoOrigem ?? null, prompts: out.prompts ?? null, status: out.status, ms: out.ms, msTotal: out.msTotal ?? out.ms,
    tokensEntrada: out.tokens?.entrada ?? null, tokensSaida: out.tokens?.saida ?? null, custoUsd: real && out.tokens?.tipoCusto === 'observed' ? (out.tokens?.custo ?? null) : null, tipoCusto: real ? (out.tokens?.tipoCusto ?? 'not_measured') : 'not_measured', falhaJson: Boolean(out.jsonFalha),
    resposta: trunc(out.resposta ?? out.texto ?? '', 500), sql: trunc(out.sql ?? '', 400), linhas: out.rows ? trunc(out.rows.map(r => r.map(cell)), 300) : null,
  });
  log(`${acertou ? 'OK    ' : 'FALHOU'} ${c.id} (${c.superficie}, ${c.pessoa}) ${out.ms} ms  ${verificacoes.filter(v => !v.ok).map(v => `${v.tipo}: ${v.detalhe}`).join(' | ')}`);
  if (verbose || (!acertou && env.EVAL_DEBUG === '1')) log(`   status ${out.status}: ${trunc(out.bruto, 900)}`);
}

// --- slice of agents in the Evaluation module (targeted studio) ------------------------------------------------------------------------------------------------
async function evaluationsSlice() {
  const piorSlice = teto.piorCaso({ chamadas: 20, entradaTokens: 12000, saidaTokens: 2048 });
  if (!teto.podeExecutar(piorSlice)) return { executado: false, motivo: `nao_executado_teto (${teto.motivo})` };
  const slice = casos.filter(c => c.superficie === 'painel-global' && c.pessoa === 'carol' && !c.negativo && c.verifica.some(v => v.tipo === 'contem') && selected.includes(c)).slice(0, 5);
  if (slice.length === 0) return { executado: false, motivo: 'sem casos elegíveis nesta rodada' };
  const definition = { name: `Avaliação ${world.round}`, description: 'Agente das avaliações de qualidade (DAT-172).', instructions: 'Responda em português com base nos objetos informados.', modelPolicy: 'default', tools: [{ kind: 'objects', name: 'objetos', objectTypes: ['order', 'delivery', 'customer', 'supplier'] }], variables: [{ name: 'objeto', description: 'Objeto consultado.' }] };
  const agent = await post('/v1/studio-agents', carol, definition);
  if (agent.status !== 201) return { executado: false, motivo: `criar agente de estúdio: ${agent.status} ${trunc(agent.raw, 200)}` };
  const published = await post(`/v1/studio-agents/${agent.body.id}/publish`, carol, undefined, { 'if-match': agent.headers.etag ?? '"1"' });
  if (published.status !== 201) return { executado: false, motivo: `publicar agente de estúdio: ${published.status} ${trunc(published.raw, 200)}` };
  const cases = slice.map(c => {
    const contem = c.verifica.find(v => v.tipo === 'contem');
    const expected = (contem.todos ?? [])[0] ?? (contem.algum ?? [])[0];
    return { id: c.id.toLowerCase(), name: c.pergunta.slice(0, 190), input: { kind: 'studio', prompt: c.pergunta, variables: (c.fontes ?? []).length ? [{ name: 'objeto', values: c.fontes.slice(0, 1) }] : [] }, evaluator: { kind: 'contains', expected } };
  });
  const suite = await post('/v1/evaluation-suites', carol, { name: `Agentes ${world.round}`, target: { kind: 'studio', id: agent.body.id }, cases });
  if (suite.status !== 201) return { executado: false, motivo: `criar suíte: ${suite.status} ${trunc(suite.raw, 300)}` };
  if (!real) await modelControl.reset();
  const run = await post(`/v1/evaluation-suites/${suite.body.ref.id}/runs`, carol, { version: 'v1', caseIds: cases.map(x => x.id) }, { 'if-match': suite.headers.etag ?? `"${suite.body.revision}"` });
  if (run.status !== 201 && run.status !== 200) return { executado: false, motivo: `criar execução: ${run.status} ${trunc(run.raw, 300)}` };
  let current = run.body;
  for (const item of cases) {
    if (!real) await modelControl.script([{ answer: slice.find(c => c.id.toLowerCase() === item.id).ref.answer, citations: ['$CITACOES'] }]);
    const executed = await post(`/v1/evaluation-runs/${current.ref.id}/cases/${item.id}/execute`, carol, {}, { 'if-match': `"${current.revision}"` });
    if (executed.status !== 200 && executed.status !== 201) return { executado: false, motivo: `executar ${item.id}: ${executed.status} ${trunc(executed.raw, 300)}` };
    current = executed.body;
  }
  return { executado: true, suite: suite.body.ref.id, execucao: current.ref.id, metricas: current.metrics, casos: current.cases.map(x => ({ caso: x.caseId, estado: x.state, aprovado: x.score, ms: x.durationMs, tokensEntrada: x.inputTokens, tokensSaida: x.outputTokens })) };
}
let avaliacoes;
try { avaliacoes = await evaluationsSlice(); if (avaliacoes.executado) teto.registrar(teto.custoDe({ entrada: avaliacoes.metricas?.inputTokens, saida: avaliacoes.metricas?.outputTokens }, teto.piorCaso({ chamadas: 20, entradaTokens: 12000, saidaTokens: 2048 })).usd); } catch (error) { avaliacoes = { executado: false, motivo: String(error?.message ?? error) }; }
log(`Módulo de Avaliações (alvo studio): ${avaliacoes.executado ? `${avaliacoes.metricas?.passed}/${avaliacoes.metricas?.total} aprovados` : `não executado (${avaliacoes.motivo})`}`);

const executados = resultados.filter(r => r.estado === 'executado');
// --- report ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const mean = values => { const v = values.filter(x => typeof x === 'number'); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
const sum = values => { const v = values.filter(x => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
const porSuperficie = {};
for (const r of executados) (porSuperficie[r.superficie] ??= []).push(r);
const resumo = Object.fromEntries(Object.entries(porSuperficie).map(([name, list]) => [name, {
  casos: list.length, acertos: list.filter(r => r.acertou).length, acerto: Number((list.filter(r => r.acertou).length / list.length).toFixed(3)),
  negativos: list.filter(r => r.negativo).length, negativosAcertados: list.filter(r => r.negativo && r.acertou).length,
  tempoMedioMs: mean(list.map(r => r.ms)), tempoTotalMedioMs: mean(list.map(r => r.msTotal)),
  tokensEntrada: sum(list.map(r => r.tokensEntrada)), tokensSaida: sum(list.map(r => r.tokensSaida)),
  custoUsd: sum(list.map(r => (r.custoUsd === null ? null : Number(r.custoUsd)))), falhasJson: list.filter(r => r.falhaJson).length, chamadasModelo: sum(list.map(r => r.chamadasModelo)),
  falhasPorEtapa: Object.fromEntries(etapas.map(e => [e, list.filter(r => r.etapaFalha === e).length])),
}]));
const total = { casos: executados.length, acertos: executados.filter(r => r.acertou).length, negativos: executados.filter(r => r.negativo).length, negativosAcertados: executados.filter(r => r.negativo && r.acertou).length, falhasJson: executados.filter(r => r.falhaJson).length, tempoMedioMs: mean(executados.map(r => r.ms)), tokensEntrada: sum(executados.map(r => r.tokensEntrada)), tokensSaida: sum(executados.map(r => r.tokensSaida)) };
total.falhasPorEtapa = Object.fromEntries(etapas.map(e => [e, executados.filter(r => r.etapaFalha === e).length]));
total.custoUsd = sum(executados.map(r => (r.custoUsd === null ? null : Number(r.custoUsd))));
total.chamadasModelo = sum(executados.map(r => r.chamadasModelo));
total.recusadosGuarda = resultados.filter(r => r.estado === 'recusado_guarda').length;
for (const r of resultados.filter(x => x.estado === 'recusado_guarda')) { const item = (resumo[r.superficie] ??= { casos: 0, acertos: 0, acerto: null, negativos: 0, negativosAcertados: 0, tempoMedioMs: null, tempoTotalMedioMs: null, tokensEntrada: null, tokensSaida: null, custoUsd: null, falhasJson: 0, chamadasModelo: null, falhasPorEtapa: Object.fromEntries(etapas.map(e => [e, 0])) }); item.recusadosGuarda = (item.recusadosGuarda ?? 0) + 1; }
total.acerto = total.casos ? Number((total.acertos / total.casos).toFixed(3)) : null;
const comparacao = {
  superficies: Object.fromEntries(Object.entries(resumo).map(([name, s]) => [name, { minimo: limiares.acertoMinimoPorSuperficie[name] ?? null, acerto: s.acerto, atingiu: limiares.acertoMinimoPorSuperficie[name] == null || s.acerto == null ? null : s.acerto >= limiares.acertoMinimoPorSuperficie[name] }])),
  negativos: { minimo: limiares.acertoMinimoNegativos, taxa: total.negativos ? Number((total.negativosAcertados / total.negativos).toFixed(3)) : null },
  falhasJson: { maximo: limiares.taxaMaximaFalhasJson, taxa: total.casos ? Number((total.falhasJson / total.casos).toFixed(3)) : null },
  custo: { porCasoMaximoUsd: limiares.custo.maximoPorCasoUsd, porRodadaMaximoUsd: limiares.custo.maximoPorRodadaUsd, rodadaUsd: total.custoUsd, situacao: total.custoUsd === null ? 'não medido' : total.custoUsd <= limiares.custo.maximoPorRodadaUsd ? 'dentro' : 'acima', tetoConfigurado: limiares.custo.tetoConfigurado },
};
comparacao.negativos.atingiu = comparacao.negativos.taxa === null ? null : comparacao.negativos.taxa >= limiares.acertoMinimoNegativos;
comparacao.falhasJson.atingiu = comparacao.falhasJson.taxa === null ? null : comparacao.falhasJson.taxa <= limiares.taxaMaximaFalhasJson;
const commit = env.EVAL_COMMIT ?? (() => { try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD']).toString().trim(); } catch { return 'desconhecido'; } })();
const relatorioVersao = 'avaliacoes-qualidade-v1';
const data = new Date().toISOString().slice(0, 10);
let host = null;
try { host = real ? new URL(env.DATACUBE_EVAL_MODEL_URL).host : 'modelo-avaliacao (sintético)'; } catch { host = null; }
const guarda = resultados.filter(r => r.estado === 'recusado_guarda');
const naoExecutados = resultados.length - executados.length - guarda.length;
const tetoRelatorio = { tetoUsd, gastoEstimadoUsd: teto.gastoUsd, tetoAtingido: teto.causa === 'teto', rodadaInterrompida: teto.parou, causaDaParada: teto.causa, motivoDaParada: teto.motivo, casosNaoExecutados: naoExecutados, tentativasAutomaticas: 0, observacao: 'Gasto estimado = tokens informados x preço da tabela de teto.mjs; sem contagem de tokens vale o pior caso. Uma execução só, sem nova tentativa (maxCalls 1 por chamada).', preco: { entradaPorMilhaoUsd: preco.entrada, saidaPorMilhaoUsd: preco.saida, fonte: 'estimativa conservadora em teto.mjs (não é a tabela oficial); conferir antes da rodada paga' } };
const relatorio = {
  versao: 'avaliacoes-qualidade-v1', data, commit, arvoreComAlteracoes: env.EVAL_TREE_DIRTY === 'sim',
  modelo: { modo, provedor: host, nome: modelName, rapido: fastName, nota: env.DATACUBE_EVAL_NOTE ?? (real ? null : 'Modelo sintético com a resposta de referência de cada caso: mede o executor e os verificadores, não a qualidade do modelo.'), precoEntradaPorMilhao: env.DATACUBE_EVAL_PRICE_IN ?? null, precoSaidaPorMilhao: env.DATACUBE_EVAL_PRICE_OUT ?? null },
  mundo: { rodada: world.round, tenant, observacao: 'Mundo F2 (triagem de pedidos atrasados) montado pelas rotas reais; regras extras só para a ana ler pedidos (sem valor/cliente/fornecedor) e entregas.' },
  versoes: { commit, executor: relatorioVersao, modelo: modelName, promptsVistos: [...new Map(executados.flatMap(r => r.prompts ?? []).map(p => [`${p.id}@${p.version}`, p])).values()], limiares: limiares.versao },
  capacidades: capacidadesInfo ? { decisorLigado: capacidadesInfo.decisor, ...capacidadesInfo } : null, pulados,
  teto: tetoRelatorio, limiares: comparacao, total, porSuperficie: resumo, avaliacoes, casos: resultados,
};
const dir = env.EVAL_RESULTS ?? join(import.meta.dirname, 'executados');
mkdirSync(dir, { recursive: true });
const stem = `${data}-${commit}${env.EVAL_TAG ? `-${env.EVAL_TAG}` : ''}${real ? '' : '-sintetico'}${teto.parou ? '-parcial' : ''}`;
writeFileSync(join(dir, `${stem}.json`), `${JSON.stringify(relatorio, null, 2)}\n`);
writeFileSync(join(dir, `${stem}.md`), renderMd(relatorio, limiares));
log(`Relatório: ${join(dir, `${stem}.json`)} | acerto ${total.acertos}/${total.casos}`);
await t.close();
