# v1 addendum — pipelines and materialization (DAT-40)

This proposal calls for two independent reviews. It cannot enable capabilities missing from the executor. When the proposal was written, DAT-39 was still under review and the main branch supported only Python functions with append-only publication.

## Compatibility and HTTP

`PipelineVersion` preserves existing fields and values. The inline step becomes an equivalent `PipelineStep` with optional `runtime`, `bindings`, `materialization`, and `quality` fields. The public enum remains `sql | notebook | visual | connector`. Python uses kind `notebook` and an artifact with language `python`. The backend always emits `revision`. It remains optional in the schema for compatibility with older test vectors. The legacy schema retains `visual` and `connector`, but the runtime rejects both with 422.

New commands require `Idempotency-Key`. Commands targeting an existing resource also require a strong numeric `If-Match`. Creating, editing, or publishing a version returns 201. Starting or advancing an execution returns 202 with a GET monitor for the same `PipelineExecution`. GET never triggers a step. A `draft` can be edited with compare-and-swap (CAS). A `published` version is immutable, with PostgreSQL trigger enforcement. Revision numbers are global to the pipeline, even when edits to older drafts are interleaved.

`GET /v1/pipelines` returns a `PipelinePage` containing the latest version of each authorized asset. `GET /v1/pipelines/{id}/runs` returns a `PipelineRunPage` containing the current subject's invocations, with F1 runs in `steps[].run`. Both responses contain exactly `{items, nextCursor}`. The `nextCursor` value is an opaque string or null. Neither response includes a `page` envelope, a raw total, or a count of inaccessible items.

The limit ranges from 1 to 100 and defaults to 20. A signed cursor is valid for 10 minutes and binds the route or pipeline, limit, tenant, workspace, subject, groups, purpose, and policy version. Lists use offset pagination with stable ordering by pipeline ID, or by descending date and ID for history. Reads are consistent within each request. The collection may change between pages.

The server rejects cycles, duplicate IDs or dependencies, unknown predecessors, and bindings without a dependency. References outside the tenant or workspace return 403. Publication validates immutable artifacts, exact output and schema matches, and the existence and authorization of pinned snapshots. Each step uses `RunsService.submit` in the current session transaction, following the same admission rules as `POST /v1/runs`. A binding resolves only the `SnapshotRef` from a confirmed `CommitReceipt`. Subsequent steps never read from a mutable head.

## Materializing the current view

The producer is the step's immutable Python or SQL artifact, pinned by the published version. For MODEL, it produces the **complete contents** of the current view, including every row that should remain. The step declares **`replace_snapshot`** in `PipelineStep.materialization` with nonempty `keyColumns` and `digestVersion` set to `typed-rows-v1`.

Omitting a key removes the row from the next view. Null or duplicate keys invalidate the entire load. There is no implicit merge, silent deduplication, or last-row-wins behavior. A key-based merge would require its own explicitly versioned contract, which is still missing.

For example, start with a snapshot containing P-1, P-2, and P-3. The next complete load includes P-1, an updated P-2, and P-4. The new view retains P-1, changes P-2, adds P-4, and removes P-3. The publisher must replace all previous files in the new Iceberg snapshot using CAS against the expected base while keeping the previous snapshot readable. Readers must never see partial preparation. A base conflict, revocation, cancellation, or failure must preserve or restore the previous pointer through the F1 fencing and recovery protocol. Replaying the request confirms the same receipt and event without creating another snapshot or projection.

### Content digest

`ContentDigest` represents the complete typed content. Compute SHA-256 over the canonical representation of `{version, schema, keyColumns, rows}`. Sort rows by comparing the UTF-8 bytes of their canonical representations. Values follow `TypedValue`, with integers and decimals encoded as text. The typed representation is part of the producer version. Preserve it without converting to floating point.

Scan order, run, attempt, file names, and Iceberg IDs are excluded from this digest. `SnapshotRef.digest` and `metadataDigest` remain physical metadata. They cannot establish content determinism. Adding `contentDigest` to F1 receipts requires the explicit integration change below.

### Quality rules

Quality belongs to the published definition. Each `not_null`, `unique`, or `min_rows` rule has an `id` and a mode of `block | quarantine | warn`. Rules evaluate the entire load before CAS or publication.

| Mode | Outcome |
| --- | --- |
| `block` | Prevent publication. |
| `quarantine` | Keep the current view unchanged. Store the candidate and report in a private area with retention controls and an ACL. |
| `warn` | Publish with warnings. |

Blocking takes precedence over quarantine, which takes precedence over publication. Reports contain rule IDs and exclude data samples. Schema and key errors are integrity failures that reject a load even in `warn` mode. Preparation accepts up to 20,000 rows and 2 MiB. It rejects oversized loads without truncation.

## Implementation and pending integration

The pipelines package provides `prepareMaterialization` and `publishMaterialization`. They validate the schema and keys, compute the digest, and evaluate quality before calling the replacement port. The unit test uses an in-memory port and **does not verify Iceberg, projection, or physical rollback**.

At this stage, a version requesting materialization or quality remains a draft and returns 503 on publication because the dispatcher cannot yet carry or enforce these guarantees. SQL also returns 503 before creating a run. The legacy path without these fields still appends and cannot meet DAT-40 MODEL requirements.

The dispatcher owner must integrate the following changes.

1. Add a materializable SQL producer after DAT-39, with declared output and schema.
2. Bind the operation, keys, and rules to the definition digest in `ExecutionSpec` and the staging manifest. The worker cannot choose them independently.
3. Replace snapshots with dedicated `replace_snapshot` authorization, F1 CAS, fencing and revert behavior, and quality checks before physical publication.
4. Include `ContentDigest` and warnings in receipts. Persist private quarantine with retention, ledger tracking, and an ACL.
5. Project the confirmed event into Ontology, including removal of omitted keys.

Advertising a capability while continuing to append is insufficient. The required integration test must cover the transition from P-1/P-2/P-3 to P-1/updated P-2/P-4 through real snapshots and projections, idempotent replay, rollback, freshness, and the absence of partial publication. Two real Python/SQL runs with the same input and version must also produce identical `contentDigest` values. Coordination and preparation tests alone cannot establish completion of DAT-40.

## Ownership and deletion

`pipeline` owns `transformacao.pipelines`. `pipeline-execution` owns `transformacao.pipeline_executions` for coordination only. Foundation retains responsibility for logs, attempts, leases, fencing, commits, and lineage. The tables enforce FORCE RLS, participate in cold backups, and consult the ledger on reads.

The catalog asset retains its name, authorized search, and deletion behavior. Resuming an invocation requires the current subject and policy. The first confirmed receipt stays linked to the invocation even after the F1 idempotency window expires.
