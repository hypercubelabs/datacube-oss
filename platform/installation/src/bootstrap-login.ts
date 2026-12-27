// It only exists during `datacube admin`; estado/verificador in memory for 120s.
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IdentityService } from '@datacube/identity';

export function sameSecret(actual: string | null, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function browserLogin(issuer: string, identity: Pick<IdentityService, 'verify'>, options: { port?: number; host?: string; fetch?: typeof fetch; onReady?: (authorization: URL, port: number) => void; timeoutMs?: number } = {}): Promise<string> {
  const origin = new URL(issuer).origin;
  const callback = `${origin}/auth/bootstrap/callback`;
  const state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url');
  const url = new URL(`${issuer}/auth`);
  url.search = new URLSearchParams({ client_id: 'datacube-bootstrap', response_type: 'code', redirect_uri: callback, scope: 'openid email audience:server:client_id:datacube-api', state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
  return new Promise((resolve, reject) => {
    let consumed = false;
    const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000 }, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Connection', 'close');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      const request = new URL(req.url ?? '/', origin);
      if (req.method !== 'GET' || request.pathname !== '/auth/bootstrap/callback' || !sameSecret(request.searchParams.get('state'), state) || consumed) { res.writeHead(400); res.end('Callback inválido.'); return; }
      consumed = true;
      try {
        const code = request.searchParams.get('code');
        if (!code || code.length > 4096) throw new Error();
        const response = await (options.fetch ?? fetch)(`http://idp:5556${new URL(issuer).pathname}/token`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'datacube-bootstrap', redirect_uri: callback, code, code_verifier: verifier }) });
        if (!response.ok || !response.body) throw new Error();
        let body = '';
        const reader = response.body.getReader();
        for (;;) { const { done, value } = await reader.read(); if (done) break; body += Buffer.from(value).toString('utf8'); if (body.length > 16_384) { await reader.cancel(); throw new Error(); } }
        const token = JSON.parse(body).id_token;
        if (typeof token !== 'string') throw new Error();
        await identity.verify(`Bearer ${token}`);
        const payload = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'));
        if (!sameSecret(payload.nonce ?? null, nonce) || payload.azp !== 'datacube-bootstrap') throw new Error();
        res.end('Login verificado. Volte ao terminal para conferir a operação administrativa.');
        clearTimeout(timer); server.close(); resolve(token);
      } catch {
        res.writeHead(400); res.end('Login recusado. Reinicie datacube admin.');
        clearTimeout(timer); server.close(); reject(new Error('login recusado'));
      }
    });
    const timer = setTimeout(() => { server.closeAllConnections(); server.close(); reject(new Error('login expirado')); }, options.timeoutMs ?? 120_000);
    server.on('error', () => { clearTimeout(timer); reject(new Error('callback unavailable')); });
    server.listen(options.port ?? 8080, options.host ?? '0.0.0.0', () => {
      if (options.onReady) options.onReady(url, (server.address() as { port: number }).port);
      else console.log(`Abra esta URL no navegador deste computador (válida por 120 segundos):\n${url}`);
    });
  });
}
