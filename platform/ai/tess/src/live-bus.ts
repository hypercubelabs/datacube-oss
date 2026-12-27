// DAT-174 T2: bus in memory of live text, by invocation and by attempt. Deltas are ephemeral (RC6): do not go to the table of events, only for those
// who are connected in this process. The final text remains durable, in the body of invocation. If the leaase falls, the attempt is discarded.
import { maxLiveAnswerChars } from './live-text.ts';

export type LiveEvent =
  | { type: 'delta'; attempt: number; text: string }
  /** New model attempt: the previous partial text ceased to hold and the text resumes. */
  | { type: 'reset'; attempt: number }
  /** End of turn (or lost lease): the partial has been discarded. The final text arrives by receipt; whoever displays the partial does not delete it for this. */
  | { type: 'clear'; attempt: number };

export interface LiveSnapshot { attempt: number; text: string }

export interface LiveBus {
  /** Start (or restart) the text of the attempt. Attempt smaller than the current one is ignored. */
  begin(key: string, attempt: number): void;
  push(key: string, attempt: number, text: string): void;
  /** Discards the text of the attempt (turn completed, lost lease, cancellation). It does not affect a younger attempt. */
  clear(key: string, attempt: number): void;
  subscribe(key: string, listener: (event: LiveEvent) => void): () => void;
  /** Current partial text if this process has it. */
  snapshot(key: string): LiveSnapshot | null;
}

export const liveKey = (tenantId: string, invocationId: string): string => `${tenantId}:${invocationId}`;

export function createLiveBus(): LiveBus {
  const texts = new Map<string, LiveSnapshot>();
  const listeners = new Map<string, Set<(event: LiveEvent) => void>>();
  const emit = (key: string, event: LiveEvent): void => {
    for (const listener of [...(listeners.get(key) ?? [])]) { try { listener(event); } catch { /* a defective listener does not affect others or execution */ } }
  };
  return {
    begin(key, attempt) {
      const current = texts.get(key);
      if (current && attempt < current.attempt) return;
      texts.set(key, { attempt, text: '' });
      emit(key, { type: 'reset', attempt });
    },
    push(key, attempt, text) {
      if (text === '') return;
      let current = texts.get(key);
      if (current && attempt < current.attempt) return;
      if (!current || attempt > current.attempt) { current = { attempt, text: '' }; texts.set(key, current); emit(key, { type: 'reset', attempt }); }
      const room = maxLiveAnswerChars - current.text.length;
      if (room <= 0) return;
      const piece = text.length > room ? text.slice(0, room) : text;
      current.text += piece;
      emit(key, { type: 'delta', attempt, text: piece });
    },
    clear(key, attempt) {
      const current = texts.get(key);
      if (!current || current.attempt !== attempt) return;
      texts.delete(key);
      emit(key, { type: 'clear', attempt });
    },
    subscribe(key, listener) {
      let set = listeners.get(key);
      if (!set) { set = new Set(); listeners.set(key, set); }
      set.add(listener);
      return () => { set!.delete(listener); if (set!.size === 0 && listeners.get(key) === set) listeners.delete(key); };
    },
    snapshot(key) {
      const current = texts.get(key);
      return current && current.text !== '' ? { ...current } : null;
    },
  };
}
