# Security model — DAT-18 / A02

## Goals, assets, and assumptions

Protect confidentiality across tenants, workspaces, and subjects. Preserve the integrity of data, decisions, publications, and effects. Availability is also part of the security boundary. One run must never exhaust resources needed by the API or another tenant.

Protected assets include content and metadata, references, counts, embeddings, sessions, credentials, connector and provider secrets, definitions, digests, approvals, receipts, outbox entries, audit records, snapshots, backups, and the deletion ledger.

Threat actors include unauthenticated visitors, malicious authenticated users, less privileged collaborators, apps with stolen tokens, compromised workers or connectors, hostile documents, models or MCP servers, and administrators misusing support access. Treat localStorage content, SQL, notebooks, files, URLs, packages, prompts, and tool outputs as untrusted inputs. Knowing an ID or supplying valid JSON grants no access.

F1 must verify that the operator has configured a trusted identity provider and keys, the clock is controlled, service authentication is independent of network location, the operating system and broker remain outside the sandbox, and storage grants no implicit public access.

In compact mode, anyone controlling the host and keys can read the data. The model cannot protect against a compromised root administrator. The product still grants no global support access. Hosting mutually hostile tenants requires certified stronger isolation before F4. Standard containers alone provide insufficient evidence.

## Actors, flows, and trust boundaries

| Boundary | Flow and actor | Required control and authority |
|---|---|---|
| B1 client → API | Human, SDK, or service with an OIDC session or token | The server verifies identity, membership, and active context. Foundation evaluates the resource, operation, purpose, rows, and columns. Headers, bodies, and prompts cannot select the effective identity. |
| B2 API → domain or storage | Concept owner, PostgreSQL, objects, catalog, and index | Only the owning service writes. Authorize nested references, enforce mandatory filters, use RLS as defense in depth, and restrict storage credentials. |
| B3 scheduler → worker → commit | Untrusted code, SQL, connector, or parser | Execute outside the API. Issue short-lived capabilities per run, attempt, and resource. Require leases, fencing, current policy at commit, and compare-and-swap (CAS) publication. |
| B4 worker → broker → destination | SecretRef and temporary credential | The broker authenticates the caller, verifies the run, resource, revision, purpose, and policy, and delivers the minimum required access. Enforce network controls outside the untrusted process. |
| B5 Tess → gateway, tools, or MCP | Retrieved context and an external model or decision maker | Apply ACLs before assembling context. Approve egress and provider, register tools, validate contracts, and derive delegated identity on the server. |
| B6 proposal → Approve → action or writeback | Human approval of a specific effect | Bind and revalidate approval. Commit local changes with audit and outbox records. External effects must be idempotent and independently confirmed. |
| B7 operations → backup, restore, or telemetry | Operator and temporary support access | Require specific administrative grants, separate keys, an up-to-date deletion ledger, closed traffic until reconciliation, and minimal logs. |

The effective identity retains both the actual and delegated subjects. Delegation cannot exceed the intersection of the requester's, service's, tool's, and resource's permissions. Administering a workspace does not imply read access to all its data. Support requires a temporary grant, a reason, a defined resource scope, and an audit trail. Expiration or revocation blocks new operations.

Jobs, URLs, and events carry no permanent authority. If policy, broker, or revocation validation is unavailable, deny the protected operation. Never rely on a prior authorization whose validity cannot be guaranteed.

## Threats and invariants

Every case below is a security blocker. F0 did not measure likelihood. The final column lists outstanding evidence and its owner. It does not imply acceptance of residual risk.

