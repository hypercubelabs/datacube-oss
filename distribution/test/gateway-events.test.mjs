// DAT-174 T2: the gateway does not buffer the SSE route of invocation events and lets it live longer than the generic /v1 timeout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const conf = readFileSync(new URL('../compose/config/nginx.conf', import.meta.url), 'utf8');
const block = (header) => {
  const at = conf.indexOf(header);
  assert.ok(at >= 0, `location missing: ${header}`);
  return { at, text: conf.slice(at, conf.indexOf('\n    }', at)) };
};

test('Tess event streams use a dedicated unbuffered location with long read timeouts', () => {
  const events = block('location ~ ^/v1/agent-invocations/[^/]+/events$ {');
  for (const directive of ['proxy_buffering off;', 'proxy_cache off;', 'gzip off;', 'proxy_read_timeout 3600s;', 'proxy_http_version 1.1;', 'proxy_set_header Connection "";']) {
    assert.ok(events.text.includes(directive), directive);
  }
  assert.ok(events.at < conf.indexOf('location ~ ^/v1/(agents/'), 'before the location of Tess laps');
  assert.ok(events.at < conf.indexOf('location /v1 {'), 'before the generic /v1 location (35 s would kill the stream)');
  // The same headers as the neighbors: non-forged origin and zeroed internal identifiers.
  const generic = block('location /v1 {');
  for (const header of ['X-Request-Id $dc_request_id', 'X-Forwarded-For $remote_addr', 'Host $http_host', 'X-Datacube-Run-Id ""', 'X-Datacube-Attempt-Id ""']) {
    assert.ok(events.text.includes(`proxy_set_header ${header};`), `evento: ${header}`);
    assert.ok(generic.text.includes(`proxy_set_header ${header};`), `General: ${header}`);
  }
  assert.ok(!/proxy_buffering off/.test(generic.text), 'the buffer continues to be connected in the rest of /v1');
  assert.ok(/proxy_read_timeout 35s;/.test(generic.text));
});

test('the event route pattern matches only the exact path', () => {
  const pattern = /^\/v1\/agent-invocations\/[^/]+\/events$/;
  assert.ok(pattern.test('/v1/agent-invocations/abc-123/events'));
  for (const other of ['/v1/agent-invocations/abc/events/', '/v1/agent-invocations//events', '/v1/agent-invocations/a/b/events', '/v1/internal/agent-invocations/a/events', '/v1/agent-invocations/a/cancel']) assert.ok(!pattern.test(other), other);
});

test('Claude Code and Codex use dedicated large-body streaming routes without affecting other API routes', () => {
  const head = 'location ~ ^/v1/ai-gateway/(anthropic/v1/messages|codex/v1/responses)$ {';
  const agents = block(head);
  for (const directive of ['client_max_body_size 32m;', 'proxy_buffering off;', 'proxy_cache off;', 'gzip off;', 'proxy_read_timeout 3600s;', 'proxy_http_version 1.1;', 'proxy_set_header Connection "";']) assert.ok(agents.text.includes(directive), directive);
  for (const header of ['X-Request-Id $dc_request_id', 'X-Forwarded-For $remote_addr', 'Host $http_host', 'X-Datacube-Run-Id ""', 'X-Datacube-Attempt-Id ""']) assert.ok(agents.text.includes(`proxy_set_header ${header};`), header);
  assert.ok(agents.at < conf.indexOf('location /v1 {'));
  assert.ok(!block('location /v1 {').text.includes('client_max_body_size'));
});
