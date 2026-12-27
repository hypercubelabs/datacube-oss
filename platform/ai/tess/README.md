# Tess · Ask, Explain, and Act (DAT-44)

The Tess orchestrator runs in the monolith through the DAT-43 router interface. It imports no transport, prototype, or DAT-56 code. It never enables a decision maker, model, or provider. Requests without an authorized agent, policy, and provider receive an explicit rejection.

The original DAT-44 invocation flow is documented below. For current asynchronous behavior, see [Durable execution](#durable-execution-dat-173-t1).

## Notebook cell generation (DAT-97)

`POST /v1/tess/notebook/generate` accepts a `TessNotebookGenerateRequest` containing `prompt`, `language` (`python` or `sql`), `cellSource`, `datasets`, `modelPolicy`, `maxOutputTokens`, and up to eight optional `neighbors`. It returns a `TessAssistantResponse` with operation `notebook.generate` and `payload: {language, code, explanation}`. The generated code replaces the entire cell. This endpoint never executes it.

The cell's language selector controls the system instruction. Users can simply describe the goal, such as “Count the orders”, without specifying a code-only response, helpers, or a response format. Both cell types and the request for the first cell use this route. The original prompt stays separate from `cellSource` and `neighbors`.

`payload.code` contains only code in the selected language. Explanations have dedicated fields. The service rejects a response in a different language before replacing any content.

Private reservation, Idempotency-Key, budget, audit, and source revalidation follow the SQL assistant's rules. Context includes only authorized schemas. For Python, `readDataset` supplies the ID used with `read_dataset("id")`, which returns a list of dictionaries. Use `display()` to show output. Cells run independently without Spark, network, or files. Secret redaction covers the entire source and long code within contract limits, without telemetry truncation. Subsequent execution goes through the notebook service and sandbox.

The compact profile keeps a 512 MiB aggregate worker budget, split into two 256 MiB slots. The installer updates only the original budget for the `compact-python` and `compact-duckdb` pools, preserving state, IDs, and customizations. Pending runs block the change. The dispatcher limits total budgets across tenants, so a larger legacy profile occupies the entire allocation on its own.

## Agents and conversations (DAT-44)

`POST /v1/agents` registers an immutable version with instructions, a model policy, tools and their `maxCalls`, `maxSteps` (1–16, counting models and tools), an output cap, classification, support documents, and an option to extract memory. `POST /v1/agents/{id}/versions` publishes the next version with If-Match. New conversations reference a specific version. Editing an agent leaves existing conversations unchanged.

`POST /v1/conversations` creates a private conversation for the authenticated user. `POST /v1/agents/{id}/invocations` accepts an `AgentRequest`, Idempotency-Key, and the conversation's If-Match value. The conversation reference must include the revision the caller read. The original synchronous implementation returned a `TessInvocation` with status 200 and Location. The F0 specification also documented 202 with ModelInvocation, which that version did not implement asynchronously.

Read routes include `/v1/agents/{id}`, `/v1/conversations/{id}`, `/v1/agent-invocations/{id}`, and `/v1/model-invocations/{id}`. The last two revalidate sources. Tess must validate access before exposing the raw record. Global search snippets exclude private conversations and receipts.

`POST /v1/tess-documents` and `/v1/tess-documents/{id}/versions` register immutable documents. Read them through `/v1/tess-documents/{id}?version=rN`. Text selection considers only documents configured for the agent, after checking each ACL, without embeddings. Foundation indexes only the title and an indication that the definition is versioned. Tess retains the body.

Agents, documents, and tools require Foundation rules for `create`, `write`, `read`, or `invoke` as appropriate. Registration alone grants no permissions.

### Registered tools

| Tool | Owning service interface | Capability |
| --- | --- | --- |
| `object` | Ontology `getObject` | Filtered read with the actual revision |
| `relation` | Ontology `getRelation` | Requires access to both endpoints |
| `saved_query` | Queries `get` | Saved query definition without SQL execution |
| `dataset` | Catalog `getDatasetVersion` | Snapshot and filtered schema without rows or physical credentials |
| `policy_search` | Tess documents | Text with ACLs enforced before context assembly |
| `memory_recall` | DAT-25 memory `recall` | Personal and workspace memories and declared objects, subject to ACL and origin checks |
| `propose_action` | Actions `createProposal` | Act only, one proposal, no approval or execution |

The model protocol accepts only a JSON answer (`answer` and `citations`) or a batch of tool calls (`toolCalls`). The server checks the entire batch for format, allowlist membership, quotas, and capability separation before the first call. No tool accepts an identity or external address.

The Act readSet must have been read by the same person. Actions rechecks everything and produces the preview. The proposal and its link to ModelInvocation are stored in the same transaction. Intermediate Act previews are canceled through `discardPreview` without changing observed usage or cost. Text saying “approved” never creates an Approval.

### Authorization, receipts, and storage

The router uses short transactions to recheck identity, delegation, agent, conversation, and authorized content before each candidate, fallback, and transmission, after waiting, before tool calls, and before responding. Changes to content or visible columns invalidate the context. Objects and relations receive the conservative `restricted` classification. Dataset and document classifications are preserved.

Shared redaction runs before model calls and persistence. Documents, memory, and history enter as data and cannot expand capabilities. Citations use server-assembled source IDs with actual revisions, digests, and locators. `citations` and `citationIds` preserve the selection. `sources` keeps the complete context for revalidation.

A receipt is reserved before any cost is incurred. Each conversation allows one invocation in progress. Replaying a confirmed request returns the same result without new model or tool calls. A changed key returns 409. In the original DAT-44 flow, a crash or failure after reservation required inspection, returned 409, and never caused an automatic retry or fabricated success. No transaction remains open during inference.

The initial profile and recall use DAT-25. Optional extraction uses only the user's redacted message after persistence and the revision containing it. Extraction shares the budget and step allowance. A rejected extraction leaves the confirmed response intact. The memory API uses the same conversation-origin authorization port. This path adds no external processing, queue, or service.

Migration `tess/0003_tess.sql` creates five FORCE RLS tables owned by `tess_owner` and registered in `concepts.yaml`. The installation's full dump includes them. Before opening a restored installation to traffic, ledger replay purges deleted resources, including conversations and their receipts. Reads also consult the ledger. A shared lock and triggers prevent reinsertion or updates after a tombstone. Registration receipts store only IDs and revisions and reload content under current authorization. The focused check restores an older dump and reapplies the newer ledger twice.

### Validation limits

DAT-44 evidence uses only the router's existing test adapter with synthetic loopback destinations. It does not measure model adherence, quality, cost, latency, or offline behavior with a real model. These checks and visual integration belong to the runner, gate, and DAT-48/51 work. The installation on port 8470 was outside this delivery.

## Global Tess panel (DAT-48/51)

This extension to DAT-44 and DAT-25 preserves existing routes. The original panel contract is documented in the DAT-48 chat specification. Each conversation remains private to its user. Writes require Idempotency-Key and updates require If-Match.

| Route | Behavior |
| --- | --- |
| `GET /v1/tess/agent` | Returns `{agent, effort: ['auto','low'], approvalMode}`. The installation registers `tess` idempotently under `system-tess`, with read access for `users`. It never uses the person's `create` permission. Lookup checks the deletion ledger and read ACL. A forgotten ID is replaced with `tess-2`, `tess-3`, and so on. `approvalMode` comes from `/v1/preferences` (`tessApprovalMode`) and defaults to `ask` (Ask first). |
| `GET /v1/conversations?limit&cursor&q` | Lists only the user's conversations, pinned first and then by descending `updatedAt`. `q` filters titles. The summary is the redacted text stored in the conversation. Opening it revalidates sources. When a response source has been deleted, changed, or become unreadable, the conversation still opens. Only that response has `unavailable: true` and omits the original text, steps, and sources (DAT-291). The conversation can be deleted but cannot be continued or copied. |
| `PATCH /v1/conversations/{id}` | Updates `title`, `pinned`, or `approvalMode` and issues a new revision and ETag. |
| `POST /v1/conversations/{id}/forget` | Accepts `DeletionCommand` and adds `conversation` to the deletion ledger. A trigger deletes the conversation and receipts. Returns a 200 receipt and supports idempotent replay. |
| `POST /v1/conversations/{id}/fork` | Copies messages through `messageId` after revalidating sources. The copy has no reference to the original receipt. |
| `PUT /v1/conversations/{id}/messages/{messageId}/feedback` | Sets feedback on a Tess message to `good`, `bad`, or `null`. |
| `POST /v1/conversations/{id}/cancel` | In migration `0034`, a live invocation (running for less than 180 seconds or waiting for approval) becomes `cancelled`. A longer inactive invocation reports `idle`, consistent with the list. The receipt contains the actual version (`r1`). Subsequent steps and completion return 409 `invalid_transition` without saving. That implementation did not abort an existing model call and kept its usage record. See durable execution below for current cancellation. |
| `POST /v1/conversations/{id}/steps/{stepId}/approve` and `/reject` | Ask first (migration `0035`) requires the conversation's `If-Match` and an `Idempotency-Key`. Approval resumes the saved checkpoint, rereading sources under current ACLs. Rejection ends the invocation without calling the tool. The route returns the conversation and may pause again at the next step. Action proposals use the Actions API's Approve flow instead. |

### Titles, messages, and instructions

A conversation starts with a temporary `YYYY-MM-DD HH_mm_ss` title. The first answer stores the model's `title` unless the user has already renamed the conversation. The `summary` comes from the protocol or the start of the question. The protocol accepts optional `title`, `summary`, and `followUps` entries as single-line plain text with up to three suggestions. Invalid values are discarded without inventing replacements.

Message `steps` reflect actual tool calls (`tool` or `search`). The contract defines `thought` but generates none because internal reasoning is never exposed. In `ask` mode, a `propose_action` step becomes `awaiting_approval` and uses the Actions API for approval.

`effort: 'low'` maps to `cheapest` in the router, bypassing the pinned model and selecting the least expensive permitted candidate. In `fixed` mode the administrator's model remains the only candidate. Every change advances the conversation revision. An in-progress answer conflicts only with other message changes.

At the start of each invocation, the server reads Workspace File entries at the exact paths `/Users/<user>/.assistant_instructions.md` and `/Workspace/.assistant_instructions.md` (the root). It uses the person's ACL, never scans directories, and reads up to 20,000 characters as data without authority. Workspace instructions come last. Missing files and access denials are harmless. The instructions are read once per invocation and included in the checkpoint.

### Approvals and revisions

The product never executes an action without human approval. `propose_action` creates only a proposal and remains `awaiting_approval` in both modes.

- **Ask first (`ask`)** pauses every read at `awaiting_approval`. The invocation saves a `checkpoint` without source content and returns `TessInvocation.state = awaiting_approval`.
- **Auto-approve (`auto`)** runs reads immediately except for MCP tools marked as requiring approval by an administrator (`approvalRequired` on the tool revision). These always wait for the person's approval before contacting the MCP server.

**Ask first is the default (DAT-296).** Users who have never selected a mode in Customizations start in `ask`. New conversations pause each read at `awaiting_approval` until the person approves in chat. A saved Auto-approve setting stays in `auto`. Operations without a person to approve each step already set `auto` on the conversation, including Studio evaluations in evaluation mode, Studio sessions, and the assistant.

**API token clients** and other unattended integrations that need to continue through the first read should switch the conversation to auto immediately after creation. Send `PATCH /v1/conversations/{id}` with `{"approvalMode":"auto"}` and the conversation's `If-Match`. The response returns the new revision in `ETag`. A token with `tess` write access may approve or reject its own user's read steps through `/steps/{stepId}/approve` and `/reject`. Actions still require human approval.

The `revision` field is the ETag and changes with every edit. The `contentRevision` field changes only when the message list changes. A response conflicts only with message changes and writes against the current revision, preserving title, pin, mode, and feedback edits made while waiting. Memory cites the revision actually saved.

Outside the contract are Skills, Connectors, Schedules, conversation sharing, attachments, and notebook-dependent `/compute` and `/tests`. The focused test is `test/pg/global.test.ts`.

### Standard user permissions (DAT-48)

The installation gives `users` the minimum permissions required for the global Tess panel. Provisioning runs on first install (`provisionFirstAdmin`) and during every `datacube up` bootstrap (`installation/src/users-tess.ts`). It is idempotent and preserves revoked rules.

The group receives create, write, and read on `conversation`, read on `agent-invocation` and `model-invocation`, invoke on `tool` and `model`, and `invoke` alongside read on each default agent (`tess-default-agent-invoke-<id>`). The ACL of each object continues to limit sources. See `test/pg/users.test.ts`.

### Conversation tabs

Each open conversation appears as a tab in the panel header in Side and Docked modes. Tabs show a short title, status dot, ⋮ menu with history actions, and × button that closes just the tab. The browser keeps the tab list in memory for the session. Persisting it in `/v1/preferences` would require a new field, migration, and contract change.

## Data questions (DAT-48) with `find_tables` and `run_sql`

The system prompt is generated from the registry in `src/tools.ts`. It includes a description, JSON Schema for arguments, and one example per tool, along with the format `{answer,citations,title,summary,followUps}`. It instructs the model to return exactly one JSON object. The tool name field is `name`. The strict `validCall` validator must accept every example, as verified by the unit test.

- `find_tables {query}` returns tables the person can read through the catalog and ACLs. Results include the fully qualified name, `datasetRef`, filtered columns, and `citationId`. The step has `kind: search` with `found`.
- `run_sql {sql}` accepts one read-only SELECT or WITH statement. The Queries owner validates names against the person's ACL in an internal `sample-tess-*` query. The actual run is asynchronous. Waiting uses the invocation budget, allowing up to 100 seconds for a cold compute start and reserving 15 seconds for the final answer. The Catalog owner reads the columns, up to 100 rows, and the total into `step.table`. A missed deadline, failure, or SQL rejection produces a `failed` step with a readable message. The conversation continues without fabricated results.

Both tools belong to the default `tess` agent. An existing installation with an unmodified older version receives a new revision. Older conversations continue with the latest default agent version.

## Durable execution (DAT-173 T1)

Invocations now run independently of the request. `POST /v1/agents/{id}/invocations` stores a `queued` row with the starting point and user's principal, then returns **202** with a `TessInvocationReceipt`. With `Prefer: wait[=N]` (up to 120 seconds), the route waits for completion or approval and returns **200** with the usual response, or 202 on timeout. Client disconnection leaves execution running.

`GET /v1/agent-invocations/{id}` returns the receipt in any state. It includes `result` only for `succeeded` and `awaiting_approval`.

| `error.code` | Meaning |
| --- | --- |
| `context_too_large` | The question exceeds every model's context window under this policy. |
| `model_unavailable` | No policy model is available or permitted. |
| `model_misconfigured` | The key, address, or configuration was rejected. |
| `model_failed` | The model did not respond. |

The conversation stores the question only alongside its answer. On failure or cancellation, the UI keeps the question for “Try again”. `POST /v1/agent-invocations/{id}/cancel` (Idempotency-Key and If-Match with `version`) shares its cancellation path with `POST /v1/conversations/{id}/cancel`.

- **States.** Invocations use `queued`, `running`, `awaiting_approval`, `cancel_requested`, `effect_uncertain`, `succeeded`, `failed`, and `cancelled`. The limit of one active invocation per conversation applies across all active states.
- **Executor.** `service.work()` claims queued work or an expired lease with `FOR UPDATE SKIP LOCKED`, increments `attempt` for fencing, and renews the lease by heartbeat. Every execution write requires the same `attempt` and owner. Zero affected rows signal a lost lease. The worker stops without writing. The API starts the executor through `api/src/tess-executor.ts`. Set `DATACUBE_TESS_EXECUTOR=off` to disable it. Tune concurrency and timing with `DATACUBE_TESS_MAX_CONCURRENT`, `DATACUBE_TESS_MAX_PER_TENANT`, `DATACUBE_TESS_LEASE_MS`, and `DATACUBE_TESS_HEARTBEAT_MS`.
- **Resume.** Save checkpoints after every completed step and before each tool call, including the in-flight action. On resume, rebuild context using the current agent and system prompt and reread sources under current ACLs. Revoked access or a digest mismatch fails the invocation. Completed tools never run again.
- **Side effects.** The stable action key uses the invocation, step order, and call index and excludes `attempt`. Retries of `run_sql`, `propose_action`, and `call_function` reuse the key so the owning service can deduplicate them. Pure reads may repeat. A destination without deduplication, or `idempotency_conflict` during reconciliation, moves the invocation to `effect_uncertain`. Only cancellation resolves this state.
- **Cancellation.** Invocations in `queued`, `awaiting_approval`, or `effect_uncertain` become `cancelled` immediately. A `running` invocation moves to `cancel_requested`. The worker aborts the provider request with AbortSignal, cancels in-flight SQL and semantic search, and records `cancelled`. Confirmed effects remain in place.
- **Events.** `tess.invocation_events` records gapless events in the state transaction. Payloads contain only minimal references. Deleting the conversation cascades to its invocations and events.
