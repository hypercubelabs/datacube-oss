// For testing only: synthetic destinations in process (real HTTP in 127.0.0.1 that CONTAM connections and bytes), laboratory output policy,
// state in memory and a state source in memory. Nothing here is imported by the production code, and the server never mounts a
// Lab output policy: `labEgress` only enters by the `egress` parameter that tests pass to the adapters.
import http from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Model, Provider, ResourceRef, RoutingPolicy } from '@datacube/contracts-ts';
import type { AuditEntry, FinishEntry, InferenceEntry, Scope, StateSource } from './engine.ts';
import type { Limiter } from './limiter.ts';
import { classify, parseEndpoint } from './egress.ts';
import type { EgressPolicy } from './egress.ts';
import { RouteRefusal } from './errors.ts';
import type { RouterState, RouteRequest } from './rules.ts';

export const lab = { tenantId: 'tenant-lab', workspaceId: 'workspace-lab' } as const;
export const ref = (id: string, kind = 'model', version = 'v1'): ResourceRef => ({ ...lab, kind, id, version });
export const request = (changes: Partial<RouteRequest> = {}): RouteRequest => ({ mode: 'ask', classification: 'internal', inputTokens: 10, outputTokens: 20, ...changes });
export const PROMPT = 'TEXTO_SINTETICO_NAO_E_BENCHMARK';

/** Lab output policy: Simple HTTP in 127.0.0.1, only at the doors of the synthetic destinations of this execution. */
export function labEgress(ports: readonly number[]): EgressPolicy {
  return {
    check(endpoint) {
      const target = parseEndpoint(endpoint, ['http:']);
      if (target.hostname !== '127.0.0.1' || !ports.includes(target.port)) throw new RouteRefusal('destination_denied', 'lab');
      return target;
    },
    admit(_target, addresses) {
      if (addresses.length === 0 || !addresses.every(address => classify(address) === 'loopback')) throw new RouteRefusal('destination_denied', 'lab_address');
      return [...addresses];
    },
  };
}

export interface Observed {
  /** TCP connections accepted (including those that never sent a byte). */
  connections: number;
  /** Bytes received on all connections (heads and body). */
  bytes: number;
  /** Full HTTP requests handled by the handler. */
  calls: number;
  /** Headers and body of the last request, to check what was (or was not) sent. */
  lastHeaders: http.IncomingHttpHeaders;
  lastBody: string;
}

export interface Canary {
  observed: Observed;
  /** Base URL (terminates /v1) in the format of the provider's `endpoint` field. */
  endpoint: string;
  port: number;
  close(): Promise<void>;
}

export type CanaryHandler = (payload: Record<string, unknown>, res: http.ServerResponse, observed: Observed) => void | Promise<void>;

/** Synthetic server that speaks the body of chat completions and tells what it receives. */
export async function canary(handler: CanaryHandler): Promise<Canary> {
  const observed: Observed = { connections: 0, bytes: 0, calls: 0, lastHeaders: {}, lastBody: '' };
  const sockets = new Set<Socket>();
  const server: Server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    observed.calls++;
    observed.lastHeaders = req.headers;
    observed.lastBody = Buffer.concat(chunks).toString('utf8');
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(observed.lastBody); } catch { /* the handler decides */ }
    await handler(payload, res, observed);
  });
  server.on('connection', socket => {
    observed.connections++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', chunk => { observed.bytes += chunk.length; });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    observed,
    port,
    endpoint: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>(resolve => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}

export function reply(res: http.ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Canary chat completions response (fixed text and informed usage). */
export const chatReply = (text = 'Resposta de canário HTTP, não de modelo.', usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens: number } } | null = { prompt_tokens: 12, completion_tokens: 8 }) => ({
  id: 'canary', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], ...(usage ? { usage } : {}),
});

export interface Endpoints {
  allowed: string;
  forbidden: string;
  decider: string;
}

