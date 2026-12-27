# PostgreSQL, MySQL, SQL Server and Oracle connections (DAT-78 / DAT-286)

This optional module uses the existing vault, Runs, Catalog and sandbox. The API opens no SQL connections. A connection test is an asynchronous run that verifies connectivity and discovers tables and columns. The schema and table GET endpoints return 409 until the current revision has a confirmed discovery result. Each selected table has its own ingestion.

## API

All calls use the current session and workspace. Writes require `Idempotency-Key`. Tests and ingestion also require `If-Match: "1"` using the connection's ETag. Requests without read access return 404. The existing `connector` policy grants the owner read and execution permissions.

| Method and route | Body or response |
| --- | --- |
| POST `/v1/database-connections` | DatabaseConnectionRequest, 201 with ETag and Location |
| GET `/v1/database-connections` | Policy-filtered page with cursor and limit |
| GET `/v1/database-connections/{id}` | Connection and SecretRef, excluding the password |
| POST `/v1/database-connections/{id}/test` | `{}`, 202 with the monitor URL in Location |
| GET `/v1/database-connections/{id}/schemas` | Page of confirmed schemas |
| GET `/v1/database-connections/{id}/tables?schema=public` | Page of tables and LogicalColumn definitions |
| POST `/v1/database-connections/{id}/ingestions` | DatabaseIngestionRequest, 202 with monitor |
| GET `/v1/database-ingestions/{id}` | queued/running/succeeded/failed, with confirmed snapshots and watermarks only |
| POST/GET `/v1/database-schedules` | Create a schedule with its first ingestion or list authorized schedules |
| GET `/v1/database-schedules/{id}` | Configuration, state, revision and last ingestion |
| POST `/v1/database-schedules/{id}/pause` or `/resume` | `{}`, If-Match and idempotency key, 200 with new revision |

### Example requests

The connection requires an existing SecretRef with `use` permission.

```json
{"name":"Sales","driver":"postgresql","host":"db.internal","port":5432,"database":"sales","username":"reader","password":{"provider":"local","id":"source-sales","revision":"1"}}
```

This ingestion appends rows based on the `id` watermark.

```json
{"sourceSchema":"public","sourceTable":"sales","target":{"catalog":"workspace","schema":"default","table":"sales"},"mode":"incremental","watermarkColumn":"id"}
```

### Ingestion behavior

Full ingestion uses the Catalog's `replace_snapshot` operation. Incremental ingestion appends by a non-null integer, decimal or timestamp column. It requires a strictly monotonic source. Late records with values **at or below** the watermark, updates and deletes go undetected. Ties in the same complete batch are included together. This workflow does not implement change data capture (CDC).

Each read accepts up to 500,000 rows and 16 MB of compressed table data. Redshift limits reads to 100,000 rows because its driver keeps the entire response in memory. Exceeding a limit fails the whole operation without truncation or watermark advancement. Rows move from the database to the file in batches. A PostgreSQL test with 260,000 rows and eight columns took 13 seconds and 67 MiB on one CPU (DAT-361).

Reusing an idempotency key prevents duplicates. A busy destination returns 409. A watermark advances only from a report for the same attempt whose snapshot the Catalog confirmed. External writes to the destination prevent resumption.

### Discovery and supported types

- The common types are integers, decimals with declared precision **up to 18** (the dcparquet limit), booleans, dates, UTC timestamps, text, UUID, JSON and binary values. JSON objects and arrays are serialized as valid JSON.
- Floating-point types (`double precision`, `real`, `float`, `double`, `binary_double` and `binary_float`) use 64-bit `double` throughout, including Parquet DOUBLE and Iceberg double. NaN and Infinity remain in the file and become null in the TypedValue envelope.
- Discovery skips decimals without precision and unmapped types and lists them in `skippedColumns`. It allows up to 1,000 tables and 200 columns per table. Column names follow LogicalColumn rules. Each driver quotes schema and table identifiers and never interpolates unescaped names. An incompatible table fails the test, preventing silent partial discovery.
- MySQL discovers only the selected database. Capabilities last at most 60 seconds. SQL commands and I/O have 15-second timeouts.

