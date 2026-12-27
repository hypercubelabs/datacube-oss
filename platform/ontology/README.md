# @datacube/ontology (DAT-41, A09)

The Ontology group owns object types, objects, relationships and dataset-to-object projection. Source code lives in `src/`, migrations in [`db/migrations/ontologia`](../db/migrations/ontologia/0001_ontologia.sql) and routes in [`api/src/modules/ontology.ts`](../api/src/modules/ontology.ts). Each operation runs in the tenant transaction with the Principal resolved on the server. The policy decision, effect, search index update and audit entry share that transaction.

```sh
cd platform
npm run typecheck --workspace @datacube/ontology
npm run test:unit --workspace @datacube/ontology      # IDs, derived properties, typed values, ObjectWrite and RevisionWrite vectors
npm run test:db --workspace @datacube/ontology        # Requires DATACUBE_TEST_PG_ADMIN_URL (see ../README.md)
```

## Reads for Ontology Manager and Object Explorer (DAT-59)

`GET /v1/object-types` lists `ObjectTypeSummary` records with `publishedVersion` and an authorized `objectCount`. `GET /v1/object-types/{id}` adds `versions: {items, nextCursor}`. The `limit/cursor` parameters paginate the history in descending order. Creating an immutable version also publishes it in the current model.

`GET /v1/objects?type=<id>&q=&limit=50&cursor=...` lists all visible fields in the current version, ordered by ID. Search uses a case-insensitive literal substring match on visible property values and excludes hidden columns. `ObjectRecord.state` exposes recalculated freshness (`fresh/stale`) and object states.

`GET /v1/objects/{id}/relations` lists live inbound and outbound relationships authorized at both ends. Projected relationships also require visibility of the source key. SQL applies policy, row filters, tombstones and ledger checks before limiting the result or determining the next page. It returns no count of hidden relationships.

Publishing a version with key-based links reconciles relationships for existing materialized objects in the version transaction. It requires no new snapshot or manual reprojection (DAT-111). The same routine projects new objects, serialized by the type lock. Null and empty keys create no relationship. Publication still requires full read access to the source dataset and read access to the target types. Reading relationships still requires both endpoints and the key column. `platform/api/test/pg/ontology-links.test.ts` tests HTTP behavior with disposable PostgreSQL.

Lists return `{items, nextCursor}` with limits from 1 to 100 and a default of 50. Cursors bind purpose, session, delegation, policy and query. Offset pagination allows concurrent writes. No tables or migrations were added. DAT-59 defines the contract and HTTP procedure. Run `platform/api/test/pg/ontology.test.ts` one file at a time using a disposable PostgreSQL instance capped at 256 MiB.

## Type metadata and groups (DAT-66)

Type and version creation accept `displayName`, `pluralName`, `description` (up to 2,000 characters), `icon` (closed enum), `color` (`#RRGGBB`) and `groups` (distinct IDs of existing workspace groups). Reads include these fields in the published version and history. Omitted fields retain their current values on new versions. Older versions receive defaults at read time without rewriting them. The version transaction still grants read access to the owner, even if the creator has only administrative `create` permission with no columns.

Each property can specify `valueFormatting`, similar to Value formatting in Foundry. Currently the only option is `{kind: 'currency', currencyCode, notation}` with an ISO 4217 code chosen by the modeler and `standard` or `compact` notation. Only `integer`, `decimal` and `double` accept this setting. Other types return 400. Formatting affects display only. Stored values, queries and Actions remain unchanged, and unformatted numbers appear without a currency.

`GET/POST /v1/object-type-groups` and `GET /v1/object-type-groups/{id}` manage groups with names and descriptions. Creation requires a `create` policy on `object-type` and idempotency. Reading metadata requires workspace membership. Type groups are separate from identity groups and confer no type access. Their table enforces FORCE RLS. Both service and trigger reject missing or cross-scope references.

`GET /v1/object-types?q=&group=` searches the current ID, name, plural and description and filters by group before pagination. The cursor binds the combined filters. DAT-66 documents the contract, defaults, authorization and tests.

## Action edits (DAT-108)

