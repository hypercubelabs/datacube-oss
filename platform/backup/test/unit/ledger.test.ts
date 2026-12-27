// Exported deletion Ledger: readable, only grows, and only serves a backup if it is descended from what he saw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LedgerError, newerThan, parseLedger, verifyLedger } from '../../src/ledger.ts';
import { ledgerEntry, ledgerLine, ledgerText, sampleManifest, sha } from '../support/sample.ts';

const fault = (run: () => unknown, expected: string) => assert.throws(run, (error: unknown) => error instanceof LedgerError && error.fault === expected, expected);
const detailOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as LedgerError).detail;
  }
  return undefined;
};

test('reads the lines in checkpoint order, with size and hash of the entire file', () => {
  const entries = [ledgerEntry(1, 'ds-a'), ledgerEntry(4, 'ds-b'), ledgerEntry(9, 'ds-c', { reason: 'retention', deletionRequestId: 'del-1' })];
  const parsed = parseLedger(ledgerText(entries));
  assert.deepEqual(parsed.entries, entries);
  assert.equal(parsed.checkpoint, 9);
  assert.equal(parsed.bytes, Buffer.byteLength(ledgerText(entries)));
  assert.equal(parsed.sha256, sha(ledgerText(entries)));
  assert.deepEqual(parseLedger(''), { entries: [], checkpoint: 0, bytes: 0, sha256: sha('') });
});

test('truncated file, line that is not JSON, field out of format, checkpoint out order and repeated feature are invalid', () => {
  const ok = ledgerText([ledgerEntry(1, 'ds-a'), ledgerEntry(2, 'ds-b')]);
  fault(() => parseLedger(ok.slice(0, -1)), 'invalid');
  fault(() => parseLedger('não é json\n'), 'invalid');
  fault(() => parseLedger(ledgerLine(ledgerEntry(1, 'ds a'))), 'invalid');
  fault(() => parseLedger(ledgerLine(ledgerEntry(0, 'ds-a'))), 'invalid');
  fault(() => parseLedger(ledgerLine(ledgerEntry(1, 'ds-a', { reason: 'porque sim' as never }))), 'invalid');
  fault(() => parseLedger(ledgerLine(ledgerEntry(1, 'ds-a', { ledgerId: 'nao-uuid' }))), 'invalid');
  fault(() => parseLedger(ledgerText([ledgerEntry(2, 'ds-a'), ledgerEntry(1, 'ds-b')])), 'invalid');
  fault(() => parseLedger(ledgerText([ledgerEntry(1, 'ds-a'), ledgerEntry(2, 'ds-a')])), 'invalid');
});

test('without ledger the restore does not open: absent, backward and divergent are different faults, each with the detail of the Problem', () => {
  const entries = [ledgerEntry(1, 'ds-a'), ledgerEntry(2, 'ds-b')];
  const manifest = sampleManifest({ ledgerEntries: entries });
  fault(() => verifyLedger(null, manifest.ledger), 'missing');
  fault(() => verifyLedger('', manifest.ledger), 'behind');
  fault(() => verifyLedger(ledgerText(entries.slice(0, 1)), manifest.ledger), 'behind');
  // Same size and even checkpoint, but another story (another installation or tampered file).
  const other = ledgerText([ledgerEntry(1, 'ds-a'), ledgerEntry(2, 'ds-OUTRO')]);
  fault(() => verifyLedger(other, manifest.ledger), 'diverged');
  assert.deepEqual(detailOf(() => verifyLedger(null, manifest.ledger)), { field: 'deletionLedger', reason: 'required' });
  assert.deepEqual(detailOf(() => verifyLedger('', manifest.ledger)), { field: 'deletionLedger', reason: 'invalid' });
  assert.deepEqual(detailOf(() => verifyLedger(other, manifest.ledger)), { field: 'deletionLedger', reason: 'conflict' });
});

test('the ledger that grew after backup serves: the backup lines continue the first and the rest is what remains to be reapplied', () => {
  const atBackup = [ledgerEntry(1, 'ds-a'), ledgerEntry(2, 'ds-b')];
  const manifest = sampleManifest({ ledgerEntries: atBackup });
  const grown = [...atBackup, ledgerEntry(3, 'ds-c'), ledgerEntry(5, 'ds-d')];
  const ledger = verifyLedger(ledgerText(grown), manifest.ledger);
  assert.equal(ledger.checkpoint, 5);
  assert.deepEqual(newerThan(ledger, manifest.ledger.checkpoint).map(entry => entry.resourceId), ['ds-c', 'ds-d']);
  // Backup with empty ledger accepts any well-formed ledger.
  const empty = sampleManifest({ ledgerEntries: [] });
  assert.equal(verifyLedger(ledgerText(grown), empty.ledger).entries.length, 4);
  assert.equal(verifyLedger('', empty.ledger).entries.length, 0);
});
