import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { bindBrowserSession } from '@datacube/identity';
import type { IdentityService, VerifiedToken } from '@datacube/identity';
import { problem } from '@datacube/contracts-ts';
import { AuthError, emailOf, passwordOf } from './browser-store.ts';
import type { BrowserStore } from './browser-store.ts';
import type { LocalMfa } from './local-mfa.ts';
import { normalizeRecovery } from './local-mfa.ts';
import { sameSecret } from './bootstrap-login.ts';
import { persistEveryMs, sessionIdleMs } from './session-policy.ts';
import { parsePublicOrigin } from './public-origin.ts';

// mfa pending: password passed and missing the second factor. Session lives only in memory for 5 minutes, and does not reach the API.
type Session = { id: string; csrf: string; expires: number; saved?: number; bearer?: string; token?: VerifiedToken; workspaceId?: string | null; mfa?: 'pending'; flow?: { state: string; nonce: string; verifier: string; expires: number } };
export interface BrowserAuthOptions {
  origin: string;
  identity: IdentityService;
  store: BrowserStore;
  ticket: () => { token: string; expiresAt: string };
  /** Second local login factor (SET-06). Without it, MFA routes respond 503 and login does not ask for code. */
  mfa?: LocalMfa;
  fetch?: typeof fetch;
  now?: () => number;
}
const random = () => randomBytes(32).toString('base64url');
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const mutation = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