### SQL Server and Oracle

SQL Server uses `python-tds` (MIT), default port 1433 and the database name. Oracle uses `oracledb` Thin (Apache-2.0 or UPL-1.0), port 1521 and the service name in `database`. Both use the authorized Unix tunnel without a native client or network socket in the worker. Oracle accepts only the exact destination and a single tunnel connection. Redirects and reconnects fail. The worker discards TCP options with no Unix equivalent and runs Oracle without urgent data. The wheel lock includes dependencies and SHA-256 hashes for CPython 3.12 on Linux AMD64. The installer extracts verified files only and runs neither setup nor pip.

SQL Server rejects datetime2 and datetimeoffset with precision above six. Oracle rejects timestamps above six digits of precision, NUMBER without precision and NUMBER above precision 18. Decimals arrive as Decimal values and integer conversion is exact. The server converts TIMESTAMP WITH TIME ZONE using SYS_EXTRACT_UTC. Its watermark uses an explicit TIMESTAMP bind to preserve microseconds. DATE and TIMESTAMP without a time zone use UTC. This ingestion uses queries and watermarks without LogMiner, replication or CDC.

### Schedules

Schedules accept `15m`, `hourly`, `daily` or `weekly`. They store identity, configuration and references without passwords. Every trigger uses normal admission to revalidate membership, policy, the discovered revision, vault access and destination. A schedule cannot overlap an ongoing run. Each terminal result counts once. The schedule pauses after five consecutive failures or identity revocation. The global scanner reads only tenant, state and deadline from the new FORCE RLS table. See the additive migration `dados/0057_database_schedules.sql`.

## Administrative approval and egress

Set `DATACUBE_DATABASE_DESTINATIONS` to the same administrative JSON in the API, dispatcher and gate.

```json
[{"host":"db.internal","port":5432,"addresses":["10.20.0.15"],"tls":true}]
```

The administrator approves the host, port and **all resolved IP addresses**. The gate uses the existing address classification and blocks metadata and reserved addresses. Loopback requires the fixture-only option `allowLoopback:true`. Only explicitly approved private or local test sources can use `tls:false`. Public addresses and user requests cannot disable TLS. With the usual `tls:true` setting, the driver verifies the certificate and original hostname while the gate connects directly to the pinned IP address. The image uses standard certificate authorities. Private CAs require an administrator-prepared, verified image.

The dispatcher checks membership, current policy, vault access, an exact built-in manifest match, persisted configuration, lease and fencing before signing a capability bound to the tenant, workspace, connection, run, attempt, fence and destination. Passwords and capabilities travel only through stdin. They stay out of arguments, environment variables, logs and manifests. The HMAC key stays outside the sandbox.

The gate reserves the nonce before waiting for authorization, reauthorizes after DNS resolution and before sending any bytes, and continuously checks the attempt. Revocation closes the tunnel within one second. Expiration closes it at the deadline. The gate rejects reuse, tenant or destination mismatches and arbitrary code.

### Managed REST connectors (DAT-248, stage 3)

For connectors with `runtime: rest` in `platform/ingestion/src/managed-specs/*.json` (SaaS using a key, token or username and password), the **specification determines the destination** independently of `DATACUBE_DATABASE_DESTINATIONS`. Only HTTPS is allowed. The host must appear in the specification's `egress.domains`. The port defaults to 443 unless `egress.port` specifies another value. Users cannot freely enter a destination.

The capability carries `kind: managed` and `tls: true`. On each CONNECT the gate resolves the name and requires **every address to be public**. It rejects loopback, private, link-local, CGNAT, multicast, reserved, IPv6 ULA and link-local, and IPv4-mapped addresses. It connects to the checked address to prevent DNS changes from redirecting traffic. The runtime follows no redirects. If `DATACUBE_MANAGED_EGRESS_PROXY=http://host:port` is set, the gate sends the verified IP literal in CONNECT through the installation proxy.

