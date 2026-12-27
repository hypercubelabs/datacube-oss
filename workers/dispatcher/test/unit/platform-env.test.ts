import test from 'node:test';
import assert from 'node:assert/strict';
import {platformEnvironment} from '../../src/platform-env.ts';

test('protected file is complete, preserves characters and allows releasing overrides without reuse of old env',()=>{
 const file='/run/secrets/platform_env',name='DATACUBE_PLATFORM_TESS_MODEL_API_KEY',value='fake " = segredo\n$(sem-execução)';
 const env={DATACUBE_PLATFORM_SECRET_ENV_FILE:file,[name]:'valor antigo',NODE_OPTIONS:'preservado fora da configuração'};
 const parsed=platformEnvironment(env,path=>{assert.equal(path,file);return Buffer.from(name+'\0'+value+'\0');});
 assert.equal(parsed[name],value);assert.equal(parsed.NODE_OPTIONS,undefined);
 assert.deepEqual(Object.keys(platformEnvironment(env,()=>Buffer.from(''))),[]);
 assert.equal(platformEnvironment({[name]:'compatível'})[name],'compatível');
});

test('unreadable file, truncated, with variable injection or too large failure without revealing values',()=>{
 const env={DATACUBE_PLATFORM_SECRET_ENV_FILE:'/private/file'},key='DATACUBE_PLATFORM_EMAIL_PASSWORD';
 for(const bytes of [Buffer.from(key+'\0fake-sem-fim'),Buffer.from('NODE_OPTIONS\0--import fake\0'),Buffer.from(key+'\0a\0'+key+'\0b\0'),Buffer.from([255]),Buffer.alloc(1048577)])
  assert.throws(()=>platformEnvironment(env,()=>bytes),/^Error: Arquivo protegido da configuração da plataforma inválido ou ilegível\.$/);
 assert.throws(()=>platformEnvironment(env,()=>{throw Error('Private value should never appear');}),error=>error instanceof Error&&!error.message.includes('valor privado'));
});
