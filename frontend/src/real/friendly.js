// English phrases for the person: never the API technical code or the status. DAT-140.
import {phrase} from '../core/i18n.js';
const BY_CODE = {
  invalid_schema: phrase('Some values were not accepted. Check the names and fields and try again.'),
  politica_revogada: phrase('Your permission to write to this table changed before the upload finished. Nothing was published; try again.'),
  policy_revoked: phrase('Your access changed while this was running. Try again.'),
  revision_conflict: phrase('This item changed in the meantime. Refresh and try again.'),
};
export const friendlyError = (error, fallback = phrase('The operation was not confirmed.')) => {
  if (error?.status === 400 && error.code && BY_CODE[error.code]) return BY_CODE[error.code];
  if (error?.code && BY_CODE[error.code] && !error.status) return BY_CODE[error.code];
  return error?.message || fallback;
};
// Reason for the intake receipt, in sentence.
export const RECEIPT_REASONS = Object.freeze({
  arquivo_invalido: phrase('The file is not a valid data file.'),
  codificacao_invalida: phrase('The file encoding is not supported.'),
  cabecalho_invalido: phrase('The header does not match the table.'),
  linhas_demais: phrase('The file has more than 100,000 rows.'),
  saida_grande_demais: phrase('The file is too large once converted.'),
  nenhuma_linha_valida: phrase('No valid rows were found.'),
  schema_recusado: phrase('The table schema was not accepted.'),
  execucao_falhou: phrase('The publication failed before anything was published.'),
  politica_revogada: phrase('Your permission to write to this table changed. Nothing was published; try again.'),
  base_mudou: phrase('Another upload changed this table first. Upload the file again.'),
  descartado_pela_pessoa: phrase('The upload was discarded.'),
});

// Texts of the intake receipt: the front translates by the state and codes; the Portuguese phrase of the server (note, message) never goes to the screen. DAT-141.
export const QUARANTINE_REASONS = Object.freeze({
  campo_obrigatorio_ausente: phrase('required field is empty'),
  formato_invalido: 'invalid format',
  data_invalida: phrase('date does not exist or does not match the file format'),
  valor_invalido: 'invalid number',
  valor_fora_do_dominio: phrase('value outside the allowed domain'),
  chave_duplicada: phrase('key repeated in the file'),
  linha_grande_demais: phrase('row too large'),
  aspas_invalidas: 'unclosed quotes',
});
export const DRIFT_KINDS = Object.freeze({coluna_nova: phrase('New column'), coluna_ausente: phrase('Missing column'), tipo_alterado: phrase('Type changed')});
const HIDDEN_COLUMN = '(coluna oculta)';
export const quarantineMessage = reason => `${reason.column === HIDDEN_COLUMN ? phrase('(hidden column)') : reason.column}: ${QUARANTINE_REASONS[reason.code] || phrase('value not accepted')}`;
const REJECTED = {
  codificacao_invalida: phrase('The file encoding does not match the connector, so the bytes cannot be decoded. Nothing was published.'),
  cabecalho_invalido: phrase('The file header does not match the connector (repeated or empty columns, or the key is missing). Nothing was published.'),
  saida_grande_demais: phrase('The file is too large once converted to Parquet. Split it into smaller parts. Nothing was published.'),
  linhas_demais: phrase('The file has more than 100,000 rows, the limit for one file. Split it into smaller files. Nothing was published.'),
  nenhuma_linha_valida: phrase('No valid rows were found, so the file was refused. Nothing was published.'),
};
const FAILED = {
  politica_revogada: phrase('Your permission to write to this table changed. Nothing was published; upload the file again.'),
  base_mudou: phrase('Another upload changed this table first. Upload the file again.'),
};
const rowsText = n => `${n} ${n === 1 ? phrase('row') : phrase('rows')}`;
export function receiptNote(r) {
  const accepted = r.rows?.accepted, hidden = accepted === null || accepted === undefined, quarantined = r.rows?.quarantined ?? 0;
  const q = quarantined > 0 ? phrase`; ${quarantined} sent to quarantine` : '';
  switch (r.state) {
    case 'validating': return phrase('Validating the file. Nothing has been published yet.');
    case 'drift_pending': return phrase('The file schema differs from the published one. Nothing was published: evolve the schema, create a new version or discard the upload.');
    case 'publishing': return hidden ? phrase('File validated. Publishing.') : phrase`File validated (${rowsText(accepted)} valid${q}). Publishing.`;
    case 'published':
      if (hidden) return phrase('Published. The row count is hidden by policy.');
      if (r.decision === 'evolve') return phrase`Schema evolved to ${r.schemaVersion ?? ''} (new nullable column). ${rowsText(accepted)} published${q}.`;
      if (r.decision === 'new_version') return phrase`New schema version ${r.schemaVersion ?? ''} in a new dataset. ${rowsText(accepted)} published${q}; the previous one stays queryable.`;
      return phrase`${rowsText(accepted)} published${q}.`;
    case 'duplicate': return phrase`Identical to upload ${r.duplicateOf?.id ?? ''}: same content, nothing was duplicated.`;
    case 'discarded': return phrase('Upload discarded: nothing was published and the schema is unchanged.');
    case 'rejected': return REJECTED[r.reason] || phrase('The file is not a valid data file for this connector. Nothing was published.');
    default: return FAILED[r.reason] || phrase('The run failed before publishing; nothing was published. Upload the file again.');
  }
}