The internal actionObject interface authorizes column and row reads and writes and locks readSet objects. authorizeActionEdits validates the entire set, including endpoints and implicit links. applyActionEdits creates, changes or deletes objects and links in a savepoint with index updates, outbox entries and auditing. Simulation rolls back effects before returning the preview. The action_origin column of objects distinguishes projection, local creation and local deletion. Reprojection preserves local objects and never revives business deletions. The privacy ledger remains independent.

Link and unlink operations lock both endpoints. Before deletion, current links and their revisions must match the preview after accounting only for edits by earlier rules in the same Action. Objects discovered during deletion are never edited silently.

## Model

### Types and ownership

Each `ObjectTypeVersion` is immutable. The highest-numbered version is current. Creating the next version uses compare-and-swap with If-Match set to the version number the caller read. Each property has an **owner**.

- `source` comes from a dataset column. Projection can change it, and an Action edit can override the table value (DAT-245 below).
- `operational` accepts local writes using If-Match on the object's revision.
- `derived` uses a predefined function, `days_between` or `is_after`, recomputed on each projection and write. It never accepts writes. The contract exposes only the expression digest.

A **new version** can add or remove properties. It cannot change an existing property's type or owner, the identifier property or the source dataset. Create a separate type for another dataset. Validation checks **every** previous version containing that property. For example, after adding `note` as text and removing it, reintroducing it as an integer fails. Source property nullability must stay fixed. Reprojection inherits an operational value only when the current column accepts it. Otherwise it becomes null, ensuring history recorded before this rule cannot break projection.

**Type creators** need full read access to the source dataset. Any row filter on that access prevents creation because projection publishes rows under the type's policy and restricted readers must not expose them.

### Objects, relationships and projection

- **Objects** use `<type>:<key>` or `<type>::<hash>` when the key exceeds the identifier limit. The revision increases on changes to the object. The `ObjectRef` (revision and source snapshot) changes only when the object does. An unchanged object keeps its reference across dataset snapshots.
- **Declaring relationships** requires read access to the target type. An inaccessible or missing target returns the same 404. This also applies to `restrict`, which prevents removal of target objects.
- **Projected relationships** have the same name as a source property containing the target key. Projection creates and maintains them with `one` cardinality. Other relationships use manual `linkObjects` and `unlinkObjects` operations and support `one` or `many`. A partial database index enforces `one`. A 409 for an existing link discloses its existence to the source writer without identifying the target. Both linking and unlinking require target read access, so `removed` cannot disclose hidden relationships.
- **Target removal** with `restrict` is blocked. The object remains `inconsistent` while live references exist. With `unlink`, removal deletes the relationship. With `tombstone`, it retains the relationship as history.
- **Projection** starts when the outbox event `dataset.snapshot_committed` triggers `projectPending`. A UNIQUE constraint on `projection_runs` ensures one projection per event and type pair. Each event prompts a fresh look at the dataset's **current** snapshot, so repeated, late or out-of-order events produce the same state. Unchanged source rows retain their revisions, operational values survive and missing rows become tombstones.
- **Freshness** uses `watermark`, the commit time of the projected snapshot. An object is `fresh` if the last run used both the current snapshot and type version, otherwise `stale`. The object itself can be `inconsistent` or `tombstone`. Projection takes one transaction, so `processing` is unused.

## Policy

The policy resource is `object-type` with the type ID. `allowedColumns` lists permitted **properties**. The `rowFilterDigest` identifies a catalog `RowFilter` whose column is a property. Without a published type rule, nobody can read the objects, including the creator.

**Read permission must cover the identifier property.** The object ID contains its key. If the property is hidden, queries, lookups by ID, counts, facets, relationships and type definition reads return 403 and expose no keys. Checks run before selection, filtering, ordering, counting, faceting and pagination. Hidden and missing properties both return 400. Hidden and missing objects both return 404. **Access does not propagate.** Reading an Order gives no access to its Customer. Reading a relationship requires both endpoints and the key property. The contract provides no masking field, so inaccessible properties are **omitted**.

### Search

