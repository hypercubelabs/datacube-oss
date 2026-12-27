import type { AccessTokenCreate, AccessTokenCreated, AccessTokenPage, DatabaseConnection, DatabaseConnectionRequest, DatabaseOperation, DatabaseSchemaPage, DatabaseTablePage, ItemPermissions, NotificationDelivery, NotificationDestination, NotificationDestinationCreate, NotificationDestinationUpdate, PermissionsRequest, ServicePrincipal, TessAgent, TessAgentConversation, TessAgentDefinition, TessAgentFeedbackRequest, TessAgentMessage, TessAgentMessageStatus, TessAgentResult, DatabaseIngestionRequest } from '../generated/types.ts';
import type { TessAgentMessageEvent } from '../generated/types.ts';
import type {TessAgentConversationSummary} from '../generated/types.ts';
import { errorFromResponse } from '../errors.ts';
import type { ListOptions } from '../pagination.ts';
import {paginate} from '../pagination.ts';
import { Service, seg } from './base.ts';
import type { Item } from './base.ts';

type EtagOption = { etag?: string | undefined };

/** `w.permissions`: permissions for an item. If-Match is `etag` (hash) returned by GET. */
export class PermissionsService extends Service {
  async get(kind: ItemPermissions['kind'], id: string): Promise<ItemPermissions> {
    return (await this.client.request<ItemPermissions>({ method: 'GET', path: `/v1/permissions/${seg(kind)}/${seg(id)}` })).data;
  }

  async set(kind: ItemPermissions['kind'], id: string, body: PermissionsRequest, options: EtagOption = {}): Promise<ItemPermissions> {
    const path = `/v1/permissions/${seg(kind)}/${seg(id)}`;
    return (await this.client.request<ItemPermissions>({ method: 'PUT', path, body, etag: await this.resolveEtag(options.etag, path) })).data;
  }
}

/**
 * * `w.tokens`: personal tokens. Only `list` works with token: the server refuses as a rule (403) create or revoke credentials
 * using a token (platform/api/src/api-token-policy.ts). `create` and `delete` exist for SDK to return this refusal.
 */
export class TokensService extends Service {
  list(options?: ListOptions): AsyncGenerator<Item<AccessTokenPage>, void, undefined> {
    return this.paged<Item<AccessTokenPage>>('/v1/access-tokens', options);
  }

  async create(body: AccessTokenCreate): Promise<AccessTokenCreated> {
    return (await this.client.request<AccessTokenCreated>({ method: 'POST', path: '/v1/access-tokens', body })).data;
  }

  async delete(id: string, options: EtagOption = {}): Promise<void> {
    let etag = options.etag;
    if (!etag) for await (const t of this.list()) if ((t as { id: string }).id === id) etag = (t as { etag?: string }).etag;
    await this.client.request({ method: 'DELETE', path: `/v1/access-tokens/${seg(id)}`, ...(etag ? { etag } : {}) });
  }
}

/** `w.servicePrincipals`: service accounts (reading; writing is refused for token). */
export class ServicePrincipalsService extends Service {
  list(options?: ListOptions): AsyncGenerator<ServicePrincipal, void, undefined> {
    return this.paged<ServicePrincipal>('/v1/service-principals', options);
  }

  async get(id: string): Promise<ServicePrincipal> {
    return (await this.client.request<ServicePrincipal>({ method: 'GET', path: `/v1/service-principals/${seg(id)}` })).data;
  }

  /** Tokens from the service account (read only with token; issue and revoke is on screen). */
  listTokens(id: string, options?: ListOptions): AsyncGenerator<Item<AccessTokenPage>, void, undefined> {
    return this.paged<Item<AccessTokenPage>>(`/v1/service-principals/${seg(id)}/tokens`, options);
  }
}

/** `w.notificationDestinations`. */
export class NotificationDestinationsService extends Service {
  list(options?: ListOptions): AsyncGenerator<NotificationDestination, void, undefined> {
    return this.paged<NotificationDestination>('/v1/notification-destinations', options);
  }

  async get(id: string): Promise<NotificationDestination> {
    return (await this.client.request<NotificationDestination>({ method: 'GET', path: `/v1/notification-destinations/${seg(id)}` })).data;
  }

  async create(body: NotificationDestinationCreate): Promise<NotificationDestination> {
    return (await this.client.request<NotificationDestination>({ method: 'POST', path: '/v1/notification-destinations', body })).data;
  }

