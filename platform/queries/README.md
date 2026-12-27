# @datacube/queries (DAT-39, minimal A12)

The Transformation group owns versioned saved SQL queries, execution as `duckdb` engine runs and result publication at commit. Source code lives in `src/`, the migration in [`db/migrations/transformacao`](../db/migrations/transformacao/0001_consultas.sql) and routes in [`api/src/modules/queries.ts`](../api/src/modules/queries.ts). ADR-22 documents the engine decision. See [adapters/engines/duckdb](../../adapters/engines/duckdb/README.md) for the adapter.

```sh
cd platform
npm run typecheck --workspace @datacube/queries
npm run test:unit --workspace @datacube/queries    # Compact result expansion
npm run test:db --workspace @datacube/queries      # Requires DATACUBE_TEST_PG_ADMIN_URL (see ../README.md)
```

## Routes (additive v1 contract change)

| Route | Behavior |
|---|---|
| `POST /v1/queries:save` (`SavedQueryRequest`, `Idempotency-Key`) | Creates version `1` of a query. Returns 201 with the revision as `ETag` and a `Location` header. |
| `POST /v1/queries/{id}/versions` (`Idempotency-Key`, `If-Match` set to the current version) | Creates the next version. The prior version remains immutable and readable. |
| `GET /v1/queries/{id}[?version=N]` | Returns the current or requested version with its revision as `ETag`. |
| `POST /v1/queries` (`QueryRequest`, `Idempotency-Key`) | Creates a run (202, `Location` = `/v1/runs/{id}`). It starts as `queued` for computation or `succeeded` on an authorized cache hit. Retrieve the result with **`GET /v1/results/{runId}`**. |

## Model

- **`transformacao.queries`** (concept `sql-query`, contract `SavedQuery`) stores one immutable row per version, containing SQL text, dialect, parameter contract, declared datasets, `published` state, artifact digest and author. The application has only INSERT and SELECT privileges. The contract includes `draft` and `retired` states without routes.
- **Executable artifact.** Saving publishes the body (`language: sql`, text, dataset IDs and parameter contract) as a `query` artifact through Foundation's `registerArtifact`. The manifest digest equals the body digest. The run references this artifact and the dispatcher reads it. User queries are unsigned. The signature chain is separate work. Required manifest fields carry the body digest.
- **Result.** The commit publisher ([`createQueryResultPublisher`](src/publisher.ts)) checks the engine attachment's structure and contract types and compares its digest to `validatedOutputDigest`. It stores the attachment in `dados.results` through Catalog (`storeDerivedResult`) in the same transaction that marks the run `succeeded`. The result ID equals the run ID.

## Security (SEC-02)

- **Saving** requires read access to every declared dataset. Inaccessible and missing targets both return 404. The caller also needs `create` or `write` on `query` as applicable. Reading a query requires `read`. Both denied and missing queries return 404.
- **Personal queries.** A person acting without delegation who can write to their own Home folder can also save without a `create` rule on `query`. The query goes to Drafts under Home. Its creator receives an `owner-query-*` rule for reading, editing and execution, as with a new notebook. The same applies to internal Catalog samples. Service accounts and delegated requests still require the type rule.
- **USE CATALOG and USE SCHEMA.** In Datacube Catalog, reading a table by name requires SELECT plus USE CATALOG on the catalog and USE SCHEMA on the schema or catalog. With SELECT but missing a usage privilege, save and run return 403 with a message such as `[INSUFFICIENT_PERMISSIONS] ... does not have USE SCHEMA on Schema 'c.s'`. Each run checks again, so revoking access affects saved queries too. See [catalog/src/namespace-use.ts](../catalog/src/namespace-use.ts) for rules and exceptions.
- **Execution** goes through [platform/runs](../runs) admission. It requires `execute` on the query, `read` on every input, **all inputs among the declared datasets**, parameters matching the contract exactly and a memory budget of at least 256 MiB. The server constructs the `ExecutionSpec`, including image, command, Principal and policy.
- **The engine sees only data the caller can read.** The dispatcher reads inputs page by page, rechecking the spec Principal's policy on each page. It removes restricted columns and rows before feeding the worker. Restricted data cannot participate in filters, sorting, joins or counts. Raw DuckDB error messages never leave the engine.
- **Result access** is restricted to the requester while every input still permits at least the access recorded at commit, including columns and row filters. A later policy publication (changing the rule count changes the version) or reduced access returns 403 `policy_revoked` and requires a new run. A policy change between admission and commit prevents storing the result and fails the run with `policy_revoked`.

