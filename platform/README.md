# Datacube platform (F1)

The platform is a modular monolith built with TypeScript, Node 24 and PostgreSQL 18. DAT-29 introduced this directory as part of A04, the platform foundation. The architecture map uses paths of the form `platform/<module>`. Each subsequent F1 task adds its own directory and **one line** to `api/src/modules.ts`.

| Directory | Contents |
|---|---|
| `api/` | Fastify 5 serves `GET /healthz`, `GET /readyz`, `GET /v1/session`, `POST /v1/internal/policy/check` and `GET /v1/search`. It returns errors as Problem Details (RFC 9457) validated against the v1 `Problem` contract. |
| `contracts-ts/` | Types and AJV validators generated from `contracts/v1` with `npm run contracts:generate`. The package copies `canonical()`, `digest()` and `problem()` from `spikes/api` and never imports them. |
| `db/` | The `pg` connection pool, `withTenant(tenantId, fn)`, the migration runner and migrations versioned by group. |
| `audit/` | `record()` writes the audit trail in the same transaction as the operation. A write failure aborts the operation (DAT-30). |
| `identity/` | OIDC token verification against a JWKS with an expiring cache, memberships, revocation, service accounts, a single-use bootstrap token and an in-process test IdP (DAT-30). |
| `policy/` | A deny-by-default `PolicyDecision`, versioned rules and audited decisions (DAT-30). |
| `search/` | A derived search index, query-time authorization and shared cursor signing (DAT-30, DAT-32). Each concept owner records its authorization requirements in the index, including the policy resource, required column, absence of row filters and any live access check. The owner registers the live check when wiring the API, so search never reads another group's schema. Both the service and the database `CHECK` constraint allow only the ontology object authorizer (DAT-41). |
| `catalog/` | The Data group's logical catalog covers assets and versions, datasets with evolving schemas, compare-and-swap (CAS) snapshot commits, lineage and paginated results (DAT-32). |
| `storage/` | The Data group's storage layer provides a SeaweedFS S3/STS gateway with checksum-verified staging per run and attempt, a snapshot publisher backed by Polaris (Iceberg REST), temporary table-scoped read credentials and paginated reads that recheck policy on every page (DAT-33). |
| `ingestion/` | The Data group's file ingestion connector accepts CSV and Parquet, with options for Brazilian delimiters, decimal and thousands separators and dates. Uploads go only to staging, with size limits, file signature checks and hash verification. Ingestion deduplicates by digest, validates and loads through python-sandbox runs, publishes through the DAT-36 path and quarantines rows with a redacted sample. Schema changes require an explicit decision. Routes include `/v1/connectors*` and `/v1/ingestions*` ([README](ingestion/README.md), DAT-38). |
| `telemetry/` | OpenTelemetry correlates request → run → attempt and **redacts secrets before writing** (SEC-11). It provides JSON logs, OTLP traces, SQL stripped of literals and stdout/stderr filtering (DAT-31). |
| `installation/` | Idempotent bootstrap for migrations and application login, migration checks for `/readyz`, file-based secret loading through `NAME_FILE` and construction of the `Installation` response (DAT-31). |
| `runs/` | The execution registry handles admission, queuing, leases, fencing, reconciliation, cancellation and commit (DAT-34). It also scopes outputs, publishes snapshots with receipts and lineage, and recovers interrupted commits (DAT-36). |
| `secrets/` | An encrypted local SecretRef vault and attempt-bound capabilities (DAT-34). |
| `queries/` | Versioned saved SQL queries in `transformacao.queries`. `POST /v1/queries` starts a `duckdb` run with declared inputs and contract parameters. A publisher makes the result available at commit. Routes include `POST /v1/queries:save`, `POST /v1/queries/{id}/versions`, `GET /v1/queries/{id}` and `GET /v1/results/{runId}` for the result ([README](queries/README.md), ADR-22, DAT-39). |
| `notebooks/` | Python, SQL and Markdown documents in the Catalog tree with immutable versions and CAS saves. Stateless execution uses the existing sandbox and Queries, advances explicitly by cell and binds private outputs to the attempt commit. Routes are under `/v1/notebooks*` ([README](notebooks/README.md), DAT-76). |
| `functions/` | Ontology Functions use Palantir Foundry terminology. They support TypeScript (node-22) or Python (python-3.12-data), immutable published versions with semantic versioning, private draft tests and calls to published versions. Functions read objects and links through the ontology interface as the caller. Results require a commit receipt. Routes are under `/v1/ontology-functions*` ([README](functions/README.md), DAT-120). |
| `ontology/` | Object types have immutable versions and an owner for each property. Snapshot events project datasets into objects idempotently, with a watermark and freshness tracking. The ontology supports relations, authorized queries with filter-bound cursors, counts, facets and operational writes with If-Match. Routes include `/v1/object-types*`, `/v1/objects*` and `/v1/relations/{id}` ([README](ontology/README.md), DAT-41). |
| `actions/` | Action definitions are immutable per version and can change only operational properties. Proposals include a preview and a readSet keyed by object **revision**. Approve requires **a human session** and excludes services and Tess. Definitions can require a second person to approve. Invocation reauthenticates the caller, rechecks read and write policies, and writes the object, audit record, outbox entry and receipt in one transaction with per-key idempotency and bounded retries. Routes include `/v1/action-definitions/{id}`, `/v1/action-proposals*`, `/v1/approvals/{id}` and `/v1/action-invocations*`. External effects and automation are disabled ([README](actions/README.md), ADR-23, DAT-42). |
| `ai/router/` | Each workspace has a model router and provider registry. Fixed mode and deterministic rules cover policy, model pinning by type, context window, lowest price and list order. The router checks them before each candidate, each fallback and any data transfer. It uses SecretRef provider keys, cloud chat completions adapters and local llama.cpp. `ModelInvocation` records attempts and observed usage or marks usage as unmeasured. Routes include `/v1/providers*`, `/v1/models*`, `/v1/routing-policies*`, `/v1/routing-decisions` and `/v1/model-invocations/{id}`. Jev, OpenAI Decisions and automatic routing are disabled ([README](ai/router/README.md), DAT-43). |
| `backup/` | Package manifests, deletion ledger export, traffic gating for restored installations, ledger replay, logical and physical state reconciliation, and the admin-only routes `GET /v1/backups/{id}` and `GET /v1/restore-plans/{id}` (DAT-35). |

The API also exposes `GET /v1/installation` for version, profile and component information without secrets. `GET /v1/audit/{id}` uses DAT-30 identity and policy checks. The server verifies the token, resolves the Principal, checks the `audit` resource and `read` action for the `audit-read` purpose, and records the decision in the audit trail. An entry in a different tenant or workspace returns the same 404 as a missing entry. The endpoint returns 503 if security is unconfigured. The `/readyz` check requires **both** an available database and up-to-date migrations. See [distribution/README.md](../distribution/README.md) for installation, images and the CLI.

ADR-20 documents the row-level security (RLS) decision. See [contracts/README.md](../contracts/README.md) for the contracts.

## Commands in `platform/`

```sh
npm ci --ignore-scripts
npm run contracts:check   # Check contracts-ts against contracts/v1. Use contracts:generate to regenerate.
npm run typecheck
npm run test:unit         # No database required
npm run test:db           # All packages. Requires DATACUBE_TEST_PG_ADMIN_URL
npm run migrate           # Requires DATACUBE_DATABASE_ADMIN_URL for the migration role
```

Node 24 runs TypeScript directly using native type stripping. There is no build step. Use only erasable TypeScript syntax and include the `.ts` extension in imports.

## Local database tests in a lightweight disposable container

