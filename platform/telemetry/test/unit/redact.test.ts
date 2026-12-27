import test from 'node:test';
import assert from 'node:assert/strict';
import { REDACTED, clearRegisteredSecrets, isSensitiveKey, hasTemporaryRoom, maxTemporarySecrets, pickSafeHeaders, redactSql, redactStream, redactText, redactContent, queryParameterNames, redactValue, registerSecret, registerSecretsFromEnvironment, temporarySecretCount } from '../../src/index.ts';

test.afterEach(() => clearRegisteredSecrets());

test('OpenSharing and PAT activation out of headers are written without previous registration',()=>{
 const activation='dcsra1.'+'a'.repeat(120)+'.'+'b'.repeat(43),pat='dcpat.dGVuYW50LWE.12345678-1234-1234-1234-123456789abc.'+'c'.repeat(43);
 assert.equal(redactText('activation '+activation+' result'), 'activation '+REDACTED+' result');
 assert.equal(redactText('profile '+pat+' result'),'profile '+REDACTED+' result');
});

test('content keeps long code and writes entire secret even at the border of 16 KiB',()=>{
 const secret='segredo-test-only-abcdef';registerSecret(secret);
 const prefix='#'+'x'.repeat(16379),suffix='\ndisplay("fim")';
 const text=prefix+secret+suffix;
 const result=redactContent(text);assert.equal(result,prefix+REDACTED+suffix);assert(!result.includes('[truncado]'));
 assert.throws(()=>redactContent('x'.repeat(131073)),RangeError);
});

test('sensitive keys are recognized in any spelling', () => {
  for (const key of ['password', 'Authorization', 'X-Api-Key', 'api_key', 'apiKey', 'clientSecret', 'set-cookie', 'DATACUBE_DATABASE_URL', 'access_token', 'privateKey']) assert.equal(isSensitiveKey(key), true, key);
  for (const key of ['requestId', 'status', 'method', 'author', 'tenantId', 'key', 'monkey', 'hotkey']) assert.equal(isSensitiveKey(key), false, key);
  // Keys that DAT-30 injects by environment and others finished in _KEY/_SECRET/_TOKEN/_PASSWORD.
  for (const key of ['DATACUBE_POLICY_KEY', 'DATACUBE_CURSOR_KEY', 'DATACUBE_POLICY_KEY_FILE'.slice(0, -5), 'policyKey', 'cursor-key', 'x.key', 'DATACUBE_SIGNING_SECRET', 'DATACUBE_BOOTSTRAP_TOKEN', 'DB_PASSWORD']) assert.equal(isSensitiveKey(key), true, key);
});

test('Bearer, Basic, JWT and permission header are missing from text', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhbmEifQ.c2lnbmF0dXJlLWRvLXRva2Vu';
  assert.equal(redactText('Authorization: Bearer abc.def.ghi-12345'), `Authorization: ${REDACTED}`);
  assert.equal(redactText('falhou com Bearer abcdefgh12345 no gateway'), `falhou com Bearer ${REDACTED} no gateway`);
  assert.equal(redactText('Basic dXNlcjpwYXNzd29yZA== recusado'), `Basic ${REDACTED} recusado`);
  assert.ok(!redactText(`token recebido ${jwt}`).includes('c2lnbmF0dXJl'));
  assert.equal(redactText('cookie: sid=abc123; theme=dark'), `cookie: ${REDACTED}`);
});

test('key=value, key: value and JSON with sensitive name lose value', () => {
  assert.equal(redactText('connect failed password=hunter2 host=db'), `connect failed password=${REDACTED} host=db`);
  assert.equal(redactText('api_key: "valor com espaço"'), `api_key: ${REDACTED}`);
  assert.equal(redactText('{"user":"ana","password":"hunter2","n":1}'), `{"user":"ana","password":"${REDACTED}","n":1}`);
  assert.equal(redactText('GET /x?access_token=abc123&page=2'), `GET /x?access_token=${REDACTED}&page=2`);
});

