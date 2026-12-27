# Model router and provider registry (DAT-43, A10)

The `@datacube/ai-router` package manages workspace-specific providers and models, fixed or rule-based routing policies, deterministic selection, fallback, and recorded invocations. Tess (DAT-44) calls `invoke` in-process. The API exposes the registry, routing simulation, and invocation reads. The package adapts the F0 check (DAT-22) without importing from `spikes/`.

In compact mode, `DATACUBE_MODEL_EGRESS_PROXY=http://egress:8080` requires cloud traffic to go through the egress gateway. The API uses explicit CONNECT and verified TLS, with no public DNS resolution in the API or direct fallback. Local models keep their internal transport. The gateway checks a second installation-level host allowlist and the resolved IP addresses. It receives no SecretRef, secret store, or database access.

## How routing works

The rules in `src/rules.ts` always produce the same decision for the same input and configuration. They apply in the following order.

1. **Filter every candidate through policy, including fallbacks.** Check tenant and workspace scope, the model **version** in `allowedModels`, caller access through the `model`/`invoke` policy rule, enabled model and provider, allowed provider region and retention, and data classification. Restricted data (`restricted`), data context without `externalContextAllowed`, and offline installations require a `local` provider. Check the agent's `Budget.egressHosts`. An explicitly **empty list allows no destinations**, failing closed as in F1. Tess, as the router caller, must list the provider hosts it accepts. Also require the `text` capability, a sufficient context window, and enough budget in USD using exact arithmetic with 12 decimal places.
2. **Prefer the model pinned for the request type** in `RoutingPolicy.rules.pinnedByMode`. A pin cannot override policy.
3. **Check the context window.** Skip any model that cannot fit the request. This is part of the first rule's eligibility filter.
4. **Break ties by cost**, then by the administrator's order in `allowedModels`.

In `fixed` mode the model pinned for the request type comes first. Only `rules.fallbackOrder` supplies alternatives. An absent fallback list means no other model is eligible.

With no eligible candidate the router records a denial and returns `no_allowed_candidate`. When context size is the only obstacle, the denial includes the detail `context` and maps to 422 `capability_unsupported` with `routing.context`. Other denials return 403. The rules table is versioned with its policy. Editing a rule publishes the next version.

### External decision makers and local Auto mode

Jev, OpenAI Decisions, and the external decision maker are **disabled and have no transport**. Requests to enable them return 422 `capability_unsupported` with the field and reason. The original external-decision implementation included a database CHECK rejecting `mode = automatic`. No environment setting or code path reaches those services. If an in-memory state declares them, routing falls back to local rules with reason `error_fallback`.

**Auto mode (`automatic`, ADR-27)** uses local rules without calling a model. [auto.ts](src/auto.ts) reorders only candidates that have passed policy and eligibility filters.

- The request includes `task` (the task type classified by Tess), `effort` (cost band `low`, `auto`, or `high`), and stability controls (`sticky`, `stickyTier`, `stickyForce`, `escalate`).
- Policy `rules` include `modelTiers`, `taskTiers`, `costTier`, `fallbackOrder`, and `allowPersonModelChoice`.
- Each decision records a `trace` on the invocation with `routing`, `taskType`, `tier`, `costTier`, `fallbackFrom`, and `escalated`.

A 429, 5xx, timeout, or oversized context moves the request to the next eligible candidate. With Auto enabled, platform configuration supplies the address and key only. The configured model name is ignored.

## When policy is checked

Every check uses a short transaction that reloads identity, membership, and policy without relying on a cache. No transaction stays open during a provider call. Revocation of a rule, membership, provider, or policy can deny any of these checks.

1. **Before each candidate**, select the model, obtain the key, and register the attempt.
2. **Before each fallback**, reread current state and exclude candidates already tried.
3. **Immediately before sending the first byte**, `beforeSend` runs with the connection open and no payload sent. It rechecks the model, policy version, destination, and credential and records the attempt as `running` in the same transaction.
4. **After waiting**, revalidate authorization. Both the pre-send and post-wait checks verify that the credential's secret revision remains valid without decrypting it. If an earlier authorization has expired or been revoked, the router discards the response, records usage, and ends the invocation as `failed`.

