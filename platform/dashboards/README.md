# SQL dashboards (DAT-60)

This Applications module extends `Application` documents of kind `dashboard` under the DAT-60 contract. The API registers `/v1/dashboards*`. This backend change leaves the SQL > Dashboards screen unchanged.

The public Apps service owns the asset, `app` policy, query drafts and publication, and each run's binding to its reader. The public catalog handles tombstones, the ledger and removal from the search index. The layout stores only pages and visualization mappings. The application document supplies queries and widget titles. The module never queries tables belonging to Queries, Results, Catalog, Ontology or Actions.

## Usage

1. Save a query through the public Queries API. Retain its ResourceRef with a numeric version and the input snapshots the reader can access.
2. Send `POST /v1/dashboards` with Idempotency-Key and `{title,pages:[{id,title,widgets:[{id,title,kind,query,mapping}]}]}`. The `kind` options are `table`, `counter`, `bar` and `line`. Tables use `{columns:[...]}`, counters `{value:...}` and charts `{x:...,y:[...]}`. Use at most 20 widgets in total, nonempty pages and unique IDs.
3. `GET /v1/dashboards/{id}/draft` supplies the ETag. `POST .../draft` replaces the complete document. `PATCH /v1/dashboards/{id}` renames it using `{title}`. Both require If-Match, and POST also requires Idempotency-Key.
4. `POST .../publish` without a body and with If-Match and Idempotency-Key publishes a fixed `vN` copy. `GET /v1/dashboards/{id}` resolves the current publication. `GET .../versions/vN` retains the same document after later edits and publications. `GET /v1/dashboards?limit=20&cursor=...` returns `{items,nextCursor}` with authorized draft metadata.
5. Each reader calls `POST .../widgets/{widgetId}/runs` with `{version:"v1",parameters:{},inputs:[...],budget:{...}}`, If-Match for the selected version and Idempotency-Key. Monitor the returned Run at `/v1/runs/{runId}`. Then call `POST .../widgets/{widgetId}:read` with `{version:"v1",resultId:"...",cursor:null,limit:20}` for the authorized result page. Use the pinned version in `AppWidgetRun.application.version` because the `published` alias can move.
6. `DELETE /v1/dashboards/{id}` with the draft's If-Match records a tombstone and ledger entry and returns 204. All versions become unavailable. A repeated deletion or missing dashboard returns 404. Stored publications remain immutable.

The body cannot supply identity, tenant, workspace, policies or receipts. Execution uses the public Queries and Results interfaces without additional SQL, author impersonation or data caching. An unavailable or inaccessible query returns **403 forbidden** with detail `widget.query/denied`. Readers cannot reuse a resultId from another reader or document. Replay rechecks access to the asset and original query even after the published alias changes.

Tables and charts project only columns returned by the result owner. The y series and counter require numeric values and preserve typed values, including decimals and large integers encoded as strings. Counters require exactly one row. Aggregation belongs in the saved query. An incompatible mapping returns 422. This module omits first-page totals, sharing, export and visualization SQL.

## Filters and scheduled refresh (DAT-71)

Drafts accept `filters:[{column,type,default}]` with a `TypedValue` default. Widget execution accepts `filterValues:{column:TypedValue}`. Missing values use the default. Each filter must match a declared parameter in every SQL widget's pinned query version. A column or type mismatch returns 422. A regular parameter colliding with a filter returns 400. The query owner binds parameters without SQL interpolation. Legacy layouts remain readable and publications without filters retain their previous digest.

`POST /v1/dashboards/{id}/schedules` accepts `{cron,timezone:"UTC"}` and pins the current publication. It requires write access, Idempotency-Key and If-Match for the publication. It returns 201 with the schedule and ETag. Each dashboard has one schedule. `GET` on the same route returns the schedule and revision. `POST .../schedules/pause` and `.../resume` accept `{}` and return 201. They require the schedule's If-Match and Idempotency-Key. `DELETE .../schedules` requires the same headers and returns 204, including on authorized replay.

The shared Jobs scheduler discovers schedules through the restricted `datacube_system` scanner. Creating or resuming a schedule through HTTP requires a configured scheduler. Without it the request returns 503. Each occurrence rechecks the owner's identity, uses the pinned version and default filters, and admits SQL widget runs in one transaction. Text blocks do not execute. Revocation or deterministic failure pauses the schedule with an audit record. Unavailability or quota pressure keeps the occurrence due for retry without partial runs.

Admission uses the fixed budget in `src/schedules.ts`. All widgets must fit within the owner's quotas. There is no materialized cache. Republishing leaves the schedule's version unchanged. Replace the schedule to select a different version.

## Integrity and concurrency

`aplicacoes_dashboards.dashboard_layouts` references the application. `dashboard_layout_versions` pins each published layout and rejects UPDATE and DELETE through privileges and triggers. Both tables enforce per-tenant FORCE RLS and declare ownership in concepts.yaml. Publication metadata and the layout share the owning services' transaction.

The module's migration lives in `platform/db/migrations/aplicacoes_dashboards/0001_dashboards.sql`, in a dedicated group at the end of `migrationGroups`. Its schema and `aplicacoes_dashboards_owner` role isolate storage. A foreign key references the canonical application in `aplicacoes.applications`.

The guard in `frontend/scripts/check-concepts.mjs` verifies subgroup registration and Applications ownership without requiring changes to frontend code.

Dashboard mutations lock the layout before calling the application owner. Editing, publication and execution let the owner validate CAS and preserve the order idempotency → application → catalog. Deletion uses the additional `AppsService.lockDocument` interface to hold the checked revision through tombstoning. If a client edits the same document through the generic Apps API, a layout revision mismatch returns 409. The API never combines different revisions.

## Focused verification

Run one command at a time from `platform`. Set `NODE_OPTIONS=--max-old-space-size=384` and point `DATACUBE_TEST_PG_ADMIN_URL` at **disposable** PostgreSQL with a maximum of 256 MiB.

```powershell
npm run typecheck --workspace @datacube/dashboards
npm run typecheck --workspace @datacube/api
node --test --test-concurrency=1 dashboards/test/pg/service.test.ts
node --test --test-concurrency=1 dashboards/test/pg/http.test.ts
```

The tests use a real database, identities, policies and product services. The worker harness supplies a synthetic attachment through the public commit interface without starting the engine or writing results directly into tables. This verifies reader binding, pinned queries, pagination, revocation, explicit denial, publication, RLS, HTTP contracts and tombstones. SQL engine tests and browser walkthroughs on a persistent installation remain separate.
