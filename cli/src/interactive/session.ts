import {cliText} from '../strings.ts';
// Status and calls of interactive mode, without screen: connection, login, registration commands, SQL, Tess and history.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { ConfigError, ConnectionError, DatacubeError, WorkspaceClient, collect, defaultConfigFile, listProfiles, normalizeHost, redact, saveProfile } from '@datacube/sdk';
import type { ResultPage, TessAgent } from '@datacube/sdk';
import type { TessAgentMessageEvent } from '@datacube/sdk';
import type {TessAgentConversationSummary,TessDefaultAgent,TessInvocationReceipt,TessInvocationSteps,ConversationSummaryPage,Conversation,ResourceRef} from '@datacube/sdk';
import {resumeStrings} from './resume-strings.ts';
import {routingChoice} from './routing.ts';
import type {Effort,RoutingBlock,RoutingChoice} from './routing.ts';
import { DEFAULT_PORT, Layout } from '../installer/layout.ts';
import { tessStreamStrings } from './strings.ts';
import {citationsFromPage,citationStrings} from './citations.ts';
import type {Citation} from './citations.ts';
import type { Io } from '../types.ts';
import { CLI_USER_AGENT } from '../version.ts';
import { browserLogin } from './browser-login.ts';
import type { BrowserLoginOptions } from './browser-login.ts';
import { checkProposals, proposalRefs } from '../proposals.ts';
import type { ProposalView, TessProposalRef } from '../proposals.ts';

export type Env = Record<string, string | undefined>;
export type RunCli = (argv: string[], io: Io) => Promise<number>;

export type ConnectResult =
  | { status: 'ready'; host: string; subjectId: string; userName: string; workspaceId: string }
  | { status: 'no-profile' }
  | { status: 'unauthorized'; host: string; message: string }
  | { status: 'busy'; host: string; message: string }
  | { status: 'unreachable'; host: string; message: string };

export interface CommandOutput { code: number; stdout: string; stderr: string }
export interface SqlOutput { page: ResultPage; ms: number }
/** Item of the resume list: Full Tess (`full`) conversation or a specific Tess Agent. */
export type ResumeItem=TessAgentConversationSummary&{full?:boolean};
/** What the screen needs is a resumption of conversation, either of the two paths. */
export interface ResumedConversation{title:string;messages:{prompt:string;answer:string;sql:string|null;proposals?:unknown}[]}
/** As the question to Tess warns the screen: progress and wait for reconnection (`onReconnect`). */
export interface TessExecution{signal?:AbortSignal;onProgress?:(stage:Extract<TessAgentMessageEvent,{type:'progress'}>['stage'])=>void;onReconnect?:()=>void}
export interface TessOutput { agentName: string; answer: string; sql: string | null; proposals: ProposalView[]; routing?: RoutingBlock | undefined }

const HISTORY_MAX = 500;
export const CHECK_TIMEOUT_MS = 30_000;
export const TESS_TIMEOUT_MS = 5 * 60_000;

/** Out of the air or slow: tell what happened and what to do, without the technical text of Node. */
export function unreachableMessage(host: string, e: unknown): string {
  const text = describe(e);
  if (/abort|timeout|timed out/i.test(text)) return `${cliText.theInstallationAt}${host}${cliText.didNotRespondWithin}${CHECK_TIMEOUT_MS / 1000}${cliText.secondsIfItJustStartedWaitBriefly}`;
  if (/ECONNREFUSED|connect|fetch failed/i.test(text)) return `${cliText.noResponseFrom}${host}${cliText.isTheInstallationRunningDatacubeStatusStart}`;
  return `${cliText.couldNotReach}${host}: ${text}`;
}
/**
 * * The name of the person who entered, as the permissions screen shows: GET /v1/principals returns e-mail from the `displayName` account.
 * The session (GET /v1/session) only brings the code; if the directory does not respond, the code is the same.
 */