## Provider keys

Pass the key through the write-only `apiKey` field in `POST /v1/providers` and `.../revisions`. It goes directly to encrypted storage through `secrets.put`. The provider retains only the `SecretRef`. The database rejects credentials containing other fields. Replacing or removing a key **revokes the previous secret revision**.

Secret isolation works in both directions.

- IDs matching `provider.*` are reserved for the service. Ordinary `put` rejects these IDs. Run admission `lookup` returns null, and sandbox `resolve` denies access and records an audit event. This holds even with an unrestricted `secret`/`use` policy rule and a definition that declares the reference.
- The router receives only the narrow `providerVault` interface (`isOpen`, `put`, `openForService`, `exists`, and `revoke`) for `provider.*` secrets. The secret store enforces both the allowed operations and the prefix. A credential referencing another kind of secret, such as a run secret, is denied and audited.

At invocation time, `openForService` retrieves the value and records an audit event without its contents. The router registers the value with process-wide redaction (SEC-11). It goes only in the `Authorization` header. It never appears in prompts, logs, traces, audits, or database rows. A provider that needs a key cannot be saved or invoked while the secret store is closed.

## Invocations and unmeasured usage

`tess.invocations` stores the decision (`RoutingDecision`), attempts (model, provider, state, and **latency measured by the router clock**), usage, and response. Token counts come from the provider response. The `observed` cost equals the `Model` price multiplied by those token counts. Missing measurements remain null and cost becomes `not_measured`. The router never estimates missing values. Only the prompt digest is stored.

Act produces a proposal preview requiring human approval and has no effects. `attachProposal` links the proposal created by Actions. Only then can the invocation become `succeeded`.

## Adapters

[adapters/models](../../../adapters/models) contains declarations, version pins, and runner checks for `nuvem` (chat completions over HTTPS to public addresses only) and `llama-local` (a llama.cpp server on an installation-allowlisted loopback or private host).

The API image copies only `platform/`, so executable adapter code lives in this package in `src/cloud.ts`, `src/llama.ts`, `src/http.ts`, and `src/egress.ts`.

## Tables and concepts

Migration `db/migrations/tess/0001_roteador.sql` defines the following tables in group `tess`. All enforce tenant-level FORCE RLS.

| Table | Concept | Update rules |
| --- | --- | --- |
| `tess.providers` | `provider` | Immutable per revision |
| `tess.models` | `model-catalog` | Immutable per version |
| `tess.routing_policies` | `model-routing` | Immutable per version |
| `tess.invocations` | `model-invocation` | The application may update only state, attempts, usage, response, and proposal. |

The `tess.endpoints` table (`ModelEndpoint` for serving trained models) belongs to a separate package.

## Routes added to the v1 contract

- Providers use `POST /v1/providers`, `POST /v1/providers/{id}/revisions` (with `If-Match`), and `GET /v1/providers/{id}`.
- Models and routing policies follow the same pattern under `/v1/models` and `/v1/routing-policies`, with `/versions` for new versions.
- `POST /v1/routing-decisions` simulates a decision without calling a model. **It omits the agent budget's destination allowlist** (`Budget.egressHosts`). An actual invocation can therefore reject the candidate that the simulation selected.
- `GET /v1/model-invocations/{id}` lets authors read their own invocations. Reading another user's invocation requires `read-any`.

Policy rules cover `create`, `write`, and `read` for `provider`, `model`, and `routing-policy`, plus `invoke` for `model` and `read` or `read-any` for `model-invocation`.

## Claude Code and Codex (AI Gateway, DAT-285)

The routes in `api/src/modules/coding-agents.ts` accept each user's own access token with write permission for the `tess` family.

