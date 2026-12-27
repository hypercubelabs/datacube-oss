import type {
  ActionDefinition, ActionDefinitionRequest, ActionInvocation, ActionProposal, ActionProposalRequest, AnalysisAggregateQuery,
  AnalysisDraftRequest, AnalysisPathQuery, Application, ApplicationVersion, Approval, ObjectAggregateResult, ObjectGeoRequest, ObjectGeoResponse,
  ObjectGraphRequest, ObjectGraphResponse, ObjectPage, ObjectPathResult, ObjectQuery, ObjectRecord, ObjectTypeDetail, ObjectTypeGroup, ObjectTypeGroupRequest,
  ObjectTypeRequest, ObjectTypeSummary, ObjectTypeVersion, OntologyFunction, OntologyFunctionCreate, OntologyFunctionExecution, OntologyFunctionExecutionRequest,
  OntologyFunctionVersion, OntologyFunctionVersionRequest, Relation, RuntimeVersion,
} from '../generated/types.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';
import type { WriteOptions } from './base.ts';

type IdempotencyOption = { idempotencyKey?: string | undefined };

/**
 * * `w.objectTypes`: object types of ontology. Each change publishes a new version (`createVersion`); If-Match
 * is the number of the current published version (`"3"` for `v3`), read of the type when not informed.
 */
export class ObjectTypesService extends Service {
  list(options: ListOptions & { group?: string | undefined; q?: string | undefined } = {}): AsyncGenerator<ObjectTypeSummary, void, undefined> {
    return this.paged<ObjectTypeSummary>('/v1/object-types', options, { group: options.group, q: options.q });
  }

  /** The type with the published version, object count and first page of versions. */
  async get(id: string, options: { limit?: number | undefined; cursor?: string | undefined } = {}): Promise<ObjectTypeDetail> {
    return this.call<ObjectTypeDetail>('GET', `/v1/object-types/${seg(id)}`, { query: { limit: options.limit, cursor: options.cursor } });
  }

  async create(body: ObjectTypeRequest, options: IdempotencyOption = {}): Promise<ObjectTypeVersion> {
    return this.call<ObjectTypeVersion>('POST', '/v1/object-types', { body, idempotencyKey: options.idempotencyKey });
  }

  async createVersion(id: string, body: ObjectTypeRequest, options: WriteOptions = {}): Promise<ObjectTypeVersion> {
    const etag = options.etag ?? `"${(await this.get(id, { limit: 1 })).publishedVersion.ref.version.replace(/^v/, '')}"`;
    return this.call<ObjectTypeVersion>('POST', `/v1/object-types/${seg(id)}/versions`, { body, etag, idempotencyKey: options.idempotencyKey });
  }

  /** `version` as the server returns in `ref.version` (e.g. `v2`). */
  async getVersion(id: string, version: string): Promise<ObjectTypeVersion> {
    return this.call<ObjectTypeVersion>('GET', `/v1/object-types/${seg(id)}/versions/${seg(version)}`);
  }
}

/** `w.objectTypeGroups`: groups that organize object types. */
export class ObjectTypeGroupsService extends Service {
  list(options?: ListOptions): AsyncGenerator<ObjectTypeGroup, void, undefined> {
    return this.paged<ObjectTypeGroup>('/v1/object-type-groups', options);
  }

  async get(id: string): Promise<ObjectTypeGroup> {
    return this.call<ObjectTypeGroup>('GET', `/v1/object-type-groups/${seg(id)}`);
  }

  async create(body: ObjectTypeGroupRequest, options: IdempotencyOption = {}): Promise<ObjectTypeGroup> {
    return this.call<ObjectTypeGroup>('POST', '/v1/object-type-groups', { body, idempotencyKey: options.idempotencyKey });
  }
}

/** `w.objects`: reading objects and relationships, query, aggregation, graph, path and map (all are readings). */
export class ObjectsService extends Service {
  list(type: string, options: ListOptions & { q?: string | undefined } = {}): AsyncGenerator<ObjectRecord, void, undefined> {
    return this.paged<ObjectRecord>('/v1/objects', options, { type, q: options.q });
  }

