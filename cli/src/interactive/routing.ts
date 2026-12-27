// Tess Auto routing in terminal (ADR-27): the line "Answered by ...", the step summary, the cost range and the choice of model.
// Pure functions (no network); the session reads the policy and registration and delivers the data already ready.

export type Effort = 'low' | 'auto' | 'high';
export const EFFORTS: readonly { value: Effort; word: 'low' | 'balanced' | 'high' }[] = [
  { value: 'low', word: 'low' }, { value: 'auto', word: 'balanced' }, { value: 'high', word: 'high' },
];
/** "/effort balanced" is `auto` in the invocation; it also accepts the words of the API. */
export function parseEffort(word: string | undefined): Effort | null {
  const w = (word ?? '').trim().toLowerCase();
  return w === 'low' ? 'low' : w === 'balanced' || w === 'auto' ? 'auto' : w === 'high' ? 'high' : null;
}
export const effortWord = (effort: Effort): string => EFFORTS.find(e => e.value === effort)?.word ?? 'balanced';

export const routingStrings = {
  modelSummary: 'Show the Tess routing (Auto or a fixed model) and choose a model for this session',
  effortSummary: 'Set the cost tier for this session: low, balanced or high',
  effortUsage: '[low|balanced|high]',
  effortSet: (word: string) => `Cost tier for this session: ${word}.`,
  effortHelp: 'Use /effort low, /effort balanced or /effort high.',
  effortFooter: (word: string) => `${word} · /effort`,
  routingAuto: 'Tess routing: Auto. Tess picks the model for each question.',
  routingFixed: (model: string) => `Tess routing: fixed on ${model}.`,
  allowed: 'Allowed models:',
  sessionModel: (model: string) => `Model for this session: ${model}.`,
  sessionAuto: 'Model for this session: Auto.',
  adminSet: 'Your workspace admin set the Tess routing; people cannot choose the model.',
  unknownModel: (name: string) => `No allowed model matches "${name}". Use /model to see the list.`,
  ambiguousModel: (name: string) => `More than one allowed model matches "${name}". Type more of its name.`,
  usage: 'Use /model <name> to choose a model for this session, or /model auto to go back to Auto.',
  unavailable: 'The Tess routing could not be read now.',
  answeredBy: (model: string) => `Answered by ${model}`,
  auto: 'Auto', fixed: 'Fixed', escalated: 'retried on the strong model', fallback: 'reserve model',
};

const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** "claude-haiku-4-5" turns "Claude Haiku 4.5"; "gpt-4.1-mini", "GPT-4.1 mini"; the rest as the provider writes. */
export function modelLabel(providerModel: string | undefined): string {
  const name = String(providerModel ?? '');
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(name);
  if (claude) return `Claude ${cap(claude[1]!)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`;
  const gpt = /^gpt-([0-9][\w.]*?)(?:-(mini|nano))?$/.exec(name);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2]}` : ''}`;
  return name;
}
export function modelShort(providerModel: string | undefined): string {
  const claude = /^claude-(opus|sonnet|haiku)-/.exec(String(providerModel ?? ''));
  return claude ? cap(claude[1]!) : modelLabel(providerModel);
}
const TASKS: Record<string, string> = { chat: 'chat', explain: 'explain', describe: 'describe', sql_simple: 'simple SQL', sql_complex: 'complex SQL', sql_fix: 'fix SQL', act: 'act', long_context: 'long context', internal: 'internal' };

