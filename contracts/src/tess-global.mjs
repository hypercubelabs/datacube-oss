import { obj, ref, str, id, arr, int, en, nullable, bool, time, literal } from './common.mjs';
// DAT-48/51: Global Tess (panel, history, customizations). Additive on DAT-44/DAT-25; no existing route changes.
const tools = ['object', 'relation', 'saved_query', 'dataset', 'policy_search', 'semantic_search', 'memory_recall', 'find_tables', 'run_sql', 'propose_action', 'query_objects', 'call_function'];
// DAT-176 T4: Capacity catalog tools (overlay stable ids) appear in the steps; the agent spec follows only with the original 12.
const capabilityTools = ['mcp_tool', 'connector_tool', 'discover_capabilities', 'read_run', 'read_run_attempt', 'explain_pipeline', 'propose_dashboard', 'propose_database_connection', 'propose_ingestion'];
const cell = { anyOf: [{ type: 'string', maxLength: 1000 }, { type: 'null' }] };
const invocationStates = ['queued', 'running', 'awaiting_approval', 'cancel_requested', 'effect_uncertain', 'succeeded', 'failed', 'cancelled'];
const invocationEvents = ['queued', 'started', 'step_started', 'step_completed', 'model_completed', 'awaiting_approval', 'approved', 'rejected', 'cancel_requested', 'finish_requested', 'cancelled', 'effect_uncertain', 'succeeded', 'failed', 'lease_expired'];
export const tessGlobal = {
  // `table` (run_sql: columns, up to 100 rows and the total run result) and `found` (find_tables: full names) are optional; only the server saves them, reading from the owner.
  TessStepTable: obj({ columns: arr(str(128), 1, 64), rows: arr(arr(cell, 1, 64), 0, 100), total: int(0), truncated: bool, runId: id }),
  TessMessageStep: obj({ id, kind: en('tool', 'thought', 'search'), title: str(300), state: en('running', 'done', 'failed', 'awaiting_approval'), toolName: en(...tools, ...capabilityTools), input: str(4000), output: str(4000), startedAt: time, durationMs: int(0), sources: arr(str(128), 0, 64), table: ref('TessStepTable'), found: arr(str(300), 0, 20) }, ['id', 'toolName', 'input', 'output', 'table', 'found']),
  TessDefaultAgent: obj({ agent: ref('ResourceRef'), effort: arr(en('auto', 'low', 'high'), 1, 3), approvalMode: en('ask', 'auto') }),
  // DAT-196: which the admin blocks from going to the cloud template. Default (nothing saved): version 0 and empty list = all allowed.
  HostedDataPolicyBlock: { oneOf: [obj({ kind: en('object-type', 'dataset', 'connector'), id: str(256) }), obj({ kind: literal('memory') })] },
  HostedDataPolicy: obj({ version: int(0), allowHostedData: bool, blocked: arr(ref('HostedDataPolicyBlock'), 0, 200), updatedBy: nullable(str(256)), updatedAt: nullable(time) }),
  HostedDataPolicyRequest: obj({ allowHostedData: bool, blocked: arr(ref('HostedDataPolicyBlock'), 0, 200) }),
  // DAT-176 T4: capabilities catalog. Merge does not activate anything: admin connects by workspace (unchangeable version, If-Match, audit).
  TessCapabilityEntry: obj({ id: id, title: str(1000), mode: en('read', 'proposal-only'), version: int(1), compatibleVersions: arr(int(1), 1, 8), risk: en('low', 'medium', 'high'), approvalRequired: bool, owner: str(64), available: bool, unavailableReason: nullable(en('handler_missing', 'migration_missing', 'port_missing')), active: bool, activeVersion: nullable(int(1)) }),
  TessCapabilityActivation: obj({ version: int(0), catalogDigest: str(100), decider: { ...bool, deprecated: true, description: 'Obsolete (ADR-27): the T4.4 decision maker has left. The field is accepted, saved and without effect, so as not to break customers.' }, active: arr(obj({ id: id, version: int(1) }), 0, 64), capabilities: arr(ref('TessCapabilityEntry'), 0, 64), updatedBy: nullable(str(256)), updatedAt: nullable(time) }),
  TessCapabilityActivationRequest: obj({ active: arr(obj({ id: id, version: int(1) }), 0, 64), decider: { ...bool, deprecated: true, description: 'Obsolete (ADR-27): the T4.4 decision maker has left. The field is accepted, saved and without effect, so as not to break customers.' } }, ['decider']),
  TessCapabilityProposal: obj({ proposalId: id, capabilityId: id, capabilityVersion: int(1), catalogDigest: str(100), inputDigest: str(100), previewDigest: str(100), summary: str(300), state: en('proposed', 'approved', 'rejected', 'discarded'), createdAt: time }),
  // DAT-198: pgvector operating proof line (tess.vector_probes, internal, no product API).
  VectorProbe: obj({ tenantId: id, workspaceId: id, probeId: id, label: str(100), embedding: arr({ type: 'number' }, 3, 3) }),
  ConversationSummary: obj({ ref: ref('ResourceRef'), title: str(300), summary: nullable(str(500)), pinned: bool, running: bool, createdAt: time, updatedAt: time }),
  // DAT-177 T5: paged reading of the full history (most recent first; `before` = sequence of the oldest message ever seen).
  ConversationMessagePage: obj({ items: arr(ref('ConversationMessage'), 0, 100), total: int(0), nextBefore: nullable(int(1)) }),
  ConversationSummaryPage: obj({ items: arr(ref('ConversationSummary'), 0, 100), nextCursor: nullable(str(2048)) }),
  ConversationPatch: { ...obj({ title: str(300), pinned: bool, approvalMode: en('ask', 'auto') }, ['title', 'pinned', 'approvalMode']), minProperties: 1 },
  ConversationForkRequest: obj({ messageId: id }),
  MessageFeedbackRequest: obj({ rating: nullable(en('good', 'bad')) }),
  ConversationCancelRequest: obj({}),
  ConversationStepRequest: obj({}),
  ConversationCancelReceipt: obj({ conversation: ref('ResourceRef'), invocation: nullable(ref('ResourceRef')), state: en('cancelled', 'idle') }),
  // DAT-173 T1: durable invocation receipt. `result` (the authorized response) only exists in succeeded and awaiting_approval.
  TessInvocationReceipt: obj({ ref: ref('ResourceRef'), agent: ref('ResourceRef'), conversation: ref('ResourceRef'), mode: en('ask', 'explain', 'act'), state: en(...invocationStates), attempt: int(0), version: int(0), currentStep: int(0), queuedAt: time, startedAt: nullable(time), finishedAt: nullable(time), error: nullable(obj({ code: str(128) })), result: ref('TessInvocation') }, ['result']),
  TessInvocationEvent: obj({ ref: ref('ResourceRef'), seq: int(1), kind: en(...invocationEvents), attempt: int(0), payload: { type: 'object', additionalProperties: { anyOf: [{ type: 'string', maxLength: 128 }, { type: 'integer' }, { type: 'null' }] }, maxProperties: 8 }, createdAt: time }),
  TessInvocationCancelRequest: obj({}),
  // DAT-175 T3: "Skip to a faster answer": empty body, such as cancel.
  TessInvocationFinishNowRequest: obj({}),
  // DAT-174 T2: `data:` frame body GET /v1/agent-invocations/{id}/events. Durable (event = kind, id = seq) only with minimal references; ephemeral (delta/snapshot) without id.
  TessInvocationStreamFrame: obj({ seq: int(1), kind: en(...invocationEvents), attempt: int(0), payload: { type: 'object', additionalProperties: { anyOf: [{ type: 'string', maxLength: 128 }, { type: 'integer' }, { type: 'null' }] }, maxProperties: 8 }, at: time }),
  TessInvocationStreamDelta: obj({ attempt: int(0), text: str(32000) }),
  // DAT-203: invocation steps with label and detail (see, tables, count), read from checkpoint or saved message and with sources revalidated on time. `nextAfter` is the cursor for ?after=.
  // DAT-176 T4 Part 2 (d): Calls to the invocation model (references, in any state, including failure), to measure the cost of all by the provider tokens.
  TessInvocationSteps: obj({ invocation: ref('ResourceRef'), state: en(...invocationStates), items: arr(ref('TessMessageStep'), 0, 64), nextAfter: int(0), modelInvocations: arr(ref('ResourceRef'), 0, 64) }, ['modelInvocations']),
  ConversationForgetReceipt: obj({ conversation: ref('ResourceRef'), ledgerId: id, state: literal('deleted'), forgottenAt: time }),
};
const problem = { $ref: '#/components/responses/Problem' };
const done = (name, code = '200') => ({ [code]: { description: 'Authorized result of Tess; always private conversation of the person.', headers: { ETag: { description: 'Quote review for If-Match.', schema: { type: 'string' } } }, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } }, 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 429: problem, 503: problem });
export function tessGlobalPaths(paths) {
  const auth = [{ sessionBearer: [] }], key = { $ref: '#/components/parameters/IdempotencyKey' }, match = { $ref: '#/components/parameters/IfMatch' }, rid = { $ref: '#/components/parameters/RequestId' };
  const cid = { name: 'id', in: 'path', required: true, schema: id }, mid = { name: 'messageId', in: 'path', required: true, schema: id };
  const body = name => ({ required: true, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } });
  const op = (operationId, parameters, responses, requestBody) => ({ operationId, tags: ['tess'], 'x-owner': 'tess', 'x-implementation-status': 'implemented', security: auth, parameters: [rid, ...parameters], responses, ...(requestBody ? { requestBody } : {}) });
  paths['/v1/tess/hosted-data-policy'] = {
    get: op('get_v1_tess_hosted_data_policy', [], done('HostedDataPolicy')),
    put: op('put_v1_tess_hosted_data_policy', [key, match], done('HostedDataPolicy'), body('HostedDataPolicyRequest')),
  };
  paths['/v1/tess/capabilities'] = {
    get: op('get_v1_tess_capabilities', [], done('TessCapabilityActivation')),
    put: op('put_v1_tess_capabilities', [key, match], done('TessCapabilityActivation'), body('TessCapabilityActivationRequest')),
  };
  paths['/v1/tess/capability-proposals/{id}'] = { get: op('get_v1_tess_capability_proposals_id', [cid], done('TessCapabilityProposal')) };
  paths['/v1/tess/agent'] = { get: op('get_v1_tess_agent', [], done('TessDefaultAgent')) };
  (paths['/v1/conversations'] ??= {}).get = op('get_v1_conversations', [
    { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    { $ref: '#/components/parameters/Cursor' },
    { name: 'q', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 256 }, description: 'Filter it by the title.' },
  ], done('ConversationSummaryPage'));
  paths['/v1/conversations/{id}/messages'] = { get: op('get_v1_conversations_id_messages', [cid,
    { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    { name: 'before', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'if of the oldest message ever read.' },
  ], done('ConversationMessagePage')) };
  (paths['/v1/conversations/{id}'] ??= {}).patch = op('patch_v1_conversations_id', [cid, match], done('Conversation'), body('ConversationPatch'));
  paths['/v1/conversations/{id}/forget'] = { post: op('post_v1_conversations_id_forget', [cid, key, match], done('ConversationForgetReceipt'), body('DeletionCommand')) };
  paths['/v1/conversations/{id}/fork'] = { post: op('post_v1_conversations_id_fork', [cid, key, match], done('Conversation', '201'), body('ConversationForkRequest')) };
  paths['/v1/conversations/{id}/cancel'] = { post: op('post_v1_conversations_id_cancel', [cid, key, match], done('ConversationCancelReceipt'), body('ConversationCancelRequest')) };
  // DAT-173 T1: 202 with receipt; `Prefer: wait[=N]` (N <= 120) waits for the final state and returns 200 with the usual response.
  const prefer = { name: 'Prefer', in: 'header', required: false, schema: { type: 'string', pattern: '^wait(=([0-9]|[1-9][0-9]|1[01][0-9]|120))?$' }, description: 'wait or wait=N (seconds, maximum 120): wait for final status or approval.' };
  const accepted = (name, monitor, code = '202') => ({ [code]: { description: 'I\'ll take it. Follow the receipt.', headers: { Location: { schema: { type: 'string' } } }, links: { status: { operationId: monitor } }, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } } });
  const invoke = paths['/v1/agents/{id}/invocations'].post;
  invoke.parameters.push(prefer);
  invoke.responses = { ...invoke.responses, ...accepted('TessInvocationReceipt', 'get__v1_agent_invocations__id_') };
  const get = paths['/v1/agent-invocations/{id}'].get;
  get.responses['200'].content['application/json'].schema = { $ref: './datacube.schema.json#/$defs/TessInvocationReceipt' };
  get.responses['200'].description = 'Durable invocation receipt in any state.';
  paths['/v1/agent-invocations/{id}/finish-now'] = { post: op('post_v1_agent_invocations_id_finish_now', [cid, key, match], done('TessInvocationReceipt'), body('TessInvocationFinishNowRequest')) };
  paths['/v1/agent-invocations/{id}/cancel'] = { post: op('post_v1_agent_invocations_id_cancel', [cid, key, match], done('TessInvocationReceipt'), body('TessInvocationCancelRequest')) };
  // DAT-174 T2: Invocation events in SSE. The durable table is the source; NOTIFY only wakes up; access is revalidated at each reading.
  const lastEventId = { name: 'Last-Event-ID', in: 'header', required: false, schema: { type: 'string', pattern: '^(0|[1-9][0-9]{0,15})$' }, description: 'Last event sequence number received for this invocation. The stream resumes at the next event. Invalid values or values beyond the latest sequence number return 400.' };
  const after = { name: 'after', in: 'query', required: false, schema: { type: 'string', pattern: '^(0|[1-9][0-9]{0,15})$' }, description: 'Equivalent to Last-Event-ID for clients that cannot set headers.' };
  const events = op('get_v1_agent_invocations_id_events', [cid, lastEventId, after], {
    200: { description: 'Server-sent events (text/event-stream).', content: { 'text/event-stream': { schema: { type: 'string' }, 'x-event-schema': { $ref: './datacube.schema.json#/$defs/TessInvocationStreamFrame' }, 'x-delta-schema': { $ref: './datacube.schema.json#/$defs/TessInvocationStreamDelta' } } } },
    400: problem, 401: problem, 403: problem, 404: problem, 429: problem, 503: problem,
  });
  events.summary = 'Real-time Tess invocation events (SSE)';
  events.description = [
    'Use the same authentication as the invocation GET request (session cookie or bearer token). Only the owner can read events. Other users, other tenants, and unknown invocations receive 404.',
    'Durable frames contain `id: <seq>`, `event: <kind>` (queued, started, step_started, step_completed, model_completed, awaiting_approval, approved, rejected, cancel_requested, cancelled, effect_uncertain, succeeded, failed, lease_expired), and `data: {seq,kind,attempt,payload,at}` (TessInvocationStreamFrame). The payload contains only minimal references and never includes content.',
    'Ephemeral frames have no `id` and cannot be replayed. A `delta` {attempt,text} carries final answer text as the model writes it, excluding tool calls and partial arguments. A `reset` {attempt} restarts the text for a new model attempt. After durable replay the process may send one `snapshot` {attempt,text} with the current partial text, if available. Otherwise the final text arrives in the receipt.',
    'Resume with `Last-Event-ID` or `?after=` set to a sequence number from this invocation. The server reads persisted events after that cursor in pages of 200, without gaps or duplicates, then switches to live delivery. Missing or duplicate LISTEN/NOTIFY notifications do not affect replay because the database table is authoritative. An invalid cursor or one beyond the latest sequence number for this invocation returns 400 before the stream opens.',
    'Without a resume cursor, the stream replays references from sequence 1. A snapshot can contain only current partial text that has passed redaction. Older content is never exposed again.',
    'The server rechecks access on each database read and at least every 15 seconds, including during replay. If access is revoked, it sends `event: revoked` with empty data `{}` and no payload, then closes the stream.',
    'After succeeded, failed, cancelled, effect_uncertain, or awaiting_approval, the server sends `event: end` and closes the stream. Reopen it with the last sequence number after approval. The server sends a `: keep-alive` comment every 15 seconds. On internal failure it sends `event: error` and closes the stream. Reconnect from the last sequence number.',
    'Each user can open up to 10 concurrent connections. Additional connections return 429. Each frame is limited to 64 KB. Disconnecting leaves execution running. The gateway disables buffering for this route and uses a 3,600-second read timeout.',
    'If streaming is unavailable, poll the authenticated invocation GET endpoint with backoff. It reads the same durable state.',
  ].join('\n\n');
  paths['/v1/agent-invocations/{id}/events'] = { get: events };
  // DAT-203: detail of steps to the panel timeline. Same check of owner, conversation and invocation GET agent; the sources of each step are read again with permission now.
  const stepsAfter = { name: 'after', in: 'query', required: false, schema: { type: 'string', pattern: '^(0|[1-9][0-9]{0,2})$' }, description: 'Number of steps the client already has. Returns the remaining steps.' };
  const stepsOp = op('get_v1_agent_invocations_id_steps', [cid, stepsAfter], done('TessInvocationSteps'));
  stepsOp.summary = 'Tess invocation steps with label and detail';
  stepsOp.description = 'Reads steps from the checkpoint of an active invocation or the saved message of a completed one. Only the owner can read them. Other users, other tenants, and unknown invocations receive 404. When access to a source is revoked, only the step title and status remain visible. Tables, query, and results are omitted. The event table stores only references.';
  paths['/v1/agent-invocations/{id}/steps'] = { get: stepsOp };
  const sid = { name: 'stepId', in: 'path', required: true, schema: id };
  for (const decision of ['approve', 'reject']) paths[`/v1/conversations/{id}/steps/{stepId}/${decision}`] = { post: op(`post_v1_conversations_id_steps_stepid_${decision}`, [cid, sid, key, match, prefer], { ...done('Conversation'), ...accepted('Conversation', 'get__v1_conversations_id_') }, body('ConversationStepRequest')) };
  paths['/v1/conversations/{id}/messages/{messageId}/feedback'] = { put: op('put_v1_conversations_id_messages_messageid_feedback', [cid, mid, key, match], done('Conversation'), body('MessageFeedbackRequest')) };
}