The worker assembles credentials only in the header or query. Connection tests return predefined codes such as `credential_missing` (before starting a run), `credential_rejected`, `egress_denied` or `provider_unreachable`. Provider response bodies stay private. `DATACUBE_MANAGED_EGRESS_TEST_LOOPBACK=on` allows a loopback mock server only when `NODE_ENV=test`. Other environments reject that setting.

### Foreign catalogs and federated queries (DAT-248, stage 5, CON-05 and Redshift/Synapse from CON-03)

Create a foreign catalog with `POST /v1/foreign-catalogs` over a **previously tested** database connection. The metastore registers confirmed schemas and tables in `dados.catalogs`, `dados.schemas` and `dados.table_names`. Each table gets a dataset without a snapshot to hold its SELECT policy. `dados.foreign_catalogs` and `dados.foreign_tables` identify the source. Source data stays in place.

The SQL editor turns `SELECT ... FROM fcat.schema.table [WHERE] [ORDER BY] [LIMIT]` into a `federated-query` run using this worker with `operation: query`. The server translates SQL to the driver dialect in `platform/ingestion/src/federated-sql.ts`. It quotes identifiers, binds text values, validates numeric and boolean forms and pushes filters, projection, ordering and limits to the source. The maximum is 100,000 rows. The worker executes only that SELECT in a read-only session. Joins, aggregation, subqueries and functions return 422. All writes return 403 (`FOREIGN_CATALOG_READ_ONLY`).

The Catalog stores the compact result in `dados.results` under the run ID. Only the querying user can retrieve it through `GET /v1/results/{run}`. DuckDB stays out of the path because its sandbox has no network access.

The catalog authorizes credential use through `definitionOwner: foreign-catalogs` and an `fcat-*` definition referencing the catalog connection password. At each CONNECT, the gate checks the requesting user's SELECT (`read`) on the foreign table's dataset. Users need no direct grants on the connection or secret. Revoking SELECT blocks the next connection. Workspace bindings, USE CATALOG and USE SCHEMA apply as they do for other catalogs.

### Snowflake and BigQuery (DAT-248, stage 6, remaining CON-03 scope)

Both drivers use foreign catalogs and support live customer credentials.

| Driver | Connection fields | Destination |
|---|---|---|
| `snowflake` | Account identifier, optional warehouse and role, database, username and either `auth: key_pair` (unencrypted PEM private key) or `auth: password` | `account.snowflakecomputing.com` with lowercase account name and `_` replaced by `-` |
| `bigquery` | Project in `database` and `auth: service_account_json` with a Google service account JSON file | `bigquery.googleapis.com` |

