// Template router configuration by environment: host lists, offline mode and what does NOT exist (no variable connects Jev, OpenAI
// Decisions or automatic mode).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Database } from '@datacube/db';
import { createSecrets } from '@datacube/secrets';
import { ModelsEnvError, modelRouterFromEnv } from '../../src/models-env.ts';

const deps = () => ({ policy: { versionKey: randomBytes(32) }, db: { withTenant: async () => { throw new Error('no seat in this test'); }, ping: async () => {}, close: async () => {} } as Database, secrets: createSecrets({ keyring: null }) });

test('without variables: router created but closed (no destination in cloud or local, online)', () => {
  const router = modelRouterFromEnv({}, deps());
  assert.equal(typeof router.invoke, 'function');
  assert.equal(typeof router.decide, 'function');
});

test('valid host and offline lists', () => {
  modelRouterFromEnv({ DATACUBE_MODEL_CLOUD_HOSTS: 'api.exemplo.com, api.outro.com', DATACUBE_MODEL_LOCAL_HOSTS: 'llama-local:8080,127.0.0.1:8081,[::1]:8082', DATACUBE_MODELS_OFFLINE: 'true' }, deps());
  modelRouterFromEnv({ DATACUBE_MODELS_OFFLINE: 'false' }, deps());
  modelRouterFromEnv({ DATACUBE_MODELS_OFFLINE: '' }, deps());
});

test('invalid values prevent climbing ( API does not go up with medium router configured)', () => {
  for (const env of [
    { DATACUBE_MODEL_CLOUD_HOSTS: 'https://api.exemplo.com' },
    { DATACUBE_MODEL_CLOUD_HOSTS: 'api.exemplo.com/v1' },
    { DATACUBE_MODEL_CLOUD_HOSTS: 'com espaço.exemplo' },
    { DATACUBE_MODEL_LOCAL_HOSTS: 'llama_local' },
    { DATACUBE_MODEL_LOCAL_HOSTS: 'llama-local' },
    { DATACUBE_MODEL_LOCAL_HOSTS: 'llama-local:0' },
    { DATACUBE_MODEL_LOCAL_HOSTS: 'llama-local:70000' },
    { DATACUBE_MODEL_LOCAL_HOSTS: '127.0.0.1:8080,llama-local' },
    { DATACUBE_MODELS_OFFLINE: 'sim' },
    { DATACUBE_MODELS_OFFLINE: 'TRUE' },
    { DATACUBE_MODEL_EGRESS_PROXY: '' },
    { DATACUBE_MODEL_EGRESS_PROXY: 'https://egress:8080' },
    { DATACUBE_MODEL_EGRESS_PROXY: 'http://user:senha@egress:8080' },
    { DATACUBE_MODEL_EGRESS_PROXY: 'http://egress:8080/?key=segredo' },
  ]) assert.throws(() => modelRouterFromEnv(env, deps()), ModelsEnvError, JSON.stringify(env));
});

test('there is no variable that connects external decision maker or automatic mode: the environment does not change what the router accepts', () => {
  // The variables below are read by no one; setting them has no effect, no error.
  const router = modelRouterFromEnv({ DATACUBE_MODELS_AUTOMATIC: 'true', DATACUBE_MODELS_DECIDER: 'jev', DATACUBE_JEV_API_KEY: 'nao-existe', DATACUBE_OPENAI_DECISIONS: 'true' }, deps());
  assert.equal(Object.keys(router).some(name => /jev|openai|decider|automatic/i.test(name)), false);
});