| ID / boundary | Abuse and impact | Invariant or control | Required evidence and owner |
|---|---|---|---|
| SEC-01 / B1,B2 | Forged tenant, workspace, or subject in a nested reference, revocation after caching, or cross-tenant reads | Authenticated context, default denial, purpose, and current policy on every operation | Real OIDC, memberships, RLS, and revocation races — Foundation A04/A05 |
| SEC-02 / B2,B5 | Inferring a field or row from totals, facets, ordering, graphs, maps, snippets, or RAG | Filter rows and columns before aggregation, ordering, context assembly, and disclosure | Actual parser, engine, and index — Foundation and Data, with Ontology and Tess as consumers |
| SEC-03 / B2 | Reuse of another subject's, policy's, or snapshot's cursor, URL, or cache entry | Partition caches by authorization and query. Enforce TTL and revalidation. Errors conceal existence. | Actual CDN, storage, streams, and invalidation — Foundation/Data A05/A06 |
| SEC-04 / B4,B5 | SSRF, redirects, DNS rebinding, fallback, decision makers, or maps send data outside the authorized boundary | Evaluate destination, region, retention, data class, and obligations for every outbound transfer | Actual proxy, firewall, DNS, and providers — Foundation A06 and Tess/Data |
| SEC-05 / B4 | A worker resolves an overly broad or rotated secret or one belonging to another run | Revision-specific SecretRef, least privilege, short lifetime, and revocation. Exclude values from prompts, logs, and exports. | Broker and genuinely restricted credentials — Foundation A04/A06 |
| SEC-06 / B3 | A notebook or SQL workload escapes, reads the host, exhausts resources, or publishes after losing a lease | Sandbox outside the API, budgets, restricted capabilities, fencing, and commit authorization | Actual containment, denial-of-service resilience, cancellation, and isolation — Foundation A06 |
| SEC-07 / B5 | Prompt injection registers an MCP server, expands a tool's authority, or forges a subject | Treat content as data. Enforce allowlists, contracts, limits, and delegation. The model grants no authority. | Runtime tools and adversarial evaluation — Tess A10 |
| SEC-08 / B6 | Act without human approval, preview replay, version conflict, or a local write to a source field | Binding human approval, current policy and readSet, per-field ownership, and independent external receipt | Actual atomicity, contention, and idempotency — Actions A09 |
| SEC-09 / B2,B7 | Restore, reindexing, or replay brings back deleted data or forgotten memory | Current tombstones and ledger across all derived stores. Keep traffic closed until reconciliation. | Crash and restore with all stores — Data/Operations A05/A07/A16 |
| SEC-10 / B1 | An otherwise valid token lacks scope, has been revoked, or reaches an internal route | Verify signature, issuer, audience, TTL, scopes, and policy. Internal services need separate authorization. | Actual IdP/OAuth, redirects, PKCE, webhooks, and SDK — Foundation/Applications A04/A13 |
| SEC-11 / B7 | Logs, debugging, audits, or errors expose payloads, secrets, or private resource existence | Minimal output schemas, redaction before persistence, and dedicated access and retention rules | Capture of stdout, traces, and exports, plus durable audit — Foundation/Operations A07 |
| SEC-12 / B1,B2 | Importing demo permissions or receipts, or promoting secrets across environments | Uploads grant no identity. Authorize preview and destination. Promote without copying secrets. | Actual importer and bindings — Data A08, Applications A11, and Operations |

## Applying policy to data and derived resources

`PolicyDecision` remains Foundation's only policy response. `rowFilterDigest` references a safe expression resolved by the service. It cannot contain client-supplied SQL. Apply `allowedColumns` to selection, filters, sorting, aggregation, joins, errors, exports, and visible provenance. Forbidden fields must stay out of filters that could disclose information through Boolean results.

Authorize resources, relationships, and both endpoints of each edge. A `public` classification preserves tenant and workspace boundaries and does not make a blob publicly accessible.

Compute counts, facets, and distinct values only over the authorized set. Handle empty results and missing or inaccessible resources consistently, returning 403 or 404 as appropriate. Errors must exclude hidden names, raw totals, locators, and IDs. Limit bytes during pagination. Never download an entire tenant for browser-side filtering. Queries, lineage, maps, and graphs apply server-side filters before expanding neighborhoods or returning statistics.

Mitigating statistical inference from authorized aggregates requires a customer-specific policy. The baseline provides no guarantee of anonymization or differential privacy.

### Caches, cursors, and revocation

Bind caches and cursors to tenant, workspace, actual and delegated subjects, purpose, policy version and restrictions, snapshot, filter, order, and expiration. The baseline isolates entries by subject. Sharing across subjects requires formal proof of equivalent access. Signing or registering a cursor on the server prevents changes to its binding. Partition errors and negative cache entries as well.

A short-lived URL alone cannot guarantee immediate revocation. Delivery requires a revalidating gateway or equivalent revocation mechanism for every new page, download, or chunk. Bytes already delivered cannot be recovered. Once revocation is acknowledged, an in-flight read must stop before delivering further chunks.

### Search, retrieval, and memory

Apply the same policy to search snippets, favorites, recent items, fields, titles, and counts. RAG filters documents and chunks **before** sending them to context assembly, a reranker, or an external decision maker. Authorize citations and sources too. Applying ACLs only after the model responds is insufficient.

Memory enforces project or object bindings, subject, and scope in recall, history, export, and MCP. Shared memory becomes active only with Approval as required by the contract. Deletion removes the text and history and retains a minimal ledger entry. Embeddings and indexes are protected derivatives with no independent authority over access or source data.

## Workers, secrets, and egress

### Execution and isolation