**Never enter host or port.** The server derives the endpoint and requires TLS on port 443. The SaaS contract rejects a request with `host`. The API checks credential structure in memory (private key PEM, or JSON containing `client_email`, `private_key` and Google's fixed `token_uri`) and stores credentials in the vault. Responses, audits, operations, runs, events and errors carry references only.

#### Driver-specific egress

SaaS egress uses the driver's domains (`*.snowflakecomputing.com` or `bigquery.googleapis.com` and `oauth2.googleapis.com`) without an administrative list. The dispatcher supplies a **batch of `managed` capabilities** through stdin, 16 per permitted authority with unique nonces. The worker starts a loopback CONNECT proxy that consumes one capability per connection. Every CONNECT applies the stage 3 checks. The gate resolves the hostname during admission, requires public addresses only, connects to a validated IP, requires TLS and disallows redirects.

The loopback proxy requires a **random per-run token** through `Proxy-Authorization` (Basic through the proxy URL, or Bearer). A process without the token receives 403 before any connection. An untyped database capability cannot authorize SaaS traffic. Authorization rejects a `managed` capability outside the driver's authorities even if its signature is valid. Snowflake PrivateLink accounts resolve to private networks and are rejected.

#### Driver runtime

`database-python@3` pins wheels by SHA-256 in `adapters/engines/database-python/wheels.json`. See `sbom.json` for licenses.

- `snowflake-connector-python 5.2.0` (Apache-2.0) uses a Rust core, honors `HTTPS_PROXY` and disables certificate revocation checks by default, with no external OCSP.
- `google-cloud-bigquery 3.47.0` (Apache-2.0) uses `google-auth`, `google-api-core` without gRPC, `requests`, `protobuf` and other Apache-2.0, MIT or BSD dependencies.
- `cryptography` stays at **46.0.7**. Snowflake requires at least 46.0.5, while `pyOpenSSL 25.3.0` for python-tds requires a version below 47. Version 50.x breaks `import pytds`.
- The lock excludes `certifi` (MPL-2.0). The worker registers a `certifi` module pointing to the image's system CA bundle at `/etc/ssl/certs/ca-certificates.crt`.

`connectors/database/tests/test_runtime_image.py` runs in the pinned image with the locked wheels extracted (the `.github/workflows/conectores-banco.yml` check for adapter or worker changes). All six drivers import together. Snowflake and BigQuery fail closed in under 20 seconds when the gate denies access. The proxy requires the token. Tests used no live accounts.

#### Driver behavior

Snowflake connects with `authenticator: SNOWFLAKE_JWT` for PEM keys or uses password authentication. It uses `paramstyle` qmark for server-side binding, 15-second `login/connect/request/query_timeout` settings, `TIMEZONE=UTC`, `QUERY_TAG=datacube-federation` and disabled `client_session_keep_alive`. Discovery reads the database's `information_schema`. NUMBER with scale zero maps to integer. Other NUMBER values with up to 18 precision digits map to decimal, and larger values use exact text. FLOAT, TIME and GEOGRAPHY are unsupported. The proxy blocks external storage authorities used for large chunked Snowflake results, so these queries fail closed.

BigQuery uses the **read-only** `bigquery.readonly` scope. Discovery reads metadata without billable queries, treating datasets as schemas and accepting `TABLE` only, excluding views. Client queries convert `%s` to typed positional query parameters. **Every metadata and query call uses a 15-second total `retry` deadline and a 15-second `timeout` per request, with job retries disabled.** The default client would retry refused connections for ten minutes. Each query sets **`maximum_bytes_billed` to 10 GiB and `job_timeout_ms` to 15,000** to bound cost and duration. NUMERIC and BIGNUMERIC use exact text. FLOAT64, REPEATED, STRUCT, TIME and GEOGRAPHY are unsupported.

#### Upgrading an installation

With external sources enabled, `datacube up` (`distribution/cli/datacube.ps1`, `Invoke-Up`) builds `datacube-dispatcher-database:local` from this revision. `runtime-init` copies wheels to `worker_database_v3` and seals the tree digest (`workers/dispatcher/src/runtime-init.ts`). `runtime-register` (`workers/dispatcher/src/install.ts` → `database-runtime.ts`) registers `database-python@3` if needed, preserves revisions 1 and 2, and blocks startup while a run on an older revision with a different digest remains active. Existing connections then use `@3` automatically. Repeating `up` is idempotent. See `platform/ingestion/test/pg/database-runtime-upgrade.test.ts`.

#### Operation failures

The worker returns predefined `DatabaseOperation.failureCode` values without provider messages.

| Code | Meaning |
|---|---|
| `credential_missing` | Credential unavailable. A revoked SecretRef also returns 422 before a run starts. |
| `credential_rejected` | Sign-in denied or key invalid. |
| `account_not_found` | Unknown account or project. |
| `egress_denied` | The gate denied the connection, for example because a hostname failed to resolve or resolved internally. |
| `provider_unreachable` | Connection failure. A timeout or local error while reading a table returns `database_operation_failed`. |
| `database_not_found` | Unknown database or service name. |
| `tls_failed` | TLS handshake failure, including invalid or untrusted certificates. |
| `tls_required` | TLS settings conflict with the server, which either requires TLS or lacks support for it. |
| `driver_unavailable`, `execution_failed` | Missing driver or execution failure. |
| `rows_limit` | The table exceeds the allowed row count for a read. Nothing is written (DAT-363). |

Snowflake and BigQuery support federated queries in this stage. Ingestion through `POST .../ingestions` remains outside its scope.

Creating another table in the workspace during a read changes the policy version. At commit, `platform/runs/src/readmit.ts` reauthorizes the run against the current policy. It checks the definition, credential, destination writes and full input reads for pipelines (DAT-365). Revoked permissions, row filters or masks on any input prevent commit.

#### Validation

- `platform/ingestion/test/unit/saas-federation.test.ts` covers both SQL dialects with 20 hostile identifiers and 20 hostile literals each, column policy, writes, domain-based egress, credential structure and rejection of internal networks.
- `connectors/database/tests/test_saas_drivers.py` uses mock drivers to inspect requests, check that the loopback proxy consumes one capability per CONNECT and verify that error classes omit secrets.
- `platform/ingestion/test/pg/saas-federation.test.ts` uses synthetic credentials end to end for capability batches, error codes, foreign catalogs and SELECT queries in both dialects, checking for leaks.

### Additional database destinations

In addition to the administrative allowlist, `resolveDestination` accepts a **literal public IP** with `tls: true`. Unlisted names and unapproved loopback, private, link-local (169.254.169.254) and reserved addresses are rejected at creation (`DESTINATION_NOT_APPROVED`), dispatch and the gate. Only the stage 3 test setting (`DATACUBE_MANAGED_EGRESS_TEST_LOOPBACK=on` with `NODE_ENV=test`) allows 127.0.0.1 for the disposable PostgreSQL check in `platform/ingestion/test/pg/foreign-catalog.test.ts`. The `dat248-fed-*` container is removed afterward.

`redshift` (PostgreSQL wire protocol, port 5439) and `synapse` (SQL Server TDS) use the bundled drivers and require customer credentials for live access. They need no additional wheels.

## Optional Compose configuration

`compose.yaml` overrides existing services. Because the compact Compose file uses `include`, list the service files explicitly to prevent conflicts with imported services. The following instructions describe a future deployment. Preparing them left the installation on port 8470 unchanged.

1. Rebuild `datacube-dispatcher:local` from this revision with the standard Dockerfile. The API must use the same revision. The extension in `connectors/database/Dockerfile` adds the gate and extracts pinned CPython 3.12 Linux AMD64 wheels with versions and SHA-256 digests in `adapters/engines/database-python/wheels.json`. `runtime-init` checks the tree digest before and after copying to the volume. Use a matching base image from this revision.
2. Set an absolute `DATACUBE_SOURCE_ROOT`, plus `DATACUBE_PROJECT` and `DATACUBE_HOME` for the approved installation. Generate a random key of at least 32 bytes, encode it as base64 and store it in `${DATACUBE_HOME}/secrets/database_egress_key` with the same protections as other secrets. The dispatcher and gate read that shared file. The API, proxy and sandbox never receive it.
3. In the **same Docker context** as the installation, run `node connectors/database/prepare-socket.mjs <project>`. It creates only `<project>_database_egress` and prints `DATACUBE_DATABASE_EGRESS_SOCKET_HOST=...`. Add the value to the administrative configuration. Use the daemon's Linux Mountpoint even on Docker Desktop. A Windows path or a path inside the dispatcher container will not work.
4. Prepare the arguments below, review `config` and run `build dispatcher` followed by `run --rm --no-deps runtime-init`. Initialization copies libraries to `<project>_worker_database_v3`. Registration installs `database-python@3` alongside previous revisions and prepares permissions on the dedicated socket volume. Run standard migrations, including `dados/0007`, and `run --rm --no-deps runtime-register` for the compact installer's `installation/default` tenant and workspace. Once authorized to deploy, run `up -d api socket-proxy database-egress dispatcher`.

This PowerShell example checks the Compose settings without changing the installation.

```powershell
$services = 'postgres','otel-collector','seaweedfs','polaris','api','gateway','backup','idp','egress','dispatcher'
$composeArgs = @('compose','-p',$env:DATACUBE_PROJECT)
foreach ($service in $services) { $composeArgs += @('-f', "distribution/compose/services/$service.yaml") }
$composeArgs += @('-f','connectors/database/compose.yaml')
docker @composeArgs config --quiet
# Once approved, run docker @composeArgs build dispatcher and the remaining steps.
```

The gate mounts the dedicated volume at `/run/datacube` and creates `database-egress.sock` there. The dispatcher and proxy receive **the same absolute host source**. Docker policy allows only this file to be mounted at `/run/datacube/database-egress.sock:ro`. It rejects a different source or a writable `rw` mount. The sandbox retains `NetworkMode:none`.

The gate uses an outbound network and an internal network for database reauthorization. It receives **no Docker socket**, password vault, data volumes or published ports. Its volume contains only the socket. Credentials stay out of the volume. Jobs cannot choose mount paths or destinations.

Only the optional initialization service receives CHOWN and FOWNER to prepare the volume with owner 1000 and mode 0700. The gate and sandbox drop all capabilities. On restart the gate recovers only a stale socket with no confirmed listener. It preserves active sockets, links and regular files.

This implementation stage included no installation, distribution image build or public MySQL/TLS smoke test. The PostgreSQL integration check used the same volume, Mountpoint and socket approach with the actual driver and sandbox. The test record distinguishes this integration check from checks using test doubles.

### Teradata (DAT-248, CON-03) with an administrator-installed driver

The official `teradatasql` driver is free to download from PyPI under the proprietary *Teradata License Agreement*. Section 2(c) states, “You will not sell, copy, rent, loan, modify, transfer, disclose, embed, sublicense, create derivative works of or distribute the Software, in whole or in part, without Teradata's prior written consent.” The `database-python` runtime excludes this wheel. No new runtime version or registration on port 8470 is required. The administrator accepts the license and installs the driver separately.

#### Installation

Install once in a directory readable by the server and dispatcher. Compose uses the `worker_vendor_drivers` volume. Choose a download or a local wheel.

```sh
python -I connectors/database/install_vendor_driver.py --accept-teradata-license --download <directory>
python -I connectors/database/install_vendor_driver.py --accept-teradata-license --wheel teradatasql-20.0.0.75-py3-none-any.whl <directory>
```

The installer accepts only a wheel with a SHA-256 digest listed in `vendor-drivers.json` (currently 20.0.0.75, `3ebc30d3...ce01`). It extracts only the five listed Linux x86_64 files, including the driver, `.so` and license, and verifies the SHA-256 of each. The server (`GET /v1/database-drivers`) and worker repeat validation before use. A missing driver disables the Teradata card and displays the reason and required administrator action. Tests and queries return 422 `[DRIVER_NOT_INSTALLED]` before creating a run.

Set `DATACUBE_DATABASE_VENDOR_DRIVERS` for API reads and `DATACUBE_WORKER_DATABASE_VENDOR_VOLUME` for the dispatcher and socket proxy. The database worker mounts the volume read-only at `/opt/datacube-database-vendor`.

#### Connection and discovery

Enter the host, port, database and username and store the password in the vault. Use Teradata's **HTTPS/TLS port 443**. The driver reaches the gate only through `https_proxy` (the same loopback CONNECT proxy as Snowflake), with `sslmode=VERIFY-FULL`, system CAs and COP discovery disabled. Port 1025 without TLS is unsupported. Egress follows the conventional database policy of an administratively listed TLS destination or a public IP literal. A batch of 16 database capabilities covers `host:port`, one per connection.

The driver discovers objects through `DBC.TablesV` and `DBC.ColumnsV` for the selected database, using that database as the schema.

- Integers stay integers. `DECIMAL` supports up to 18 digits. Scale zero maps to integer and larger precision uses exact text. `FLOAT` maps to double.
- `DATE` maps to date. `TIMESTAMP` with or without time zone maps to timestamp. Values without a time zone use UTC.
- `BYTE`, `VARBYTE` and `BLOB` map to binary. Character types, CLOB, JSON, XML, `TIME`, intervals, periods, UDT and arrays use text.

Federated SELECT uses `TOP n`, double-quoted identifiers, `?` binds and 1/0 booleans, with the same 100,000-row limit and 15-second timeout. This stage excludes ingestion. CI uses no live Teradata account. Mock driver checks cover the flow up to credential use in `tests/test_teradata_driver.py`, `test_install_vendor_driver.py` and `platform/ingestion/test/pg/teradata-federation.test.ts`.
