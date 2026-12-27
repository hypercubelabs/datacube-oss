import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { createBrowserAuth } from '../../src/browser-auth.ts';
import type { BrowserStore } from '../../src/browser-store.ts';
import type { IdentityService, VerifiedToken } from '@datacube/identity';

test('cookie does not moisturize exact routes of OpenSharing capacity; other mutations continue to require CSRF',async()=>{
 const app=Fastify();
 createBrowserAuth({origin:'http://127.0.0.1:8470',store:{setupRequired:async()=>false} as BrowserStore,identity:{} as IdentityService,ticket:()=>{throw new Error();}}).register(app);
 for(const path of ['/v1/open-sharing/activations/one','/v1/open-sharing/protocol/ws/files','/v1/open-sharing/recipients/one/rotate'])app.route({method:['GET','POST'],url:path,handler:async r=>({authorization:r.headers.authorization??null})});
 try{
  const headers={host:'127.0.0.1:8470',cookie:'datacube_session=old'};
  const state=await app.inject({url:'/auth/state',headers:{host:headers.host}});headers.cookie=String(state.headers['set-cookie']).split(';')[0]!;
  for(const method of ['GET','POST'] as const){const r=await app.inject({method,url:'/v1/open-sharing/activations/one?ticket=owned-by-module',headers});assert.equal(r.statusCode,200);assert.equal(r.json().authorization,null);}
  const file=await app.inject({url:'/v1/open-sharing/protocol/ws/files?ticket=owned-by-module',headers});assert.equal(file.statusCode,200);assert.equal(file.json().authorization,null);
  assert.equal((await app.inject({method:'POST',url:'/v1/open-sharing/recipients/one/rotate',headers})).statusCode,403);
  assert.equal((await app.inject({method:'POST',url:'/v1/open-sharing/protocol/ws/files',headers})).statusCode,403);
 }finally{await app.close();}
});

test('BFF links PKCE/state/nonce to the cookie, refuses replay/CSRF/Host and preserves explicit Bearer', async () => {
  let auth!: URL, exchanges = 0, verify = 0, finished = 0;
  const token = { subject: 'local-user', expiresAt: Date.now() / 1000 + 600, actor: null } as VerifiedToken;
  const store = { setupRequired: async () => false, finishLogin: async () => { finished++; }, authorize: async () => ({ email: 'test@example.invalid', recovery_hash: null }) } as unknown as BrowserStore;
  const identity = { verify: async () => { verify++; return token; } } as unknown as IdentityService;
  const app = Fastify();
  createBrowserAuth({ origin: 'http://127.0.0.1:8470', store, identity, ticket: () => { throw Error(); }, fetch: async (_url, init) => {
    exchanges++;
    const form = init!.body as URLSearchParams;
    assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), auth.searchParams.get('code_challenge'));
    const payload = Buffer.from(JSON.stringify({ azp: 'datacube-web', nonce: auth.searchParams.get('nonce') })).toString('base64url');
    return Response.json({ id_token: `header.${payload}.signature` });
  } }).register(app);
  app.get('/v1/probe', async request => ({ authorization: request.headers.authorization }));
  app.post('/v1/probe', async () => ({ ok: true }));
  app.get('/v1/internal/probe', async request => ({ authorization: request.headers.authorization ?? null }));
  try {
    const host = { host: '127.0.0.1:8470' };
    assert.equal((await app.inject({ url: '/auth/state', headers: { host: 'attacker.invalid' } })).statusCode, 403);
    let state = await app.inject({ url: '/auth/state', headers: host });
    assert.match(state.json().csrfToken, /^[\w-]{43}$/);
    assert.equal(state.json().profile, undefined);
    assert.equal(state.json().cliLogin, true); // CLI login sign with one click
    let cookie = String(state.headers['set-cookie']).split(';')[0]!;
    auth = new URL(String((await app.inject({ url: '/auth/login', headers: { ...host, cookie } })).headers.location));
    const callback = `/auth/callback?code=opaque&state=${auth.searchParams.get('state')}`;
    assert.equal((await app.inject({ url: callback, headers: host })).headers.location, '/?auth=failed');
    assert.equal(exchanges, 0);
    const success = await app.inject({ url: callback, headers: { ...host, cookie } });
    assert.equal(success.headers.location, '/');
    assert.equal(verify, 1); assert.equal(finished, 1);
    assert.equal((await app.inject({ url: callback, headers: { ...host, cookie } })).headers.location, '/?auth=failed');
    assert.equal(exchanges, 1);
    cookie = String(success.headers['set-cookie']).split(';')[0]!;
    state = await app.inject({ url: '/auth/state', headers: { ...host, cookie } });
    assert.deepEqual(state.json().profile, { email: 'test@example.invalid' });
    assert.equal((await app.inject({ url: '/v1/internal/probe', headers: { ...host, cookie } })).json().authorization, null);
    assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie, authorization: 'Bearer explicit' } })).json().authorization, 'Bearer explicit');
    const denied = await app.inject({ method: 'POST', url: '/v1/probe', headers: { ...host, cookie, origin: 'http://127.0.0.1:8470' } });
    assert.equal(denied.statusCode, 403); assert.match(String(denied.headers['content-type']), /problem\+json/);
    assert.equal((await app.inject({ method: 'POST', url: '/v1/probe', headers: { ...host, cookie, origin: 'http://127.0.0.1:8470', 'x-datacube-csrf': state.json().csrfToken } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', payload: {}, headers: { ...host, cookie, origin: 'http://127.0.0.1:8470', 'x-datacube-csrf': state.json().csrfToken } })).statusCode, 204);
    assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode, 401);
  } finally { await app.close(); }
});

