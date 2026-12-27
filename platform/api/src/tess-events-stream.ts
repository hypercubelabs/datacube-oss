// DAT-174 T2: GET /v1/agent-invocations/:id/events (SSE). The durable table of events is the source; LISTEN/NOTIFY only wakes the reader; text deltas
// are ephemeral (memory memory of this process). Order: sign (listener) -> reads by the sequence persisted -> signs the bus and sends the snapshot.
// Access is revalidated at each database reading, and at least for each heartbeat: revocation closes the stream with `revoked`, without payload.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Refusal } from '@datacube/contracts-ts';
import { liveKey } from '@datacube/ai-tess';
import type { InvocationEventPage, LiveBus, LiveEvent } from '@datacube/ai-tess';
import type { TessListener } from './tess-listener.ts';

/** After these events the stream closes itself (with `event: end`). `awaiting_approval` also: the client reopens after the decision. */
export const streamEndKinds: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled', 'effect_uncertain', 'awaiting_approval']);
export const maxFrameBytes = 64 * 1024;
const pageSize = 200;
const staleMs = 2000;
/** Connections open per person in this process. */
const openByPerson = new Map<string, number>();

export interface EventsStreamDeps {
  invocationId: string;
  /** Authorized reading (the same path as the GET of invocation) from the cursor. Refusal throws. */
  read(after: number, limit: number): Promise<InvocationEventPage>;
  bus: LiveBus;
  listener: TessListener | null;
}

