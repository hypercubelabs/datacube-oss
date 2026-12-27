// Entry point for `datacube gate f1 --lite` and F1 setup and cleanup. Runs in the test container, so the host needs no Node installation.
//   prepare generates test keys for this run.
//   seed creates tenants A and B, users, policies and datasets with real snapshots.
//   a and b run the corresponding checks.
//   c-semear, c-depois and c-verificar coordinate the backup and restore checks with the CLI.
//   c-fato <name> <ok|falhou> [details] records a CLI result. c-fechar finishes step C and c-pular skips it.
//   cleanup removes everything created during this run.
// Exit codes are 0 for success or skip, 1 for a failed check and 2 for an infrastructure error.
import { config } from '../support/config.ts';
import { cleanup, seed, Tools } from '../support/world.ts';
import { prepare } from './prepare.ts';
import { stepA } from './step-a.ts';
import { stepB } from './step-b.ts';
import { changeAfterBackup, cliFact, closeStepC, seedBackup, skipStepC, verifyRestored } from './step-c.ts';
import type { StepResult } from './steps.ts';

const [command = '', ...args] = process.argv.slice(2);

const done = (result: StepResult): never => process.exit(result.status === 'failed' ? 1 : 0);

async function withTools<T>(body: (t: Tools) => Promise<T>, options: { lenient?: boolean } = {}): Promise<T> {
  const t = Tools.open(options);
  try {
    return await body(t);
  } finally {
    await t.close();
  }
}

try {
  switch (command) {
    case 'prepare': prepare(); break;
    case 'seed': {
      const fixture = await withTools(t => seed(t));
      console.log(`Sown test world: tenants ${fixture.tenantA} and ${fixture.tenantB}, ${fixture.datasets.length} datasets with real snapshots.`);
      break;
    }
    case 'a': done(await withTools(stepA)); break;
    case 'b': done(await withTools(stepB)); break;
    case 'c-semear': done(await withTools(seedBackup)); break;
    case 'c-depois': done(await withTools(changeAfterBackup)); break;
    case 'c-verificar': done(await withTools(verifyRestored)); break;
    case 'c-fato': {
      const [name = '', outcome = '', ...detail] = args;
      cliFact(name, outcome === 'ok', detail.join(' ') || undefined);
      break;
    }
    case 'c-fechar': done(closeStepC()); break;
    case 'c-pular': done(skipStepC(args.join(' ') || 'sem motivo informado')); break;
    case 'cleanup': {
      const report = await withTools(t => cleanup(t), { lenient: true });
      console.log(report.tenants.length === 0
        ? 'Nada a apagar: o portão não deixou dados de teste.'
        : `Dados de teste apagados: ${report.tenants.length} tenant(s), ${report.rows} linha(s) do banco, ${report.tables} tabela(s) do Polaris e ${report.objects} arquivo(s) do SeaweedFS.`);
      if (report.leftovers.length > 0) {
        console.error(`WARNING: ${report.leftovers.length} tabela(s) test remain in Polaris without dataset in the catalog (the next restor would point them as divergence): ${report.leftovers.join(', ')}`);
        process.exit(1);
      }
      break;
    }
    default:
      console.error(`Unknown command: ${command || '(vazio)'} (${config().round} round)`);
      process.exit(2);
  }
} catch (error) {
  console.error(`infrastructure error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
