# Notebooks (DAT-76)

A notebook is a versioned Transformation document represented by a `notebook` asset in the Workspace tree. It uses Catalog to create, read, revise and version assets without writing Workspace tables. The new `NotebookDocument` leaves the legacy `Notebook` schema intact.

| Route | Body and protocol |
|---|---|
| `POST /v1/notebooks` | `{name,parentId,language,cells}` and Idempotency-Key. Returns 201, ETag and Location. |
| `GET /v1/notebooks/{id}` | `NotebookReadResponse` (legacy or document). The runtime returns the current document with the asset revision as ETag. |
| `PUT /v1/notebooks/{id}` | `{cells,language?}`, Idempotency-Key and asset If-Match. Creates a new version. |
| `GET /v1/notebooks/{id}/versions?cursor&limit` | `{items,nextCursor}`, 1–100 items, default 20 |
| `GET /v1/notebooks/{id}/versions/{version}` | Contents of version `vN` with current asset metadata and revision |
| `POST /v1/notebooks/{id}/executions` | `{version,cellIds?,datasets?}`, Idempotency-Key and asset If-Match. Returns 202, execution ETag and Location. |
| `GET /v1/notebooks/{id}/executions/{executionId}` | Observes runs and committed outputs without mutation. |
| `POST /v1/notebooks/{id}/executions/{executionId}/advance` | `{}`, Idempotency-Key and execution If-Match. Returns 202. |
| `GET /v1/notebooks/{id}/executions/{executionId}/outputs?cursor&limit` | Outputs private to the person running the notebook, 1–100 items |

### Create a notebook

```json
{
  "name": "My analysis",
  "parentId": "AUTHORIZED_FOLDER_ID",
  "language": "python",
  "cells": [
    {"id":"intro","kind":"markdown","source":"# Analysis"},
    {"id":"calculo","kind":"code","language":"python","source":"print('Result')\n2 + 2"}
  ]
}
```

Code cells accept `python` or `sql` and inherit the document language if omitted. Markdown cells have no engine and never run. A document allows 100 cells with unique IDs, up to 100,000 characters per source and 512 KiB for the cells document. Omitting `cellIds` selects all code cells in order. An empty set, unknown IDs or Markdown IDs return 400. Catalog revalidates all declared datasets, up to 16. Client references never determine tenant, workspace or subject.

## Execution and advancement

`executionMode` is always `stateless`. Each cell runs in a separate process on the existing worker. Variables do not carry over. `read_dataset(id)` returns a list of rows and `iter_dataset(id)` yields one row at a time from declared, authorized snapshots only (up to 500,000 rows per table and 64 MiB combined, DAT-336). With a 128 MiB cell budget, a list fits 100,000 rows of 10 columns. Use `iter_dataset` for larger inputs. A live kernel and idleTimeout require future work on leases, revocation, cleanup and tenant, subject and notebook bindings.

Starting execution admits the first cell and increments the notebook revision. The client monitors Location and calls advance with the execution ETag when the preceding cell completes. There is no background advancement. Each advance admits one cell only after the previous cell reaches succeeded. A failed, canceled or expired cell marks the plan failed and skips remaining cells. An active run returns 409. Check the monitor again. Saving later leaves the executing version unchanged.

Python publishes the source as a digest-addressed notebook artifact through Runs, the dispatcher and `workers/python/worker.py`. The sandbox wrapper captures stdout/stderr, the final expression and `display()`. A list of dictionaries becomes a table. Other values become text. The API never executes code. Network, rootfs, user, capabilities, PID and budget limits follow the existing profile. Python receives 128 MiB and SQL receives 256 MiB, with a 30-second timeout, 10 CPU seconds and no egress.

SQL uses only Queries.save/run with internal `sample-notebook-*` IDs and explicit grants per query. The execution service prepares all definitions and grants before the first run to avoid invalidating early cell results during advancement. Internal queries stay out of the public tree and list. Queries resolves table names and rejects queries without a dataset, such as SELECT 1 without a declared dataset, with 400. There is no second engine or parser.

## Integrity and access

The policy service grants the creator revocable read, write and execute permissions. Folder inheritance remains effective even after revoking a direct grant. Denied reads return 404. Durable receipts use the shared Catalog implementation (at least 24 hours). Replay rechecks access before returning. Signed cursors bind tenant, workspace, subject, delegate, purpose, policy, resource, filter and limit.

The sink accepts only runs already bound to the plan. It verifies specDigest, definitionDigest, current user, sources, active run, attempt, lease and fencing. Outputs are insert-only and invisible before commit. The publisher compares the output digest with the commit in the transaction that confirms the run. Reading requires the receipt, matching attempt and fencing token, and checksum. Retries never reuse earlier attempts' outputs. Catalog still publishes and reads SQL results. Reads and replay revalidate all source snapshots, columns and filters. A snapshot change conservatively denies access.

Each cell can return up to 10 fragments. Text is limited to 16,384 characters, tables to 100 rows and 100 columns, strings to 2,048 characters and the envelope to 128 KiB. Python integers outside JavaScript's safe range become strings to preserve precision. Private Python errors include class and message up to 512 characters without a traceback. The same data revalidation applies. When the wrapper catches an exception, its run can succeed while the cell and plan fail with error output. Timeouts and process failures reflect the actual Runs state.

Python outputs remain in notebook storage without a dedicated automatic purge job. They become inaccessible if the asset, subject or sources lose authorization. SQL results inherit Catalog's 3,600-second TTL and strict policyVersion comparison. A global policy change can make them unavailable (404) even if access stays the same. Versions and outputs are immutable to the application role. All four tables enforce ENABLE/FORCE RLS.

## Focused verification

From `platform/`, run `npm run test:unit --workspace @datacube/notebooks` for critical contracts and envelopes. `notebooks/test/pg/notebooks.test.ts` uses a disposable database and API with a test IdP. It covers CAS, RLS, versions, replay, inherited access and revocation, cursors, purpose, retries, fencing and digests.

Set `DATACUBE_NOTEBOOK_DOCKER=1` to enable a lightweight API → dispatcher → sandbox → commit → outputs test in the same file, using one container at a time. `DATACUBE_DUCKDB_LIBS` points to the approved library verified by treeDigest. An explicit two-row fixture supplies the input. Python and SQL use real runtimes. Physical Iceberg stack certification is outside this test.
