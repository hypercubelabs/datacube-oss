// Tess Auto routing (ADR-27) on the screens: the Models form of Settings › Workspace admin › Tess, the "Answered by" line under each answer
// and the model choice of a person. Pure helpers first (checked by scripts/tess-routing.test.mjs), then the calls to the real API.
// The server reads the policy "default": mode `automatic` (Auto) or `fixed`, with the choices in `rules`.
import {request, segment} from '../real/api.js';
import {servingApi, TESS_POLICY_ID} from './serving-api.js';
import {t} from '../core/i18n.js';

export const COST_TIERS = Object.freeze(['low', 'balanced', 'high']);
export const TIERS = Object.freeze(['fast', 'strong']);
export const MAX_ALLOWED = 200;
const cap = text => text.charAt(0).toUpperCase() + text.slice(1);

// "claude-haiku-4-5" -> "Claude Haiku 4.5"; "gpt-4.1-mini" -> "GPT-4.1 mini"; anything else as the provider writes it.
export function modelLabel(providerModel) {
  const name = String(providerModel ?? '');
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(name);
  if (claude) return `Claude ${cap(claude[1])} ${claude[2]}${claude[3] ? '.' + claude[3] : ''}`;
  const gpt = /^gpt-([0-9][\w.]*?)(?:-(mini|nano))?$/.exec(name);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ' ' + gpt[2] : ''}`;
  return name;
}
// The short name used in the summary: "Sonnet", "Haiku", "GPT-4.1 mini".
export function modelShort(providerModel) {
  const claude = /^claude-(opus|sonnet|haiku)-/.exec(String(providerModel ?? ''));
  return claude ? cap(claude[1]) : modelLabel(providerModel);
}
const TASKS = ['chat', 'explain', 'describe', 'sql_simple', 'sql_complex', 'sql_fix', 'act', 'long_context', 'internal'];
const STAGES = ['question', 'sql', 'read_result', 'repair', 'propose', 'final', 'typed', 'memory', 'summary'];
export const taskLabel = task => TASKS.includes(task) ? t('tessAuto.task.' + task) : '';
export const stageLabel = stage => STAGES.includes(stage) ? t('tessAuto.stage.' + stage) : '';
export function costText(value) {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return '';
  return t('tessAuto.cost', {value: n === 0 ? '0.00' : n >= 0.01 ? n.toFixed(2) : n.toFixed(4)});
}

// What goes under an answer. `routing` is TessInvocation.routing; older answers have none and show nothing.
// line: "Answered by Claude Haiku 4.5 · Auto · explain"; summary (only with several steps): "8 steps · 3 on Sonnet, 3 on Haiku · US$ 0.06".
export function routingNote(routing) {
  const steps = Array.isArray(routing?.steps) ? routing.steps : [];
  if (!steps.length) return null;
  const last = [...steps].reverse().find(step => step.stage === 'final' || step.stage === 'typed') ?? steps[steps.length - 1];
  const auto = last.trace?.routing === 'auto', task = auto ? taskLabel(last.trace.taskType) : '';
  const extra = [last.trace?.escalated ? t('tessAuto.escalated') : '', last.trace?.fallbackFrom ? t('tessAuto.fallback') : ''].filter(Boolean);
  const line = [t('tessAuto.answeredBy', {model: modelLabel(last.providerModel)}), t(auto ? 'tessAuto.auto' : 'tessAuto.fixed'), task, ...extra].filter(Boolean).join(' · ');
  const sum = routing.summary, many = sum && sum.steps > 1;
  const summary = many ? [t('tessAuto.steps', {count: sum.steps}), (sum.models || []).map(m => t('tessAuto.onModel', {count: m.steps, model: modelShort(m.providerModel)})).join(', '), costText(sum.costUsd)].filter(Boolean).join(' · ') : '';
  const detail = steps.map(step => ({
    index: step.index, stage: stageLabel(step.stage), model: modelLabel(step.providerModel),
    how: [t(step.trace?.routing === 'auto' ? 'tessAuto.auto' : 'tessAuto.fixed'), step.trace?.routing === 'auto' ? taskLabel(step.trace.taskType) : '', step.trace?.escalated ? t('tessAuto.escalated') : '', step.trace?.fallbackFrom ? t('tessAuto.fallback') : ''].filter(Boolean).join(' · '),
    cost: costText(step.costUsd),
  }));
  return {line, summary, detail};
}

// ---------- the Models form ----------
const blended = model => model?.price ? Number(model.price.inputPerMillion) + Number(model.price.outputPerMillion) : 0;
// The level of each allowed model: the one the admin gave, else by price (up to the middle between the cheapest and the dearest is fast).
// Same rule as the server (router/auto.ts), so the screen shows what Auto will do.
export function deriveTiers(models, explicit = {}) {
  const prices = models.filter(model => model.price?.billing !== 'provider_managed').map(blended), low = Math.min(...prices), high = Math.max(...prices), out = {};
  for (const model of models) {
    const given = explicit[model.id];
    out[model.id] = TIERS.includes(given) ? given : model.price?.billing === 'provider_managed' || high === low ? 'strong' : blended(model) * 2 <= low + high ? 'fast' : 'strong';
  }
  return out;
}
// The form as the screen keeps it, from the policy read and the registered models.
export function formOf(policy, models) {
  const rules = policy?.rules ?? {}, allowed = (policy?.allowedModels ?? []).map(ref => ref.id);
  const auto = policy?.mode === 'automatic';
  const pinned = rules.pinnedByMode?.ask;
  const tiers = deriveTiers(models.filter(model => allowed.includes(model.id)), rules.modelTiers);
  const fallback = [...(rules.fallbackOrder ?? []).filter(id => allowed.includes(id)), ...allowed.filter(id => !(rules.fallbackOrder ?? []).includes(id))];
  return {mode: auto ? 'auto' : 'fixed', fixed: allowed.includes(pinned) ? pinned : (allowed[0] ?? ''), allowed, tiers, costTier: COST_TIERS.includes(rules.costTier) ? rules.costTier : 'balanced', fallback: [...new Set(fallback)], personChoice: rules.allowPersonModelChoice === true};
}
// The fallback list in screen order: the saved order for allowed models, the rest after.
export const fallbackList = form => [...new Set([...form.fallback.filter(id => form.allowed.includes(id)), ...form.allowed])];
// The request that writes a new version of the policy. Region, retention, budget and the other fields stay as they are.
export function routingPolicyBody({existing, form, models}) {
  if (!existing) throw new Error(t('tessAuto.errNoPolicy'));
  if (!form.allowed.length) throw new Error(t('tessAuto.errNoModel'));
  if (form.allowed.length > MAX_ALLOWED) throw new Error(t('tessAuto.errTooMany', {count: MAX_ALLOWED}));
  const fixed = form.mode === 'fixed';
  if (fixed && !form.allowed.includes(form.fixed)) throw new Error(t('tessAuto.errFixedNotAllowed'));
  const picked = form.allowed.map(id => models.find(model => model.id === id));
  if (picked.some(model => !model?.ref)) throw new Error(t('tessAuto.errUnknownModel'));
  if (!fixed && picked.every(model => model.price?.billing === 'provider_managed')) throw new Error(t('tessAccount.autoNeedsPrice'));
  const {providerManagedModel: previousBilling, ...existingRules} = existing.rules ?? {};
  const order = fallbackList(form), pinnedId = fixed ? form.fixed : (order[0] ?? form.allowed[0]);
  const rules = {
    ...existingRules,
    ...(fixed && picked.find(model => model.id === pinnedId)?.price?.billing === 'provider_managed' ? {providerManagedModel:pinnedId} : {}),
    pinnedByMode: {ask: pinnedId, explain: pinnedId, act: pinnedId},
    modelTiers: Object.fromEntries(form.allowed.map(id => [id, form.tiers[id]]).filter(([, tier]) => TIERS.includes(tier))),
    costTier: COST_TIERS.includes(form.costTier) ? form.costTier : 'balanced',
    fallbackOrder: fixed ? order.filter(id => id !== pinnedId) : order,
    allowPersonModelChoice: form.personChoice === true,
    ...(existing.rules?.taskTiers ? {taskTiers: existing.rules.taskTiers} : {}),
  };
  const regions = [...new Set([...(existing.regions ?? []), ...picked.flatMap(model => model.regions ?? [])])];
  return {id: existing.ref?.id ?? TESS_POLICY_ID, mode: fixed ? 'fixed' : 'automatic', allowedModels: picked.map(model => model.ref), regions, retention: existing.retention, externalContextAllowed: existing.externalContextAllowed, budgetUsd: existing.budgetUsd, rules};
}
// The words of a refused save, readable by an admin.
export function routingError(error) {
  if (!error || typeof error.status !== 'number') return error?.message || t('tessAuto.errSave');
  if (error.status === 403) return t('tessAuto.errDenied');
  if (error.status === 409 || error.status === 412) return t('tessAuto.errChanged');
  if (error.status === 400 || error.status === 422) {
    const fields = (error.details ?? []).map(item => item.field).filter(Boolean).join(', ');
    return t('tessAuto.errInvalid') + (fields ? ` (${fields})` : '') + (error.serverMessage ? ` ${error.serverMessage}` : '');
  }
  return error.message || t('tessAuto.errSave');
}
// A registered model for the form: the registry entry with its provider's region, or a bare entry when only the policy knows it.
export function modelEntry(model, providers) {
  const provider = providers.find(item => item.ref.id === model.provider?.id);
  return {id: model.ref.id, ref: model.ref, name: modelLabel(model.providerModelId) || model.ref.id, providerModel: model.providerModelId, contextTokens: model.contextTokens, price: model.price, regions: provider?.regions ?? [], local: provider?.kind === 'local', allowed: model.allowed !== false};
}

// ---------- calls ----------
const path = segment;
export const tessRoutingApi = {
  // The policy "default" and the registered models. A model the policy names but the registry does not show stays in the list by its id.
  async read(signal) {
    const policy = await servingApi.policy(signal, TESS_POLICY_ID);
    if (!policy) return {policy: null, models: [], form: null};
    const registry = (await request('/v1/ai-gateway/registry', {signal})).body;
    if (!registry || !Array.isArray(registry.models) || !Array.isArray(registry.providers)) throw new Error(t('tessAuto.errRegistry'));
    const models = registry.models.map(model => modelEntry(model, registry.providers));
    for (const ref of policy.allowedModels) if (!models.some(model => model.id === ref.id)) models.push({id: ref.id, ref, name: ref.id, providerModel: ref.id, price: null, regions: [], missing: true});
    return {policy, models, form: formOf(policy, models)};
  },
  async save({policy, models, form}) {
    const body = routingPolicyBody({existing: policy, form, models});
    await servingApi.savePolicy(body, policy.etag);
  },
  // What a person may choose in the chat and the CLI. Null when the policy cannot be read (then there is no choice to offer).
  async personChoice(signal) {
    try {
      const {policy, models} = await this.read(signal);
      if (!policy) return null;
      const rules = policy.rules ?? {}, ids = policy.allowedModels.map(ref => ref.id), tiers = deriveTiers(models.filter(model => ids.includes(model.id)), rules.modelTiers);
      return {auto: policy.mode === 'automatic', allow: rules.allowPersonModelChoice === true, models: ids.map(id => ({id, name: models.find(model => model.id === id)?.name ?? id, tier: tiers[id]}))};
    } catch (error) { if (error?.name === 'AbortError') throw error; return null; }
  },
  // The routing block of an answer already given.
  async answerRouting(invocationId, signal) {
    const body = (await request(`/v1/agent-invocations/${path(invocationId)}`, {signal})).body;
    return body?.result?.routing ?? null;
  },
};
