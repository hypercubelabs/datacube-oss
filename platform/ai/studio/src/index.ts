import { createHash, randomUUID } from 'node:crypto';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ResourceRef, StudioAgent, StudioAgentDefinition, StudioAgentVersion, StudioCitation, StudioSession, StudioStep, StudioTurn, StudioVariableValue, TessAgentSpec, TessInvocation, TessMessageStep } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { bindFunctionConsumer, unbindFunctionConsumer } from '@datacube/functions';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyService } from '@datacube/ontology';
import { decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { TessService } from '@datacube/ai-tess';
import type {EvalCtx,EvalTarget,EvalReceipt,EvalOutput} from '@datacube/ai-tess/evaluation-target';

/** Same format as Tess's "executing with the identity of the person": each call opens the transaction itself. */
export type StudioAuth = <T>(fn: (scope: { session: TenantSession; identity: ResolvedIdentity }) => Promise<T>) => Promise<T>;
type Context = { requestId: string };
export interface StudioOptions {
  policy: DecideOptions;
  tess: Pick<TessService, 'registerForStudio' | 'retireForStudio' | 'createConversation' | 'patchConversation' | 'invoke' | 'getConversation' | 'forgetConversation' | 'readSource' | 'invokeEvaluation' | 'getEvaluationInvocation'>;
  ontology: Pick<OntologyService, 'getObject'>;
}
const hidden = () => new Refusal(404, 'not_found');
const invalid = (field = 'body') => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const etag = (revision: number) => `"${revision}"`;
export function expectedRevision(value: unknown): number {
  if (typeof value !== 'string' || !/^"[1-9][0-9]{0,8}"$/.test(value)) throw invalid('if-match');
  return Number(value.slice(1, -1));
}
const budget = { cpuMillis: 1000, memoryBytes: 1000000, timeoutSeconds: 100, inputBytes: 400000, outputBytes: 32000, egressHosts: [] as string[], maxCalls: 12 };
export const tessAgentIdOf = (agentId: string, version: number) => `studio-${agentId}-v${version}`;
const iso = (value: Date | string) => new Date(value).toISOString();
const maxCalls = { query_objects: 6, semantic_search: 4, call_function: 3, propose_action: 1 } as const;

/** Studio definition -> Tess specification. Every tool is released with the exact scope chosen; nothing else exists for the agent. */
export function specOf(agentId: string, version: number, definition: StudioAgentDefinition): TessAgentSpec {
  const scope: NonNullable<TessAgentSpec['scope']> = { objectTypes: [], indexIds: [], actions: [], functions: [] };
  const tools = new Map<string, number>();
  for (const tool of definition.tools) {
    if (tool.kind === 'objects') { scope.objectTypes!.push(...tool.objectTypes); tools.set('query_objects', maxCalls.query_objects); }
    else if (tool.kind === 'semantic') { scope.indexIds!.push(...tool.indexIds); tools.set('semantic_search', maxCalls.semantic_search); }
    else if (tool.kind === 'function') { scope.functions!.push({ id: tool.functionId, version: tool.version }); tools.set('call_function', maxCalls.call_function); }
    else { scope.actions!.push(...tool.actionIds); tools.set('propose_action', maxCalls.propose_action); }
  }
  const unique = (list: string[]) => [...new Set(list)].slice(0, 8);
  scope.objectTypes = unique(scope.objectTypes!); scope.indexIds = unique(scope.indexIds!); scope.actions = unique(scope.actions!);
  const variables = definition.variables.length ? ` Variáveis de aplicação disponíveis (objetos já no contexto): ${definition.variables.map(v => `${v.name} (${v.description})`).join('; ')}.` : '';
  return {
    id: tessAgentIdOf(agentId, version),
    instructions: `${definition.instructions}${variables} Use apenas as ferramentas registradas; cite o citationId das fontes. Ações só podem ser propostas para aprovação humana.`,
    modelPolicy: definition.modelPolicy, tools: [...tools].map(([name, calls]) => ({ name: name as TessAgentSpec['tools'][number]['name'], maxCalls: calls })),
    scope, maxSteps: 12, maxOutputTokens: 2048, classification: 'internal', policyDocuments: [], memoryExtraction: false,
  };
}

const kindOf = (kind: string): StudioCitation['kind'] => (kind === 'object' ? 'object' : kind === 'dataset' ? 'dataset' : 'document');
export function describeSource(kind: string, content: string): { title: string; excerpt: string } {
  try {
    const value = JSON.parse(content) as { properties?: Record<string, { value?: unknown }> };
    if (value && typeof value === 'object' && value.properties) {
      const entries = Object.entries(value.properties).map(([k, p]) => [k, String(p?.value ?? '')] as const);
      const title = entries.find(([, v]) => v && !/^\d/.test(v))?.[1] ?? 'Object';
      return { title: title.slice(0, 160) || 'Object', excerpt: (entries.map(([k, v]) => `${k}: ${v}`).join(' · ') || title).slice(0, 900) };
    }
  } catch { /* plain text */ }
  const text = content.replace(/\s+/g, ' ').trim() || 'Source';
  return { title: text.slice(0, 80), excerpt: text.slice(0, 900) };
}
const friendly = (error: unknown): string => {
  if (error instanceof Refusal) {
    if (error.status === 429) return 'The agent reached its limit for this question. Try a shorter question.';
    if (error.status === 403 || error.status === 404) return 'The agent could not use a source you do not have access to.';
    if (error.status === 503) return 'The assistant is not available right now.';
  }
  return 'The agent could not finish this answer. Nothing was changed.';
};

export function createStudioService(options: StudioOptions) {
  const ref = (s: TenantSession, i: ResolvedIdentity, id: string, revision: number): ResourceRef => ({ tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'studio_agent', id, version: `r${revision}` });
  async function allow(s: TenantSession, i: ResolvedIdentity, resource: ResourceRef, operation: string, ctx: Context) {
    if (i.delegate || resource.tenantId !== s.tenantId || resource.workspaceId !== i.principal.workspaceId) throw hidden();
    const { decision } = await decideAndAudit(s, i, { resource, operation, purpose: i.principal.purpose }, ctx, options.policy);
    if (!decision.allow || decision.rowFilterDigest !== null) throw hidden();
  }
  const agentView = (s: TenantSession, i: ResolvedIdentity, r: { agent_id: string; owner_subject_id: string; revision: number; published_version: number | null; created_at: Date; updated_at: Date; body: StudioAgentDefinition }): StudioAgent =>
    ({ id: r.agent_id, ownerSubjectId: r.owner_subject_id, revision: r.revision, publishedVersion: r.published_version, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), definition: r.body });
  type AgentRow = Parameters<typeof agentView>[2];
  async function load(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: Context, lock = false): Promise<AgentRow> {
    const row = (await s.query<AgentRow>(`SELECT agent_id,owner_subject_id,revision,published_version,created_at,updated_at,body FROM tess.studio_agents WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [s.tenantId, i.principal.workspaceId, id])).rows[0];
    if (!row) throw hidden();
    await allow(s, i, ref(s, i, id, row.revision), operation, ctx);
    return row;
  }
  function definitionOf(value: unknown): StudioAgentDefinition {
    if (!isValid('StudioAgentDefinition', value)) throw invalid();
    const definition = value as StudioAgentDefinition;
    const names = definition.tools.map(t => t.name);
    if (new Set(names).size !== names.length) throw invalid('tools');
    if (new Set(definition.variables.map(v => v.name)).size !== definition.variables.length) throw invalid('variables');
    return { ...definition, name: definition.name.trim() };
  }
  async function ownerGrant(s: TenantSession, i: ResolvedIdentity, ctx: Context, id: string) {
    await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-studio-agent-${id}`, workspaceId: i.principal.workspaceId, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'studio_agent', id }, operations: ['read', 'write', 'publish', 'execute', 'delete'] });
  }
  const sessionView = (row: { session_id: string; agent_id: string; version: number; subject_id: string; revision: number; body: StudioSession; created_at: Date; updated_at: Date }, viewer: string): StudioSession => {
    const full = { ...row.body, id: row.session_id, agentId: row.agent_id, version: row.version, subjectId: row.subject_id, revision: row.revision, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) };
    if (viewer === row.subject_id) return full;
    // The agent's owner sees the process (tools, inputs, counts), never the content that the other person read.
    return { ...full, turns: full.turns.map(t => ({ ...t, answer: '(hidden: private to the person who asked)', citations: t.citations.map(c => ({ ...c, title: c.citationId, excerpt: '(hidden)' })), steps: t.steps.map(st => ({ ...st, output: '(hidden)' })) })) };
  };
  type SessionRow = Parameters<typeof sessionView>[0];
  const sessionColumns = 'session_id,agent_id,version,subject_id,revision,body,created_at,updated_at';

  async function resolveSelection(s: TenantSession, i: ResolvedIdentity, variables: StudioVariableValue[], ctx: Context): Promise<ResourceRef[]> {
    const refs: ResourceRef[] = [];
    for (const variable of variables) for (const objectId of variable.values) {
      if (refs.length >= 16) return refs;
      let object;
      try { object = await options.ontology.getObject(s, i, objectId, ctx); } catch (error) { if (error instanceof Refusal && [400, 404].includes(error.status)) continue; throw error; }
      if (object instanceof Denied || ['tombstone', 'inconsistent'].includes(object.state)) continue;
      refs.push({ ...object.object.resource, version: `r${object.object.revision}` });
    }
    return refs;
  }

  async function evaluationVersion(s:TenantSession,i:ResolvedIdentity,target:EvalTarget,ctx:Context){
    if(i.delegate||i.principal.delegatedSubjectId!==undefined||i.principal.subjectKind!=='human')throw hidden();
    if(target.kind!=='studio'||!/^v[1-9][0-9]{0,8}$/.test(target.version))throw invalid('target');
    const agent=await load(s,i,target.id,'read',ctx);await load(s,i,target.id,'execute',ctx);
    const version=Number(target.version.slice(1));
    const row=(await s.query<{definition:StudioAgentDefinition;tess_agent_id:string}>(
      'SELECT definition,tess_agent_id FROM tess.studio_agent_versions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND version=$4',
      [s.tenantId,i.principal.workspaceId,target.id,version])).rows[0];
    if(!row||row.tess_agent_id!==tessAgentIdOf(target.id,version))throw hidden();
    return {definition:row.definition,tessAgentId:row.tess_agent_id,owner:{...ref(s,i,target.id,agent.revision),version:target.version}};
  }
  async function resolveEvaluationTarget(auth:StudioAuth,target:EvalTarget,ctx:EvalCtx):Promise<void>{
    await auth(async({session:s,identity:i})=>{await evaluationVersion(s,i,target,ctx);});
  }
  async function readEvaluation(auth:StudioAuth,receipt:EvalReceipt,ctx:EvalCtx):Promise<EvalOutput>{
    const version=await auth(async({session:s,identity:i})=>{
      if(receipt.owner!=='studio'||receipt.execution.kind!=='agent-invocation'||receipt.execution.tenantId!==s.tenantId||receipt.execution.workspaceId!==i.principal.workspaceId)throw hidden();
      return evaluationVersion(s,i,receipt.target,ctx);
    });
    const result=await options.tess.getEvaluationInvocation(auth,receipt.execution.id,ctx);
    if(result.agent.id!==version.tessAgentId||result.agent.version!=='r1'||result.owner.id!==receipt.target.id||result.owner.kind!=='studio_agent'||result.owner.version!==receipt.target.version||
      digest(result.execution)!==digest(receipt.execution)||!receipt.conversation||digest(result.conversation)!==digest(receipt.conversation))throw hidden();
    return {receipt,output:result.invocation?.answer??'',durationMs:result.durationMs,inputTokens:result.inputTokens,outputTokens:result.outputTokens,
      modelInvocations:result.modelInvocations,state:result.state,error:result.error};
  }
  async function executeEvaluation(auth:StudioAuth,target:EvalTarget,input:unknown,key:string,ctx:EvalCtx):Promise<EvalOutput>{
    assertIdempotencyKey(key);
    const body=input as {kind?:unknown;prompt?:unknown;variables?:unknown};
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['kind','prompt','variables'].includes(k))||body.kind!=='studio'||
      typeof body.prompt!=='string'||body.prompt.length<1||body.prompt.length>16000||!Array.isArray(body.variables)||body.variables.length>8||
      !body.variables.every(v=>isValid('StudioVariableValue',v)))throw invalid();
    const prompt=body.prompt,variables=body.variables as StudioVariableValue[];
    const prepared=await auth(async({session:s,identity:i})=>{
      const version=await evaluationVersion(s,i,target,ctx);
      if(!Number.isFinite(ctx.deadlineAt)||Date.now()>=ctx.deadlineAt)throw new Refusal(429,'quota_exceeded');
      const names=new Set(version.definition.variables.map(v=>v.name));
      if(new Set(variables.map(v=>v.name)).size!==variables.length||variables.some(v=>!names.has(v.name))||variables.reduce((n,v)=>n+v.values.length,0)>16)throw invalid('variables');
      const sources:ResourceRef[]=[];
      for(const variable of variables)for(const id of variable.values){
        const object=await options.ontology.getObject(s,i,id,ctx);
        if(object instanceof Denied||object.state!=='fresh')throw hidden();
        sources.push({...object.object.resource,version:`r${object.object.revision}`});
      }
      return {...version,sources,tenantId:s.tenantId,workspaceId:i.principal.workspaceId,subject:i.principal.subjectId};
    });
    // A key identifies an attempt. Tess compares input, never creates another call when exchanging content.
    const binding=digest({tenant:prepared.tenantId,workspace:prepared.workspaceId,subject:prepared.subject,target,key});
    const conversation=await options.tess.createConversation(auth,{agent:{tenantId:prepared.tenantId,workspaceId:prepared.workspaceId,kind:'agent',id:prepared.tessAgentId,version:'r1'}},`evaluation-conversation-${binding}`,ctx);
    const remaining=Math.min(100,Math.floor((ctx.deadlineAt-Date.now())/1000));
    if(remaining<1)throw new Refusal(429,'quota_exceeded');
    const executed=await options.tess.invokeEvaluation(auth,prepared.tessAgentId,{mode:'ask',conversation:conversation.ref,prompt,sources:prepared.sources,budget},
      `evaluation-invocation-${binding}`,conversation.revision,ctx,prepared.owner);
    return readEvaluation(auth,{owner:'studio',target,execution:executed.execution,conversation:executed.conversation},ctx);
  }

  return {
    etag,
    resolveEvaluationTarget,executeEvaluation,readEvaluation,
    async create(auth: StudioAuth, body: unknown, key: string, ctx: Context): Promise<StudioAgent> {
      return auth(async ({ session: s, identity: i }) => {
        const definition = definitionOf(body);
        await allow(s, i, { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'project', id: i.principal.workspaceId, version: 'r1' }, 'create', ctx);
        const hash = digest({ definition, ws: i.principal.workspaceId });
        const started = await beginIdempotent<StudioAgent>(s, i.principal.subjectId, 'studio-agent.create', assertIdempotencyKey(key), hash);
        if (started.replay) { await load(s, i, started.replay.id, 'read', ctx); return started.replay; }
        const id = `sa-${randomUUID()}`;
        const row = (await s.query<AgentRow>('INSERT INTO tess.studio_agents(tenant_id,workspace_id,agent_id,owner_subject_id,body) VALUES($1,$2,$3,$4,$5) RETURNING agent_id,owner_subject_id,revision,published_version,created_at,updated_at,body', [s.tenantId, i.principal.workspaceId, id, i.principal.subjectId, definition])).rows[0]!;
        await ownerGrant(s, i, ctx, id);
        const agent = agentView(s, i, row);
        await finishIdempotent(s, i.principal.subjectId, 'studio-agent.create', key, hash, agent);
        return agent;
      });
    },
    async list(auth: StudioAuth, query: { limit?: number; published?: boolean }, ctx: Context): Promise<{ items: StudioAgent[]; nextCursor: null }> {
      return auth(async ({ session: s, identity: i }) => {
        const limit = query.limit ?? 50;
        if (i.delegate || !Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
        const rows = (await s.query<AgentRow>(`SELECT agent_id,owner_subject_id,revision,published_version,created_at,updated_at,body FROM tess.studio_agents WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ${query.published ? 'AND published_version IS NOT NULL' : ''} ORDER BY created_at DESC,agent_id DESC LIMIT 500`, [s.tenantId, i.principal.workspaceId])).rows;
        const items: StudioAgent[] = [];
        for (const row of rows) {
          try { await allow(s, i, ref(s, i, row.agent_id, row.revision), 'read', ctx); items.push(agentView(s, i, row)); } catch (error) { if (!(error instanceof Refusal && error.status === 404)) throw error; }
          if (items.length >= limit) break;
        }
        return { items, nextCursor: null };
      });
    },
    async get(auth: StudioAuth, id: string, ctx: Context): Promise<StudioAgent> {
      return auth(async ({ session: s, identity: i }) => agentView(s, i, await load(s, i, id, 'read', ctx)));
    },
    async update(auth: StudioAuth, id: string, body: unknown, match: unknown, key: string, ctx: Context): Promise<StudioAgent> {
      return auth(async ({ session: s, identity: i }) => {
        const current = await load(s, i, id, 'write', ctx, true), want = expectedRevision(match), definition = definitionOf(body);
        const hash = digest({ id, want, definition });
        const started = await beginIdempotent<StudioAgent>(s, i.principal.subjectId, 'studio-agent.update', assertIdempotencyKey(key), hash);
        if (started.replay) return started.replay;
        if (current.revision !== want) throw new Refusal(409, 'revision_conflict');
        const row = (await s.query<AgentRow>('UPDATE tess.studio_agents SET body=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 RETURNING agent_id,owner_subject_id,revision,published_version,created_at,updated_at,body', [s.tenantId, i.principal.workspaceId, id, definition])).rows[0]!;
        const agent = agentView(s, i, row);
        await finishIdempotent(s, i.principal.subjectId, 'studio-agent.update', key, hash, agent);
        return agent;
      });
    },
    /** Delete the agent for all workspace: exits the list, chat and Workshop, and published versions stop running. History stays for auditing. */
    async deleteAgent(auth: StudioAuth, id: string, match: unknown, key: string, ctx: Context): Promise<void> {
      const want = expectedRevision(match), operation = 'studio-agent.delete', hash = digest({ id, want });
      assertIdempotencyKey(key);
      return auth(async ({ session: s, identity: i }) => {
        const workspaceId = i.principal.workspaceId;
        // After deleted the agent no longer loads: the replay of the same person is answered before.
        const started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, hash);
        if (started.replay) return;
        const current = await load(s, i, id, 'delete', ctx, true);
        if (current.revision !== want) throw new Refusal(409, 'revision_conflict');
        const published = (await s.query<{ definition: StudioAgentDefinition; tess_agent_id: string }>('SELECT definition,tess_agent_id FROM tess.studio_agent_versions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3', [s.tenantId, workspaceId, id])).rows;
        // The link is born in publication; without releasing it, Function could no longer be excluded.
        const functions = new Set(published.flatMap(v => v.definition.tools.flatMap(t => t.kind === 'function' ? [t.functionId] : [])));
        for (const functionId of [...functions].sort()) await unbindFunctionConsumer(s, workspaceId, functionId, 'agent', id);
        for (const version of published) await options.tess.retireForStudio(s, i, version.tess_agent_id, ctx);
        await s.query('UPDATE tess.studio_agents SET deleted_at=clock_timestamp(),deleted_by=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3', [s.tenantId, workspaceId, id, i.principal.subjectId]);
        await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { id });
      });
    },
    /** Publish creates an unchanging version (Tess agent with the exact scope) and fixes the version of each Function used. */
    async publish(auth: StudioAuth, id: string, match: unknown, key: string, ctx: Context): Promise<StudioAgentVersion> {
      return auth(async ({ session: s, identity: i }) => {
        const current = await load(s, i, id, 'publish', ctx, true), want = expectedRevision(match);
        const hash = digest({ id, want });
        const started = await beginIdempotent<StudioAgentVersion>(s, i.principal.subjectId, 'studio-agent.publish', assertIdempotencyKey(key), hash);
        if (started.replay) return started.replay;
        if (current.revision !== want) throw new Refusal(409, 'revision_conflict');
        const version = (current.published_version ?? 0) + 1, spec = specOf(id, version, current.body);
        await options.tess.registerForStudio(s, i.principal.workspaceId, spec, ctx);
        for (const tool of current.body.tools) if (tool.kind === 'function') await bindFunctionConsumer(s, i.principal.workspaceId, tool.functionId, { kind: 'agent', id, name: current.body.name, version: tool.version, resourceKind: 'studio_agent' });
        const row = (await s.query<{ published_at: Date }>('INSERT INTO tess.studio_agent_versions(tenant_id,workspace_id,agent_id,version,definition,tess_agent_id,published_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING published_at', [s.tenantId, i.principal.workspaceId, id, version, current.body, spec.id, i.principal.subjectId])).rows[0]!;
        await s.query('UPDATE tess.studio_agents SET published_version=$4,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3', [s.tenantId, i.principal.workspaceId, id, version]);
        // Workspace members use the published agent (the tool still reads only what each person can read).
        if (current.published_version === null) await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `studio-agent-use-${id}`, workspaceId: i.principal.workspaceId, subject: { kind: 'group', id: 'users' }, resource: { kind: 'studio_agent', id }, operations: ['read', 'execute'] });
        const result: StudioAgentVersion = { agentId: id, version, definition: current.body, publishedBy: i.principal.subjectId, publishedAt: iso(row.published_at) };
        await finishIdempotent(s, i.principal.subjectId, 'studio-agent.publish', key, hash, result);
        return result;
      });
    },
    async versions(auth: StudioAuth, id: string, ctx: Context): Promise<{ items: StudioAgentVersion[] }> {
      return auth(async ({ session: s, identity: i }) => {
        await load(s, i, id, 'read', ctx);
        const rows = (await s.query<{ version: number; definition: StudioAgentDefinition; published_by: string; published_at: Date }>('SELECT version,definition,published_by,published_at FROM tess.studio_agent_versions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 ORDER BY version DESC LIMIT 100', [s.tenantId, i.principal.workspaceId, id])).rows;
        return { items: rows.map(r => ({ agentId: id, version: r.version, definition: r.definition, publishedBy: r.published_by, publishedAt: iso(r.published_at) })) };
      });
    },

    async createSession(auth: StudioAuth, agentId: string, body: unknown, match: unknown, key: string, ctx: Context): Promise<StudioSession> {
      if (!isValid('StudioSessionRequest', body)) throw invalid();
      const request = body as { title?: string; variables?: StudioVariableValue[] }, want = expectedRevision(match);
      assertIdempotencyKey(key);
      const prepared = await auth(async ({ session: s, identity: i }) => {
        const agent = await load(s, i, agentId, 'execute', ctx);
        if (agent.published_version === null) throw new Refusal(409, 'invalid_transition');
        if (agent.revision !== want) throw new Refusal(409, 'revision_conflict');
        const declared = new Set(agent.body.variables.map(v => v.name));
        const variables = request.variables ?? [];
        if (variables.some(v => !declared.has(v.name)) || new Set(variables.map(v => v.name)).size !== variables.length) throw invalid('variables');
        const sessionId = `ss-${createHash('sha256').update(`${s.tenantId}/${i.principal.subjectId}/${agentId}/${key}`).digest('hex').slice(0, 32)}`;
        const existing = (await s.query<SessionRow>(`SELECT ${sessionColumns} FROM tess.studio_sessions WHERE tenant_id=$1 AND workspace_id=$2 AND session_id=$3 AND subject_id=$4`, [s.tenantId, i.principal.workspaceId, sessionId, i.principal.subjectId])).rows[0];
        return { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, version: agent.published_version, variables, sessionId, existing: existing ? sessionView(existing, i.principal.subjectId) : null, subject: i.principal.subjectId, name: agent.body.name };
      });
      if (prepared.existing) return prepared.existing;
      const tessAgent = tessAgentIdOf(agentId, prepared.version);
      const created = await options.tess.createConversation(auth, { agent: { tenantId: prepared.tenantId, workspaceId: prepared.workspaceId, kind: 'agent', id: tessAgent, version: 'r1' } }, `studio-conv-${prepared.sessionId}`, ctx);
      // The agent's readings do not ask for confirmation at every step; actions are still only proposed.
      const conversation = created.approvalMode === 'auto' ? created : await options.tess.patchConversation(auth, created.ref.id, { approvalMode: 'auto' }, created.revision, ctx);
      return auth(async ({ session: s, identity: i }) => {
        const title = (request.title ?? '').trim() || `${prepared.name} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
        const body: StudioSession = { id: prepared.sessionId, agentId, version: prepared.version, subjectId: prepared.subject, title: title.slice(0, 300), variables: prepared.variables, revision: 1, turns: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        const inserted = (await s.query<SessionRow>(`INSERT INTO tess.studio_sessions(tenant_id,workspace_id,session_id,agent_id,version,subject_id,conversation_id,body) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id,workspace_id,session_id) DO UPDATE SET revision=tess.studio_sessions.revision RETURNING ${sessionColumns}`, [s.tenantId, i.principal.workspaceId, prepared.sessionId, agentId, prepared.version, prepared.subject, conversation.ref.id, body])).rows[0]!;
        return sessionView(inserted, i.principal.subjectId);
      });
    },
    /** The agent's owner sees all sessions (just the process); the other people see themselves. */
    async sessions(auth: StudioAuth, agentId: string, query: { limit?: number }, ctx: Context): Promise<{ items: StudioSession[]; nextCursor: null }> {
      return auth(async ({ session: s, identity: i }) => {
        const agent = await load(s, i, agentId, 'read', ctx), limit = query.limit ?? 50;
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
        const owner = agent.owner_subject_id === i.principal.subjectId;
        const rows = (await s.query<SessionRow>(`SELECT ${sessionColumns} FROM tess.studio_sessions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 ${owner ? '' : 'AND subject_id=$5'} ORDER BY created_at DESC,session_id DESC LIMIT $4`, [s.tenantId, i.principal.workspaceId, agentId, limit, ...(owner ? [] : [i.principal.subjectId])])).rows;
        return { items: rows.map(r => sessionView(r, i.principal.subjectId)), nextCursor: null };
      });
    },
    async session(auth: StudioAuth, agentId: string, sessionId: string, ctx: Context): Promise<StudioSession> {
      return auth(async ({ session: s, identity: i }) => {
        const agent = await load(s, i, agentId, 'read', ctx);
        const row = (await s.query<SessionRow>(`SELECT ${sessionColumns} FROM tess.studio_sessions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND session_id=$4`, [s.tenantId, i.principal.workspaceId, agentId, sessionId])).rows[0];
        if (!row || (row.subject_id !== i.principal.subjectId && agent.owner_subject_id !== i.principal.subjectId)) throw hidden();
        return sessionView(row, i.principal.subjectId);
      });
    },
    /** Only those who have spoken exclude. The conversation leaves Studio and Tess in the same transaction; the ledger prevents you from returning to a restor. */
    async deleteSession(auth: StudioAuth, agentId: string, sessionId: string, match: unknown, key: string, ctx: Context): Promise<void> {
      const want = expectedRevision(match), operation = 'studio-session.delete', hash = digest({ agentId, sessionId, want });
      assertIdempotencyKey(key);
      return auth(async scope => {
        const { session: s, identity: i } = scope, workspaceId = i.principal.workspaceId;
        await load(s, i, agentId, 'read', ctx);
        const started = await beginIdempotent<{ sessionId: string }>(s, i.principal.subjectId, operation, key, hash);
        if (started.replay) return;
        const row = (await s.query<{ subject_id: string; revision: number; conversation_id: string }>('SELECT subject_id,revision,conversation_id FROM tess.studio_sessions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND session_id=$4 FOR UPDATE', [s.tenantId, workspaceId, agentId, sessionId])).rows[0];
        if (!row || row.subject_id !== i.principal.subjectId) throw hidden();
        if (row.revision !== want) throw new Refusal(409, 'revision_conflict');
        // The person may have forgotten the Tess conversation; in this case only the Studio one remains.
        const conversation = (await s.query<{ revision: number }>('SELECT revision FROM tess.conversations WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 FOR UPDATE', [s.tenantId, workspaceId, row.conversation_id])).rows[0];
        if (conversation) {
          const target = { tenantId: s.tenantId, workspaceId, kind: 'conversation', id: row.conversation_id, version: `r${conversation.revision}` };
          await options.tess.forgetConversation(fn => fn(scope), row.conversation_id, { resources: [target], reason: 'user_request' }, conversation.revision, `studio-forget-${sessionId}`, ctx);
        }
        await s.query("INSERT INTO fundacao.deletion_ledger (tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES ($1,$2,'studio-session',$3,'user_request')", [s.tenantId, workspaceId, sessionId]);
        await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { sessionId });
      });
    },
    /** One question: Tess runs the tool loop with the identity of the person; Studio guards the step by step of the conversation. */
    async message(auth: StudioAuth, agentId: string, sessionId: string, body: unknown, match: unknown, key: string, ctx: Context): Promise<StudioTurn> {
      if (!isValid('StudioMessageRequest', body)) throw invalid();
      const request = body as { prompt: string; mode?: 'ask' | 'act' }, want = expectedRevision(match), mode = request.mode ?? 'ask';
      assertIdempotencyKey(key);
      const prepared = await auth(async ({ session: s, identity: i }) => {
        await load(s, i, agentId, 'execute', ctx);
        const row = (await s.query<SessionRow & { conversation_id: string }>(`SELECT ${sessionColumns},conversation_id FROM tess.studio_sessions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND session_id=$4`, [s.tenantId, i.principal.workspaceId, agentId, sessionId])).rows[0];
        if (!row || row.subject_id !== i.principal.subjectId) throw hidden();
        const turnId = `tn-${createHash('sha256').update(`${sessionId}/${key}`).digest('hex').slice(0, 24)}`;
        const done = row.body.turns.find(t => t.id === turnId);
        if (done) return { replay: done as StudioTurn } as const;
        if (row.revision !== want) throw new Refusal(409, 'revision_conflict');
        if (row.body.turns.length >= 50) throw new Refusal(429, 'quota_exceeded');
        const sources = await resolveSelection(s, i, row.body.variables, ctx);
        return { replay: null, turnId, conversationId: row.conversation_id, version: row.version, sources, tenantId: s.tenantId, workspaceId: i.principal.workspaceId } as const;
      });
      if (prepared.replay !== null) return prepared.replay;
      const startedAt = new Date().toISOString();
      let turn: StudioTurn;
      try {
        const conversation = await options.tess.getConversation(auth, prepared.conversationId, ctx);
        const invocation = await options.tess.invoke(auth, tessAgentIdOf(agentId, prepared.version), { mode, conversation: conversation.ref, prompt: request.prompt, sources: prepared.sources, budget }, `studio-${prepared.turnId}`, conversation.revision, ctx);
        const after = await options.tess.getConversation(auth, prepared.conversationId, ctx);
        turn = await turnOf(auth, prepared.turnId, request.prompt, mode, startedAt, invocation, after.messages.at(-1)?.steps ?? [], ctx);
      } catch (error) {
        if (error instanceof Refusal && [400, 401].includes(error.status)) throw error;
        turn = { id: prepared.turnId, prompt: request.prompt, mode, state: 'failed', answer: '', citations: [], steps: [], proposal: null, error: friendly(error), createdAt: startedAt };
      }
      return auth(async ({ session: s, identity: i }) => {
        const row = (await s.query<SessionRow>(`SELECT ${sessionColumns} FROM tess.studio_sessions WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND session_id=$4 FOR UPDATE`, [s.tenantId, i.principal.workspaceId, agentId, sessionId])).rows[0];
        if (!row || row.subject_id !== i.principal.subjectId) throw hidden();
        if (row.body.turns.some(t => t.id === turn.id)) return row.body.turns.find(t => t.id === turn.id)!;
        const next = { ...row.body, turns: [...row.body.turns, turn] };
        await s.query('UPDATE tess.studio_sessions SET body=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 AND session_id=$4', [s.tenantId, i.principal.workspaceId, agentId, sessionId, next]);
        return turn;
      });
    },
  };

  async function turnOf(auth: StudioAuth, id: string, prompt: string, mode: 'ask' | 'act', createdAt: string, invocation: TessInvocation, details: TessMessageStep[], ctx: Context): Promise<StudioTurn> {
    const steps: StudioStep[] = details.map(d => ({ id: d.id ?? 'step', kind: d.toolName === 'propose_action' ? 'proposal' : d.kind === 'search' ? 'search' : 'tool', tool: d.toolName ?? 'tool', title: d.title, state: d.state === 'failed' ? 'failed' : d.state === 'awaiting_approval' ? 'awaiting_approval' : 'done', input: d.input || '-', output: d.output || '-', citations: d.sources, durationMs: d.durationMs, startedAt: d.startedAt }));
    const citations: StudioCitation[] = [];
    for (const source of invocation.sources.filter(s => invocation.citations.includes(s.citationId)).slice(0, 12)) {
      try {
        const read = await options.tess.readSource(auth, source.resource, ctx);
        const text = describeSource(source.resource.kind, read.content);
        citations.push({ citationId: source.citationId, title: text.title, locator: source.locator, kind: kindOf(source.kind), excerpt: text.excerpt });
      } catch (error) { if (!(error instanceof Refusal && [403, 404].includes(error.status))) throw error; }
    }
    return { id, prompt, mode, state: 'succeeded', answer: invocation.answer ?? '', citations, steps, proposal: invocation.proposal ?? null, error: null, createdAt };
  }
}
