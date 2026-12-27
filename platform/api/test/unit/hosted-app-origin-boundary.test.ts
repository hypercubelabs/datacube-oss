import test from 'node:test';
import assert from 'node:assert/strict';
import {buildApp} from '../../src/app.ts';
import type {ApiContext,ApiModule} from '../../src/module.ts';
const hex='12345678123456789012123456789abc',own=`app-${hex}.localhost:8470`;
test('Apps: Even private Host does not reach BFF/v1; main does not reach single namespace',async()=>{
 const browserAuth:NonNullable<ApiContext['browserAuth']>={origin:'http://127.0.0.1:8470',register(){},async hydrate(){}};
 const module:ApiModule={name:'boundary-fixture',register(app){
  app.get('/auth/state',async()=>({kind:'bff'}));app.get('/v1/private',async()=>({kind:'core'}));
  app.get('/apps-runtime/isolated/:id/*',async()=>({kind:'app'}));
 }};
 const app=buildApp({context:{readiness:[],browserAuth},modules:[module]});
 try{
  assert.equal((await app.inject({url:'/auth/state',headers:{host:'127.0.0.1:8470'}})).json().kind,'bff');
  assert.equal((await app.inject({url:`/apps-runtime/isolated/${hex}/v1/private`,headers:{host:own}})).json().kind,'app');
  for(const url of ['/auth/state','/v1/private','/healthz','/assets/main.js'])assert.equal((await app.inject({url,headers:{host:own}})).statusCode,404);
  for(const host of ['127.0.0.1:8470',own.replace(':8470',':8471'),own.toUpperCase()])assert.equal((await app.inject({url:`/apps-runtime/isolated/${hex}/`,headers:{host}})).statusCode,404);
  assert.equal((await app.inject({url:'/apps-runtime/isolated/'+'f'.repeat(32)+'/',headers:{host:own}})).statusCode,404);
 }finally{await app.close();}
});
