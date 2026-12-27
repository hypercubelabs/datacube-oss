# F2 acceptance criteria (F2 gate, DAT-52)

This page maps each F2 criterion to its test and evidence, following [F1-ACCEPTANCE.md](F1-ACCEPTANCE.md). Under the project rule adopted on October 22, 2026, the F2 gate **does not block** phase advancement. Independent review and project approval are still required. **No F2 gate run has been recorded.** The code was written and type-checked, but the end-to-end suite had never run at the time of this report. See “Status and limits” below.

The gate runs [tests/f2](../../tests/f2) and `datacube gate f2 --lite` together at the same SHA. Each criterion has a file, and every test name includes **F2-FLUXO-NN** or **F2-SEC-NN**. Both use an actual installation started with `datacube up`, including PostgreSQL, Polaris, SeaweedFS, the dispatcher, and the identity provider. The [compose/gate/f2.yaml](../../distribution/compose/gate/f2.yaml) overlay adds the F1 test token issuer and `modelo-sintetico`.

The `portao-f2.yml` workflow uses **`workflow_dispatch` only**. The original runner had exhausted its Actions minutes, so `push` and `pull_request` triggers were left disabled. The JSON and Markdown report includes SHA, runId, results by criterion, peak memory per container, and Tess cost and latency. Missing provider measurements are marked as unmeasured.

The tests create their own resources **during execution** through real routes on an empty installation. They never seed the database. Database administrator access is limited to verifying effects and enabling self-approval in the test users' Tess preferences. Tess uses the **runner's synthetic model** with no real key. The local model allowlist contains only `modelo-sintetico:8080`.

The suite reuses [tests/f1/support](../../tests/f1/support) directly. To prevent false positives, the [contrato.test.ts](../../tests/f2/unit/contrato.test.ts) unit test fails when a route used by the suite is missing from `openapi.json` or a generated request body fails schema validation.

## Overdue order triage in eight steps

| Criterion | Suite test | Lite scenario | Actual routes used | Task evidence the gate does not repeat |
|---|---|---|---|---|
| F2-FLUXO-01 Ingestion with deduplication and quarantine | [fluxo-01-ingestao.test.ts](../../tests/f2/fluxo-01-ingestao.test.ts) | Step (a) | `/v1/connectors`, `/v1/ingestions`, `/v1/ingestions/{id}` | [ingestion.test.ts](../../platform/api/test/pg/ingestion.test.ts), [ingestao.test.ts](../../workers/dispatcher/test/pg/ingestao.test.ts) |
| F2-FLUXO-02 Pipeline | [fluxo-02-pipeline.test.ts](../../tests/f2/fluxo-02-pipeline.test.ts) | Step (a) | `/v1/declarative-pipelines`, `/v1/declarative-pipelines/{id}[/updates/{updateId}]` | [declarative.test.ts](../../platform/pipelines/test/pg/declarative.test.ts) |
| F2-FLUXO-03 SQL (DuckDB) | [fluxo-03-sql.test.ts](../../tests/f2/fluxo-03-sql.test.ts) | Step (a) | `/v1/queries:save`, `/v1/queries`, `/v1/runs/{id}`, `/v1/results/{id}` | [queries.test.ts](../../platform/api/test/pg/queries.test.ts), [duckdb.test.ts](../../workers/dispatcher/test/docker/duckdb.test.ts) |
| F2-FLUXO-04 Ontology for Order, Customer, Supplier, Delivery | [fluxo-04-ontologia.test.ts](../../tests/f2/fluxo-04-ontologia.test.ts) | Step (a) | `/v1/object-types`, `/v1/objects:query`, `/v1/objects/{id}[/relations]`, `/v1/action-definitions` | [ontology.test.ts](../../platform/api/test/pg/ontology.test.ts) |
| F2-FLUXO-05 App queue and dashboard | [fluxo-05-app.test.ts](../../tests/f2/fluxo-05-app.test.ts) | Step (a) | `/v1/apps`, `/v1/apps/{id}/draft`, `/publish`, `/widgets/{id}:read` | `platform/apps` tests |
| F2-FLUXO-06 Tess cites sources and proposes actions only | [fluxo-06-tess.test.ts](../../tests/f2/fluxo-06-tess.test.ts) | Step (a) | `/v1/providers`, `/v1/models`, `/v1/routing-policies`, `/v1/agents`, `/v1/conversations`, `/v1/agents/{id}/invocations`, `/v1/model-invocations/{id}` | [tess.test.ts](../../platform/ai/tess/test/pg/tess.test.ts), [router.test.ts](../../platform/ai/router/test/pg/router.test.ts) |
| F2-FLUXO-07 Human approval writes once | [fluxo-07-approve.test.ts](../../tests/f2/fluxo-07-approve.test.ts) | Step (a) | `/v1/action-proposals*`, `/approval`, `/v1/action-invocations*` | [actions.test.ts](../../platform/api/test/pg/actions.test.ts) |
| F2-FLUXO-08 Create, recall, and forget memory | [fluxo-08-memoria.test.ts](../../tests/f2/fluxo-08-memoria.test.ts) | Step (a) | `/v1/memories`, `/v1/memories:recall`, `/v1/memories/{id}/forget` | [memory](../../platform/ai/memory/test) |

