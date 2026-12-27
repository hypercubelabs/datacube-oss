// Backup Manifest: only accepts what the tool records, never loads key, and turns the Backup v1 contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { ManifestError, manifestDigest, parseManifest, requiredComponents, toBackup, toRestorePlan } from '../../src/manifest.ts';
import { sampleManifest } from '../support/sample.ts';

const text = (mutate?: (value: any) => void): string => {
  const value = JSON.parse(JSON.stringify(sampleManifest()));
  mutate?.(value);
  return JSON.stringify(value);
};
const refused = (mutate: (value: any) => void, pattern: RegExp) => assert.throws(() => parseManifest(text(mutate)), (error: unknown) => error instanceof ManifestError && pattern.test(error.message));

test('the manifest that the tool records is accepted, round trip', () => {
  const manifest = sampleManifest();
  assert.deepEqual(parseManifest(JSON.stringify(manifest)), manifest);
  assert.deepEqual(manifest.components.map(component => component.id).sort(), [...requiredComponents].sort());
});

test('the manifest declares the keys kept aside and never brings key, password or secret', () => {
  refused(value => { value.keys.storedSeparately = false; }, /storedSeparately/);
  refused(value => { delete value.keys.storedSeparately; }, /storedSeparately/);
  refused(value => { value.keys.id = 'bk-outro.keys.tar'; }, /key file for this backup/);
  refused(value => { value.secrets = { app_password: 'x' }; }, /unknown field: secrets/);
  const flat = JSON.stringify(sampleManifest());
  for (const word of ['password', 'secret_key', 'signing', 'PRIVATE']) assert.ok(!flat.includes(word), word);
});

test('regions are additive in the manifest, enter the receipt and cannot repeat or change types', () => {
  const region = { id: 'map-regions', kind: 'volume-tar', file: 'map-regions.tar', sha256: 'a'.repeat(64), bytes: 10240, volume: 'map_regions' };
  const manifest = parseManifest(text(value => value.components.push(region)));
  assert.deepEqual(manifest.components.at(-1), region);
  const backup = toBackup({ manifest, manifestDigest: manifestDigest(JSON.stringify(manifest)), state: 'verified', retainUntil: new Date(manifest.retention.retainUntil), legalHold: false, createdAt: new Date(manifest.createdAt) }, { tenantId: 't', workspaceId: 'w' });
  assert.ok(backup.resources.some(resource => resource.resource.id === 'map-regions'));
  refused(value => value.components.push(region, { ...region, file: 'other.tar' }), /at most once/);
  refused(value => value.components.push({ ...region, kind: 'config-tar' }), /unexpected type/);
});

test('Datacube optional Database accepts only logical component without duplicate or treat PGDATA as public data',()=>{
 const component={id:'postgres-lakebase',kind:'lakebase-dumps',file:'lakebase-databases.tar',sha256:'b'.repeat(64),bytes:10240};
 const manifest=parseManifest(text(value=>value.components.push(component)));
 assert.deepEqual(manifest.components.at(-1),component);
 refused(value=>value.components.push(component,{...component,file:'other.tar'}),/at most once/);
 refused(value=>value.components.push({...component,kind:'volume-tar',volume:'lakebase_data'}),/unexpected type/);
 const backup=toBackup({manifest,manifestDigest:manifestDigest(JSON.stringify(manifest)),state:'verified',retainUntil:new Date(manifest.retention.retainUntil),legalHold:false,createdAt:new Date(manifest.createdAt)},{tenantId:'t',workspaceId:'w'});
 assert.ok(isValid('Backup',backup));
});