test('URL with credentials keeps user and host without password', () => {
  assert.equal(redactText('postgres://datacube_app:s3nh4-longa@postgres:5432/datacube'), `postgres://datacube_app:${REDACTED}@postgres:5432/datacube`);
});

test('redacts known provider key prefixes and PEM private keys', () => {
  assert.ok(!redactText('ghp_abcdefghijklmnopqrstuvwxyz0123456789').includes('abcdefghij'));
  assert.ok(!redactText('AKIAABCDEFGHIJKLMNOP').includes('ABCDEFGH'));
  assert.equal(redactText('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----'), REDACTED);
});

test('Registered secret disappears in any context, including encoded', () => {
  registerSecret('valor-secreto-sem-chave-ao-redor');
  assert.equal(redactText('olha: valor-secreto-sem-chave-ao-redor!'), `olha: ${REDACTED}!`);
  registerSecret('com espaço e "aspas"');
  assert.ok(!redactText(JSON.stringify({ x: 'com espaço e "aspas"' })).includes('aspas'));
  assert.ok(!redactText(encodeURIComponent('com espaço e "aspas"')).includes('aspas'));
  // Too short to be recorded (avoids exchanging common words).
  registerSecret('abc');
  assert.equal(redactText('abc'), 'abc');
});

test('Register a database URL also registers the isolated password', () => {
  registerSecret('postgres://app:SenhaMuitoLonga99@postgres:5432/db');
  assert.equal(redactText('a senha é SenhaMuitoLonga99'), `a senha é ${REDACTED}`);
});

test('Environment secrets: sensitive variable and file pointed by _FILE', () => {
  const files: Record<string, string> = { '/run/secrets/db': 'postgres://app:ArquivoSecreto123@db/x\n' };
  const added = registerSecretsFromEnvironment(
    { DATACUBE_API_TOKEN: 'token-de-ambiente-12345', DATACUBE_DATABASE_URL_FILE: '/run/secrets/db', PORT: '8080', HOST: '0.0.0.0' },
    path => files[path],
  );
  assert.ok(added >= 3);
  assert.equal(redactText('x token-de-ambiente-12345 y'), `x ${REDACTED} y`);
  assert.equal(redactText('senha ArquivoSecreto123'), `senha ${REDACTED}`);
  assert.equal(redactText('porta 8080'), 'porta 8080');
});

test('redactSql removes literal, number, comments and dollar-quote; maintains structure and placeholders', () => {
  assert.equal(redactSql("SELECT * FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = 'ana@x.com' AND n > 42 LIMIT 10"), 'SELECT * FROM fundacao.audit WHERE tenant_id = $1 AND subject_id = ? AND n > ? LIMIT ?');
  assert.equal(redactSql("INSERT INTO t (a) VALUES ('it''s secret'), (E'a\\'b')"), 'INSERT INTO t (a) VALUES (?), (E?)');
  assert.equal(redactSql("ALTER ROLE datacube_app WITH LOGIN PASSWORD 'hunter2hunter2'"), 'ALTER ROLE datacube_app WITH LOGIN PASSWORD ?');
  assert.equal(redactSql('SELECT $$segredo$$, $tag$outro $$ segredo$tag$ FROM t1 -- password=hunter2\nWHERE c2 = 1.5e3'), 'SELECT ?, ? FROM t1 WHERE c2 = ?');
  assert.equal(redactSql('SELECT /* senha=x /* aninhado */ ainda */ "col 1", 7 FROM "t""x"'), 'SELECT "col 1", ? FROM "t""x"');
});

test('redactSql with literal without closure consumes until the end (closed failure)', () => {
  assert.equal(redactSql("SELECT 'sem fim da string com segredo"), 'SELECT ?');
  assert.equal(redactSql('SELECT $x$sem fim com segredo'), 'SELECT ?');
});

