// Step (c) of the script: backup, delete one item, change another, restore in isolated project. Back checkpoint, deleted does not return and traffic only
// opens after reconciling. The backup and the restare CLI commands (datacube backup ? restore, DAT-35): the driver is gate.sh/gate.ps1; this file makes
// FASES running in test container, before the backup (sow), after it (change) and inside the restored installation (check). Criteria: F1-SEC-09.
// What is recorded goes to F1_STATE/lite/c-parts.json and the closure joins everything in the result of step `c`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Denied, unwrap } from '../../../platform/catalog/src/index.ts';
import type { LogicalSchema, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import { expectedTableKey, tableIdentifier } from '../../../platform/storage/src/index.ts';
import { config } from '../support/config.ts';
import { scanFirstColumn } from '../support/storage.ts';
import { Tools, WS1, identityOf, principalOf, salesSchema } from '../support/world.ts';
import type { DatasetKey } from '../support/storage.ts';
import { check, record, runStep, skippedStep } from './steps.ts';
import type { Check, StepResult } from './steps.ts';

interface CState {
  tenant: string;
  ids: { alvo: string; alterado: string; testemunha: string; marcador?: string };
  rows: Record<string, string[]>;
  files: Record<string, string[]>;
}

const stateFile = (): string => join(config().stateDir, 'lite', 'c-state.json');
const partsFile = (): string => join(config().stateDir, 'lite', 'c-parts.json');
const load = (): CState => JSON.parse(readFileSync(stateFile(), 'utf8')) as CState;
const save = (state: CState): void => {
  mkdirSync(join(config().stateDir, 'lite'), { recursive: true });
  writeFileSync(stateFile(), `${JSON.stringify(state, null, 2)}\n`);
};

/** Adds conferences from a phase (or CLI) to what the `c` step will add at the end. */
export function addParts(phase: string, checks: Check[]): void {
  mkdirSync(join(config().stateDir, 'lite'), { recursive: true });
  const all = existsSync(partsFile()) ? (JSON.parse(readFileSync(partsFile(), 'utf8')) as Check[]) : [];
  writeFileSync(partsFile(), `${JSON.stringify([...all, ...checks.map(item => ({ ...item, name: `${phase}: ${item.name}` }))], null, 2)}\n`);
}

const rowsFor = (prefix: string, count: number): TypedValue[][] => Array.from({ length: count }, (_, index) => [{ type: 'string', value: `${prefix}-${index + 1}` }, { type: 'integer', value: String(index + 1) }, { type: 'integer', value: '0' }]);
const names = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`).sort();
const key = (state: CState, id: string): DatasetKey => ({ tenantId: state.tenant, workspaceId: WS1, id });

async function filesOf(t: Tools, dataset: DatasetKey): Promise<string[]> {
  const keys: string[] = [];
  for await (const object of t.storage!.s3.listObjects(`${expectedTableKey(dataset)}/`)) keys.push(object.key);
  return keys;
}

/** Phase 1, before backup: three datasets with real snapshots (which will be deleted, which will be changed and the witness). */
export async function seedBackup(t: Tools): Promise<StepResult> {
  return runStep('c-semear', 'Passo (c), fase 1: preparar os dados antes do backup', ['F1-SEC-09'], async checks => {
    await check(checks, 'três datasets com snapshots reais no Polaris e no SeaweedFS', async () => {
      const mine = await t.mini('c');
      const state: CState = { tenant: mine.tenant, ids: { alvo: '', alterado: '', testemunha: '' }, rows: {}, files: {} };
      for (const [name, count] of [['alvo', 2], ['alterado', 3], ['testemunha', 1]] as const) {
        const id = await t.dataset(mine.tenant, WS1, `Roteiro c ${name} ${t.cfg.round}`);
        await t.publish({ tenantId: mine.tenant, workspaceId: WS1, id }, 's1', null, rowsFor(name, count));
        state.ids[name] = id;
        state.rows[name] = names(name, count);
        state.files[name] = await filesOf(t, key(state, id));
        assert.ok(state.files[name]!.length > 0, `${name}: SeaweedFS has table files`);
        assert.deepEqual(await scanFirstColumn(key(state, id), salesSchema as LogicalSchema), state.rows[name], `${name}: Polaris returns what was posted`);
      }
      save(state);
    });
  });
}

/** Phase 2, after backup: a new dataset, deletion of one item and changing another (which the rest needs to undo, keep deleted and redo). */
export async function changeAfterBackup(t: Tools): Promise<StepResult> {
  return runStep('c-depois', 'Passo (c), fase 2: depois do backup (um dataset novo, um excluído e um alterado)', ['F1-SEC-09'], async checks => {
    const state = load();
    await check(checks, 'um dataset novo é publicado depois do backup (o marcador que o restore tem de fazer sumir)', async () => {
      const id = await t.dataset(state.tenant, WS1, `Roteiro c marcador ${t.cfg.round}`);
      await t.publish(key(state, id), 's1', null, rowsFor('marcador', 1));
      state.ids.marcador = id;
      state.files.marcador = await filesOf(t, key(state, id));
      assert.ok(state.files.marcador!.length > 0);
    });
    await check(checks, 'um item é excluído depois do backup (entra no ledger de exclusão)', async () => {
      const admin = identityOf(principalOf(state.tenant, WS1, 'admin', 'human', ['admins']));
      await t.db.app.withTenant(state.tenant, async session => unwrap(await t.catalog.tombstoneAsset(session, admin, state.ids.alvo, 'user_request', { requestId: 'lite-c' })));
      const ledger = await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [state.tenant, state.ids.alvo]);
      assert.equal(ledger.rowCount, 1, 'exclusion is in ledger');
    });
    await check(checks, 'outro item é alterado depois do backup (snapshot 2 com uma linha a mais)', async () => {
      await t.publish(key(state, state.ids.alterado), 's2', 's1', rowsFor('alterado', 4).slice(3));
      assert.deepEqual(await scanFirstColumn(key(state, state.ids.alterado), salesSchema as LogicalSchema), names('alterado', 4));
    });
    save(state);
  });
}

const head = async (t: Tools, state: CState, id: string): Promise<string | null> => (await t.db.admin.query<{ snapshot_id: string }>('SELECT snapshot_id FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 ORDER BY version_no DESC LIMIT 1', [state.tenant, WS1, id])).rows[0]?.snapshot_id ?? null;

/** Phase 3, DENTRO of the restored installation (secrets, network and storage of it): checks what came back and what did not return. */
export async function verifyRestored(t: Tools): Promise<StepResult> {
  return runStep('c-verificar', 'Passo (c), fase 3: conferir a instalação restaurada', ['F1-SEC-09'], async checks => {
    const state = load();
    const admin = identityOf(principalOf(state.tenant, WS1, 'admin', 'human', ['admins']));

    await check(checks, 'o checkpoint voltou: o item alterado depois do backup está como no backup (catálogo e Polaris)', async () => {
      assert.equal(await head(t, state, state.ids.alterado), 's1', 'logical catalog in backup snapshot');
      assert.deepEqual(await scanFirstColumn(key(state, state.ids.alterado), salesSchema as LogicalSchema), state.rows.alterado, 'physical backup lines');
    });
    await check(checks, 'o item que não mudou continua igual', async () => {
      assert.equal(await head(t, state, state.ids.testemunha), 's1');
      assert.deepEqual(await scanFirstColumn(key(state, state.ids.testemunha), salesSchema as LogicalSchema), state.rows.testemunha);
    });
    await check(checks, 'o dataset criado depois do backup sumiu (catálogo, Polaris e SeaweedFS)', async () => {
      const id = state.ids.marcador!;
      assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.assets WHERE tenant_id = $1 AND asset_id = $2', [state.tenant, id])).rowCount, 0, 'no active');
      assert.equal(await head(t, state, id), null, 'no logical snapshot');
      assert.equal(await t.storage!.polaris.loadTable(tableIdentifier(key(state, id))), null, 'no table in Polaris');
      assert.deepEqual(await filesOf(t, key(state, id)), [], 'no files in SeaweedFS');
    });
    await check(checks, 'o item excluído depois do backup NÃO voltou: ledger reaplicado, fora da busca e do catálogo, físico apagado', async () => {
      const id = state.ids.alvo;
      assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [state.tenant, id])).rowCount, 1, 'deletion is in the restored ledger');
      assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.assets WHERE tenant_id = $1 AND asset_id = $2 AND deleted_at IS NOT NULL', [state.tenant, id])).rowCount, 1, 'the asset is deleted');
      assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2', [state.tenant, id])).rowCount, 0, 'out of search index');
      const reply = await t.db.app.withTenant(state.tenant, session => t.catalog.getAsset(session, admin, id, { requestId: 'lite-c-verifica' }));
      assert.ok(reply instanceof Denied, 'The catalog replies "does not exist"');
      assert.equal(await t.storage!.polaris.loadTable(tableIdentifier(key(state, id))), null, 'table exited Polaris');
      assert.deepEqual(await filesOf(t, key(state, id)), [], 'no table file in SeaweedFS');
    });
    await check(checks, 'o tráfego só abriu depois de reconciliar: o plano de restauração está verificado e com o tráfego liberado', async () => {
      const plan = (await t.db.admin.query<{ state: string; traffic_allowed: boolean }>('SELECT state, traffic_allowed FROM operacao.restore_plans ORDER BY created_at DESC LIMIT 1')).rows[0];
      assert.ok(plan, 'the restored installation has the restoration plan');
      assert.deepEqual([plan.state, plan.traffic_allowed], ['verified', true], 'Plan status and traffic');
      assert.equal((await t.api.get('/readyz')).status, 200, 'restored API meets');
    });
  });
}

/** Registers in step `c` the result of a CLI command (backup or restor). */
export function cliFact(name: string, ok: boolean, detail?: string): void {
  addParts('CLI', [{ name, ok, ...(detail ? { detail } : {}) }]);
  console.log(ok ? `  ok      ${name}` : `  FALHOU  ${name}${detail ? `\n          ${detail}` : ''}`);
}

/** It brings together the phases and facts of CLI in the final result of step `c`. */
export function closeStepC(): StepResult {
  const phases = ['c-semear', 'c-depois', 'c-verificar'].map(name => {
    const file = join(config().stateDir, 'lite', `${name}.json`);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StepResult) : null;
  });
  const cli = existsSync(partsFile()) ? (JSON.parse(readFileSync(partsFile(), 'utf8')) as Check[]).filter(item => item.name.startsWith('CLI: ')) : [];
  const checks: Check[] = [...cli, ...phases.flatMap(phase => phase?.checks ?? [])];
  const missing = phases.filter(phase => phase === null).length;
  if (missing > 0) checks.push({ name: 'todas as fases do passo rodaram', ok: false, detail: `${missing} fase(s) não rodaram` });
  const failed = checks.filter(item => !item.ok).length;
  const result: StepResult = {
    step: 'c', title: 'Passo (c): backup, excluir, alterar e restaurar em projeto isolado', criteria: ['F1-SEC-09'], status: failed > 0 ? 'failed' : 'passed', checks,
    seconds: Math.round(phases.reduce((sum, phase) => sum + (phase?.seconds ?? 0), 0) * 10) / 10,
  };
  record(result);
  console.log(failed > 0 ? `\nPasso (c): NÃO PASSOU (${failed} conferência(s) falharam).` : `\nPasso (c): PASSOU (${checks.length} conferências).`);
  return result;
}

export const skipStepC = (reason: string): StepResult => skippedStep('c', 'Passo (c): backup, excluir, alterar e restaurar em projeto isolado', ['F1-SEC-09'], reason);
