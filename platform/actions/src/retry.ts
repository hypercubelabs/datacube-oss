// Limited retry of the invocation transaction. PostgreSQL transitory conflict (`40001` serialization failure, `40P01` deadlock) repeats the INTEIRA transaction, which
// restarts identity and reconfigures everything (never take advantage of reading the previous attempt). Business refusal never repeats. Exhausted attempts, 503
// `dependency_unavailable` (retenable: same Idempotency-Key returns the same result if an attempt has confirmed it).
import { Refusal } from '@datacube/contracts-ts';

export const maxAttempts = 3;

export const isTransient = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === '40001' || code === '40P01';
};

export interface RetryOptions {
  attempts?: number;
  /** I fall back between attempts, in ms (increases with each attempt). */
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export async function retryTransient<T>(run: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? maxAttempts;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) throw new RangeError('Attempts out of 1..10');
  const sleep = options.sleep ?? wait;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (!isTransient(error)) throw error;
      if (attempt >= attempts) throw new Refusal(503, 'dependency_unavailable');
      await sleep(10 * 2 ** (attempt - 1) + Math.floor(Math.random() * 10));
    }
  }
}