  async get(id: string): Promise<ObjectRecord> {
    return this.call<ObjectRecord>('GET', `/v1/objects/${seg(id)}`);
  }

  listRelations(id: string, options?: ListOptions): AsyncGenerator<Relation, void, undefined> {
    return this.paged<Relation>(`/v1/objects/${seg(id)}/relations`, options);
  }

  async getRelation(id: string): Promise<Relation> {
    return this.call<Relation>('GET', `/v1/relations/${seg(id)}`);
  }

  /** A query page; the cursor back only goes with the same filter. */
  async query(body: ObjectQuery): Promise<ObjectPage> {
    return this.call<ObjectPage>('POST', '/v1/objects:query', { body });
  }

  async aggregate(body: AnalysisAggregateQuery): Promise<ObjectAggregateResult> {
    return this.call<ObjectAggregateResult>('POST', '/v1/objects:aggregate', { body });
  }

  async graph(body: ObjectGraphRequest): Promise<ObjectGraphResponse> {
    return this.call<ObjectGraphResponse>('POST', '/v1/objects:graph', { body });
  }

  async path(body: AnalysisPathQuery): Promise<ObjectPathResult> {
    return this.call<ObjectPathResult>('POST', '/v1/objects:path', { body });
  }

  async geo(body: ObjectGeoRequest): Promise<ObjectGeoResponse> {
    return this.call<ObjectGeoResponse>('POST', '/v1/objects:geo', { body });
  }
}

/** `w.analyses`: analysis of ontology (as in Quiver), with draft and publication. If-Match = `application.revision`. */
export class AnalysesService extends Service {
  list(options?: ListOptions): AsyncGenerator<Application, void, undefined> {
    return this.paged<Application>('/v1/analyses', options);
  }

  /** The draft. */
  async get(id: string): Promise<ApplicationVersion> {
    return this.call<ApplicationVersion>('GET', `/v1/analyses/${seg(id)}`);
  }

  async getVersion(id: string, version: string): Promise<ApplicationVersion> {
    return this.call<ApplicationVersion>('GET', `/v1/analyses/${seg(id)}/versions/${seg(version)}`);
  }

  async create(body: AnalysisDraftRequest, options: IdempotencyOption = {}): Promise<ApplicationVersion> {
    return this.call<ApplicationVersion>('POST', '/v1/analyses', { body, idempotencyKey: options.idempotencyKey });
  }

  /** Replace the entire draft. */
  async update(id: string, body: AnalysisDraftRequest, options: WriteOptions = {}): Promise<ApplicationVersion> {
    return this.guarded<ApplicationVersion>('PUT', `/v1/analyses/${seg(id)}/draft`, `/v1/analyses/${seg(id)}`, { ...options, body });
  }

  async publish(id: string, options: WriteOptions = {}): Promise<ApplicationVersion> {
    return this.guarded<ApplicationVersion>('POST', `/v1/analyses/${seg(id)}/publish`, `/v1/analyses/${seg(id)}`, options);
  }
}

/** `w.ontologyFunctions`: ontology functions (TypeScript or Python), immutable versions and executions. If-Match = `revision`. */
export class OntologyFunctionsService extends Service {
  /** The server returns them all in one page. */
  list(): AsyncGenerator<OntologyFunction, void, undefined> {
    return this.items<OntologyFunction>('/v1/ontology-functions');
  }

  async get(id: string): Promise<OntologyFunction> {
    return this.call<OntologyFunction>('GET', `/v1/ontology-functions/${seg(id)}`);
  }

  async create(body: OntologyFunctionCreate, options: IdempotencyOption = {}): Promise<OntologyFunction> {
    return this.call<OntologyFunction>('POST', '/v1/ontology-functions', { body, idempotencyKey: options.idempotencyKey });
  }

