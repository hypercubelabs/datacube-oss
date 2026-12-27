import {sdkText} from '../strings.ts';
import type {
  ActionProposal, AppDraftRequest, AppWidgetPage, AppWidgetReadRequest, AppWidgetRun, AppWidgetRunRequest, Application, ApplicationVersion, AssetTags, DashboardDraftRequest,
  DashboardListItem, DashboardSchedule, DashboardVersion, DashboardWidgetPage, WorkshopProposalRequest, WorkspaceEntry,
} from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';

type EtagOption = { etag?: string | undefined };

/** Reading path of a version: `draft`, `published` or a version number. */
const versionPath = (kind: 'apps' | 'dashboards', id: string, version: string): string =>
  version === 'draft' || (kind === 'apps' && version === 'published') ? `/v1/${kind}/${seg(id)}/${version}` : `/v1/${kind}/${seg(id)}/versions/${seg(version)}`;

/** `w.dashboards` (`lakeview`alias): dashboards with draft and publication. */
export class DashboardsService extends Service {
  list(options: ListOptions & { owner?: string | undefined; tag?: string | undefined } = {}): AsyncGenerator<DashboardListItem, void, undefined> {
    return this.paged<DashboardListItem>('/v1/dashboards', options, { owner: options.owner, tag: options.tag });
  }

  /** The draft (GET /v1/dashboards/{id}/draft). */
  async get(id: string): Promise<DashboardVersion> {
    return (await this.client.request<DashboardVersion>({ method: 'GET', path: `/v1/dashboards/${seg(id)}/draft` })).data;
  }

  /** The published version (GET /v1/dashboards/{id}). */
  async getPublished(id: string): Promise<DashboardVersion> {
    return (await this.client.request<DashboardVersion>({ method: 'GET', path: `/v1/dashboards/${seg(id)}` })).data;
  }

  async create(body: DashboardDraftRequest): Promise<DashboardVersion> {
    return (await this.client.request<DashboardVersion>({ method: 'POST', path: '/v1/dashboards', body })).data;
  }

