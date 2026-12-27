# Volumes (DAT-75)

The Data group uses this package for private files in the existing SeaweedFS/S3 storage. Catalog retains ownership of catalogs and schemas. `describeNamespace` validates the destination. Only `operations.js` was regenerated. Screens remain unchanged.

## HTTP contract

- `GET/POST /v1/catalogs/{catalog}/schemas/{schema}/volumes` lists authorized volumes with pagination or creates one with `{name,comment?}`. The caller's identity determines ownership. POST returns 201, Location and ETag.
- `GET/DELETE /v1/volumes/{id}` describes or deletes a volume. DELETE requires `delete`, creates a tombstone, removes all children logically, aborts uploads and queues object removal. It returns 204.
- `GET /v1/volumes/{id}/entries?path&cursor&limit` lists direct children without totals. An empty or omitted `path` selects the root. The signed cursor binds tenant, workspace, subject, kind, delegation, purpose, policy, filters and revision. It expires within five minutes. The volume list includes nextCursor only when another authorized item exists.
- `POST /v1/volumes/{id}/directories {path}` creates an explicit directory under an existing parent. `DELETE .../entries?path` deletes a file or empty directory without recursion. Directories with children or open uploads return 409.
- `POST /v1/volumes/{id}/uploads {path,sizeBytes,contentType?}` opens a session private to its creator and returns 201, Location and ETag. `GET .../uploads/{uploadId}` returns its revision. Other users receive 404 even with volume read access.
- `PUT .../uploads/{uploadId}/parts/{partNumber}` accepts an octet-stream body and returns the updated VolumeUpload and ETag. `POST .../{uploadId}/complete {parts:[{partNumber,sha256}]}` validates the sequence, actual sizes and hashes before publication. `DELETE .../{uploadId}` aborts the upload and returns 204.
- `GET /v1/volumes/{id}/files?path` returns bounded bytes as an octet-stream attachment with no-store and a checksum. Responses omit URLs, credentials and S3 keys.

Every mutation requires Idempotency-Key. Changes to existing resources require a quoted numeric If-Match. Directory operations, entry or volume deletion and opening uploads use the volume ETag. Parts, completion and abort use the upload ETag.

Opening an upload records the volume revision. Completion checks it again. Any other volume mutation requires aborting and restarting the upload to avoid overwriting a concurrent change. GET the volume to retrieve its new ETag. Completion increments both upload and volume revisions. A part increments the upload revision only.

Receipts last 24 hours and use a canonical digest and transactional lock scoped to tenant, workspace, kind, subject, delegation and operation. Replay checks current access before returning the result.

## Permissions and ingestion source

`READ VOLUME` and `WRITE VOLUME` are permission levels for the volume kind mapped to existing read and write operations. WRITE alone reveals no content. Without READ, access returns 404. Deleting a volume additionally requires delete. Policy publishes the owner's protected grant. Ownership alone cannot replace policy checks on volume operations. Per-item permissions use `volumePermissionTarget` in the existing permissions API, with no separate ACL.

Creation requires schema read access and `create_volume`. Grant `CREATE VOLUME` through the permissions API on a schema or catalog. ALL PRIVILEGES and manage include this operation on both kinds. Only create_volume inherits from catalog to schema through the policy function. SELECT and MODIFY never confer volume read or write access. Installation provisions create_volume for the administrator. Upgrades extend active grants, distinguish missing grants from revoked ones and preserve revocations.

Ingestion consumers use the public `readFile(session,identity,volumeId,path,context)` interface or file GET as the current identity. The bytes can then enter the ingestion owner's public API. Reads reauthorize before and after I/O and confirm the entry still points to the same object. This package provides the authorized source without adding ingestion routes or screens.

## Limits and integrity

Files can be up to 16 MiB, with at most 16 parts of up to 1 MiB each. All parts except the final one must be exactly 1 MiB. An empty file uses one empty part. Uploads expire after one hour. PUT and completion reject expired uploads. Workspaces allow up to 16 open uploads. Each volume permits 10,000 entries and 256 MiB of published data. Replacement reserves the entire new size before releasing the previous entry.

Relative paths allow up to 1,024 characters. They cannot contain empty segments, backslashes, control characters, percent encoding or dot and double-dot segments. Prefix comparisons are literal and never use LIKE.

The server generates immutable keys scoped to tenant, workspace, volume, upload and attempt. Replaced parts and previous files remain untouched. The metadata transaction publishes the complete file, receipt and audit together. Rollback preserves all previously referenced objects. S3 reads stream with a hard cap enforced before allocation and verify size and hash.

`dados.volume_cleanup` queues cleanup in the transaction that removes the reference. After COMMIT, the API attempts a batch of up to 16 objects with a two-second deadline in a second transaction scoped to tenant and workspace. SKIP LOCKED prevents duplicate work. Any remaining reference in entries or parts prevents key deletion. Failed cleanup stays queued until a new mutation or replay retries it. S3 unavailability cannot reverse a committed logical deletion.

### Administrative recovery

There is no public recovery endpoint. The maintenance process must use the real Database, S3 and Catalog configuration and call `db.withTenant(tenant, s => volumes.drainCleanup(s, workspace, volumeId))` in batches until the volume's queue empties. Use only the tenant, workspace and volume from the owner's queue. Never accept a physical key from a user. No scheduled job was added to the reserved subsystem. If there are no subsequent calls, pending cleanup requires this recovery procedure.

Objects from attempts whose COMMIT failed before a reference was confirmed can remain orphaned. Future GC work must inventory the dedicated prefix and check entries and parts. Never delete by age or prefix alone without verifying references.

## Persistence and tests

Migrations dados/0020_volumes.sql and dados/0021_volume_permissions.sql add five tables. Each enforces ENABLE/FORCE RLS and has a separate canonical storage registration. Existing migrations remain unchanged. Migration 0020 was corrected before publication after application only to disposable databases.

Focused tests in `test/unit/paths.test.ts` and `test/pg/volumes.test.ts` cover successful and denied HTTP requests, tenants and subjects, public grants, CAS, checksums, rollback after S3 operations, private pagination, revocation during I/O, cleanup and retry, bootstrap, upgrades and revocation. They use real PostgreSQL 18.3 with datacube_app and a signed test IdP. In-process FakeAws checks the SigV4 protocol. SeaweedFS qualification and a visual walkthrough on an installed system remain separate frontend and integration work.