  async update(id: string, body: NotificationDestinationUpdate, options: EtagOption = {}): Promise<NotificationDestination> {
    const path = `/v1/notification-destinations/${seg(id)}`;
    return (await this.client.request<NotificationDestination>({ method: 'PUT', path, body, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  async delete(id: string, options: EtagOption = {}): Promise<void> {
    const path = `/v1/notification-destinations/${seg(id)}`;
    await this.client.request({ method: 'DELETE', path, etag: await this.resolveEtag(options.etag, path) });
  }

  async test(id: string, options: EtagOption = {}): Promise<NotificationDelivery> {
    const path = `/v1/notification-destinations/${seg(id)}`;
    return (await this.client.request<NotificationDelivery>({ method: 'POST', path: `${path}/test`, etag: await this.resolveEtag(options.etag, path) })).data;
  }
}

/** `w.connections`: Database connections (/v1/database-connections). */
export class ConnectionsService extends Service {
  list(options?: ListOptions): AsyncGenerator<DatabaseConnection, void, undefined> {
    return this.paged<DatabaseConnection>('/v1/database-connections', options);
  }

  async get(id: string): Promise<DatabaseConnection> {
    return (await this.client.request<DatabaseConnection>({ method: 'GET', path: `/v1/database-connections/${seg(id)}` })).data;
  }

  async create(body: DatabaseConnectionRequest): Promise<DatabaseConnection> {
    return (await this.client.request<DatabaseConnection>({ method: 'POST', path: '/v1/database-connections', body })).data;
  }

  /** Tests connection (asynchronous operation: returns accepted DatabaseOperation). */
  async test(id: string, options: EtagOption = {}): Promise<DatabaseOperation> {
    const path = `/v1/database-connections/${seg(id)}`;
    return (await this.client.request<DatabaseOperation>({ method: 'POST', path: `${path}/test`, body: {}, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  listSchemas(id: string, options?: ListOptions): AsyncGenerator<Item<DatabaseSchemaPage>, void, undefined> {
    return this.paged<Item<DatabaseSchemaPage>>(`/v1/database-connections/${seg(id)}/schemas`, options);
  }

  listTables(id: string, options: ListOptions & { schema?: string | undefined } = {}): AsyncGenerator<Item<DatabaseTablePage>, void, undefined> {
    return this.paged<Item<DatabaseTablePage>>(`/v1/database-connections/${seg(id)}/tables`, options, { schema: options.schema });
  }
  /** Change the password stored in the vault. */
  async setPassword(id: string, password: string, options: EtagOption = {}): Promise<DatabaseConnection> {
    const path = `/v1/database-connections/${seg(id)}`;
    return this.guarded<DatabaseConnection>('PUT', `${path}/password`, path, { ...options, body: { password } });
  }

  /** Copy a table from the source database to the catalog (202); follow with `getIngestion`. */
  async startIngestion(id: string, body: DatabaseIngestionRequest, options: EtagOption = {}): Promise<DatabaseOperation> {
    const path = `/v1/database-connections/${seg(id)}`;
    return this.guarded<DatabaseOperation>('POST', `${path}/ingestions`, path, { ...options, body });
  }

  async getIngestion(ingestionId: string): Promise<DatabaseOperation> {
    return this.call<DatabaseOperation>('GET', `/v1/database-ingestions/${seg(ingestionId)}`);
  }
}

/** `w.tessAgents` (equivalent to Tess): agents and conversations. */
export class TessAgentsService extends Service {
  recentConversations(options:ListOptions&{signal?:AbortSignal}={}):AsyncGenerator<TessAgentConversationSummary,void,undefined>{
    return paginate<TessAgentConversationSummary>(async(cursor,limit)=>(await this.client.request<{items:TessAgentConversationSummary[];nextCursor:string|null}>({method:'GET',path:'/v1/tess-conversations',query:{cursor,limit},signal:options.signal})).data,options);
  }
  /** Real steps + confirmed message. No tokens; cancelamento/perda connection never repeat writing. */
  async *sendMessageStream(agentId:string,conversationId:string,prompt:string,options:{etag?:string;idempotencyKey?:string;signal?:AbortSignal}={}):AsyncGenerator<TessAgentMessageEvent>{
    options.signal?.throwIfAborted();
    const path=`/v1/tess-agents/${seg(agentId)}/conversations/${seg(conversationId)}`;
    const etag=await this.resolveEtag(options.etag,path,options.signal);
    options.signal?.throwIfAborted();let message=false,done=false,last=-1;
    const stages=['context_validated','model_pending','response_validated','saving'];
    for await(const raw of this.client.stream({method:'POST',path:path+'/messages',body:{prompt},etag,idempotencyKey:options.idempotencyKey,signal:options.signal})){
      if(!raw||typeof raw!=='object')throw new Error('Invalid Tess event');
      const event=raw as TessAgentMessageEvent;
      if(event.type==='progress'){
        const index=stages.indexOf(event.stage);
        if(message||index<=last)throw new Error('Invalid Tess progress');last=index;
      }else if(event.type==='message'){
        if(message||!event.message||typeof event.message.id!=='string'||typeof event.message.answer!=='string'||!(event.message.sql===null||typeof event.message.sql==='string'))throw new Error('Invalid Tess message');message=true;
      }else if(event.type==='error'){
        if(!event.problem||!Number.isInteger(event.problem.status))throw new Error('Invalid Tess error');
        throw errorFromResponse(event.problem.status,event.problem,{method:'POST',path:path+'/messages',secrets:this.client.config.token?[this.client.config.token]:[]});
      }else if(event.type==='done'){
        if(!message)throw new Error('Missing Tess message');done=true;yield event;break;
      }else throw new Error('Unknown Tess event');
      yield event;
    }
    if(!done)throw new Error('Tess stream interrupted; inspect the conversation before sending another question');
  }

  list(options?: ListOptions): AsyncGenerator<TessAgent, void, undefined> {
    return this.paged<TessAgent>('/v1/tess-agents', options);
  }

  async get(id: string,execution:{signal?:AbortSignal}={}): Promise<TessAgent> {
    return (await this.client.request<TessAgent>({ method: 'GET', path: `/v1/tess-agents/${seg(id)}`,signal:execution.signal })).data;
  }

  /** If-Match is the agent's review. */
  async createConversation(agentId: string, title: string, options: EtagOption = {}): Promise<TessAgentConversation> {
    const path = `/v1/tess-agents/${seg(agentId)}`;
    return (await this.client.request<TessAgentConversation>({ method: 'POST', path: `${path}/conversations`, body: { title }, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  async getConversation(agentId: string, conversationId: string,execution:{signal?:AbortSignal}={}): Promise<TessAgentConversation> {
    return (await this.client.request<TessAgentConversation>({ method: 'GET', path: `/v1/tess-agents/${seg(agentId)}/conversations/${seg(conversationId)}`,signal:execution.signal })).data;
  }

  /** Send a question, If-Match is the review of the conversation. */
  async sendMessage(agentId: string, conversationId: string, prompt: string, options: EtagOption = {}): Promise<TessAgentMessage> {
    const path = `/v1/tess-agents/${seg(agentId)}/conversations/${seg(conversationId)}`;
    return (await this.client.request<TessAgentMessage>({ method: 'POST', path: `${path}/messages`, body: { prompt }, etag: await this.resolveEtag(options.etag, path) })).data;
  }

  async create(body: TessAgentDefinition): Promise<TessAgent> {
    return this.call<TessAgent>('POST', '/v1/tess-agents', { body });
  }

  async update(id: string, body: TessAgentDefinition, options: EtagOption = {}): Promise<TessAgent> {
    const path = `/v1/tess-agents/${seg(id)}`;
    return this.guarded<TessAgent>('PUT', path, path, { ...options, body });
  }

  listConversations(agentId: string, options?: ListOptions): AsyncGenerator<TessAgentConversation, void, undefined> {
    return this.paged<TessAgentConversation>(`/v1/tess-agents/${seg(agentId)}/conversations`, options);
  }

  async getMessage(agentId: string, conversationId: string, messageId: string): Promise<TessAgentMessageStatus> {
    return this.call<TessAgentMessageStatus>('GET', `/v1/tess-agents/${seg(agentId)}/conversations/${seg(conversationId)}/messages/${seg(messageId)}`);
  }

  /** The result (table) of the consultation that the agent has turned to answer. */
  async getMessageResult(agentId: string, conversationId: string, messageId: string, options: { cursor?: string | undefined; limit?: number | undefined } = {}): Promise<TessAgentResult> {
    return this.call<TessAgentResult>('GET', `/v1/tess-agents/${seg(agentId)}/conversations/${seg(conversationId)}/messages/${seg(messageId)}/result`, { query: options });
  }

  async sendFeedback(agentId: string, conversationId: string, messageId: string, rating: TessAgentFeedbackRequest['rating'], options: EtagOption = {}): Promise<TessAgentMessage> {
    const path = `/v1/tess-agents/${seg(agentId)}/conversations/${seg(conversationId)}/messages/${seg(messageId)}`;
    return this.guarded<TessAgentMessage>('PUT', `${path}/feedback`, path, { ...options, body: { rating } });
  }
}