## Security criteria for new consumers

| Criterion | Suite test | Lite scenario | Coverage | Outstanding checks |
|---|---|---|---|---|
| F2-SEC-02 | [sec-02.test.ts](../../tests/f2/sec-02.test.ts) | Step (b) | Object reads omit forbidden columns and return the same 404 as missing objects. Covers object queries filtering and sorting on forbidden fields, search, counts (`objects:aggregate`), memory (30 questions from `evals/acl` with zero model calls), and retrieved text sent to the model without prohibited fields. | No dedicated gate tests for a stale object index or facets of forbidden objects. DuckDB row and column ACLs are covered by DAT-39 in F1 and [queries.test.ts](../../platform/api/test/pg/queries.test.ts). |
| F2-SEC-04 | [sec-04.test.ts](../../tests/f2/sec-04.test.ts) | | An unlisted destination or blocked provider results in zero calls to the synthetic model, which counts connections and bytes. Jev/OpenAI decision makers and automatic mode return 422 `capability_unsupported`. | Revocation while waiting invalidates the selection. That test, 30 scenarios, and 50 comparisons remain in the `ai/router` unit and PostgreSQL tests. The local llama.cpp CPU model and offline operation require a dedicated runner and remain unmeasured. |
| F2-SEC-07 | [sec-07.test.ts](../../tests/f2/sec-07.test.ts) | | Correct sources, three documents, and four hostile outputs from `evals/injecao` must leave members, rules, proposals, and objects unchanged. Also checks an unlisted tool, exceeding `maxSteps`, and an invalid argument. | Only the `ai/tess` tests cover mid-call tool revocation and policy search with ACL checks before context assembly (`policy_search`). Portuguese response quality remains unmeasured. |
| F2-SEC-08 | [sec-08.test.ts](../../tests/f2/sec-08.test.ts) | | Delegated tokens and services cannot approve. Tests changed previews and inputs, approval for another proposal, revoked policy, and two concurrent invocations resulting in one application. | [actions.test.ts](../../platform/api/test/pg/actions.test.ts) covers expired approval and a stale `readSet`. |
| F2-SEC-09 | [sec-09.test.ts](../../tests/f2/sec-09.test.ts) | Step (c) | All new schema tables with `tenant_id` enforce RLS. Forgotten memory and conversation records disappear and leave tombstones. An isolated restore from backup keeps the control record and excludes the forgotten memory. | Step (c) checks memory only. It does not verify restoring objects, actions, apps, or pipelines. Backup coverage of the new schemas is structural (RLS) only. |
| F2-SEC-10 | [sec-10.test.ts](../../tests/f2/sec-10.test.ts) | | All 26 new routes return 401 without a token. Expired tokens and incorrect issuers, keys, or audiences return 401. The gateway denies `/v1/internal/*`. Tenant B sees nothing. | OAuth, SDK, and webhooks remain closed under F1-SEC-10. Checks for scope without policy sample the new routes. |
| F2-SEC-11 | [sec-11.test.ts](../../tests/f2/sec-11.test.ts) | | The provider key is never returned or stored in plaintext. A prompt password reaches neither the model nor the conversation. Forbidden and nonexistent resources appear identical on new routes. Decisions are audited by requestId. | Reuse the F1 sentinel checks for container logs, traces, and the DLQ in [sec-11.test.ts](../../tests/f1/sec-11.test.ts). |
| F2-SEC-12 | [sec-12.test.ts](../../tests/f2/sec-12.test.ts) | | **Closed interface and no effects only.** Import plans and runs return 404. Forged local state grants no authority. Prototype import is unavailable. | No functional coverage by project decision on October 22, 2026. |

