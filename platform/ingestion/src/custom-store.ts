import type { CustomConnectorLibrary, CustomConnectorSpec, CustomIngestionRequest, CustomSourceDescription, CustomSourceRequest, Principal, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ManagedRuntimeConfig } from './managed-rest.ts';

interface Destination {
  host: string;
  port: number;
  tls: boolean;
}

export interface CustomConnectorRow {
  connector_id: string;
  source_name: string;
  display_name: string;
  declaration: CustomConnectorSpec;
  source: string;
  source_digest: string;
  libraries: CustomConnectorLibrary[];
  owner_subject_id: string;
  created_at: Date;
}

export interface CustomConnectionRow {
  connection_id: string;
  connector_id: string;
  name: string;
  destination: Destination | null;
  options: Record<string, string>;
  secret_options: Record<string, SecretRef>;
  owner_subject_id: string;
  revision: number;
  created_at: Date;
}

export interface CustomWorkerConfig {
  operation: 'list' | 'describe' | 'ingest';
  destination: Destination | null;
  options: Record<string, string>;
  secretOptions: Record<string, string>;
  libraryCount: number;
  hl7Volume?: true;
  kafkaBroker?: true;
  /** Runtime rest managed connector (DAT-248, slice 3): the spec that generic runtime follows; rechecked by gateway. */
  managed?: ManagedRuntimeConfig;
  table?: string;
  tableOptions?: Record<string, string>;
  description?: CustomSourceDescription;
  offset?: Record<string, unknown>;
  dataset?: string;
}

export interface CustomOperationRow {
  operation_id: string;
  connection_id: string;
  connection_revision: number;
  kind: CustomWorkerConfig['operation'];
  request: CustomIngestionRequest | CustomSourceRequest | Record<string,never>;
  config: CustomWorkerConfig;
  principal: Principal;
  run_id: string;
  definition_digest: string;
  source_digest: string;
  dataset_id: string | null;
  stream_key: string | null;
  report: Record<string, unknown> | null;
  report_attempt_id: string | null;
  sequence: string;
  created_at: Date;
}

export async function customConnectorRow(session: TenantSession, workspaceId: string, id: string) {
  return (await session.query<CustomConnectorRow>(
    'SELECT * FROM dados.custom_connector_definitions WHERE tenant_id=$1 AND workspace_id=$2 AND connector_id=$3',
    [session.tenantId, workspaceId, id],
  )).rows[0] ?? null;
}

export async function customConnectionRow(session: TenantSession, workspaceId: string, id: string) {
  return (await session.query<CustomConnectionRow>(
    'SELECT * FROM dados.custom_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3',
    [session.tenantId, workspaceId, id],
  )).rows[0] ?? null;
}

export async function customOperationOfRun(session: TenantSession, workspaceId: string, runId: string) {
  return (await session.query<CustomOperationRow>(
    'SELECT * FROM dados.custom_operations WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',
    [session.tenantId, workspaceId, runId],
  )).rows[0] ?? null;
}

export function customSecretRefs(connection: Pick<CustomConnectionRow, 'secret_options'>): SecretRef[] {
  return Object.entries(connection.secret_options).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, ref]) => ref);
}
