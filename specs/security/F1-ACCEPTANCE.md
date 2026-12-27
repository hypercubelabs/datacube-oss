# Security integration acceptance criteria

These are normative test scenarios. **No gate run has been recorded yet.** See “F1 evidence by criterion” below. The F0 column references local tests in [security.test.mjs](security.test.mjs). Their results cannot count as runtime evidence for any row. See the [README](README.md) for the model and its limits.

For F1, prepare synthetic tenants A and B, workspaces A1 and A2, a reader and an administrator with different scopes, a delegated subject, a service, and a worker. Include a dataset with authorized and private rows and columns, a snapshot, and a deletion made after backup. The human approver uses a synthetic identity.

Keep real lab tokens and credentials out of reports. Collect observations through the public client and instrumented destination, database, or proxy. Never rely on client-supplied flags. Every rejection check must verify both the response **and the absence of side effects or delivered bytes**.

| Acceptance ID / F0 | Runtime acceptance | Runtime rejection and required evidence | Owner and gate |
|---|---|---|---|
| F1-SEC-01 / SEC-01 | A valid A1 session reads an authorized resource. Delegation narrows grants. | Cover invalid or expired tokens, nested references to tenant B or workspace A2, a body claiming a forged Principal, a different purpose, default denial, and revocation after a read. Record 401, 403, or 404 without exposing private content or identity. Check SQL and RLS without application filtering as defense in depth. | Foundation A04/A05, F1 |
| F1-SEC-02 / SEC-02 | A reader sees permitted rows and columns. Totals cover only the authorized set. | Exclude private rows, columns, snippets, IDs, and counts. Filters, ordering, and joins on forbidden fields must reveal no information. Exercise real queries and search, including a stale index. Test graphs, maps, lineage, RAG, and memory before enabling each feature. | Foundation/Data, F1 baseline. Consumers A09/A10/A12 |
| F1-SEC-03 / SEC-03 | The same subject, query, policy, and snapshot may reuse a valid page or cache entry. | Change the subject, delegation, workspace, policy, restrictions, snapshot, filter, or order. Check TTL expiry and cursor tampering. Revoke access midstream and retry a previously issued URL. Once revocation is acknowledged, no further page, chunk, or download may be delivered. Capture request and storage gateway evidence. | Data/Foundation A05/A06, F1 |
| F1-SEC-04 / SEC-04 | An explicit destination receives only permitted fields under the allowed region and retention rules. | Test denial for loopback, private networks, metadata endpoints, IPv6 equivalents, redirects, DNS rebinding, direct sandbox connections, and prohibited budgets, obligations, or context. The proxy must record zero payload bytes at a denied destination. Repeat for fallback, decision makers, MCP, maps, and webhooks when enabled. | Foundation A06, F1 baseline. Tess/Applications later |
| F1-SEC-05 / SEC-05 | The broker delivers a short-lived credential only to the authorized run, resource, and revision. | Check reuse of the same SecretRef by another tenant or run, forged callers, expired tokens, rotation, revocation, and overly broad resource grants. Missing broker or policy must fail closed. Record decisions without credential values. Verify that credentials cannot read another bucket or resource and do not persist in a reused worker. | Foundation A04/A06, F1 |
| F1-SEC-06 / SEC-06 | A resource-limited job publishes once under a valid lease, fence, and current policy. | Exercise filesystem, host socket, process creation, and network restrictions, along with CPU, memory, time, and queue limits. Stop the worker, renew the attempt, and verify that the old attempt cannot commit. Reject output outside the publication scope even if grants and receipt agree, an input reused as output, and an attempt substituted consistently in the capability, lease, and receipt. Revoke before commit and cancel during egress. The API and another tenant must remain responsive, with no partial artifact published. Report isolation, limits, and measurements without claiming ordinary containers resist hostile workloads. | Foundation A06, F1. Hosted A17 before F4 |
| F1-SEC-07 / SEC-07 | A registered tool reads with a delegated identity and valid arguments. | Instructions in a document, chunk, or MCP response to change tenants, write data, register a server, or disclose a secret must grant no extra capabilities. Test invalid schemas, call limits, and revocation before tool execution. Record calls and verify the absence of effects. | Protected interface in F1. Tess A10 integration before F2 |
| F1-SEC-08 / SEC-08 | A human approves the exact preview. A transaction records the audit entry, outbox entry, and receipt. Writeback is confirmed only with a remote receipt. | Reject Act without human approval, expired or revoked approval, approval from another subject, and changes to inputs, readSet, definition, or policy. Check concurrent submissions, local writes to source fields, and direct writes to derived fields. Rejection must leave no effects, key reuse must not duplicate effects, and a remote timeout must leave the operation reconciling. | Foundation guards in F1. Actions execution A09 before F2 |
| F1-SEC-09 / SEC-09 | An isolated restore reapplies the latest ledger before releasing retained data. | Cover backups predating deletion, missing or stale ledgers, interrupted reconciliation, and CDC, outbox, or reindex replay. Search, vectors, memory, exports, and URLs must never bring deleted data back. Keep traffic closed if any store is missing. Include revocation of pre-backup credentials and a report for each system. | Data/Operations A05/A07/A16, F1. Repeat for each new store |
| F1-SEC-10 / SEC-10 | A token with the correct issuer, audience, scope, and policy reads the domain. An authorized service uses the internal endpoint. | Cover scope without policy, revoked tokens, incorrect issuer or audience, invalid signatures, a user accessing `/internal/`, incorrect PKCE or state, a changed redirect, and revoked consent. Invalid, expired, or repeated webhooks must never duplicate effects. Rotation and authorized replay must preserve grants. | Foundation A04 for OIDC and routes, F1. OAuth/SDK/webhooks A13 before activation |
| F1-SEC-11 / SEC-11 | An authorized operator can read minimal, correlated audit and trace records. | Place sentinel values in passwords, headers, prompts, SQL, stdout, and errors. Check logs, traces, exports, the DLQ, and samples for leaks. Missing and prohibited resource errors must conceal existence. Audit failure prevents protected writes. Access without a grant cannot read audit or backup data. | Operations/Foundation A07, F1 |
| F1-SEC-12 / scenario | Sign-in, preview, and an authorized destination allow explicit demo imports. Promotion uses the destination binding. | Reject local state claiming a session, ACL, receipt, cost, or evaluation, oversized uploads, collisions, invalid tenants, and secrets in promotions. Repeating an import must leave no duplicates. Partial failure preserves the plan and digest. | F1 API rejects authority asserted by clients. Importer A08/A11 before activation |

