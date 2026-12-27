// DAT-178 T6: a span by call to the model and Tess tool, connected to the active trace. Only ids and numbers enter: text values that do not appear to
// be identifier (spaces, phrases, SQL, result) are discarded here before the exporter's writing. Without telemetry installed, nothing happens.
import type { Telemetry } from './tracing.ts';
import { SpanStatusCode } from '@opentelemetry/api';

let current: Pick<Telemetry, 'startSpan'> | undefined;
export function installStepTelemetry(telemetry: Pick<Telemetry, 'startSpan'> | undefined): void { current = telemetry; }

export type StepAttributes = Record<string, string | number | boolean | null | undefined>;
export interface StepSpan { end(attributes?: StepAttributes): void; fail(error: unknown, attributes?: StepAttributes): void }
const idLike = /^[A-Za-z0-9_.:@/,+-]{1,160}$/;
function clean(attributes: StepAttributes | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (typeof value === 'number') { if (Number.isFinite(value)) out[key] = value; }
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string' && idLike.test(value)) out[key] = value;
  }
  return out;
}
/** Only the error code (never the message, which can load question or result text). */
export function errorCodeOf(error: unknown): string {
  const raw = (error as { code?: unknown; status?: unknown } | null)?.code ?? (error as { status?: unknown } | null)?.status;
  const code = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : 'error';
  return idLike.test(code) ? code : 'error';
}
const none: StepSpan = { end() {}, fail() {} };

/** `tess.model.call` or `tess.tool.call`. Latency = span duration; tokens, cost, error and fallback go as numerical or boolean attributes. */
export function startStepSpan(name: 'tess.model.call' | 'tess.tool.call', attributes: StepAttributes): StepSpan {
  if (!current) return none;
  const span = current.startSpan(name, clean(attributes));
  let done = false;
  return {
    end(extra) { if (done) return; done = true; span.setAttributes(clean(extra)); span.end(); },
    fail(error, extra) {
      if (done) return; done = true;
      const code = errorCodeOf(error);
      span.setAttributes({ ...clean(extra), 'tess.error': true, 'tess.error.code': code });
      span.setStatus({ code: SpanStatusCode.ERROR, message: code });
      span.end();
    },
  };
}
