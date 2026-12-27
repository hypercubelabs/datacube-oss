// Complete the restore inside the restored installation (DAT-35, A07). Check the database against the manifest,
// verify and reapply the exported deletion ledger, reconcile physical storage with the logical catalog, then open traffic.
// Each step updates operacao.restore_plans and the gate file read by the API. Any failure leaves the gate closed
// with an explanation and makes the CLI exit with a nonzero status. Keep both the ledger and the backup intact.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { ledgerFile, ledgerMetaFile, LedgerError, parseLedger, parseLedgerMeta, verifyLedger } from './ledger.ts';
import type { ParsedLedger } from './ledger.ts';
import { manifestDigest, parseManifest } from './manifest.ts';
import type { BackupManifest } from './manifest.ts';
import { closedGate, openGate, writeGate } from './gate.ts';
import type { GatePending } from './gate.ts';
import { reconcile } from './reconcile.ts';
import type { PhysicalStore, ReconcileReport } from './reconcile.ts';
import { auditReverted, auditRestore, deletedDatasets, knownTenants, liveDatasets, reapplyLedger, saveBackup, savePlan, snapshotSummary } from './restore.ts';
import type { PlanWrite, ReapplyResult } from './restore.ts';
import { reapplyAccess, workspacesWithoutAdmin } from './access.ts';
import type { AccessResult } from './access.ts';

export const reportFile = 'reconciliation-report.json';

export interface FinishOptions {
  /** Admin connection (migration role) to the `datacube` database of the restored installation. */
  db: pg.Client;
  manifestPath: string;
  /** Read-only directory on the source volume containing the exported ledger.ndjson. */
  ledgerSourceDir: string;
  /** Volume folder of the restored installation ledger: if informed, it receives a copy verified at the end (the ledger remains alive there). */
  ledgerTargetDir?: string;
  gatePath: string;
  reportDir: string;
  physical: PhysicalStore;
  /**
   * Fresh: CLI just exported the ledger from the source installation on this restore, so nothing deleted there was left out.
   * 'stole' (default): it is the last export that existed (volume or file): deletions made after it are not in it and the item would return.
   */
  ledgerMode?: 'fresh' | 'stale';
  /** With ledger 'stale', the restore is only following if the operator accepted ESSA date (to which CLI showed; 'unknown' if the ledger has no date). */
  acceptLedgerFrom?: string;
  planId: string;
  targetInstallationId: string;
  log?: (line: string) => void;
  now?: () => Date;
}

export interface FinishResult {
  open: boolean;
  pending: GatePending[];
  report: ReconcileReport | null;
  reapply: ReapplyResult | null;
  /** Access withdrawn because it was no longer valid at source; null if the restore stopped before or the ledger is from before that export. */
  access: AccessResult | null;
}

const errorText = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : 'erro desconhecido');
const pendingOf = (field: string, reason: GatePending['reason'], message: string): GatePending => ({ field, reason, message });

function atomicCopy(source: string, targetDir: string, name: string): void {
  mkdirSync(targetDir, { recursive: true });
  const temporary = join(targetDir, `${name}.tmp`);
  copyFileSync(source, temporary);
  renameSync(temporary, join(targetDir, name));
}

