// HTTP Suite Client: Talks to installation via gateway address (or direct API, internal routes), as a real client.
import assert from 'node:assert/strict';
import { isValid } from '../../../platform/contracts-ts/src/index.ts';
import type { Problem } from '../../../platform/contracts-ts/src/index.ts';

export interface Reply {
  status: number;
  /** Body like JSON, or undefined if it wasn't JSON. */
  body: any;
  raw: string;
  headers: Record<string, string>;
}

export interface CallOptions {
  token?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function call(base: string, method: Method, path: string, options: CallOptions): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let payload: string | Buffer | undefined;
  if (options.body !== undefined) {
    payload = typeof options.body === 'string' || Buffer.isBuffer(options.body) ? options.body : JSON.stringify(options.body);
    headers['content-type'] ??= 'application/json';
  }
  const response = await fetch(`${base}${path}`, { method, headers, ...(payload === undefined ? {} : { body: payload }), redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  const raw = await response.text();
  let body: any;
  try { body = JSON.parse(raw); } catch { body = undefined; }
  const out: Record<string, string> = {};
  response.headers.forEach((value, name) => { out[name] = value; });
  return { status: response.status, body, raw, headers: out };
}

/** A base client (gateway or direct API). */
export function client(base: string) {
  return {
    get: (path: string, options: CallOptions = {}) => call(base, 'GET', path, options),
    post: (path: string, options: CallOptions = {}) => call(base, 'POST', path, options),
    request: (method: Method, path: string, options: CallOptions = {}) => call(base, method, path, options),
  };
}

const problemKeys = ['code', 'details', 'requestId', 'retryable', 'status', 'title', 'type'];

/** Every refusal is a valid v1 problem, with exactly the contract fields, without internal motive. */
export function assertProblem(reply: Reply, status: number, code?: string): Problem {
  assert.equal(reply.status, status, reply.raw);
  assert.match(String(reply.headers['content-type']), /^application\/problem\+json/, reply.raw);
  assert.ok(isValid('Problem', reply.body), reply.raw);
  assert.deepEqual(Object.keys(reply.body).sort(), problemKeys, reply.raw);
  if (code) assert.equal(reply.body.code, code, reply.raw);
  assert.equal(reply.body.requestId, reply.headers['x-request-id']);
  if (status === 401) assert.equal(reply.headers['www-authenticate'], 'Bearer');
  return reply.body as Problem;
}

/** The body of a refusal without what changes to each request, to compare refusals that cannot be distinguished. */
export const shape = (problem: Problem): Record<string, unknown> => ({ ...problem, requestId: 'x' });