const numberFrom = (value: string | undefined, fallback: number): number => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : fallback; };
const frame = (event: string, data: unknown, id?: number): string => `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** Last-Event-ID (head) or ?after=: the sequence of the invocation itself. Absent = 0; anything other than integer is 400. */
export function parseCursor(request: FastifyRequest): number {
  const header = request.headers['last-event-id'];
  const query = (request.query as { after?: unknown } | undefined)?.after;
  const raw = header !== undefined ? header : query;
  if (raw === undefined || raw === '') return 0;
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(raw)) throw new Refusal(400, 'invalid_schema', [{ field: header !== undefined ? 'last-event-id' : 'after', reason: 'invalid' }]);
  return Number(raw);
}

export async function tessEventsStream(request: FastifyRequest, reply: FastifyReply, deps: EventsStreamDeps, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  let cursor = parseCursor(request);
  const maxPerPerson = numberFrom(env.DATACUBE_TESS_STREAM_MAX_PER_PERSON, 10);
  const heartbeatMs = numberFrom(env.DATACUBE_TESS_STREAM_HEARTBEAT_MS, 15_000);
  let closed = false, wakeNow = false, wakeUp: (() => void) | null = null;
  const kick = (): void => { wakeNow = true; wakeUp?.(); };
  // a. signs first (database warning); b. only then reads. An event that arrives between the two things wakes up the next reading.
  const offListener = deps.listener?.onInvocation(deps.invocationId, kick);
  let first: InvocationEventPage;
  let personKey: string;
  try {
    first = await deps.read(cursor, pageSize);
    personKey = `${first.tenantId}:${first.subjectId}`;
    if ((openByPerson.get(personKey) ?? 0) >= maxPerPerson) throw new Refusal(429, 'quota_exceeded');
  } catch (error) { offListener?.(); throw error; }
  openByPerson.set(personKey, (openByPerson.get(personKey) ?? 0) + 1);

  const raw = reply.raw;
  reply.hijack();
  for (const [name, value] of Object.entries(reply.getHeaders())) if (value !== undefined) raw.setHeader(name, value);
  raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
  raw.socket?.setNoDelay(true);
  raw.socket?.setTimeout(0);

  let offBus: (() => void) | null = null;
  let timer: NodeJS.Timeout | undefined;
  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    offListener?.(); offBus?.();
    if (timer) clearTimeout(timer);
    raw.off('close', cleanup);
    const left = (openByPerson.get(personKey) ?? 1) - 1;
    if (left <= 0) openByPerson.delete(personKey); else openByPerson.set(personKey, left);
    wakeUp?.();
  };
  raw.on('close', cleanup);
  const finish = (last?: string): void => {
    if (closed) return;
    if (last) raw.write(last);
    raw.end();
    cleanup();
  };

  /** Writes an entire frame; respects the socket buffer (slow client for more than 30 s is cut). */
  async function write(text: string): Promise<void> {
    if (closed) return;
    if (Buffer.byteLength(text) > maxFrameBytes) throw new Error('frame_too_large');
    if (raw.write(text)) return;
    await new Promise<void>(resolve => {
      const stop = (): void => { clearTimeout(slow); raw.off('drain', stop); raw.off('close', stop); resolve(); };
      const slow = setTimeout(() => { raw.destroy(); stop(); }, 30_000);
      raw.once('drain', stop); raw.once('close', stop);
    });
  }

  let lastValidated = Date.now();
  let prefetched: InvocationEventPage | null = first;
  let tail = Promise.resolve();
  // Never two readings at once: the cursor is one.
  const pump = (): Promise<void> => (tail = tail.then(pumpOnce));
  async function pumpOnce(): Promise<void> {
    try {
      for (;;) {
        if (closed) return;
        const page = prefetched ?? await deps.read(cursor, pageSize);
        prefetched = null;
        lastValidated = Date.now();
        for (const event of page.events) {
          await write(frame(event.kind, event, event.seq));
          cursor = event.seq;
          if (streamEndKinds.has(event.kind)) { finish(frame('end', { reason: event.kind })); return; }
        }
        if (page.events.length < pageSize) {
          // Cursor already at the last event and the last event ends: nothing new will come in this connection.
          if (page.events.length === 0 && cursor === page.lastSeq && page.lastKind && streamEndKinds.has(page.lastKind)) finish(frame('end', { reason: page.lastKind }));
          return;
        }
      }
    } catch (error) {
      // Repealed access (or hidden invocation): Cuts with `revoked`, no payload. Any other failure closes for the client to reconnect from the cursor.
      if (error instanceof Refusal && [401, 403, 404].includes(error.status)) finish(frame('revoked', {}));
      else finish(frame('error', { code: 'unavailable' }));
    }
  }

  // Live Deltas: ephemeral, no id. Before delivering, access is revalidated if the last reading got old.
  const live: LiveEvent[] = [];
  let liveReady = false, draining = false;
  async function drain(): Promise<void> {
    if (!liveReady || draining) return;
    draining = true;
    try {
      while (live.length > 0 && !closed) {
        if (Date.now() - lastValidated > staleMs) { await pump(); if (closed) return; }
        const event = live.shift()!;
        if (event.type === 'reset') await write(frame('reset', { attempt: event.attempt }));
        else if (event.type === 'delta') for (let at = 0; at < event.text.length; at += 8000) await write(frame('delta', { attempt: event.attempt, text: event.text.slice(at, at + 8000) }));
      }
    } catch { finish(); } finally { draining = false; }
  }

  await pump();
  if (!closed) {
    // c. Bus and snapshot on the same turn of the event loop: what came before is in snapshot, what comes after arrives as delta.
    const key = liveKey(first.tenantId, deps.invocationId);
    const snapshot = deps.bus.snapshot(key);
    offBus = deps.bus.subscribe(key, event => { if (event.type !== 'clear') { live.push(event); void drain(); } });
    try {
      if (snapshot) {
        const encoded = frame('snapshot', snapshot);
        if (Buffer.byteLength(encoded) <= maxFrameBytes) await write(encoded);
        else {
          // Too large partial text for a frame: it goes as a start + deltas (it remains ephemeral and without id).
          await write(frame('reset', { attempt: snapshot.attempt }));
          for (let at = 0; at < snapshot.text.length; at += 8000) await write(frame('delta', { attempt: snapshot.attempt, text: snapshot.text.slice(at, at + 8000) }));
        }
      }
    } catch { finish(); }
    liveReady = true;
    void drain();
  }

  while (!closed) {
    if (!wakeNow) {
      // Without listener (or disconnected) the reading turns short reserve polling; with it, only the heartbeat of 15 s revalidated.
      const wait = deps.listener?.connected ? heartbeatMs : Math.min(heartbeatMs, 1000);
      let beat = false;
      await new Promise<void>(resolve => { wakeUp = resolve; timer = setTimeout(() => { beat = true; resolve(); }, wait); });
      wakeUp = null;
      if (timer) clearTimeout(timer);
      if (closed) break;
      if (beat) await write(': keep-alive\n\n').catch(() => {});
    }
    wakeNow = false;
    await pump();
  }
}
