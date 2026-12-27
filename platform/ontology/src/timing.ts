// Call observability: no domain data, SQL or callback errors.
export type OntologyTimingStage =
  | 'version.request' | 'version.workspace_lock' | 'version.request_validation' | 'version.shape_lock'
  | 'version.authorization' | 'version.idempotency' | 'version.type_lock' | 'version.current_visibility'
  | 'version.evolution' | 'version.insert' | 'version.outbox' | 'version.backfill' | 'version.reproject' | 'version.finalize'
  | 'version.response' | 'version.idempotency_finish'
  | 'backfill.locks' | 'backfill.prepare' | 'backfill.projection_lock' | 'backfill.relations' | 'backfill.writeback'
  | 'join.lock' | 'join.catalog' | 'join.read_validate' | 'join.write';

export type OntologyTimingObserver = (stage: OntologyTimingStage, durationMs: number) => void;

/** Each advance ends the previous step; finish finally includes refusals and errors. */
export function phaseTimer(observer: OntologyTimingObserver | undefined, initial: OntologyTimingStage): { next(stage: OntologyTimingStage): void; finish(): void } {
  if (!observer) return { next() {}, finish() {} };
  let stage = initial;
  let started = performance.now();
  let finished = false;
  const emit = () => {
    const elapsed = performance.now() - started;
    // Telemetry never decides whether a publication confirms or undoes the transaction.
    try { observer(stage, elapsed); } catch { /* logging failure does not change result */ }
  };
  return {
    next(nextStage) {
      if (finished) return;
      emit();
      stage = nextStage;
      started = performance.now();
    },
    finish() {
      if (finished) return;
      finished = true;
      emit();
    },
  };
}
