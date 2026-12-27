// Restore tool in the API image (Compose service restore-finish, tools profile).
// The host CLI (datacube restore) runs these independent, idempotent commands in order.
//   gate-init --keys ok|missing [--plan ID] creates a closed gate with pending items and exits successfully.
//   gate-resolve <field>... removes completed items without opening traffic.
//   gate-show prints the gate state and exits with 0 if open or 1 if closed.
//   finish --manifest P --ledger-dir D [--target-ledger-dir D] --report-dir D --plan ID [--ledger-mode fresh|stale] [--accept-ledger-from DATE]
//     verifies the database and ledger, reapplies deletions, reconciles storage and then opens traffic.
// Read DATACUBE_DATABASE_ADMIN_URL and storage credentials from secret files via *_FILE. Never print secrets.
// Exit codes are 0 for success, 1 for a closed gate with an explanation, 64 for usage and 2 for unexpected errors.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createStorage, storageConfigFromEnv } from '@datacube/storage';
import { parseInfo, readSecret, requireSecret } from '@datacube/installation';
import { closedGate, readGate, resolvePending, writeGate } from './gate.ts';
import type { GatePending } from './gate.ts';
import { finishRestore } from './finish.ts';
import { storagePhysical } from './physical.ts';
import { redactSecrets } from './redact.ts';

const usage = (): never => {
  console.error('Usage: node src/cli.ts gate-init --keys ok|missing [--plan ID] | gate-resolve <field>... | gate-show | finish --manifest P --ledger-dir D [--target-ledger-dir D] --report-dir D --plan ID [--ledger-mode fresh|stale] [--accept-ledger-from DATE]');
  return process.exit(64);
};

function flags(args: string[], names: string[]): Record<string, string> {
  const found: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]?.replace(/^--/, '');
    const value = args[index + 1];
    if (!name || !names.includes(name) || value === undefined || value.startsWith('--')) usage();
    found[name!] = value!;
  }
  return found;
}

const gatePath = (): string => {
  const path = process.env.DATACUBE_RESTORE_GATE_FILE;
  if (!path) {
    console.error('defina DATACUBE_RESTORE_GATE_FILE');
    process.exit(64);
  }
  return path!;
};

const initialPending: GatePending[] = [
  { field: 'database', reason: 'required', message: 'restaurar o PostgreSQL (datacube e polaris)' },
  { field: 'storage', reason: 'required', message: 'restaurar o armazenamento (SeaweedFS e estado do Polaris)' },
  { field: 'deletionLedger', reason: 'required', message: 'reaplicar o ledger de exclusão' },
  { field: 'reconciliation', reason: 'required', message: 'reconciliar o catálogo lógico com o físico' },
];
const missingKeys: GatePending[] = [{ field: 'keys', reason: 'required', message: 'faltam as chaves do backup (arquivo .keys.tar): sem elas o Polaris, as sessões e os cofres não abrem; nada foi restaurado' }];

function show(): number {
  let state;
  try {
    state = readGate(gatePath());
  } catch {
    console.log('gate: illegible or absent (closed)');
    return 1;
  }
  if (state.open) {
    console.log('gate: ABERTO');
    return 0;
  }
  console.log('gate: FECHADO');
  for (const item of state.pending) console.log(`  - ${item.field} (${item.reason}): ${item.message}`);
  return 1;
}

// The secrets read by this execution: what exits in an error message passes by redactSecrets before being printed.
const secrets: string[] = [];

async function finish(args: string[]): Promise<number> {
  const options = flags(args, ['manifest', 'ledger-dir', 'target-ledger-dir', 'report-dir', 'plan', 'ledger-mode', 'accept-ledger-from']);
  if (options['ledger-mode'] !== undefined && options['ledger-mode'] !== 'fresh' && options['ledger-mode'] !== 'stale') usage();
  for (const name of ['manifest', 'ledger-dir', 'report-dir', 'plan']) if (!options[name]) usage();
  const adminUrl = requireSecret(process.env, 'DATACUBE_DATABASE_ADMIN_URL');
  secrets.push(adminUrl);
  const storageEnv: Record<string, string | undefined> = { ...process.env };
  for (const name of ['DATACUBE_STORAGE_ACCESS_KEY', 'DATACUBE_STORAGE_SECRET_KEY'] as const) {
    storageEnv[name] = readSecret(process.env, name);
    if (storageEnv[name]) secrets.push(storageEnv[name]!);
  }
  const config = storageConfigFromEnv(storageEnv);
  if (!config) throw new Error('unconfigured storage (DATACUBE_POLARIS_ENDPOINT and DATACUBE_STORAGE_*)');
  const installationFile = process.env.DATACUBE_INSTALLATION_FILE;
  if (!installationFile) throw new Error('set DATACUBE_INSTALLATION_FILE');
  const target = parseInfo(readFileSync(installationFile, 'utf8'));
  const storage = createStorage(config);
  const db = new pg.Client({ connectionString: adminUrl });
  db.on('error', () => {});
  await db.connect();
  try {
    const result = await finishRestore({
      db,
      manifestPath: options.manifest!,
      ledgerSourceDir: options['ledger-dir']!,
      ...(options['target-ledger-dir'] ? { ledgerTargetDir: options['target-ledger-dir'] } : {}),
      gatePath: gatePath(),
      reportDir: options['report-dir']!,
      physical: storagePhysical({ polaris: storage.polaris, s3: storage.s3 }),
      ledgerMode: options['ledger-mode'] === 'fresh' ? 'fresh' : 'stale',
      ...(options['accept-ledger-from'] ? { acceptLedgerFrom: options['accept-ledger-from'] } : {}),
      planId: options.plan!,
      targetInstallationId: target.installationId,
      log: line => console.log(line),
    });
    return result.open ? 0 : 1;
  } finally {
    await db.end().catch(() => {});
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'gate-init') {
    const options = flags(args, ['keys', 'plan']);
    if (options.keys !== 'ok' && options.keys !== 'missing') usage();
    writeGate(gatePath(), closedGate(options.keys === 'ok' ? initialPending : missingKeys, options.plan ? { planId: options.plan } : {}));
    show();
    process.exit(0);
  } else if (command === 'gate-resolve') {
    if (args.length === 0) usage();
    writeGate(gatePath(), resolvePending(readGate(gatePath()), args));
    show();
    process.exit(0);
  } else if (command === 'gate-show') {
    process.exit(show());
  } else if (command === 'finish') {
    process.exit(await finish(args));
  } else {
    usage();
  }
} catch (error) {
  // The PostgreSQL driver and the S3 client can repeat the URL or key in the message: only the name and message are printed without the secrets read.
  console.error(`restore falhou: ${error instanceof Error ? redactSecrets(`${error.name}: ${error.message}`, secrets) : 'erro desconhecido'}`);
  process.exit(2);
}
