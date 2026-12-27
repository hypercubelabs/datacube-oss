# @datacube/ingestion (DAT-38, A08)

The Data group owns file ingestion. The file connector supports CSV, TSV, JSON, Parquet, Excel, plain text, XML and Avro. Uploads use staging and quarantine. Schema changes require an explicit decision. A python-sandbox run loads the data and publishes it through the DAT-36 path. The group owns `dados.connectors` for connectors and `dados.imports` for individual uploads and their reports. See [`api/src/modules/ingestion.ts`](../api/src/modules/ingestion.ts) for routes and [`connectors/file/ingest.py`](../../connectors/file/ingest.py) for the sandbox function.

```sh
cd platform
npm run typecheck --workspace @datacube/ingestion
npm run test:unit --workspace @datacube/ingestion     # File signature, report, receipt, limits and embedded function
npm run test:db   --workspace @datacube/ingestion     # Requires DATACUBE_TEST_PG_ADMIN_URL (see ../README.md)
npm run generate  --workspace @datacube/ingestion     # Regenerates src/generated/function-source.ts after ingest.py changes. The check verifies it.
```

Run `workers/dispatcher/test/pg/ingestao.test.ts` with `DATACUBE_PYTHON` or `DATACUBE_TEST_PYTHON_IMAGE` (a disposable runtime image container) to exercise the real function and worker end to end. The `armazenamento.yml` job runs `test/integration/ingestao.test.ts` with real SeaweedFS, Polaris and PyArrow. Run `python -I -B connectors/file/tests/test_ingest.py` for offline Python function tests.

## From file to dataset

### 1. Upload

