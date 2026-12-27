// Helpers of the steps of the `datacube gate f1 --lite` script: each conference prints a single line in Portuguese and the step records a JSON
// (F1_STATE/lite/<pass>.json) that the gate report combines with the result of the suite.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../support/config.ts';

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export type StepStatus = 'passed' | 'failed' | 'skipped';

export interface StepResult {
  step: string;
  title: string;
  /** SEC criteria that step helps prove. */
  criteria: string[];
  status: StepStatus;
  checks: Check[];
  seconds: number;
  /** That's why, when the step was skipped. */
  reason?: string;
}

const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 400);

/** Runs a conference: ok or FALHOU with the motive. Never throws (step continues and shows everything that has failed). */
export async function check(checks: Check[], name: string, body: () => Promise<void>): Promise<boolean> {
  try {
    await body();
    checks.push({ name, ok: true });
    console.log(`  ok      ${name}`);
    return true;
  } catch (error) {
    const detail = firstLine(error);
    checks.push({ name, ok: false, detail });
    console.log(`  FALHOU  ${name}`);
    console.log(`          ${detail}`);
    return false;
  }
}

export async function runStep(step: string, title: string, criteria: string[], body: (checks: Check[]) => Promise<void>): Promise<StepResult> {
  const started = Date.now();
  const checks: Check[] = [];
  console.log(`\n${title}`);
  let crashed: string | null = null;
  try {
    await body(checks);
  } catch (error) {
    crashed = firstLine(error);
    console.log(`FALHOU step stopped before the end`);
    console.log(`          ${crashed}`);
    checks.push({ name: 'o passo foi até o fim', ok: false, detail: crashed });
  }
  const failed = checks.filter(item => !item.ok).length;
  const result: StepResult = { step, title, criteria, status: failed > 0 ? 'failed' : 'passed', checks, seconds: Math.round((Date.now() - started) / 100) / 10 };
  console.log(failed > 0 ? `Resultado: NÃO PASSOU (${failed} conferência(s) falharam).` : `Resultado: PASSOU (${checks.length} conferências).`);
  record(result);
  return result;
}

export function skippedStep(step: string, title: string, criteria: string[], reason: string): StepResult {
  const result: StepResult = { step, title, criteria, status: 'skipped', checks: [], seconds: 0, reason };
  console.log(`\n${title}\n  pulado: ${reason}`);
  record(result);
  return result;
}

export function record(result: StepResult): void {
  const dir = join(config().stateDir, 'lite');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${result.step}.json`), `${JSON.stringify(result, null, 2)}\n`);
}