For `GET /v1/search`, the Foundation service **never reads the ontology schema**. Ontology writes the object's authorization requirements to the index (`fundacao/0007`). These specify the governing type, required identifier property, absence of a row filter and the live-check name. The index lacks the values needed to evaluate row filters, so search hides uncertain matches. Use `objects:query` for these cases.

`searchFields` in `src/search.ts` collects nonempty text properties from the current type version, up to 1,000 characters each. Projection, writes and Action edits store this text in `search_fields` on the same index entry. Matching and sorting use only properties the subject can read, ignoring case and accents. Search never returns their values. Migration `ontologia/0024` automatically populates text for previously indexed objects during an upgrade. `rebuildSearchIndex` rebuilds types and objects through the same mechanism.

The API registers this package's `liveObjects` implementation with `createSearchService({ live: { object: ... } })`. Given the IDs on the page, it removes tombstoned objects and objects whose object, type or source dataset appears in the ledger. Without a registered check, no objects appear.

Both the database (`search_index_authorizer` CHECK) and search service (`indexAuthorizers`) enforce a **closed list of index authorizers**. An `object` entry requires the `object-type` matching its own type (the part before the first `:` in its ID), the identifier property, no row filter and a live check. No other resource type can record authorization. This prevents an indexer from writing a permissive high-revision entry that would block correction by the owner. If the live check removes items, search reads additional blocks to fill the page. After five blocks it returns a partial response (`partial = true`) with a cursor. Stale index entries cannot disclose unauthorized objects.

### Source references, counts and cursors

- **Opaque dataset references.** Readers without a read rule for the source dataset receive opaque substitutes for dataset, snapshot and digest in the `ObjectRef` field `sourceSnapshot` and in the type's source fields (`projection.source` and property `source`). The contract requires the fields. An HMAC with a purpose-specific subkey derived from the installation secret, as for cursors, keeps them stable for one snapshot and changes them with the snapshot. When comparing `ObjectRef` values across subjects, such as in an Action readSet, use the object revision independently of the source snapshot.
- **Counts and facets.** The internal `countObjects` and `facetObjects` services use the same authorized set. The contract defines no route for them.
- **Cursors.** `POST /v1/objects:query` uses a separate `ontology-cursor` purpose and subkey. The cursor binds tenant, workspace, subject, delegate if present, policy version, filter, order, versioned type and projected snapshot. A changed policy or snapshot yields `expired`. Other mismatches yield `invalid`.

## Type roles on the Security tab (Viewer, Editor, Owner)

As in Palantir Foundry, users manage access through Ontology Manager's Security tab. `GET/PUT /v1/permissions/object-type/{id}` uses the `@datacube/policy` permissions service with If-Match and Idempotency-Key. Each role corresponds to a `share-*` rule on `object-type/<id>` covering all current properties ([`src/type-permissions.ts`](src/type-permissions.ts)). There is no separate access list.

| Role | Permissions |
|---|---|
| Viewer | Read the type and its objects. |
| Editor | Viewer permissions plus write access and the ability to propose, approve and apply Actions using this type. |
| Owner | Editor permissions plus access management. |

The creator of v1 owns the type. The `owner-read-type` and `owner-write-type` rules cover the same properties as Editor, including table-backed ones. Installation upgrades fill in missing permissions on older types. Workspace administrators can also manage access. The UI's access policy maps to the `users` group role. Restricted assigns no role, Organization assigns Viewer and Open assigns Editor. Adding a property in a new version extends every role that covered all properties in the previous version. `api/test/pg/object-type-roles.test.ts` verifies this with regular users, one proposing and another approving.

## Editing source properties through Actions (DAT-245)

A rule-based Action or Function edits applied through `applyActionEdits` can change a **source** property that comes from a table, as in Palantir Foundry. The default Foundry strategy, **“Apply user edits,”** gives a user's value precedence over the table value even after a re-upload. It remains in effect until the next edit. Foundry also offers a date-based “Apply most recent value” strategy per source. Datacube supports only the default strategy without configuration.

