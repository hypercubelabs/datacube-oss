# Normative semantics v1

This is an F0 specification. DAT-17 implemented no routes, authorization, transactions, engines, or migrations. The schemas validate payloads. The protocol vectors provide a pure conformance oracle for future implementations. Passing the examples does not certify isolation, encryption, delivery, performance, or recovery in a running system.

## Sources and versioning

`contracts/concepts.yaml` is the sole authority for IDs, groups, aliases, storage, and routes. The original `concepts` section contains 34 legacy concepts and preserves observed `storage` values. The F0 `v1_concepts` section contains 29 additional concepts from the atlas. The `canonical_storage` field describes a proposed logical unit without implying that a table exists.

Blobs, backups, results, and analytical snapshots use object storage by reference. PostgreSQL stores their records and receipts. Iceberg stores analytical tables without assuming ownership of business identity. The binding allows the physical catalog to be replaced. `schema_ownership` associates each DTO with exactly one concept. Consumers reuse references.

`contracts/src/*.mjs` defines the schemas. `v1/datacube.schema.json` and `v1/openapi.json` are generated artifacts under version control. The dictionary and its matrix are also generated. Validation rejects any artifact differences, duplicate owners, circular aliases, shared canonical storage without an alias, missing contracts, and routes that reference nonexistent concepts.

The 11 rules have fixed IDs U01–U11. Validation checks their references, the discriminators for App, Automation, and Discovery, and the aliases for Dashboard and QueryHistory. Functional convergence depends on later migrations and the duplicate guard. Passing validation does not establish that all 11 migrations have taken place.

OpenAPI 3.1.1 uses JSON Schema 2020-12. Adding a compatible optional field requires regenerating examples and SDKs. Removing a field or changing types, enums, or semantics requires a new contract version and a compatibility window for older readers. Objects are closed. Arbitrary fields appear only in typed value maps. The schema container rejects data. Validation must target a specific `$defs` entry.

## Context, policy, and transport

The server derives the tenant, workspace, and subject from the OIDC session or authenticated delegation. Prompts, query strings, and client-supplied Principal objects cannot determine identity. The server validates scope and permissions for every nested ResourceRef. Principal and ExecutionSpec are internal contracts and are excluded from public input DTOs.

Foundation owns memberships and decisions. Deny access by default. Revocation invalidates caches and blocks new reads, calls, downloads, and commits. Search, counts, relations, results, indexes, and memory follow the same policy. Data already delivered to the client cannot be recalled.

PolicyDecision includes validity, version, a row restriction by digest (a safe expression resolved by the service), columns, and obligations. A valid payload alone never authorizes an operation. Derive approver identity from the session and check it against the approval. Represent secrets only as SecretRef values. Keep secret contents out of manifests, prompts, logs, and fixtures.

### Data representation

- IDs are opaque and must never be reused. Event timestamps use ISO 8601 UTC with a trailing Z.
- Data integers and Iceberg int64 snapshot IDs are strings. Bounded counters are safe numbers. Decimal strings preserve precision. Check `scale <= precision` semantically.
- Timestamp columns declare a time zone. `date` uses calendar dates in YYYY-MM-DD format. `binary` uses explicit base64 encoding. `geometry` uses WKT and an explicit coordinate reference system (CRS).
- The adapter must verify parsing, topological validity, CRS consistency, antimeridian handling, and coordinate bounds. A generic regular expression cannot certify these properties.
- Result width, types, and nullability must match LogicalSchema. Only nullable columns accept `null`.

### Limits and transport

| v1 resource | Maximum |
| --- | --- |
| Page | 1,000 items |
| Cursor | 2,048 characters |
| Identifier | 128 characters |
| Model or text input | 200,000 characters |
| Typed table | 10,000 columns |

The server also applies byte limits and budgets before execution. Cursors are opaque and signed or registered by the server. They bind tenant, workspace, policy, snapshot, filter, order, and TTL. Results expire. Short-lived URLs require current policy checks and revocation support. Pagination and streaming must avoid dumping an entire tenant.