/** The status of the F0 tests: 4 providers (1 site, 3 hosted in different regions and retentions), 5 models, policy by rules. */
export function stateFor(endpoints: Endpoints): RouterState {
  const provider = (id: string, region: string, retention: Provider['retention'], endpoint: string, kind: Provider['kind'] = 'hosted'): Provider =>
    ({ ref: ref(id, 'provider'), kind, endpoint, credential: null, regions: [region], retention, allowed: true, revision: 1 });
  const providers = [
    provider('local', 'eu-lab', 'none', endpoints.allowed, 'local'),
    provider('eu', 'eu-lab', 'none', endpoints.allowed),
    provider('us', 'us-lab', 'none', endpoints.forbidden),
    provider('retained', 'eu-lab', 'provider_policy', endpoints.forbidden),
  ];
  const model = (id: string, p: number, price: string, contextTokens: number): Model => ({
    ref: ref(id), provider: providers[p]!.ref, providerModelId: id, providerRevision: 'synthetic-v1', reproducibility: 'pinned', capabilities: ['text'], contextTokens,
    price: { currency: 'USD', inputPerMillion: price, outputPerMillion: price, observedAt: '2026-10-22T00:00:00Z' }, allowed: true,
  });
  const models = [model('small', 0, '1', 1000), model('large', 0, '2', 10000), model('remote-eu', 1, '0.5', 10000), model('remote-us', 2, '0', 10000), model('remote-retained', 3, '0', 10000)];
  const decider = provider('decider-fixture', 'eu-lab', 'none', endpoints.decider);
  const policy: RoutingPolicy = {
    ref: ref('policy', 'routing-policy'), mode: 'rules', automaticEnabled: false, allowedModels: models.map(m => m.ref), allowedDeciders: [decider.ref], regions: ['eu-lab'],
    retention: 'none', externalContextAllowed: false, decider: decider.ref, minimumConfidence: 0.8, fallback: 'local_rules', decisionTimeoutMillis: 250, budgetUsd: '1',
    rules: { pinnedByMode: { ask: 'small', explain: 'large', act: 'large' } },
  };
  return {
    principal: { ...lab }, authorized: true, expiresAt: Date.now() + 60_000, offline: false, policy, providers, models,
    accessible: new Set(models.map(m => m.ref.id)), decider,
  };
}

export interface MemoryLedger {
  accepted: Array<{ invocationId: string; first: boolean; selected: string }>;
  sending: Array<{ invocationId: string; selected: string }>;
  audit: AuditEntry[];
  finished: FinishEntry[];
  inference: InferenceEntry[];
}

export interface MemorySource extends StateSource {
  ledger: MemoryLedger;
  /** How many fresh readings have happened (to revoke "between choice and bytes"). */
  reads: number;
}

/**
 * * Memory state source: Each reading returns a COPY of the now state (`getState`), such as production read. `keys` gives each
 * provider key by id and `revokedKeys` to providers whose secret review has been revoked. `onRead` runs before each reading (tests change the state there: revoke, exchange destination).
 */
export function memorySource(getState: () => RouterState | Promise<RouterState>, options: { keys?: Record<string, string>; revokedKeys?: ReadonlySet<string>; onRead?: (reads: number) => void | Promise<void>; limiter?: Limiter; subject?: string } = {}): MemorySource {
  const ledger: MemoryLedger = { accepted: [], sending: [], audit: [], finished: [], inference: [] };
  const source: MemorySource = {
    ledger,
    reads: 0,
    async read(fn) {
      source.reads++;
      await options.onRead?.(source.reads);
      const state = structuredClone(await getState());
      const scope: Scope = {
        state,
        async credential(provider) {
          const key = options.keys?.[provider.ref.id];
          if (key === undefined) throw new RouteRefusal('secret_unavailable');
          return key;
        },
        async credentialLive(provider) { return !options.revokedKeys?.has(provider.ref.id); },
        async accepted(entry) { ledger.accepted.push({ invocationId: entry.invocationId, first: entry.first, selected: entry.model.ref.id }); },
        async sending(entry) { ledger.sending.push({ invocationId: entry.invocationId, selected: entry.model.ref.id }); },
        async audit(entry) { ledger.audit.push(entry); },
        ...(options.limiter ? { limiter: options.limiter } : {}),
        ...(options.subject === undefined ? {} : { subject: options.subject }),
      };
      return fn(scope);
    },
    async finish(entry) { ledger.finished.push(entry); },
    async inference(entry) { ledger.inference.push(entry); },
  };
  return source;
}
