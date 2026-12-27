import {sdkText} from '../strings.ts';
import type {
  AccessRequestDestinations, AccessRequestDestinationsRequest, AuditEvent, CertificationRequest, DataClassificationAutoTagging, DataClassificationAutoTaggingRequest,
  DataClassificationBatchRequest, DataClassificationCatalogPage, DataClassificationClassDetail, DataClassificationConfig, DataClassificationConfigRequest,
  DataClassificationDetection, DataClassificationResultPage, DataClassificationScan, DataClassificationScanRequest, DataClassifier, DataClassifierPreview,
  DataClassifierRequest, DataPolicy, DataPolicyRequest, Function as CatalogFunction, FunctionRequest, GovernedTag, GovernedTagDetail, GovernedTagRequest,
  GroupNesting, JobOutputTables, ObjectCertification, ObjectTagKeys, ObjectTags, ObjectTagsRequest, PolicySqlPreview, Preferences, PreferencesRequest,
  QualityBatchRequest, QualityBatchResult, QualityHealthRequest, QualityHealthResponse, QualityIncident, QualityOverview, QualityProfileMetrics,
  QualityProfileMonitor, QualityProfileMonitorRequest, QualityProfileRefresh, QualitySchemaMonitor, QualitySchemaMonitorRequest, QualitySchemaSummary,
  QualityTableDetail, SqlCommandRequest, SqlCommandResult, TagAutomation, TagAutomationDescribeRequest, TagAutomationDraft, TagAutomationRequest, TagAutomationRun,
  WorkspaceSettings, WorkspaceSettingsRequest,
} from '../generated/types.ts';
import { NotFound } from '../errors.ts';
import { Service, seg, splitName } from './base.ts';
import type { WriteOptions } from './base.ts';

type IdempotencyOption = { idempotencyKey?: string | undefined };
type Scope = { catalog?: string | undefined; schema?: string | undefined };

/** Name `catalogo.schema.tabela` (or `catalogo.schema`) in a single segment, as the server waits in `{fullName}`. */
const full = (name: string, parts: 2 | 3): string => seg(splitName(name, parts, parts === 3 ? sdkText.catalogSchemaTable : sdkText.catalogSchema).join('.'));

/**
 * * `w.dataQuality`: quality monitoring by schema (identity detection), overview, incidents and table health. Activate a
 * schema that has not yet monitor uses If-Match `"0"`; SDK discovers this on its own.
 */
export class DataQualityService extends Service {
  async getSchemaMonitor(schema: string): Promise<QualitySchemaMonitor> {
    return this.call<QualitySchemaMonitor>('GET', `/v1/data-quality/schemas/${full(schema, 2)}`);
  }

  /** Create or replace the schema monitor. */
  async setSchemaMonitor(schema: string, body: QualitySchemaMonitorRequest, options: WriteOptions = {}): Promise<QualitySchemaMonitor> {
    let etag = options.etag;
    if (!etag) {
      try { etag = `"${(await this.getSchemaMonitor(schema)).revision}"`; } catch (e) { if (e instanceof NotFound) etag = '"0"'; else throw e; }
    }
    return this.call<QualitySchemaMonitor>('PUT', `/v1/data-quality/schemas/${full(schema, 2)}`, { body, etag, idempotencyKey: options.idempotencyKey });
  }

  async deleteSchemaMonitor(schema: string, options: WriteOptions = {}): Promise<void> {
    const path = `/v1/data-quality/schemas/${full(schema, 2)}`;
    await this.guarded('DELETE', path, path, options);
  }

  /** The catalog schemas with the monitoring status. */
  async listCatalogSchemas(catalog: string): Promise<QualitySchemaSummary[]> {
    return (await this.call<{ items: QualitySchemaSummary[] }>('GET', `/v1/data-quality/catalogs/${seg(catalog)}/schemas`)).items;
  }

  /** Activates the same configuration in several schemas of the catalog at once. */
  async setCatalogSchemas(catalog: string, body: QualityBatchRequest, options: IdempotencyOption = {}): Promise<QualityBatchResult> {
    return this.call<QualityBatchResult>('PUT', `/v1/data-quality/catalogs/${seg(catalog)}/schemas`, { body, idempotencyKey: options.idempotencyKey });
  }

