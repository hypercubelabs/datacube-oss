// The receipt (IngestionReceipt) as QUEM READ can see it. The saved report already has the sample written in writing (only declared columns, sensitive masked);
// here comes the target dataset reading policy: column that the person does not read disappears from the sample and motives, line that the line filter hides or
// appears (and without proving that it appears, does not appear: closed failure), And those with line filters don't get counts, which would reveal the hidden lines.
import { assertValid } from '@datacube/contracts-ts';
import type { IngestionReceipt, PolicyDecision, ResourceRef, RowFilter } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { quarantineMessages } from './model.ts';
import type { ConnectorRow, FullFileParams, ImportRow, ImportState, QuarantineCode, StoredReport } from './model.ts';

/** Destination dataset read permissions. A null allowed field means the reader cannot access the dataset. */
export interface ReaderView {
  allowed: ReadonlySet<string> | null;
  rowFilter: RowFilter | null;
}

export const noReadAccess: ReaderView = { allowed: null, rowFilter: null };

export const viewOf = (decision: PolicyDecision, rowFilter: RowFilter | null): ReaderView => ({ allowed: new Set(decision.allowedColumns), rowFilter });

const hiddenColumn = '(coluna oculta)';

/** Public sending state: `ready` (validated, waiting for the time to publish) is `publishing` for the person. */
export const publicState = (state: ImportState): IngestionReceipt['state'] => (state === 'ready' ? 'publishing' : state);

/**
 * * Does the quarantine line pass through the line filter of who reads? Only for PROVAR: the filter column is text, is in the sample and is not sensitive
 * (masked value says nothing). Any doubt hides the line.
 */
export function rowVisible(filter: RowFilter, sample: Record<string, string | null>, config: FullFileParams): boolean {
  const rule = config.columns.find(candidate => candidate.column.name === filter.column);
  if (!rule || rule.sensitive === true || rule.column.type !== 'string') return false;
  const value = sample[filter.column];
  if (value === undefined || value === null) return false;
  const listed = filter.values.some(entry => entry.type === 'string' && entry.value === value);
  return filter.operator === 'in' ? listed : !listed;
}

function noteOf(row: ImportRow, state: IngestionReceipt['state'], rows: IngestionReceipt['rows'], hiddenCounts: boolean): string {
  const accepted = rows.accepted ?? 0;
  const quarantined = rows.quarantined ?? 0;
  const q = quarantined > 0 ? `; ${quarantined} foram para a quarentena` : '';
  switch (state) {
    case 'validating': return 'Validando o arquivo; nada foi publicado ainda.';
    case 'drift_pending': return 'O schema do arquivo difere do publicado. Nada foi publicado: escolha entre evoluir o schema, criar uma nova versão ou descartar.';
    case 'publishing': return hiddenCounts ? 'Arquivo validado; publicando.' : `Arquivo validado (${accepted} linhas válidas${q}); publicando.`;
    case 'published':
      if (hiddenCounts) return 'Publicado. A contagem de linhas fica oculta pela política.';
      if (row.decision === 'evolve') return `Schema evoluído para ${row.schema_version ?? ''} (coluna nova anulável). ${accepted} linhas publicadas${q}.`.replace(' .', '.');
      if (row.decision === 'new_version') return `Nova versão do schema ${row.schema_version ?? ''}, em um novo conjunto de dados. ${accepted} linhas publicadas${q}; o anterior continua consultável.`;
      return quarantined > 0 ? `${accepted} linhas publicadas${q}.` : `${accepted} linhas publicadas.`;
    case 'duplicate': return `Arquivo idêntico ao envio ${row.duplicate_of ?? ''}: mesmo conteúdo, nada foi duplicado.`;
    case 'discarded': return 'Arquivo descartado: nada foi publicado e o schema continua o mesmo.';
    case 'rejected':
      switch (row.reason) {
        case 'codificacao_invalida': return 'O arquivo não está na codificação do conector (os bytes não decodificam). Nada foi publicado.';
        case 'cabecalho_invalido': return 'O cabeçalho do arquivo não bate com o conector (colunas repetidas, vazias ou sem a chave). Nada foi publicado.';
        case 'saida_grande_demais': return 'O arquivo é grande demais depois de convertido para Parquet: não cabe no limite de saída da carga. Divida-o em partes menores; nada foi publicado.';
        case 'linhas_demais': return 'O arquivo tem mais linhas que o limite do conector. Nada foi publicado.';
        case 'nenhuma_linha_valida': return 'Nenhuma linha válida: o arquivo foi recusado e nada foi publicado.';
        default: return 'O arquivo não é um arquivo de dados válido para este conector. Nada foi publicado.';
      }
    default:
      switch (row.reason) {
        case 'politica_revogada': return 'A permissão de escrita no conjunto de dados não vale mais; nada foi publicado.';
        case 'base_mudou': return 'Outro envio publicou no mesmo conjunto de dados antes deste; envie o arquivo de novo.';
        default: return 'A execução falhou antes de publicar; nada foi publicado. Envie o arquivo de novo.';
      }
  }
}

