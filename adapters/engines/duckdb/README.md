# DuckDB engine (DAT-39, minimum A12 profile)

The `duckdb` implementation of `EngineAdapter` v1 supports read-only SQL on tables filtered by the server. [adapter.json](adapter.json) defines the engine. Installation registers it in `fundacao.engines` through `registerEngine`. The dispatcher and Docker proxy read the allowed image, command, mounts and limits from this file. ADR-22 documents the version, license and isolation layers.

## Declared capabilities (`engine`)

| Field | Value |
|---|---|
| `dialect` | `duckdb`, also the `engineCapability` of `ExecutionSpec` and the `dialect` of `SavedQuery` |
| `tableOperations` | `read` only. The engine reads inputs from the dispatcher and writes no tables. A temporary result goes to `dados.results` when the run commits. |
| `udf`, `streaming`, `gpu` | `false` |
| `isolation` | `sandbox`, a regular container with the [worker limits](../../../workers/README.md) |
| `runtimeDigest` | `sha256:03392ce9…`, calculated as `sha256(canonical({ image, libsTree }))` from the digest-pinned Python image and library contents on each adapter load |

## Runtime and libraries (`runtime`, `sandbox`)

The engine shares `python@sha256:c00fc7b4…` with `python-sandbox`. It mounts `workers/python` read-only at `/opt/datacube-worker` and runs `python -I -B /opt/datacube-worker/duckdb_worker.py` as `10001:10001`.

`runtime.libs` identifies the DuckDB 1.5.6 wheel from [requirements.lock](requirements.lock). Extract it to `adapters/engines/duckdb/libs` (excluded from Git) or override the directory with `DATACUBE_DUCKDB_LIBS`. The container mounts that directory read-only at `/opt/datacube-libs`. The adapter's `treeDigest` identifies its contents. A missing directory or digest mismatch excludes the engine from the available list.

```sh
# Only installation and verification need the network. The sandbox runs offline.
docker run --rm -v "$PWD/adapters/engines/duckdb:/duckdb:ro" -v "$PWD/adapters/engines/duckdb/libs:/out" \
  python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49 \
  python -I /duckdb/install_libs.py /duckdb/requirements.lock /out --expect sha256:e4e98150781955f9e6fa5a819f065555abaaadb6bc19459beee454fe674197fe
```

The sandbox requires at least 256 MiB to start DuckDB and allows up to 512 MiB in this profile. It permits 32 processes, a 16 MiB `noexec` tmpfs at `/tmp`, one CPU (one DuckDB thread) and no network (`none`). The job may be up to 16 MiB. Input tables follow the job as compact NDJSON, limited to 64 MiB combined and loaded in 1 MiB chunks (DAT-334).

## Query execution

Saving a query creates a published `query` artifact in `fundacao.artifacts`. See [platform/queries](../../../platform/queries/README.md). The following example shows the artifact body.

```json
{ "language": "sql", "dialect": "duckdb", "sql": "SELECT regiao, count(*) AS n FROM \"vendas\" WHERE valor > $minimo GROUP BY regiao",
  "datasets": ["vendas"], "parameters": { "schema": { "schemaVersion": "v1", "columns": [ { "name": "minimo", "type": "integer", "nullable": false } ] }, "schemaDigest": "sha256:…" } }
```

- **Tables.** Each input dataset has one table named after its **dataset ID**. Quote identifiers such as `"vendas-2026"`. Before execution, the server limits rows and columns to those permitted by the run principal's policy. The engine cannot see excluded columns.
- **Parameters.** Named parameters (`$minimo`) must match the contract exactly. The engine binds each using the declared column type. Queries without parameters use the `sem_parametros` contract because `InputContract` requires at least one column.
- **Statements.** Only a single SELECT is allowed, including `WITH` and `FROM table` forms. Other statements, multiple statements and `PRAGMA` produce query errors.
- **Output.** Column names must be unique contract identifiers. Use `AS` for aliases. Supported types are integer, `DECIMAL`, `double`, text, boolean, date, timestamp and binary. `DOUBLE`, `FLOAT`, `REAL` and `avg` use compact, precise text representations such as `1.5`, `0.1` and `1e+20`. NaN and Infinity become null. Cast unsupported types such as `INTERVAL`, `LIST` and `STRUCT`. Exceeding 100,000 rows or `budget.outputBytes` fails the run with `quota_exceeded` (429).

### Errors and exit codes

Syntax errors, missing columns, disallowed statements and unsupported types end the run with `invalid_schema` (422). The run's Problem response and the `error` field in Query History retain the code and include `errorClass` and a sanitized `message`. The raw DuckDB diagnostic stays inside the worker because it can contain data values. Only users with read access to the run can see the sanitized message. It omits paths, quoted data values and internal objects and is limited to 500 characters.

Error classes include `parse`, `binder`, `catalog`, `conversion`, `constraint`, `out_of_range`, `unsupported_type`, `invalid_parameter`, `unsupported_statement`, `invalid_input`, `result_too_large` and `other`. Memory, CPU and output budget violations return 429. Timeouts return 409. Only external container termination starts a new attempt.

The worker uses the [worker.py](../../../workers/python/worker.py) exit codes. A missing DuckDB wheel mount also returns 12, an infrastructure failure.

## Tests

```sh
# In execucao.yml, mount the libraries and run offline with a digest-pinned image.
docker run --rm --init --network none --read-only --tmpfs /tmp:rw,noexec,size=16m --user 10001:10001 --memory 512m \
  -v "$PWD/workers/python:/w:ro" -v "$PWD/adapters/engines/duckdb/libs:/opt/datacube-libs:ro" \
  python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49 python -I -B -m unittest discover -s /w -p "test_duckdb_worker.py"
```

`test_duckdb_worker.py` covers hostile statements, file and URL reads, locked settings, DuckDB's own restrictions with the SELECT guard disabled, memory and CPU limits, large results, types, parameters, determinism and visibility of server-supplied inputs only. `workers/dispatcher/test/docker/duckdb.test.ts` repeats the core checks through the proxy in a real container. It uses `docker inspect`, exercises both DuckDB and kernel memory limits and checks CPU limits and API availability.
