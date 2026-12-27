# Concept registry — F0

The concept registry defines the eight groups and the rules for converging on a single owner for each concept (ADR-17/18). The registry made these rules enforceable without changing the interface or its state. DAT-17 introduced [OpenAPI v1](v1/openapi.json), [JSON Schema v1](v1/datacube.schema.json), the [generated dictionary](../docs/contratos/dicionario-v1.md), and the [normative semantics](../docs/contratos/semantics.md). This initial phase specified contracts before implementing any backend APIs.

`concepts.yaml` covers all 31 inventory items and identifies three supporting concepts for workspace assets and folders, the local envelope, and distribution.

- `group` identifies the sole owner. `api` points to the existing service through which consumers access the concept.
- `storage` lists the actual keys in use, including `dx.*` collections inside `databricks.local.v1` and external keys prefixed with `localStorage:`. Multiple legacy keys for one concept represent technical debt. They do not authorize additional sources of truth.
- `alias_of` expresses an alternate view of a concept that shares the same storage.
- `screens` and `routes` form a bidirectional matrix covering 45 dedicated routes and the SQL Warehouses tab.

`known-duplicates.yaml` records existing exceptions. `duplicate-limits.json` sets the limit for each one. Each entry identifies an owner, task DAT-17, the locations that provide evidence, and any exact exceptions needed for adapter operations. The guard never exempts entire files. A fingerprint and occurrence count constrain each exception, and the corresponding code must exist in the baseline commit. The registry rejects unrecorded debt, repeated or expanded exceptions, and exceptions for code that no longer exists. After the first merge, the guard also compares against the previous version to prevent reintroducing resolved debt.

## Commands

Run these commands from `frontend/`.

```sh
npm run check
node scripts/check-concepts.mjs --json
node scripts/check-concepts.mjs --warn
node scripts/check-concepts.mjs --base origin/main
```

`check` verifies syntax before running the guard and fails on errors. Use `--warn` for adoption diagnostics without changing CI. `--json` also returns the route and concept inventory for phase gates. `--base` requires the specified ref to exist. CI fetches Git history to verify the baseline. If a clone lacks the baseline commit, fetch the required history before running the guard.

When resolving debt, remove only the locations and exceptions you have addressed. Remove the entire entry once the duplication is gone. Do not generate a replacement list from errors or change fingerprints to accept new code. Propose and review new concepts, storage locations, and ownership changes as described in the technical atlas.

## Analysis limits

The guard recognizes static patterns in the current adapter, literal or constant keys, `store.update` and `mutate` callbacks, reads through `store.get`, `D`, or `M`, direct aliases, and literal model lists with `id` and `name`. The unit of storage is a root key or a `dx` collection. The guard does not track individual fields within records.

Flow analysis excludes indirect helpers, reflection, generated code, and expressions inside templates. Data validation, authorization, and independent review are still required. New APIs and storage must follow patterns that the guard can verify, or extend the guard with examples demonstrating both acceptance and rejection.

The initial registry work left data in the local adapter. Later domain tasks handled the functional consolidation of concepts.

## Executable contracts (DAT-17)

`concepts.yaml` remains the authority for ownership. At DAT-17 it included 34 legacy concepts in `concepts`, 30 additions from the atlas in `v1_concepts`, `schema_ownership`, and 11 `unifications`. The `storage` field records actual legacy storage. The `canonical_storage` field describes the proposed destination and makes no claim that migration is complete. Aliases share their owner's contract and destination. The YAML generates both the 46-route matrix and the dictionary.

Run these commands from the repository root.

```sh
npm ci --prefix contracts --ignore-scripts --no-audit --no-fund
npm run generate --prefix contracts
npm run check --prefix contracts
```

`generate` updates JSON Schema, OpenAPI, JSON fixtures, and the dictionary. `check` runs without writing files and requires identical artifacts. In DAT-17 it compiled 114 schemas and validated acceptance and rejection cases, protocol vectors, OpenAPI, and registry links. The `contratos.yml` CI workflow runs independently of the interface. The contracts package pins its own dependencies in its lockfile. This change left frontend packages untouched.

