// Entry point for `datacube gate f2 --lite` (about 20 minutes) and F2 setup and cleanup. Runs in the test container.
//   prepare and seed reuse F1 test keys, tenants A and B and their users. The steps build the F2 fixtures through real routes.
//   a runs the late orders workflow through ingestion, SQL, a pipeline, the ontology, the app, Tess, approval and memory.
//   b checks which objects, app queue entries and Tess results are visible to ana, bob and tenant B.
//   c-semear, c-depois, c-verificar, c-fato, c-fechar and c-pular coordinate backup, deletion and isolated restore.
//   cleanup removes the test fixtures.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../f1/support/config.ts';
import { cleanup, seed, Tools } from '../../f1/support/world.ts';
import { prepare } from '../../f1/lite/prepare.ts';
import { cliFact } from '../../f1/lite/step-c.ts';
import type { StepResult } from '../../f1/lite/steps.ts';
import { cleanupF2 } from './cleanup.ts';
import { stepA, stepB } from './steps-ab.ts';
import { changeAfterBackup, closeStepC, seedBackup, skipStepC, verifyRestored } from './step-c.ts';

const [command = '', ...args] = process.argv.slice(2);
const done = (result: StepResult): never => process.exit(result.status === 'failed' ? 1 : 0);

async function withTools<T>(body: (t: Tools) => Promise<T>, options: { lenient?: boolean } = {}): Promise<T> {
  const t = Tools.open(options);
  try { return await body(t); } finally { await t.close(); }
}

try {
  switch (command) {
    case 'prepare': prepare(); rmSync(join(config().stateDir, 'f2-world.json'), { force: true }); break;
    case 'seed': {
      const fixture = await withTools(t => seed(t));
      console.log(`Sown base world: tenants ${fixture.tenantA} and ${fixture.tenantB}. The flow of F2 is born in the steps, by the actual routes.`);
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
      const report = await withTools(async t => ({ extra: await cleanupF2(t), base: await cleanup(t) }), { lenient: true });
      console.log(report.base.tenants.length === 0 && report.extra === 0
        ? 'Nada a apagar: o portão não deixou dados de teste.'
        : `Dados de teste apagados: ${report.base.tenants.length} tenant(s), ${report.base.rows + report.extra} linha(s) do banco, ${report.base.tables} tabela(s) do Polaris e ${report.base.objects} arquivo(s) do SeaweedFS.`);
      if (report.base.leftovers.length > 0) {
        console.error(`WARNING: ${report.base.leftovers.length} tabela(s) test remain in Polaris without dataset in the catalogue: ${report.base.leftovers.join(', ')}`);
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