Workers receive an internal `ExecutionSpec` generated by the server. Public requests may propose budgets. The server narrows them to policy and pool limits. Requested `egressHosts` grant no access. The scheduler receives references without broad credentials.

Short-lived tokens bind the run, attempt, resources, snapshots, operation, delegated identity, policy version, and expiration. They cannot be used with the broker or commit path for another run. Renewal rechecks access. Commit requires both current authorization and `CommitAttempt`. Fencing alone grants no authority. Revocation or cancellation invalidates capabilities and stops egress. Place credentials that lack revocation support behind a proxy or broker that can block new operations.

The sandbox restricts filesystem access, network, CPU, memory, processes, bytes, and time. Exclude administrative mounts, Docker and host sockets, cloud metadata, and API credentials. Package installation, parsing, OCR, and SQL all count as untrusted execution. Admission control limits queues and concurrency by tenant, workspace, and pool before execution. A `429` response or cancellation must leave the API running.

Isolate temporary directories and clean up between runs to prevent leaks during worker reuse. Compact mode remains a lab environment until these boundaries are verified. Mutually hostile tenants require microVMs, dedicated nodes, or certified stronger isolation.

### Secret broker

The broker is an internal Foundation component. It requires no duplicate concept or new public API. `SecretRef {provider,id,revision}` carries no tenant. The broker resolves that binding on the server and checks it against the authenticated run and resource grant. Knowing a reference is insufficient.

Rotation changes the authorized revision. Old credentials must expire or be revoked and cached values must be rejected. Expose the value only on the channel required by the authorized executor or adapter, for the shortest necessary lifetime. Exclude it from artifacts, exported configuration, prompts, memory, exceptions, stdout, and labels.

Keep encryption keys and key backups in a separate domain from the data. A restore cannot be declared verified without a recoverable key.

### Egress policy

Deny egress by default. Connector read or CDC authorization does not grant writeback. Apply the same controls to models, decision makers, rerankers, embeddings, MCP, webhooks, map tiles, geocoding, callbacks, and downloads.

Policy fixes the origin, protocol, port, operation, data class, region, retention, and budget. Re-evaluate all constraints before sending data to a fallback. Never select a less restrictive provider. When external context is prohibited, send only minimal metadata to the decision maker. Generic UI consent cannot remove `no_external_egress` or `no_export`.

Reject unapproved URL schemes, ports, and user information, ambiguous hosts, loopback and private destinations, link-local or metadata addresses, and their IPv4 and IPv6 equivalents. Check resolution and the actual destination at connection time and on every redirect and reconnection. Block DNS rebinding, alternate proxies, and direct sandbox access.

Private integrations require explicit, administratively managed destination and network bindings. A request hostname cannot authorize itself. The F0 scenario models only approved public egress. Test private profiles separately before enabling them. TLS must verify the server. Never forward the original Authorization header to another destination. Enforce these restrictions outside the code being contained.

## Actions, SDK, and administrative boundaries

Tess Ask and Explain query data and present `sources`. Act can only propose actions. The `propose_action` tool cannot execute them. Neither `ActionDefinition.approval: policy` nor `Automation.approvalPolicy: approved_definition` waives human Approval for Act.

The v1 submission rules require a human, an approved proposal, and bindings for input, preview, definition, readSet, policy, expiration, and subject. Revalidate inside the transaction as well as during preview. A material change requires a fresh preview and Approve step. Text saying “approved” cannot serve as an Approval record.

Only `operational` fields may change locally. A `source` change generates writeback permitted by the contract and connector. A `derived` field requires recomputation. The local transaction records state, audit, and outbox entries together. Only a remote receipt confirms a source change. Failures and timeouts remain pending, reconciling, or failed. Retries check receipts and respect idempotency. Compensation and effectful replay require authorized, audited actions. Do not assume distributed rollback.

### API access and OAuth

OpenAPI specifications alone do not establish that endpoints are active. `/v1/session` and domain routes require a session. `/v1/internal/policy/check` and internal submit, heartbeat, and commit operations require a service identity, an authorized run, and an authorized operation. SDK and CLI clients use the same resource-level controls and never access internal tables.

OAuth scope is necessary and must be accompanied by current policy authorization. A generic scope grants no access to another tenant. Credential GET endpoints return references without redisplaying tokens. OAuth requires exact HTTPS redirect matches, transaction-bound PKCE S256, recorded consent and scopes, expiration, revocation, state, and session protection. The original v1 OpenAPI specification omitted authorization, token, and registration endpoints. Implementing them requires separate contracts and review.

### Webhooks and administration

