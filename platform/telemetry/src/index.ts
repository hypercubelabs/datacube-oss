export { createTelemetry, RedactingSpanExporter, redactAttributes, sanitizeSpan } from './tracing.ts';
export type { Telemetry, TelemetryOptions } from './tracing.ts';
export { instrumentApp } from './fastify.ts';
export type { InstrumentAppOptions } from './fastify.ts';
export { instrumentDatabase } from './database.ts';
export { createLogger } from './logger.ts';
export type { Logger, LoggerOptions, LogLevel } from './logger.ts';
export { installStdioRedaction } from './stdio.ts';
export { installStepTelemetry, startStepSpan, errorCodeOf } from './steps.ts';
export type { StepAttributes, StepSpan } from './steps.ts';
export { currentCorrelation, withCorrelation, correlationFromHeaders, correlationAttributes, runIdHeader, attemptIdHeader } from './correlation.ts';
export type { Correlation } from './correlation.ts';
export {
  REDACTED, isSensitiveKey, redactText, redactContent, redactStream, redactSql, queryParameterNames, redactValue, redactFields, redactError, pickSafeHeaders,
  registerSecret, registerSecretsFromEnvironment, clearRegisteredSecrets, hasTemporaryRoom, maxTemporarySecrets, temporarySecretCount,
} from './redact.ts';
export { detectPii, maskPii, piiMarker, piiKinds, luhn, maxPiiText } from './pii.ts';
export type { PiiKind, PiiMatch, MaskedText } from './pii.ts';