export function createBrowserAuth(options: BrowserAuthOptions) {
  // Fixed installation origin: http://127.0.0.1:<porta> by default, or the public address the operator chose (DATACUBE_PUBLIC_URL).
  // Only it is valid: Host, Origin, login and cookie redirect are checked against this value, never against what the customer commands.
  const fixed = parsePublicOrigin(options.origin);
  const origin = new URL(fixed.origin);
  // One cookie per port: the browser does not separate cookies from the same host per port, and two installations on the same machine
  // (e.g. 8470 and 8480) would break each other's login.
  const cookieName = `dc_session_${fixed.port}`;
  // At https the cookie only travels encrypted; at http (loopback, home network, Tailscale) the browser would refuse a Secure cookie.
  const secure = fixed.protocol === 'https:' ? '; Secure' : '';
  const now = options.now ?? Date.now;
  const sessions = new Map<string, Session>();
  const rate = new Map<string, { count: number; expires: number }>();
  const sendError = (reply: FastifyReply, status: number, error: string) => reply.code(status).send({ error });
  function prune() {
    for (const [id, s] of sessions) if (s.expires <= now()) sessions.delete(id);
    for (const [id, r] of rate) if (r.expires <= now()) rate.delete(id);
  }
  function limit(bucket: string, max: number) {
    prune();
    const r = rate.get(bucket) ?? { count: 0, expires: now() + 60_000 };
    r.count++; rate.set(bucket, r);
    if (r.count > max) throw new AuthError(429, 'rate_limited');
  }
  function cookie(request: FastifyRequest) {
    const matches = (request.headers.cookie ?? '').split(';').map(v => v.trim()).filter(v => v.startsWith(cookieName + '='));
    return matches.length === 1 ? matches[0]!.slice(cookieName.length + 1) : '';
  }
  async function session(request: FastifyRequest): Promise<Session | undefined> {
    const id = cookie(request);
    if (!secretPattern.test(id)) return undefined;
    let result = sessions.get(id);
    if (!result) {
      // Restart/update API: authenticated session comes from database (only exists if login is finished and token has not won).
      // Off-air seat (API or Postgres restarting) IS NOT "without login": responds unavailable and the browser tries again,
      // instead of creating a new session over the cookie and topples who was logged in.
      let saved: Awaited<ReturnType<NonNullable<BrowserStore['sessionLoad']>>>;
      try { saved = await options.store.sessionLoad?.(id); } catch { throw new AuthError(503, 'unavailable'); }
      if (saved && saved.expires > now()) { result = { id, csrf: saved.csrf, expires: saved.expires, bearer: saved.bearer, token: saved.token, workspaceId: saved.workspaceId ?? null }; sessions.set(id, result); }
    }
    if (!result || result.expires <= now()) return undefined;
    if (result.token && result.bearer && !result.mfa) {
      // Inactivity: each use pushes the end of the session, never beyond the validity of id_token; records a maximum of every 5 min.
      result.expires = Math.min(now() + sessionIdleMs, result.token.expiresAt * 1000);
      if (now() - (result.saved ?? 0) > persistEveryMs) { result.saved = now(); await options.store.sessionSave?.(result.id, result.csrf, result.bearer, result.token, result.expires, result.workspaceId ?? null); }
    }
    return result;
  }
  const forget = async (id: string) => { sessions.delete(id); await options.store.sessionDelete?.(id); };
  function setCookie(reply: FastifyReply, s: Session) {
    reply.header('Set-Cookie', `${cookieName}=${s.id}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=${Math.max(0, Math.floor(((s.token ? s.token.expiresAt * 1000 : s.expires) - now()) / 1000))}`);
  }
  function make(reply: FastifyReply) {
    prune();
    if (sessions.size >= 512) throw new AuthError(429, 'rate_limited');
    const s: Session = { id: random(), csrf: random(), expires: now() + 600_000 };
    sessions.set(s.id, s); setCookie(reply, s); return s;
  }
  function bound(request: FastifyRequest, requireOrigin: boolean) {
    if (request.headers.host !== origin.host || request.headers['sec-fetch-site'] === 'cross-site') throw new AuthError(403, 'forbidden');
    if ((requireOrigin || request.headers.origin !== undefined) && request.headers.origin !== origin.origin) throw new AuthError(403, 'forbidden');
  }
  async function csrf(request: FastifyRequest): Promise<Session> {
    bound(request, true);
    const s = await session(request);
    if (!s || !sameSecret(typeof request.headers['x-datacube-csrf'] === 'string' ? request.headers['x-datacube-csrf'] : null, s.csrf)) throw new AuthError(403, 'forbidden');
    return s;
  }
  function body(request: FastifyRequest, keys: string[]): Record<string, unknown> {
    const b = request.body;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !keys.includes(k)) || keys.some(k => !(k in b))) throw new AuthError(400, 'invalid_request');
    return b as Record<string, unknown>;
  }
  async function logged(s: Session | undefined) {
    if (!s?.token || s.mfa) throw new AuthError(401, 'unauthenticated');
    try { return await options.store.authorize(s.token); }
    catch (error) {
      // Only the refused account (401/403) closes the session; the database or identity fails 503 and the session is closed.
      const status = (error as { status?: unknown })?.status;
      if (status === 401 || status === 403) throw error instanceof AuthError ? error : new AuthError(status, status === 401 ? 'unauthenticated' : 'forbidden');
      throw new AuthError(503, 'unavailable');
    }
  }
  const runtime = {
    origin: origin.origin,
    /** Before the modules v1; explicit Bearer is never replaced. Internal routes never receive cookie. */
    async hydrate(request: FastifyRequest, reply: FastifyReply) {
      // These routes have their own capacity verified by the module (HMAC, purpose, time frame and state).
      // Cookie from an anonymous/old session cannot exchange that authority or require CSRF to login.
      const path=request.url.split('?')[0]!;
      if ((['GET','HEAD','POST'].includes(request.method)&&/^\/v1\/open-sharing\/activations\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(path))
        || (['GET','HEAD'].includes(request.method)&&/^\/v1\/open-sharing\/protocol\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\/files$/.test(path))) return;
      if (!request.url.startsWith('/v1/') || request.url.startsWith('/v1/internal') || request.headers.authorization || !cookie(request)) return;
      try {
        bound(request, mutation(request.method));
        const s = mutation(request.method) ? await csrf(request) : await session(request);
        await logged(s);
        request.headers.authorization = `Bearer ${s!.bearer}`;
        // Active session workspace: linked to the request object in the same process (never in header). identity.resolve confers membership.
        const current = s!;
        bindBrowserSession(request, { workspaceId: current.workspaceId ?? null, onDropped: async (tx, from, to, subjectId) => {
          // Membership of choice is over: clears the choice (memory and database) and audits the fall in the same operation.
          current.workspaceId = null;
          await options.store.dropWorkspace(tx, current.id, subjectId, from, to);
        } });
      } catch (error) {
        const status = error instanceof AuthError ? error.status : 401;
        if (status === 503) return reply.code(503).type('application/problem+json').send(problem(503, 'dependency_unavailable', request.id));
        return reply.code(status === 403 ? 403 : 401).type('application/problem+json').send(problem(status === 403 ? 403 : 401, status === 403 ? 'forbidden' : 'unauthenticated', request.id));
      }
    },
    register(app: FastifyInstance) {
      app.addHook('onRequest', runtime.hydrate);
      // It encapsulates errors; details of gRPC, JWT and bodies never reach telemetry/logs.
      app.register(async auth => {
        auth.addHook('onRequest', async (request, reply) => {
          reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
          bound(request, mutation(request.method));
          if (mutation(request.method)) await csrf(request);
        });
        auth.setErrorHandler((error, _request, reply) => {
          const e = error instanceof AuthError ? error : new AuthError(503, 'unavailable');
          return sendError(reply, e.status, e.message);
        });
        auth.get('/auth/state', async (request, reply) => {
          let s = (await session(request)) ?? make(reply);
          if (s.mfa) return { authenticated: false, setupRequired: false, recoveryRequired: false, mfaRequired: true, csrfToken: s.csrf, cliLogin: true };
          let authenticated = false, recoveryRequired = false, profile: { email: string } | undefined;
          if (s.token) {
            try { const account = await logged(s); authenticated = true; recoveryRequired = !account.recovery_hash; profile = { email: account.email }; }
            catch (error) { if (error instanceof AuthError && error.status === 503) throw error; await forget(s.id); s = make(reply); }
          }
          const invited = authenticated ? null : await options.store.invitation?.(s.id) ?? null;
          return { authenticated, setupRequired: await options.store.setupRequired(s.id), recoveryRequired, csrfToken: s.csrf, cliLogin: true, ...(profile ? { profile } : {}), ...(invited ? { invitation: { email: invited } } : {}) };
        });
        auth.get('/auth/login', async (request, reply) => {
          limit('login', 30);
          if (await options.store.setupRequired()) return reply.redirect('/auth/setup', 303);
          const current = await session(request);
          // Already logged in (another tab, or the input screen opened before login): enter directly without asking for password again.
          if (current?.token) {
            try { await logged(current); return reply.redirect('/', 303); }
            catch (error) { if (error instanceof AuthError && error.status === 503) throw error; await forget(current.id); }
          }
          const s = current?.token ? make(reply) : current ?? make(reply);
          s.flow = { state: random(), nonce: random(), verifier: random(), expires: now() + 300_000 };
          const authorize = new URL(`${origin.origin}/auth/identity/auth`);
          authorize.search = new URLSearchParams({ client_id: 'datacube-web', response_type: 'code', redirect_uri: `${origin.origin}/auth/callback`, scope: 'openid email profile audience:server:client_id:datacube-api', state: s.flow.state, nonce: s.flow.nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(s.flow.verifier).digest('base64url'), prompt: 'login' }).toString();
          return reply.redirect(authorize.toString());
        });
        auth.get('/auth/callback', async (request, reply) => {
          const s = await session(request), q = request.query as Record<string, unknown>, flow = s?.flow;
          if (!s || !flow || flow.expires <= now() || typeof q.state !== 'string' || !sameSecret(q.state, flow.state)) {
            if (s) delete s.flow;
            return reply.redirect('/?auth=failed', 303);
          }
          delete s.flow; // consume before changing code; even replay after failure is refused.
          try {
            if (typeof q.code !== 'string' || q.code.length > 4096 || q.error) throw new Error();
            const response = await (options.fetch ?? fetch)('http://idp:5556/auth/identity/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'datacube-web', redirect_uri: `${origin.origin}/auth/callback`, code: q.code, code_verifier: flow.verifier }) });
            if (!response.ok || !response.body) throw new Error();
            let raw = '';
            const reader = response.body.getReader();
            for (;;) { const { done, value } = await reader.read(); if (done) break; raw += Buffer.from(value).toString('utf8'); if (raw.length > 16_384) { await reader.cancel(); throw new Error(); } }
            const bearer = JSON.parse(raw).id_token;
            if (typeof bearer !== 'string') throw new Error();
            const token = await options.identity.verify(`Bearer ${bearer}`);
            const claims = JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString('utf8'));
            if (!sameSecret(claims.nonce, flow.nonce) || claims.azp !== 'datacube-web' || token.actor) throw new Error();
            await options.store.finishLogin(token, claims);
            sessions.delete(s.id);
            if (await options.mfa?.required(token)) {
              // MFA: the session is pending (only memory, 5 min) until code; the API refuses this token without it.
              const pending = make(reply);
              pending.bearer = bearer; pending.token = token; pending.mfa = 'pending'; pending.expires = Math.min(now() + 300_000, token.expiresAt * 1000);
              return reply.redirect('/', 303);
            }
            const fresh = make(reply);
            fresh.bearer = bearer; fresh.token = token; fresh.expires = Math.min(now() + sessionIdleMs, token.expiresAt * 1000); fresh.saved = now(); setCookie(reply, fresh);
            await options.store.sessionSave?.(fresh.id, fresh.csrf, bearer, token, fresh.expires);
            return reply.redirect('/', 303);
          } catch { return reply.redirect('/?auth=failed', 303); }
        });
        auth.post('/auth/setup/bind', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request), b = body(request, ['ticket']);
          limit('bind', 10);
          if (typeof b.ticket !== 'string' || !secretPattern.test(b.ticket)) throw new AuthError(400, 'invalid_request');
          await options.store.bind(options.ticket, b.ticket, s.id);
          return reply.code(204).send();
        });
        auth.post('/auth/setup/account', { bodyLimit: 2048 }, async (request, reply) => {
          limit('setup', 5);
          const s = await csrf(request), b = body(request, ['email', 'password']);
          await options.store.setup(emailOf(b.email), passwordOf(b.password), s.id);
          return reply.code(201).send({ redirect: '/auth/login' });
        });
        auth.post('/auth/recovery/enroll', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request); await logged(s);
          const b = request.body as Record<string, unknown>;
          if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => k !== 'replace') || (b.replace !== undefined && b.replace !== true)) throw new AuthError(400, 'invalid_request');
          const recoveryKey = random(); await options.store.enroll(s.token!, recoveryKey, b.replace === true);
          return reply.code(201).send({ recoveryKey });
        });
        auth.post('/auth/recovery/reset', { bodyLimit: 2048 }, async (request, reply) => {
          limit('reset', 5);
          const b = body(request, ['email', 'recoveryKey', 'password']);
          if (typeof b.recoveryKey !== 'string' || !secretPattern.test(b.recoveryKey)) throw new AuthError(403, 'forbidden');
          const recoveryKey = random();
          await options.store.reset(emailOf(b.email), b.recoveryKey, passwordOf(b.password), recoveryKey);
          return reply.send({ recoveryKey });
        });
        // DAT-272 (SET-06): Manage MFA. Everything asks for the browser session and the CSRF header; the authenticator secret only comes out in enroll.
        const mfa = () => { if (!options.mfa) throw new AuthError(503, 'mfa_unavailable'); return options.mfa; };
        const codeOf = (request: FastifyRequest) => {
          const value = body(request, ['code']).code;
          const code = typeof value === 'string' ? value.trim() : '';
          if (!/^\d{6}$/.test(code) && !normalizeRecovery(code)) throw new AuthError(400, 'invalid_request');
          return code;
        };
        auth.get('/auth/mfa', async request => {
          const s = await session(request); await logged(s);
          return mfa().status(s!.token!);
        });
        auth.post('/auth/mfa/enroll', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request); body(request, []); await logged(s);
          limit(`mfa-enroll:${s.id}`, 5);
          return reply.code(201).send(await mfa().enroll(s.token!));
        });
        auth.post('/auth/mfa/confirm', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request), code = codeOf(request); await logged(s);
          limit(`mfa:${s.token!.subject}`, 10);
          return reply.send(await mfa().confirm(s.token!, code));
        });
        auth.post('/auth/mfa/disable', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request), code = codeOf(request); await logged(s);
          limit(`mfa:${s.token!.subject}`, 10);
          await mfa().disable(s.token!, code);
          return reply.code(204).send();
        });
        auth.post('/auth/mfa/cancel', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request); body(request, []); await logged(s);
          await mfa().cancel(s.token!);
          return reply.code(204).send();
        });
        auth.post('/auth/mfa/verify', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request), code = codeOf(request);
          if (s.mfa !== 'pending' || !s.token || !s.bearer) throw new AuthError(409, 'invalid_transition');
          limit(`mfa:${s.token.subject}`, 10);
          await mfa().verify(s.token, code);
          // It passed: new session (new id and CSRF), the same as the login without MFA opens, and recorded to survive the restart.
          sessions.delete(s.id);
          const fresh = make(reply);
          fresh.bearer = s.bearer; fresh.token = s.token; fresh.expires = Math.min(now() + sessionIdleMs, s.token.expiresAt * 1000); fresh.saved = now(); setCookie(reply, fresh);
          await options.store.sessionSave?.(fresh.id, fresh.csrf, fresh.bearer, fresh.token, fresh.expires);
          return reply.send({ csrfToken: fresh.csrf });
        });
        // Workspace Exchange (DAT-248, ADR-28): the client only asks; the server validates ATIVO membership and saves in session.
        auth.post('/auth/workspace', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request), b = body(request, ['workspaceId']);
          await logged(s);
          limit(`workspace:${s.token!.subject}`, 30);
          if (typeof b.workspaceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(b.workspaceId)) throw new AuthError(400, 'invalid_request');
          try { await options.store.switchWorkspace(s.token!, s.id, b.workspaceId); }
          catch (error) { if (error instanceof AuthError) throw error; throw new AuthError(503, 'unavailable'); }
          s.workspaceId = b.workspaceId;
          return reply.code(204).send();
        });
        auth.post('/auth/logout', { bodyLimit: 1024 }, async (request, reply) => {
          const s = await csrf(request); body(request, []); await forget(s.id);
          reply.header('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=0`);
          return reply.code(204).send();
        });
      });
    },
  };
  return runtime;
}
export type BrowserAuth = ReturnType<typeof createBrowserAuth>;
