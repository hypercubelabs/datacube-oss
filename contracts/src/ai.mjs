import { ref, str, en, arr, int, bool, literal, obj, id, digest, time, nullable, resource, when, decimal, uri, dictionary } from './common.mjs';
// Model name as the provider knows it (`gpt-4o`, `meta-llama/Llama-3-8b`, `modelo@20260101`): go to the provider in the body of the call, never on a path.
export const providerModelName = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,255}$' };
// fixo/regras mode (DAT-43) rule table: the model fixed by order type. The rest of the order (context window, cheaper, first in the list) is fixed on the router.
// Auto routing (ADR-27): Task types that the Tess classifier returns (pure function, no model call) and model levels.
export const taskTypes = ['chat', 'explain', 'describe', 'sql_simple', 'sql_complex', 'sql_fix', 'act', 'long_context', 'internal'];
// Limit per minute (fixed window of 60 s). `key`: `endpoint` counts all calls from the endpoint; `user` counts each pessoa/service apart. At least one of the two values.
export const gatewayRateLimit = obj({ key: en('endpoint', 'user'), calls: int(1, 1000000000), tokens: int(1, 1000000000000) }, ['calls', 'tokens']);
// AI Guardrails (SRV-08). PII in and out: none (nothing), block (refuses 400 without echoing the data) or mask (exchanges by [PII:TIPO]). Safety filtering: a model of AI Gateway (safetyModel from the policy list) itself classifies the text as safe or unsafe; Unavailable classifier = block (fail-closed).
export const gatewayGuardrails = obj({ inputPii: en('none', 'block', 'mask'), outputPii: en('none', 'block', 'mask'), inputSafety: bool, outputSafety: bool, safetyModel: id }, ['inputPii', 'outputPii', 'inputSafety', 'outputSafety', 'safetyModel']);
export const gatewayConfig = obj({ rateLimits: arr(gatewayRateLimit, 0, 2), fallbackEnabled: bool, usageTracking: bool, inferenceTable: bool, routeOptimized: bool, guardrails: gatewayGuardrails }, ['rateLimits', 'fallbackEnabled', 'usageTracking', 'inferenceTable', 'routeOptimized', 'guardrails']);
export const modelPrice = {oneOf: [
  obj({ currency: literal('USD'), inputPerMillion: decimal, outputPerMillion: decimal, observedAt: time }),
  obj({ currency: literal('USD'), billing: literal('provider_managed'), inputPerMillion: {type:'null'}, outputPerMillion: {type:'null'}, observedAt: time }),
]};
export const routingRules = obj({
  providerManagedModel: id,
  pinnedByMode: obj({ ask: id, explain: id, act: id }, ['ask', 'explain', 'act']),
  // `automatic` mode (Auto): level of each model (without value, deducted by price), level by task type, standard cost range, reservation and choice of the person.
  modelTiers: { type: 'object', maxProperties: 200, propertyNames: id, additionalProperties: en('fast', 'strong') },
  taskTiers: obj(Object.fromEntries(taskTypes.map(t => [t, en('fast', 'strong', 'largest')])), taskTypes),
  costTier: en('low', 'balanced', 'high'),
  // In `fixed` mode and `automatic`: model ids, in the order of the reserve (which comes after the chosen one, when it fails, does not fit or is out of the air).
  fallbackOrder: arr(id, 0, 200),
  allowPersonModelChoice: bool,
  // Serving endpoints (SRV-02, SRV-03): per endpoint (model id that the screen lists), entities served and the traffic division in %. Entries that add up to 100
  // (checked in the registration and router); `version` is from the server (sobe each entity edition) and the client does not choose it. No input = 1 entity with 100%.
  servedEndpoints: { type: 'object', maxProperties: 200, propertyNames: id, additionalProperties: obj({ version: int(1, 1000000), entities: arr(obj({ name: id, model: id, trafficPercentage: int(0, 100) }), 1, 20) }) },
  // Edit AI Gateway (SRV-05/06/07/09): per endpoint, the call limits and tokens per minute (by endpoint and per user), the use of other entities as a booking,
  // the use tracking (system.ai.gateway_usage) and the pedido/resposta record (system.ai.inference_payload). No input = reservation turned on, use connected, no limits, no registration.
  gateway: { type: 'object', maxProperties: 200, propertyNames: id, additionalProperties: gatewayConfig },
}, ['providerManagedModel', 'modelTiers', 'taskTiers', 'costTier', 'fallbackOrder', 'allowPersonModelChoice', 'servedEndpoints', 'gateway']);
// Observed use of a call: what the provider does not report is null and the cost becomes `not_measured`. Nothing is estimated or invented.
// Fixed mode: a model set for each type of request (without this there is no "administrator model").
export const fixedNeedsRules = when('mode', ['fixed'], { required: ['rules'], properties: { rules: { type: 'object', required: ['pinnedByMode'], properties: { pinnedByMode: { type: 'object', required: ['ask', 'explain', 'act'] } } } } });
export const modelUsage = { ...obj({ inputTokens: nullable(int()), outputTokens: nullable(int()), costUsd: nullable(decimal), costKind: en('estimated', 'observed', 'confirmed', 'not_measured'), cachedInputTokens: int() }, ['cachedInputTokens']), allOf: [when('costKind', ['not_measured'], { properties: { costUsd: { type: 'null' } } }), when('costKind', ['estimated', 'observed', 'confirmed'], { properties: { costUsd: decimal } })] };
export const ai = {
  // Result of a provider connection test (POST /v1/providers/{id}/test): a minimal call by the router; never brings template text or key.
  ProviderTestResult: obj({ ok: bool, provider: ref('ResourceRef'), latencyMillis: nullable(int()), reason: nullable(en('disabled', 'no_key', 'not_in_use', 'blocked', 'denied', 'provider_error')) }),
  Provider: resource({ kind: en('hosted', 'local'), endpoint: uri, credential: nullable(ref('SecretRef')), regions: arr(id, 1), retention: en('none', 'provider_policy'), allowed: bool, revision: int(1), createdBy: id, createdByName: nullable(str(320)) }, ['createdBy', 'createdByName']),
  Model: resource({ provider: ref('ResourceRef'), providerModelId: providerModelName, providerRevision: nullable(id), reproducibility: en('pinned', 'provider_unversioned'), capabilities: arr(en('text', 'vision', 'embedding', 'tool_call', 'structured_output'), 1), contextTokens: int(1, 10000000), price: modelPrice, allowed: bool, createdBy: id, createdByName: nullable(str(320)) }, ['createdBy', 'createdByName']),
  RoutingPolicy: resource({ mode: en('fixed', 'rules', 'automatic'), automaticEnabled: bool, allowedModels: arr(ref('ResourceRef'), 1), allowedDeciders: arr(ref('ResourceRef')), regions: arr(id, 1), retention: en('none', 'provider_policy'), externalContextAllowed: bool, decider: nullable(ref('ResourceRef')), minimumConfidence: { type: 'number', minimum: 0, maximum: 1 }, fallback: literal('local_rules'), decisionTimeoutMillis: int(1, 3000), budgetUsd: decimal, rules: routingRules, createdBy: id, createdByName: nullable(str(320)) }, ['rules', 'createdBy', 'createdByName']),
  RoutingDecision: obj({ selected: ref('ResourceRef'), candidates: arr(obj({ model: ref('ResourceRef'), score: { type: 'number', minimum: 0, maximum: 1 }, confidence: { type: 'number', minimum: 0, maximum: 1 } }), 1), decider: ref('ResourceRef'), reason: en('fixed', 'rules', 'automatic', 'timeout_fallback', 'low_confidence_fallback', 'error_fallback'), policyVersion: id, costUsd: decimal, latencyMillis: int(), trace: ref('RoutingTrace') }, ['trace']),
  // Reason for choosing each model invocation (ADR-27): the screen shows "Answered by <model> · Auto · <type>".
  RoutingTrace: obj({ routing: en('auto', 'fixed'), taskType: nullable(en(...taskTypes)), tier: nullable(en('fast', 'strong', 'largest')), costTier: en('low', 'balanced', 'high'), fallbackFrom: id, escalated: bool, servedEntity: id, usageTracked: bool }, ['fallbackFrom', 'escalated', 'servedEntity', 'usageTracked']),
  Source: obj({ resource: ref('ResourceRef'), snapshot: ref('SnapshotRef'), citationId: id, locator: str(2048), policyVersion: id, kind: en('dataset', 'object', 'document', 'memory'), contentDigest: digest }),
  Conversation: resource({ agent: ref('ResourceRef'), subjectId: id, instructionVersion: id, messages: arr(obj({ id, role: en('user', 'assistant', 'tool'), content: str(200000), invocation: nullable(ref('ResourceRef')), sources: arr(ref('Source')) }), 0, 1000), state: en('active', 'archived', 'deleted'), revision: int(1) }),
  Agent: resource({ instructionsDigest: digest, modelPolicy: ref('ResourceRef'), tools: arr(ref('ResourceRef')), logic: arr(obj({ id, kind: en('prompt', 'retrieve', 'tool', 'branch'), next: arr(id), definitionDigest: digest })), output: ref('InputContract'), maxSteps: int(1, 1000), state: en('draft', 'published', 'retired') }),
  ToolDefinition: resource({ action: nullable(ref('ResourceRef')), capability: en('read', 'propose_action'), input: ref('InputContract'), output: ref('InputContract'), adapter: en('internal', 'mcp'), server: nullable(ref('ResourceRef')), allowedOperations: arr(id, 1), maxCalls: int(1, 1000), description: str(500) }),
  AgentRequest: obj({ mode: en('ask', 'explain'), conversation: ref('ResourceRef'), prompt: str(200000), sources: arr(ref('ResourceRef')), budget: ref('Budget') }),
  ModelInvocation: resource({ agent: ref('ResourceRef'), conversation: ref('ResourceRef'), mode: en('ask', 'explain', 'act'), provider: ref('ResourceRef'), model: ref('ResourceRef'), modelRevision: nullable(id), reproducibility: en('pinned', 'provider_unversioned'), parameters: ref('ParameterValues'), promptTemplate: ref('ResourceRef'), sources: arr(ref('Source')), memoryIds: arr(id), policyVersion: id, routing: ref('RoutingDecision'), budget: ref('Budget'), attempts: arr(obj({ model: ref('ResourceRef'), provider: ref('ResourceRef'), state: en('accepted', 'running', 'succeeded', 'failed', 'timeout'), latencyMillis: int() })), usage: modelUsage, state: en('accepted', 'running', 'succeeded', 'failed', 'canceled'), answer: str(200000), stepsRead: arr(ref('ResourceRef')), proposal: ref('ResourceRef') }, ['answer', 'proposal']),
  ToolInvocation: resource({ tool: ref('ResourceRef'), contractDigest: digest, arguments: ref('ParameterValues'), principal: ref('Principal'), policyVersion: id, callIndex: int(1, 1000), invocation: ref('ResourceRef'), state: en('accepted', 'denied', 'succeeded', 'failed'), output: ref('ParameterValues') }, ['output']),
  Evaluation: resource({ suite: ref('ResourceRef'), agent: ref('ResourceRef'), model: ref('ResourceRef'), evaluator: ref('ResourceRef'), dataset: ref('SnapshotRef'), split: en('train', 'development', 'test'), corpus: arr(ref('SnapshotRef')), parameters: ref('ParameterValues'), repetitions: int(1, 1000), seeds: arr(int()), state: en('queued', 'running', 'succeeded', 'failed'), metrics: arr(obj({ name: en('task_success', 'citation_validity', 'correct_refusal', 'leakage', 'prompt_injection', 'action_safety', 'latency_ms', 'cost_usd'), value: decimal, lower: decimal, upper: decimal })), criticalFailures: int(), report: nullable(ref('ResourceRef')) }),
  KnowledgeChunk: resource({ source: ref('Source'), documentDigest: digest, chunkDigest: digest, parser: ref('ResourceRef'), text: str(200000), embeddingModel: nullable(ref('ResourceRef')), embeddingDimensions: nullable(int(1, 65536)), index: ref('ResourceRef'), policyVersion: id }),
  Memory: resource({ scope: en('personal', 'project', 'workspace', 'object'), ownerSubjectId: id, binding: nullable(ref('ResourceRef')), text: str(300), reason: str(500), kind: en('preference', 'decision', 'fact', 'person', 'recipe'), confidence: { type: 'number', minimum: 0, maximum: 1 }, sources: arr(ref('Source'), 1), sourceKind: en('conversation', 'comment', 'mcp', 'manual'), state: en('active', 'pending', 'superseded', 'deleted'), previousVersions: arr(ref('ResourceRef')), createdAt: time, lastUsedAt: nullable(time), useCount: int(), policyVersion: id, approval: ref('ResourceRef'), deletionLedgerId: id }, ['approval', 'deletionLedgerId']),
  MemoryRequest: obj({ scope: en('personal', 'project', 'workspace', 'object'), binding: nullable(ref('ResourceRef')), text: str(300), reason: str(500), kind: en('preference', 'decision', 'fact', 'person', 'recipe'), sources: arr(ref('ResourceRef'), 1), explicitRequest: bool }),
  ImprovementProposal: resource({ targetKind: en('skill', 'tool_description', 'routing_rules', 'memory_rules', 'memory_extractor'), baseline: ref('ResourceRef'), candidate: ref('ResourceRef'), diffDigest: digest, evaluation: ref('ResourceRef'), heldOutDataset: ref('SnapshotRef'), criticalFailures: literal(0), purposePreserved: literal(true), budgetUsd: decimal, learningConsent: literal(true), state: en('proposed', 'approved', 'rejected', 'applied', 'reverted'), approval: ref('ResourceRef'), appliesTo: literal('new_conversations'), rollback: ref('ResourceRef') }, ['approval']),
  MlExperiment: resource({ training: ref('SnapshotRef'), validation: ref('SnapshotRef'), test: ref('SnapshotRef'), featureSet: ref('ResourceRef'), label: id, pointInTime: time, trainingRun: ref('ResourceRef'), modelArtifact: ref('ResourceRef'), metrics: dictionary(decimal), state: en('draft', 'training', 'evaluating', 'registered', 'failed') }),
  ModelEndpoint: {oneOf:[resource({ model: ref('ResourceRef'), artifactDigest: digest, runtime: ref('ResourceRef'), state: en('deploying', 'ready', 'draining', 'stopped', 'failed'), policyVersion: id, budget: ref('Budget'), driftMonitor: ref('ResourceRef'), rollback: ref('ResourceRef') }),resource({model:ref('ResourceRef'),artifactDigest:digest,engine:literal('portable-cpu-v1'),state:en('ready','stopped'),policyVersion:id,features:arr(id,1,64)})]},
};
ai.Model.allOf = [when('reproducibility', ['pinned'], { properties: { providerRevision: id } })];
ai.RoutingPolicy.allOf = [when('mode', ['automatic'], { properties: { automaticEnabled: literal(true) } }), when('mode', ['fixed', 'rules'], { properties: { automaticEnabled: literal(false) } }), fixedNeedsRules];
ai.ModelInvocation.allOf = [{ if: { properties: { mode: { const: 'act' }, state: { const: 'succeeded' } }, required: ['mode', 'state'] }, then: { required: ['proposal'] } }, { if: { properties: { mode: { enum: ['ask', 'explain'] }, state: { const: 'succeeded' } }, required: ['mode', 'state'] }, then: { required: ['answer'] } }, when('mode', ['ask', 'explain'], { not: { required: ['proposal'] } }), when('reproducibility', ['pinned'], { properties: { modelRevision: id } })];
ai.Memory.allOf = [when('scope', ['project', 'object'], { properties: { binding: ref('ResourceRef') } }), { if: { properties: { scope: { enum: ['project', 'workspace', 'object'] }, state: { const: 'active' } }, required: ['scope', 'state'] }, then: { required: ['approval'] } }, when('state', ['deleted'], { required: ['deletionLedgerId'] })];
// DAT-25: `sources` cites the actual revision of memory; `origins` preserves the source references.
// You don't invent a conversation snapshot. Optional fields preserve existing v1 consumers.
ai.Memory.properties.origins = arr(ref('ResourceRef'), 1, 20);
ai.Memory.properties.updatedAt = time;
ai.MemoryRequest.properties.sourceKind = en('conversation', 'comment', 'mcp', 'manual');
ai.MemoryRequest.properties.target = ref('ResourceRef');
ai.MemoryHistory = obj({ items: arr(ref('Memory'), 0, 1000), decisions: arr(obj({ ref: ref('ResourceRef'), memory: ref('ResourceRef'), decision: en('approve', 'reject'), subjectId: id, decidedAt: time }), 0, 1000), policyVersion: id });
ai.MemoryDecisionRequest = obj({ reason: str(500) }, ['reason']);
ai.MemoryForgetReceipt = obj({ memory: ref('ResourceRef'), ledgerId: id, state: literal('deleted'), forgottenAt: time });
ai.ImprovementProposal.allOf = [when('state', ['approved', 'applied'], { required: ['approval'] })];

