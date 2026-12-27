// DAT-272 (SET-06): Manage MFA. Bodies and texts that the screen uses without DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mfaCode, mfaError, setupKeyGroups, isOtpauth, recoveryFile, otpauthQr} from '../src/services/mfa-bodies.js';
import {qrMatrix, qrSvgPath} from '../src/ui/qr-code.js';

test('code: 6 digits or recovery code, in the format the server accepts', () => {
  assert.equal(mfaCode(' 123 456 '), '123456');
  assert.equal(mfaCode('ABCD EFGH IJKL MNOP'), 'abcd-efgh-ijkl-mnop');
  assert.equal(mfaCode('abcdefghijklmnop'), 'abcd-efgh-ijkl-mnop');
  for (const bad of ['', '12345', '1234567', 'abcd-efgh-ijkl', 'abcd-efgh-ijkl-mno1', '12345a']) assert.throws(() => mfaCode(bad), /6-digit code or a recovery code/);
});

test('refusals have become sentence for the person, without technical code', () => {
  assert.match(mfaError({status: 403, code: 'invalid_code'}), /not valid/);
  assert.match(mfaError({status: 429, code: 'mfa_locked'}), /15 minutes/);
  assert.match(mfaError({status: 429, code: 'rate_limited'}), /15 minutes/);
  assert.match(mfaError({status: 503, code: 'mfa_unavailable'}), /secret key/);
  assert.match(mfaError({status: 503, code: 'unavailable'}), /temporarily unavailable/);
});

test('4 group key and only BFF otpauth link turns link', () => {
  assert.equal(setupKeyGroups('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'), 'GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ');
  assert.equal(isOtpauth('otpauth://totp/Datacube%3Aana%40example.invalid?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Datacube&algorithm=SHA1&digits=6&period=30'), true);
  assert.equal(isOtpauth('javascript:alert(1)'), false);
  assert.equal(isOtpauth('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&issuer=Other&algorithm=SHA1&digits=6&period=30'), false);
  assert.match(recoveryFile(['aaaa-bbbb-cccc-dddd', 'eeee-ffff-gggg-hhhh']), /private\.\n\naaaa-bbbb-cccc-dddd\neeee-ffff-gggg-hhhh\n$/);
});