test('redactValue: sensitive key hides value; nested objects, lists and Error are swept', () => {
  const out = redactValue({ user: 'ana', password: 'x', nested: { token: 'y', list: [{ apiKey: 'z' }, 'Bearer abcdefgh12345'] }, tokens: 12, error: new Error('password=hunter2 failure') }) as Record<string, unknown>;
  assert.equal(out.password, REDACTED);
  assert.equal((out.nested as { token: string }).token, REDACTED);
  assert.deepEqual((out.nested as { list: unknown[] }).list, [{ apiKey: REDACTED }, `Bearer ${REDACTED}`]);
  assert.equal(out.tokens, 12, 'Number count is no secret');
  assert.deepEqual(out.error, { name: 'Error', message: `password=${REDACTED} failure` });
});

test('redactValue tolerates circular and very deep object', () => {
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  assert.equal((redactValue(circular) as Record<string, unknown>).self, '[circular]');
  let deep: unknown = 'fim';
  for (let i = 0; i < 20; i++) deep = { n: deep };
  assert.ok(JSON.stringify(redactValue(deep)).includes('[profundo]'));
});

test('pickSafeHeaders only returns allowed headers', () => {
  const picked = pickSafeHeaders({ authorization: 'Bearer abcdefgh12345', cookie: 'sid=1', 'x-api-key': 'k', 'x-custom': 'nada', 'user-agent': 'curl/8 token=zzz', 'x-request-id': 'req-1' });
  assert.deepEqual(picked, { 'user-agent': `curl/8 token=${REDACTED}`, 'x-request-id': 'req-1' });
});

test('queryParameterNames returns only names (never values), no repetition and limit', () => {
  assert.deepEqual(queryParameterNames('/v1/x?token=abc&page=2&n%61me=ok&page=3#frag'), ['token', 'page', 'name']);
  assert.deepEqual(queryParameterNames('/v1/x?code=SEGREDO-NO-VALOR&key=OUTRO'), ['code', 'key']);
  assert.deepEqual(queryParameterNames('/semconsulta'), []);
  assert.deepEqual(queryParameterNames('/x?&&=&flag'), ['flag']);
  assert.equal(queryParameterNames(`/x?${Array.from({ length: 100 }, (_, n) => `p${n}=v`).join('&')}`).length, 20);
  assert.ok(queryParameterNames(`/x?${'n'.repeat(500)}=v`)[0]!.length <= 64);
});

test('Query fields, params and body of a log only save the names', () => {
  const out = redactValue({ query: { code: 'SEGREDO1', page: '2' }, body: { user: 'ana', password: 'x' }, params: { id: 'SEGREDO2' }, tokens: 5 }) as Record<string, Record<string, unknown>>;
  assert.deepEqual(out.query, { code: REDACTED, page: REDACTED });
  assert.deepEqual(out.body, { user: REDACTED, password: REDACTED });
  assert.deepEqual(out.params, { id: REDACTED });
  assert.equal(out.tokens, 5);
});

test('hostile entries do not lock the wording (without catastrophic backtracking)', () => {
  const hostile = [
    'pass-'.repeat(3000), 'a-'.repeat(8000), 'token '.repeat(3000), 'password="' + 'x'.repeat(50_000), 'https://a:b@'.repeat(3000),
    'eyJ'.repeat(5000), 'sk-'.repeat(5000), 'Bearer '.repeat(2000), '-----BEGIN PRIVATE KEY-----'.repeat(500), '"password"'.repeat(3000),
    'a=b;'.repeat(5000), 'secret:'.repeat(3000), "SELECT '" + "a''".repeat(30_000),
  ];
  const started = performance.now();
  for (const text of hostile) {
    redactStream(text);
    redactSql(text);
  }
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 2000, `writing took ${Math.round(elapsed)} ms in hostile entries`);
});

test('DAT-30 (DATACUBE_POLICY_KEY and DATACUBE_CURSOR_KEY) keys by environment or _FILE have seen known secrets', () => {
  const files: Record<string, string> = { '/run/secrets/cursor': 'chave-do-cursor-em-arquivo-0123456789\n' };
  registerSecretsFromEnvironment({ DATACUBE_POLICY_KEY: 'chave-da-politica-no-ambiente-0123456789', DATACUBE_CURSOR_KEY_FILE: '/run/secrets/cursor' }, path => files[path]);
  assert.equal(redactText('a chave chave-da-politica-no-ambiente-0123456789 foi usada'), `a chave ${REDACTED} foi usada`);
  assert.equal(redactText('cursor chave-do-cursor-em-arquivo-0123456789'), `cursor ${REDACTED}`);
});

