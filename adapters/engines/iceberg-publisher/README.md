# Datacube Iceberg adapter (DAT-33)

The Python snapshot adapter uses PyIceberg 0.10.0, PyArrow 21.0.0 and Python 3.12.11, with the wheel versions and hashes from F0 (`spikes/data`, ADR-03). The adapter **writes files and prepares descriptors**. [PolarisSnapshotPublisher](../../../platform/README.md#storage-dat-33) in TypeScript publishes the snapshot through a compare-and-swap on the `main` reference.

```sh
python -m datacube_iceberg stage  < pedido.json   # Write attempt data, manifests, manifest list and stage.json
python -m datacube_iceberg scan   < pedido.json   # Return a snapshot as NDJSON rows of TypedValue
python -m datacube_iceberg rows   < pedido.json   # Return compact NDJSON from an uploaded Parquet file without a catalog (DAT-38)
```

## Stage a snapshot

`stage` loads the dataset's Polaris table or creates it on the first commit. It verifies that `main` points to the expected snapshot and evolves the schema if required by the logical schema. It appends rows using the **physical snapshot ID** assigned by `naming.py` and writes to the table's `data/runs/<run>/<attempt>/` and `metadata/runs/<run>/<attempt>/` directories. The adapter's catalog captures PyIceberg commit requirements and updates for publication by TypeScript. The result includes `metadataDigest`, the canonical SHA-256 of the descriptor contents, for `SnapshotCommit`.

A `stage` request includes `dataset` (`tenantId`, `workspaceId`, `id`), `runId`, `attemptId`, `snapshotId` (logical), `expectedSnapshotId` (logical or `null`), `schema` (`LogicalSchema`) and exactly one payload.

- `rows` contains lists of `TypedValue` in column order.
- `parquet` contains the sandbox's base64-encoded Parquet file (DAT-36). PyArrow reads this user-generated content. Columns, order, types and required fields must match the declared schema exactly. The adapter checks them before any side effect. A mismatch returns 6 and creates or writes **nothing**.

Certified types include string, 64-bit integer, decimal, boolean, date, UTC timestamp and binary. The adapter rejects `geometry` and other time zones. Each attempt can write up to 256 files, matching the publisher's limit. Above that limit, `stage` stops before writing the descriptor and leaves previously written files for `discardAttempt` to remove.

| Exit code | Meaning |
|---:|---|
| 0 | Success |
| 1 | Other failure |
| 2 | Configuration error |
| 3 | Unexpected base. The output includes the current logical ID. |
| 4 | Attempt already staged |
| 5 | Snapshot missing |
| 6 | Parquet schema mismatch |
| 7 | Size limit exceeded |

Set `DATACUBE_POLARIS_ENDPOINT`, `DATACUBE_POLARIS_CATALOG` (default `datacube`), `DATACUBE_POLARIS_CREDENTIAL_FILE` (`{clientId, clientSecret}` JSON for the `publisher` principal) and `DATACUBE_STORAGE_ENDPOINT` (S3). File access uses table-scoped credentials issued by Polaris (`vended-credentials`), as in F0.

### Stream large tables with `stage-lines` (DAT-345)

For large tables written by the platform, send the request without `rows` or `parquet` on the first line, then one record per line, then `{"rows": n}`. A missing or incorrect final count aborts staging so an interrupted producer cannot publish a partial snapshot. The adapter converts batches of 2,000 rows and writes a Parquet file every 100,000 rows or 32 MiB. Memory stays bounded for tables of up to 500,000 rows.

### Memory limits (DAT-36)

The adapter processes user data inside the dispatcher. Before reading any page of a `stage` Parquet file, it checks the footer for limits of 500,000 rows, 256 columns, 1,024 row groups and 64 MiB uncompressed. A 1 MiB zstd file can declare gigabytes of data. Because the footer can be inaccurate, the adapter also tracks actual bytes and rows while reading batches.

`scan` reads batches up to the request's `maxRows` and `maxBytes`. The dispatcher requests 20,000 rows and 2 MiB for Python engines, and 500,000 rows and 64 MiB for SQL queries in streaming `compact` mode. On startup, `DATACUBE_ADAPTER_MEMORY_BYTES` sets `RLIMIT_DATA`. The dispatcher default is 3 GiB. The compact profile overrides it with 256 MiB on native AMD64 and 512 MiB under ARM64 emulation. `MemoryError` and size violations return **7** (`too_large`). The dispatcher treats this as a deterministic run failure and skips the three infrastructure retries.

### Read uploads with `rows` (DAT-38)

The standard Python sandbox lacks PyArrow, so the dispatcher opens an uploaded Parquet file here before the ingestion function (`connectors/file`) validates it. The request specifies `parquet` (base64), `maxRows` and `maxBytes`. Output starts with `{"columns": [...]}` containing the logical schema types, followed by one JSON array per record. Integers, decimals, dates and timestamps use text. Booleans remain booleans, binary uses base64 and missing values become null. Timestamps without a time zone use UTC.

The adapter applies the same footer checks, batched reads and memory limits as `stage`. Exit codes are 0 for success, 6 for unreadable files or unsupported types and 7 for size violations.

## Dependencies and tests

- `requirements.lock` preserves the F0 lock entries except `boto3`, `botocore`, `s3transfer` and `jmespath`. F0 used these to observe S3 and STS. This adapter accesses S3 through PyArrow. On Linux AMD64 with CPython 3.12, run `pip install --require-hashes --only-binary=:all: --no-deps -r requirements.lock`. A test in `distribution/test` compares each entry with the F0 lock.
- `requirements-test.lock` adds only `sqlalchemy` for PyIceberg's in-memory SQL catalog.
- Set `PYTHONPATH` to the wheels and `src` and run `python -m unittest discover -s tests`. Tests cover creation, appends, reads, two concurrent appends from one base (one meets the Iceberg requirement and the other retries), schema evolution and rejected types. TypeScript shares the `tests/vectors/` cases for names, IDs and digests. The publisher parser checks `descriptor-sample.json` generated by this adapter. The `armazenamento.yml` job exercises live Polaris and SeaweedFS services.
