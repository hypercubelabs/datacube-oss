import {sdkText} from '../strings.ts';
import type {
  AssetCloneRequest, NotebookCreateRequest, NotebookDocument, NotebookExecuteRequest, NotebookExecution, NotebookOutputPage, NotebookReadResponse,
  NotebookSaveRequest, PipelineAdvanceRequest, PipelineDraftRequest, PipelineExecution, PipelineStartRequest, PipelineVersion, SharedWithMePage,
  WorkspaceChangeRequest, WorkspaceEntry, WorkspaceImportRequest, WorkspaceImportResponse,
} from '../generated/types.ts';
import { NotFound } from '../errors.ts';
import type { ListOptions } from '../pagination.ts';
import { collect } from '../pagination.ts';
import { Service, seg } from './base.ts';
import type { Item, WriteOptions } from './base.ts';

type IdempotencyOption = { idempotencyKey?: string | undefined };

/**
 * * `w.notebooks`: notebooks per id (`w.workspace` works by path). Save, run and advance use the current
 * revision as If-Match: the notebook to save and execute, the execution to advance.
 */
export class NotebooksService extends Service {
  async create(body: NotebookCreateRequest, options: IdempotencyOption = {}): Promise<NotebookDocument> {
    return this.call<NotebookDocument>('POST', '/v1/notebooks', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<NotebookReadResponse> {
    return this.call<NotebookReadResponse>('GET', `/v1/notebooks/${seg(id)}`);
  }

  async save(id: string, body: NotebookSaveRequest, options: WriteOptions = {}): Promise<NotebookDocument> {
    return this.guarded<NotebookDocument>('PUT', `/v1/notebooks/${seg(id)}`, `/v1/notebooks/${seg(id)}`, { ...options, body });
  }

  /** Export (`ipynb`, `source`, `html`, ...): return the bytes. */
  async export(id: string, format: string): Promise<Uint8Array> {
    return (await this.client.request<Uint8Array>({ method: 'GET', path: `/v1/notebooks/${seg(id)}/export`, query: { format }, binary: true })).data;
  }

  listVersions(id: string, options?: ListOptions): AsyncGenerator<NotebookDocument, void, undefined> {
    return this.paged<NotebookDocument>(`/v1/notebooks/${seg(id)}/versions`, options);
  }

  async getVersion(id: string, version: string): Promise<NotebookDocument> {
    return this.call<NotebookDocument>('GET', `/v1/notebooks/${seg(id)}/versions/${seg(version)}`);
  }

  async execute(id: string, body: NotebookExecuteRequest, options: WriteOptions = {}): Promise<NotebookExecution> {
    return this.guarded<NotebookExecution>('POST', `/v1/notebooks/${seg(id)}/executions`, `/v1/notebooks/${seg(id)}`, { ...options, body });
  }

  async getExecution(id: string, executionId: string): Promise<NotebookExecution> {
    return this.call<NotebookExecution>('GET', `/v1/notebooks/${seg(id)}/executions/${seg(executionId)}`);
  }

  /** Moves to the next cell of a step-by-step execution. */
  async advance(id: string, executionId: string, options: WriteOptions = {}): Promise<NotebookExecution> {
    const path = `/v1/notebooks/${seg(id)}/executions/${seg(executionId)}`;
    return this.guarded<NotebookExecution>('POST', `${path}/advance`, path, { ...options, body: {} });
  }

  listOutputs(id: string, executionId: string, options?: ListOptions): AsyncGenerator<Item<NotebookOutputPage>, void, undefined> {
    return this.paged<Item<NotebookOutputPage>>(`/v1/notebooks/${seg(id)}/executions/${seg(executionId)}/outputs`, options);
  }
}

/** Workspace operations by id: import URL, export folder, clone, mover/renomear and items shared with me. */
export class WorkspaceItemsService extends Service {
  /** Imports a file (`.dbc`, `.ipynb`, font zip) from a URL to the folder. */
  async importUrl(folderId: string, body: WorkspaceImportRequest, options: IdempotencyOption = {}): Promise<WorkspaceImportResponse> {
    return this.call<WorkspaceImportResponse>('POST', `/v1/folders/${seg(folderId)}/import`, { body, idempotencyKey: options.idempotencyKey });
  }

  async exportFolder(folderId: string, format: 'dbc' | 'source-zip' | 'html-zip'): Promise<Uint8Array> {
    return (await this.client.request<Uint8Array>({ method: 'GET', path: `/v1/folders/${seg(folderId)}/export`, query: { format }, binary: true })).data;
  }

  async clone(assetId: string, body: AssetCloneRequest, options: IdempotencyOption = {}): Promise<WorkspaceEntry> {
    return this.call<WorkspaceEntry>('POST', `/v1/assets/${seg(assetId)}/clone`, { body, idempotencyKey: options.idempotencyKey });
  }

  /** Rename or move (PATCH /v1/assets/{id}). */
  async update(assetId: string, body: WorkspaceChangeRequest, options: WriteOptions = {}): Promise<WorkspaceEntry> {
    return this.guarded<WorkspaceEntry>('PATCH', `/v1/assets/${seg(assetId)}`, `/v1/assets/${seg(assetId)}`, { ...options, body });
  }

  async deleteFolder(folderId: string, options: WriteOptions = {}): Promise<void> {
    await this.guarded('DELETE', `/v1/folders/${seg(folderId)}`, `/v1/assets/${seg(folderId)}`, options);
  }

  sharedWithMe(options?: ListOptions): AsyncGenerator<Item<SharedWithMePage>, void, undefined> {
    return this.paged<Item<SharedWithMePage>>('/v1/shared-with-me', options);
  }
}

/**
 * * `w.orchestration`: step pipelines (/v1/pipelines), with draft versions, publishing and executions that advance step by step. Do
 * not confuse with `w.pipelines` (declarative pipelines, such as Databricks).
 */
export class OrchestrationService extends Service {
  list(options?: ListOptions): AsyncGenerator<PipelineVersion, void, undefined> {
    return this.paged<PipelineVersion>('/v1/pipelines', options);
  }

  listRuns(id: string, options?: ListOptions): AsyncGenerator<PipelineExecution, void, undefined> {
    return this.paged<PipelineExecution>(`/v1/pipelines/${seg(id)}/runs`, options);
  }

  async create(body: PipelineDraftRequest, options: IdempotencyOption = {}): Promise<PipelineVersion> {
    return this.call<PipelineVersion>('POST', '/v1/pipelines', { body, idempotencyKey: options.idempotencyKey });
  }

  /** New draft version. Without `etag`, use the revision of the current version that appears in the list. */
  async createVersion(id: string, body: PipelineDraftRequest, options: WriteOptions = {}): Promise<PipelineVersion> {
    let etag = options.etag;
    if (!etag) {
      const current = (await collect(this.list())).find(p => p.ref.id === id);
      if (!current) throw new NotFound({ status: 404, code: 'not_found', message: `pipeline "${id}${sdkText.wasNotFound}` });
      etag = `"${current.revision ?? 1}"`;
    }
    return this.call<PipelineVersion>('POST', `/v1/pipelines/${seg(id)}/versions`, { body, etag, idempotencyKey: options.idempotencyKey });
  }

  async getVersion(id: string, version: string): Promise<PipelineVersion> {
    return this.call<PipelineVersion>('GET', `/v1/pipelines/${seg(id)}/versions/${seg(version)}`);
  }

  /** Edits a version that's still drafted. */
  async editVersion(id: string, version: string, body: PipelineDraftRequest, options: WriteOptions = {}): Promise<PipelineVersion> {
    const path = `/v1/pipelines/${seg(id)}/versions/${seg(version)}`;
    return this.guarded<PipelineVersion>('POST', path, path, { ...options, body });
  }

  async publish(id: string, version: string, options: WriteOptions = {}): Promise<PipelineVersion> {
    const path = `/v1/pipelines/${seg(id)}/versions/${seg(version)}`;
    return this.guarded<PipelineVersion>('POST', `${path}/publish`, path, options);
  }

  /** Runs version `body.version`; If-Match is the revision of this version. */
  async start(id: string, body: PipelineStartRequest, options: WriteOptions = {}): Promise<PipelineExecution> {
    return this.guarded<PipelineExecution>('POST', `/v1/pipelines/${seg(id)}/executions`, `/v1/pipelines/${seg(id)}/versions/${seg(body.version)}`, { ...options, body });
  }

  async getExecution(executionId: string): Promise<PipelineExecution> {
    return this.call<PipelineExecution>('GET', `/v1/pipelines/executions/${seg(executionId)}`);
  }

  async advance(executionId: string, body: PipelineAdvanceRequest, options: WriteOptions = {}): Promise<PipelineExecution> {
    const path = `/v1/pipelines/executions/${seg(executionId)}`;
    return this.guarded<PipelineExecution>('POST', `${path}/advance`, path, { ...options, body });
  }
}
