import test from 'node:test';
import assert from 'node:assert/strict';
import {createAppsOrigin,gatewayOriginConfiguration,appsOriginCsp,appsClosedCsp} from '../../src/apps-origin.ts';
const id='12345678-1234-5678-9012-123456789abc',hex=id.replaceAll('-','');
test('Apps: canonical origin comes from installation; public host is neither capacity nor accept another port',()=>{
 const own=createAppsOrigin('http://127.0.0.1:8470')!;
 assert.equal(own.host(id),`app-${hex}.localhost:8470`);assert.equal(own.idFromHost(own.host(id)),hex);
 assert.equal(own.origin(id),`http://app-${hex}.localhost:8470`);
 assert.notEqual(own.cookieName(id),createAppsOrigin('http://127.0.0.1:8471')!.cookieName(id));
 for(const host of [`app-${hex}.localhost`,`app-${hex}.localhost:8080`,`APP-${hex}.localhost:8470`,`app-${hex}.localhost:8470.evil`,`app-${hex}.localhost.:8470`,'127.0.0.1:8470'])assert.equal(own.idFromHost(host),null);
 assert.equal(createAppsOrigin(undefined),null);
 for(const origin of ['http://127.0.0.1:8470/x','http://user@127.0.0.1:8470','http://127.0.0.1:8470/?x=1','ftp://127.0.0.1:8470','http://[::1]:8470'])assert.throws(()=>createAppsOrigin(origin));
 // Public address (DATACUBE_PUBLIC_URL): App-<id>.localhost name does not reach the server; Apps run without isolated source.
 for(const origin of ['http://localhost:8470','http://example.invalid:8470','https://127.0.0.1:8470','http://192.168.15.3:8470','https://datacube.example.invalid'])assert.equal(createAppsOrigin(origin),null);
});
test('Apps: gateway map keeps BFF in127 and generates separate policy only for canonical host/id/porta',()=>{
 const map=gatewayOriginConfiguration(8470),hostRule=map.match(/"~(\^app-[^"]+)"/)!;
 assert.ok(hostRule);const re=new RegExp(hostRule[1]!.replace('?<dc_isolated_app_id>',''));
 assert.ok(re.test(`app-${hex}.localhost:8470`));
 for(const host of [`app-${hex}.localhost:8471`,`app-${hex.slice(1)}.localhost:8470`,`app-${hex}z.localhost:8470`,`APP-${hex}.localhost:8470`])assert.ok(!re.test(host));
 const core=map.split('\n')[0]!;assert.ok(!core.includes('localhost'));assert.match(core,/default 0/);
 const own=createAppsOrigin('http://127.0.0.1:8470')!,policy=own.csp(id);
 assert.ok(policy.includes(`connect-src 'self' ws://app-${hex}.localhost:8470;`));
 assert.ok(!policy.includes('ws://*'));assert.ok(!policy.includes('ws://127.0.0.1'));assert.ok(policy.includes("script-src 'self' 'unsafe-inline' 'unsafe-eval';"));
 assert.ok(map.includes(policy.replace(hex,'$dc_app_id')));assert.ok(map.includes(appsClosedCsp));assert.ok(appsOriginCsp.includes('unsafe-eval'));
 assert.ok(appsClosedCsp.includes("default-src 'none'"));assert.ok(appsClosedCsp.startsWith('sandbox;'));assert.ok(!appsClosedCsp.includes('allow-scripts'));assert.ok(!appsClosedCsp.includes('unsafe-eval'));
 const bootstrap=map.split('\n').find(line=>line.startsWith('map $uri $dc_app_csp'))!;assert.ok(bootstrap.includes(`/_dc/bootstrap "${appsClosedCsp}";`));
});

test('Public address: Host map accepts loopback and only the host chosen, with exact port',()=>{
 const core=(url?:string)=>gatewayOriginConfiguration(8470,url).split('\n')[0]!;
 assert.equal(core(),core('http://127.0.0.1:8470'));
 const line=core('http://datacube.server.example.invalid:8470');
 const rules=[...line.matchAll(/~(\^[^ ]+) 1;/g)].map(m=>new RegExp(m[1]!));
 const allowed=(host:string)=>rules.some(r=>r.test(host+'|/'));
 assert.ok(allowed('127.0.0.1:8470'));assert.ok(allowed('datacube.server.example.invalid:8470'));
 for(const host of ['datacube.server.example.invalid:8471','datacube.server.example.invalid','datacubeXserver.example.invalid:8470','evil.example:8470','datacube.server.example.invalid:8470.evil'])assert.ok(!allowed(host),host);
 const https=core('https://datacube.example.invalid');
 assert.ok([...https.matchAll(/~(\^[^ ]+) 1;/g)].some(m=>new RegExp(m[1]!).test('datacube.example.invalid|/')));
 assert.throws(()=>gatewayOriginConfiguration(8470,'http://datacube.example.invalid:8470/x'));
});
