// DAT-171: runtime-init seal skips complete rereading of libraries only with valid proof (approved digest + folder fingerprint).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { libsMatch, treeDigestOf } from '../../src/profiles.ts';
import { treeFingerprintOf, writeStamp } from '../../src/runtime-stamps.ts';

function world(engineId='duckdb') {
  const base = mkdtempSync(join(tmpdir(), 'dc-stamps-'));
  const dir = join(base, 'libs'), stamps = join(base, 'stamps');
  mkdirSync(join(dir, 'pacote'), { recursive: true }); mkdirSync(stamps);
  const file = join(dir, 'pacote', 'modulo.py');
  writeFileSync(file, 'conteúdo aprovado');
  const approved = treeDigestOf(dir);
  const profile = { engineId, libs: { package: 'x', version: '1', dir, mountPoint: '/opt/x', treeDigest: approved } };
  const seal = (digest = approved) => writeStamp(stamps, engineId, dir, digest, treeFingerprintOf(dir));
  return { base, dir, file, stamps, approved, profile, seal, done: () => rmSync(base, { recursive: true, force: true }) };
}

test('with pula proof: valid seal dispenses the full account (the "lie" seal only passes because the folder has not been reread)', () => {
 for(const engine of ['duckdb','python-data-v2','python-ml']){
  const w = world(engine);
  try {
    // The current content does NOT match the digest of the adapter, but the seal (current digital print) says yes: only the rereading would have refused.
    writeFileSync(w.file, 'conteúdo diferente do aprovado');
    const wrong = { ...w.profile, libs: { ...w.profile.libs, treeDigest: `sha256:${'2'.repeat(64)}` } };
    assert.equal(libsMatch(wrong, undefined, w.stamps), false); // without stamp: checks everything and refuses
    w.seal(wrong.libs.treeDigest);
    assert.equal(libsMatch(wrong, undefined, w.stamps), true); // with valid seal: skipped full account
    writeFileSync(w.file,'selo invalidado por alteração');
    assert.equal(libsMatch(wrong,undefined,w.stamps),false,'the new runtime also refuses change after the seal');
  } finally { w.done(); }
 }
});

test('without proof checks: without seal, engine without seal or seal of another digest run the full account', () => {
  const w = world();
  try {
    assert.equal(libsMatch(w.profile, undefined, w.stamps), true); // without stamp, full folder
    writeFileSync(w.file, 'conteúdo trocado!!!!');
    assert.equal(libsMatch(w.profile, undefined, w.stamps), false); // without seal, changed folder: refusal
    w.seal('sha256:' + '3'.repeat(64)); // Seal of another digest
    assert.equal(libsMatch(w.profile, undefined, w.stamps), false);
    w.seal(); // right digest seal, but a folder that is no longer approved: the fingerprint is worth, the seal is accepted...
    assert.equal(libsMatch({ ...w.profile, engineId: 'database-python' }, undefined, w.stamps), false); // ...less for engine without seal, which always checks everything
  } finally { w.done(); }
});

test('with divergence refusal: folder changed after seal returns to full conference', () => {
  const w = world();
  try {
    w.seal();
    assert.equal(libsMatch(w.profile, undefined, w.stamps), true);
    // Same old size and mtime back: ctime and new inode do not disguise.
    writeFileSync(w.file, 'conteúdo APROVADO');
    utimesSync(w.file, new Date(2020, 1, 1), new Date(2020, 1, 1));
    assert.equal(libsMatch(w.profile, undefined, w.stamps), false);
  } finally { w.done(); }
  const x = world();
  try {
    x.seal();
    writeFileSync(join(x.dir, 'extra.so'), 'x'); // New file invalidates seal
    assert.equal(libsMatch(x.profile, undefined, x.stamps), false);
  } finally { x.done(); }
});
