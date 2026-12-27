# Python sandbox engine (DAT-34, A06)

`python-sandbox` implements `EngineAdapter` v1 for sandboxed Python functions. [adapter.json](adapter.json) defines the engine. The installer calls `registerEngine` to register it in `fundacao.engines`. The dispatcher and Docker proxy use this file to determine the allowed image, command and limits.

## Declared capabilities (`engine`)

| Field | Value |
|---|---|
| `dialect` | `python`, also the `engineCapability` of `ExecutionSpec` |
| `methods` | `capabilities`, `validate`, `submit`, `status`, `cancel`, `collect` |
| `types` | `string`, `decimal`, `integer`, `boolean`, `timestamp`, `date`, `binary`, `geometry`, `null` (parameter `TypedValue` types) |
| `tableOperations` | `read`, `append`, `snapshot_cas` (DAT-36). The engine **reads input datasets** page by page under the principal's policy and **returns Parquet tables**. At commit, the platform's Iceberg adapter publishes a snapshot by compare-and-swap. User code never writes directly to the table. |
| `streaming`, `gpu` | `false` |
| `udf` | `true` (user-supplied function code) |
| `isolation` | `sandbox` in a regular container. See the [worker limits](../../../workers/README.md). Compact mode is a lab environment. |
| `runtimeDigest` | `sha256:c00fc7b4...`, the digest of the `python@sha256:...` 3.12.11 image from the F0 matrix (ADR-03) |

## Runtime and sandbox (`runtime`, `sandbox`)

The adapter requires a digest-pinned image and rejects mutable tags. It mounts `workers/python` read-only at `/opt/datacube-worker` and runs `python -I -B /opt/datacube-worker/worker.py` as `10001:10001`. Limits are 32 processes, a 16 MiB `noexec` tmpfs at `/tmp`, one CPU, up to 2 GiB of memory (subject to the run budget) and 1 MiB of input. The container uses network `none`, a read-only root filesystem, no capabilities and `no-new-privileges`. See `buildCreateBody` in [docker-policy.ts](../../../workers/dispatcher/src/docker-policy.ts).

## Function execution

The engine runs a published `action`, `notebook` or `pipeline` definition from `fundacao.artifacts` with a body such as the following.

```json
{ "language": "python", "entrypoint": "main", "source": "def main(parameters, secrets):\n    return {...}\n", "secrets": [ { "provider": "local", "id": "db-password", "revision": "1" } ],
  "outputs": [ { "dataset": "vendas-totais", "schema": { "schemaVersion": "v1", "columns": [ { "name": "regiao", "type": "string", "nullable": false }, { "name": "total", "type": "integer", "nullable": false } ] } } ] }
```

- `parameters` is a dictionary of converted `TypedValue` entries. For example, `integer` becomes `int`, `decimal` becomes `Decimal`, `timestamp` becomes `datetime` and `binary` becomes `bytes`.
- `secrets` contains only the SecretRefs declared by the definition. The attempt capability delivers them as UTF-8 text.
- The function must return JSON within `budget.outputBytes`. Calls to `print` go to stderr, which the supervisor discards.
- Admission rejects source code, parameters and secrets that together exceed the 1 MiB worker input limit.

Function errors return `failed` (422), including conversion errors such as a timestamp with second 60 or an integer longer than 4,300 digits. Excess memory, CPU or output returns `failed` (429). Exceeding the time limit returns `expired` (409). None of these outcomes creates a receipt or retry.

External termination (exit 137 without an out-of-memory event) and infrastructure failures can trigger a new attempt. Exit 137 allows **one retry** because a malicious function can cause that exit by terminating its own supervisor. A second exit 137 on the same run counts as a function failure (`failed`, 422). Unrelated infrastructure failures, such as Docker downtime, do not count toward this limit.

| Worker exit code | Meaning |
|---:|---|
| 0 | Success |
| 10 | Function error |
| 11 | Result too large |
| 12 | Invalid job (dispatcher failure) |
| 14 | Memory limit |
| 15 | CPU limit |

### Input and output tables (DAT-36)

Optional **`outputs`** declares the target dataset and its logical schema. F1 accepts at most one output. The dataset ID doubles as the filename and must match `[A-Za-z0-9_-]{1,64}`. Certified types are `string`, `integer` (64-bit), `decimal` (precision up to 18), `boolean`, `date`, UTC `timestamp` and `binary`. Admission checks `write` access to outputs and `read` access to inputs, verifies dataset existence and rejects any output that is also an input. It records the approved set in `ExecutionSpec.outputs`. Commit publishes only those entries.

The dispatcher reads dataset snapshots from `ExecutionRequest.inputs` under the current policy and supplies them with the job. Functions have two additional helpers.

- `read_dataset(dataset_id)` returns a list of dictionaries mapping permitted column names to Python values.
- `write_parquet(dataset_id, columns, rows)` writes `<id>.parquet` to tmpfs. `columns` is a list of LogicalColumn definitions and `rows` contains sequences of Python values.

This aggregation example preserves field names from the test fixture.

```python
def main(parameters, secrets):
    rows = read_dataset(parameters["entrada"])
    totals = {}
    for row in rows:
        totals[row["regiao"]] = totals.get(row["regiao"], 0) + row["valor"]
    columns = [{"name": "regiao", "type": "string", "nullable": False}, {"name": "total", "type": "integer", "nullable": False}]
    write_parquet(parameters["saida"], columns, sorted(totals.items()))
    return {"grupos": len(totals), "linhas": len(rows)}
```

### Output protocol

After success, the supervisor reads `*.parquet` files from tmpfs without following symbolic links. An invalid name or non-regular entry counts as a function error. It writes `FILE <name> <size>` frames and file bytes to stdout, followed by a final line containing `result` and a `files` summary (name, size and SHA-256). The dispatcher verifies this summary. Files and results share `budget.outputBytes`. More than 256 files or too many bytes produce `output_limit` (11).

The [Parquet writer](../../../workers/python/dcparquet.py) uses the standard library because the runtime image lacks PyArrow. It writes PLAIN values with GZIP compression, one page per 10,000 rows and one row group. A row iterator lets it keep memory usage proportional to compressed file size. [The interoperability test](../iceberg-publisher/tests/test_sandbox_parquet.py) opens the output in PyArrow. The Iceberg adapter's `stage` rejects a mismatch with the declared schema using exit code 6.

The run `budget` includes `memoryBytes` (container limit), `cpuMillis` (CPU consumed, converted to `RLIMIT_CPU`), `timeoutSeconds` (wall time enforced by the dispatcher), `outputBytes`, `inputBytes` (parameter size) and `egressHosts` (always empty because the engine runs offline).
