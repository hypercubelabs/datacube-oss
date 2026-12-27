# Workers and dispatcher (DAT-34, A06)

Workers execute run functions in isolation from the API. The server (`platform/runs`) decides **what to run** and **which limits apply**. The dispatcher handles execution through a restricted Docker proxy.

| Component | Responsibility |
|---|---|
| [python/](python/worker.py) | The `python-sandbox` worker runs one published Python function per container and returns its result through a compact standard input/output protocol. It writes Parquet output tables with [dcparquet.py](python/dcparquet.py), using only the standard library. Run [test_worker.py](python/test_worker.py) and [test_parquet.py](python/test_parquet.py) inside the image. |
| [dispatcher/](dispatcher/) | `dispatcher.ts` polls, reconciles, claims work, assembles jobs, starts sandboxes, renews leases, and commits or reports outcomes. Only `docker-proxy.ts` accesses the Docker socket. `docker-policy.ts` defines allowed calls and the exact create request body. The runtime also uses `docker-client.ts`, `sandbox.ts`, and `profiles.ts`. For tables (DAT-36), `inputs.ts` reads input datasets page by page under the current policy, `staging.ts` stages outputs and prepares snapshots, and `python-adapter.ts` bridges the Iceberg adapter. `snapshot-reader.ts` streams snapshots for ontology projection (DAT-39). |
| [python/duckdb_worker.py](python/duckdb_worker.py) | The `duckdb` worker (DAT-39) reuses the `worker.py` supervisor. Its child runs one SELECT against tables the server has already filtered, with DuckDB configuration locked. Run [test_duckdb_worker.py](python/test_duckdb_worker.py) inside the image with the wheel mounted. |
| [../connectors/file](../connectors/file/ingest.py) | The file ingestion function (DAT-38) validates and loads CSV and Parquet files in the sandbox. The dispatcher reads input files from staging, and the function accesses them with `read_file`. |
| [../adapters/engines/python-sandbox](../adapters/engines/python-sandbox/README.md) | Engine capabilities (`EngineAdapter`) and runtime profile, including the image pinned by digest, command, user, and limits. |
| [../adapters/engines/duckdb](../adapters/engines/duckdb/README.md) | The SQL engine (DAT-39, ADR-22) uses the same digest-pinned Python image plus the DuckDB wheel from the hash-locked dependency file in a read-only mount. `runtimeDigest` combines both. |
| [../adapters/engines/python-data](../adapters/engines/python-data/adapter.json), [duckdb-data](../adapters/engines/duckdb-data/adapter.json), [node-22](../adapters/engines/node-22/adapter.json) | Versioned runtimes in the catalog (DAT-110, `platform/runs/src/runtime-catalog.ts`). `python-3.12-data@1` uses the same Python image plus read-only, hash-locked NumPy, pandas, PyArrow, and DuckDB packages for code and Python UDFs in SQL (`duckdb-data`). `node-22@1` uses a digest-pinned Node.js image and [node_function_worker.mjs](python/node_function_worker.mjs) for TypeScript Functions, with no `eval` and limits on heap, CPU, and output. Older definitions default to the standard-library-only `python-sandbox`. |

**Input files (DAT-38).** Jobs can include files. The JSON declares `files: {name: size}`, followed immediately by the file bytes in name order. The dispatcher and worker both enforce a limit of eight files totaling 16 MiB. The separate 1 MiB JSON limit excludes those bytes.

The dispatcher reads files only through the `files` port implemented by ingestion. It verifies the SHA-256 of the staged upload and delivers the object only to the run that ingestion created for that upload. The `results` port delivers the function result before commit so ingestion can store the validation report. Other runs work as before when these ports are absent.

## Life cycle of an attempt

### Scheduling and job assembly

The dispatcher scans the schedule across tenants using the system role (`datacube_system`), which can read only scheduling columns. For each tenant with work, it reconciles expired leases and claims **one job per round** for fairness. These operations run in short tenant transactions under the application role.

The server's stored `ExecutionSpec` and the published definition body, located by digest, supply the job's source code, entry point, and typed parameters. If the run declares secrets, the **attempt capability** (`@datacube/secrets`) delivers them. The client cannot choose the image, command, mounts, or flags.

### Table inputs (DAT-36)

