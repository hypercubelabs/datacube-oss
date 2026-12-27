// Step (c) of the F2 script: backup, forget a memory, restore in isolated project. The memory forgotten after backup cannot resurrect (F2-SEC-09 in Tess new store);
// The backup and the rest are CLI commands conducted by gate.sh/gate.ps1; here are the phases that run in test container.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../f1/support/config.ts';
import { check, runStep } from '../../f1/lite/steps.ts';
import type { StepResult } from '../../f1/lite/steps.ts';
import type { Tools } from '../../f1/support/world.ts';
import { ensure, idem, ok, ref, tokenOf, WS1 } from '../support/world.ts';

interface CState { tenant: string; alvo: string; testemunha: string }
const dir = (): string => join(config().stateDir, 'lite');
const stateFile = (): string => join(dir(), 'c2-state.json');
const load = (): CState => JSON.parse(readFileSync(stateFile(), 'utf8')) as CState;
const remember = (t: Tools, token: string, tenant: string, text: string) =>
  t.api.post('/v1/memories', { token, body: { scope: 'personal', binding: null, text, reason: 'Roteiro lite do portão F2', kind: 'preference', sources: [ref(tenant, 'workspace', WS1, 'current')], explicitRequest: true }, headers: idem('mem-c') });

export { closeStepC, skipStepC } from './close.ts';

export async function seedBackup(t: Tools): Promise<StepResult> {
  return runStep('c-semear', 'Passo (c), fase 1: duas memórias antes do backup', ['F2-SEC-09'], async checks => {
    await check(checks, 'duas memórias pessoais criadas pela API (a que será esquecida e a testemunha)', async () => {
      const w = await ensure(t, 9);
      const ana = tokenOf(t, w, 'ana');
      const alvo = ok(await remember(t, ana, w.tenantA, `Lembrete alvo do roteiro c ${w.round}`), 201, 'target memory');
      const testemunha = ok(await remember(t, ana, w.tenantA, `Lembrete testemunha do roteiro c ${w.round}`), 201, 'witness memory');
      mkdirSync(dir(), { recursive: true });
      const state: CState = { tenant: w.tenantA, alvo: alvo.ref.id, testemunha: testemunha.ref.id };
      writeFileSync(stateFile(), `${JSON.stringify(state, null, 2)}\n`);
    });
  });
}

export async function changeAfterBackup(t: Tools): Promise<StepResult> {
  return runStep('c-depois', 'Passo (c), fase 2: esquecer a memória alvo depois do backup', ['F2-SEC-09'], async checks => {
    const state = load();
    await check(checks, 'a memória alvo é esquecida pela API (tombstone no ledger de exclusão)', async () => {
      const ana = t.token('ana', state.tenant, WS1);
      const got = await t.api.get(`/v1/memories/${state.alvo}`, { token: ana });
      assert.equal(got.status, 200, got.raw);
      const forgot = await t.api.post(`/v1/memories/${state.alvo}/forget`, { token: ana, body: { resources: [got.body.ref], reason: 'user_request' }, headers: { 'if-match': got.headers.etag!, ...idem('forget-c') } });
      assert.equal(forgot.status, 200, forgot.raw);
      assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [state.tenant, state.alvo])).rowCount, 1);
    });
  });
}

export async function verifyRestored(t: Tools): Promise<StepResult> {
  return runStep('c-verificar', 'Passo (c), fase 3: conferir a instalação restaurada', ['F2-SEC-09'], async checks => {
    const state = load();
    const count = async (id: string): Promise<number> => (await t.db.admin.query('SELECT 1 FROM tess.memories WHERE tenant_id = $1 AND memory_id = $2', [state.tenant, id])).rowCount ?? 0;
    await check(checks, 'a memória esquecida depois do backup NÃO voltou (ledger reaplicado antes de abrir o tráfego)', async () => {
      assert.equal(await count(state.alvo), 0, 'Target memory is resurrected');
      assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [state.tenant, state.alvo])).rowCount, 1, 'the tombstone is in the restored ledger');
    });
    await check(checks, 'a memória testemunha continua (o restore não apagou o que não foi esquecido)', async () => assert.equal(await count(state.testemunha), 1));
    await check(checks, 'o tráfego só abriu depois de reconciliar: plano verificado', async () => {
      const plan = (await t.db.admin.query<{ state: string; traffic_allowed: boolean }>('SELECT state, traffic_allowed FROM operacao.restore_plans ORDER BY created_at DESC LIMIT 1')).rows[0];
      assert.deepEqual([plan?.state, plan?.traffic_allowed], ['verified', true]);
    });
  });
}