// QR activation code (generated in browser). Vectors of other independent implementation (qrcodegen 1.8.0, Project Nayuki, M level,
// byte UTF-8 mode, automatic mask): version 1, 3, 8 (with version block), 10 (16-bit counter) and 13, with non-ASCII text.
// During development, the 8 masks of 46 texts of versions 1 to 40 also crashed the module with the 1.6.6 segno.
const QR_VECTORS = [
  {"text": "A", "version": 1, "mask": 4, "hex": "fed3fc13106e9ebb75c5dbaeaec17907faafe017008b97c944cafd8cf9c28d6ef8e380571ffb30504f2abaf3fdd2caee84f9048d4feae28"},
  {"text": "otpauth://totp/Datacube%3Aana%40example.invalid?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Datacube&algorithm=SHA1&digits=6&period=30", "version": 8, "mask": 2, "hex": "fe5cd8fb9cbfc10d5b461fd06eaf61bee46bb75554e62ba5dbae29fe7142ec14e051037107faaaaaaaaafe01273c5c2d00be103bf55ebe56fa41232e313dcef4cecfc5ab8aa703d14f32be173e31b25cc89c2a38a3bbaaea4745d237a09b898781528a32a9b27ef5147eb8a184b45c96704cfbc56c9e1123da8726eb7c2c719d29860ea4d0ab94beeebfc4abfed1dd14484112ba9f3ea11eaf9c58f917424613e6bdf8b2bffc8527bb701e14628a1870d893478ce63c4ba22811ae40a9a7c0d7b16bef2b66b00a481d9214b408ce009aeefdf9b2dfcf78bac22bc2da3fa6554875fdf2c981ae18e9b518774f1799a6e38c69662831e2d8cbe13dff807d391f8ac43f80fca9d2abf055acc65ab11bad4f3e57afcdd6722b7a6fe6eaee5ad0e8c10427c3c549e9fe9019972a678"},
  {"text": "otpauth://totp/Datacube%3Ajo%C3%A3o.concei%C3%A7%C3%A3o%40funda%C3%A7%C3%A3o.example.invalid?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Datacube&algorithm=SHA1&digits=6&period=30", "version": 10, "mask": 2, "hex": "fe1489c38fa73fc104b0702468906eaf9f0ed473cbb7542e0acdeca5dbad623bf1c612ec15006513711107faaaaaaaaaaafe013302c651c600be32d47f7d3a3e009a18e59836ec0cafe2cb72e7e9d3adc9d80b3733e0e1f02b10e7021128c3eb30e98e95c950e8c9a194b4280ea2f42bb19d1b8551153a4057029dfbf3aa3063ece788ecdccddc10a86448bf07196bff6b6a03d2061b89144d6e43842df8ff76089448d0d0ed5bbcdb385f8e2516279c134480dd5fcf4ef26157ea753feeccbf4915441c7a865158af4022a0c63ad9c60c5f1ae784667ecee8fe600fe0db53fa16db9a4e9f6bebbb70103cdc95064202e2e9eee84afbbd2c94bbaab852103faec7246de121c323e662b18d4cab8a3c89fca479684d008bec575c9edb6fd32134c93a86546091ead98ffec32dafd339c63690d301c2d26037b4cfb7c27024a14dc16426fd38a3e6169e4b37a9a9f751f055422d404226021fcc7f6e5cf9006fa2d11c74c77f9e894ab7d7ea5052a2246734b1ebad690ff2873f95d4373ad2e18ac2ebc018d9a1fe09049cd2978d5a2cfea4e24c3876f70"},
  {"text": "Fundação Energia e Saneamento — ação", "version": 3, "mask": 3, "hex": "fef0bbfc1552106e88a8bb758695dba6302ec11c7907faaaafe0169900b768725b4489bec0e9598dfb7572097eb40ae21d29160cc65870afc01c0e662db385aa22a09503584820d516a7afff8056146bfa73eb5054e514ba284f9dd5bced6ebb3e4b0403526fefabf10"},
  {"text": "C3J27XDCG2LmlZGEONYlgCtjfIZ4SOcMz9CPVNPkNa1Hedcm4pMbXDuCL1mHoOsFaQfDPrAJ71fTquWoGsbeKXgzg2sye9b2Rann76dEyTzAeKOmXRrvftva9AW7hipTgadDZFlRJmCGmUXiAPyhzAnar3ZLt4bnlz2MPKgcjnCqaXNv1syeefnLOpaMxxNDi9LE1Ki3ylOjt6o0NpUmkVO8JmR8y4EMfAdggcG9qpVTzqA05MFsHl7UeioEJP2NNern66nVberACpdclsxHKifxi5CvQUSHL8iLc7bE6wSt", "version": 13, "mask": 2, "hex": "fe58ccf33c75d37bfc10b9607fd9c4a2106ea0d3d48f9eb1b8bb7508bb2eb407c615dba81eec6fd60d2aaec155cf7c476a363107faaaaaaaaaaaaaafe0126695f1f5181300be056beef875f76be4866d9cb001ce30e00e997597f7d8acdabcdab40cec32c8ff4a42f43d45e1e5384725f462e9f3e270e9d43638e7cde07ac9951ddc13accce335346dbebff593671475e64648a191a3088f8eb8e134e5b9387f63cc9145b2b118a40a7ba8b4f462ac1fff285a10228e06f411e6d0624cafcffe1f86e373495e971559e223ed63475ffb9d3097d635e13634c29dc330a302fc6baab80e805b9f2a96044a25cb66af09d713c1bd90f573a19b47c212c00470f2b6778e972de5cc96ee6802dd90a9db93202dd7fb2e0fad7b95fa15a72f81447c13546b8eb0465eb801b76a4366e2b571dc05dd11c5d151f8fe6955efc17476f9269190924e792b4106e901efc9d5548d12c59ff091713367d0ed1bab6bd60037a32eddc0a28b2f2f4a3c92d29a1edfb7022a1f74e1bce3675b9269a4c160af7071e118b66c8cc495e266ec2f86b28ffd150574d0ad96ca0bf99173b5e70add57c09f1f5a51a70d3e4e192b046b88be51f6fde2519171bd0505712bc58c7fb15420c5f6631b71a63c5c5830d37c506fb8034532793a068300dbd715d00f33cf3344e97e661f9d27f71d1397495383b7ce07e3ce18f1ebf3301e835999d97103826db7b116f90f59a18de72ff12832fc80620052c638afcc6bf8c821e6a6bfc4aa50511fd2f1eab0931fbae1a9cefa05c74fe5d7f8a89847a010032eb99c9e91c8b54e8104250afd059d80c0cfef502033b53e576f0"}
];
const bitsOf = m => m.modules.map(row => row.map(dark => (dark ? '1' : '0')).join('')).join('');
const fromHex = (hex, length) => [...hex].map(c => parseInt(c, 16).toString(2).padStart(4, '0')).join('').slice(0, length);