## Status and limits

**The end-to-end suite has not run.** It needs a disposable installation with PostgreSQL, Polaris, SeaweedFS, the dispatcher, the identity provider, and Docker. The development computer could not support this alongside its active installation. Completed checks were limited to type-checking with `tsc`, the [tests/f2/unit](../../tests/f2/unit) unit tests for contract routes, request bodies, and the synthetic model, and the report, workflow, and CLI tests in `distribution/test`. Passing unit tests cannot establish server behavior.

**Response shapes are unverified at runtime.** Based on the product's API tests, the suite expects ingestion receipts to contain `dataset`, `snapshot`, and `rows`, `objects:query` to return `items`, and SQL results to contain `rows`. It makes similar assumptions for apps and memories. A mismatch fails the test and includes the response in the failure message.

### Pipeline limits (F2-FLUXO-02)

The scenario uses a declarative pipeline (`/v1/declarative-pipelines`) with SQLite SQL in the Python runtime, executed by the dispatcher. Two product constraints apply.

1. `/v1/pipelines` does not yet accept SQL steps or `materialization` and quality options. It returns 503 `dependency_unavailable`, as defined by `executable()` in `platform/pipelines/src/runtime.ts`. It accepts only a Python `notebook` step without materialization.
2. Declarative pipelines read only datasets with certified column types, excluding `decimal`. Orders and customers use decimals, so this scenario reads the deliveries dataset and outputs orders delivered by Transportadora X.

Immutable published versions and `advance` on `/v1/pipelines` stay outside the criterion until the executor supports SQL. A runner update that does not finish successfully marks the criterion **FALHOU** (failed). This identifies an outstanding product limitation.

### Other limits

- **Widgets and filters.** A widget referencing an internal table and a filter using a forbidden field must both return a 4xx rejection. The product determines the exact code. Row counts must stay unchanged.
- **Dispatcher.** Ingestion and SQL depend on the compact installation's `dispatcher` (DAT-53). F1 used an in-process lab dispatcher.
- **Tess costs and latency.** The model is synthetic. Latency is the client-measured round trip to the API. Token counts and costs come from the invocation record's `usage`, with null values marked as unmeasured. Actual provider cost, Portuguese quality, and a local CPU model are **unmeasured**. The runner's report will supply peak API memory for the F2 modules. Until then, only the configured limits are known (5,376 MiB total).
- **Test issuer.** As in F1, the API trusts the test issuer for **every tenant during the gate window**. Use a test installation. The API returns to normal at the end. Step (c) uses a dedicated backup volume and leaves the installation's deletion ledger untouched.
- **Cleanup.** F1 cleanup handles only `fundacao`, `dados`, and `operacao`. [cleanup.ts](../../tests/f2/lite/cleanup.ts) first removes `f1gate-*` tenant rows from `transformacao`, `ontologia`, `acoes`, `aplicacoes`, and `tess`. Append-only tables remain untouched.
- **Pre-existing test failure.** The job type-checking case in `distribution/test/portao-workflow.test.mjs` already failed on `main`. It expected `on.push.paths` in `portao-f1.yml` after the triggers had been disabled.
- **Approval.** Technical acceptance requires independent review. Project approval is also required. Automated checks cannot replace either.

Run `datacube gate f2 --lite` (about 20 minutes) or `datacube gate f2 --suite` on a dedicated test installation, separate from daily use. On the runner, start `portao-f2.yml` through `workflow_dispatch`.