Edit schemas in `src/`, synthetic fixtures in `fixtures/examples.mjs` and `protocol-cases.mjs`, and ownership in the YAML. Validate external payloads against a specific reference such as `v1/datacube.schema.json#/$defs/Name`. The root document is a schema library that rejects payloads. Contracts do not accept arbitrary data envelopes. Consult the normative semantics for validation limits. Equality, authority, compare-and-swap (CAS), transactions, and delivery all require runtime implementations beyond these checks.

## Migration tables (DAT-29)

The `frontend` guard also reads `platform/db/migrations/<group>/*.sql`. Each `CREATE TABLE` must use the schema for its directory's group. A concept in that group must list the table as `canonical_storage` (`<group>.<table>`) in `concepts` or `v1_concepts`. Aliases do not count as owners.

The guard reads SQL in one pass without executing it. It handles line comments, nested block comments, string literals (including `E'...'`), and `$...$` bodies, which count as code. Unterminated strings, comments, and bodies cause a rejection. Migrations must avoid forms that the scanner cannot reliably analyze.

- Dynamic SQL with `EXECUTE` is prohibited. The guard allows `GRANT EXECUTE` and trigger clauses with `EXECUTE FUNCTION`.
- `SELECT ... INTO` is prohibited, including PL/pgSQL variable assignments. Use `:=` or `CREATE TABLE ... AS`.
- The guard also prohibits `FOREIGN TABLE`, `IMPORT FOREIGN SCHEMA`, `ALTER TABLE ... SET SCHEMA`, and `RENAME TO` on tables.

Tests live in `frontend/scripts/check-concepts.test.mjs`. Run `npm run test:guard`. The `idempotency` concept owns `fundacao.idempotency` and took over the `IdempotencyReceipt` contract from `version`.

## Identity, policy, and search (DAT-30)

DAT-30 registered two Foundation support concepts in `v1_concepts`. Both use the `Session` contract.

- `session-revocation` stores revoked tokens and sessions in `fundacao.revocations`.
- `bootstrap-token` stores only the hash of the one-time installation token in `fundacao.bootstrap_tokens`.

Search uses the existing `search` concept. Its derived index, `fundacao.search_index`, never decides access. Service accounts are rows in `fundacao.memberships` with `subject_kind = 'service'`. OpenAPI gained an optional `q` parameter on `GET /v1/search`. Omitting it lists the authorized set.

## Logical catalog (DAT-32)

DAT-32 added the Data group's `row-filter` support concept, stored in `dados.row_filters` with the new `RowFilter` contract. It defines a row filter as `column in/not_in values`. The policy carries only `rowFilterDigest`, the canonical digest of a registered `RowFilter`. If no registered definition matches the digest, the system denies the read.

OpenAPI added optional `order` and `filter` parameters to `GET /v1/results/{id}`. Omitting them preserves the natural order. The remaining catalog tables use existing owners.

| Concept | Storage |
| --- | --- |
| `workspace-asset` | `fundacao.assets` |
| `version` | `fundacao.versions` |
| `dataset` | `dados.datasets` |
| `lineage` | `dados.lineage` |
| `result` | `dados.results` |

## Execution (DAT-34)

DAT-34 left v1 contracts unchanged. It registered two Foundation support concepts with existing contracts. `run-attempt` uses `fundacao.run_attempts` and the `Attempt` contract. `secret` uses `fundacao.secrets` and `SecretRef`.

The existing `execution`, `execution-engine`, `compute`, and `artifact` concepts use `fundacao.runs`, `fundacao.engines`, `fundacao.compute_pools`, and `fundacao.artifacts` respectively. The `RunTransition` and `CommitAttempt` protocol vectors exercise functions in `platform/runs`.

## Backup and restore (DAT-35)

DAT-35 implemented the existing admin-only routes `GET /v1/backups/{id}` and `GET /v1/restore-plans/{id}` without changing the v1 contracts or OpenAPI. Create backups with `datacube backup`. Backups require a pause in writes, and the API cannot pause itself.

The Operations group gained the `operacao` schema. The existing `backup` concept uses `operacao.backups`. The `restore-plan` support concept registers `operacao.restore_plans` under the existing `RestorePlan` contract. Both tables enforce tenant-level row security with FORCE RLS. The application has read-only access. The database rejects a manifest that omits the separately stored keys. It also rejects a plan that restores traffic before the ledger has been reapplied and a reconciliation report is available.

