import {cliText} from '../strings.ts';
// Login by browser, in the way of `databricks auth login`: OIDC with PKCE in the installation identity engine
// (public client `datacube-cli`, return on local port 127.0.0.1), and identity token creates a personal token
// (POST /v1/access-tokens), which is what is recorded in the profile. Identity token is not recorded anywhere.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { hostname } from 'node:os';
import { spawn } from 'node:child_process';
import { normalizeHost } from '@datacube/sdk';

export const CLI_CLIENT_ID = 'datacube-cli';
const SCOPE = 'openid email profile audience:server:client_id:datacube-api';
/** Family scope of a personal token (the same as the token screen). */
export const TOKEN_FAMILIES = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'] as const;
const TOKEN_DAYS = 90;
const WAIT_MS = 5 * 60_000;

export interface BrowserLoginOptions {
  /** Opens the URL in the browser (default: the system browser). Receives the URL to show on the screen as well. */
  open?: (url: string) => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  now?: () => Date;
}

const b64 = (bytes = 32): string => randomBytes(bytes).toString('base64url');
const same = (a: string | null, b: string): boolean => {
  if (a === null) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** System browser: Windows (start), macOS (open), Linux (xdg-open). Failed silently: URL also appears on screen. */
export function openInBrowser(url: string): void {
  // On Windows, rundll32 delivers the URL to the default browser without going through cmd (which would break into "&").
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* without browser: the person copies the URL */ }
}

const page = (title: string, text: string): string =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
  '<style>html,body{margin:0;height:100%;background:#0D0E10;color:#EEEEEA;font:16px/1.5 "Instrument Sans",system-ui,sans-serif}' +
  'main{max-width:34rem;margin:0 auto;padding:18vh 24px}h1{font-weight:600;letter-spacing:-.04em;font-size:32px;margin:0 0 12px}p{color:#9C9EA3;margin:0}</style>' +
  `<main><h1>${title}</h1><p>${text}</p></main>`;

/** Does the installation have a one-click login? `GET /auth/state` brings `cliLogin: true`; anything else falls on OIDC reserve. */
async function supportsOneClick(host: string, doFetch: typeof fetch): Promise<boolean> {
  try {
    const r = await doFetch(`${host}/auth/state`, { signal: AbortSignal.timeout(10_000), redirect: 'error', headers: { accept: 'application/json' } });
    if (!r.ok) return false;
    return ((await r.json()) as { cliLogin?: unknown } | null)?.cliLogin === true;
  } catch { return false; }
}

const BODY_MAX = 8 * 1024;
/** Body `application/x-www-form-urlencoded` up to 8 KB; null if overstep the limit. */
function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const end = (v: URLSearchParams | null): void => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c: Buffer) => { size += c.length; if (size > BODY_MAX) { end(null); req.destroy(); } else chunks.push(c); });
    req.on('end', () => end(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', () => end(null));
  });
}

/**
 * * One-click login: the person is already logged into the browser Datacube. The short link leads to `#/cli-login`, the screen
 * creates personal token with the browser session and the form POST delivery to this local port (never URL).
 */