## Limits and outstanding work

### Authorized cache (DAT-92)

`use_cached_result` defaults to true. Set it to false to force computation. A hit creates a new private run and result with no attempt or receipt. Replaying the same key keeps the run and revalidates access. Run, ResultPage and Query History expose `from_result_cache` and `cache_origin_statement_id`. A miss references the run itself.

The cache key includes snapshots, policy, effective identity, memberships, parameters, runtime and budget. ABAC masking and filtering, volatile SQL, sampling and unknown functions conservatively bypass the cache. TTL is capped at 24 hours and cannot outlive the original result (usually one hour). Each workspace index holds up to 1,000 entries and 100 MiB.

### Authorization and auditing

- **Audit gap.** If a policy changes between admission and commit, the commit transaction raises 403 `policy_revoked` and rolls back the denial audit row. The run reports the correct reason and leaves no result, but the denial at commit time is missing from the audit trail. Fixing this requires the dispatcher to record the denial outside the commit transaction after rejection.
- **Delegation.** The spec's Principal carries the delegated service in `delegatedSubjectId`. Each input read transaction and commit resolves its membership again and applies the intersection of permissions. Public routes (`sessionRequirement`) currently reject delegated tokens. Delegation uses internal service submission.

### Parameters and SQL

- Queries without parameters use the `sem_parametros` contract because `InputContract` requires a column. The v1 contract cannot represent zero parameters. A future F3 change could allow an empty schema in `SavedQuery.parameters`.
- SQL failures omit raw text because DuckDB messages may contain data. The run fails with `invalid_schema` (422). An editor needs structured errors with position and class but no values.
- Only the engine validates SQL text at execution time. The API has no DuckDB engine. Invalid SQL produces a `failed` run.

### Input size (DAT-334)

Queries read each entire table even with `LIMIT` or `WHERE`. The limits are 500,000 rows per table and 64 MiB combined (`TABLE_MAX_ROWS` and `TABLE_MAX_BYTES` in `workers/dispatcher/src/inputs.ts`). Larger inputs fail with `quota_exceeded` on `run.inputs` and the UI displays the limit.

Iceberg `scan` streams table values into 4 MiB chunks. `PageReader` applies policy on each page. Filtered bytes stay in off-heap buffers and follow the job JSON into the worker. Chunks are removed after reading. The dispatcher permits one `scan` at a time and up to 64 MiB of tables in flight. Subsequent queries wait.

Measurements used a 384 MiB dispatcher with a 96 MiB heap, one CPU and a 256 MiB worker. A ten-column collection took 8 seconds for 100,000 rows, 21 seconds for 300,000 and 30 seconds for 450,000. Two concurrent queries peaked at 275 MiB. Since DAT-336, Python engines for notebooks and pipelines and the Clean Room use the same path and limits.

### CREATE TABLE AS SELECT and INSERT

The editor supports SELECT. The DuckDB worker rejects CTAS and INSERT with `unsupported_statement` and an English message directing users to Jobs & Pipelines → Create → ETL pipeline. Each SQL file there produces a table ([platform/pipelines](../pipelines)). Worker messages shown in the UI must use English under the i18n guard.

Governed writes from the editor would require the following changes.

1. An API contract for a write statement with target, operation (`create` or `append`) and schema. A query `RunRequest` currently produces only a result.
2. Output schema inference before execution (pipelines require declared columns) or acceptance of a schema returned by the engine using the catalog's types.
3. Admission checks for `create` on the schema or `write`/`replace_snapshot` on the table. Create the asset and name (`createAsset`, `registerTable` and owner read policy) before submitting the run.
4. DuckDB engine support for declaring and writing table outputs, including snapshot commit and run lineage. Its adapter currently declares only `read`. Only Python engines implement `append` and `replace_snapshot`.
5. Equivalent behavior in python-data.

### Remaining constraints

- The default result budget (`outputBytes` of 1 MiB) fits tens of thousands of cells. Catalog caps rows at 100,000. Large results, keyset cursors and downloads remain F3 work.
- Saved queries have no search integration or deletion route in this scope. `DeletionRequest` lacks the `query` type. Backups already include the table through `pg_dump`. Version retirement (`retired`) and drafts (`draft`) have no routes.
- Installation registers `runtime/duckdb@1` and its engine pool. Tests use `seedDuckdbEngine`. The original compact installation predated dispatcher startup support (DAT-53).
