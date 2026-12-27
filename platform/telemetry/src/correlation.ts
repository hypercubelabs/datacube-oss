// Correlation request → run → attempt. The identifiers travel in the asynchronous context (OpenTelemetry),
// then any span, log or audit record created during the request sees them without passing parameters.
// traceId comes from active span. runId/attemptId arrive by internal header (worker → API) or are fixed by the
// code that creates execution (withCorrelation). They serve to assign telemetry, never to authorize anything.
import { context, createContextKey, trace } from '@opentelemetry/api';
import { requestIdPattern } from '@datacube/contracts-ts';

export interface Correlation {
  requestId?: string;
  traceId?: string;
  spanId?: string;
  runId?: string;
  attemptId?: string;
}

const key = createContextKey('datacube.correlation');

export const runIdHeader = 'x-datacube-run-id';
export const attemptIdHeader = 'x-datacube-attempt-id';

type Ids = Pick<Correlation, 'requestId' | 'runId' | 'attemptId'>;

function valid(value: unknown): string | undefined {
  return typeof value === 'string' && requestIdPattern.test(value) ? value : undefined;
}

/** Read runId/attemptId of internal headers; values outside the v1 identifiers standard are discarded. */
export function correlationFromHeaders(headers: Record<string, unknown>): Pick<Correlation, 'runId' | 'attemptId'> {
  const out: Pick<Correlation, 'runId' | 'attemptId'> = {};
  const runId = valid(headers[runIdHeader]);
  const attemptId = valid(headers[attemptIdHeader]);
  if (runId) out.runId = runId;
  if (attemptId) out.attemptId = attemptId;
  return out;
}

/** Context with the identifiers merged to those already present (new ones prevail). */
export function contextWithCorrelation(base: ReturnType<typeof context.active>, ids: Ids): ReturnType<typeof context.active> {
  const previous = base.getValue(key) as Ids | undefined;
  return base.setValue(key, { ...previous, ...Object.fromEntries(Object.entries(ids).filter(([, v]) => v !== undefined)) });
}

/** Runs `fn` with runId/attemptId (e/ou requestId) added to the current correlation. */
export function withCorrelation<T>(ids: Ids, fn: () => T): T {
  return context.with(contextWithCorrelation(context.active(), ids), fn);
}

/** Current context correlation: recorded identifiers + traceId/spanId of active span. */
export function currentCorrelation(): Correlation {
  const ids = (context.active().getValue(key) as Ids | undefined) ?? {};
  const span = trace.getActiveSpan()?.spanContext();
  const out: Correlation = { ...ids };
  if (span && trace.isSpanContextValid(span)) {
    out.traceId = span.traceId;
    out.spanId = span.spanId;
  }
  return out;
}

/** Span attributes for current correlation (stable names, consultable in the collector). */
export function correlationAttributes(correlation: Correlation = currentCorrelation()): Record<string, string> {
  const out: Record<string, string> = {};
  if (correlation.requestId) out['datacube.request_id'] = correlation.requestId;
  if (correlation.runId) out['datacube.run_id'] = correlation.runId;
  if (correlation.attemptId) out['datacube.attempt_id'] = correlation.attemptId;
  return out;
}