test('callback with nonce exchanged does not provide account and wrong state is consumed', async () => {
  let finished = 0, exchanged = 0;
  const app = Fastify();
  createBrowserAuth({ origin: 'http://127.0.0.1:8470', ticket: () => { throw Error(); },
    store: { setupRequired: async () => false, finishLogin: async () => { finished++; } } as unknown as BrowserStore,
    identity: { verify: async () => ({ actor: null }) } as unknown as IdentityService,
    fetch: async () => { exchanged++; return Response.json({ id_token: 'header.' + Buffer.from(JSON.stringify({ nonce: 'wrong', azp: 'datacube-web' })).toString('base64url') + '.signature' }); },
  }).register(app);
  try {
    const headers = { host: '127.0.0.1:8470', cookie: '' };
    const login = await app.inject({ url: '/auth/login', headers });
    headers.cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const state = new URL(String(login.headers.location)).searchParams.get('state');
    assert.equal((await app.inject({ url: `/auth/callback?code=c&state=${state}`, headers })).headers.location, '/?auth=failed');
    assert.equal(finished, 0); assert.equal(exchanged, 1);
    const next = await app.inject({ url: '/auth/login', headers });
    const nextState = new URL(String(next.headers.location)).searchParams.get('state');
    await app.inject({ url: '/auth/callback?code=c&state=wrong', headers });
    await app.inject({ url: `/auth/callback?code=c&state=${nextState}`, headers });
    assert.equal(exchanged, 1);
  } finally { await app.close(); }
});