/** The `routing` block of the receipt (TessInvocation.routing). Old receipts do not have it. */
export interface RoutingBlock {
  steps: { index: number; stage: string; model: string; providerModel: string; trace: { routing: 'auto' | 'fixed'; taskType: string | null; escalated?: boolean; fallbackFrom?: string }; costUsd: string | null }[];
  summary: { steps: number; costUsd: string; models: { model: string; providerModel: string; steps: number; costUsd: string }[] };
}
const cost = (value: string | null | undefined): string => {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return '';
  return `US$ ${n === 0 ? '0.00' : n >= 0.01 ? n.toFixed(2) : n.toFixed(4)}`;
};
/** Lines dim under the answer: "Answered by Claude Haiku 4.5 · Auto · explain" and, with several steps, "8 steps · 3 on Sonnet, 3 on Haiku · US$ 0.06". */
export function routingLines(routing: RoutingBlock | undefined | null): string[] {
  const steps = Array.isArray(routing?.steps) ? routing.steps : [];
  if (!routing || !steps.length) return [];
  const last = [...steps].reverse().find(s => s.stage === 'final' || s.stage === 'typed') ?? steps[steps.length - 1]!;
  const auto = last.trace?.routing === 'auto', task = auto ? (TASKS[last.trace.taskType ?? ''] ?? '') : '';
  const line = [routingStrings.answeredBy(modelLabel(last.providerModel)), auto ? routingStrings.auto : routingStrings.fixed, task,
    last.trace?.escalated ? routingStrings.escalated : '', last.trace?.fallbackFrom ? routingStrings.fallback : ''].filter(Boolean).join(' · ');
  const out = [line];
  const sum = routing.summary;
  if (sum && sum.steps > 1) {
    out.push([`${sum.steps} steps`, (sum.models ?? []).map(m => `${m.steps} on ${modelShort(m.providerModel)}`).join(', '), cost(sum.costUsd)].filter(Boolean).join(' · '));
  }
  return out;
}

/** What politics allows the person: Self or fixed, the models allowed with the level and if they can choose. */
export interface RoutingChoice { auto: boolean; fixedModel: string; allow: boolean; models: { id: string; name: string; tier: 'fast' | 'strong' }[] }
interface PolicyLike { mode?: string; allowedModels?: { id: string }[]; rules?: { pinnedByMode?: { ask?: string }; modelTiers?: Record<string, string>; allowPersonModelChoice?: boolean } }
interface ModelLike { ref: { id: string }; providerModelId?: string; price?: { inputPerMillion: string; outputPerMillion: string } }
export function routingChoice(policy: PolicyLike, registry: { models?: ModelLike[] } | null): RoutingChoice {
  const ids = (policy.allowedModels ?? []).map(r => r.id), known = registry?.models ?? [];
  const find = (id: string): ModelLike | undefined => known.find(m => m.ref.id === id);
  const blended = (id: string): number => { const p = find(id)?.price; return p ? Number(p.inputPerMillion) + Number(p.outputPerMillion) : 0; };
  const prices = ids.map(blended), low = Math.min(...prices), high = Math.max(...prices);
  const models = ids.map(id => {
    const given = policy.rules?.modelTiers?.[id];
    const tier: 'fast' | 'strong' = given === 'fast' || given === 'strong' ? given : high === low ? 'strong' : blended(id) * 2 <= low + high ? 'fast' : 'strong';
    return { id, name: modelLabel(find(id)?.providerModelId) || id, tier };
  });
  const pinned = policy.rules?.pinnedByMode?.ask ?? '';
  return { auto: policy.mode === 'automatic', fixedModel: models.find(m => m.id === pinned)?.name ?? pinned, allow: policy.rules?.allowPersonModelChoice === true, models };
}
/** `/model` text without argument. */
export function modelReport(choice: RoutingChoice, current: string | undefined): string[] {
  const lines = [choice.auto ? routingStrings.routingAuto : routingStrings.routingFixed(choice.fixedModel), routingStrings.allowed];
  for (const m of choice.models) lines.push(`  ${m.id === current ? '❯' : ' '} ${m.name}  ${m.tier}`);
  lines.push(choice.allow ? routingStrings.usage : routingStrings.adminSet);
  if (choice.allow) lines.splice(lines.length - 1, 0, current ? routingStrings.sessionModel(choice.models.find(m => m.id === current)?.name ?? current) : routingStrings.sessionAuto);
  return lines;
}
/** Finds the model by type name (id or part of name, without case differences). */
export function pickModel(choice: RoutingChoice, name: string): { model?: RoutingChoice['models'][number]; error?: string } {
  const q = name.trim().toLowerCase();
  const exact = choice.models.filter(m => m.id.toLowerCase() === q || m.name.toLowerCase() === q);
  const hits = exact.length ? exact : choice.models.filter(m => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  if (hits.length === 1) return { model: hits[0]! };
  return { error: hits.length ? routingStrings.ambiguousModel(name) : routingStrings.unknownModel(name) };
}
export const NL = String.fromCharCode(10);
