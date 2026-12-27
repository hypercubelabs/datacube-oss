// HTTP requests: a server span by request (less than health probes), context of correlation
// (request → run → attempt) throughout processing and line of written access log.
// Never record headers beyond the list of allowed, body, or sensitive parameter values.
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import type { Span } from '@opentelemetry/api';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { contextWithCorrelation, correlationFromHeaders } from './correlation.ts';
import { pickSafeHeaders, queryParameterNames } from './redact.ts';
import type { Telemetry } from './tracing.ts';

export interface InstrumentAppOptions {
  /** Routes that do not generate span (health waves called every few seconds). */
  ignorePaths?: string[];
}

interface Started {
  span?: Span;
  startedAt: number;
}
const started = new WeakMap<FastifyRequest, Started>();

function pathOf(url: string): string {
  const q = url.indexOf('?');
  return q < 0 ? url : url.slice(0, q);
}

/** Register the hooks in the root app. Call before `listen()`/`ready()` after `buildApp()`. */
export function instrumentApp(app: FastifyInstance, telemetry: Telemetry, options: InstrumentAppOptions = {}): void {
  const ignored = new Set(options.ignorePaths ?? ['/healthz', '/readyz']);

  app.addHook('onRequest', (request, _reply, done) => {
    const ignore = ignored.has(pathOf(request.url));
    const ids = { requestId: request.id, ...correlationFromHeaders(request.headers) };
    let ctx = contextWithCorrelation(propagation.extract(context.active(), request.headers), ids);
    const entry: Started = { startedAt: performance.now() };
    if (!ignore) {
      const route = request.routeOptions?.url;
      const queryNames = queryParameterNames(request.url);
      const span = telemetry.tracer.startSpan(
        `${request.method} ${route ?? 'rota desconhecida'}`,
        {
          kind: SpanKind.SERVER,
          attributes: {
            'http.request.method': request.method,
            // Never the raw path or query values: secret can travel in ?code=, ?key= or in a segment (/reset/<token>).
            // We recorded the route template (http.route) and only the NOMES of the query parameters.
            ...(queryNames.length ? { 'url.query_names': queryNames } : {}),
            ...(route ? { 'http.route': route } : {}),
            'datacube.request_id': request.id,
            ...(ids.runId ? { 'datacube.run_id': ids.runId } : {}),
            ...(ids.attemptId ? { 'datacube.attempt_id': ids.attemptId } : {}),
            ...Object.fromEntries(Object.entries(pickSafeHeaders(request.headers)).map(([name, value]) => [`http.request.header.${name}`, value])),
          },
        },
        ctx,
      );
      entry.span = span;
      ctx = trace.setSpan(ctx, span);
    }
    started.set(request, entry);
    // done() within context.with: the rest of the life cycle of the request inherits this context.
    context.with(ctx, done);
  });

  app.addHook('onError', (request, _reply, error, done) => {
    const entry = started.get(request);
    // Only the event: if the final response is 5xx, onResponse marks span as error; a deliberate 404 is not failure.
    if (entry?.span) telemetry.recordException(entry.span, error);
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    const entry = started.get(request);
    started.delete(request);
    const durationMs = entry ? Math.round(performance.now() - entry.startedAt) : undefined;
    if (entry?.span) {
      entry.span.setAttribute('http.response.status_code', reply.statusCode);
      if (reply.statusCode >= 500) entry.span.setStatus({ code: SpanStatusCode.ERROR });
      entry.span.end();
    }
    // Health probes only appear on the log when they fail (every 10 s would fill the log with nothing).
    if (!(ignored.has(pathOf(request.url)) && reply.statusCode < 400)) {
      const queryNames = queryParameterNames(request.url);
      const fields = { method: request.method, route: request.routeOptions?.url, ...(queryNames.length ? { queryNames } : {}), status: reply.statusCode, durationMs };
      if (reply.statusCode >= 500) telemetry.logger.error('http', fields);
      else telemetry.logger.info('http', fields);
    }
    done();
  });
}