Use the same image as the distribution, PostgreSQL 18.4 with pgvector 0.8.2 pinned by digest, and limit it to 512 MiB. Current migrations require the vector extension, so a plain PostgreSQL image without pgvector cannot run these tests. Replace `<local-password>` in both commands before running them.

```sh
docker run -d --name dc-pg --memory 512m --cpus 1 -e POSTGRES_PASSWORD=<local-password> \
  -p 127.0.0.1:55432:5432 \
  pgvector/pgvector@sha256:77f3220c156665b2b198f3bcb859bdd6c12f6dd614e0a835f36826e21eaeb475
DATACUBE_TEST_PG_ADMIN_URL=postgres://postgres:<local-password>@127.0.0.1:55432/postgres npm run test:db
docker rm -f dc-pg
```

Each test creates and drops its own database. Test files run serially because the `fundacao_owner` and `datacube_app` roles are cluster-wide.

## Migrations

Use `db/migrations/<group>/NNNN_lowercase_name.sql`. The runner processes these groups in order — `fundacao`, `dados`, `transformacao`, `ontologia`, `acoes`, `tess` and `operacao`. The `public.schema_migrations` tracking table stores the name, SHA-256 hash of the contents with CRLF normalized to LF, and `applied_at`.

- The runner skips unchanged migrations that it has already applied. A checksum mismatch or a missing applied file stops the runner before any pending migration runs. Each migration runs in its own transaction and rolls back on failure. An advisory lock serializes concurrent migration runners.
- Avoid `CREATE INDEX CONCURRENTLY` and other commands that cannot run inside a transaction.
- The migration role needs superuser privileges because the migration creates cluster roles and reasserts their attributes. It creates `fundacao_owner` and `datacube_app` **without LOGIN**. Installation bootstrap enables application login through `enableAppLogin` using a password from a secret. Versioned SQL never contains this password.
- Each group has its own schema and owner, such as `fundacao_owner` and `dados_owner` (created in `dados/0001`). Each new table requires `ENABLE` and `FORCE ROW LEVEL SECURITY`, a policy based on `app.tenant_id` and a `canonical_storage: <group>.<table>` entry in `contracts/concepts.yaml`. The guard in `npm run check` under `frontend` rejects migration tables with no owner. Because it reads SQL as text, it also forbids dynamic `EXECUTE`, `SELECT ... INTO`, foreign tables, and table-level `SET SCHEMA` and `RENAME TO` in migrations. See [contracts/README.md](../contracts/README.md) for details.

## Dependencies

The F0 matrix (docs/stack) originally pinned Node 24, Fastify 5.12.7, TypeScript 5.9.3, `@types/node` 24.10.0, AJV 8.17.1, ajv-formats 3.0.1 and PostgreSQL 18.0 by digest.

**DAT-29** added the `pg` driver 8.23.1 and `@types/pg` 8.23.1 (MIT), plus `jose` 6.2.12 (MIT, dependency-free, published September 5, 2026). The platform uses `jose` only to verify JWT signatures and claims after its own cache selects the key by `kid`. Version 6.2.13 was only two days old at the time, so the platform stayed on 6.2.12. The matrix still lacks entries for the driver and `jose`.

**DAT-31** added Apache-2.0 dependencies `@opentelemetry/api` 1.9.1, `sdk-trace`, `core`, `resources` and `context-async-hooks` 2.12.0, and `exporter-trace-otlp-http` 0.223.0. The platform uses the 2.x generation because `sdk-trace` 3.x requires exporter 0.300.0 with `api` 1.10.

The public domain for the Problem `type` field remains `datacube.example.invalid` until the documentation address is finalized.

## Scope of these tasks

The Datacube login screen and OAuth endpoints belong to A11/A13. Separate sections below cover storage (DAT-33), execution and secrets (DAT-34), backup and restore (DAT-35) and snapshot publication by a run (DAT-36). By default, `server.ts` listens on `127.0.0.1`. Under Compose, it listens on `0.0.0.0` inside the internal network behind the gateway.

## Storage (DAT-33)

