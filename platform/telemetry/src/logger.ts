// Log structured in JSON, one line per event. Every field passes by the writing before the line exists;
// no caller can record unwritten text by this path.
import { redactFields, redactStream, redactText } from './redact.ts';
import { currentCorrelation } from './correlation.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const rank: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  level?: LogLevel;
  /** Destination of the line already written. Default: stdout (container logs). */
  sink?: (line: string) => void;
  service?: string;
  now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const min = rank[options.level ?? 'info'];
  const sink = options.sink ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const now = options.now ?? (() => new Date());
  function emit(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (rank[level] < min) return;
    const record = {
      time: now().toISOString(),
      level,
      ...(options.service ? { service: options.service } : {}),
      msg: redactText(String(message)),
      ...currentCorrelation(),
      ...redactFields(fields),
    };
    let line: string;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({ time: record.time, level, msg: record.msg, note: 'campos não serializáveis' });
    }
    // Second pass on the end line: takes what the structure hid (e.g.: JSON within a text field).
    sink(redactStream(line));
  }
  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}
