// Traces OpenTelemetry written before recording. Two independent barriers:
//   1. startSpan/withSpan/recordError already record attributes and messages written (the span in memory never keep the secret);
//   2. RedactingSpanExporter redraws everything that comes out of the process, including code-created spans that do not
//      passed through here. The collector has a third (redation processor), set to distribution/compose.
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { Attributes, AttributeValue, Span, Tracer } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import type { ExportResult } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { correlationAttributes } from './correlation.ts';
import { createLogger } from './logger.ts';
import type { Logger, LoggerOptions } from './logger.ts';
import { isSensitiveKey, redactError, redactSql, redactText, REDACTED } from './redact.ts';

const sqlKeys = new Set(['db.statement', 'db.query.text']);

function redactAttributeValue(key: string, value: AttributeValue | undefined): AttributeValue | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (isSensitiveKey(key)) return value.map(() => REDACTED) as AttributeValue;
    return value.map(item => (typeof item === 'string' ? redactText(item) : item)) as AttributeValue;
  }
  if (isSensitiveKey(key)) return REDACTED;
  if (sqlKeys.has(key)) return redactText(redactSql(value as string));
  return redactText(value as string);
}

export function redactAttributes(attributes: Attributes | undefined): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const clean = redactAttributeValue(key, value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

/** Copy of the span ready to exit the process: name, attributes, events, links and status message drafted. */
export function sanitizeSpan(span: ReadableSpan): ReadableSpan {
  return {
    name: redactText(span.name),
    kind: span.kind,
    spanContext: () => span.spanContext(),
    parentSpanContext: span.parentSpanContext,
    startTime: span.startTime,
    endTime: span.endTime,
    status: span.status.message === undefined ? span.status : { code: span.status.code, message: redactText(span.status.message) },
    attributes: redactAttributes(span.attributes),
    links: span.links.map(link => ({ context: link.context, attributes: redactAttributes(link.attributes), droppedAttributesCount: link.droppedAttributesCount })),
    events: span.events.map(event => ({ name: redactText(event.name), time: event.time, attributes: redactAttributes(event.attributes), droppedAttributesCount: event.droppedAttributesCount })),
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

export class RedactingSpanExporter implements SpanExporter {
  readonly inner: SpanExporter;
  constructor(inner: SpanExporter) {
    this.inner = inner;
  }
  export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
    this.inner.export(spans.map(sanitizeSpan), resultCallback);
  }
  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
  async forceFlush(): Promise<void> {
    await this.inner.forceFlush?.();
  }
}

let globalsInstalled = false;
function installGlobals(): void {
  if (globalsInstalled) return;
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  globalsInstalled = true;
}

export interface TelemetryOptions {
  serviceName: string;
  serviceVersion: string;
  /** Base of the collector OTLP/HTTP (e.g.: http://otel-collector:4318). Without it and without `exporter`, nothing comes out of the process. */
  otlpEndpoint?: string;
  /** Alternative exporter (tests). It also goes through the writing. */
  exporter?: SpanExporter;
  /** `simple` exports each span at the end (tests); `batch` (default) groups. */
  processor?: 'batch' | 'simple';
  logger?: LoggerOptions;
}

export interface Telemetry {
  readonly tracer: Tracer;
  readonly logger: Logger;
  startSpan(name: string, attributes?: Attributes, kind?: SpanKind): Span;
  /** Creates an asset's child span, runs `fn` with it active, records failure and closes. */
  withSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T> | T, kind?: SpanKind): Promise<T>;
  /** Registers span failure as `exception` event and marks it as error. */
  recordError(span: Span, error: unknown): void;
  /** Only the `exception` event (no error mark): for deliberate 4xx replies, which are not server failure. */
  recordException(span: Span, error: unknown): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

export function createTelemetry(options: TelemetryOptions): Telemetry {
  installGlobals();
  const inner = options.exporter ?? (options.otlpEndpoint ? new OTLPTraceExporter({ url: `${options.otlpEndpoint.replace(/\/+$/, '')}/v1/traces`, timeoutMillis: 5000 }) : undefined);
  const exporter = inner ? new RedactingSpanExporter(inner) : undefined;
  const processor = exporter
    ? (options.processor === 'simple' ? new SimpleSpanProcessor({ exporter }) : new BatchSpanProcessor({ exporter, scheduledDelayMillis: 2000, maxQueueSize: 512, maxExportBatchSize: 128 }))
    : undefined;
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': options.serviceName, 'service.version': options.serviceVersion }),
    spanProcessors: processor ? [processor] : [],
  });
  const tracer = provider.getTracer('datacube.telemetry', options.serviceVersion);
  const logger = createLogger({ service: options.serviceName, ...options.logger });

  function startSpan(name: string, attributes: Attributes = {}, kind: SpanKind = SpanKind.INTERNAL): Span {
    return tracer.startSpan(redactText(name), { kind, attributes: { ...correlationAttributes(), ...redactAttributes(attributes) } }, context.active());
  }
  function recordException(span: Span, error: unknown): void {
    const { name, message } = redactError(error);
    span.addEvent('exception', { 'exception.type': name, 'exception.message': message });
  }
  function recordError(span: Span, error: unknown): void {
    recordException(span, error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: redactError(error).message });
  }
  async function withSpan<T>(name: string, attributes: Attributes, fn: (span: Span) => Promise<T> | T, kind: SpanKind = SpanKind.INTERNAL): Promise<T> {
    const span = startSpan(name, attributes, kind);
    try {
      return await context.with(trace.setSpan(context.active(), span), () => fn(span));
    } catch (error) {
      recordError(span, error);
      throw error;
    } finally {
      span.end();
    }
  }
  return {
    tracer,
    logger,
    startSpan,
    withSpan,
    recordError,
    recordException,
    forceFlush: () => provider.forceFlush(),
    shutdown: () => provider.shutdown(),
  };
}