async function userNameOf(w: WorkspaceClient, subjectId: string): Promise<string> {
  try {
    const page = await w.apiClient.do<{ items?: { id?: string; displayName?: string }[] }>('GET', '/v1/principals', { query: { q: subjectId } });
    const name = page.items?.find(p => p.id === subjectId)?.displayName;
    return name && name !== subjectId ? name : subjectId;
  } catch { return subjectId; }
}
const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Legible name of a source: title or finder the server brings; no name, type and short id. */
const UUID_LIKE=/^[0-9a-f]{8}-[0-9a-f]{4}-/i;
export function sourceLabel(s:{resource:{id:string};kind?:string;title?:string;locator?:string}):string{
 const name=(s.title||s.locator||'').replace(/\p{Cc}/gu,' ').trim();
 return name&&!UUID_LIKE.test(name)?name:`${s.kind??'source'} ${s.resource.id.slice(0,8)}`;
}

export class Session {
  readonly env: Env;
  readonly runCli: RunCli;
  profile: string;
  host: string | undefined;
  subjectId: string | undefined;
  /** Name of who entered (the e-mail account); the user code only when the installation does not inform the name. */
  userName: string | undefined;
  workspaceId: string | undefined;
  tenantId: string | undefined;
  /** Tess agent and open conversation in this session (the conversation continues between questions). */
  agent: { id: string; name: string } | undefined;
  conversationId: string | undefined;
  /** Session cost range (`auto` is Balanced) and the chosen template when the administrator lets choose (undefined = Auto). */
  effort: Effort = 'auto';
  model: string | undefined;
  lastResult: ResultPage | undefined;
  /** Opens a URL in the browser; tests trade for a fake browser. */
  open: ((url: string) => void) | undefined;
  #client: WorkspaceClient | undefined;
  #secrets: string[] = [];
  #tessGeneration=0;

  constructor(env: Env, runCli: RunCli, profile?: string) {
    this.env = env;
    this.runCli = runCli;
    this.profile = profile ?? env.DATACUBE_CONFIG_PROFILE ?? 'DEFAULT';
  }