Before starting the sandbox, the dispatcher reads each declared input table through the storage pagination API. It re-evaluates the policy for the spec's Principal **on every page**. If access is revoked during a read, the next page is denied, the read stops, the run fails, and the sandbox never starts.

Rows follow the job JSON as compact NDJSON (`tables`), with up to 500,000 rows per table and 64 MiB across all tables (DAT-334, DAT-336). The function can call `read_dataset(name)` for a list or `iter_dataset(name)` to stream one row at a time when the full list would exceed the run's memory. The Node.js engine receives rows inside the job (`inputs`), with limits of 20,000 rows per table and 2 MiB. The sandbox has no network access.

### Sandbox and failure classification

The restricted proxy creates a disposable container with network mode `none`, a read-only root filesystem, a non-executable tmpfs at `/tmp`, all capabilities dropped, `no-new-privileges`, and a non-root user (`10001`). It limits memory without swap, process count (`--pids-limit`), CPU, and elapsed time. Docker logging is disabled. The standard worker has one read-only mount for its code and **tini as PID 1**. Parameters and secrets enter **only through standard input**. They never appear in arguments, environment variables, or files.

Without an init process, Python would run as PID 1. The kernel ignores SIGXCPU delivered to a container's PID 1, so a CPU overrun would appear as a generic SIGKILL (exit 137) and be misclassified as an infrastructure failure.

The worker runs a supervisor and a child process. The child executes the function under resource limits. When a signal kills the child, the surviving supervisor classifies the cause.

- **CPU exhaustion** is identified by SIGXCPU or by CPU time consumed when the hard limit sends SIGKILL, even if the function ignores the earlier signal.
- **Memory exhaustion** is detected through the container cgroup's `oom_kill` counter and Docker's `State.OOMKilled` flag. Docker sometimes leaves this flag unset when PID 1 is killed.
- **Function errors** cover failures attributable to the function itself.

An external kill also terminates the supervisor and results in exit 137. The function can produce the same outcome because it shares the supervisor's user and process namespace. The dispatcher therefore classifies exit 137 without OOM as an infrastructure failure **only once per run**. It records `run.worker_killed` and starts one new attempt. If another attempt of that run exits with 137 without OOM, the dispatcher reports a function failure (`failed`, 422) and does not consume the remaining attempts. Other infrastructure failures, such as Docker downtime, do not count toward this rule.

### Lease renewal

The dispatcher renews the lease with a heartbeat while the container runs. If it sees `cancel_requested` or loses the lease to another attempt, it kills the container. After losing the lease it **reports nothing**.

On a heartbeat database error, the dispatcher tries again on each tick but kills the container when the last database-confirmed lease expires. Each tick checks the deadline before calling the database. Even if a connection hangs and the heartbeat promise never resolves, the dispatcher kills the container within one tick of lease expiration.

### Completion and outputs (DAT-36)

On success, the dispatcher requests a `commit`. It reports the outcome for function errors, OOM, CPU exhaustion, excessive output, timeouts, and infrastructure failures. No partial output is published. Files the function writes to tmpfs disappear when the container is removed, which always happens.

A run with no declared output commits without publishing (DAT-34). A run with a declared output follows these steps.

1. The supervisor reads `<dataset>.parquet` files from tmpfs and sends them over stdout in `FILE <name> <size>` frames. The final line summarizes each name, size, and SHA-256 digest.
2. The dispatcher verifies the summary, rejects names outside the declared dataset, and stores the file in **attempt staging** with its hash verified.
3. The Iceberg adapter's `stage` command uses PyArrow to read the Parquet file and check the declared schema. A mismatch stops the operation before anything is created.
4. The dispatcher writes the **commit manifest** last, then requests `commit`. It renews the lease through the end of the commit.

