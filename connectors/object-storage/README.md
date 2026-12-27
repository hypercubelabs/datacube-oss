# S3-compatible object storage (DAT-145 and DAT-147)

Open **Catalog → Add data → Create or modify table** and select **Object storage**. The connector supports the S3 API with Signature Version 4, including **Amazon S3, Cloudflare R2, MinIO, Google Cloud Storage (interoperability keys), Backblaze B2 and Wasabi**. Enter the address of your own storage server. Datacube's internal SeaweedFS storage remains separate and the connector requires no Amazon-specific integration.

Object storage uses the optional database connector infrastructure (DAT-78), sharing the dispatcher image, `database-python` runtime and egress gate. When this module is disabled, the routes return 503 and the interface explains why.

## How it works

### Create a connection

Send `POST /v1/object-storage-connections` with a name, endpoint (`https://server[:port]` without a path), region, bucket, access key, secret key and path-style setting. The same transaction stores the secret key in the encrypted vault under `osconn-<id>`. The API returns only a SecretRef. The owner receives `connector` read and execution permissions and permission to use the secret.

### Test, browse and fetch

The three asynchronous operations `POST .../test`, `.../list` and `.../fetch` require `Idempotency-Key` and `If-Match`. The API returns 202 and a monitor at `GET /v1/object-storage-operations/{id}`.

Each operation runs `connectors/object-storage/ingest.py` using Python's standard library and SigV4 signing in a **network-isolated worker**. The worker contacts the gate through a Unix socket. The API never opens the storage connection. The interface maps each result code to a message. Codes include `access_denied`, `bucket_not_found`, `endpoint_unreachable`, `tls_failed`, `bad_response`, `not_found`, `too_large` and `unsupported_format`. External volumes also use `already_exists` and `not_empty`.

### Authorize egress

The dispatcher checks the tenant, workspace, revision, `connector` policy, permission to use the secret, exact definition and stored configuration. It signs a 60-second capability bound to the tenant, workspace, connection, run, attempt, fence, **connection server**, port and TLS setting.

Users create their own storage connections without an administrative host list. The gate checks the destination against the stored server at request time, resolves the hostname and connects directly to the checked IP. It rejects metadata and reserved addresses. Loopback and private networks require explicit approval. Plain HTTP is permitted only for nonpublic addresses.

### Preview columns

A `fetch` with `head: true` reads up to 512 KiB from the start of the file with a `Range` request. The interface uses this sample to infer columns. The server verifies size and SHA-256, stages the file and returns the bytes **once** through `GET .../content` to the requester. It then removes the temporary file. A cleanup sweep removes unclaimed previews.

### Ingest files directly (DAT-147)

Use `POST .../ingest` with `{ connector, keys[] }` for up to 50 selected files or `{ connector, prefix }` for a directory and its descendants. For a prefix, an `enumerate` run first lists files matching the connector format.

**File data bypasses the browser.** The worker reads each file from the bucket in a queued `pull` run. The server checks SHA-256 and format, stages the content and starts the normal upload flow with validation, quarantine, publication and receipt.

`GET /v1/object-storage-ingestions/{id}` reports the state (`reading`, `checking`, `publishing`, `done`, `refused` or `failed`), byte and file counts and each file's status. Loading starts only after every file passes validation against the same connector schema. Added or missing columns, type mismatches, unreadable content and size violations cause the entire operation to fail with a list in `refusal.files`. The service discards the uploads and deletes temporary files.

### Schedule and clean up

`POST /v1/object-storage-schedules` accepts `connection`, `connector`, `prefix` and `every` (`15m`, `hourly`, `daily` or `weekly`). It creates a Jobs scheduler task of kind `object-storage` in the API process. Each trigger rechecks the owner's membership and reads the prefix under that identity.

The watermark combines object keys and ETags from prior nonfailed uploads for this connector (`dados.imports.source_key/source_etag`). Only new or changed files enter the next ingestion. If the previous read remains open, the scheduler postpones the next one. Five consecutive failures or revoked membership pause the schedule. Use `.../pause` and `.../resume` for manual control.

Worker reconciliation (`reconcile`) removes staged files from failed or refused reads, files that never became uploads and unclaimed previews older than one hour.

### External volume files (CAT-26)

`POST /v1/volumes/{id}/external-operations` runs the same function with the external location's credential (`platform/ingestion/src/external-volume-files.ts`). It supports `list`, `read`, `write` and `delete` for files and `create_directory` and `delete_directory` for folders (R4D).