## Workspace file history and comments (DAT-368)

The `workspace-file` concept continues to own content in `fundacao.file_versions`. The `GET /v1/files/{id}/versions` endpoint returns saved text revisions in reverse chronological order, including the revision number, date, and author. Pages contain 20 items by default and accept a `limit` from 1 to 100. Pass `nextBefore` as `before` to request the next page. A null value marks the end. Renaming or moving a file can leave gaps in saved revision numbers.

Use `GET /v1/files/{id}/versions/{revision}` to read a specific version. Both endpoints check current read access to the file. An inaccessible or trashed file or a missing revision returns 404. To restore text, save a new revision with `PUT /v1/files/{id}` and the current revision's `If-Match` value. If someone else has saved an edit in the meantime, the server rejects the write with 412.

Comments under `/v1/files/{id}/comment-threads` use the same thread operations as alerts, without presence tracking. Anyone with current read access can comment. To start a thread, send `Idempotency-Key`, `text`, and an `anchor` with `cellId` set to `primary` and `version` set to the current revision from `GET /v1/files/{id}`. After a rename or move, that revision may exceed the latest saved text revision. A stale revision returns 409. Reload the file before commenting again.

## Ontology (DAT-41)

DAT-41 extended v1 with the `ObjectTypeRequest` input contract, owned by `ontology-object`, and two new OpenAPI write routes.

- `POST /v1/object-types` creates a type and its `v1` version.
- `POST /v1/object-types/{id}/versions` creates a version and requires `If-Match` to equal the current version number.

Both return the existing `ObjectTypeVersion`. The server supplies `ref`, `source`, `expressionDigest`, `policyVersion`, and `watermark`.

Migration `ontologia/0001` added the `ontologia` schema for the Ontology group. The existing `ontology-object` concept uses `ontologia.objects`. The other tables represent separate support concepts in the same group, each with an existing contract. Neither projections nor type versions had previously had dedicated storage.

| Concept | Storage | Purpose |
| --- | --- | --- |
| `ontology-type-version` | `ontologia.object_type_versions` | Versions under the `ObjectTypeVersion` contract |
| `ontology-relation` | `ontologia.relations` | Relationships under `Relation` |
| `ontology-projection` | `ontologia.projection_runs` | The `projection` field of `ObjectTypeVersion`, including the watermark and the outbox event that triggered each projection |
| `ontology-projection-failure` | `ontologia.projection_failures` | The current failure for a type and the backoff before the next attempt |

The schema description for `ObjectTypeRequest` now documents how `relations` uses name matching. If a relation's `name` matches a source property, the relation is projected from the target key. Otherwise, it is linked manually. The description also specifies the read access required on the target type and what a new version must preserve. This documentation change left fields, types, and enums intact.

## SQL queries (DAT-39)

DAT-39 extended v1 with the `SavedQueryRequest` input contract, owned by `sql-query`, and two new OpenAPI write routes.

- `POST /v1/queries:save` creates a saved query and version `1`.
- `POST /v1/queries/{id}/versions` creates a new version with `If-Match` set to the current version number.

Both return the existing `SavedQuery`. The server controls `ref`, `revision`, `state`, and the executable artifact. The optional `version` parameter on `GET /v1/queries/{id}` defaults to the current version. The runtime now implements `POST /v1/queries` using the existing `QueryRequest` contract. It returns a `Run` with status 202. Read its result with `GET /v1/results/{runId}`.

`SavedQuery.parameters` is an `InputContract` whose `LogicalSchema` requires at least one column. To represent a query with no parameters, the server uses a nullable Boolean column named `sem_parametros` that is never bound. Send `SavedQueryRequest.parameters = null` to request this convention.

Migration `transformacao/0001` added the Transformation group's `transformacao` schema. The existing `sql-query` concept stores one immutable row per version in `transformacao.queries`. Migration `dados/0002` added support for results derived from multiple inputs to `dados.results`, which remains the storage for the `result` concept.

## Actions (DAT-42)