/** Runs the final step. Never launch because of expected failure (ledger missing, divergence): returns the gate closed with motive. */
export async function finishRestore(options: FinishOptions): Promise<FinishResult> {
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => new Date());
  const { db, planId } = options;
  const manifestText = readFileSync(options.manifestPath, 'utf8');
  const manifest: BackupManifest = parseManifest(manifestText);
  const tenants = await knownTenants(db);
  let plan: PlanWrite = {
    planId,
    backupId: manifest.backupId,
    targetInstallationId: options.targetInstallationId,
    state: 'approved',
    ledger: { checkpoint: manifest.ledger.checkpoint, sha256: manifest.ledger.sha256 },
    reapplied: false,
    report: null,
    trafficAllowed: false,
    pending: [pendingOf('database', 'required', 'conferir o banco restaurado'), pendingOf('deletionLedger', 'required', 'reaplicar o ledger de exclusão'), pendingOf('reconciliation', 'required', 'reconciliar o catálogo lógico com o físico')],
  };
  const close = async (pending: GatePending[], state: PlanWrite['state'], extra: Partial<PlanWrite> = {}): Promise<FinishResult> => {
    plan = { ...plan, ...extra, state, trafficAllowed: false, pending };
    await savePlan(db, tenants, plan);
    writeGate(options.gatePath, closedGate(pending, { planId, now: now() }));
    for (const item of pending) log(`restore: tráfego FECHADO (${item.field}): ${item.message}`);
    return { open: false, pending, report: null, reapply: null, access: null };
  };

  await saveBackup(db, tenants, manifest, manifestDigest(manifestText), JSON.parse(manifestText));
  await savePlan(db, tenants, plan);
  plan = { ...plan, state: 'restoring' };
  await savePlan(db, tenants, plan);

  // 1. Has PostgreSQL returned whole? The summary of logical snapshots needs to be the one of the backup moment.
  const summary = await snapshotSummary(db);
  if (summary.count !== manifest.snapshots.count || summary.digest !== manifest.snapshots.digest) {
    return close([pendingOf('database', 'invalid', `o banco restaurado tem ${summary.count} dataset(s) com resumo ${summary.digest}; o manifesto do backup diz ${manifest.snapshots.count} com ${manifest.snapshots.digest}`)], 'failed');
  }
  log(`restore: banco conferido contra o manifesto (${summary.count} dataset(s) com snapshot)`);

  // 2. Does the exported deletion ledger (volume outside of backup) serve this backup?
  const ledgerPath = join(options.ledgerSourceDir, ledgerFile);
  let ledger: ParsedLedger;
  try {
    ledger = verifyLedger(existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8') : null, manifest.ledger);
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    return close([pendingOf('deletionLedger', error.detail.reason, error.message)], 'failed');
  }
  const newer = ledger.entries.filter(entry => entry.checkpoint > manifest.ledger.checkpoint).length;
  log(`restore: ledger de exclusão verificado: ${ledger.entries.length} exclusão(ões) até o checkpoint ${ledger.checkpoint} (${newer} posterior(es) ao backup)`);

  // 2b. The ledger is in DIA? It is only if the CLI exported it from the source facility now. Otherwise it is the last export that was there, and what was
  // excluded after it is not in it: the restore is closed until the operator accepts in writing the date of such export.
  const meta = parseLedgerMeta(existsSync(join(options.ledgerSourceDir, ledgerMetaFile)) ? readFileSync(join(options.ledgerSourceDir, ledgerMetaFile), 'utf8') : null);
  // Trust the export date only if .meta.json matches this ledger's entry count and checkpoint. Replacing either file can invalidate the date.
  const metaMatches = meta !== null && meta.entries === ledger.entries.length && meta.checkpoint === ledger.checkpoint;
  if (meta !== null && !metaMatches) log('restore: ATENÇÃO: ledger.meta.json não confere com ledger.ndjson (entradas ou checkpoint): a data dele não é confiável e vale como "desconhecida"');
  const exportedAt = metaMatches ? meta.exportedAt : 'desconhecida';
  const mode = options.ledgerMode ?? 'stale';
  // The plan guards the used ledger, the date of export and the mode (in day or accepted by the operator), including when the rest of the leftover closes immediately after.
  plan = { ...plan, ledger: { checkpoint: ledger.checkpoint, sha256: ledger.sha256, exportedAt, mode } };
  if (mode === 'fresh') {
    log(`restore: ledger exportado agora da instalação de origem (${exportedAt}): nada excluído lá ficou de fora`);
  } else if (options.acceptLedgerFrom === undefined) {
    return close([pendingOf('deletionLedger', 'expired', `o ledger de exclusão é o da exportação de ${exportedAt} e não foi exportado agora da instalação de origem: o que foi excluído depois dessa data não está nele e VOLTARIA. Para aceitar mesmo assim, rode o restore com --accept-ledger-from ${exportedAt}`)], 'failed');
  } else if (options.acceptLedgerFrom !== exportedAt) {
    return close([pendingOf('deletionLedger', 'conflict', `a data aceita (${options.acceptLedgerFrom}) não é a da exportação deste ledger (${exportedAt}): confira a data e rode de novo com --accept-ledger-from ${exportedAt}`)], 'failed');
  } else {
    log(`restore: ATENÇÃO: ledger de exclusão aceito pelo operador, exportado em ${exportedAt}; o que foi excluído depois dessa data NÃO está nele`);
  }

  // 2c. The access that was worth in origin travels with the date. Exported now, it has to be there: without it, who left or lost permission after backup would return.
  // In an old ledger that the operator has already accepted in writing, the lack of it is warned (export from before this function).
  const sourceAccess = metaMatches ? meta.access : null;
  if (sourceAccess === null && mode === 'fresh') {
    return close([pendingOf('deletionLedger', 'invalid', 'o ledger exportado agora veio sem o estado do acesso da instalação de origem: quem perdeu acesso depois do backup VOLTARIA. Atualize a instalação de origem e rode o restore de novo')], 'failed');
  }

  // 3. Reapply.
  let reapply: ReapplyResult;
  try {
    reapply = await reapplyLedger(db, ledger.entries);
  } catch (error) {
    // Any failure in the reapplication (difference history, database error) leaves the traffic closed by saying which: the transaction has been undone.
    if (error instanceof LedgerError) return close([pendingOf('deletionLedger', error.detail.reason, error.message)], 'failed');
    return close([pendingOf('deletionLedger', 'invalid', `falha ao reaplicar o ledger de exclusão (nada foi gravado): ${errorText(error)}`)], 'failed');
  }
  log(`restore: ledger reaplicado: ${reapply.inserted} entrada(s) gravada(s), ${reapply.tombstoned} ativo(s) marcado(s), ${reapply.searchRemoved} item(ns) fora da busca, ${reapply.resultsRemoved} resultado(s) apagado(s), ${reapply.eventsSuppressed} evento(s) pendente(s) suprimido(s), ${reapply.objectsTombstoned} objeto(s) da ontologia removido(s)`);

  // 3b. Withdraws the access that was no longer valid at source.
  let access: AccessResult | null = null;
  if (sourceAccess === null) {
    log('restore: ATENÇÃO: este ledger não traz o estado do acesso (exportação antiga): pessoas removidas, tokens revogados e permissões tiradas depois do backup VOLTARAM. Revise usuários, tokens e permissões antes de liberar o uso');
  } else {
    try {
      access = await reapplyAccess(db, sourceAccess);
    } catch (error) {
      return close([pendingOf('deletionLedger', 'invalid', `falha ao retirar o acesso que não valia mais na origem (nada foi gravado): ${errorText(error)}`)], 'failed');
    }
    const removed = Object.entries(access).filter(([name, rows]) => name !== 'sessions' && rows > 0).map(([name, rows]) => `${name} ${rows}`);
    log(`restore: acesso conferido com a origem: ${removed.length === 0 ? 'nada a retirar' : `retirado ou limitado (${removed.join(', ')})`}; ${access.sessions} sessão(ões) encerrada(s), todos entram de novo`);
    for (const workspace of await workspacesWithoutAdmin(db)) log(`restore: ATENÇÃO: o workspace ${workspace} ficou sem administrador: quem administra hoje entrou depois do backup. Restaure um backup mais novo, em que essa pessoa já exista`);
  }
  plan = { ...plan, state: 'reconciling', reapplied: true, pending: [pendingOf('reconciliation', 'required', 'reconciliar o catálogo lógico com o físico')] };
  await savePlan(db, tenants, plan);
  writeGate(options.gatePath, closedGate(plan.pending, { planId, now: now() }));

  // 4. Reconciliate logic with the physical (and erase from the physical what has been excluded).
  let report: ReconcileReport;
  try {
    report = await reconcile({ live: await liveDatasets(db), deleted: await deletedDatasets(db), physical: options.physical, now });
  } catch (error) {
    // Storage did not respond (Polaris or SeaweedFS out, wrong credential): the ledger is already reapplied, but traffic does not open.
    const closed = await close([pendingOf('reconciliation', 'invalid', `falha ao consultar o armazenamento: ${errorText(error)}`)], 'failed', { reapplied: true });
    return { ...closed, reapply, access };
  }
  // What reconciliation has broken in the physical (orphan commit: the pointer was a snapshot ahead of the logician) is on the track even if the plan still closes.
  if (report.reverted.length > 0) await auditReverted(db, planId, report.reverted);
  mkdirSync(options.reportDir, { recursive: true });
  const reportText = `${JSON.stringify(report, null, 2)}\n`;
  const reportPath = join(options.reportDir, reportFile);
  writeFileSync(reportPath, reportText);
  const reportRef = { id: `rr-${planId}`.slice(0, 128), digest: manifestDigest(reportText), blocking: report.blocking, findings: report.findings.length };
  log(`restore: reconciliação: ${report.consistent} de ${report.checked} dataset(s) coerentes, ${report.purged.length} excluído(s) apagado(s) do armazenamento, ${report.reverted.length} commit(s) órfão(s) desfeito(s), ${report.findings.filter(f => f.severity === 'info').length} aviso(s), ${report.blocking} divergência(s) bloqueante(s); relatório em ${reportPath}`);
  for (const finding of report.findings) log(`restore:   ${finding.severity === 'blocking' ? 'BLOQUEANTE' : 'aviso'}: ${finding.detail}`);
  if (report.blocking > 0) {
    const closed = await close([pendingOf('reconciliation', 'conflict', `${report.blocking} divergência(s) entre o catálogo lógico e o armazenamento; veja ${reportPath}`)], 'failed', { reapplied: true, report: reportRef });
    return { ...closed, report, reapply, access };
  }

  // 5. All right: the ledger also lives in the new installation, the plan closes and traffic opens.
  if (options.ledgerTargetDir) {
    atomicCopy(ledgerPath, options.ledgerTargetDir, ledgerFile);
    parseLedger(readFileSync(join(options.ledgerTargetDir, ledgerFile), 'utf8'));
  }
  await auditRestore(db, planId, { backup: manifest.backupId, ledger: { checkpoint: ledger.checkpoint, sha256: ledger.sha256, exportedAt, mode, ...(mode === 'stale' ? { acceptedBy: 'operator' } : {}) }, report: reportRef.digest, reapply, access });
  plan = { ...plan, state: 'verified', reapplied: true, report: reportRef, trafficAllowed: true, pending: [] };
  await savePlan(db, tenants, plan);
  writeGate(options.gatePath, openGate({ planId, now: now() }));
  log('restore: tráfego ABERTO');
  return { open: true, pending: [], report, reapply, access };
}