Every 202 response includes a Location header and an OpenAPI link to GET the monitor, which returns the same schema with updated state. ActionInvocation also uses 202 until the local receipt is available. The monitor revalidates authorization and returns an ETag. Poll with bounded backoff and honor Retry-After when supplied.

Errors use Problem. Status and code must match the condition.

| Status | Condition |
| --- | --- |
| 400 | Invalid schema |
| 401 | Session failure |
| 403 or 404 | Access denied, concealing resource existence where needed |
| 409 | Revision, idempotency, or snapshot conflict |
| 422 | Capability or approval failure |
| 429 | Quota exceeded, with Retry-After |
| 503 | Dependency unavailable |

`details` contains only filtered fields and reasons. Responses must never expose sensitive SQL, tokens, secrets, or the existence of inaccessible resources.

## Idempotency, authorship, and execution

Every mutation uses Idempotency-Key, scoped to tenant, subject, and operation. Retain receipts for at least 24 hours. Operations in progress must remain valid until reconciliation. Repeating a key and payload returns the same receipt. Reusing the key with a different payload returns 409.

After the window expires, check domain receipts or create an explicit new intent before retrying. The server computes the accepted payload digest with deterministic serialization. Clients cannot choose it. Modifying an existing resource requires If-Match. Material conflicts invalidate the preview and approval.

### Bundles

Bundle Validate (`POST /v1/bundles/{id}/deploy` with `validateOnly: true`) accepts `If-Match: *`. The response `ETag` header identifies the readable root and its revision. Send that ETag in `If-Match` for Deploy, Destroy, and Add. Revalidate if the root or revision changes. Creating a bundle returns its root file with an ETag in the form `"<file.ref.id>/<file.revision>"`. API v1 clients using numeric revisions continue to operate on `databricks.yml`, the fixed legacy root name.

### Runs

A Run follows `accepted → queued → preparing → running → committing → succeeded`. Before committing, cancellation changes the state to `cancel_requested`. Only worker confirmation or capability expiration can advance it to canceled or expired. Committing protects publication. Late cancellation returns a conflict or the current state and never reverses a commit.

Failures and expiration are terminal. An allowed retry creates a new Attempt on an eligible run with a renewed lease and higher fencing value. The reconciler decides whether to resume before marking a terminal failure. An old attempt can never commit outputs.

ExecutionSpec pins the definition and digest, runtime and digest, capabilities, inputs and snapshots, outputs and schema, parameters, delegated identity, policy, budgets, retention, and secrets. EngineAdapter implements capabilities, validate, submit, status, cancel, and collect. Reject missing capabilities before submission. Never switch engines silently. Untrusted code runs in a sandbox or worker outside the API. Worker tokens are short-lived and bound to the run and its authorized resources.

A heartbeat renews the lease. Commit requires an unexpired lease, matching run and attempt, current fencing value, and the committing state. It validates outputs and checksums, then performs compare-and-swap (CAS) on the snapshot. It records a durable receipt and lineage. If the response is lost after commit, check the receipt before retrying. Partial artifacts remain unpublished.

`externalEffects: forbidden` is the safe default. External writes require a declared idempotent adapter. Never assume a distributed transaction across PostgreSQL, object storage, Iceberg, and external systems.

## Data, transformation, and ontology

DatasetVersion belongs to the logical catalog. It references the schema, snapshot, producing run, quality, classification, ownership, retention, and physical binding. IcebergBinding declares the engine and catalog combination, capabilities, and certification status. A `certified` status requires a report. A format name alone cannot demonstrate interoperability. SnapshotCommit uses expectedSnapshotId and returns a conflict on mismatch.

ConnectorSpec distinguishes read, CDC, and writeback and specifies cursors, offsets, watermark, deduplication, deletions, and drift. Claim exactly-once behavior only with stable offsets and operational certification. The schema alone cannot establish it. Nullable columns can evolve. Renaming, removing, or changing a column's type requires versioning and consumer analysis. Quarantine preserves the reason and a redacted sample.

Pipeline is an immutable definition of SQL, notebook, visual, or connector steps. Foundation owns Schedule and Run. QueryHistory is a view of Run. DAGs must have unique IDs, valid references, and no cycles. Notebook declares runtime, dependencies, idle timeout, and outputs by reference. Its cells never execute in the API process.