The `storage/` package (`@datacube/storage`) works with the Python adapter in [adapters/engines/iceberg-publisher](../adapters/engines/iceberg-publisher/README.md). Polaris and SeaweedFS run in Compose (see [distribution/README.md](../distribution/README.md#storage-polaris-and-seaweedfs-dat-33)). The `armazenamento.yml` job exercises these services in a real environment. These tests do not start either service on the development machine.

**Snapshot publication takes two steps.**

1. The Python engine (`stage`) writes data, manifests and a manifest list for a single attempt under the table location, in `data/runs/<run>/<attempt>/` and `metadata/runs/<run>/<attempt>/`. It writes a `stage.json` descriptor containing the snapshot to append, schema evolution and a list of files with sizes and SHA-256 hashes. **The `main` reference stays in place.** The canonical digest of the descriptor becomes the `metadataDigest` of the `SnapshotCommit`.
2. `PolarisSnapshotPublisher` implements the DAT-32 `SnapshotPublisher`. It verifies the descriptor, IDs, base and files, then performs **physical compare-and-swap in one call**. It combines the `assert-table-uuid` and `assert-ref-snapshot-id` requirements (`main` equals the base) with the `add-snapshot` and `set-snapshot-ref` updates. If two writers share a base, one wins and the other receives `PublishConflict` and stages again against the new snapshot. The losing attempt leaves orphaned files. `discardAttempt` deletes them unless the attempt published successfully.

**ID mapping for reviewers.** The catalog's logical ID is free-form text. Iceberg uses an integer chosen by the writer before writing the manifest. A deterministic rule maps IDs without a lookup table. Positive integers up to 2^53−1 retain their value. Other strings map to the first 52 bits of the SHA-256 hash of `datacube/iceberg-snapshot/v1/<id>`, with zero excluded. Keeping this value below 2^53 prevents precision loss in JSON and JavaScript. The Polaris response reader still preserves long integers from externally created snapshots as strings. The snapshot summary carries `datacube.snapshot-id` and `datacube.metadata-digest`, along with `datacube.run-id`, `datacube.attempt-id` and `datacube.fencing-token`. A single read therefore provides the reverse mapping. Datacube can address an externally created snapshot only when the physical ID is below 2^53 and the logical ID is its decimal representation. The `SnapshotPublisher` interface remains unchanged.

**Lost commit response (F0, `commit_interrupted`).** When a network failure, timeout or 5xx response leaves the commit outcome uncertain, the publisher reads the table.

- If `main` points to the new snapshot, its summary matches both the logical ID and digest, and exactly one snapshot has that logical ID, the publisher returns `alreadyPublished: true`.
- If `main` still points to the base, the publisher retries the commit. CAS prevents double application.
- Any other position of `main` produces `PublishConflict`. A physical ID with a different digest also signals a conflict because the catalogs diverged.

The physical pointer cannot advance beyond a snapshot the logical catalog has yet to record. The next commit conflicts until the pending commit is retried with the same idempotency key. That retry simply confirms the pointer. The operation has its own 30-second timeout because it holds a lock on the dataset row.

**Temporary read credentials.** `CredentialIssuer.issueRead` obtains a current, audited `read` policy decision from `catalog.datasetAccess`. It then calls STS `AssumeRole` for `DatacubeReader`, which grants only `GetObject` and no listing rights. A **session policy restricts access to the table prefix**. The requested lifetime is 15 minutes. The server caps it at the STS limit, the returned `Expiration` controls validity, and the issuer rejects any lifetime longer than requested. Only **full read access** qualifies, meaning all columns of the current schema and no row filter. A data file cannot enforce column projection or row filtering. CI verifies that SeaweedFS denies access outside the table, writes and expired credentials. Revoking a policy after issuance leaves the existing credential valid for the remainder of its short lifetime.

**Paginated reads.** `PageReader.readPage` reads a materialized result from `results/<tenant>/<workspace>/<result>.ndjson` by byte range. The file contains a header and typed rows. Every request, with or without a cursor, rechecks policy **before** accessing the object. Revocation during a read denies the next page without reading any bytes. The signed cursor uses the `object-cursor` purpose and binds the tenant, workspace, subject, delegate, policy version, snapshot and result. The reader returns only permitted columns and applies the row filter before counting or checking for more pages. The response follows the v1 `ResultPage` contract.

**Staging.** `StorageGateway.putStaged` accepts content only when its SHA-256 matches the declared value. S3 checks Content-MD5 and the signed hash. The gateway reads the object back and recomputes the hash independently of any storage metadata. It deletes mismatched objects. `verifyStaged({ deep })` can repeat the check at any time to detect corruption at rest. `discardStaging` and `discardAttempt` clean up unpublished data.

**API surface.** OpenAPI v1 defines no storage or credential routes. The catalog provides `GET /v1/results/{id}`. Credential issuance, paginated reads and snapshot commits remain in-process services (`security.storage`). DAT-33 left `modules.ts` unchanged.

**Dependencies added in DAT-33.** SigV4 signing and the S3, STS and Iceberg REST clients use only `node:crypto` and `fetch`, with no additional npm packages. Nine requests check SigV4 against botocore. The Polaris 1.2.0-incubating, admin tool and SeaweedFS 4.48 images use the F0 digests. Only the adapter uses Python. It uses the wheels from the F0 lockfile, excludes boto3 and uses `sqlalchemy` 2.0.55 (MIT) only in tests.

| API variable | Purpose |
|---|---|
| `DATACUBE_POLARIS_ENDPOINT`, `DATACUBE_POLARIS_CREDENTIAL_FILE`, `DATACUBE_POLARIS_CATALOG` | Polaris on port 8181, the `publisher` principal's JSON file `{clientId, clientSecret}` read on demand, and the catalog name (default `datacube`). |
| `DATACUBE_STORAGE_ENDPOINT`, `DATACUBE_STORAGE_BUCKET`, `DATACUBE_STORAGE_REGION` | SeaweedFS S3/STS on port 8333, bucket (`datacube`) and region (`us-east-1`). |
| `DATACUBE_STORAGE_ACCESS_KEY(_FILE)`, `DATACUBE_STORAGE_SECRET_KEY(_FILE)` | The `datacube-gateway` S3 identity, which must never have administrator privileges. |
| `DATACUBE_STORAGE_READER_ROLE_ARN`, `DATACUBE_STORAGE_CREDENTIAL_TTL_SECONDS` | Read role and requested credential lifetime in seconds (900 to 3600, default 900). |

Storage stays disabled when `DATACUBE_POLARIS_ENDPOINT` is unset. Partial configuration prevents startup. The physical naming rules in `naming.ts` use namespace `t-<tenant>-w-<workspace>` and table `d-<dataset>`. The injective `safe()` mapping uses only `[a-z0-9_-]`.

**Tests.**

- `npm run test:unit` for `storage` checks nine SigV4 requests against botocore and runs shared Python test vectors for names, IDs and digests. It tests the publisher against a simulated Polaris server for publication, replay, two writers, lost responses, tampered files or descriptors and schema evolution. Simulated S3/STS services cover ranges, listing, prefix-scoped credentials and expiration. The suite also covers `storage-init`.
- `npm run test:db` exercises pagination and credentials against real PostgreSQL, including revocation during a read, forbidden columns and rows, a cursor from another subject and the full-read requirement for credentials.
- `npm run test:integration --workspace @datacube/storage` requires real Polaris and SeaweedFS services and runs only in the `armazenamento.yml` job.

| F1 acceptance criterion | Evidence |
|---|---|
| Create, append and read. Two appends from one base cause no loss or duplication. A lost commit response resolves to one snapshot. | [storage/test/integration/armazenamento.test.ts](storage/test/integration/armazenamento.test.ts) (real services), [storage/test/unit/publisher.test.ts](storage/test/unit/publisher.test.ts) (simulated services) and [adapters/.../tests/test_stage.py](../adapters/engines/iceberg-publisher/tests/test_stage.py) |
| Expired credentials and access outside the table are denied. | [storage/test/integration/armazenamento.test.ts](storage/test/integration/armazenamento.test.ts), [storage/test/pg/credentials.test.ts](storage/test/pg/credentials.test.ts) |
| Revocation during a read prevents additional pages. | [storage/test/pg/reader.test.ts](storage/test/pg/reader.test.ts), [storage/test/integration/armazenamento.test.ts](storage/test/integration/armazenamento.test.ts) |
| Peak memory usage for Polaris and SeaweedFS | The `armazenamento.yml` job summary and `armazenamento-memoria-*` artifact |

**Publisher and credential limits from the DAT-33 review**

- Publication has one 15-second deadline. The publisher checks it at every batch of files and passes the remaining time to S3 and Polaris calls. Each attempt can have at most 256 files. The publisher rejects larger descriptors and the Python engine refuses to write them.
- The publisher verifies the `warehouse/<namespace>/<table>` directory against the dataset. For example, `d-vendas` cannot access `d-vendas2`. It rejects locations at the warehouse or namespace level.
- Recomputing the hash holds the entire file in memory, and fetch can temporarily use twice that amount while assembling it. The API has 384 MiB. Concurrent rereads therefore share a 32 MiB limit on bytes in flight. Requests wait for capacity. For files over 32 MiB, the publisher checks only the size and skips the reread. It verifies both size and SHA-256 against the descriptor for smaller files.
- The caller must serialize `discardAttempt`. It checks whether the attempt published before deleting its files. The gateway does not prevent concurrent publication of the same attempt between these steps.
- Temporary credentials cover the entire table prefix, including older snapshots and unpublished attempts until garbage collection (GC) after dataset deletion. The prefix covers multiple snapshots.
- Revoking a policy blocks new pages immediately because each page requires a fresh decision. An issued credential can remain valid for up to 15 minutes.
- SEC-11 registers temporary secrets, including the credential and STS token, for redaction until 10 minutes after STS expiration. A valid secret never leaves the registry early. Each log line scans all entries, so the registry has a hard limit of 40,000 entries. At capacity, issuance fails closed. `issueRead` returns 503 without calling STS, and the platform declines to use the Polaris token, making publication unavailable.

**F1 limitations and follow-up work.** Spark is out of scope. Materialized results and credentials are in-process services. Since DAT-36 the run commit calls the publisher, as described under “Publishing a snapshot from a run.” The adapter reads and writes the entire dataset in memory, so it supports small volumes. `add_files` and batch writes are future work. The publisher does not reopen data files referenced by manifests to verify integrity. The engine is trusted platform code and user code never writes to the table. `discardAttempt` never discards a published attempt. The dataset deletion task owns retention and snapshot GC.

## Identity, policy and search (DAT-30)

ADR-21 records the IdP decision. See [specs/security](../specs/security/README.md) for SEC-01, the search portion of SEC-02 and SEC-10.

**Protected requests** go through two phases.

1. The `onRequest` hook verifies the header token without database access. It checks the signature against the JWKS, the `alg` allowlist, `kid`, issuer, audience, `exp`/`nbf`/`iat` with 60 seconds of clock tolerance, a maximum lifetime of 24 hours and the identifier format of `sub`. Verification failure returns 401 before reading the body. If the JWKS endpoint is unavailable and the cache lacks a valid key, the hook returns 503.
2. Within the token tenant's `withTenant` transaction, the server checks revocation (401), scope, active membership of the subject and any delegated service, and caller type. **The server constructs the Principal here** using the membership roles. Body fields, headers and query parameters cannot select the tenant, workspace, subject or roles. All tenant, workspace, membership and scope denials return the same 403, hiding whether the resource exists. Invalid and revoked tokens both produce 401. The operation and audit entry share a transaction.

| Route | Caller | Behavior |
|---|---|---|
| `GET /v1/session` | Any authenticated subject with `datacube.read` scope | Returns a `Session` with the Principal and policy version. Rejects delegated tokens containing `act`. |
| `POST /v1/internal/policy/check` | A service account with `datacube.internal` scope, with or without `act` | Returns a `PolicyDecision` and records every decision in the audit trail. A resource in another tenant or workspace returns 403, as does a request from a regular user. |
| `GET /v1/search?q&cursor&limit` | Any authenticated subject | Returns only items the subject can currently read, without a total. Includes `nextCursor` only if more **authorized** items exist. The expiring HMAC cursor binds the tenant, workspace, subject, policy version, filter and order. |

**Policy.** The default decision is deny. Each rule in `fundacao.policies` is immutable per version. It matches a subject or group, resource type and ID, operation and purpose. The `fundacao.effective_policies` view selects the latest version of each `policy_id`. To revoke a rule, publish a version with `expires_at` in the past.

Allowed columns accumulate across rules. If matching active rules have different row filters, `PolicyDecision` v1 cannot represent their union and denies access. Search applies the same combination in SQL. An empty `allowedColumns` list with `allow = true` grants access to the resource with **no columns**, failing closed. Delegation (`sub` for the person and `act.sub` for the service) uses the intersection of both permissions.

`policyVersion` is a short HMAC of the workspace rule set using `DATACUBE_POLICY_KEY`. The rule count cannot be recovered without the secret. A single SQL statement reads the rules for all subjects and the count from the same snapshot, so the recorded version reflects the decision state. Decisions remain valid for at most 30 seconds and cannot outlive the session or any granting rule.

**Search.** The derived `fundacao.search_index` never grants access. One SQL query joins the index with current rules and the deletion ledger. Revoked or deleted items and items in other workspaces disappear even if indexing lags. Missing index entries never create results. As in `decide()`, an item appears only when all matching active rules share a single row filter.

Titles and snippets use catalog metadata, specifically names and descriptions. Indexers must keep row and column values out of those fields. Ontology objects alone support per-column authorization. Like searchable text properties in Palantir, the owner stores object text in `search_fields` as `{property: value}`, up to 500 properties and 1,000 characters each. The database `CHECK` constraint rejects this field for all other resource types. Matching and ordering use only properties that the subject's current rules on the type allow through `allowed_columns`. Responses never include those values.

The stored vector and query both use `fundacao.search_fold` to ignore case and accents. `mode=fulltext` requires each whole word. `mode=prefix`, used by the popup, matches each query word against the start of any word in the title or readable text. A NUL byte in `q` returns 400. Results sort by title using C collation. Offset pagination binds the cursor to the policy version, so a policy change expires the cursor.

**Service accounts** are `memberships` rows with `subject_kind = 'service'`. They authenticate with tokens from the same IdP.

**Revocation.** `revoke()` records hashes of the token's signed content, `jti` and `sid` in `fundacao.revocations`. The next read returns 401. The token fingerprint is the SHA-256 of `header.payload` excluding the signature. The verifier rejects noncanonical base64url segments so equivalent signature variants cannot bypass revocation. It deliberately accepts high-S ECDSA signatures because many legitimate signers emit them. Revocations last until `exp` plus 360 seconds, covering the maximum configurable clock tolerance and a safety margin. The application never removes an active revocation. After `revokeMembership()`, the next request returns 403.

**Bootstrap.** `issueBootstrapToken()` returns `dcbt1.<tenant>.<secret>` once and stores only its SHA-256 hash. `redeemBootstrapToken()` consumes the token and creates the first member using one conditional UPDATE that checks single use and expiration. Refusals do not disclose the reason. These administrative write functions serve the installer and a future console. They audit in the same transaction. OpenAPI v1 defines no HTTP route for these operations.

**API configuration.** If no `DATACUBE_OIDC_*` variables are set, the API starts but returns 503 on every protected route. Partial or invalid configuration prevents startup.

| Variable | Purpose |
|---|---|
| `DATACUBE_OIDC_ISSUER`, `DATACUBE_OIDC_AUDIENCE`, `DATACUBE_OIDC_JWKS_URI` | IdP issuer, audience and JWKS over HTTPS, or HTTP on loopback. |
| `DATACUBE_OIDC_ALLOW_INSECURE_HTTP=true` | Allows a JWKS endpoint over HTTP outside loopback for the private Compose network. |
| `DATACUBE_CURSOR_KEY` | Base64-encoded installation secret of at least 32 bytes for signing search cursors. |
| `DATACUBE_POLICY_KEY` | A separate base64-encoded installation secret of at least 32 bytes for the policy version HMAC. |
| `DATACUBE_DEFAULT_TENANT`, `DATACUBE_DEFAULT_WORKSPACE` | Defaults when a token omits the tenant or workspace in a single-tenant installation. |
| `DATACUBE_OIDC_SCOPES=off` | Disables scope requirements for an IdP such as Dex that omits `scope`. Membership and policy checks still apply. |

**Tests.** `npm run test:unit` covers token rejection cases, JWKS caching with a simulated clock and real HTTP requests to local servers, and fail-closed behavior without configuration. `npm run test:db` covers audit, memberships, revocation, bootstrap, policy and search. API tests use an in-process test IdP, keys generated during testing and a JWKS endpoint at 127.0.0.1, with no Dex dependency. Cases include invalid tokens, incorrect signatures, issuer and audience checks, expiration, forged Principals, tenant B, revocation, user access denied to `/internal`, a stale index, a tampered cursor and an audit failure that aborts the operation.

| F1 acceptance criterion | Evidence |
|---|---|
| F1-SEC-01 (invalid token, tenant B, forged Principal, default deny, revocation after a read) | [api/test/pg/identity.test.ts](api/test/pg/identity.test.ts), [policy.test.ts](api/test/pg/policy.test.ts) |
| F1-SEC-02 search (no private row, ID, snippet or count, even with a stale index) | [api/test/pg/search.test.ts](api/test/pg/search.test.ts) |
| F1-SEC-10 (signature, issuer, audience, scope, revocation, user access to `/internal/`) | [identity/test/unit/token.test.ts](identity/test/unit/token.test.ts), [api/test/pg/identity.test.ts](api/test/pg/identity.test.ts) |
| Transactional audit failure aborts the operation | [audit/test/pg](audit/test/pg/audit.test.ts), [api/test/pg/policy.test.ts](api/test/pg/policy.test.ts) |
| Single-use bootstrap | [identity/test/pg/bootstrap.test.ts](identity/test/pg/bootstrap.test.ts) |

The F1 gate task owns the links in [F1-ACCEPTANCE.md](../specs/security/F1-ACCEPTANCE.md) and the report with the SHA.

**Scaling considerations.** The `effective_policies` view sorts every rule version in the workspace for each decision, taking about 6.5 ms for 3,800 rows. Search computes the authorized set and paginates by offset. Each page costs time proportional to the authorized set. After aligning rule combination in search with policy decisions, a benchmark of 20,000 items and 2,800 rules took about 27 ms in the database and 44 ms through the API, rising to 72 ms with every item authorized. This is acceptable for F1. Revisit it in A05.

**Limitations.** Rate limiting and auditing authentication failures without a resolved tenant remain A07 work. IdP back-channel logout does not revoke tokens. These tests did not run a real Dex instance (ADR-21).

## Logical catalog (DAT-32)

The `catalog/` package (`@datacube/catalog`) and `api/src/modules/catalog.ts` run each operation in the tenant transaction using the server-resolved Principal. The **same transaction** records the policy decision (`decideAndAudit`), applies the change, updates the search index (`indexUpsert`/`indexRemove`) and writes the audit trail. If policy denies access, the operation returns `Denied`. The route raises the denial after commit so the audit record survives. Reads by ID return the same 404 for denied and missing resources.

| Table | Concept in `concepts.yaml` | Stored data |
|---|---|---|
| `fundacao.assets`, `fundacao.versions` | `workspace-asset`, `version` | WorkspaceAsset with its revision as the ETag, and Version with a linear history per branch. |
| `dados.datasets` | `dataset` | One row per snapshot commit containing the DatasetVersion and receipt. Only INSERT and SELECT are permitted. A unique index enforces CAS in the database. |
| `dados.lineage` | `lineage` | Lineage events linked by foreign key to a known commit. |
| `dados.results` | `result` | Temporary results with metadata, typed rows and an expiration time. |
| `dados.row_filters` | `row-filter` (new supporting concept) | Row filter definitions. The canonical digest is the policy's `rowFilterDigest`. |

| Route | Caller | Behavior |
|---|---|---|
| `POST /v1/assets`, `POST /v1/assets/{id}/versions` | A subject with the corresponding `create` or `write` permission | Requires `Idempotency-Key`. The same key and body return the same result. A different body returns 409. Versions require `If-Match` with the asset revision and a parent matching the branch tip. A mismatch returns 409. |
| `GET /v1/assets/{id}`, `.../versions/{version}`, `GET /v1/datasets/{id}/versions/{version}` | A subject with `read` permission | The dataset schema exposes only permitted columns. Permission with no visible columns returns 403. |
| `GET /v1/results/{id}?cursor&limit&order&filter` | A subject with `read` permission on the snapshot's dataset | See the results section below. |
| `GET /v1/lineage/{id}` | A subject with `read` permission on the output dataset | Unreadable inputs and columns disappear, and the lineage loses its `complete` status. |

**Snapshot commits.** The runs service owns `/v1/internal/runs/{id}/commit` and validates the lease and fencing token before calling `catalog.commitSnapshot` in process. The catalog locks the dataset row and performs the following checks.

1. A replay by the same author with the same key, schema, format, physical binding, quality and lineage returns **the same receipt**. Conflicting reuse returns 409 `idempotency_conflict`.
2. If `expectedSnapshotId` differs from the current snapshot, the catalog returns 409 `snapshot_conflict`. Incompatible schema evolution returns 422.
3. `SnapshotPublisher` publishes to the physical catalog with idempotent CAS. Failure rolls back the transaction. The small interface is documented in `catalog/src/publisher.ts`. DAT-33 implements it with Iceberg/Polaris, and `catalog/testing` provides a test double.

**Schema evolution.** Compatible changes include adding a nullable column, making a column nullable and increasing decimal precision while keeping the scale. The catalog rejects column removal or renaming, changes to type, scale, time zone or CRS, and new required columns.

**Lineage.** Only known receipts can produce lineage. `recordLineage` returns 404 for an unknown receipt. Only snapshots with a known dataset, snapshot ID, digest and version label can form edges. Missing references leave the lineage `partial` or `unknown`.

**Results.** SQL enforces the snapshot dataset's policy directly. The query projects permitted columns only. Filters and ordering accept visible columns only, and both prohibited and nonexistent columns return 400. The policy's `RowFilter`, registered through `registerRowFilter`, runs before request filtering and ordering. Forbidden rows therefore contribute nothing to sorting, filtering, pagination or the indication that more pages exist. The response omits the total. A digest without a registered filter definition denies access.

Results and search share the cursor implementation in `search/src/cursor.ts`. It derives distinct subkeys from `DATACUBE_CURSOR_KEY` for `search-cursor` and `result-cursor` so the two cursor types cannot be interchanged. A result cursor binds the tenant, workspace, subject, delegate if present, policy version, filter, order, snapshot, result and expiration. A result generated under a different policy version returns 403 `policy_revoked`. Use up to four `filter=column~operator~value` filters with eq, ne, lt, lte, gt or gte, and `order=column:asc|desc`.

**USE CATALOG and USE SCHEMA.** As in Datacube Catalog, reading a named table through `tableAccess` requires USE CATALOG on the catalog, USE SCHEMA on the schema and SELECT on the table. This applies to details, samples, SQL, Metric Views and quality checks. See [catalog/src/namespace-use.ts](catalog/src/namespace-use.ts).

- Without SELECT, denied and missing tables both return 404. With SELECT but missing either usage privilege, the response is 403 with the reference message `[INSUFFICIENT_PERMISSIONS] Insufficient privileges: User does not have USE CATALOG on Catalog 'c'. SQLSTATE: 42501`.
- Grant USE CATALOG on the catalog through the Permissions tab. Grant USE SCHEMA on a single schema or on the catalog to cover all its schemas. Each privilege has its own rule, `use_catalog` or `use_schema`.
- SELECT or ALL PRIVILEGES on the catalog or schema also counts as usage because it already grants read access to everything below it. Catalog and schema ownership and metastore administrator privileges also count.
- These prerequisites apply to people. Service accounts for pipelines and jobs still follow dataset policy alone. Delegated requests check the human subject's usage privileges.
- The tree shows catalogs to subjects with USE CATALOG, schemas to subjects who can use them and tables to readers. `api/test/pg/catalog-use-privileges.test.ts` verifies this with a real regular user.

**Configuration.** The catalog reuses `DATACUBE_CURSOR_KEY` and `DATACUBE_POLICY_KEY`. Storage provides the physical catalog publisher. When the publisher is unavailable, only snapshot commits return 503.

**Tests.** `npm run test:unit` covers schema evolution, the SnapshotPublish and ResultAccess vectors from `contracts/fixtures/protocols.json` against the actual implementation, a simulated publisher and cursors. `npm run test:db` runs [catalog/test/pg](catalog/test/pg) for stale bases (409), replayed commits with identical receipts, incompatible schemas, unknown lineage, forbidden columns and rows in filters, ordering and counts, invalid cursors and tenant B. [api/test/pg/catalog.test.ts](api/test/pg/catalog.test.ts) checks conflicts, rejected cursors and tenant B through the API with the test IdP.

**Deleted assets.** A tombstone in `fundacao.assets` or an entry in `deletion_ledger` causes every catalog read and write for that asset to return 404, covering the asset, versions, results, lineage and creation of new results. Deletion removes the dataset's `dados.results` records in the same transaction. A deleted dataset also disappears from lineage inputs.

**Invalid dates and timestamps.** Filters with month 13, nonexistent dates, year 0000 or hour 24 return 400. Result writes reject these values and integers longer than 40 digits.

**Future routes.** These operations currently run in process. When routes become available, `recordLineage` must require read access to inputs and the same author as the commit. `purgeExpiredResults` needs auditing and scheduling.

**F1 limitations.** Result rows use jsonb, and every page scans the result. Production storage uses an object reference. A computed column appears only if the policy names it. Creating results and registering row filters are in-process operations without routes. Asset deletion uses a tombstone until the deletion task handles it. The runs service owns `/v1/internal/runs/{id}/commit` and lease and fencing validation.

## Execution and secrets (DAT-34, A06)

The entire product shares a single run registry and scheduling model under ADR-17, backed by `fundacao.runs` (migration `fundacao/0006`). It introduces no separate job or task concept. The tables are `runs`, `run_attempts` (supporting concept `run-attempt`), `engines`, `compute_pools`, `artifacts` and `secrets` (supporting concept `secret`). The service reuses the existing idempotency and outbox tables. `fundacao.schedules` is outside this task. See [workers/README.md](../workers/README.md) for worker and dispatcher details.

| Route | Caller | Behavior |
|---|---|---|
| `POST /v1/runs` | A user supplying `Idempotency-Key` | Converts an `ExecutionRequest` to a `queued` `Run` and returns 202 with `Location` and `ETag`. The server builds the spec. |
| `GET /v1/runs/{id}`, `GET /v1/runs/{id}/attempts/{attemptId}` | Run owner or caller with a `read` rule on `run` | Returns 404 to unauthorized callers to conceal existence. |
| `POST /v1/runs/{id}/cancel` | Owner or caller with a `cancel` rule | Requires `Idempotency-Key` and `If-Match`, plus `expectedRevision` in the body. Returns 202. |
| `GET /v1/engines/{id}/capabilities`, `GET /v1/compute-pools/{id}` | Caller with a `read` rule on `engine` or `compute_pool` | Returns `EngineAdapter` or `ComputePool` with `ETag`. |
| `GET`/`PUT /v1/permissions/compute_pool/default-interactive-compute` and `default-automated-compute` | Workspace administrator or caller with Can manage | Controls who can run workloads without choosing compute (`runs/src/serverless-defaults.ts`). Interactive workloads include notebooks and files. Automated workloads include jobs, pipelines and forecasts. Without a stored rule, everyone can run. A denial returns 403 with the object name. |
| `POST /v1/internal/engines/{id}/submit` | Service accounts only | A service resubmits an `ExecutionSpec`. The server finds the definition by digest, rebuilds the spec and requires equality. A `Principal` that differs from the server-resolved one returns 403. |
| `POST /v1/internal/runs/{id}/heartbeat` | Only the service account that claimed the attempt | Renews the `Lease` (201). A cancellation request returns 409 `invalid_transition`. |
| `POST /v1/internal/runs/{id}/commit` | Only the service account that claimed the attempt | Checks fencing, lease and state, completes the attempt and returns 201 with a `CommitReceipt`. |

Internal routes return 403 to regular users before validating the body, as `/v1/internal/policy/check` does. The contract marks `If-Match` as required on submit, heartbeat and commit, and `Idempotency-Key` as required on heartbeat. The implementation accepts their absence and validates them when present. Heartbeats are inherently idempotent, and user actions invisible to workers can change the run revision. Fencing and leases control these routes.

**States and transitions.** The ten contract states use the reference transition table in `contracts/src/protocols.mjs`. The `RunTransition` and `CommitAttempt` vectors in `contracts/fixtures/protocols.json` exercise the same pure functions as the service ([runs/test/unit/protocols.test.ts](runs/test/unit/protocols.test.ts)). **Retries keep the run in `running`** and create another attempt.

**Queue, lease and fencing.** The `runs` table is the queue. Workers claim `queued` rows with `FOR UPDATE SKIP LOCKED` in short transactions serialized by tenant. Each attempt receives a 30-second lease (`leaseSeconds`), renewable by heartbeat up to an absolute limit of `budget.timeoutSeconds` plus 10 seconds.

- The **fencing token** increments the last token issued for the run by one on every attempt. Tokens are never reused. Only the current attempt can renew its lease or commit.
- The per-tenant **reconciler** (`reconcile`) expires attempts with lapsed leases and creates new attempts with higher fencing tokens. The previous attempt receives `fence_stale` or `lease_expired` on any call.
- Reaching the absolute deadline times out the run without a retry. Deterministic failures such as function errors, OOM, CPU limit violations and excessive output end the run as `failed`. Infrastructure failures start another attempt up to `maxAttempts` (3).
- A cancellation moves a queued run or a retry without a worker directly to `canceled`. With a worker, the run moves to `cancel_requested` and the dispatcher confirms cancellation. The reconciler confirms it if the worker disappears. A commit in progress or a finished run returns 409.

**Admission and quotas.** Admission runs in a transaction serialized by tenant.

- A full pool queue (`max_queued_runs`) or a tenant at `tenantMaxPendingRuns` returns 429 `quota_exceeded` without creating a run or receipt. A budget above the lower of the configured and pool limits returns 429. A budget below the minimum returns 400. An outbound host or table inputs on an engine that declares no support for them returns 422.
- A definition declaring a secret requires an existing, unrevoked secret and a vault with **the installation key** to decrypt it. Failure returns 422 immediately, avoiding three later attempts ending in 503. Two SecretRefs with the same ID are rejected because the worker maps each ID to one value.
- The whole job, including source, parameters and worst-case JSON escaping of secrets, must fit the worker's input limit (`maxJobBytes`, 1 MiB, matching the adapter). Oversized jobs fail before any run or container is created. Parameters that push the job over the limit return 429. An oversized definition returns 422.
- During execution, the pool's `max_concurrent_runs`, `tenantMaxActiveRuns` and host parallelism limit claims. The `tenant_weighted` policy allows one claim per tenant per round.

**Server-built ExecutionSpec.** The client submits only references, parameters and a budget. The contract omits images, commands, mounts and flags. The server resolves the principal from the token and membership, determines the policy version, published code digest, runtime digest and retention, and checks the secrets the definition declares against the `use` rule. Execution uses the adapter's allowlist of images and flags ([adapters/engines/python-sandbox](../adapters/engines/python-sandbox/README.md)).

Definitions and runtimes are immutable published artifacts (`fundacao.artifacts`, `ArtifactManifest`). For artifacts with a body, a CHECK constraint requires the manifest digest to equal the SHA-256 of that body. This step does not verify manifest signatures. Publication handles the association with `fundacao.assets` and `versions` (DAT-32).

**System role.** The reconciler and dispatcher must discover work across tenants (ADR-20, decision 7). The migration creates `datacube_system` without LOGIN until bootstrap calls `enableSystemLogin`. An explicit policy restricted to this role allows only `SELECT` on scheduling columns of `runs` and `run_attempts`. It excludes the spec, Principal and receipt. All writes then run in the discovered tenant's transaction using the application role and RLS.

**Commit extension point.** DAT-36 implements `CommitPublisher.publish` inside the commit transaction after fencing, lease and state validation and before the run becomes `succeeded`. Snapshot publication, the receipt and lineage all occur here. An exception rolls back the commit. See “Publishing a snapshot from a run” below.

The default publisher (`noPublication`) accepts only runs with no outputs and a commit without publication, where `dataset` names the run itself and `expectedSnapshotId` is null. Requesting an actual dataset snapshot returns 422. With `createSnapshotCommitPublisher`, the receipt's `lineageEventId` names the lineage entry written by the catalog. With `noPublication` it names the `run.committed` outbox event. The database requires a receipt exactly when a run is `succeeded`.

**Secrets (`@datacube/secrets`).** The vault encrypts a local SecretRef (`provider = local`) with AES-256-GCM and the installation key. Additional authenticated data binds the tenant, workspace and reference. The value never appears in plaintext in the database, audit trail or logs. Each revision is immutable. Rotation creates a new revision and revocation sets `revoked_at`.

A **capability** (`dccap1.…`) uses an HMAC bound to the run, attempt, fencing token and tenant. Its short lifetime cannot exceed the lease. Every resolution checks the current attempt and deadline in the database and verifies that the SecretRef appears in the run's `ExecutionSpec.secrets`. The service denies a SecretRef for a different run, a superseded or canceled attempt, an expired or tampered token, a revoked revision or a vault without a key. The audit record includes `granted: false` and omits both value and token.

Keep the following installation secrets out of SQL.

| Variable | Purpose |
|---|---|
| `DATACUBE_SECRET_KEY` | At least 32 bytes encoded in base64. HKDF derives the encryption and capability-signing keys. Without this secret, the vault stays closed and definitions declaring secrets are rejected. |
| `DATACUBE_SECRET_KEY_PREVIOUS` | Optional comma-separated list of old keys used only for decryption after rotation. |

**Tests.** In the `runs`, `secrets` and `api` packages, `npm run test:unit` covers protocol vectors, budgets, specs, encryption and capabilities. `npm run test:db` covers admission, 429 responses, idempotency, queueing, heartbeats, worker termination, reconciliation, retries, cancellation, commit, the extension point, secrets, API routes and RLS. The dispatcher, Docker proxy and isolation tests live under `workers/` (see [workers/README.md](../workers/README.md)). **Run resource-intensive Docker tests only on a disposable machine. Keep them off the development computer.**

| F1 acceptance criterion | Evidence |
|---|---|
| F1-SEC-05 (short-lived secret only for the approved run, resource and revision, denial for another run and fail-closed behavior without a broker) | [secrets/test/pg/secrets.test.ts](secrets/test/pg/secrets.test.ts) |
| F1-SEC-06 (network, files, processes, resources, worker termination and attempt renewal, stale commit rejection, responsive API and second tenant, no partial artifact) | [runs/test/pg](runs/test/pg), [api/test/pg/runs.test.ts](api/test/pg/runs.test.ts), [workers/dispatcher/test/docker](../workers/dispatcher/test/docker) |

**Open items from the independent P3 review**

- The system role still reads scheduling columns beyond the strict minimum, including `workspace_id`, `run_id`, `queued_at` and `expires_at`.
- Socket permissions of `0600` offer limited protection when the dispatcher and an attacker share a UID.
- A container orphaned by a crash is cleaned up only when the dispatcher restarts. It has no maximum lifetime.
- The secret's `use` policy applies at admission. Resolution relies on the attempt capability and the spec's list of secrets. Since DAT-36, table inputs (`inputs`) undergo read-policy checks at admission and on each page.
- Fencing and lease denials on internal routes leave no audit record.
- Execution relies on the application process clock. The API and dispatcher must stay synchronized. Using one database clock is a future improvement.

**Limitations.** Compact mode is a lab environment (see [workers/README.md](../workers/README.md)). Standard containers alone cannot certify isolation for hostile multi-user hosting. Scheduling (`fundacao.schedules`), enforcement of `maxCalls`, artifact signature verification, and retention and purging of old runs (A07) fall outside this task. DAT-36 covers snapshot publication, table receipts and lineage. The reconciler shares the dispatcher's process (`workers/dispatcher`). Cross-tenant discovery uses the system role to read the scheduling data for all tenants.

## Publishing a snapshot from a run (DAT-36, A06)

The run commit (`CommitPublisher`, DAT-34) publishes snapshots through [runs/src/publication.ts](runs/src/publication.ts). See [workers/README.md](../workers/README.md) for worker and dispatcher details.

**Scope at admission.** A published definition can declare `"outputs": [{"dataset": "<id>", "schema": LogicalSchema}]`. F1 allows one output because the commit route accepts one `SnapshotCommit`. Admission requires the engine to declare `read`, `append` and `snapshot_cas`, and policy must grant `read` on every input and `write` on every output. The dataset must exist, and no output can also be an input. The server stores the result in `ExecutionSpec.outputs` with the current snapshot as `expectedSnapshot`. Only the spec determines the commit scope.

**Inside the commit transaction**, after verifying fencing, lease and state, the service performs these steps.

1. Check scope. The dataset must appear in `outputs`, must be absent from inputs and must have the base recorded in the spec.
2. Verify the attempt's staging manifest from preparation, including declared schema, snapshot, descriptor digest and files. Only `<declared-dataset>.parquet` files are allowed. Recheck sizes and SHA-256 hashes.
3. Call `catalog.commitSnapshot` with the spec's Principal. Check the current `write` policy, perform logical CAS, record the version, **receipt**, **lineage** (spec inputs, run, attempt and output) and audit entry, then perform physical CAS in Polaris.
4. Add `dataset.snapshot_committed` to the outbox.
5. Mark the run `succeeded` with its `CommitReceipt`.

Any failure rolls back the transaction.

**Physical publication and database COMMIT.** Physical CAS is the last publication step before COMMIT. The physical publisher is idempotent.

| Failure point | Outcome |
|---|---|
| Before physical CAS | Nothing has been published. If the first response rejects the content, the run fails with the specific cause and the dispatcher deletes staging. |
| Physical CAS without a response | The transaction rolls back. The pointer either stayed in place or is read again during a retry with the same key. |
| Process killed **after CAS and before COMMIT** | The database rolls back, leaving the physical pointer one snapshot ahead. Before retrying, expiring or canceling the attempt, the reconciler calls `recover` using a SAVEPOINT. It finds the logical receipt or the run's snapshot in the physical summary, verifies the run, attempt and fencing token, replays the same commit with the publisher simply confirming the pointer, and completes the run. There is one snapshot and no new attempt. |
| Successful COMMIT with a lost response | A retry using the same key (`commit-<attempt>`) returns the same receipt. |
| Final rejection after CAS (revoked write policy or changed base) or abandoned attempt (expired lease, limit reached or cancellation) | **The orphan is never adopted**, which would bypass revocation. `abandon` restores `main` to the orphan's parent by CAS using `assert-ref-snapshot-id` set to the orphan, `set-snapshot-ref` or `remove-snapshot-ref`, and `remove-snapshots`. It records `run.commit_reverted` before deleting staging and attempt files. The next run can publish. The failed run reports `policy_revoked` or `snapshot_conflict` instead of a generic function error. A requested cancellation takes precedence. |
| Reverse CAS fails because `main` has moved, the physical catalog is unavailable, the snapshot belongs to another attempt or the manifest is missing | Recovery defers the decision. It neither abandons nor adopts the snapshot and starts no attempt on an advanced pointer. **Deferral is bounded** by `recoverDeferSeconds`, one hour after the lease ends. At expiry, the run fails with `dependency_unavailable` and reason `expired` (`unverified`). The audit trail records `run.commit_recover_abandoned`. Deferral audit entries occur at most once per `recoverAuditSeconds` (15 minutes). |
| Ambiguous dispatcher commit (the first commit may have applied CAS and a second attempt was refused) | The dispatcher leaves the run open and retains the staging data and manifest for the reconciler to recover or revert. |

| Table | New content |
|---|---|
| `dados.datasets`, `dados.lineage` | The run commit writes versions, receipts and lineage through the catalog to these existing DAT-32 tables. |
| `fundacao.outbox` | The `dataset.snapshot_committed` event. The receipt's `lineageEventId` now identifies the lineage record. |

These changes add no tables or routes. The additions are `CatalogService.datasetHead` and `receiptOfRun` (trusted code only, without policy checks), `StorageGateway.listStaged`, `commitPortsOf` (connects the catalog and storage to `runs` interfaces) and `RunsServiceOptions.outputs`. The API constructs the snapshot publisher when storage and catalog are available. Otherwise the service keeps the no-publication commit path and rejects definitions with outputs (422).

**Tests.** `npm run test:db` in `runs` exercises [publication.test.ts](runs/test/pg/publication.test.ts) for admission, scope, staging, clean rollback and recovery. [workers/dispatcher/test/pg/tabelas.test.ts](../workers/dispatcher/test/pg/tabelas.test.ts) runs local end-to-end tests using in-process S3 and Polaris test doubles. [workers/dispatcher/test/integration/tabelas.test.ts](../workers/dispatcher/test/integration/tabelas.test.ts) exercises the same scenarios with real Polaris, SeaweedFS, `worker.py` and PyArrow in `armazenamento.yml`. That job has the storage stack and Python image. Container isolation tests remain in `execucao.yml`.

| F1 acceptance criterion | Evidence |
|---|---|
| F1-SEC-06 rejects out-of-scope output even with consistent grants and receipt, an input reused as output and a stale commit. No partial artifact remains. | [runs/test/pg/publication.test.ts](runs/test/pg/publication.test.ts), scenarios 4 and 7 in [cenarios.ts](../workers/dispatcher/test/support/cenarios.ts) |
| After an orphaned physical snapshot caused by a post-CAS crash and policy revocation or cancellation, `main` returns to the parent, the dataset remains writable and the run reports the specific failure. | Scenarios 9, 10 and 11 (local and CI), [revert.test.ts](storage/test/unit/revert.test.ts) and [publication.test.ts](runs/test/pg/publication.test.ts) |
| A Parquet decompression bomb or an oversized snapshot cannot exhaust the adapter's memory. | [test_sandbox_parquet.py](../adapters/engines/iceberg-publisher/tests/test_sandbox_parquet.py) and [test_stage.py](../adapters/engines/iceberg-publisher/tests/test_stage.py) (`adaptador` job in `armazenamento.yml`) |
| Killing a worker before commit publishes nothing. Killing it after physical commit but before database COMMIT produces one snapshot. | Scenarios 3 and 6 (local and CI) |
| A lost response resolves to the receipt. Lineage links the input, run and output. | Scenarios 5 and 1 (local and CI) |
| F1-SEC-03 revocation during a read stops pagination. | Scenario 2 (local and CI) and [storage/test](storage/test) |

**Delegation at commit time.** The catalog authorizes the commit using the `Principal` stored in `ExecutionSpec` and the write policy **in effect at commit time**. If a service submitted the run on a person's behalf, admission used the intersection of both permissions. At commit, the person's permission applies. Revoking write permission before commit denies the commit and reverts any orphan if physical CAS already succeeded. Reconstructing delegation would require storing the service token in the spec, which the platform avoids.

**F1 limits**

- A run can have one output dataset and up to eight distinct input datasets. The input must fit in the worker's 1 MiB job. Output must fit in `budget.outputBytes`. Large-volume reads and `add_files` remain future work.
- The Iceberg adapter runs in the dispatcher with **memory limits**. Before reading user Parquet data, it inspects the footer for limits of 500,000 rows, 256 columns, 1,024 row groups and 64 MiB uncompressed. It then reads in batches while tracking row counts. The `scan` operation also reads in batches and stops at 20,000 rows or 2 MiB of NDJSON. The Python process enforces its own `RLIMIT_DATA` limit (3 GiB by default, configurable through `DATACUBE_ADAPTER_MEMORY_BYTES`). The compact distribution overrides that default. Exceeding any limit yields `too_large` (code 7) and a deterministic `quota_exceeded` run failure without infrastructure retries.
- The adapter's `scan` materializes the input for paginated reading. Result objects expire after one hour. **No cleanup job currently removes expired results or staging data for completed attempts.** They remain in storage pending retention work.
- The service rejects a declared schema incompatible with the dataset only during preparation (Iceberg `stage` fails) and commit. Admission does not check compatibility.
- The physical receipt depends on `datacube.fencing-token` in the snapshot summary. `PolarisSnapshotPublisher` writes the key, and `commitPortsOf` reads it during recovery.
- The dispatcher requires the same `DATACUBE_POLICY_KEY` as the API because it derives the version for the commit policy decision from that key. The dispatcher does not require `DATACUBE_CURSOR_KEY`.

## Backup and restore (DAT-35, A07)

The five-step operator guide is in [distribution/README.md](../distribution/README.md). This section describes the code contracts. A backup requires a pause in writes. The API cannot stop itself, so the CLI (`datacube backup`, `restore`, `ledger-export`) and a container utility perform backup and restore. The API has **read-only** access to the records.

| Component | Location | Guarantees |
|---|---|---|
| `operacao.backups`, `operacao.restore_plans` | `db/migrations/operacao/0001_backup.sql` | FORCE RLS per tenant. The application has read-only access. The database rejects a manifest that fails to declare keys stored separately or a plan that opens traffic before ledger replay and reconciliation reporting. |
| `GET /v1/backups/{id}`, `GET /v1/restore-plans/{id}` | `api/src/modules/backups.ts` | Requires membership in `admin` **and** a matching policy rule (`backup` or `restore-plan`, `read`, purpose `backup-read`). The default is deny. The audit trail records both non-admin denials and policy decisions. A different tenant and a missing ID both return 404. The manifest digest is the `ETag`. |
| Manifest | `backup/src/manifest.ts` | Includes a hash for each file, the ledger checkpoint and hash at backup time, a summary of logical snapshots and an explicit statement that keys are **stored separately** (`keys.storedSeparately`). It maps to the v1 `Backup` contract. |
| Exported ledger | `backup/src/ledger.ts` | `ledger.ndjson` is **append-only**, with one deletion per line. `ledger.meta.json` records the export date. A compatible ledger exists, is at least as current as the backup and begins with the same rows the backup saw. A missing, outdated or divergent ledger keeps the restore closed. Only a ledger just exported by the CLI from the source installation qualifies as **fresh** (`ledgerMode: fresh`). A `stale` copy from a volume or file, or an offline source, blocks the restore with `deletionLedger/expired` and the date until `acceptLedgerFrom` repeats that date. The receipt versions the ledger by **hash** (`sha256:...`) independently of the global checkpoint. |
| Traffic gate | `backup/src/gate.ts`, `api/src/app.ts` | Only the restored installation retains a gate file, specified by `DATACUBE_RESTORE_GATE_FILE` or detected at `/var/lib/datacube/restore/gate.json` on the volume. Until the gate opens, every route except `/healthz` returns **503 with a Problem** explaining why in `details[].field/reason` (such as `keys`, `deletionLedger` or `reconciliation`). A missing or inconsistent required file closes the gate. |
| Final restore step | `backup/src/finish.ts` | Checks the restored PostgreSQL database against the manifest, verifies the ledger and replays tombstones, search, results and outbox updates idempotently in one transaction. It reconciles logical state with Polaris and SeaweedFS, deleting tables and files for deleted datasets. Blocking discrepancies keep the gate closed. Only successful completion records a `verified` plan and opens the gate. |

**Reconciliation.** Each live dataset's logical snapshot, the highest version in `dados.datasets`, must exist in Polaris. A missing table or snapshot blocks the restore. The report identifies the dataset and the cause.

A physical pointer can get ahead when Polaris accepts a commit that the database never records. Subsequent commits would fail with `base_changed` because the publisher requires the physical pointer as its base. Reconciliation can **repair** this state if the pointer is exactly one snapshot ahead and the snapshot summary contains `run-id` and `attempt-id`. It calls `storage`'s `revertAttemptSnapshot`, reusing the DAT-36 CAS logic to restore `main` to the logical snapshot. It records the reverted commit in `reverted[]`, adds a report warning and writes an audit entry for each dataset (`operacao.restore.revert-snapshot`). Attempt files remain in storage until attempt cleanup.

Multiple snapshots ahead, missing identification, a refused revert because `main` has already moved, or a physical catalog that omits the snapshot chain remain **blocking** conditions. The report explains each reason. A directory with no logical owner triggers a warning and is never deleted. Reconciliation removes a deleted dataset from physical storage using Polaris `DropTable` without purge and S3 `DeletePrefix`. The `RestorePlan` references `reconciliation-report.json`.

**Tests.** Unit tests in `backup/test/unit` cover the manifest, ledger, gate and reconciliation. Database tests in `backup/test/pg` cover replay and finalization with real PostgreSQL. `api/test/pg/backups.test.ts` exercises routes, admin permissions, tenant isolation and the gate. The `backup.yml` job runs the phased test against a real installation in `backup/test/integration/prova.ts`.
