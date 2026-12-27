# Pipelines (DAT-40, A08)

Pipelines persist the coordination of F1 runs with manual triggering and advancement. Each pipeline has a mutable draft protected by If-Match, immutable published versions, a validated DAG and durable recovery through receipts. Every step uses the same admission process as POST /v1/runs. The module adds no executor and stores no credentials to bypass authorization.

## API

1. Create a pipeline asset through Catalog (`POST /v1/assets`). Output datasets, published artifacts and the runtime must already exist.
2. `POST /v1/pipelines` with `{pipelineId, runtime, steps}` and Idempotency-Key creates v1. Python steps use kind notebook. Inputs pin SnapshotRefs. Bindings `[{fromStep, dataset}]` resolve only the receipt of a predecessor declared in dependsOn. Per-step runtimes are optional.
3. `POST /v1/pipelines/{id}/versions/{version}` edits the draft. `/publish` publishes it with an empty body or `{}`. Both require If-Match and Idempotency-Key. `POST /v1/pipelines/{id}/versions` creates the next version using the highest version's ETag. Published versions reject edits even at the database level.
4. `POST /v1/pipelines/{id}/executions` with `{version, parameters, budget}`, the published version's ETag and an idempotency key schedules the first run. Budget applies per step. The 202 response points to `/v1/pipelines/executions/{id}` for monitoring.
5. Check runs at `/v1/runs/{id}`. `POST /v1/pipelines/executions/{id}/advance` with `{retryFailed:false}`, ETag and a new key reconciles receipts and schedules at most one step. After failure, `{retryFailed:true}` resubmits only the failed step. Confirmed steps never republish. The client continues advancing until succeeded. GET never advances the DAG.
6. `GET /v1/pipelines` and `GET /v1/pipelines/{id}/runs` use a flat `{items, nextCursor}`, a limit of 1–100 (default 20) and an optional opaque cursor. The first lists the latest version of each authorized pipeline. The second lists the subject's own invocations and their F1 run bindings. The cursor binds the logical session, route, limit and current policy.

Operations require an authorized Catalog asset, read access and the applicable write, publish or execute permission. F1 rechecks inputs, artifact, runtime, outputs and budget. Only the original authorized subject can read or advance an invocation. Both tables enforce FORCE RLS and appear in concepts.yaml. Search and deletion use the asset. Version, invocation and history reads honor the ledger even after restore.

The invocation stores parameters and step bindings. The owning APIs still supply logs, attempts and lineage. Limits are 100 steps per version and 1,000 submissions per invocation. The runtime rejects visual and connector steps.

## Materialization and limits

The [contract addendum](../../docs/contratos/ADITIVO-DAT-40-pipelines.md) defines MODEL as explicit full replacement by snapshot, with a mandatory unique key, a typed digest independent of physical metadata and quality checks before publication. PrepareMaterialization and publishMaterialization prepare and guard the publication interface. Block and quarantine skip publication. Warn allows publication with a report containing no data.

## ETL pipelines with declarative SQL

At `/v1/declarative-pipelines` (Jobs & Pipelines → Create → ETL pipeline), each SQL file contains a SELECT that produces a table named after the file in the pipeline's catalog and schema. The coordinator runs in the dispatcher. Each file executes as a fixed Python function (`src/declarative-sql.py`) in the python-sandbox engine with in-memory SQLite. It writes output using `replace_snapshot`.

- **Table names.** A file can use the short input alias (`fes_acervo`), a two-part name (`default.fes_acervo` in the pipeline's catalog) or a three-part name (`workspace.default.fes_acervo`). The saved text remains unchanged. At execution, `src/declarative-sql-check.ts` substitutes each qualified name with its alias. At save and startup, each qualified name must match a declared input verified as the same dataset in Catalog, or another pipeline file listed in `dependsOn`.
- **Save-time checks.** Node SQLite (`node:sqlite`) prepares SQL against empty tables with the input schemas. It requires a single statement, functions on the runner allowlist, declared column names and order and compatible source types. A parity test compares the function lists. Rejections return 422 with an English `message` displayed by the UI.
- **Decimals.** Input and output accept `decimal(p,s)` with precision 1–18 (INT64 in Parquet). SQLite uses REAL. Inputs allow at most 15 significant digits. Output reads 15 digits and must fit the declared scale. Excess fractional digits produce a request to use `ROUND(..., s)`.
- **Failure reasons.** SQL, type and timeout errors return `{error}` from the runner without raising an exception or writing any data. The coordinator records the message in `declarative_updates.failure_message` (`DeclarativeUpdate.failureMessage`). Other run failures and coordinator refusals derive messages from Problem code and field (`src/declarative-failures.ts`). Messages identify SQL, names and limits without disclosing row values.
- **Resource limits.** The UI uses the compact-python pool profile of 2 minutes, 256 MiB, 60 CPU seconds and up to 16 MiB of output, matching file uploads. Queries stop at three quarters of the timeout with a reason. Inputs follow SQL Editor limits (DAT-336) of 500,000 rows per table and 64 MiB combined per pipeline file. Larger inputs fail with an explanation.
- **Execution and measurements.** The SQL runner loads SQLite one row at a time and writes up to 500,000 rows directly from the cursor. Sorting uses run memory. GZIP compression lets 16 MiB hold a table several times larger. With 256 MiB, the worker read, sorted and wrote 350,000 rows of 10 columns in 9 seconds. The complete path with a 384 MiB dispatcher processed 300,000 rows in 27 seconds and peaked at 263 MiB in the dispatcher. In Python files, `dp.read` returns a list. It comfortably holds 100,000 rows but runs out of memory with 300,000 and reports the cause. Visual preparation loads 200,000 rows in 4 seconds and writes up to 100,000 within 1 MiB compressed.
- **Existing tables.** A column type change applies on the next update. Column renaming is rejected because the owner's read policy lists the columns.
- **Verification.** Run `node --test pipelines/test/unit/declarative*.test.ts` and `node --test --test-concurrency=1 pipelines/test/pg/declarative*.test.ts` with a disposable database. For the physical sandbox test use `DATACUBE_PIPELINE_SQL_DOCKER=1 node --test pipelines/test/docker/declarative.test.ts`.

## Focused verification

Run one file at a time from `platform/`. Database tests require `DATACUBE_TEST_PG_ADMIN_URL` pointing to a disposable instance. Typecheck only pipelines and API with `NODE_OPTIONS=--max-old-space-size=384`.

```sh
node --test pipelines/test/unit/dag.test.ts
node --test pipelines/test/unit/materialization.test.ts
node --test --test-concurrency=1 pipelines/test/pg/pipelines.test.ts
node --test --test-concurrency=1 api/test/pg/pipelines.test.ts
```

PostgreSQL tests use real services and an explicit physical publication double. They omit the Python worker, DuckDB, Iceberg and real projection. The contract fixture `test/fixtures/orders.ts` represents ID and date normalization → tables → at-risk orders. It installs no assets and makes no claim to execute the artifacts.