  get configFile(): string { return this.env.DATACUBE_CONFIG_FILE || defaultConfigFile(this.env); }
  get historyFile(): string { return this.env.DATACUBE_HISTORY_FILE || join(this.env.HOME || this.env.USERPROFILE || homedir(), '.datacube_history'); }
  get connected(): boolean { return Boolean(this.#client && this.subjectId); }

  client(): WorkspaceClient {
    if (!this.#client) throw new Error(cliText.notConnectedUseLogin);
    return this.#client;
  }

  /** Read the profile (or DATACUBE_HOST/DATACUBE_TOKEN) and check who is the token owner in GET /v1/session. */
  async connect(): Promise<ConnectResult> {
    this.#client = undefined;
    this.subjectId = undefined;
    this.userName = undefined;
    let w: WorkspaceClient;
    try {
      w = new WorkspaceClient({ profile: this.profile === 'DEFAULT' && !this.env.DATACUBE_CONFIG_PROFILE ? undefined : this.profile, env: this.env, userAgentSuffix: CLI_USER_AGENT });
    } catch (e) {
      if (e instanceof ConfigError) return { status: 'no-profile' };
      throw e;
    }
    this.host = w.config.host;
    if (!w.config.host || !w.config.token) return { status: 'no-profile' };
    this.#secrets.push(w.config.token);
    return this.#check(w);
  }

  /** Validate address and token on the server and, if applicable, save in the profile (the same file as `datacube configure`). */
  async login(hostInput: string, token: string): Promise<ConnectResult> {
    const host = normalizeHost(hostInput.trim());
    token = token.trim();
    this.#secrets.push(token);
    const w = new WorkspaceClient({ host, token, env: {}, userAgentSuffix: CLI_USER_AGENT });
    const result = await this.#check(w);
    if (result.status === 'ready') saveProfile(this.configFile, this.profile, { host, token });
    return result;
  }

  /** Browser login: Sign in to the installation login screen and record the personal token created for CLI in the profile. */
  async loginBrowser(hostInput: string, options: BrowserLoginOptions = {}): Promise<ConnectResult> {
    const host = normalizeHost(hostInput.trim());
    const { token } = await browserLogin(host, options);
    return this.login(host, token);
  }

  logout(): void {
    this.#tessGeneration++;
    this.#client = undefined;
    this.subjectId = undefined;
    this.userName = undefined;
    this.workspaceId = undefined;
    this.tenantId = undefined;
    this.agent = undefined;
    this.model = undefined;
    this.conversationId = undefined;
  }

  profiles(): string[] {
    try { return listProfiles(this.configFile, this.env).map(p => p.name); } catch { return []; }
  }

  /**
   * * Checks the token on GET /v1/session. An installation that has just gone up may take a few seconds in the first response
   * (we've already seen 11 s on 8470), so the conference waits until 30 s without repeating; after that the SDK normal client follows.
   */
  async #check(w: WorkspaceClient): Promise<ConnectResult> {
    const host = w.config.host ?? '';
    const probe = new WorkspaceClient({ host, token: w.config.token, env: {}, userAgentSuffix: CLI_USER_AGENT, retry: { maxRetries: 0 }, requestTimeoutMs: CHECK_TIMEOUT_MS });
    try {
      const me = await probe.currentUser.me();
      this.#client = w;
      this.host = host;
      this.subjectId = me.principal.subjectId;
      this.userName = await userNameOf(probe, me.principal.subjectId);
      this.workspaceId = me.principal.workspaceId;
      this.tenantId = me.principal.tenantId;
      this.agent = undefined;
      this.conversationId = undefined;
      return { status: 'ready', host, subjectId: me.principal.subjectId, userName: this.userName, workspaceId: me.principal.workspaceId };
    } catch (e) { return this.#classify(host, e); }
  }

  #classify(host: string, e: unknown): Exclude<ConnectResult, { status: 'ready' | 'no-profile' }> {
    if (e instanceof DatacubeError && (e.status === 401 || e.status === 403)) return { status: 'unauthorized', host, message: this.redact(describe(e)) };
    if (e instanceof DatacubeError && (e.status === 429 || e.status >= 500)) return { status: 'busy', host, message: cliText.datacubeIsRestartingOrBusyTryAgain };
    return { status: 'unreachable', host, message: e instanceof ConnectionError || !(e instanceof DatacubeError) ? unreachableMessage(host, e) : this.redact(describe(e)) };
  }

  /** Automatic reconnect interval and limit (tests shorten). */
  reconnectIntervalMs = 3000;
  reconnectLimitMs = 300_000;

  /**
   * * Opening with the installation restarting: repeats the conference every 3 seconds for up to 5
   * minutes. Returns the first result other than `busy`/`unreachable` (or the last one, when crossing the limit or being interrupted).
   */
  async reconnect(first: ConnectResult, signal?: AbortSignal, onTry?: () => void): Promise<ConnectResult> {
    let result = first;
    const deadline = Date.now() + this.reconnectLimitMs;
    while ((result.status === 'busy' || result.status === 'unreachable') && Date.now() < deadline) {
      try { await sleepUnlessAborted(this.reconnectIntervalMs, signal); } catch { return result; }
      onTry?.();
      result = await this.connect().catch((e: unknown): ConnectResult => ({ status: 'unreachable', host: this.host ?? '', message: describe(e) }));
      if (signal?.aborted) return result;
    }
    return result;
  }

  /** Failure that passes alone when the installation returns: network, 429 or 5xx. */
  #transient(e: unknown): boolean {
    if (e instanceof DOMException && e.name === 'AbortError') return false;
    if (e instanceof DatacubeError) return e.status === 429 || e.status >= 500;
    return e instanceof ConnectionError;
  }

  /** Expects the installation to return without touching the session (the conversation and the agent continue). Unsuccessful in 5 minutes, launches the original failure. */
  async #waitBack(original: unknown, signal?: AbortSignal): Promise<void> {
    const w = this.client();
    const host = w.config.host ?? '';
    const deadline = Date.now() + this.reconnectLimitMs;
    for (;;) {
      await sleepUnlessAborted(this.reconnectIntervalMs, signal);
      const probe = new WorkspaceClient({ host, token: w.config.token, env: {}, userAgentSuffix: CLI_USER_AGENT, retry: { maxRetries: 0 }, requestTimeoutMs: 10_000 });
      try { await probe.currentUser.me(); return; } catch (e) {
        if (e instanceof DatacubeError && (e.status === 401 || e.status === 403)) throw new Error(cliText.datacubeRestartedAndRejectedTheSignIn);
      }
      if (Date.now() >= deadline) throw original instanceof Error ? original : new Error(cliText.datacubeDidNotComeBackIn5Minutes);
    }
  }