  /** Posts a version (code and signature). */
  async publish(id: string, body: OntologyFunctionVersionRequest, options: WriteOptions = {}): Promise<OntologyFunctionVersion> {
    return this.guarded<OntologyFunctionVersion>('POST', `/v1/ontology-functions/${seg(id)}/versions`, `/v1/ontology-functions/${seg(id)}`, { ...options, body });
  }

  listVersions(id: string): AsyncGenerator<OntologyFunctionVersion, void, undefined> {
    return this.items<OntologyFunctionVersion>(`/v1/ontology-functions/${seg(id)}/versions`);
  }

  async getVersion(id: string, version: string): Promise<OntologyFunctionVersion> {
    return this.call<OntologyFunctionVersion>('GET', `/v1/ontology-functions/${seg(id)}/versions/${seg(version)}`);
  }

  /** Request execution (202); follow with `getExecution`. */
  async execute(id: string, body: OntologyFunctionExecutionRequest, options: WriteOptions = {}): Promise<OntologyFunctionExecution> {
    return this.guarded<OntologyFunctionExecution>('POST', `/v1/ontology-functions/${seg(id)}/executions`, `/v1/ontology-functions/${seg(id)}`, { ...options, body });
  }

  async getExecution(executionId: string): Promise<OntologyFunctionExecution> {
    return this.call<OntologyFunctionExecution>('GET', `/v1/ontology-function-executions/${seg(executionId)}`);
  }
}

/** `w.runtimes`: running environments available for functions and notebooks. */
export class RuntimesService extends Service {
  list(): AsyncGenerator<RuntimeVersion, void, undefined> {
    return this.items<RuntimeVersion>('/v1/runtimes');
  }

  async get(name: string, version: string): Promise<RuntimeVersion> {
    return this.call<RuntimeVersion>('GET', `/v1/runtimes/${seg(name)}/versions/${seg(version)}`);
  }
}

/** `w.actionDefinitions`: ontology action types. Create with the same id publishes a new revision (optional If-Match). */
export class ActionDefinitionsService extends Service {
  list(options?: ListOptions): AsyncGenerator<ActionDefinition, void, undefined> {
    return this.paged<ActionDefinition>('/v1/action-definitions', options);
  }

  async get(id: string): Promise<ActionDefinition> {
    return this.call<ActionDefinition>('GET', `/v1/action-definitions/${seg(id)}`);
  }

  async create(body: ActionDefinitionRequest, options: WriteOptions = {}): Promise<ActionDefinition> {
    return this.call<ActionDefinition>('POST', '/v1/action-definitions', { body, ...options });
  }
}

/**
 * * `w.actionProposals`: proposals for action (previously effects). Approving and executing do not accept token as a rule
 * (platform/api/src/api-token-policy.ts): the decision is always of a person on screen.
 */
export class ActionProposalsService extends Service {
  list(options: ListOptions & { state?: ActionProposal['state'] | undefined; mine?: boolean | undefined } = {}): AsyncGenerator<ActionProposal, void, undefined> {
    return this.paged<ActionProposal>('/v1/action-proposals', options, { state: options.state, mine: options.mine === undefined ? undefined : String(options.mine) });
  }

  async get(id: string): Promise<ActionProposal> {
    return this.call<ActionProposal>('GET', `/v1/action-proposals/${seg(id)}`);
  }

  async create(body: ActionProposalRequest, options: IdempotencyOption = {}): Promise<ActionProposal> {
    return this.call<ActionProposal>('POST', '/v1/action-proposals', { body, idempotencyKey: options.idempotencyKey });
  }
}

/** `w.approvals` (reading of decisions) and `w.actionInvocations` (state of an action execution). */
export class ApprovalsService extends Service {
  list(options?: ListOptions): AsyncGenerator<Approval, void, undefined> {
    return this.paged<Approval>('/v1/approvals', options);
  }

  async get(id: string): Promise<Approval> {
    return this.call<Approval>('GET', `/v1/approvals/${seg(id)}`);
  }
}

export class ActionInvocationsService extends Service {
  async get(id: string): Promise<ActionInvocation> {
    return this.call<ActionInvocation>('GET', `/v1/action-invocations/${seg(id)}`);
  }
}