  async overview(scope: Scope = {}): Promise<QualityOverview> {
    return this.call<QualityOverview>('GET', '/v1/data-quality/overview', { query: { catalog: scope.catalog, schema: scope.schema } });
  }

  async listIncidents(filter: Scope & { status?: 'unhealthy' | 'healthy' | 'error' | undefined } = {}): Promise<QualityIncident[]> {
    return (await this.call<{ items: QualityIncident[] }>('GET', '/v1/data-quality/incidents', { query: { catalog: filter.catalog, schema: filter.schema, status: filter.status } })).items;
  }

  async listResolvedIncidents(scope: Scope = {}): Promise<QualityIncident[]> {
    return (await this.call<{ items: QualityIncident[] }>('GET', '/v1/data-quality/incidents/resolved', { query: { catalog: scope.catalog, schema: scope.schema } })).items;
  }

  /** Take over the table incident (stay with you). */
  async assignIncident(tableId: string, options: IdempotencyOption = {}): Promise<QualityIncident> {
    return this.call<QualityIncident>('POST', `/v1/data-quality/incidents/${seg(tableId)}:assign`, { idempotencyKey: options.idempotencyKey });
  }

  /** Discard the table incident. */
  async dismissIncident(tableId: string, options: IdempotencyOption = {}): Promise<QualityIncident> {
    return this.call<QualityIncident>('POST', `/v1/data-quality/incidents/${seg(tableId)}:dismiss`, { idempotencyKey: options.idempotencyKey });
  }

  async getTable(table: string): Promise<QualityTableDetail> {
    return this.call<QualityTableDetail>('GET', `/v1/data-quality/tables/${full(table, 3)}`);
  }

  /** Health of various tables (`catalogo.schema.tabela`) in a call. */
  async health(body: QualityHealthRequest): Promise<QualityHealthResponse> {
    return this.call<QualityHealthResponse>('POST', '/v1/data-quality/health', { body });
  }

  /** Tables that the job wrote, with the health of each one. */
  async jobOutputTables(jobId: string): Promise<JobOutputTables['items']> {
    return (await this.call<JobOutputTables>('GET', `/v1/jobs/${seg(jobId)}/output-tables`)).items;
  }
}