ObjectTypeVersion defines properties with source, operational, or derived ownership, relations with cardinality and policy, and deletion behavior of restrict, unlink, or tombstone. A `source` value changes only through writeback intent. An `operational` value accepts a local transaction. A `derived` value requires recomputation. ObjectRef pins revision and sourceSnapshot.

Projections distinguish fresh, stale, processing, inconsistent, and tombstone states. An index can never become the source of truth. GraphQuery enforces depth, node count, timeout, and pagination limits and marks partial responses explicitly. GeoQuery preserves the CRS and bounds and declares the provider and egress. Access to a visual layout grants no access to the underlying objects.

## Actions, approval, and effects

ActionDefinition pins the schema and digest, affected types, allowed fields, preconditions, policy, invariants, timeout, and compensation. ActionProposal displays effects and readSet. A Tess proposal never authorizes execution.

Human Approval binds the proposal, inputDigest, previewDigest, definitionVersion, readSetDigest, subject, policy, and expiration. Only an approved proposal can be submitted. Reject preview, rejected, expired, and invalidated states even if an earlier approval record exists. Immediately before the transaction, the invocation reauthenticates and checks all bindings and revisions. Missing valid approval, revocation, or a material change requires rejection, a fresh preview, and another Approve step.

ActionInvocation commits local changes, audit, and outbox entries in a single PostgreSQL transaction. The `committed` state requires an ActionReceipt. Concurrent invariants use serializable isolation with bounded retries or a shared lock. Writeback remains pending, reconciling, or failed until an external receipt is confirmed. Only delivered may declare `sourceConfirmed=true`. Compensation is a separate audited action. Automation includes kind alert and a Foundation schedule. It cannot turn a Tess Act proposal into execution without human approval.

## Tess, AI, and memory

Ask and Explain use AgentRequest and return ModelInvocation with a required `sources` list. An empty list is valid when no sources were used. Never fabricate citations. An accepted or running invocation may have no answer and its attempts may be empty or in progress. A successful Ask or Explain requires answer. A successful Act requires ActionProposal. The Act flow uses the Actions contracts and a human Approve step.

The session supplies the delegated identity. The model cannot set it. Treat model, tool, and document output as untrusted input and validate it against the tool contract.

### Providers and routing

Provider and Model are vendor-neutral. RoutingPolicy starts in fixed or rules mode, with automatic routing explicitly disabled. Automatic routing may use only previously authorized models and decision makers. Region, retention, egress, capabilities, and budget are preconditions for every candidate, including fallbacks. An external decision maker must also be an authorized provider. Timeouts or low confidence trigger local rules within the allowed list. Models and decision makers cannot elevate privileges.

Invocation records revisions or the `provider_unversioned` limitation, parameters, sources, memories, attempts, latency, and estimated, observed, or confirmed cost.

A provider key enters through the write-only `apiKey` field and becomes a `SecretRef`. Provider stores and returns only the reference. `RoutingPolicy.rules` pins a model by request type. Code determines the rule order, starting with policy, followed by the pinned model, context window, lowest cost, and the first entry in the administrator's list. In `usage`, token counts the provider omits remain null, and the cost is `not_measured`. The `observed` cost equals the Model price multiplied by provider-reported tokens.

### Retrieval and evaluation

RAG preserves document and chunk provenance, parser, snapshot, embedding model and dimension, and policy. Reindexing requires backfill and validation before activation. Incompatible models or dimensions prevent activation. ACLs filter content before it enters context. Deletion invalidates indexes, citations, and URLs. Restore reapplies the ledger.

Evaluation pins the suite, dataset, split, corpus, agent, model, evaluator, repetitions, seeds, and metrics with intervals. Simulated results never count as benchmarks. Security and integrity failures block promotion. Quality thresholds are specific to each case. There is no universal percentage.

### Memory and improvements

Personal Memory may become active after an explicit request and filtering. Workspace, project, and object memories start pending and require Approval before activation. Project and object bindings are mandatory, and their policies apply to recall, history, export, and MCP. Secret filtering runs before extraction and storage. Live state must stay out of memory. Text is limited to 300 characters.

