import {sdkText} from './strings.ts';
// Long operation: returns a waiter. `await w.jobs.runNow(id).wait({ timeoutMs })` query to the final state (such as Databricks `.result()`).
// E1 only delivers the mechanism; execution services (E2) use it.
import { WaitTimeout } from './errors.ts';

export interface WaitOptions<T> {
  /** Maximum total time (standard 20 minutes). */
  timeoutMs?: number;
  /** Interval between queries (standard 1 s; grows up to 5 s). */
  intervalMs?: number;
  /** Called every query with the current status. */
  onProgress?: (state: T) => void;
  signal?: AbortSignal;
}

export interface WaiterInit<T> {
  /** First known state (response of the operation that started the work). */
  initial: T;
  /** Check the current status. */
  poll: () => Promise<T>;
  /** True when there's nothing left to expect. */
  isTerminal: (state: T) => boolean;
  sleep?: (ms: number) => Promise<void>;
}

export class Waiter<T> {
  readonly initial: T;
  readonly #poll: () => Promise<T>;
  readonly #isTerminal: (state: T) => boolean;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(init: WaiterInit<T>) {
    this.initial = init.initial;
    this.#poll = init.poll;
    this.#isTerminal = init.isTerminal;
    this.#sleep = init.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async wait(options: WaitOptions<T> = {}): Promise<T> {
    const timeoutMs = options.timeoutMs ?? 20 * 60_000;
    let interval = options.intervalMs ?? 1000;
    const started = Date.now();
    let state = this.initial;
    for (;;) {
      options.onProgress?.(state);
      if (this.#isTerminal(state)) return state;
      if (options.signal?.aborted) throw new Error(sdkText.waitCancelled);
      const left = timeoutMs - (Date.now() - started);
      if (left <= 0) throw new WaitTimeout(timeoutMs);
      await this.#sleep(Math.min(interval, left));
      state = await this.#poll();
      interval = Math.min(Math.round(interval * 1.5), Math.max(options.intervalMs ?? 1000, 5000));
    }
  }
}
