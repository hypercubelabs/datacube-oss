# v1 addendum — replacing a table during ingestion (DAT-58)

`POST /v1/connectors` accepts `destination.mode: replace`. The destination must exist. Both inaccessible and missing destinations return 404. Creating the connector records its fixed operation and exposes it in `ConnectorSpec`. The existing table stays unchanged until an upload passes validation and schema review and publishes a complete new snapshot. The `create` and `use_existing` modes retain append behavior.

The immutable Python ingestion definition declares the physical `replace_snapshot` operation in its outputs. Admission pins `ExecutionSpec.outputs[].operation` and the base snapshot. The dispatcher passes the operation to the staging step and manifest. Commit compares the manifest with the spec and the descriptor with the request. A missing operation in older artifacts, specs, or manifests still means append. Unknown values are rejected. The engine must advertise both `replace_snapshot` and `snapshot_cas`. Append support alone cannot enable replacement.

## Authorization and integrity

- Replacement requires `replace_snapshot` or a `write` grant targeted at the dataset ID. A `write` rule for the entire dataset type does not grant replacement. A row-filtered authorization cannot delete the complete view. Under delegation, each subject needs one of the accepted permissions, and the effective purpose and scope are the intersection of their grants.
- Authorization is checked at connector creation, upload, load admission, and commit or recovery. Automatic loading preserves delegation and reloads memberships. Replacement also refreshes the human user's membership and groups before publication. Transactional audit covers `policy.check`, `ingestion.connector.create`, `ingestion.upload`, `ingestion.publish.start`, `catalog.snapshot.replace`, receipts, lineage, and F1 recovery events. The audit trail records only payload digests.
- The file must meet existing format, size, optional key, quarantine, and digest validation rules. Key checks apply only to the incoming file. They never merge rows into the previous snapshot. Duplicate rows follow existing quarantine rules without last-row-wins behavior. A file with no valid rows is rejected. The published load contains exactly the accepted rows from that file.
- The report also compares the existing table's schema so creating another connector cannot bypass drift checks. The connector policy retains explicit decisions. Use `reject`, `evolve` for nullable additions, or `new_version` when permitted. A new required column cannot use `evolve`. As before, `new_version` creates a separate dataset and moves the name after confirmation.

## Publication and history

Suppose the current snapshot contains P-1, P-2, and P-3. A file with P-1, an updated P-2, and P-4 produces a snapshot containing exactly P-1, the updated P-2, and P-4. The previous version stays in history and remains readable through its pinned snapshot. There is no cross-version deduplication or selection based on physical scan order.

PyIceberg prepares a single OVERWRITE snapshot. Within one manifest list, it removes all live base files from the new view and adds the candidate's files. Preparation leaves `main` and the previous files untouched. Compare-and-swap (CAS), fencing, leases, cancellation, and logical registration follow the existing F1 protocol. PostgreSQL commits the receipt, version, lineage, and event together. Product readers, including SELECT and Sample Data, use the confirmed `SnapshotRef`.

PostgreSQL and Polaris do not share a distributed transaction. If physical CAS succeeds but logical confirmation fails, the attempt remains recoverable. The reconciler rechecks authorization and either registers the same snapshot or uses CAS to restore the orphan's parent before abandoning the attempt and cleaning up. An external reader that ignores product receipts may see the temporary physical advance. The guarantee covers complete snapshots and the confirmed logical view. Replay creates no additional version or event. Candidate cleanup preserves confirmed history.

## Focused tests and limits

- `connectors/file/tests/test_ingest.py` covers loading the entire new file, its digest, optional key checks, and quarantine in a network-isolated container limited to 256 MiB.
- `adapters/engines/iceberg-publisher/tests/test_replace.py` uses real Parquet files, manifests, and PyIceberg scans on temporary storage. An in-memory catalog applies real requirements and updates. The test checks exact contents, invisible preparation, readable history, CAS conflicts, and legacy append in a network-isolated 256 MiB container.
- `workers/dispatcher/test/pg/overwrite.test.ts` uses a disposable 256 MiB PostgreSQL instance and actual service, HTTP, and dispatcher code. Python, DuckDB, and Parquet run in network-isolated 256 MiB containers, one at a time. Coverage includes SELECT and the Sample Data endpoint, replay after a lost response, dedicated permission and explicit write grants, drift, stale bases, and reversal after revocation. **S3, Polaris, stage, and scan use explicit test doubles.** The reader double receives rows from the connector's real Parquet output.

These tests do not certify the entire PostgreSQL → S3/Polaris → Iceberg integration or the installation's visual workflow. This addendum leaves the frontend, distribution, and installation on port 8470 unchanged. Its scope is file ingestion only. DAT-40 integration for MODEL, quality, contentDigest, and projection remains pending.