async function oneClickLogin(host: string, options: BrowserLoginOptions, doFetch: typeof fetch, now: () => Date): Promise<{ token: string; name: string; expiresAt: string }> {
  const state = b64(), linkId = b64(9);
  const computer = hostname().slice(0, 64);
  let target = '';
  let finish!: (r: { token: string; name: string; expiresAt: string }) => void, fail!: (e: Error) => void;
  const arrived = new Promise<{ token: string; name: string; expiresAt: string }>((resolve, reject) => { finish = resolve; fail = reject; });
  let consumed = false;
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'close');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === `/login/${linkId}` && !consumed) { res.writeHead(302, { location: target }); res.end(); return; }
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (req.method !== 'POST' || url.pathname !== '/callback' || consumed || type !== 'application/x-www-form-urlencoded') {
      res.writeHead(400); res.end(page(cliText.invalidLink, cliText.returnToTheTerminalAndRunLogin)); return;
    }
    void (async () => {
      const form = await readForm(req);
      if (!form || consumed || !same(form.get('state'), state)) { res.writeHead(400); res.end(page(cliText.invalidLink, cliText.returnToTheTerminalAndRunLogin)); return; }
      consumed = true;
      const error = form.get('error'), token = form.get('token');
      if (error || !token || token.length > 4096) {
        res.writeHead(400); res.end(page(cliText.signInRefused, cliText.returnToTheTerminalAndTryAgain));
        fail(new Error(error ? `${cliText.signInWasRefusedInTheBrowser} (${error.slice(0, 80)})` : cliText.theBrowserDidNotSendAToken));
        return;
      }
      // The secret is only worth if the facility recognizes him.
      const ok = await doFetch(`${host}/v1/session`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) }).then(async r => { await r.body?.cancel().catch(() => {}); return r.status === 200; }, () => false);
      if (!ok) {
        res.writeHead(400); res.end(page(cliText.signInRefused, cliText.returnToTheTerminalAndTryAgain));
        fail(new Error(cliText.theInstallationDidNotAcceptTheBrowserToken));
        return;
      }
      const name = (form.get('name') || `Datacube CLI · ${computer}`).slice(0, 120);
      const expiresAt = form.get('expiresAt') || new Date(now().getTime() + TOKEN_DAYS * 86_400_000).toISOString();
      res.end(page(cliText.ready2, cliText.datacubeCliIsConnectedYouCanClose));
      finish({ token, name, expiresAt });
    })();
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const port = (server.address() as { port: number }).port;
  const timer = setTimeout(() => fail(new Error(cliText.browserSignInTimedOut5Minutes)), WAIT_MS);
  const onAbort = (): void => fail(new Error(cliText.loginCancelled));
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    target = `${host}/#/cli-login?${new URLSearchParams({ port: String(port), state, computer })}`;
    (options.open ?? openInBrowser)(`http://127.0.0.1:${port}/login/${linkId}`);
    return await arrived;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    // The "Ready" page is still coming out: closes what's left after a moment.
    server.close();
    setTimeout(() => server.closeAllConnections(), 500).unref();
  }
}

/**
 * * Log in by browser and return the secret of a new personal token (`dcpat.…`).
 * Errors come out in English, ready for screen.
 */