test('registration uses its own endpoint and keeps CSRF after linking installer', async () => {
  let bound = '', created = 0;
  const app = Fastify();
  createBrowserAuth({ origin: 'http://127.0.0.1:8470', identity: {} as IdentityService,
    ticket: () => ({ token: 't'.repeat(43), expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    store: { setupRequired: async () => true, bind: async (_ticket: unknown, _supplied: string, browser: string) => { bound = browser; },
      setup: async (_email: string, _password: string, browser: string) => { assert.equal(browser, bound); created++; } } as unknown as BrowserStore,
  }).register(app);
  try {
    const state = await app.inject({ url: '/auth/state', headers: { host: '127.0.0.1:8470' } });
    const headers = { host: '127.0.0.1:8470', origin: 'http://127.0.0.1:8470', cookie: String(state.headers['set-cookie']).split(';')[0]!, 'x-datacube-csrf': state.json().csrfToken };
    assert.equal((await app.inject({ method: 'POST', url: '/auth/setup/bind', headers, payload: { ticket: 't'.repeat(43) } })).statusCode, 204);
    assert.equal((await app.inject({ method: 'POST', url: '/auth/setup/account', headers: { ...headers, 'x-datacube-csrf': 'wrong' }, payload: { email: 'test@example.invalid', password: 'a-valid-password' } })).statusCode, 403);
    const result = await app.inject({ method: 'POST', url: '/auth/setup/account', headers, payload: { email: 'test@example.invalid', password: 'a-valid-password' } });
    assert.equal(result.statusCode, 201); assert.deepEqual(result.json(), { redirect: '/auth/login' }); assert.equal(created, 1);
  } finally { await app.close(); }
});

test('authenticated session survives the restart of API; logout to revoke and anonymous session is not persisted', async () => {
  const saved = new Map<string, { csrf: string; bearer: string; token: VerifiedToken; expires: number }>();
  const token = { subject: 'local-user', expiresAt: Date.now() / 1000 + 600, actor: null } as VerifiedToken;
  const store = { setupRequired: async () => false, finishLogin: async () => {}, authorize: async () => ({ email: 'test@example.invalid', recovery_hash: null }),
    sessionSave: async (id: string, csrf: string, bearer: string, t: VerifiedToken, expires: number) => { saved.set(id, { csrf, bearer, token: t, expires }); },
    sessionLoad: async (id: string) => saved.get(id), sessionDelete: async (id: string) => { saved.delete(id); } } as unknown as BrowserStore;
  const identity = { verify: async () => token } as unknown as IdentityService;
  let auth!: URL;
  const build = () => {
    const app = Fastify();
    createBrowserAuth({ origin: 'http://127.0.0.1:8470', store, identity, ticket: () => { throw Error(); }, fetch: async () => Response.json({ id_token: `h.${Buffer.from(JSON.stringify({ azp: 'datacube-web', nonce: auth.searchParams.get('nonce') })).toString('base64url')}.s` }) }).register(app);
    app.get('/v1/probe', async request => ({ authorization: request.headers.authorization }));
    return app;
  };
  const host = { host: '127.0.0.1:8470' }, origin = 'http://127.0.0.1:8470';
  let app = build();
  const anon = await app.inject({ url: '/auth/state', headers: host });
  let cookie = String(anon.headers['set-cookie']).split(';')[0]!;
  assert.equal(saved.size, 0);
  auth = new URL(String((await app.inject({ url: '/auth/login', headers: { ...host, cookie } })).headers.location));
  const done = await app.inject({ url: `/auth/callback?code=opaque&state=${auth.searchParams.get('state')}`, headers: { ...host, cookie } });
  cookie = String(done.headers['set-cookie']).split(';')[0]!;
  await app.close();
  app = build(); // "restart" means new memory, even storage
  const state = await app.inject({ url: '/auth/state', headers: { ...host, cookie } });
  assert.deepEqual(state.json().profile, { email: 'test@example.invalid' });
  assert.match((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).json().authorization, /^Bearer h\./);
  assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', payload: {}, headers: { ...host, cookie, origin } })).statusCode, 403); // CSRF still required
  assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', payload: {}, headers: { ...host, cookie, origin, 'x-datacube-csrf': state.json().csrfToken } })).statusCode, 204);
  assert.equal(saved.size, 0);
  app = build();
  assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode, 401);
});

test('session goes after 10 min, falls by inactivity (8 h) and at the end of id_token (12 h); logout continues to revoke', async () => {
  let clock = 1_000_000_000_000, auth!: URL;
  const token = { subject: 'local-user', issuedAt: clock / 1000, authenticatedAt: clock / 1000, expiresAt: clock / 1000 + 12 * 3600, actor: null } as unknown as VerifiedToken;
  const saved = new Map<string, any>();
  const store = { setupRequired: async () => false, finishLogin: async () => {}, authorize: async () => ({ email: 'test@example.invalid', recovery_hash: null }),
    sessionSave: async (id: string, csrf: string, bearer: string, t: VerifiedToken, expires: number) => { saved.set(id, { csrf, bearer, token: t, expires }); }, sessionLoad: async (id: string) => saved.get(id), sessionDelete: async (id: string) => { saved.delete(id); } } as unknown as BrowserStore;
  const identity = { verify: async () => token } as unknown as IdentityService;
  const app = Fastify();
  createBrowserAuth({ origin: 'http://127.0.0.1:8470', store, identity, now: () => clock, ticket: () => { throw Error(); }, fetch: async () => Response.json({ id_token: `h.${Buffer.from(JSON.stringify({ azp: 'datacube-web', nonce: auth.searchParams.get('nonce') })).toString('base64url')}.s` }) }).register(app);
  app.get('/v1/probe', async request => ({ authorization: request.headers.authorization }));
  const host = { host: '127.0.0.1:8470' };
  const login = async () => {
    const anon = await app.inject({ url: '/auth/state', headers: host });
    const c = String(anon.headers['set-cookie']).split(';')[0]!;
    auth = new URL(String((await app.inject({ url: '/auth/login', headers: { ...host, cookie: c } })).headers.location));
    const done = await app.inject({ url: `/auth/callback?code=c&state=${auth.searchParams.get('state')}`, headers: { ...host, cookie: c } });
    return String(done.headers['set-cookie']).split(';')[0]!;
  };
  const probe = async (cookie: string) => (await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode;
  let cookie = await login();
  assert.equal(await probe(cookie), 200);
  clock += 11 * 60_000; assert.equal(await probe(cookie), 200); // It's past the old 10 minutes.
  for (let i = 0; i < 3; i++) { clock += 3 * 3_600_000; assert.equal(await probe(cookie), 200); } // use every 3 h up to 9 h11
  clock += 3 * 3_600_000; assert.equal(await probe(cookie), 401); // 12h11: past the end of id_token
  clock = 1_000_000_000_000; cookie = await login();
  clock += 9 * 3_600_000; assert.equal(await probe(cookie), 401); // 9 h not used
  clock = 1_000_000_000_000; cookie = await login();
  const csrf = (await app.inject({ url: '/auth/state', headers: { ...host, cookie } })).json().csrfToken;
  assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', payload: {}, headers: { ...host, cookie, origin: 'http://127.0.0.1:8470', 'x-datacube-csrf': csrf } })).statusCode, 204);
  assert.equal(await probe(cookie), 401);
});

test('each installation has its own session cookie: 8470 and 8480 on the same machine do not drop', async () => {
  const store = { save: async () => {}, load: async () => undefined } as any;
  const names: string[] = [];
  for (const port of ['8470', '8480']) {
    const app = Fastify();
    createBrowserAuth({ origin: `http://127.0.0.1:${port}`, store, identity: {} as any, ticket: () => { throw Error(); } }).register(app);
    const state = await app.inject({ url: '/auth/state', headers: { host: `127.0.0.1:${port}` } });
    names.push(String(state.headers['set-cookie']).split('=')[0]!);
    // The cookie from the other installation is ignored.
    const other = await app.inject({ url: '/auth/state', headers: { host: `127.0.0.1:${port}`, cookie: `dc_session_${port === '8470' ? '8480' : '8470'}=${'a'.repeat(43)}` } });
    assert.ok(String(other.headers['set-cookie']).startsWith(`dc_session_${port}=`), 'opens own session instead of using the one on the other door');
    await app.close();
  }
  assert.deepEqual(names, ['dc_session_8470', 'dc_session_8480']);
});

test('restarting database does not drop login, and /auth/login with valid session directly enters', async () => {
  const saved = new Map<string, any>();
  const token = { subject: 'local-user', expiresAt: Date.now() / 1000 + 3600, actor: null } as VerifiedToken;
  let down = false;
  const store = { setupRequired: async () => false, finishLogin: async () => {},
    authorize: async () => { if (down) throw new Error('connection terminated'); return { email: 'test@example.invalid', recovery_hash: null }; },
    sessionSave: async (id: string, csrf: string, bearer: string, t: VerifiedToken, expires: number) => { saved.set(id, { csrf, bearer, token: t, expires }); },
    sessionLoad: async (id: string) => { if (down) throw new Error('connection refused'); return saved.get(id); }, sessionDelete: async (id: string) => { saved.delete(id); } } as unknown as BrowserStore;
  const identity = { verify: async () => token } as unknown as IdentityService;
  let auth!: URL;
  const build = () => {
    const app = Fastify();
    createBrowserAuth({ origin: 'http://127.0.0.1:8470', store, identity, ticket: () => { throw Error(); }, fetch: async () => Response.json({ id_token: `h.${Buffer.from(JSON.stringify({ azp: 'datacube-web', nonce: auth.searchParams.get('nonce') })).toString('base64url')}.s` }) }).register(app);
    app.get('/v1/probe', async request => ({ authorization: request.headers.authorization }));
    return app;
  };
  const host = { host: '127.0.0.1:8470' };
  let app = build();
  let cookie = String((await app.inject({ url: '/auth/state', headers: host })).headers['set-cookie']).split(';')[0]!;
  auth = new URL(String((await app.inject({ url: '/auth/login', headers: { ...host, cookie } })).headers.location));
  cookie = String((await app.inject({ url: `/auth/callback?code=c&state=${auth.searchParams.get('state')}`, headers: { ...host, cookie } })).headers['set-cookie']).split(';')[0]!;
  // Already logged in: the input screen does not ask for password again.
  const again = await app.inject({ url: '/auth/login', headers: { ...host, cookie } });
  assert.equal(again.statusCode, 303); assert.equal(again.headers.location, '/');
  // Passing failure with memory session: 503, without deleting or changing the cookie.
  down = true;
  const busy = await app.inject({ url: '/auth/state', headers: { ...host, cookie } });
  assert.equal(busy.statusCode, 503); assert.equal(busy.headers['set-cookie'], undefined); assert.equal(saved.size, 1);
  // API restarted and database hasn't returned: idem, no new session on top.
  await app.close(); app = build();
  const restart = await app.inject({ url: '/auth/state', headers: { ...host, cookie } });
  assert.equal(restart.statusCode, 503); assert.equal(restart.headers['set-cookie'], undefined);
  assert.equal((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).statusCode, 503);
  // Back seat: it remains logged in with the same cookie.
  down = false;
  const back = await app.inject({ url: '/auth/state', headers: { ...host, cookie } });
  assert.equal(back.json().authenticated, true);
  assert.match((await app.inject({ url: '/v1/probe', headers: { ...host, cookie } })).json().authorization, /^Bearer h\./);
  await app.close();
});