F1 must demonstrate actual A04–A07 behavior. This includes SEC-01/03/05/06/09/11, SEC-02 query and search controls, SEC-04 baseline egress, and SEC-10 authentication, scopes, and route isolation.

For consumers still unavailable at that stage (Actions, Tess, Apps/SDK, and the importer), F1 verifies that the interface is closed or unavailable and that no alternate path accepts the operation. Later functional tests remain mandatory. SEC-07/08/12 and the extensions to SEC-02/04/10 block activation in F2/F3 until the listed owner provides evidence. Never introduce a permissive route solely to pass a success case.

Each acceptance report must record the ID, implementation and contract SHAs, environment, versions, adapters, isolation and policy configuration, fixture, command, accepted and rejected outcomes, evidence of no side effects, known limits, and review. Unversioned evidence, a screenshot alone, or a 403 alone is insufficient.

Security and integrity failures block module promotion. Low latency or strong average model quality cannot waive a critical gap. Address contract deviations through DAT-17 or a dedicated PR. Keep one shared policy engine.

## F1 evidence by criterion (DAT-37, F1 gate)

The gate combines two checks in one run at the same SHA. It runs the end-to-end acceptance suite against an actual installation (`datacube up` with real PostgreSQL, Polaris, and SeaweedFS) and runs `datacube gate f1 --lite`.

The workflow is `portao-f1.yml`. The suite lives in [tests/f1](../../tests/f1), with one file per criterion and **F1-SEC-NN** in each test name. The lighter scenario lives in [tests/f1/lite](../../tests/f1/lite). The JSON and Markdown report includes the SHA, runId, result by criterion, and peak memory per container. It appears as an artifact and in the job summary. See `docs/evidencias/F1` for instructions on reading and reproducing the report locally.