/** `w.qualityMonitors`: Profile monitor of a table, with the names of Databricks SDK (create/get/update/delete/runRefresh/listRefreshes). */
export class QualityMonitorsService extends Service {
  #path(table: string): string {
    return `/v1/data-quality/tables/${full(table, 3)}/monitor`;
  }

  async get(table: string): Promise<QualityProfileMonitor> {
    return this.call<QualityProfileMonitor>('GET', this.#path(table));
  }

  async create(table: string, body: QualityProfileMonitorRequest, options: IdempotencyOption = {}): Promise<QualityProfileMonitor> {
    return this.call<QualityProfileMonitor>('POST', this.#path(table), { body, idempotencyKey: options.idempotencyKey });
  }

  async update(table: string, body: QualityProfileMonitorRequest, options: WriteOptions = {}): Promise<QualityProfileMonitor> {
    return this.guarded<QualityProfileMonitor>('PUT', this.#path(table), this.#path(table), { ...options, body });
  }

  async delete(table: string, options: WriteOptions = {}): Promise<void> {
    await this.guarded('DELETE', this.#path(table), this.#path(table), options);
  }

  async runRefresh(table: string, options: IdempotencyOption = {}): Promise<QualityProfileRefresh> {
    return this.call<QualityProfileRefresh>('POST', `${this.#path(table)}/refreshes`, { idempotencyKey: options.idempotencyKey });
  }

  async listRefreshes(table: string): Promise<QualityProfileRefresh[]> {
    return (await this.call<{ items: QualityProfileRefresh[] }>('GET', `${this.#path(table)}/refreshes`)).items;
  }

  /** Profile metrics (`profile`) or deviation metrics (`drift`); without `refresh`, the latest update. */
  async getMetrics(table: string, options: { kind?: 'profile' | 'drift' | undefined; refresh?: string | undefined } = {}): Promise<QualityProfileMetrics> {
    return this.call<QualityProfileMetrics>('GET', `${this.#path(table)}/metrics`, { query: { kind: options.kind, refresh: options.refresh } });
  }
}

/** `w.dataClassification`: Automatic classification of sensitive data by catalog, results, detections and scans. */
export class DataClassificationService extends Service {
  async getCatalogConfig(catalog: string): Promise<DataClassificationConfig> {
    return this.call<DataClassificationConfig>('GET', `/v1/catalogs/${seg(catalog)}/data-classification`);
  }

  /** Catalog configuration; a catalog never configured has revision 0. */
  async updateCatalogConfig(catalog: string, body: DataClassificationConfigRequest, options: WriteOptions = {}): Promise<DataClassificationConfig> {
    const path = `/v1/catalogs/${seg(catalog)}/data-classification`;
    return this.guarded<DataClassificationConfig>('PUT', path, path, { ...options, body });
  }

  async listCatalogs(): Promise<DataClassificationCatalogPage['items']> {
    return (await this.call<DataClassificationCatalogPage>('GET', '/v1/data-classification/catalogs')).items;
  }

  /** Turn on or off multiple catalogs at once. */
  async setCatalogs(body: DataClassificationBatchRequest, options: IdempotencyOption = {}): Promise<DataClassificationCatalogPage['items']> {
    return (await this.call<DataClassificationCatalogPage>('POST', '/v1/data-classification/catalogs', { body, idempotencyKey: options.idempotencyKey })).items;
  }

  async results(filter: { catalog?: string | undefined; framework?: string | undefined } = {}): Promise<DataClassificationResultPage> {
    return this.call<DataClassificationResultPage>('GET', '/v1/data-classification/results', { query: { catalog: filter.catalog, framework: filter.framework } });
  }

  /** Detail of a class (`class.email`, `custom:<id>`): columns detected and historical. */
  async getClass(classKey: string, options: { catalog?: string | undefined } = {}): Promise<DataClassificationClassDetail> {
    return this.call<DataClassificationClassDetail>('GET', `/v1/data-classification/results/${seg(classKey)}`, { query: { catalog: options.catalog } });
  }

  async setAutoTagging(classKey: string, body: DataClassificationAutoTaggingRequest, options: IdempotencyOption = {}): Promise<DataClassificationAutoTagging> {
    return this.call<DataClassificationAutoTagging>('PUT', `/v1/data-classification/auto-tagging/${seg(classKey)}`, { body, idempotencyKey: options.idempotencyKey });
  }

  async excludeDetection(detectionId: string, options: IdempotencyOption = {}): Promise<DataClassificationDetection> {
    return this.call<DataClassificationDetection>('POST', `/v1/data-classification/detections/${seg(detectionId)}/exclude`, { idempotencyKey: options.idempotencyKey });
  }

  async reviewDetection(detectionId: string, status: DataClassificationDetection['reviewStatus'], options: IdempotencyOption = {}): Promise<DataClassificationDetection> {
    return this.call<DataClassificationDetection>('PUT', `/v1/data-classification/detections/${seg(detectionId)}/review`, { body: { status }, idempotencyKey: options.idempotencyKey });
  }

  async startScan(body: DataClassificationScanRequest = {}, options: IdempotencyOption = {}): Promise<DataClassificationScan> {
    return this.call<DataClassificationScan>('POST', '/v1/data-classification/scans', { body, idempotencyKey: options.idempotencyKey });
  }

  async listScans(filter: { catalog?: string | undefined; status?: 'queued' | 'running' | 'succeeded' | 'failed' | 'error' | undefined } = {}): Promise<DataClassificationScan[]> {
    return (await this.call<{ items: DataClassificationScan[] }>('GET', '/v1/data-classification/scans', { query: { catalog: filter.catalog, status: filter.status } })).items;
  }
}

/** `w.dataClassifiers`: Custom classifiers (detect rules that apply a tag). */
export class DataClassifiersService extends Service {
  async list(options: { tag?: string | undefined } = {}): Promise<DataClassifier[]> {
    return (await this.call<{ items: DataClassifier[] }>('GET', '/v1/data-classification/classifiers', { query: { tag: options.tag } })).items;
  }

  async get(id: string): Promise<DataClassifier> {
    return this.call<DataClassifier>('GET', `/v1/data-classification/classifiers/${seg(id)}`);
  }

  /** Shows what the classifier would detect without recording. */
  async preview(body: DataClassifierRequest, options: IdempotencyOption = {}): Promise<DataClassifierPreview> {
    return this.call<DataClassifierPreview>('POST', '/v1/data-classification/classifiers/preview', { body, idempotencyKey: options.idempotencyKey });
  }

  async create(body: DataClassifierRequest, options: IdempotencyOption = {}): Promise<DataClassifier> {
    return this.call<DataClassifier>('POST', '/v1/data-classification/classifiers', { body, idempotencyKey: options.idempotencyKey });
  }

  async update(id: string, body: DataClassifierRequest, options: WriteOptions = {}): Promise<DataClassifier> {
    const path = `/v1/data-classification/classifiers/${seg(id)}`;
    return this.guarded<DataClassifier>('PUT', path, path, { ...options, body });
  }

  async delete(id: string, options: WriteOptions = {}): Promise<void> {
    const path = `/v1/data-classification/classifiers/${seg(id)}`;
    await this.guarded('DELETE', path, path, options);
  }
}

/**
 * * `w.policies`: Data policies (line filter, column mask, grant and deny) on a securable. The server
 * does not have GET per id: without `etag`, `update` seeks the policy in the body's secure list; `delete` requires `etag`.
 */
export class PoliciesService extends Service {
  async list(securable: string, options: { includeInherited?: boolean | undefined; type?: DataPolicy['type'] | undefined } = {}): Promise<DataPolicy[]> {
    const query = { securable, includeInherited: options.includeInherited === undefined ? undefined : String(options.includeInherited), type: options.type };
    return (await this.call<{ items: DataPolicy[] }>('GET', '/v1/policies', { query })).items;
  }

  async create(body: DataPolicyRequest, options: IdempotencyOption = {}): Promise<DataPolicy> {
    return this.call<DataPolicy>('POST', '/v1/policies', { body, idempotencyKey: options.idempotencyKey });
  }

  async update(id: string, body: DataPolicyRequest, options: WriteOptions = {}): Promise<DataPolicy> {
    let etag = options.etag;
    if (!etag) {
      const found = (await this.list((body as { securable: string }).securable)).find(p => (p as { id?: string }).id === id) as { revision?: number } | undefined;
      if (!found || typeof found.revision !== 'number') throw new NotFound({ status: 404, code: 'not_found', message: `${sdkText.policy}${id}${sdkText.wasNotFoundIn}${(body as { securable: string }).securable}` });
      etag = `"${found.revision}"`;
    }
    return this.call<DataPolicy>('PUT', `/v1/policies/${seg(id)}`, { body, etag, idempotencyKey: options.idempotencyKey });
  }

  async delete(id: string, options: WriteOptions & { etag: string }): Promise<void> {
    await this.call('DELETE', `/v1/policies/${seg(id)}`, { etag: options.etag, idempotencyKey: options.idempotencyKey });
  }

  /** The SQL equivalent to the policy (CREATE POLICY ...), without recording. */
  async previewSql(body: DataPolicyRequest, options: IdempotencyOption = {}): Promise<PolicySqlPreview> {
    return this.call<PolicySqlPreview>('POST', '/v1/policies:preview-sql', { body, idempotencyKey: options.idempotencyKey });
  }
}

/** `w.governedTags`: governed tags (key, allowed values, who can assign, propagation). */
export class GovernedTagsService extends Service {
  async list(options: { type?: 'all' | 'system' | 'user' | undefined; q?: string | undefined } = {}): Promise<GovernedTag[]> {
    return (await this.call<{ items: GovernedTag[] }>('GET', '/v1/governed-tags', { query: { type: options.type, q: options.q } })).items;
  }

  /** The tag with the first page of the marked assets. */
  async get(id: string, options: { limit?: number | undefined; cursor?: string | undefined } = {}): Promise<GovernedTagDetail> {
    return this.call<GovernedTagDetail>('GET', `/v1/governed-tags/${seg(id)}`, { query: { limit: options.limit, cursor: options.cursor } });
  }

  async create(body: GovernedTagRequest, options: IdempotencyOption = {}): Promise<GovernedTag> {
    return this.call<GovernedTag>('POST', '/v1/governed-tags', { body, idempotencyKey: options.idempotencyKey });
  }

  async update(id: string, body: GovernedTagRequest, options: WriteOptions = {}): Promise<GovernedTag> {
    const path = `/v1/governed-tags/${seg(id)}`;
    return this.guarded<GovernedTag>('PUT', path, path, { ...options, body });
  }

  async delete(id: string, options: WriteOptions = {}): Promise<void> {
    const path = `/v1/governed-tags/${seg(id)}`;
    await this.guarded('DELETE', path, path, options);
  }
}

/** `w.functions`: Catalog SQL functions (`catalogo.schema.funcao`), such as `w.functions` of Datacube Catalog. */
export class FunctionsService extends Service {
  async list(catalog: string, schema: string): Promise<CatalogFunction[]> {
    return (await this.call<{ items: CatalogFunction[] }>('GET', '/v1/functions', { query: { catalog, schema } })).items;
  }

  #path(name: string): string {
    return `/v1/functions/${splitName(name, 3, sdkText.catalogSchemaFunction).map(seg).join('/')}`;
  }

  async get(name: string): Promise<CatalogFunction> {
    return this.call<CatalogFunction>('GET', this.#path(name));
  }

  /** Create (PUT without If-Match); refuse if already exists. */
  async create(name: string, body: FunctionRequest, options: IdempotencyOption = {}): Promise<CatalogFunction> {
    return this.call<CatalogFunction>('PUT', this.#path(name), { body, idempotencyKey: options.idempotencyKey });
  }

  async update(name: string, body: FunctionRequest, options: WriteOptions = {}): Promise<CatalogFunction> {
    return this.guarded<CatalogFunction>('PUT', this.#path(name), this.#path(name), { ...options, body });
  }

  async delete(name: string, options: WriteOptions = {}): Promise<void> {
    await this.guarded('DELETE', this.#path(name), this.#path(name), options);
  }
}

/** `w.sqlCommands`: SQL governance commands (GRANT, REVOKE, SET TAG, CREATE POLICY, ...); queries go by `w.sql`. */
export class SqlCommandsService extends Service {
  async run(body: SqlCommandRequest, options: IdempotencyOption = {}): Promise<SqlCommandResult> {
    return this.call<SqlCommandResult>('POST', '/v1/sql-commands', { body, idempotencyKey: options.idempotencyKey });
  }
}

/** `w.groupNesting`: group within group. Workspace administrator only saves. */
export class GroupNestingService extends Service {
  async list(): Promise<GroupNesting[]> {
    return (await this.call<{ items: GroupNesting[] }>('GET', '/v1/group-nesting')).items;
  }

  async add(parent: string, child: string, options: IdempotencyOption = {}): Promise<GroupNesting> {
    return this.call<GroupNesting>('PUT', `/v1/group-nesting/${seg(parent)}/${seg(child)}`, { idempotencyKey: options.idempotencyKey });
  }

  async remove(parent: string, child: string, options: IdempotencyOption = {}): Promise<void> {
    await this.call('DELETE', `/v1/group-nesting/${seg(parent)}/${seg(child)}`, { idempotencyKey: options.idempotencyKey });
  }
}

/** `w.tagAutomations`: rules that apply or remove tags in tables and volumes. No GET per id: revision comes from the list. */
export class TagAutomationsService extends Service {
  async list(): Promise<TagAutomation[]> {
    return (await this.call<{ items: TagAutomation[] }>('GET', '/v1/tag-automations')).items;
  }

  async #etag(id: string, etag: string | undefined): Promise<string> {
    if (etag) return etag;
    const found = (await this.list()).find(a => a.id === id);
    if (!found) throw new NotFound({ status: 404, code: 'not_found', message: `${sdkText.tagAutomation}${id}${sdkText.wasNotFound}` });
    return `"${found.revision}"`;
  }

  async create(body: TagAutomationRequest, options: IdempotencyOption = {}): Promise<TagAutomation> {
    return this.call<TagAutomation>('POST', '/v1/tag-automations', { body, idempotencyKey: options.idempotencyKey });
  }

  async update(id: string, body: TagAutomationRequest, options: WriteOptions = {}): Promise<TagAutomation> {
    return this.call<TagAutomation>('PUT', `/v1/tag-automations/${seg(id)}`, { body, etag: await this.#etag(id, options.etag), idempotencyKey: options.idempotencyKey });
  }

  async delete(id: string, options: WriteOptions = {}): Promise<void> {
    await this.call('DELETE', `/v1/tag-automations/${seg(id)}`, { etag: await this.#etag(id, options.etag), idempotencyKey: options.idempotencyKey });
  }

  /** Run now, off schedule. */
  async run(id: string, options: IdempotencyOption = {}): Promise<TagAutomationRun> {
    return this.call<TagAutomationRun>('POST', `/v1/tag-automations/${seg(id)}/run`, { idempotencyKey: options.idempotencyKey });
  }

  /** Tess turns a text description into an automation draft (do not record). */
  async describe(body: TagAutomationDescribeRequest, options: IdempotencyOption = {}): Promise<TagAutomationDraft> {
    return this.call<TagAutomationDraft>('POST', '/v1/tag-automations:describe', { body, idempotencyKey: options.idempotencyKey });
  }
}

/** `w.tags`: tags from any object (`catalog`, `schema`, `dataset`, `column`, `volume`, `notebook`, ...). `set` replaces the entire list. */
export class TagsService extends Service {
  async listKeys(options: { prefix?: string | undefined } = {}): Promise<ObjectTagKeys['items']> {
    return (await this.call<ObjectTagKeys>('GET', '/v1/tags/keys', { query: { prefix: options.prefix } })).items;
  }

  async get(kind: string, id: string, options: { includeInherited?: boolean | undefined } = {}): Promise<ObjectTags> {
    return this.call<ObjectTags>('GET', `/v1/tags/${seg(kind)}/${seg(id)}`, { query: { includeInherited: options.includeInherited === undefined ? undefined : String(options.includeInherited) } });
  }

  async set(kind: string, id: string, tags: ObjectTagsRequest['tags'], options: WriteOptions = {}): Promise<ObjectTags> {
    const path = `/v1/tags/${seg(kind)}/${seg(id)}`;
    return this.guarded<ObjectTags>('PUT', path, path, { ...options, body: { tags } });
  }
}

/** `w.certification`: certificate seal or obsolete of an object. */
export class CertificationService extends Service {
  async get(kind: string, id: string): Promise<ObjectCertification> {
    return this.call<ObjectCertification>('GET', `/v1/certification/${seg(kind)}/${seg(id)}`);
  }

  async set(kind: string, id: string, certification: CertificationRequest['certification'], options: WriteOptions = {}): Promise<ObjectCertification> {
    const path = `/v1/certification/${seg(kind)}/${seg(id)}`;
    return this.guarded<ObjectCertification>('PUT', path, path, { ...options, body: { certification } });
  }
}

/** `w.accessRequestDestinations`: where requests for access to an object go. */
export class AccessRequestDestinationsService extends Service {
  async get(kind: string, id: string): Promise<AccessRequestDestinations> {
    return this.call<AccessRequestDestinations>('GET', `/v1/access-request-destinations/${seg(kind)}/${seg(id)}`);
  }

  async update(kind: string, id: string, body: AccessRequestDestinationsRequest, options: WriteOptions = {}): Promise<AccessRequestDestinations> {
    const path = `/v1/access-request-destinations/${seg(kind)}/${seg(id)}`;
    return this.guarded<AccessRequestDestinations>('PUT', path, path, { ...options, body });
  }
}

/** `w.audit`: an audit trail event. */
export class AuditService extends Service {
  async get(id: string): Promise<AuditEvent> {
    return this.call<AuditEvent>('GET', `/v1/audit/${seg(id)}`);
  }
}

/** `w.preferences` (user's own) and `w.workspaceSettings` (administrator only). */
export class PreferencesService extends Service {
  async get(): Promise<Preferences> {
    return this.call<Preferences>('GET', '/v1/preferences');
  }

  async update(body: PreferencesRequest, options: WriteOptions = {}): Promise<Preferences> {
    return this.guarded<Preferences>('PUT', '/v1/preferences', '/v1/preferences', { ...options, body });
  }
}

export class WorkspaceSettingsService extends Service {
  async get(): Promise<WorkspaceSettings> {
    return this.call<WorkspaceSettings>('GET', '/v1/workspace-settings');
  }

  async update(body: WorkspaceSettingsRequest, options: WriteOptions = {}): Promise<WorkspaceSettings> {
    return this.guarded<WorkspaceSettings>('PUT', '/v1/workspace-settings', '/v1/workspace-settings', { ...options, body });
  }
}
