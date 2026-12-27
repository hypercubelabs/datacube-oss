// Step closure (c) of the F2 script: joins the phases and facts of the CLI (recorded by `cliFact` of F1) in the result of the `c` step.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../f1/support/config.ts';
import { record, skippedStep } from '../../f1/lite/steps.ts';
import type { Check, StepResult } from '../../f1/lite/steps.ts';

const parts = (): string => join(config().stateDir, 'lite', 'c-parts.json');
const title = 'Passo (c): backup, esquecer memória e restaurar em projeto isolado';

export function closeStepC(): StepResult {
  const phases = ['c-semear', 'c-depois', 'c-verificar'].map(name => {
    const file = join(config().stateDir, 'lite', `${name}.json`);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StepResult) : null;
  });
  const cli = existsSync(parts()) ? (JSON.parse(readFileSync(parts(), 'utf8')) as Check[]).filter(item => item.name.startsWith('CLI: ')) : [];
  const checks: Check[] = [...cli, ...phases.flatMap(phase => phase?.checks ?? [])];
  const missing = phases.filter(phase => phase === null).length;
  if (missing > 0) checks.push({ name: 'todas as fases do passo rodaram', ok: false, detail: `${missing} fase(s) não rodaram` });
  const failed = checks.filter(item => !item.ok).length;
  const result: StepResult = { step: 'c', title, criteria: ['F2-SEC-09'], status: failed > 0 ? 'failed' : 'passed', checks, seconds: Math.round(phases.reduce((sum, phase) => sum + (phase?.seconds ?? 0), 0) * 10) / 10 };
  record(result);
  console.log(failed > 0 ? `\nPasso (c): NÃO PASSOU (${failed} conferência(s) falharam).` : `\nPasso (c): PASSOU (${checks.length} conferências).`);
  return result;
}

export const skipStepC = (reason: string): StepResult => skippedStep('c', title, ['F2-SEC-09'], reason);
