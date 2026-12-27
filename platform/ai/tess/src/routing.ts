// Auto routing (ADR-27), Tess side: model registration and reason per step, stability between steps and questions, and the receipt summary.
// Nothing here chooses a model: Tess only informs the type of task and what it used before; who orders the candidates (always within the policy, ACL, the
// classification lock and the budget) is the router.
import { money, usd } from '@datacube/ai-router';
import type { InvokeResult, TaskType, WantedTier } from '@datacube/ai-router';
import type { RoutingTrace } from '@datacube/contracts-ts';
import type { Stage } from './task-type.ts';

/** Big context: Changing models throws away the current cache and costs more than you earn. */
export const stickyContextTokens = 20_000;

export interface RoutedStep { index: number; stage: Stage; model: string; providerModel: string; invocation: string; trace: RoutingTrace; costUsd: string | null }
export interface RouteSnapshot { steps: RoutedStep[]; last?: { model: string; tier: WantedTier | null }; stage: Stage; escalateNext: boolean }
/** What the conversation has already shown: type of last answer and last model by type (read from receipt of previous invocations). */
export interface RoutePrior { previous?: TaskType; byType: Record<string, string> }
export interface TaskHint { type: TaskType; escalate?: boolean; sticky?: string; stickyForce?: boolean; stickyTier?: WantedTier }

export function createRouting(snapshot: RouteSnapshot | undefined) {
  let prior: RoutePrior = { byType: {} };
  let person: string | undefined;
  const steps: RoutedStep[] = snapshot?.steps ?? [];
  let last = snapshot?.last;
  let stage: Stage = snapshot?.stage ?? 'question';
  let escalateNext = snapshot?.escalateNext ?? false;
  return {
    get stage(): Stage { return stage; },
    set stage(value: Stage) { stage = value; },
    get previous(): TaskType | undefined { return prior.previous; },
    /** What the conversation has already used (read from previous receipts). */
    setPrior(value: RoutePrior): void { prior = value; },
    /** Model chosen by the person (already validated against politics): goes ahead and does not change. */
    setPerson(id: string | undefined): void { person = id; },
    /** The next call remakes the step with the strong level (verifiable failure of a fast step). It goes once. */
    escalate(): void { if (last?.tier === 'fast') escalateNext = true; },
    /** Signs of stability and of rising from level to next call. `contextTokens` decides if the current model gets stuck (cache). */
    hint(type: TaskType, contextTokens: number): TaskHint {
      const hint: TaskHint = { type };
      if (escalateNext) { hint.escalate = true; escalateNext = false; }
      if (person !== undefined) return { ...hint, sticky: person, stickyForce: true };
      if (last !== undefined) {
        // Within the run only changes when the preferred level changes; with large context never changes (saved to rise level).
        hint.sticky = last.model;
        if (last.tier !== null) hint.stickyTier = last.tier;
        if (contextTokens > stickyContextTokens && hint.escalate !== true) hint.stickyForce = true;
      } else if (prior.byType[type] !== undefined) hint.sticky = prior.byType[type]!;
      return hint;
    },
    record(at: Stage, result: InvokeResult): void {
      const trace: RoutingTrace = result.decision.trace ?? { routing: 'fixed', taskType: null, tier: null, costTier: 'balanced' };
      steps.push({ index: steps.length + 1, stage: at, model: result.answeredBy.id, providerModel: result.answeredBy.providerModelId, invocation: result.invocationId, trace, costUsd: result.usage.costUsd });
      last = { model: result.answeredBy.id, tier: trace.tier ?? null };
    },
    snapshot(): RouteSnapshot { return { steps: [...steps], ...(last ? { last } : {}), stage, escalateNext }; },
    /** Receipt `routing` block: model and reason per step, and abstract (steps per model and cost). Absent without steps. */
    view(): { routing: { steps: RoutedStep[]; summary: { steps: number; costUsd: string; models: Array<{ model: string; providerModel: string; steps: number; costUsd: string }> } } } | undefined {
      if (!steps.length) return undefined;
      const by = new Map<string, { providerModel: string; steps: number; cost: bigint }>();
      let total = 0n;
      for (const step of steps) {
        const cost = step.costUsd === null ? 0n : money(step.costUsd);
        total += cost;
        const entry = by.get(step.model) ?? { providerModel: step.providerModel, steps: 0, cost: 0n };
        entry.steps += 1;
        entry.cost += cost;
        by.set(step.model, entry);
      }
      const fmt = (value: bigint): string => usd(value * 1_000_000n);
      return { routing: { steps: [...steps], summary: { steps: steps.length, costUsd: fmt(total), models: [...by].map(([model, e]) => ({ model, providerModel: e.providerModel, steps: e.steps, costUsd: fmt(e.cost) })) } } };
    },
  };
}
export type Routing = ReturnType<typeof createRouting>;

/** Last model by type and type of last reply, from the `routing` receipts of previous invocations (most recent first). */
export function priorFrom(rows: Array<{ steps: RoutedStep[] | null }>): RoutePrior {
  const byType: Record<string, string> = {};
  let previous: TaskType | undefined;
  for (const row of rows) {
    const list = row.steps ?? [];
    if (previous === undefined) previous = list.find(step => step.stage === 'question' && step.trace.taskType !== null)?.trace.taskType ?? undefined;
    for (const step of [...list].reverse()) {
      const type = step.trace.taskType;
      if (type !== null && byType[type] === undefined) byType[type] = step.model;
    }
  }
  return { ...(previous === undefined ? {} : { previous }), byType };
}