- **Storage.** The object itself (`ontologia.objects`) is the single source of edits. `properties` stores the effective value and `edited_properties` (migration `ontologia/0022_source_edits.sql`) identifies source properties with user edits. There is no separate table copy.
- **Reprojection.** Edits leave the table untouched and produce no dataset snapshot. During reprojection, `assemble` in `projection.ts` uses table values for unedited columns. The edited property retains the user's value if the current column still accepts it. Derived values are recomputed.
- **Exclusions.** Primary keys, foreign keys that determine projected links and properties containing media or attachments cannot be edited. The rules in `src/user-edits.ts` (`userEditableSources`, `actionWritable`) also apply to Action definitions (`actions/src/rules.ts`). Ordinary `writeOperational` calls outside Actions still reject source properties.
- **Writeback.** When the type has a writeback table (DAT-116), the published layer includes edited source properties with their user-supplied values.

## Tables and concepts

| Table | Concept |
|---|---|
| `ontologia.objects` | `ontology-object` |
| `ontologia.object_type_versions` | `ontology-type-version` |
| `ontologia.relations` | `ontology-relation` |
| `ontologia.projection_runs` | `ontology-projection` |
| `ontologia.projection_failures` | `ontology-projection-failure`, the current failure for a type |

All tables enforce FORCE RLS per tenant. Type versions and runs are immutable. The application preserves removed objects with `lifecycle = 'tombstone'`. Backups already include the schema via `pg_dump`. During restore, `platform/backup` reapplies the ledger to objects when their source dataset, type or the object itself has been deleted.

## Implementation limits

### Snapshot reader and projection worker (DAT-39)

Projection reads through `SnapshotReader`. The production implementation streams `scan` from the Python Iceberg adapter (`workers/dispatcher/src/snapshot-reader.ts`). DuckDB in the SQL engine runs without external access and never reads the lake (ADR-22).

`createProjectionWorker` (`src/worker.ts`) calls `projectPending` once per tenant with pending events on each pass. It discovers tenants through the system role (`fundacao/0008`), drains pending work in rounds and isolates failures by tenant. The worker runs in the **dispatcher**, where the adapter's Python runtime, Polaris credentials and system role are available. Keeping this background work there avoids competing with API requests for memory and connections. The API lacks a projection reader and returns `no_reader` for projection calls. Tests use `MemorySnapshotReader`. The integration scenario with real Polaris and Python (`workers/dispatcher/test/integration/projecao.test.ts`) runs in `armazenamento.yml`.

### Capacity and concurrency