export function receiptOf(session: TenantSession, row: ImportRow, connector: Pick<ConnectorRow, 'connector_id' | 'spec'>, view: ReaderView, revision = row.revision): IngestionReceipt {
  const workspaceId = row.principal.workspaceId;
  const state = publicState(row.state);
  const report: StoredReport | null = row.report;
  const canCount = view.allowed !== null && view.rowFilter === null && report !== null;
  const rows: IngestionReceipt['rows'] = canCount ? { total: report.rows.total, accepted: report.rows.accepted, quarantined: report.rows.quarantined } : { total: null, accepted: null, quarantined: null };

  const allowed = view.allowed;
  const shown = (column: string): boolean => allowed !== null && allowed.has(column);
  const declared = new Set(row.config.columns.map(rule => rule.column.name));
  const quarantine: IngestionReceipt['quarantine'] = [];
  if (report !== null && allowed !== null) {
    for (const entry of report.quarantine) {
      if (view.rowFilter !== null && !rowVisible(view.rowFilter, entry.sample, row.config)) continue;
      const sample: Record<string, string | null> = {};
      for (const [name, value] of Object.entries(entry.sample)) if (shown(name)) sample[name] = value;
      quarantine.push({
        line: entry.line,
        reasons: entry.reasons.map(reason => {
          const hidden = declared.has(reason.column) && !shown(reason.column);
          const label = hidden ? hiddenColumn : reason.column;
          const message = quarantineMessages[reason.code as QuarantineCode] ?? reason.code;
          return { column: label, code: reason.code as QuarantineCode, message: `${label}: ${message}` };
        }),
        sample,
      });
    }
  }
  // Column declared that the person does not read does not appear in the change of schema; new column (which is not yet of any schema) appears.
  let drift: IngestionReceipt['drift'] = null;
  if (report?.drift && row.state !== 'published' && row.state !== 'duplicate') {
    const changes = report.drift.changes.filter(change => !declared.has(change.column) || shown(change.column));
    const evolve = report.drift.changes.every(change => change.compatible);
    // The options follow the connector drift policy: `reject` only allows discarding; `nullable_addition` evolves (if all changes are new columns); `new_version` also opens the new dataset.
    const policy = connector.spec.schemaDrift;
    drift = allowed === null || changes.length === 0 ? null : { changes, options: { evolve: evolve && policy !== 'reject', newVersion: policy === 'new_version', reject: true } };
  }

  const dataset: ResourceRef = { tenantId: session.tenantId, workspaceId, kind: 'dataset', id: row.target_dataset_id ?? row.dataset_id, version: 'current' };
  const ref = (kind: string, id: string, version = '1'): ResourceRef => ({ tenantId: session.tenantId, workspaceId, kind, id, version });
  return assertValid<IngestionReceipt>('IngestionReceipt', {
    ref: ref('ingestion', row.import_id, String(revision)),
    connector: ref('connector', connector.connector_id),
    dataset,
    fileName: row.file_name,
    size: Number(row.file_size),
    format: row.file_format,
    digest: `sha256:${row.file_sha256}`,
    state,
    reason: row.reason,
    note: noteOf(row, state, rows, view.rowFilter !== null || (allowed === null && report !== null)),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    subjectId: row.subject_id,
    rows,
    quarantine,
    datasetVersion: row.dataset_version,
    schemaVersion: row.schema_version,
    drift,
    decision: row.decision,
    duplicateOf: row.duplicate_of === null ? null : ref('ingestion', row.duplicate_of),
    validationRun: row.validate_run_id === null ? null : ref('run', row.validate_run_id),
    publishRun: row.publish_run_id === null ? null : ref('run', row.publish_run_id),
    snapshot: row.snapshot,
    lineage: row.lineage_id === null ? null : ref('lineage', row.lineage_id),
    revision,
  });
}