  /** Save a new draft (POST /v1/dashboards/{id}/draft). */
  async update(id: string, body: DashboardDraftRequest, options: EtagOption = {}): Promise<DashboardVersion> {
    const path = `/v1/dashboards/${seg(id)}`;
    return (await this.client.request<DashboardVersion>({ method: 'POST', path: `${path}/draft`, body, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  async rename(id: string, title: string, options: EtagOption = {}): Promise<DashboardVersion> {
    const path = `/v1/dashboards/${seg(id)}`;
    return (await this.client.request<DashboardVersion>({ method: 'PATCH', path, body: { title }, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  /** Sends to the asset dump (POST /v1/assets/{id}/trash). */
  async trash(id: string, options: EtagOption = {}): Promise<WorkspaceEntry> {
    return (await this.client.request<WorkspaceEntry>({ method: 'POST', path: `/v1/assets/${seg(id)}/trash`, ...(options.etag ? { etag: options.etag } : {}) })).data;
  }

  async publish(id: string, options: EtagOption = {}): Promise<DashboardVersion> {
    const path = `/v1/dashboards/${seg(id)}`;
    return (await this.client.request<DashboardVersion>({ method: 'POST', path: `${path}/publish`, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  /** The server saves a maximum of one schedule per dashboard; the list has 0 or 1 item. */
  async listSchedules(id: string): Promise<DashboardSchedule[]> {
    try {
      return [(await this.client.request<DashboardSchedule>({ method: 'GET', path: `/v1/dashboards/${seg(id)}/schedules` })).data];
    } catch (error) {
      if ((error as { status?: number }).status === 404) return [];
      throw error;
    }
  }

  async createSchedule(id: string, body: { cron: string; timezone?: 'UTC' }, options: EtagOption = {}): Promise<DashboardSchedule> {
    const path = `/v1/dashboards/${seg(id)}`;
    return (await this.client.request<DashboardSchedule>({ method: 'POST', path: `${path}/schedules`, body: { timezone: 'UTC', ...body }, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  async deleteSchedule(id: string, options: EtagOption = {}): Promise<void> {
    const path = `/v1/dashboards/${seg(id)}/schedules`;
    await this.client.request({ method: 'DELETE', path, etag: await this.resolveEtag(options.etag, path) });
  }
  /** Immutable published version. */
  async getVersion(id: string, version: string): Promise<DashboardVersion> {
    return this.call<DashboardVersion>('GET', `/v1/dashboards/${seg(id)}/versions/${seg(version)}`);
  }

  /** Delete for good (to send to the trash can, use `trash`). */
  async delete(id: string, options: EtagOption = {}): Promise<void> {
    const path = `/v1/dashboards/${seg(id)}`;
    await this.guarded('DELETE', path, path, options);
  }

  /** Replaces tags. If-Match is the `tagsRevision` from the list; without `etag`, SDK looks for the dashboard in the list. */
  async setTags(id: string, tags: string[], options: EtagOption = {}): Promise<AssetTags> {
    let etag = options.etag;
    if (!etag) {
      for await (const item of this.list()) if (item.ref.id === id) { etag = `"${item.tagsRevision}"`; break; }
      if (!etag) throw new Error(`dashboard "${id}${sdkText.wasNotFoundInTheListNeeded}`);
    }
    return this.call<AssetTags>('PUT', `/v1/dashboards/${seg(id)}/tags`, { body: { tags }, etag });
  }

  async pauseSchedule(id: string, options: EtagOption = {}): Promise<DashboardSchedule> {
    const path = `/v1/dashboards/${seg(id)}/schedules`;
    return this.guarded<DashboardSchedule>('POST', `${path}/pause`, path, { ...options, body: {} });
  }

  async resumeSchedule(id: string, options: EtagOption = {}): Promise<DashboardSchedule> {
    const path = `/v1/dashboards/${seg(id)}/schedules`;
    return this.guarded<DashboardSchedule>('POST', `${path}/resume`, path, { ...options, body: {} });
  }

  /** Read a widget result page (read, without running). */
  async readWidget(id: string, widgetId: string, body: AppWidgetReadRequest): Promise<DashboardWidgetPage> {
    return this.call<DashboardWidgetPage>('POST', `/v1/dashboards/${seg(id)}/widgets/${seg(widgetId)}:read`, { body });
  }

  /** Runs the widget query; If-Match is the revision of version `body.version`. */
  async runWidget(id: string, widgetId: string, body: AppWidgetRunRequest, options: EtagOption = {}): Promise<AppWidgetRun> {
    return this.guarded<AppWidgetRun>('POST', `/v1/dashboards/${seg(id)}/widgets/${seg(widgetId)}/runs`, versionPath('dashboards', id, body.version), { ...options, body });
  }
}


/** `w.apps`: applications (drawing and publishing). `deploy` publishes draft version; Datacube apps are not processes. */
export class AppsService extends Service {
  list(options?: ListOptions): AsyncGenerator<Application, void, undefined> {
    return this.paged<Application>('/v1/apps', options);
  }

  async get(id: string): Promise<Application> {
    return (await this.client.request<Application>({ method: 'GET', path: `/v1/apps/${seg(id)}` })).data;
  }

  async create(body: AppDraftRequest): Promise<ApplicationVersion> {
    return (await this.client.request<ApplicationVersion>({ method: 'POST', path: '/v1/apps', body })).data;
  }

  async deploy(id: string, options: EtagOption = {}): Promise<ApplicationVersion> {
    const path = `/v1/apps/${seg(id)}`;
    return (await this.client.request<ApplicationVersion>({ method: 'POST', path: `${path}/publish`, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  async getDraft(id: string): Promise<ApplicationVersion> {
    return this.call<ApplicationVersion>('GET', `/v1/apps/${seg(id)}/draft`);
  }

  async getPublished(id: string): Promise<ApplicationVersion> {
    return this.call<ApplicationVersion>('GET', `/v1/apps/${seg(id)}/published`);
  }

  async getVersion(id: string, version: string): Promise<ApplicationVersion> {
    return this.call<ApplicationVersion>('GET', `/v1/apps/${seg(id)}/versions/${seg(version)}`);
  }

  /** Saves a new draft. */
  async saveDraft(id: string, body: AppDraftRequest, options: EtagOption = {}): Promise<ApplicationVersion> {
    return this.guarded<ApplicationVersion>('POST', `/v1/apps/${seg(id)}/draft`, `/v1/apps/${seg(id)}`, { ...options, body });
  }

  async readWidget(id: string, widgetId: string, body: AppWidgetReadRequest): Promise<AppWidgetPage> {
    return this.call<AppWidgetPage>('POST', `/v1/apps/${seg(id)}/widgets/${seg(widgetId)}:read`, { body });
  }

  async runWidget(id: string, widgetId: string, body: AppWidgetRunRequest, options: EtagOption = {}): Promise<AppWidgetRun> {
    return this.guarded<AppWidgetRun>('POST', `/v1/apps/${seg(id)}/widgets/${seg(widgetId)}/runs`, versionPath('apps', id, body.version), { ...options, body });
  }

  /** Creates an action proposal from the widget form (the approval is on screen). */
  async proposeFromWidget(id: string, widgetId: string, body: WorkshopProposalRequest, options: EtagOption = {}): Promise<ActionProposal> {
    return this.guarded<ActionProposal>('POST', `/v1/apps/${seg(id)}/widgets/${seg(widgetId)}/proposals`, versionPath('apps', id, body.version), { ...options, body });
  }
}