  /**
   * * Runs a step of the question; if you fail by rede/5xx, wait for the installation to return and repeat the step (`times` times
   * maximum). Calls with effect (POST) must always take the same Idempotency-Key, so that repetition never creates anything else.
   */
  async #resilient<T>(step: () => Promise<T>, signal: AbortSignal | undefined, onWait: ((waiting: boolean) => void) | undefined, times: number): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await step(); } catch (e) {
        if (attempt >= times || !this.#transient(e)) throw e;
        onWait?.(true);
        await this.#waitBack(e, signal);
      }
    }
  }

  redact(text: string): string { return redact(text, this.#secrets); }

  /** Runs a command of the CLI record (the same `run` of binary), with the output captured to the screen. */
  async runCommand(argv: string[]): Promise<CommandOutput> {
    let stdout = '', stderr = '';
    const stdin = new PassThrough();
    stdin.end();
    const globals = this.env.DATACUBE_CONFIG_PROFILE || this.profile === 'DEFAULT' ? [] : ['-p', this.profile];
    const code = await this.runCli([...globals, ...argv], {
      stdout: t => { stdout += t; }, stderr: t => { stderr += t; }, env: this.env, stdin,
    });
    return { code, stdout: this.redact(stdout), stderr: this.redact(stderr) };
  }

  /** SQL typed: saves and runs along the same path as `sql execute`; save the result for /export. */
  async runSql(sql: string): Promise<SqlOutput> {
    const started = Date.now();
    const execution = await this.client().sql.execute({ statement: sql });
    const run = await execution.wait({ timeoutMs: 5 * 60_000 });
    if (run.state !== 'succeeded') throw new Error(`${cliText.theQueryEndedIn}${run.state}${run.failure ? ` (${run.failure.code}${run.failure.message ? `: ${run.failure.message}` : ''})` : ''}`);
    const page = await execution.result({ limit: 1000 });
    this.lastResult = page;
    return { page, ms: Date.now() - started };
  }

  async tessAgents(): Promise<TessAgent[]> {
    return collect(this.client().tessAgents.list({ maxItems: 50 }));
  }

  /** Recent Tess conversations complete, in the format of the resume list. */
  async recentConversations(signal?:AbortSignal):Promise<ResumeItem[]>{
    const w=this.client(),subject=this.subjectId,tenant=this.tenantId,workspace=this.workspaceId;
    const page=(await w.apiClient.doRaw<ConversationSummaryPage>('GET','/v1/conversations',{query:{limit:20}})).data;signal?.throwIfAborted();
    if(this.#client!==w||this.subjectId!==subject||this.tenantId!==tenant||this.workspaceId!==workspace)throw new Error(resumeStrings.changed);
    return (page.items??[]).slice(0,20).map(c=>({id:c.ref.id,agentId:'',agentName:'Tess',title:c.title,revision:0,messageCount:0,createdAt:c.createdAt,updatedAt:c.updatedAt,full:true}));
  }

  async resumeConversation(selected:ResumeItem,signal?:AbortSignal):Promise<ResumedConversation>{
    const generation=++this.#tessGeneration,w=this.client(),subject=this.subjectId,tenant=this.tenantId,workspace=this.workspaceId;
    const check=()=>{signal?.throwIfAborted();if(this.#client!==w||generation!==this.#tessGeneration||this.subjectId!==subject||this.tenantId!==tenant||this.workspaceId!==workspace)throw new Error(resumeStrings.changed);};check();
    if(selected.full){
      const conversation=(await w.apiClient.doRaw<Conversation>('GET',`/v1/conversations/${encodeURIComponent(selected.id)}`)).data;check();
      if(conversation.ref?.id!==selected.id||conversation.subjectId!==subject||conversation.ref.tenantId!==tenant||conversation.ref.workspaceId!==workspace)throw new Error(resumeStrings.changed);
      // The Tess completes guard separate messages (person and Tess): turns pergunta/resposta pairs to the screen.
      const messages:ResumedConversation['messages']=[];let pending:string|undefined;
      for(const m of conversation.messages??[]){
        if(m.role==='user')pending=m.content;
        else if(m.role==='assistant'){messages.push({prompt:pending??'',answer:m.content,sql:null});pending=undefined;}
      }
      this.agent=undefined;this.conversationId=conversation.ref.id;this.lastResult=undefined;
      return {title:conversation.title??selected.title,messages};
    }
    const agent=await w.tessAgents.get(selected.agentId,{signal});check();
    const conversation=await w.tessAgents.getConversation(agent.ref.id,selected.id,{signal});check();
    if(conversation.agentId!==agent.ref.id||conversation.id!==selected.id||conversation.subjectId!==subject||agent.ref.tenantId!==tenant||agent.ref.workspaceId!==workspace)throw new Error(resumeStrings.changed);
    this.agent={id:agent.ref.id,name:agentName(agent)};this.conversationId=conversation.id;this.lastResult=undefined;
    return {title:conversation.title,messages:conversation.messages.map(m=>({prompt:m.prompt,answer:m.answer,sql:m.sql??null,proposals:(m as {proposals?:unknown}).proposals}))};
  }

  async references(query:string,signal?:AbortSignal):Promise<Citation[]>{
    const w=this.client(),workspaceId=this.workspaceId,subjectId=this.subjectId,tenantId=this.tenantId;
    const page=await w.search.query({...(query?{q:query}:{}),mode:'prefix',types:'object,table,dataset,notebook',limit:10,sort:'title'},{signal});
    signal?.throwIfAborted();
    if(this.#client!==w||this.subjectId!==subjectId||this.workspaceId!==workspaceId||this.tenantId!==tenantId)throw new DOMException('Session changed','AbortError');
    return citationsFromPage(page,workspaceId??'',tenantId??'');
  }

  async confirmReference(query:string,selected:Citation,signal?:AbortSignal):Promise<Citation>{
    const current=(await this.references(query,signal)).find(item=>item.kind===selected.kind&&item.resource.id===selected.resource.id&&item.resource.tenantId===selected.resource.tenantId&&item.resource.workspaceId===selected.resource.workspaceId);
    if(!current)throw new Error(citationStrings.unavailable);
    return current;
  }

  /**
   * * Ask Tess. No agent chosen, talk to the full Tess (the global agent, the same as the web chat: search, memory, SQL, connectors
   * and proposals).With a Tess Agent chosen (`/agent`), use the path of the Tess Agents. The conversation follows between questions.
   */
  async askTess(prompt: string,execution:TessExecution={}): Promise<TessOutput> {
    if(!this.agent)return this.askFullTess(prompt,execution);
    const generation=++this.#tessGeneration;
    const check=()=>{execution.signal?.throwIfAborted();if(generation!==this.#tessGeneration)throw new DOMException('Superseded','AbortError');};check();
    const w = this.client();
    const agent=this.agent;
    check();
    const conversationId=this.conversationId??(await w.tessAgents.createConversation(agent.id, prompt.slice(0, 60))).id;
    check();this.conversationId=conversationId;
    const reset=()=>{if(generation===this.#tessGeneration&&this.conversationId===conversationId)this.conversationId=undefined;};
    execution.signal?.addEventListener('abort',reset,{once:true});
    // Tess can take a lot more than the SDK standard 30 s to answer: the question waits up to 5 min without repeating
    // (repeat sending the question twice). The screen shows Tess thinking in the meantime; Esc stops waiting.
    const slow = new WorkspaceClient({ host: w.config.host, token: w.config.token, env: {}, userAgentSuffix: CLI_USER_AGENT, retry: { maxRetries: 0 }, requestTimeoutMs: TESS_TIMEOUT_MS });
    try{
      let output:TessOutput|undefined,refs:TessProposalRef[]=[];
      for await(const event of slow.tessAgents.sendMessageStream(agent.id,conversationId,prompt,{signal:execution.signal})){
        check();
        if(event.type==='progress')execution.onProgress?.(event.stage);
        if(event.type==='message'){output={agentName:agent.name,answer:this.redact(event.message.answer),sql:event.message.sql?this.redact(event.message.sql):null,proposals:[]};refs=proposalRefs(event.message);}
      }
      if(!output)throw new Error(tessStreamStrings.missing);
      // The message is already confirmed: From now on, cancel only stops showing the card without abandoning the conversation.
      if(refs.length)output.proposals=await this.proposals(refs,w,generation);
      return output;
    }catch(error){
      // Do not automatically repeat the writing whose result may have already been confirmed.
      reset();throw error;
    }finally{execution.signal?.removeEventListener('abort',reset);}
  }

  /** Tess completes: same web stream (global agent, conversation, invocation, steps to the final state). */
  async askFullTess(prompt:string,execution:TessExecution={}):Promise<TessOutput>{
    const generation=++this.#tessGeneration,signal=execution.signal;
    const check=()=>{signal?.throwIfAborted();if(generation!==this.#tessGeneration)throw new DOMException('Superseded','AbortError');};check();
    const w=this.client(),api=w.apiClient;
    // Network or 5xx before the invocation exists: wait for the installation to return and repeat only the step that failed once.
    // POST always take the same Idempotency-Key, so repetition never creates a second conversation or invocation.
    const retry=<T>(step:()=>Promise<T>,times=1)=>this.#resilient(step,signal,()=>execution.onReconnect?.(),times);
    const conversationKey=randomUUID(),invocationKey=randomUUID();
    const agent=(await retry(()=>api.do<TessDefaultAgent>('GET','/v1/tess/agent'))).agent;check();
    if(!agent?.id)throw new Error(cliText.noTessAgentIsAvailableInThis2);
    let conversationId=this.conversationId;
    if(!conversationId){
      const created=await retry(()=>api.do<Conversation>('POST','/v1/conversations',{body:{agent:refOf(agent)},idempotencyKey:conversationKey}));check();
      conversationId=created.ref.id;this.conversationId=conversationId;
    }
    const conv=await retry(()=>api.doRaw<Conversation>('GET',`/v1/conversations/${encodeURIComponent(conversationId)}`));check();
    const etag=conv.etag??(typeof (conv.data as {etag?:unknown}).etag==='string'?(conv.data as unknown as {etag:string}).etag:undefined);
    const body={mode:'ask',conversation:refOf(conv.data.ref),prompt,sources:[],budget:{cpuMillis:30000,memoryBytes:268435456,timeoutSeconds:120,inputBytes:400000,outputBytes:64000,egressHosts:[],maxCalls:8},effort:this.effort,...(this.model?{model:this.model}:{})};
    const accepted=await retry(()=>api.do<TessInvocationReceipt>('POST',`/v1/agents/${encodeURIComponent(agent.id)}/invocations`,{body,idempotencyKey:invocationKey,...(etag?{etag}:{})}));check();
    const path=`/v1/agent-invocations/${encodeURIComponent(accepted.ref.id)}`;
    execution.onProgress?.('context_validated');
    // Esc really cancels the server summoning (not only waits).
    const cancel=()=>{void (async()=>{try{const r=await api.do<TessInvocationReceipt>('GET',path);await api.do('POST',`${path}/cancel`,{body:{},etag:`"${r.version}"`});}catch{/* has already finished or not accessed */}})();};
    signal?.addEventListener('abort',cancel,{once:true});
    try{
      let receipt=accepted,after=0,sawStep=false;const steps:TessInvocationSteps['items']=[];let deadline=Date.now()+TESS_TIMEOUT_MS;
      // The invocation already exists: if the installation falls, waits to return and reads the same (GET is safe; never creates another).
      const poll=async<T>(step:()=>Promise<T>):Promise<T>=>{let waited=false;const r=await this.#resilient(step,signal,()=>{waited=true;execution.onReconnect?.();},20);if(waited)deadline=Date.now()+TESS_TIMEOUT_MS;return r;};
      for(let delay=400;!SETTLED.has(receipt.state);delay=Math.min(2000,Math.round(delay*1.5))){
        await sleepUnlessAborted(delay,signal);check();
        if(Date.now()>deadline)throw new Error(tessStreamStrings.timedOut);
        receipt=await poll(()=>api.do<TessInvocationReceipt>('GET',path));check();
        const page=await poll(()=>api.do<TessInvocationSteps>('GET',`${path}/steps`,{query:after>0?{after}:{}}));check();
        if(page.items.length){steps.push(...page.items);after=page.nextAfter;sawStep=true;}
        execution.onProgress?.(sawStep?'model_pending':'context_validated');
      }
      execution.onProgress?.('saving');
      if(receipt.state==='cancelled')throw new Error(tessStreamStrings.interrupted);
      const result=receipt.result;
      if(!result){
        if(receipt.state==='awaiting_approval')throw new Error(tessStreamStrings.awaitingStep);
        throw new Error(receipt.error?.code?`${tessStreamStrings.failed} (${receipt.error.code})`:tessStreamStrings.missing);
      }
      const names=[...new Set([...steps.flatMap(s=>s.found??[]),...(result.sources??[]).map(sourceLabel)])].slice(0,8);
      const answer=this.redact(result.answer)+(names.length?`\n\n${tessStreamStrings.sources}${names.map(n=>this.redact(n)).join(', ')}`:'');
      const output:TessOutput={agentName:'Tess',answer,sql:sqlOf(steps,x=>this.redact(x)),proposals:[],routing:(result as {routing?:RoutingBlock}).routing};
      if(result.proposal){
        const pid=result.proposal.id;let digest='unknown',actionTypeId='',status='';
        try{const p=await w.actionProposals.get(pid);digest=p.previewDigest;actionTypeId=p.definition?.id??'';status=p.state;}catch{/* the reading below shows how unavailable */}
        const step=steps.find(s=>s.toolName==='propose_action'&&(s.output??'').startsWith(`Proposal ${pid} `));
        output.proposals=await this.proposals([{proposalId:pid,actionTypeId,digest,summary:step?.title??'',status}],w,generation);
      }
      return output;
    }finally{signal?.removeEventListener('abort',cancel);}
  }

  /** The routing of Tess now (`default` policy and registered models).Nil when the person cannot read. */
  async routingChoice():Promise<RoutingChoice|null>{
    const api=this.client().apiClient;
    try{
      const policy=await api.do<Parameters<typeof routingChoice>[0]>('GET','/v1/routing-policies/default');
      const registry=await api.do<NonNullable<Parameters<typeof routingChoice>[1]>>('GET','/v1/ai-gateway/registry').catch(()=>null);
      return routingChoice(policy,registry);
    }catch{return null;}
  }

  /** Reread the proposals cited by Tess with the current identity; session exchanged in the middle discards the result. */
  async proposals(refs:TessProposalRef[],w:WorkspaceClient=this.client(),generation=this.#tessGeneration):Promise<ProposalView[]>{
    const subject=this.subjectId,tenant=this.tenantId,workspace=this.workspaceId;
    const views=await checkProposals(w,refs);
    if(this.#client!==w||generation!==this.#tessGeneration||this.subjectId!==subject||this.tenantId!==tenant||this.workspaceId!==workspace)return[];
    return views.map(v=>({...v,ref:{...v.ref,summary:this.redact(v.ref.summary)},effects:v.effects.map(e=>({...e,value:this.redact(e.value)}))}));
  }

  async chooseAgent(id: string): Promise<{ id: string; name: string }> {
    const generation=++this.#tessGeneration;
    const agent = await this.client().tessAgents.get(id);
    if(generation!==this.#tessGeneration)throw new DOMException('Superseded','AbortError');
    this.agent = { id: agent.ref.id, name: agentName(agent) };
    this.conversationId = undefined;
    return this.agent;
  }

  loadHistory(): string[] {
    try {
      if (!existsSync(this.historyFile)) return [];
      return readFileSync(this.historyFile, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) as string; } catch { return ''; } }).filter(Boolean).slice(-HISTORY_MAX);
    } catch { return []; }
  }

  /** A JSON line per entry; known tokens come out masked and /login is never recorded with arguments. */
  saveHistory(line: string): void {
    const entry = /^\/login\b/.test(line) ? '/login' : this.redact(line);
    try {
      appendFileSync(this.historyFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      const all = readFileSync(this.historyFile, 'utf8').split('\n').filter(Boolean);
      if (all.length > HISTORY_MAX * 2) writeFileSync(this.historyFile, `${all.slice(-HISTORY_MAX).join('\n')}\n`, { mode: 0o600 });
    } catch { /* history is convenience: without disk, goes without it */ }
  }
}

export const agentName = (a: TessAgent): string => ((a.definition as { name?: string } | null)?.name ?? a.ref.id);

/**
 * If the address has no scheme, use http:// for loopback addresses and https:// for other hosts.
 * For example, datacube.example.com becomes https://datacube.example.com. Return undefined for invalid addresses.
 */
export function completeHost(input: string): string | undefined {
  let text = input.trim().replace(/\/+$/, '');
  if (!text) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `${/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:|$)/i.test(text) ? 'http' : 'https'}://${text}`;
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (!url.hostname || url.username || url.password || url.search || url.hash) return undefined;
    return normalizeHost(url.toString());
  } catch { return undefined; }
}

/**
 * * Search for an installation on this computer for public health /readyz. The port is DATACUBE_PORT, otherwise the installation
 * made by Datacube Setup or CLI (state.json in DATACUBE_ROOT or ~/.datacube), if not standard 8470.
 */
export async function findLocalInstallation(env: Env, doFetch: typeof fetch = fetch): Promise<string | null> {
  const port = Number(env.DATACUBE_PORT ?? new Layout(env).readState()?.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = `http://127.0.0.1:${port}`;
  try {
    const r = await doFetch(`${host}/readyz`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    // Ready (200) or rising (503): is the installation of `datacube up`.
    return r.status === 200 || r.status === 503 ? host : null;
  } catch { return null; }
}

const SETTLED=new Set(['succeeded','awaiting_approval','failed','cancelled','effect_uncertain']);
const refOf=(r:ResourceRef):ResourceRef=>({tenantId:r.tenantId,workspaceId:r.workspaceId,kind:r.kind,id:r.id,version:r.version});
const sleepUnlessAborted=(ms:number,signal?:AbortSignal):Promise<void>=>new Promise((resolve,reject)=>{
  const timer=setTimeout(resolve,ms);
  signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));},{once:true});
});
/** The last SQL that Tess rotated (step run_sql), when the step entry brings the command; otherwise, without separate SQL. */
function sqlOf(steps:TessInvocationSteps['items'],redactText:(t:string)=>string):string|null{
  for(const step of [...steps].reverse()){
    if(step.toolName!=='run_sql'||typeof step.input!=='string')continue;
    let text:unknown=step.input;
    try{const parsed=JSON.parse(step.input) as Record<string,unknown>;text=parsed.sql??parsed.statement??parsed.query;}catch{/* input is already SQL */}
    if(typeof text==='string'&&text.trim())return redactText(text);
  }
  return null;
}
