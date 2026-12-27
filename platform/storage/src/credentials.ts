// Temporary LEITURA credentials, via STS, attached to the table of a dataset and short-lived.
//
// Who gets an credentials reads files from direct data storage (an engine, a worker): file does not know how to design column
// or filter line. So the credentials only comes out for those who have INTEGRAL reading (all columns of current schema and
// no line filter), after a current and audited policy decision. It only applies to the table prefix and for an action
// (GetObject in the table prefix; an Iceberg reader does not list, the paths come from manifests); outside the table, or
// after it's expired, storage denies it.
//
// Limits that remain written here: (1) revoke the policy after issue DO NOT cancel an already issued credentials; defense is
// short life (standard 15 min) and storage accept a denial of bucket (F0, `temporary_credentials`), which the product still
// does not fire alone; (2) the living limit is from the STS server (`sts.tokenDuration` in SeaweedFS IAM configuration): the requested value
// is a maximum, what is worth is the returned `Expiration`, and a longer life than the requested one (plus the slack) is refused.
import { randomBytes } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import type { CatalogContext, CatalogService } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { hasTemporaryRoom } from '@datacube/telemetry';
import type { PolarisClient } from './iceberg.ts';
import { tableIdentifier, tableKeyOf } from './naming.ts';
import { assumeRole } from './sts.ts';
import type { AwsCredentials } from './sigv4.ts';

/** Session policy: read prefix objects. No listing, writing, other prefix or other bucket. */
export function readSessionPolicy(bucket: string, prefix: string): object {
  // Joker or `..` in the prefix would expand the policy: the prefix comes from the physical catalogue, but it is checked anyway.
  if (!/^[a-z0-9][a-z0-9_./-]*$/.test(prefix) || prefix.split('/').some(part => part === '..' || part === '') || prefix.endsWith('/')) throw new RangeError('invalid table prefix');
  return {
    Version: '2012-10-17',
    Statement: [{ Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`arn:aws:s3:::${bucket}/${prefix}/*`] }],
  };
}

export interface ReadCredential {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  /** End of validity reported by STS (ISO 8601). */
  expiresAt: string;
  endpoint: string;
  bucket: string;
  region: string;
  /** Prefix (no final bar) to which the credentials are attached. */
  prefix: string;
}

export interface CredentialIssuerOptions {
  catalog: CatalogService;
  polaris: PolarisClient;
  /** Gateway identity in STS (static keys); the reading role trusts it. */
  gateway: AwsCredentials;
  endpoint: string;
  bucket: string;
  region?: string;
  roleArn: string;
  /** Maximum life requested in seconds (900 to 3600). Standard 900. */
  ttlSeconds?: number;
  now?: () => Date;
}

/** It's a long way between the life you asked for and the life you returned: the STS watch may differ a little from ours. */
const slackMs = 60_000;

export class CredentialIssuer {
  private readonly options: CredentialIssuerOptions;
  private readonly ttlSeconds: number;
  private readonly now: () => Date;

  constructor(options: CredentialIssuerOptions) {
    this.options = options;
    this.ttlSeconds = options.ttlSeconds ?? 900;
    if (!Number.isInteger(this.ttlSeconds) || this.ttlSeconds < 900 || this.ttlSeconds > 3600) throw new RangeError('ttlSeconds out of 900..3600');
    this.now = options.now ?? (() => new Date());
  }

  /**
   * * Emitt the dataset table readable credentials. `Denied` when the policy denies, the dataset does not exist, it does not
   * have snapshot or reading is not integral (403). The decision and issue stay on track in the same transaction.
   */
  async issueRead(session: TenantSession, identity: ResolvedIdentity, datasetId: string, context: CatalogContext): Promise<ReadCredential | Denied> {
    const { principal } = identity;
    const access = await this.options.catalog.datasetAccess(session, identity, datasetId, context);
    if (access instanceof Denied) return access;
    if (!access.unrestricted) return new Denied(403, 'forbidden');
    // DAT-248 (6a-2): the physical table lives in the dataset ORIGEM workspace (open or linked catalog of another workspace), which the policy has just
    // resolved; the credentials is attached to the folder of this table, never to the namespace of the workspace of those who ask for it or the whole origin.
    const dataset = { tenantId: session.tenantId, workspaceId: access.snapshot.resource.workspaceId, id: datasetId };
    if (dataset.tenantId !== access.snapshot.resource.tenantId) return hidden();
    const table = await this.options.polaris.loadTable(tableIdentifier(dataset)).catch(() => {
      throw new Refusal(503, 'dependency_unavailable');
    });
    if (!table) return hidden();
    // The table folder is the derivative of the dataset (warehouse/<namespace>/<table>): location at another level or other table does not become credential.
    let prefix: string;
    try {
      prefix = tableKeyOf(table.location, this.options.bucket, dataset);
    } catch {
      throw new Refusal(503, 'dependency_unavailable');
    }
    const policy = readSessionPolicy(this.options.bucket, prefix);
    // Closed failure: no space in the writing record (SEC-11) the credential would not be written in the logs, so neither is called STS.
    if (!hasTemporaryRoom()) throw new Refusal(503, 'dependency_unavailable');
    const requestedAt = this.now();
    let temporary;
    try {
      temporary = await assumeRole({
        endpoint: this.options.endpoint,
        ...(this.options.region ? { region: this.options.region } : {}),
        credentials: this.options.gateway,
        roleArn: this.options.roleArn,
        sessionName: `dc-${randomBytes(8).toString('hex')}`,
        durationSeconds: this.ttlSeconds,
        policy,
      });
    } catch {
      throw new Refusal(503, 'dependency_unavailable');
    }
    // STS can reduce the life requested; never increase. Credential that is worth more than the agreed is not delivered.
    if (temporary.expiration.getTime() > requestedAt.getTime() + this.ttlSeconds * 1000 + slackMs) throw new Refusal(503, 'dependency_unavailable');
    await record(session, {
      principal,
      operation: 'storage.credential.issue',
      resource: { kind: 'dataset', id: datasetId },
      decision: 'allowed',
      policyVersion: access.decision.policyVersion,
      requestId: context.requestId,
      ...(context.traceId ? { traceId: context.traceId } : {}),
      payload: { ttlSeconds: this.ttlSeconds, expiresAt: temporary.expiration.toISOString(), scope: 'table-read' },
    });
    return {
      accessKeyId: temporary.accessKeyId,
      secretAccessKey: temporary.secretAccessKey,
      sessionToken: temporary.sessionToken,
      expiresAt: temporary.expiration.toISOString(),
      endpoint: this.options.endpoint,
      bucket: this.options.bucket,
      region: this.options.region ?? 'us-east-1',
      prefix,
    };
  }
}