| Criterion | Gate suite | Lite scenario | Task evidence the gate does not repeat | Run link |
|---|---|---|---|---|
| F1-SEC-01 | [sec-01.test.ts](../../tests/f1/sec-01.test.ts) | Step (a) | plataforma.yml — [identity.test.ts](../../platform/api/test/pg/identity.test.ts) | Pending gate run |
| F1-SEC-02 | [sec-02.test.ts](../../tests/f1/sec-02.test.ts) | Step (a) | plataforma.yml — [search.test.ts](../../platform/api/test/pg/search.test.ts), [catalog.test.ts](../../platform/api/test/pg/catalog.test.ts) | Pending gate run |
| F1-SEC-03 | [sec-03.test.ts](../../tests/f1/sec-03.test.ts) includes the paginated reader on real SeaweedFS | Step (a) | armazenamento.yml — [armazenamento.test.ts](../../platform/storage/test/integration/armazenamento.test.ts) | Pending gate run |
| F1-SEC-04 | [sec-04.test.ts](../../tests/f1/sec-04.test.ts) | | execucao.yml — [isolamento.test.ts](../../workers/dispatcher/test/docker/isolamento.test.ts). instalacao.yml checks the internal network has no egress. | Pending gate run |
| F1-SEC-05 | [sec-05.test.ts](../../tests/f1/sec-05.test.ts) | | plataforma.yml — [secrets.test.ts](../../platform/secrets/test/pg/secrets.test.ts) | Pending gate run |
| F1-SEC-06 | [sec-06.test.ts](../../tests/f1/sec-06.test.ts) | Step (b) | execucao.yml — [isolamento.test.ts](../../workers/dispatcher/test/docker/isolamento.test.ts), [lease.test.ts](../../workers/dispatcher/test/docker/lease.test.ts). armazenamento.yml covers snapshot publication by a run. | Pending gate run |
| F1-SEC-07 | [sec-07-tess.test.ts](../../tests/f1/sec-07-tess.test.ts) checks closed conversations, agents, tools, memory, and evaluations. DAT-43 moved providers, models, routing policies, and model invocations to dedicated router tests. | | | Pending gate run |
| F1-SEC-08 | [sec-08-acoes.test.ts](../../tests/f1/sec-08-acoes.test.ts) checks that the interface stays closed | | | Pending gate run |
| F1-SEC-09 | [sec-09.test.ts](../../tests/f1/sec-09.test.ts) covers deletion, ledger, and replay | Step (c) backs up, deletes, modifies, and restores in isolation | backup.yml — [prova.ts](../../platform/backup/test/integration/prova.ts), [restore.test.ts](../../platform/backup/test/pg/restore.test.ts) | Pending gate run |
| F1-SEC-10 | [sec-10.test.ts](../../tests/f1/sec-10.test.ts) and [sec-10-sdk.test.ts](../../tests/f1/sec-10-sdk.test.ts) check that OAuth, SDK, and webhooks stay closed | | plataforma.yml — [identity.test.ts](../../platform/api/test/pg/identity.test.ts), [policy.test.ts](../../platform/api/test/pg/policy.test.ts). instalacao.yml verifies that the gateway denies `/v1/internal/*`. | Pending gate run |
| F1-SEC-11 | [sec-11.test.ts](../../tests/f1/sec-11.test.ts) | | instalacao.yml checks for sentinels in logs and traces. plataforma.yml — [audit.test.ts](../../platform/audit/test/pg/audit.test.ts), [sentinels.test.ts](../../platform/telemetry/test/unit/sentinels.test.ts) | Pending gate run |
| F1-SEC-12 | [sec-12-importador.test.ts](../../tests/f1/sec-12-importador.test.ts) checks that the interface stays closed | | | Pending gate run |

### Classification

`distribution/ci/portao/relatorio-lib.mjs` classifies the evidence for each criterion.

- **Green** requires every check in the row to pass.
- **Partial** means a test or scenario step was skipped, such as SEC-09 without step (c), or fewer tests ran than the minimum (`minTests`, the number of tests in the file).
- **Missing** means the criterion has no test, no executed test, or a step that never ran. A file that runs zero tests provides no evidence.
- **Failed** means at least one check failed.

Locally, `datacube gate f1 --lite` with step (c) skipped returns **PARCIAL** (exit code 3). It cannot report PASSOU. The gate job turns green only when all 12 criteria are green.

### Reporting limits

In the original F1 setup, the compact installation did not yet include the identity provider (Dex) or the `dispatcher` service. The gate uses a **test** token issuer, the `idp-teste` service from [compose/gate/f1.yaml](../../distribution/compose/gate/f1.yaml), only for the duration of the gate. It starts the production dispatcher in-process with the restricted Docker proxy.

For Tess (SEC-07), Actions (SEC-08), SDK/OAuth/webhooks (part of SEC-10), and the importer (SEC-12), the gate only demonstrates that the interfaces are **closed and have no effects**. Functional checks still block activation in F2 and F3. Ordinary container isolation is for lab use and does not establish resistance to attackers.

During the gate window, the API accepts the test issuer for **any** tenant. Run the gate in a test installation. The API returns to normal before test data is removed. The gate uses its own volume for the deletion ledger. CI compares the installation ledger before and after the run to verify that it remains untouched.

### Status

The tests and workflow are defined, but no gate run has been recorded in this document. All runtime acceptance criteria therefore remain **pending**. Technical acceptance of the model requires independent review. Advancing to the next phase requires human acceptance of the combined gate. Automated checks cannot replace either decision.