Webhooks require HMAC over the original bytes, a timestamp, a window of at most 300 seconds, secure signature verification, rotation with a limited overlap window, and tenant-scoped deduplication by event and delivery. Authorized replay still requires policy checks and approval for effects.

Support, backup, upgrade, and administrative plugins require specific audited grants. The API provides no unrestricted shell. Operator status alone grants no data access.

## Deletion, restore, import, and telemetry

`DeletionRequest` specifies resources, dependencies, policy, deadline, and receipts per system. A tombstone first blocks reads, exports, URLs, RAG, memory, and reprocessing. Purging covers objects, results, indexes, projections, and caches. Legal holds and immutable backups may retain bytes with restricted access and a recorded deadline. Avoid claiming immediate global erasure. Garbage collection preserves active references and retained snapshots. Deleted text must never reappear in the deletion audit.

The deletion ledger has a verifiable sequence or checkpoint and a recovery domain that survives an older backup. A reference or Boolean in the plan cannot prove freshness. Restore keeps traffic closed until **all** post-backup deletions have been reapplied, every store and index has been reconciled, and a report has been attached. If the ledger, a key, or a store is unavailable, maintain the block.

CDC, outbox, queue replay, and reindexing must also consult tombstones. Never restore revoked secrets or automatically reinstate old grants.

Prototype import requires sign-in, an authorized destination, bounded uploads, schema and digest checks, preview, mapping, and confirmation. Sessions, tokens, ACLs, simulated receipts, evaluations, and costs from localStorage cannot establish production facts. Promotion pins digests and destination bindings, reauthorizes dependencies, and excludes secrets. Development, test, and production are distinct resource and policy scopes.

Logs and traces record only permitted correlation metadata, codes, and state. Exclude full bodies, prompts, sensitive SQL, parameters, headers, secrets, and private locations from labels. Redact before persistence or export, including worker stderr, connector errors, quarantine samples, and streams.

`AuditEvent` follows its own schema, access, and retention rules. A digest cannot replace policy. Protected writes must commit their audit trail in the same transaction. Audit failure prevents commit. Append-only storage alone cannot prove tamper resistance. Signatures, immutable storage, and tampering tests require later certification.

## F0 evidence and exit criteria

Run `node --test specs/security/security.test.mjs` from the repository root. The tests use only Node.js and versioned synthetic fixtures. They install no dependencies, make no network calls, read no secrets, and modify no data.

The [oracles](oracle.mjs) compose existing protocols and compare synthetic observations with preauthorized scopes. They do not implement a policy engine, DLP, SQL parser, authenticator, DNS resolver, or integration harness. Local rejection names do not extend the public `Problem.code`. DTOs must pass v1 schema validation before protocol checks. Flags such as signatureVerified, resourceLimits, and authenticated represent simulated facts. They provide no runtime verification of cryptography or isolation.

The tests show that the model accepts authorized examples and rejects privilege or visibility changes. SEC-02 shares a disclosure oracle across interfaces. It does not exercise separate search, graph, or RAG implementations. SEC-11 detects known markers and cannot identify arbitrary or encoded secrets. The integration criteria in [F1-ACCEPTANCE.md](F1-ACCEPTANCE.md) replace simulated facts with runtime observations. Passing F0 alone cannot establish operational security.

SEC-06 distinguishes trusted execution evidence (`access.execution`, including authorized inputs and outputs, current attempt, and fencing derived from the server's ExecutionSpec and Attempt) from observed capability, lease, and receipt claims. Inputs allow reads. Only authorized outputs permit publication. Reject grants and outputs that agree with one another but fall outside that scope. Reject a lease and receipt that agree on a different attempt. These fields are test observations and introduce no new public contracts. Runtime checks must still establish the integrity and origin of trusted evidence.

The short CI workflow runs the same command with Node.js 24 and no package installation whenever the model, consumed contracts, semantics, or workflow changes. It pins actions to the official [checkout v4.3.0](https://github.com/actions/checkout/commit/08eba0b27e820071cde6df949e0beb9ba4906955) and [setup-node v4.4.0](https://github.com/actions/setup-node/commit/49933ea5288caeca8642d1e84afbd3f7d6820020) release commits. It uses read-only permissions, persists no checkout credentials, and times out after five minutes. A green result supports the F0 model only. Operational and human acceptance remain separate.

Technical completion of A02 requires two qualified independent reviews, excluding the author, no unresolved critical issues, and recorded links from SEC criteria to F1 acceptance. Integration follows the applicable merge authorization without an additional human approval requirement for this PR. The coordinator records checks, builds, and integration evidence. Moving from F0 to F1 still requires separately recorded human acceptance of the gate after all phase evidence is available. Integrating A02 alone cannot approve the phase.