- **Local measurements.** With PostgreSQL in a 512 MiB container, projecting 20,000 orders, 40,000 relationships and the search index took about 6 seconds. Changing one of 20,000 rows took about 4 seconds to project. Filtered and ordered queries, counts and key lookups each took under 100 ms. These measurements led to two optimizations. Secondary indexes on `objects` start with `type_id` and `source_dataset_id` so foreign key checks on `relations` use the primary key. Without statistics during initial loading, 20,000 relationships used to take over 30 seconds. A `db` test covers this. Projection also avoids an anti-join dependent on planner statistics.
- **Large tables (DAT-339).** The limit is 500,000 rows and 1 GiB of NDJSON per object type and per join table (`maxProjectedRows` in `src/projection.ts`). Exceeding it returns `too_large` and Ontology Manager displays the limit. Measurements used real components, 10 columns and installation limits of 384 MiB for the dispatcher and 768 MiB and one CPU for PostgreSQL. Initial loads of 260,000 and 500,000 rows took about 85 seconds (207 MiB peak dispatcher memory) and 151 seconds (268 MiB). At 500,000 objects, opening took 1.8 seconds, search 0.7 seconds and counting 0.7 seconds. Adding 1,000 rows to a 260,000-row table with one link through a join table of the same size took 68 seconds. A new type version rewrites every object, taking 215 seconds for 500,000 objects with one key-based link.
- **Memory and locking.** Seen keys stay off the heap (`src/key-set.ts`). Removal, key-based relationships, joins and writeback use pages. Projection skips locking and rewriting an object that matches its source. Consequently, `last_seen_run` identifies the last run that **wrote** the row, and an edit to that object need not wait for projection.
- **Workspace lock.** Projection holds the workspace ontology lock until completion. Concurrent type or link publication waits 20 seconds before returning 503 with a reason. Above 50,000 affected objects, the worker rebuilds links and search minutes after version publication because the gateway terminates requests at 35 seconds.
- **Edits during loading (DAT-359).** Projection locks only changed types in `writeback_targets` (`lockWritebackTargets`), so edits to unrelated types proceed. Opening the object view checks `canEdit` without locking (`objectViewWritable`). Operations still waiting for a lock time out after 10 seconds (the API connection's `lock_timeout`) and return 503 with the reason.
- **Large-table writeback (DAT-345).** Up to 500,000 objects are supported. Enabling writeback copies the initial data within the database (`seedEntries` in `src/writeback.ts`). Publication reads the overlay through a cursor and sends batches to the adapter (`stage-lines`), avoiding storage of the whole table in the heap or a single cell. At 260,000 objects, enabling took 6.3 seconds and publication 12 seconds (174 MiB peak). At 500,000 objects these took 11.9 and 20.8 seconds (184 MiB peak). Even one edit causes publication to rewrite the entire table. The attempt lease lasts 120 seconds and renews during preparation. A retry before the file is ready rereads the overlay. A later retry confirms the existing file.
- **Changing the key or base type on a large table (DAT-345).** The API checks the source by reading only changed columns (`columns` on `SnapshotReader`, up to 500,000 rows and 2 million values) and publishes. With 260,000 rows, this took 4.3 seconds for the base type and 2.4 seconds for the key. Above 10,000 objects (`maxRewrittenObjects`), the worker performs the rewrite, taking 146 seconds for the key. Until completion, objects remain readable under their old IDs with their old values. After a key change, edits or linking return 503 with a reason (`assertCurrentKey`) because the ID will disappear. Comments and saved lists created during this interval retain the old ID.
- **Time series.** The limit is 500,000 points per property in 45 seconds. Beyond that, the last indexed series remains available and `TimeSeriesPage.error` reports `too_large`.
- **Large join table on a small type (DAT-360).** Publication reconciles up to 20,000 combined join rows during the request (`maxPublishJoinRows`). Above that threshold, or if the API reader cannot open the table, the version still publishes and the worker creates links as it does for large types.
- **Key-based relationship on a large type (DAT-364).** Reconciliation retrieves relationships one source at a time, disabling `enable_seqscan` and `jit` only in this part of the transaction. With stale statistics, the planner used to scan the entire relationships table per source. `listRelations` decides permission for each type once per request and still audits every link read.

### Event processing and failure handling

`projectPending` scans `dataset.snapshot_committed` events in the tenant outbox independently of `delivered_at`. That marker tracks delivery to external consumers, and restore uses it to suppress replay. Ontology consumption tracks event and type pairs in `projection_runs`. There is no event-type index yet. Add one when outbox volume warrants it.

A projection failure such as a duplicate key, invalid row or changed schema rolls back only that type, leaves the event pending and appears in the returned summary (`failed`). `projection_failures` records only the failure code per type with increasing backoff (60, 120, 240 seconds and so on, up to 6 hours). Missing configuration (`no_reader`) always waits 60 seconds. The type leaves the front of the queue until the retry deadline, and other pairs for that type are skipped during the same pass. It returns automatically and success clears the record.

A type in the deletion ledger leaves the queue. A dataset in the ledger leaves once its type has no live objects. If any remain, the pair runs once and `source_deleted` tombstones them.

### Other limits

- The contract's `virtual` strategy returns 422 `capability_unsupported`. The graph and map endpoints (`/v1/objects:graph` and `/v1/objects:geo`) do the same because `Problem` v1 lacks a 501 status.
- Operational writes between offset-based pages can repeat or skip rows.
- The object key is public in its ID and search title. Never use sensitive data as a key.
- A removed object retains properties until the deletion task purges it. Reading by ID returns `tombstone` without properties.
- Object writes are available through the `writeOperational` service used by [platform/actions](../actions/README.md) (DAT-42), with no direct route. `GET /v1/object-types/{id}/versions/current` retrieves the current type version without a version number. Actions use it to verify property ownership.