- `GET /v1/ai-gateway/coding-agents` lists the models the person can use in each program.
- `POST /v1/ai-gateway/anthropic/v1/messages` serves Claude Code.
- `POST /v1/ai-gateway/codex/v1/responses` serves Codex.

### Request and response handling

`src/raw.ts` transfers bodies and events in the program's native format. `src/coding-agents.ts` prepares each request. Unknown fields pass through because clients evolve faster than the gateway. The gateway strips fields that carry personal data or change billing, region, or provider retention, including `metadata`, `service_tier`, `user`, and `container`. It always sets `store` to `false`. Claude Code requests with provider-executed tools are rejected. Codex requests have those tools removed.

Invocations follow the regular policy path using `gateway.<model>` or `serving`/`default`. Permissions, limits, budgets, and guardrails apply. The record stores usage, cost, and elapsed time and substitutes `[not stored]` for text. Cached input tokens count at full price.

The transport's `agentProtocol` specifies whether a provider speaks `anthropic-messages` or `openai-responses`. Local models support neither protocol.

After the first event the gateway never retries. An output guardrail buffers events until verification finishes. A masking decision on output becomes a block. Errors use the client's format and English text. Provider error text passes through only for request rejections with status 400, 404, 405, 413, or 422.

Limits are 32 MiB per request body, 16 MiB per event, 64 MiB per response, and 300 seconds without data. The API sends a heartbeat every 15 seconds. The distribution's nginx configuration provides a dedicated unbuffered location.

The UI lives in `frontend/src/components/ai-gateway-coding-agents.js`. The file templates are in `src/services/coding-agents.js`. Tests include `api/test/pg/coding-agents.test.ts`, `distribution/test/gateway-events.test.mjs`, and `frontend/scripts/ai-gateway-coding-agents.test.mjs`.

To add a program, register it in `codingAgents` in `src/coding-agents.ts` and in `PROGRAMS` in the frontend's `src/services/coding-agents.js`. Add a route if the program uses a new protocol.

## API configuration

The destination lists **deny access by default**.

| Variable | Behavior |
| --- | --- |
| `DATACUBE_MODEL_CLOUD_HOSTS` | Accepted public hosts over HTTPS on port 443. An empty or absent value permits no cloud destination. |
| `DATACUBE_MODEL_LOCAL_HOSTS` | Each entry must specify `host:port`. Only the listed host and port combinations are allowed. An empty or absent list permits no local destination. A missing port prevents startup. |
| `DATACUBE_MODELS_OFFLINE` | Set to `true` to restrict routing to local models. |
| `DATACUBE_SECRET_KEY` | Configures the DAT-34 secret store. |

F1 Compose does not configure the secret store or grant API container egress. The cloud provider scenario requires both in the F2 distribution.

## Tests

`npm run test:unit` runs without a database. It covers the 30 scenarios and 50 F0 comparisons against synthetic HTTP destinations that count connections and bytes (`test/unit/prova-f0.test.ts`), adapters, egress policy, contract `RoutingChoice` vectors, and the local model scenario against a mock server.

`npm run test:db` uses real PostgreSQL for the registry, keys by SecretRef, invocation, fallback, revocation while waiting and before transmission, tenant isolation, and key sentinel checks in logs, spans, and the database. Additional coverage lives in `api/test/pg/models.test.ts` and `db/test/pg/tess.test.ts`. The `roteador-ia.yml` workflow runs the actual `llama-server` check.

## Limits

Region and retention are administrator-declared labels without independent attestation. Streaming, tools, and images are available only through the Claude Code and Codex routes. Context window and budget calculations use an upper bound on input tokens, based on byte count plus a fixed per-message overhead, without a tokenizer. This can exclude a short-window model too early but cannot allow a request beyond the estimated limit.

Portuguese quality, actual costs, and provider latency have not been measured. Listing routes (`GET /v1/providers`) and the administrator UI belong to the interface work. An invocation interrupted by a process crash stays `accepted` or `running` because this version has no reconciler for it. The status preserves uncertainty without reporting success.
