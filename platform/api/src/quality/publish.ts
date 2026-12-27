// DAT-103: publication of tables <table>_profile_metrics and <table>_drift_metrics in metricos schema, by run path -> publication of the platform:
// a Python function published as artifact declares the output dataset; the dispatcher executes it in the sandbox, the storage makes the physical CAS and the
// catalog records the version, receipt and lineage. The platform publishes a dataset per run, so each refresh opens two runs (profile and drift).
import type { Budget, LogicalColumn, ResourceRef, ArtifactManifest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import { contentDigest, getArtifact, registerArtifact } from '@datacube/runs';

export const metricColumns: LogicalColumn[] = [
  { name: 'refresh_id', type: 'string', nullable: false }, { name: 'computed_at', type: 'timestamp', nullable: false, timezone: 'UTC' },
  { name: 'window_start', type: 'timestamp', nullable: true, timezone: 'UTC' }, { name: 'granularity', type: 'string', nullable: true },
  { name: 'column_name', type: 'string', nullable: true }, { name: 'slice', type: 'string', nullable: true },
  { name: 'metric', type: 'string', nullable: false }, { name: 'value', type: 'decimal', nullable: true, precision: 18, scale: 6 }, { name: 'text_value', type: 'string', nullable: true },
];
export interface Metric { window: string | null; granularity: string | null; column: string | null; slice: string | null; metric: string; value: number | null; text: string | null }
/** Numeric value in decimal(18,6); what does not fit (or is not finite) goes in full in text_value. */
export function metricRows(metrics: Metric[], refreshId: string, at: Date): Array<Array<string | null>> {
  return metrics.map(m => {
    const fits = m.value !== null && Number.isFinite(m.value) && Math.abs(m.value) < 1e11;
    return [refreshId, at.toISOString(), m.window, m.granularity, m.column, m.slice, m.metric, fits ? m.value!.toFixed(6) : null, m.text ?? (m.value !== null && !fits ? String(m.value) : null)];
  });
}
/** Names as in the reference, which fit the limit of 63 characters of table names (the suffix is preserved). */
export function metricTableNames(table: string): { profile: string; drift: string } {
  const fit = (suffix: string) => table.slice(0, 63 - suffix.length) + suffix;
  return { profile: fit('_profile_metrics'), drift: fit('_drift_metrics') };
}

export const publishSource = `import datetime
import decimal
import json


def publish(parameters, secrets):
    columns = json.loads(parameters["columns"])
    rows = []
    raw_rows = []
    for key in sorted((k for k in parameters if k.startswith("rows_")), key=lambda k: int(k[5:])):
        raw_rows.extend(json.loads(parameters[key]))
    for raw in raw_rows:
        row = []
        for column, value in zip(columns, raw):
            if value is None:
                row.append(None)
            elif column["type"] == "decimal":
                row.append(decimal.Decimal(value))
            elif column["type"] == "timestamp":
                row.append(datetime.datetime.fromisoformat(value.replace("Z", "+00:00")))
            else:
                row.append(value)
        rows.append(tuple(row))
    write_parquet(parameters["dataset"], columns, rows)
    return {"v": 1, "rows": len(rows)}
`;
const kind = 'pipeline';
/** Immutable artifact addressed by content: the same function with the same output is the same artifact. */
export async function ensureDefinition(session: TenantSession, actor: Principal, requestId: string, dataset: string): Promise<ResourceRef> {
  const content = JSON.stringify({ language: 'python', entrypoint: 'publish', source: publishSource, secrets: [], outputs: [{ dataset, schema: { columns: metricColumns, schemaVersion: '1.0' } }] });
  const digest = contentDigest(content), id = `quality-metrics-${digest.slice(7, 31)}`;
  const ref: ResourceRef = { tenantId: session.tenantId, workspaceId: actor.workspaceId, kind, id, version: '1' };
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`quality-definition\n${session.tenantId}\n${actor.workspaceId}\n${id}`]);
  const existing = await getArtifact(session, actor.workspaceId, kind, id, '1');
  if (!existing) {
    const manifest: ArtifactManifest = {
      ref: { ...ref, kind: 'artifact' }, kind, semver: '1.0.0', state: 'published', digest, schemaVersion: '1',
      apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [],
      sbomDigest: digest, provenanceDigest: digest, signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' },
    };
    await registerArtifact(session, { actor, requestId, owner: 'quality' }, { manifest, content });
  } else if (existing.manifest.digest !== digest || existing.content !== content) throw new Error('quality definition with exchanged content');
  return ref;
}
export const publishBudget = (parametersBytes: number): Budget => ({ cpuMillis: 30_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 120, inputBytes: Math.max(4096, parametersBytes + 2048), outputBytes: 1024 ** 2, egressHosts: [], maxCalls: 0 });

/** Split lines into parameters up to ~90 thousand characters (the TypedValue contract string accepts 100 thousand). */
export const chunkRows = (rows: unknown[][]): string[] => {
  const out: string[] = []; let current: string[] = [], size = 2;
  for (const row of rows) { const text = JSON.stringify(row); if (size + text.length + 1 > 90_000 && current.length) { out.push('[' + current.join(',') + ']'); current = []; size = 2; } current.push(text); size += text.length + 1; }
  if (current.length || !out.length) out.push('[' + current.join(',') + ']');
  return out;
};