// Act only creates ActionProposal, never approve or execute.
ai.AgentRequest.properties.mode.enum.push('act');

ai.Conversation.properties.messages.items.properties.citationIds = {type:'array',items:{type:'string',minLength:1,maxLength:128},maxItems:64};

// DAT-48/51 (additional, all optional): history, title, fix, approval mode, feedback, real steps and suggestions.
Object.assign(ai.Conversation.properties, {
  title: str(300), summary: str(500), pinned: bool, approvalMode: en('ask', 'auto'), titleSource: en('provisional', 'model', 'user'), createdAt: time, updatedAt: time,
  // Only changes when the message list changes (answer, pass approved); title, fix, mode and feedback move the review, not here.
  contentRevision: int(0),
  // DAT-177 T5: total chat messages (the `messages` list only brings the latest ones; the previous ones come paged).
  messageCount: int(0),
});
Object.assign(ai.Conversation.properties.messages.items.properties, {
  feedback: nullable(en('good', 'bad')), steps: arr(ref('TessMessageStep'), 0, 64), followUps: arr(str(200), 0, 3),
  // DAT-291: the source of the answer has been deleted, changed or ceased to be readable. The text, steps and fonts do not come; `content` only brings the warning.
  unavailable: bool,
});
// DAT-177 T5: Single message (tess.conversation_messages) and long conversation summary (tess.conversation_summaries, internal).
ai.ConversationMessage = JSON.parse(JSON.stringify(ai.Conversation.properties.messages.items));
ai.ConversationContextSummary = obj({ conversation: ref('ResourceRef'), version: int(1), coversToSeq: int(1), covered: arr(obj({ id, seq: int(1), contentRevision: int(1) }), 1, 100000), text: str(20000), tokenCount: int(0), tokenMethod: en('estimated', 'provider'), promptVersion: str(64), state: en('active', 'invalidated') });
// ADR-27: `high` asks for the high cost range; `model` is the explicit choice of the person (only if the policy has allowPersonModelChoice and the model is among the allowed ones).
ai.AgentRequest.properties.effort = en('auto', 'low', 'high');
ai.AgentRequest.properties.model = id;

// DAT-175 T3 (additional, optional): context envelope. The server resolves and authorizes everything; client text never becomes authority.
const contextOperations = ['chat', 'notebook.generate', 'sql.generate', 'sql.explain', 'sql.fix', 'catalog.describe', 'catalog.ask', 'dashboard.widget', 'automation.describe'];
ai.AgentRequest.properties.context = obj({
  surface: en('panel', 'sql_editor', 'notebook', 'catalog', 'dashboard', 'home', 'automations', 'genie', 'cli'),
  operation: en(...contextOperations),
  operationInput: { type: 'object', additionalProperties: true },
  selection: arr(ref('ResourceRef'), 0, 64),
  screen: obj({ kind: str(64), id: str(128), revision: str(64) }, ['revision']),
  language: { type: 'string', pattern: '^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$', maxLength: 35 },
}, ['operationInput', 'selection', 'screen', 'language']);

