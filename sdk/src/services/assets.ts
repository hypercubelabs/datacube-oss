import type {
  ActivityItem, ActivityRequest, AssetRequest, Backup, DatasetHistoryPage, DatasetInsights, DatasetVersion, EngineAdapter, EnginePage,
  Feedback, FeedbackRequest, FavoritesRecents, FileCreateRequest, FileSaveRequest, Installation, NotificationDelivery,
  NotificationDeliveryRequest, PrincipalPage, RestorePlan, SearchPage, Version, VersionRequest, WorkspaceAsset, WorkspaceEntry, WorkspaceFile,
} from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';
import type { Item, WriteOptions } from './base.ts';

type IdempotencyOption = { idempotencyKey?: string | undefined };

/** `w.assets`: generic assets of the catalog (create, read, version). */
export class AssetsService extends Service {
  async create(body: AssetRequest, options: IdempotencyOption = {}): Promise<WorkspaceAsset> {
    return this.call<WorkspaceAsset>('POST', '/v1/assets', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<WorkspaceEntry> {
    return this.call<WorkspaceEntry>('GET', `/v1/assets/${seg(id)}`);
  }

  async createVersion(id: string, body: VersionRequest, options: WriteOptions = {}): Promise<Version> {
    return this.guarded<Version>('POST', `/v1/assets/${seg(id)}/versions`, `/v1/assets/${seg(id)}`, { ...options, body });
  }

  async getVersion(id: string, version: string): Promise<Version> {
    return this.call<Version>('GET', `/v1/assets/${seg(id)}/versions/${seg(version)}`);
  }
}

/** `w.datasets`: versions, history and statistics of a dataset; `w.lineage` is in `lineage`. */
export class DatasetsService extends Service {
  async getVersion(id: string, version: string): Promise<DatasetVersion> {
    return this.call<DatasetVersion>('GET', `/v1/datasets/${seg(id)}/versions/${seg(version)}`);
  }

  history(id: string, options?: ListOptions): AsyncGenerator<Item<DatasetHistoryPage>, void, undefined> {
    return this.paged<Item<DatasetHistoryPage>>(`/v1/datasets/${seg(id)}/history`, options);
  }

  async insights(id: string, options: { catalog?: string | undefined } = {}): Promise<DatasetInsights> {
    return this.call<DatasetInsights>('GET', `/v1/datasets/${seg(id)}/insights`, { query: { catalog: options.catalog } });
  }

  /** Lineging tables and columns from an object (`direction`: upstream, downstream or both). */
  async lineage(id: string, query: { catalog?: string; columns?: string; direction?: string; rootKind?: string; since?: string; type?: string } = {}): Promise<unknown> {
    return this.call<unknown>('GET', `/v1/lineage/${seg(id)}`, { query });
  }
}

/** `w.activity`: recent and user favorites. */
export class ActivityService extends Service {
  recents(options: ListOptions & { kind?: string | undefined; since?: string | undefined } = {}): AsyncGenerator<ActivityItem, void, undefined> {
    return this.paged<ActivityItem>('/v1/recents', options, { kind: options.kind, since: options.since });
  }

  favorites(options: ListOptions & { kind?: string | undefined; since?: string | undefined } = {}): AsyncGenerator<ActivityItem, void, undefined> {
    return this.paged<ActivityItem>('/v1/favorites', options, { kind: options.kind, since: options.since });
  }

  /** Bookmarks and recents in a document only (as on the home page). */
  async summary(): Promise<FavoritesRecents> {
    return this.call<FavoritesRecents>('GET', '/v1/favorites-recents');
  }

  async recordVisit(body: ActivityRequest, options: IdempotencyOption = {}): Promise<ActivityItem> {
    return this.call<ActivityItem>('POST', '/v1/recents', { body, idempotencyKey: options.idempotencyKey });
  }

  async addFavorite(kind: string, id: string): Promise<ActivityItem> {
    return this.call<ActivityItem>('PUT', `/v1/favorites/${seg(kind)}/${seg(id)}`);
  }

  async removeFavorite(kind: string, id: string): Promise<void> {
    await this.call('DELETE', `/v1/favorites/${seg(kind)}/${seg(id)}`);
  }
}

/** `w.feedback`: opinion sent by the product (text and annexes). */
export class FeedbackService extends Service {
  async create(body: FeedbackRequest, options: IdempotencyOption = {}): Promise<Feedback> {
    return this.call<Feedback>('POST', '/v1/feedback', { body, idempotencyKey: options.idempotencyKey });
  }

  list(options?: ListOptions): AsyncGenerator<Feedback, void, undefined> {
    return this.paged<Feedback>('/v1/feedback', options);
  }
}

/** `w.workspaceFiles`: Workspace text files (not to confuse with `w.files`, which are volumes files). */
export class WorkspaceFilesService extends Service {
  async create(body: FileCreateRequest, options: IdempotencyOption = {}): Promise<WorkspaceFile> {
    return this.call<WorkspaceFile>('POST', '/v1/files', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<WorkspaceFile> {
    return this.call<WorkspaceFile>('GET', `/v1/files/${seg(id)}`);
  }

  async save(id: string, body: FileSaveRequest, options: WriteOptions = {}): Promise<WorkspaceFile> {
    return this.guarded<WorkspaceFile>('PUT', `/v1/files/${seg(id)}`, `/v1/files/${seg(id)}`, { ...options, body });
  }
}

/** `w.search`: Search the catalog and Workspace (the same as the search bar). */
export class SearchService extends Service {
  async query(options: {
    q?: string; cursor?: string; limit?: number; mode?: string; type?: string; types?: string; tag?: string; certification?: 'certified' | 'deprecated';
    queryableOnly?: boolean; catalog?: string; schema?: string; owner?: string; sort?: string; updatedAfter?: string; updatedBefore?: string; scope?: 'current' | 'all';
  } = {},execution:{signal?:AbortSignal}={}): Promise<SearchPage> {
    return (await this.client.request<SearchPage>({method:'GET',path:'/v1/search',signal:execution.signal,query:{ ...options, queryableOnly: options.queryableOnly === undefined ? undefined : String(options.queryableOnly) }})).data;
  }
}

/** `w.principals`: People, groups and service accounts that can receive permission (search for the share dialogue). */
export class PrincipalsService extends Service {
  async list(options: { q?: string | undefined } = {}): Promise<PrincipalPage> {
    return this.call<PrincipalPage>('GET', '/v1/principals', { query: { q: options.q } });
  }
}

/** `w.installation` (version and installation status) and `w.backups` (backup reading and restoration plan). */
export class InstallationService extends Service {
  async get(): Promise<Installation> {
    return this.call<Installation>('GET', '/v1/installation');
  }
}

export class BackupsService extends Service {
  async get(id: string): Promise<Backup> {
    return this.call<Backup>('GET', `/v1/backups/${seg(id)}`);
  }

  async getRestorePlan(id: string): Promise<RestorePlan> {
    return this.call<RestorePlan>('GET', `/v1/restore-plans/${seg(id)}`);
  }
}

/** `w.engines`: registered execution engines and what each supports. */
export class EnginesService extends Service {
  list(options?: ListOptions): AsyncGenerator<Item<EnginePage>, void, undefined> {
    return this.paged<Item<EnginePage>>('/v1/engines', options);
  }

  async capabilities(id: string): Promise<EngineAdapter> {
    return this.call<EngineAdapter>('GET', `/v1/engines/${seg(id)}/capabilities`);
  }
}

/** `w.notificationDeliveries`: Single shipment to a destination and delivery status. */
export class NotificationDeliveriesService extends Service {
  async create(body: NotificationDeliveryRequest, options: IdempotencyOption = {}): Promise<NotificationDelivery> {
    return this.call<NotificationDelivery>('POST', '/v1/notification-deliveries', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<NotificationDelivery> {
    return this.call<NotificationDelivery>('GET', `/v1/notification-deliveries/${seg(id)}`);
  }
}