DAT-42 implemented the previously specified routes `GET /v1/action-definitions/{id}`, `POST/GET /v1/action-proposals`, `POST /v1/action-proposals/{id}/approval`, `GET /v1/approvals/{id}`, and `POST/GET /v1/action-invocations` (ADR-23) without changing v1 contracts or OpenAPI.

Migration `acoes/0001` created the tables already designated as `canonical_storage` for the four Actions concepts. The `action`, `action-proposal`, `approval`, and `action-invocation` concepts use `acoes.actions`, `acoes.proposals`, `acoes.approvals`, and `acoes.invocations` respectively. At this stage, `writeback` and `automation` had no tables or routes and remained closed in F2.

The four-eyes approval option appears in the list of invariants and therefore contributes to `invariantsDigest`. It has no dedicated field in `ActionDefinition`. Revoking approval is a service operation without a route. DAT-50 added `POST /v1/action-definitions` to register definitions.

## Model router (DAT-43)

DAT-43 introduced the following additive v1 changes in a separate commit.

1. **Requests and write routes.** The `provider`, `model-catalog`, and `model-routing` concepts own `ProviderRequest`, `ModelRequest`, `RoutingPolicyRequest`, and `RoutingRequest`. The new OpenAPI routes include `POST /v1/providers` and `/v1/providers/{id}/revisions` (revisions require `If-Match`), `POST /v1/models` and `/v1/models/{id}/versions`, `POST /v1/routing-policies` and `/v1/routing-policies/{id}/versions`, and `POST /v1/routing-decisions`. The last route lets administrators simulate a decision without invoking a model. Supply the provider key once in the `writeOnly` field `apiKey`. It goes directly into the secret store. The provider stores and returns only the `SecretRef`.
2. **Model pinning.** The optional `RoutingPolicy.rules.pinnedByMode` field pins a model by request type (`ask`, `explain`, or `act`). It is required in `fixed` mode. Code determines the remaining rule order, applying the policy, pinned model, context window, lowest cost, and finally list order.
3. **Usage.** `ModelInvocation.usage` accepts null token counts and costs and supports `costKind: not_measured`. Missing provider measurements remain unknown. This relaxed an output constraint before any server emitted that response.
4. **Provider identifiers.** `Model.providerModelId` accepts model names as written by the provider, including `vendor/model` and `model@date`, which the previous identifier pattern rejected.

The contract retains `automatic` mode, decision makers, and `decider`. While Jev, OpenAI Decisions, and automatic routing are disabled, requests using them return 422 with `capability_unsupported`.

## File ingestion (DAT-38)

DAT-38 introduced the CSV and Parquet file connector and upload receipt as an additive v1 change in a separate commit. It reused the `connector` concept in `dados.connectors` and the `import` concept in `dados.imports`, which now stores file uploads. The prototype import path was dropped. `ImportPlan` and `ImportRun` remain in the contract without runtime implementations.

### Requests and responses

`ConnectorRequest`, `FileConnectorParams`, and `FileColumnRule` define the delimiter, decimal and thousands separators, date format, and encoding. Per-column settings identify the header name, sensitivity, and domain. Other additions include `ConnectorPage`, `IngestionReceipt`, `IngestionPage`, and `DriftDecisionRequest`. A receipt reports state, counts, quarantined records with a redacted sample, drift, runs, snapshot, and lineage.

### Routes

- `POST /v1/connectors` and `GET /v1/connectors` create and list connectors.
- `POST /v1/ingestions` accepts file bytes as `application/octet-stream` with the connector and filename in the query string. It returns 202 with the receipt URL in `Location`.
- `GET /v1/ingestions` and `GET /v1/ingestions/{id}` list and retrieve receipts.
- `POST /v1/ingestions/{id}/drift-decision` records a drift decision.

### Compatibility

`ConnectorSpec` gained optional `name`, `dataset`, and `file` fields. The `secret` field accepts `null` because the file connector needs no credentials. Existing readers of `secret` must handle null values. No server previously emitted this receipt. The schema permits a null `secret` only for the `file` adapter. The receipt reason `saida_grande_demais` means that the converted Parquet file exceeds the run's output size limit.
