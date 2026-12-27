// OAuth SIMULADO (loopback) provider for 4 slice of managed connectors (DAT-248): issues codes attached to a code_challenge and a redirect_uri, swapped
// for PKCE (S256), renews, revokes and is never reached by public name: the API speaks to it only because the test changes addresses and output (localEgress).
// Every refusal response brings a synthetic text that the API can never copy.
import http from 'node:http';
import { createHash } from 'node:crypto';

export const PROVIDER_TEXT = 'PROVIDER-TEXT-SINTETICO-nao-pode-vazar';
export const secrets = { clientId: 'client-sintetico-123', clientSecret: 'CLIENT-SECRET-SINTETICO-abcdef', accessPrefix: 'at-sint-', refreshPrefix: 'rt-sint-' };
export interface TokenCall { grant: string; clientId: string; hasSecret: boolean; verifierOk: boolean; redirectOk: boolean }
export interface OAuthSim {
  host: string;
  endpoints: { authorize: string; token: string; revoke: string };
  /** What the provider would issue after consent: the code is stuck to the challenge and redirect_uri requests. */
  issueCode(input: { challenge: string; redirectUri: string }): string;
  tokenCalls: TokenCall[];
  revoked: string[];
  issued: string[];
  next: { expiresIn: number; withRefresh: boolean; scope: string };
  refreshBehavior: 'ok' | 'invalid_grant' | 'down';
  close(): Promise<void>;
}

export async function startOAuthSim(): Promise<OAuthSim> {
  const codes = new Map<string, { challenge: string; redirectUri: string }>(), refreshes = new Set<string>();
  const tokenCalls: TokenCall[] = [], revoked: string[] = [], issued: string[] = [];
  let counter = 0;
  const sim = { next: { expiresIn: 3600, withRefresh: true, scope: 'https://www.googleapis.com/auth/drive.readonly' }, refreshBehavior: 'ok' as OAuthSim['refreshBehavior'] };
  const b64 = (b: Buffer): string => b.toString('base64url');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const json = (value: unknown, status = 200): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status: number, error: string): void => json({ error, error_description: PROVIDER_TEXT }, status);
      const form = (req.headers['content-type'] ?? '').includes('json') ? new URLSearchParams(Object.entries(JSON.parse(raw || '{}') as Record<string, unknown>).map(([k, v]) => [k, String(v)])) : new URLSearchParams(raw);
      if (url.pathname === '/token') {
        const grant = form.get('grant_type') ?? '';
        const okApp = form.get('client_id') === secrets.clientId && form.get('client_secret') === secrets.clientSecret;
        if (grant === 'authorization_code') {
          const entry = codes.get(form.get('code') ?? ''), verifier = form.get('code_verifier') ?? '';
          const verifierOk = !!entry && b64(createHash('sha256').update(verifier).digest()) === entry.challenge;
          const redirectOk = !!entry && form.get('redirect_uri') === entry.redirectUri;
          tokenCalls.push({ grant, clientId: form.get('client_id') ?? '', hasSecret: okApp, verifierOk, redirectOk });
          if (!okApp || !entry || !verifierOk || !redirectOk) return fail(400, 'invalid_grant');
          codes.delete(form.get('code')!);
        } else if (grant === 'refresh_token') {
          tokenCalls.push({ grant, clientId: form.get('client_id') ?? '', hasSecret: okApp, verifierOk: true, redirectOk: true });
          if (sim.refreshBehavior === 'down') return fail(503, 'temporarily_unavailable');
          if (!okApp || sim.refreshBehavior === 'invalid_grant' || !refreshes.has(form.get('refresh_token') ?? '')) return fail(400, 'invalid_grant');
        } else return fail(400, 'unsupported_grant_type');
        const access = `${secrets.accessPrefix}${++counter}`;
        issued.push(access);
        const body: Record<string, unknown> = { access_token: access, token_type: 'Bearer', scope: sim.next.scope, ...(sim.next.expiresIn > 0 ? { expires_in: sim.next.expiresIn } : {}) };
        if (grant === 'authorization_code' && sim.next.withRefresh) { const refresh = `${secrets.refreshPrefix}${counter}`; refreshes.add(refresh); issued.push(refresh); body.refresh_token = refresh; }
        return json(body);
      }
      if (url.pathname === '/revoke') {
        const token = form.get('token') ?? '';
        if (form.get('client_id') !== secrets.clientId || form.get('client_secret') !== secrets.clientSecret) return fail(401, 'invalid_client');
        revoked.push(token); refreshes.delete(token);
        res.writeHead(200); res.end(); return;
      }
      res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'not_found', error_description: PROVIDER_TEXT }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port, base = `http://127.0.0.1:${port}`;
  return {
    host: `127.0.0.1:${port}`,
    endpoints: { authorize: `${base}/authorize`, token: `${base}/token`, revoke: `${base}/revoke` },
    issueCode(input) { const code = `code-${++counter}-${Math.random().toString(36).slice(2, 10)}`; codes.set(code, input); return code; },
    tokenCalls, revoked, issued,
    get next() { return sim.next; }, set next(value) { sim.next = value; },
    get refreshBehavior() { return sim.refreshBehavior; }, set refreshBehavior(value) { sim.refreshBehavior = value; },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
