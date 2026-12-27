// Database spans without leaking data: each transaction becomes a span and each query, a child span whose SQL
// text passes through redactSql (literal, numbers and comments removed). Parameters ($1...) are never recorded.
import { SpanKind } from '@opentelemetry/api';
import type { Database, TenantSession } from '@datacube/db';
import { wrapSession } from '@datacube/db';
import { redactSql } from './redact.ts';
import type { Telemetry } from './tracing.ts';

function operationOf(sql: string): string {
  const match = /^\s*(?:\(\s*)*([A-Za-z]+)/.exec(sql);
  return match ? match[1]!.toUpperCase() : 'QUERY';
}

/** Returns a Database that behaves as the original, but with spans per transaction and per query. */
export function instrumentDatabase(db: Database, telemetry: Telemetry): Database {
  return {
    // No span: the readins probes run out of any request and only generate repeated root traces.
    ping: () => db.ping(),
    close: () => db.close(),
    withTenant(tenantId, fn, options) {
      return telemetry.withSpan('db.transaction', { 'db.system.name': 'postgresql', 'datacube.tenant_id': tenantId }, () =>
        db.withTenant(tenantId, session => {
          const traced: TenantSession = {
            tenantId: session.tenantId,
            subject: session.subject,
            query: ((text: string, values?: unknown[]) => {
              const operation = operationOf(text);
              return telemetry.withSpan(`db.query ${operation}`, { 'db.system.name': 'postgresql', 'db.operation.name': operation, 'db.query.text': redactSql(text) }, () => session.query(text, values), SpanKind.CLIENT);
            }) as TenantSession['query'],
          };
          // Shared readings and the observer of connected consultations in the outside session are valid for the inside.
          wrapSession(traced, session);
          return fn(traced);
        }, options), SpanKind.CLIENT);
    },
  };
}
