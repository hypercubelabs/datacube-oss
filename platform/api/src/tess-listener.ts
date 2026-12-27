// DAT-174 T2: dedicated LISTEN connection. A pg.Client itself, outside the tenant pool (pool uses DISCARD ALL, which unmakes LISTEN), with the URL of the app.
// NOTIFY ('tess_invocation', '<tenant>:<ws>:<invocation>:<seq>') only wakes up: loads ids, no data. Anyone who reads uses the event table, so a
// lost or duplicated warning never causes gap or repetition. When (re)connecting, all are agreed ("wake up") to recover what has passed.
import pg from 'pg';

export const tessChannel = 'tess_invocation';

export interface TessListener {
  /** Wake up when any invocation changes (executor). Also shoots at "wake all". */
  onAny(fn: () => void): () => void;
  /** Wake up when an invocation wins event (SSE connections). Also shoots at "wake everyone". */
  onInvocation(invocationId: string, fn: () => void): () => void;
  /** Solves when LISTEN is active (or rejects at given time). */
  ready(timeoutMs?: number): Promise<void>;
  readonly connected: boolean;
  stop(): Promise<void>;
}

export interface ListenClient {
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  on(event: 'notification', fn: (message: { channel: string; payload?: string | undefined }) => void): unknown;
  on(event: 'error' | 'end', fn: (error?: Error) => void): unknown;
  removeAllListeners(): unknown;
  end(): Promise<void>;
}

export interface TessListenerOptions {
  connectionString: string;
  /** Just tests: client's factory. */
  createClient?: () => ListenClient;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

/** The invocation id is the penultimate payload field (tenant:workspace:invocation:seq); the tenant stays out because the reader always rereads with his tenant. */
export function invocationOf(payload: string | undefined): string | null {
  if (!payload) return null;
  const parts = payload.split(':');
  return parts.length >= 4 && parts.at(-2) ? parts.at(-2)! : null;
}

export function startTessListener(options: TessListenerOptions): TessListener {
  const any = new Set<() => void>();
  const byInvocation = new Map<string, Set<() => void>>();
  const minBackoff = options.minBackoffMs ?? 250, maxBackoff = options.maxBackoffMs ?? 10_000;
  const create = options.createClient ?? (() => new pg.Client({ connectionString: options.connectionString, connectionTimeoutMillis: 5000, keepAlive: true }) as unknown as ListenClient);
  let client: ListenClient | null = null, stopped = false, connected = false, backoff = minBackoff, retry: NodeJS.Timeout | undefined;
  let waiters: Array<{ resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }> = [];
  const safe = (fn: () => void): void => { try { fn(); } catch { /* a defective listener does not drop the listener */ } };
  const wakeAll = (): void => { for (const fn of [...any]) safe(fn); for (const set of [...byInvocation.values()]) for (const fn of [...set]) safe(fn); };

  function drop(): void {
    if (client) { const old = client; client = null; old.removeAllListeners(); old.on('error', () => {}); void old.end().catch(() => {}); }
    connected = false;
  }
  function schedule(): void {
    if (stopped || retry) return;
    const delay = backoff;
    backoff = Math.min(maxBackoff, backoff * 2);
    retry = setTimeout(() => { retry = undefined; void connect(); }, delay);
    retry.unref();
  }
  async function connect(): Promise<void> {
    if (stopped) return;
    const next = create();
    client = next;
    const lost = (error?: Error): void => {
      if (client !== next) return;
      options.log?.('tess.listener.lost', { error: error?.message ?? 'end' });
      drop();
      schedule();
    };
    next.on('error', lost);
    next.on('end', () => lost());
    next.on('notification', message => {
      if (message.channel !== tessChannel) return;
      const id = invocationOf(message.payload);
      for (const fn of [...any]) safe(fn);
      if (id) for (const fn of [...(byInvocation.get(id) ?? [])]) safe(fn);
    });
    try {
      await next.connect();
      await next.query(`LISTEN ${tessChannel}`);
      if (stopped || client !== next) { void next.end().catch(() => {}); return; }
      connected = true;
      backoff = minBackoff;
      for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.resolve(); }
      waiters = [];
      options.log?.('tess.listener.connected', {});
      // Warnings between the fall and the new LISTEN were lost: wake up everyone, who read the table.
      wakeAll();
    } catch (error) {
      if (client === next) { options.log?.('tess.listener.failed', { error: error instanceof Error ? error.message : String(error) }); drop(); schedule(); }
    }
  }
  void connect();
  return {
    onAny(fn) { any.add(fn); return () => { any.delete(fn); }; },
    onInvocation(invocationId, fn) {
      let set = byInvocation.get(invocationId);
      if (!set) { set = new Set(); byInvocation.set(invocationId, set); }
      set.add(fn);
      return () => { set!.delete(fn); if (set!.size === 0 && byInvocation.get(invocationId) === set) byInvocation.delete(invocationId); };
    },
    ready(timeoutMs = 5000) {
      if (connected) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const waiter = { resolve, reject, timer: setTimeout(() => { waiters = waiters.filter(w => w !== waiter); reject(new Error('listener_not_ready')); }, timeoutMs) };
        waiters.push(waiter);
      });
    },
    get connected() { return connected; },
    async stop() {
      stopped = true;
      if (retry) clearTimeout(retry);
      for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.reject(new Error('listener_stopped')); }
      waiters = [];
      drop();
      any.clear(); byInvocation.clear();
    },
  };
}
