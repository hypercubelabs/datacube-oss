// The validation report that the sandbox function returns. The function is platform code, but runs on hostile file, within a process that can be
// compromised by it: the server does not trust what comes back. Everything is checked (types, sizes, consistency of counts) and the REDATION is redone
// here: the sample only keeps declared columns in the connector and sensitive column never shows value, even if the function returns something else.
import { isValid } from '@datacube/contracts-ts';
import type { LogicalColumn } from '@datacube/contracts-ts';
import { quarantineCodes } from './model.ts';
import type { StoredReport } from './model.ts';

/** The report is not acceptable: the function failed in a deterministic way (run fails instead of repeating). */
export class ReportRejected extends Error {
  constructor(reason: string) {
    super(`Report refused: ${reason}`);
    this.name = 'ReportRejected';
  }
}

export const fatalCodes = ['codificacao_invalida', 'arquivo_invalido', 'cabecalho_invalido', 'linhas_demais', 'saida_grande_demais'] as const;
const driftKinds = ['coluna_nova', 'coluna_ausente', 'tipo_alterado'] as const;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const outputTypes: ReadonlySet<string> = new Set(['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp', 'binary']);
export const maxSampleValueChars = 200;
export const maxQuarantineEntries = 200;

const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown, max: number): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) throw new ReportRejected('contagem');
  return value;
};
const text = (value: unknown, max: number): string => {
  if (typeof value !== 'string' || value.length > max) throw new ReportRejected('texto');
  return value;
};
const nullableText = (value: unknown, max: number): string | null => (value === null ? null : text(value, max));

export interface DeclaredColumns {
  /** Names of columns declared in the connector (only these appear in the sample). */
  names: ReadonlySet<string>;
  /** Columns marked as sensitive: the value in the sample is always `***`. */
  sensitive: ReadonlySet<string>;
}

export function parseReport(value: unknown, declared: DeclaredColumns, limits: { maxRows: number; quarantineSample: number }): StoredReport {
  if (!plain(value) || value.v !== 1) throw new ReportRejected('formato');
  const fatal = value.fatal === null ? null : (fatalCodes as readonly unknown[]).includes(value.fatal) ? (value.fatal as string) : (() => { throw new ReportRejected('fatal'); })();
  if (!plain(value.rows)) throw new ReportRejected('contagens');
  const total = count(value.rows.total, limits.maxRows);
  const accepted = count(value.rows.accepted, total);
  const quarantined = count(value.rows.quarantined, total);
  if (accepted + quarantined !== total) throw new ReportRejected('contagens incoerentes');

  if (!Array.isArray(value.columns) || value.columns.length > 200) throw new ReportRejected('colunas');
  const columns: LogicalColumn[] = [];
  for (const column of value.columns) {
    if (!isValid('LogicalColumn', column)) throw new ReportRejected('coluna');
    const typed = column as LogicalColumn;
    if (!outputTypes.has(typed.type) || (typed.type === 'timestamp' && typed.timezone !== 'UTC') || (typed.type === 'decimal' && ((typed.precision ?? 0) > 18 || (typed.scale ?? 0) > (typed.precision ?? 0)))) throw new ReportRejected('tipo de coluna');
    columns.push(typed);
  }
  if (new Set(columns.map(column => column.name)).size !== columns.length) throw new ReportRejected('colunas repetidas');
  if ((fatal === null) !== (columns.length > 0)) throw new ReportRejected('colunas e fatal incoerentes');

  const sources: Record<string, string> = {};
  if (!plain(value.sources)) throw new ReportRejected('fontes');
  for (const column of columns) sources[column.name] = text(value.sources[column.name], 255);

  let drift: StoredReport['drift'] = null;
  if (value.drift !== null) {
    if (!plain(value.drift) || !Array.isArray(value.drift.changes) || value.drift.changes.length < 1 || value.drift.changes.length > 1000) throw new ReportRejected('drift');
    drift = {
      changes: value.drift.changes.map(change => {
        if (!plain(change) || !(driftKinds as readonly unknown[]).includes(change.kind) || typeof change.compatible !== 'boolean') throw new ReportRejected('mudança');
        const kind = change.kind as (typeof driftKinds)[number];
        if (change.compatible !== (kind === 'coluna_nova')) throw new ReportRejected('compatibilidade');
        return { column: text(change.column, 128), kind, before: nullableText(change.before, 64), after: nullableText(change.after, 64), compatible: change.compatible };
      }),
    };
  }
  if (drift !== null && fatal !== null) throw new ReportRejected('drift e fatal');

  if (!Array.isArray(value.quarantine) || value.quarantine.length > Math.min(maxQuarantineEntries, Math.max(limits.quarantineSample, 0)) || value.quarantine.length > quarantined) throw new ReportRejected('quarentena');
  const quarantine = value.quarantine.map((entry): StoredReport['quarantine'][number] => {
    if (!plain(entry) || !Array.isArray(entry.reasons) || entry.reasons.length < 1 || entry.reasons.length > 20 || !plain(entry.sample)) throw new ReportRejected('linha de quarentena');
    const line = entry.line;
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 1 || line > 2_000_000_000) throw new ReportRejected('linha');
    const reasons = entry.reasons.map(reason => {
      if (!plain(reason) || !(quarantineCodes as readonly unknown[]).includes(reason.code)) throw new ReportRejected('motivo');
      return { column: text(reason.column, 128), code: reason.code as string };
    });
    // Redaction redone here: only declared columns; sensitive never shows value; long value is cut.
    const sample: Record<string, string | null> = {};
    for (const [name, cell] of Object.entries(entry.sample)) {
      if (!declared.names.has(name)) continue;
      if (cell !== null && typeof cell !== 'string') throw new ReportRejected('amostra');
      sample[name] = cell === null ? null : declared.sensitive.has(name) ? '***' : cell.slice(0, maxSampleValueChars);
    }
    // Line that cannot be read by position (number of cells other than header, quotes that do not close, too large) never takes sample: the displaced cells
    // could put the value of a sensitive column or prohibited in a allowed column. The function already returns empty; the server guarantees.
    if (reasons.some(reason => reason.column === '(linha)')) return { line, reasons, sample: {} };
    return { line, reasons, sample };
  });

  const acceptedDigest = value.acceptedDigest === null ? null : text(value.acceptedDigest, 71);
  if (acceptedDigest !== null && !digestPattern.test(acceptedDigest)) throw new ReportRejected('digest');
  if ((fatal === null) !== (acceptedDigest !== null)) throw new ReportRejected('digest e fatal incoerentes');
  return { fatal, rows: { total, accepted, quarantined }, columns, sources, drift, quarantine, acceptedDigest };
}