test('QR code: version, mask and each module equal to those of another implementation', () => {
  for (const v of QR_VECTORS) {
    const m = qrMatrix(v.text);
    assert.equal(m.version, v.version, v.text);
    assert.equal(m.mask, v.mask, v.text);
    assert.equal(m.size, v.version * 4 + 17);
    assert.equal(bitsOf(m), fromHex(v.hex, m.size * m.size), v.text);
  }
  assert.throws(() => qrMatrix('x'.repeat(2332)), /too long/);
  assert.throws(() => qrMatrix('x', {mask: 8}), /Mask/);
});

test('QR code: only BFF otpauth link turns QR, with the margin of 4 modules', () => {
  const uri = QR_VECTORS[1].text, qr = otpauthQr(uri);
  assert.equal(qr.size, 49 + 8);
  assert.equal(qr.path, qrSvgPath(qrMatrix(uri)).path);
  assert.match(qr.path, /^M4 4h1v1h-1z/);
  assert.ok(!/[^Mhvz0-9 -]/.test(qr.path), 'the path only has numbers and commands SVG');
  assert.equal(otpauthQr('javascript:alert(1)'), null);
  assert.equal(otpauthQr('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&issuer=Other&algorithm=SHA1&digits=6&period=30'), null);
});

test('the activation screen shows QR code, key and otpauth link', () => {
  const uri = QR_VECTORS[1].text;
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {srDialog} = await import('./src/components/settings-real.js');
    const html = srDialog({kind: 'mfa', step: 'enroll', enroll: {secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', uri: ${JSON.stringify(uri)}}});
    assert.match(html, /<svg class="settings-mfa-qr" viewBox="0 0 57 57" shape-rendering="crispEdges" role="img" aria-label="QR code to add Datacube to your authenticator app"[^>]*><path d="M4 4h1v1h-1z/);
    assert.match(html, /Scan this QR code with the app/);
    assert.match(html, /GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ/);
    assert.ok(html.includes('href="otpauth://totp/Datacube%3Aana%40example.invalid?secret='));
    assert.doesNotMatch(srDialog({kind: 'mfa', step: 'enroll', enroll: {secret: 'GEZDGNBVGY3TQOJQ', uri: 'javascript:alert(1)'}}), /settings-mfa-qr/);
  `], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

// CLI Login (#422) with MFA account: the pending session of the second factor saves the CLI request and shows the code;
// the authorization card (which creates the token) only opens after the code, when the session is already complete.
const bootMain = ({hash, state, pending}) => spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', `
  import {installDom} from './scripts/loader/dom-stub.mjs';
  const dom = installDom({hash: ${JSON.stringify(hash)}});
  ${pending ? `sessionStorage.setItem('datacube-cli-login-pending', JSON.stringify({...${JSON.stringify(pending)}, at: Date.now()}));` : ''}
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    calls.push((init.method ?? 'GET') + ' ' + path);
    if (path === '/auth/state') return {ok: true, status: 200, headers: {get: () => null}, json: async () => (${JSON.stringify(state)})};
    return {ok: false, status: 404, headers: {get: () => null}, json: async () => ({code: 'not_found'})};
  };
  await import('./src/real/main.js');
  await new Promise(resolve => setTimeout(resolve, 300));
  const titles = dom.writes.map(w => /<h1 id="auth-title">([^<]*)<\\/h1>/.exec(w)?.[1]).filter(Boolean);
  console.log(JSON.stringify({titles, calls, pending: sessionStorage.getItem('datacube-cli-login-pending')}));
`], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
const lastJson = run => JSON.parse(run.stdout.trim().split('\n').at(-1));

test('CLI login with MFA: the request waits for the code and the authorization card opens only after it', () => {
  const request = {port: 50123, state: 's'.repeat(24), computer: 'notebook-ana'};
  const pendingSession = {authenticated: false, setupRequired: false, recoveryRequired: false, mfaRequired: true, csrfToken: 'c'.repeat(40)};
  let run = bootMain({hash: `#/cli-login?port=${request.port}&state=${request.state}&computer=${request.computer}`, state: pendingSession});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  let out = lastJson(run);
  assert.deepEqual(out.titles.at(-1), 'Two-step verification');
  assert.ok(!out.titles.includes('Datacube CLI wants to sign in'), 'without the code, no authorization card');
  assert.ok(!out.calls.some(call => call.includes('/v1/access-tokens')), 'no token is requested before code');
  const saved = JSON.parse(out.pending);
  assert.deepEqual({port: saved.port, state: saved.state, computer: saved.computer}, request);

  // After the code, the session is complete: the saved order returns and the authorization card opens.
  run = bootMain({hash: '', pending: request, state: {authenticated: true, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40), profile: {email: 'ana@example.invalid'}}});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  out = lastJson(run);
  assert.equal(out.titles.at(-1), 'Datacube CLI wants to sign in');
  assert.equal(out.pending, null, 'the saved request is used only once');
});