test('temporary secrecy only comes out when it wins: the process stays, the still valid is never discarded to give way to another', async () => {
  clearRegisteredSecrets();
  registerSecret('segredo-do-processo-0001');
  assert.equal(registerSecret('token-curto-0000000001', { ttlMs: 40 }), true);
  assert.equal(redactText('x token-curto-0000000001 y'), `x ${REDACTED} y`);
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(redactText('x token-curto-0000000001 y'), 'x token-curto-0000000001 y', 'expired: exits the record');
  assert.equal(temporarySecretCount(), 0);
  assert.equal(redactText('segredo-do-processo-0001'), REDACTED);

  // More records than the old limit of 1024: none still valid comes out (the first and the last remain written).
  const total = 1500;
  for (let i = 0; i < total; i += 1) assert.equal(registerSecret(`token-temporario-${String(i).padStart(6, '0')}`, { ttlMs: 60_000 }), true);
  assert.equal(temporarySecretCount(), total);
  assert.equal(redactText('token-temporario-000000'), REDACTED, 'the oldest still goes and continues to write');
  assert.equal(redactText(`token-temporario-${String(total - 1).padStart(6, '0')}`), REDACTED);
  assert.equal(redactText('segredo-do-processo-0001'), REDACTED);
  clearRegisteredSecrets();
});

test('hard limit of temporarys: above it the record is refused (nothing is discarded), and only maturity opens space', async () => {
  clearRegisteredSecrets();
  registerSecret('segredo-do-processo-0002');
  assert.ok(maxTemporarySecrets >= 10_000, 'The hard limit is much larger than the old 1024');
  // Half long, half short: fill the record up to the limit.
  const half = maxTemporarySecrets / 2;
  for (let i = 0; i < half; i += 1) assert.equal(registerSecret(`longo-${String(i).padStart(7, '0')}`, { ttlMs: 60_000 }), true);
  for (let i = 0; i < half; i += 1) assert.equal(registerSecret(`curto-${String(i).padStart(7, '0')}`, { ttlMs: 150 }), true);
  assert.equal(temporarySecretCount(), maxTemporarySecrets);
  assert.equal(hasTemporaryRoom(1), false);

  // Full: the new is RECUSADO and nothing is registered or discarded.
  assert.equal(registerSecret('novo-segredo-0000001', { ttlMs: 60_000 }), false);
  assert.equal(redactText('novo-segredo-0000001'), 'novo-segredo-0000001', 'refused was not registered: who issued must fail closed');
  assert.equal(redactText('longo-0000000'), REDACTED, 'the not yet valid has not been discarded');
  assert.equal(redactText(`curto-${String(half - 1).padStart(7, '0')}`), REDACTED);
  assert.equal(temporarySecretCount(), maxTemporarySecrets);
  // Secret of the process does not suffer the limit.
  assert.equal(registerSecret('outro-segredo-do-processo-9'), true);
  assert.equal(redactText('outro-segredo-do-processo-9'), REDACTED);
  // Re-register a value that is already there only renews the validity and fits really full.
  assert.equal(registerSecret('longo-0000000', { ttlMs: 60_000 }), true);

  // The losers release space; the still valid ones continue.
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(hasTemporaryRoom(6), true);
  assert.equal(registerSecret('novo-segredo-0000001', { ttlMs: 60_000 }), true);
  assert.equal(redactText('novo-segredo-0000001'), REDACTED);
  assert.equal(redactText('curto-0000000'), 'curto-0000000', 'vencido saiu');
  assert.equal(redactText('longo-0000000'), REDACTED);
  assert.equal(temporarySecretCount(), half + 1);
  clearRegisteredSecrets();
});
