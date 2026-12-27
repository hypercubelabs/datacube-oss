# DAT-74 — Tess assistant for data and widgets

This specification supersedes the draft that used generic objects.

## Operations

All six POST operations accept `Idempotency-Key`. They are `/v1/tess/sql/generate`, `/sql/explain`, `/sql/fix`, `/catalog/describe`, `/catalog/ask`, and `/dashboard/widget`. Each operation has a closed request schema in `contracts/src/tess-assistant.mjs` and its own acceptance and rejection fixtures.

`datasets` contains zero to 16 ResourceRefs. Describe and Ask require one dataset. Without datasets, SQL and text widgets work without looking up implicit context.

The server resolves each dataset through Catalog, including its asset, version, current snapshot, projected schema, and policy filter. Only the resulting columns enter the prompt. The effective classification is the higher of the asset and version classifications. Requests without sources default to `internal`. The router keeps `restricted` data local. Fix transmits SQL and the error. Describe returns a description of the table and selected columns. No operation executes SQL, modifies the catalog, or applies widgets.

## Widgets

`currentWidget` and `payload.widget` use the existing public `DashboardWidget` contract. A data widget requires a saved query that the caller can read at the specified version. Its datasets must be in context. The contract rejects standalone SQL as a widget query.

Mappings undergo structural validation and may use computed query aliases. The Dashboard executor checks mappings against result columns when applying a suggestion. This API neither runs the query nor guarantees that check. An invalid widget specification returns 422.

## Responses

The size-limited `TessAssistantResponse` contains an answer, an operation-specific payload, actual sources, a ModelInvocation reference, and usage reported by the router. Null token counts or costs indicate missing measurements.

`GET /v1/tess/assistant-responses/{id}?limit=1` returns `{items:[response],nextCursor:null}`, a single-item collection. The text and payload have no internal pagination. The endpoint accepts a limit of 1 to 100 and rejects any cursor because it never issues one. This router does not support streaming or SSE.

## Reservation, identity, and cost

The only new table is `tess.assistant_responses` in migration `tess/0020_assistant.sql`. It uses ENABLE/FORCE RLS and a NOLOGIN/NOBYPASSRLS owner. The server commits a `reserved` record before creating resources or calling a model. The reservation stores a request digest and a unique key composed of tenant, workspace, subject, operation, and request key. After an authorized create, the policy publishes an explicit read grant. It never grants invoke implicitly.

For each response, the public Tess APIs create a real versioned agent and a private conversation with a creator-specific read grant. The agent contains the operation's own template. The server persists the association before entering `running` or incurring costs.

Requests require permission to create assistant-response, agent, and conversation resources, invoke the agent and model, and read the policy, model, and provider registry entries and the sources. Delegates also require authorization. The service never fabricates an administrative identity.

The DAT-43/44 router receives one invocation with `maxCalls=1`. Hosts come from the authorized registry. The gateway still enforces policy, region, retention, capability, and budget. Before sending bytes and again after waiting, the authorization callback revalidates identity, receipt, agent, conversation, and all source content. The receipt stores a digest and necessary references only. It excludes the input SQL, prompt, and error. The server persists validated output with the completion audit and actual usage.

Replays recheck access and return the same response. A different body returns 409. An interrupted request in `reserved`, `running`, or `failed` returns 409 and never executes again with the same key. Receipts are valid for seven days. Their keys remain reserved after expiration to prevent another charge.

GET, replay, and direct ModelInvocation reads require the same subject and sources that are still valid. The router's `read-any` permission cannot override assistant privacy. Missing read access returns 404.

## Catalog sample and authorization envelope

The Catalog owner authorized `Catalog.readAssistantSample(resultId, authorizationToken|null)` as a minimal extension to its internal service interface. The first read follows the same strict path as `readResult`, limited to 20 rows in natural order without client filters or cursors.

Only after a successful read does the shared cursor implementation issue an HMAC token. It binds the tenant, workspace, subject, delegate, result, snapshot, and a digest of **all** sources, including their columns and row filters. The token cannot outlive the result.

Capture and read use the same short-lived exclusive policy lock as `publishPolicy`. This keeps the signed envelope consistent with the rows and avoids upgrading a shared lock. No transaction or lock spans inference.

Internal grants may change the global policy version without changing data access. A reread tolerates that change only if the signature, subject, current snapshot, columns, and filter match the token exactly. Catalog then reapplies the projection and filter. A tampered token, revoked source, new snapshot, changed column or filter, or expiration causes rejection. For derived results, Catalog also checks the creator and `source_access` for all inputs. The ordinary HTTP `readResult` path retains strict checks and accepts no token or relaxation.

The assistant's response is bound to the requested dataset and snapshot. The sample provides context and makes no claim about the total row count. The token stays in the internal receipt. The model and assistant API callers never receive it.

## Limits

| Resource | Limit |
| --- | --- |
| Prompt or SQL | 16,000 characters |
| Error | 8,000 characters |
| Selected columns | 256 |
| Output tokens | 64–4,096 |
| Serialized data context | 48,000 bytes |
| Total input | 65,536 bytes |
| Model JSON output | 32,768 bytes |
| Inference | 60 seconds, one attempt |

Malformed output or an unsuitable payload returns 422. Exceeding a local limit returns 429. The router rejects requests without budget or an eligible candidate before transmitting any bytes.

This work covers domain logic, HTTP, and the contract. The frontend, installation on port 8470, real credentials and providers, model semantic quality, and visual testing were outside the branch's authorized scope. The only frontend change was the generated `operations.js`.