export async function browserLogin(hostInput: string, options: BrowserLoginOptions = {}): Promise<{ token: string; name: string; expiresAt: string }> {
  const host = normalizeHost(hostInput);
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  if (await supportsOneClick(host, doFetch)) return oneClickLogin(host, options, doFetch, now);
  const discoveryUrl = `${host}/auth/identity/.well-known/openid-configuration`;
  let discovery: { authorization_endpoint?: string; token_endpoint?: string };
  try {
    const r = await doFetch(discoveryUrl, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    discovery = await r.json() as typeof discovery;
  } catch (e) {
    throw new Error(`${cliText.couldNotFindInstallationLoginAt}${host} (${(e as Error).message}${cliText.isTheInstallationRunning}`);
  }
  if (!discovery.authorization_endpoint || !discovery.token_endpoint) throw new Error(cliText.theInstallationDidNotProvideALogin);
  // The identity engine announces its own public address; we only accept the same server that the person typed.
  for (const endpoint of [discovery.authorization_endpoint, discovery.token_endpoint]) {
    if (new URL(endpoint).origin !== new URL(host).origin) throw new Error(`${cliText.theInstallationLoginPointsToAnotherServer}${new URL(endpoint).origin})`);
  }

  const state = b64(), nonce = b64(), verifier = b64(), linkId = b64(9);
  let authorizeUrl = '';
  let finish!: (code: string) => void, fail!: (e: Error) => void;
  const codeArrived = new Promise<string>((resolve, reject) => { finish = resolve; fail = reject; });
  let consumed = false;
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'close');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    // Short link that appears on the screen: it leads to the installation login screen (the full URL is long and breaks in terminal).
    if (req.method === 'GET' && url.pathname === `/login/${linkId}` && !consumed) { res.writeHead(302, { location: authorizeUrl }); res.end(); return; }
    if (req.method !== 'GET' || url.pathname !== '/callback' || consumed || !same(url.searchParams.get('state'), state)) {
      res.writeHead(400); res.end(page(cliText.invalidLink, cliText.returnToTheTerminalAndRunLogin)); return;
    }
    consumed = true;
    const error = url.searchParams.get('error'), code = url.searchParams.get('code');
    if (error || !code || code.length > 4096) {
      res.writeHead(400); res.end(page(cliText.signInRefused, cliText.returnToTheTerminalAndTryAgain));
      fail(new Error(`${cliText.signInWasRefusedInTheBrowser}${error ? ` (${error.slice(0, 80)})` : ''}`));
      return;
    }
    res.end(page(cliText.ready2, cliText.datacubeCliIsConnectedYouCanClose));
    finish(code);
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const port = (server.address() as { port: number }).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const timer = setTimeout(() => fail(new Error(cliText.browserSignInTimedOut5Minutes)), WAIT_MS);
  const onAbort = (): void => fail(new Error(cliText.loginCancelled));
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const authorize = new URL(discovery.authorization_endpoint);
    authorize.search = new URLSearchParams({
      client_id: CLI_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, scope: SCOPE, state, nonce,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    authorizeUrl = authorize.toString();
    // Does the installation know CLI? An old installation refuses the `datacube-cli` client (400) and the screen would say only "Sign-in could not be completed".
    const probe = await doFetch(authorizeUrl, { redirect: 'manual', signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
    await probe?.body?.cancel().catch(() => {});
    if (probe && probe.status >= 400 && probe.status !== 429) throw new Error(cliText.thisInstallationDoesNotSupportCliBrowser);
    (options.open ?? openInBrowser)(`http://127.0.0.1:${port}/login/${linkId}`);
    const code = await codeArrived;

    const tokenResponse = await doFetch(discovery.token_endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: CLI_CLIENT_ID, redirect_uri: redirectUri, code, code_verifier: verifier }),
    });
    if (!tokenResponse.ok) throw new Error(`${cliText.theInstallationRefusedSignInHttp}${tokenResponse.status})`);
    const idToken = ((await tokenResponse.json()) as { id_token?: unknown }).id_token;
    if (typeof idToken !== 'string') throw new Error(cliText.theInstallationDidNotReturnAnIdentity);
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8') || '{}') as { nonce?: string };
    if (!same(claims.nonce ?? null, nonce)) throw new Error(cliText.invalidLoginResponseNonce);

    // Personal Token for CLI, created with the identity of the person who entered; 90-day validity.
    const name = `Datacube CLI · ${hostname()}`.slice(0, 120);
    const expiresAt = new Date(now().getTime() + TOKEN_DAYS * 86_400_000).toISOString();
    const created = await doFetch(`${host}/v1/access-tokens`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${idToken}`, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ name, expiresAt, scopes: TOKEN_FAMILIES.map(family => ({ family, access: 'write' })) }),
    });
    if (!created.ok) {
      const problem = await created.json().catch(() => ({})) as { title?: string; code?: string };
      throw new Error(`${cliText.couldNotCreateTheCliTokenHttp}${created.status}${problem.code ? `, ${problem.code}` : ''})`);
    }
    const body = (await created.json()) as { secret?: unknown };
    if (typeof body.secret !== 'string') throw new Error(cliText.theInstallationDidNotReturnACli);
    return { token: body.secret, name, expiresAt };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    server.closeAllConnections();
    server.close();
  }
}