test('field more, missing or repeated component, path file and hash out of format are refused', () => {
  refused(value => { value.extra = 1; }, /unknown field/);
  refused(value => { value.components.pop(); }, /must appear exactly once/);
  refused(value => { value.components.push({ ...value.components[0] }); }, /found 2|same file/);
  refused(value => { value.components[1].file = '../postgres-datacube.dump'; }, /has an invalid format/);
  refused(value => { value.components[1].file = 'sub/dump.dump'; }, /has an invalid format/);
  refused(value => { value.components[2].sha256 = 'ABC'; }, /sha256 has an invalid format/);
  refused(value => { value.components[2].bytes = -1; }, /non-negative integer/);
  refused(value => { value.components[3].kind = 'postgres-dump'; }, /unexpected type/);
  refused(value => { value.components[3].file = value.components[4].file; }, /same file/);
  refused(value => { value.schema = 2; }, /unknown schema/);
  refused(value => { value.createdAt = 'ontem'; }, /createdAt/);
  refused(value => { value.backupId = 'sem-prefixo'; }, /backupId/);
  refused(value => { value.ledger.entries = 0; value.ledger.checkpoint = 3; }, /empty ledger with a checkpoint/);
  refused(value => { value.snapshots.digest = 'md5:abc'; }, /snapshots.digest/);
  assert.throws(() => parseManifest('{'), /is not valid JSON/);
  assert.throws(() => parseManifest('[]'), /is not an object/);
});

test('manifest digest is the SHA-256 of the exact bytes of the file', () => {
  const source = text();
  assert.match(manifestDigest(source), /^sha256:[a-f0-9]{64}$/);
  assert.equal(manifestDigest(source), manifestDigest(Buffer.from(source)));
  assert.notEqual(manifestDigest(source), manifestDigest(`${source}\n`));
});

test('toBackup delivers the Backup v1 contract within the session scope, with a resource per package file and keys aside', () => {
  const manifest = sampleManifest();
  const backup = toBackup({ manifest, manifestDigest: manifestDigest(text()), state: 'verified', retainUntil: new Date('2026-11-21T12:00:00Z'), legalHold: false, createdAt: new Date('2026-10-22T12:00:00Z') }, { tenantId: 'tenant-x', workspaceId: 'ws-y' });
  assert.ok(isValid('Backup', backup));
  assert.equal(backup.keysStoredSeparately, true);
  assert.equal(backup.keyBackup.id, `${manifest.backupId}.keys.tar`);
  assert.equal(backup.resources.length, requiredComponents.length);
  assert.ok(backup.resources.every(resource => resource.resource.tenantId === 'tenant-x' && resource.resource.workspaceId === 'ws-y' && resource.snapshotId === manifest.backupId));
  // The version of the ledger on the receipt is the hash of the file, never the global checkpoint (administrator of a tenant cannot count the deletions of others).
  assert.deepEqual([backup.deletionLedger.kind, backup.deletionLedger.version, backup.retention.class, backup.retention.deletionLedgerRequired], ['deletion-ledger', `sha256:${manifest.ledger.sha256}`, 'backup', true]);
  assert.ok(!JSON.stringify(backup).includes('cp-'), 'no checkpoint on receipt');
  // The contract receipt never loads the key contents: only the file reference.
  assert.ok(!JSON.stringify(backup).includes('password'));
});

test('toRestorePlan: Open traffic only when the plan says verified, with the ledger reapplied and the report referenced', () => {
  const base = { planId: 'rp-1', backupId: 'bk-1', targetInstallationId: 'inst-2', state: 'verified' as const, deletionLedger: { sha256: 'b'.repeat(64) }, reappliedDeletionLedger: true, reconciliationReport: { id: 'rr-rp-1', digest: `sha256:${'a'.repeat(64)}` }, trafficAllowed: true };
  const plan = toRestorePlan(base, { tenantId: 't', workspaceId: 'w' });
  assert.ok(isValid('RestorePlan', plan));
  assert.equal(plan.trafficAllowed, true);
  assert.deepEqual([plan.reconciliationReport?.kind, plan.deletionLedger.version], ['reconciliation-report', `sha256:${'b'.repeat(64)}`]);
  const closed = toRestorePlan({ ...base, state: 'reconciling', reconciliationReport: null, trafficAllowed: false }, { tenantId: 't', workspaceId: 'w' });
  assert.equal(closed.reconciliationReport, null);
  assert.equal(closed.trafficAllowed, false);
});