For transient failures the dispatcher retries the commit up to three times with the same `commit-<attempt>` key. A rejection due to scope, schema, revoked policy, or a changed base fails the run and clears staging. If the response is inconclusive, the dispatcher neither reports an outcome nor deletes anything. The reconciler checks the commit before retrying the attempt. See [platform/README.md](../platform/README.md#publishing-a-snapshot-from-a-run-dat-36-a06) for details and failure points.

## The `duckdb` SQL engine and ontology projection (DAT-39)

### SQL queries

The same dispatcher runs the `duckdb` engine. The runtime profile in `adapters/engines/duckdb/adapter.json` uses the same digest-pinned image as `python-sandbox`. Alongside the worker it mounts the library directory **read-only** at `/opt/datacube-libs`. This directory contains the locked DuckDB wheel installed by `install_libs.py`.

The dispatcher and proxy enable the engine only when the directory matches the adapter's `treeDigest`. Override the default `adapters/engines/duckdb/libs` with `DATACUBE_DUCKDB_LIBS`. A mismatch produces a warning and disables the engine while `python-sandbox` remains available. Because the engines share an image, the proxy chooses the profile by command and verifies the entire `create` request against it, including both mounts and DuckDB's memory range of 256 to 512 MiB.

The usual run flow has three SQL-specific steps.

1. **Inputs.** The dispatcher reads the declared datasets page by page and rechecks the spec Principal's policy on each page, as in DAT-36. It removes unauthorized columns and rows before handing the data to the worker. DuckDB sees only data the user can read.
2. **Job.** The `source` field contains SQL and `entrypoint` is `query`. The `limits` object includes `memoryBytes` (DuckDB's `memory_limit` is 40% of this value), `threads` (based on profile CPU), and `maxRows` (the result row cap). The input job can be up to 16 MiB, set by the profile's `stdinMaxBytes`.
3. **Result.** The worker returns compact results on the final line. The dispatcher passes the result as an in-process **commit attachment**. The [result publisher](../platform/queries/README.md) writes it to `dados.results` in the transaction that marks the run `succeeded`. A rejected commit, for example after a policy change or a tampered attachment, fails the run with the reason and no retry.

### Projecting datasets into objects

The dispatcher also runs the ontology projection worker. Set `DATACUBE_PROJECTION=off` to disable it. `DATACUBE_PROJECT_POLL_MS` sets the polling interval in milliseconds and defaults to 5000.

On each pass, the worker uses the **system role** to identify tenants with a `dataset.snapshot_committed` event. It reads only the `tenant_id` and `event_type` columns of the outbox (`fundacao/0008`), then calls `projectPending` in each tenant's transaction.

The production snapshot reader (`snapshot-reader.ts`) streams the Iceberg adapter's `scan` output without applying user policies. Projection runs as trusted platform code. Authorized ontology queries control which objects users can see. The dispatcher already has the adapter's Python installation, Polaris credentials, and system role. Running projections here also keeps background work from competing with API requests for memory and connections.

## Docker proxy

The dispatcher never receives the Docker socket. It talks to `docker-proxy.ts`, which enforces the following rules.

- The proxy forwards only the **allowlisted** calls with their exact parameters. These include ping, create, attach, start, wait, kill, inspect, remove, and listing managed containers by label. Any other route, method, or parameter returns 403 before Docker receives a request. This includes `info`, images, exec, networks, volumes, logs, archive, build, and swarm.
- The create body must **match the runtime profile exactly**. The same function builds and validates the request. The allowlisted image digest, `Privileged` setting, network, capabilities, user, mounts, tmpfs, and limits must all match. Memory must be between 32 MiB and the profile maximum.
- The proxy operates only on containers labeled `datacube.managed=1`. It checks the label in Docker, so the restriction survives proxy restarts. The database, API, and unrelated host services remain outside its scope.
- When `DATACUBE_WORKER_ID` matches the dispatcher's value, the proxy creates, lists, and operates only on containers owned by **this installation**. Compose supplies the same value to both services.

**Capacity is per installation** (DAT-340). `DATACUBE_WORKER_MEMORY_BYTES`, `DATACUBE_MAX_PARALLEL`, and `DATACUBE_APPS_MAX_RUNNING` count only the installation's own containers, including stopped containers awaiting removal. A second installation on the same machine, such as a copy created by `datacube restore`, has its own limit. Add the limits together when sizing host memory. Without `DATACUBE_WORKER_ID` the proxy counts the entire host. If the proxy refuses an executor due to capacity, the dispatcher logs `prepare_failed:physical_capacity`.

The proxy listens on a Unix socket with mode `0600`, or over loopback TCP in tests. `DATACUBE_DOCKER_SOCKET` defaults to `/var/run/docker.sock`. Set `DATACUBE_PROXY_LISTEN` to a value such as `unix:/path.sock` or `tcp:127.0.0.1:2375`.

## Running the services

```sh
# 1. Start the proxy. It is the only process with access to the Docker socket.
DATACUBE_PROXY_LISTEN=unix:/run/datacube/docker-proxy.sock node workers/dispatcher/src/proxy-main.ts
# 2. Start the dispatcher in a separate shell. It receives only the proxy socket.
export DATACUBE_DATABASE_URL=...            # datacube_app role
export DATACUBE_SYSTEM_DATABASE_URL=...     # datacube_system role (enableSystemLogin)
export DATACUBE_DOCKER_PROXY=unix:/run/datacube/docker-proxy.sock
export DATACUBE_SECRET_KEY=...              # Optional. Attempts that declare secrets fail closed without it.
# Optional table support (DAT-36). Without it, table inputs or outputs cause an infrastructure failure.
export DATACUBE_POLARIS_ENDPOINT=... DATACUBE_POLARIS_CREDENTIAL_FILE=... DATACUBE_STORAGE_ENDPOINT=...
export DATACUBE_STORAGE_ACCESS_KEY=... DATACUBE_STORAGE_SECRET_KEY=... DATACUBE_STORAGE_READER_ROLE_ARN=...   # Same as the API (platform/README.md). NAME_FILE variants are also supported.
export DATACUBE_POLICY_KEY=...              # Same key as the API. The catalog evaluates policy at commit time. DATACUBE_CURSOR_KEY is unnecessary here.
export DATACUBE_PYDEPS=/opt/pydeps          # Locked Iceberg adapter wheels (PyIceberg and PyArrow). DATACUBE_PYTHON is optional.
export DATACUBE_ADAPTER_MEMORY_BYTES=...    # Adapter memory limit (RLIMIT_DATA), default 3 GiB. Oversized input or output fails the run.
export DATACUBE_DUCKDB_LIBS=...             # DAT-39. DuckDB wheel directory (adapters/engines/duckdb/install_libs.py). Defaults to adapters/engines/duckdb/libs. The proxy reads the same variable.
export DATACUBE_PYTHON_DATA_LIBS=...        # DAT-110. python-3.12-data libraries (install_libs.py with adapters/runtimes/python-3.12-data/requirements.lock). The proxy also reads this. Without it, python-data and duckdb-data are unavailable.
export DATACUBE_PROJECTION=off              # DAT-39. Disable dataset-to-object projection. DATACUBE_PROJECT_POLL_MS sets the interval (default 5000).
node workers/dispatcher/src/main.ts
```

The runtime image (`python@sha256:...` in the adapter) must already be present on the host. Use `docker pull` to obtain it. The proxy never pulls images. The dispatcher uses the `svc-dispatcher` service account (`DATACUBE_DISPATCHER_ACCOUNT`) as `claimed_by`. Only that account can renew and commit attempts it has claimed.

On Windows with Docker Desktop, the proxy talks to Docker over the named pipe (`DATACUBE_DOCKER_SOCKET=//./pipe/docker_engine`) and listens on loopback TCP. Length framing lets the worker read exactly N bytes without waiting for the sender to close the write side. The production dispatcher runs on Linux.

## Tests

```sh
cd workers/dispatcher
npm run typecheck
npm run test:unit        # Policy, proxy, and sandbox with mock Docker. DuckDB digest composition, treeDigest, dual-engine proxy, and snapshot reader.
npm run test:db          # PostgreSQL (DATACUBE_TEST_PG_ADMIN_URL), mock sandbox, tables, SQL (SEC-02), and end-to-end projection with in-process S3 and Polaris doubles.
npm run test:integration # Same table, SQL, and projection paths with real Polaris, SeaweedFS, worker.py, duckdb_worker.py, and PyArrow/PyIceberg. Disposable host only.
npm run test:docker      # Resource-intensive tests with real Docker. Disposable host only. duckdb.test.ts requires installed DuckDB libraries.
```

The adversarial suites in `test/docker` require `DATACUBE_MAQUINA_DESCARTAVEL=1` and `DATACUBE_DOCKER_TESTS=1` on a disposable machine. Use an isolated test server and keep these suites off development computers. They ran in GitHub Actions until November 22, 2026, when Hypercube stopped using that service. Limited lease, runtime, and Functions checks also support explicit local selection, one at a time.

The `isolamento.test.ts` suite covers fork bombs, OOM, CPU loops, timeouts, oversized output, writes outside tmpfs, execution from tmpfs, networking, metadata, gateways, DNS, and privileges. It also measures API and other-tenant responsiveness under load, checks for leftover partial receipts and containers, and verifies the actual container restrictions with `docker inspect`.

### Selected DAT-110/120 integration scenarios

Run from the repository root with a dedicated disposable PostgreSQL 18 instance, Docker, libraries prepared from the lockfiles, and a dispatcher image pinned by digest (PyIceberg 0.10.0 and PyArrow 21.0.0). These tests use none of the databases, configuration, tokens, or containers from existing installations. The `runtime-storage.ts` helper creates a dedicated Polaris instance, SeaweedFS/S3, adapter, network, ports, database, and credentials under randomized `dc110-*` names. It cleans up even after failure. Do not run `datacube up` for this test.

```powershell
$env:DATACUBE_TEST_PG_ADMIN_URL='postgres://postgres@127.0.0.1:55532/postgres'
$env:DATACUBE_TEST_PG_CONTAINER='dc110-integration-pg' # Only the disposable PostgreSQL instance for this test
$env:DATACUBE_DOCKER_TESTS='functions'
$env:DATACUBE_PYTHON_DATA_LIBS='<absolute path to the locked python-3.12-data@1 libraries>'
$env:DATACUBE_DUCKDB_LIBS='<absolute path to the locked legacy DuckDB libraries>'
$env:DATACUBE_TEST_ADAPTER_IMAGE='<full SHA-256 digest of the dispatcher image>'
$cases=@(
 'platform/functions/test/pg/functions.test.ts',
 'platform/functions/test/pg/migration.test.ts',
 'platform/functions/test/pg/main-upgrade.test.ts',
 'platform/functions/test/unit/model.test.ts',
 'workers/dispatcher/test/docker/python-udfs.test.ts',
 'workers/dispatcher/test/docker/runtime-versions.test.ts',
 'platform/runs/test/pg/runtime-versions.test.ts',
 'platform/queries/test/unit/sqlfunctions.test.ts',
 'platform/jobs/test/pg/jobs.test.ts',
 'platform/pipelines/test/pg/pipelines.test.ts',
 'platform/pipelines/test/pg/declarative.test.ts'
)
node --test --test-concurrency=1 @cases
```

This selection runs 29 scenarios with no skips. It includes 26 consolidation scenarios adapted to main, the additional SQL expansion scenario from main, a Python exception in a query, and an upgrade from the exact trusted revision specified in `DATACUBE_UPGRADE_BASE`. Use a full SHA that predates the migrations under test.

The upgrade test extracts the source at that revision, creates and runs data through the actual service, migrates the same database with the branch under test, and reruns Python and TypeScript Functions and a UDF. Existing descriptors and artifacts remain intact. The API rejects historical receipts that lack IDs and preserves them in the database.

The physical UDF receives only the rows and columns authorized for the Principal. Revoking access after admission prevents the sandbox from starting. The Functions fixture prepares projections with the ontology suite's reader and publisher. The UDF exercises Iceberg and S3. Baselines and limits are tracked separately.

## Limits to review before use

**Compact mode is for lab use.** Standard containers share the host kernel. This layer limits network access, files, processes, memory, CPU, time, and secret exposure for faulty or exploratory functions. It cannot protect against an attacker exploiting the kernel or container runtime. Do not run hostile third-party code here. Adversarial multiuser hosting requires stronger isolation through a microVM or dedicated node (A17 before F4). Declare the isolation model in `EngineAdapter`'s `isolation` field.

- Only the digest of a function's JSON result is persisted. Data leaves the function as a Parquet table for a declared dataset. F1 allows one dataset per run within `budget.outputBytes` and a limit of 256 files per attempt.
- Inputs embedded directly in a worker job must fit its 1 MiB limit, which restricts that path to small datasets. The separately framed table and file inputs described above have their own limits.
- Orphan container cleanup assumes one dispatcher instance per host. Each instance cleans up only its own containers, identified by the `datacube.worker` label.
- Docker logging is disabled (`LogConfig none`) and function stderr is deliberately discarded to keep secret and parameter values off disk.