A folder is an empty object ending in `/`. Creating the same directory again is idempotent. An existing file with that name returns `already_exists`. Only empty directories can be deleted. Files or subdirectories produce `not_empty` and a missing directory produces `not_found`. Listing and downloading require READ VOLUME. All other operations require WRITE VOLUME and a writable location.

## Administrator settings

| Variable | Effect |
| --- | --- |
| `DATACUBE_DATABASE_CONNECTORS=on` | Enables the optional API, dispatcher and gate infrastructure shared with database connectors. |
| `DATACUBE_OBJECT_STORAGE_MAX_BYTES` | Maximum file size for a direct bucket read. The default and upper limit are 16 MiB, matching the worker file limit. |
| `DATACUBE_OBJECT_STORAGE_MAX_FILES` | Files per multi-file or prefix read. Defaults to 50 with a maximum of 500. |
| `DATACUBE_RUNS_OUTPUT_BYTES_CEILING` | API and dispatcher output limit per run. Defaults to the worker's 16 MiB tmpfs size (DAT-249), allowing a returned file or ingestion Parquet output. New compact pools have 16 MiB of output. Upgrades raise the previous 1 MiB limit on `compact-python` and `compact-duckdb`. Administrators must adjust legacy `compact-database` pools separately. `DATACUBE_COMPACT_OUTPUT_BYTES` and `DATACUBE_COMPACT_TIMEOUT_SECONDS` apply only at pool creation. |
| `DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE=true` | Enables private and loopback addresses on the gate for internal MinIO or local tests. Defaults to `false`, permitting only public addresses. |

Compose still requires `DATACUBE_DATABASE_DESTINATIONS`. Use `[]` if there are no databases. Follow the [database connector instructions](../database/README.md) for the gate socket, key and dispatcher build. Administrators do not enter storage hostnames.

## Limits and troubleshooting

- Each file may be up to 16 MiB. The default batch size is 50. Supported upload formats (DAT-265) are CSV, tab-separated TSV (`.tsv` and `.tab`), JSON Lines, JSON arrays of objects, Parquet, Excel (`.xlsx` and `.xlsm`), plain text (`.txt`), XML and Avro. Selecting CSV and TSV together fails because their delimiters differ.
- Column previews use the first 512 KiB. The preview stops at the last complete line, Avro block or closed XML record. Larger Parquet, Excel and JSON array files require manual column definitions.
- The gate tunnel lasts 60 seconds per file. Slow servers can exceed this limit. Listings return up to 200 items per prefix, using `/` for folders. **Load more** sends the server's continuation token.
- The **database egress gate** (`database-egress`, container `<project>-database-egress-1`) is the component with outbound access through `<project>_database_outbound`. This is `database_outbound` in `connectors/database/compose.yaml`. A test MinIO server **must be running on this network**. The model `egress` service and API play no part in the connection. Check that `docker network inspect <project>_database_outbound` lists the gate and MinIO.
- A failed worker, gate failure or timeout produces `endpoint_unreachable`. An unrecognized server response produces `bad_response`. A wrong region can also trigger `bad_response`. Use `auto` for Cloudflare R2 and `us-east-1` for MinIO.
- Virtual-host addressing (`bucket.server`) is the default. Enable path-style requests for MinIO and servers without wildcard DNS.

## Validation

- `workers/dispatcher/test/pg/ingestao-object-storage.test.ts` (DAT-147) covers publication of a multi-MiB file, prefix reads, schema mismatches, limits, JSON, scheduled reads of new files only, secret handling, tenant separation, egress restricted to the connection server and cleanup. It requires `DATACUBE_TEST_PYTHON_IMAGE`.
- `platform/ingestion/test/pg/object-storage.test.ts` uses PostgreSQL, the vault, policy enforcement, the dispatcher and the actual function with a disposable MinIO instance.
- `platform/ingestion/test/unit/object-storage-egress.test.ts` covers endpoints, address checks and the gate.
- The object storage file scenario in `workers/dispatcher/test/support/cenarios-ingestao.ts` reads a CSV from MinIO through publication.

Test settings include `DATACUBE_PYTHON`, `DATACUBE_TEST_MINIO_PORT/USER/PASSWORD` and `DATACUBE_TEST_PG_ADMIN_URL`.
