import type { AppsService } from '@datacube/apps';
import type { CatalogService } from '@datacube/catalog';
import type { DecideOptions } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
export interface Context { requestId: string; traceId?: string }
/**
 * * Schedule subscribers (R3B, DSH-18), by the notification owner queue. Destination: the person needs Can use it. People: e-mail of the
 * registration by SMTP of a e-mail destination that the scheduler can use (the same path as Notify of the alerts and e-mails of the job).
 */
export interface DashboardNotifier {
  check(s: TenantSession, i: ResolvedIdentity, destinationId: string, ctx: Context): Promise<void>;
  /** Refuses (422 with motive) when there is no e-mail (SMTP) destination that the person can use. */
  checkMail(s: TenantSession, i: ResolvedIdentity, ctx: Context): Promise<void>;
  enqueue(s: TenantSession, i: ResolvedIdentity, destinationId: string, dashboardId: string, key: string, ctx: Context): Promise<string>;
  mail(s: TenantSession, i: ResolvedIdentity, to: string[], dashboardId: string, key: string, ctx: Context): Promise<string>;
  mailSnapshot?(s: TenantSession, i: ResolvedIdentity, to: string, subjectId: string, dashboardId: string, version: string, key: string, ctx: Context): Promise<string>;
  /**
   * * "Enable dashboard email subscriptions" from workspace (DAT-272, SET-25). Off: no one adds person as a subscriber and e-mail subscriptions
   * are paused; notification destinations remain the same. Without this port, it is turned on.
   */
  emailSubscriptions?(s: TenantSession, workspaceId: string): Promise<boolean>;
  /** DAT-248 (SET-05): the person's own preference (Settings › User › Notifications). Offline, the subscriber does not receive e-mail and nothing is lined up; the signature is stored. Without this door, it is connected. */
  subscriberAcceptsEmail?(s: TenantSession, workspaceId: string, subjectId: string): Promise<boolean>;
}
export interface DashboardsOptions {
  apps: AppsService;
  catalog: Pick<CatalogService, 'tombstoneAsset' | 'listAssetMetadata' | 'setAssetTags'>;
  queries: Pick<QueriesService, 'get' | 'inTrash' | 'removedFor'>;
  policy: DecideOptions;
  notifier?: DashboardNotifier;
  now?: () => Date;
}
export type Runtime = DashboardsOptions & { now: () => Date };