`POST /v1/ingestions?connector&name` accepts raw file bytes with `Idempotency-Key` and an optional `X-Content-SHA256` header. The UI uses [chunked uploads](#chunked-uploads-dat-249) that enter the same path on completion.

The server performs these checks **before writing**.

- The caller needs `ingest` access to the connector. A denial returns 404.
- Oversized files return 422 `quota_exceeded`. If `Content-Length` already exceeds the limit, the server skips reading the body.
- **The content signature determines the type** independently of the extension. A `.csv` file containing ZIP or PDF data, a NUL byte or too many control bytes returns 422. CSV requires text. Parquet requires `PAR1` at both ends.
- A mismatch between declared and received hashes returns 400.

The server computes SHA-256 and **deduplicates** by connector and digest. A matching pending or published upload returns a `duplicate` receipt pointing to the original, without creating another run or object. Failed, rejected and discarded uploads release the digest. The server stages the object, **reads it back** to verify the hash and starts validation. The file stays out of the database. If a subsequent step fails, the server deletes the staged object.

### 2. Validation

The `ingest-validate-*` python-sandbox run has no output dataset. The dispatcher reads the staged object, verifies its hash again and supplies it to the worker after the job JSON (`read_file`). The Iceberg adapter first normalizes Parquet with PyArrow using the `rows` command because the sandbox runs pure Python.

The function reports counts, candidate columns, schema changes, quarantined rows and a digest of accepted rows. The server treats that report as untrusted. It validates structure and consistency and **reapplies redaction**. Only columns declared on the connector can appear, and sensitive values always become `***`.

Rows with a different cell count from the header (for example, an unquoted comma), broken quotes or excessive size **have no sample**. Only the reason and line number appear. Shifted cells can place a sensitive or prohibited value in an allowed column, which name-based redaction cannot detect.

The function also **estimates Parquet size** for accepted rows using a strict upper bound on writer output. If the load output would exceed its budget, validation rejects the file with `saida_grande_demais` (“too large after conversion”). Previously this failure appeared only after the user waited for the load.

### 3. Loading

The `ingest-load-*` run has one output. Its definition specifies the destination dataset and candidate schema. The function repeats validation, compares the accepted-row digest with the validated digest and writes Parquet. The dispatcher also verifies the digest before commit. Publication follows DAT-36 with per-run and per-attempt staging, Iceberg `stage`, logical and physical CAS, receipt and lineage. Each destination processes one load at a time. Waiting loads start automatically in turn.

### 4. Schema changes

A schema change **never publishes automatically**. The upload enters `drift_pending` until a person submits a decision to `POST /v1/ingestions/{id}/drift-decision`.

| Decision | Effect |
|---|---|
| `evolve` | Adds only nullable columns to the same dataset, moving the schema from `1.0` to `1.1`. |
| `new_version` | Creates a **different dataset** with schema `2.0` in place of `1.0`. The earlier dataset remains queryable. |
| `reject` | Discards the upload and deletes the file. |

The connector's `schemaDrift` setting controls the options (`reject`, `nullable_addition` or `new_version`). Columns added by `evolve` or `new_version` start as **sensitive**. Samples hide their values until explicitly reclassified.

### States and reconciliation

From `validating`, an upload can become `rejected` for an invalid encoding or header, too many rows or no valid rows. Other outcomes are `drift_pending` and `ready` (displayed as `publishing`). Ready uploads move through `publishing` to `published` or `failed`. `duplicate` and `discarded` are separate states.

The dispatcher's Data consumer discovers tenants from terminal run events in the outbox and reconciles pending imports under RLS. It writes state, version and lineage, grants read access to the owner, cleans up failed staging and starts the next load. Processing continues without a client and resumes after restarts. Pending imports provide a durable marker without consuming other owners' events. Each round processes up to 100 imports per tenant and honors the restore gate.

For compatibility, a read by the **uploader or decision maker** still triggers reconciliation. A reader of **someone else's** receipt sees the computed state without writing or starting a load.

In the UI, `Create table` opens the new table in Catalog (`#/catalog?table=<catalog.schema.table>&tab=Overview`). The table page tracks validation and publication, then displays the table and sample when the snapshot is ready. Rejections, schema changes and quarantine show the reason. `View upload details` opens the ingestion receipt with state, accepted and quarantined rows, version and schema decision. Duplicates and immediate upload rejections stay on the ingestion screen. Leaving the screen does not interrupt processing.

## Policy (deny by default)

| Operation | Required rule |
|---|---|
| Create a connector | `create` on `connector` and `create` on `dataset` because creation also creates a dataset. |
| Upload a file or decide a schema change | `ingest` on the connector. Admission uses the uploader's or decision maker's Principal and requires `write` on the dataset and `execute` on `pipeline`. Ingestion definitions are `pipeline` artifacts with IDs in the reserved `ingest-*` namespace. Only ingestion registers them. An altered definition never executes. |
| Read a connector or receipt | `read` on the connector. Counts and samples additionally require read access to the destination **dataset**. |

**Load authority.** Every load starts with the Principal recorded on the upload. The service **rereads membership at launch** to use current groups. An expired upload session does not block someone whose access remains valid. Revoked membership or a policy denying `write` or `execute` permanently fails the upload with `failed` and `politica_revogada` and removes the file from staging. Only transient refusals (429/503) leave it waiting. Reading another person's receipt never determines load authority. Readers without `write` cannot cause the upload to fail, and readers with `write` cannot publish it under their own authority.

**Reading a receipt.** Unreadable columns disappear from samples, reasons and schema changes. **Rows hidden by the reader's row filter never appear.** The service can verify the filter only on a present, non-sensitive text column and hides uncertain rows. With a row filter, counts are `null` to avoid revealing hidden rows. Without dataset read access, the receipt omits counts and samples. Inaccessible and missing resources both return 404.

## Limits and configuration

### Formats

Create or modify table accepts CSV, TSV (tab-separated CSV), JSON/JSON Lines, Parquet, Excel (`.xlsx`), plain text, XML and Avro. `dados.imports.file_format` accepts seven stored values (migration `dados/0044`).

- **Plain text.** Each nonempty line becomes a record in the `value` column. Of the additional formats, only plain text allows an encoding choice.
- **XML.** Root children matching the first child's tag become records. Attributes map to `_name`, simple children become columns and text without children maps to `_VALUE`. The connector uses `source` to read these headers under valid column names. Repeated or nested children quarantine the row. DOCTYPE and ENTITY declarations reject the entire file.
- **Avro.** The `Obj` 0x01 container must have a record schema. Supported codecs are null, deflate, snappy, bzip2, xz and zstandard. The sandbox standard library lacks zstandard, so a pure Python decoder handles it without dictionaries, limits output and verifies the checksum. For zstandard, bzip2 and xz the browser shows schema columns only. Logical types provide dates, timestamps and decimals. Nested values appear as JSON text.
- **Format options.** Excel, plain text, XML and Avro require default separators, decimal, thousands and date settings. Other values return 400. Signature checks require `Obj` 0x01 for Avro and textual content for plain text and XML.
- **CSV.** Delimiters can be `;`, `,`, tab or `|`. Decimal and thousands separators can be `.` or `,`, with digit grouping validated. Supported dates are `yyyy-mm-dd`, `dd/mm/yyyy`, `dd-mm-yyyy`, `yyyy/mm/dd` and `mm/dd/yyyy`. Decoding is strict for UTF-8, ISO-8859-1 and Windows-1252. An invalid byte rejects the file. Multiline fields require explicit connector configuration. An unmatched opening quote creates a single quarantined row without consuming the rest of the file.

### Resource settings

Use the **same values** on the API and dispatcher. Short names below share the `DATACUBE_INGEST` prefix.

| Setting | Default | Limit |
|---|---:|---|
| `DATACUBE_INGEST_MAX_FILE_BYTES` | 16 MiB | 16 MiB worker file input |
| `_MAX_ROWS` | 100,000 | 200,000 |
| `_MAX_LINE_CHARS` | 65,536 | |
| `_QUARANTINE_SAMPLE` | 50 | 200 |
| `_OUTPUT_BYTES` | 16 MiB | 16 MiB worker tmpfs |
| `_MEMORY_BYTES` | 256 MiB | |
| `_TIMEOUT_SECONDS` | 120 | |

The load writes one uncompressed Parquet file that must fit `budget.outputBytes`. Both the execution service ceiling (`DATACUBE_RUNS_OUTPUT_BYTES_CEILING`, 16 MiB) and the pool limit apply. The compact pool now permits 16 MiB output. Upgrades raise legacy 1 MiB profiles. Validation rejects oversized conversions with `saida_grande_demais`.

**The two 16 MiB limits in practice.** The entire input enters the worker and the entire Parquet file leaves through tmpfs. For a text-heavy catalog, Parquet is about 3% larger than CSV. Each text value adds four bytes for length, integers take eight bytes and dates shrink. A 15 MiB CSV with about 31,000 items at 500 bytes per row validates, loads and publishes with the defaults. A CSV near 16 MiB passes upload but fails validation with `saida_grande_demais` and publishes nothing. See `workers/dispatcher/test/pg/ingestao-grande.test.ts` with the runtime image, 256 MiB of memory and 16 MiB of tmpfs. Short numeric columns expand more. For example, `1;2;3` becomes eight bytes per value.

Pure Python parsing costs about 200 bytes per cell. A 16 MB catalog peaks at about 135 MB in validation and 170 MB in loading, within the 256 MiB budget. For larger spreadsheets, split the data into files of at most 16 MB each and read them together through Object storage. A single read of several files with the same schema produces one load. A catalog with 260,000 rows requires splitting in any case because `_MAX_ROWS` stops at 200,000.

**Why the limit is below 100 MB.** Every component holds the entire file in memory. Worker input and tmpfs have fixed 16 MiB limits in the `python-sandbox` adapter. Pure Python parsing uses roughly 12 times the file size. The 384 MiB dispatcher container holds input, output and a base64 copy. The Iceberg adapter receives the Parquet file as base64 in JSON with a 256 MiB budget in the native compact profile. Supporting 100 MB would require streaming worker input and output, compressed Parquet, Iceberg `stage` reading from storage directly, multiple files or snapshots per upload and larger memory budgets or a parser that can discard processed cells.

**Column patterns.** `pattern` accepts the subset common to JavaScript and Python, including literals, character classes, `\d \w \s`, `\b`, anchors, grouping, alternation and quantifiers. The maximum length is 200 characters. Evaluation uses `re.ASCII`. Connector creation returns 400 for backreferences, lookahead, lookbehind, inline flags or nested unbounded quantifiers such as `(a+)+`. The contract permits a null `secret` only on a `file` connector. Upload requires storage (`DATACUBE_POLARIS_*`) and returns 503 without it.

## Chunked uploads (DAT-249)

The installation gateway rejects request bodies over 1 MiB. The UI sends 512 KiB chunks, as it does for map regions ([`src/chunked.ts`](src/chunked.ts)).

1. `POST /v1/ingestion-uploads` with `Idempotency-Key` and `{ connector, name, size, sha256? }` opens a session. Before accepting any bytes, it rejects sizes above the contract limit (400) or installation limit (422 `quota_exceeded`), unauthorized connectors (404), invalid names and more than eight open sessions per person (429). Only the session creator can see it.
2. `PUT /v1/ingestion-uploads/{id}/chunks/{offset}` requires `If-Match` and an `application/octet-stream` body. Chunks arrive **in order**. The `offset` equals the number of bytes already received. All chunks except the last are 512 KiB. A larger `Content-Length` rejects the chunk before the body is read. Each chunk goes to object storage staging. The database stores only session data in `dados.ingestion_uploads` with FORCE RLS, including declared size, bytes received, revision and state.
3. `POST /v1/ingestion-uploads/{id}/complete` takes `Idempotency-Key` and optional `If-Match`. It assembles the chunks, verifies the size and declared SHA-256, and returns 400 without creating an upload on mismatch. It then uses the **same upload path** for content detection, deduplication, verified staging and validation. It returns 202 with a receipt and `Location: /v1/ingestions/{id}`. Retries return the same receipt. The chunks are deleted.
4. `DELETE /v1/ingestion-uploads/{id}` cancels the session and removes chunks. Abandoned sessions expire after an hour. Ingestion reconciliation deletes their chunks and marks them `expired`.

After a rejected chunk (409) or dropped connection, the UI reads the session again and resumes at the server's offset. The column preview reads only the first 1 MiB and up to 1,000 rows. The server validates all rows. For CSV, text and JSON Lines, the UI counts rows at file selection and rejects more than 100,000 before upload (DAT-334). The server counts other formats. The table page displays the rejection reason even after a reload because the address includes the upload (`&upload=`).

## Outside this task

- `dedupeKeys` enforces uniqueness **within a file**. A second occurrence goes to quarantine. Appending two different files with the same key publishes both rows. Replacement uses only accepted rows from the new file in the new snapshot. There is no cross-file upsert or last-row-wins merge. Uploading identical bytes twice through one connector does not duplicate data because the digests match.
- General connector editing is outside this scope. The available operations create, read, list and evolve through a decision. Other exclusions are staging file deletion and retention (published files remain snapshot sources), a search index for connectors and uploads, and catalog lineage with the file as an input. Receipts link file → run → snapshot. Catalog lineage events link run → snapshot.
- Published definition signatures serve as platform markers. The artifact registry does not verify them in this phase.

## Table destination (DAT-55)

`POST /v1/connectors` accepts `destination: { catalog, schema, table, mode }`. Names use `[a-z0-9_]` and allow up to 63 characters. `create` (default) rejects existing tables with 409. `use_existing` appends to an existing table with `write` access. `replace` fixes the connector's publication mode to **explicit full replacement**.

Without `destination`, the default is `workspace.default.<normalized-connector-name>` with suffixes `_2`, `_3` and so on for collisions. Explicit destinations require an existing schema. Table creation requires `create` on it, while using or replacing a table requires authorization on its existing dataset. ConnectorSpec returns `destination`, including `mode: replace`. The `new_version` decision repoints the name to the new dataset. Catalog, schema, table and sample routes live in `api/src/modules/catalogs.ts`. Bootstrap creates `workspace.default` and names unnamed datasets (`installation/src/catalog-names.ts`).

## Replacing the same table again

An upload targets the table. In `replace` mode (Add data › Overwrite existing table), the service can reuse **the current user's** existing file connector for that dataset, whether it created the table or handled a previous overwrite. It must have the same classification and be unarchived. The request updates file settings, keys, schema policy and replacement mode, increments the revision and records `ingestion.connector.reuse` in the audit trail.

Only idle connectors qualify. They must have no uploads in progress, open chunked sessions, active Object storage reads or active schedules. Otherwise the service creates a connector. One user's connector is never reassigned to another user. Each upload preserves its effective configuration (`dados.imports.config`), file, receipt and table version in History and Lineage. Table details show keys from the most recently modified connector.

## Full replacement (DAT-58)

`replace` requires `replace_snapshot` or a `write` rule scoped to the exact dataset ID. A generic `write` grant is insufficient, and the authorization cannot include a row filter. Both the person and any delegated service must qualify individually. The server audits authorization at creation or upload, at admission, and immediately before commit or recovery. It rereads current memberships and groups. The immutable definition determines the operation, which passes through the spec and manifest and is also checked against the physical descriptor. The worker cannot choose it.

Validation, optional keys, quarantine and schema decisions follow the ingestion rules above. A new connector also compares the load against the existing table's schema even when the configuration describes the new file. Only a new nullable column qualifies for `evolve`. Other changes require `new_version` if permitted. A file with no valid rows is rejected without emptying the table. An accepted load replaces all rows, so missing rows disappear from the current view.

Staging prepares one Iceberg OVERWRITE snapshot without advancing main. The F1 commit applies CAS and fencing and records the receipt, lineage, event and `catalog.snapshot.replace`. Replay confirms the existing receipt. Recovery records or reverts an orphan using CAS while preserving confirmed history.

See [ADITIVO-DAT-58-overwrite.md](../../docs/contratos/ADITIVO-DAT-58-overwrite.md) for the contract and test limits. This integration leaves DAT-40 pipeline materialization and quality checks disabled.