Forget purges text and history and leaves only a minimal ledger tombstone. `deleted` is a transient internal state. Recall must never return deleted text. Restore must never bring back forgotten memory.

ImprovementProposal changes only text and rules. It cannot change code. It requires consent, a separate evaluation, zero critical failures, preservation of purpose, and an Approve step. The change applies only to new conversations. Rollback references the previous version.

## Apps, integration, and operations

One App contract supports the dashboard, operational, and analysis kinds. GraphView is a derived layout. SemanticMetric declares grain, aggregation, unit, time zone, calendar, and policy. Apps and SDKs cannot access internal tables.

OAuth declares HTTPS redirects, PKCE S256, consent, scopes, expiration, and revocation. Display credentials once and store them securely. Public DTOs return references only. Webhooks use HMAC, timestamps, a replay window of at most 300 seconds, rotation, idempotency, and a dead-letter queue. Replays with side effects require approval. Generate or validate future SDKs against this contract with typed errors, correlation, pagination, and deprecation support.

ImportPlan reads the legacy `databricks.local.v1` key. It requires sign-in and an authorized destination, checks the digest, limits, and references, then performs preview, mapping, and approval before an idempotent ImportRun. Exclude tokens, sessions, permissions, costs, evaluations, and simulated receipts. A collision must never overwrite a real resource. Preserve the source and resume the same plan after partial failure.

PromotionPlan pins digests, dependencies, tests, approvals, and bindings without copying secrets. Reverting an alias cannot undo a migration or external effect. DeletionRequest distinguishes tombstones, purges, holds, backup retention, and receipts per system. Garbage collection removes only content without active references. Backup keeps keys separate. RestorePlan opens traffic only after reapplying the ledger and completing reconciliation.

Installation, Upgrade, and Release declare a manifest, compatibility, preflight checks, backup, and rollback. Administrative operations require separate authorization. The API never provides an unrestricted shell. Metering records usage and excludes commercial billing.

Events have at-least-once delivery. Consumers deduplicate by eventId and preserve order only per aggregate when the contract requires it. The domain change and outbox entry are atomic. AuditEvent has its own retention and access policy. Append-only storage alone cannot prove tamper resistance. IDs and correlation values grant no right to read payloads.

## Validation and known limits

`npm run check --prefix contracts` compiles every schema with AJV2020, validates OpenAPI with Swagger Parser and local references, checks accepted and rejected examples and all protocol vectors, and verifies the dictionary and generated artifacts. Examples use synthetic data. Domains under `.example.invalid`, fictional subjects, and fictional models imply no choice of vendor, pricing, credentials, or license. The sample signature is fixture text with no cryptographic validity.

JSON Schema cannot compare revisions, query ACLs or databases, perform CAS or locking, verify signatures, execute SQL or regular expressions, process WKT, resolve secrets, certify Sandbox or Iceberg, or measure egress. The vectors cover tenant, policy, idempotency, revision, state, lease and fencing, snapshot, approval, ownership, routing, TTL, restore, and publication invariants. Repeat these tests against real adapters in F1–F3. The local oracle alone is insufficient.

SQL parsing, DAGs, row-to-schema conformance, filters, relations and CRS, retention, and external protocols require dedicated implementations and integration tests. Passing the file checks does not establish operational conformity.

The tooling uses [JSON Schema in AJV](https://ajv.js.org/json-schema.html), [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html), and [Swagger Parser](https://apidevtools.com/swagger-parser/) as primary references. Product requirements come from atlas sections 03/04/10/11/12/13/14 dated October 21, 2026. The planning copy is a reference and is never a CI dependency.

## File ingestion

The server accepts file bytes into staging only. It enforces a maximum size, identifies the file type by content signature, and checks SHA-256. Publication requires schema and key validation with a digest of the result.

The same file digest submitted to the same connector identifies the same upload. The receipt points to the previous upload and no facts are duplicated. Invalid rows go to quarantine. Receipt samples must exclude values from inaccessible columns and rows hidden by the reader's row filter.

A schema change never triggers automatic publication. An authorized ingestion user must explicitly decide whether to evolve the dataset for a compatible change, create a separate dataset with a new schema version for an incompatible change, or discard the file.
